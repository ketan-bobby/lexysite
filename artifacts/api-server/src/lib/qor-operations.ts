import { and, asc, eq, gt, isNull, notLike } from "drizzle-orm";
import {
  candidatesTable,
  interviewPlansTable,
  jobsTable,
  qorInterviewRequestsTable as requests,
} from "@workspace/db";
import { qorBoundContext, qorStatus, type QorTransaction } from "./qor-interview-requests";
import { compliantCandidatePredicate } from "./compliance-scope";
import { missingQorRequest, qorContactHash } from "./qor-interview-policy";

type Row = typeof requests.$inferSelect;

/** Native setup is visible before a draft work order is eligible for interviews. */
export async function qorOperationSetup(tx: QorTransaction, row: Row) {
  const candidateId = row.candidateId ?? row.draftCandidateId;
  const jobId = row.jobId ?? row.draftJobId;
  const [candidate] = candidateId
    ? await tx
        .select()
        .from(candidatesTable)
        .where(
          and(
            eq(candidatesTable.id, candidateId),
            eq(candidatesTable.tenantId, row.tenantId),
            eq(candidatesTable.pool, "tenant"),
            eq(candidatesTable.hideFromCurrentEmployer, false),
            compliantCandidatePredicate(),
          ),
        )
    : [];
  if (candidateId && (!candidate || qorContactHash(candidate.email) !== row.contactHash))
    throw missingQorRequest();
  const [job] = jobId
    ? await tx
        .select()
        .from(jobsTable)
        .where(and(eq(jobsTable.id, jobId), eq(jobsTable.tenantId, row.tenantId)))
    : [];
  if (jobId && (!job || job.isConfidential)) throw missingQorRequest();
  const plans = job
    ? await tx
        .select({ id: interviewPlansTable.id, title: interviewPlansTable.title })
        .from(interviewPlansTable)
        .where(
          and(
            eq(interviewPlansTable.tenantId, row.tenantId),
            eq(interviewPlansTable.jobId, job.id),
            notLike(interviewPlansTable.id, "qor-prepared:%"),
          ),
        )
    : [];
  return {
    jobId: job?.id ?? null,
    candidateId: candidate?.id ?? null,
    candidateName: candidate ? `${candidate.firstName} ${candidate.lastName}` : null,
    jobStatus: job?.status ?? null,
    plans,
  };
}

export async function listQorOperations(tx: QorTransaction, tenantId: string, after?: string) {
  const rows = await tx
    .select()
    .from(requests)
    .where(
      and(
        eq(requests.tenantId, tenantId),
        isNull(requests.erasedAt),
        ...(after ? [gt(requests.id, after)] : []),
      ),
    )
    .orderBy(asc(requests.id))
    .limit(26);
  const items = [];
  for (const row of rows.slice(0, 25)) {
    try {
      const setup = await qorOperationSetup(tx, row);
      items.push({
        id: row.id,
        externalApplicationId: row.externalApplicationId!,
        jobTitle: row.jobTitle!,
        jobId: setup.jobId,
        candidateId: setup.candidateId,
        candidateName: setup.candidateName,
        jobStatus: setup.jobStatus,
        status: await qorStatus(tx, row, await qorBoundContext(tx, row)),
      });
    } catch (error) {
      // Currently inaccessible subjects are not a private-data inbox escape.
      if (!(error instanceof Error) || !("status" in error) || error.status !== 404) throw error;
    }
  }
  return { items, nextCursor: rows.length > 25 ? rows[24].id : null };
}
