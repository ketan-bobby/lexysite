import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import type { Server } from "node:http";
import express, { type ErrorRequestHandler } from "express";
import multer from "multer";
import ts from "typescript";
import { boundedMulter } from "./bounded-multer";

const require = createRequire(import.meta.url);
let server: Server;
let origin: string;

before(async () => {
  const app = express();
  app.use(express.json({ limit: "12mb" }));
  app.use(express.urlencoded({ extended: true, limit: "12mb" }));
  app.post("/json", (req, res) => res.json(req.body));
  app.post("/audio", express.raw({ type: "*/*", limit: "10mb" }), (req, res) =>
    res.json({ bytes: req.body.length }),
  );
  const upload = boundedMulter({
    storage: multer.memoryStorage(),
    limits: { fileSize: 64, files: 1, fields: 3 },
  });
  app.post("/upload", upload.single("file"), (req, res) => {
    res.json({
      fields: req.body,
      filename: req.file?.originalname,
      text: req.file?.buffer.toString(),
    });
  });
  const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
    res.status(err.status ?? 400).json({ code: err.code ?? err.type ?? "bad_request" });
  };
  app.use(errorHandler);
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  origin = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
});

test("installed request parsers meet the patched version floors", () => {
  function atLeast(actual: string, minimum: number[]) {
    const parts = actual.split(".").map(Number);
    assert.ok(
      parts.some(
        (part, i) => part > minimum[i] && parts.slice(0, i).every((v, j) => v === minimum[j]),
      ) || parts.every((part, i) => part === minimum[i]),
      `${actual} must be at least ${minimum.join(".")}`,
    );
  }
  const expressRequire = createRequire(require.resolve("express"));
  atLeast(require("express/package.json").version, [5, 3, 0]);
  atLeast(expressRequire("body-parser/package.json").version, [2, 4, 0]);
  atLeast(require("multer/package.json").version, [2, 5, 0]);
});

test("JSON, compressed JSON, URL-encoded forms and binary audio still parse", async () => {
  for (const compressed of [false, true]) {
    const response = await fetch(`${origin}/json`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(compressed ? { "Content-Encoding": "gzip" } : {}),
      },
      body: compressed ? gzipSync('{"synthetic":true}') : '{"synthetic":true}',
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { synthetic: true });
  }
  const form = await fetch(`${origin}/json`, {
    method: "POST",
    body: new URLSearchParams({ sessionId: "synthetic-session" }),
  });
  assert.deepEqual(await form.json(), { sessionId: "synthetic-session" });
  const audio = await fetch(`${origin}/audio`, {
    method: "POST",
    headers: { "Content-Type": "audio/webm" },
    body: Buffer.from([1, 2, 3]),
  });
  assert.deepEqual(await audio.json(), { bytes: 3 });
});

test("ordinary résumé and recording metadata survive multipart parsing", async () => {
  const form = new FormData();
  form.set("sessionId", "synthetic-session");
  form.set("metadata[index]", "0");
  form.set("file", new Blob(["synthetic bytes"]), "recording.webm");
  const response = await fetch(`${origin}/upload`, { method: "POST", body: form });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    fields: { sessionId: "synthetic-session", metadata: { index: "0" } },
    filename: "recording.webm",
    text: "synthetic bytes",
  });
});

test("hostile field structures are rejected before nested-object allocation", async () => {
  for (const [field, code] of [
    ["items[101]", "LIMIT_FIELD_ARRAY_INDEX"],
    ["items[4294967294]", "LIMIT_FIELD_ARRAY_INDEX"],
    ["a[b][c][d][e][f]", "LIMIT_FIELD_NESTING"],
    ["x".repeat(129), "LIMIT_FIELD_KEY"],
  ]) {
    const form = new FormData();
    form.set(field, "synthetic");
    const response = await fetch(`${origin}/upload`, { method: "POST", body: form });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { code });
  }
  const healthy = await fetch(`${origin}/json`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(healthy.status, 200);
});

test("existing per-route file, field and file-count limits remain enforced", async () => {
  for (const [kind, code] of [
    ["size", "LIMIT_FILE_SIZE"],
    ["fields", "LIMIT_FIELD_COUNT"],
    ["files", "LIMIT_FILE_COUNT"],
  ]) {
    const form = new FormData();
    if (kind === "fields") {
      for (let i = 0; i < 4; i++) form.append(`field${i}`, "synthetic");
    } else {
      form.append("file", new Blob(["x".repeat(kind === "size" ? 65 : 1)]), "resume.pdf");
      if (kind === "files") form.append("file", new Blob(["x"]), "second.pdf");
    }
    const response = await fetch(`${origin}/upload`, { method: "POST", body: form });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { code });
  }
});

test(
  "malformed compressed requests cannot terminate the parser process",
  { timeout: 15_000 },
  () => {
    // A regression may kill the process: never send this payload to the real API
    // or run it in the test runner's process. No database/provider imports.
    const result = spawnSync(
      process.execPath,
      [
        "--eval",
        `
const assert = require("node:assert/strict");
const express = require(${JSON.stringify(require.resolve("express"))});
const { gzipSync } = require("node:zlib");
(async () => {
  const app = express();
  app.use(express.json({ limit: "12mb" }));
  app.post("/", (req, res) => res.json(req.body));
  app.use((err, req, res, next) => res.status(400).end());
  const server = app.listen(0, "127.0.0.1");
  await require("node:events").once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port;
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Content-Encoding": "gzip" },
      body: Buffer.concat([gzipSync("{}"), Buffer.from("invalid trailer")])
    });
    await response.arrayBuffer();
    assert.equal(response.status, 400);
    await new Promise(resolve => setTimeout(resolve, 50));
    const healthy = await fetch(url, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}"
    });
    assert.equal(healthy.status, 200);
    await healthy.arrayBuffer();
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
})().catch(() => { process.exitCode = 1; });
`,
      ],
      { encoding: "utf8", timeout: 10_000 },
    );
    assert.equal(result.error, undefined);
    assert.equal(result.signal, null);
    assert.equal(result.status, 0, result.stderr);
  },
);

test("production upload constructors cannot bypass shared structure limits", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  function inspect(directory: string) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) inspect(path);
      else if (
        entry.name.endsWith(".ts") &&
        !entry.name.endsWith(".test.ts") &&
        entry.name !== "bounded-multer.ts"
      ) {
        const source = ts.createSourceFile(
          path,
          readFileSync(path, "utf8"),
          ts.ScriptTarget.Latest,
          true,
        );
        const constructors = new Set<string>();
        for (const statement of source.statements) {
          if (
            ts.isImportDeclaration(statement) &&
            ts.isStringLiteral(statement.moduleSpecifier) &&
            statement.moduleSpecifier.text === "multer" &&
            statement.importClause?.name
          )
            constructors.add(statement.importClause.name.text);
        }
        function visit(node: ts.Node) {
          if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
            assert.ok(!constructors.has(node.expression.text), path);
          }
          ts.forEachChild(node, visit);
        }
        visit(source);
      }
    }
  }
  inspect(root);
});
