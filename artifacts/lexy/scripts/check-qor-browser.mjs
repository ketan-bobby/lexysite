import assert from "node:assert/strict";
import { startHarness } from "./qor-browser/harness.mjs";
import { scenarios } from "./qor-browser/scenarios.mjs";

// Repeatable UI contract coverage only. Never connected QOR acceptance evidence.
const harness = await startHarness();
const failures = [];
try {
  for (const [name, run, options] of scenarios) {
    let fixture;
    try {
      fixture = await harness.open(options);
      await run(fixture);
      console.log(`PASS ${name}`);
    } catch (error) {
      failures.push(name);
      console.error(`FAIL ${name}\n${error.stack}`);
      if (fixture)
        console.error(
          JSON.stringify({
            text: await fixture.page.evaluate(() => document.body.innerText),
            posts: fixture.state.posts,
            reads: fixture.state.reads,
          }),
        );
      // A broken mount is shared infrastructure; do not waste a timeout on
      // every scenario when no page is available to exercise.
      if (!fixture) break;
    } finally {
      try {
        await fixture?.close();
      } catch (error) {
        failures.push(`${name}: isolation`);
        console.error(`FAIL ${name}: isolation\n${error.stack}`);
      }
    }
  }
  assert.deepEqual(failures, [], "QOR synthetic browser regressions");
  console.log(`PASS ${scenarios.length} QOR browser scenarios; no live QOR or delivery claims`);
} finally {
  await harness.close();
}
