import { pgTable, text, timestamp } from "drizzle-orm/pg-core";

// Server-only (migration 0122): proof that a portal account controls its email.
export const candidateEmailConfirmationsTable = pgTable("candidate_email_confirmations", {
  userId: text("user_id").primaryKey(),
  emailHash: text("email_hash").notNull(),
  confirmedAt: timestamp("confirmed_at", { withTimezone: true }).notNull().defaultNow(),
});
