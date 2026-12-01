import { Router, type IRouter } from "express";
import { db, dbAdmin, interviewSchedulesTable } from "@workspace/db";
import { z } from "zod/v4";
import { getAuthUserId } from "../lib/auth-token";
import { calendarStaff } from "../lib/calendar-staff";
import { isJobApproved } from "../lib/job-approval-gate";
import { outlookCalendarRequest } from "../lib/outlook-calendar";
import {
  CalendarError,
  calendarEvents,
  calendarWindow,
  eventView,
  linkedCalendarEvent,
  scheduleBinding,
  utcInstant,
} from "../lib/outlook-calendar-core";
import { logger } from "../lib/logger";
import { visibleSchedule } from "../lib/outlook-calendar-access";
export { visibleSchedule } from "../lib/outlook-calendar-access";
import {
  applyCalendarAction,
  assertCalendarScheduleCurrent,
} from "../lib/outlook-calendar-operation";
import { scheduleVersion, scheduleSnapshotPredicate } from "../lib/coordinator-schedule-version";
import { assertSavedPanel } from "../lib/interview-schedule-panel";
import {
  withCalendarSyncLock,
  calendarSyncStatus,
  enrollCalendarSchedule,
  setCalendarSync,
  pollCalendarUser,
  resetCalendarSyncMailbox,
} from "../lib/outlook-calendar-sync";
import {
  GetOutlookBackgroundSyncResponse,
  SetOutlookBackgroundSyncBody,
  SetOutlookScheduleSyncBody,
} from "@workspace/api-zod";

const router: IRouter = Router();
const windowInput = z.object({
  start: z.iso.datetime({ offset: true }),
  end: z.iso.datetime({ offset: true }),
});
const actionInput = z
  .object({
    action: z.enum(["create", "update", "pull", "cancel"]),
    confirm: z.literal(true),
    expectedScheduledAt: z.iso.datetime({ offset: true }),
    expectedVersion: z
      .string()
      .regex(/^v1_[0-9a-f]{64}$/)
      .optional(),
  })
  .strict();
// Generated contracts use Zod 3 and do not preserve all strictness/approval rules.
// Validate this boundary separately; never compose Zod 4 nodes into those schemas.
const syncControlInput = z
  .object({
    action: z.enum(["enable", "pause", "check", "reset"]),
    confirm: z.literal(true),
  })
  .strict();
const syncScheduleInput = z
  .object({
    enabled: z.boolean(),
    expectedVersion: z.string().regex(/^v1_[0-9a-f]{64}$/),
    confirm: z.literal(true),
  })
  .strict();

router.use("/outlook-calendar", async (req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    res.locals.calendarCaller = await calendarStaff(getAuthUserId(req));
    next();
  } catch (error) {
    if (error instanceof CalendarError)
      res.status(error.status).json({ error: error.message, code: error.code });
    else next(error);
  }
});

router.get("/outlook-calendar/availability", async (req, res, next) => {
  try {
    const input = windowInput.parse(req.query);
    const window = calendarWindow(input.start, input.end);
    const request = await outlookCalendarRequest(res.locals.calendarCaller.id);
    const events = await calendarEvents(request, window.start, window.end);
    // Return availability, never subjects, bodies, guests, or private-event names.
    const busy = events
      .filter((event) => !event.isCancelled && event.showAs !== "free")
      .map((event) => ({ start: utcInstant(event.start), end: utcInstant(event.end) }));
    res.json({ ...window, busy });
  } catch (error) {
    next(error);
  }
});

router.get("/outlook-calendar/sync", async (_req, res, next) => {
  try {
    res.json(
      GetOutlookBackgroundSyncResponse.parse(
        await calendarSyncStatus(res.locals.calendarCaller.id),
      ),
    );
  } catch (error) {
    next(error);
  }
});

router.post("/outlook-calendar/sync", async (req, res, next) => {
  try {
    const parsed = SetOutlookBackgroundSyncBody.safeParse(req.body);
    if (!parsed.success)
      throw new CalendarError(400, "invalid_input", "Invalid synchronization input.");
    const input = syncControlInput.parse(req.body);
    if (input.confirm !== true)
      throw new CalendarError(400, "confirmation_required", "Confirm the synchronization change.");
    const userId = res.locals.calendarCaller.id;
    if (input.action === "check") await pollCalendarUser(userId);
    else if (input.action === "reset") await resetCalendarSyncMailbox(userId);
    else await setCalendarSync(userId, input.action === "enable");
    res.json(GetOutlookBackgroundSyncResponse.parse(await calendarSyncStatus(userId)));
  } catch (error) {
    next(error);
  }
});

router.post("/outlook-calendar/schedules/:scheduleId/sync", async (req, res, next) => {
  try {
    const parsed = SetOutlookScheduleSyncBody.safeParse(req.body);
    if (!parsed.success)
      throw new CalendarError(400, "invalid_input", "Invalid synchronization input.");
    const input = syncScheduleInput.parse(req.body);
    if (input.confirm !== true)
      throw new CalendarError(400, "confirmation_required", "Confirm the synchronization change.");
    const userId = res.locals.calendarCaller.id;
    await enrollCalendarSchedule(
      userId,
      String(req.params.scheduleId),
      input.expectedVersion,
      input.enabled,
    );
    res.json(GetOutlookBackgroundSyncResponse.parse(await calendarSyncStatus(userId)));
  } catch (error) {
    next(error);
  }
});

router.get("/outlook-calendar/schedules/:scheduleId", async (req, res, next) => {
  try {
    const caller = res.locals.calendarCaller as Awaited<ReturnType<typeof calendarStaff>>;
    const { schedule } = await visibleSchedule(caller, req.params.scheduleId);
    const request = await outlookCalendarRequest(caller.id);
    const event = await linkedCalendarEvent(
      request,
      scheduleBinding(schedule.tenantId, schedule.id),
    );
    res.json({ event: eventView(event), scheduleVersion: scheduleVersion(schedule) });
  } catch (error) {
    next(error);
  }
});

router.post("/outlook-calendar/schedules/:scheduleId", async (req, res, next) => {
  try {
    const input = actionInput.parse(req.body);
    const caller = res.locals.calendarCaller as Awaited<ReturnType<typeof calendarStaff>>;
    const { schedule } = await visibleSchedule(
      caller,
      req.params.scheduleId,
      input.action === "cancel",
    );
    // Reject stale views before resolving tokens or making any Graph request.
    assertCalendarScheduleCurrent(input, schedule);
    const receipt = await withCalendarSyncLock(caller.id, async () => {
      const { schedule, job } = await visibleSchedule(
        await calendarStaff(caller.id),
        String(req.params.scheduleId),
        input.action === "cancel",
      );
      assertCalendarScheduleCurrent(input, schedule);
      const request = await outlookCalendarRequest(caller.id);
      return applyCalendarAction(
        input,
        {
          callerId: caller.id,
          schedule,
          jobTitle: job.title,
          jobApproved: isJobApproved(job.status),
        },
        request,
        async (changes) => {
          if (schedule.panelRevision && changes.scheduledAt) {
            return dbAdmin.transaction(async (tx) => {
              await assertSavedPanel(
                tx,
                schedule,
                changes.scheduledAt!.toISOString(),
                changes.durationMinutes ?? schedule.durationMinutes,
              );
              const [updated] = await tx
                .update(interviewSchedulesTable)
                .set({ ...changes, status: "pending" })
                .where(scheduleSnapshotPredicate(schedule))
                .returning({ id: interviewSchedulesTable.id });
              return Boolean(updated);
            });
          }
          const [updated] = await db
            .update(interviewSchedulesTable)
            .set(changes)
            .where(scheduleSnapshotPredicate(schedule))
            .returning({ id: interviewSchedulesTable.id });
          return Boolean(updated);
        },
      );
    });
    logger.info(
      {
        userId: caller.id,
        scheduleId: schedule.id,
        action: input.action,
        nativeChanged: receipt.nativeChanged,
        remoteChanged: receipt.remoteChanged,
      },
      "[calendar] human calendar action completed",
    );
    res.json(receipt);
  } catch (error) {
    next(error);
  }
});

router.use(
  "/outlook-calendar",
  (
    error: unknown,
    _req: unknown,
    res: import("express").Response,
    next: import("express").NextFunction,
  ) => {
    if (error instanceof z.ZodError) {
      res.status(400).json({ error: "Invalid calendar input.", code: "invalid_input" });
      return;
    }
    if (error instanceof CalendarError) {
      res.status(error.status).json({ error: error.message, code: error.code });
      return;
    }
    next(error);
  },
);

export default router;
