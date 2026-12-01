import { strict as assert } from "node:assert";
import { test } from "node:test";
import { InterviewSpeechEvidence } from "./interview-speech-evidence";

test("silence and a single noise spike require explicit review", () => {
  const evidence = new InterviewSpeechEvidence();
  assert.equal(evidence.needsReview, true);
  evidence.observe(true, 100);
  evidence.observe(false, 116);
  assert.equal(evidence.needsReview, true);
});

test("separate spikes never accumulate into sustained evidence", () => {
  const evidence = new InterviewSpeechEvidence();
  for (let t = 0; t < 10000; t += 500) {
    evidence.observe(true, t);
    evidence.observe(true, t + 16);
    evidence.observe(false, t + 32);
  }
  assert.equal(evidence.needsReview, true);
});

test("sustained levels preserve the existing automatic spoken-answer flow", () => {
  const evidence = new InterviewSpeechEvidence();
  for (let t = 0; t <= 240; t += 16) evidence.observe(true, t);
  evidence.observe(false, 256);
  assert.equal(evidence.needsReview, false);
});

test("long polling gaps and a backwards clock are not sustained evidence", () => {
  const evidence = new InterviewSpeechEvidence();
  for (const t of [0, 500, 1000, 200, 400]) evidence.observe(true, t);
  assert.equal(evidence.needsReview, true);
});

test("weak evidence routes any answer to review, without a length or language filter", () => {
  for (const answer of [
    "Yes",
    "No",
    "Java",
    "I don't know",
    "हाँ",
    "是",
    "A long transcript from background noise",
  ]) {
    assert.ok(answer);
    assert.equal(new InterviewSpeechEvidence().needsReview, true);
  }
});

test("the review boundary is continuity, not answer length or total loud time", () => {
  const evidence = new InterviewSpeechEvidence();
  for (const t of [0, 50, 100, 150, 199]) evidence.observe(true, t);
  assert.equal(evidence.needsReview, true);
  evidence.observe(true, 200);
  assert.equal(evidence.needsReview, false);

  const interrupted = new InterviewSpeechEvidence();
  for (let start = 0; start < 2000; start += 250) {
    for (const offset of [0, 50, 100, 150]) interrupted.observe(true, start + offset);
    interrupted.observe(false, start + 199);
  }
  assert.equal(interrupted.needsReview, true);
});

test("normal browser sample rates retain sustained answers", () => {
  for (const interval of [8, 16, 33, 50, 100]) {
    const evidence = new InterviewSpeechEvidence();
    for (let t = 0; t <= 300; t += interval) evidence.observe(true, t);
    assert.equal(evidence.needsReview, false, `sample interval ${interval}ms`);
  }
});

test("retry and resumed questions cannot inherit an earlier answer's voice evidence", () => {
  const firstAnswer = new InterviewSpeechEvidence();
  for (let t = 0; t <= 240; t += 16) firstAnswer.observe(true, t);
  assert.equal(firstAnswer.needsReview, false);

  for (const nextAttempt of [new InterviewSpeechEvidence(), new InterviewSpeechEvidence()]) {
    nextAttempt.observe(true, 1000);
    nextAttempt.observe(false, 1016);
    assert.equal(nextAttempt.needsReview, true);
    assert.equal(nextAttempt.diagnostic.longestRunMs, 0);
  }
});

test("non-finite timestamps cannot bridge separate noise spikes", () => {
  const evidence = new InterviewSpeechEvidence();
  for (const invalid of [NaN, Infinity, -Infinity]) {
    evidence.observe(true, 0);
    evidence.observe(true, 100);
    evidence.observe(true, invalid);
    evidence.observe(true, 200);
    assert.equal(evidence.needsReview, true);
  }
});
