import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";
import { PgDialect } from "drizzle-orm/pg-core";
import { sql, and, eq } from "drizzle-orm";
import { candidateActionEventsTable } from "@workspace/db";
import { candidateTimeVersion } from "./candidate-schedule-confirmation";
import { CalendarError } from "./outlook-calendar-core";
import { sameInvitationPanel } from "./outlook-invitation-update";

function loadFunction(file: string, name: string, context: Record<string, unknown>) {
  const text = readFileSync(new URL(file, import.meta.url), "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const node = source.statements.find(
    (n) => ts.isFunctionDeclaration(n) && n.name?.getText(source) === name,
  );
  assert.ok(node);
  const code = ts.transpileModule(node.getText(source).replace(/^export /, ""), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  return runInNewContext(`${code}\n${name}`, context);
}
test("interviewer assignment and tenant scope are both required for panel selection", async () => {
  let allowed: string[] | null = ["employer"];
  let owns = true;
  const memberAllowed = loadFunction("./calendar-panel-access.ts", "memberAllowed", {
    getDataScopeTenantIds: async () => allowed,
    recruiterOwnsResource: async () => owns,
  });
  const row = {
    job: { id: "job", tenantId: "employer", assignedHiringManagerId: "hm" },
    schedule: { interviewerId: "assigned" },
  };
  assert.equal(await memberAllowed({ id: "assigned", role: "interviewer" }, row), true);
  assert.equal(await memberAllowed({ id: "other", role: "interviewer" }, row), false);
  allowed = ["other-tenant"];
  assert.equal(await memberAllowed({ id: "assigned", role: "interviewer" }, row), false);
  assert.equal(await memberAllowed({ id: "admin", role: "tenant_admin" }, row), false);
  allowed = ["employer"];
  assert.equal(await memberAllowed({ id: "other", role: "hiring_manager" }, row), false);
  assert.equal(await memberAllowed({ id: "hm", role: "hiring_manager" }, row), true);
  owns = false;
  assert.equal(await memberAllowed({ id: "recruiter", role: "recruiter" }, row), false);
  allowed = null;
  assert.equal(await memberAllowed({ id: "admin", role: "platform_admin" }, row), true);
});
test("candidate agreement must match the candidate, application and exact current proposal", async () => {
  const consent = loadFunction(
    "./outlook-panel-candidate-consent.ts",
    "assertPanelCandidateConsent",
    {
      sql,
      and,
      eq,
      candidateActionEventsTable,
      candidateTimeVersion,
      CalendarError,
    },
  );
  const row = {
    schedule: {
      id: "schedule",
      applicationId: "application",
      scheduledAt: new Date("2035-11-04T07:30:00Z"),
      durationMinutes: 30,
      type: "technical",
      status: "confirmed",
      panelRevision: "panel",
    },
    application: { id: "application" },
    candidate: { id: "candidate" },
  };
  let evidence = false;
  let query: ReturnType<PgDialect["sqlToQuery"]> | undefined;
  const tx = {
    select: () => ({
      from: () => ({
        where: (condition: Parameters<PgDialect["sqlToQuery"]>[0]) => {
          query = new PgDialect().sqlToQuery(condition);
          return { limit: async () => (evidence ? [{ id: 1 }] : []) };
        },
      }),
    }),
  };
  await assert.rejects(
    consent(tx, row),
    (e: unknown) => e instanceof CalendarError && e.code === "candidate_confirmation_required",
  );
  assert.ok(query!.params.includes("candidate"));
  assert.ok(query!.params.includes("application"));
  assert.ok(query!.params.includes("schedule"));
  assert.ok(query!.params.includes(candidateTimeVersion(row.schedule)));
  assert.notEqual(
    candidateTimeVersion(row.schedule),
    candidateTimeVersion({ ...row.schedule, durationMinutes: 60 }),
  );
  assert.notEqual(
    candidateTimeVersion(row.schedule),
    candidateTimeVersion({ ...row.schedule, panelRevision: "changed" }),
  );
  evidence = true;
  await consent(tx, row);
});
test("time-only panel changes cannot transfer organizer or attendee identities", () => {
  const original = {
    approvalToken: "old",
    organizerMailboxHash: "mailbox",
    organizerEmailHash: "email",
    recipients: [{ userId: "staff", mailboxHash: "panel-mailbox", emailHash: "panel-email" }],
  };
  assert.equal(sameInvitationPanel(original, { ...original, approvalToken: "new-time" }), true);
  // PostgreSQL JSONB does not retain JavaScript object key order.
  assert.equal(
    sameInvitationPanel(original, {
      ...original,
      recipients: [{ emailHash: "panel-email", userId: "staff", mailboxHash: "panel-mailbox" }],
    }),
    true,
  );
  for (const changed of [
    { ...original, organizerMailboxHash: "other" },
    { ...original, organizerEmailHash: "other" },
    { ...original, recipients: [] },
    { ...original, recipients: [{ ...original.recipients[0], emailHash: "other" }] },
  ])
    assert.equal(sameInvitationPanel(original, changed), false);
});

test("client activity logging cannot forge candidate scheduling agreement", async () => {
  const text = readFileSync(new URL("../routes/career-profile.ts", import.meta.url), "utf8");
  const source = ts.createSourceFile("career-profile.ts", text, ts.ScriptTarget.Latest, true);
  const node = source.statements.find(
    (n) =>
      ts.isExpressionStatement(n) &&
      ts.isCallExpression(n.expression) &&
      n.expression.arguments[0]?.getText(source) === '"/portal/log-action"',
  );
  assert.ok(node);
  const code = ts.transpileModule(node.getText(source), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  let handler: (req: unknown, res: unknown) => Promise<unknown>;
  let inserts = 0;
  runInNewContext(code, {
    router: {
      post: (...args: unknown[]) => {
        handler = args.at(-1) as typeof handler;
      },
    },
    validate: () => () => {},
    LogActionBody: {},
    getCandidateId: async () => "candidate",
    candidateActionEventsTable: {},
    db: {
      insert: () => ({
        values: async () => {
          inserts++;
        },
      }),
    },
    logger: { error() {} },
  });
  for (const eventType of [
    "interview_time_confirmed",
    "interview_time_change_requested",
    "interview_time_change_withdrawn",
    "practice_session",
  ]) {
    let status = 200;
    const response = {
      status: (value: number) => {
        status = value;
        return response;
      },
      json: () => {},
    };
    await handler!({ body: { eventType, payload: { proposalVersion: "forged" } } }, response);
    assert.equal(status, eventType === "practice_session" ? 200 : 400);
  }
  assert.equal(inserts, 1, "only the benign telemetry control may insert");
});
