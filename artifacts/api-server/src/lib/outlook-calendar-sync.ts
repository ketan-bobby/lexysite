import {
  dbAdmin,
  pool,
  interviewSchedulesTable,
  applicationsTable,
  jobsTable,
  candidatesTable,
  usersTable,
  recruiterMailAccountsTable,
  outlookCalendarSyncUsersTable as users,
  outlookCalendarSyncLinksTable as links,
  interviewCalendarInvitationAttemptsTable as invitations,
  type OutlookCalendarSyncUser,
  type OutlookCalendarSyncLink,
} from "@workspace/db";
import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";
import { calendarStaff } from "./calendar-staff";
import { getMailAccount } from "./recruiter-mail";
import { outlookCalendarRequest } from "./outlook-calendar";
import { visibleSchedule } from "./outlook-calendar-access";
import {
  CalendarError,
  assertCalendarAvailable,
  assertPersonalHold,
  eventView,
  linkedCalendarEvent,
  scheduleBinding,
  type CalendarRequest,
} from "./outlook-calendar-core";
import { decideCalendarSync, readSyncEvent } from "./outlook-calendar-sync-core";
import { scheduleSnapshotPredicate, scheduleVersion } from "./coordinator-schedule-version";
import { isJobApproved } from "./job-approval-gate";
import { logger } from "./logger";
import { createHash } from "node:crypto";
import { claimNativeInterviewTime } from "./native-interview-claim";
import { CandidateConfirmationError } from "./candidate-schedule-confirmation";

/** Session lock spans committed write intents and provider I/O, without a long DB transaction.
 * All hold controls and background workers share it. Connection death releases it. */
export async function withCalendarSyncLock<T>(userId: string, work: () => Promise<T>): Promise<T> {
  const client = await pool.connect();
  const key = `outlook-calendar:${userId}`;
  let locked = false;
  let released = false;
  try {
    const result = await client.query(
      "SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked",
      [key],
    );
    locked = result.rows[0]?.locked === true;
    if (!locked)
      throw new CalendarError(
        409,
        "sync_busy",
        "Outlook synchronization is running. Refresh shortly.",
      );
    return await work();
  } finally {
    if (locked) {
      try {
        await client.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [key]);
      } catch {
        client.release(true);
        released = true;
      }
    }
    if (!released) client.release();
  }
}

async function connection(userId: string, bound?: OutlookCalendarSyncUser) {
  const caller = await calendarStaff(userId);
  const account = await getMailAccount(userId);
  if (!caller.tenantId || !account?.homeAccountId || account.tenantId !== caller.tenantId)
    throw new CalendarError(
      409,
      "mailbox_changed",
      "Your organization or mailbox changed. Background sync is paused.",
    );
  if (
    bound &&
    (bound.tenantId !== caller.tenantId || bound.homeAccountId !== account.homeAccountId)
  )
    throw new CalendarError(
      409,
      "mailbox_changed",
      "Your organization or mailbox changed. Background sync is paused.",
    );
  const request = await outlookCalendarRequest(userId);
  const mailbox = await request<{ id: string }>("/me?$select=id");
  if (!mailbox?.id || (bound && bound.mailboxId !== mailbox.id))
    throw new CalendarError(
      409,
      "mailbox_changed",
      "The connected Microsoft mailbox changed. Background sync is paused.",
    );
  const guarded: CalendarRequest = async (path, init) => {
    const current = await calendarStaff(userId);
    const currentAccount = await getMailAccount(userId);
    if (
      current.tenantId !== caller.tenantId ||
      currentAccount?.tenantId !== account.tenantId ||
      currentAccount?.homeAccountId !== account.homeAccountId ||
      currentAccount?.status !== "connected"
    )
      throw new CalendarError(
        409,
        "mailbox_changed",
        "The mailbox or organization changed during synchronization.",
      );
    return request(path, init);
  };
  return { caller, account, request: guarded, mailboxId: mailbox.id };
}

async function boundConnection(owner: OutlookCalendarSyncUser) {
  const context = await connection(owner.userId, owner);
  return context;
}

export async function calendarSyncStatus(userId: string) {
  const caller = await calendarStaff(userId);
  const [owner] = await dbAdmin.select().from(users).where(eq(users.userId, userId));
  if (!owner || owner.tenantId !== caller.tenantId)
    return {
      enabled: false,
      state: "not_enabled",
      errorCode: null,
      checkedAt: null,
      nextAttemptAt: null,
      links: [],
    };
  const rows = await dbAdmin.select().from(links).where(eq(links.userId, userId));
  // Do not disclose stale cross-tenant schedule IDs after reassignment.
  const visible = [];
  for (const row of rows) {
    try {
      await visibleSchedule(caller, row.scheduleId, false, dbAdmin);
      visible.push({
        scheduleId: row.scheduleId,
        state: row.state,
        errorCode: row.errorCode,
        checkedAt: row.checkedAt?.toISOString() ?? null,
      });
    } catch (error) {
      if (!(error instanceof CalendarError && error.status === 404)) throw error;
    }
  }
  return {
    enabled: owner.enabled,
    state: owner.state,
    errorCode: owner.errorCode,
    checkedAt: owner.checkedAt?.toISOString() ?? null,
    nextAttemptAt: owner.nextAttemptAt.toISOString(),
    links: visible,
  };
}

/** Enable/resume the SAME mailbox only. A changed identity cannot inherit old consent. */
export async function setCalendarSync(userId: string, enabled: boolean) {
  return withCalendarSyncLock(userId, async () => {
    const caller = await calendarStaff(userId);
    const [owner] = await dbAdmin.select().from(users).where(eq(users.userId, userId));
    if (!enabled) {
      // Revocation must work even with expired provider permission or a changed tenant.
      await dbAdmin
        .update(users)
        .set({ enabled: false, state: "paused", errorCode: null })
        .where(eq(users.userId, userId));
      return;
    }
    const context = await connection(userId, owner);
    await dbAdmin
      .insert(users)
      .values({
        userId,
        tenantId: caller.tenantId!,
        mailboxId: context.mailboxId,
        homeAccountId: context.account.homeAccountId!,
      })
      .onConflictDoUpdate({
        target: users.userId,
        set: {
          enabled: true,
          state: "active",
          errorCode: null,
          failures: 0,
          nextAttemptAt: new Date(),
        },
      });
  });
}

/** Deliberate recovery after account/tenant change. Never transfers enrolled holds. */
export async function resetCalendarSyncMailbox(userId: string) {
  return withCalendarSyncLock(userId, async () => {
    const context = await connection(userId);
    await dbAdmin.transaction(async (tx) => {
      await tx
        .update(links)
        .set({ state: "detached", errorCode: "mailbox_changed" })
        .where(
          and(
            eq(links.userId, userId),
            inArray(links.state, ["active", "pending", "paused", "review_required"]),
          ),
        );
      await tx
        .insert(users)
        .values({
          userId,
          tenantId: context.caller.tenantId!,
          mailboxId: context.mailboxId,
          homeAccountId: context.account.homeAccountId!,
          enabled: false,
          state: "paused",
        })
        .onConflictDoUpdate({
          target: users.userId,
          set: {
            tenantId: context.caller.tenantId!,
            mailboxId: context.mailboxId,
            homeAccountId: context.account.homeAccountId!,
            enabled: false,
            state: "paused",
            errorCode: null,
            failures: 0,
            checkedAt: null,
            nextAttemptAt: new Date(),
          },
        });
    });
  });
}

export async function enrollCalendarSchedule(
  userId: string,
  scheduleId: string,
  version: string,
  enabled: boolean,
) {
  return withCalendarSyncLock(userId, async () => {
    const caller = await calendarStaff(userId);
    const { schedule, job } = await visibleSchedule(caller, scheduleId, false, dbAdmin);
    if (scheduleVersion(schedule) !== version)
      throw new CalendarError(
        409,
        "schedule_changed",
        "Refresh the saved schedule before changing synchronization.",
      );
    const [existing] = await dbAdmin.select().from(links).where(eq(links.scheduleId, scheduleId));
    if (existing && existing.userId !== userId)
      throw new CalendarError(
        409,
        "sync_owned_elsewhere",
        "Another organizer owns background sync for this schedule.",
      );
    if (!enabled) {
      if (existing)
        await dbAdmin
          .update(links)
          .set({ state: "paused" })
          .where(and(eq(links.scheduleId, scheduleId), eq(links.userId, userId)));
      return;
    }
    const [owner] = await dbAdmin.select().from(users).where(eq(users.userId, userId));
    if (!owner?.enabled)
      throw new CalendarError(
        409,
        "sync_not_enabled",
        "Enable background sync for your mailbox first.",
      );
    if (
      ["completed", "cancelled"].includes(schedule.status) ||
      schedule.panelRevision ||
      !isJobApproved(job.status)
    )
      throw new CalendarError(
        409,
        "schedule_requires_review",
        "Only approved, open, non-panel personal holds can use background sync.",
      );
    await assertNoInvitation(scheduleId);
    const { request } = await boundConnection(owner);
    const event = await linkedCalendarEvent(
      request,
      scheduleBinding(schedule.tenantId, schedule.id),
    );
    if (!event)
      throw new CalendarError(409, "hold_required", "Add and align a private Outlook hold first.");
    assertPersonalHold(event);
    const verified = await readSyncEvent(
      request,
      event.id,
      scheduleBinding(schedule.tenantId, schedule.id),
    );
    const view = eventView(verified);
    if (
      !verified ||
      !view ||
      view.cancelled ||
      view.start !== schedule.scheduledAt.toISOString() ||
      view.durationMinutes !== schedule.durationMinutes
    )
      throw new CalendarError(
        409,
        "alignment_required",
        "Review both times and use the explicit timing controls to align them before enabling sync.",
      );
    // A tombstoned event is never resurrected by re-enabling. A deliberately new hold can enroll.
    if (existing?.state === "cancelled" && existing.eventId === verified.id)
      throw new CalendarError(
        409,
        "cancelled_binding",
        "This hold was cancelled. Create a new personal hold deliberately.",
      );
    const current = await visibleSchedule(await calendarStaff(userId), scheduleId, false, dbAdmin);
    if (scheduleVersion(current.schedule) !== version)
      throw new CalendarError(
        409,
        "schedule_changed",
        "The schedule changed while checking Outlook. Refresh first.",
      );
    const values = {
      scheduleId,
      userId,
      tenantId: schedule.tenantId,
      eventId: verified.id,
      nativeVersion: version,
      providerRevision: verified["@odata.etag"]!,
      start: view.start,
      durationMinutes: view.durationMinutes,
      state: "active",
      errorCode: null,
      intent: null,
      checkedAt: new Date(),
    };
    await dbAdmin
      .insert(links)
      .values(values)
      .onConflictDoUpdate({ target: links.scheduleId, set: values });
  });
}

async function assertNoInvitation(scheduleId: string) {
  const [attempt] = await dbAdmin
    .select({ id: invitations.scheduleId })
    .from(invitations)
    .where(eq(invitations.scheduleId, scheduleId))
    .limit(1);
  if (attempt)
    throw new CalendarError(
      409,
      "invitation_requires_review",
      "An invitation exists for this interview. Review meeting changes deliberately.",
    );
}

type SyncTx = Parameters<Parameters<typeof dbAdmin.transaction>[0]>[0];
async function lockSchedule(
  tx: SyncTx,
  owner: OutlookCalendarSyncUser,
  scheduleId: string,
  version: string,
) {
  const [schedule] = await tx
    .select()
    .from(interviewSchedulesTable)
    .where(eq(interviewSchedulesTable.id, scheduleId))
    .for("update");
  if (!schedule || scheduleVersion(schedule) !== version || schedule.status === "completed")
    throw new CalendarError(
      409,
      "concurrent_changes",
      "The interview changed during synchronization.",
    );
  // Same schedule lock as controlled invitations; a new send cannot cross this action.
  await tx
    .select({ id: applicationsTable.id })
    .from(applicationsTable)
    .where(eq(applicationsTable.id, schedule.applicationId))
    .for("share");
  const row = await visibleSchedule(await calendarStaff(owner.userId), scheduleId, false, tx);
  await tx
    .select({ id: jobsTable.id })
    .from(jobsTable)
    .where(eq(jobsTable.id, row.job.id))
    .for("share");
  await tx
    .select({ id: candidatesTable.id })
    .from(candidatesTable)
    .where(eq(candidatesTable.id, row.candidate.id))
    .for("share");
  await tx
    .select({ id: usersTable.id })
    .from(usersTable)
    .where(eq(usersTable.id, owner.userId))
    .for("share");
  await tx
    .select({ id: recruiterMailAccountsTable.id })
    .from(recruiterMailAccountsTable)
    .where(eq(recruiterMailAccountsTable.userId, owner.userId))
    .for("share");
  const current = await visibleSchedule(await calendarStaff(owner.userId), scheduleId, false, tx);
  if (!isJobApproved(current.job.status) && current.schedule.status !== "cancelled")
    throw new CalendarError(409, "job_not_approved", "The work order is not approved.");
  await assertNoInvitation(scheduleId);
  return current;
}

async function checkLink(
  owner: OutlookCalendarSyncUser,
  link: OutlookCalendarSyncLink,
  request: CalendarRequest,
) {
  const patch = async (values: Partial<typeof links.$inferInsert>) => {
    await dbAdmin
      .update(links)
      .set({ ...values, checkedAt: new Date() })
      .where(and(eq(links.scheduleId, link.scheduleId), eq(links.userId, owner.userId)));
  };
  try {
    const caller = await calendarStaff(owner.userId);
    const row = await visibleSchedule(caller, link.scheduleId, false, dbAdmin);
    if (row.schedule.tenantId !== link.tenantId || caller.tenantId !== owner.tenantId)
      throw new CalendarError(
        409,
        "authorization_changed",
        "Background sync authorization changed.",
      );
    const { schedule } = row;
    if (schedule.status === "completed") {
      await patch({ state: "completed", intent: null });
      return;
    }
    await assertNoInvitation(schedule.id);
    const binding = scheduleBinding(link.tenantId, link.scheduleId);
    let event = await readSyncEvent(request, link.eventId, binding);
    const nativeVersion = scheduleVersion(schedule);
    const decision = decideCalendarSync(
      link,
      {
        version: nativeVersion,
        start: schedule.scheduledAt.toISOString(),
        durationMinutes: schedule.durationMinutes,
        status: schedule.status,
        approved: isJobApproved(row.job.status),
        panel: Boolean(schedule.panelRevision),
      },
      event,
    );
    if (decision.kind === "review") {
      await patch({ state: "review_required", errorCode: decision.code });
      return;
    }
    if (decision.kind === "completed" || decision.kind === "cancelled") {
      await patch({ state: decision.kind, intent: null, errorCode: null });
      return;
    }
    let currentSchedule = schedule;
    if (decision.kind === "pull" || decision.kind === "cancelNative") {
      // Verify provider revision again before CAS; Graph cannot join a native transaction.
      const latest = await readSyncEvent(request, link.eventId, binding);
      if ((latest?.["@odata.etag"] ?? null) !== (event?.["@odata.etag"] ?? null))
        throw new CalendarError(409, "calendar_changed", "Outlook changed during reconciliation.");
      const updated = await dbAdmin.transaction(async (tx) => {
        await lockSchedule(tx, owner, schedule.id, nativeVersion);
        if (decision.kind === "pull") {
          try {
            await claimNativeInterviewTime(
              tx,
              { ...schedule, durationMinutes: decision.durationMinutes },
              decision.start,
              {
                ownerId: owner.userId,
                mailboxHash: createHash("sha256").update(owner.mailboxId).digest("hex"),
              },
            );
          } catch (error) {
            if (error instanceof CandidateConfirmationError)
              throw new CalendarError(
                409,
                "native_booking_conflict",
                "This Outlook change conflicts with another interview. Review the timing manually.",
              );
            throw error;
          }
        }
        const [saved] = await tx
          .update(interviewSchedulesTable)
          .set(
            decision.kind === "cancelNative"
              ? { status: "cancelled" }
              : {
                  scheduledAt: new Date(decision.start),
                  durationMinutes: decision.durationMinutes,
                  status: "rescheduled",
                },
          )
          .where(scheduleSnapshotPredicate(schedule))
          .returning();
        return saved;
      });
      if (!updated)
        throw new CalendarError(409, "concurrent_changes", "Lexy changed during reconciliation.");
      currentSchedule = updated;
      if (decision.kind === "cancelNative") {
        await patch({
          state: "cancelled",
          intent: null,
          errorCode: null,
          nativeVersion: scheduleVersion(updated),
        });
        return;
      }
    }
    if (decision.kind === "push") {
      const intent = decision.intent;
      if (intent.action === "update") {
        if (Date.parse(intent.start) <= Date.now())
          throw new CalendarError(409, "past_schedule", "Past interviews require human review.");
        await assertCalendarAvailable(
          request,
          intent.start,
          new Date(Date.parse(intent.start) + intent.durationMinutes * 60_000).toISOString(),
          link.eventId,
        );
      }
      // Recheck current authority and native version immediately before committing the intent.
      const fresh = await visibleSchedule(
        await calendarStaff(owner.userId),
        schedule.id,
        false,
        dbAdmin,
      );
      if (scheduleVersion(fresh.schedule) !== nativeVersion)
        throw new CalendarError(409, "concurrent_changes", "Lexy changed during reconciliation.");
      await assertNoInvitation(schedule.id);
      await patch({ state: "pending", intent, errorCode: null });
      const init: RequestInit = {
        method: intent.action === "cancel" ? "DELETE" : "PATCH",
        headers: { "If-Match": event!["@odata.etag"]! },
      };
      if (intent.action === "update")
        init.body = JSON.stringify({
          start: { dateTime: intent.start, timeZone: "UTC" },
          end: {
            dateTime: new Date(
              Date.parse(intent.start) + intent.durationMinutes * 60_000,
            ).toISOString(),
            timeZone: "UTC",
          },
        });
      // No POST, attendee edits, invitations, or resend path exists in this worker.
      await dbAdmin.transaction(async (tx) => {
        await lockSchedule(tx, owner, schedule.id, nativeVersion);
        await request(`/me/events/${encodeURIComponent(link.eventId)}`, init);
      });
      event = await readSyncEvent(request, link.eventId, binding);
      const after = await visibleSchedule(
        await calendarStaff(owner.userId),
        schedule.id,
        false,
        dbAdmin,
      );
      const recovered = decideCalendarSync(
        { ...link, intent },
        {
          version: scheduleVersion(after.schedule),
          start: after.schedule.scheduledAt.toISOString(),
          durationMinutes: after.schedule.durationMinutes,
          status: after.schedule.status,
          approved: isJobApproved(after.job.status),
          panel: Boolean(after.schedule.panelRevision),
        },
        event,
      );
      if (recovered.kind !== "settled" && recovered.kind !== "cancelled") {
        await patch({ state: "review_required", errorCode: "concurrent_changes" });
        return;
      }
      if (recovered.kind === "cancelled") {
        await patch({ state: "cancelled", intent: null, errorCode: null });
        return;
      }
    }
    const view = eventView(event)!;
    await patch({
      state: "active",
      errorCode: null,
      intent: null,
      nativeVersion: scheduleVersion(currentSchedule),
      providerRevision: event!["@odata.etag"]!,
      start: view.start,
      durationMinutes: view.durationMinutes,
    });
  } catch (error) {
    if (error instanceof CalendarError && (error.status === 409 || error.status === 404)) {
      await patch({ state: "review_required", errorCode: error.code });
      return;
    }
    throw error;
  }
}

export async function pollCalendarUser(userId: string) {
  return withCalendarSyncLock(userId, async () => {
    const [owner] = await dbAdmin.select().from(users).where(eq(users.userId, userId));
    if (!owner?.enabled) return;
    try {
      const { request } = await boundConnection(owner);
      const batch = await dbAdmin
        .select()
        .from(links)
        .where(and(eq(links.userId, userId), inArray(links.state, ["active", "pending"])))
        .orderBy(sql`${links.checkedAt} NULLS FIRST`, asc(links.scheduleId))
        .limit(20);
      for (const link of batch) await checkLink(owner, link, request);
      await dbAdmin
        .update(users)
        .set({
          state: "active",
          errorCode: null,
          failures: 0,
          checkedAt: new Date(),
          nextAttemptAt: new Date(Date.now() + 60_000),
        })
        .where(eq(users.userId, userId));
    } catch (error) {
      const code = error instanceof CalendarError ? error.code : "sync_unavailable";
      const blocked = [
        "calendar_reconnect_required",
        "calendar_consent_required",
        "mailbox_changed",
        "unauthenticated",
        "staff_required",
      ].includes(code);
      await dbAdmin
        .update(users)
        .set({
          enabled: !blocked,
          state: blocked ? "reconnect_required" : "retrying",
          errorCode: code,
          failures: owner.failures + 1,
          checkedAt: new Date(),
          nextAttemptAt: new Date(
            Date.now() + Math.min(3_600_000, 60_000 * 2 ** Math.min(owner.failures, 6)),
          ),
        })
        .where(eq(users.userId, userId));
    }
  });
}

export function startOutlookCalendarSyncScheduler() {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const due = await dbAdmin
        .select({ userId: users.userId })
        .from(users)
        .where(and(eq(users.enabled, true), lte(users.nextAttemptAt, new Date())))
        .orderBy(asc(users.nextAttemptAt))
        .limit(25);
      for (const owner of due) {
        try {
          await pollCalendarUser(owner.userId);
        } catch (error) {
          if (!(error instanceof CalendarError && error.code === "sync_busy"))
            logger.warn("[calendar-sync] Poll failed; durable state retained.");
        }
      }
    } catch {
      logger.warn(
        "[calendar-sync] Background synchronization unavailable; check schema and database health.",
      );
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), 30_000);
  timer.unref();
  void tick();
}
