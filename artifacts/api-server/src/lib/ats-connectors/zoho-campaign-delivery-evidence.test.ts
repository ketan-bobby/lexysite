import assert from "node:assert/strict";
import test from "node:test";
import { campaignDeliveryEvidence } from "./zoho-campaign-delivery-evidence";

test("delivery evidence never treats claims, missing receipts or simulations as delivery", () => {
  const updatedAt = new Date("2026-11-02T00:00:00Z");
  const base = { reason: null, messageId: null, updatedAt };
  for (const state of ["sending", "review_required", "preparing", "sent", "blocked"]) {
    const result = campaignDeliveryEvidence({ ...base, state });
    assert.equal(result.acceptance, "unknown");
    assert.equal(result.delivery, "unverified");
    assert.equal(result.needsReview, ["sending", "review_required"].includes(state));
    assert.equal(result.lastStateChangeAt, updatedAt);
    assert.equal(result.sessionEvidence, "unknown");
    assert.equal(result.inviteSentAt, null);
    assert.equal(
      result.attempt,
      ["sending", "review_required", "sent"].includes(state) ? "claimed" : "unknown",
    );
    assert.equal(typeof result.holdReason, result.needsReview ? "string" : "object");
  }
  for (const reason of ["interrupted_attempt", "delivery_uncertain"]) {
    const result = campaignDeliveryEvidence({
      ...base,
      state: "review_required",
      reason,
      messageId: "unconfirmed-reference",
    });
    assert.equal(result.acceptance, "unknown");
    assert.equal(result.providerMessageId, "unconfirmed-reference");
    assert.equal(result.needsReview, true);
  }
  assert.equal(
    campaignDeliveryEvidence({ ...base, state: "simulated", messageId: "fake" }).acceptance,
    "simulated",
  );
  const accepted = campaignDeliveryEvidence({ ...base, state: "sent", messageId: "receipt" });
  assert.equal(accepted.acceptance, "recorded");
  assert.equal(accepted.delivery, "unverified");
});

test("a saved session and invite timestamp are evidence, not proof of acceptance or delivery", () => {
  const now = new Date("2026-11-28T00:00:00Z");
  const result = campaignDeliveryEvidence({
    state: "review_required",
    reason: "interrupted_attempt",
    messageId: null,
    updatedAt: now,
    sessionId: "verified-session",
    inviteSentAt: now,
  });
  assert.equal(result.sessionEvidence, "recorded");
  assert.equal(result.inviteSentAt, now);
  assert.equal(result.acceptance, "unknown");
  assert.equal(result.delivery, "unverified");
  assert.match(result.holdReason!, /may have accepted/);
});

test("matched audit acceptance never clears a hold; conflicting references stay unknown", () => {
  const row = {
    state: "review_required",
    reason: "delivery_uncertain",
    messageId: null,
    updatedAt: new Date(),
    sessionId: "verified",
  };
  const known = campaignDeliveryEvidence({ ...row, auditMessageIds: ["receipt", "receipt"] });
  assert.equal(known.acceptance, "recorded");
  assert.equal(known.acceptanceSource, "audit");
  assert.equal(known.providerMessageId, "receipt");
  assert.equal(known.needsReview, true);
  assert.equal(known.delivery, "unverified");
  for (const auditMessageIds of [["a", "b"], ["a"]]) {
    const conflict = campaignDeliveryEvidence({ ...row, messageId: "different", auditMessageIds });
    assert.equal(conflict.acceptance, "unknown");
    assert.equal(conflict.acceptanceSource, "conflicting");
    assert.equal(conflict.providerMessageId, null);
  }
  for (const auditMessageIds of [[], ["sim-1"], ["demo-1"], [" "]]) {
    assert.equal(campaignDeliveryEvidence({ ...row, auditMessageIds }).acceptance, "unknown");
  }
});
