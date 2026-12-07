import { sourcedCandidatesTable } from "@workspace/db/schema";
import { and, eq, sql } from "drizzle-orm";

/**
 * A canonical candidate can have sourced rows for multiple requisitions.
 * Only an explicitly job-bound row can mirror this application's stage.
 * Unbound legacy rows must not acquire a requisition as a side effect.
 */
export function applicationSourceMirrorScope(candidateId: string, jobId: string) {
  return and(
    eq(sourcedCandidatesTable.normalizedCandidateId, candidateId),
    sql`${sourcedCandidatesTable.rawData}->>'jobId' = ${jobId}`,
  );
}
