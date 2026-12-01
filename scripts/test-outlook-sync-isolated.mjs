import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

// No inherited integration credentials, network listener, or shared application database.
const dir = await mkdtemp(join(tmpdir(), "lexy-outlook-sync-"));
const data = join(dir, "data");
const env = { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "test" };
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", env, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed (${result.status})`);
}
let started = false;
try {
  run("initdb", ["-D", data, "-U", "outlook_fixture", "-A", "trust", "--no-locale", "-E", "UTF8"]);
  run("pg_ctl", [
    "-D",
    data,
    "-l",
    join(dir, "postgres.log"),
    "-o",
    `-k ${dir} -h '' -p 55478`,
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
      "src/lib/outlook-calendar-sync-core.test.ts",
      "src/lib/outlook-calendar-sync.integration.test.ts",
    ],
    {
      env: {
        ...env,
        DATABASE_URL: `postgresql://outlook_fixture@localhost/postgres?host=${encodeURIComponent(dir)}&port=55478`,
        OUTLOOK_SYNC_FIXTURE_DIRECTORY: data,
      },
    },
  );
} finally {
  if (started) run("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"]);
  await rm(dir, { recursive: true, force: true });
}
