import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import { after, before, test } from "node:test";
import express from "express";
import { z } from "zod";
import { z as z4 } from "zod/v4";
import { ListQorOperationsQueryParams } from "@workspace/api-zod";
import { validate } from "./validate";
import {
  REQUEST_VALIDATION_BUDGET as limits,
  requestValidationBudget,
  withinValidationBudget,
} from "./request-validation-budget";

let server: Server;
let origin: string;
let validations = 0;
let handlerCalls = 0;
const valid = { confirm: true, count: "2", items: ["synthetic"] };

before(async () => {
  const app = express();
  app.use(express.json({ limit: "12mb" }));
  app.use(express.urlencoded({ extended: true, limit: "12mb" }));
  app.use(express.raw({ type: "application/octet-stream", limit: "10mb" }));
  app.use(requestValidationBudget);
  const schemas = [
    z
      .object({
        confirm: z.literal(true),
        count: z.coerce.number().int().min(1),
        items: z.array(z.string()),
      })
      .strict(),
    z4
      .object({
        confirm: z4.literal(true),
        count: z4.coerce.number().int().min(1),
        items: z4.array(z4.string()),
      })
      .strict(),
  ];
  for (const [index, schema] of schemas.entries()) {
    app.post(
      `/api/${index === 0 ? "root" : "v4"}`,
      validate({
        body: {
          safeParse(input) {
            validations++;
            return schema.safeParse(input);
          },
        },
      }),
      (req, res) => {
        handlerCalls++;
        res.json({ body: req.body, validated: res.locals.validated });
      },
    );
  }
  app.get("/api/generated", validate({ query: ListQorOperationsQueryParams }), (_req, res) =>
    res.json(res.locals.validated),
  );
  app.post("/api/echo", (req, res) => res.json({ body: req.body }));
  app.post("/api/audio", (req, res) => res.json({ bytes: req.body.length }));
  app.post("/api/partner/v1/interview-requests", (_req, res) => {
    handlerCalls++;
    res.json({ unexpected: true });
  });
  server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  origin = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

function post(path: string, body: unknown) {
  return fetch(`${origin}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function nested(edges: number): unknown {
  let value: unknown = "synthetic";
  for (let index = 0; index < edges; index++) value = { child: value };
  return value;
}

test("structure limits accept exact boundaries and reject one above", () => {
  assert.equal(withinValidationBudget(Array(limits.collectionEntries).fill(0)), true);
  assert.equal(withinValidationBudget(Array(limits.collectionEntries + 1).fill(0)), false);
  const object = Object.fromEntries(
    Array.from({ length: limits.collectionEntries }, (_, index) => [String(index), 0]),
  );
  assert.equal(withinValidationBudget(object), true);
  object.extra = 0;
  assert.equal(withinValidationBudget(object), false);
  assert.equal(withinValidationBudget(nested(limits.depth)), true);
  assert.equal(withinValidationBudget(nested(limits.depth + 1)), false);
  // Root + 10,000 values in the first array + the second container and values.
  const first = Array(10_000).fill(0);
  assert.equal(withinValidationBudget([first, Array(9_997).fill(0)]), true);
  assert.equal(withinValidationBudget([first, Array(9_998).fill(0)]), false);
});

test("scalar documents, binary audio, null values and prototype-shaped keys are preserved", () => {
  for (const input of [
    { pdf: "A".repeat(4 * 1024 * 1024), note: null },
    Buffer.alloc(100_000),
    new Uint8Array(100_000),
    null,
    undefined,
    JSON.parse('{"__proto__":{"synthetic":true},"constructor":"synthetic"}'),
  ])
    assert.equal(withinValidationBudget(input), true);
  assert.equal(({} as Record<string, unknown>).synthetic, undefined);
});

test("default and v4 entry points retain valid coercion and strict approval rejection", async () => {
  for (const entrypoint of ["root", "v4"]) {
    const response = await post(`/api/${entrypoint}`, valid);
    assert.equal(response.status, 200);
    const parsed = await response.json();
    const body = { ...valid, count: 2 };
    assert.deepEqual(parsed, { body, validated: { body } });
    for (const invalid of [
      { ...valid, confirm: false },
      { count: "2", items: [] },
      { ...valid, unexpected: "no" },
      { ...valid, items: [42] },
    ]) {
      const beforeCalls = handlerCalls;
      const rejected = await post(`/api/${entrypoint}`, invalid);
      assert.equal(rejected.status, 400);
      assert.equal(handlerCalls, beforeCalls);
    }
  }
});

test("oversized, wide, aggregate and deep bodies stop before either schema or handler", async () => {
  const overBudget = [
    { ...valid, items: Array(limits.collectionEntries + 1).fill("synthetic-private-marker") },
    Object.fromEntries(
      Array.from({ length: limits.collectionEntries + 1 }, (_, index) => [String(index), 0]),
    ),
    { groups: Array.from({ length: 100 }, () => Array(200).fill(false)) },
    nested(limits.depth + 1),
  ];
  for (const entrypoint of ["root", "v4"]) {
    for (const body of overBudget) {
      const beforeValidations = validations;
      const beforeHandlers = handlerCalls;
      const response = await post(`/api/${entrypoint}`, body);
      assert.equal(response.status, 413);
      assert.equal(response.headers.get("cache-control"), "private, no-store");
      assert.deepEqual(await response.json(), {
        code: "request_structure_limit_exceeded",
        error: "Request structure exceeds validation limits.",
      });
      assert.equal(validations, beforeValidations);
      assert.equal(handlerCalls, beforeHandlers);
    }
  }
  assert.equal((await post("/api/root", valid)).status, 200);
});

test("partner intake retains its generic oversized-request response without calling a handler", async () => {
  const beforeHandlers = handlerCalls;
  const response = await post("/api/partner/v1/interview-requests", {
    private: Array(limits.collectionEntries + 1).fill("synthetic-private-marker"),
  });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), {
    code: "invalid_request",
    error: "Invalid or oversized request body.",
  });
  assert.equal(handlerCalls, beforeHandlers);
});

test("boundary-sized ID lists and scalar evaluation PDFs still pass", async () => {
  const response = await post("/api/root", {
    ...valid,
    items: Array(limits.collectionEntries).fill("synthetic-id"),
  });
  assert.equal(response.status, 200);
  const document = { pdf: "A".repeat(1024 * 1024) };
  const pdf = await post("/api/echo", document);
  assert.equal(pdf.status, 200);
  assert.deepEqual(await pdf.json(), { body: document });
});

test("a representative 1,000-row candidate CSV payload remains within budget", async () => {
  const rows = Array.from({ length: 1_000 }, (_, index) => ({
    firstName: "Synthetic",
    lastName: `Candidate ${index}`,
    email: `synthetic-${index}@example.invalid`,
    phone: "",
    currentTitle: "QA Engineer",
    currentCompany: "Synthetic Employer",
    location: "Remote",
    linkedinUrl: "",
    skills: ["TypeScript", "SQL", "Testing"],
    source: "csv_import",
    isCurrentEmployee: false,
  }));
  const body = { rows, jobId: "synthetic-job" };
  assert.equal(withinValidationBudget(body), true);
  const response = await post("/api/echo", body);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { body });
});

test("URL-encoded bodies and binary audio preserve their existing content", async () => {
  const form = await fetch(`${origin}/api/echo`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "name=Synthetic+Candidate&skills%5B0%5D=SQL",
  });
  assert.equal(form.status, 200);
  assert.deepEqual(await form.json(), {
    body: {
      name: "Synthetic Candidate",
      skills: ["SQL"],
    },
  });
  const audio = Buffer.alloc(100_000, 7);
  const raw = await fetch(`${origin}/api/audio`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: audio,
  });
  assert.equal(raw.status, 200);
  assert.deepEqual(await raw.json(), { bytes: audio.length });
});

test("generated QOR query schemas still accept and reject their original inputs", async () => {
  const after = "00000000-0000-4000-8000-000000000001";
  const accepted = await fetch(`${origin}/api/generated?after=${after}&unknown=strip-me`);
  assert.equal(accepted.status, 200);
  assert.deepEqual(await accepted.json(), { query: { after } });
  const rejected = await fetch(`${origin}/api/generated?after=not-a-uuid`);
  assert.equal(rejected.status, 400);
});

test("production mounts the shared budget after parsers and before the API router", () => {
  const source = readFileSync(new URL("../app.ts", import.meta.url), "utf8");
  const budget = source.indexOf("app.use(requestValidationBudget)");
  assert.ok(budget >= 0);
  assert.ok(budget > source.indexOf("app.use(express.json("));
  assert.ok(budget > source.indexOf("app.use(express.urlencoded("));
  assert.ok(budget < source.indexOf('app.use("/api", router)'));
});
