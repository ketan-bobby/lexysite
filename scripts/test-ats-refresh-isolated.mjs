import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

// No inherited credentials, shared database, TCP listener or real ATS traffic.
const dir = await mkdtemp(join(tmpdir(), "lexy-ats-refresh-"));
const data = join(dir, "data");
const env = {
  PATH: process.env.PATH,
  HOME: dir,
  NODE_ENV: "test",
  TZ: "UTC",
  OPENAI_API_KEY: "inert-ats-fixture-not-a-credential",
};
function run(command, args, extra = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", env, timeout: 120_000, ...extra });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed (${result.status})`);
}
let started = false;
try {
  run("initdb", ["-D", data, "-U", "ats_fixture", "-A", "trust", "--no-locale", "-E", "UTF8"]);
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
      "--test-force-exit",
      "src/lib/ats-refresh-scheduler.integration.test.ts",
    ],
    {
      env: {
        ...env,
        DATABASE_URL: `postgresql://ats_fixture@localhost/postgres?host=${encodeURIComponent(dir)}&port=55479`,
        ATS_REFRESH_FIXTURE_DIRECTORY: data,
      },
    },
  );
} finally {
  if (started) run("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"]);
  await rm(dir, { recursive: true, force: true });
}
