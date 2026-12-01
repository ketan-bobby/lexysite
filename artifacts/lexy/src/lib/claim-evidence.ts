import type { ClaimEvidenceReview } from "@workspace/api-client-react";

export type { ClaimEvidenceReview } from "@workspace/api-client-react";

export const CLAIM_STATUS_LABEL = {
  candidate_statement: "Candidate wording — not verified",
  unreviewed: "Unverified paraphrase — related answers",
  unsupported: "Unsupported — no answer support identified",
  possible_contradiction: "Possible contradiction — review context",
} as const;

/** Both PDF surfaces retain the same uncertainty and exact answer references. */
export function claimEvidencePdfLines(review?: ClaimEvidenceReview): string[] {
  if (!review)
    return [
      "Narrative answer support is unavailable. Claims have not been verified against captured candidate answers.",
    ];
  return [
    review.notice,
    ...review.claims.flatMap((claim) => [
      `${claim.field}: ${claim.claim}`,
      `${CLAIM_STATUS_LABEL[claim.status]}. ${claim.explanation}`,
      ...claim.answers.map(
        (answer) =>
          `Candidate answer ${answer.answerId}; question ${answer.questionId ?? "ID not captured"}; session ${answer.sessionId}: ${answer.answer}`,
      ),
    ]),
  ];
}
