import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { beforeEach, mock, test } from "node:test";
import { pgTable, text, PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { z } from "zod";
import { meteredFetch, vendorUsageScope, type Attempt } from "./vendor-usage";

// Hermetic claim repository: no real database, providers, prices or credentials.
const events = pgTable("fixture_events", {
  jobId: text("job_id"),
  tenantId: text("tenant_id"),
  action: text("action"),
  note: text("note"),
});
const costs = pgTable("fixture_costs", {
  jobId: text("job_id"),
  tenantId: text("tenant_id"),
  reservationId: text("reservation_id"),
});
type Event = { jobId: string; tenantId: string; action: string; note: string };
const saved: Event[] = [];
const dialect = new PgDialect();
const repository = {
  select: () => ({
    from: (table: unknown) => ({
      where: async (predicate: SQL) => {
        if (table === costs) return [];
        const [jobId, tenantId, action] = dialect.sqlToQuery(predicate).params;
        return saved.filter(
          (row) => row.jobId === jobId && row.tenantId === tenantId && row.action === action,
        );
      },
    }),
  }),
  insert: () => ({
    values: async (row: Event) => {
      saved.push(structuredClone(row));
    },
  }),
};
mock.module("@workspace/db", {
  namedExports: {
    dbAdmin: repository,
    recruitingWorkflowEventsTable: events,
    sourcingCostOperationsTable: costs,
  },
});
class WorkflowConflict extends Error {}
mock.module("./recruiting-workflows", {
  namedExports: {
    WorkflowConflict,
    fingerprint: (value: unknown) =>
      createHash("sha256").update(JSON.stringify(value)).digest("hex"),
  },
});
mock.module("./sourcing-meter", {
  namedExports: {
    livePricingCatalog: new Map(),
    withActiveSourcingLease: async (
      _scope: unknown,
      _token: unknown,
      work: (tx: unknown, hold: unknown, deadline: Date) => unknown,
    ) =>
      work(
        repository,
        {
          limits: { allowExternal: true, providers: ["serp"], maxCandidates: 1 },
        },
        new Date(Date.now() + 10_000),
      ),
  },
});
mock.module("./sourcing-providers", {
  namedExports: {
    NATIVE_SOURCING_ADAPTERS: {
      serp: {
        validate: (input: { request: unknown }) =>
          z
            .object({ q: z.string(), num: z.literal(1) })
            .strict()
            .parse(input.request),
        isConfigured: () => true,
        isEnabled: () => true,
      },
    },
    isProviderEnabled: () => true,
  },
});
const { dispatchInternalNativeSourcing, internalSourcingAttempts } =
  await import("./sourcing-internal-dispatch");
const scope = { jobId: "job", tenantId: "tenant", actorId: "staff", canApprove: true };
const lease = { reservationId: "hold", owner: "worker", generation: 1 };
const request = () => ({
  provider: "serp" as const,
  operationKey: "original-operation",
  request: { q: "synthetic query", num: 1 },
});
beforeEach(() => {
  process.env.NODE_ENV = "test";
  saved.length = 0;
});

test("direct internal dispatch binds receipts to a committed claim without price or identifier prerequisites", async () => {
  const rows: Attempt[] = [];
  let calls = 0;
  const input = request();
  const invoke = async () => {
    assert.equal(saved.length, 1, "claim is committed before transport");
    input.operationKey = "mutated-caller-label";
    const response = await meteredFetch(
      "serpapi",
      async () => {
        calls++;
        return Response.json({});
      },
      async (row) => void rows.push(structuredClone(row)),
    )("https://fixture.invalid/search");
    assert.equal(response.status, 200);
    return { profiles: [] };
  };
  const result = await vendorUsageScope.run(
    { tenantId: "wrong-ambient-tenant", area: "unattributed" },
    () => dispatchInternalNativeSourcing(scope, lease, input, new AbortController().signal, invoke),
  );
  const [claim] = await internalSourcingAttempts(scope);
  assert.equal(result.status, "succeeded");
  assert.equal(claim.status, "succeeded");
  assert.equal(claim.operationKey, "original-operation");
  assert.equal(claim.id, result.id);
  for (const row of rows) {
    assert.equal(row.units.native_claim_id, claim.id);
    assert.equal(row.units.native_reservation_id, lease.reservationId);
    assert.equal(row.units.native_request_hash, claim.requestHash);
    assert.equal(row.units.observed_operation_key, claim.operationKey);
    assert.equal(row.units.provider_request_id, undefined);
    assert.equal(row.tenantId, scope.tenantId);
    assert.equal(row.costStatus, "unknown");
  }
  await dispatchInternalNativeSourcing(
    scope,
    lease,
    request(),
    new AbortController().signal,
    invoke,
  );
  assert.equal(calls, 1);
  await assert.rejects(
    dispatchInternalNativeSourcing(
      scope,
      lease,
      { ...request(), operationKey: "replacement" },
      new AbortController().signal,
      invoke,
    ),
    /relabelled/,
  );
});

test("a late provider success records the original receipt but cannot reset an uncertain claim or resend it", async () => {
  const rows: Attempt[] = [];
  const stopped = new AbortController();
  let finish!: (response: Response) => void;
  let observed!: () => void;
  const receipt = new Promise<void>((resolve) => {
    observed = resolve;
  });
  let calls = 0;
  const invoke = async () => {
    await meteredFetch(
      "serpapi",
      async () => {
        calls++;
        // Stop synchronously, then deliberately ignore cancellation to simulate
        // an external provider whose result arrives after the worker stops.
        stopped.abort();
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      },
      async (row) => {
        rows.push(structuredClone(row));
        if (row.units.provider_request_id) observed();
      },
    )("https://fixture.invalid/search");
    return { profiles: [] };
  };
  await assert.rejects(
    dispatchInternalNativeSourcing(scope, lease, request(), stopped.signal, invoke),
    /uncertain/,
  );
  const [original] = await internalSourcingAttempts(scope);
  assert.equal(original.status, "uncertain");
  finish(
    Response.json({
      search_metadata: { id: "0123456789abcdef01234567" },
      usage: { billed_credits: 1 },
    }),
  );
  await receipt;
  const final = rows.at(-1)!;
  assert.equal(final.status, "succeeded", "transport success is distinct from workflow completion");
  assert.equal(final.units.native_claim_id, original.id);
  assert.equal(final.units.provider_reported_credits, 1);
  assert.equal(final.costStatus, "unknown");
  assert.equal((await internalSourcingAttempts(scope))[0].status, "uncertain");
  await dispatchInternalNativeSourcing(
    scope,
    lease,
    request(),
    new AbortController().signal,
    invoke,
  );
  assert.equal(calls, 1);
  assert.equal(saved.filter((row) => row.action.endsWith("_claimed")).length, 1);
});
