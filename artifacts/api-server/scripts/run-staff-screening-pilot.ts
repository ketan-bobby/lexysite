/**
 * One owner-requested screen, delegated under the genuine saved staff permit.
 * No login/token creation, approval writes, retries, or subsequent dispatch.
 * Defaults to read-only. The normal orchestrator retains its durable claim gate.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { and, desc, eq } from "drizzle-orm";
import {
  dbAdmin,
  pool,
  candidatesTable,
  usersTable,
  recruitingWorkflowsTable as workflows,
  recruitingWorkflowEventsTable as events,
} from "@workspace/db";
import { readWorkflowPilot } from "../src/lib/workflow-live-pilot";
import { fingerprint } from "../src/lib/recruiting-workflows";
import { resolveWorkflowJobAccess, candidateAllowed } from "../src/routes/recruiting-workflows";

async function main() {
  const jobId = "staff_screening_20261125_a_job";
  const candidateId = "staff_screening_20261125_a_candidate";
  const rows = await dbAdmin.select().from(workflows).where(eq(workflows.jobId, jobId));
  assert.equal(rows.length, 1, "Exactly one prepared workflow is required.");
  const wf = rows[0];
  assert.equal(wf.candidateId, candidateId);
  const [permit] = await dbAdmin
    .select()
    .from(events)
    .where(
      and(
        eq(events.jobId, jobId),
        eq(events.tenantId, wf.tenantId),
        eq(events.workflowId, wf.id),
        eq(events.action, "workflow.live_screening_pilot"),
      ),
    )
    .orderBy(desc(events.createdAt))
    .limit(1);
  assert.ok(permit, "Staff must activate the permit in their own session first.");
  const [actor] = await dbAdmin.select().from(usersTable).where(eq(usersTable.id, permit.actorId));
  assert.ok(actor);
  const gate = await resolveWorkflowJobAccess(actor, jobId);
  assert.equal(await candidateAllowed(dbAdmin, gate, candidateId), true);
  const [candidate] = await dbAdmin
    .select()
    .from(candidatesTable)
    .where(and(eq(candidatesTable.id, candidateId), eq(candidatesTable.tenantId, wf.tenantId)));
  assert.ok(candidate);
  assert.equal((candidate.verificationResult as any)?.syntheticFixture?.kind, "staff_inbox");
  assert.equal(candidate.linkedinUrl, null);
  assert.equal(candidate.resumeUrl, null);
  assert.equal(gate.job.isConfidential, true);
  const pilot = await readWorkflowPilot(dbAdmin, gate.scope, wf, gate.job.title);
  assert.equal(pilot.stepKey, "screening");
  assert.equal(pilot.active, true, "A current staff-approved screening permit is required.");
  assert.equal(pilot.attempted, false, "Never repeat an already claimed provider action.");
  assert.ok(wf.steps.every((step) => step.status === "pending"));
  console.log(
    JSON.stringify({
      ready: true,
      workflowId: wf.id,
      permitExpiresAt: pilot.expiresAt,
      execute: process.argv.includes("--execute"),
      authority: "Existing staff approval and permit; no authentication was minted.",
    }),
  );
  if (!process.argv.includes("--execute")) return;

  const { orchestrator } = await import("../src/lib/agents/orchestrator");
  const input = { jobId, candidateId };
  const run = await orchestrator.triggerAgent("screening", input, "user", {
    tenantId: wf.tenantId,
    jobId,
    triggeredByUserId: actor.id,
    workflow: {
      scope: gate.scope,
      input: {
        workflowId: wf.id,
        candidateId,
        journeyId: wf.journeyId,
        journeyVersion: wf.journeyVersion,
        expectedRevision: wf.revision,
        idempotencyKey: randomUUID(),
        stepKey: "screening",
        actionKind: "agent",
        payloadHash: fingerprint({ agentId: "screening", input }),
      },
      candidateAllowed: (tx, id) => candidateAllowed(tx, gate, id),
    },
  });
  const report = {
    jobId,
    candidateId,
    workflowId: wf.id,
    journeyId: wf.journeyId,
    journeyVersion: wf.journeyVersion,
    authorization: "Genuine staff-approved journey and expiring screening permit.",
    invocation: "Owner-delegated native orchestrator, not an impersonated HTTP session.",
    runId: run.id,
    status: run.status,
    output: run.output,
    recordedAt: new Date().toISOString(),
    humanApproval: false,
  };
  await writeFile(
    new URL("../../../docs/qa/staff-screening-live-2026-11-27.json", import.meta.url),
    JSON.stringify(report, null, 2) + "\n",
    { flag: "wx" },
  );
  console.log(JSON.stringify(report, null, 2));
  assert.equal(run.status, "completed");
  assert.equal(run.output?.screened, 1);
}

main()
  .catch((error) => {
    console.error(error.message);
    console.error("Do not retry execution. Inspect the durable claim and saved evidence first.");
    process.exitCode = 1;
  })
  .finally(() => pool.end());
