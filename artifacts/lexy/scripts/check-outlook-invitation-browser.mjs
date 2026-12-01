import { startHarness } from "./outlook-invitation-browser/harness.mjs";
import { scenarios } from "./outlook-invitation-browser/scenarios.mjs";

// Component regression only: no credentials, database, OAuth or provider sends.
const filter = process.argv.slice(2).find((arg) => arg !== "--");
const selected = filter ? scenarios.filter((s) => s.name.includes(filter)) : scenarios;
if (!selected.length) throw new Error("No Outlook invitation scenarios match the filter");
console.log("Starting isolated Outlook candidate-invitation browser harness...");
const harness = await startHarness();
let passed = 0,
  failed = 0;
try {
  for (const scenario of selected) {
    let fixture, timer;
    try {
      console.log(`RUN ${scenario.name}`);
      fixture = await harness.open(scenario.options);
      await Promise.race([
        scenario.run(fixture),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("Scenario exceeded 30 seconds")), 30_000);
        }),
      ]);
      await fixture.check(scenario.expectedViolationCount);
      passed++;
      console.log(`PASS ${scenario.name}`);
    } catch (error) {
      failed++;
      console.error(`FAIL ${scenario.name}\n${error.stack}`);
      if (fixture) console.error("Blocked requests:", fixture.violations);
      if (!fixture) break;
    } finally {
      clearTimeout(timer);
      if (fixture) await fixture.close();
    }
  }
} finally {
  await harness.close();
}
console.log(
  `Outlook invitation browser checks: ${passed}/${selected.length} passed; ${failed} failed`,
);
process.exitCode = failed || passed !== selected.length ? 1 : 0;
