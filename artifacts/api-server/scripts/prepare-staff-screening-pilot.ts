/**
 * Configuration-only preparation at the owner's request.
 * Uses an existing active tenant admin; never creates a login, approves a journey,
 * activates a permit, imports a real profile, or invokes an agent.
 * The selected staff member must approve and activate through their own session.
 */
import assert from "node:assert/strict";
import { parseArgs } from "node:util";
import { and, eq, sql } from "drizzle-orm";
import {
  dbAdmin,
  pool,
  usersTable,
  tenantsTable,
  jobsTable,
  jobRecruitersTable,
  jobPipelinesTable,
  candidatesTable,
  applicationsTable,
  icpTable,
} from "@workspace/db";
import { draftJourney, readBrief } from "../src/lib/recruiting-workflows";

const { values } = parseArgs({
  options: {
    owner: { type: "string" },
    key: { type: "string" },
    execute: { type: "boolean", default: false },
  },
});

async function main() {
  const email = values.owner?.trim().toLowerCase();
  const key = values.key;
  assert.ok(email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), "Select a staff inbox.");
  assert.ok(key && /^staff_screening_[a-z0-9_]{1,48}$/.test(key), "Use an isolated pilot key.");
  const owners = await dbAdmin
    .select()
    .from(usersTable)
    .where(sql`lower(${usersTable.email})=${email}`);
  assert.equal(owners.length, 1, "A unique existing staff account is required.");
  const owner = owners[0];
  assert.equal(owner.role, "tenant_admin", "Use an existing tenant administrator.");
  assert.equal(owner.status, "active");
  assert.ok(owner.tenantId, "The selected administrator must have a tenant.");
  const tenantId = owner.tenantId;
  const jobId = `${key}_job`;
  const candidateId = `${key}_candidate`;
  const [tenant] = await dbAdmin.select().from(tenantsTable).where(eq(tenantsTable.id, tenantId));
  assert.equal(tenant?.status, "active");
  if (!values.execute) {
    console.log(JSON.stringify({ eligible: true, writes: false, providerCalls: 0 }));
    return;
  }
  await dbAdmin.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`staff-screening:${tenantId}`},0))`,
    );
    const [currentOwner] = await tx
      .select()
      .from(usersTable)
      .where(eq(usersTable.id, owner.id))
      .for("update");
    assert.equal(currentOwner.status, "active");
    assert.equal(currentOwner.role, "tenant_admin");
    assert.equal(currentOwner.tenantId, tenantId);
    assert.equal(currentOwner.email.toLowerCase(), email);
    const [existing] = await tx.select().from(jobsTable).where(eq(jobsTable.id, jobId));
    if (existing) {
      assert.equal(existing.tenantId, tenantId);
      assert.equal(existing.createdById, owner.id);
      assert.equal(existing.title, "[AUTONOMY PILOT] Fictional SQL backend screening only");
      const [candidate] = await tx
        .select()
        .from(candidatesTable)
        .where(and(eq(candidatesTable.id, candidateId), eq(candidatesTable.tenantId, tenantId)));
      assert.equal(candidate?.email.toLowerCase(), email);
      assert.equal((candidate?.verificationResult as any)?.syntheticFixture?.kind, "staff_inbox");
      return; // Never reset an existing approval, permit, score, claim or review.
    }
    const year = new Date().getUTCFullYear();
    const numbers = await tx
      .select({ number: jobsTable.workOrderNumber })
      .from(jobsTable)
      // The number is globally unique; multiple tenant slugs can share a code.
      .where(sql`${jobsTable.workOrderNumber} LIKE ${`WO-${year}-%`}`);
    const max = numbers.reduce((n, row) => {
      const match = row.number?.match(new RegExp(`WO-${year}-[A-Z0-9]+-[A-Z0-9]+-(\\d{4})$`));
      return Math.max(n, match ? Number(match[1]) : 0);
    }, 0);
    const code = (tenant.slug || tenant.name)
      .replace(/[^a-z0-9]/gi, "")
      .toUpperCase()
      .slice(0, 4)
      .padEnd(2, "X");
    await tx.insert(jobsTable).values({
      id: jobId,
      tenantId,
      workOrderNumber: `WO-${year}-${code}-MAIN-${String(max + 1).padStart(4, "0")}`,
      title: "[AUTONOMY PILOT] Fictional SQL backend screening only",
      description:
        "Internal synthetic screening acceptance fixture, not a vacancy. " +
        "Fictional backend engineering role requiring SQL, PostgreSQL and API design; " +
        "automated testing preferred. Profile-only assessment; no resume or LinkedIn fetch. " +
        "No outreach, verification, invitations or subsequent dispatch are authorized.",
      // Matches native tenant-admin creation. Journey and pilot stay unapproved.
      status: "active",
      createdById: owner.id,
      assignedRecruiterId: owner.id,
      recruitingMode: "lexy_autonomous",
      interviewPath: "ai",
      isConfidential: true,
      platformRecommendationsEnabled: false,
    });
    await tx.insert(jobRecruitersTable).values({
      tenantId,
      jobId,
      recruiterUserId: owner.id,
      assignedByUserId: owner.id,
    });
    await tx.insert(jobPipelinesTable).values({
      tenantId,
      jobId,
      autoRun: false,
      targetCandidates: 1,
      interviewTypes: ["technical"],
    });
    await tx.insert(icpTable).values({
      tenantId,
      jobId,
      jobTitle: "Fictional SQL backend engineer",
      requiredSkills: ["SQL", "PostgreSQL", "API design"],
      preferredSkills: ["automated testing"],
      seniority: "mid",
    });
    await tx.insert(candidatesTable).values({
      id: candidateId,
      tenantId,
      email,
      firstName: "Synthetic",
      lastName: "Screening Pilot",
      currentTitle: "Fictional SQL backend engineer",
      skills: ["SQL", "PostgreSQL", "API design", "automated testing"],
      pool: "tenant",
      source: "owner_requested_synthetic_pilot",
      verificationStatus: "pending",
      verificationResult: { syntheticFixture: { kind: "staff_inbox", jobId } },
    });
    await tx.insert(applicationsTable).values({
      id: `${key}_application`,
      tenantId,
      jobId,
      candidateId,
      stage: "sourced",
    });
  });
  const scope = { tenantId, jobId, actorId: owner.id, canApprove: false };
  const brief = await readBrief(dbAdmin, scope);
  const journey = await draftJourney(scope, {
    idempotencyKey: `${key}:configuration-only`,
    expectedBriefHash: brief.hash,
  });
  console.log(
    JSON.stringify(
      {
        jobId,
        candidateId,
        journeyId: journey.id,
        workOrderNumber: brief.job.workOrderNumber,
        path: `/jobs/${jobId}`,
        authority:
          "Owner-requested preparation only; signed-in staff approval and permit still required.",
        providerCalls: 0,
      },
      null,
      2,
    ),
  );
}

main()
  .catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
