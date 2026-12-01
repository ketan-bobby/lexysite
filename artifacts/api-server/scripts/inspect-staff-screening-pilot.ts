/** Read-only acceptance inspection. Never invokes an agent or changes authority. */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { and, eq, sql } from "drizzle-orm";
import {
  dbAdmin as db,
  pool,
  candidatesTable as candidates,
  sourcedCandidatesTable as sources,
  applicationsTable as applications,
  candidateEventsTable as candidateEvents,
  recruitingWorkflowsTable as workflows,
  recruitingWorkflowEventsTable as events,
  recruitingWorkflowReceiptsTable as receipts,
  vendorUsageAttemptsTable as usage,
  outreachMessagesTable as messages,
  interviewPlansTable as plans,
  interviewSessionsTable as sessions,
  userNotificationsTable as notifications,
  candidateNotificationsTable,
} from "@workspace/db";
import {
  readRuntimeObservations,
  projectRuntimeEvidence,
} from "../src/lib/workflow-runtime-evidence";

async function main() {
  const jobId = "staff_screening_20261125_a_job";
  const candidateId = "staff_screening_20261125_a_candidate";
  const [wf] = await db.select().from(workflows).where(eq(workflows.jobId, jobId));
  assert.ok(wf);
  const [candidate] = await db
    .select({
      id: candidates.id,
      tenantId: candidates.tenantId,
      score: candidates.resumeScreenScore,
      verificationStatus: candidates.verificationStatus,
      marker: candidates.verificationResult,
    })
    .from(candidates)
    .where(eq(candidates.id, candidateId));
  assert.ok(candidate);
  const sourceRows = await db
    .select({ id: sources.id, rawData: sources.rawData })
    .from(sources)
    .where(
      and(
        eq(sources.tenantId, wf.tenantId),
        eq(sources.normalizedCandidateId, candidateId),
        sql`${sources.rawData}->>'jobId' = ${jobId}`,
      ),
    );
  const apps = await db
    .select({ id: applications.id, stage: applications.stage })
    .from(applications)
    .where(
      and(
        eq(applications.tenantId, wf.tenantId),
        eq(applications.jobId, jobId),
        eq(applications.candidateId, candidateId),
      ),
    );
  const actionRows = await db
    .select({
      id: events.id,
      action: events.action,
      note: events.note,
      createdAt: events.createdAt,
    })
    .from(events)
    .where(
      and(
        eq(events.tenantId, wf.tenantId),
        eq(events.jobId, jobId),
        eq(events.workflowId, wf.id),
        sql`${events.action} LIKE 'workflow.execution_%'`,
      ),
    );
  const claims = await db
    .select({
      key: receipts.key,
      resultId: receipts.resultId,
      createdAt: receipts.createdAt,
    })
    .from(receipts)
    .where(
      and(
        eq(receipts.tenantId, wf.tenantId),
        eq(receipts.jobId, jobId),
        sql`${receipts.key} LIKE ${`workflow-action:${wf.id}:%`}`,
      ),
    );
  const providerUsage = await db
    .select({
      id: usage.id,
      createdAt: usage.createdAt,
      provider: usage.provider,
      model: usage.model,
      status: usage.status,
      httpStatus: usage.httpStatus,
      costStatus: usage.costStatus,
      units: usage.units,
    })
    .from(usage)
    .where(and(eq(usage.tenantId, wf.tenantId), eq(usage.area, `workflow:${wf.id}:screening`)));
  const stageEvents = await db
    .select({
      id: candidateEvents.eventId,
      type: candidateEvents.eventType,
      at: candidateEvents.eventTimestamp,
    })
    .from(candidateEvents)
    .where(
      and(
        eq(candidateEvents.tenantId, wf.tenantId),
        eq(candidateEvents.jobId, jobId),
        eq(candidateEvents.candidateId, candidateId),
      ),
    );
  const runtimeEvidence = projectRuntimeEvidence(
    wf,
    await readRuntimeObservations(db, jobId, wf.tenantId, [
      { id: candidateId, tenantId: candidate.tenantId },
    ]),
    null,
  );
  const count = async (table: typeof messages | typeof plans) =>
    Number(
      (
        await db
          .select({ count: sql`count(*)` })
          .from(table)
          .where(eq(table.jobId, jobId))
      )[0].count,
    );
  const contactCounts = {
    outreach: await count(messages),
    interviewPlans: await count(plans),
    interviewSessions: Number(
      (
        await db
          .select({ count: sql`count(*)` })
          .from(sessions)
          .where(and(eq(sessions.tenantId, wf.tenantId), eq(sessions.candidateId, candidateId)))
      )[0].count,
    ),
  };
  const staffNotifications = await db
    .select({
      userId: notifications.userId,
      type: notifications.type,
      createdAt: notifications.createdAt,
    })
    .from(notifications)
    .where(
      and(
        eq(notifications.tenantId, wf.tenantId),
        sql`${notifications.actionUrl} LIKE ${`%${jobId}%`}`,
      ),
    );
  const candidateNotifications = await db
    .select({ type: candidateNotificationsTable.type })
    .from(candidateNotificationsTable)
    .where(
      and(
        eq(candidateNotificationsTable.tenantId, wf.tenantId),
        eq(candidateNotificationsTable.candidateId, candidateId),
      ),
    );
  const report = {
    jobId,
    candidateId,
    workflowId: wf.id,
    inspectedAt: new Date().toISOString(),
    candidate,
    sources: sourceRows,
    applications: apps,
    executionActions: actionRows,
    durableClaims: claims,
    usage: providerUsage,
    stageEvents,
    runtimeEvidence,
    workflowStatus: wf.status,
    workflowSteps: wf.steps,
    contactCounts,
    staffNotifications,
    candidateNotifications,
    humanReview: "Pending; no workflow step was completed automatically.",
  };
  await writeFile(
    new URL("../../../docs/qa/staff-screening-persistence-2026-11-27.json", import.meta.url),
    JSON.stringify(report, null, 2) + "\n",
  );
  assert.equal(sourceRows.length, 1);
  const raw = sourceRows[0].rawData as Record<string, any>;
  assert.equal(raw.screeningEvidence.jobId, jobId);
  assert.equal(raw.screeningEvidence.candidateId, candidateId);
  assert.equal(raw.screeningResult.score, candidate.score);
  assert.ok(raw.screeningResult.recruiterSummary?.length > 30);
  assert.equal(apps.length, 1);
  assert.equal(
    apps[0].stage,
    raw.screeningResult.recommendation === "reject" ? "rejected" : "screening",
  );
  assert.equal(claims.length, 1);
  const claimed = actionRows.filter((row) => row.action === "workflow.execution_claimed");
  assert.equal(claimed.length, 1);
  assert.equal(actionRows.filter((row) => row.action === "workflow.execution_succeeded").length, 1);
  assert.ok(providerUsage.some((row) => row.status === "succeeded"));
  assert.ok(runtimeEvidence.some((row) => row.stepKey === "screening" && row.readyForReview));
  assert.ok(wf.steps.every((step) => step.status === "pending"));
  assert.equal(candidate.verificationStatus, "pending");
  assert.deepEqual(contactCounts, { outreach: 0, interviewPlans: 0, interviewSessions: 0 });
  assert.equal(candidateNotifications.length, 0);
  // Setup can already have notified the owner; do not misattribute that to screening.
  assert.ok(staffNotifications.every((row) => row.userId === wf.createdById));
  assert.equal(staffNotifications.filter((row) => row.createdAt >= claimed[0].createdAt).length, 0);
  console.log(JSON.stringify(report, null, 2));
}

main()
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
