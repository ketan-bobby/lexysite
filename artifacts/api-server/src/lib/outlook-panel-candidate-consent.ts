import { and, eq, sql } from "drizzle-orm";
import { candidateActionEventsTable } from "@workspace/db";
import { candidateTimeVersion } from "./candidate-schedule-confirmation";
import { CalendarError } from "./outlook-calendar-core";
import type { PanelSchedule, PanelTx } from "./calendar-panel-access";

/** Staff-set "confirmed" is not candidate agreement to this exact proposal. */
export async function assertPanelCandidateConsent(tx: PanelTx, row: PanelSchedule) {
  const [confirmation] = await tx
    .select({ id: candidateActionEventsTable.id })
    .from(candidateActionEventsTable)
    .where(
      and(
        eq(candidateActionEventsTable.candidateId, row.candidate.id),
        eq(candidateActionEventsTable.eventType, "interview_time_confirmed"),
        sql`${candidateActionEventsTable.payload}->>'scheduleId' = ${row.schedule.id}`,
        sql`${candidateActionEventsTable.payload}->>'applicationId' = ${row.application.id}`,
        sql`${candidateActionEventsTable.payload}->>'proposalVersion' = ${candidateTimeVersion(row.schedule)}`,
      ),
    )
    .limit(1);
  if (!confirmation)
    throw new CalendarError(
      409,
      "candidate_confirmation_required",
      "The candidate must agree to this exact interview proposal before a calendar invitation can be approved. Publish the proposal for candidate confirmation; staff-set confirmed status alone is not consent.",
    );
}
