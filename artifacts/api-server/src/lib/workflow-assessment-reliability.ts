import { resolveInterviewSummary } from "./interview-summary-result";
import { isValidInterviewScore } from "./interview-turn-policy";

/** Audit saved evidence only. Never regrade, rewrite or call an assessor. */
export function savedInterviewReliability(
  assessment: {
    overallScore: unknown;
    recommendation: unknown;
    recruiterSummary: unknown;
    strengths?: unknown;
    weaknesses?: unknown;
    redFlags?: unknown;
  } | null,
  rawAnswers: unknown,
) {
  const answers = Array.isArray(rawAnswers)
    ? rawAnswers.filter(
        (a): a is { answer: string; score?: unknown } =>
          !!a && typeof a === "object" && typeof a.answer === "string" && !!a.answer.trim(),
      )
    : [];
  const graded = answers.filter((a) => isValidInterviewScore(a.score)).length;
  if (!assessment)
    return {
      qualifies: false,
      warning:
        "Completed interview has no saved assessment. Completion is not assessment approval.",
    };
  try {
    const supported = resolveInterviewSummary(
      assessment,
      answers,
      answers.map((a) => a.answer).join("\n"),
    );
    const unsupported = (["strengths", "weaknesses", "redFlags"] as const).some(
      (key) =>
        Array.isArray(assessment[key]) &&
        (assessment[key] as unknown[]).length !== supported[key].length,
    );
    if (!isValidInterviewScore(assessment.overallScore) || !graded || unsupported)
      throw new Error("Unsupported evidence");
    return { qualifies: true, warning: null };
  } catch {
    return {
      qualifies: false,
      warning:
        "Saved assessment lacks usable graded candidate answers, a valid score/recommendation, or a supported narrative. Human evidence review is required; missing evidence is not poor performance.",
    };
  }
}

/** Warnings remain attached to the review record; a human choice does not certify AI accuracy. */
export function assessmentReviewNote(stepKey: string, note: string, selectedSummary?: string) {
  if (!["screening", "ai_interview", "human_interview", "evaluation_review"].includes(stepKey))
    return note;
  return selectedSummary
    ? `${note}\nSource limitations at review: ${selectedSummary}`
    : `Manual observation only — not a verified saved assessment. ${note}`;
}
