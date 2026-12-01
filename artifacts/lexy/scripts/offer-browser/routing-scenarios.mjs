import assert from "node:assert/strict";
import { absent, clone, disabled, fill, state, tid, workflow } from "./harness.mjs";

function initial() {
  return {
    offerState: state("approved"),
    routingState: {
      configuration: {
        mode: "native",
        ownerUserId: "owner",
        approverUserId: "departed",
        senderUserId: "sender",
        externalSystem: null,
        externalApplicationUrl: null,
        configuredBy: "admin",
        configuredAt: "2026-01-01T00:00:00Z",
      },
      workflowRevision: 10,
      canConfigure: true,
      canManageTerms: false,
      canApprove: false,
      canSend: false,
      canWithdraw: false,
      people: [
        { id: "owner", name: "Existing Owner" },
        { id: "sender", name: "Existing Sender" },
        { id: "replacement", name: "Replacement Approver" },
      ],
      ownerName: "Existing Owner",
      approverName: null,
      senderName: "Existing Sender",
      handoffStatus: "native",
      packet: null,
      recovery: {
        canRecover: true,
        unavailableRoles: ["approver"],
        blockers: [],
        resetsApproval: true,
      },
    },
  };
}

async function prepare(page) {
  await disabled(page, tid("offer-recovery-review"));
  await page.select(tid("offer-recovery-approver"), "replacement");
  await fill(
    page,
    tid("offer-recovery-reason"),
    "Replace the departed approver after employer review.",
  );
  await disabled(page, tid("offer-recovery-review"));
  await page.click(tid("offer-recovery-ack"));
  await page.click(tid("offer-recovery-review"));
  await page.waitForSelector(tid("offer-recovery-confirm-action"));
}

export const routingScenarios = [
  {
    name: "Ownership recovery requires reason, acknowledgement and separate confirmation",
    mode: "routing",
    initial,
    actions: ["recover_ownership"],
    async run({ page, posts }) {
      await absent(page, tid("offer-recovery-owner"));
      await absent(page, tid("offer-recovery-sender"));
      await prepare(page);
      assert.equal(posts.length, 0);
      await page.click(tid("offer-recovery-confirm-action"));
      await page.waitForFunction(
        (selector) => !document.querySelector(selector),
        {},
        tid("offer-recovery"),
      );
      assert.equal(posts.length, 1);
      assert.equal(posts[0].body.ownerUserId, "owner");
      assert.equal(posts[0].body.senderUserId, "sender");
      assert.equal(posts[0].body.approverUserId, "replacement");
      assert.equal(posts[0].body.expectedRevision, 10);
      assert.equal(posts[0].body.mode, "native");
      assert.equal(posts[0].body.acknowledgeOwnershipRecovery, true);
    },
  },
  {
    name: "Ownership recovery rejects stale staff eligibility even at the same revision",
    mode: "routing",
    initial,
    async run({ page, snapshot, posts }) {
      await prepare(page);
      const next = initial();
      next.routingState.people = next.routingState.people.filter((p) => p.id !== "replacement");
      await snapshot(next);
      await page.waitForSelector(tid("offer-recovery-stale"));
      await absent(page, tid("offer-recovery-confirm-action"));
      await disabled(page, tid("offer-recovery-review"));
      assert.equal(posts.length, 0);
      await snapshot(initial());
      await page.waitForFunction(
        (selector) => !document.querySelector(selector),
        {},
        tid("offer-recovery-stale"),
      );
      await absent(page, tid("offer-recovery-confirm-action"));
      assert.equal(await page.$eval(tid("offer-recovery-ack"), (el) => el.checked), false);
      await disabled(page, tid("offer-recovery-review"));
    },
  },
  {
    name: "Ownership recovery never carries a reason or acknowledgement to another candidate",
    mode: "routing",
    initial,
    async run({ page, snapshot, posts }) {
      await prepare(page);
      const other = `${workflow}-other`;
      await snapshot(initial(), undefined, other);
      await page.waitForSelector(tid("offer-recovery", other));
      assert.equal(await page.$eval(tid("offer-recovery-reason", other), (el) => el.value), "");
      assert.equal(await page.$eval(tid("offer-recovery-ack", other), (el) => el.checked), false);
      await absent(page, tid("offer-recovery-confirm-action", other));
      await disabled(page, tid("offer-recovery-review", other));
      assert.equal(posts.length, 0);
    },
  },
  ...["sending", "send_uncertain"].map((status) => ({
    name: `Ownership recovery cannot release ${status} delivery`,
    mode: "routing",
    initial: () => {
      const next = initial();
      next.offerState = state(status);
      next.routingState.recovery.canRecover = false;
      next.routingState.recovery.blockers = [
        "Reconcile the original delivery attempt; never retry it here.",
      ];
      return next;
    },
    async run({ page, posts }) {
      await page.waitForSelector(tid("offer-recovery-blocked"));
      await absent(page, tid("offer-recovery"));
      await absent(page, tid("offer-recovery-review"));
      assert.equal(posts.length, 0);
    },
  })),
  {
    name: "Ownership recovery is not offered to agency or ordinary designated staff",
    mode: "routing",
    initial: () => {
      const next = initial();
      next.routingState.canConfigure = false;
      next.routingState.people = [];
      next.routingState.recovery.canRecover = false;
      return clone(next);
    },
    async run({ page, posts }) {
      await absent(page, tid("offer-recovery"));
      await absent(page, tid("offer-recovery-review"));
      assert.equal(posts.length, 0);
    },
  },
];
