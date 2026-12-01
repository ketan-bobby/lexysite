import test from "node:test";
import assert from "node:assert/strict";
import { readOperation, sameReview } from "./google-invitation-operation-state";
import type { InvitationSchedule } from "./outlook-invitation-state";

const schedule = {
  id: "synthetic",
  status: "rescheduled",
  scheduledAt: "2030-12-01T10:00:00.000Z",
} as InvitationSchedule;
const view = {
  provider: "google",
  scheduleId: schedule.id,
  version: "synthetic-version",
  connectionRevision: "current-grant",
  kind: "reschedule",
  status: "ready",
  recipientEmail: "candidate@example.invalid",
  organizerEmail: "staff@example.invalid",
  panelRecipientEmails: ["member@example.invalid"],
  previousStart: "2030-12-01T09:00:00.000Z",
  previousEnd: "2030-12-01T09:30:00.000Z",
  targetStart: schedule.scheduledAt,
  targetEnd: "2030-12-01T10:30:00.000Z",
  sourceEtag: '"synthetic"',
  approvalToken: "gc_" + "a".repeat(64),
  reviewExpiresAt: "2030-12-01T08:00:00.000Z",
  operationId: null,
  acceptedAt: null,
  meetUrl: "https://meet.google.com/abc-defg-hij",
  deliveryConfirmed: false,
};
test("Reviewed panel recipients remain visible and any roster change invalidates approval", () => {
  const reviewed = readOperation(view, schedule);
  assert.deepEqual(reviewed.panelRecipientEmails, view.panelRecipientEmails);
  assert.equal(sameReview(reviewed, readOperation({ ...view }, schedule)), true);
  assert.equal(
    sameReview(
      reviewed,
      readOperation(
        {
          ...view,
          panelRecipientEmails: ["different@example.invalid"],
        },
        schedule,
      ),
    ),
    false,
  );
  for (const panelRecipientEmails of [
    ["member@example.invalid", "MEMBER@example.invalid"],
    [view.recipientEmail],
    [view.organizerEmail],
    ["invalid"],
    null,
    Array.from({ length: 6 }, (_, i) => `member-${i}@example.invalid`),
  ])
    assert.throws(() => readOperation({ ...view, panelRecipientEmails }, schedule));
});
