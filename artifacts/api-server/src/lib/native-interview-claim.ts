import { and, arrayOverlaps, eq, inArray, ne, or, sql } from "drizzle-orm";
import {
  dbAdmin,
  interviewBookingClaimsTable as claims,
  interviewSchedulesTable as schedules,
  interviewSchedulePanelsTable as panels,
} from "@workspace/db";
import { CandidateConfirmationError } from "./candidate-schedule-confirmation";
import { readSavedPanelMembers } from "./saved-panel-members";

type Tx = Parameters<Parameters<typeof dbAdmin.transaction>[0]>[0];
type Schedule = typeof schedules.$inferSelect;
const unavailable = () =>
  new CandidateConfirmationError(
    409,
    "This time conflicts with another native interview booking. Review another time.",
  );

export async function readNativeBookingPanel(tx: Tx, snapshot: Schedule) {
  if (!snapshot.panelRevision) return null;
  const [panel] = await tx
    .select()
    .from(panels)
    .where(eq(panels.scheduleId, snapshot.id))
    .for("share");
  if (!panel || panel.revision !== snapshot.panelRevision) throw unavailable();
  return readSavedPanelMembers(panel.members).length ? panel : null;
}

/**
 * Provider-free native write boundary. The caller must authorize and lock the
 * schedule first, and update it in this SAME transaction. Use the proposed
 * duration in snapshot. Never use a calendar availability check against a hold
 * being pulled: the hold itself would be mistaken for an unrelated conflict.
 */
export async function claimNativeInterviewTime(
  tx: Tx,
  snapshot: Schedule,
  start: string,
  calendar?: { ownerId: string; mailboxHash?: string | null },
) {
  const panel = await readNativeBookingPanel(tx, snapshot);
  const ownerId = calendar?.ownerId ?? panel?.coordinatorId ?? snapshot.interviewerId;
  if (!ownerId) return;
  const members = panel ? readSavedPanelMembers(panel.members) : [];
  const userIds = members.length ? members.map((m) => m.userId) : [ownerId];
  const bufferMinutes = panel?.bufferMinutes ?? 0;
  if (!Number.isInteger(bufferMinutes) || bufferMinutes < 0 || bufferMinutes > 60)
    throw unavailable();
  const resources = [
    ...new Set([
      ...userIds.map((id) => `owner:${id}`),
      ...members.map((m) =>
        "provider" in m ? `google-subject:${m.subjectHash}` : `mailbox:${m.mailboxHash}`,
      ),
      ...(calendar?.mailboxHash ? [`mailbox:${calendar.mailboxHash}`] : []),
    ]),
  ].sort();
  for (const resource of resources)
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(
      ${"interview-booking:" + resource}, 0))`);
  const from = new Date(Date.parse(start) - bufferMinutes * 60_000);
  const end = new Date(Date.parse(start) + (snapshot.durationMinutes + bufferMinutes) * 60_000);
  const resourcesJson = JSON.stringify(resources);
  const priorBuffer = sql`CASE WHEN ${panels.revision}=${schedules.panelRevision}
    THEN ${panels.bufferMinutes} ELSE coalesce(${claims.bufferMinutes},0) END`;
  const conflicts = await tx
    .select({ id: schedules.id })
    .from(schedules)
    .leftJoin(claims, eq(claims.scheduleId, schedules.id))
    .leftJoin(panels, eq(panels.scheduleId, schedules.id))
    .where(
      and(
        ne(schedules.id, snapshot.id),
        or(
          arrayOverlaps(claims.resources, resources),
          inArray(schedules.interviewerId, userIds),
          sql`(${panels.revision}=${schedules.panelRevision} AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(${panels.members}) AS member
          WHERE ${resourcesJson}::jsonb ? ('owner:' || (member->>'userId'))
            OR ${resourcesJson}::jsonb ? ('mailbox:' || (member->>'mailboxHash'))
            OR ${resourcesJson}::jsonb ? ('google-subject:' || (member->>'subjectHash'))
        ))`,
        ),
        inArray(schedules.status, ["confirmed", "rescheduled"]),
        sql`${schedules.scheduledAt} - ${priorBuffer} * interval '1 minute' < ${end}`,
        sql`${schedules.scheduledAt} + (${schedules.durationMinutes} + ${priorBuffer}) * interval '1 minute' > ${from}`,
      ),
    )
    .limit(1);
  if (conflicts.length) throw unavailable();
  const values = {
    scheduleId: snapshot.id,
    calendarOwnerId: ownerId,
    calendarMailboxHash: calendar?.mailboxHash ?? null,
    resources,
    bufferMinutes,
  };
  await tx.insert(claims).values(values).onConflictDoUpdate({
    target: claims.scheduleId,
    set: values,
  });
}
