import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

// This runner never inherits credentials, connection strings or app bootstrap.
const dir = await mkdtemp(join(tmpdir(), "lexy-zoom-native-"));
const data = join(dir, "data");
const env = { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "test" };
function run(command, args, extra = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", env: { ...env, ...extra } });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed (${result.status})`);
}
let started = false;
try {
  run("initdb", ["-D", data, "-U", "zoom_fixture", "-A", "trust", "--no-locale", "-E", "UTF8"]);
  run("pg_ctl", [
    "-D",
    data,
    "-l",
    join(dir, "postgres.log"),
    "-o",
    `-k ${dir} -h '' -p 55481`,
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
      "--test-concurrency=1",
      "src/lib/zoom-provider.test.ts",
      "src/lib/staff-zoom-link.test.ts",
      "src/lib/zoom-link-alerts.test.ts",
      "src/lib/candidate-zoom-meeting.test.ts",
      "src/routes/zoom-native.integration.test.ts",
    ],
    {
      DATABASE_URL: `postgresql://zoom_fixture@localhost/postgres?host=${encodeURIComponent(dir)}&port=55481`,
      ZOOM_NATIVE_FIXTURE_DIRECTORY: data,
      SESSION_SECRET: "synthetic-zoom-fixture-not-a-real-secret",
      ZOOM_OAUTH_CLIENT_ID: "synthetic-client",
      ZOOM_OAUTH_CLIENT_SECRET: "synthetic-client-secret",
      ZOOM_OAUTH_REDIRECT_URI: "https://api.example.test/api/zoom-account/callback",
      ZOOM_OAUTH_SETTINGS_URL: "https://app.example.test/settings/calendar",
    },
  );
} finally {
  if (started) run("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"]);
  await rm(dir, { recursive: true, force: true });
}
