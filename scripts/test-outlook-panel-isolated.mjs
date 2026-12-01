import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

// No inherited integration credentials or shared application database.
const dir = await mkdtemp(join(tmpdir(), "lexy-outlook-panel-"));
const data = join(dir, "data");
const env = { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "test" };
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", env, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed (${result.status})`);
}
let started = false;
try {
  run("initdb", ["-D", data, "-U", "panel_fixture", "-A", "trust", "--no-locale", "-E", "UTF8"]);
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
      "src/lib/panel-calendar-slots.test.ts",
      "src/lib/calendar-working-hours.test.ts",
      "src/lib/outlook-calendar-transport.test.ts",
      "src/routes/panel-calendar.integration.test.ts",
    ],
    {
      env: {
        ...env,
        DATABASE_URL: `postgresql://panel_fixture@localhost/postgres?host=${encodeURIComponent(dir)}&port=55479`,
        OUTLOOK_PANEL_FIXTURE_DIRECTORY: data,
      },
    },
  );
} finally {
  if (started) run("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"]);
  await rm(dir, { recursive: true, force: true });
}
