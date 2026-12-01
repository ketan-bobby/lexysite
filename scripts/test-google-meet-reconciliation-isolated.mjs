import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

// Disposable development-only PostgreSQL over a private Unix socket.
// No inherited integration credentials or shared development/production DB.
if (process.env.NODE_ENV === "production") throw new Error("Development fixture only");
const dir = await mkdtemp(join(tmpdir(), "lexy-meet-freshness-"));
const data = join(dir, "data");
const env = { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "test" };
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", env, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed (${result.status})`);
}
let started = false;
try {
  run("initdb", ["-D", data, "-U", "meet_fixture", "-A", "trust", "--no-locale", "-E", "UTF8"]);
  run("pg_ctl", [
    "-D",
    data,
    "-l",
    join(dir, "postgres.log"),
    "-o",
    `-k ${dir} -h '' -p 55479`,
    "-w",
    "start",
  ]);
  started = true;
  run(
    "pnpm",
    [
      "--filter",
      "@workspace/api-server",
      "exec",
      "tsx",
      "--experimental-test-module-mocks",
      "--import",
      "../../scripts/test-egress-guard.mjs",
      "--test",
      "src/lib/google-meet-reconciliation.integration.test.ts",
    ],
    {
      env: {
        ...env,
        DATABASE_URL: `postgresql://meet_fixture@localhost/postgres?host=${encodeURIComponent(dir)}&port=55479`,
        GOOGLE_MEET_FIXTURE_DIRECTORY: data,
      },
    },
  );
} finally {
  if (started) run("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"]);
  await rm(dir, { recursive: true, force: true });
}
