import { after, before, mock, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { and, eq, inArray } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import {
  dbAdmin,
  pool,
  tenantsTable,
  candidatesTable,
  candidateCareerProfilesTable,
  jobsTable,
  candidateActionEventsTable,
  candidateMarketEventsSentTable,
  candidateErasureTombstonesTable,
  requestDbContext,
} from "@workspace/db";

import { readFileSync } from "node:fs";

const prefix = `role_safe_${crypto.randomUUID()}_`;
const tenantId = prefix + "tenant";
const candidateId = prefix + "candidate";
const company = prefix + "Employer";
const jobIds: string[] = [];
const sent: unknown[] = [];
let failTransport = false;
let accepted = true;
let fixtureReady = false;
const policy = await import("./role-alert-policy");
let contextReads = 0;
let beforeHandoff: (() => Promise<void>) | undefined;
mock.module(new URL("./role-alert-policy.ts", import.meta.url), {
  namedExports: {
    ...policy,
    loadRoleAlertContext: async (...args: Parameters<typeof policy.loadRoleAlertContext>) => {
      contextReads++;
      // Simulate a committed withdrawal after initial eligibility/claim and
      // before the sender's final check, without calling any real provider.
      if (contextReads === 2 && beforeHandoff) await beforeHandoff();
      return policy.loadRoleAlertContext(...args);
    },
  },
});
const email = await import("./email");
mock.module(new URL("./email.ts", import.meta.url), {
  namedExports: {
    ...email,
    sendEmail: async (value: unknown) => {
      sent.push(value);
      if (failTransport) throw new Error("Uncertain test-only provider outcome");
      return { ok: accepted, messageId: "test-only-intercepted" };
    },
  },
});
const { recordRoleOpenAtTarget } = await import("./market-event-emitter");

before(async () => {
  // Refuse shared development and production databases, even on direct invocation.
  const expected = process.env.ROLE_ALERT_FIXTURE_DATA_DIRECTORY;
  assert.ok(expected?.includes("/role-alert-test-"), "Run test:role-alerts in its private sandbox");
  assert.equal(process.env.NODE_ENV, "test");
  const {
    rows: [identity],
  } = await pool.query(
    "SELECT current_setting('data_directory') AS directory, inet_server_addr() AS address",
  );
  assert.equal(identity.directory, expected);
  assert.equal(identity.address, null);
  const tables = {
    tenantsTable,
    candidatesTable,
    candidateCareerProfilesTable,
    jobsTable,
    candidateActionEventsTable,
    candidateMarketEventsSentTable,
    candidateErasureTombstonesTable,
  };
  const selected: Record<string, unknown> = { ...tables };
  for (const table of Object.values(tables)) {
    for (const column of getTableConfig(table).columns) {
      const enumColumn = column as typeof column & { enum?: { enumName: string } };
      if (enumColumn.enum) selected[`enum_${enumColumn.enum.enumName}`] = enumColumn.enum;
    }
  }
  const require = createRequire(new URL("../../../../lib/db/package.json", import.meta.url));
  const { generateDrizzleJson, generateMigration } = await import(
    require.resolve("drizzle-kit/api")
  );
  const statements: string[] = await generateMigration(
    generateDrizzleJson({}),
    generateDrizzleJson(selected),
  );
  for (const statement of statements) {
    if (/^\s*ALTER TABLE[\s\S]*FOREIGN KEY/.test(statement)) continue;
    assert.match(statement, /^\s*CREATE (TYPE|TABLE|UNIQUE INDEX|INDEX)\b/);
    await pool.query(statement);
  }
  fixtureReady = true;
  await dbAdmin.insert(tenantsTable).values({ id: tenantId, name: company, slug: tenantId });
  await dbAdmin.insert(candidatesTable).values({
    id: candidateId,
    tenantId,
    firstName: "Fixture",
    lastName: "Candidate",
    email: `${prefix}candidate@example.invalid`,
    pool: "tenant",
  });
  await dbAdmin
    .insert(candidateCareerProfilesTable)
    .values({ candidateId, targetCompanies: [company] });
});
after(async () => {
  if (!fixtureReady) {
    await pool.end();
    return;
  }
  await dbAdmin
    .delete(candidateMarketEventsSentTable)
    .where(eq(candidateMarketEventsSentTable.candidateId, candidateId));
  await dbAdmin
    .delete(candidateActionEventsTable)
    .where(eq(candidateActionEventsTable.candidateId, candidateId));
  await dbAdmin
    .delete(candidateCareerProfilesTable)
    .where(eq(candidateCareerProfilesTable.candidateId, candidateId));
  await dbAdmin.delete(candidatesTable).where(eq(candidatesTable.id, candidateId));
  if (jobIds.length) await dbAdmin.delete(jobsTable).where(inArray(jobsTable.id, jobIds));
  await dbAdmin.delete(tenantsTable).where(eq(tenantsTable.id, tenantId));
  await pool.end();
});
async function job(
  status: typeof jobsTable.$inferInsert.status = "published",
  confidential = false,
) {
  const jobId = prefix + crypto.randomUUID();
  jobIds.push(jobId);
  await dbAdmin.insert(jobsTable).values({
    id: jobId,
    tenantId,
    title: "Current public title",
    description: "Private test fixture",
    status,
    isConfidential: confidential,
  });
  contextReads = 0;
  return jobId;
}
async function emit(jobId: string) {
  await recordRoleOpenAtTarget({
    candidateId,
    jobId,
    companyName: "STALE_OR_FORGED_COMPANY",
    roleTitle: "STALE_OR_FORGED_TITLE",
  });
}
async function events(jobId: string) {
  return (
    await dbAdmin
      .select()
      .from(candidateActionEventsTable)
      .where(
        and(
          eq(candidateActionEventsTable.candidateId, candidateId),
          eq(candidateActionEventsTable.eventType, "role_open_at_target"),
        ),
      )
  ).filter((row) => row.payload?.jobId === jobId);
}
async function claims(jobId: string) {
  return dbAdmin
    .select()
    .from(candidateMarketEventsSentTable)
    .where(
      and(
        eq(candidateMarketEventsSentTable.candidateId, candidateId),
        eq(candidateMarketEventsSentTable.eventKey, `role_open_at_target:${jobId}`),
      ),
    );
}
test("published positive: current canonical content, one feed event and one email on concurrent retries", async () => {
  const jobId = await job();
  await Promise.all([emit(jobId), emit(jobId), emit(jobId)]);
  assert.equal((await events(jobId)).length, 1);
  assert.equal((await claims(jobId)).length, 1);
  assert.equal(sent.length, 1);
  assert.equal(JSON.stringify(sent).includes("STALE_OR_FORGED"), false);
  assert.equal(JSON.stringify(sent).includes("Current public title"), true);
});
test("draft, pending, active, paused, rejected, closed and confidential jobs create no alert or claim", async () => {
  const count = sent.length;
  for (const status of [
    "draft",
    "pending_approval",
    "active",
    "paused",
    "rejected",
    "closed",
  ] as const) {
    const jobId = await job(status);
    await emit(jobId);
    assert.equal((await events(jobId)).length, 0);
    assert.equal((await claims(jobId)).length, 0);
  }
  const confidential = await job("published", true);
  await emit(confidential);
  assert.equal((await events(confidential)).length, 0);
  assert.equal((await claims(confidential)).length, 0);
  assert.equal(sent.length, count);
});
test("deferred opening waits for publication and declassification, then stays idempotent across old claims", async () => {
  const count = sent.length;
  const jobId = await job("pending_approval", true);
  await emit(jobId);
  await dbAdmin.update(jobsTable).set({ status: "active" }).where(eq(jobsTable.id, jobId));
  await emit(jobId);
  await dbAdmin.update(jobsTable).set({ status: "published" }).where(eq(jobsTable.id, jobId));
  await emit(jobId);
  assert.equal(sent.length, count);
  assert.equal((await events(jobId)).length, 0);
  await dbAdmin.update(jobsTable).set({ isConfidential: false }).where(eq(jobsTable.id, jobId));
  await emit(jobId);
  assert.equal(sent.length, count + 1);
  await dbAdmin
    .update(candidateMarketEventsSentTable)
    .set({ sentAt: new Date(0) })
    .where(
      and(
        eq(candidateMarketEventsSentTable.candidateId, candidateId),
        eq(candidateMarketEventsSentTable.eventKey, `role_open_at_target:${jobId}`),
      ),
    );
  await dbAdmin.update(jobsTable).set({ status: "active" }).where(eq(jobsTable.id, jobId));
  await emit(jobId);
  await dbAdmin.update(jobsTable).set({ status: "published" }).where(eq(jobsTable.id, jobId));
  await Promise.all([emit(jobId), emit(jobId)]);
  assert.equal((await events(jobId)).length, 1);
  assert.equal(sent.length, count + 1);
});
test("historical feeds and digest counts use current publication, canonical text and subscription", async () => {
  const jobId = await job();
  await emit(jobId);
  const visible = async () =>
    (await policy.currentRoleOpenEvents(candidateId, new Date(0))).filter(
      (event) => event.payload.jobId === jobId,
    );
  assert.equal((await visible()).length, 1);
  await dbAdmin
    .update(jobsTable)
    .set({ title: "Updated public title" })
    .where(eq(jobsTable.id, jobId));
  assert.equal((await visible())[0].payload.roleTitle, "Updated public title");
  for (const status of ["closed", "paused", "active", "pending_approval"] as const) {
    await dbAdmin.update(jobsTable).set({ status }).where(eq(jobsTable.id, jobId));
    assert.equal((await visible()).length, 0);
  }
  await dbAdmin
    .update(jobsTable)
    .set({ status: "published", isConfidential: true })
    .where(eq(jobsTable.id, jobId));
  assert.equal((await visible()).length, 0);
  await dbAdmin.update(jobsTable).set({ isConfidential: false }).where(eq(jobsTable.id, jobId));
  await dbAdmin
    .update(candidateCareerProfilesTable)
    .set({ targetCompanies: [] })
    .where(eq(candidateCareerProfilesTable.candidateId, candidateId));
  assert.equal((await visible()).length, 0);
  await dbAdmin
    .update(candidateCareerProfilesTable)
    .set({ targetCompanies: [company] })
    .where(eq(candidateCareerProfilesTable.candidateId, candidateId));
  assert.equal((await visible()).length, 1);
  await dbAdmin.delete(jobsTable).where(eq(jobsTable.id, jobId));
  assert.equal((await visible()).length, 0);
});
test("route wiring defers creation and uses guarded explicit publication", () => {
  const source = readFileSync(new URL("../routes/jobs.ts", import.meta.url), "utf8");
  const creation = source.slice(
    source.indexOf('router.post("/jobs"'),
    source.indexOf("async function fanOutRoleOpenAlerts"),
  );
  assert.ok(creation.length > 0);
  assert.doesNotMatch(creation, /recordRoleOpenAtTarget|void fanOutRoleOpenAlerts/);
  const publication = source.slice(
    source.indexOf('router.patch("/jobs/:jobId/publish"'),
    source.indexOf('router.patch("/jobs/:jobId/close"'),
  );
  assert.match(publication, /eq\(jobsTable.status, "active"\)/);
  assert.match(publication, /void fanOutRoleOpenAlerts\(updated.id\)/);
  assert.match(source, /existing.status !== "published" \|\| existing.isConfidential/);
});
test("role processing does not inherit a completed employer request connection", async () => {
  const jobId = await job();
  const count = sent.length;
  const releasedDb = new Proxy(dbAdmin, {
    get() {
      throw new Error("Employer request connection has been released");
    },
  });
  await requestDbContext.run(
    { db: releasedDb, tenantId: "other_employer", isPlatformAdmin: false },
    () => emit(jobId),
  );
  const visible = await requestDbContext.run(
    { db: releasedDb, tenantId: "candidate_home_tenant", isPlatformAdmin: false },
    () => policy.currentRoleOpenEvents(candidateId, new Date(0)),
  );
  assert.equal(
    visible.some((event) => event.payload.jobId === jobId),
    true,
  );
  assert.equal(sent.length, count + 1);
  assert.equal((await events(jobId)).length, 1);
});
test("DNC and paused discovery retain eligible private activity but consume no email claim", async () => {
  for (const field of ["doNotContact", "discoveryPaused"] as const) {
    await dbAdmin
      .update(candidatesTable)
      .set({ [field]: true })
      .where(eq(candidatesTable.id, candidateId));
    const jobId = await job();
    const count = sent.length;
    await emit(jobId);
    assert.equal((await events(jobId)).length, 1);
    assert.equal((await claims(jobId)).length, 0);
    assert.equal(sent.length, count);
    await dbAdmin
      .update(candidatesTable)
      .set({ [field]: false })
      .where(eq(candidatesTable.id, candidateId));
    await emit(jobId);
    assert.equal((await events(jobId)).length, 1);
    assert.equal(sent.length, count + 1);
  }
});
test("withdrawn or malformed subscriptions create no activity or email", async () => {
  const count = sent.length;
  for (const targets of [[], [null, 12], "malformed", ["Another employer"]]) {
    await dbAdmin
      .update(candidateCareerProfilesTable)
      .set({ targetCompanies: targets as unknown as string[] })
      .where(eq(candidateCareerProfilesTable.candidateId, candidateId));
    const jobId = await job();
    await emit(jobId);
    assert.equal((await events(jobId)).length, 0);
    assert.equal((await claims(jobId)).length, 0);
  }
  assert.equal(sent.length, count);
  await dbAdmin
    .update(candidateCareerProfilesTable)
    .set({ targetCompanies: [company] })
    .where(eq(candidateCareerProfilesTable.candidateId, candidateId));
});
test("missing or synthetic destination retains private activity without consuming a claim", async () => {
  const count = sent.length;
  for (const destination of [
    "",
    "not-an-email",
    "two@@addresses",
    "with space@example.invalid",
    `${prefix}placeholder@unknown.local`,
    `${prefix}placeholder@import.local`,
    `${prefix}placeholder@UNKNOWN.LOCAL `,
  ]) {
    await dbAdmin
      .update(candidatesTable)
      .set({ email: destination })
      .where(eq(candidatesTable.id, candidateId));
    const jobId = await job();
    await emit(jobId);
    assert.equal((await events(jobId)).length, 1);
    assert.equal((await claims(jobId)).length, 0);
  }
  assert.equal(sent.length, count);
  await dbAdmin
    .update(candidatesTable)
    .set({ email: `${prefix}candidate@example.invalid` })
    .where(eq(candidatesTable.id, candidateId));
});
test("job withdrawal, confidentiality, opt-out and subscription withdrawal are rechecked before transport", async () => {
  const count = sent.length;
  for (const change of [
    "unpublish",
    "closed",
    "confidential",
    "dnc",
    "pause",
    "unsubscribe",
    "erasure",
    "pending",
    "destination",
  ] as const) {
    const jobId = await job();
    beforeHandoff = async () => {
      if (change === "unpublish")
        await dbAdmin.update(jobsTable).set({ status: "active" }).where(eq(jobsTable.id, jobId));
      if (change === "closed")
        await dbAdmin.update(jobsTable).set({ status: "closed" }).where(eq(jobsTable.id, jobId));
      if (change === "confidential")
        await dbAdmin
          .update(jobsTable)
          .set({ isConfidential: true })
          .where(eq(jobsTable.id, jobId));
      if (change === "dnc")
        await dbAdmin
          .update(candidatesTable)
          .set({ doNotContact: true })
          .where(eq(candidatesTable.id, candidateId));
      if (change === "pause")
        await dbAdmin
          .update(candidatesTable)
          .set({ discoveryPaused: true })
          .where(eq(candidatesTable.id, candidateId));
      if (change === "unsubscribe")
        await dbAdmin
          .update(candidateCareerProfilesTable)
          .set({ targetCompanies: [] })
          .where(eq(candidateCareerProfilesTable.candidateId, candidateId));
      if (change === "erasure")
        await dbAdmin
          .update(candidatesTable)
          .set({ dataErasedAt: new Date() })
          .where(eq(candidatesTable.id, candidateId));
      if (change === "pending")
        await dbAdmin
          .update(candidatesTable)
          .set({ pool: "pending_profile" })
          .where(eq(candidatesTable.id, candidateId));
      if (change === "destination")
        await dbAdmin
          .update(candidatesTable)
          .set({ email: "" })
          .where(eq(candidatesTable.id, candidateId));
    };
    try {
      await emit(jobId);
      assert.equal(sent.length, count);
      assert.equal(
        (await claims(jobId)).length,
        1,
        "acquired claims remain conservative, not automatically released",
      );
    } finally {
      beforeHandoff = undefined;
      await dbAdmin
        .update(candidatesTable)
        .set({
          doNotContact: false,
          discoveryPaused: false,
          dataErasedAt: null,
          pool: "tenant",
          email: `${prefix}candidate@example.invalid`,
        })
        .where(eq(candidatesTable.id, candidateId));
      await dbAdmin
        .update(candidateCareerProfilesTable)
        .set({ targetCompanies: [company] })
        .where(eq(candidateCareerProfilesTable.candidateId, candidateId));
    }
  }
});
test("incomplete identities and deleted career profiles create no activity or claim", async () => {
  const count = sent.length;
  await dbAdmin
    .update(candidatesTable)
    .set({ pool: "pending_profile" })
    .where(eq(candidatesTable.id, candidateId));
  const pending = await job();
  await emit(pending);
  assert.equal((await policy.currentRoleOpenEvents(candidateId, new Date(0))).length, 0);
  assert.equal((await events(pending)).length, 0);
  assert.equal((await claims(pending)).length, 0);
  await dbAdmin
    .update(candidatesTable)
    .set({ pool: "tenant" })
    .where(eq(candidatesTable.id, candidateId));
  await dbAdmin
    .delete(candidateCareerProfilesTable)
    .where(eq(candidateCareerProfilesTable.candidateId, candidateId));
  const withdrawn = await job();
  await emit(withdrawn);
  assert.equal((await events(withdrawn)).length, 0);
  assert.equal((await claims(withdrawn)).length, 0);
  assert.equal(sent.length, count);
  await dbAdmin
    .insert(candidateCareerProfilesTable)
    .values({ candidateId, targetCompanies: [company] });
});
test("old claims cannot resend a role opening after six hours", async () => {
  const jobId = await job();
  const count = sent.length;
  await emit(jobId);
  await emit(jobId);
  assert.equal(sent.length, count + 1);
  await dbAdmin
    .update(candidateMarketEventsSentTable)
    .set({ sentAt: new Date(Date.now() - 6 * 60 * 60 * 1000 - 1000) })
    .where(
      and(
        eq(candidateMarketEventsSentTable.candidateId, candidateId),
        eq(candidateMarketEventsSentTable.eventKey, `role_open_at_target:${jobId}`),
      ),
    );
  await Promise.all([emit(jobId), emit(jobId)]);
  assert.equal(sent.length, count + 1);
  assert.equal((await events(jobId)).length, 1);
});
test("retained erasure tombstones prevent new activity even if the candidate row remains", async () => {
  const jobId = await job();
  const count = sent.length;
  await dbAdmin.insert(candidateErasureTombstonesTable).values({ subjectId: candidateId });
  try {
    await emit(jobId);
    assert.equal((await policy.currentRoleOpenEvents(candidateId, new Date(0))).length, 0);
    assert.equal((await events(jobId)).length, 0);
    assert.equal((await claims(jobId)).length, 0);
    assert.equal(sent.length, count);
  } finally {
    await dbAdmin
      .delete(candidateErasureTombstonesTable)
      .where(eq(candidateErasureTombstonesTable.subjectId, candidateId));
  }
});
test("uncertain transport retains the claim and does not resend on retry", async () => {
  const jobId = await job();
  const count = sent.length;
  failTransport = true;
  await emit(jobId);
  failTransport = false;
  await emit(jobId);
  assert.equal(sent.length, count + 1);
  assert.equal((await events(jobId)).length, 1);
  assert.equal((await claims(jobId)).length, 1);
});
test("explicit transport failure also retains its claim without immediate resend", async () => {
  const jobId = await job();
  const count = sent.length;
  accepted = false;
  try {
    await emit(jobId);
  } finally {
    accepted = true;
  }
  await emit(jobId);
  assert.equal(sent.length, count + 1);
  assert.equal((await claims(jobId)).length, 1);
});
test("erased and missing candidates cannot create activity, claims or email", async () => {
  // Erasure is irreversible in the fixture, just as it is in production.
  const jobId = await job();
  const count = sent.length;
  await dbAdmin
    .update(candidatesTable)
    .set({ dataErasedAt: new Date() })
    .where(eq(candidatesTable.id, candidateId));
  await emit(jobId);
  await recordRoleOpenAtTarget({
    candidateId: prefix + "missing",
    jobId,
    companyName: company,
    roleTitle: "Ignored",
  });
  assert.equal((await events(jobId)).length, 0);
  assert.equal((await claims(jobId)).length, 0);
  assert.equal(sent.length, count);
});
