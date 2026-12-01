import assert from "node:assert/strict";
import { actor, initialStatus, schedule, tid } from "./harness.mjs";

const review = tid("button-review-invitation");
const confirm = tid("button-confirm-send-invitation");
const reload = tid("button-reload-invitation");
const accepted = tid("text-invitation-accepted");
const details = tid("text-invitation-details");
const disabled = (page, selector, value = true) =>
  page.waitForFunction((s, v) => document.querySelector(s)?.disabled === v, {}, selector, value);
const absent = (page, selector) =>
  page.waitForFunction((s) => !document.querySelector(s), {}, selector);
async function open(f) {
  await f.page.locator(tid(`button-candidate-invitation-${schedule.id}`)).click();
  await f.page.waitForSelector(details, { visible: true });
  await disabled(f.page, review, false);
}
async function approve(f) {
  await f.page.locator(review).click();
  await f.page.waitForSelector(confirm, { visible: true });
  const text = await f.page.$eval(confirm, (el) => el.closest('[role="dialog"]').textContent);
  assert.match(text, /candidate@example.invalid/);
  assert.match(text, /2035/);
  assert.match(text, /60 minutes/);
}

export const candidateScenarios = [
  {
    name: "candidate invitation reads, cancelled review and clock ticks never send",
    async run(f) {
      await open(f);
      await approve(f);
      await f.page.keyboard.press("Escape");
      await absent(f.page, confirm);
      await f.page.evaluate(() => window.fixture.advanceClock(10_000));
      assert.equal(f.posts.length, 0);
    },
  },
  {
    name: "candidate invitation double-click sends once and persists after reload on mobile",
    options: { allowSend: true, width: 390 },
    async run(f) {
      await open(f);
      await approve(f);
      const release = f.holdSend();
      await f.page.$eval(confirm, (el) => {
        el.click();
        el.click();
      });
      await disabled(f.page, confirm);
      await f.page.waitForFunction(
        (s) => document.querySelector(s)?.textContent.includes("Waiting"),
        {},
        confirm,
      );
      assert.equal(f.posts.length, 1);
      assert.deepEqual(f.posts[0], {
        confirm: true,
        expectedVersion: schedule.version,
        expectedRecipientEmail: initialStatus.recipientEmail,
      });
      release();
      await f.page.waitForSelector(accepted);
      assert.match(
        await f.page.$eval(accepted, (el) => el.textContent),
        /does not confirm delivery, candidate acceptance/,
      );
      assert.equal(
        await f.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
      );
      await f.reload();
      await f.page.locator(tid(`button-candidate-invitation-${schedule.id}`)).click();
      await f.page.waitForSelector(accepted);
      await disabled(f.page, review);
      assert.equal(f.posts.length, 1);
    },
  },
  ...["ambiguous", "recipient_mismatch", "not_accepted"].map((outcome) => ({
    name: `candidate invitation ${outcome} blocks resend and recovers only by reads`,
    options: { allowSend: true, outcome },
    async run(f) {
      await open(f);
      await approve(f);
      await f.page.locator(confirm).click();
      await absent(f.page, confirm);
      await absent(f.page, accepted);
      await disabled(f.page, review);
      assert.equal(f.posts.length, 1);
      await f.page.locator(reload).click();
      if (outcome !== "not_accepted") await f.page.waitForSelector(accepted);
      await disabled(f.page, review);
      assert.equal(f.posts.length, 1);
    },
  })),
  {
    name: "candidate invitation failed refresh clears approval and requires deliberate re-review",
    async run(f) {
      await open(f);
      await approve(f);
      f.failNextRead(503);
      await f.page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await absent(f.page, confirm);
      await f.page.waitForSelector(tid("text-invitation-error"));
      await absent(f.page, details);
      await disabled(f.page, review);
      await f.page.locator(reload).click();
      await disabled(f.page, review, false);
      await absent(f.page, confirm);
      assert.equal(f.posts.length, 0);
    },
  },
  {
    name: "candidate invitation changed recipient, actor and expired time clear review",
    async run(f) {
      await open(f);
      await approve(f);
      f.snapshot({ ...initialStatus, recipientEmail: "replacement@example.invalid" });
      await f.page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await absent(f.page, confirm);
      await disabled(f.page, review, false);
      assert.match(await f.page.$eval(details, (el) => el.textContent), /replacement/);
      await f.page.locator(review).click();
      await f.page.waitForSelector(confirm);
      await f.switchActor({ ...actor, id: "replacement-staff" });
      await absent(f.page, confirm);
      await absent(f.page, details);
      await f.page.locator(tid(`button-candidate-invitation-${schedule.id}`)).click();
      await disabled(f.page, review, false);
      await f.page.locator(review).click();
      await f.page.waitForSelector(confirm);
      await f.page.evaluate(() =>
        window.fixture.advanceClock(Date.parse("2036-01-01") - Date.now()),
      );
      await absent(f.page, confirm);
      await disabled(f.page, review);
      assert.equal(f.posts.length, 0);
    },
  },
];
