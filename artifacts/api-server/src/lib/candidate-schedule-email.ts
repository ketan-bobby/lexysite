/**
 * lib/candidate-schedule-email.ts
 *
 * Sends branded interview-schedule intimation emails with an `.ics` calendar
 * attachment so both candidates and staff (recruiter + interviewer) receive
 * a usable calendar invite in Outlook, Gmail, or Apple Mail — even when
 * Outlook OAuth is not connected.
 *
 * Safety rules:
 * - Respects candidate.doNotContact and skips missing/invalid email addresses.
 * - Never exposes staff personal email addresses, calendars, or private notes
 *   in the candidate email or candidate `.ics` attachment.
 * - Best-effort & fire-and-forget: email errors are logged and never fail or
 *   roll back schedule creation or booking-link publication.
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
import { sendEmail, isEmailConfigured, plainToHtml } from "./email";
import { logger } from "./logger";

const INTERVIEW_TYPE_LABELS: Record<string, string> = {
  ai_interview: "AI Interview",
  phone_screen: "Phone Screen",
  hiring_manager: "Hiring Manager Interview",
  technical: "Technical Interview",
  panel: "Panel Interview",
  final: "Final Interview",
  onsite: "On-site Interview",
};

export interface CandidateScheduleEmailParams {
  tenantId: string;
  jobId: string;
  candidateId: string;
  scheduleId: string;
  scheduledAt: Date | string;
  durationMinutes?: number | null;
  type?: string | null;
  location?: string | null;
  /** Optional no-login public booking/confirmation URL (`/book-interview#token=...`). */
  bookingUrl?: string | null;
  /** When set on schedule creation, also sends staff email + .ics to the creator, assigned recruiter, and interviewer. */
  notifyStaff?: boolean;
  /** The time or duration of an existing interview changed. */
  rescheduled?: boolean;
  actorUserId?: string | null;
  interviewerId?: string | null;
}

function formatIcsTimestamp(d: Date): string {
  return d
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
}

function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\r?\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
}

/**
 * Generates a standards-compliant RFC 5545 `.ics` calendar invite.
 * Deliberately omits ATTENDEE email lists so candidate copies never leak staff
 * email addresses and vice versa.
 */
export function buildInterviewIcs(input: {
  uid: string;
  summary: string;
  description: string;
  location?: string | null;
  start: Date;
  durationMinutes: number;
  cancelled?: boolean;
}): string {
  const end = new Date(input.start.getTime() + Math.max(15, input.durationMinutes) * 60_000);
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Lexy AI Hiring Platform//Interview Scheduler//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${input.uid}@l3xy.ai`,
    `DTSTAMP:${formatIcsTimestamp(new Date())}`,
    // Same UID with a higher sequence replaces the earlier calendar entry.
    `SEQUENCE:${Math.floor(Date.now() / 1000)}`,
    `DTSTART:${formatIcsTimestamp(input.start)}`,
    `DTEND:${formatIcsTimestamp(end)}`,
    `SUMMARY:${escapeIcsText(`${input.cancelled ? "Cancelled" : "Proposed"}: ${input.summary}`)}`,
    `DESCRIPTION:${escapeIcsText(input.description)}`,
  ];
  if (input.location?.trim()) {
    lines.push(`LOCATION:${escapeIcsText(input.location.trim())}`);
  }
  // Unconfirmed, and shown as free: a busy copy saved to the recruiter's Outlook
  // would make the availability check reject the candidate's own confirmation.
  lines.push(
    input.cancelled ? "STATUS:CANCELLED" : "STATUS:TENTATIVE",
    "TRANSP:TRANSPARENT",
    "X-MICROSOFT-CDO-BUSYSTATUS:FREE",
    "END:VEVENT",
    "END:VCALENDAR",
  );
  return `${lines.join("\r\n")}\r\n`;
}

const INDIA_PLACES =
  /\b(india|hyderabad|mumbai|delhi|bengaluru|bangalore|pune|chennai|thane|kolkata|gurgaon|gurugram|noida|ahmedabad)\b/i;

export function isIndiaRole(location?: string | null, tenantCountry?: string | null): boolean {
  return location?.trim() ? INDIA_PLACES.test(location) : tenantCountry === "IN";
}

export function formatInterviewWhen(at: Date, india = false): string {
  const format = (timeZone: string, zoneName: boolean) =>
    at.toLocaleString("en-US", {
      weekday: "long",
      month: "long",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZone,
      ...(zoneName ? { timeZoneName: "short" as const } : {}),
    });
  return india
    ? `${format("Asia/Kolkata", false)} IST (${format("UTC", true)})`
    : format("UTC", true);
}

export function formatScheduleEmailContent(input: {
  candidateName: string;
  companyName: string;
  jobTitle: string;
  interviewTypeLabel: string;
  scheduledAt: Date;
  durationMinutes: number;
  location?: string | null;
  confirmUrl: string;
  hasDirectBookingLink: boolean;
  india?: boolean;
  rescheduled?: boolean;
}): { subject: string; text: string; html: string } {
  const firstName = input.candidateName.trim().split(/\s+/)[0] || "there";
  const formattedWhen = formatInterviewWhen(input.scheduledAt, input.india);
  const subject = `Interview ${input.rescheduled ? "time changed" : "scheduled"}: ${input.jobTitle} at ${input.companyName}`;
  const proposed = input.rescheduled ? "has a new proposed time" : "has been proposed";
  const ctaLabel = input.hasDirectBookingLink
    ? "Confirm or Request Another Time"
    : "Review & Confirm Interview";
  const ctaIntro = input.hasDirectBookingLink
    ? "No account needed. Use the button below to confirm this time or request another one. The link is private to you and expires within 7 days:"
    : "Please sign in to your candidate portal to confirm this interview time or request another time:";

  const locationLine = input.location?.trim() ? `Location / Link: ${input.location.trim()}\n` : "";
  const text =
    `Hi ${firstName},\n\n` +
    `Your ${input.interviewTypeLabel} for ${input.jobTitle} with ${input.companyName} ${proposed}:\n\n` +
    `Date & Time: ${formattedWhen}\n` +
    `Duration: ${input.durationMinutes} minutes\n` +
    locationLine +
    `\n${ctaIntro}\n${input.confirmUrl}\n\n` +
    `A calendar invite (.ics) is attached to this email.\n\n` +
    `Best regards,\n${input.companyName} Hiring Team`;

  const esc = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  const locationHtml = input.location?.trim()
    ? `<p style="margin:4px 0;font-size:14px;color:#334155;"><strong>Location / Link:</strong> ${esc(input.location.trim())}</p>`
    : "";

  const html = `<!doctype html><html><body style="margin:0;background:#f1f5f9;font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#0f172a;">
  <div style="max-width:560px;margin:0 auto;padding:32px 24px;">
    <div style="background:#ffffff;border-radius:12px;padding:28px 24px;border:1px solid #e2e8f0;">
      <p style="margin:0 0 12px;font-size:15px;">Hi ${esc(firstName)},</p>
      <p style="margin:0 0 16px;font-size:15px;">Your <strong>${esc(input.interviewTypeLabel)}</strong> for <strong>${esc(input.jobTitle)}</strong> with <strong>${esc(input.companyName)}</strong> ${proposed}:</p>
      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:14px 16px;margin:0 0 18px;">
        <p style="margin:4px 0;font-size:14px;color:#334155;"><strong>Date &amp; Time:</strong> ${esc(formattedWhen)}</p>
        <p style="margin:4px 0;font-size:14px;color:#334155;"><strong>Duration:</strong> ${input.durationMinutes} minutes</p>
        ${locationHtml}
      </div>
      <p style="margin:0 0 16px;font-size:14px;color:#475569;">${esc(ctaIntro)}</p>
      <p style="margin:0 0 20px;">
        <a href="${esc(input.confirmUrl)}" style="display:inline-block;background:#2563eb;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;padding:11px 20px;border-radius:8px;">${esc(ctaLabel)}</a>
      </p>
      <p style="margin:0;font-size:12.5px;color:#64748b;">A calendar invite (.ics) is attached to this email.</p>
    </div>
  </div></body></html>`;

  return { subject, text, html };
}

export async function notifyCandidateScheduleProposed(
  params: CandidateScheduleEmailParams,
): Promise<boolean> {
  try {
    const [[candidate], [job], [tenant]] = await Promise.all([
      dbAdmin
        .select({
          firstName: candidatesTable.firstName,
          lastName: candidatesTable.lastName,
          email: candidatesTable.email,
          doNotContact: candidatesTable.doNotContact,
        })
        .from(candidatesTable)
        .where(eq(candidatesTable.id, params.candidateId))
        .limit(1),
      dbAdmin
        .select({
          title: jobsTable.title,
          assignedRecruiterId: jobsTable.assignedRecruiterId,
          location: jobsTable.location,
        })
        .from(jobsTable)
        .where(eq(jobsTable.id, params.jobId))
        .limit(1),
      dbAdmin
        .select({ name: tenantsTable.name, country: tenantsTable.country })
        .from(tenantsTable)
        .where(eq(tenantsTable.id, params.tenantId))
        .limit(1),
    ]);

    const scheduledAt =
      params.scheduledAt instanceof Date ? params.scheduledAt : new Date(params.scheduledAt);
    if (Number.isNaN(scheduledAt.getTime())) return false;

    const baseUrl = (process.env.APP_BASE_URL || "https://app.l3xy.ai").replace(/\/$/, "");
    const durationMinutes = params.durationMinutes ?? 60;
    const candidateName =
      `${candidate?.firstName ?? ""} ${candidate?.lastName ?? ""}`.trim() ||
      candidate?.email ||
      "Candidate";
    const companyName = tenant?.name || "Lexy";
    const jobTitle = job?.title || "Interview";
    const interviewTypeLabel = (params.type && INTERVIEW_TYPE_LABELS[params.type]) || "Interview";

    const india = isIndiaRole(job?.location, tenant?.country);
    let sentAny = false;

    // 1. Candidate email + .ics attachment
    if (isEmailConfigured() && candidate?.email && !candidate.doNotContact) {
      const confirmUrl = params.bookingUrl?.trim() || `${baseUrl}/portal/interviews`;
      const { subject, text, html } = formatScheduleEmailContent({
        candidateName,
        companyName,
        jobTitle,
        interviewTypeLabel,
        scheduledAt,
        durationMinutes,
        location: params.location ?? null,
        confirmUrl,
        hasDirectBookingLink: Boolean(params.bookingUrl?.trim()),
        india,
        rescheduled: params.rescheduled,
      });
      const candidateIcs = buildInterviewIcs({
        uid: `candidate-${params.scheduleId}`,
        summary: `${interviewTypeLabel}: ${jobTitle} (${companyName})`,
        description: `Confirm your interview time: ${confirmUrl}`,
        location: params.location ?? null,
        start: scheduledAt,
        durationMinutes,
      });

      await sendEmail({
        to: candidate.email,
        subject,
        text,
        html,
        attachments: [
          {
            filename: "interview-invite.ics",
            content: Buffer.from(candidateIcs, "utf8").toString("base64"),
            contentType: "text/calendar; charset=utf-8; method=PUBLISH",
          },
        ],
        audit: {
          tenantId: params.tenantId,
          actorLabel: "Interview Scheduling",
          subjectType: "candidate",
          subjectId: params.candidateId,
          subjectLabel: candidateName,
          action: params.bookingUrl ? "schedule.booking_link_emailed" : "schedule.proposed_emailed",
          metadata: { scheduleId: params.scheduleId, jobId: params.jobId },
        },
      });
      sentAny = true;
    }

    // 2. Staff email + .ics attachment + in-app notification (recruiter & interviewer)
    if (params.notifyStaff) {
      const staffIds = Array.from(
        new Set(
          [params.actorUserId, job?.assignedRecruiterId, params.interviewerId].filter(
            (id): id is string => Boolean(id),
          ),
        ),
      );
      if (staffIds.length > 0) {
        const staffUsers = await controlDb
          .select({
            id: usersTable.id,
            email: usersTable.email,
            name: usersTable.name,
            tenantId: usersTable.tenantId,
          })
          .from(usersTable)
          .where(and(inArray(usersTable.id, staffIds), eq(usersTable.status, "active")));

        const formattedWhen = formatInterviewWhen(scheduledAt, india);
        const coordinatorUrl = `${baseUrl}/coordinator`;
        const staffIcs = buildInterviewIcs({
          uid: `staff-${params.scheduleId}`,
          summary: `${interviewTypeLabel}: ${candidateName} — ${jobTitle}`,
          description: `Candidate: ${candidateName}\nRole: ${jobTitle}\nManage in Lexy: ${coordinatorUrl}`,
          location: params.location ?? null,
          start: scheduledAt,
          durationMinutes,
        });
        const staffIcsB64 = Buffer.from(staffIcs, "utf8").toString("base64");

        const esc = (s: string) =>
          s
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");

        await Promise.all(
          staffUsers.map(async (staff) => {
            try {
              await dbAdmin.insert(userNotificationsTable).values({
                tenantId: staff.tenantId ?? params.tenantId,
                userId: staff.id,
                type: "interview_scheduled",
                title: `Interview ${params.rescheduled ? "rescheduled" : "scheduled"}: ${candidateName}`,
                message: `${interviewTypeLabel} for ${jobTitle} on ${formattedWhen} (${durationMinutes} min).`,
                actionUrl: "/coordinator",
              });
            } catch (err) {
              logger.warn(
                { err, userId: staff.id },
                "[candidate-schedule-email] staff in-app notification failed",
              );
            }

            if (isEmailConfigured() && staff.email) {
              const staffFirst = (staff.name ?? "").trim().split(/\s+/)[0] || "there";
              const locationLine = params.location?.trim()
                ? `Location / Link: ${params.location.trim()}\n`
                : "";
              const staffText =
                `Hi ${staffFirst},\n\n` +
                `An interview has been ${params.rescheduled ? "rescheduled" : "scheduled"} in Lexy:\n\n` +
                `Candidate: ${candidateName}\n` +
                `Role: ${jobTitle}\n` +
                `Type: ${interviewTypeLabel}\n` +
                `Date & Time: ${formattedWhen}\n` +
                `Duration: ${durationMinutes} minutes\n` +
                locationLine +
                `\nOpen Coordinator: ${coordinatorUrl}\n\n` +
                `A calendar invite (.ics) is attached to this email.\n`;
              const locationHtml = params.location?.trim()
                ? `<p style="margin:4px 0;font-size:14px;color:#334155;"><strong>Location / Link:</strong> ${esc(params.location.trim())}</p>`
                : "";
              const staffHtml = `<!doctype html><html><body style="margin:0;background:#f1f5f9;font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#0f172a;">
  <div style="max-width:560px;margin:0 auto;padding:32px 24px;">
    <div style="background:#ffffff;border-radius:12px;padding:28px 24px;border:1px solid #e2e8f0;">
      <p style="margin:0 0 12px;font-size:15px;">Hi ${esc(staffFirst)},</p>
      <p style="margin:0 0 16px;font-size:15px;">An interview has been ${params.rescheduled ? "rescheduled" : "scheduled"} for <strong>${esc(candidateName)}</strong> (${esc(jobTitle)}):</p>
      <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:14px 16px;margin:0 0 18px;">
        <p style="margin:4px 0;font-size:14px;color:#334155;"><strong>Type:</strong> ${esc(interviewTypeLabel)}</p>
        <p style="margin:4px 0;font-size:14px;color:#334155;"><strong>Date &amp; Time:</strong> ${esc(formattedWhen)}</p>
        <p style="margin:4px 0;font-size:14px;color:#334155;"><strong>Duration:</strong> ${durationMinutes} minutes</p>
        ${locationHtml}
      </div>
      <p style="margin:0 0 20px;">
        <a href="${esc(coordinatorUrl)}" style="display:inline-block;background:#2563eb;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;padding:11px 20px;border-radius:8px;">Open Interview Coordinator</a>
      </p>
      <p style="margin:0;font-size:12.5px;color:#64748b;">A calendar invite (.ics) is attached to this email.</p>
    </div>
  </div></body></html>`;

              try {
                await sendEmail({
                  to: staff.email,
                  subject: `Interview ${params.rescheduled ? "rescheduled" : "scheduled"}: ${candidateName} — ${jobTitle}`,
                  text: staffText,
                  html: staffHtml,
                  attachments: [
                    {
                      filename: "interview-invite.ics",
                      content: staffIcsB64,
                      contentType: "text/calendar; charset=utf-8; method=PUBLISH",
                    },
                  ],
                  audit: {
                    tenantId: params.tenantId,
                    actorLabel: "Interview Scheduling",
                    subjectType: "user",
                    subjectId: staff.id,
                    subjectLabel: staff.name ?? staff.email,
                    action: "schedule.staff_invite_emailed",
                    metadata: { scheduleId: params.scheduleId, jobId: params.jobId },
                  },
                });
                sentAny = true;
              } catch (err) {
                logger.warn(
                  { err, userId: staff.id, scheduleId: params.scheduleId },
                  "[candidate-schedule-email] staff invite email failed (non-fatal)",
                );
              }
            }
          }),
        );
      }
    }

    return sentAny;
  } catch (err) {
    logger.warn(
      { err, scheduleId: params.scheduleId, candidateId: params.candidateId },
      "[candidate-schedule-email] failed to send schedule emails (non-fatal)",
    );
    return false;
  }
}

/**
 * Tells the candidate and the involved staff that an interview was cancelled.
 * Best-effort, like the scheduling emails; Do Not Contact candidates are skipped.
 */
export async function notifyScheduleCancelled(params: CandidateScheduleEmailParams): Promise<void> {
  try {
    const at = new Date(params.scheduledAt);
    // Nobody needs telling that a past interview was tidied away.
    if (!(at.getTime() > Date.now())) return;
    const [[candidate], [job], [tenant]] = await Promise.all([
      dbAdmin
        .select({
          firstName: candidatesTable.firstName,
          lastName: candidatesTable.lastName,
          email: candidatesTable.email,
          doNotContact: candidatesTable.doNotContact,
        })
        .from(candidatesTable)
        .where(eq(candidatesTable.id, params.candidateId))
        .limit(1),
      dbAdmin
        .select({
          title: jobsTable.title,
          location: jobsTable.location,
          assignedRecruiterId: jobsTable.assignedRecruiterId,
        })
        .from(jobsTable)
        .where(eq(jobsTable.id, params.jobId))
        .limit(1),
      dbAdmin
        .select({ name: tenantsTable.name, country: tenantsTable.country })
        .from(tenantsTable)
        .where(eq(tenantsTable.id, params.tenantId))
        .limit(1),
    ]);
    const candidateName =
      `${candidate?.firstName ?? ""} ${candidate?.lastName ?? ""}`.trim() || "Candidate";
    const companyName = tenant?.name || "Lexy";
    const jobTitle = job?.title || "the role";
    const type = (params.type && INTERVIEW_TYPE_LABELS[params.type]) || "Interview";
    const when = formatInterviewWhen(at, isIndiaRole(job?.location, tenant?.country));

    const send = async (
      to: string,
      uid: string,
      subject: string,
      text: string,
      subjectType: "candidate" | "user",
      subjectId: string,
    ) => {
      if (!isEmailConfigured()) return;
      const ics = buildInterviewIcs({
        uid,
        summary: `${type}: ${jobTitle}`,
        description: "This interview was cancelled.",
        start: at,
        durationMinutes: params.durationMinutes ?? 60,
        cancelled: true,
      });
      try {
        await sendEmail({
          to,
          subject,
          text,
          html: plainToHtml(text),
          attachments: [
            {
              filename: "interview-cancelled.ics",
              content: Buffer.from(ics, "utf8").toString("base64"),
              contentType: "text/calendar; charset=utf-8; method=PUBLISH",
            },
          ],
          audit: {
            tenantId: params.tenantId,
            actorLabel: "Interview Scheduling",
            subjectType,
            subjectId,
            action: "schedule.cancelled_emailed",
            metadata: { scheduleId: params.scheduleId, jobId: params.jobId },
          },
        });
      } catch (err) {
        logger.warn({ err, scheduleId: params.scheduleId }, "[schedule-cancelled] email failed");
      }
    };

    if (candidate?.email && !candidate.doNotContact) {
      await send(
        candidate.email,
        `candidate-${params.scheduleId}`,
        `Interview cancelled: ${jobTitle} at ${companyName}`,
        `Hi ${candidate.firstName || "there"},\n\nYour ${type} for ${jobTitle} with ${companyName} on ${when} has been cancelled. Any earlier confirmation link no longer works.\n\nThe hiring team will contact you about next steps.\n\n${companyName} Hiring Team`,
        "candidate",
        params.candidateId,
      );
    }

    const staffIds = [
      ...new Set(
        [params.actorUserId, job?.assignedRecruiterId, params.interviewerId].filter(
          (id): id is string => Boolean(id),
        ),
      ),
    ];
    if (!staffIds.length) return;
    const staffUsers = await controlDb
      .select({ id: usersTable.id, email: usersTable.email, tenantId: usersTable.tenantId })
      .from(usersTable)
      .where(and(inArray(usersTable.id, staffIds), eq(usersTable.status, "active")));
    const message = `${type} with ${candidateName} for ${jobTitle} on ${when} was cancelled.`;
    for (const staff of staffUsers) {
      try {
        await dbAdmin.insert(userNotificationsTable).values({
          tenantId: staff.tenantId ?? params.tenantId,
          userId: staff.id,
          type: "interview_cancelled",
          title: `Interview cancelled: ${candidateName}`,
          message,
          actionUrl: "/coordinator",
        });
      } catch (err) {
        logger.warn({ err, userId: staff.id }, "[schedule-cancelled] notification failed");
      }
      if (staff.email)
        await send(
          staff.email,
          `staff-${params.scheduleId}`,
          `Interview cancelled: ${candidateName} — ${jobTitle}`,
          message,
          "user",
          staff.id,
        );
    }
  } catch (err) {
    logger.warn({ err, scheduleId: params.scheduleId }, "[schedule-cancelled] skipped");
  }
}
