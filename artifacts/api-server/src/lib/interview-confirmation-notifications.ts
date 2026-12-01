import { createHash } from "node:crypto";
import { and, eq, gt, isNull, notInArray, or, sql } from "drizzle-orm";
import {
  dbAdmin,
  applicationsTable,
  candidatesTable,
  candidateActionEventsTable,
  interviewSchedulesTable,
  jobsTable,
  userNotificationsTable,
  usersTable,
  tenantsTable,
  jobRecruitersTable,
} from "@workspace/db";
import { CandidateConfirmationError } from "./candidate-schedule-confirmation";
import { candidateTimeVersion } from "./candidate-schedule-confirmation";
import { UNAPPROVED_JOB_STATUSES } from "./job-approval";
import { logger } from "./logger";
import { getDataScopeTenantIds } from "./tenantUtils";
import { recruiterOwnsResource } from "./ownership";
import { compliantCandidatePredicate } from "./compliance-scope";

// Only the operations used here, so isolated schema fixtures can supply the
// same transaction contract without pretending to have production relations.
type Tx = Pick<
  Parameters<Parameters<typeof dbAdmin.transaction>[0]>[0],
  "select" | "insert" | "execute"
>;
type TransactionRunner = {
  transaction<T>(work: (tx: Tx) => Promise<T>): Promise<T>;
};
type Schedule = typeof interviewSchedulesTable.$inferSelect;
type Job = typeof jobsTable.$inferSelect;

/** Match the coordinator's staff/data/ownership gates, not calendar-write authority. */
async function recipients(tx: Tx, schedule: Schedule, job: Job) {
  const result = await tx.execute<{ id: string }>(sql`
    WITH RECURSIVE ancestry AS (
      SELECT id,parent_id FROM ${tenantsTable} WHERE id=${job.tenantId}
      UNION
      SELECT t.id,t.parent_id FROM ${tenantsTable} t
        JOIN ancestry a ON t.id=a.parent_id
    )
    SELECT u.id FROM ${usersTable} u
    WHERE u.status='active' AND u.account_erased_at IS NULL
      AND u.tenant_id IS NOT NULL
      AND (u.role='platform_admin' OR u.tenant_id IN(SELECT id FROM ancestry))
      AND (
        (u.role IN('recruiter','recruiter_admin','tenant_admin','platform_admin') AND
          (u.id=${job.assignedRecruiterId} OR EXISTS(
            SELECT 1 FROM ${jobRecruitersTable} r WHERE r.job_id=${job.id}
              AND r.tenant_id=${job.tenantId} AND r.recruiter_user_id=u.id)))
        OR (u.id=${schedule.interviewerId} AND
          u.role IN('interviewer','hiring_manager','tenant_admin','platform_admin'))
        OR (u.role='tenant_admin' AND u.tenant_id=${job.tenantId})
      )
  `);
  const allowed: Array<typeof usersTable.$inferSelect> = [];
  for (const { id } of result.rows) {
    const [person] = await tx.select().from(usersTable).where(eq(usersTable.id, id)).for("share");
    if (!person || person.status !== "active" || person.accountErasedAt) continue;
    const scope = await getDataScopeTenantIds(person, tx);
    if (scope !== null && !scope.includes(job.tenantId)) continue;
    if (!(await recruiterOwnsResource(person, { kind: "jobId", value: job.id }, tx))) continue;
    if (person.role === "hiring_manager" && job.assignedHiringManagerId !== person.id) continue;
    allowed.push(person);
  }
  const roster = await tx
    .select()
    .from(jobRecruitersTable)
    .where(and(eq(jobRecruitersTable.jobId, job.id), eq(jobRecruitersTable.tenantId, job.tenantId)))
    .for("share");
  const recruitingOwner = allowed.some(
    (person) =>
      ["recruiter", "recruiter_admin", "tenant_admin", "platform_admin"].includes(person.role) &&
      (person.id === job.assignedRecruiterId ||
        roster.some((r) => r.recruiterUserId === person.id)),
  );
  return allowed.filter(
    (person) =>
      person.id === schedule.interviewerId ||
      person.id === job.assignedRecruiterId ||
      roster.some((r) => r.recruiterUserId === person.id) ||
      (!recruitingOwner && person.role === "tenant_admin" && person.tenantId === job.tenantId),
  );
}

async function confirmationContext(tx: Tx, scheduleId: string) {
  const [row] = await tx
    .select({
      schedule: interviewSchedulesTable,
      application: applicationsTable,
      job: jobsTable,
    })
    .from(interviewSchedulesTable)
    .innerJoin(applicationsTable, eq(applicationsTable.id, interviewSchedulesTable.applicationId))
    .innerJoin(jobsTable, eq(jobsTable.id, applicationsTable.jobId))
    .innerJoin(candidatesTable, eq(candidatesTable.id, applicationsTable.candidateId))
    .where(
      and(
        eq(interviewSchedulesTable.id, scheduleId),
        eq(interviewSchedulesTable.tenantId, applicationsTable.tenantId),
        compliantCandidatePredicate(),
        notInArray(jobsTable.status, [...UNAPPROVED_JOB_STATUSES]),
      ),
    )
    .for("share", { of: [applicationsTable, jobsTable, candidatesTable] });
  return row;
}

/** Replay only the durable evidence; never repeat the candidate's status write. */
export async function processInterviewConfirmationEvent(tx: Tx, eventId: string) {
  const [event] = await tx
    .select()
    .from(candidateActionEventsTable)
    .where(
      and(
        eq(candidateActionEventsTable.id, eventId),
        eq(candidateActionEventsTable.eventType, "interview_time_confirmed"),
      ),
    );
  const payload = event?.payload as Record<string, unknown> | null;
  if (!event || !payload || typeof payload.scheduleId !== "string") return 0;
  await tx
    .select({ id: interviewSchedulesTable.id })
    .from(interviewSchedulesTable)
    .where(eq(interviewSchedulesTable.id, payload.scheduleId))
    .for("update");
  const row = await confirmationContext(tx, payload.scheduleId);
  if (
    !row ||
    row.application.candidateId !== event.candidateId ||
    row.application.id !== payload.applicationId ||
    row.schedule.status !== "confirmed" ||
    row.schedule.type === "ai_interview" ||
    candidateTimeVersion(row.schedule) !== payload.proposalVersion ||
    row.schedule.scheduledAt.toISOString() !== payload.scheduledAt ||
    row.schedule.durationMinutes !== payload.durationMinutes
  )
    return 0;
  const people = await recipients(tx, row.schedule, row.job);
  // Preserve pre-replay receipts whose IDs were keyed by the original event ID.
  const equivalentEvents = await tx
    .select({ id: candidateActionEventsTable.id })
    .from(candidateActionEventsTable)
    .where(
      and(
        eq(candidateActionEventsTable.candidateId, event.candidateId),
        eq(candidateActionEventsTable.eventType, "interview_time_confirmed"),
        eq(candidateActionEventsTable.payload, payload),
      ),
    );
  for (const person of people) {
    const legacyIds = new Set(
      equivalentEvents.map(
        (equivalent) =>
          `interview-confirmed:${createHash("sha256")
            .update(JSON.stringify([equivalent.id, person.id]))
            .digest("hex")}`,
      ),
    );
    const prior = await tx
      .select({ id: userNotificationsTable.id })
      .from(userNotificationsTable)
      .where(
        and(
          eq(userNotificationsTable.userId, person.id),
          eq(userNotificationsTable.tenantId, person.tenantId),
          eq(userNotificationsTable.type, "interview_time_confirmed"),
          eq(
            userNotificationsTable.actionUrl,
            `/coordinator?schedule=${encodeURIComponent(row.schedule.id)}`,
          ),
        ),
      );
    if (prior.some((notice) => legacyIds.has(notice.id))) continue;
    // Evidence, not event row identity: duplicated durable events dedupe too.
    const id = `interview-confirmed:${createHash("sha256")
      .update(
        JSON.stringify([
          event.candidateId,
          row.application.id,
          row.schedule.id,
          payload.proposalVersion,
          person.id,
          person.tenantId,
        ]),
      )
      .digest("hex")}`;
    await tx
      .insert(userNotificationsTable)
      .values({
        id,
        tenantId: person.tenantId,
        userId: person.id,
        type: "interview_time_confirmed",
        title: "Interview time confirmed in Lexy",
        message:
          "Review the current interview schedule. Calendar reservation and invitation are separate staff-controlled actions.",
        actionUrl: `/coordinator?schedule=${encodeURIComponent(row.schedule.id)}`,
      })
      .onConflictDoNothing({ target: userNotificationsTable.id });
  }
  return people.length;
}

/** Resolve visibility before pagination, counts and mark-read, including lost ownership. */
export async function currentInterviewConfirmationPredicate(user: {
  id: string;
  tenantId: string;
  status: string;
}) {
  const ids = await dbAdmin.transaction(async (tx) => {
    const stored = await tx
      .select()
      .from(userNotificationsTable)
      .where(
        and(
          eq(userNotificationsTable.userId, user.id),
          eq(userNotificationsTable.tenantId, user.tenantId),
          eq(userNotificationsTable.type, "interview_time_confirmed"),
        ),
      );
    const visible: string[] = [];
    const allowed = new Map<string, boolean>();
    for (const notice of stored) {
      if (!notice.actionUrl?.startsWith("/coordinator?schedule=")) continue;
      const id = new URL(notice.actionUrl, "https://notifications.invalid").searchParams.get(
        "schedule",
      );
      if (!id) continue;
      if (!allowed.has(id)) {
        const row = await confirmationContext(tx, id);
        allowed.set(
          id,
          !!row &&
            (await recipients(tx, row.schedule, row.job)).some(
              (person) => person.id === user.id && person.tenantId === user.tenantId,
            ),
        );
      }
      if (user.status === "active" && allowed.get(id)) visible.push(notice.id);
    }
    return visible;
  });
  return sql`(${userNotificationsTable.type} <> 'interview_time_confirmed' OR ${
    ids.length
      ? sql`${userNotificationsTable.id} IN (${sql.join(
          ids.map((id) => sql`${id}`),
          sql`, `,
        )})`
      : sql`false`
  })`;
}

/** Circular keyset scan revisits failures/unassigned events without starving later pages. */
export async function sweepInterviewConfirmationEvents(
  database: TransactionRunner = dbAdmin,
  cursor = "",
) {
  const batch = await database.transaction((tx) =>
    tx
      .select({ id: candidateActionEventsTable.id })
      .from(candidateActionEventsTable)
      .where(
        and(
          eq(candidateActionEventsTable.eventType, "interview_time_confirmed"),
          gt(candidateActionEventsTable.id, cursor),
        ),
      )
      .orderBy(candidateActionEventsTable.id)
      .limit(100),
  );
  let failed = 0;
  for (const event of batch) {
    try {
      await database.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL lock_timeout = '2s'`);
        await tx.execute(sql`SET LOCAL statement_timeout = '10s'`);
        await processInterviewConfirmationEvent(tx, event.id);
      });
    } catch {
      failed++;
    }
  }
  if (failed) logger.warn({ failed }, "Interview confirmation notifications will retry");
  return batch.length === 100 ? batch[batch.length - 1]!.id : "";
}

export function startInterviewConfirmationNotificationScheduler() {
  let running = false,
    cursor = "";
  const run = async () => {
    if (running) return;
    running = true;
    try {
      cursor = await sweepInterviewConfirmationEvents(dbAdmin, cursor);
    } catch {
      logger.warn("Interview confirmation notification recovery unavailable; will retry");
    } finally {
      running = false;
    }
  };
  void run();
  setInterval(() => void run(), 60_000).unref();
}

/** Native confirmation, actor evidence and in-app notices commit or roll back together.
 * Public booking capabilities establish a native confirmation, not recipient identity.
 * Notifications deliberately contain no candidate identity or historical appointment.
 */
export async function recordInterviewTimeConfirmation(
  tx: Tx,
  schedule: Schedule,
  candidateId: string,
  kind: "confirmed" | "change_requested" | "change_withdrawn" = "confirmed",
) {
  const [context] = await tx
    .select({ job: jobsTable })
    .from(applicationsTable)
    .innerJoin(jobsTable, eq(jobsTable.id, applicationsTable.jobId))
    .innerJoin(candidatesTable, eq(candidatesTable.id, applicationsTable.candidateId))
    .where(
      and(
        eq(applicationsTable.id, schedule.applicationId),
        eq(applicationsTable.candidateId, candidateId),
        or(
          eq(applicationsTable.tenantId, schedule.tenantId),
          eq(jobsTable.tenantId, schedule.tenantId),
        ),
        isNull(candidatesTable.dataErasedAt),
        notInArray(jobsTable.status, [...UNAPPROVED_JOB_STATUSES]),
      ),
    )
    .for("share", { of: [applicationsTable, jobsTable, candidatesTable] });
  if (!context)
    throw new CandidateConfirmationError(409, "This interview changed. Reload before confirming.");
  const payload = {
    scheduleId: schedule.id,
    applicationId: schedule.applicationId,
    scheduledAt: schedule.scheduledAt.toISOString(),
    durationMinutes: schedule.durationMinutes,
    proposalVersion: candidateTimeVersion(schedule),
  };
  // Keep event names literal so the privacy write guard can verify that this
  // shared scheduling path can never emit a recruiter-view event.
  const [event] =
    kind === "confirmed"
      ? await tx
          .insert(candidateActionEventsTable)
          .values({ candidateId, eventType: "interview_time_confirmed", payload })
          .returning({ id: candidateActionEventsTable.id })
      : kind === "change_requested"
        ? await tx
            .insert(candidateActionEventsTable)
            .values({ candidateId, eventType: "interview_time_change_requested", payload })
            .returning({ id: candidateActionEventsTable.id })
        : await tx
            .insert(candidateActionEventsTable)
            .values({ candidateId, eventType: "interview_time_change_withdrawn", payload })
            .returning({ id: candidateActionEventsTable.id });
  if (!event) throw new Error("Interview confirmation event was not persisted");
  if (kind === "confirmed") {
    await processInterviewConfirmationEvent(tx, event.id);
    return;
  }

  const people = await recipients(tx, schedule, context.job);
  if (!people.length) {
    logger.warn(
      { scheduleId: schedule.id },
      "Interview scheduling action without an eligible staff notification recipient",
    );
    return;
  }
  for (const recipient of people) {
    const id = `interview-${kind}:${createHash("sha256")
      .update(JSON.stringify([event.id, recipient.id]))
      .digest("hex")}`;
    await tx
      .insert(userNotificationsTable)
      .values({
        id,
        tenantId: recipient.tenantId,
        userId: recipient.id,
        type:
          kind === "change_requested"
            ? "interview_time_change_requested"
            : "interview_time_change_withdrawn",
        title:
          kind === "change_requested"
            ? "Interview time-change requested"
            : "Interview time-change request withdrawn",
        message:
          kind === "change_requested"
            ? "Review the request in the coordinator. The appointment is unchanged; no calendar invitation was sent."
            : "The candidate withdrew the request. The appointment is unchanged; no calendar invitation was sent.",
        actionUrl: `/coordinator?schedule=${encodeURIComponent(schedule.id)}`,
      })
      .onConflictDoNothing({ target: userNotificationsTable.id });
  }
}
