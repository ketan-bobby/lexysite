/**
 * Explicit development-only live M2M import verification. Each execution needs
 * fresh fictional documents and a create-once journal. Never retry a claim.
 * No email, job linkage, old work orders or historical ownership changes.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { and, eq, inArray } from "drizzle-orm";
import {
  dbAdmin,
  pool,
  tenantsTable,
  usersTable,
  candidatesTable,
  applicationsTable,
  candidateImportRecordsTable,
} from "@workspace/db";
import { issueToken, SESSION_COOKIE_NAME } from "../src/lib/auth-token";
import { restrictToRealCandidates } from "../src/lib/synthetic-fixture-scope";

const root = fileURLToPath(new URL("../../../", import.meta.url));
function option(name: string) {
  const index = process.argv.indexOf(name);
  assert.ok(index >= 0 && process.argv[index + 1], `Supply ${name}.`);
  const path = resolve(root, process.argv[index + 1]);
  assert.ok(path.startsWith(resolve(root, "generated-artifacts/resume-access") + "/"));
  return path;
}
type Fixture = {
  format: "docx" | "pdf";
  path: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  location: string;
  currentTitle: string;
  currentCompany: string;
  linkedinUrl: string;
  githubUrl: string;
};
const normalizedUrl = (value: string) =>
  value.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
const digits = (value: string) => value.replace(/\D/g, "");

async function main() {
  assert.notEqual(process.env.NODE_ENV, "production", "Development checks only.");
  assert.ok(process.env.REPLIT_DEV_DOMAIN, "Require the development preview.");
  assert.ok(process.env.LEXY_IMPORT_API_KEY, "Configure the authorized importer secret securely.");
  const journalPath = option("--journal");
  const pdfOnly = process.argv.includes("--pdf-only");
  const manifest: Fixture[] = JSON.parse(await readFile(option("--manifest"), "utf8"));
  const fixtures = pdfOnly ? manifest.filter((f) => f.format === "pdf") : manifest;
  assert.deepEqual(fixtures.map((f) => f.format).sort(), pdfOnly ? ["pdf"] : ["docx", "pdf"]);
  const documents = await Promise.all(
    fixtures.map(async (fixture) => {
      assert.match(fixture.email, /^resume-qa-[a-f0-9-]+-(docx|pdf)@example\.invalid$/);
      const path = resolve(root, fixture.path);
      assert.ok(path.startsWith(resolve(root, "generated-artifacts/resume-access") + "/"));
      const bytes = await readFile(path);
      assert.equal(
        bytes.subarray(0, fixture.format === "pdf" ? 4 : 2).toString(),
        fixture.format === "pdf" ? "%PDF" : "PK",
      );
      return bytes;
    }),
  );
  if (!process.argv.includes("--execute")) {
    console.log(
      JSON.stringify({ prerequisitesPassed: true, execute: false, contactEnabled: false }),
    );
    return;
  }
  const runId = randomUUID();
  const tenantId = `resume_bulk_qa_${runId}`;
  const foreignTenantId = `resume_bulk_foreign_${runId}`;
  const actorId = `resume_bulk_reviewer_${runId}`;
  const journal = {
    runId,
    tenantId,
    foreignTenantId,
    actorId,
    startedAt: new Date().toISOString(),
    cleanupCompleted: false,
    stage: "prepared",
    checks: [] as string[],
    attempts: [] as {
      format: string;
      purpose: string;
      stage: string;
      responseStatus?: number;
      candidateId?: string;
      batchId?: string;
      objectPath?: string;
    }[],
  };
  await writeFile(journalPath, JSON.stringify(journal, null, 2), { flag: "wx", mode: 0o600 });
  const record = async (stage: string) => {
    journal.stage = stage;
    await writeFile(journalPath, JSON.stringify(journal, null, 2), { mode: 0o600 });
  };
  const base = `https://${process.env.REPLIT_DEV_DOMAIN}/api`;
  await record("isolated_setup_claimed");
  await dbAdmin.insert(tenantsTable).values(
    [tenantId, foreignTenantId].map((id) => ({
      id,
      name: "Fictional private resume import QA",
      slug: id,
      type: "direct" as const,
      status: "trial" as const,
      autoSendSafeReplies: false,
    })),
  );
  await dbAdmin.insert(usersTable).values({
    id: actorId,
    tenantId,
    name: "Fictional Import Reviewer",
    email: `${actorId}@example.invalid`,
    passwordHash: "not-a-login-password",
    role: "tenant_admin",
    status: "active",
  });
  const token = issueToken({ userId: actorId, role: "tenant_admin", tenantId });
  const candidateIds: string[] = [];
  try {
    // Missing/wrong-key checks never send a document or invoke paid parsing.
    for (const auth of [undefined, `Bearer wrong-${runId}`]) {
      const response = await fetch(`${base}/candidates/import`, {
        method: "POST",
        headers: auth ? { Authorization: auth } : {},
        signal: AbortSignal.timeout(30_000),
        redirect: "error",
      });
      assert.equal(response.status, 401, "Importer must reject missing/incorrect credentials.");
      await response.arrayBuffer();
    }
    journal.checks.push("missing_and_wrong_importer_key_denied");

    async function importOnce(index: number, purpose: string, expectedStatus: number) {
      const fixture = fixtures[index];
      const attempt: (typeof journal.attempts)[number] = {
        format: fixture.format,
        purpose,
        stage: "import_claimed",
      };
      journal.attempts.push(attempt);
      await record(`${fixture.format}_${purpose}_claimed`);
      const form = new FormData();
      form.append("tenantId", tenantId);
      form.append("source", "fictional_resume_qa");
      form.append(
        "resume",
        new Blob([new Uint8Array(documents[index])], {
          type:
            fixture.format === "pdf"
              ? "application/pdf"
              : "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        }),
        `fictional-${fixture.format}-resume.${fixture.format}`,
      );
      const response = await fetch(`${base}/candidates/import`, {
        method: "POST",
        headers: { Authorization: `Bearer ${process.env.LEXY_IMPORT_API_KEY}` },
        body: form,
        signal: AbortSignal.timeout(150_000),
        redirect: "error",
      });
      attempt.responseStatus = response.status;
      attempt.stage = "http_response_received";
      await record(`${fixture.format}_${purpose}_http_${response.status}`);
      assert.equal(
        response.status,
        expectedStatus,
        `Import returned ${response.status}; inspect journal, never retry blindly.`,
      );
      const result = await response.json();
      assert.ok(typeof result.candidateId === "string");
      attempt.candidateId = result.candidateId;
      attempt.batchId = result.batchId;
      attempt.objectPath = result.resumeUrl;
      attempt.stage = "response_received";
      if (!candidateIds.includes(result.candidateId)) candidateIds.push(result.candidateId);
      await record(`${fixture.format}_${purpose}_response_received`);
      return result;
    }
    async function download(path: string, cookie = false, authenticated = true) {
      return fetch(`${base}/storage${path}`, {
        headers: !authenticated
          ? {}
          : cookie
            ? { Cookie: `${SESSION_COOKIE_NAME}=${token}`, Origin: new URL(base).origin }
            : { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(30_000),
        redirect: "error",
      });
    }
    async function verifyBytes(path: string, index: number) {
      for (const cookie of [false, true]) {
        const response = await download(path, cookie);
        assert.equal(response.status, 200);
        assert.match(response.headers.get("cache-control") ?? "", /private/);
        assert.match(response.headers.get("cache-control") ?? "", /no-store/);
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), documents[index]);
      }
    }
    async function verifyDenied(path: string) {
      for (const cookie of [false, true]) {
        const response = await download(path, cookie);
        assert.equal(
          response.status,
          403,
          "Private-file access must reflect current ownership/privacy.",
        );
        await response.arrayBuffer();
      }
    }
    for (let index = 0; index < fixtures.length; index++) {
      const fixture = fixtures[index];
      const result = await importOnce(index, "new", 201);
      const scope = and(
        eq(candidatesTable.id, result.candidateId),
        eq(candidatesTable.tenantId, tenantId),
      );
      // The public importer does not accept synthetic markers. Mark only its
      // fresh, independently scoped result, never an existing customer record.
      await dbAdmin
        .update(candidatesTable)
        .set({
          verificationResult: {
            syntheticFixture: { kind: "staff_inbox", purpose: "isolated_bulk_resume_check" },
          },
        })
        .where(scope);
      const [candidate] = await dbAdmin.select().from(candidatesTable).where(scope);
      assert.ok(candidate);
      for (const field of [
        "firstName",
        "lastName",
        "email",
        "location",
        "currentTitle",
        "currentCompany",
      ] as const) {
        assert.equal(
          candidate[field],
          fixture[field],
          `Persisted ${field} must match the fictional document.`,
        );
      }
      assert.equal(digits(candidate.phone ?? ""), digits(fixture.phone));
      assert.equal(normalizedUrl(candidate.linkedinUrl ?? ""), normalizedUrl(fixture.linkedinUrl));
      assert.equal(normalizedUrl(candidate.githubUrl ?? ""), normalizedUrl(fixture.githubUrl));
      assert.equal(candidate.pool, "tenant");
      assert.equal(candidate.source, "bulk_resume_import");
      assert.equal(candidate.isCurrentEmployee, false);
      assert.equal(candidate.resumeUrl, result.resumeUrl);
      assert.ok(candidate.skills.some((skill) => /postgres/i.test(skill)));
      assert.ok(candidate.skills.some((skill) => /^sql$/i.test(skill)));
      const [receipt] = await dbAdmin
        .select()
        .from(candidateImportRecordsTable)
        .where(
          and(
            eq(candidateImportRecordsTable.batchId, result.batchId),
            eq(candidateImportRecordsTable.tenantId, tenantId),
          ),
        );
      const parsed = receipt?.parsedData as Record<string, any>;
      assert.equal(receipt?.candidateId, candidate.id);
      assert.equal(receipt?.status, "imported");
      assert.ok(parsed.experience?.length > 0);
      assert.ok(parsed.education?.length > 0);
      assert.ok(typeof parsed.summary === "string" && parsed.summary.length > 20);
      assert.equal(parsed.resumeUrl, result.resumeUrl);
      assert.deepEqual(
        await dbAdmin
          .select({ id: candidatesTable.id })
          .from(candidatesTable)
          .where(and(scope, restrictToRealCandidates(candidatesTable.id))),
        [],
      );
      assert.deepEqual(
        await dbAdmin
          .select({ id: applicationsTable.id })
          .from(applicationsTable)
          .where(eq(applicationsTable.candidateId, candidate.id)),
        [],
      );
      const freshRead = await fetch(`${base}/candidates/${candidate.id}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(30_000),
      });
      assert.equal(freshRead.status, 200);
      const visible = await freshRead.json();
      assert.equal(visible.resumeUrl, candidate.resumeUrl);
      assert.deepEqual(visible.skills, candidate.skills);
      await verifyBytes(result.resumeUrl, index);
      const anonymous = await download(result.resumeUrl, false, false);
      assert.equal(anonymous.status, 401);
      await anonymous.arrayBuffer();
      journal.checks.push(`${fixture.format}_new_full_fields_receipt_and_private_downloads`);
      await record(`${fixture.format}_ownership_change_claimed`);
      try {
        await dbAdmin.update(candidatesTable).set({ tenantId: foreignTenantId }).where(scope);
        await verifyDenied(result.resumeUrl);
      } finally {
        await dbAdmin
          .update(candidatesTable)
          .set({ tenantId })
          .where(
            and(
              eq(candidatesTable.id, candidate.id),
              eq(candidatesTable.tenantId, foreignTenantId),
            ),
          );
      }
      await verifyBytes(result.resumeUrl, index);
      if (index === 0 && !pdfOnly) {
        // An intentional successful duplicate check is a new journaled action,
        // not a replay or retry of an uncertain/failed import.
        await dbAdmin
          .update(candidatesTable)
          .set({ skills: [...candidate.skills, "Manual fixture skill"] })
          .where(scope);
        const duplicate = await importOnce(index, "intentional_duplicate", 200);
        assert.equal(duplicate.candidateId, candidate.id);
        assert.equal(
          duplicate.resumeUrl,
          candidate.resumeUrl,
          "Do not replace an existing document.",
        );
        const [after] = await dbAdmin.select().from(candidatesTable).where(scope);
        assert.ok(after.skills.includes("Manual fixture skill"));
        assert.deepEqual(
          await dbAdmin
            .select({ id: candidatesTable.id })
            .from(candidatesTable)
            .where(
              and(eq(candidatesTable.tenantId, tenantId), eq(candidatesTable.email, fixture.email)),
            ),
          [{ id: candidate.id }],
        );
        await verifyBytes(result.resumeUrl, index);
        journal.checks.push("duplicate_preserved_pointer_manual_skills_and_single_candidate");
      }
      await record(`${fixture.format}_privacy_change_claimed`);
      await dbAdmin.update(candidatesTable).set({ doNotContact: true }).where(scope);
      await verifyDenied(result.resumeUrl);
      journal.checks.push(`${fixture.format}_ownership_and_privacy_revoked_bearer_and_cookie`);
      await record(`${fixture.format}_verified`);
    }
    await record("verified");
    console.log(
      JSON.stringify(
        {
          status: "passed",
          formats: fixtures.map((f) => f.format),
          liveImports: journal.attempts.length,
          duplicateCheckIncluded: !pdfOnly,
          checks: journal.checks,
          candidateEmailsSent: 0,
          jobLinks: 0,
          modelsOrPromptsChanged: false,
          productionVerified: false,
        },
        null,
        2,
      ),
    );
  } finally {
    // Also quiet a fresh import whose HTTP response was lost. Only new tenants
    // owned by this journal are touched. Preserve evidence, including failures.
    await dbAdmin
      .update(candidatesTable)
      .set({
        doNotContact: true,
        verificationResult: {
          syntheticFixture: { kind: "staff_inbox", purpose: "isolated_bulk_resume_check" },
        },
      })
      .where(inArray(candidatesTable.tenantId, [tenantId, foreignTenantId]));
    await dbAdmin.update(usersTable).set({ status: "suspended" }).where(eq(usersTable.id, actorId));
    journal.cleanupCompleted = true;
    await record(journal.stage);
  }
}
main()
  .catch((error: Error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
