import { useState } from "react";
import {
  useControlCandidateWorkflowOffer,
  getGetCandidateWorkflowOfferQueryKey,
  type ControlledOffer,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { ErrorLine, errText, useIdempotency } from "./workflow-shared";

export function ReconciliationSummary({
  rec,
  id,
}: {
  rec: NonNullable<ControlledOffer["deliveryReconciliation"]>;
  id: string;
}) {
  return (
    <div
      className="rounded-md bg-muted p-2 text-xs [overflow-wrap:anywhere]"
      data-testid={`delivery-reconcile-result-${id}`}
    >
      <p className="font-medium">
        Latest delivery reconciliation: {rec.outcome.replace(/_/g, " ")} ·{" "}
        {new Date(rec.checkedAt).toLocaleString()} by {rec.checkedBy}
      </p>
      <p>Reason: {rec.reason}</p>
      {rec.evidenceReference && <p>Review reference: {rec.evidenceReference}</p>}
      {rec.deliveryAttemptId && (
        <p>
          Original attempt: {rec.deliveryAttemptId} · version {rec.version}
        </p>
      )}
      {!!rec.receiptIds?.length && <p>Server-corroborated message: {rec.receiptIds.join(", ")}</p>}
      {rec.outcome === "provider_accepted" && (
        <p>
          The provider accepted the original message. Inbox receipt, reading and candidate
          acceptance are not confirmed.
        </p>
      )}
      {rec.outcome === "confirmed_not_sent" && (
        <p>Historical non-delivery attestation; not independent provider evidence.</p>
      )}
      {rec.outcome === "uncertain" && (
        <p>
          Still uncertain. Missing evidence or a missing original response capability cannot unlock
          this offer. Do not resend.
        </p>
      )}
    </div>
  );
}

export function DeliveryReconcilePanel({
  wfId,
  jobId,
  offer,
  revision,
  canReconcile,
  onDone,
}: {
  wfId: string;
  jobId: string;
  offer: ControlledOffer;
  revision: number;
  canReconcile: boolean;
  onDone: () => void;
}) {
  const idem = useIdempotency();
  const queryClient = useQueryClient();
  const mutation = useControlCandidateWorkflowOffer({});
  const [snapshot, setSnapshot] = useState<{
    revision: number;
    offerId: string;
    version: number;
    attempt: string;
  } | null>(null);
  const [reason, setReason] = useState("");
  const [ack, setAck] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stale =
    !!snapshot &&
    (snapshot.revision !== revision ||
      snapshot.offerId !== offer.id ||
      snapshot.version !== offer.version ||
      snapshot.attempt !== offer.deliveryAttemptId);
  const canSubmit =
    !!snapshot &&
    !stale &&
    canReconcile &&
    !mutation.isPending &&
    reason.trim().length >= 10 &&
    ack;
  const reset = () => {
    setSnapshot(null);
    setReason("");
    setAck(false);
    setError(null);
  };
  const submit = () => {
    if (!snapshot || !canSubmit) return;
    mutation.mutate(
      {
        jobId,
        workflowId: wfId,
        data: {
          action: "reconcile_delivery",
          deliveryResolution: "check_provider",
          expectedRevision: snapshot.revision,
          offerId: snapshot.offerId,
          expectedVersion: snapshot.version,
          deliveryAttemptId: snapshot.attempt,
          acknowledgeReconciliation: true,
          reason: reason.trim(),
          idempotencyKey: idem.get(JSON.stringify([wfId, snapshot, reason.trim()])),
        },
      },
      {
        onSuccess: (saved) => {
          queryClient.setQueryData(getGetCandidateWorkflowOfferQueryKey(jobId, wfId), saved);
          idem.clear();
          reset();
          onDone();
        },
        onError: (e) => {
          setError(errText(e));
          setAck(false);
          onDone();
        },
      },
    );
  };
  return (
    <div
      className="space-y-2 rounded-md border border-destructive/40 p-2 text-xs"
      data-testid={`delivery-reconcile-${wfId}`}
    >
      <p className="text-sm font-medium">Reconcile the original delivery attempt</p>
      <p>
        This reads existing, attempt-bound server evidence only. It makes no provider call and sends
        nothing. A timeout, missing log, bounce or written attestation cannot release the original
        claim. Trustworthy acceptance evidence can activate only the original private response link.
        Unknown delivery stays held; ownership recovery stays blocked until delivery is reconciled.
      </p>
      {offer.deliveryReconciliation && (
        <ReconciliationSummary rec={offer.deliveryReconciliation} id={wfId} />
      )}
      {!offer.deliveryAttemptId ? (
        <p role="alert" data-testid={`delivery-reconcile-legacy-${wfId}`}>
          This legacy offer has no identifiable attempt. It stays held for investigation.
        </p>
      ) : !canReconcile ? (
        <p>
          Only the active designated owner, sender or this employer’s administrator can reconcile
          delivery.
        </p>
      ) : !snapshot ? (
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            reset();
            setSnapshot({
              revision,
              offerId: offer.id,
              version: offer.version,
              attempt: offer.deliveryAttemptId!,
            });
          }}
          data-testid={`reconcile-open-check-${wfId}`}
        >
          Review original attempt evidence
        </Button>
      ) : (
        <div className="space-y-2">
          <p className="[overflow-wrap:anywhere]">
            Version {snapshot.version} · attempt {snapshot.attempt} · recipient{" "}
            {offer.recipientEmail}
          </p>
          <label className="block space-y-1">
            <span>Written review reason (at least 10 characters)</span>
            <textarea
              rows={2}
              maxLength={4000}
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                setAck(false);
              }}
              className="w-full rounded-md border border-border bg-background p-2 text-sm"
              data-testid={`reconcile-reason-${wfId}`}
            />
          </label>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={ack}
              onChange={(e) => setAck(e.target.checked)}
              data-testid={`reconcile-check-confirm-${wfId}`}
            />
            <span>
              I confirm reconciliation of this exact version and original attempt using
              server-corroborated evidence. No claim is released and no new letter is sent.
            </span>
          </label>
          {stale && (
            <p role="alert" data-testid={`reconcile-stale-${wfId}`}>
              The offer changed. Discard and review the latest state.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={!canSubmit}
              onClick={submit}
              data-testid={`reconcile-submit-${wfId}`}
            >
              Confirm reconciliation
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={mutation.isPending}
              onClick={() => {
                reset();
                onDone();
              }}
              data-testid={`reconcile-discard-${wfId}`}
            >
              Discard and refetch
            </Button>
          </div>
        </div>
      )}
      <ErrorLine message={error} testId={`reconcile-error-${wfId}`} />
    </div>
  );
}
