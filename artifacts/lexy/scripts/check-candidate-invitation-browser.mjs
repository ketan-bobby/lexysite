import { startHarness } from "./panel-invitation-browser/harness.mjs";
import { candidateScenarios } from "./panel-invitation-browser/candidate-scenarios.mjs";

const harness = await startHarness({ candidateOnly: true });
let passed = 0;
try {
  for (const scenario of candidateScenarios) {
    const fixture = await harness.open(scenario.options);
    let timer;
    try {
      await Promise.race([
        scenario.run(fixture),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("Scenario exceeded 30 seconds")), 30_000);
        }),
      ]);
      await fixture.check();
      console.log(`PASS ${scenario.name}`);
      passed++;
    } catch (error) {
      console.error(`FAIL ${scenario.name}`, error);
      console.error(await fixture.diagnostics());
      throw error;
    } finally {
      clearTimeout(timer);
      await fixture.close();
    }
  }
} finally {
  await harness.close();
}
console.log(`Candidate invitation browser checks: ${passed}/${candidateScenarios.length} passed`);
