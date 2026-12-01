/**
 * Reproducible native-adapter acceptance with a disposable socket-only database.
 * No app credentials are inherited; the provider response is controlled, not live.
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
const root = await mkdtemp(join(tmpdir(), "identity-pilot-"));
const data = join(root, "data");
const socket = join(root, "socket");
const env = { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "test", TZ: "UTC" };
const run = (command, args) => exec(command, args, { cwd, env, timeout: 30_000 });
try {
  await mkdir(socket, { mode: 0o700 });
  await run("initdb", [
    "-D",
    data,
    "-U",
    "identity_fixture",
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
  const connection = new URL("postgresql://identity_fixture@localhost/postgres");
  connection.searchParams.set("host", socket);
  const childEnv = {
    ...env,
    DATABASE_URL: connection.toString(),
    IDENTITY_FIXTURE_DATA_DIRECTORY: data,
    SESSION_SECRET: randomBytes(48).toString("hex"),
    OPENAI_API_KEY: "inert-identity-fixture-not-a-credential",
    APP_BASE_URL: "https://identity-pilot.example.invalid",
  };
  const setup = await exec(
    process.execPath,
    ["--import", "tsx", "scripts/identity-pilot-schema.ts"],
    { cwd, env: childEnv, timeout: 30_000, maxBuffer: 4_000_000 },
  );
  process.stdout.write(setup.stdout);
  const result = await exec(
    process.execPath,
    [
      "--experimental-test-module-mocks",
      "--import",
      "../../scripts/test-egress-guard.mjs",
      "--import",
      "tsx",
      "--test",
      "--test-force-exit",
      "src/routes/recruiting-workflow-journey.integration.test.ts",
      "src/lib/workflow-runtime-evidence.test.ts",
    ],
    { cwd, env: childEnv, timeout: 180_000, maxBuffer: 8_000_000 },
  );
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
} catch (error) {
  // Never print spawn arguments or environment variables.
  process.stdout.write(error.stdout ?? "");
  process.stderr.write(error.stderr ?? "");
  process.stderr.write("The isolated identity pilot acceptance did not pass.\n");
  process.exitCode = 1;
} finally {
  await run("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"]).catch(() => {});
  await rm(root, { recursive: true, force: true });
}
