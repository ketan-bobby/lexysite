import assert from "node:assert/strict";
import { test } from "node:test";
import type { AtsStageOwnershipState } from "@workspace/api-client-react";
import { atsReviewScope, authorizedStageData, authorityVersion } from "./workflow-ats-view";

const state: AtsStageOwnershipState = {
  status: "external",
  ownershipRevision: 1,
  workflowRevision: 2,
  bindingRevision: 3,
  ownerWorkflowId: "workflow",
  declaredAt: null,
  canClaim: false,
  canRelease: true,
  stageObservation: {
    state: "current",
    provider: "Greenhouse",
    stageLabel: "PRIVATE_STAGE",
    observedAt: new Date().toISOString(),
    checkedAt: null,
  },
};
test("failed reads hide cached data and reopening requires a new successful read", () => {
  assert.equal(authorizedStageData(state, false, false), undefined);
  assert.equal(authorizedStageData(state, true, true), undefined);
  assert.equal(authorizedStageData(state, false, true), undefined);
  assert.equal(authorizedStageData(state, true, false), state);
});
test("review scope isolates each actor, tenant, role, job and workflow", () => {
  const user = { id: "staff", tenantId: "employer", role: "tenant_admin" };
  const original = atsReviewScope(user, "job", "workflow");
  for (const key of [
    atsReviewScope({ ...user, id: "other" }, "job", "workflow"),
    atsReviewScope({ ...user, tenantId: "foreign" }, "job", "workflow"),
    atsReviewScope({ ...user, role: "recruiter" }, "job", "workflow"),
    atsReviewScope(user, "other", "workflow"),
    atsReviewScope(user, "job", "other"),
    atsReviewScope(null, "job", "workflow"),
  ])
    assert.notEqual(key, original);
});
test("permission changes invalidate authority notices even at the same workflow revision", () => {
  const original = authorityVersion(state);
  for (const updated of [
    { ...state, canRelease: false },
    { ...state, bindingRevision: 4 },
    { ...state, workflowRevision: 3 },
    { ...state, ownershipRevision: 2 },
    { ...state, ownerWorkflowId: "other" },
    { ...state, stageObservation: { ...state.stageObservation!, state: "revoked" as const } },
  ])
    assert.notEqual(authorityVersion(updated), original);
});
