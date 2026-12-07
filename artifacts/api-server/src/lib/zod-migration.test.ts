import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import OpenAI from "openai";
import { z } from "zod";
import { z as z4 } from "zod/v4";
import {
  ControlQorOperationBody,
  GetEmployerOfferInboxQueryParams,
  ListQorOperationsQueryParams,
  SaveLearningLessonBody,
} from "@workspace/api-zod";

const require = createRequire(import.meta.url);

test("API, generated contracts and database schemas resolve the same patched validator", () => {
  for (const consumer of ["zod", "@workspace/api-zod", "@workspace/db", "openai"]) {
    const scoped = consumer === "zod" ? require : createRequire(require.resolve(consumer));
    const [major, minor, patch] = scoped("zod/package.json").version.split(".").map(Number);
    assert.equal(major, 4);
    assert.ok(minor > 6 || (minor === 6 && patch >= 7));
    assert.equal(scoped.resolve("zod"), require.resolve("zod"));
  }
  assert.equal(z.ZodError, z4.ZodError);
  // SDK 4's export map does not expose package.json as an import subpath.
  const sdkPackage = JSON.parse(
    readFileSync(join(dirname(require.resolve("openai")), "package.json"), "utf8"),
  );
  assert.equal(sdkPackage.version, "4.104.0");
});

test("string-keyed metadata records preserve empty, nested, null and falsy values", () => {
  const schema = z.record(z.string(), z.unknown());
  for (const value of [{}, { count: 0, enabled: false, note: null, nested: { list: [1, "a"] } }]) {
    assert.deepEqual(schema.parse(value), value);
  }
  for (const value of [null, [], "not-an-object", 42]) {
    assert.equal(schema.safeParse(value).success, false);
  }
  const learning = {
    revision: 0,
    answers: { "synthetic-exercise": "A synthetic answer", empty: "" },
    action: "save_draft",
  };
  assert.deepEqual(SaveLearningLessonBody.parse(learning), learning);
  assert.equal(
    SaveLearningLessonBody.safeParse({ ...learning, answers: { exercise: 42 } }).success,
    false,
  );
  assert.equal(
    SaveLearningLessonBody.safeParse({ ...learning, answers: { exercise: "x".repeat(4001) } })
      .success,
    false,
  );
});

test("generated HTTP string formats, numeric coercion and defaults remain enforced", () => {
  const after = "00000000-0000-4000-8000-000000000001";
  assert.deepEqual(ListQorOperationsQueryParams.parse({ after, extra: "strip" }), { after });
  for (const invalid of ["invalid", "", "00000000-0000-4000-0000-000000000001"]) {
    assert.equal(ListQorOperationsQueryParams.safeParse({ after: invalid }).success, false);
  }
  const inbox = GetEmployerOfferInboxQueryParams.parse({ limit: "2", extra: "strip" });
  assert.equal(inbox.limit, 2);
  assert.equal("extra" in inbox, false);
  assert.equal(typeof GetEmployerOfferInboxQueryParams.parse({}).limit, "number");
  assert.equal(GetEmployerOfferInboxQueryParams.safeParse({ limit: "no" }).success, false);
});

test("generated and handwritten approval schemas compose without weakening strict confirmation", () => {
  // Generated booleans alone are still not authority. The real QOR sandbox
  // separately verifies route-level literal confirmation and exact review seals.
  const strict = ControlQorOperationBody.extend({ confirm: z4.literal(true) }).strict();
  const input = { action: "approve_report", expectedVersion: 0, confirm: true };
  assert.deepEqual(strict.parse(input), input);
  for (const invalid of [
    { ...input, confirm: false },
    { action: "approve_report", expectedVersion: 0 },
    { ...input, privateOverride: true },
  ])
    assert.equal(strict.safeParse(invalid).success, false);
});

test(
  "oversized constrained arrays terminate before accumulating per-element issues",
  { timeout: 15_000 },
  () => {
    // A synchronous parser can block an in-process test timeout. Bound both
    // memory and wall-clock time in an isolated child with no application imports.
    const child = spawnSync(
      process.execPath,
      [
        "--max-old-space-size=96",
        "--eval",
        `
const assert = require("node:assert/strict");
const { z } = require(${JSON.stringify(require.resolve("zod"))});
const schema = z.array(z.string()).max(100);
const result = schema.safeParse(Array(1_000_000).fill(0));
assert.equal(result.success, false);
assert.equal(result.error.issues.length, 1);
assert.equal(result.error.issues[0].code, "too_big");
assert.equal(schema.safeParse(["synthetic"]).success, true);
`,
      ],
      { encoding: "utf8", timeout: 10_000 },
    );
    assert.equal(child.error, undefined, "validator exceeded its isolated time budget");
    assert.equal(child.signal, null, "validator exhausted the isolated process budget");
    assert.equal(child.status, 0, child.stderr);
  },
);

test("the unchanged AI SDK's schema-independent calls work with an entirely synthetic transport", async () => {
  const paths: string[] = [];
  const fakeFetch: typeof fetch = async (input) => {
    const path = String(input);
    paths.push(path);
    const body = path.endsWith("/embeddings")
      ? {
          object: "list",
          data: [{ object: "embedding", index: 0, embedding: [0.1, 0.2] }],
          model: "synthetic",
          usage: { prompt_tokens: 1, total_tokens: 1 },
        }
      : path.endsWith("/audio/transcriptions")
        ? { text: "Synthetic transcript" }
        : {
            id: "synthetic-completion",
            object: "chat.completion",
            created: 0,
            model: "synthetic",
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: "Synthetic reply" },
                finish_reason: "stop",
              },
            ],
          };
    return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
  };
  const client = new OpenAI({
    apiKey: "synthetic-not-a-real-key",
    baseURL: "https://example.invalid/v1",
    maxRetries: 0,
    fetch: fakeFetch,
  });
  const chat = await client.chat.completions.create({
    model: "synthetic",
    messages: [{ role: "user", content: "Synthetic test fixture" }],
  });
  assert.equal(chat.choices[0]?.message.content, "Synthetic reply");
  const embedding = await client.embeddings.create({
    model: "synthetic",
    input: "Synthetic fixture",
    encoding_format: "float",
  });
  assert.deepEqual(embedding.data[0]?.embedding, [0.1, 0.2]);
  const transcription = await client.audio.transcriptions.create({
    model: "synthetic",
    file: new File([Buffer.from("synthetic audio bytes")], "synthetic.wav", { type: "audio/wav" }),
  });
  assert.equal(transcription.text, "Synthetic transcript");
  assert.equal(paths.length, 3);
  assert.ok(paths.every((path) => path.startsWith("https://example.invalid/v1/")));
});

test("production sources do not use the unchanged SDK's legacy Zod-format helpers", () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  for (const file of readdirSync(root, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;
    const source = readFileSync(join(root, file), "utf8");
    assert.doesNotMatch(
      source,
      /(?:from\s*|import\s*\(|require\s*\()\s*["']openai\/helpers\/zod/,
      `Upgrade the SDK's optional Zod helper compatibility before using it in ${file}`,
    );
  }
});

test("shared runtime sources do not reintroduce the legacy v3 entry point", () => {
  for (const relative of ["../", "../../../../lib/db/src/", "../../../../lib/api-zod/src/"]) {
    const root = fileURLToPath(new URL(relative, import.meta.url));
    for (const file of readdirSync(root, { recursive: true, encoding: "utf8" })) {
      if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;
      assert.doesNotMatch(
        readFileSync(join(root, file), "utf8"),
        /(?:from\s*|import\s*\(|require\s*\()\s*["']zod\/v3(?:\/|["'])/,
        `Runtime validators must stay on patched Zod 4: ${file}`,
      );
    }
  }
});
