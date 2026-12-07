import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { ConfidentialClientApplication, CryptoProvider } from "@azure/msal-node";

// Exercise the installed SDK, not a mocked MSAL implementation. Every response
// is synthetic and the network module cannot reach Microsoft or another host.
const clientId = "00000000-0000-4000-8000-000000000001";
const directory = "00000000-0000-4000-8000-000000000002";
const userId = "00000000-0000-4000-8000-000000000003";
const authority = `https://login.microsoftonline.com/${directory}`;
const redirectUri = "https://lexy.example.invalid/api/auth/microsoft/callback";
const tokenEndpoint = `${authority}/oauth2/v2.0/token`;
const scopes = ["Mail.Read", "Mail.Send", "Calendars.ReadWrite"];
const baseRequest = {
  code: "fixture-request-code",
  scopes,
  redirectUri,
  codeVerifier: "fixture-pkce-verifier",
};
const encoded = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

function fixture(nonce?: string) {
  const now = Math.floor(Date.now() / 1000);
  const posts: { url: string; body: URLSearchParams }[] = [];
  const response = {
    token_type: "Bearer",
    expires_in: 3600,
    scope: scopes.join(" "),
    access_token: "synthetic-access-token",
    refresh_token: "synthetic-refresh-token",
    client_info: encoded({ uid: userId, utid: directory }),
    // Not a real signed token and never accepted by a running Lexy server.
    id_token: [
      encoded({ typ: "JWT", alg: "RS256" }),
      encoded({
        aud: clientId,
        iss: `${authority}/v2.0`,
        tid: directory,
        oid: userId,
        sub: userId,
        preferred_username: "fixture@example.invalid",
        name: "Synthetic fixture",
        iat: now,
        nbf: now,
        exp: now + 3600,
        ...(nonce ? { nonce } : {}),
      }),
      "c3ludGhldGljLXNpZ25hdHVyZQ",
    ].join("."),
  };
  const application = new ConfidentialClientApplication({
    auth: {
      clientId,
      clientSecret: "synthetic-secret-not-a-credential",
      authority,
      cloudDiscoveryMetadata: JSON.stringify({
        tenant_discovery_endpoint: `${authority}/v2.0/.well-known/openid-configuration`,
        metadata: [
          {
            preferred_network: "login.microsoftonline.com",
            preferred_cache: "login.windows.net",
            aliases: ["login.microsoftonline.com", "login.windows.net"],
          },
        ],
      }),
      authorityMetadata: JSON.stringify({
        authorization_endpoint: `${authority}/oauth2/v2.0/authorize`,
        token_endpoint: tokenEndpoint,
        issuer: `${authority}/v2.0`,
        jwks_uri: `${authority}/discovery/v2.0/keys`,
        end_session_endpoint: `${authority}/oauth2/v2.0/logout`,
      }),
    },
    system: {
      networkClient: {
        async sendGetRequestAsync<T>(): Promise<{ headers: {}; body: T; status: number }> {
          throw new Error("Unexpected discovery request: the fixture must remain offline");
        },
        async sendPostRequestAsync<T>(url: string, options?: { body?: string }) {
          const target = new URL(url);
          assert.equal(`${target.origin}${target.pathname}`, tokenEndpoint);
          posts.push({ url, body: new URLSearchParams(options?.body) });
          return { headers: {}, status: 200, body: response as T };
        },
      },
    },
  });
  return { application, posts, response };
}

test("real SDK retains manually hosted query callbacks, PKCE and requested scopes", async () => {
  const crypto = new CryptoProvider();
  const { verifier, challenge } = await crypto.generatePkceCodes();
  assert.equal(createHash("sha256").update(verifier).digest("base64url"), challenge);
  const { application, posts } = fixture();
  const url = new URL(
    await application.getAuthCodeUrl({
      scopes,
      redirectUri,
      state: "fixture-state",
      codeChallenge: challenge,
      codeChallengeMethod: "S256",
      responseMode: "query",
    }),
  );
  assert.equal(url.origin, "https://login.microsoftonline.com");
  assert.equal(url.searchParams.get("response_mode"), "query");
  assert.equal(url.searchParams.get("redirect_uri"), redirectUri);
  assert.equal(url.searchParams.get("state"), "fixture-state");
  assert.equal(url.searchParams.get("code_challenge"), challenge);
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  for (const scope of scopes) assert(url.searchParams.get("scope")?.split(" ").includes(scope));
  assert.equal(posts.length, 0);
});

test("real code exchange retains the account and account-bound serialized refresh token", async () => {
  const { application, posts } = fixture();
  const result = await application.acquireTokenByCode(baseRequest);
  assert.equal(result.account?.username, "fixture@example.invalid");
  assert.equal(result.account?.homeAccountId, `${userId}.${directory}`);
  assert.equal(result.accessToken, "synthetic-access-token");
  assert.equal(posts[0].body.get("code"), baseRequest.code);
  assert.equal(posts[0].body.get("code_verifier"), baseRequest.codeVerifier);
  assert.equal(posts[0].body.get("redirect_uri"), redirectUri);
  const cache = JSON.parse(application.getTokenCache().serialize());
  const tokens = Object.values(cache.RefreshToken) as { home_account_id: string; secret: string }[];
  assert.equal(tokens.length, 1);
  assert.equal(tokens[0].home_account_id, result.account?.homeAccountId);
  assert.equal(tokens[0].secret, "synthetic-refresh-token");
});

test("real refresh exchange rotates the serialized token without changing requested permissions", async () => {
  const { application, posts, response } = fixture();
  await application.acquireTokenByCode(baseRequest);
  response.refresh_token = "synthetic-rotated-refresh";
  const result = await application.acquireTokenByRefreshToken({
    refreshToken: "synthetic-refresh-token",
    scopes: ["Calendars.ReadWrite"],
  });
  assert.equal(result?.account?.homeAccountId, `${userId}.${directory}`);
  assert.equal(posts[1].body.get("grant_type"), "refresh_token");
  assert.equal(posts[1].body.get("refresh_token"), "synthetic-refresh-token");
  assert(posts[1].body.get("scope")?.split(" ").includes("Calendars.ReadWrite"));
  assert(!posts[1].body.get("scope")?.split(" ").includes("Mail.Send"));
  const tokens = Object.values(
    JSON.parse(application.getTokenCache().serialize()).RefreshToken,
  ) as { secret: string }[];
  assert(tokens.some((token) => token.secret === "synthetic-rotated-refresh"));
});

test("patched SDK ignores injected callback code, nonce and token-host overrides", async () => {
  const { application, posts } = fixture("request-nonce");
  await application.acquireTokenByCode(
    { ...baseRequest, nonce: "request-nonce" },
    {
      code: "injected-code",
      nonce: "injected-nonce",
      cloud_instance_host_name: "attacker.example.invalid",
    },
  );
  assert.equal(posts.length, 1);
  const target = new URL(posts[0].url);
  assert.equal(`${target.origin}${target.pathname}`, tokenEndpoint);
  assert.equal(posts[0].body.get("code"), baseRequest.code);
});

test("patched SDK rejects a mismatched ID-token nonce", async () => {
  const { application } = fixture("wrong-nonce");
  await assert.rejects(
    application.acquireTokenByCode({
      ...baseRequest,
      nonce: "request-nonce",
    }),
    /nonce/i,
  );
});

test("patched confidential client refuses instance-aware authorization input", async () => {
  const { application, posts } = fixture();
  await assert.rejects(
    application.getAuthCodeUrl({
      scopes,
      redirectUri,
      extraQueryParameters: { instance_aware: "true" },
    }),
    { errorCode: "unsupported_cca_instance_aware" },
  );
  assert.equal(posts.length, 0);
});
