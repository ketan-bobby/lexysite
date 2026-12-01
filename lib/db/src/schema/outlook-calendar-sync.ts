import { pgTable, text, timestamp, boolean, integer, jsonb, index } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { usersTable } from "./users";
import { interviewSchedulesTable } from "./interviews";

/** Private service state: never returned to candidates or used by the mail poller. */
export const outlookCalendarSyncUsersTable = pgTable(
  "outlook_calendar_sync_users",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    tenantId: text("tenant_id").notNull(),
    mailboxId: text("mailbox_id").notNull(),
    homeAccountId: text("home_account_id").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    state: text("state").notNull().default("active"),
    errorCode: text("error_code"),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    failures: integer("failures").notNull().default(0),
  },
  (t) => [index("outlook_calendar_sync_due_idx").on(t.enabled, t.nextAttemptAt)],
);

export type OutlookSyncIntent = {
  action: "update" | "cancel";
  nativeVersion: string;
  start: string;
  durationMinutes: number;
};
export const outlookCalendarSyncLinksTable = pgTable(
  "outlook_calendar_sync_links",
  {
    // A schedule cannot be automatically driven by two different mailboxes.
    scheduleId: text("schedule_id")
      .primaryKey()
      .references(() => interviewSchedulesTable.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => outlookCalendarSyncUsersTable.userId, { onDelete: "cascade" }),
    tenantId: text("tenant_id").notNull(),
    eventId: text("event_id").notNull(),
    nativeVersion: text("native_version").notNull(),
    providerRevision: text("provider_revision").notNull(),
    start: text("start").notNull(),
    durationMinutes: integer("duration_minutes").notNull(),
    state: text("state").notNull().default("active"),
    errorCode: text("error_code"),
    intent: jsonb("intent").$type<OutlookSyncIntent>(),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
  },
  (t) => [index("outlook_calendar_sync_owner_idx").on(t.userId, t.checkedAt)],
);

export const insertOutlookCalendarSyncUserSchema = createInsertSchema(
  outlookCalendarSyncUsersTable,
);
export const insertOutlookCalendarSyncLinkSchema = createInsertSchema(
  outlookCalendarSyncLinksTable,
);
export type OutlookCalendarSyncUser = typeof outlookCalendarSyncUsersTable.$inferSelect;
export type OutlookCalendarSyncLink = typeof outlookCalendarSyncLinksTable.$inferSelect;
