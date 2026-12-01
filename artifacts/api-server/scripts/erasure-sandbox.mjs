/**
 * Erasure acceptance must never inherit application credentials or data.
 * A fresh socket-only cluster is destroyed, including on assertion failure.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";

const exec = promisify(execFile);
const cwd = fileURLToPath(new URL("../", import.meta.url));
const root = await mkdtemp(join(tmpdir(), "erasure-sandbox-"));
const data = join(root, "data");
const socket = join(root, "socket");
const env = { PATH: process.env.PATH, HOME: root, NODE_ENV: "test", TZ: "UTC" };
const run = (command, args, extra = {}) =>
  exec(command, args, { cwd, env, timeout: 30_000, maxBuffer: 4_000_000, ...extra });
try {
  await mkdir(socket, { mode: 0o700 });
  await run("initdb", [
    "-D",
    data,
    "-U",
    "erasure_fixture",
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
  const connection = new URL("postgresql://erasure_fixture@localhost/postgres");
  connection.searchParams.set("host", socket);
  const childEnv = {
    ...env,
    DATABASE_URL: connection.toString(),
    ERASURE_FIXTURE_DATA_DIRECTORY: data,
    SESSION_SECRET: randomBytes(48).toString("hex"),
    OPENAI_API_KEY: "inert-erasure-fixture-not-a-credential",
  };
  for (const args of [
    ["--import", "tsx", "scripts/erasure-sandbox-schema.ts"],
    [
      "--experimental-test-module-mocks",
      "--import",
      "../../scripts/test-egress-guard.mjs",
      "--import",
      "tsx",
      "--test",
      "--test-force-exit",
      "src/routes/candidate-erasure.test.ts",
    ],
  ]) {
    const result = await run(process.execPath, args, { env: childEnv, timeout: 120_000 });
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
  }
} catch (error) {
  process.stdout.write(error.stdout ?? "");
  process.stderr.write(error.stderr ?? "");
  process.stderr.write("Isolated erasure acceptance failed.\n");
  process.exitCode = 1;
} finally {
  await run("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"]).catch(() => {});
  await rm(root, { recursive: true, force: true });
}
