import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");

test("panel invitation browser and pure state regressions remain mandatory release checks", () => {
  const release = read("./check-assisted-baseline.mjs");
  const calls = [
    ...release.matchAll(/required\("panel-invitation-browser", "pnpm", \[([\s\S]*?)\]\);/g),
  ];
  assert.equal(calls.length, 1);
  assert.match(calls[0][1], /"run",\s*"test:panel-invitation-browser"/);
  const webTests = release.match(/const webTests = \[([\s\S]*?)\];/)?.[1];
  assert.ok(webTests, "The frontend regression list must exist");
  assert.equal(
    [
      ...webTests.matchAll(
        /"src\/components\/scheduling\/outlook-panel-invitation-state\.test\.ts"/g,
      ),
    ].length,
    1,
  );
  assert.equal(
    JSON.parse(read("../package.json")).scripts["test:panel-invitation-browser"],
    "pnpm --filter @workspace/lexy run test:panel-invitation-browser",
  );
  assert.equal(
    JSON.parse(read("../artifacts/lexy/package.json")).scripts["test:panel-invitation-browser"],
    "node --import ../../scripts/test-egress-guard.mjs scripts/check-panel-invitation-browser.mjs",
  );
  assert.match(release, /"scripts\/panel-invitation-release-hook\.test\.mjs"/);
  assert.match(release, /required\("controlled-offer-browser"/);
});
