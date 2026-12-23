import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { test } from "node:test";
import ts from "typescript";
import { z } from "zod";
import { AtsStageOwnershipConflict, atsStageOwnershipConflict } from "../lib/ats-stage-owner";

// Execute the real route handlers and their real gate/upsert helpers without
// importing application bootstrap, provider clients, mailers or schedulers.
// The canonical stage guard itself is separately exercised against PostgreSQL.
const file = ts.createSourceFile(
  "outcomes.ts",
  readFileSync(new URL("./outcomes.ts", import.meta.url), "utf8"),
  ts.ScriptTarget.Latest,
  true,
);
const code = ts.transpileModule(
  file.statements
    .filter((node) => !ts.isImportDeclaration(node) && !ts.isExportAssignment(node))
    .map((node) => node.getText(file))
    .join("\n"),
  {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  },
).outputText;

function fixture(external: boolean, stage: string) {
  const handlers = new Map<string, (req: any, res: any) => Promise<void>>();
  const tables = Object.fromEntries(
    ["applicationsTable", "candidateOutcomesTable", "candidateEventsTable", "usersTable"].map(
      (name) => [name, { id: `${name}.id`, applicationId: "applicationId" }],
    ),
  );
  const app = { id: "app", tenantId: "employer", candidateId: "candidate", jobId: "job", stage };
  const effects = { stages: 0, writes: 0, events: 0, fees: 0, intelligence: 0 };
  const db = {
    select: () => ({
      from: (table: unknown) => ({
        where: () => ({
          limit: async () =>
            table === tables.usersTable
              ? [{ id: "admin", role: "tenant_admin", tenantId: "employer" }]
              : table === tables.applicationsTable
                ? [app]
                : [],
        }),
      }),
    }),
    insert: () => ({
      values: (patch: object) => {
        effects.writes++;
        return {
          onConflictDoUpdate: () => ({ returning: async () => [{ id: "outcome", ...patch }] }),
        };
      },
    }),
  };
  const router: Record<string, (...args: any[]) => void> = {};
  for (const method of ["get", "put"])
    router[method] = (path, ...args) => handlers.set(path, args.at(-1));
  runInNewContext(code, {
    Router: () => router,
    z,
    db,
    controlDb: db,
    ...tables,
    eq: () => null,
    and: () => null,
    inArray: () => null,
    sql: () => null,
    desc: () => null,
    validate: () => null,
    resolveUser: () => null,
    getAuthUserId: () => "admin",
    getDataScopeTenantIds: async () => ["employer"],
    getRecruiterAssignedJobIds: async () => ["job"],
    logger: { info() {}, error() {}, warn() {} },
    hasControlledOffer: async () => false,
    atsStageOwnershipConflict,
    changeCandidateStage: async () => {
      if (external) throw new AtsStageOwnershipConflict();
      effects.stages++;
    },
    logCandidateEvent: async () => {
      effects.events++;
    },
    actorTypeFromRole: () => "tenant_admin",
    recordOutcome: async () => {
      effects.intelligence++;
    },
    createFeeLineItemIfEligible: async () => {
      effects.fees++;
    },
    canExtendOfficialOffer: (role: string) =>
      ["hr_admin", "tenant_admin", "platform_admin"].includes(role),
    notifyOfferHandoff: async () => {},
    PULSE_QUESTIONS: [],
    crypto,
  });
  return { effects, handlers };
}

for (const [action, stage] of [
  ["accept-verbal-offer", "offer_recommended"],
  ["decline-verbal-offer", "offer_recommended"],
  ["extend-offer", "verbal_offer_accepted"],
  ["accept-offer", "offer_extended"],
  ["decline-offer", "offer_extended"],
  ["hire", "offer_accepted"],
  ["start", "hired"],
]) {
  test(`${action} returns an explicit ATS conflict without outcome, fee or hiring side effects; native action still works`, async () => {
    for (const external of [true, false]) {
      const f = fixture(external, stage);
      const handler = f.handlers.get(`/outcomes/:applicationId/${action}`);
      assert.ok(handler);
      let status = 200;
      let body: any;
      await handler(
        { params: { applicationId: "app" }, body: {} },
        {
          status(value: number) {
            status = value;
            return this;
          },
          json(value: unknown) {
            body = value;
          },
        },
      );
      assert.equal(status, external ? 409 : 200, JSON.stringify(body));
      if (external) {
        assert.equal(body.code, "ATS_STAGE_OWNED");
        assert.ok(
          Object.values(f.effects).every((value) => value === 0),
          "blocked hiring actions must have no downstream effects",
        );
      } else {
        assert.equal(body.ok, true);
        assert.equal(f.effects.stages, 1);
        if (action !== "accept-verbal-offer") {
          assert.equal(f.effects.writes, 1);
          assert.equal(f.effects.events, 1);
        }
      }
    }
  });
}
