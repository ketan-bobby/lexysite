/**
 * Read-only, no HTTP/provider imports. Defaults to the retained session documented
 * in docs/qa/controlled-interview-completion-2026-10-09.json. Outputs no candidate
 * text, contact details, coaching data or authentication. Never repairs evidence.
 */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pool } from "@workspace/db";
import { savedInterviewReliability } from "../src/lib/workflow-assessment-reliability";
import {
  interviewEvaluationWarning,
  isValidInterviewScore,
} from "../src/lib/interview-turn-policy";

const retained = JSON.parse(
  await readFile(
    new URL("../../../docs/qa/controlled-interview-completion-2026-10-09.json", import.meta.url),
    "utf8",
  ),
);
const client = await pool.connect();
try {
  await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
  await client.query("SET LOCAL statement_timeout = '10s'");
  const { rows } = await client.query(
    `
    SELECT s.status, s.answers, s.total_questions, s.completed_at,
      a.overall_score, a.recommendation, a.recruiter_summary, a.strengths, a.weaknesses, a.red_flags,
      a.transcript AS summary_transcript,
      a.id AS assessment_id, s.id AS session_id, s.tenant_id, p.job_id, s.candidate_id
    FROM interview_sessions s JOIN interview_plans p ON p.id=s.plan_id AND p.tenant_id=s.tenant_id
    LEFT JOIN interview_summaries a ON a.interview_session_id=s.id
    WHERE s.id=$1`,
    [retained.sessionId],
  );
  if (rows.length !== 1)
    throw new Error("Retained interview unavailable here; do not substitute another interview.");
  const s = rows[0];
  const { rows: workflows } = await client.query(
    `
    SELECT w.status, w.steps, c.verification_status,
      c.verification_result->'syntheticFixture'->>'kind' AS fixture_kind
    FROM recruiting_workflows w JOIN candidates c ON c.id=w.candidate_id
    WHERE w.tenant_id=$1 AND w.job_id=$2 AND w.candidate_id=$3`,
    [s.tenant_id, s.job_id, s.candidate_id],
  );
  const { rows: screens } = await client.query(
    `
    SELECT raw_data FROM sourced_candidates
    WHERE tenant_id=$1 AND normalized_candidate_id=$2 AND raw_data->>'jobId'=$3`,
    [s.tenant_id, s.candidate_id, s.job_id],
  );
  const assessment = s.assessment_id
    ? {
        overallScore: s.overall_score,
        recommendation: s.recommendation,
        recruiterSummary: s.recruiter_summary,
        strengths: s.strengths,
        weaknesses: s.weaknesses,
        redFlags: s.red_flags,
      }
    : null;
  const { rows: auditSnapshots } = await client.query(
    `
    SELECT input_hash, snapshot FROM ai_decision_log
    WHERE tenant_id=$1 AND job_id=$2 AND candidate_id=$3
      AND decision_type='interview_assessment'
    ORDER BY created_at DESC LIMIT 20`,
    [s.tenant_id, s.job_id, s.candidate_id],
  );
  const { rows: evaluations } = await client.query(
    `
    SELECT ai_content->'evidenceBasis'->'provenance' AS provenance,
      jsonb_array_length(CASE WHEN jsonb_typeof(ai_content->'assessmentQualityWarnings')='array'
        THEN ai_content->'assessmentQualityWarnings' ELSE '[]'::jsonb END) AS quality_warning_count
    FROM candidate_evaluations WHERE tenant_id=$1 AND job_id=$2 AND candidate_id=$3`,
    [s.tenant_id, s.job_id, s.candidate_id],
  );
  const answers = Array.isArray(s.answers)
    ? s.answers.filter((a: any) => a && typeof a === "object")
    : [];
  const report = {
    readOnly: true,
    source: "retained documented job interview in the current database, not a new live run",
    status: s.status,
    expected: s.total_questions,
    captured: answers.filter((a: any) => typeof a.answer === "string" && a.answer.trim()).length,
    graded: answers.filter(
      (a: any) => typeof a.answer === "string" && a.answer.trim() && isValidInterviewScore(a.score),
    ).length,
    score: s.overall_score,
    recommendation: s.recommendation,
    reliability: savedInterviewReliability(assessment, s.answers),
    scoreWarning: interviewEvaluationWarning(
      s.overall_score,
      s.recommendation,
      answers,
      s.total_questions,
    ),
    snapshotFingerprint: createHash("sha256")
      .update(JSON.stringify([assessment, s.answers]))
      .digest("hex"),
    sourceRows: screens.length,
    jobBoundScreenResults: screens.filter(
      (r: any) =>
        r.raw_data?.screeningEvidence?.jobId === s.job_id &&
        r.raw_data?.screeningEvidence?.candidateId === s.candidate_id &&
        !!r.raw_data?.screeningResult,
    ).length,
    savedSummaryAnswerSnapshot: {
      present: Array.isArray(s.summary_transcript) && s.summary_transcript.length > 0,
      agreesWithCapturedAnswers:
        Array.isArray(s.summary_transcript) &&
        s.summary_transcript.length === answers.length &&
        s.summary_transcript.every(
          (a: any, i: number) => a?.answer === answers[i]?.answer && a?.score === answers[i]?.score,
        ),
    },
    scopedAuditSnapshots: auditSnapshots.map((r: any) => ({
      inputHashPresent: typeof r.input_hash === "string" && r.input_hash.length === 64,
      outputAgrees:
        r.snapshot?.output?.overallScore === s.overall_score &&
        r.snapshot?.output?.recommendation === s.recommendation,
      fullTranscriptRetained: typeof r.snapshot?.transcript === "string",
      sessionBound: r.snapshot?.sessionId === s.session_id,
    })),
    employerEvaluations: evaluations.map((e: any) => ({
      jobBoundProvenance:
        e.provenance?.kind === "job_bound_evaluation_v1" &&
        e.provenance?.jobId === s.job_id &&
        e.provenance?.candidateId === s.candidate_id,
      savedQualityWarningCount: e.quality_warning_count,
    })),
    workflows: workflows.map((w: any) => ({
      status: w.status,
      fixtureKind: w.fixture_kind,
      identityStatus: w.verification_status,
      steps: w.steps.map((step: any) => ({
        key: step.key,
        status: step.status,
        savedSourceReviewBound: /Reviewed saved source .* \[[a-f0-9]{64}\]/.test(
          step.evidence ?? "",
        ),
        testOnlyDecision: step.humanDecision?.testOnly ?? null,
      })),
    })),
    limits:
      "Input snapshot/narrative truth and independent identity require human corroboration. No paid calls or historical writes.",
  };
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  await client.query("ROLLBACK");
} finally {
  client.release();
  await pool.end();
}
