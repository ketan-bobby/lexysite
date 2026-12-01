import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";

// Execute current source, not a copied policy. No application imports: no DB
// handles, bootstrap workers, model clients, email clients or network listeners.
function ast(path: string) {
  return ts.createSourceFile(
    path,
    readFileSync(new URL(path, import.meta.url), "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
}
const jobs = ast("./jobs.ts");
function find(source: ts.SourceFile, predicate: (node: ts.Node) => boolean): ts.Node {
  const matches: ts.Node[] = [];
  function visit(node: ts.Node) {
    if (predicate(node)) matches.push(node);
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.equal(matches.length, 1, "source contract changed; re-audit the boundary");
  return matches[0]!;
}
const create = find(
  jobs,
  (node) =>
    ts.isCallExpression(node) &&
    node.expression.getText(jobs) === "router.post" &&
    ts.isStringLiteral(node.arguments[0]!) &&
    node.arguments[0].text === "/jobs",
) as ts.CallExpression;
const fanout = find(
  jobs,
  (node) => ts.isFunctionDeclaration(node) && node.name?.text === "fanOutRoleOpenAlerts",
);
function execute<T>(code: string, context: Record<string, unknown>): T {
  const exports = {};
  const compiled = ts.transpileModule(code, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  runInNewContext(compiled, { exports, ...context });
  return exports as T;
}
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const job = {
  id: "job",
  tenantId: "employer",
  title: "Engineer",
  status: "published",
  isConfidential: false,
};
const logger = {
  info() {},
  warn(error: unknown) {
    assert.fail(`unexpected fan-out failure: ${JSON.stringify(error)}`);
  },
  error(error: unknown) {
    assert.fail(`unexpected agent failure: ${JSON.stringify(error)}`);
  },
};

async function createJob(
  role = "tenant_admin",
  description = "A sufficiently detailed factual job description",
) {
  const calls: unknown[][] = [];
  const writes: unknown[] = [];
  let status = 200;
  let body: unknown;
  const jobsTable = { name: "jobs" };
  const { handler } = execute<{ handler: (req: unknown, res: unknown) => Promise<void> }>(
    `export const handler = ${create.arguments.at(-1)!.getText(jobs)};`,
    {
      getCallerUser: async () => ({ id: "staff", tenantId: "employer", role }),
      STAFF_ROLES: ["tenant_admin"],
      CONFIGURE_RECRUITING_ROLES: ["tenant_admin"],
      checkJobCreationAllowed: async () => ({ allowed: true }),
      generateWorkOrderNumber: async () => "WO-SYNTHETIC",
      validateRecruiterIds: async () => true,
      syncJobRecruiters: async () => {},
      jobWithCount: async (row: unknown) => row,
      jobsTable,
      db: {
        // A career-profile read, assessment write, or new scoring query fails
        // loudly instead of silently returning a permissive empty fixture.
        select() {
          assert.fail("job creation must not read private profiles");
        },
        insert(table: unknown) {
          assert.equal(table, jobsTable, "creation cannot write candidate hiring evidence");
          return {
            values(value: unknown) {
              writes.push(plain(value));
              return { returning: async () => [{ ...plain(value), id: job.id }] };
            },
          };
        },
      },
      orchestrator: {
        triggerAgent: async (...args: unknown[]) => {
          calls.push(plain(args));
        },
      },
      logger,
    },
  );
  const res = {
    status(code: number) {
      status = code;
      return res;
    },
    json(value: unknown) {
      body = plain(value);
      return res;
    },
  };
  // Private-looking unknown input must not enter the explicit job/ICP payload.
  await handler(
    {
      body: {
        title: job.title,
        description,
        baselineConversation: ["PRIVATE_BASELINE"],
        aiSummary: "PRIVATE_SUMMARY",
        interviewQualityScore: 0,
        growthAreas: ["PRIVATE_GAPS"],
      },
    },
    res,
  );
  return { status, body, calls, writes };
}

test("creation uses only job facts, never private profile reads or candidate scoring writes", async () => {
  const result = await createJob();
  assert.equal(result.status, 201);
  assert.equal(result.writes.length, 1);
  assert.equal(JSON.stringify(result).includes("PRIVATE_"), false);
  assert.deepEqual(result.calls, [
    [
      "icp",
      {
        jobId: job.id,
        title: job.title,
        description: "A sufficiently detailed factual job description",
      },
      "orchestrator",
    ],
  ]);
});

test("valid job changes still reach ICP; short descriptions and candidate callers do not trigger it", async () => {
  const changed = await createJob(
    "tenant_admin",
    "A different legitimate role description for hiring",
  );
  assert.equal(
    (changed.calls[0]![1] as { description: string }).description,
    "A different legitimate role description for hiring",
  );
  assert.equal((await createJob("tenant_admin", "short")).calls.length, 0);
  const denied = await createJob("candidate");
  assert.equal(denied.status, 403);
  assert.deepEqual(denied.calls, []);
  assert.deepEqual(denied.writes, []);
});

async function alertFanout(profiles: Record<string, unknown>[], overrides = {}) {
  const callbacks: unknown[] = [];
  const projections: string[][] = [];
  const careerTable = new Proxy(
    {},
    {
      get(_target, field) {
        assert.ok(
          ["candidateId", "targetCompanies"].includes(String(field)),
          `private career column ${String(field)} must never be selected`,
        );
        return field;
      },
    },
  );
  const jobsTable = {
    id: "id",
    title: "title",
    tenantId: "tenantId",
    status: "status",
    isConfidential: "isConfidential",
  };
  const tenantsTable = { id: "tenantId", name: "name" };
  const code = fanout
    .getText(jobs)
    .replace('await import("@workspace/db")', "modules.db")
    .replace('await import("../lib/market-event-emitter")', "modules.emitter");
  assert.ok(!code.includes("import("), "unexpected dependency must be explicitly isolated");
  const { run } = execute<{ run: (id: string) => Promise<void> }>(
    `${code}\nexport const run = fanOutRoleOpenAlerts;`,
    {
      modules: {
        db: { candidateCareerProfilesTable: careerTable },
        emitter: {
          recordRoleOpenAtTarget: async (value: unknown) => {
            callbacks.push(plain(value));
          },
        },
      },
      jobsTable,
      tenantsTable,
      logger,
      eq: () => true,
      // Fan-out intentionally outlives the employer request and crosses
      // candidate tenants. Substitute its independent administrative handle.
      db: {
        select() {
          assert.fail("fan-out must not reuse the employer request connection");
        },
      },
      dbAdmin: {
        select(selection: Record<string, string>) {
          return {
            from(table: unknown) {
              if (table === careerTable) {
                projections.push(Object.values(selection));
                return Promise.resolve(
                  profiles.map((profile) =>
                    Object.fromEntries(
                      Object.entries(selection).map(([key, column]) => [key, profile[column]]),
                    ),
                  ),
                );
              }
              const row =
                table === jobsTable ? { ...job, ...overrides } : { name: "Synthetic Employer" };
              return { where: () => ({ limit: async () => [row] }) };
            },
          };
        },
      },
    },
  );
  await run(job.id);
  return { callbacks, projections };
}

test("only subscription and identity are read; private baseline changes cannot affect alert output", async () => {
  const profile = {
    candidateId: "candidate-in-another-tenant",
    targetCompanies: ["Synthetic Employer"],
    baselineConversation: ["PRIVATE_BASELINE"],
    aiSummary: "PRIVATE_COACHING",
    interviewQualityScore: 0,
    profileCompleteness: 0,
    growthAreas: ["PRIVATE_GAPS"],
    transcriptEnglish: "PRIVATE_TRANSCRIPT",
    recordingUrl: "PRIVATE_RECORDING",
    resumeSignals: { practiceScore: 0 },
  };
  const before = await alertFanout([profile]);
  const after = await alertFanout([
    {
      ...profile,
      baselineConversation: [],
      aiSummary: "CHANGED_PRIVATE_COACHING",
      interviewQualityScore: 100,
      profileCompleteness: 100,
      growthAreas: [],
      transcriptEnglish: "CHANGED",
      recordingUrl: null,
      resumeSignals: { practiceScore: 100 },
    },
  ]);
  assert.deepEqual(before, after);
  assert.deepEqual(before.projections, [["candidateId", "targetCompanies"]]);
  assert.deepEqual(before.callbacks, [
    {
      candidateId: profile.candidateId,
      jobId: job.id,
      companyName: "Synthetic Employer",
      roleTitle: job.title,
    },
  ]);
});

test("subscription changes are meaningful; internal/confidential roles and malformed subscriptions stay quiet", async () => {
  const subscribed = { candidateId: "candidate", targetCompanies: ["Synthetic Employer"] };
  for (const targets of [[], ["Another Company"], null, "Synthetic Employer", [null, 42, ""]]) {
    assert.deepEqual(
      (await alertFanout([{ ...subscribed, targetCompanies: targets }])).callbacks,
      [],
    );
  }
  assert.equal(
    (await alertFanout([{ ...subscribed, targetCompanies: [null, 42, "Synthetic Employer"] }]))
      .callbacks.length,
    1,
  );
  for (const overrides of [
    { status: "active" },
    { status: "pending_approval" },
    { isConfidential: true },
  ]) {
    assert.deepEqual(await alertFanout([subscribed], overrides), {
      callbacks: [],
      projections: [],
    });
  }
});

test("ICP delegation discards unrelated private input; the generator reads job criteria, not career profiles", async () => {
  const source = ast("../lib/agents/orchestrator.ts");
  const method = find(
    source,
    (node) => ts.isMethodDeclaration(node) && node.name.getText(source) === "_runICP",
  ) as ts.MethodDeclaration;
  const inputs: unknown[] = [];
  const { run } = execute<{ run: (value: unknown) => Promise<unknown> }>(
    `export async function run(input) ${method.body!.getText(source)}`,
    {
      logger,
      generateIcpForJob: async (input: unknown) => {
        inputs.push(plain(input));
        return { id: "icp" };
      },
    },
  );
  await run({ jobId: job.id, baselineConversation: ["PRIVATE"], interviewQualityScore: 0 });
  assert.deepEqual(inputs, [{ jobId: job.id }]);
  const generator = ast("../lib/icp-generator.ts");
  const tables: string[] = [];
  function visit(node: ts.Node) {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "from"
    )
      tables.push(node.arguments[0]!.getText(generator));
    ts.forEachChild(node, visit);
  }
  visit(generator);
  assert.deepEqual([...new Set(tables)], ["jobsTable", "icpTable"]);
});
