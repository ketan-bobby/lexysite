import type { PlannedCandidateWorkflow } from "@workspace/api-client-react";

/** Keep evidence limitations visible even after workflow completion and beside offers. */
export function WorkflowAssessmentNotice({
  wf,
}: {
  wf: Pick<PlannedCandidateWorkflow, "id"> &
    Partial<Pick<PlannedCandidateWorkflow, "steps" | "runtimeEvidence">>;
}) {
  const concerns = (wf.runtimeEvidence ?? []).filter(
    (e) =>
      ["screening", "verification", "evaluation_review"].includes(e.stepKey) && e.attentionRequired,
  );
  return (
    <div
      className="space-y-1 rounded-md border border-amber-500/40 p-2 text-xs"
      role="note"
      data-testid={`assessment-limitations-${wf.id}`}
    >
      <p className="font-medium">Assessment evidence limitations</p>
      <p>
        A completed workflow or manual note does not certify assessment accuracy or identity.
        Synthetic clearance is workflow-only, never real verification. Review saved job-specific
        sources before deciding or approving an offer; private coaching and practice are not
        evidence.
      </p>
      {!concerns.length && (
        <p>
          No flagged source is shown here. This is not proof that all assessment evidence exists.
        </p>
      )}
      {concerns.map((e) => (
        <p key={e.id}>{e.summary}</p>
      ))}
      {(wf.steps ?? [])
        .filter(
          (s) =>
            ["screening", "ai_interview", "human_interview", "evaluation_review"].includes(s.key) &&
            s.status === "completed" &&
            !s.evidence?.startsWith("Reviewed saved source "),
        )
        .map((s) => (
          <p key={s.key}>
            {s.label}: no saved-source review binding; treat completion as manual review only.
          </p>
        ))}
    </div>
  );
}
