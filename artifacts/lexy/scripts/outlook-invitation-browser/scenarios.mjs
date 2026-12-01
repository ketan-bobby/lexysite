import assert from "node:assert/strict";
import {
  absent,
  confirm,
  enabled,
  invite,
  ready,
  reload,
  review,
  schedule,
  selector,
} from "./harness.mjs";

const details = selector("text-invitation-details");
const accepted = selector("text-invitation-accepted");
const confirmationDialog = `[role="dialog"]:has(${confirm})`;
const displayedTime = "Thursday, November 1, 2035 at 6:15 AM GMT-04:00";
async function text(page, target, expected) {
  await page.waitForFunction(
    (target, expected) => document.querySelector(target)?.textContent.includes(expected),
    {},
    target,
    expected,
  );
}
async function open(f) {
  await f.page.waitForSelector(invite);
  await f.page.click(invite);
  await enabled(f.page, review);
  assert.equal(f.posts.length, 0, "Opening and reading never send");
}
async function reviewDetails(f) {
  await open(f);
  await text(f.page, details, ready.recipientEmail);
  await text(f.page, details, `Time: ${displayedTime}`);
  await text(f.page, details, "Duration: 45 minutes");
  await absent(f.page, confirm);
  await f.page.click(review);
  await enabled(f.page, confirm);
  const description = await f.page.$eval(
    confirm,
    (el) => el.closest('[role="dialog"]').textContent,
  );
  assert.ok(description.includes(ready.recipientEmail));
  assert.ok(description.includes(displayedTime));
  assert.ok(description.includes("45 minutes"));
  assert.equal(f.posts.length, 0, "Review is not send approval");
}
async function send(f) {
  await reviewDetails(f);
  await f.page.click(confirm);
  await f.page.waitForFunction(
    (target) => document.querySelector(target)?.textContent.includes("Waiting for Outlook"),
    {},
    confirm,
  );
  assert.equal(f.posts.length, 1);
}
async function closedThenOpen(f) {
  await f.page.keyboard.press("Escape");
  await absent(f.page, reload);
  await f.page.click(invite);
  await enabled(f.page, reload);
}
async function staysBlocked(f) {
  const readsBefore = f.reads.length;
  await enabled(f.page, review, false);
  await f.focus();
  await enabled(f.page, reload);
  await enabled(f.page, review, false);
  await f.page.click(reload);
  await enabled(f.page, reload);
  await enabled(f.page, review, false);
  await closedThenOpen(f);
  await enabled(f.page, review, false);
  await absent(f.page, confirm);
  assert.equal(f.posts.length, 1, "Focus, reload and reopen must not resend");
  assert.equal(f.reads.length, readsBefore + 3, "Each recovery action must really read status");
}

export const scenarios = [
  {
    name: "two deliberate steps show the exact recipient, local instant and duration; cancel never sends",
    options: { outcome: "forbidden" },
    async run(f) {
      await reviewDetails(f);
      await f.page.keyboard.press("Escape");
      await absent(f.page, confirm);
      await enabled(f.page, review);
      assert.equal(f.posts.length, 0);
      await f.page.click(review);
      await enabled(f.page, confirm);
      // Cancel button, not merely closing the outer dialog.
      await f.page.evaluate(() => {
        const dialog = [...document.querySelectorAll('[role="dialog"]')].at(-1);
        [...dialog.querySelectorAll("button")].find((b) => b.textContent === "Cancel").click();
      });
      await absent(f.page, confirm);
      assert.equal(f.posts.length, 0);
    },
  },
  {
    name: "duplicate confirmation clicks make one exact request; acceptance never claims delivery",
    async run(f) {
      await reviewDetails(f);
      // Same browser turn exercises the synchronous ref lock before React rerenders.
      await f.page.$eval(confirm, (button) => {
        button.click();
        button.click();
        button.click();
      });
      await enabled(f.page, confirm, false);
      await f.page.waitForFunction(
        (target) => document.querySelector(target)?.textContent.includes("Waiting for Outlook"),
        {},
        confirm,
      );
      assert.deepEqual(f.posts, [
        {
          confirm: true,
          expectedVersion: ready.version,
          expectedRecipientEmail: ready.recipientEmail,
        },
      ]);
      await f.page.$eval(confirm, (button) => button.click());
      assert.equal(f.posts.length, 1);
      await f.release();
      await absent(f.page, confirm);
      await text(f.page, accepted, "Outlook accepted the meeting request");
      await text(
        f.page,
        accepted,
        "This does not confirm delivery, candidate acceptance, or a continuing reservation.",
      );
      await staysBlocked(f);
      await text(
        f.page,
        accepted,
        "This does not confirm delivery, candidate acceptance, or a continuing reservation.",
      );
    },
  },
  {
    name: "a native revision change closes open confirmation and requires fresh review",
    options: { outcome: "forbidden" },
    async run(f) {
      await reviewDetails(f);
      const next = { ...schedule, version: `v1_${"b".repeat(64)}`, durationMinutes: 60 };
      f.setStatus({ ...ready, version: next.version, durationMinutes: 60 });
      await f.snapshot(next);
      await absent(f.page, confirm);
      await absent(f.page, reload);
      await f.page.click(invite);
      await enabled(f.page, review);
      await text(f.page, details, "Duration: 60 minutes");
      await absent(f.page, confirm);
      assert.equal(f.posts.length, 0);
      await f.page.click(review);
      await enabled(f.page, confirm);
      await text(f.page, confirmationDialog, "60 minutes");
    },
  },
  ...[
    ["recipient", { recipientEmail: "replacement@example.invalid" }],
    ["revision", { version: `v1_${"b".repeat(64)}` }],
    ["instant", { scheduledAt: "2035-11-01T11:15:00.000Z" }],
    ["duration", { durationMinutes: 60 }],
    ["send authority", { status: "needs_review" }],
  ].map(([field, change]) => ({
    name: `a refreshed ${field} invalidates confirmation without sending`,
    options: { outcome: "forbidden" },
    async run(f) {
      await reviewDetails(f);
      f.setStatus({ ...ready, ...change });
      await f.focus();
      await absent(f.page, confirm);
      await enabled(f.page, reload);
      if (field === "recipient") {
        await text(f.page, details, change.recipientEmail);
        await enabled(f.page, review);
        await f.page.click(review);
        await enabled(f.page, confirm);
        await text(f.page, confirmationDialog, change.recipientEmail);
      } else {
        await enabled(f.page, review, false);
      }
      assert.equal(f.posts.length, 0);
    },
  })),
  ...["lost", "needs_review", "conflict"].map((outcome) => ({
    name: `${outcome} outcome stays blocked after stale not-sent reads, focus and reopen`,
    options: { outcome },
    async run(f) {
      await send(f);
      await f.release();
      await absent(f.page, confirm);
      await text(f.page, '[role="dialog"]', "Lexy will not retry automatically.");
      if (outcome !== "needs_review")
        await text(f.page, selector("text-invitation-error"), "Do not resend yet.");
      await absent(f.page, accepted);
      // Even a stale server read saying not_sent cannot undo an uncertain attempt.
      f.setStatus(ready);
      await staysBlocked(f);
      await text(f.page, '[role="dialog"]', "Lexy will not retry automatically.");
    },
  })),
  ...[
    ["mismatched revision", { version: `v1_${"c".repeat(64)}` }],
    ["mismatched time", { scheduledAt: "2035-11-01T11:15:00Z" }],
    ["mismatched duration", { durationMinutes: 30 }],
    ["malformed status", { recipientEmail: "not-an-address" }],
    ["accepted status", { status: "accepted" }],
    ["uncertain status", { status: "needs_review" }],
    ["past appointment", { scheduledAt: "2020-01-01T10:00:00Z" }],
  ].map(([label, change]) => ({
    name: `${label} cannot authorize a send`,
    options: { status: { ...ready, ...change }, outcome: "forbidden" },
    async run(f) {
      await f.page.waitForSelector(invite);
      await f.page.click(invite);
      await enabled(f.page, reload);
      await enabled(f.page, review, false);
      await absent(f.page, confirm);
      assert.equal(f.posts.length, 0);
    },
  })),
  {
    name: "unrecognized APIs, local endpoints and external providers are aborted by the harness",
    expectedViolationCount: 5,
    options: { outcome: "forbidden" },
    async run(f) {
      const attempts = await f.page.evaluate(async () => {
        const requests = [
          ["/api/auth/login", "POST"],
          ["/api/outlook-calendar/schedules/someone-else/invitation", "POST"],
          ["/unrecognized-local-endpoint", "GET"],
          ["https://graph.microsoft.com/v1.0/me/events", "POST"],
          ["https://login.microsoftonline.com/fixture/oauth2/v2.0/authorize", "GET"],
        ];
        return Promise.all(
          requests.map(async ([url, method]) => {
            try {
              await fetch(url, { method });
              return "escaped";
            } catch {
              return "blocked";
            }
          }),
        );
      });
      assert.deepEqual(attempts, Array(5).fill("blocked"));
      assert.equal(f.posts.length, 0);
    },
  },
];
