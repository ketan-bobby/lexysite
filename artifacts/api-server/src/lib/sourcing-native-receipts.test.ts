import assert from "node:assert/strict";
import { test } from "node:test";
import { meteredFetch, vendorUsageScope, type Attempt, type UsageScope } from "./vendor-usage";
import { observeRequestCost } from "./vendor-cost-observation";

function scope(id: string, provider: "serp" | "pdl" | "enrichlayer" = "serp"): UsageScope {
  return {
    tenantId: `tenant-${id}`,
    area: `workflow:sourcing-reservation-hold-${id}:${provider === "enrichlayer" ? "enrichment" : "discovery"}`,
    nativeSourcingClaim: {
      id: `claim-${id}`,
      reservationId: `hold-${id}`,
      requestHash: "a".repeat(64),
      operationKey: "same-operation-label",
      provider,
    },
  };
}

test("every native provider can succeed without identifiers, credits or prices", async () => {
  for (const provider of ["serp", "pdl", "enrichlayer"] as const) {
    const rows: Attempt[] = [];
    let calls = 0;
    const response = await vendorUsageScope.run(scope(provider, provider), () =>
      meteredFetch(
        provider === "serp" ? "serpapi" : provider,
        async () => {
          calls++;
          return Response.json({
            data: [{ email: "private@example.invalid" }],
            id: "candidate-id-not-a-request-id",
            credits_remaining: 500,
            total: 10,
          });
        },
        async (row) => void rows.push(structuredClone(row)),
      )("https://fixture.invalid/search?api_key=private-key"),
    );
    assert.equal(calls, 1);
    assert.equal(response.status, 200);
    assert.equal(rows.length, 2);
    for (const row of rows) {
      assert.equal(row.units.native_claim_id, `claim-${provider}`);
      assert.equal(row.units.native_reservation_id, `hold-${provider}`);
      assert.equal(row.units.native_request_hash, "a".repeat(64));
      assert.equal(row.units.observed_operation_key, "same-operation-label");
      assert.equal(row.units.provider_request_id, undefined);
      assert.equal(row.units.provider_reported_credits, undefined);
      assert.equal(row.costStatus, "unknown");
      assert.equal(observeRequestCost(row).verifiedCostUsd, null);
      assert.equal(observeRequestCost(row).estimatedCostUsd, null);
    }
    assert.equal(rows.at(-1)?.status, "succeeded");
    assert.ok(!JSON.stringify(rows).includes("private"));
    assert.ok(!JSON.stringify(rows).includes("candidate-id"));
  }
});

test("observed credits, including zero on an HTTP error, do not establish success or USD charges", async () => {
  for (const credits of [0, 3]) {
    const rows: Attempt[] = [];
    const original = Response.json(
      { error: { private: "sensitive-profile" } },
      {
        status: 429,
        headers: {
          "x-request-id": "synthetic-request",
          "x-call-credits-spent": String(credits),
          authorization: "secret-value",
        },
      },
    );
    const response = await vendorUsageScope.run(scope("error", "pdl"), () =>
      meteredFetch(
        "pdl",
        async () => original,
        async (row) => void rows.push(structuredClone(row)),
      )("https://fixture.invalid/search"),
    );
    assert.equal(response, original);
    const receipt = rows.at(-1)!;
    assert.equal(receipt.status, "http_error");
    assert.equal(receipt.units.provider_reported_credits, credits);
    assert.equal(receipt.units.provider_request_id, "synthetic-request");
    assert.equal(receipt.units.native_claim_id, "claim-error");
    assert.equal(receipt.costStatus, "unknown");
    assert.equal(observeRequestCost(receipt).verifiedCostUsd, null);
    assert.ok(!JSON.stringify(rows).includes("sensitive-profile"));
    assert.ok(!JSON.stringify(rows).includes("secret-value"));
  }
});

test("an unsafe operation label cannot leak or prevent binding to the original claim", async () => {
  const bound = scope("unsafe");
  bound.nativeSourcingClaim = {
    ...bound.nativeSourcingClaim!,
    operationKey: "https://private.example/profile?key=secret",
  };
  const rows: Attempt[] = [];
  await vendorUsageScope.run(bound, () =>
    meteredFetch(
      "serpapi",
      async () => Response.json({}),
      async (row) => void rows.push(structuredClone(row)),
      { operationKey: "replacement-safe-label" },
    )("https://fixture.invalid/search"),
  );
  assert.ok(rows.every((row) => row.units.native_claim_id === "claim-unsafe"));
  assert.ok(rows.every((row) => row.units.observed_operation_key === null));
  assert.ok(!JSON.stringify(rows).includes("private.example"));
  assert.ok(!JSON.stringify(rows).includes("replacement-safe-label"));
});

test(
  "delayed native receipts keep their original attempt despite concurrent scopes and mutable callers",
  { timeout: 5000 },
  async () => {
    const rows: Attempt[] = [];
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(value) {
        controller = value;
      },
    });
    let completed!: () => void;
    const late = new Promise<void>((resolve) => {
      completed = resolve;
    });
    let calls = 0;
    const fetcher = meteredFetch(
      "serpapi",
      async () => {
        calls++;
        return calls === 1
          ? new Response(body, { headers: { "content-type": "application/json" } })
          : Response.json({});
      },
      async (row) => {
        rows.push(structuredClone(row));
        if (row.units.provider_request_id) completed();
      },
      // The durable claim, not a caller's mutable label, owns attribution.
      { operationKey: "not-the-claimed-key" },
    );
    const firstScope = scope("original");
    const pending = vendorUsageScope.run(firstScope, () =>
      fetcher("https://fixture.invalid/search"),
    );
    // meteredFetch snapshots identity before its first await.
    firstScope.tenantId = "replacement-tenant";
    firstScope.area = "unattributed";
    firstScope.nativeSourcingClaim = scope("replacement").nativeSourcingClaim;
    const original = await pending;
    assert.equal(original.status, 200, "receipt body must not block the original response");
    await vendorUsageScope.run(scope("concurrent"), () =>
      fetcher("https://fixture.invalid/search"),
    );
    await fetcher("https://fixture.invalid/search"); // unrelated assisted request
    controller.enqueue(
      new TextEncoder().encode(
        JSON.stringify({
          search_metadata: { id: "0123456789abcdef01234567", json_endpoint: "private-endpoint" },
          usage: { billed_credits: 2 },
          organic_results: [{ email: "private@example.invalid" }],
        }),
      ),
    );
    controller.close();
    await original.json();
    await late;
    const first = rows.filter((row) => row.units.native_claim_id === "claim-original");
    assert.equal(first.length, 3, "start, bounded initial receipt and late body receipt");
    assert.equal(new Set(first.map((row) => row.id)).size, 1);
    assert.ok(first.every((row) => row.tenantId === "tenant-original"));
    assert.ok(first.every((row) => row.area === scope("original").area));
    assert.ok(first.every((row) => row.units.observed_operation_key === "same-operation-label"));
    assert.equal(first.at(-1)?.units.provider_reported_credits, 2);
    assert.equal(first.at(-1)?.costStatus, "unknown");
    const second = rows.filter((row) => row.units.native_claim_id === "claim-concurrent");
    assert.equal(new Set(second.map((row) => row.id)).size, 1);
    assert.notEqual(first[0].id, second[0].id);
    assert.ok(
      rows.filter((row) => row.area === "unattributed").every((row) => !row.units.native_claim_id),
    );
    assert.equal(calls, 3, "late accounting must not issue a replacement request");
    assert.ok(!JSON.stringify(rows).includes("private"));
  },
);

test("failed native receipt persistence preserves the original transport error and never retries", async () => {
  const error = new Error("synthetic transport failure");
  let calls = 0;
  await assert.rejects(
    vendorUsageScope.run(scope("failed"), () =>
      meteredFetch(
        "serpapi",
        async () => {
          calls++;
          throw error;
        },
        async () => {
          throw new Error("synthetic accounting failure");
        },
      )("https://fixture.invalid/search"),
    ),
    (received) => received === error,
  );
  assert.equal(calls, 1);
});
