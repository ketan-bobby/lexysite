import assert from "node:assert/strict";
import { test, after } from "node:test";
import { pool, type ControlledOfferRecord } from "@workspace/db";
import type { ControlledOfferInput } from "@workspace/api-zod";
import { reconcileOfferDelivery } from "./offer-delivery-reconciliation";

const now = "2026-11-25T12:00:00.000Z";
const offer: ControlledOfferRecord = {
  id: "offer",
  version: 3,
  status: "send_uncertain",
  deliveryStartedAt: now,
  deliveryAttemptId: "original-attempt",
  tokenHash: "original-private-capability",
  createdAt: now,
  createdBy: "original-owner",
  approvedAt: now,
  approvedBy: "original-approver",
  recipientEmail: "fictional@example.invalid",
  testOnly: true,
  terms: {
    employerName: "Fictional",
    roleTitle: "Fixture",
    location: "Remote",
    amount: 100,
    currency: "USD",
    frequency: "annual",
    startDate: "2027-01-01",
    expiresAt: "2027-01-01T00:00:00Z",
    letter: "Fictional manual terms only.",
  },
};
const input: ControlledOfferInput = {
  action: "reconcile_delivery",
  deliveryResolution: "check_provider",
  offerId: offer.id,
  expectedVersion: offer.version,
  deliveryAttemptId: offer.deliveryAttemptId,
  expectedRevision: 10,
  idempotencyKey: "fixture",
  acknowledgeReconciliation: true,
  reason: "Reviewed the exact original attempt.",
};
test("silence, simulations and local receipt alone never release the claim", () => {
  for (const receipts of [[], ["sim-only"], ["demo-only"], [null, "", undefined]]) {
    const result = reconcileOfferDelivery(offer, input, receipts, "employer", now);
    const { deliveryReconciliation, ...unchanged } = result;
    assert.deepEqual(unchanged, offer);
    assert.equal(deliveryReconciliation?.outcome, "uncertain");
  }
  const localOnly = { ...offer, deliveryReceiptId: "local-only" };
  assert.equal(
    reconcileOfferDelivery(localOnly, input, [], "employer", now).status,
    "send_uncertain",
  );
  assert.equal(
    offer.deliveryReconciliation,
    undefined,
    "policy must not mutate the stored snapshot",
  );
});
test("independent acceptance activates only the original capability and preserves terms and authority", () => {
  for (const status of ["sending", "send_uncertain"] as const) {
    const result = reconcileOfferDelivery(
      { ...offer, status },
      input,
      ["real-receipt", "real-receipt"],
      "employer",
      now,
    );
    assert.equal(result.status, "sent");
    assert.equal(result.tokenHash, offer.tokenHash);
    assert.deepEqual(result.terms, offer.terms);
    assert.equal(result.approvedAt, offer.approvedAt);
    assert.equal(result.approvedBy, offer.approvedBy);
    assert.equal(result.deliveryStartedAt, offer.deliveryStartedAt);
    assert.equal(result.deliveryAttemptId, offer.deliveryAttemptId);
    assert.deepEqual(result.deliveryReconciliation?.receiptIds, ["real-receipt"]);
  }
  const { tokenHash: _, ...missingCapability } = offer;
  assert.equal(
    reconcileOfferDelivery(missingCapability, input, ["real-receipt"], "employer", now).status,
    "send_uncertain",
  );
});
test("stale, incomplete, responded and release requests fail closed", () => {
  for (const patch of [
    { offerId: "foreign" },
    { expectedVersion: 4 },
    { expectedVersion: undefined },
    { deliveryAttemptId: "other-attempt" },
    { acknowledgeReconciliation: false },
    { acknowledgeReconciliation: undefined },
    { reason: " ".repeat(20) },
    {
      deliveryResolution: "confirmed_not_sent" as const,
      acknowledgeNoDelivery: true,
      evidenceReference: "Human-written claims are not independent evidence.",
    },
  ])
    assert.throws(() =>
      reconcileOfferDelivery(offer, { ...input, ...patch }, ["receipt"], "employer", now),
    );
  for (const status of [
    "draft",
    "approved",
    "sent",
    "accepted",
    "declined",
    "withdrawn",
    "expired",
  ] as const)
    assert.throws(() =>
      reconcileOfferDelivery({ ...offer, status }, input, ["receipt"], "employer", now),
    );
  assert.throws(() =>
    reconcileOfferDelivery({ ...offer, respondedAt: now }, input, ["receipt"], "employer", now),
  );
});
test("conflicting independent evidence cannot be guessed or used to release a claim", () => {
  assert.throws(() =>
    reconcileOfferDelivery(
      { ...offer, conflictingDeliveryReceiptIds: ["contradictory-signed-receipt"] },
      input,
      ["receipt-a"],
      "employer",
      now,
    ),
  );
  assert.throws(() =>
    reconcileOfferDelivery(offer, input, ["receipt-a", "receipt-b"], "employer", now),
  );
  assert.throws(() =>
    reconcileOfferDelivery(
      { ...offer, deliveryReceiptId: "receipt-a" },
      input,
      ["receipt-b"],
      "employer",
      now,
    ),
  );
});
after(async () => {
  await pool.end();
});
