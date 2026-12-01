/** Read-only interpretation of persisted campaign state, not a provider lookup. */
export function campaignDeliveryEvidence(row: {
  state: string;
  reason: string | null;
  messageId: string | null;
  updatedAt: Date;
  sessionId?: string | null;
  inviteSentAt?: Date | null;
  auditMessageIds?: string[];
}) {
  const auditIds = (row.auditMessageIds ?? []).filter(
    (id) => id.trim() && !/^(sim-|demo-)/.test(id),
  );
  const ids = [...new Set([...auditIds, ...(row.messageId ? [row.messageId] : [])])];
  const conflicting = ids.length > 1;
  const acceptance =
    row.state === "simulated"
      ? "simulated"
      : !conflicting && ((row.state === "sent" && row.messageId) || auditIds.length)
        ? "recorded"
        : "unknown";
  return {
    acceptance,
    acceptanceSource:
      row.state === "simulated"
        ? ("simulated" as const)
        : conflicting
          ? ("conflicting" as const)
          : auditIds.length
            ? ("audit" as const)
            : acceptance === "recorded"
              ? ("recipient" as const)
              : ("unknown" as const),
    providerMessageId: conflicting ? null : (ids[0] ?? null),
    lastStateChangeAt: row.updatedAt,
    needsReview: row.state === "sending" || row.state === "review_required",
    delivery: "unverified" as const,
    // A sending claim is durable, but does not prove the provider was reached.
    attempt: ["sending", "review_required", "sent", "simulated"].includes(row.state)
      ? ("claimed" as const)
      : ("unknown" as const),
    sessionEvidence: row.sessionId ? ("recorded" as const) : ("unknown" as const),
    inviteSentAt: row.inviteSentAt ?? null,
    holdReason:
      row.state === "sending"
        ? "A durable invitation claim is recorded. Processing may still be in progress or interrupted. The claim cannot be released here."
        : row.state === "review_required"
          ? row.reason === "interrupted_attempt"
            ? "An unfinished attempt was held after interruption. The provider may have accepted the email before the interruption."
            : "The original attempt did not save a confirmed acceptance outcome on the recipient. It may already have been accepted by the provider. Review any matched evidence below; the hold remains unchanged."
          : null,
  };
}
