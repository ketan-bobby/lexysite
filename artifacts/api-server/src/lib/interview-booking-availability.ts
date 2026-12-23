import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import {
  dbAdmin,
  interviewBookingLinksTable as links,
  interviewSchedulesTable as schedules,
  usersTable,
} from "@workspace/db";
import {
  CalendarError,
  calendarEvents,
  utcInstant,
  type CalendarRequest,
} from "./outlook-calendar-core";
import { outlookCalendarRequest } from "./outlook-calendar";
import { calendarStaff } from "./calendar-staff";
import { getDataScopeTenantIds } from "./tenantUtils";
import { recruiterOwnsResource } from "./ownership";
import { UNCHECKED_CALENDAR } from "./interview-booking-link";
import { CandidateConfirmationError } from "./candidate-schedule-confirmation";
import {
  claimNativeInterviewTime,
  readNativeBookingPanel as bookingPanel,
} from "./native-interview-claim";
import {
  assertPanelCoordinator,
  assertPanelConfirmation,
  lockPanelSchedule,
} from "./interview-schedule-panel";

type Tx = Parameters<Parameters<typeof dbAdmin.transaction>[0]>[0];
type Schedule = typeof schedules.$inferSelect;
const unavailable = () =>
  new CandidateConfirmationError(
    409,
    "This time cannot be booked. Ask your recruiter to review availability and issue a fresh link.",
  );

export async function bookingMailbox(request: CalendarRequest) {
  const identity = await request<{ id?: unknown }>("/me?$select=id");
  if (!identity || typeof identity.id !== "string" || !identity.id.trim()) throw unavailable();
  return createHash("sha256").update(identity.id).digest("hex");
}

export async function assertBookingOwner(
  tx: Tx,
  ownerId: string,
  row: { schedule: Schedule; jobId: string; jobTenantId: string },
) {
  await tx.select().from(usersTable).where(eq(usersTable.id, ownerId)).for("share");
  const caller = await calendarStaff(ownerId, tx);
  const panel = await bookingPanel(tx, row.schedule);
  if (panel) {
    if (panel.coordinatorId !== caller.id) throw unavailable();
    await assertPanelCoordinator(caller, await lockPanelSchedule(tx, row.schedule.id), tx);
    return;
  }
  // The caller's job scope is independent of the schedule/application dual-
  // tenant relationship already checked at the owner-scoped read boundary.
  const allowed = await getDataScopeTenantIds(caller, tx);
  const ownsJob = await recruiterOwnsResource(caller, { kind: "jobId", value: row.jobId }, tx);
  if (
    (allowed !== null && !allowed.includes(row.jobTenantId)) ||
    !ownsJob ||
    (row.schedule.interviewerId !== null && row.schedule.interviewerId !== caller.id) ||
    (["interviewer", "hiring_manager"].includes(caller.role) &&
      row.schedule.interviewerId !== caller.id)
  )
    throw unavailable();
}

export async function reviewBookingCalendar(
  tx: Tx,
  ownerId: string,
  row: { schedule: Schedule; jobId: string; jobTenantId: string },
  startsAt: string[],
) {
  await assertBookingOwner(tx, ownerId, row);
  // Preserve the previously reviewed provider-specific panel path (including
  // Google). A Google panel must not suddenly require an Outlook connection.
  if (await bookingPanel(tx, row.schedule)) {
    for (const start of startsAt) await assertPanelConfirmation(tx, row.schedule, start);
    return null;
  }
  const request = await outlookCalendarRequest(ownerId);
  const hash = await bookingMailbox(request);
  for (const start of startsAt)
    await assertBookingFree(request, start, row.schedule.durationMinutes);
  if ((await bookingMailbox(request)) !== hash) throw unavailable();
  return hash;
}

/** Read-only Graph boundary: unknown/malformed availability is never free. */
export async function assertBookingFree(
  request: CalendarRequest,
  start: string,
  durationMinutes: number,
) {
  const a = Date.parse(start),
    b = a + durationMinutes * 60_000;
  const events = await calendarEvents(request, start, new Date(b).toISOString());
  for (const event of events) {
    if (!event || typeof event !== "object") throw unavailable();
    if (event.isCancelled === true || event.showAs === "free") continue;
    const from = Date.parse(utcInstant(event.start)),
      to = Date.parse(utcInstant(event.end));
    if (to <= from) throw unavailable();
    if (from < b && to > a) throw unavailable();
  }
}

/**
 * Called inside the schedule transaction by every candidate acceptance path.
 * Participant/calendar locks serialize different links, not just clicks on one.
 * Claims remain after revocation; cancelled/rescheduled native rows release the old time.
 * No provider mutation or attendee contact is permitted here.
 */
export async function claimBookingAvailability(
  tx: Tx,
  row: { schedule: Schedule; jobId: string; jobTenantId: string },
  start: string,
) {
  const [grant] = await tx.select().from(links).where(eq(links.scheduleId, row.schedule.id));
  if (grant && !grant.calendarOwnerId) throw unavailable();
  if (grant?.calendarMailboxHash === UNCHECKED_CALENDAR) {
    // Lexy's own double-booking guard still applies; no calendar is read.
    await claimNativeInterviewTime(tx, row.schedule, start, {
      ownerId: row.schedule.interviewerId ?? grant.calendarOwnerId!,
      mailboxHash: null,
    });
    return;
  }
  await claimNativeInterviewTime(
    tx,
    row.schedule,
    start,
    grant?.calendarOwnerId
      ? { ownerId: grant.calendarOwnerId, mailboxHash: grant.calendarMailboxHash }
      : undefined,
  );
  if (!grant?.calendarOwnerId) return;
  const ownerId = grant.calendarOwnerId;
  await assertBookingOwner(tx, ownerId, row);
  try {
    if (grant?.calendarMailboxHash) {
      if (await bookingPanel(tx, row.schedule)) throw unavailable();
      const request = await outlookCalendarRequest(ownerId);
      if ((await bookingMailbox(request)) !== grant.calendarMailboxHash) throw unavailable();
      await assertBookingFree(request, start, row.schedule.durationMinutes);
      // Reject account switches observed during the bounded read as well.
      if ((await bookingMailbox(request)) !== grant.calendarMailboxHash) throw unavailable();
    } else if (grant) {
      if (!(await bookingPanel(tx, row.schedule))) throw unavailable();
      // The shared acceptance boundary rechecks the complete saved panel.
    }
  } catch (error) {
    if (error instanceof CandidateConfirmationError) throw error;
    throw new CandidateConfirmationError(
      error instanceof CalendarError && error.status < 500 ? 409 : 503,
      "Availability could not be verified. Nothing was booked or emailed. Try again later or contact your recruiter.",
    );
  }
}
