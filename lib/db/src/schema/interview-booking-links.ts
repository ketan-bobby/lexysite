import { index, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { interviewSchedulesTable } from "./interviews";

// Server-private bearer grants. Never persist the raw token.
export const interviewBookingLinksTable = pgTable("interview_booking_links", {
  scheduleId: text("schedule_id")
    .primaryKey()
    .references(() => interviewSchedulesTable.id, { onDelete: "cascade" }),
  candidateId: text("candidate_id").notNull(),
  applicationId: text("application_id").notNull(),
  proposalVersion: text("proposal_version").notNull(),
  offerVersion: text("offer_version"),
  version: text("version").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  selectedAt: timestamp("selected_at", { withTimezone: true }),
  confirmedVersion: text("confirmed_version"),
  calendarOwnerId: text("calendar_owner_id"),
  calendarMailboxHash: text("calendar_mailbox_hash"),
});

// Survives link expiry/revocation. A capability is not the appointment.
export const interviewBookingClaimsTable = pgTable(
  "interview_booking_claims",
  {
    scheduleId: text("schedule_id")
      .primaryKey()
      .references(() => interviewSchedulesTable.id, { onDelete: "cascade" }),
    calendarOwnerId: text("calendar_owner_id").notNull(),
    calendarMailboxHash: text("calendar_mailbox_hash"),
    resources: text("resources").array().notNull().default([]),
    bufferMinutes: integer("buffer_minutes").notNull().default(0),
  },
  (table) => [
    index("interview_booking_claims_owner_idx").on(table.calendarOwnerId),
    index("interview_booking_claims_mailbox_idx").on(table.calendarMailboxHash),
  ],
);
