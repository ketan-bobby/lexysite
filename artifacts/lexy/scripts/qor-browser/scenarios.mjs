import assert from "node:assert/strict";
import { actor, hashes, report, requestId, tid } from "./harness.mjs";

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function selectRequest(f) {
  await f.click(`row-qor-${requestId}`);
  await f.wait(`detail-qor-${requestId}`);
}
async function reviewPreparation(f) {
  await f.click("select-plan");
  await f.page.waitForSelector('[role="option"]');
  await f.page.locator('[role="option"]').click();
  await f.click("button-review-preparation");
  await f.wait("button-prepare");
  assert.match(await f.text("section-preparation"), /PRIVATE exact reviewed question/);
}
async function openConfirmation(f, actionButton) {
  await f.click(actionButton);
  await f.wait("button-confirm-submit");
  assert.equal(await f.disabled("button-confirm-submit"), true, "Fresh acknowledgement required");
}
async function submit(f) {
  await f.click("checkbox-confirm-ack");
  assert.equal(await f.disabled("button-confirm-submit"), false);
  await f.click("button-confirm-submit");
  await f.page.waitForFunction(() => !document.querySelector('[role="alertdialog"]'));
  await f.settle();
}
async function cancel(f) {
  await f.click("button-confirm-cancel");
  await f.page.waitForFunction(() => !document.querySelector('[role="alertdialog"]'));
}
async function cancelAndSubmit(f, button, expected) {
  const before = f.state.posts.length;
  await openConfirmation(f, button);
  await f.click("checkbox-confirm-ack");
  await cancel(f);
  assert.equal(f.state.posts.length, before, "Cancel never sends a mutation");
  await openConfirmation(f, button);
  await submit(f);
  assert.equal(f.state.posts.length, before + 1, "Exactly one mutation per deliberate action");
  assert.deepEqual(f.state.posts.at(-1), { action: expected.action, confirm: true, ...expected });
}
async function prepare(f) {
  await selectRequest(f);
  assert.equal(await f.disabled("button-review-preparation"), true);
  await reviewPreparation(f);
  await cancelAndSubmit(f, "button-prepare", {
    action: "prepare",
    jobId: "synthetic-job",
    candidateId: "synthetic-candidate",
    planId: "synthetic-plan",
    reviewHash: hashes.prepare,
  });
  assert.match(await f.text("section-invitation"), /not sent/);
  // A prepare response has status:"prepared", not an invitation delivery status.
  assert.doesNotMatch(await f.text("status-delivery"), /prepared/);
  assert.equal(await f.disabled("button-send-invitation"), false);
  const axes = await f.page.$$eval(tid(`status-interview-${requestId}`), (els) =>
    els.map((el) => el.textContent),
  );
  assert.ok(
    axes.every((text) => text.includes("prepared")),
    "Inbox and detail reflect preparation",
  );
}
async function release(f) {
  await cancelAndSubmit(f, "button-release-invitation", {
    action: "release_invitation",
    reviewHash: hashes.invitation,
  });
  assert.match(await f.text("text-room-url"), /PRIVATE-room/);
}
async function noOverflow(f) {
  assert.equal(
    await f.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    true,
    "390px layout must not overflow horizontally",
  );
  const dialog = await f.page.$('[role="alertdialog"]');
  if (dialog) {
    const bounds = await dialog.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 391, "Dialog fits mobile viewport");
  }
}
async function assertPrivateGone(f) {
  assert.equal(await f.page.$('[role="alertdialog"]'), null);
  for (const id of ["section-brief", "section-preparation", "section-report", "text-room-url"])
    assert.equal(await f.page.$(tid(id)), null, `${id} removed`);
  assert.doesNotMatch(
    await f.page.evaluate(() => document.body.innerText),
    /PRIVATE|candidate@example.invalid|private-application|private-selection|private-approval-ref/,
  );
  assert.equal(await f.page.evaluate(() => window.fixture.privateCacheCount()), 0);
}
async function boundedAfterDenial(f, readsBefore) {
  await f.wait("status-qor-forbidden");
  await f.settle();
  const settled = f.state.reads.length;
  assert.ok(settled - readsBefore <= 6, "Access loss must have a bounded request count");
  assert.ok(f.state.deniedReads.length <= 3, "No repeated denied query storm");
  // Longer than Query's normal first retry delay, plus an explicit refresh/focus.
  await delay(1200);
  await f.page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
    return window.fixture.refetch();
  });
  await f.settle();
  assert.equal(f.state.reads.length, settled, "No background/refocus refetch after access loss");
  const posts = f.state.posts.length;
  assert.equal(await f.disabled("button-reload-inbox"), true, "Forbidden reload is disabled");
  await f.page.$eval(tid("button-reload-inbox"), (el) => el.click());
  await f.settle();
  assert.equal(f.state.reads.length, settled, "Reload cannot restart the denied-query loop");
  assert.equal(f.state.posts.length, posts, "Access recovery never resends");
  await assertPrivateGone(f);
}

export const scenarios = [
  ...[false, true].map((mobile) => [
    `confirmed actions carry exact reviews and independent statuses (${mobile ? "390px" : "desktop"})`,
    async (f) => {
      await prepare(f);
      await release(f);
      await cancelAndSubmit(f, "button-record-sent", {
        action: "record_invitation_sent",
        reviewHash: hashes.invitation,
      });
      assert.match(await f.text("status-delivery"), /staff reported sent/);
      assert.equal(await f.disabled("button-send-invitation"), true);
      await openConfirmation(f, "button-approve-report");
      assert.match(
        await f.page.$eval('[role="alertdialog"]', (el) => el.textContent),
        /Current approval revision: 7/,
      );
      const projected = await f.page.$eval(
        '[role="alertdialog"] [data-testid="text-report-projection"]',
        (el) => el.textContent,
      );
      assert.deepEqual(JSON.parse(projected), report, "Approval shows exact report projection");
      await cancel(f);
      await cancelAndSubmit(f, "button-approve-report", {
        action: "approve_report",
        expectedVersion: 7,
        reviewHash: hashes.report,
      });
      // Report mutation status must not contaminate invitation state either.
      assert.match(await f.text("status-delivery"), /staff reported sent/);
      await cancelAndSubmit(f, "button-withdraw-report", {
        action: "withdraw_report",
        expectedVersion: 8,
      });
      assert.equal(f.state.posts.length, 5);
      await f.click("button-refresh-detail");
      await f.settle();
      await openConfirmation(f, "button-release-invitation");
      if (mobile) await noOverflow(f);
      await cancel(f);
      if (mobile) await noOverflow(f);
      assert.equal(f.state.posts.length, 5, "Refetch and cancellation never send");
    },
    { mobile },
  ]),
  [
    "held invitation dispatch is explicit, once-only and cannot be resent after refetch or remount",
    async (f) => {
      await prepare(f);
      await cancelAndSubmit(f, "button-send-invitation", {
        action: "send_invitation",
        reviewHash: hashes.invitation,
      });
      assert.match(await f.text("status-delivery"), /Held for review/);
      assert.match(await f.text("status-delivery"), /will not be resent automatically/);
      assert.equal(await f.disabled("button-send-invitation"), true);
      await f.click("button-refresh-detail");
      await f.settle();
      assert.equal(await f.disabled("button-send-invitation"), true);
      await f.page.reload({ waitUntil: "networkidle0" });
      await selectRequest(f);
      assert.equal(await f.disabled("button-send-invitation"), true);
      assert.match(await f.text("status-delivery"), /Held for review/);
      assert.equal(f.state.posts.filter((p) => p.action === "send_invitation").length, 1);
    },
  ],
  [
    "409 clears the dialog, refreshes current revision and never retries a report approval",
    async (f) => {
      await selectRequest(f);
      f.state.writeStatus = 409;
      f.state.op.reportReview.expectedVersion = 8;
      f.state.op.reportReview.reviewHash = "d".repeat(64);
      await openConfirmation(f, "button-approve-report");
      await submit(f);
      assert.match(await f.text("status-action-error"), /not retried/);
      assert.deepEqual(f.state.posts, [
        {
          action: "approve_report",
          confirm: true,
          expectedVersion: 7,
          reviewHash: hashes.report,
        },
      ]);
      await openConfirmation(f, "button-approve-report");
      assert.match(
        await f.page.$eval('[role="alertdialog"]', (el) => el.textContent),
        /revision: 8/,
      );
      f.state.writeStatus = 200;
      await submit(f);
      assert.deepEqual(f.state.posts.at(-1), {
        action: "approve_report",
        confirm: true,
        expectedVersion: 8,
        reviewHash: "d".repeat(64),
      });
      assert.equal(f.state.posts.length, 2);
    },
  ],
  ...[401, 403].flatMap((status) =>
    ["list", "detail", "review", "mutation"].map((source) => [
      `${status} from ${source} clears private content, pending approval and cache without a refetch storm`,
      async (f) => {
        await prepare(f);
        await release(f);
        await reviewPreparation(f);
        const before = f.state.posts.length;
        const readsBefore = f.state.reads.length;
        f.state.readStatus = status;
        if (source === "mutation") {
          f.state.writeStatus = status;
          await openConfirmation(f, "button-approve-report");
          await submit(f);
        } else {
          await openConfirmation(f, "button-approve-report");
          await f.click("checkbox-confirm-ack");
          f.state.deniedPath = source;
          await f.page.evaluate(() => window.fixture.refetch());
        }
        await boundedAfterDenial(f, readsBefore);
        assert.equal(f.state.posts.length, before + (source === "mutation" ? 1 : 0));
      },
    ]),
  ),
  ...[
    ["owner", { id: "other-synthetic-owner" }],
    ["tenant", { tenantId: "other-synthetic-employer" }],
    ["role", { role: "recruiter" }],
  ].map(([kind, patch]) => [
    `${kind} change removes prior selection, private link and acknowledged approval`,
    async (f) => {
      await prepare(f);
      await release(f);
      await reviewPreparation(f);
      await openConfirmation(f, "button-approve-report");
      await f.click("checkbox-confirm-ack");
      const postsBefore = f.state.posts.length;
      const readsBefore = f.state.reads.length;
      // An independent server owner denies access for the new identity. Do not
      // grant it the previous owner's fixture responses.
      f.state.actor = { ...actor, ...patch };
      f.state.deniedPath = "all";
      f.state.readStatus = 403;
      await f.page.evaluate((user) => window.fixture.setIdentity(user), f.state.actor);
      await boundedAfterDenial(f, readsBefore);
      assert.equal(f.state.posts.length, postsBefore);
      if (kind === "role")
        assert.equal(f.state.reads.length, readsBefore, "Non-admin never fetches QOR");
      else assert.ok(f.state.deniedReads.includes("list"), "New owner gets a fresh authority read");
    },
  ]),
];
