import assert from "node:assert/strict";
import { mock } from "node:test";
import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";
import bcrypt from "bcryptjs";
import { drizzle } from "drizzle-orm/node-postgres";
import { usersTable } from "../../../lib/db/src/schema/users";
import { sessionRevocationsTable } from "../../../lib/db/src/schema/session-revocations";
import { issueToken, verifyToken } from "../src/lib/auth-token";
import type { Request, Response } from "express";

type State = { stale: string[]; current: string; unaffected: string; loggedOut: string };
process.once("message", async (input: { directory: string; socket: string; state?: State }) => {
  const pool = new pg.Pool({
    host: input.socket,
    user: "credential_fixture",
    database: "postgres",
    max: 2,
  });
  try {
    assert.equal((await pool.query("SHOW data_directory")).rows[0].data_directory, input.directory);
    assert.equal((await pool.query("SHOW listen_addresses")).rows[0].listen_addresses, "");
    // Use real schema, SQL migrations, durable query and middleware, but never
    // import the configured application database or its bootstrap/integrations.
    mock.module("@workspace/db", {
      namedExports: {
        controlDb: drizzle(pool),
        usersTable,
        sessionRevocationsTable,
      },
    });
    const { sessionIsRevoked, revokeSession } = await import("../src/lib/session-revocations");
    const { createSessionRevocationGuard } = await import("../src/middlewares/sessionRevocation");
    const guard = createSessionRevocationGuard();
    async function check(token: string, expected: number) {
      for (const bearer of [false, true]) {
        let status = 200,
          advanced = false;
        const req = {
          path: "/auth/me",
          method: "GET",
          headers: bearer ? { authorization: `Bearer ${token}` } : {},
          cookies: bearer ? {} : { session_token: token },
        } as Request;
        const res = {
          status(n: number) {
            status = n;
            return this;
          },
          json(body: unknown) {
            assert(!JSON.stringify(body).includes(token));
            return this;
          },
        } as unknown as Response;
        await guard(req, res, () => {
          advanced = true;
        });
        assert.equal(status, expected);
        assert.equal(advanced, expected === 200);
      }
    }
    if (input.state) {
      for (const token of input.state.stale) await check(token, 401);
      await check(input.state.loggedOut, 401);
      await check(input.state.current, 200);
      await check(input.state.unaffected, 200);
      process.send!({ verifiedAfterRestart: true });
      return;
    }
    await pool.query(
      "CREATE TABLE public.users (id text PRIMARY KEY, password_hash text NOT NULL, name text)",
    );
    for (const name of [
      "0113_session_revocations.sql",
      "0114_credential_session_versions.sql",
      "0115_explicit_all_session_revocation.sql",
    ]) {
      await pool.query(
        await readFile(new URL(`../../../lib/db/drizzle/${name}`, import.meta.url), "utf8"),
      );
    }
    const password = "Synthetic-fixture-password-1!";
    const nextPassword = "Synthetic-fixture-password-2!";
    const initialHash = await bcrypt.hash(password, 4);
    const nextHash = await bcrypt.hash(nextPassword, 4);
    await pool.query(
      "INSERT INTO users(id,password_hash) VALUES ('changed',$1),('unaffected',$1)",
      [initialHash],
    );
    const snapshot = async () =>
      (await pool.query("SELECT password_hash, credential_version FROM users WHERE id='changed'"))
        .rows[0];
    const mint = (version: string, userId = "changed") =>
      issueToken({
        userId,
        role: "candidate",
        tenantId: null,
        credentialVersion: version,
      });
    const signIn = async (providedPassword: string) => {
      const user = await snapshot();
      assert(await bcrypt.compare(providedPassword, user.password_hash));
      // Same snapshot as password verification: never fetch a newer epoch here.
      return mint(user.credential_version);
    };
    const fixedNow = Math.floor(Date.now() / 1000) * 1000;
    const realNow = Date.now;
    let state: State;
    try {
      Date.now = () => fixedNow;
      const old = await signIn(password);
      const independent = await signIn(password);
      const unaffected = mint("0", "unaffected");
      const legacyPayload = verifyToken(independent);
      assert(legacyPayload.ok);
      const { cv: _version, ...preRolloutPayload } = legacyPayload.payload;
      const encoded = Buffer.from(JSON.stringify(preRolloutPayload)).toString("base64url");
      const signature = createHmac("sha256", process.env.SESSION_SECRET!)
        .update(`v2.${encoded}`)
        .digest("base64url");
      const preRollout = `v2.${encoded}.${signature}`;
      await check(old, 200);
      await check(independent, 200);
      await check(preRollout, 200);
      await revokeSession(`Bearer ${old}`);
      await revokeSession(old); // Idempotent and transport-independent.
      await check(old, 401);
      await check(independent, 200);
      const pendingLogin = await snapshot(); // Verified before reset, issued after.
      assert(await bcrypt.compare(password, pendingLogin.password_hash));
      await pool.query("UPDATE users SET password_hash=$1 WHERE id='changed'", [nextHash]);
      const rotated = await snapshot();
      assert.notEqual(rotated.credential_version, pendingLogin.credential_version);
      const raced = mint(pendingLogin.credential_version);
      const fresh = await signIn(nextPassword);
      assert(!(await bcrypt.compare(password, rotated.password_hash)));
      for (const token of [old, independent, raced, preRollout]) await check(token, 401);
      await check(fresh, 200);
      await check(unaffected, 200);
      const before = verifyToken(independent),
        after = verifyToken(fresh);
      assert(before.ok && after.ok);
      assert.equal(
        before.payload.iat,
        after.payload.iat,
        "Same-second reset must not rely on timestamps",
      );
      // Arbitrary epoch rollback and unchanged hash cannot alter authority.
      await pool.query(
        "UPDATE users SET credential_version='0',password_hash=$1 WHERE id='changed'",
        [nextHash],
      );
      assert.equal((await snapshot()).credential_version, rotated.credential_version);
      await pool.query("UPDATE users SET name='Synthetic profile edit' WHERE id='changed'");
      assert.equal((await snapshot()).credential_version, rotated.credential_version);
      await check(fresh, 200);
      // An aborted credential change must leave sessions usable.
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("UPDATE users SET password_hash=$1 WHERE id='changed'", [initialHash]);
        await client.query("ROLLBACK");
      } finally {
        client.release();
      }
      await check(fresh, 200);
      // Restoring an old password hash must never restore an old session epoch.
      await pool.query("UPDATE users SET password_hash=$1 WHERE id='changed'", [initialHash]);
      assert.notEqual((await snapshot()).credential_version, rotated.credential_version);
      await check(fresh, 401);
      await check(independent, 401);
      const current = await signIn(password);
      const loggedOut = await signIn(password);
      await revokeSession(loggedOut);
      await check(loggedOut, 401);
      await check(current, 200);
      await check(unaffected, 200);
      state = {
        stale: [old, independent, raced, fresh, preRollout],
        current,
        unaffected,
        loggedOut,
      };
      assert.equal(await sessionIsRevoked(current), false);
    } finally {
      Date.now = realNow;
    }
    // No session values are printed; IPC retains restart controls in memory only.
    process.send!(state);
  } finally {
    await pool.end();
    process.disconnect();
  }
});
