import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const schedulingReleaseCommand = [
  "--filter",
  "@workspace/api-server",
  "run",
  "test:candidate-time-postgres",
];

/**
 * This launcher never discovers/derives a fingerprint from DATABASE_URL.
 * The suite independently compares the supplied development identity before DDL.
 */
export function runSchedulingRelease({
  env = process.env,
  spawn = spawnSync,
  report = console.log,
} = {}) {
  const missing = [];
  if (!env.DATABASE_URL?.trim()) missing.push("DATABASE_URL");
  if (!/^[a-f0-9]{32}$/.test(env.TEST_DEVELOPMENT_DATABASE_FINGERPRINT ?? "")) {
    missing.push("independently verified TEST_DEVELOPMENT_DATABASE_FINGERPRINT");
  }
  if (missing.length || env.NODE_ENV === "production") {
    report(
      `Scheduling PostgreSQL release check: NOT RUN. ${
        env.NODE_ENV === "production"
          ? "Production execution is forbidden."
          : `Required: ${missing.join(", ")}.`
      } No database test was started; this is not a pass.`,
    );
    return 2;
  }
  report(
    "Scheduling PostgreSQL release check: running the full private-schema suite with HTTP egress blocked.",
  );
  const result = spawn("pnpm", schedulingReleaseCommand, {
    cwd: fileURLToPath(new URL("../", import.meta.url)),
    stdio: "inherit",
    env: { ...env, NODE_ENV: "test", TIME_CHANGE_BROWSER_FIXTURE: "0" },
  });
  if (result.error || result.signal || result.status !== 0) {
    // Never print spawn errors or environment values: they may contain credentials.
    report(
      "Scheduling PostgreSQL release check: FAILED. See suite output; no release pass was recorded.",
    );
    return 1;
  }
  report(
    "Scheduling PostgreSQL release check: PASSED (local fixtures only; not live calendar/email acceptance).",
  );
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = runSchedulingRelease();
}
