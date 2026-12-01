import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { runSchedulingRelease, schedulingReleaseCommand } from "./check-scheduling-release.mjs";

const safeShape = {
  DATABASE_URL: "synthetic-not-a-connection",
  TEST_DEVELOPMENT_DATABASE_FINGERPRINT: "a".repeat(32),
};

for (const [label, env] of [
  ["missing configuration", {}],
  ["missing connection", { TEST_DEVELOPMENT_DATABASE_FINGERPRINT: "a".repeat(32) }],
  ["missing fingerprint", { DATABASE_URL: safeShape.DATABASE_URL }],
  ["invalid fingerprint", { ...safeShape, TEST_DEVELOPMENT_DATABASE_FINGERPRINT: "unverified" }],
  ["production mode", { ...safeShape, NODE_ENV: "production" }],
]) {
  test(`${label} is NOT RUN, never passed, and never launches a database process`, () => {
    const messages = [];
    const code = runSchedulingRelease({
      env,
      report: (message) => messages.push(message),
      spawn: () => assert.fail("Must not launch the suite"),
    });
    assert.equal(code, 2);
    assert.match(messages.join("\n"), /NOT RUN/);
    assert.doesNotMatch(messages.join("\n"), /PASSED|synthetic-not-a-connection/);
  });
}

test("the release check invokes the entire guarded suite, with no name filter or interactive fixture", () => {
  let called = false;
  assert.equal(
    runSchedulingRelease({
      env: { ...safeShape, TIME_CHANGE_BROWSER_FIXTURE: "1" },
      report: () => {},
      spawn: (command, args, options) => {
        called = true;
        assert.equal(command, "pnpm");
        assert.deepEqual(args, [
          "--filter",
          "@workspace/api-server",
          "run",
          "test:candidate-time-postgres",
        ]);
        assert.deepEqual(args, schedulingReleaseCommand);
        assert.equal(
          options.env.TEST_DEVELOPMENT_DATABASE_FINGERPRINT,
          safeShape.TEST_DEVELOPMENT_DATABASE_FINGERPRINT,
        );
        assert.equal(options.env.NODE_ENV, "test");
        assert.equal(options.env.TIME_CHANGE_BROWSER_FIXTURE, "0");
        assert.equal(options.stdio, "inherit");
        return { status: 0 };
      },
    }),
    0,
  );
  assert.ok(called);
});

for (const result of [
  { status: 1 },
  { status: 2 },
  { status: null, signal: "SIGTERM" },
  { error: new Error("private detail") },
]) {
  test(`suite failure cannot become a pass (${JSON.stringify({ status: result.status, signal: result.signal })})`, () => {
    const messages = [];
    assert.equal(
      runSchedulingRelease({
        env: safeShape,
        spawn: () => result,
        report: (message) => messages.push(message),
      }),
      1,
    );
    assert.match(messages.at(-1), /FAILED/);
    assert.doesNotMatch(messages.join("\n"), /PASSED|private detail/);
  });
}

test("package wiring retains the egress guard and names the dedicated release gate", () => {
  const api = JSON.parse(
    readFileSync(new URL("../artifacts/api-server/package.json", import.meta.url)),
  );
  const root = JSON.parse(readFileSync(new URL("../package.json", import.meta.url)));
  assert.match(
    api.scripts["test:candidate-time-postgres"],
    /--import \.\.\/\.\.\/scripts\/test-egress-guard\.mjs/,
  );
  assert.match(
    api.scripts["test:candidate-time-postgres"],
    /--test src\/routes\/candidate-schedule-confirmation\.integration\.test\.ts$/,
  );
  assert.equal(
    root.scripts["test:release-scheduling-postgres"],
    "node scripts/check-scheduling-release.mjs",
  );
});
