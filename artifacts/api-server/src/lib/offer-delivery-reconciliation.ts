import type { ControlledOfferRecord } from "@workspace/db";
import type { ControlledOfferInput } from "@workspace/api-zod";
import { WorkflowConflict } from "./recruiting-workflows";

const messageId = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0 && !/^(sim-|demo-)/.test(value);

/** Receipts supplied here must be independently read by the server with exact
 * tenant/candidate/workflow/offer/version/attempt/recipient predicates.
 * A human's text is an explanation, never evidence of provider acceptance.
 */
export function reconcileOfferDelivery(
  offer: ControlledOfferRecord,
  input: ControlledOfferInput,
  auditMessageIds: unknown[],
  actorId: string,
  now: string,
): ControlledOfferRecord {
  if (
    !["sending", "send_uncertain"].includes(offer.status) ||
    offer.respondedAt ||
    !offer.deliveryStartedAt ||
    !offer.deliveryAttemptId ||
    input.deliveryAttemptId !== offer.deliveryAttemptId ||
    input.offerId !== offer.id ||
    input.expectedVersion !== offer.version
  )
    throw new WorkflowConflict(
      "The original offer version or attempt changed. Refresh; do not resend.",
    );
  if (input.deliveryResolution === "confirmed_not_sent")
    throw new WorkflowConflict(
      "Non-delivery attestations cannot release an original send claim. Do not resend.",
    );
  if (
    input.deliveryResolution !== "check_provider" ||
    input.acknowledgeReconciliation !== true ||
    (input.reason?.trim().length ?? 0) < 10
  )
    throw new WorkflowConflict(
      "Confirm review of the original attempt with a written reason. A claim cannot be released by a non-delivery attestation.",
      400,
    );
  const provider = offer.providerDelivery;
  const providerId =
    provider?.deliveryAttemptId === offer.deliveryAttemptId &&
    provider.provider === "ses" &&
    provider.events.length > 0
      ? provider.messageId
      : undefined;
  // A local deliveryReceiptId alone is not independent corroboration.
  const independent = [...new Set([...auditMessageIds, providerId].filter(messageId))];
  const all = [...new Set([...independent, offer.deliveryReceiptId].filter(messageId))];
  if (
    all.length > 1 ||
    offer.conflictingDeliveryReceiptIds?.length ||
    (provider && provider.deliveryAttemptId !== offer.deliveryAttemptId)
  )
    throw new WorkflowConflict(
      "Conflicting provider evidence requires investigation. No retry permitted.",
    );
  const receipt = independent[0];
  const resolved = Boolean(receipt && offer.tokenHash);
  return {
    ...offer,
    ...(resolved
      ? { status: "sent" as const, sentAt: offer.sentAt ?? now, deliveryReceiptId: receipt }
      : {}),
    deliveryReconciliation: {
      outcome: resolved ? "provider_accepted" : "uncertain",
      checkedAt: now,
      checkedBy: actorId,
      reason: input.reason!.trim(),
      ...(input.evidenceReference ? { evidenceReference: input.evidenceReference.trim() } : {}),
      offerId: offer.id,
      version: offer.version,
      deliveryAttemptId: offer.deliveryAttemptId,
      receiptIds: independent,
    },
  };
}
