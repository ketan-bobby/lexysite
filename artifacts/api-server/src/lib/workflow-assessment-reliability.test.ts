import assert from "node:assert/strict";
import { test } from "node:test";
import { savedInterviewReliability, assessmentReviewNote } from "./workflow-assessment-reliability";
import { interviewEvaluationWarning } from "./interview-turn-policy";

const answers = [{ answer: "I built SQL queries.", score: 46 }];
const assessment = {
  overallScore: 46,
  recommendation: "yes",
  recruiterSummary: "Candidate described SQL queries.",
  strengths: ['Candidate said "I built SQL queries."'],
  weaknesses: [],
  redFlags: [],
};

test("saved evidence audit never manufactures grades or mutates historical output", () => {
  const before = JSON.stringify([assessment, answers]);
  assert.equal(savedInterviewReliability(assessment, answers).qualifies, true);
  assert.match(interviewEvaluationWarning(46, "yes", answers, 1)!, /human decision/);
  assert.equal(JSON.stringify([assessment, answers]), before);
});

test("empty, malformed, ungraded, unsupported and missing assessments cannot qualify", () => {
  for (const raw of [
    null,
    {},
    [],
    [null],
    [{ score: 99 }],
    [{ answer: " ", score: 99 }],
    [{ answer: "Captured answer", score: null }],
  ]) {
    assert.equal(savedInterviewReliability(assessment, raw).qualifies, false);
  }
  for (const patch of [
    { overallScore: 101 },
    { overallScore: "46" },
    { recommendation: "unknown" },
    { recruiterSummary: "" },
    { recruiterSummary: 'Candidate said "I led 50 engineers".' },
    { strengths: ['Candidate said "I led 50 engineers".'] },
  ]) {
    assert.equal(savedInterviewReliability({ ...assessment, ...patch }, answers).qualifies, false);
  }
  assert.match(savedInterviewReliability(null, answers).warning!, /no saved assessment/);
});

test("genuine zero is evidence, not a missing grade; partial and contradictory evidence need review", () => {
  const zero = [{ answer: "I don't know.", score: 0 }];
  assert.equal(
    savedInterviewReliability(
      {
        ...assessment,
        overallScore: 0,
        recommendation: "no",
        strengths: [],
      },
      zero,
    ).qualifies,
    true,
  );
  assert.match(interviewEvaluationWarning(46, "yes", answers, 5)!, /Only 1 of 5/);
  assert.match(interviewEvaluationWarning(99, "maybe", answers, 1)!, /differs/);
});

test("source limitations persist in human review notes; manual completion is not certification", () => {
  assert.match(
    assessmentReviewNote("evaluation_review", "Reviewed carefully"),
    /Manual observation only — not a verified saved assessment/,
  );
  assert.match(
    assessmentReviewNote("ai_interview", "Reviewed", "No usable grades"),
    /Source limitations at review: No usable grades/,
  );
  assert.equal(assessmentReviewNote("engagement", "Positive reply"), "Positive reply");
});
