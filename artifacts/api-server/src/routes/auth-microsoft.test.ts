import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import type { Request, Response } from "express";

// Callback-policy tests only: synthetic SDK claims, database and session writer.
// The real installed SDK is exercised separately in msal-sdk-compatibility.test.
process.env.ENTRA_CLIENT_ID = "synthetic-client";
process.env.ENTRA_CLIENT_SECRET = "synthetic-secret-not-a-credential";
process.env.ENTRA_TENANT = "common";
process.env.ENTRA_REDIRECT_URI = "";
process.env.ENTRA_POST_LOGIN_URL = "";

type Account = {
  id: string;
  role: string;
  tenantId: string;
  status: string;
  accountErasedAt?: Date | null;
};
const staff: Account = {
  id: "fixture-staff",
  role: "tenant_admin",
  tenantId: "fixture-employer",
  status: "active",
};
const users = {
  id: "id",
  role: "role",
  tenantId: "tenantId",
  status: "status",
  email: "email",
  credentialVersion: "credentialVersion",
  accountErasedAt: "accountErasedAt",
};
const tenants = { id: "id" };
const candidates = { id: "id" };
function fresh() {
  return {
    claims: {
      email: " STAFF@EXAMPLE.INVALID ",
      name: "Fixture Staff",
      tid: "FIXTURE-DIRECTORY",
    } as Record<string, unknown> | undefined,
    lookups: [[{ ...staff }]] as Account[][],
    exchanges: [] as Record<string, unknown>[],
    authorize: [] as Record<string, unknown>[],
    sessions: [] as Record<string, unknown>[],
    writes: [] as Record<string, unknown>[],
    cookies: [] as { name: string; value: string; options: Record<string, unknown> }[],
    cleared: [] as string[],
    redirect: "",
    exchangeFailure: false,
    duplicate: false,
  };
}
let state = fresh();
const chain = (result: () => unknown[]) => ({
  from() {
    return this;
  },
  where() {
    return this;
  },
  async limit() {
    return result();
  },
});
const database = {
  select(shape: Record<string, unknown>) {
    return chain(() =>
      "version" in shape
        ? [{ version: 7 }]
        : "tenantId" in shape
          ? [{ tenantId: "fixture-platform" }]
          : [{ id: "fixture-platform" }],
    );
  },
  async transaction(run: (tx: unknown) => unknown) {
    if (state.duplicate) throw Object.assign(new Error("fixture duplicate"), { code: "23505" });
    return run({
      insert(table: unknown) {
        return {
          values(value: Record<string, unknown>) {
            state.writes.push(value);
            return {
              async returning() {
                return table === users
                  ? [{ id: "new-fixture-user", role: "candidate", tenantId: "fixture-platform" }]
                  : [{ id: "new-fixture-candidate" }];
              },
            };
          },
        };
      },
    });
  },
};
mock.module("@workspace/db", {
  namedExports: {
    db: database,
    controlDb: {
      select(shape: Record<string, unknown>) {
        return chain(() => {
          const rows = state.lookups.shift();
          assert(rows, "Unexpected fixture database lookup");
          // Respect the real projection so missing status/erasure fields in
          // either the normal or race-recovery SELECT cannot pass unnoticed.
          return rows.map((row) =>
            Object.fromEntries(Object.keys(shape).map((key) => [key, row[key as keyof Account]])),
          );
        });
      },
    },
    usersTable: users,
    tenantsTable: tenants,
    candidatesTable: candidates,
  },
});
mock.module("@azure/msal-node", {
  namedExports: {
    LogLevel: { Error: 0 },
    CryptoProvider: class {
      async generatePkceCodes() {
        return { verifier: "fixture-verifier", challenge: "fixture-challenge" };
      }
      createNewGuid() {
        return "fixture-state";
      }
    },
    ConfidentialClientApplication: class {
      async getAuthCodeUrl(request: Record<string, unknown>) {
        state.authorize.push(request);
        return "https://login.microsoftonline.com/fixture-authorize";
      }
      async acquireTokenByCode(request: Record<string, unknown>) {
        state.exchanges.push(request);
        if (state.exchangeFailure) throw new Error("synthetic-provider-error");
        return { account: { idTokenClaims: state.claims } };
      }
    },
  },
});
mock.module(new URL("../lib/logger.ts", import.meta.url), {
  namedExports: { logger: { info() {}, warn() {}, error() {} } },
});
mock.module(new URL("../lib/region.ts", import.meta.url), {
  namedExports: { getTenantRegion: async () => "us" },
});
mock.module(new URL("../lib/auth-token.ts", import.meta.url), {
  namedExports: {
    issueToken(payload: Record<string, unknown>) {
      state.sessions.push(payload);
      return "synthetic-session-token";
    },
    setSessionTokenCookie() {},
  },
});

const { default: router } = await import("./auth-microsoft");
type Handler = (req: Request, res: Response, next: () => void) => unknown;
const layers = router.stack as { route?: { path: string; stack: { handle: Handler }[] } }[];
async function invoke(
  path = "/auth/microsoft/callback",
  query: Record<string, unknown> = {
    code: "fixture-code",
    state: "fixture-state",
  },
  rawCookie: string | undefined = JSON.stringify({
    state: "fixture-state",
    verifier: "fixture-verifier",
  }),
) {
  const handler = layers.find((layer) => layer.route?.path === path)?.route?.stack[0].handle;
  assert(handler);
  const request = {
    protocol: "https",
    get: () => "lexy.example.invalid",
    query,
    cookies: rawCookie === undefined ? {} : { ms_sso: rawCookie },
  } as unknown as Request;
  const response = {
    redirect(url: string) {
      state.redirect = url;
      return this;
    },
    cookie(name: string, value: string, options: Record<string, unknown>) {
      state.cookies.push({ name, value, options });
      return this;
    },
    clearCookie(name: string) {
      state.cleared.push(name);
      return this;
    },
  } as unknown as Response;
  await handler(request, response, () => {
    throw new Error("Unexpected next()");
  });
}
beforeEach(() => {
  state = fresh();
  process.env.NODE_ENV = "production";
  process.env.ENTRA_STAFF_TENANT_IDS = "fixture-directory";
});

test("SSO start retains login-only scopes and a short-lived secure state/PKCE cookie", async () => {
  await invoke("/auth/microsoft/start");
  assert.deepEqual(state.authorize[0].scopes, ["openid", "profile", "email"]);
  assert.equal(state.authorize[0].codeChallengeMethod, "S256");
  assert.equal(state.authorize[0].responseMode, "query");
  assert.deepEqual(state.cookies[0].options, {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    maxAge: 600000,
    path: "/api/auth/microsoft",
  });
  assert.deepEqual(JSON.parse(state.cookies[0].value), {
    state: "fixture-state",
    verifier: "fixture-verifier",
  });
});

test("missing code, duplicate code, malformed cookie and mismatched state never reach token exchange", async () => {
  for (const [query, cookie, error] of [
    [{ state: "fixture-state" }, "{}", "missing_code"],
    [{ code: ["first", "second"], state: "fixture-state" }, "{}", "missing_code"],
    [{ code: "fixture-code", state: "fixture-state" }, "{bad", "state_mismatch"],
    [
      { code: "fixture-code", state: "other-state" },
      JSON.stringify({ state: "fixture-state", verifier: "fixture-verifier" }),
      "state_mismatch",
    ],
    [{ code: "fixture-code", state: "fixture-state" }, "{}", "state_mismatch"],
  ] as const) {
    state = fresh();
    await invoke("/auth/microsoft/callback", query, cookie);
    assert(state.redirect.endsWith(`sso_error=${error}`));
    assert.equal(state.exchanges.length, 0);
    assert.equal(state.sessions.length, 0);
    assert.deepEqual(state.cleared, ["ms_sso"]);
  }
});

test("provider refusal, failed exchange and missing identity cannot create a session", async () => {
  await invoke("/auth/microsoft/callback", { error: "access_denied" });
  assert(state.redirect.endsWith("sso_error=access_denied"));
  assert.equal(state.exchanges.length, 0);
  for (const mode of ["failure", "no-claims", "no-email"] as const) {
    state = fresh();
    if (mode === "failure") state.exchangeFailure = true;
    if (mode === "no-claims") state.claims = undefined;
    if (mode === "no-email") state.claims = { tid: "fixture-directory" };
    await invoke();
    assert.equal(state.sessions.length, 0);
    assert.equal(state.lookups.length, 1);
  }
});

test("allowed staff keep their exact role, tenant and current credential version", async () => {
  await invoke("/auth/microsoft/callback", {
    code: "fixture-code",
    state: "fixture-state",
    cloud_instance_host_name: "attacker.example.invalid",
    role: "platform_admin",
  });
  assert.equal(state.sessions.length, 1);
  assert.deepEqual(state.sessions[0], {
    userId: staff.id,
    role: staff.role,
    tenantId: staff.tenantId,
    credentialVersion: 7,
    region: "us",
  });
  assert.deepEqual(state.exchanges[0], {
    code: "fixture-code",
    scopes: ["openid", "profile", "email"],
    redirectUri: "https://lexy.example.invalid/api/auth/microsoft/callback",
    codeVerifier: "fixture-verifier",
    state: "fixture-state",
  });
  assert.equal(state.redirect, "https://lexy.example.invalid/auth/microsoft/callback");
});

test("development retains the fragment-only session handoff, never a query token", async () => {
  process.env.NODE_ENV = "development";
  await invoke();
  assert.equal(new URL(state.redirect).search, "");
  assert.equal(new URL(state.redirect).hash, "#token=synthetic-session-token");
});

test("suspended, erased and foreign-tenant staff are denied on both existing-user paths", async () => {
  for (const race of [false, true]) {
    for (const mode of ["suspended", "erased", "foreign-directory", "empty-allowlist"]) {
      state = fresh();
      const account = { ...staff };
      if (mode === "suspended") account.status = "suspended";
      if (mode === "erased") account.accountErasedAt = new Date(0);
      if (mode === "foreign-directory") state.claims!.tid = "foreign-directory";
      process.env.ENTRA_STAFF_TENANT_IDS = mode === "empty-allowlist" ? "" : "fixture-directory";
      state.lookups = race ? [[], [account]] : [[account]];
      state.duplicate = race;
      await invoke();
      assert.equal(state.sessions.length, 0, `${race ? "race" : "direct"}: ${mode}`);
      assert.match(state.redirect, /sso_error=(account_suspended|staff_tenant_restricted)$/);
    }
  }
});

test("existing candidates retain their low-privilege role without staff tenant membership", async () => {
  state.lookups = [[{ ...staff, role: "candidate" }]];
  process.env.ENTRA_STAFF_TENANT_IDS = "";
  await invoke();
  assert.equal(state.sessions[0].role, "candidate");
  assert.equal(state.sessions[0].tenantId, staff.tenantId);
});

test("unknown identities provision only a candidate and pending-profile record", async () => {
  state.lookups = [[]];
  state.claims!.roles = ["GlobalAdministrator"];
  await invoke();
  assert.equal(state.writes.length, 2);
  assert.equal(state.writes[0].role, "candidate");
  assert.equal(state.writes[1].pool, "pending_profile");
  assert.equal(state.sessions[0].role, "candidate");
});
