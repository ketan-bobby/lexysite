import type { AtsStageOwnershipState } from "@workspace/api-client-react";

export function atsReviewScope(
  user: { id: string; tenantId?: string | null; role: string } | null,
  jobId: string,
  workflowId: string,
) {
  return JSON.stringify([user?.id, user?.tenantId, user?.role, jobId, workflowId]);
}

export function authorizedStageData(
  data: AtsStageOwnershipState | undefined,
  fetchedAfterMount: boolean,
  readFailed: boolean,
) {
  return fetchedAfterMount && !readFailed ? data : undefined;
}

export function authorityVersion(s: AtsStageOwnershipState) {
  const readScope = s.stageObservation?.state;
  const readAuthority =
    readScope === "revoked" || readScope === "scope_required" ? readScope : "readable";
  return `${s.ownershipRevision}|${s.workflowRevision}|${s.bindingRevision ?? ""}|${s.status}|${s.ownerWorkflowId ?? ""}|${s.canClaim}|${s.canRelease}|${readAuthority}`;
}
