import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
test("calendar invitation browser safety is a separate mandatory release check", () => {
  const release = read("./check-assisted-baseline.mjs");
  const calls = [
    ...release.matchAll(/required\("outlook-invitation-browser", "pnpm", \[([\s\S]*?)\]\);/g),
  ];
  assert.equal(calls.length, 1);
  assert.match(calls[0][1], /"run",\s*"test:outlook-invitation-browser"/);
  assert.match(release, /required\("controlled-offer-browser"/);
  assert.equal(
    JSON.parse(read("../package.json")).scripts["test:outlook-invitation-browser"],
    "pnpm --filter @workspace/lexy run test:outlook-invitation-browser",
  );
  assert.equal(
    JSON.parse(read("../artifacts/lexy/package.json")).scripts["test:outlook-invitation-browser"],
    "node --import ../../scripts/test-egress-guard.mjs scripts/check-outlook-invitation-browser.mjs",
  );
});
