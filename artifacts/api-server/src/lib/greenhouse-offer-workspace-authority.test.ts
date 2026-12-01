import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mock, test } from "node:test";
import { offerDigest } from "./ats-connectors/greenhouse-offer-policy";

// Exercise the real workspace with synthetic native authority records. Neither
// a database handle nor the provider may be used by these boundary checks.
let current: any;
let evidenceReads = 0;
let journalReads = 0;
let transactions = 0;
const database = {
  transaction: async () => {
    transactions++;
    throw new Error("A denied operation must not start a transaction.");
  },
};
mock.module("./ats-handoff.ts", {
  namedExports: {
    atsHandoffContext: async () => structuredClone(current),
  },
});
mock.module("./ats-connectors/greenhouse-offer-store.ts", {
  namedExports: {
    greenhouseOfferStore: () => ({
      inspect: async () => {
        journalReads++;
        return { latest: null, history: [] };
      },
    }),
  },
});
const { greenhouseOfferWorkspace } = await import("./greenhouse-offer-workspace");
const scope = {
  actorId: "synthetic-hr-owner",
  tenantId: "synthetic-employer-a",
  jobId: "synthetic-job-a",
  canEdit: true,
  canApprove: true,
};
const workflowId = randomUUID();
const binding = { applicationId: "301", candidateId: "201", jobId: "101" };
const accountRef = "synthetic-employer-account-a";
const snapshotHash = offerDigest("reviewed-native-workflow-a");
const visible = async () => true; // Candidate/privacy checks belong to native context.
function fixture() {
  const proposal = {
    version: 2,
    contextHash: snapshotHash,
    openingId: null,
    startDate: null,
    approverId: "synthetic-hr-reviewer",
    submitterId: scope.actorId,
    values: { salary: { amountMinor: 12345678, currency: "USD" } },
  };
  return {
    row: { id: workflowId, tenantId: scope.tenantId, jobId: scope.jobId, revision: 4 },
    final: { humanDecision: { outcome: "hire" }, greenhouseOfferProposal: proposal },
    config: { mode: "external", externalSystem: "Greenhouse", ownerUserId: scope.actorId },
    authority: {
      canConfigure: true,
      available: [
        { id: scope.actorId, name: "Synthetic HR owner" },
        { id: proposal.approverId, name: "Synthetic reviewer" },
      ],
    },
    blockers: [],
    snapshotHash,
    record: {
      mapping: {
        system: "Greenhouse",
        accountRef,
        externalApplicationId: binding.applicationId,
        externalCandidateId: binding.candidateId,
        externalJobId: binding.jobId,
      },
      packet: {
        approvedAt: "2026-11-25T12:00:00Z",
        exportedAt: "2026-11-25T12:01:00Z",
        snapshotHash,
      },
    },
  };
}
function reset() {
  current = fixture();
  evidenceReads = 0;
  journalReads = 0;
  transactions = 0;
}
const service = greenhouseOfferWorkspace({
  database: database as any,
  evidence: {
    resolve: async () => {
      evidenceReads++;
      const verifiedAt = Date.now();
      return {
        connectionRevision: "synthetic-connection-a",
        writePermissionConfirmed: true,
        canReadRemote: true,
        existingChain: null,
        existingApprovalState: "none",
        contract: {
          accountRef: offerDigest(accountRef),
          connectionRevision: "synthetic-connection-a",
          bindingHash: offerDigest(binding),
          chainHash: offerDigest(null),
          revision: offerDigest("synthetic-contract"),
          evidenceReference: "synthetic-contract-review",
          verifiedAt,
          expiresAt: verifiedAt + 600000,
          applicationBound: true,
          sideEffectsReviewed: true,
          approvalFlowConfirmed: true,
          candidateDeliveryDisabled: true,
          startDateRequired: false,
          openingRequired: false,
          allowedOpeningIds: [],
          fields: [],
        },
      };
    },
  },
});

test("current native employer context reaches evidence but never activates financial execution", async () => {
  reset();
  const result = await service.read(scope, workflowId, visible);
  assert.equal(evidenceReads, 1);
  assert.equal(result.executionMode, "unavailable");
  assert.equal(result.canApprove, false);
  assert.equal(result.canSubmit, false);
  assert.deepEqual(result.proposal?.values, current.final.greenhouseOfferProposal.values);
  assert.equal(transactions, 0);
});

test("stale native authority stops before any provider evidence reader", async (t) => {
  const mutations: [string, (c: any) => void][] = [
    ["no saved proposal", (c) => delete c.final.greenhouseOfferProposal],
    ["changed approved workflow", (c) => (c.snapshotHash = offerDigest("changed"))],
    ["unavailable reviewer", (c) => c.authority.available.pop()],
    ["unavailable submitter", (c) => (c.final.greenhouseOfferProposal.submitterId = "departed")],
    ["unavailable owner", (c) => (c.config.ownerUserId = "departed")],
    ["non-hire decision", (c) => (c.final.humanDecision.outcome = "reject")],
    ["withdrawn decision", (c) => delete c.final.humanDecision],
    ["packet approval withdrawn", (c) => delete c.record.packet.approvedAt],
    ["packet not exported", (c) => delete c.record.packet.exportedAt],
    ["outdated packet", (c) => (c.record.packet.snapshotHash = offerDigest("old"))],
    ["no reviewed context", (c) => (c.snapshotHash = null)],
    ["native work-order blocker", (c) => c.blockers.push("Work order no longer approved.")],
  ];
  for (const [name, mutate] of mutations)
    await t.test(name, async () => {
      reset();
      mutate(current);
      const result = await service.read(scope, workflowId, visible);
      assert.equal(evidenceReads, 0);
      assert.equal(result.controlRevision, null);
      assert.equal(result.canApprove, false);
      assert.equal(result.canSubmit, false);
      assert.ok(result.blockers.length);
      assert.equal(transactions, 0);
    });
});

test("another employer, job or workflow cannot reach private history or evidence", async (t) => {
  for (const key of ["id", "tenantId", "jobId"])
    await t.test(key, async () => {
      reset();
      current.row[key] = `synthetic-foreign-${key}`;
      await assert.rejects(service.read(scope, workflowId, visible), { status: 404 });
      assert.equal(evidenceReads, 0);
      assert.equal(journalReads, 0);
    });
});

test("undesignated or suspended humans cannot reach financial history or evidence", async (t) => {
  for (const actorId of ["synthetic-other-staff", "synthetic-suspended-staff"])
    await t.test(actorId, async () => {
      reset();
      current.authority.canConfigure = false;
      await assert.rejects(service.read({ ...scope, actorId }, workflowId, visible), {
        status: 403,
      });
      assert.equal(evidenceReads, 0);
      assert.equal(journalReads, 0);
    });
});

test("read-only internal callers cannot mutate, replay a save, or journal recovery", async (t) => {
  for (const action of ["save", "prepare", "approve", "submit", "recover"] as const)
    await t.test(action, async () => {
      reset();
      await assert.rejects(
        service.control(
          { ...scope, canEdit: false },
          workflowId,
          {
            action,
            expectedLocalRevision: offerDigest("old"),
            idempotencyKey: randomUUID(),
            confirm: true,
          },
          visible,
        ),
        { status: 403 },
      );
      assert.equal(evidenceReads, 0);
      assert.equal(journalReads, 0);
      assert.equal(transactions, 0);
    });
});

test("revoking native approval after a successful read prevents the next evidence read", async () => {
  reset();
  assert.notEqual((await service.read(scope, workflowId, visible)).controlRevision, null);
  assert.equal(evidenceReads, 1);
  delete current.record.packet.approvedAt;
  const revoked = await service.read(scope, workflowId, visible);
  assert.equal(
    evidenceReads,
    1,
    "No cached authority or automatic provider refresh after revocation",
  );
  assert.equal(revoked.controlRevision, null);
  assert.equal(revoked.canSubmit, false);
});
