import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pickSourcedRowForSession, type SourcedCandidateRowLike } from "./interview-sourced-match";

const PRE_COMPLETION = [
  "sourced",
  "applied",
  "screening",
  "verification",
  "shortlisted",
  "phone_screen",
  "assessment",
  "interview_scheduled",
  "interview",
];

function row(
  id: string,
  rawData: Record<string, unknown>,
  tenantId = "tenant-1",
  normalizedCandidateId = "cand-1",
): SourcedCandidateRowLike {
  return { id, tenantId, normalizedCandidateId, rawData };
}

describe("pickSourcedRowForSession", () => {
  it("picks the current job's sourced row when the candidate has an older row on another job", () => {
    const olderJobRow = row("sc-old", {
      jobId: "job-old",
      stage: "interview_completed",
      interviewSessionId: "sess-old",
    });
    const currentJobRow = row("sc-new", {
      jobId: "job-new",
      stage: "interview_scheduled",
      interviewSessionId: "sess-new",
    });

    // Even if the older row comes first in the result set, the new session's row wins.
    const picked = pickSourcedRowForSession([olderJobRow, currentJobRow], {
      sessionId: "sess-new",
      candidateId: "cand-1",
      jobId: "job-new",
      tenantId: "tenant-1",
      preCompletionStages: PRE_COMPLETION,
    });

    assert.equal(picked?.id, "sc-new");
  });

  it("matches by jobId when interviewSessionId is not stamped on rawData", () => {
    const olderJobRow = row("sc-old", { jobId: "job-old", stage: "hired" });
    const currentJobRow = row("sc-new", { jobId: "job-new", stage: "interview_scheduled" });

    const picked = pickSourcedRowForSession([olderJobRow, currentJobRow], {
      sessionId: "sess-new",
      candidateId: "cand-1",
      jobId: "job-new",
      tenantId: "tenant-1",
      preCompletionStages: PRE_COMPLETION,
    });

    assert.equal(picked?.id, "sc-new");
  });

  it("never returns a row belonging to a different job", () => {
    const otherJobRow = row("sc-other", { jobId: "job-other", stage: "interview_scheduled" });

    const picked = pickSourcedRowForSession([otherJobRow], {
      sessionId: "sess-new",
      candidateId: "cand-1",
      jobId: "job-new",
      tenantId: "tenant-1",
      preCompletionStages: PRE_COMPLETION,
    });

    assert.equal(picked, undefined);
  });

  it("falls back to an unattributed same-tenant row when no job-tagged row exists", () => {
    const unattributed = row("sc-unattr", { stage: "interview_scheduled" }, "tenant-1");
    const foreignTenant = row("sc-foreign", { stage: "interview_scheduled" }, "tenant-2");

    const picked = pickSourcedRowForSession([foreignTenant, unattributed], {
      sessionId: "sess-new",
      candidateId: "cand-1",
      jobId: "job-new",
      tenantId: "tenant-1",
      preCompletionStages: PRE_COMPLETION,
    });

    assert.equal(picked?.id, "sc-unattr");
  });

  it("prefers a pre-completion row when duplicate rows exist for the same job", () => {
    const alreadyDone = row("sc-done", { jobId: "job-new", stage: "interview_completed" });
    const scheduled = row("sc-sched", { jobId: "job-new", stage: "interview_scheduled" });

    const picked = pickSourcedRowForSession([alreadyDone, scheduled], {
      sessionId: "sess-new",
      candidateId: "cand-1",
      jobId: "job-new",
      tenantId: "tenant-1",
      preCompletionStages: PRE_COMPLETION,
    });

    assert.equal(picked?.id, "sc-sched");
  });
});
