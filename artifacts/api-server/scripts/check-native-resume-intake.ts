/**
 * Explicit live native résumé upload/attachment check, not a bulk import.
 * Fresh fictional unlinked candidate only. Never retry an uncertain attachment.
 * No candidate contact, job assessment or changes to existing pilot records.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { and, eq } from "drizzle-orm";
import {
  dbAdmin,
  pool,
  candidatesTable,
  usersTable,
  applicationsTable,
  tenantsTable,
} from "@workspace/db";
import { issueToken, SESSION_COOKIE_NAME } from "../src/lib/auth-token";
import { restrictToRealCandidates } from "../src/lib/synthetic-fixture-scope";

const pdf = process.argv.includes("--pdf");
const root = fileURLToPath(new URL("../../../", import.meta.url));
function option(name: string) {
  const index = process.argv.indexOf(name);
  const value = index < 0 ? undefined : process.argv[index + 1];
  assert.ok(value && !value.startsWith("--"), `Supply an explicit ${name} path.`);
  return resolve(root, value);
}
const tenantId = "evidence_ui_8f1d510f-96c9-4b0c-83dc-cd1b65c0f1c3";

async function main() {
  assert.ok(!process.argv.includes("--resume-preparation"), "Never replay an earlier journal.");
  assert.notEqual(process.env.NODE_ENV, "production", "Development verification only.");
  const journalPath = option("--journal");
  assert.ok(
    journalPath.startsWith(resolve(root, "generated-artifacts/resume-access") + "/"),
    "Keep journals in the ignored workspace evidence directory.",
  );
  const documentPath = option("--document");
  const [actor] = await dbAdmin
    .select({
      id: usersTable.id,
      role: usersTable.role,
      credentialVersion: usersTable.credentialVersion,
    })
    .from(usersTable)
    .where(
      and(
        eq(usersTable.tenantId, tenantId),
        eq(usersTable.role, "tenant_admin"),
        eq(usersTable.status, "active"),
      ),
    );
  assert.ok(actor?.id.startsWith("evidence_ui_"), "Require the active isolated reviewer.");
  assert.ok(process.env.REPLIT_DEV_DOMAIN, "Use the development environment owning the fixture.");
  const document = await readFile(documentPath);
  assert.equal(
    document.subarray(0, pdf ? 4 : 2).toString(),
    pdf ? "%PDF" : "PK",
    "Require the prepared fictional résumé file.",
  );
  if (!process.argv.includes("--execute")) {
    console.log(
      JSON.stringify({ prerequisitesPassed: true, execute: false, contactEnabled: false }),
    );
    return;
  }
  const candidateId = `${tenantId}_resume_${randomUUID()}`;
  const journal = {
    candidateId,
    tenantId,
    startedAt: new Date().toISOString(),
    stage: "prepared",
    objectPath: null as string | null,
    checks: [] as string[],
  };
  async function record(stage: string) {
    journal.stage = stage;
    await writeFile(journalPath, JSON.stringify(journal, null, 2), { mode: 0o600 });
  }
  // Create-once prevents accidental replay of an unknown paid parser outcome.
  await writeFile(journalPath, JSON.stringify(journal, null, 2), { flag: "wx", mode: 0o600 });
  await dbAdmin.insert(candidatesTable).values({
    id: candidateId,
    tenantId,
    firstName: "Synthetic",
    lastName: "Resume Fixture",
    email: `resume-fixture-${candidateId}@example.invalid`,
    skills: ["Manual fixture skill"],
    source: "manual",
    pool: "tenant",
    verificationResult: {
      syntheticFixture: { kind: "staff_inbox", purpose: "isolated_resume_intake_check" },
    },
  });
  try {
    const base = `https://${process.env.REPLIT_DEV_DOMAIN}/api`;
    const token = issueToken({
      userId: actor.id,
      role: actor.role,
      tenantId,
      credentialVersion: actor.credentialVersion,
    });
    async function request(path: string, method = "GET", body?: FormData | object) {
      const multipart = body instanceof FormData;
      const response = await fetch(`${base}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(!multipart && body ? { "Content-Type": "application/json" } : {}),
        },
        ...(body ? { body: multipart ? body : JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(150_000),
      });
      assert.ok(
        response.ok,
        `Native résumé check failed (${response.status}); do not retry blindly.`,
      );
      return response.json();
    }
    const form = new FormData();
    form.append(
      "file",
      new Blob([new Uint8Array(document)], {
        type: pdf
          ? "application/pdf"
          : "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      }),
      `synthetic-resume.${pdf ? "pdf" : "docx"}`,
    );
    await record("upload_claimed");
    const uploaded = await request("/storage/uploads/file", "POST", form);
    assert.match(uploaded.objectPath, /^\/objects\/resumes\//);
    journal.objectPath = uploaded.objectPath;
    await record("attachment_claimed");
    const attached = await request(`/candidates/${candidateId}/resume`, "POST", {
      objectPath: uploaded.objectPath,
    });
    const reloaded = await request(`/candidates/${candidateId}`);
    const [candidate] = await dbAdmin
      .select()
      .from(candidatesTable)
      .where(and(eq(candidatesTable.id, candidateId), eq(candidatesTable.tenantId, tenantId)));
    assert.ok(candidate, "Fresh fixture must still exist.");
    assert.equal(candidate.resumeUrl, uploaded.objectPath);
    assert.equal(candidate.source, "manual", "Resume enrichment must not rewrite provenance.");
    assert.ok(
      candidate.skills.includes("Manual fixture skill"),
      "Preserve manually entered skills.",
    );
    assert.ok(
      candidate.skills.some((skill) => /postgres/i.test(skill)),
      "Persist extracted PostgreSQL.",
    );
    assert.ok(
      candidate.skills.some((skill) => /\bsql\b/i.test(skill)),
      "Persist extracted SQL.",
    );
    assert.deepEqual(
      attached.skills,
      candidate.skills,
      "Attachment response must expose merged skills.",
    );
    assert.deepEqual(reloaded.skills, candidate.skills, "A fresh read must expose saved skills.");
    assert.equal(reloaded.resumeUrl, candidate.resumeUrl);
    const linked = await dbAdmin
      .select({ id: applicationsTable.id })
      .from(applicationsTable)
      .where(eq(applicationsTable.candidateId, candidateId));
    assert.equal(linked.length, 0, "No job linkage or automatic job assessment.");
    const real = await dbAdmin
      .select({ id: candidatesTable.id })
      .from(candidatesTable)
      .where(
        and(eq(candidatesTable.id, candidateId), restrictToRealCandidates(candidatesTable.id)),
      );
    assert.equal(
      real.length,
      0,
      "Fictional résumé must stay excluded from real hiring statistics.",
    );
    journal.checks.push("attachment_and_persisted_fields");
    await record("download_claimed");
    const downloadPath = `${base}/storage${uploaded.objectPath}`;
    const downloadRequest = (cookie = false, authenticated = true) =>
      fetch(downloadPath, {
        headers: authenticated
          ? cookie
            ? { Cookie: `${SESSION_COOKIE_NAME}=${token}`, Origin: new URL(base).origin }
            : { Authorization: `Bearer ${token}` }
          : {},
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
      });
    const download = await downloadRequest();
    assert.equal(download.status, 200, "The real authenticated download must work.");
    assert.deepEqual(
      Buffer.from(await download.arrayBuffer()),
      document,
      "Download must preserve every file byte.",
    );
    assert.match(download.headers.get("cache-control") ?? "", /private/);
    assert.match(download.headers.get("cache-control") ?? "", /no-store/);
    assert.equal(
      (await downloadRequest(false, false)).status,
      401,
      "Anonymous download must be denied.",
    );
    const cookieDownload = await downloadRequest(true);
    assert.equal(
      cookieDownload.status,
      200,
      "The UI's ordinary cookie-authenticated link must work.",
    );
    assert.deepEqual(Buffer.from(await cookieDownload.arrayBuffer()), document);
    assert.match(cookieDownload.headers.get("cache-control") ?? "", /private/);
    assert.match(cookieDownload.headers.get("cache-control") ?? "", /no-store/);
    journal.checks.push("bearer_and_same_origin_cookie_exact_bytes", "anonymous_denied");
    // Only the newly created fictional candidate changes scope; never move an old
    // reviewer account, claim a historical file, or touch a work order.
    const foreignTenantId = `resume_qa_${randomUUID()}`;
    await record("ownership_change_claimed");
    await dbAdmin.insert(tenantsTable).values({
      id: foreignTenantId,
      name: "Fictional resume access isolation",
      slug: foreignTenantId,
      type: "client",
      status: "trial",
    });
    try {
      await dbAdmin
        .update(candidatesTable)
        .set({ tenantId: foreignTenantId })
        .where(and(eq(candidatesTable.id, candidateId), eq(candidatesTable.tenantId, tenantId)));
      for (const cookie of [false, true]) {
        const denied = await downloadRequest(cookie);
        assert.equal(
          denied.status,
          403,
          "Old uploader access must not survive candidate scope change.",
        );
        await denied.arrayBuffer();
      }
      journal.checks.push("ownership_change_denied_bearer_and_cookie");
    } finally {
      await dbAdmin
        .update(candidatesTable)
        .set({ tenantId })
        .where(
          and(eq(candidatesTable.id, candidateId), eq(candidatesTable.tenantId, foreignTenantId)),
        );
      await dbAdmin.delete(tenantsTable).where(eq(tenantsTable.id, foreignTenantId));
    }
    // Positive control after scope restoration distinguishes revocation from an outage.
    const restored = await downloadRequest(true);
    assert.equal(restored.status, 200);
    assert.deepEqual(Buffer.from(await restored.arrayBuffer()), document);
    await record("privacy_change_claimed");
    await dbAdmin
      .update(candidatesTable)
      .set({ doNotContact: true })
      .where(and(eq(candidatesTable.id, candidateId), eq(candidatesTable.tenantId, tenantId)));
    for (const cookie of [false, true]) {
      const denied = await downloadRequest(cookie);
      assert.equal(denied.status, 403, "Current privacy state must revoke the uploader's access.");
      await denied.arrayBuffer();
    }
    journal.checks.push("privacy_change_denied_bearer_and_cookie");
    await record("verified");
    console.log(
      JSON.stringify(
        {
          status: "passed",
          scope: "Native staff upload and attachment, not machine-to-machine bulk import",
          format: pdf ? "PDF" : "DOCX",
          uploadedAndPersisted: true,
          savedSkillsVisibleInResponseAndFreshRead: true,
          manualSkillsAndProvenancePreserved: true,
          fictionalProfileExcludedFromRealHiringStatistics: true,
          fixtureDoNotContact: true,
          jobLinks: 0,
          modelsOrPromptsChanged: false,
          candidateEmailsSent: 0,
          actualDollarCost: null,
          checks: journal.checks,
          limitations: ["No bulk-import, browser download, or assessment proof is claimed."],
        },
        null,
        2,
      ),
    );
  } finally {
    // Even a failed skill assertion must leave this new fictional profile quiet.
    // Do not change its resume binding or retry a parser/upload during cleanup.
    await dbAdmin
      .update(candidatesTable)
      .set({ doNotContact: true })
      .where(and(eq(candidatesTable.id, candidateId), eq(candidatesTable.tenantId, tenantId)));
  }
}

main()
  .catch((error: Error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
