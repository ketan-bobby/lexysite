/**
 * Disposable development-only acceptance fixture for the EXISTING scheduler.
 * No bootstrap, pipeline run, AI session, email or calendar provider invocation.
 * Run from this package: tsx scripts/native-scheduling-acceptance.ts <mode>.
 * Modes: prepare, http, final, cleanup. Private auth state is gitignored.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile, unlink } from "node:fs/promises";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  dbAdmin as db,
  pool,
  tenantsTable,
  usersTable,
  candidatesTable,
  jobsTable,
  applicationsTable,
  jobRecruitersTable,
  jobPipelinesTable,
  interviewSchedulesTable,
  candidateActionEventsTable,
  userNotificationsTable,
  interviewTimeChangeRequestsTable,
  interviewOfferedTimesTable,
  auditLogsTable,
} from "@workspace/db";
import { issueToken } from "../src/lib/auth-token";

const statePath = "../../generated-artifacts/native-scheduling-private.json";
const fingerprintSql = sql`SELECT md5(current_database() || ':' ||
  (SELECT oid::text FROM pg_database WHERE datname = current_database()) || ':' ||
  extract(epoch FROM pg_postmaster_start_time())::text) AS fingerprint`;
type State = {
  root: string;
  fingerprint: string;
  tenants: string[];
  users: Record<string, { id: string; token: string }>;
  candidateId: string;
  jobs: Record<string, string>;
  applications: Record<string, string>;
  schedules: Record<string, string>;
};
let state: State;
async function save() {
  await writeFile(statePath, JSON.stringify(state), { mode: 0o600 });
}
async function request(actor: string | null, path: string, method = "GET", body?: unknown) {
  assert.ok(path.startsWith("/api/"));
  // Only the native scheduling/read paths reviewed for this acceptance run.
  assert.match(
    path,
    /^\/api\/(?:coordinator\/schedules|portal\/interviews|portal\/interview-schedules)/,
  );
  return fetch(`http://localhost:80${path}`, {
    method,
    headers: {
      ...(actor ? { Authorization: `Bearer ${state.users[actor]!.token}` } : {}),
      "Content-Type": "application/json",
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}
async function json<T = Record<string, any>>(
  actor: string,
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const res = await request(actor, path, method, body);
  assert.ok(res.ok, `${method} ${path}: ${res.status} ${res.ok ? "" : await res.text()}`);
  return (await res.json()) as T;
}
async function list(actor = "owner") {
  const rows = await json<any[]>(actor, "/api/coordinator/schedules");
  assert.ok(Array.isArray(rows), "Staff schedule array expected");
  return rows;
}
async function portalList(actor = "candidate") {
  const result = await json<{ data: { scheduled: any[] } }>(actor, "/api/portal/interviews");
  assert.ok(Array.isArray(result.data?.scheduled), "Portal scheduled array expected");
  return result.data.scheduled;
}
async function prepare() {
  const expected = process.env.TEST_DEVELOPMENT_DATABASE_FINGERPRINT;
  assert.match(expected ?? "", /^[a-f0-9]{32}$/, "Verified development fingerprint required");
  assert.equal((await db.execute(fingerprintSql)).rows[0]!.fingerprint, expected);
  await mkdir("../../generated-artifacts", { recursive: true });
  const root = `native_schedule_${randomUUID()}`;
  const agency = `${root}_agency`,
    employer = `${root}_employer`,
    portal = `${root}_portal`;
  const users: State["users"] = {};
  const roles = {
    owner: "recruiter",
    other: "recruiter",
    interviewer: "interviewer",
    candidate: "candidate",
    stranger: "candidate",
    admin: "tenant_admin",
  };
  for (const [key, role] of Object.entries(roles)) {
    const id = `${root}_${key}`;
    users[key] = {
      id,
      token: issueToken({ userId: id, role, tenantId: key === "stranger" ? portal : agency }),
    };
  }
  state = {
    root,
    fingerprint: expected!,
    tenants: [agency, employer, portal],
    users,
    candidateId: `${root}_person`,
    jobs: { human: `${root}_human`, mixed: `${root}_mixed`, draft: `${root}_draft` },
    applications: {
      human: `${root}_app_human`,
      mixed: `${root}_app_mixed`,
      draft: `${root}_app_draft`,
    },
    schedules: {},
  };
  // Claim the private journal before rows; refuse to overwrite another run.
  await writeFile(statePath, JSON.stringify(state), { mode: 0o600, flag: "wx" });
  await db.transaction(async (tx) => {
    await tx.insert(tenantsTable).values([
      { id: agency, slug: agency, name: `SYNTHETIC scheduler ${root}` },
      { id: employer, slug: employer, name: "SYNTHETIC employer", parentId: agency },
      { id: portal, slug: portal, name: "SYNTHETIC private candidate portal" },
    ]);
    await tx.insert(usersTable).values(
      Object.entries(roles).map(([key, role]) => ({
        id: users[key]!.id,
        role: role as "recruiter",
        tenantId: key === "stranger" ? portal : agency,
        email: `${users[key]!.id}@example.invalid`,
        name: `Synthetic ${key}`,
        passwordHash: "NO_PASSWORD_LOGIN_FOR_SYNTHETIC_SCHEDULING",
        status: "active" as const,
      })),
    );
    await tx.insert(candidatesTable).values([
      {
        id: state.candidateId,
        tenantId: agency,
        userId: users.candidate!.id,
        firstName: "Synthetic",
        lastName: "Scheduler",
        email: `${root}_candidate@example.invalid`,
        pool: "tenant",
      },
      {
        id: `${root}_stranger_person`,
        tenantId: portal,
        userId: users.stranger!.id,
        firstName: "Synthetic",
        lastName: "Unrelated",
        email: `${root}_stranger@example.invalid`,
        pool: "tenant",
      },
    ]);
    for (const [kind, id] of Object.entries(state.jobs)) {
      await tx.insert(jobsTable).values({
        id,
        tenantId: employer,
        title: `SYNTHETIC ${kind} scheduling`,
        description: `Disposable native scheduling fixture ${root}. No contact or automation authorized.`,
        status: kind === "draft" ? "draft" : "active",
        recruitingMode: "human_assisted",
        interviewPath: kind === "mixed" ? "ai_then_human" : "human",
        assignedRecruiterId: users.owner!.id,
        createdById: users.admin!.id,
        platformRecommendationsEnabled: false,
      });
      await tx.insert(jobRecruitersTable).values({
        tenantId: employer,
        jobId: id,
        recruiterUserId: users.owner!.id,
        assignedByUserId: users.admin!.id,
      });
      await tx.insert(jobPipelinesTable).values({ tenantId: employer, jobId: id, autoRun: false });
      await tx.insert(applicationsTable).values({
        id: state.applications[kind]!,
        tenantId: agency,
        jobId: id,
        candidateId: state.candidateId,
        stage: "interview_scheduled",
        entryType: "manual",
      });
    }
  });
  console.log(
    "Prepared synthetic agency/employer/portal records; private browser authentication: generated-artifacts/native-scheduling-private.json",
  );
}
async function httpChecks() {
  assert.ok(
    !state.schedules.mixed,
    "HTTP phase already attempted; inspect and clean up before rerunning",
  );
  const input = {
    applicationId: state.applications.mixed,
    interviewerId: state.users.interviewer!.id,
    interviewerName: "Synthetic interviewer",
    type: "technical",
    scheduledAt: "2035-11-01T10:00:00.000Z",
    durationMinutes: 45,
    notes: "PRIVATE STAFF NOTE — must not reach candidate",
    requestId: randomUUID(),
  };
  assert.equal((await request(null, "/api/coordinator/schedules", "POST", input)).status, 401);
  assert.equal(
    (await request("candidate", "/api/coordinator/schedules", "POST", input)).status,
    403,
  );
  assert.equal((await request("other", "/api/coordinator/schedules", "POST", input)).status, 404);
  assert.equal(
    (
      await request("owner", "/api/coordinator/schedules", "POST", {
        ...input,
        applicationId: state.applications.draft,
      })
    ).status,
    403,
  );
  const created = await json("owner", "/api/coordinator/schedules", "POST", input);
  state.schedules.mixed = created.id;
  await save();
  assert.equal(created.status, "pending");
  assert.equal((await json("owner", "/api/coordinator/schedules", "POST", input)).id, created.id);
  assert.ok((await list()).some((row) => row.id === created.id));
  assert.ok((await list("interviewer")).some((row) => row.id === created.id));
  assert.ok(!(await list("other")).some((row) => row.id === created.id));
  const portal = await portalList();
  const proposed = portal.find((row: any) => row.id === created.id);
  assert.ok(proposed?.confirmationVersion, "Cross-tenant candidate proposal visible");
  assert.ok(!JSON.stringify(portal).includes(input.notes));
  assert.ok(!(await portalList("stranger")).some((row) => row.id === created.id));
  const confirmationPath = `/api/portal/interview-schedules/${created.id}/confirmation`;
  const confirmation = { confirm: true, expectedVersion: proposed.confirmationVersion };
  assert.equal((await request("stranger", confirmationPath, "POST", confirmation)).status, 404);
  await json("candidate", confirmationPath, "POST", confirmation);
  let saved = (await list()).find((row) => row.id === created.id);
  assert.equal(saved.status, "confirmed");
  const staleVersion = saved.version;
  saved = await json("owner", `/api/coordinator/schedules/${created.id}`, "PUT", {
    scheduledAt: "2035-11-02T11:30:00.000Z",
    status: "pending",
    expectedVersion: saved.version,
  });
  assert.equal((await request("candidate", confirmationPath, "POST", confirmation)).status, 409);
  assert.equal(
    (
      await request("owner", `/api/coordinator/schedules/${created.id}`, "PUT", {
        scheduledAt: input.scheduledAt,
        expectedVersion: staleVersion,
      })
    ).status,
    409,
  );
  saved = await json("owner", `/api/coordinator/schedules/${created.id}`, "PUT", {
    status: "cancelled",
    expectedVersion: saved.version,
  });
  assert.equal(saved.status, "cancelled");
  assert.equal((await list()).find((row) => row.id === created.id).status, "cancelled");
  assert.ok(!(await portalList()).some((row) => row.id === created.id));
  console.log(
    "PASS: native mixed-path human leg created once, staff/assignment/owner gates, candidate confirmation, reschedule conflicts, cancellation and fresh reads. AI leg NOT executed.",
  );
}
async function finalChecks() {
  const rows = await db
    .select()
    .from(interviewSchedulesTable)
    .where(inArray(interviewSchedulesTable.applicationId, Object.values(state.applications)));
  assert.equal(rows.length, 2, "One browser human schedule and one HTTP mixed schedule expected");
  for (const kind of ["human", "mixed"]) {
    const row = rows.find((row) => row.applicationId === state.applications[kind]);
    assert.ok(row, `${kind} persisted`);
    assert.equal(row.status, "cancelled", `${kind} cancellation persisted`);
    if (kind === "human") {
      assert.equal(row.scheduledAt.toISOString(), "2035-11-04T14:30:00.000Z");
      assert.equal(row.durationMinutes, 45);
    }
  }
  assert.equal((await portalList()).length, 0);
  const confirmations = await db
    .select()
    .from(candidateActionEventsTable)
    .where(
      and(
        eq(candidateActionEventsTable.candidateId, state.candidateId),
        eq(candidateActionEventsTable.eventType, "interview_time_confirmed"),
      ),
    );
  assert.equal(confirmations.length, 2, "Both candidate confirmations recorded exactly once");
  console.log(
    "PASS: both native schedules persisted as cancelled; human browser reschedule time/duration saved; candidate reload excludes both. No full mixed-pilot acceptance claimed.",
  );
}
async function cleanup() {
  assert.match(state.root, /^native_schedule_[a-f0-9-]{36}$/);
  await db.transaction(async (tx) => {
    const [tenant] = await tx
      .select()
      .from(tenantsTable)
      .where(eq(tenantsTable.id, state.tenants[0]!));
    if (!tenant) return;
    assert.equal(tenant.name, `SYNTHETIC scheduler ${state.root}`, "Owned fixture required");
    const schedules = await tx
      .select()
      .from(interviewSchedulesTable)
      .where(inArray(interviewSchedulesTable.applicationId, Object.values(state.applications)));
    const ids = schedules.map((row) => row.id);
    if (ids.length) {
      await tx
        .delete(interviewTimeChangeRequestsTable)
        .where(inArray(interviewTimeChangeRequestsTable.scheduleId, ids));
      await tx
        .delete(interviewOfferedTimesTable)
        .where(inArray(interviewOfferedTimesTable.scheduleId, ids));
      await tx
        .delete(interviewSchedulesTable)
        .where(
          and(
            inArray(interviewSchedulesTable.id, ids),
            inArray(interviewSchedulesTable.tenantId, state.tenants),
          ),
        );
    }
    await tx
      .delete(candidateActionEventsTable)
      .where(eq(candidateActionEventsTable.candidateId, state.candidateId));
    for (const table of [
      userNotificationsTable,
      auditLogsTable,
      applicationsTable,
      jobRecruitersTable,
      jobPipelinesTable,
      jobsTable,
      candidatesTable,
      usersTable,
    ]) {
      await tx.delete(table).where(inArray(table.tenantId, state.tenants));
    }
    await tx.delete(tenantsTable).where(eq(tenantsTable.id, state.tenants[1]!));
    await tx.delete(tenantsTable).where(eq(tenantsTable.id, state.tenants[2]!));
    await tx.delete(tenantsTable).where(eq(tenantsTable.id, state.tenants[0]!));
  });
  assert.equal(
    (await db.select().from(tenantsTable).where(inArray(tenantsTable.id, state.tenants))).length,
    0,
  );
  assert.equal(
    (
      await db
        .select()
        .from(usersTable)
        .where(
          inArray(
            usersTable.id,
            Object.values(state.users).map((user) => user.id),
          ),
        )
    ).length,
    0,
  );
  assert.equal(
    (
      await db
        .select()
        .from(interviewSchedulesTable)
        .where(inArray(interviewSchedulesTable.applicationId, Object.values(state.applications)))
    ).length,
    0,
  );
  await unlink(statePath);
  console.log("Removed owned synthetic fixture and private authentication journal.");
}
async function main() {
  assert.notEqual(process.env.NODE_ENV, "production", "Development fixture only");
  const mode = process.argv[2];
  assert.ok(["prepare", "http", "final", "cleanup"].includes(mode ?? ""));
  if (mode === "prepare") return prepare();
  state = JSON.parse(await readFile(statePath, "utf8"));
  assert.equal(
    (await db.execute(fingerprintSql)).rows[0]!.fingerprint,
    state.fingerprint,
    "Database changed; refusing fixture access",
  );
  if (mode === "http") await httpChecks();
  if (mode === "final") await finalChecks();
  if (mode === "cleanup") await cleanup();
}
main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
