import { and, eq, sql } from "drizzle-orm";
import { db, recruitingWorkflowsTable as workflows } from "@workspace/db";

type Handle = Pick<typeof db, "select" | "execute">;
export class AtsStageOwnershipConflict extends Error {
  readonly status = 409;
  readonly statusCode = 409;
  readonly code = "ATS_STAGE_OWNED";
  constructor() {
    super(
      "The employer has assigned hiring-stage control to its ATS. Change the stage there, or ask the employer administrator to explicitly return control to Lexy.",
    );
  }
}

/** Drizzle wraps PostgreSQL trigger errors; match only our exact policy error. */
export function atsStageOwnershipConflict(error: unknown): AtsStageOwnershipConflict | null {
  let cause: unknown = error;
  for (let depth = 0; cause && typeof cause === "object" && depth < 5; depth++) {
    if (cause instanceof AtsStageOwnershipConflict) return cause;
    if (
      "code" in cause &&
      cause.code === "P0001" &&
      "message" in cause &&
      cause.message === "ATS_STAGE_OWNED"
    ) {
      return new AtsStageOwnershipConflict();
    }
    cause = "cause" in cause ? cause.cause : null;
  }
  return null;
}

/** Shared before job/row locks by both declarations and native transitions. */
export async function lockAtsStageOwner(
  h: Pick<typeof db, "execute">,
  candidateId: string,
  jobId: string,
) {
  await h.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(jsonb_build_array(${jobId}::text,${candidateId}::text)::text,78123))`,
  );
}

export async function externalStageOwner(
  h: Handle,
  candidateId: string,
  jobId: string,
  tenantId?: string,
) {
  const [row] = await h
    .select()
    .from(workflows)
    .where(
      and(
        eq(workflows.candidateId, candidateId),
        eq(workflows.jobId, jobId),
        tenantId ? eq(workflows.tenantId, tenantId) : undefined,
        sql`${workflows.steps} @> '[{"key":"hiring_decision","atsStageOwnership":{"status":"external"}}]'::jsonb`,
      ),
    )
    .limit(1);
  return row;
}

export async function assertNativeStageOwner(h: Handle, candidateId: string, jobId: string) {
  // Ordinary stage writes run as lexy_app; private workflow rows are admin-only.
  // Expose only the ownership predicate, never grant direct workflow reads.
  const result = await h.execute(
    sql`SELECT public.ats_stage_is_external(${candidateId},${jobId}) AS owned`,
  );
  const owned = result.rows[0]?.owned;
  if (typeof owned !== "boolean") throw new Error("ATS stage ownership could not be established");
  if (owned) throw new AtsStageOwnershipConflict();
}

/** Call only with candidates from an already authorized and privacy-sealed list. */
export async function atsOwnedCandidateIds(
  h: Pick<typeof db, "execute">,
  candidateIds: string[],
  jobId: string,
) {
  const ids = [...new Set(candidateIds)];
  if (!ids.length) return new Set<string>();
  const result = await h.execute(sql`
    SELECT value AS candidate_id, public.ats_stage_is_external(value,${jobId}) AS owned
    FROM jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)
  `);
  if (
    result.rows.length !== ids.length ||
    result.rows.some(
      (row) => typeof row.candidate_id !== "string" || typeof row.owned !== "boolean",
    )
  )
    throw new Error("ATS stage ownership could not be established");
  return new Set(
    result.rows.filter((row) => row.owned === true).map((row) => row.candidate_id as string),
  );
}
