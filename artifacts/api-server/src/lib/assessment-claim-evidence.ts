/**
 * Read-only navigation aid, NOT a semantic verifier. No AI calls, hiring gates,
 * stored assessment mutations, or interviewer text enter this projection.
 */
export interface ClaimAnswerReference {
  sessionId: string;
  /** Stable position in the captured answers array; not an invented database ID. */
  answerId: string;
  questionId: string | null;
  answer: string;
}
export interface ClaimEvidence {
  claimId: string;
  field: string;
  claim: string;
  status: "candidate_statement" | "unreviewed" | "unsupported" | "possible_contradiction";
  explanation: string;
  answers: ClaimAnswerReference[];
}
export interface ClaimEvidenceReview {
  notice: string;
  claims: ClaimEvidence[];
}
export const CLAIM_REVIEW_NOTICE =
  "Answer links are navigation aids, not verified facts. Related wording does not establish support for a paraphrase. Missing support is not a contradiction. Possible contradictions need human review. No hiring decision or score is changed.";

const normalize = (text: string) =>
  text.normalize("NFKC").toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();
const ignored = new Set(
  "a an the candidate they their them he she his her i me my we our you your is was were be been are am and or of to in for with on at this that it as has have had did do does reported demonstrated experience skills strong good very can could would".split(
    " ",
  ),
);
const tokens = (text: string) =>
  new Set(
    (normalize(text).match(/[\p{L}\p{N}][\p{L}\p{N}+#.-]*/gu) ?? []).filter(
      (word) => word.length > 2 && !ignored.has(word),
    ),
  );
const negated = (text: string) =>
  /\b(no|not|never|without|cannot|can't|don't|didn't|haven't|hasn't|lacks?|unable)\b/i.test(
    normalize(text),
  );

export function reviewAssessmentClaims(
  fields: [string, unknown][],
  capturedAnswers: unknown,
  sessionId: string | null,
): ClaimEvidenceReview {
  const source =
    sessionId && Array.isArray(capturedAnswers)
      ? capturedAnswers.flatMap((a, index) => {
          if (!a || typeof a.answer !== "string" || !a.answer.trim()) return [];
          // Canonical saved answers have no speaker field. Explicit non-candidate
          // speakers in malformed/imported rows must never become candidate evidence.
          if (
            [a.role, a.speaker].some(
              (role) => role != null && role !== "candidate" && role !== "user",
            )
          )
            return [];
          return [
            {
              sessionId,
              answerId: `${sessionId}:answer:${index + 1}`,
              questionId: typeof a.questionId === "string" ? a.questionId : null,
              answer: a.answer,
            },
          ];
        })
      : [];
  const claims: ClaimEvidence[] = [];
  for (const [field, raw] of fields) {
    const values = Array.isArray(raw) ? raw : [raw];
    values.forEach((claim, index) => {
      if (typeof claim !== "string" || !claim.trim()) return;
      const words = tokens(claim);
      const ranked = source
        .map((answer) => {
          const answerWords = tokens(answer.answer);
          return {
            answer,
            overlap: [...words].filter((word) => answerWords.has(word)).length,
            conflict: negated(claim) !== negated(answer.answer),
            exact:
              normalize(claim).length >= 12 && normalize(answer.answer).includes(normalize(claim)),
          };
        })
        .filter((r) => r.exact || r.overlap >= 2)
        .sort(
          (a, b) =>
            Number(b.conflict) - Number(a.conflict) ||
            Number(b.exact) - Number(a.exact) ||
            b.overlap - a.overlap,
        );
      // Even literal overlap is not independent verification. A negated answer
      // can contain an affirmative claim verbatim, so test conflict first.
      const conflict = ranked.some((r) => r.conflict);
      const exact = ranked.some((r) => r.exact);
      const status: ClaimEvidence["status"] = conflict
        ? "possible_contradiction"
        : exact
          ? "candidate_statement"
          : ranked.length
            ? "unreviewed"
            : "unsupported";
      claims.push({
        claimId: `${field}:${index + 1}`,
        field,
        claim: claim.trim(),
        status,
        explanation:
          status === "possible_contradiction"
            ? "Related candidate wording differs in negation. This may be a contradiction or unrelated context; inspect the full answer."
            : status === "candidate_statement"
              ? "This text occurs in a captured candidate answer. It is self-reported, not independently verified, and context still matters."
              : status === "unreviewed"
                ? "Related candidate answers found; support for this paraphrase has not been established."
                : "No answer support identified by this limited wording check. This does not prove the claim false; semantic and multilingual support may be missed.",
        answers: ranked.slice(0, 3).map((r) => r.answer),
      });
    });
  }
  return { notice: CLAIM_REVIEW_NOTICE, claims };
}

export function interviewClaimFields(summary: {
  recruiterSummary?: unknown;
  strengths?: unknown;
  weaknesses?: unknown;
  redFlags?: unknown;
}): [string, unknown][] {
  return [
    ["recruiterSummary", summary.recruiterSummary],
    ["strengths", summary.strengths],
    ["weaknesses", summary.weaknesses],
    ["redFlags", summary.redFlags],
  ];
}

export function claimReviewSummary(review: ClaimEvidenceReview): string {
  const count = (status: ClaimEvidence["status"]) =>
    review.claims.filter((claim) => claim.status === status).length;
  return `Narrative answer review: ${count("unsupported")} without identified answer support, ${count("unreviewed")} unverified paraphrases, ${count("possible_contradiction")} possible contradictions, ${count("candidate_statement")} literal candidate statements (self-reported, not verified). Human review required; missing support does not prove contradiction.`;
}
