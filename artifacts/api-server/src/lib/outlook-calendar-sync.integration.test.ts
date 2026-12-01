import { after, before, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import express from "express";
import { once } from "node:events";
import { GetOutlookBackgroundSyncResponse } from "@workspace/api-zod";
import {
  pool,
  dbAdmin,
  usersTable,
  jobsTable,
  candidatesTable,
  applicationsTable,
  interviewSchedulesTable as schedules,
  recruiterMailAccountsTable as accounts,
  outlookCalendarSyncUsersTable as owners,
  outlookCalendarSyncLinksTable as links,
  interviewCalendarInvitationAttemptsTable as invitations,
  tenantsTable,
  jobRecruitersTable,
  interviewBookingLinksTable as bookingLinks,
  interviewBookingClaimsTable as bookingClaims,
  interviewSchedulePanelsTable as panels,
} from "@workspace/db";
import { getTableConfig, type AnyPgTable } from "drizzle-orm/pg-core";
import { eq, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import {
  CALENDAR_BINDING,
  CalendarError,
  type CalendarRequest,
  type GraphEvent,
} from "./outlook-calendar-core";
import { scheduleBinding } from "./outlook-calendar-core";
import { scheduleVersion } from "./coordinator-schedule-version";
import { CandidateConfirmationError } from "./candidate-schedule-confirmation";

// This test MUST run through scripts/test-outlook-sync-isolated.mjs.
if (!process.env.OUTLOOK_SYNC_FIXTURE_DIRECTORY)
  throw new Error("Disposable Outlook fixture runner required");
let remote: GraphEvent | null;
let mailboxId: string;
let providerFailure: CalendarError | null;
let lostWrite: boolean;
let writes: string[];
let calls: number;
let duringRead: (() => Promise<void>) | null;
let duringWrite: (() => Promise<void>) | null;
let revision = 0;
const start = "2035-01-01T10:00:00.000Z";
const end = "2035-01-01T11:00:00.000Z";
const graph: CalendarRequest = async <T>(path: string, init?: RequestInit): Promise<T> => {
  calls++;
  if (providerFailure) throw providerFailure;
  const url = new URL(path, "https://graph.microsoft.com");
  const pathname = url.pathname.replace(/^\/v1\.0/, "");
  if (pathname === "/me") return { id: mailboxId } as T;
  const method = init?.method ?? "GET";
  if (method === "GET") {
    if (pathname === "/me/calendarView") return { value: [] } as T;
    if (pathname === "/me/events") return { value: remote ? [structuredClone(remote)] : [] } as T;
    if (duringRead) {
      const hook = duringRead;
      duringRead = null;
      await hook();
    }
    if (!remote) throw new CalendarError(502, "calendar_provider_error", "synthetic missing", 404);
    return structuredClone(remote) as T;
  }
  writes.push(method);
  if (duringWrite) await duringWrite();
  assert.notEqual(method, "POST", "worker must never create/recreate an event");
  assert.equal(new Headers(init?.headers).get("If-Match"), remote?.["@odata.etag"]);
  if (method === "DELETE") remote = null;
  else {
    const body = JSON.parse(String(init?.body));
    assert.deepEqual(
      Object.keys(body).sort(),
      ["end", "start"],
      "never touch guests or send invitations",
    );
    remote = { ...remote!, ...body, "@odata.etag": `changed-${++revision}` };
  }
  if (lostWrite) {
    lostWrite = false;
    throw new CalendarError(503, "calendar_request_uncertain", "synthetic lost response");
  }
  return structuredClone(remote) as T;
};
mock.module("./outlook-calendar", { namedExports: { outlookCalendarRequest: async () => graph } });
mock.module("./auth-token", {
  namedExports: {
    getAuthUserId: (req: { headers: Record<string, string> }) =>
      req.headers["x-fixture-user"] ?? null,
  },
});
mock.module("./logger", { namedExports: { logger: { warn() {}, info() {} } } });
const { claimBookingAvailability } = await import("./interview-booking-availability");
const {
  enrollCalendarSchedule,
  setCalendarSync,
  pollCalendarUser,
  calendarSyncStatus,
  withCalendarSyncLock,
} = await import("./outlook-calendar-sync");
const { default: calendarRouter } = await import("../routes/outlook-calendar");

async function createFixtureTable(table: AnyPgTable) {
  const config = getTableConfig(table);
  // Non-sync domain fixtures intentionally omit unrelated constraints; real sync
  // DDL below supplies its actual PK/FKs, defaults, indexes and row-level security.
  const columns = config.columns.map(
    (column) =>
      `"${column.name}" ${column.enumValues ? (column.getSQLType().endsWith("[]") ? "text[]" : "text") : column.getSQLType()}`,
  );
  await pool.query(`CREATE TABLE "${config.name}" (${columns.join(",")})`);
  if (config.columns.some((c) => c.name === "id"))
    await pool.query(`ALTER TABLE "${config.name}" ADD PRIMARY KEY(id)`);
}
before(async () => {
  const check = await pool.query("SHOW data_directory");
  assert.equal(
    check.rows[0].data_directory,
    process.env.OUTLOOK_SYNC_FIXTURE_DIRECTORY,
    "refuse any non-disposable DB",
  );
  for (const table of [
    usersTable,
    tenantsTable,
    jobsTable,
    candidatesTable,
    applicationsTable,
    schedules,
    accounts,
    invitations,
    jobRecruitersTable,
    bookingLinks,
    bookingClaims,
    panels,
  ])
    await createFixtureTable(table);
  await pool.query("ALTER TABLE interview_booking_claims ADD PRIMARY KEY(schedule_id)");
  await pool.query(
    await readFile(
      new URL("../../../../lib/db/drizzle/0119_outlook_calendar_sync.sql", import.meta.url),
      "utf8",
    ),
  );
});
after(async () => {
  await pool.end();
});
beforeEach(async () => {
  await pool.query(
    "TRUNCATE interview_booking_links, interview_booking_claims, interview_schedule_panels, outlook_calendar_sync_links, outlook_calendar_sync_users, interview_calendar_invitation_attempts, recruiter_mail_accounts, interview_schedules, applications, jobs, candidates, users, tenants, job_recruiters CASCADE",
  );
  mailboxId = "mailbox-one";
  providerFailure = null;
  lostWrite = false;
  writes = [];
  calls = 0;
  duringRead = null;
  duringWrite = null;
  await dbAdmin.insert(usersTable).values({
    id: "staff",
    tenantId: "agency",
    role: "tenant_admin",
    status: "active",
    email: "fixture@example.test",
    name: "Fixture",
    passwordHash: "synthetic-not-a-password",
  });
  await dbAdmin
    .insert(tenantsTable)
    .values({ id: "agency", name: "Fixture agency", slug: "fixture-agency" });
  await dbAdmin
    .insert(tenantsTable)
    .values({ id: "client", parentId: "agency", name: "Fixture client", slug: "fixture-client" });
  await dbAdmin.insert(jobsTable).values({
    id: "job",
    tenantId: "client",
    title: "Synthetic role",
    status: "active",
    description: "Synthetic fixture",
  });
  await dbAdmin.insert(candidatesTable).values({
    id: "candidate",
    tenantId: "client",
    firstName: "Synthetic",
    lastName: "Fixture",
    email: "candidate@example.test",
    pool: "tenant",
  });
  await dbAdmin
    .insert(applicationsTable)
    .values({ id: "app", tenantId: "client", jobId: "job", candidateId: "candidate" });
  await dbAdmin.insert(schedules).values({
    id: "schedule",
    tenantId: "client",
    applicationId: "app",
    interviewerId: "staff",
    scheduledAt: new Date(start),
    durationMinutes: 60,
    status: "confirmed",
    type: "video",
  });
  await dbAdmin.insert(accounts).values({
    id: "account",
    userId: "staff",
    tenantId: "agency",
    homeAccountId: "home-one",
    status: "connected",
    scopes: "Mail.Read Mail.Send Calendars.ReadWrite",
  });
  remote = {
    id: "immutable-event",
    "@odata.etag": "etag-one",
    isOrganizer: true,
    attendees: [],
    type: "singleInstance",
    start: { dateTime: start, timeZone: "UTC" },
    end: { dateTime: end, timeZone: "UTC" },
    singleValueExtendedProperties: [
      { id: CALENDAR_BINDING, value: scheduleBinding("client", "schedule") },
    ],
  };
});
async function schedule() {
  const [row] = await dbAdmin.select().from(schedules).where(eq(schedules.id, "schedule"));
  return row;
}
async function link() {
  const [row] = await dbAdmin.select().from(links);
  return row;
}
async function enroll() {
  await setCalendarSync("staff", true);
  await enrollCalendarSchedule("staff", "schedule", scheduleVersion(await schedule()), true);
}
function moveRemote() {
  remote = {
    ...remote!,
    "@odata.etag": "provider-move",
    start: { dateTime: "2035-01-02T10:00:00Z", timeZone: "UTC" },
    end: { dateTime: "2035-01-02T11:00:00Z", timeZone: "UTC" },
  };
}

async function candidateProposal() {
  await dbAdmin.insert(candidatesTable).values({
    id: "booking-candidate",
    tenantId: "client",
    firstName: "Synthetic",
    lastName: "Booking candidate",
    email: "booking@example.invalid",
    pool: "tenant",
  });
  await dbAdmin.insert(applicationsTable).values({
    id: "booking-app",
    tenantId: "client",
    jobId: "job",
    candidateId: "booking-candidate",
  });
  const [proposal] = await dbAdmin
    .insert(schedules)
    .values({
      id: "candidate-proposal",
      tenantId: "client",
      applicationId: "booking-app",
      interviewerId: "staff",
      scheduledAt: new Date("2035-01-02T10:00:00Z"),
      durationMinutes: 60,
      status: "pending",
      type: "video",
    })
    .returning();
  await dbAdmin.insert(bookingLinks).values({
    scheduleId: proposal.id,
    candidateId: "booking-candidate",
    applicationId: "booking-app",
    proposalVersion: "synthetic-proposal",
    version: "synthetic-link",
    tokenHash: "synthetic-token-hash",
    expiresAt: new Date("2034-01-01T00:00:00Z"),
    calendarOwnerId: "staff",
    calendarMailboxHash: createHash("sha256").update(mailboxId).digest("hex"),
  });
  return proposal;
}

async function confirmCandidate(
  proposal: typeof schedules.$inferSelect,
  held?: (pid: number) => Promise<void>,
) {
  // Actual candidate claim boundary and DB write; HTTP capability authorization
  // and event/notice atomicity are covered by the candidate PostgreSQL suite.
  return dbAdmin.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(schedules)
      .where(eq(schedules.id, proposal.id))
      .for("update");
    await claimBookingAvailability(
      tx,
      {
        schedule: current,
        jobId: "job",
        jobTenantId: "client",
      },
      current.scheduledAt.toISOString(),
    );
    const pid = await tx.execute(sql`SELECT pg_backend_pid() AS pid`);
    await held?.(Number(pid.rows[0].pid));
    await tx.update(schedules).set({ status: "confirmed" }).where(eq(schedules.id, proposal.id));
  });
}

test("a candidate booking claim blocks a conflicting Outlook pull for human review without provider writes", async () => {
  await enroll();
  const candidate = await candidateProposal();
  await confirmCandidate(candidate);
  moveRemote();
  await pollCalendarUser("staff");
  assert.equal((await schedule()).scheduledAt.toISOString(), start);
  assert.equal((await link()).state, "review_required");
  assert.equal((await link()).errorCode, "native_booking_conflict");
  assert.deepEqual(writes, []);
});

test("a provider pull waits on the candidate participant claim and cannot race into the booked slot", async () => {
  await enroll();
  const candidate = await candidateProposal();
  moveRemote();
  let release!: () => void;
  let ready!: (pid: number) => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const claimed = new Promise<number>((resolve) => {
    ready = resolve;
  });
  const confirmation = confirmCandidate(candidate, async (pid) => {
    ready(pid);
    await wait;
  });
  const blocker = await claimed;
  const polling = pollCalendarUser("staff");
  try {
    const deadline = Date.now() + 8000;
    let blocked = false;
    while (Date.now() < deadline) {
      const result = await pool.query(
        "SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))) AS blocked",
        [blocker],
      );
      if (result.rows[0].blocked === true) {
        blocked = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(blocked, true, "Background pull must share the candidate's participant lock");
  } finally {
    release();
    await Promise.all([confirmation, polling]);
  }
  assert.equal((await schedule()).scheduledAt.toISOString(), start);
  assert.equal((await link()).errorCode, "native_booking_conflict");
  assert.deepEqual(writes, []);
});

test("a successful provider pull retains its native claim against a later candidate confirmation", async () => {
  await enroll();
  const candidate = await candidateProposal();
  moveRemote();
  await pollCalendarUser("staff");
  assert.equal((await schedule()).scheduledAt.toISOString(), "2035-01-02T10:00:00.000Z");
  await assert.rejects(
    confirmCandidate(candidate),
    (e: unknown) => e instanceof CandidateConfirmationError && e.status === 409,
  );
  const [pending] = await dbAdmin.select().from(schedules).where(eq(schedules.id, candidate.id));
  assert.equal(pending.status, "pending");
  assert.deepEqual(writes, []);
});
test("cross-child-tenant enrollment, background pull and replay survive service calls without a native duplicate", async () => {
  await enroll();
  assert.equal((await calendarSyncStatus("staff")).links.length, 1);
  moveRemote();
  await pollCalendarUser("staff");
  assert.equal((await schedule()).scheduledAt.toISOString(), "2035-01-02T10:00:00.000Z");
  const saved = await link();
  await pollCalendarUser("staff");
  assert.equal((await link()).nativeVersion, saved.nativeVersion);
  assert.deepEqual(writes, []);
});
test("native timing pushes conditionally and a lost response recovers without another write", async () => {
  await enroll();
  await dbAdmin.update(schedules).set({ scheduledAt: new Date("2035-01-03T10:00:00Z") });
  lostWrite = true;
  await pollCalendarUser("staff");
  assert.equal((await link()).state, "pending");
  assert.ok((await link()).intent);
  // A fresh OS process has no access to this module's in-memory baseline.
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        "--experimental-test-module-mocks",
        "--import",
        "../../scripts/test-egress-guard.mjs",
        "--import",
        "tsx",
        "src/test-fixtures/outlook-sync-recovery-worker.ts",
      ],
      {
        cwd: process.cwd(),
        env: { ...process.env, OUTLOOK_SYNC_FIXTURE_EVENT: JSON.stringify(remote) },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`Restarted recovery failed: ${output}`)),
    );
  });
  assert.equal((await link()).state, "active");
  assert.equal((await link()).intent, null);
  assert.deepEqual(writes, ["PATCH"]);
});
test("an uncertain unaccepted provider write stops for review instead of retrying", async () => {
  await enroll();
  await dbAdmin.update(schedules).set({ scheduledAt: new Date("2035-01-03T10:00:00Z") });
  duringWrite = async () => {
    throw new CalendarError(503, "calendar_request_uncertain", "synthetic interrupted request");
  };
  await pollCalendarUser("staff");
  assert.equal((await link()).state, "pending");
  duringWrite = null;
  await pollCalendarUser("staff");
  assert.equal((await link()).state, "review_required");
  assert.equal((await link()).errorCode, "uncertain_write");
  await pollCalendarUser("staff");
  assert.deepEqual(writes, ["PATCH"]);
});
test("provider deletion leaves a durable cancellation tombstone; retries cannot recreate it", async () => {
  await enroll();
  remote = null;
  await pollCalendarUser("staff");
  assert.equal((await schedule()).status, "cancelled");
  assert.equal((await link()).state, "cancelled");
  await pollCalendarUser("staff");
  assert.deepEqual(writes, []);
});
test("native cancellation deletes only once and retains a tombstone", async () => {
  await enroll();
  await dbAdmin.update(schedules).set({ status: "cancelled" });
  await pollCalendarUser("staff");
  await pollCalendarUser("staff");
  assert.equal((await link()).state, "cancelled");
  assert.deepEqual(writes, ["DELETE"]);
});
test("concurrent native and provider edits stop without overwriting either side", async () => {
  await enroll();
  moveRemote();
  await dbAdmin.update(schedules).set({ scheduledAt: new Date("2035-01-03T10:00:00Z") });
  await pollCalendarUser("staff");
  assert.equal((await link()).errorCode, "concurrent_changes");
  assert.equal((await schedule()).scheduledAt.toISOString(), "2035-01-03T10:00:00.000Z");
  assert.deepEqual(writes, []);
});
test("completed interviews are not overwritten or pushed", async () => {
  await enroll();
  moveRemote();
  await dbAdmin.update(schedules).set({ status: "completed" });
  await pollCalendarUser("staff");
  assert.equal((await schedule()).scheduledAt.toISOString(), start);
  assert.equal((await link()).state, "completed");
  assert.deepEqual(writes, []);
});
test("completion racing a provider pull wins the full-snapshot comparison", async () => {
  await enroll();
  moveRemote();
  duringRead = async () => {
    await dbAdmin.update(schedules).set({ status: "completed" });
  };
  await pollCalendarUser("staff");
  assert.equal((await schedule()).status, "completed");
  assert.equal((await schedule()).scheduledAt.toISOString(), start);
  assert.deepEqual(writes, []);
});
test("native edits cannot cross the schedule lock while a provider write is in flight", async () => {
  await enroll();
  await dbAdmin.update(schedules).set({ scheduledAt: new Date("2035-01-03T10:00:00Z") });
  let finished = false;
  let completion: Promise<unknown> | undefined;
  duringWrite = async () => {
    completion = dbAdmin
      .update(schedules)
      .set({ status: "completed" })
      .then(() => {
        finished = true;
      });
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(finished, false, "native completion waits for bounded provider mutation");
  };
  await pollCalendarUser("staff");
  await completion;
  assert.equal((await schedule()).status, "completed");
  assert.deepEqual(writes, ["PATCH"]);
});
test("new guests or recurrence require review without provider mutation or native pull", async () => {
  for (const change of [{ attendees: [{}] }, { type: "seriesMaster" }]) {
    if (!(await link())) await enroll();
    await dbAdmin.update(links).set({ state: "active" });
    remote = { ...remote!, attendees: [], type: "singleInstance", ...change };
    moveRemote();
    await pollCalendarUser("staff");
    assert.equal((await link()).state, "review_required");
    assert.equal((await schedule()).scheduledAt.toISOString(), start);
    assert.deepEqual(writes, []);
  }
});
test("permission loss stops background polling but never changes mail connection health", async () => {
  await enroll();
  providerFailure = new CalendarError(502, "calendar_reconnect_required", "synthetic denied", 403);
  await pollCalendarUser("staff");
  const [owner] = await dbAdmin.select().from(owners);
  assert.equal(owner.enabled, false);
  assert.equal(owner.state, "reconnect_required");
  const [account] = await dbAdmin.select().from(accounts);
  assert.equal(account.status, "connected");
  providerFailure = null;
  await setCalendarSync("staff", true);
  assert.equal((await calendarSyncStatus("staff")).enabled, true);
});
test("throttling schedules a bounded retry, never a cancellation or free slot", async () => {
  await enroll();
  providerFailure = new CalendarError(429, "calendar_provider_error", "synthetic throttle", 429);
  await pollCalendarUser("staff");
  const status = await calendarSyncStatus("staff");
  assert.equal(status.state, "retrying");
  assert.equal(status.enabled, true);
  assert.ok(Date.parse(status.nextAttemptAt!) > Date.now());
  assert.equal((await schedule()).status, "confirmed");
});
test("mailbox changes and tenant changes cannot inherit background authority", async () => {
  await enroll();
  mailboxId = "other-mailbox";
  await pollCalendarUser("staff");
  assert.equal((await calendarSyncStatus("staff")).enabled, false);
  await assert.rejects(
    setCalendarSync("staff", true),
    (e: unknown) => e instanceof CalendarError && e.code === "mailbox_changed",
  );
  await dbAdmin.update(usersTable).set({ tenantId: "elsewhere" }).where(eq(usersTable.id, "staff"));
  assert.equal((await calendarSyncStatus("staff")).links.length, 0);
  await setCalendarSync("staff", false);
  assert.deepEqual(writes, []);
});
test("explicit mailbox reset detaches old holds and never transfers active consent", async () => {
  await enroll();
  mailboxId = "other-mailbox";
  const { resetCalendarSyncMailbox } = await import("./outlook-calendar-sync");
  await resetCalendarSyncMailbox("staff");
  assert.equal((await link()).state, "detached");
  assert.equal((await calendarSyncStatus("staff")).enabled, false);
  await setCalendarSync("staff", true);
  await pollCalendarUser("staff");
  assert.deepEqual(writes, []);
});
test("revoked interviewer assignment stops provider access to that hold", async () => {
  await enroll();
  await dbAdmin.update(schedules).set({ interviewerId: "someone-else" });
  const before = calls;
  moveRemote();
  await pollCalendarUser("staff");
  assert.equal(
    calls,
    before + 1,
    "only own mailbox identity is checked; the unauthorized event is not read",
  );
  assert.equal((await link()).state, "review_required");
  assert.deepEqual(writes, []);
  assert.equal((await calendarSyncStatus("staff")).links.length, 0);
});
test("controlled invitation attempts prevent background meeting changes", async () => {
  await enroll();
  await pool.query(
    "INSERT INTO interview_calendar_invitation_attempts(schedule_id, organizer_id, status) VALUES ('schedule','staff','attempted')",
  );
  moveRemote();
  await pollCalendarUser("staff");
  assert.equal((await link()).errorCode, "invitation_requires_review");
  assert.equal((await schedule()).scheduledAt.toISOString(), start);
  assert.deepEqual(writes, []);
});
test("another replica cannot run the same mailbox while the durable intent owner holds its lock", async () => {
  await enroll();
  await withCalendarSyncLock("staff", async () => {
    await assert.rejects(
      pollCalendarUser("staff"),
      (e: unknown) => e instanceof CalendarError && e.code === "sync_busy",
    );
  });
  await pollCalendarUser("staff");
  assert.equal((await link()).state, "active");
});
test("actual sync schema denies ordinary request-role reads without widening RLS", async () => {
  await enroll();
  await pool.query(
    "CREATE ROLE outlook_untrusted_fixture; GRANT USAGE ON SCHEMA public TO outlook_untrusted_fixture; GRANT SELECT ON outlook_calendar_sync_users, outlook_calendar_sync_links TO outlook_untrusted_fixture",
  );
  const client = await pool.connect();
  try {
    await client.query("BEGIN; SET LOCAL ROLE outlook_untrusted_fixture");
    assert.equal((await client.query("SELECT * FROM outlook_calendar_sync_users")).rows.length, 0);
    assert.equal((await client.query("SELECT * FROM outlook_calendar_sync_links")).rows.length, 0);
    await client.query("ROLLBACK");
  } finally {
    client.release();
  }
});
test("HTTP recovery controls require active stored staff, confirmation and the displayed schedule revision", async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", calendarRouter);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}/api/outlook-calendar`;
  const post = (path: string, body: unknown) =>
    fetch(`${base}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-fixture-user": "staff" },
      body: JSON.stringify(body),
    });
  try {
    assert.equal((await fetch(`${base}/sync`)).status, 401);
    await dbAdmin.update(usersTable).set({ role: "candidate" }).where(eq(usersTable.id, "staff"));
    assert.equal((await post("/sync", { action: "enable", confirm: true })).status, 403);
    await dbAdmin
      .update(usersTable)
      .set({ role: "tenant_admin" })
      .where(eq(usersTable.id, "staff"));
    assert.equal((await post("/sync", { action: "enable", confirm: false })).status, 400);
    assert.equal((await post("/sync", { action: "enable" })).status, 400);
    assert.equal(
      (await post("/sync", { action: "enable", confirm: true, userId: "other" })).status,
      400,
    );
    assert.equal((await post("/sync", { action: "enable", confirm: true })).status, 200);
    const version = scheduleVersion(await schedule());
    assert.equal(
      (
        await post("/schedules/schedule/sync", {
          enabled: true,
          confirm: true,
          expectedVersion: `v1_${"0".repeat(64)}`,
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await post("/schedules/schedule/sync", {
          enabled: true,
          confirm: true,
          expectedVersion: version,
        })
      ).status,
      200,
    );
    const status = GetOutlookBackgroundSyncResponse.parse(
      await (await fetch(`${base}/sync`, { headers: { "x-fixture-user": "staff" } })).json(),
    );
    assert.deepEqual(Object.keys(status.links[0]).sort(), [
      "checkedAt",
      "errorCode",
      "scheduleId",
      "state",
    ]);
    assert.equal((await post("/sync", { action: "pause", confirm: true })).status, 200);
    assert.equal((await calendarSyncStatus("staff")).enabled, false);
    assert.deepEqual(writes, []);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});
