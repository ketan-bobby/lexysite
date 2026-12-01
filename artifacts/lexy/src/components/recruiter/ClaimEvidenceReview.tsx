import { CLAIM_STATUS_LABEL, type ClaimEvidenceReview as Review } from "@/lib/claim-evidence";

/** Employer-only callers supply the already-authorised server projection. */
export function ClaimEvidenceReview({
  review,
  unsaved = false,
}: {
  review?: Review;
  unsaved?: boolean;
}) {
  return (
    <section
      aria-label="Narrative answer evidence"
      className="rounded-lg border border-amber-500/30 p-4 space-y-3"
    >
      <h3 className="font-semibold">Narrative answer evidence</h3>
      <p className="text-sm text-muted-foreground">
        {review?.notice ??
          "Answer support is unavailable. These narrative claims have not been verified against captured candidate answers."}
      </p>
      {unsaved ? (
        <p role="status" className="text-sm">
          Save your edits to refresh claim evidence. The previous claim mapping is hidden while this
          report has unsaved changes.
        </p>
      ) : (
        review?.claims.map((claim) => (
          <details key={claim.claimId} className="rounded border p-3 text-sm">
            <summary className="cursor-pointer space-y-1">
              <span className="block font-medium">{CLAIM_STATUS_LABEL[claim.status]}</span>
              <span className="block">{claim.claim}</span>
            </summary>
            <p className="mt-3 text-muted-foreground">{claim.explanation}</p>
            <p className="mt-1 text-xs text-muted-foreground">Report field: {claim.field}</p>
            {claim.answers.map((answer) => (
              <blockquote
                key={answer.answerId}
                className="mt-3 border-l-2 pl-3 whitespace-pre-wrap break-words"
              >
                <p className="text-xs text-muted-foreground">
                  Candidate answer: {answer.answerId} · Question:{" "}
                  {answer.questionId ?? "ID not captured"}
                </p>
                <p>{answer.answer}</p>
              </blockquote>
            ))}
            {!claim.answers.length && (
              <p className="mt-2">
                No linked candidate answer. Missing support is not evidence of contradiction.
              </p>
            )}
          </details>
        ))
      )}
    </section>
  );
}
