/**
 * lib/offer-notifications.ts
 *
 * Notifies HR (hr_admin + tenant_admin) and the assigned recruiter at the two
 * handoff points in the offer workflow:
 *   1. Offer Recommended (HM pushes candidate forward) → notifies HR + recruiter
 *   2. Verbal Offer Accepted (recruiter records verbal acceptance) → notifies HR
 *
 * Every notification writes an in-app `user_notifications` row and sends a
 * best-effort email when email is configured. Failures are logged and never
 * roll back the stage change.
 */
import { and, eq, inArray } from "drizzle-orm";
import {
  controlDb,
  dbAdmin,
  candidatesTable,
  jobsTable,
  tenantsTable,
  userNotificationsTable,
  usersTable,
} from "@workspace/db";
import { sendEmail, plainToHtml, isEmailConfigured } from "./email";
import { logger } from "./logger";

export const HR_OFFER_ROLES = ["hr_admin", "tenant_admin", "platform_admin"] as const;

export function canExtendOfficialOffer(role: string | null | undefined): boolean {
  return Boolean(role && (HR_OFFER_ROLES as readonly string[]).includes(role));
}

interface OfferHandoffNotifyParams {
  tenantId: string;
  jobId: string;
  candidateId: string;
  kind: "offer_recommended" | "verbal_offer_accepted";
  actorName?: string | null;
  excludeUserId?: string | null;
  note?: string | null;
}

async function resolveHrAndRecruiterRecipients(
  tenantId: string,
  jobId: string,
  includeRecruiter: boolean,
  excludeUserId?: string | null,
): Promise<
  Array<{
    id: string;
    email: string | null;
    name: string | null;
    role: string;
    tenantId: string | null;
  }>
> {
  const tenantIds = new Set<string>([tenantId]);
  try {
    let cursor: string | null = tenantId;
    for (let depth = 0; depth < 6 && cursor; depth++) {
      const [tenant] = await dbAdmin
        .select({ parentId: tenantsTable.parentId })
        .from(tenantsTable)
        .where(eq(tenantsTable.id, cursor))
        .limit(1);
      if (!tenant?.parentId || tenantIds.has(tenant.parentId)) break;
      tenantIds.add(tenant.parentId);
      cursor = tenant.parentId;
    }
  } catch {
    // Non-fatal — fall back to job's own tenantId
  }

  const hrUsers = await controlDb
    .select({
      id: usersTable.id,
      email: usersTable.email,
      name: usersTable.name,
      role: usersTable.role,
      tenantId: usersTable.tenantId,
    })
    .from(usersTable)
    .where(
      and(
        inArray(usersTable.tenantId, Array.from(tenantIds)),
        inArray(usersTable.role, ["hr_admin", "tenant_admin"]),
        eq(usersTable.status, "active"),
      ),
    );

  const byId = new Map<
    string,
    { id: string; email: string | null; name: string | null; role: string; tenantId: string | null }
  >();
  for (const u of hrUsers) byId.set(u.id, u);

  if (includeRecruiter) {
    const [job] = await dbAdmin
      .select({ assignedRecruiterId: jobsTable.assignedRecruiterId })
      .from(jobsTable)
      .where(eq(jobsTable.id, jobId))
      .limit(1);
    if (job?.assignedRecruiterId && !byId.has(job.assignedRecruiterId)) {
      const [rec] = await controlDb
        .select({
          id: usersTable.id,
          email: usersTable.email,
          name: usersTable.name,
          role: usersTable.role,
          tenantId: usersTable.tenantId,
        })
        .from(usersTable)
        .where(and(eq(usersTable.id, job.assignedRecruiterId), eq(usersTable.status, "active")))
        .limit(1);
      if (rec) byId.set(rec.id, rec);
    }
  }

  if (excludeUserId) byId.delete(excludeUserId);
  return Array.from(byId.values());
}

export async function notifyOfferHandoff(params: OfferHandoffNotifyParams): Promise<void> {
  try {
    const includeRecruiter = params.kind === "offer_recommended";
    const recipients = await resolveHrAndRecruiterRecipients(
      params.tenantId,
      params.jobId,
      includeRecruiter,
      params.excludeUserId,
    );
    if (recipients.length === 0) return;

    const [[cand], [job]] = await Promise.all([
      dbAdmin
        .select({
          firstName: candidatesTable.firstName,
          lastName: candidatesTable.lastName,
          email: candidatesTable.email,
        })
        .from(candidatesTable)
        .where(eq(candidatesTable.id, params.candidateId))
        .limit(1),
      dbAdmin
        .select({ title: jobsTable.title })
        .from(jobsTable)
        .where(eq(jobsTable.id, params.jobId))
        .limit(1),
    ]);

    const candName =
      `${cand?.firstName ?? ""} ${cand?.lastName ?? ""}`.trim() || cand?.email || "Candidate";
    const jobTitle = job?.title ?? "the role";
    const actor =
      params.actorName?.trim() ||
      (params.kind === "offer_recommended" ? "Hiring manager" : "Recruiter");
    const isRecommended = params.kind === "offer_recommended";
    const actionUrl = isRecommended ? `/jobs/${params.jobId}?tab=pipeline` : "/jobs?queue=pending";
    const baseUrl = (process.env.APP_BASE_URL || "https://app.l3xy.ai").replace(/\/$/, "");

    const title = isRecommended
      ? "Candidate recommended for offer"
      : "Official offer approval needed";
    const message = isRecommended
      ? `${actor} moved ${candName} to Offer Recommended for ${jobTitle}. Recruiter can proceed with the verbal offer; HR Admin will issue the official offer once verbally accepted (or Tenant Admin if HR is unavailable).`
      : `${actor} recorded that ${candName} accepted the verbal offer for ${jobTitle}. HR Admin should issue the official offer (Tenant Admin can step in if HR is unavailable).`;

    await Promise.all(
      recipients.map(async (u) => {
        try {
          await dbAdmin.insert(userNotificationsTable).values({
            tenantId: u.tenantId ?? params.tenantId,
            userId: u.id,
            type: params.kind,
            title,
            message,
            actionUrl,
          });
        } catch (err) {
          logger.warn(
            { err, userId: u.id, kind: params.kind },
            "[offer-notify] in-app notification failed",
          );
        }

        if (u.email && isEmailConfigured()) {
          const firstName = (u.name ?? "").trim().split(/\s+/)[0] || "there";
          const body =
            `Hi ${firstName},\n\n` +
            `${message}\n` +
            (params.note ? `\nNote: ${params.note}\n` : "") +
            `\nOpen the pipeline board:\n${baseUrl}${actionUrl}\n\n` +
            `— Lexy AI Hiring Platform`;
          void sendEmail({
            to: u.email,
            subject: `${title} — ${candName} (${jobTitle})`,
            text: body,
            html: plainToHtml(body),
            audit: {
              tenantId: params.tenantId,
              actorLabel: "Offer Workflow",
              subjectType: "user",
              subjectId: u.id,
              subjectLabel: u.name ?? u.email,
              action: `offer.${params.kind}.notify`,
              metadata: { jobId: params.jobId, candidateId: params.candidateId },
            },
          }).catch((err) =>
            logger.warn(
              { err, userId: u.id, kind: params.kind },
              "[offer-notify] email send failed",
            ),
          );
        }
      }),
    );
  } catch (err) {
    logger.warn(
      { err, jobId: params.jobId, kind: params.kind },
      "[offer-notify] notification skipped",
    );
  }
}
