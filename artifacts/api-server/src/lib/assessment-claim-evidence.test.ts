import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  reviewAssessmentClaims,
  interviewClaimFields,
  claimReviewSummary,
} from "./assessment-claim-evidence";

const review = (claim: string, answer = "I built payment APIs using TypeScript.") =>
  reviewAssessmentClaims(
    [["strengths", [claim]]],
    [{ questionId: "q-api", questionText: "Did you lead a Kubernetes migration?", answer }],
    "session-api",
  );

test("fabricated unquoted paraphrase remains unsupported, never inferred from a question", () => {
  const r = review("Led a Kubernetes migration with production ownership");
  assert.equal(r.claims[0].status, "unsupported");
  assert.deepEqual(r.claims[0].answers, []);
  assert.match(r.claims[0].explanation, /does not prove the claim false/);
});

test("valid paraphrase links actual answers but never claims semantic verification", () => {
  const r = review("The candidate developed payment APIs in TypeScript");
  assert.equal(r.claims[0].status, "unreviewed");
  assert.deepEqual(r.claims[0].answers, [
    {
      sessionId: "session-api",
      answerId: "session-api:answer:1",
      questionId: "q-api",
      answer: "I built payment APIs using TypeScript.",
    },
  ]);
  assert.match(r.claims[0].explanation, /has not been established/);
});

test("negated related answers are possible contradictions, not missing evidence", () => {
  const r = review(
    "Built payment APIs using TypeScript",
    "I have not built payment APIs using TypeScript.",
  );
  assert.equal(r.claims[0].status, "possible_contradiction");
  assert.equal(r.claims[0].answers.length, 1);
  assert.match(r.claims[0].explanation, /may be a contradiction/);
});

test("literal candidate wording is self-report, never independent verification", () => {
  const r = review("I built payment APIs using TypeScript.");
  assert.equal(r.claims[0].status, "candidate_statement");
  assert.match(r.claims[0].explanation, /not independently verified/);
});

test("missing capture, malformed answers, and missing source session fail closed", () => {
  for (const answers of [
    null,
    {},
    [],
    [{ questionText: "Built payment APIs", feedback: "Built payment APIs" }],
    [null, 4],
  ]) {
    assert.equal(
      reviewAssessmentClaims([["summary", "Built payment APIs"]], answers, "s").claims[0].status,
      "unsupported",
    );
  }
  assert.equal(
    reviewAssessmentClaims(
      [["summary", "Built payment APIs"]],
      [{ answer: "Built payment APIs" }],
      null,
    ).claims[0].answers.length,
    0,
  );
});

test("different wording and multilingual evidence stay uncertain rather than certified", () => {
  const r = review("Developed a billing service", "I implemented invoicing software.");
  assert.equal(r.claims[0].status, "unsupported");
  assert.match(r.claims[0].explanation, /multilingual support may be missed/);
  assert.equal(
    review("Designed payment services", "He diseñado servicios de pago.").claims[0].status,
    "unsupported",
  );
});

test("explicit interviewer and assistant rows cannot become candidate evidence", () => {
  for (const speaker of [
    { role: "interviewer" },
    { role: "assistant" },
    { speaker: "interviewer" },
  ]) {
    const r = reviewAssessmentClaims(
      [["summary", "Built payment APIs"]],
      [{ ...speaker, questionId: "q1", answer: "Built payment APIs" }],
      "s",
    );
    assert.equal(r.claims[0].status, "unsupported");
    assert.deepEqual(r.claims[0].answers, []);
  }
});

test("a possible contradiction always includes the conflicting answer among visible references", () => {
  const answers = Array.from({ length: 6 }, (_, i) => ({
    questionId: `q${i}`,
    answer:
      i === 5
        ? "I have not built payment APIs"
        : "I built payment APIs with TypeScript for billing",
  }));
  const r = reviewAssessmentClaims(
    [["summary", "Built payment APIs with TypeScript for billing"]],
    answers,
    "s",
  );
  assert.equal(r.claims[0].status, "possible_contradiction");
  assert.ok(r.claims[0].answers.some((a) => a.questionId === "q5"));
});

test("mixed narrative never becomes verified from a matching phrase", () => {
  const r = review("Built payment APIs using TypeScript and led a global team of fifty.");
  assert.equal(r.claims[0].status, "unreviewed");
});

test("positions remain accurate across missing answers; absent question IDs stay absent", () => {
  const r = reviewAssessmentClaims(
    [["summary", "Built payment APIs"]],
    [{ answer: "" }, { answer: "Built payment APIs" }],
    "s",
  );
  assert.equal(r.claims[0].answers[0].answerId, "s:answer:2");
  assert.equal(r.claims[0].answers[0].questionId, null);
});

test("projection preserves saved content and exposes all summary narratives to review", () => {
  const source = {
    recruiterSummary: "Built payment APIs",
    strengths: ["Built payment APIs"],
    weaknesses: ["No infrastructure evidence"],
    redFlags: ["Claimed global ownership"],
  };
  const before = JSON.stringify(source);
  const r = reviewAssessmentClaims(interviewClaimFields(source), [], "s");
  assert.equal(r.claims.length, 4);
  assert.equal(JSON.stringify(source), before);
  assert.match(claimReviewSummary(r), /4 without identified answer support/);
});

test("employer entry points derive evidence only after existing authorization", () => {
  const routes = readFileSync(new URL("../routes/interviews.ts", import.meta.url), "utf8");
  const summaryRoute = routes.slice(
    routes.indexOf('router.get("/interviews/:interviewId/summary"'),
    routes.indexOf('router.patch(\n  "/interviews/:interviewId/recruiter-comments"'),
  );
  assert.ok(
    summaryRoute.indexOf("staffCanReadInterviewSession") <
      summaryRoute.indexOf("reviewAssessmentClaims("),
  );
  assert.ok(
    summaryRoute.indexOf("INTERVIEW_STAFF_ROLES.includes") <
      summaryRoute.indexOf("reviewAssessmentClaims("),
  );
  const evaluation = readFileSync(new URL("./evaluation-synthesis.ts", import.meta.url), "utf8");
  assert.match(evaluation, /r\.session\.id === evidenceSessionId/);
  assert.match(evaluation, /r\.appJobId === jobId && r\.appCandidateId === candidateId/);
  const serialized = readFileSync(new URL("../routes/evaluations.ts", import.meta.url), "utf8");
  assert.match(
    serialized,
    /gatherEvaluationInputs\(row\.jobId, row\.candidateId, scope, sourceId\)/,
  );
  assert.match(serialized, /evaluationClaimReview\(\s*merged,\s*source\?\.session\.answers/);
});
