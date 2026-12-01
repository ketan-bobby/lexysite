/** Real auth router + common guard; no application bootstrap or provider modules. */
import assert from "node:assert/strict";
import { mock } from "node:test";
import { createServer } from "node:http";
import express from "express";
import cookieParser from "cookie-parser";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "../../../lib/db/src/schema";

process.once(
  "message",
  async (input: {
    directory: string;
    socket: string;
    systemIdentifier: string;
    runId: string;
    secret: string;
  }) => {
    const pool = new pg.Pool({
      host: input.socket,
      user: "logout_fixture",
      database: "postgres",
      max: 2,
      connectionTimeoutMillis: 2000,
    });
    try {
      assert.equal(
        (await pool.query("SHOW data_directory")).rows[0].data_directory,
        input.directory,
      );
      assert.equal((await pool.query("SHOW listen_addresses")).rows[0].listen_addresses, "");
      assert.equal(
        (await pool.query("SELECT system_identifier::text FROM pg_control_system()")).rows[0]
          .system_identifier,
        input.systemIdentifier,
      );
      assert.equal(
        (await pool.query("SELECT run_id FROM fixture_owner")).rows[0].run_id,
        input.runId,
      );
      process.env.SESSION_SECRET = input.secret;
      // Only the database binding is substituted. Queries, transactions, token
      // issuance, cookie handling, logout handler and guard are production code.
      const database = drizzle(pool);
      mock.module("@workspace/db", {
        namedExports: { ...schema, db: database, dbAdmin: database, controlDb: database },
      });
      const { default: auth } = await import("../src/routes/auth");
      const { sessionRevocationGuard } = await import("../src/middlewares/sessionRevocation");
      const app = express();
      app.use(cookieParser(), express.json());
      app.use("/api", sessionRevocationGuard, auth);
      // Never serialize SQL parameters, passwords, cookies or signed credentials.
      app.use(
        (
          _error: unknown,
          _req: express.Request,
          res: express.Response,
          _next: express.NextFunction,
        ) => {
          res.status(500).json({ error: "Isolated auth request failed" });
        },
      );
      const server = createServer(app);
      let closing = false;
      const close = () => {
        if (closing) return;
        closing = true;
        server.close(() => {
          void pool.end().then(() => {
            if (process.connected) process.disconnect?.();
          });
        });
        server.closeIdleConnections();
      };
      process.once("SIGTERM", close);
      process.once("SIGINT", close);
      process.once("disconnect", close);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        assert(address && typeof address !== "string");
        process.send!({ kind: "ready", port: address.port, pid: process.pid });
      });
    } catch {
      // Startup diagnostics are deliberately credential-free.
      process.stderr.write("Isolated logout worker initialization failed\n");
      await pool.end();
      process.exitCode = 1;
      if (process.connected) process.disconnect?.();
    }
  },
);
