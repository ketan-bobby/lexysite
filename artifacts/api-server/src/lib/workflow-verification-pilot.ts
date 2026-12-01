/**
 * Identity is a separate permit, not a continuation of screening authority.
 * Re-read the reviewed source at activation and immediately before a live claim.
 */
import { and, eq } from "drizzle-orm";
import {
  dbAdmin,
  candidatesTable,
  recruitingWorkflowEventsTable as events,
  recruitingWorkflowsTable as workflows,
} from "@workspace/db";
import { WorkflowConflict } from "./recruiting-workflows";
import { projectRuntimeEvidence, readRuntimeObservations } from "./workflow-runtime-evidence";
import { assertNoWorkflowIdentityRecord } from "./workflow-identity-review";

type Handle = Pick<typeof dbAdmin, "select">;
type Workflow = typeof workflows.$inferSelect;

export async function assertReviewedScreeningForIdentity(handle: Handle, wf: Workflow) {
  const screening = wf.steps.find((s) => s.key === "screening");
  const [candidate] = await handle
    .select({ id: candidatesTable.id, tenantId: candidatesTable.tenantId })
    .from(candidatesTable)
    .where(eq(candidatesTable.id, wf.candidateId));
  if (!candidate || screening?.status !== "completed" || !screening.evidence)
    throw new WorkflowConflict("Review saved screening evidence before enabling identity advice.");
  const observations = await readRuntimeObservations(handle, wf.jobId, wf.tenantId, [candidate]);
  const current = projectRuntimeEvidence(wf, observations, null).find(
    (entry) =>
      entry.stepKey === "screening" &&
      ["resume_screen", "agent_screen"].includes(entry.sourceType) &&
      screening.evidence!.startsWith(
        `Reviewed saved source ${entry.sourceType}:${entry.sourceId} at ${entry.occurredAt} [${entry.id}]. `,
      ),
  );
  const [review] = await handle
    .select({ id: events.id })
    .from(events)
    .where(
      and(
        eq(events.tenantId, wf.tenantId),
        eq(events.jobId, wf.jobId),
        eq(events.workflowId, wf.id),
        eq(events.journeyId, wf.journeyId),
        eq(events.action, "workflow.evidence_recorded"),
        eq(events.note, `screening: completed. ${screening.evidence}`),
      ),
    );
  if (!current || !review)
    throw new WorkflowConflict(
      "Identity advice requires human-reviewed, unchanged saved screening evidence for this workflow. Manual or synthetic prerequisite notes are not source-backed screening.",
    );
  if (!candidate.tenantId) throw new WorkflowConflict("Canonical candidate owner is required.");
  await assertNoWorkflowIdentityRecord(candidate.id, candidate.tenantId, handle);
}
