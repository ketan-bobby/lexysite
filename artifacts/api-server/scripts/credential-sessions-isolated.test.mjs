/**
 * Opt-in, socket-only disposable PostgreSQL. Never connects to application data.
 * Child environment is allowlisted: no real database or provider credentials.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFile, fork } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const exec = promisify(execFile);
const loader = createRequire(import.meta.url).resolve("tsx");
const guard = fileURLToPath(new URL("../../../scripts/test-egress-guard.mjs", import.meta.url));
const worker = fileURLToPath(new URL("./credential-sessions-isolated.worker.ts", import.meta.url));

test(
  "password changes fence cookies and bearers in an isolated durable control store",
  {
    timeout: 90_000,
  },
  async () => {
    const root = await mkdtemp("/tmp/lexy-credential-sessions-");
    const directory = `${root}/data`;
    const socket = `${root}/socket`;
    const env = { PATH: process.env.PATH, HOME: root, LANG: "C", TZ: "UTC" };
    let started = false;
    const ctl = (args) =>
      exec("pg_ctl", ["-D", directory, "-w", "-t", "15", ...args], {
        env,
        timeout: 25_000,
      });
    const start = async () => {
      started = true; // Even a timed-out startup may have launched PostgreSQL.
      await ctl([
        "-l",
        `${root}/postgres.log`,
        "-o",
        `-k ${socket} -c listen_addresses='' -c shared_buffers=16MB -c max_connections=10`,
        "start",
      ]);
    };
    async function run(state) {
      const child = fork(worker, [], {
        execArgv: ["--import", guard, "--import", loader, "--experimental-test-module-mocks"],
        env: {
          ...env,
          NODE_ENV: "test",
          SESSION_SECRET: "isolated-credential-session-secret-0123456789",
        },
        silent: true,
      });
      let stderr = "";
      child.stdout.resume();
      child.stderr.on("data", (chunk) => {
        stderr = (stderr + chunk).slice(-4000);
      });
      let result;
      child.on("message", (message) => {
        result = message;
      });
      try {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            child.kill("SIGKILL");
            reject(Error("Isolated credential worker timed out"));
          }, 30_000);
          child.once("error", (error) => {
            clearTimeout(timer);
            reject(error);
          });
          child.once("exit", (code) => {
            clearTimeout(timer);
            if (code !== 0) reject(Error(`Isolated credential worker failed: ${stderr}`));
            else resolve();
          });
          child.send({ directory, socket, state });
        });
        assert(result, "Worker must finish its assertions");
        assert(!stderr.includes("[test-egress-guard]"), "Worker attempted external traffic");
        return result;
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      }
    }
    try {
      await mkdir(socket);
      await exec(
        "initdb",
        [
          "-D",
          directory,
          "-U",
          "credential_fixture",
          "-A",
          "trust",
          "--no-locale",
          "--encoding=UTF8",
        ],
        { env, timeout: 20_000 },
      );
      await start();
      const state = await run();
      await ctl(["stop", "-m", "fast"]);
      started = false;
      await start();
      await run(state);
    } finally {
      // Never remove an owned cluster directory before confirmed shutdown.
      if (started) await ctl(["stop", "-m", "immediate"]);
      await rm(root, { recursive: true, force: true });
    }
  },
);
