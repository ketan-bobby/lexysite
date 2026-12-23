/**
 * lib/interview-sourced-match.ts
 *
 * Selects the exact `sourced_candidates` row belonging to a completed interview
 * session. A candidate can be sourced onto multiple jobs over time, so looking
 * up by candidateId with `LIMIT 1` can pick an older job's row (skipping the
 * stage advance or failing the job-identity check in `changeCandidateStage`).
 */

export interface SourcedCandidateRowLike {
  id: string;
  tenantId: string | null;
  normalizedCandidateId: string | null;
  rawData: unknown;
}

export interface PickSourcedRowOptions {
  sessionId: string;
  candidateId: string;
  jobId: string | null;
  tenantId: string | null;
  preCompletionStages?: readonly string[];
}

function rawOf(row: SourcedCandidateRowLike): Record<string, unknown> {
  return row.rawData && typeof row.rawData === "object"
    ? (row.rawData as Record<string, unknown>)
    : {};
}

function preferPreCompletion<T extends SourcedCandidateRowLike>(
  candidates: T[],
  preCompletionStages?: readonly string[],
): T | undefined {
  if (candidates.length === 0) return undefined;
  if (preCompletionStages && preCompletionStages.length > 0) {
    const active = candidates.find((r) => {
      const stage = typeof rawOf(r).stage === "string" ? (rawOf(r).stage as string) : "sourced";
      return preCompletionStages.includes(stage);
    });
    if (active) return active;
  }
  return candidates[0];
}

/**
 * Given `sourced_candidates` rows for a candidate (ordered newest-first),
 * returns the single row that belongs to this interview session, or `undefined`
 * if none matches this job. Never returns a row attributed to a different job.
 */
export function pickSourcedRowForSession<T extends SourcedCandidateRowLike>(
  rows: T[],
  opts: PickSourcedRowOptions,
): T | undefined {
  if (rows.length === 0) return undefined;

  const jobCompatible = (row: T) => {
    if (!opts.jobId) return true;
    const rawJobId = rawOf(row).jobId;
    return !rawJobId || rawJobId === opts.jobId;
  };

  // 1. Direct link written onto rawData when the interview invite was sent.
  const bySession = rows.find(
    (r) => rawOf(r).interviewSessionId === opts.sessionId && jobCompatible(r),
  );
  if (bySession) return bySession;

  if (opts.jobId) {
    // 2. Exact job match (preferring a row still awaiting completion).
    const forJob = rows.filter((r) => rawOf(r).jobId === opts.jobId);
    if (forJob.length > 0) return preferPreCompletion(forJob, opts.preCompletionStages);

    // 3. Unattributed row in the same tenant (matches pipeline.ts board scope).
    const unattributed = rows.filter(
      (r) => !rawOf(r).jobId && (!opts.tenantId || r.tenantId === opts.tenantId),
    );
    if (unattributed.length > 0) return preferPreCompletion(unattributed, opts.preCompletionStages);

    return undefined;
  }

  // 4. Legacy session with no jobId on its plan: exact sourced id or unambiguous single row.
  const byId = rows.find((r) => r.id === opts.candidateId);
  if (byId) return byId;
  return rows.length === 1 ? rows[0] : undefined;
}
