/**
 * Compliance HTTP acceptance against a new socket-only PostgreSQL cluster.
 * No configured database or integration credentials are inherited.
 */
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const exec = promisify(execFile);
const cwd = fileURLToPath(new URL("../", import.meta.url));
const root = await mkdtemp(join(tmpdir(), "compliance-analytics-"));
const data = join(root, "data");
const socket = join(root, "socket");
const env = { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "test", TZ: "UTC" };
const run = (command, args) => exec(command, args, { cwd, env, timeout: 30_000 });
let started = false;
try {
  await mkdir(socket, { mode: 0o700 });
  await run("initdb", [
    "-D",
    data,
    "-U",
    "compliance_fixture",
    "--auth=trust",
    "--no-locale",
    "--encoding=UTF8",
  ]);
  await run("pg_ctl", [
    "-D",
    data,
    "-l",
    join(root, "postgres.log"),
    "-o",
    `-k ${socket} -c listen_addresses=''`,
    "-w",
    "start",
  ]);
  started = true;
  const connection = new URL("postgresql://compliance_fixture@localhost/postgres");
  connection.searchParams.set("host", socket);
  const childEnv = {
    ...env,
    DATABASE_URL: connection.toString(),
    COMPLIANCE_FIXTURE_DATA_DIRECTORY: data,
    SESSION_SECRET: randomBytes(48).toString("hex"),
    OPENAI_API_KEY: "inert-compliance-fixture-not-a-credential",
  };
  for (const args of [
    ["scripts/compliance-analytics-schema.ts"],
    ["--test", "--test-concurrency=1", "src/routes/compliance-analytics-authorization.test.ts"],
  ]) {
    const result = await exec(
      process.execPath,
      ["--import", "../../scripts/test-egress-guard.mjs", "--import", "tsx", ...args],
      { cwd, env: childEnv, timeout: 120_000, maxBuffer: 4_000_000 },
    );
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
  }
} catch (error) {
  // Never print connection strings, spawn arguments or inherited configuration.
  process.stdout.write(error.stdout ?? "");
  process.stderr.write(error.stderr ?? "");
  process.stderr.write("Isolated compliance analytics acceptance failed.\n");
  process.exitCode = 1;
} finally {
  let stopped = !started;
  if (started) {
    try {
      await run("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"]);
      stopped = true;
    } catch {
      process.stderr.write(
        "Could not stop the isolated compliance fixture; retained its directory.\n",
      );
      process.exitCode = 1;
    }
  }
  if (stopped) await rm(root, { recursive: true, force: true });
}
