import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { claimEvidencePdfLines, type ClaimEvidenceReview } from "./claim-evidence";

test("PDF text retains uncertainty, claims and exact answer/question references", () => {
  const review: ClaimEvidenceReview = {
    notice: "Navigation aids are not verified facts",
    claims: [
      {
        claimId: "summary:1",
        field: "summary",
        claim: "Built payment APIs",
        status: "unreviewed",
        explanation: "Support not established",
        answers: [
          {
            sessionId: "s1",
            answerId: "s1:answer:1",
            questionId: "q1",
            answer: "I built payment APIs",
          },
        ],
      },
      {
        claimId: "summary:2",
        field: "summary",
        claim: "Led Kubernetes migrations",
        status: "unsupported",
        explanation: "Missing support is not contradiction",
        answers: [],
      },
    ],
  };
  const text = claimEvidencePdfLines(review).join("\n");
  for (const expected of [
    "not verified facts",
    "Support not established",
    "s1:answer:1",
    "question q1",
    "I built payment APIs",
    "Unsupported",
    "Missing support is not contradiction",
  ]) {
    assert.ok(text.includes(expected), expected);
  }
  assert.match(claimEvidencePdfLines().join(" "), /unavailable.*not been verified/);
});

test("both PDFs render claim review and the editor hides stale mappings until save", () => {
  for (const path of ["./interview-report-pdf.ts", "./evaluation-report-pdf.ts"]) {
    assert.match(readFileSync(new URL(path, import.meta.url), "utf8"), /claimEvidencePdfLines\(/);
  }
  const component = readFileSync(
    new URL("../components/recruiter/ClaimEvidenceReview.tsx", import.meta.url),
    "utf8",
  );
  assert.match(component, /<details/);
  assert.match(component, /unsaved \?/);
  assert.match(component, /claim\.answers\.map/);
});
