import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const audits = ["recent-database-schema", "ats-database-schema", "zoho-handoff-database-schema"];
const outcomes = {
  drift: { status: 1, signal: null, errorCode: null },
  error: { status: 2, signal: null, errorCode: null },
  spawnError: { status: null, signal: null, errorCode: "ENOENT" },
  signal: { status: null, signal: "SIGTERM", errorCode: null },
  timeout: { status: null, signal: "SIGTERM", errorCode: "ETIMEDOUT" },
};

function fixture(t, failure = null) {
  const root = mkdtempSync(path.join(tmpdir(), "lexy-baseline-entry-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ["scripts", "tmp", "node_modules", "artifacts/api-server/src/routes"]) {
    mkdirSync(path.join(root, dir), { recursive: true });
  }
  // Execute unchanged production orchestration/reporting/locking code. Only
  // child outcomes and the files needed to plan (not run) batches are synthetic.
  for (const file of [
    "check-assisted-baseline.mjs",
    "assisted-baseline-runner.mjs",
    "assisted-baseline-progress.mjs",
    "assisted-test-batches.mjs",
    "assisted-test-shards.mjs",
    "validation-exclusivity.mjs",
    "assisted-quality-baseline.json",
  ]) {
    copyFileSync(new URL(file, import.meta.url), path.join(root, "scripts", file));
  }
  symlinkSync(
    path.dirname(path.dirname(require.resolve("typescript"))),
    path.join(root, "node_modules/typescript"),
    "dir",
  );
  mkdirSync(path.join(root, "artifacts/api-server/node_modules/tsx"), { recursive: true });
  writeFileSync(path.join(root, "artifacts/api-server/package.json"), "{}");
  writeFileSync(
    path.join(root, "artifacts/api-server/node_modules/tsx/package.json"),
    JSON.stringify({ name: "tsx", main: "index.mjs" }),
  );
  writeFileSync(path.join(root, "artifacts/api-server/node_modules/tsx/index.mjs"), "");
  writeFileSync(
    path.join(
      root,
      "artifacts/api-server/src/routes/recruiting-workflow-journey.integration.test.ts",
    ),
    'test("disposable planning fixture", () => {});\n',
  );
  const preload = path.join(root, "inject.mjs");
  writeFileSync(
    preload,
    `
import assert from "node:assert/strict";
import cp from "node:child_process";
import net from "node:net";
import http from "node:http";
import https from "node:https";
import { appendFileSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
const root = ${JSON.stringify(root)};
const failure = ${JSON.stringify(failure)};
const originalSpawnSync = cp.spawnSync;
const deny = () => { throw new Error("Unexpected real child process in baseline fixture"); };
for (const method of ["spawn", "exec", "execSync", "execFile", "execFileSync", "fork"])
  cp[method] = deny;
globalThis.fetch = deny;
net.Socket.prototype.connect = deny;
for (const client of [http, https]) {
  client.request = deny;
  client.get = deny;
}
cp.spawnSync = (executable, args, options) => {
  // The sole real child is the existing kernel-lock launcher. Do not bypass
  // its private child flag or the workspace-specific exclusive lock.
  if (executable === "flock") {
    assert.deepEqual(args.slice(0, 4), [
      "--exclusive", "--nonblock", "--conflict-exit-code", "75"
    ]);
    assert.equal(args[5], process.execPath);
    assert.ok(args.includes(path.join(root, "scripts/check-assisted-baseline.mjs")));
    return originalSpawnSync(executable, args, options);
  }
  const logs = readdirSync(path.join(root, "tmp"))
    .filter(name => name.startsWith("lexy-assisted-baseline-"));
  assert.equal(logs.length, 1);
  const progress = JSON.parse(readFileSync(
    path.join(root, "tmp", logs[0], "summary.json"), "utf8"
  ));
  const name = progress.activeStep;
  assert.equal(typeof name, "string");
  assert.equal(options.timeout, 240000);
  const outcome = failure?.audit === name ? failure.outcome
    : { status: 0, signal: null, errorCode: null };
  appendFileSync(path.join(root, "calls.jsonl"),
    JSON.stringify({ name, executable, args, progress, outcome }) + "\\n");
  if (name === "lint") {
    const outputIndex = args.indexOf("--output-file");
    assert.ok(outputIndex >= 0);
    writeFileSync(args[outputIndex + 1], "[]");
  }
  return {
    status: outcome.status,
    signal: outcome.signal,
    error: outcome.errorCode
      ? Object.assign(new Error("injected " + outcome.errorCode), { code: outcome.errorCode })
      : undefined,
    // Success-looking test output must never override a failed process outcome.
    stdout: name === "format" ? "" : "# tests 1\\n# pass 1\\n# fail 0\\n",
    stderr: failure?.audit === name ? "injected schema audit failure\\n" : "",
  };
};
syncBuiltinESMExports();
`,
  );
  const result = spawnSync(
    process.execPath,
    ["--import", preload, path.join(root, "scripts/check-assisted-baseline.mjs")],
    {
      cwd: root,
      // No application credentials, production flags, inherited loaders or
      // workspace settings reach the disposable gate or its lock child.
      env: { PATH: process.env.PATH, TMPDIR: path.join(root, "tmp") },
      encoding: "utf8",
      timeout: 15_000,
      maxBuffer: 1024 * 1024,
    },
  );
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.signal, null, result.stderr);
  const calls = readFileSync(path.join(root, "calls.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const reportPath = result.stdout.match(/Progress report: (.+)\n/)?.[1];
  assert.ok(reportPath, result.stderr);
  const report = JSON.parse(readFileSync(reportPath, "utf8"));
  return { root, result, calls, report, logs: path.dirname(reportPath) };
}

function assertAuditCommands(f) {
  for (const audit of audits) {
    const calls = f.calls.filter((call) => call.name === audit);
    assert.equal(calls.length, 1, `${audit} must execute exactly once`);
    assert.equal(calls[0].executable, process.execPath);
    assert.deepEqual(calls[0].args, [
      "--import",
      path.join(f.root, "scripts/test-egress-guard.mjs"),
      audit === "zoho-handoff-database-schema"
        ? "scripts/check-zoho-handoff-schema.mjs"
        : "scripts/check-recent-db-schema.mjs",
      ...(audit === "ats-database-schema" ? ["--ats"] : []),
    ]);
    assert.ok(
      f.calls.indexOf(calls[0]) <
        f.calls.findIndex((call) => call.name.startsWith("assisted-api-")),
    );
  }
}

test("the real baseline entry point completes successfully when every injected check passes", (t) => {
  const source = readFileSync(new URL("./check-assisted-baseline.mjs", import.meta.url), "utf8");
  assert.equal(
    source.split('"scripts/check-assisted-baseline.test.mjs"').length - 1,
    1,
    "the release gate must retain this entry-point regression suite",
  );
  const f = fixture(t);
  assertAuditCommands(f);
  const qor = f.calls.filter((call) => call.name === "qor-browser");
  assert.equal(qor.length, 1, "QOR browser regression is a required baseline step");
  assert.equal(qor[0].executable, "pnpm");
  assert.deepEqual(qor[0].args, ["run", "test:qor-browser"]);
  const readPackage = (file) =>
    JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8")).scripts;
  assert.equal(
    readPackage("../package.json")["test:qor-browser"],
    "pnpm --filter @workspace/lexy run test:qor-browser",
  );
  assert.equal(
    readPackage("../artifacts/lexy/package.json")["test:qor-browser"],
    "node --import ../../scripts/test-egress-guard.mjs scripts/check-qor-browser.mjs",
  );
  assert.equal(f.result.status, 0, f.result.stderr);
  assert.equal(f.report.complete, true);
  assert.equal(f.report.status, "passed");
  assert.equal(f.report.failedChecks, 0);
  assert.ok(f.report.completedChecks > 20, "must reach the full orchestration, not just audits");
  assert.equal(f.report.passedChecks, f.report.completedChecks);
  assert.ok(f.report.results.every((row) => row.passed === true));
  assert.ok(f.calls.every((call) => call.progress.status === "incomplete"));
  assert.equal(f.report.results.at(-1).name, "format-no-new-files");
});

test("compliance acceptance uses its required sandbox while isolated career privacy stays batched", (t) => {
  const f = fixture(t);
  assert.equal(f.result.status, 0, f.result.stderr);
  const sandbox = f.calls.filter((call) => call.name === "compliance-analytics-sandbox");
  assert.equal(sandbox.length, 1);
  assert.equal(sandbox[0].executable, "pnpm");
  assert.deepEqual(sandbox[0].args, [
    "--filter",
    "@workspace/api-server",
    "run",
    "test:compliance-analytics",
  ]);
  const batches = f.calls.filter((call) => call.name.startsWith("assisted-api-"));
  assert.ok(batches.length > 0);
  assert.ok(
    batches.every(
      (call) => !call.args.includes("src/routes/compliance-analytics-authorization.test.ts"),
    ),
  );
  assert.ok(batches.every((call) => !call.args.includes("src/lib/role-alert-safety.test.ts")));
  const roleAlerts = f.calls.filter((call) => call.name === "role-alert-sandbox");
  assert.equal(roleAlerts.length, 1);
  assert.equal(roleAlerts[0].executable, "pnpm");
  assert.deepEqual(roleAlerts[0].args, [
    "--filter",
    "@workspace/api-server",
    "run",
    "test:role-alerts",
  ]);
  assert.equal(
    batches.filter((call) => call.args.includes("src/routes/job-career-privacy-isolated.test.ts"))
      .length,
    1,
  );
  assert.ok(f.calls.indexOf(sandbox[0]) < f.calls.indexOf(batches[0]));
  assert.equal(
    f.report.results.find((row) => row.name === "compliance-analytics-sandbox").passed,
    true,
  );
});

test("a failed QOR browser check fails the baseline despite later passing checks", (t) => {
  const f = fixture(t, { audit: "qor-browser", outcome: outcomes.error });
  assert.equal(f.result.status, 1);
  assert.equal(f.report.status, "failed");
  assert.equal(f.report.failedChecks, 1);
  assert.deepEqual(
    f.report.results.filter((row) => !row.passed).map((row) => row.name),
    ["qor-browser"],
  );
  assert.ok(
    f.calls.findIndex((call) => call.name === "api-build-and-guards") >
      f.calls.findIndex((call) => call.name === "qor-browser"),
    "later checks still run without erasing the QOR failure",
  );
});

test("a failed compliance sandbox keeps the baseline failed despite later passing batches", (t) => {
  const f = fixture(t, { audit: "compliance-analytics-sandbox", outcome: outcomes.error });
  assert.equal(f.result.status, 1, f.result.stderr);
  assert.equal(f.report.complete, true);
  assert.equal(f.report.status, "failed");
  assert.equal(f.report.failedChecks, 1);
  assert.equal(
    f.report.results.find((row) => row.name === "compliance-analytics-sandbox").passed,
    false,
  );
  assert.match(f.result.stdout, /PASS format-no-new-files/);
});

for (const audit of audits) {
  for (const [kind, outcome] of Object.entries(outcomes)) {
    test(`the baseline entry point retains ${audit} ${kind} despite all later checks passing`, (t) => {
      const f = fixture(t, { audit, outcome });
      assertAuditCommands(f);
      assert.equal(f.result.status, 1, f.result.stderr);
      assert.match(f.result.stdout, new RegExp(`FAIL ${audit}\\b`));
      assert.match(f.result.stdout, /PASS format-no-new-files/);
      assert.match(f.result.stderr, /injected schema audit failure/);
      assert.match(
        readFileSync(path.join(f.logs, `${audit}.log`), "utf8"),
        /injected schema audit failure/,
      );
      assert.equal(f.report.complete, true);
      assert.equal(f.report.status, "failed");
      assert.equal(f.report.activeStep, null);
      assert.equal(f.report.failedChecks, 1);
      assert.equal(f.report.passedChecks, f.report.completedChecks - 1);
      const failed = f.report.results.filter((row) => row.passed !== true);
      assert.equal(failed.length, 1);
      assert.equal(failed[0].name, audit);
      assert.equal(failed[0].passed, false);
      assert.equal(failed[0].exitCode, outcome.status);
      assert.equal(failed[0].signal, outcome.signal);
      assert.equal(failed[0].errorCode, outcome.errorCode);
      assert.ok(failed[0].durationMs >= 0);
      if (outcome.errorCode) assert.ok(failed[0].detail.includes(outcome.errorCode));
      const laterCalls = f.calls.slice(f.calls.findIndex((call) => call.name === audit) + 1);
      assert.ok(laterCalls.length > 0);
      for (const call of laterCalls) {
        assert.equal(call.outcome.status, 0, `${call.name} must be a later passing control`);
        assert.equal(call.progress.status, "incomplete");
        assert.equal(call.progress.failedChecks, 1);
        assert.deepEqual(
          call.progress.results.find((row) => row.name === audit),
          failed[0],
        );
      }
      assert.equal(f.report.results.at(-1).name, "format-no-new-files");
      assert.equal(f.report.results.at(-1).passed, true);
    });
  }
}
