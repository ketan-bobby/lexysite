import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { once } from "node:events";
import { registerHooks } from "node:module";
import { test } from "node:test";
import express from "express";
import { eq, sql } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import {
  aiJobsTable,
  candidateEvaluationsTable,
  candidatesTable,
  interviewPlansTable,
  interviewSessionsTable,
  interviewSummariesTable,
  jobsTable,
  tenantsTable,
  usersTable,
  tenantAiBrandProfilesTable,
  dbAdmin,
  pool,
  qorInterviewRequestsTable as requests,
  qorPartnerCredentialsTable as credentials,
} from "@workspace/db";
import { issueToken } from "../lib/auth-token";
import { qorDigest } from "../lib/qor-interview-policy";
import { scrubQorInterviewRequests } from "../lib/qor-interview-erasure";
import { createSessionRevocationGuard } from "../middlewares/sessionRevocation";
import { withTenantContext } from "../middlewares/withTenantContext";
import { createQorInterviewRouter } from "./qor-interviews";
import { qorInvitationDispatcher } from "../lib/qor-invitation-dispatch";

// Generate only the native table shape needed by the HTTP harness; apply the
// actual additive QOR migration below, not a hand-maintained QOR table double.
async function nativeTables(tables: PgTable[]) {
  const names = (name: string) => `"${name.replaceAll('"', '""')}"`;
  const literals = (literal: string) => `'${literal.replaceAll("'", "''")}'`;
  const enums = new Map<string, string[]>();
  const fragments = tables.map((table) => {
    const config = getTableConfig(table);
    const columns = config.columns.map((col) => {
      const type = col.getSQLType();
      if (col.enumValues?.length && /^[a-z][a-z0-9_]*$/.test(type) && type !== "text")
        enums.set(type, [...col.enumValues]);
      return `${names(col.name)} ${type}${col.primary ? " PRIMARY KEY" : ""}`;
    });
    return `CREATE TABLE ${names(config.name)} (${columns.join(",")});`;
  });
  const enumSql = [...enums].map(
    ([name, values]) => `CREATE TYPE ${names(name)} AS ENUM (${values.map(literals).join(",")});`,
  );
  await pool.query([...enumSql, ...fragments].join("\n"));
}

test("QOR polling and human approvals against isolated PostgreSQL", async (t) => {
  assert.ok(
    process.env.QOR_FIXTURE_DATA_DIRECTORY?.includes("/qor-test-"),
    "Start the sandbox with the dedicated command; no shared database is allowed.",
  );
  const {
    rows: [identity],
  } = await pool.query(
    "SELECT current_setting('data_directory') AS directory, inet_server_addr() AS address",
  );
  assert.equal(identity.directory, process.env.QOR_FIXTURE_DATA_DIRECTORY);
  assert.equal(identity.address, null);
  t.after(() => pool.end());
  await nativeTables([
    tenantsTable,
    usersTable,
    jobsTable,
    candidatesTable,
    interviewPlansTable,
    interviewSessionsTable,
    interviewSummariesTable,
    candidateEvaluationsTable,
    aiJobsTable,
    tenantAiBrandProfilesTable,
  ]);
  await pool.query(
    "CREATE TABLE candidate_erasure_tombstones(subject_id text PRIMARY KEY); CREATE ROLE lexy_app",
  );
  await pool.query(
    await readFile(
      new URL("../../../../lib/db/drizzle/0116_qor_interview_requests.sql", import.meta.url),
      "utf8",
    ),
  );
  const reviewedBarrier = await readFile(
    new URL(
      "../../../../scripts/sql/2026-10-11-candidate-erasure-write-barrier.sql",
      import.meta.url,
    ),
    "utf8",
  );
  const definitions = [
    ...reviewedBarrier.matchAll(
      /CREATE OR REPLACE FUNCTION public\.\w+\([^)]*\)\s*RETURNS \w+[\s\S]*?AS \$\$[\s\S]*?\$\$;/g,
    ),
  ].map(([definition]) => definition);
  assert.equal(definitions.length, 3);
  // Install the real reviewed functions, not permissive erasure stubs.
  await pool.query(definitions.join("\n"));
  const qorBarrierMigration = await readFile(
    new URL("../../../../lib/db/drizzle/0117_qor_erasure_write_barrier.sql", import.meta.url),
    "utf8",
  );
  assert.ok(
    qorBarrierMigration.includes(definitions[2]),
    "Canonical barrier definitions must agree",
  );
  await pool.query(qorBarrierMigration);
  await pool.query(qorBarrierMigration); // A deployment retry is safe.
  const operationsMigration = await readFile(
    new URL("../../../../lib/db/drizzle/0118_qor_invitation_dispatch.sql", import.meta.url),
    "utf8",
  );
  await pool.query(operationsMigration);
  await pool.query(operationsMigration);
  await pool.query(`ALTER TABLE interview_plans ALTER COLUMN created_at SET DEFAULT now();
    ALTER TABLE interview_sessions ALTER COLUMN created_at SET DEFAULT now(),
      ALTER COLUMN answers SET DEFAULT '[]'::jsonb;`);

  const tenantA = "employer-fixture-a";
  const tenantB = "employer-fixture-b";
  await dbAdmin.insert(tenantsTable).values([
    { id: tenantA, slug: tenantA, name: "Synthetic employer A", status: "active", region: "us" },
    { id: tenantB, slug: tenantB, name: "Synthetic employer B", status: "active", region: "us" },
  ]);
  const setupUser = async (
    tenantId: string,
    actor: string,
    role: "tenant_admin" | "recruiter" = "tenant_admin",
  ) => {
    await dbAdmin.insert(usersTable).values({
      id: actor,
      tenantId,
      role,
      status: "active",
      name: actor,
      email: `${actor}@example.invalid`,
      passwordHash: "synthetic-non-password-hash",
    });
    return issueToken({ userId: actor, role, tenantId, credentialVersion: "fixture-epoch" });
  };
  const reviewerA = await setupUser(tenantA, "reviewer-a");
  const reviewerB = await setupUser(tenantB, "reviewer-b");
  const recruiter = await setupUser(tenantA, "recruiter-a", "recruiter");
  const tokenFor = async (tenantId: string, canRead = true, canCreate = true, expired = false) => {
    const value = `qor_${randomBytes(32).toString("base64url")}`;
    await dbAdmin.insert(credentials).values({
      digest: qorDigest(value),
      tenantId,
      canRead,
      canCreate,
      expiresAt: new Date(Date.now() + (expired ? -3600000 : 3600000)),
    });
    return value;
  };
  const firstKey = await tokenFor(tenantA),
    otherKey = await tokenFor(tenantB);
  const readOnlyKey = await tokenFor(tenantA, true, false),
    createOnlyKey = await tokenFor(tenantA, false, true);
  const expiredKey = await tokenFor(tenantA, true, true, true);

  const job = {
    externalId: "qor-job-017",
    title: "Support Lead",
    brief: "Handle support escalations.",
    revision: "3",
    approvalRef: "approved-009",
  };
  const input = {
    externalApplicationId: "qor-app-042",
    selectionRef: "selected-021",
    job,
    candidate: {
      externalId: "qor-candidate-042",
      firstName: "Taylor",
      lastName: "Example",
      email: "taylor@example.invalid",
    },
  };
  const binding = {
    jobId: "fixture-work-order",
    candidateId: "fixture-candidate",
    planId: "fixture-plan",
  };
  await dbAdmin.insert(jobsTable).values({
    id: binding.jobId,
    tenantId: tenantA,
    status: "active",
    title: job.title,
    description: job.brief,
    clientWorkOrderNumber: job.externalId,
    isConfidential: false,
    interviewPath: "ai",
  });
  await dbAdmin.insert(candidatesTable).values([
    {
      id: binding.candidateId,
      tenantId: tenantA,
      pool: "tenant",
      email: input.candidate.email,
      firstName: "Taylor",
      lastName: "Example",
      hideFromCurrentEmployer: false,
      doNotContact: false,
    },
    {
      id: "fixture-other-candidate",
      tenantId: tenantB,
      pool: "tenant",
      email: input.candidate.email,
      firstName: "Other",
      lastName: "Example",
      hideFromCurrentEmployer: false,
      doNotContact: false,
    },
    {
      id: "fixture-unmatched-candidate",
      tenantId: tenantA,
      pool: "tenant",
      email: "unmatched@example.invalid",
      firstName: "Unmatched",
      lastName: "Example",
      hideFromCurrentEmployer: false,
      doNotContact: false,
    },
  ]);
  const questions = [{ id: "q1", text: "How do you handle an escalation?" }];
  await dbAdmin.insert(interviewPlansTable).values({
    id: binding.planId,
    tenantId: tenantA,
    jobId: binding.jobId,
    title: "Reviewed Plan",
    language: "en-US",
    interviewType: "behavioral",
    estimatedDurationMinutes: 15,
    questions,
  });

  let preparationCredits = 0;
  let dispatched = 0;
  let dispatchMode: "accepted" | "unknown" | "simulated" = "accepted";
  let dispatchFailure: string | null = null;
  let draftAllowed = true;
  const dispatchInvitation = qorInvitationDispatcher(
    async () => {
      dispatched++;
      if (dispatchMode === "unknown") throw new Error("Synthetic lost receipt");
      return dispatchMode === "simulated"
        ? { ok: true, simulated: true }
        : { ok: true, messageId: "synthetic-provider-receipt" };
    },
    async () => ({ companyName: "Synthetic employer" }),
    (sid) => `https://sandbox.example.invalid/interviews/${sid}/room`,
  );
  async function launch() {
    const app = express();
    app.use(express.json());
    app.use(
      "/api",
      createSessionRevocationGuard(async () => false),
      withTenantContext,
      createQorInterviewRouter({
        checkDraftAllowed: async () => draftAllowed,
        dispatchInvitation: async (...args: Parameters<typeof dispatchInvitation>) => {
          try {
            return await dispatchInvitation(...args);
          } catch (error: any) {
            dispatchFailure = error?.cause?.message ?? error?.message ?? "Unknown fixture failure";
            throw error;
          }
        },
        checkAllowed: async () => true,
        addCredit: async () => {
          preparationCredits++;
        },
        roomUrl: (sid) => `https://sandbox.example.invalid/interviews/${sid}/room`,
      }),
    );
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const base = `http://127.0.0.1:${address.port}`;
    return {
      close: () =>
        new Promise<void>((resolve, reject) => {
          server.close((err) => (err ? reject(err) : resolve()));
          server.closeAllConnections();
        }),
      call: async (
        path: string,
        method: "POST" | "GET",
        token?: string,
        body?: unknown,
        key?: string,
      ) => {
        const response = await fetch(base + path, {
          method,
          headers: {
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...(body ? { "Content-Type": "application/json" } : {}),
            ...(key ? { "Idempotency-Key": key } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
        });
        // Test the decoded wire payload separately from the server's TS models.
        return {
          status: response.status,
          json: (await response.json()) as Record<string, any>,
          headers: response.headers,
        };
      },
    };
  }
  const server = await launch();
  const second = await launch();
  t.after(() => Promise.all([server.close(), second.close()]).then(() => {}));
  const collection = "/api/partner/v1/interview-requests";
  const post = (payload: unknown = input, key = "fixture-submit-1", token = firstKey) =>
    server.call(collection, "POST", token, payload, key);
  let requestId: string;
  let sessionId: string;
  let otherId: string;
  const poll = (token = firstKey) => server.call(`${collection}/${requestId}`, "GET", token);
  const review = (query?: Record<string, string>, token = reviewerA) =>
    server.call(
      `/api/partner-review/v1/interview-requests/${requestId}${query ? `?${new URLSearchParams(query)}` : ""}`,
      "GET",
      token,
    );
  const act = (action: unknown, target = server) =>
    target.call(
      `/api/partner-review/v1/interview-requests/${requestId}`,
      "POST",
      reviewerA,
      action,
    );

  await t.test(
    "machine scopes, exclusive bearer credential, strict payload and idempotency header",
    async () => {
      assert.equal((await server.call(collection, "POST", undefined, input)).status, 401);
      assert.equal((await post(input, "fixture-submit-1", reviewerA)).status, 401);
      assert.equal((await post(input, "fixture-submit-1", expiredKey)).status, 401);
      assert.equal((await post(input, "fixture-submit-1", readOnlyKey)).status, 403);
      assert.equal((await server.call(collection, "POST", firstKey, input)).status, 400);
      assert.equal((await post({ ...input, tenantId: tenantB })).status, 400);
      assert.equal((await post({ ...input, job: { ...job, unrecognized: true } })).status, 400);
      assert.equal((await post({ ...input, selectionRef: "invalid\u0000ref" })).status, 400);
      const {
        rows: [privileges],
      } = await pool.query(`SELECT
      has_table_privilege('lexy_app', 'qor_partner_credentials', 'SELECT') AS can_read_credentials,
      has_table_privilege('lexy_app', 'qor_interview_requests', 'UPDATE') AS can_update_requests`);
      assert.deepEqual(privileges, { can_read_credentials: false, can_update_requests: false });
    },
  );

  await t.test(
    "concurrent intake reuses setup, conflicts and creates no interviews or mail",
    async () => {
      const replies = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          (i % 2 ? second : server).call(collection, "POST", firstKey, input, "fixture-submit-1"),
        ),
      );
      assert.equal(replies.filter((r) => r.status === 201).length, 1);
      assert.equal(replies.filter((r) => r.status === 200).length, 7);
      requestId = replies[0].json.requestId;
      assert.ok(replies.every((r) => r.json.requestId === requestId));
      assert.equal(replies[0].headers.get("location"), `${collection}/${requestId}`);
      assert.equal((await post({ ...input, selectionRef: "changed" })).status, 409);
      assert.equal((await post(input, "second-key-same-application")).status, 409);
      const [stored] = await dbAdmin.select().from(requests);
      assert.ok(!JSON.stringify(stored).includes(input.candidate.email));
      assert.equal((await dbAdmin.select().from(interviewSessionsTable)).length, 0);
      assert.equal(preparationCredits, 0);
      assert.equal(dispatched, 0);
      assert.equal(stored.draftJobId, binding.jobId);
      assert.equal(stored.draftCandidateId, binding.candidateId);
      assert.deepEqual((await poll()).json, {
        requestId,
        externalApplicationId: input.externalApplicationId,
        invitation: { status: "not_sent", reportedAt: null },
        interview: { status: "awaiting_review", completedAt: null },
        reportStatus: "not_ready",
        report: null,
      });
    },
  );

  await t.test("an incomplete operations migration fails closed", async () => {
    await pool.query(
      "ALTER TABLE qor_interview_requests DISABLE TRIGGER qor_draft_candidate_erasure_barrier",
    );
    try {
      assert.equal((await poll()).status, 503);
      assert.equal((await review()).status, 503);
    } finally {
      await pool.query(
        "ALTER TABLE qor_interview_requests ENABLE TRIGGER qor_draft_candidate_erasure_barrier",
      );
    }
  });

  await t.test("automatic draft setup, native inbox and exact employer separation", async () => {
    const draftInput = {
      ...input,
      externalApplicationId: "qor-draft-app",
      job: { ...job, externalId: "qor-new-draft-job" },
      candidate: {
        ...input.candidate,
        externalId: "qor-new-draft-candidate",
        email: "new-draft@example.invalid",
      },
    };
    const created = await post(draftInput, "draft-setup-key");
    assert.equal(created.status, 201);
    const [saved] = await dbAdmin
      .select()
      .from(requests)
      .where(eq(requests.id, created.json.requestId));
    const [draft] = await dbAdmin
      .select()
      .from(jobsTable)
      .where(eq(jobsTable.id, saved.draftJobId!));
    const [person] = await dbAdmin
      .select()
      .from(candidatesTable)
      .where(eq(candidatesTable.id, saved.draftCandidateId!));
    assert.equal(draft.status, "draft");
    assert.equal(draft.approvedById, null);
    assert.equal(draft.clientWorkOrderNumber, draftInput.job.externalId);
    assert.notEqual(draft.workOrderNumber, draftInput.job.externalId);
    assert.equal(person.email, draftInput.candidate.email);
    assert.equal(person.pool, "tenant");
    assert.equal(saved.sessionId, null);
    assert.equal((await post(draftInput, "draft-setup-key")).status, 200);
    assert.equal(dispatched, 0);
    const inbox = "/api/partner-review/v1/interview-requests";
    assert.equal((await server.call(inbox, "GET")).status, 401);
    assert.equal((await server.call(inbox, "GET", firstKey)).status, 401);
    assert.equal((await server.call(inbox, "GET", recruiter)).status, 403);
    const own = await server.call(inbox, "GET", reviewerA);
    assert.equal(own.status, 200);
    assert.ok(own.json.items.some((x: any) => x.id === saved.id && x.jobStatus === "draft"));
    const foreign = await server.call(inbox, "GET", reviewerB);
    assert.equal(foreign.status, 200);
    assert.ok(foreign.json.items.every((x: any) => x.id !== saved.id));
    assert.equal((await server.call(`${inbox}/${saved.id}`, "GET", reviewerB)).status, 404);
    const change = {
      ...draftInput,
      job: { ...draftInput.job, brief: "Changed without review" },
      externalApplicationId: "changed-draft-app",
    };
    assert.equal((await post(change, "changed-draft-key")).status, 409);
    const changedContact = {
      ...draftInput,
      externalApplicationId: "changed-contact-app",
      candidate: { ...draftInput.candidate, email: "changed-contact@example.invalid" },
    };
    assert.equal((await post(changedContact, "changed-contact-key")).status, 409);
    draftAllowed = false;
    const blocked = {
      ...draftInput,
      externalApplicationId: "quota-blocked-app",
      job: { ...draftInput.job, externalId: "quota-blocked-job" },
    };
    assert.equal((await post(blocked, "quota-blocked-key")).status, 403);
    assert.equal((await post(draftInput, "draft-setup-key")).status, 200);
    assert.equal(
      (
        await dbAdmin
          .select()
          .from(requests)
          .where(eq(requests.externalApplicationId, blocked.externalApplicationId))
      ).length,
      0,
    );
    draftAllowed = true;
    const [unchanged] = await dbAdmin.select().from(jobsTable).where(eq(jobsTable.id, draft.id));
    assert.equal(unchanged.description, draftInput.job.brief);
  });

  await t.test(
    "approved invitation dispatch is durable, separate and never auto-retried",
    async () => {
      for (const mode of ["accepted", "unknown", "simulated", "disabled"] as const) {
        dispatchMode = mode === "disabled" ? "accepted" : mode;
        const payload = {
          ...input,
          externalApplicationId: `dispatch-${mode}`,
          job: { ...job, externalId: `dispatch-job-${mode}` },
          candidate: {
            ...input.candidate,
            externalId: `dispatch-person-${mode}`,
            email: `${mode}@example.invalid`,
          },
        };
        const created = await post(payload, `dispatch-key-${mode}`);
        assert.equal(created.status, 201);
        const rid = created.json.requestId;
        const [row] = await dbAdmin.select().from(requests).where(eq(requests.id, rid));
        // Native approval is fixture data, never partner input or a bypass route.
        await dbAdmin
          .update(jobsTable)
          .set({ status: "active", approvedById: "reviewer-a" })
          .where(eq(jobsTable.id, row.draftJobId!));
        const pid = `dispatch-plan-${mode}`;
        await dbAdmin.insert(interviewPlansTable).values({
          id: pid,
          tenantId: tenantA,
          jobId: row.draftJobId!,
          title: "Reviewed dispatch plan",
          language: "en-US",
          interviewType: "behavioral",
          questions,
          estimatedDurationMinutes: 15,
        });
        const url = `/api/partner-review/v1/interview-requests/${rid}`;
        const selection = {
          jobId: row.draftJobId!,
          candidateId: row.draftCandidateId!,
          planId: pid,
        };
        const before = await server.call(
          `${url}?${new URLSearchParams(selection)}`,
          "GET",
          reviewerA,
        );
        assert.equal(before.status, 200);
        const startCount = dispatched;
        const prepared = await server.call(url, "POST", reviewerA, {
          action: "prepare",
          ...selection,
          reviewHash: before.json.preparation.reviewHash,
          confirm: true,
        });
        assert.equal(prepared.status, 200);
        assert.equal(dispatched, startCount);
        const view = await server.call(url, "GET", reviewerA);
        const send = {
          action: "send_invitation",
          reviewHash: view.json.invitation.reviewHash,
          confirm: true,
        };
        assert.equal(
          (await server.call(url, "POST", reviewerA, { ...send, confirm: false })).status,
          400,
        );
        assert.equal((await server.call(url, "POST", reviewerB, send)).status, 404);
        if (mode === "disabled")
          await dbAdmin
            .insert(tenantAiBrandProfilesTable)
            .values({ tenantId: tenantA, aiMessagingEnabled: false });
        const results = await Promise.all([
          server.call(url, "POST", reviewerA, send),
          second.call(url, "POST", reviewerA, send),
        ]);
        assert.ok(
          results.every((r) =>
            mode === "disabled" ? [200, 409].includes(r.status) : r.status === 200,
          ),
          dispatchFailure ?? JSON.stringify(results.map((r) => r.json)),
        );
        assert.equal(dispatched, startCount + (mode === "disabled" ? 0 : 1));
        if (mode === "disabled")
          await dbAdmin
            .update(tenantAiBrandProfilesTable)
            .set({ aiMessagingEnabled: true })
            .where(eq(tenantAiBrandProfilesTable.tenantId, tenantA));
        const status = await server.call(`${collection}/${rid}`, "GET", firstKey);
        assert.equal(
          status.json.invitation.status,
          mode === "accepted"
            ? "provider_accepted"
            : mode === "simulated"
              ? "simulated"
              : "review_required",
        );
        assert.equal(status.json.interview.status, "prepared");
        assert.equal(status.json.report, null);
        assert.equal((await server.call(url, "POST", reviewerA, send)).status, 200);
        assert.equal(dispatched, startCount + (mode === "disabled" ? 0 : 1));
      }
    },
  );

  await t.test("erasure clears administrative setup and provider receipts together", async () => {
    const [before] = await dbAdmin
      .select()
      .from(requests)
      .where(eq(requests.externalApplicationId, "dispatch-accepted"));
    assert.ok(before.invitationAttemptId && before.invitationProviderId);
    await dbAdmin.transaction(async (tx) => {
      await tx
        .update(candidatesTable)
        .set({ dataErasedAt: new Date() })
        .where(eq(candidatesTable.id, before.candidateId!));
      await tx.execute(
        sql`INSERT INTO candidate_erasure_tombstones(subject_id) VALUES (${before.candidateId}) ON CONFLICT DO NOTHING`,
      );
      await scrubQorInterviewRequests(tx, before.candidateId!);
    });
    const [after] = await dbAdmin.select().from(requests).where(eq(requests.id, before.id));
    assert.ok(after.erasedAt);
    for (const name of [
      "draftJobId",
      "draftCandidateId",
      "invitationAttemptId",
      "invitationDispatchState",
      "invitationProviderId",
      "invitationDispatchedBy",
      "invitationDispatchAt",
    ] as const)
      assert.equal(after[name], null);
    assert.equal(after.idempotencyHash, before.idempotencyHash);
    await assert.rejects(
      pool.query("UPDATE qor_interview_requests SET draft_candidate_id=$1 WHERE id=$2", [
        before.candidateId,
        after.id,
      ]),
      { code: "P0001", message: "candidate_erased" },
    );
    await assert.rejects(
      pool.query(
        "UPDATE qor_interview_requests SET draft_candidate_id=$1 WHERE external_application_id=$2",
        [before.candidateId, "qor-draft-app"],
      ),
      { code: "P0001", message: "candidate_erased" },
    );
  });

  await t.test(
    "changed canonical contact cannot create a replacement and draft-only erasure stays final",
    async () => {
      const [row] = await dbAdmin
        .select()
        .from(requests)
        .where(eq(requests.externalApplicationId, "qor-draft-app"));
      await dbAdmin
        .update(candidatesTable)
        .set({ email: "updated-draft@example.invalid" })
        .where(eq(candidatesTable.id, row.draftCandidateId!));
      const stale = {
        ...input,
        externalApplicationId: "stale-canonical-app",
        job: { ...job, externalId: "qor-new-draft-job" },
        candidate: {
          ...input.candidate,
          externalId: "qor-new-draft-candidate",
          email: "new-draft@example.invalid",
        },
      };
      assert.equal((await post(stale, "stale-canonical-key")).status, 409);
      assert.equal((await server.call(`${collection}/${row.id}`, "GET", firstKey)).status, 404);
      await dbAdmin.transaction(async (tx) => {
        await tx
          .update(candidatesTable)
          .set({ dataErasedAt: new Date() })
          .where(eq(candidatesTable.id, row.draftCandidateId!));
        await tx.execute(
          sql`INSERT INTO candidate_erasure_tombstones(subject_id) VALUES (${row.draftCandidateId}) ON CONFLICT DO NOTHING`,
        );
        await scrubQorInterviewRequests(tx, row.draftCandidateId!);
      });
      const [erased] = await dbAdmin.select().from(requests).where(eq(requests.id, row.id));
      assert.ok(erased.erasedAt);
      assert.equal(erased.draftCandidateId, null);
      assert.equal(erased.externalCandidateId, null);
      assert.equal(
        (
          await post(
            {
              ...stale,
              externalApplicationId: "erased-alias-app",
              candidate: { ...stale.candidate, email: "third-draft@example.invalid" },
            },
            "erased-alias-key",
          )
        ).status,
        404,
      );
    },
  );

  await t.test(
    "exact employer separation with identical external IDs; staff controls aren't callable by QOR",
    async () => {
      const reply = await post(input, "fixture-submit-1", otherKey);
      assert.equal(reply.status, 201);
      otherId = reply.json.requestId;
      assert.notEqual(otherId, requestId);
      assert.equal((await poll(otherKey)).status, 404);
      assert.equal((await poll(createOnlyKey)).status, 403);
      assert.equal((await poll(readOnlyKey)).status, 200);
      assert.equal((await server.call(`${collection}/${otherId}`, "GET", firstKey)).status, 404);
      assert.equal((await review(undefined, reviewerB)).status, 404);
      assert.equal((await review(undefined, recruiter)).status, 403);
      assert.equal((await review(undefined, firstKey)).status, 401);
      assert.equal(
        (await review({ ...binding, candidateId: "fixture-other-candidate" })).status,
        404,
      );
      assert.equal(
        (await review({ ...binding, candidateId: "fixture-unmatched-candidate" })).status,
        404,
      );
    },
  );

  await t.test(
    "reviewed preparation is atomic, freezes the plan, and replay only creates one native session",
    async () => {
      const creditsBefore = preparationCredits;
      const first = await review(binding);
      assert.equal(first.status, 200);
      const staleAction = {
        ...binding,
        action: "prepare",
        reviewHash: first.json.preparation.reviewHash,
        confirm: true,
      };
      await dbAdmin
        .update(interviewPlansTable)
        .set({ title: "Changed review" })
        .where(eq(interviewPlansTable.id, binding.planId));
      assert.equal((await act(staleAction)).status, 409);
      const current = await review(binding);
      const prepare = { ...staleAction, reviewHash: current.json.preparation.reviewHash };
      assert.equal((await act({ ...prepare, confirm: false })).status, 400);
      const approvals = await Promise.all([act(prepare), act(prepare, second)]);
      assert.ok(approvals.every((r) => r.status === 200));
      const sessions = await dbAdmin
        .select()
        .from(interviewSessionsTable)
        .where(eq(interviewSessionsTable.applicationId, `qor-request:${requestId}`));
      assert.equal(sessions.length, 1);
      assert.equal(preparationCredits, creditsBefore + 1);
      const [session] = sessions;
      sessionId = session.id;
      assert.equal(session.tenantId, tenantA);
      assert.equal(session.applicationId, `qor-request:${requestId}`);
      assert.equal(session.inviteSentAt, null);
      await dbAdmin
        .update(interviewPlansTable)
        .set({ questions: [] })
        .where(eq(interviewPlansTable.id, binding.planId));
      const [copy] = await dbAdmin
        .select()
        .from(interviewPlansTable)
        .where(eq(interviewPlansTable.id, session.planId));
      assert.deepEqual(copy.questions, questions);
      assert.equal((await post()).status, 200);
      assert.equal((await poll()).json.interview.status, "prepared");
      assert.equal((await poll()).json.invitation.status, "not_sent");
    },
  );

  await t.test(
    "manual invitation evidence stays separate from native session progress",
    async () => {
      const { json } = await review();
      const approval = { reviewHash: json.invitation.reviewHash, confirm: true };
      assert.equal((await act({ action: "record_invitation_sent", ...approval })).status, 409);
      const released = await act({ action: "release_invitation", ...approval });
      assert.equal(released.status, 200);
      assert.ok(released.json.roomUrl.endsWith("/room"));
      const shareable = (await poll()).json;
      assert.equal(shareable.invitation.status, "ready_to_share");
      assert.ok(!JSON.stringify(shareable).includes(sessionId));
      assert.equal((await act({ action: "record_invitation_sent", ...approval })).status, 200);
      await dbAdmin
        .update(interviewSessionsTable)
        .set({ status: "active" })
        .where(eq(interviewSessionsTable.id, sessionId));
      const active = (await poll()).json;
      assert.equal(active.invitation.status, "staff_reported_sent");
      assert.equal(active.interview.status, "in_progress");
      await dbAdmin
        .update(interviewSessionsTable)
        .set({ status: "completed", completedAt: new Date() })
        .where(eq(interviewSessionsTable.id, sessionId));
      const complete = (await poll()).json;
      assert.equal(complete.interview.status, "completed");
      assert.equal(complete.reportStatus, "processing");
      assert.equal(complete.report, null);
    },
  );

  await t.test(
    "only exact session-bound QOR approval exposes allowlisted evidence; changes withdraw it",
    async () => {
      const content = {
        headline: "Synthetic report",
        executiveSummary: "Described escalation triage.",
        roleAlignment: "Synthetic alignment",
        competencies: [
          {
            key: "escalation",
            label: "Escalation",
            score: 75,
            evidence: "Prioritized severity and assigned ownership.",
            rationale: "Private rationale",
            insufficientEvidence: false,
          },
        ],
        behavioralInsights: [],
        developmentOpportunities: [],
        observations: [],
        riskAssessment: { concerns: [], toValidate: [] },
        assessmentQualityWarnings: ["No workforce planning evidence."],
        verification: { status: "not_available", summary: "Private verification." },
        recommendation: { band: "further_assessment", rationale: "Private recommendation." },
        evidenceBasis: {
          hasInterview: true,
          interviewAnswers: 1,
          hasIntelligence: false,
          hasResume: false,
          provenance: {
            kind: "job_bound_evaluation_v1",
            jobId: binding.jobId,
            candidateId: binding.candidateId,
            interviewSessionId: "wrong-session",
          },
        },
        transcript: "PRIVATE_TRANSCRIPT",
      };
      await dbAdmin.insert(interviewSummariesTable).values({
        id: "fixture-summary",
        interviewSessionId: sessionId,
        recruiterSummary: "Internal only.",
        overallScore: 77,
        recruiterComments: "PRIVATE_NOTES",
        transcript: ["PRIVATE_TRANSCRIPT"],
      });
      await dbAdmin.insert(candidateEvaluationsTable).values({
        id: "fixture-evaluation",
        tenantId: tenantA,
        jobId: binding.jobId,
        candidateId: binding.candidateId,
        aiContent: content,
        humanEdits: null,
        competencyKeys: ["escalation"],
        approvalState: "approved",
        approvedAt: new Date(),
      });
      assert.equal((await review()).json.reportReview.report, null);
      content.evidenceBasis.provenance.interviewSessionId = sessionId;
      await dbAdmin
        .update(candidateEvaluationsTable)
        .set({ aiContent: content })
        .where(eq(candidateEvaluationsTable.id, "fixture-evaluation"));
      const prior = (await poll()).json;
      assert.equal(prior.reportStatus, "awaiting_review");
      assert.equal(prior.report, null);
      const preview = (await review()).json.reportReview;
      assert.ok(preview.report);
      const approve = {
        action: "approve_report",
        reviewHash: preview.reviewHash,
        expectedVersion: preview.expectedVersion,
        confirm: true,
      };
      assert.equal((await act(approve)).status, 200);
      assert.equal((await act(approve, second)).status, 200);
      const approved = (await poll()).json;
      assert.equal(approved.reportStatus, "approved");
      assert.equal(approved.report.version, 1);
      const { version: _version, approvedAt: _approvedAt, ...returnedEvidence } = approved.report;
      assert.deepEqual(returnedEvidence, preview.report);
      assert.ok(!JSON.stringify(approved).includes("PRIVATE_"));
      await dbAdmin
        .update(candidateEvaluationsTable)
        .set({ approvalState: "draft" })
        .where(eq(candidateEvaluationsTable.id, "fixture-evaluation"));
      assert.equal((await poll()).json.reportStatus, "withdrawn");
      assert.equal((await poll()).json.report, null);
      await dbAdmin
        .update(candidateEvaluationsTable)
        .set({ approvalState: "approved" })
        .where(eq(candidateEvaluationsTable.id, "fixture-evaluation"));
      assert.equal((await act(approve)).status, 409);
      const refreshed = (await review()).json.reportReview;
      assert.equal(
        (
          await act({
            ...approve,
            reviewHash: refreshed.reviewHash,
            expectedVersion: refreshed.expectedVersion,
          })
        ).status,
        200,
      );
      assert.equal((await poll()).json.report.version, 2);
      assert.equal(
        (await act({ action: "withdraw_report", expectedVersion: 2, confirm: true })).status,
        200,
      );
      assert.equal((await poll()).json.reportStatus, "withdrawn");
      assert.equal(
        (await act({ ...approve, reviewHash: refreshed.reviewHash, expectedVersion: 2 })).status,
        409,
      );
    },
  );

  await t.test(
    "replay identity and partial scrub writes are rejected even before erasure",
    async () => {
      for (const change of [
        "tenant_id='employer-fixture-b'",
        "id=gen_random_uuid()",
        "idempotency_hash='changed'",
        "application_hash='changed'",
        "payload_hash='changed'",
        "erased_at=now()",
      ]) {
        await assert.rejects(
          pool.query(`UPDATE qor_interview_requests SET ${change} WHERE id=$1`, [requestId]),
          { code: "P0001", message: "candidate_erased" },
        );
      }
    },
  );

  await t.test("revocation and erasure fail closed, including retry after scrub", async () => {
    const replayOnFreshRouter = await second.call(
      collection,
      "POST",
      firstKey,
      input,
      "fixture-submit-1",
    );
    assert.equal(replayOnFreshRouter.status, 200);
    assert.equal(replayOnFreshRouter.json.requestId, requestId);
    const pending = await post(
      { ...input, externalApplicationId: "qor-app-pending" },
      "fixture-pending-2",
    );
    assert.equal(pending.status, 201);
    await dbAdmin
      .update(credentials)
      .set({ revokedAt: new Date() })
      .where(eq(credentials.digest, qorDigest(otherKey)));
    assert.equal((await server.call(`${collection}/${otherId}`, "GET", otherKey)).status, 401);
    await dbAdmin
      .update(candidatesTable)
      .set({ doNotContact: true })
      .where(eq(candidatesTable.id, binding.candidateId));
    assert.equal((await poll()).status, 404);
    await dbAdmin.transaction(async (tx) => {
      await tx.execute(sql`SELECT 1 FROM candidates WHERE id=${binding.candidateId} FOR UPDATE`);
      // Match actual erasure ordering: the subject is already marked/tombstoned
      // when the retained QOR request is scrubbed.
      await tx.execute(sql`UPDATE candidates SET data_erased_at=now()
        WHERE id=${binding.candidateId}`);
      await tx.execute(sql`INSERT INTO candidate_erasure_tombstones(subject_id)
        VALUES (${binding.candidateId})`);
      await scrubQorInterviewRequests(tx, binding.candidateId);
    });
    assert.equal((await poll()).status, 404);
    assert.equal((await post()).status, 404);
    assert.equal(
      (
        await post(
          {
            ...input,
            externalApplicationId: "erased-source-new-application",
            candidate: { ...input.candidate, email: "different-after-erasure@example.invalid" },
          },
          "erased-source-new-key",
        )
      ).status,
      404,
    );
    assert.equal(
      (await server.call(`${collection}/${pending.json.requestId}`, "GET", firstKey)).status,
      404,
    );
    assert.equal(
      (await server.call(`${collection}/${otherId}`, "GET", await tokenFor(tenantB))).status,
      200,
    );
    const [scrubbed] = await dbAdmin.select().from(requests).where(eq(requests.id, requestId));
    assert.ok(scrubbed.erasedAt && scrubbed.idempotencyHash);
    assert.equal(scrubbed.sessionId, null);
    assert.equal(scrubbed.externalApplicationId, null);
    assert.equal(scrubbed.contactHash, null);
    const { rows } = await pool.query(
      "SELECT jsonb_strip_nulls(to_jsonb(r)) AS retained FROM qor_interview_requests r WHERE id=$1",
      [requestId],
    );
    assert.deepEqual(Object.keys(rows[0].retained).sort(), [
      "application_hash",
      "erased_at",
      "id",
      "idempotency_hash",
      "payload_hash",
      "report_version",
      "tenant_id",
    ]);
    // Idempotent cleanup remains harmless.
    await dbAdmin.transaction((tx) => scrubQorInterviewRequests(tx, binding.candidateId));
    await pool.query("UPDATE qor_interview_requests SET erased_at=erased_at WHERE id=$1", [
      requestId,
    ]);
  });

  await t.test(
    "erased replay fences cannot regain any private field or change identity",
    async () => {
      const privateFields = [
        "external_application_id",
        "external_candidate_id",
        "contact_hash",
        "selection_ref",
        "external_job_id",
        "job_title",
        "job_brief",
        "job_revision",
        "job_approval_ref",
        "job_id",
        "candidate_id",
        "session_id",
        "prepared_by",
        "invitation_released_by",
        "invitation_reported_by",
        "report_hash",
        "report_approved_by",
      ];
      for (const field of privateFields) {
        await assert.rejects(
          pool.query(`UPDATE qor_interview_requests SET ${field}=$2 WHERE id=$1`, [
            requestId,
            "synthetic-restoration",
          ]),
          { code: "P0001", message: "candidate_erased" },
        );
      }
      for (const change of [
        "erased_at=NULL",
        "erased_at=erased_at + interval '1 second'",
        "report_version=1",
        "invitation_released_at=now()",
        "invitation_reported_at=now()",
        "report_approved_at=now()",
        "payload_hash='changed'",
        "application_hash='changed'",
        "idempotency_hash='changed'",
        "tenant_id='employer-fixture-b'",
        "id=gen_random_uuid()",
      ]) {
        await assert.rejects(
          pool.query(`UPDATE qor_interview_requests SET ${change} WHERE id=$1`, [requestId]),
          { code: "P0001", message: "candidate_erased" },
        );
      }
      const lateWrite = () =>
        pool.query(
          `INSERT INTO qor_interview_requests
      (tenant_id,idempotency_hash,application_hash,payload_hash,candidate_id)
      VALUES ($1,'late-idempotency','late-application','late-payload',$2)`,
          [tenantA, binding.candidateId],
        );
      await assert.rejects(lateWrite(), { code: "P0001", message: "candidate_erased" });
      // The OLD candidate must also be checked, so unlinking cannot bypass a tombstone.
      await pool.query(
        "ALTER TABLE qor_interview_requests DISABLE TRIGGER lexy_erasure_write_barrier",
      );
      try {
        await pool.query(
          `INSERT INTO qor_interview_requests
        (tenant_id,idempotency_hash,application_hash,payload_hash,candidate_id)
        VALUES ($1,'stale-idempotency','stale-application','stale-payload',$2)`,
          [tenantA, binding.candidateId],
        );
      } finally {
        await pool.query(
          "ALTER TABLE qor_interview_requests ENABLE TRIGGER lexy_erasure_write_barrier",
        );
      }
      await assert.rejects(
        pool.query(`UPDATE qor_interview_requests SET candidate_id=NULL
      WHERE idempotency_hash='stale-idempotency'`),
        { code: "P0001", message: "candidate_erased" },
      );
      await pool.query("DELETE FROM candidates WHERE id=$1", [binding.candidateId]);
      await assert.rejects(lateWrite(), { code: "P0001", message: "candidate_erased" });
      assert.equal(
        (await server.call(`${collection}/${otherId}`, "GET", await tokenFor(tenantB))).status,
        200,
      );
    },
  );

  await t.test("a linked write waiting on erasure cannot commit after the tombstone", async () => {
    const eraser = await pool.connect();
    const writer = await pool.connect();
    let pending: Promise<unknown> | undefined;
    try {
      await eraser.query("BEGIN");
      await eraser.query("UPDATE candidates SET data_erased_at=now() WHERE id=$1", [
        "fixture-unmatched-candidate",
      ]);
      const {
        rows: [writerIdentity],
      } = await writer.query("SELECT pg_backend_pid() AS pid");
      // Install the rejection handler immediately, including on test failure.
      pending = assert.rejects(
        writer.query(
          `INSERT INTO qor_interview_requests
        (tenant_id,idempotency_hash,application_hash,payload_hash,candidate_id)
        VALUES ($1,'racing-idempotency','racing-application','racing-payload',$2)`,
          [tenantA, "fixture-unmatched-candidate"],
        ),
        { code: "P0001", message: "candidate_erased" },
      );
      let waiting = false;
      for (let attempt = 0; attempt < 100 && !waiting; attempt++) {
        const {
          rows: [state],
        } = await eraser.query("SELECT cardinality(pg_blocking_pids($1))>0 AS waiting", [
          writerIdentity.pid,
        ]);
        waiting = state?.waiting === true;
        if (!waiting) await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(waiting, true, "Writer must actually wait for the erasure lock");
      await eraser.query("INSERT INTO candidate_erasure_tombstones VALUES ($1)", [
        "fixture-unmatched-candidate",
      ]);
      await eraser.query("COMMIT");
      await pending;
      const {
        rows: [count],
      } = await eraser.query(`SELECT count(*)::int AS total
        FROM qor_interview_requests WHERE idempotency_hash='racing-idempotency'`);
      assert.equal(count.total, 0);
    } finally {
      await eraser.query("ROLLBACK");
      await pending;
      writer.release();
      eraser.release();
    }
  });

  await t.test("the full API mounts QOR and safely rejects malformed intake", async () => {
    // Import the Express app, not the scheduler/worker startup entry point.
    // Match the production bundler's text loader for the existing guide pages.
    registerHooks({
      load(url, context, nextLoad) {
        if (url.endsWith(".html"))
          return {
            format: "module",
            shortCircuit: true,
            source: `export default ${JSON.stringify(readFileSync(new URL(url), "utf8"))};`,
          };
        return nextLoad(url, context);
      },
    });
    await pool.query(
      await readFile(
        new URL("../../../../lib/db/drizzle/0045_http_access_logs.sql", import.meta.url),
        "utf8",
      ),
    );
    const { default: app } = await import("../app");
    const fullServer = app.listen(0, "127.0.0.1");
    try {
      await once(fullServer, "listening");
      const address = fullServer.address();
      assert.ok(address && typeof address !== "string");
      const url = `http://127.0.0.1:${address.port}`;
      const health = await fetch(`${url}/api/healthz/live`);
      assert.equal(health.status, 200);
      const read = await fetch(`${url}${collection}/${otherId}`, {
        headers: { Authorization: `Bearer ${await tokenFor(tenantB)}` },
      });
      assert.equal(read.status, 200);
      const malformed = await fetch(`${url}${collection}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: '{"candidate":"never@example.invalid",',
      });
      assert.equal(malformed.status, 400);
      assert.deepEqual(await malformed.json(), {
        code: "invalid_request",
        error: "Invalid or oversized request body.",
      });
    } finally {
      await new Promise<void>((resolve, reject) => {
        fullServer.close((err) => (err ? reject(err) : resolve()));
        fullServer.closeAllConnections();
      });
    }
  });
});
