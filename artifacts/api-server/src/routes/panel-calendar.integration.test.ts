import assert from "node:assert/strict";
import { after, before, beforeEach, mock, test } from "node:test";
import { readFile } from "node:fs/promises";
import { once } from "node:events";
import express from "express";
import { getTableConfig, type AnyPgTable } from "drizzle-orm/pg-core";
import { eq, sql } from "drizzle-orm";
import {
  pool,
  dbAdmin,
  usersTable,
  tenantsTable,
  jobsTable,
  jobRecruitersTable,
  candidatesTable,
  applicationsTable,
  interviewSchedulesTable as schedules,
  calendarPanelConsentsTable as consents,
  calendarWorkingHoursTable as hours,
  recruiterAdminClientsTable,
  recruiterManagersTable,
} from "@workspace/db";
import { CalendarError, type CalendarRequest, type GraphEvent } from "../lib/outlook-calendar-core";
import { scheduleVersion } from "../lib/coordinator-schedule-version";
import type {
  PanelTimeSearchResult as PanelTimeSearchModel,
  SchedulePanelMembers,
  SavedSchedulePanel,
} from "@workspace/api-zod";

// HTTP JSON carries ISO strings, not the generated model's in-memory Dates.
type PanelTimeSearchResult = Omit<PanelTimeSearchModel, "slots"> & {
  slots: Array<{ start: string; end: string }>;
};

// Run only with the disposable database runner. No production/dev DB, Microsoft
// credentials, AI providers, mailers or application bootstrap are used.
if (!process.env.OUTLOOK_PANEL_FIXTURE_DIRECTORY)
  throw new Error("Disposable Outlook panel fixture runner required");

const start = "2035-11-01T09:00:00Z";
const end = "2035-11-01T12:00:00Z";
let calls: Array<{ userId: string; path: string }>;
let disconnected: Set<string>;
let pages: Map<string, unknown>;
let duringRead: (() => Promise<void>) | null;
const mailbox = (id: string) => `fixture-mailbox-${id}`;
mock.module("../lib/outlook-calendar", {
  namedExports: {
    outlookCalendarRequest: async (userId: string): Promise<CalendarRequest> => {
      if (disconnected.has(userId))
        throw new CalendarError(409, "calendar_consent_required", "Calendar consent required.");
      return async <T>(path: string, init?: RequestInit): Promise<T> => {
        assert.equal(init, undefined, "availability must never mutate Microsoft calendars");
        calls.push({ userId, path });
        const url = new URL(path, "https://graph.microsoft.com");
        if (url.pathname === "/me") return { id: mailbox(userId) } as T;
        if (duringRead) {
          const hook = duringRead;
          duringRead = null;
          await hook();
        }
        const page = pages.get(userId) ?? { value: [] };
        if (page instanceof Error) throw page;
        return structuredClone(page) as T;
      };
    },
  },
});
mock.module("../lib/auth-token", {
  namedExports: {
    getAuthUserId: (req: { headers: Record<string, string> }) =>
      req.headers["x-fixture-user"] ?? null,
  },
});
const { default: router } = await import("./panel-calendar");
const { default: savedPanelRouter } = await import("./schedule-panel");
const { default: workingHoursRouter } = await import("./calendar-working-hours");
const { mailboxHash } = await import("../lib/calendar-panel-access");
const { calendarStaff } = await import("../lib/calendar-staff");
const { visibleSchedule } = await import("../lib/outlook-calendar-access");
const { lockCurrent } = await import("./outlook-candidate-invitations");
const app = express().use(express.json()).use(router).use(workingHoursRouter).use(savedPanelRouter);
let server: ReturnType<typeof app.listen>;
let url: string;

async function createFixtureTable(table: AnyPgTable) {
  const config = getTableConfig(table);
  const columns = config.columns.map(
    (column) =>
      `"${column.name}" ${
        column.enumValues
          ? column.getSQLType().endsWith("[]")
            ? "text[]"
            : "text"
          : column.getSQLType()
      }`,
  );
  await pool.query(`CREATE TABLE "${config.name}" (${columns.join(",")})`);
  if (config.columns.some((c) => c.name === "id"))
    await pool.query(`ALTER TABLE "${config.name}" ADD PRIMARY KEY(id)`);
}
before(async () => {
  assert.equal(
    (await pool.query("SHOW data_directory")).rows[0].data_directory,
    process.env.OUTLOOK_PANEL_FIXTURE_DIRECTORY,
    "refuse any non-disposable database",
  );
  for (const table of [
    usersTable,
    tenantsTable,
    jobsTable,
    jobRecruitersTable,
    candidatesTable,
    applicationsTable,
    schedules,
    recruiterAdminClientsTable,
    recruiterManagersTable,
  ])
    await createFixtureTable(table);
  await pool.query("CREATE ROLE lexy_app NOLOGIN");
  for (const migration of [
    "0083_calendar_panel_consents.sql",
    "0084_interview_schedule_panels.sql",
    "0085_calendar_working_hours.sql",
  ]) {
    await pool.query(
      await readFile(new URL(`../../../../lib/db/drizzle/${migration}`, import.meta.url), "utf8"),
    );
  }
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  url = `http://127.0.0.1:${address.port}/outlook-calendar`;
});
after(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  await pool.end();
});
async function staff(id: string, tenantId = "agency", role = "interviewer", status = "active") {
  await dbAdmin.insert(usersTable).values({
    id,
    tenantId,
    role: role as typeof usersTable.$inferInsert.role,
    status: status as typeof usersTable.$inferInsert.status,
    name: id,
    email: `${id}@example.test`,
    passwordHash: "synthetic-not-a-password",
  });
}
async function share(id: string, tenantId = "agency") {
  await dbAdmin.insert(consents).values({
    userId: id,
    tenantId,
    mailboxHash: mailboxHash(mailbox(id)),
  });
}
beforeEach(async () => {
  calls = [];
  disconnected = new Set();
  pages = new Map();
  duringRead = null;
  await pool.query(`TRUNCATE calendar_panel_consents, calendar_working_hours,
    interview_schedules, applications, candidates, job_recruiters, jobs,
    recruiter_admin_clients, recruiter_managers, users, tenants CASCADE`);
  for (const [id, parentId] of [
    ["agency", null],
    ["client", "agency"],
    ["foreign", null],
  ]) {
    await dbAdmin.insert(tenantsTable).values({
      id: id!,
      parentId,
      name: id!,
      slug: id!,
    });
  }
  await staff("coordinator", "agency", "recruiter");
  await staff("panel-a", "agency", "recruiter");
  await staff("panel-b", "client", "recruiter");
  await staff("unassigned-interviewer");
  await staff("unshared-admin", "agency", "tenant_admin");
  await staff("foreign-member", "foreign");
  await staff("suspended", "agency", "interviewer", "suspended");
  await staff("candidate-user", "client", "candidate");
  await dbAdmin.insert(jobsTable).values({
    id: "job",
    tenantId: "client",
    title: "Synthetic requisition",
    status: "active",
    description: "Synthetic fixture",
    assignedRecruiterId: "coordinator",
  });
  await dbAdmin.insert(jobRecruitersTable).values(
    ["panel-a", "panel-b"].map((recruiterUserId) => ({
      id: `roster-${recruiterUserId}`,
      jobId: "job",
      tenantId: "client",
      recruiterUserId,
    })),
  );
  await dbAdmin.insert(candidatesTable).values({
    id: "candidate",
    tenantId: "client",
    firstName: "Synthetic",
    lastName: "Fixture",
    email: "candidate@example.test",
    pool: "tenant",
  });
  await dbAdmin.insert(applicationsTable).values({
    id: "application",
    tenantId: "client",
    jobId: "job",
    candidateId: "candidate",
  });
  await dbAdmin.insert(schedules).values({
    id: "schedule",
    tenantId: "client",
    applicationId: "application",
    interviewerId: "coordinator",
    scheduledAt: new Date(start),
    durationMinutes: 30,
    status: "pending",
    type: "video",
  });
  for (const [id, tenant] of [
    ["panel-a", "agency"],
    ["panel-b", "client"],
    ["foreign-member", "foreign"],
    ["suspended", "agency"],
    ["candidate-user", "client"],
    ["unassigned-interviewer", "agency"],
  ])
    await share(id, tenant);
});
function get(path: string, actor: string | null = "coordinator") {
  return fetch(url + path, { headers: actor ? { "x-fixture-user": actor } : {} });
}
function post(path: string, body: unknown, actor: string | null = "coordinator") {
  return fetch(url + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(actor ? { "x-fixture-user": actor } : {}) },
    body: JSON.stringify(body),
  });
}
async function savePanel(
  patch = {},
  actor: string | null = "coordinator",
  expectedVersion?: string,
) {
  const [row] = await dbAdmin.select().from(schedules);
  return fetch(url + "/schedules/schedule/panel", {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...(actor ? { "x-fixture-user": actor } : {}) },
    body: JSON.stringify({
      expectedVersion: expectedVersion ?? scheduleVersion(row),
      userIds: ["coordinator", "panel-a", "panel-b"],
      scheduledAt: start,
      bufferMinutes: 0,
      ...patch,
    }),
  });
}
async function input(userIds = ["panel-a", "panel-b"]) {
  const [row] = await dbAdmin.select().from(schedules);
  return { expectedVersion: scheduleVersion(row), userIds, start, end, bufferMinutes: 0 };
}
const search = async (patch = {}, actor: string | null = "coordinator") =>
  post("/schedules/schedule/panel-times", { ...(await input()), ...patch }, actor);
function busy(a: string, b: string): GraphEvent {
  return {
    id: "private-event-id",
    start: { dateTime: a, timeZone: "UTC" },
    end: { dateTime: b, timeZone: "UTC" },
    showAs: "busy",
  };
}
async function unknown(response: Response, status: number) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const data = (await response.json()) as Record<string, unknown>;
  assert.equal(data.slots, undefined);
  assert.equal(data.busy, undefined);
  assert.doesNotMatch(JSON.stringify(data), /private-event|SECRET|guests@example/);
  return data;
}

test("authorised panel searches return only common slots, including buffered boundary conflicts", async () => {
  pages.set("panel-a", {
    value: [
      {
        ...busy("2035-11-01T08:00Z", "2035-11-01T08:55Z"),
        subject: "SECRET TITLE",
        body: "SECRET BODY",
        attendees: ["guests@example.test"],
      },
    ],
  });
  pages.set("panel-b", { value: [busy("2035-11-01T10:00Z", "2035-11-01T11:00Z")] });
  const response = await search({ bufferMinutes: 15 });
  assert.equal(response.status, 200);
  const result = (await response.json()) as PanelTimeSearchResult;
  assert.deepEqual(Object.keys(result).sort(), [
    "checkedAt",
    "durationMinutes",
    "panelSize",
    "scheduleId",
    "slots",
    "version",
  ]);
  assert.deepEqual(result.slots, [
    { start: "2035-11-01T09:15:00.000Z", end: "2035-11-01T09:45:00.000Z" },
    { start: "2035-11-01T11:15:00.000Z", end: "2035-11-01T11:45:00.000Z" },
    { start: "2035-11-01T11:30:00.000Z", end: "2035-11-01T12:00:00.000Z" },
  ]);
  assert.doesNotMatch(JSON.stringify(result), /SECRET|private-event|guests@example/);
  for (const call of calls.filter((c) => c.path.includes("calendarView"))) {
    const query = new URL(call.path).searchParams;
    assert.equal(query.get("startDateTime"), "2035-11-01T08:45:00.000Z");
    assert.equal(query.get("endDateTime"), "2035-11-01T12:15:00.000Z");
    assert.equal(query.get("$select"), "id,start,end,showAs,isCancelled");
  }
});
test("directory admits only explicitly consenting active staff in requisition scope", async () => {
  const response = await get("/schedules/schedule/panel-members");
  assert.equal(response.status, 200);
  const data = (await response.json()) as SchedulePanelMembers;
  assert.deepEqual(data.members.map((m: { id: string }) => m.id).sort(), ["panel-a", "panel-b"]);
  assert.deepEqual(Object.keys(data.members[0]).sort(), ["id", "name"]);
  assert.equal(calls.length, 0, "listing eligible staff must not read calendars");
});
test("mail/calendar connection or administrator role alone never permits sharing another calendar", async () => {
  await unknown(await search({ userIds: ["panel-a", "unshared-admin"] }), 409);
  assert.equal(calls.length, 0);
  const response = await post(
    "/panel-consent",
    {
      enabled: true,
      userId: "unshared-admin",
    },
    "unshared-admin",
  );
  assert.equal(response.status, 400, "identity is server-owned even for administrators");
  assert.equal(calls.length, 0);
  const own = await post("/panel-consent", { enabled: true }, "unshared-admin");
  assert.equal(own.status, 200);
  assert.deepEqual([...new Set(calls.map((c) => c.userId))], ["unshared-admin"]);
  assert.equal((await search({ userIds: ["unshared-admin"] })).status, 200);
});
test("foreign, missing, inactive and candidate user IDs fail before any provider reads", async () => {
  for (const userId of [
    "foreign-member",
    "missing",
    "suspended",
    "candidate-user",
    "unassigned-interviewer",
  ]) {
    await unknown(await search({ userIds: ["panel-a", userId] }), 409);
    assert.equal(calls.length, 0);
  }
});
test("unowned, unapproved and missing requisitions do not disclose panel availability", async () => {
  await dbAdmin.update(jobsTable).set({ assignedRecruiterId: null }).where(eq(jobsTable.id, "job"));
  const unowned = await unknown(await search(), 404);
  const missing = await unknown(await post("/schedules/missing/panel-times", await input()), 404);
  assert.deepEqual(unowned, missing);
  await dbAdmin
    .update(jobsTable)
    .set({
      assignedRecruiterId: "coordinator",
      status: "pending_approval",
    })
    .where(eq(jobsTable.id, "job"));
  await unknown(await search(), 404);
  assert.equal(calls.length, 0);
});
test("join-only requisition ownership works without widening an unassigned recruiter's access", async () => {
  await dbAdmin.update(jobsTable).set({ assignedRecruiterId: null }).where(eq(jobsTable.id, "job"));
  await dbAdmin.insert(jobRecruitersTable).values({
    id: "roster",
    jobId: "job",
    tenantId: "client",
    recruiterUserId: "coordinator",
  });
  assert.equal((await search()).status, 200);
});
test("anonymous, candidate and interviewer callers cannot search staff calendars", async () => {
  for (const [actor, status] of [
    [null, 401],
    ["candidate-user", 403],
    ["unassigned-interviewer", 403],
  ] as const)
    await unknown(await search({}, actor), status);
  assert.equal(calls.length, 0);
});
test("revocation needs no healthy connection and subsequent searches are unknown", async () => {
  assert.equal((await search()).status, 200);
  disconnected.add("panel-a");
  calls = [];
  const response = await post("/panel-consent", { enabled: false }, "panel-a");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { enabled: false, grantedAt: null });
  await unknown(await search(), 409);
  assert.equal(calls.length, 0);
});
test("mailbox and organisation changes cannot reuse old sharing consent", async () => {
  await dbAdmin
    .update(consents)
    .set({ mailboxHash: mailboxHash("old-mailbox") })
    .where(eq(consents.userId, "panel-a"));
  await unknown(await search(), 409);
  await dbAdmin
    .update(consents)
    .set({ mailboxHash: mailboxHash(mailbox("panel-a")) })
    .where(eq(consents.userId, "panel-a"));
  await dbAdmin.update(usersTable).set({ tenantId: "client" }).where(eq(usersTable.id, "panel-a"));
  calls = [];
  await unknown(await search(), 409);
  assert.equal(calls.length, 0);
});
test("failed or incomplete provider reads never return a partial-panel result", async () => {
  for (const page of [
    new CalendarError(502, "provider_failed", "SECRET provider payload"),
    { value: [], "@odata.nextLink": false },
    { value: [], "@odata.nextLink": "" },
    { value: [], "@odata.nextLink": null },
    { value: [], "@odata.nextLink": "https://foreign.example.test/calendar" },
    { value: [], "@odata.nextLink": "https://graph.microsoft.com/v1.0/me/calendarView?page=loop" },
    { value: null },
    { value: [{ showAs: "busy" }] },
  ]) {
    pages.set("panel-b", page);
    await unknown(await search(), 503);
  }
  disconnected.add("panel-b");
  await unknown(await search(), 409);
});
test("offset windows, local working hours and full meeting buffers use the same instants", async () => {
  await dbAdmin.insert(hours).values({
    userId: "panel-a",
    tenantId: "agency",
    revision: "fixture",
    timeZone: "Asia/Kolkata",
    windows: [{ day: 4, start: "14:30", end: "15:30" }],
  });
  const response = await search({
    start: "2035-11-01T14:30:00+05:30",
    end: "2035-11-01T17:30:00+05:30",
    bufferMinutes: 15,
  });
  assert.equal(response.status, 200);
  assert.deepEqual(((await response.json()) as PanelTimeSearchResult).slots, [
    { start: "2035-11-01T09:15:00.000Z", end: "2035-11-01T09:45:00.000Z" },
  ]);
});

test("owner-only preference states distinguish unknown from explicit no preference without granting sharing", async () => {
  const read = (actor: string | null = "unshared-admin") => get("/working-hours", actor);
  const save = (body: unknown, actor = "unshared-admin") =>
    fetch(url + "/working-hours", {
      method: "PUT",
      headers: { "Content-Type": "application/json", "x-fixture-user": actor },
      body: JSON.stringify(body),
    });
  assert.equal((await read(null)).status, 401);
  assert.equal((await read("candidate-user")).status, 403);
  assert.deepEqual(await (await read()).json(), {
    version: null,
    timeZone: null,
    windows: [],
    preferenceStatus: "unknown",
  });
  disconnected.add("unshared-admin");
  const response = await save({ expectedVersion: null, timeZone: null, windows: [] });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const none = (await response.json()) as { version: string; preferenceStatus: string };
  assert.equal(none.preferenceStatus, "no_preference");
  assert.match(none.version, /^[a-f0-9-]{36}$/);
  assert.equal((await save({ expectedVersion: null, timeZone: null, windows: [] })).status, 409);
  assert.equal(
    (
      await save({
        expectedVersion: none.version,
        timeZone: null,
        windows: [],
        userId: "panel-a",
      })
    ).status,
    400,
  );
  const configured = await save({
    expectedVersion: none.version,
    timeZone: "Pacific/Auckland",
    windows: [
      { day: 6, start: "22:00", end: "24:00" },
      { day: 0, start: "00:00", end: "02:00" },
    ],
  });
  assert.equal(configured.status, 200);
  const own = (await configured.json()) as { version: string; preferenceStatus: string };
  assert.equal(own.preferenceStatus, "configured");
  assert.deepEqual(await (await read()).json(), own);
  assert.deepEqual(await (await get("/working-hours?userId=unshared-admin", "panel-a")).json(), {
    version: null,
    timeZone: null,
    windows: [],
    preferenceStatus: "unknown",
  });
  assert.equal((await read("suspended")).status, 401);
  assert.deepEqual(await (await get("/panel-consent", "unshared-admin")).json(), {
    enabled: false,
    grantedAt: null,
  });
  assert.equal(calls.length, 0, "preferences never require provider access or grant consent");
  // Preferences from an old organisation are unknown, not inherited.
  await dbAdmin
    .update(usersTable)
    .set({ tenantId: "foreign" })
    .where(eq(usersTable.id, "unshared-admin"));
  const moved = (await (await read()).json()) as {
    preferenceStatus: string;
    timeZone: string | null;
  };
  assert.equal(moved.preferenceStatus, "unknown");
  assert.equal(moved.timeZone, null);
  const privateConnection = await pool.connect();
  try {
    await privateConnection.query("SET ROLE lexy_app");
    await assert.rejects(privateConnection.query("SELECT * FROM calendar_working_hours"));
  } finally {
    await privateConnection.query("RESET ROLE");
    privateConnection.release();
  }
});

test("multiple time zones intersect provider busy periods without disclosing private policies", async () => {
  await dbAdmin.insert(hours).values([
    {
      userId: "panel-a",
      tenantId: "agency",
      revision: "a",
      timeZone: "Asia/Kolkata",
      windows: [{ day: 4, start: "14:30", end: "17:30" }],
    },
    {
      userId: "panel-b",
      tenantId: "client",
      revision: "b",
      timeZone: "America/New_York",
      windows: [{ day: 4, start: "04:00", end: "06:00" }],
    },
  ]);
  pages.set("panel-b", { value: [busy("2035-11-01T09:00Z", "2035-11-01T09:30Z")] });
  const response = await search();
  assert.equal(response.status, 200);
  const body = (await response.json()) as PanelTimeSearchResult;
  assert.deepEqual(body.slots, [
    { start: "2035-11-01T09:30:00.000Z", end: "2035-11-01T10:00:00.000Z" },
  ]);
  assert.doesNotMatch(
    JSON.stringify(body),
    /Kolkata|New_York|windows|timeZone|preference|busy|private-event/,
  );
  const roster = await (await get("/schedules/schedule/panel-members")).json();
  assert.doesNotMatch(JSON.stringify(roster), /Kolkata|New_York|windows|timeZone|preference/);
});

test("overnight weekend panels use both local dates and never assume weekdays", async () => {
  await dbAdmin.insert(hours).values([
    {
      userId: "panel-a",
      tenantId: "agency",
      revision: "a",
      timeZone: "UTC",
      windows: [
        { day: 6, start: "22:00", end: "24:00" },
        { day: 0, start: "00:00", end: "02:00" },
      ],
    },
    {
      userId: "panel-b",
      tenantId: "client",
      revision: "b",
      timeZone: "America/New_York",
      windows: [{ day: 6, start: "18:00", end: "22:00" }],
    },
  ]);
  const response = await search({ start: "2027-11-06T21:00:00Z", end: "2027-11-07T03:00:00Z" });
  assert.equal(response.status, 200);
  const body = (await response.json()) as PanelTimeSearchResult;
  assert.equal(body.slots[0].start, "2027-11-06T22:00:00.000Z");
  assert.equal(body.slots.at(-1)?.end, "2027-11-07T02:00:00.000Z");
  await dbAdmin
    .update(hours)
    .set({ windows: [{ day: 6, start: "22:00", end: "24:00" }] })
    .where(eq(hours.userId, "panel-a"));
  const shortened = (await (
    await search({ start: "2027-11-06T21:00:00Z", end: "2027-11-07T03:00:00Z" })
  ).json()) as PanelTimeSearchResult;
  assert.equal(shortened.slots.at(-1)?.end, "2027-11-07T00:00:00.000Z");
});

test("DST fold suggestions retain distinct instants and check provider availability independently", async () => {
  await dbAdmin.insert(hours).values([
    {
      userId: "panel-a",
      tenantId: "agency",
      revision: "a",
      timeZone: "America/New_York",
      windows: [{ day: 0, start: "01:00", end: "02:00" }],
    },
    {
      userId: "panel-b",
      tenantId: "client",
      revision: "b",
      timeZone: "Europe/London",
      windows: [{ day: 0, start: "05:00", end: "07:00" }],
    },
  ]);
  const request = { start: "2027-11-07T04:00:00Z", end: "2027-11-07T08:00:00Z" };
  const full = (await (await search(request)).json()) as PanelTimeSearchResult;
  assert.ok(full.slots.some((s) => s.start === "2027-11-07T05:00:00.000Z"));
  assert.ok(full.slots.some((s) => s.start === "2027-11-07T06:00:00.000Z"));
  pages.set("panel-a", { value: [busy("2027-11-07T05:00Z", "2027-11-07T06:00Z")] });
  const response = await search(request);
  assert.equal(response.status, 200);
  const body = (await response.json()) as PanelTimeSearchResult;
  assert.equal(body.slots[0].start, "2027-11-07T06:00:00.000Z");
  assert.equal(body.slots.at(-1)?.end, "2027-11-07T07:00:00.000Z");
});
test("invalid panels, stale schedule revisions and naive times stop before provider access", async () => {
  for (const patch of [
    { userIds: [] },
    { userIds: ["panel-a", "panel-a"] },
    { userIds: Array(6).fill("panel-a") },
    { bufferMinutes: -1 },
    { start: "2035-11-01T09:00:00" },
    { end: "2035-11-03T09:00:00Z" },
    { mailbox: "foreign@example.test" },
  ])
    await unknown(await search(patch), 400);
  await unknown(await search({ expectedVersion: "v1_" + "0".repeat(64) }), 409);
  assert.equal(calls.length, 0);
});
test("consent row locks serialize concurrent withdrawal against an in-flight read", async () => {
  const connection = await pool.connect();
  let revoke: Promise<unknown> | undefined;
  try {
    duringRead = async () => {
      const pid = (await connection.query("SELECT pg_backend_pid() AS pid")).rows[0].pid;
      revoke = connection.query("DELETE FROM calendar_panel_consents WHERE user_id='panel-a'");
      // Observe a real lock wait rather than relying on a timing-only assertion.
      let waiting = false;
      for (let attempt = 0; attempt < 100; attempt++) {
        const result = await pool.query(
          "SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1",
          [pid],
        );
        if (result.rows[0]?.wait_event_type === "Lock") {
          waiting = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      assert.equal(waiting, true, "withdrawal must wait for the bounded availability read");
    };
    assert.equal((await search()).status, 200);
    await revoke;
    await unknown(await search(), 409);
  } finally {
    connection.release();
  }
});

for (const [label, revoke] of [
  ["staff suspension", "UPDATE users SET status='suspended' WHERE id='coordinator'"],
  ["staff role change", "UPDATE users SET role='candidate' WHERE id='coordinator'"],
  ["staff tenant change", "UPDATE users SET tenant_id='foreign' WHERE id='coordinator'"],
  ["recruiter roster removal", "DELETE FROM job_recruiters WHERE recruiter_user_id='coordinator'"],
] as const) {
  test(`invitation lock rechecks ${label} committed during a schedule lock wait`, async () => {
    await dbAdmin
      .update(schedules)
      .set({ status: "rescheduled" })
      .where(eq(schedules.id, "schedule"));
    // Make roster membership, not the job's primary recruiter, the authority.
    await dbAdmin
      .update(jobsTable)
      .set({ assignedRecruiterId: null })
      .where(eq(jobsTable.id, "job"));
    await dbAdmin.insert(jobRecruitersTable).values({
      id: "coordinator-roster",
      jobId: "job",
      tenantId: "client",
      recruiterUserId: "coordinator",
    });
    const caller = await calendarStaff("coordinator");
    const row = await visibleSchedule(caller, "schedule");
    // Positive control uses the same real database boundary before revocation.
    await dbAdmin.transaction((tx) => lockCurrent(tx, caller, row, false, true));
    const holder = await pool.connect();
    let pending: Promise<unknown> | undefined;
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM interview_schedules WHERE id='schedule' FOR UPDATE");
      let resolvePid!: (pid: number) => void;
      const pidReady = new Promise<number>((resolve) => {
        resolvePid = resolve;
      });
      pending = dbAdmin.transaction(async (tx) => {
        const result = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
        resolvePid(result.rows[0].pid);
        await lockCurrent(tx, caller, row, false, true);
      });
      // Attach rejection handling before releasing the blocking transaction.
      const rejected = assert.rejects(pending, (e: unknown) => e instanceof CalendarError);
      const pid = await pidReady;
      let waiting = false;
      for (let i = 0; i < 100; i++) {
        const result = await pool.query(
          "SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1",
          [pid],
        );
        if (result.rows[0]?.wait_event_type === "Lock") {
          waiting = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      assert.equal(waiting, true, "the invitation must really wait on the schedule lock");
      await holder.query(revoke);
      await holder.query("COMMIT");
      await rejected;
      assert.equal(calls.length, 0, "lost authority must stop before any provider request");
    } finally {
      await holder.query("ROLLBACK");
      await pending?.catch(() => {});
      holder.release();
    }
  });
}

test("a reviewed panel and time persist together and lost replies recover by a private read", async () => {
  await share("coordinator");
  const response = await savePanel();
  assert.equal(response.status, 200, await response.clone().text());
  const receipt = (await response.json()) as SavedSchedulePanel;
  assert.deepEqual(
    receipt.members.map((m: { id: string }) => m.id),
    ["coordinator", "panel-a", "panel-b"],
  );
  assert.equal(receipt.calendarReserved, false);
  assert.equal(receipt.invitationSent, false);
  assert.doesNotMatch(JSON.stringify(receipt), /mailboxHash|grantedAt|coordinatorId/);
  assert.deepEqual(await (await get("/schedules/schedule/panel")).json(), receipt);
  const [schedule] = await dbAdmin.select().from(schedules);
  assert.equal(schedule.status, "pending");
  assert.ok(schedule.panelRevision);
  // A response loss must not lead to a blind repeat with the old revision.
  assert.equal((await savePanel({}, "coordinator", "v1_" + "0".repeat(64))).status, 409);
  assert.deepEqual(await (await get("/schedules/schedule/panel")).json(), receipt);
});

test("a changed, withdrawn or unknown member prevents the entire native panel save", async () => {
  await share("coordinator");
  const [before] = await dbAdmin.select().from(schedules);
  for (const page of [
    { value: [busy(start, end)] },
    new CalendarError(502, "provider_failed", "SECRET calendar payload"),
    { value: [{ showAs: "busy" }] },
  ]) {
    pages.set("panel-b", page);
    const result = await savePanel();
    assert.ok([409, 503].includes(result.status), await result.clone().text());
    assert.deepEqual((await dbAdmin.select().from(schedules))[0], before);
    assert.equal((await pool.query("SELECT * FROM interview_schedule_panels")).rows.length, 0);
  }
  pages.clear();
  await post("/panel-consent", { enabled: false }, "panel-b");
  assert.equal((await savePanel()).status, 409);
  assert.deepEqual((await dbAdmin.select().from(schedules))[0], before);
  assert.equal(
    (await savePanel({ userIds: ["panel-a"] })).status,
    409,
    "the primary interviewer cannot be omitted",
  );
});

test("concurrent reviewed panel saves have one winner and keep the losing draft revision stale", async () => {
  await share("coordinator");
  const [before] = await dbAdmin.select().from(schedules);
  const version = scheduleVersion(before);
  const results = await Promise.all([
    savePanel({ scheduledAt: "2035-11-01T10:00:00Z" }, "coordinator", version),
    savePanel({ scheduledAt: "2035-11-01T11:00:00Z" }, "coordinator", version),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const winner = results.find((r) => r.status === 200)!;
  const receipt = (await winner.json()) as SavedSchedulePanel;
  assert.equal(
    (await dbAdmin.select().from(schedules))[0].scheduledAt.toISOString(),
    receipt.scheduledAt,
  );
  assert.equal((await pool.query("SELECT * FROM interview_schedule_panels")).rows.length, 1);
});

test("panel save rejects a coordinator whose assignment was revoked while waiting on the schedule", async () => {
  await share("coordinator");
  await dbAdmin.update(jobsTable).set({ assignedRecruiterId: null }).where(eq(jobsTable.id, "job"));
  await dbAdmin.insert(jobRecruitersTable).values({
    id: "coordinator-roster",
    jobId: "job",
    tenantId: "client",
    recruiterUserId: "coordinator",
  });
  const blocker = await pool.connect();
  let pending: Promise<Response> | undefined;
  try {
    await blocker.query("BEGIN");
    await blocker.query("SELECT id FROM interview_schedules WHERE id='schedule' FOR UPDATE");
    pending = savePanel();
    let waiting = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      const result = await pool.query(`SELECT 1 FROM pg_stat_activity
        WHERE wait_event_type='Lock' AND query LIKE '%interview_schedules%'`);
      if (result.rows.length) {
        waiting = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.equal(waiting, true, "save must actually cross a schedule lock wait");
    await blocker.query("DELETE FROM job_recruiters WHERE id='coordinator-roster'");
    await blocker.query("COMMIT");
    assert.equal((await pending).status, 409);
    assert.equal(calls.length, 0, "revoked authority must fail before calendar reads");
    assert.equal((await pool.query("SELECT * FROM interview_schedule_panels")).rows.length, 0);
  } finally {
    await blocker.query("ROLLBACK");
    if (pending) await pending;
    blocker.release();
  }
});

test("panel-native saves reject anonymous, candidate, interviewer and foreign members", async () => {
  await share("coordinator");
  for (const [actor, status] of [
    [null, 401],
    ["candidate-user", 403],
    ["unassigned-interviewer", 404],
  ] as const) {
    assert.equal((await savePanel({}, actor)).status, status);
  }
  assert.equal((await savePanel({ userIds: ["coordinator", "foreign-member"] })).status, 409);
  assert.equal(calls.length, 0);
});
