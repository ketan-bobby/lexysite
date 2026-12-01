import { and, eq, isNull, sql } from "drizzle-orm";
import { candidatesTable, jobsTable, qorInterviewRequestsTable } from "@workspace/db";
import type { QorInterviewRequestInput } from "@workspace/api-zod";
import type { QorTransaction } from "./qor-interview-requests";
import { missingQorRequest, qorConflict, qorDigest, QorError } from "./qor-interview-policy";
import { checkJobCreationAllowed } from "./plan-enforcement";

export const qorDraftCreationAllowed = async (tenantId: string) =>
  (await checkJobCreationAllowed(tenantId)).allowed;

/**
 * Administrative setup only. Partner approval is never native approval.
 * The caller holds the QOR contact lock and owns the enclosing transaction.
 * This function never creates a session, invokes AI, or contacts anyone.
 */
export async function setupQorDrafts(
  tx: QorTransaction,
  tenantId: string,
  input: QorInterviewRequestInput,
  canCreateDraft = qorDraftCreationAllowed,
) {
  const jobId = `qor-job:${qorDigest(JSON.stringify([tenantId, input.job.externalId]))}`;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${jobId}, 0))`);
  const matches = await tx
    .select()
    .from(jobsTable)
    .where(
      and(
        eq(jobsTable.tenantId, tenantId),
        eq(jobsTable.clientWorkOrderNumber, input.job.externalId),
      ),
    )
    .for("share");
  if (matches.length > 1)
    throw qorConflict("Multiple work orders match this external job. Employer review is required.");
  let job = matches[0];
  if (job) {
    if (
      job.isConfidential ||
      job.title.trim() !== input.job.title ||
      job.description.trim() !== input.job.brief
    )
      throw qorConflict("The external brief differs from the saved work order. Review it first.");
  } else {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${"qor-job-quota:" + tenantId}, 0))`,
    );
    if (!(await canCreateDraft(tenantId)))
      throw new QorError(403, "draft_limit", "Employer job creation limits block draft setup.");
    const [occupied] = await tx
      .select({ id: jobsTable.id })
      .from(jobsTable)
      .where(eq(jobsTable.id, jobId));
    if (occupied) throw qorConflict("The QOR job mapping changed. Employer review is required.");
    [job] = await tx
      .insert(jobsTable)
      .values({
        id: jobId,
        workOrderNumber: `WO-${new Date().getUTCFullYear()}-QOR-${jobId.slice(-16).toUpperCase()}`,
        tenantId,
        title: input.job.title,
        description: input.job.brief,
        clientWorkOrderNumber: input.job.externalId,
        status: "draft",
        interviewPath: "ai",
        recruitingMode: "human_assisted",
        jdSource: "paste",
        isConfidential: false,
        platformRecommendationsEnabled: false,
      })
      .returning();
  }
  // Reuse only an exact employer-local identity; never merge/update PII from
  // partner input and never move a private/platform profile into an employer pool.
  const sourceCandidateId = `qor-candidate:${qorDigest(JSON.stringify([tenantId, input.candidate.externalId]))}`;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${sourceCandidateId}, 0))`);
  const sourceTombstone = await tx.execute(
    sql`SELECT 1 FROM candidate_erasure_tombstones WHERE subject_id=${sourceCandidateId}`,
  );
  if (sourceTombstone.rows.length) throw missingQorRequest();
  const mappings = await tx
    .select({
      contactHash: qorInterviewRequestsTable.contactHash,
      candidateId: qorInterviewRequestsTable.candidateId,
      draftCandidateId: qorInterviewRequestsTable.draftCandidateId,
    })
    .from(qorInterviewRequestsTable)
    .where(
      and(
        eq(qorInterviewRequestsTable.tenantId, tenantId),
        eq(qorInterviewRequestsTable.externalCandidateId, input.candidate.externalId),
        isNull(qorInterviewRequestsTable.erasedAt),
      ),
    );
  if (mappings.some((mapping) => mapping.contactHash !== qorDigest(input.candidate.email)))
    throw qorConflict("The QOR candidate contact changed. Employer review is required.");
  const people = await tx
    .select()
    .from(candidatesTable)
    .where(
      and(
        eq(candidatesTable.tenantId, tenantId),
        sql`lower(btrim(${candidatesTable.email}))=${input.candidate.email}`,
      ),
    )
    .for("update");
  if (people.length > 1)
    throw qorConflict("Multiple candidate records match. Employer review is required.");
  let candidate = people[0];
  const mappedIds = new Set(
    mappings.flatMap((mapping) => [mapping.candidateId, mapping.draftCandidateId]).filter(Boolean),
  );
  if (mappedIds.size > 1 || (mappedIds.size === 1 && !mappedIds.has(candidate?.id)))
    throw qorConflict("The QOR candidate mapping changed. Employer review is required.");
  if (candidate) {
    if (
      candidate.dataErasedAt ||
      candidate.doNotContact ||
      candidate.hideFromCurrentEmployer ||
      candidate.pool !== "tenant"
    )
      throw missingQorRequest();
  } else {
    const id = sourceCandidateId;
    const [occupied] = await tx
      .select({ id: candidatesTable.id })
      .from(candidatesTable)
      .where(eq(candidatesTable.id, id));
    if (occupied)
      throw qorConflict("The QOR candidate contact changed. Employer review is required.");
    const tombstone = await tx.execute(
      sql`SELECT 1 FROM candidate_erasure_tombstones WHERE subject_id=${id}`,
    );
    if (tombstone.rows.length) throw missingQorRequest();
    [candidate] = await tx
      .insert(candidatesTable)
      .values({
        id,
        tenantId,
        firstName: input.candidate.firstName,
        lastName: input.candidate.lastName,
        email: input.candidate.email,
        source: "qor",
        pool: "tenant",
        skills: [],
        verificationStatus: "unverified",
        doNotContact: false,
        hideFromCurrentEmployer: false,
        isCurrentEmployee: false,
        discoveryPaused: false,
      })
      .returning();
  }
  return { jobId: job.id, candidateId: candidate.id };
}
