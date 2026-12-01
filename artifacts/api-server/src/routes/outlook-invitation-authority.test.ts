import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";
import { z } from "zod/v4";
import { scheduleVersion } from "../lib/coordinator-schedule-version";
import { CalendarError } from "../lib/outlook-calendar-core";

// Execute the real shared lock/eligibility boundary, not a substitute controller.
// No database, Outlook connection, mailer or application bootstrap is loaded.
const file = new URL("./outlook-candidate-invitations.ts", import.meta.url);
const source = ts.createSourceFile(
  "invitation.ts",
  readFileSync(file, "utf8"),
  ts.ScriptTarget.Latest,
  true,
);
const names = new Set(["eligible", "lockCurrent", "noSend"]);
const code = ts.transpileModule(
  source.statements
    .filter((n) => ts.isFunctionDeclaration(n) && names.has(n.name?.text ?? ""))
    .map((n) => n.getText(source).replace(/^export /, ""))
    .join("\n"),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
).outputText;

function fixture() {
  const caller = { id: "staff", tenantId: "tenant", role: "recruiter", status: "active" };
  const state = { fresh: { ...caller }, assigned: true, locks: [] as string[], reads: 0 };
  const row = {
    schedule: {
      id: "schedule",
      applicationId: "app",
      status: "confirmed",
      type: "technical",
      scheduledAt: new Date("2035-11-01T10:00:00Z"),
      durationMinutes: 30,
    },
    application: { id: "app", stage: "interview" },
    candidate: { id: "candidate", email: "candidate@example.invalid" },
    job: { id: "job", status: "approved" },
  };
  const rows: Record<string, unknown[]> = {
    schedules: [row.schedule],
    applications: [row.application],
    jobs: [row.job],
    candidates: [row.candidate],
    users: [state.fresh],
    roster: [],
  };
  const tx = {
    select: () => ({
      from: (table: string) => ({
        where: () => ({
          for: async (mode: string) => {
            state.locks.push(`${table}:${mode}`);
            return rows[table];
          },
        }),
      }),
    }),
  };
  const boundary = runInNewContext(`${code}\n({ eligible, lockCurrent })`, {
    z,
    CalendarError,
    scheduleVersion,
    eq: () => true,
    interviewSchedulesTable: "schedules",
    applicationsTable: "applications",
    jobsTable: "jobs",
    candidatesTable: "candidates",
    usersTable: "users",
    jobRecruitersTable: "roster",
    isJobApproved: (s: string) => s === "approved",
    calendarStaff: async (_id: string, reader: unknown) => {
      assert.equal(reader, tx, "reload the stored caller in the write transaction");
      assert.ok(state.locks.includes("users:share"));
      if (state.fresh.status !== "active")
        throw new CalendarError(401, "unauthenticated", "Inactive");
      return state.fresh;
    },
    visibleSchedule: async (fresh: unknown, _id: string, cleanup: boolean, reader: unknown) => {
      state.reads++;
      assert.equal(fresh, state.fresh);
      assert.equal(reader, tx, "rebuild scope using the locked transaction");
      assert.equal(cleanup, false);
      if (!state.assigned) throw new CalendarError(404, "schedule_not_found", "Not found");
      return row;
    },
  });
  return {
    state,
    row,
    boundary,
    run: (rescheduled = false) => boundary.lockCurrent(tx, caller, row, false, rescheduled),
  };
}

test("post-lock staff and assignment changes fail closed", async () => {
  for (const mutate of [
    (f: ReturnType<typeof fixture>) => {
      f.state.fresh.status = "suspended";
    },
    (f: ReturnType<typeof fixture>) => {
      f.state.fresh.role = "candidate";
    },
    (f: ReturnType<typeof fixture>) => {
      f.state.fresh.tenantId = "other";
    },
    (f: ReturnType<typeof fixture>) => {
      f.state.assigned = false;
    },
  ]) {
    const f = fixture();
    mutate(f);
    await assert.rejects(f.run());
  }
  const f = fixture();
  assert.equal(await f.run(), f.row);
  assert.ok(f.state.locks.includes("roster:share"));
  assert.equal(f.state.reads, 1);
});

test("only the separate update boundary permits a native reschedule", async () => {
  const f = fixture();
  f.row.schedule.status = "rescheduled";
  assert.throws(() => f.boundary.eligible(f.row));
  await assert.rejects(f.run());
  assert.doesNotThrow(() => f.boundary.eligible(f.row, true));
  assert.equal(await f.run(true), f.row);
  for (const status of ["pending", "cancelled", "completed", "no_show"]) {
    f.row.schedule.status = status;
    await assert.rejects(f.run(true));
  }
  f.row.schedule.status = "rescheduled";
  f.row.schedule.scheduledAt = new Date("2001-01-01");
  await assert.rejects(f.run(true));
});
