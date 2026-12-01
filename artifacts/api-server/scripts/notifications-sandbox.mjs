/**
 * Runs real notification HTTP handlers against a disposable socket-only database.
 * Never inherits application credentials or contacts email/provider services.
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
const root = await mkdtemp(join(tmpdir(), "notifications-test-"));
const data = join(root, "data");
const socket = join(root, "socket");
const env = { PATH: process.env.PATH, HOME: root, NODE_ENV: "test", TZ: "UTC" };
const run = (command, args) => exec(command, args, { cwd, env, timeout: 30_000 });
try {
  await mkdir(socket, { mode: 0o700 });
  await run("initdb", [
    "-D",
    data,
    "-U",
    "notifications_fixture",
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
  const connection = new URL("postgresql://notifications_fixture@localhost/postgres");
  connection.searchParams.set("host", socket);
  const result = await exec(
    process.execPath,
    [
      "--import",
      "../../scripts/test-egress-guard.mjs",
      "--import",
      "tsx",
      "--test",
      "src/routes/notifications.test.ts",
    ],
    {
      cwd,
      timeout: 90_000,
      maxBuffer: 4_000_000,
      env: {
        ...env,
        DATABASE_URL: connection.toString(),
        NOTIFICATIONS_FIXTURE_DATA_DIRECTORY: data,
        SESSION_SECRET: randomBytes(48).toString("hex"),
      },
    },
  );
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
} catch (error) {
  process.stdout.write(error.stdout ?? "");
  process.stderr.write(error.stderr ?? "");
  process.stderr.write("The isolated notification checks did not pass.\n");
  process.exitCode = 1;
} finally {
  await run("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"]).catch(() => {});
  await rm(root, { recursive: true, force: true });
}
