import assert from "node:assert/strict";
import { before, beforeEach, after, mock, test } from "node:test";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import express from "express";
import { eq } from "drizzle-orm";
import { getTableConfig, type AnyPgTable } from "drizzle-orm/pg-core";
import {
  pool,
  dbAdmin,
  usersTable,
  tenantsTable,
  jobsTable,
  candidatesTable,
  applicationsTable,
  jobRecruitersTable,
  recruiterAdminClientsTable,
  recruiterManagersTable,
  interviewSchedulesTable as schedules,
  interviewSchedulePanelsTable as panels,
  interviewZoomMeetingsTable as meetings,
  staffZoomAccountsTable as accounts,
  interviewCalendarInvitationAttemptsTable as invitations,
  auditLogsTable,
} from "@workspace/db";
import { scheduleVersion } from "../lib/coordinator-schedule-version";
import type { ZoomMeetingEvidence } from "../lib/zoom-provider";
import type { zoomMeetingReview } from "../lib/zoom-meeting-service";
import { z } from "zod/v4";

if (!process.env.ZOOM_NATIVE_FIXTURE_DIRECTORY)
  throw new Error("Run only through the disposable Zoom database runner");

const realProvider = await import("../lib/zoom-provider");
let remote: ZoomMeetingEvidence | null = null;
let writes: string[] = [];
let reads = 0;
let lost = false;
let unavailable = false;
let oauthHost = "zoom-host";
let duringWrite: (() => Promise<void>) | undefined;
const receipt = () => ({ meetingId: remote!.meetingId, joinUrl: remote!.joinUrl });
const provider = {
  authorizeUrl(state: string) {
    return `https://zoom.us/oauth/authorize?state=${state}`;
  },
  async authorize() {
    return { zoomUserId: oauthHost, email: "host@example.test", refreshToken: "synthetic-refresh" };
  },
  async refresh() {
    return { access_token: "synthetic-access", refresh_token: "synthetic-rotated" };
  },
  async create(
    _access: string,
    topic: string,
    start: string,
    duration: number,
    operation?: string,
  ) {
    writes.push("create");
    remote = {
      meetingId: "12345678901",
      joinUrl: "https://zoom.us/j/12345678901?pwd=synthetic",
      hostZoomId: "zoom-host",
      topic,
      startTime: start,
      durationMinutes: duration,
      agenda: realProvider.zoomOperationMarker(operation!),
    };
    await duringWrite?.();
    if (lost) throw new Error("Synthetic lost response after provider acceptance");
    return receipt();
  },
  async update(_access: string, _id: string, start: string, duration: number, operation?: string) {
    writes.push("update");
    remote = {
      ...remote!,
      startTime: start,
      durationMinutes: duration,
      agenda: realProvider.zoomOperationMarker(operation!),
    };
    if (lost) throw new Error("Synthetic lost update response");
    return receipt();
  },
  async remove() {
    writes.push("cancel");
    remote = null;
    if (lost) throw new Error("Synthetic lost cancellation response");
  },
  async read() {
    return receipt();
  },
  async inspect() {
    reads++;
    if (unavailable) throw new Error("Synthetic unreadable provider");
    return structuredClone(remote);
  },
};
mock.module("../lib/zoom-provider", {
  namedExports: { ...realProvider, zoomProvider: () => provider },
});
mock.module("../lib/auth-token", {
  namedExports: { getAuthUserId: (req: express.Request) => req.header("x-fixture-user") ?? null },
});
const { staffZoomLinksRouter } = await import("./staff-zoom-links");
const { zoomStaffAccountRouter } = await import("./zoom-staff-account");
const { zoomStaffAccountService } = await import("../lib/zoom-staff-account");
const { zoomMeetingService } = await import("../lib/zoom-meeting-service");
const { calendarStaff } = await import("../lib/calendar-staff");
const { assertNoZoomMeeting } = await import("../lib/calendar-zoom-exclusion");
const { candidateZoomLink } = await import("../lib/staff-zoom-link-store");

const app = express()
  .use(express.json())
  .use((req, _res, next) => {
    req.cookies = Object.fromEntries(
      (req.headers.cookie ?? "")
        .split(";")
        .filter(Boolean)
        .map((part) => {
          const [key, ...value] = part.trim().split("=");
          return [key, value.join("=")];
        }),
    );
    next();
  })
  .use(staffZoomLinksRouter())
  .use(zoomStaffAccountRouter());
let server: ReturnType<typeof app.listen>;
let base: string;
const start = new Date("2035-11-01T10:00:00Z");
const actor = { id: "host", tenantId: "agency" };
async function createTable(table: AnyPgTable) {
  const config = getTableConfig(table);
  await pool.query(
    `CREATE TABLE "${config.name}" (${config.columns
      .map(
        (c) =>
          `"${c.name}" ${c.enumValues ? (c.getSQLType().endsWith("[]") ? "text[]" : "text") : c.getSQLType()}`,
      )
      .join(",")})`,
  );
  if (config.columns.some((c) => c.name === "id"))
    await pool.query(`ALTER TABLE "${config.name}" ADD PRIMARY KEY(id)`);
}
before(async () => {
  assert.equal(
    (await pool.query("SHOW data_directory")).rows[0].data_directory,
    process.env.ZOOM_NATIVE_FIXTURE_DIRECTORY,
    "Refuse non-disposable database",
  );
  for (const table of [
    usersTable,
    tenantsTable,
    jobsTable,
    candidatesTable,
    applicationsTable,
    jobRecruitersTable,
    recruiterAdminClientsTable,
    recruiterManagersTable,
    schedules,
    auditLogsTable,
  ])
    await createTable(table);
  await pool.query("CREATE ROLE lexy_app NOLOGIN");
  // Minimal fixture barrier: production function is independently covered by
  // erasure suites. Retain its exact security/trigger shape for readiness checks.
  await pool.query(`CREATE FUNCTION lexy_erasure_write_barrier() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN RETURN NEW; END $$`);
  for (const name of [
    "0079_interview_calendar_invitation_attempts.sql",
    "0082_interview_calendar_invitation_changes.sql",
    "0084_interview_schedule_panels.sql",
    "0086_panel_invitation_snapshot.sql",
    "0090_interview_zoom_links.sql",
    "0098_staff_zoom_meetings.sql",
  ])
    await pool.query(
      await readFile(new URL(`../../../../lib/db/drizzle/${name}`, import.meta.url), "utf8"),
    );
  await pool.query(`ALTER TABLE interview_calendar_invitation_attempts
    ADD COLUMN provider text NOT NULL DEFAULT 'outlook', ADD COLUMN google_snapshot jsonb`);
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  base = `http://127.0.0.1:${address.port}`;
});
after(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  await pool.end();
});
async function connect() {
  const service = zoomStaffAccountService();
  const flow = await service.begin(actor);
  const state = new URL(flow.authorizationUrl).searchParams.get("state")!;
  return service.finish(actor, {
    state,
    browser: flow.browser,
    code: "synthetic-code",
    denied: false,
  });
}
beforeEach(async () => {
  await pool.query(`TRUNCATE interview_zoom_meetings, staff_zoom_accounts,
    interview_zoom_links, interview_calendar_invitation_attempts, interview_schedule_panels,
    interview_schedules, applications, candidates, job_recruiters, jobs,
    recruiter_admin_clients, recruiter_managers, users, tenants, audit_logs CASCADE`);
  remote = null;
  writes = [];
  reads = 0;
  lost = false;
  unavailable = false;
  oauthHost = "zoom-host";
  duringWrite = undefined;
  for (const [id, parentId] of [
    ["agency", null],
    ["client", "agency"],
    ["foreign", null],
  ])
    await dbAdmin.insert(tenantsTable).values({ id: id!, name: id!, slug: id!, parentId });
  for (const [id, tenantId, role] of [
    ["host", "agency", "recruiter"],
    ["other", "foreign", "recruiter"],
    ["candidate-user", "client", "candidate"],
    ["other-candidate", "foreign", "candidate"],
    ["panel-member", "client", "interviewer"],
  ] as const)
    await dbAdmin.insert(usersTable).values({
      id,
      tenantId,
      role,
      status: "active",
      name: id,
      email: `${id}@example.test`,
      passwordHash: "synthetic",
    });
  await dbAdmin.insert(jobsTable).values({
    id: "job",
    tenantId: "client",
    title: "Engineer",
    description: "Synthetic job",
    status: "active",
    assignedRecruiterId: "host",
  });
  await dbAdmin.insert(candidatesTable).values({
    id: "candidate",
    userId: "candidate-user",
    tenantId: "client",
    firstName: "Synthetic",
    lastName: "Candidate",
    email: "candidate@example.test",
    pool: "tenant",
    doNotContact: false,
  });
  await dbAdmin.insert(applicationsTable).values({
    id: "application",
    candidateId: "candidate",
    jobId: "job",
    tenantId: "client",
    stage: "interview",
  });
  await dbAdmin.insert(schedules).values({
    id: "schedule",
    applicationId: "application",
    tenantId: "client",
    interviewerId: "host",
    scheduledAt: start,
    durationMinutes: 30,
    type: "video",
    status: "confirmed",
  });
  await connect();
});
function request(
  path: string,
  body?: unknown,
  user: string | null = "host",
  method = body === undefined ? "GET" : "POST",
) {
  return fetch(base + path, {
    method,
    headers: {
      ...(user ? { "x-fixture-user": user } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}
async function jsonRecord(response: Response) {
  return z.record(z.string(), z.unknown()).parse(await response.json());
}
const path = "/zoom/schedules/schedule/meeting";
async function input(action: "create" | "update" | "cancel" = "create") {
  const [row] = await dbAdmin.select().from(schedules).where(eq(schedules.id, "schedule"));
  const [saved] = await dbAdmin.select().from(meetings).where(eq(meetings.scheduleId, "schedule"));
  const account = await zoomStaffAccountService().status(actor);
  return {
    action,
    expectedVersion: scheduleVersion(row),
    expectedOperationId: saved?.operationId ?? null,
    accountRevision: account.revision!,
  } satisfies z.infer<typeof zoomMeetingReview>;
}
async function approval(action: "create" | "update" | "cancel" = "create") {
  const value = await input(action);
  const review = await request(`${path}-review`, value);
  assert.equal(review.status, 200, await review.clone().text());
  const data = await jsonRecord(review);
  assert.equal(data.candidateEmail, "candidate@example.test");
  assert.ok(z.array(z.string()).parse(data.attendeeNames).includes("host"));
  return { ...value, confirm: true, expiresAt: data.expiresAt, approvalToken: data.approvalToken };
}
async function createMeeting() {
  const approved = await approval();
  const response = await request(path, approved);
  assert.equal(response.status, 200, await response.clone().text());
  return response.json();
}
const self = { userId: "candidate-user", candidateId: "candidate", tenantId: "client" };

test("staff-owned connection status, browser binding, replay and private grants", async () => {
  for (const [user, status] of [
    [null, 401],
    ["candidate-user", 403],
    ["other", 200],
  ] as const)
    assert.equal((await request("/zoom-account/me", undefined, user)).status, status);
  const view = await jsonRecord(await request("/zoom-account/me"));
  assert.equal(view.connected, true);
  assert.equal(JSON.stringify(view).includes("refresh"), false);
  const service = zoomStaffAccountService();
  const flow = await service.begin(actor);
  const state = new URL(flow.authorizationUrl).searchParams.get("state")!;
  const finish = { state, browser: flow.browser, code: "synthetic", denied: false };
  await assert.rejects(service.finish(actor, { ...finish, browser: "a".repeat(43) }));
  await service.finish(actor, finish);
  await assert.rejects(service.finish(actor, finish));
  const response = await request("/zoom-account/me/connect", { confirmOwnZoom: true });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("set-cookie")!, /HttpOnly/);
  assert.equal("browser" in (await jsonRecord(response)), false);
});
test("review binds exact attendees and appointment; creation requires approval and never sends invitations", async () => {
  assert.equal((await request(path, await input())).status, 400);
  const reviewed = await approval();
  const [account] = await dbAdmin.select().from(accounts);
  assert.notEqual(account.refreshTokenEnc, "synthetic-refresh");
  await dbAdmin
    .update(candidatesTable)
    .set({ email: "changed@example.test" })
    .where(eq(candidatesTable.id, "candidate"));
  assert.equal((await request(path, reviewed)).status, 409);
  assert.deepEqual(writes, []);
  await dbAdmin
    .update(candidatesTable)
    .set({ email: "candidate@example.test" })
    .where(eq(candidatesTable.id, "candidate"));
  await createMeeting();
  assert.deepEqual(writes, ["create"]);
  assert.equal((await dbAdmin.select().from(invitations)).length, 0);
  assert.equal((await candidateZoomLink(self, "schedule"))?.source, "zoom_api");
  assert.equal((await candidateZoomLink(self, "schedule"))?.status, "available");
  assert.equal((await request(path, reviewed)).status, 409);
  assert.deepEqual(writes, ["create"]);
});
test("two concurrent approvals create at most one meeting", async () => {
  const reviewed = await approval();
  const results = await Promise.all([request(path, reviewed), request(path, reviewed)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.deepEqual(writes, ["create"]);
});
test("candidate Join excludes private content, wrong candidates, stale meetings and unreadable provider", async () => {
  await createMeeting();
  const joined = await request(
    "/portal/interview-schedules/schedule/zoom-link",
    undefined,
    "candidate-user",
  );
  const result = await jsonRecord(joined);
  assert.equal(result.status, "available");
  assert.deepEqual(Object.keys(result).sort(), [
    "joinUrl",
    "providerVerified",
    "scheduleId",
    "source",
    "status",
  ]);
  const readCount = reads;
  assert.equal(
    await candidateZoomLink(
      { ...self, userId: "other-candidate", candidateId: "other" },
      "schedule",
    ),
    null,
  );
  assert.equal(reads, readCount, "authorize self before provider I/O");
  await dbAdmin
    .update(schedules)
    .set({ feedbackNotes: "PRIVATE reviewer notes" })
    .where(eq(schedules.id, "schedule"));
  assert.equal((await candidateZoomLink(self, "schedule"))?.status, "available");
  remote!.durationMinutes = 60;
  assert.equal((await candidateZoomLink(self, "schedule"))?.joinUrl, null);
  remote!.durationMinutes = 30;
  unavailable = true;
  assert.equal((await candidateZoomLink(self, "schedule"))?.joinUrl, null);
  unavailable = false;
  await dbAdmin.update(usersTable).set({ status: "suspended" }).where(eq(usersTable.id, "host"));
  assert.equal((await candidateZoomLink(self, "schedule"))?.joinUrl, null);
});
test("native solo reschedule requires reconfirmation before a freshly approved Zoom update", async () => {
  await createMeeting();
  const before = remote!.meetingId;
  await dbAdmin
    .update(schedules)
    .set({ scheduledAt: new Date(start.getTime() + 3_600_000), status: "rescheduled" })
    .where(eq(schedules.id, "schedule"));
  assert.equal((await candidateZoomLink(self, "schedule"))?.joinUrl, null);
  const held = await request(`${path}-review`, await input("update"));
  assert.equal(held.status, 409, "a native reschedule is a proposal, not a confirmed Zoom change");
  assert.deepEqual(writes, ["create"]);
  // The native coordinator's Confirm action (or candidate confirmation) saves
  // confirmed. It still performs no Zoom operation; a new Zoom review follows.
  await dbAdmin.update(schedules).set({ status: "confirmed" }).where(eq(schedules.id, "schedule"));
  assert.equal((await candidateZoomLink(self, "schedule"))?.joinUrl, null);
  const response = await request(path, await approval("update"));
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(remote!.meetingId, before);
  assert.equal((await candidateZoomLink(self, "schedule"))?.status, "available");
  assert.deepEqual(writes, ["create", "update"]);
});
test("cancellation remains available after native cancellation and after appointment end", async () => {
  await createMeeting();
  await dbAdmin
    .update(schedules)
    .set({ status: "cancelled", scheduledAt: new Date("2020-01-01") })
    .where(eq(schedules.id, "schedule"));
  const response = await request(path, await approval("cancel"));
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal((await jsonRecord(response)).status, "cancelled");
  assert.equal((await candidateZoomLink(self, "schedule"))?.joinUrl, null);
  assert.deepEqual(writes, ["create", "cancel"]);
});
test("lost creation response blocks retries, other hosts and disconnect across client tenants", async () => {
  lost = true;
  const response = await request(path, await approval());
  assert.equal(response.status, 409);
  assert.equal((await request(`${path}-review`, await input())).status, 409);
  assert.equal((await candidateZoomLink(self, "schedule"))?.joinUrl, null);
  const service = zoomStaffAccountService();
  await assert.rejects(service.disconnect(actor, (await service.status(actor)).revision!), {
    code: "zoom_meetings_active",
  });
  oauthHost = "other-host";
  await assert.rejects(connect(), { code: "zoom_existing_host_required" });
  assert.deepEqual(writes, ["create"]);
});
test("uncertain creation recovery requires exact original-host operation evidence, re-read and explicit approval", async () => {
  lost = true;
  assert.equal((await request(path, await approval())).status, 409);
  lost = false;
  const value = await input();
  const recovery = {
    expectedVersion: value.expectedVersion,
    expectedOperationId: value.expectedOperationId,
    accountRevision: value.accountRevision,
    meetingId: remote!.meetingId,
  };
  const endpoint = "/zoom/schedules/schedule/meeting-recovery";
  const marker = remote!.agenda;
  remote!.agenda = "Similar meeting without original operation evidence";
  assert.equal((await request(`${endpoint}-review`, recovery)).status, 409);
  remote!.agenda = marker;
  const review = await request(`${endpoint}-review`, recovery);
  assert.equal(review.status, 200, await review.clone().text());
  const proof = await jsonRecord(review);
  const confirm = {
    ...recovery,
    confirm: true,
    reason: "provider_evidence_checked",
    expiresAt: proof.expiresAt,
    approvalToken: proof.approvalToken,
  };
  remote!.durationMinutes = 90;
  assert.equal((await request(endpoint, confirm)).status, 409);
  remote!.durationMinutes = 30;
  assert.equal((await request(endpoint, confirm)).status, 200);
  assert.equal((await dbAdmin.select().from(auditLogsTable)).length, 1);
  assert.equal((await candidateZoomLink(self, "schedule"))?.status, "available");
  assert.deepEqual(writes, ["create"], "recovery is read-only");
});
test("uncertain update and cancellation recover without repeating provider mutations", async () => {
  await createMeeting();
  await dbAdmin.update(schedules).set({ durationMinutes: 45 }).where(eq(schedules.id, "schedule"));
  lost = true;
  assert.equal((await request(path, await approval("update"))).status, 409);
  async function recover() {
    const value = await input();
    const data = {
      expectedVersion: value.expectedVersion,
      expectedOperationId: value.expectedOperationId,
      accountRevision: value.accountRevision,
    };
    const endpoint = "/zoom/schedules/schedule/meeting-recovery";
    const response = await request(`${endpoint}-review`, data);
    assert.equal(response.status, 200, await response.clone().text());
    const proof = await jsonRecord(response);
    const result = await request(endpoint, {
      ...data,
      confirm: true,
      reason: "provider_evidence_checked",
      expiresAt: proof.expiresAt,
      approvalToken: proof.approvalToken,
    });
    assert.equal(result.status, 200, await result.clone().text());
    return jsonRecord(result);
  }
  await recover();
  assert.equal((await request(path, await approval("cancel"))).status, 409);
  assert.equal((await recover()).status, "cancelled");
  assert.deepEqual(writes, ["create", "update", "cancel"]);
});
test("post-provider candidate changes cannot be adopted as approved recipients", async () => {
  duringWrite = async () => {
    await dbAdmin
      .update(candidatesTable)
      .set({ email: "changed@example.test" })
      .where(eq(candidatesTable.id, "candidate"));
  };
  assert.equal((await request(path, await approval())).status, 409);
  assert.equal((await dbAdmin.select().from(meetings))[0].status, "pending");
  assert.equal((await candidateZoomLink(self, "schedule"))?.joinUrl, null);
  assert.deepEqual(writes, ["create"]);
});
test("Zoom and first calendar invitation claims exclude each other in either direction", async () => {
  await createMeeting();
  await assert.rejects(
    dbAdmin.transaction((tx) => assertNoZoomMeeting(tx, "schedule")),
    { code: "invitation_zoom_exists" },
  );
  await request(path, await approval("cancel"));
  await dbAdmin.transaction((tx) => assertNoZoomMeeting(tx, "schedule"));
  await dbAdmin.insert(invitations).values({
    scheduleId: "schedule",
    candidateId: "candidate",
    applicationId: "application",
    organizerId: "host",
    recipientHash: "synthetic",
    scheduleVersion: (await input()).expectedVersion,
    transactionId: randomUUID(),
    status: "attempted",
    attemptedAt: new Date(),
  });
  assert.equal((await request(`${path}-review`, await input())).status, 409);
  assert.deepEqual(writes, ["create", "cancel"]);
});
test("unassigned staff and candidates cannot read or mutate managed meetings", async () => {
  for (const user of ["other", "candidate-user", null]) {
    assert.ok([401, 403, 404].includes((await request(path, undefined, user)).status));
    assert.ok(
      [401, 403, 404].includes((await request(`${path}-review`, await input(), user)).status),
    );
  }
  const caller = await calendarStaff("host");
  const view = await zoomMeetingService().read(caller, "schedule");
  assert.equal(view.status, "none");
  assert.deepEqual(writes, []);
});
test("saved panel names are reviewed and changing its revision invalidates an old approval", async () => {
  const revision = randomUUID();
  await dbAdmin.insert(panels).values({
    scheduleId: "schedule",
    revision,
    coordinatorId: "host",
    bufferMinutes: 0,
    members: [
      {
        userId: "panel-member",
        mailboxHash: "a".repeat(64),
        grantedAt: new Date().toISOString(),
      },
    ],
  });
  await dbAdmin
    .update(schedules)
    .set({ panelRevision: revision })
    .where(eq(schedules.id, "schedule"));
  const value = await input();
  const review = await request(`${path}-review`, value);
  assert.equal(review.status, 200);
  const details = await jsonRecord(review);
  assert.ok(z.array(z.string()).parse(details.attendeeNames).includes("panel-member"));
  await dbAdmin
    .update(schedules)
    .set({ panelRevision: randomUUID() })
    .where(eq(schedules.id, "schedule"));
  const response = await request(path, {
    ...value,
    confirm: true,
    expiresAt: details.expiresAt,
    approvalToken: details.approvalToken,
  });
  assert.equal(response.status, 409);
  assert.deepEqual(writes, []);
});
test("overexposed private Zoom storage fails closed instead of returning usable connection or link data", async () => {
  await createMeeting();
  await pool.query("GRANT SELECT ON staff_zoom_accounts TO lexy_app");
  try {
    assert.equal((await request("/zoom-account/me")).status, 503);
    assert.equal((await candidateZoomLink(self, "schedule"))?.joinUrl, null);
  } finally {
    await pool.query("REVOKE ALL ON staff_zoom_accounts FROM lexy_app");
  }
  await pool.query("GRANT SELECT ON interview_zoom_meetings TO lexy_app");
  try {
    assert.equal((await request(path)).status, 503);
  } finally {
    await pool.query("REVOKE ALL ON interview_zoom_meetings FROM lexy_app");
  }
});
