/**
 * Opt-in real HTTP across independent API assemblies and an API restart.
 * Committed SQL is confined to an owned socket-only disposable cluster.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFile, fork } from "node:child_process";
import { promisify } from "node:util";
import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import pg from "pg";
import bcrypt from "bcryptjs";
import { registerChildHarnessPort } from "../../../scripts/test-egress-guard.mjs";
import { createLogoutCluster, cleanupLogoutCluster } from "./session-logout-cluster.mjs";

const loader = createRequire(import.meta.url).resolve("tsx");
const guard = fileURLToPath(new URL("../../../scripts/test-egress-guard.mjs", import.meta.url));
const worker = fileURLToPath(new URL("./session-logout-isolated.worker.ts", import.meta.url));
const recovery = fileURLToPath(new URL("./session-logout-cluster.mjs", import.meta.url));
const exec = promisify(execFile);

test(
  "logout rejects copied credentials across API replicas, restart and storage failures",
  {
    timeout: 120_000,
  },
  async (t) => {
    const cluster = await createLogoutCluster();
    const pool = new pg.Pool({
      host: cluster.socket,
      user: "logout_fixture",
      database: "postgres",
      max: 2,
    });
    const children = [];
    const secret = randomBytes(48).toString("base64url");
    let reads = 0;
    async function launch() {
      const child = fork(worker, [], {
        execArgv: ["--import", guard, "--import", loader, "--experimental-test-module-mocks"],
        env: {
          PATH: process.env.PATH,
          HOME: cluster.root,
          LANG: "C",
          TZ: "UTC",
          NODE_ENV: "test",
          LOG_LEVEL: "silent",
        },
        silent: true,
      });
      let stderr = "";
      child.stdout.resume();
      child.stderr.on("data", (data) => {
        stderr = (stderr + data).slice(-4000);
      });
      const exited = new Promise((resolve) => {
        child.once("exit", (code, signal) => resolve({ code, signal }));
      });
      const instance = { child, exited, stderr: () => stderr, origin: "" };
      children.push(instance);
      const ready = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          reject(Error("Isolated API startup timed out"));
        }, 30_000);
        child.once("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.once("exit", () => {
          clearTimeout(timer);
          reject(Error(`Isolated API exited before readiness: ${stderr}`));
        });
        child.once("message", (message) => {
          clearTimeout(timer);
          resolve(message);
        });
        child.send({ ...cluster, secret });
      });
      assert.equal(ready.kind, "ready");
      assert.equal(ready.pid, child.pid);
      registerChildHarnessPort(child, ready.port);
      instance.origin = `http://127.0.0.1:${ready.port}`;
      return instance;
    }
    async function stop(instance) {
      if (instance.child.exitCode === null && instance.child.signalCode === null) {
        instance.child.kill("SIGTERM");
      }
      const timer = setTimeout(() => instance.child.kill("SIGKILL"), 5000);
      const result = await instance.exited;
      clearTimeout(timer);
      assert.equal(
        result.code,
        0,
        `API worker must exit cleanly, including its egress guard: ${instance.stderr()}`,
      );
      assert(!instance.stderr().includes("[test-egress-guard]"), "API attempted provider traffic");
    }
    async function request(instance, path, token, bearer = false, body) {
      return fetch(`${instance.origin}/api${path}`, {
        method: body === undefined ? "GET" : "POST",
        redirect: "error",
        signal: AbortSignal.timeout(5000),
        headers: {
          Origin: instance.origin,
          ...(token
            ? bearer
              ? { Authorization: `Bearer ${token}` }
              : { Cookie: `session_token=${token}` }
            : {}),
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    }
    const password = randomBytes(24).toString("base64url");
    const extractToken = (response) => {
      const cookie = response.headers.getSetCookie().find((c) => c.startsWith("session_token="));
      assert(cookie, "Native login must issue its cookie");
      return cookie.split(";")[0].slice("session_token=".length);
    };
    async function login(instance, id = "changed") {
      const response = await request(instance, "/auth/login", "", false, {
        email: `${id}@example.invalid`,
        password,
      });
      assert.equal(response.status, 200, "Native password login failed");
      const token = extractToken(response);
      assert.equal((await response.json()).user.id, id);
      return token;
    }
    async function check(instance, token, status, id = "changed") {
      for (const bearer of [false, true]) {
        const response = await request(instance, "/auth/me", token, bearer);
        reads++;
        assert.equal(response.status, status, "Unexpected session authority");
        const body = await response.json();
        if (status === 200) assert.equal(body.id, id);
        else
          assert.deepEqual(body, {
            error:
              status === 401 ? "Unauthorized" : "Session verification unavailable. Please retry.",
          });
        assert(!JSON.stringify(body).includes(token), "Protected response exposed credential");
      }
    }
    async function logout(instance, token, bearer, status = 200) {
      const response = await request(instance, "/auth/logout", token, bearer, {});
      assert.equal(response.status, status);
      if (status === 200) {
        assert.deepEqual(await response.json(), { success: true, message: "Logged out" });
        assert(
          response.headers
            .getSetCookie()
            .some(
              (c) =>
                c.startsWith("session_token=;") &&
                c.includes("Path=/api") &&
                (/Max-Age=0/i.test(c) || /Expires=Thu, 01 Jan 1970/i.test(c)),
            ),
        );
      } else {
        assert.deepEqual(await response.json(), {
          error: "Sign-out could not be confirmed. Please retry.",
        });
        assert.equal(
          response.headers.getSetCookie().length,
          0,
          "Failed logout must not clear cookie",
        );
      }
    }
    t.after(async () => {
      const results = await Promise.allSettled(children.map(stop));
      await pool.end();
      await cleanupLogoutCluster(cluster.runId);
      await cleanupLogoutCluster(cluster.runId); // Repeated completion only verifies absence.
      const failure = results.find((r) => r.status === "rejected");
      assert.ifError(failure?.reason);
    });
    {
      const recoveryEnv = { PATH: process.env.PATH, HOME: cluster.root, LANG: "C", TZ: "UTC" };
      await assert.rejects(
        exec(process.execPath, [recovery, `--cleanup=${cluster.runId}`], { env: recoveryEnv }),
        (error) => error.stderr.includes("Recorded fixture owner is still alive"),
      );
      const journalPath = `${cluster.root}owner.json`;
      const journalText = await readFile(journalPath, "utf8");
      try {
        const changed = JSON.parse(journalText);
        changed.systemIdentifier = "0";
        await writeFile(journalPath, JSON.stringify(changed), { mode: 0o600 });
        await assert.rejects(
          cleanupLogoutCluster(cluster.runId),
          /Private cluster identity changed/,
        );
        assert.equal(
          (await pool.query("SELECT run_id FROM fixture_owner")).rows[0].run_id,
          cluster.runId,
        );
      } finally {
        await writeFile(journalPath, journalText, { mode: 0o600 });
      }
      // Minimal auth-only schema. No public/shared application tables are cloned.
      await pool.query(`CREATE TABLE users (
      id text PRIMARY KEY, tenant_id text NOT NULL, email text NOT NULL UNIQUE,
      name text NOT NULL, password_hash text NOT NULL, role text NOT NULL DEFAULT 'platform_admin',
      status text NOT NULL DEFAULT 'active', account_erased_at timestamp, avatar_url text,
      notification_frequency text NOT NULL DEFAULT 'off', timezone text NOT NULL DEFAULT 'UTC',
      last_digest_sent_at timestamp, last_report_seen_at timestamp,
      failed_login_attempts integer NOT NULL DEFAULT 0, locked_at timestamp,
      created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now()
    );
    CREATE TABLE tenants (id text PRIMARY KEY, name text, client_type text, region text);
    INSERT INTO tenants VALUES ('fixture', 'Synthetic logout test', 'direct', 'us')`);
      for (const migration of [
        "0113_session_revocations.sql",
        "0114_credential_session_versions.sql",
        "0115_explicit_all_session_revocation.sql",
      ]) {
        await pool.query(
          await readFile(new URL(`../../../lib/db/drizzle/${migration}`, import.meta.url), "utf8"),
        );
      }
      const hash = await bcrypt.hash(password, 4);
      await pool.query(
        `INSERT INTO users (id,tenant_id,email,name,password_hash)
      VALUES ('changed','fixture','changed@example.invalid','Synthetic changed',$1),
      ('unaffected','fixture','unaffected@example.invalid','Synthetic unaffected',$1)`,
        [hash],
      );
      const a = await launch(),
        b = await launch();
      assert.notEqual(a.child.pid, b.child.pid);
      const copied = await login(a),
        independent = await login(b),
        unaffected = await login(a, "unaffected");
      assert(copied !== independent, "Independent same-account sessions must differ");
      for (const instance of [a, b]) {
        // Repeated successful reads deliberately warm any accidental validity cache.
        await check(instance, copied, 200);
        await check(instance, copied, 200);
        await check(instance, independent, 200);
        await check(instance, unaffected, 200, "unaffected");
      }
      await logout(a, copied, false);
      for (const instance of [a, b]) {
        await check(instance, copied, 401);
        await check(instance, independent, 200);
        await check(instance, unaffected, 200, "unaffected");
      }
      await logout(b, copied, true); // Idempotent across instances/transports.
      assert.equal(
        (await pool.query("SELECT count(*)::int AS n FROM auth_session_revocations")).rows[0].n,
        1,
      );
      await stop(b);
      const restarted = await launch();
      assert.notEqual(restarted.child.pid, b.child.pid);
      await check(restarted, copied, 401);
      await check(restarted, independent, 200);
      await check(restarted, unaffected, 200, "unaffected");
      // Fault the real shared SQL store, not an injected lookup result. Both API
      // processes stay alive, including the one which just accepted these sessions.
      await pool.query("ALTER TABLE auth_session_revocations RENAME TO unavailable_revocations");
      for (const instance of [a, restarted]) {
        await check(instance, copied, 503);
        await check(instance, independent, 503);
        await check(instance, unaffected, 503, "unaffected");
        for (const bearer of [false, true]) await logout(instance, independent, bearer, 503);
      }
      await pool.query("ALTER TABLE unavailable_revocations RENAME TO auth_session_revocations");
      for (const instance of [a, restarted]) {
        await check(instance, copied, 401);
        await check(instance, independent, 200); // Failed logout committed nothing.
        await check(instance, unaffected, 200, "unaffected");
      }
      // Missing account store is also fail closed, even with a readable denylist.
      await pool.query("ALTER TABLE users RENAME TO unavailable_users");
      for (const instance of [a, restarted]) await check(instance, independent, 503);
      await pool.query("ALTER TABLE unavailable_users RENAME TO users");
      // Reverse direction: bearer logout on the replacement fences the original.
      await logout(restarted, independent, true);
      for (const instance of [a, restarted]) {
        await check(instance, independent, 401);
        await check(instance, copied, 401);
        await check(instance, unaffected, 200, "unaffected");
      }
      const fresh = await login(restarted);
      await check(a, fresh, 200);
      const rows = (await pool.query("SELECT * FROM auth_session_revocations")).rows;
      assert.equal(rows.length, 2);
      assert(rows.every((row) => /^[a-f0-9]{64}$/.test(row.token_hash)));
      for (const credential of [copied, independent, unaffected, fresh, password, secret])
        assert(!JSON.stringify(rows).includes(credential), "Control store retained credential");
      t.diagnostic(
        JSON.stringify({
          apiProcesses: 3,
          apiRestarts: 1,
          protectedRequests: reads,
          sharedApplicationDatabaseAccess: false,
          providerTransports: false,
          productionAccess: false,
        }),
      );
    }
  },
);
