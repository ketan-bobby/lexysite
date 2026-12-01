import { and, eq, isNull, desc, gte, sql } from "drizzle-orm";
import {
  db,
  dbAdmin,
  candidatesTable,
  candidateCareerProfilesTable,
  jobsTable,
  tenantsTable,
  candidateActionEventsTable,
  candidateErasureTombstonesTable,
} from "@workspace/db";

/** Candidate-owned subscriptions are notification inputs, never hiring evidence. */
export function matchesTargetCompany(targets: unknown, companyName: string): boolean {
  const company = companyName.toLowerCase().trim();
  return (
    !!company &&
    Array.isArray(targets) &&
    targets.some((target: unknown) => {
      if (typeof target !== "string") return false;
      const value = target.toLowerCase().trim();
      return !!value && (value === company || value.includes(company) || company.includes(value));
    })
  );
}

/** Historical payloads are not disclosure authority. This also hides legacy
 * creation-time alerts and replaces stale titles/company names on read. */
export async function currentRoleOpenEvents(candidateId: string, since: Date) {
  // The candidate is resolved by the portal caller, not supplied by staff.
  // Published jobs can belong to other tenants, so employer-tenant RLS is not
  // this read's authority: the candidate predicate + publication seal is.
  const rows = await dbAdmin
    .select({
      event: candidateActionEventsTable,
      companyName: tenantsTable.name,
      roleTitle: jobsTable.title,
      targets: candidateCareerProfilesTable.targetCompanies,
    })
    .from(candidateActionEventsTable)
    .innerJoin(jobsTable, eq(jobsTable.id, sql`${candidateActionEventsTable.payload}->>'jobId'`))
    .innerJoin(tenantsTable, eq(tenantsTable.id, jobsTable.tenantId))
    .innerJoin(
      candidateCareerProfilesTable,
      eq(candidateCareerProfilesTable.candidateId, candidateActionEventsTable.candidateId),
    )
    .innerJoin(candidatesTable, eq(candidatesTable.id, candidateActionEventsTable.candidateId))
    .where(
      and(
        eq(candidateActionEventsTable.candidateId, candidateId),
        eq(candidateActionEventsTable.eventType, "role_open_at_target"),
        gte(candidateActionEventsTable.createdAt, since),
        eq(jobsTable.status, "published"),
        eq(jobsTable.isConfidential, false),
        isNull(candidatesTable.dataErasedAt),
        sql`${candidatesTable.pool} IS DISTINCT FROM 'pending_profile'`,
        sql`NOT EXISTS (SELECT 1 FROM ${candidateErasureTombstonesTable}
        WHERE ${candidateErasureTombstonesTable.subjectId} = ${candidatesTable.id})`,
      ),
    )
    .orderBy(desc(candidateActionEventsTable.createdAt));
  return rows
    .filter((row) => matchesTargetCompany(row.targets, row.companyName))
    .map(({ event, companyName, roleTitle }) => ({
      ...event,
      payload: { jobId: event.payload?.jobId, companyName, roleTitle },
    }));
}

/** Read current authority, not the caller's stale company/title snapshot.
 * Only explicitly published, non-confidential jobs are eligible. Active means
 * approved internally, NOT published to candidates.
 *
 * In the feed transaction the share locks serialize with subscription,
 * erasure and job-visibility updates until the private event and any email
 * claim are persisted. DNC/discovery pause are email-only quiet controls;
 * missing, erased or incomplete identities and withdrawn subscriptions are
 * not eligible for new activity either.
 */
export async function loadRoleAlertContext(
  candidateId: string,
  jobId: string,
  reader: Pick<typeof db, "select"> = dbAdmin,
) {
  const [row] = await reader
    .select({
      candidateId: candidatesTable.id,
      firstName: candidatesTable.firstName,
      email: candidatesTable.email,
      doNotContact: candidatesTable.doNotContact,
      discoveryPaused: candidatesTable.discoveryPaused,
      targets: candidateCareerProfilesTable.targetCompanies,
      companyName: tenantsTable.name,
      roleTitle: jobsTable.title,
    })
    .from(candidateCareerProfilesTable)
    .innerJoin(candidatesTable, eq(candidatesTable.id, candidateCareerProfilesTable.candidateId))
    .innerJoin(jobsTable, eq(jobsTable.id, jobId))
    .innerJoin(tenantsTable, eq(tenantsTable.id, jobsTable.tenantId))
    .where(
      and(
        eq(candidateCareerProfilesTable.candidateId, candidateId),
        eq(jobsTable.status, "published"),
        eq(jobsTable.isConfidential, false),
        isNull(candidatesTable.dataErasedAt),
        sql`${candidatesTable.pool} IS DISTINCT FROM 'pending_profile'`,
        sql`NOT EXISTS (SELECT 1 FROM ${candidateErasureTombstonesTable}
          WHERE ${candidateErasureTombstonesTable.subjectId} = ${candidatesTable.id})`,
      ),
    )
    .limit(1)
    .for("share");
  if (!row || !matchesTargetCompany(row.targets, row.companyName)) return null;
  return {
    candidateId: row.candidateId,
    firstName: row.firstName,
    email: row.email,
    companyName: row.companyName,
    roleTitle: row.roleTitle,
    emailAllowed:
      !row.doNotContact &&
      !row.discoveryPaused &&
      /^[^@\s]+@[^@\s]+$/.test(row.email.trim()) &&
      !/@(unknown|import)\.local$/i.test(row.email.trim()),
  };
}
