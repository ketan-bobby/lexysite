import { and, desc, eq, lte } from "drizzle-orm";
import {
  atsImportedApplicationsTable as imports,
  atsImportObservationsTable as observations,
} from "@workspace/db";
import type { AtsStageObservation } from "@workspace/api-zod";
import { currentAtsImportAuthority } from "./ats-imports";
import { WorkflowConflict } from "./recruiting-workflows";

const STALE_AFTER_MS = 24 * 60 * 60 * 1000;
type Record = typeof imports.$inferSelect;
type Observation = typeof observations.$inferSelect;

/** Pure display policy. Never translates provider labels into native hiring state. */
export function stageObservationView(
  record: Record,
  latest: Observation | undefined,
  now = Date.now(),
): AtsStageObservation {
  const snapshot = record.currentSnapshot ?? record.snapshot;
  // An unavailable checkpoint dates absence, NOT the retained stage.
  const application = latest?.snapshot.application;
  const available =
    latest?.availability === "available" &&
    latest.snapshot.job.id === snapshot.job.id &&
    application?.id === snapshot.application.id &&
    application.candidateId === snapshot.application.candidateId &&
    application.stageName === snapshot.application.stageName &&
    application.status === snapshot.application.status;
  const observed = available
    ? latest!.checkedAt
    : !record.currentSnapshot
      ? record.observedAt
      : null;
  const observedAt =
    observed && Number.isFinite(observed.getTime()) && observed.getTime() <= now
      ? observed.toISOString()
      : null;
  const label = snapshot.application.stageName;
  return {
    provider: "Greenhouse",
    stageLabel: typeof label === "string" && label.trim() ? label : null,
    observedAt,
    checkedAt: record.lastCheckedAt?.toISOString() ?? null,
    state:
      record.availability === "unavailable"
        ? "missing"
        : !label?.trim()
          ? "missing"
          : !observedAt
            ? "unknown"
            : now - Date.parse(observedAt) >= STALE_AFTER_MS
              ? "stale"
              : "current",
  };
}

/** Local selected-record checkpoints only; no provider discovery or expanded fields. */
export async function readAtsStageObservation(
  h: Parameters<typeof currentAtsImportAuthority>[0],
  scope: Parameters<typeof currentAtsImportAuthority>[1],
  workflowId: string,
  visible: Parameters<typeof currentAtsImportAuthority>[3],
): Promise<AtsStageObservation> {
  const empty = (state: AtsStageObservation["state"]): AtsStageObservation => ({
    state,
    provider: null,
    stageLabel: null,
    observedAt: null,
    checkedAt: null,
  });
  let allocation: Awaited<ReturnType<typeof currentAtsImportAuthority>>;
  try {
    allocation = await currentAtsImportAuthority(h, scope, workflowId, visible);
  } catch (error) {
    // scopedRow has already authorized the workflow in the ownership read.
    // Do not expose historical labels after current read authority is lost.
    if (error instanceof WorkflowConflict && [403, 409].includes(error.status))
      return empty("revoked");
    throw error;
  }
  const { mapping, binding } = allocation;
  if (mapping.system.trim().toLowerCase() !== "greenhouse") return empty("scope_required");
  const [record] = await h
    .select()
    .from(imports)
    .where(
      and(
        eq(imports.tenantId, scope.tenantId),
        eq(imports.jobId, scope.jobId),
        eq(imports.accountRef, binding.accountRef),
        eq(imports.externalJobId, mapping.externalJobId),
        eq(imports.externalApplicationId, mapping.externalApplicationId),
      ),
    );
  if (!record) return { ...empty("missing"), provider: "Greenhouse" };
  // An application identifier alone cannot authorize another person's metadata.
  if (
    [record.snapshot, record.currentSnapshot].some(
      (snapshot) =>
        snapshot &&
        (snapshot.job.id !== mapping.externalJobId ||
          snapshot.application.id !== mapping.externalApplicationId ||
          snapshot.application.candidateId !== mapping.externalCandidateId),
    )
  )
    return empty("missing");
  const [latest] = await h
    .select()
    .from(observations)
    .where(
      and(
        eq(observations.tenantId, scope.tenantId),
        eq(observations.recordId, record.id),
        lte(observations.revision, record.refreshRevision),
        eq(observations.availability, "available"),
      ),
    )
    .orderBy(desc(observations.revision))
    .limit(1);
  return stageObservationView(record, latest);
}
