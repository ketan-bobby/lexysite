import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { ApiError, customFetch, setAuthTokenGetter } from "@workspace/api-client-react";

// Exercise the actual entry-point registration, not a second implementation.
const source = readFileSync(new URL("../main.tsx", import.meta.url), "utf8");
// This bootstrap is plain JavaScript; executing it needs no TSX renderer or
// additional compiler dependency.
const registration = source.match(/if\s*\(\s*import\.meta\.env\.DEV\s*\)\s*\{[\s\S]*?\n\}/);
assert.ok(registration, "The generated client must use the DEV-only session bootstrap");
const bootstrap = registration[0];

function configure(development: boolean, authHeaders: () => Record<string, string>) {
  runInNewContext(bootstrap.replace("import.meta.env.DEV", String(development)), {
    setAuthTokenGetter,
    authHeaders,
  });
}

test("generated reads follow the current development session and stop attaching it after logout", async () => {
  const originalFetch = globalThis.fetch;
  let current: string | null = "synthetic-first";
  const seen: RequestInit[] = [];
  globalThis.fetch = async (_input, init) => {
    seen.push(init!);
    return new Response(JSON.stringify({ available: false }), {
      headers: { "content-type": "application/json" },
    });
  };
  try {
    configure(true, () => (current ? { Authorization: `Bearer ${current}` } : {}));
    for (const token of ["synthetic-first", "synthetic-second", null]) {
      current = token;
      await customFetch("/api/synthetic-calendar");
      assert.equal(
        new Headers(seen.at(-1)!.headers).get("authorization"),
        token ? `Bearer ${token}` : null,
      );
      assert.equal(seen.at(-1)!.credentials, "include");
    }
    await customFetch("/api/synthetic-calendar", {
      headers: { Authorization: "Bearer synthetic-explicit" },
    });
    assert.equal(
      new Headers(seen.at(-1)!.headers).get("authorization"),
      "Bearer synthetic-explicit",
    );
  } finally {
    setAuthTokenGetter(null);
    globalThis.fetch = originalFetch;
  }
});

test("production stays cookie-only and genuine unauthorized reads remain errors", async () => {
  const originalFetch = globalThis.fetch;
  let readHeaders = false;
  setAuthTokenGetter(null);
  configure(false, () => {
    readHeaders = true;
    throw new Error("Production must not read a mirrored development token");
  });
  globalThis.fetch = async (_input, init) => {
    assert.equal(init!.credentials, "include");
    assert.equal(new Headers(init!.headers).has("authorization"), false);
    return new Response(JSON.stringify({ error: "unauthorized" }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    await assert.rejects(
      customFetch("/api/synthetic-calendar"),
      (error: unknown) => error instanceof ApiError && error.status === 401,
    );
    assert.equal(readHeaders, false);
  } finally {
    setAuthTokenGetter(null);
    globalThis.fetch = originalFetch;
  }
});
