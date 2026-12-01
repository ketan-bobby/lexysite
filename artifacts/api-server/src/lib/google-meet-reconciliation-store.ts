import { and, eq, sql } from "drizzle-orm";
import {
  dbAdmin,
  interviewCalendarInvitationAttemptsTable as attempts,
  interviewSchedulesTable as schedules,
  applicationsTable as applications,
  candidatesTable as candidates,
} from "@workspace/db";
import { readCandidateMeetRecord } from "./candidate-google-meet-store";
import type { MeetCheck, MeetReconciliationStore } from "./google-meet-reconciliation";
import type { CandidateMeetRecord } from "./candidate-google-meet";

async function saveCheck(
  a: NonNullable<CandidateMeetRecord["attempt"]>,
  check: MeetCheck,
  database: Pick<typeof dbAdmin, "update">,
) {
  const g = a.googleSnapshot;
  if (!g) return false;
  const rows = await database
    .update(attempts)
    .set({
      googleSnapshot: { ...g, remoteCheck: check },
    })
    .where(
      and(
        eq(attempts.scheduleId, a.scheduleId),
        eq(attempts.applicationId, a.applicationId),
        eq(attempts.candidateId, a.candidateId),
        eq(attempts.organizerId, a.organizerId),
        eq(attempts.provider, "google"),
        eq(attempts.status, "accepted"),
        eq(attempts.transactionId, a.transactionId),
        eq(attempts.eventId, a.eventId!),
        sql`${attempts.googleSnapshot} = ${JSON.stringify(g)}::jsonb`,
      ),
    )
    .returning({ id: attempts.scheduleId });
  return rows.length === 1;
}

/** An erased/inaccessible/malformed row must not permanently starve the queue.
 * This may only withhold publication, and cannot overwrite a newer check. */
export async function deferUncheckableGoogleMeet(
  attempt: NonNullable<CandidateMeetRecord["attempt"]>,
  now = Date.now(),
) {
  return saveCheck(
    attempt,
    {
      binding: "",
      checkedAt: new Date(now).toISOString(),
      state: "unavailable",
    },
    dbAdmin,
  );
}

/** Explicit owner-bound private read; not an HTTP or candidate-triggered path. */
export function googleMeetReconciliationStore(
  self: { candidateId: string; userId: string },
  scheduleId: string,
  database: Pick<typeof dbAdmin, "update"> = dbAdmin,
  read = () => readCandidateMeetRecord(self, scheduleId),
): MeetReconciliationStore {
  return {
    read,
    async save(expected, check) {
      const a = expected.attempt,
        g = a?.googleSnapshot;
      if (!a || !g || a.scheduleId !== scheduleId) return false;
      if (a.applicationId !== expected.context.application.id || a.candidateId !== self.candidateId)
        return false;
      return saveCheck(a, check, database);
    },
  };
}

/** Fair oldest-first queue, finite batch and horizon; no event discovery/listing.
 * Saturation or a stopped worker expires publication rather than failing open.
 */
export async function dueGoogleMeetChecks(now: number, limit = 20) {
  return dbAdmin
    .select({
      scheduleId: schedules.id,
      candidateId: candidates.id,
      userId: candidates.userId,
      attempt: attempts,
    })
    .from(attempts)
    .innerJoin(schedules, eq(schedules.id, attempts.scheduleId))
    .innerJoin(applications, eq(applications.id, schedules.applicationId))
    .innerJoin(candidates, eq(candidates.id, applications.candidateId))
    .where(
      and(
        eq(attempts.provider, "google"),
        eq(attempts.status, "accepted"),
        eq(attempts.applicationId, applications.id),
        eq(attempts.candidateId, candidates.id),
        sql`jsonb_typeof(${attempts.googleSnapshot}) = 'object'`,
        eq(schedules.status, "confirmed"),
        sql`${attempts.eventId} IS NOT NULL`,
        sql`${candidates.userId} IS NOT NULL`,
        sql`${schedules.scheduledAt} <= ${new Date(now + 7 * 86400_000)}`,
        sql`${schedules.scheduledAt} + (${schedules.durationMinutes} + 60) * interval '1 minute' > ${new Date(now)}`,
        sql`coalesce(${attempts.googleSnapshot}->'remoteCheck'->>'checkedAt', '') < ${new Date(now - 120_000).toISOString()}`,
      ),
    )
    .orderBy(
      sql`coalesce(${attempts.googleSnapshot}->'remoteCheck'->>'checkedAt', '')`,
      attempts.scheduleId,
    )
    .limit(Math.min(20, Math.max(1, limit)));
}
