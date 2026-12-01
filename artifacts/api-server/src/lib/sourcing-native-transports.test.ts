import assert from "node:assert/strict";
import { test, mock } from "node:test";
import * as usage from "./vendor-usage";
import type { CostRequest } from "./sourcing-meter";

// Keep the real usage observer, but replace both its transport and durable sink.
// Any HTTP outside this finite fake transport is denied by the runner preload.
const calls: { provider: string; url: URL; init?: RequestInit; operationKey?: string }[] = [];
const receipts: usage.Attempt[] = [];
let reply: () => Response = () => {
  throw new Error("Unexpected native provider call");
};
mock.module("./vendor-usage.ts", {
  namedExports: {
    ...usage,
    meteredFetch: (
      provider: usage.MeteredProvider,
      _transport: unknown,
      _sink: unknown,
      observations: { operationKey?: string } = {},
    ) =>
      usage.meteredFetch(
        provider,
        async (input, init) => {
          calls.push({
            provider,
            url: new URL(String(input)),
            init,
            operationKey: observations.operationKey,
          });
          return reply();
        },
        async (attempt) => {
          receipts.push(attempt);
        },
        observations,
      ),
  },
});
const { NATIVE_SOURCING_ADAPTERS: ports } = await import("./sourcing-providers");
const profileUrl = "https://www.linkedin.com/in/synthetic-native-fixture";
const response = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });

test("native transports issue one fixed request per operation, with scoped unknown-cost receipts", async (t) => {
  // Replace the whole environment temporarily; never inspect real credentials.
  t.mock.property(process, "env", {
    NODE_ENV: "test",
    PDL_API_KEY: "synthetic-pdl",
    SERP_API_KEY: "synthetic-serp",
    ENRICH_LAYER_API_KEY: "synthetic-enrichment",
  });
  const signal = new AbortController().signal;
  const cases: {
    provider: "pdl" | "serp" | "enrichlayer";
    request: CostRequest["request"];
    body: unknown;
    path: string;
  }[] = [
    {
      provider: "pdl",
      request: { title: "Engineer", location: "London", size: 1 },
      body: { data: [{ full_name: "Synthetic fixture", linkedin_url: profileUrl }] },
      path: "https://api.peopledatalabs.com/v5/person/search",
    },
    {
      provider: "serp",
      request: { q: 'site:linkedin.com/in "Engineer"', num: 1 },
      body: {
        search_metadata: { status: "Success" },
        organic_results: [{ title: "Synthetic fixture", link: profileUrl }],
      },
      path: "https://serpapi.com/search.json",
    },
    {
      provider: "enrichlayer",
      request: { url: profileUrl },
      body: { full_name: "Synthetic fixture", headline: "Engineer" },
      path: "https://enrichlayer.com/api/v2/profile",
    },
  ];
  for (const [index, entry] of cases.entries()) {
    const operationKey = `synthetic-operation-${index}`;
    const input = { provider: entry.provider, operationKey, request: entry.request };
    ports[entry.provider].validate(input);
    reply = () => response(entry.body);
    const result = await usage.vendorUsageScope.run(
      {
        tenantId: "synthetic-tenant",
        area: `workflow:synthetic-hold:${entry.provider === "enrichlayer" ? "enrichment" : "discovery"}`,
      },
      () => ports[entry.provider].invoke(input, signal),
    );
    assert.equal(result.profiles.length, 1);
    assert.equal(result.profiles[0].url, profileUrl);
    assert.equal(calls.length, index + 1, "No hidden retries or extra requests");
    const call = calls[index];
    assert.equal(`${call.url.origin}${call.url.pathname}`, entry.path);
    assert.equal(call.operationKey, operationKey);
    const observed = receipts.filter(
      (receipt) => receipt.units.observed_operation_key === operationKey,
    );
    assert.equal(observed.length, 2);
    assert.deepEqual(
      observed.map((receipt) => receipt.status),
      ["started", "succeeded"],
    );
    assert.ok(
      observed.every(
        (receipt) =>
          receipt.area ===
          `workflow:synthetic-hold:${entry.provider === "enrichlayer" ? "enrichment" : "discovery"}`,
      ),
    );
    assert.equal(call.init?.signal, signal);
    assert.equal(call.init?.redirect, "error");
    if (entry.provider === "pdl") {
      assert.equal(call.init?.method, "POST");
      assert.deepEqual(JSON.parse(String(call.init?.body)), {
        query: {
          bool: {
            must: [
              { match_phrase: { job_title: "engineer" } },
              { match_phrase: { location_name: "london" } },
            ],
          },
        },
        size: 1,
      });
    } else if (entry.provider === "serp") {
      assert.deepEqual([...call.url.searchParams.keys()].sort(), ["api_key", "engine", "num", "q"]);
      assert.equal(call.url.searchParams.get("num"), "1");
    } else {
      assert.deepEqual([...call.url.searchParams.entries()], [["profile_url", profileUrl]]);
    }
  }
  assert.equal(receipts.length, 6);
  assert.ok(
    receipts.every(
      (receipt) => receipt.tenantId === "synthetic-tenant" && receipt.costStatus === "unknown",
    ),
  );
  assert.ok(!JSON.stringify(receipts).includes(profileUrl));
  assert.ok(!JSON.stringify(receipts).includes("synthetic-pdl"));
});

test("native transports do not retry uncertain responses and PDL no-results is explicit", async (t) => {
  t.mock.property(process, "env", {
    NODE_ENV: "test",
    PDL_API_KEY: "synthetic-pdl",
    ENRICH_LAYER_API_KEY: "synthetic-enrichment",
  });
  const signal = new AbortController().signal;
  const pdl: CostRequest = {
    provider: "pdl",
    operationKey: "synthetic-empty",
    request: { title: "Engineer", location: null, size: 1 },
  };
  const before = calls.length;
  reply = () => response({ status: 404, error: { type: "no_results" } }, 404);
  assert.deepEqual(await ports.pdl.invoke(pdl, signal), { profiles: [] });
  for (const body of [{}, { status: 404, error: { type: "authentication_error" } }]) {
    reply = () => response(body, 404);
    await assert.rejects(ports.pdl.invoke(pdl, signal), /uncertain/);
  }
  const enrich: CostRequest = {
    provider: "enrichlayer",
    operationKey: "synthetic-uncertain",
    request: { url: profileUrl },
  };
  reply = () => response({ error: "fixture" }, 429);
  await assert.rejects(ports.enrichlayer.invoke(enrich, signal), /uncertain/);
  reply = () => {
    throw new Error("synthetic connection loss");
  };
  await assert.rejects(ports.enrichlayer.invoke(enrich, signal), /connection loss/);
  assert.equal(calls.length - before, 5, "Each call must have exactly one transport effect");
  const aborted = AbortSignal.abort();
  await assert.rejects(ports.pdl.invoke(pdl, aborted));
  assert.equal(calls.length - before, 5);
});
