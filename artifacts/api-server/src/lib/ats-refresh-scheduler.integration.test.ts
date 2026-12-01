import { before, beforeEach, after, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { eq } from "drizzle-orm";
import { getTableConfig, type AnyPgTable } from "drizzle-orm/pg-core";
import {
  dbAdmin,
  pool,
  usersTable,
  tenantsTable,
  jobsTable,
  candidatesTable,
  applicationsTable,
  recruitingWorkflowsTable as workflows,
  employerAtsBindingsTable as bindings,
  atsImportedApplicationsTable as imports,
  atsImportObservationsTable as observations,
  atsRefreshSchedulesTable as schedules,
  atsRefreshRunsTable as runs,
} from "@workspace/db";
import { controlAtsSchedule, readAtsSchedule } from "./ats-refresh-schedules";
import { runAtsRefreshTick } from "./ats-refresh-scheduler";
import { readAtsImportHistory, refreshAtsImport } from "./ats-import-refresh";
import { readAtsStageOwnership } from "./ats-stage-ownership";
import { stageObservationView } from "./ats-stage-observation";
import { resolveWorkflowJobAccess, candidateAllowed } from "../routes/recruiting-workflows";
import type { AtsScheduleInput } from "@workspace/api-zod";
import type { GreenhouseGateway } from "./ats-connectors/greenhouse-gateway";

if (!process.env.ATS_REFRESH_FIXTURE_DIRECTORY)
  throw new Error("Run through scripts/test-ats-refresh-isolated.mjs");

const scope = {
  tenantId: "employer",
  jobId: "job",
  actorId: "admin",
  actorName: "Fixture admin",
  canEdit: true,
  canApprove: false,
};
let paths: string[];
let hook: ((path: string) => Promise<void>) | null;
let connected: boolean;
let confidential: boolean;
let missing: boolean;
let wrongPerson: boolean;
let providerFailure: boolean;
let visible: Parameters<typeof readAtsSchedule>[2];
const gateway: GreenhouseGateway = {
  connections: async () => (connected ? [{ id: "fixture-connection" }] : []),
  async read(connectionId, path) {
    assert.equal(connectionId, "fixture-connection");
    assert.match(path, /^\/v3\/(?:jobs\?ids=101|applications\?ids=30[34])$/);
    paths.push(path);
    await hook?.(path);
    if (providerFailure) throw new Error("PRIVATE provider response must not be saved");
    if (path.startsWith("/v3/jobs"))
      return [
        {
          id: 101,
          name: "Synthetic role",
          status: "open",
          confidential,
        },
      ];
    return missing
      ? []
      : [
          {
            id: Number(path.split("=")[1]),
            candidate_id: wrongPerson ? 999 : 202,
            job_id: 101,
            prospect: false,
            status: "in_process",
            stage_name: "Screen",
          },
        ];
  },
};
// Only unrelated domain fixture tables are mirrors; ATS tables use the real DDL,
// including uniqueness, foreign keys and private RLS restrictions.
async function mirror(table: AnyPgTable) {
  const config = getTableConfig(table);
  await pool.query(
    `CREATE TABLE "${config.name}" (${config.columns
      .map(
        (c) =>
          `"${c.name}" ${c.enumValues ? (c.getSQLType().endsWith("[]") ? "text[]" : "text") : c.getSQLType()}`,
      )
      .join(",")})`,
  );
  const pk = config.columns.find((c) => c.primary);
  if (pk) await pool.query(`ALTER TABLE "${config.name}" ADD PRIMARY KEY("${pk.name}")`);
}
before(async () => {
  assert.equal(
    (await pool.query("SHOW data_directory")).rows[0].data_directory,
    process.env.ATS_REFRESH_FIXTURE_DIRECTORY,
    "refuse a non-disposable database",
  );
  await pool.query("CREATE ROLE lexy_app NOLOGIN");
  for (const table of [
    usersTable,
    tenantsTable,
    jobsTable,
    candidatesTable,
    applicationsTable,
    workflows,
    bindings,
  ])
    await mirror(table);
  for (const migration of [
    "0092_ats_imports.sql",
    "0093_ats_import_refresh.sql",
    "0094_ats_refresh_schedules.sql",
  ])
    await pool.query(
      await readFile(new URL(`../../../../lib/db/drizzle/${migration}`, import.meta.url), "utf8"),
    );
});
after(async () => {
  await pool.end();
});
beforeEach(async () => {
  await pool.query(
    "TRUNCATE ats_refresh_runs, ats_refresh_schedules, ats_import_observations, ats_imported_applications, recruiting_workflows, employer_ats_bindings, applications, candidates, jobs, users, tenants CASCADE",
  );
  paths = [];
  hook = null;
  connected = true;
  confidential = false;
  missing = false;
  wrongPerson = false;
  providerFailure = false;
  await dbAdmin
    .insert(tenantsTable)
    .values({ id: "employer", name: "Synthetic employer", slug: "employer" });
  await dbAdmin.insert(usersTable).values({
    id: "admin",
    tenantId: "employer",
    role: "tenant_admin",
    status: "active",
    name: "Fixture admin",
    email: "admin@example.invalid",
    passwordHash: "unused",
  });
  await dbAdmin.insert(jobsTable).values({
    id: "job",
    tenantId: "employer",
    title: "Synthetic role",
    description: "Fixture",
    status: "active",
    isConfidential: false,
  });
  await dbAdmin.insert(candidatesTable).values({
    id: "person",
    tenantId: "employer",
    firstName: "Synthetic",
    lastName: "Person",
    email: "person@example.invalid",
    pool: "tenant",
  });
  await dbAdmin.insert(applicationsTable).values({
    id: "native-app",
    tenantId: "employer",
    candidateId: "person",
    jobId: "job",
    stage: "applied",
  });
  await dbAdmin.insert(workflows).values({
    id: "workflow",
    tenantId: "employer",
    jobId: "job",
    candidateId: "person",
    journeyId: "fixture-journey",
    journeyVersion: 1,
    interviewPath: "human",
    revision: 1,
    status: "completed",
    createdById: "admin",
    steps: [
      {
        key: "hiring_decision",
        label: "Decision",
        authority: "human_review",
        status: "completed",
        evidence: null,
        offerRouting: {
          mode: "external",
          ownerUserId: "admin",
          approverUserId: null,
          senderUserId: null,
          externalSystem: "Greenhouse",
          externalApplicationUrl: null,
          configuredBy: "admin",
          configuredAt: new Date(0).toISOString(),
        },
        atsHandoff: {
          mapping: {
            system: "Greenhouse",
            accountRef: "employer-account",
            externalJobId: "101",
            externalCandidateId: "202",
            externalApplicationId: "303",
            mappedBy: "admin",
            mappedAt: new Date(0).toISOString(),
          },
        } as NonNullable<(typeof workflows.$inferSelect.steps)[number]["atsHandoff"]>,
      },
    ],
  });
  await dbAdmin.insert(bindings).values({
    tenantId: "employer",
    connectionId: "fixture-connection",
    accountRef: "employer-account",
    revision: 2,
    status: "active",
    allocatedBy: "platform",
    confirmedBy: "admin",
  });
  await dbAdmin.insert(imports).values(
    ["303", "304"].map((id) => ({
      id: `record-${id}`,
      tenantId: "employer",
      jobId: "job",
      workflowId: "workflow",
      accountRef: "employer-account",
      externalJobId: "101",
      externalApplicationId: id,
      importedBy: "admin",
      observedAt: new Date(0),
      snapshot: {
        job: { id: "101", name: "Original role", status: "open" },
        application: { id, candidateId: "202", status: "in_process", stageName: "Original stage" },
      },
    })),
  );
  const [actor] = await dbAdmin.select().from(usersTable).where(eq(usersTable.id, "admin"));
  const gate = await resolveWorkflowJobAccess(actor, "job");
  visible = (h, id) => candidateAllowed(h, gate, id);
});

const state = () => readAtsSchedule(scope, "workflow", visible);
async function enable(ids = ["record-303", "record-304"], extra: Partial<AtsScheduleInput> = {}) {
  return controlAtsSchedule(
    scope,
    "workflow",
    {
      action: "enable",
      expectedScheduleRevision: (await state()).schedule?.revision ?? 0,
      expectedWorkflowRevision: 1,
      expectedBindingRevision: 2,
      recordIds: ids,
      intervalMinutes: 60,
      acknowledgeReadOnly: true,
      ...extra,
    },
    visible,
  );
}
const due = () => dbAdmin.update(schedules).set({ nextRunAt: new Date(0) });
const tick = () => runAtsRefreshTick(gateway);
const snapshot = () =>
  dbAdmin
    .select()
    .from(imports)
    .where(eq(imports.id, "record-303"))
    .then((r) => r[0]);

const stageState = () => readAtsStageOwnership(scope, "workflow", visible);

test("ownership view reads only the mapped application, without provider calls or hiring writes", async () => {
  const original = await snapshot();
  const custom = "Employer custom · Offer accepted / Hired";
  await dbAdmin
    .update(imports)
    .set({
      observedAt: new Date(),
      snapshot: {
        ...original.snapshot,
        application: {
          ...original.snapshot.application,
          stageName: custom,
          status: "hired",
        },
      },
    })
    .where(eq(imports.id, original.id));
  const beforeNative = await dbAdmin.select().from(applicationsTable);
  const beforeWorkflows = await dbAdmin.select().from(workflows);
  const result = await stageState();
  assert.equal(result.stageObservation?.state, "current");
  assert.equal(result.stageObservation?.stageLabel, custom);
  assert.equal(result.stageObservation?.provider, "Greenhouse");
  assert.equal(paths.length, 0, "polling never contacts the provider");
  assert.deepEqual(await dbAdmin.select().from(applicationsTable), beforeNative);
  assert.deepEqual(await dbAdmin.select().from(workflows), beforeWorkflows);
});

test("stage observations distinguish stale, missing, invalid time and unavailable data", async () => {
  const original = await snapshot();
  assert.equal((await stageState()).stageObservation?.state, "stale");
  assert.equal(
    stageObservationView({ ...original, observedAt: new Date(Date.now() + 3600000) }, undefined)
      .state,
    "unknown",
  );
  assert.equal(
    stageObservationView(
      {
        ...original,
        snapshot: {
          ...original.snapshot,
          application: {
            ...original.snapshot.application,
            stageName: null,
          },
        },
      },
      undefined,
    ).state,
    "missing",
  );
  await refreshAtsImport(
    scope,
    "workflow",
    "record-303",
    {
      expectedWorkflowRevision: 1,
      expectedBindingRevision: 2,
      expectedRecordRevision: 0,
      idempotencyKey: "stage-success",
    },
    visible,
    gateway,
  );
  const successful = (await stageState()).stageObservation!;
  assert.equal(successful.state, "current");
  assert.equal(successful.stageLabel, "Screen");
  assert.ok(successful.observedAt);
  missing = true;
  await refreshAtsImport(
    scope,
    "workflow",
    "record-303",
    {
      expectedWorkflowRevision: 1,
      expectedBindingRevision: 2,
      expectedRecordRevision: 1,
      idempotencyKey: "stage-missing",
    },
    visible,
    gateway,
  );
  const unavailable = (await stageState()).stageObservation!;
  assert.equal(unavailable.state, "missing");
  assert.equal(unavailable.stageLabel, "Screen");
  assert.equal(
    unavailable.observedAt,
    successful.observedAt,
    "only the matching successful checkpoint dates the retained stage",
  );
  assert.ok(unavailable.checkedAt);
});

test("stage read hides stored values after revoked permission, disconnect or changed identity", async () => {
  const original = await snapshot();
  await dbAdmin
    .update(imports)
    .set({
      snapshot: {
        ...original.snapshot,
        application: { ...original.snapshot.application, candidateId: "999" },
      },
    })
    .where(eq(imports.id, original.id));
  assert.equal((await stageState()).stageObservation?.stageLabel, null);
  await dbAdmin
    .update(bindings)
    .set({ status: "disconnected", revision: 3 })
    .where(eq(bindings.tenantId, "employer"));
  const revoked = (await stageState()).stageObservation!;
  assert.equal(revoked.state, "revoked");
  assert.equal(revoked.stageLabel, null);
  assert.equal(revoked.observedAt, null);
  assert.equal(paths.length, 0);
  await assert.rejects(
    readAtsStageOwnership(scope, "workflow", async () => false),
    /Not found/,
  );
  await assert.rejects(
    readAtsStageOwnership({ ...scope, tenantId: "foreign" }, "workflow", visible),
    /Not found/,
  );
  await assert.rejects(
    readAtsStageOwnership({ ...scope, jobId: "foreign" }, "workflow", visible),
    /Not found/,
  );
});

test("external stage ownership survives disconnect and the read has no write side effects", async () => {
  const [workflow] = await dbAdmin.select().from(workflows).where(eq(workflows.id, "workflow"));
  const steps = workflow.steps;
  steps[0].atsStageOwnership = {
    status: "external",
    revision: 1,
    mapping: steps[0].atsHandoff!.mapping!,
    bindingRevision: 2,
    declaredBy: "admin",
    declaredAt: new Date().toISOString(),
    reason: "Employer retains all external hiring-stage control.",
  };
  await dbAdmin.update(workflows).set({ steps }).where(eq(workflows.id, workflow.id));
  await dbAdmin
    .update(bindings)
    .set({ status: "disconnected", revision: 3 })
    .where(eq(bindings.tenantId, "employer"));
  const result = await stageState();
  assert.equal(result.status, "external");
  assert.equal(result.stageObservation?.state, "revoked");
  assert.equal(result.canRelease, true, "explicit employer release remains available");
  assert.equal(paths.length, 0);
});

test("explicit bounded approval persists, checks only selected records, and preserves immutable history", async () => {
  await assert.rejects(enable([], {}));
  await assert.rejects(enable(["record-303"], { acknowledgeReadOnly: false }));
  await assert.rejects(enable(["record-303", "record-303"]));
  await assert.rejects(enable(["unknown"]));
  await assert.rejects(enable(["record-303"], { intervalMinutes: 1 as 60 }));
  await assert.rejects(enable(["record-303"], { expectedBindingRevision: 0 }));
  const configured = await enable(["record-303"]);
  assert.equal(configured.schedule!.status, "enabled");
  assert.equal(paths.length, 0, "configuration has no provider side effects");
  assert.equal((await tick()).processed, 0, "do not run early");
  const baseline = (await snapshot()).snapshot;
  await due();
  await tick();
  const result = await state();
  assert.equal(result.runs[0].status, "completed");
  assert.equal(result.runs[0].items[0].status, "available");
  assert.deepEqual(paths, ["/v3/jobs?ids=101", "/v3/applications?ids=303", "/v3/jobs?ids=101"]);
  assert.deepEqual((await snapshot()).snapshot, baseline);
  assert.equal((await snapshot()).refreshRevision, 1);
  const history = await readAtsImportHistory(scope, "workflow", "record-303", visible);
  assert.equal(history.history.find((h) => h.revision === 0)!.job.name, "Original role");
  assert.equal((await tick()).processed, 0);
  missing = true;
  await due();
  await tick();
  assert.equal((await snapshot()).availability, "unavailable");
  assert.equal((await snapshot()).currentSnapshot!.application.id, "303");
  assert.equal((await state()).runs[0].items[0].status, "unavailable");
  missing = false;
  await due();
  await tick();
  assert.equal((await snapshot()).availability, "available");
  assert.equal((await snapshot()).refreshRevision, 3);
  assert.equal((await dbAdmin.select().from(candidatesTable)).length, 1);
  assert.equal((await dbAdmin.select().from(applicationsTable))[0].stage, "applied");
});

test("persisted record identity changes stop before any provider request", async () => {
  await enable();
  const record = await snapshot();
  await dbAdmin
    .update(imports)
    .set({
      snapshot: {
        ...record.snapshot,
        application: { ...record.snapshot.application, candidateId: "999" },
      },
    })
    .where(eq(imports.id, record.id));
  await due();
  await tick();
  assert.equal(paths.length, 0);
  assert.equal((await state()).schedule!.status, "paused");
  assert.equal((await dbAdmin.select().from(observations)).length, 0);
});

test("a changed selected person between requests fences all later reads and commits", async () => {
  await enable();
  hook = async () => {
    hook = null;
    const record = await snapshot();
    await dbAdmin
      .update(imports)
      .set({
        snapshot: {
          ...record.snapshot,
          application: { ...record.snapshot.application, candidateId: "999" },
        },
      })
      .where(eq(imports.id, record.id));
  };
  await due();
  await tick();
  assert.equal(paths.length, 1);
  assert.equal((await snapshot()).refreshRevision, 0);
  assert.deepEqual(
    (await state()).runs[0].items.map((i) => i.status),
    ["unconfirmed", "not_started"],
  );
});

test("provider confidentiality changing during the application read prevents a saved observation", async () => {
  await enable();
  hook = async (path) => {
    if (path.startsWith("/v3/applications")) confidential = true;
  };
  await due();
  await tick();
  assert.equal((await state()).schedule!.status, "paused");
  assert.equal((await snapshot()).refreshRevision, 0);
  assert.equal(paths.length, 3, "recheck confidentiality before committing");
});

test("local confidentiality prevents scheduled reads but does not prevent pause or review", async () => {
  await enable();
  await dbAdmin.update(jobsTable).set({ isConfidential: true }).where(eq(jobsTable.id, "job"));
  await due();
  await tick();
  assert.equal(paths.length, 0);
  assert.equal((await state()).schedule!.status, "paused");
  await assert.rejects(enable());
  const s = await state();
  await controlAtsSchedule(
    scope,
    "workflow",
    {
      action: "pause",
      expectedScheduleRevision: s.schedule!.revision,
      expectedWorkflowRevision: 1,
      expectedBindingRevision: 2,
    },
    visible,
  );
});

test("current staff status, role and employer ownership are checked before reads and commit", async () => {
  for (const change of [
    { status: "suspended" as const },
    { role: "platform_admin" as const },
    { tenantId: "foreign" },
  ]) {
    await enable();
    await dbAdmin.update(usersTable).set(change).where(eq(usersTable.id, "admin"));
    await due();
    await tick();
    assert.equal(paths.length, 0);
    await dbAdmin
      .update(usersTable)
      .set({
        status: "active",
        role: "tenant_admin",
        tenantId: "employer",
      })
      .where(eq(usersTable.id, "admin"));
    assert.equal((await state()).schedule!.status, "paused");
  }
  await enable();
  hook = async (path) => {
    if (path.startsWith("/v3/applications"))
      await dbAdmin
        .update(usersTable)
        .set({ status: "suspended" })
        .where(eq(usersTable.id, "admin"));
  };
  await due();
  await tick();
  assert.equal((await snapshot()).refreshRevision, 0);
  await dbAdmin.update(usersTable).set({ status: "active" }).where(eq(usersTable.id, "admin"));
  assert.equal((await state()).schedule!.status, "paused");
});

test("provider failures, missing connectors and wrong remote people stop without automatic retries", async () => {
  for (const mode of ["failure", "disconnected", "wrong-person"] as const) {
    await enable();
    providerFailure = mode === "failure";
    connected = mode !== "disconnected";
    wrongPerson = mode === "wrong-person";
    await due();
    await tick();
    const result = await state();
    assert.equal(result.schedule!.status, "paused");
    assert.equal(result.runs[0].status, "stopped");
    assert.deepEqual(
      result.runs[0].items.map((i) => i.status),
      ["unconfirmed", "not_started"],
    );
    assert.equal(JSON.stringify(result).includes("PRIVATE"), false);
    const calls = paths.length;
    await tick();
    assert.equal(paths.length, calls);
    assert.equal((await snapshot()).refreshRevision, 0);
    providerFailure = false;
    connected = true;
    wrongPerson = false;
  }
});

test("a connector revoked after the final job response fences the metadata commit", async () => {
  await enable();
  let jobs = 0;
  hook = async (path) => {
    if (path.startsWith("/v3/jobs") && ++jobs === 2) connected = false;
  };
  await due();
  await tick();
  assert.equal((await snapshot()).refreshRevision, 0);
  assert.equal((await state()).schedule!.status, "paused");
  assert.equal((await dbAdmin.select().from(observations)).length, 0);
});

test("current candidate privacy is rechecked after a provider read", async () => {
  await enable();
  hook = async () => {
    hook = null;
    await dbAdmin
      .update(candidatesTable)
      .set({ doNotContact: true })
      .where(eq(candidatesTable.id, "person"));
  };
  await due();
  await tick();
  assert.equal(paths.length, 1);
  assert.equal((await snapshot()).refreshRevision, 0);
  const [saved] = await dbAdmin.select().from(schedules);
  assert.equal(saved.status, "paused");
  await assert.rejects(
    state(),
    "private schedule details must not survive lost candidate visibility",
  );
});

test("binding revocation stops work, and authorized employers can still review and pause", async () => {
  await enable();
  await dbAdmin.update(bindings).set({ status: "disconnected", revision: 3 });
  await due();
  await tick();
  assert.equal(paths.length, 0);
  assert.equal((await state()).schedule!.status, "paused");
  await assert.rejects(enable());
  const saved = await state();
  await controlAtsSchedule(
    scope,
    "workflow",
    {
      action: "pause",
      expectedScheduleRevision: saved.schedule!.revision,
      expectedWorkflowRevision: 1,
      expectedBindingRevision: 3,
    },
    visible,
  );
});

test("pause fences an in-flight check and a second worker cannot overlap", async () => {
  await enable();
  let release!: () => void, entered!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  hook = async () => {
    hook = null;
    entered();
    await held;
  };
  await due();
  const work = tick();
  try {
    await started;
    assert.equal((await tick()).busy, true);
    const s = await state();
    await controlAtsSchedule(
      scope,
      "workflow",
      {
        action: "pause",
        expectedScheduleRevision: s.schedule!.revision,
        expectedWorkflowRevision: 1,
        expectedBindingRevision: 2,
      },
      visible,
    );
  } finally {
    release();
    await work;
  }
  assert.equal((await snapshot()).refreshRevision, 0);
  assert.equal((await state()).runs[0].status, "stopped");
  assert.equal(paths.length, 1);
});

test("recovery retains checkpoints, marks uncertainty and never replays an interrupted run", async () => {
  await enable();
  const [s] = await dbAdmin.select().from(schedules);
  await dbAdmin.insert(runs).values({
    id: "abandoned",
    tenantId: scope.tenantId,
    jobId: scope.jobId,
    workflowId: "workflow",
    scheduleId: s.id,
    scheduleRevision: s.revision,
    status: "running",
    startedAt: new Date(),
    items: [
      {
        recordId: "record-303",
        expectedRevision: 0,
        status: "available",
        checkedAt: new Date(0).toISOString(),
      },
      { recordId: "record-304", expectedRevision: 0, status: "checking", checkedAt: null },
    ],
  });
  assert.equal((await tick()).interrupted, 1);
  assert.equal(paths.length, 0);
  const result = await state();
  assert.equal(result.schedule!.status, "paused");
  assert.equal(result.runs[0].status, "interrupted");
  assert.deepEqual(
    result.runs[0].items.map((i) => i.status),
    ["available", "unconfirmed"],
  );
  assert.equal((await tick()).interrupted, 0);
});

test("observation replay is idempotent and a concurrent manual refresh cannot overwrite it", async () => {
  const input = {
    expectedWorkflowRevision: 1,
    expectedBindingRevision: 2,
    expectedRecordRevision: 0,
    idempotencyKey: "fixture-refresh-key",
  };
  await refreshAtsImport(scope, "workflow", "record-303", input, visible, gateway);
  const calls = paths.length;
  await refreshAtsImport(scope, "workflow", "record-303", input, visible, gateway);
  assert.equal(paths.length, calls);
  assert.equal((await dbAdmin.select().from(observations)).length, 1);
  await assert.rejects(
    refreshAtsImport(
      scope,
      "workflow",
      "record-303",
      {
        ...input,
        idempotencyKey: "different-refresh-key",
      },
      visible,
      gateway,
    ),
  );
});
