/**
 * Native column/enum definitions only: no shared data, triggers or RLS.
 * This intentionally proves handler predicates without relying on RLS.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { getTableConfig } from "drizzle-orm/pg-core";
import * as schema from "@workspace/db";

async function main() {
  const expected = process.env.COMPLIANCE_FIXTURE_DATA_DIRECTORY;
  assert.ok(expected?.includes("/compliance-analytics-"));
  const {
    rows: [identity],
  } = await schema.pool.query(
    "SELECT current_setting('data_directory') AS directory, inet_server_addr() AS address",
  );
  assert.equal(identity.directory, expected);
  assert.equal(identity.address, null);
  const selected: Record<string, unknown> = {};
  for (const name of [
    "tenantsTable",
    "usersTable",
    "candidatesTable",
    "jobsTable",
    "applicationsTable",
    "candidateDemographicsTable",
    "candidateEventsTable",
    "aiDecisionLogTable",
    "jobRecruitersTable",
    "recruiterAdminClientsTable",
    "recruiterManagersTable",
    "recruitingWorkflowsTable",
    "recruitingWorkflowEventsTable",
  ] as const) {
    const table = schema[name];
    assert.ok(table, name);
    selected[name] = table;
    for (const column of getTableConfig(table).columns) {
      const enumColumn = column as typeof column & { enum?: { enumName: string } };
      if (enumColumn.enum) selected[`enum_${enumColumn.enum.enumName}`] = enumColumn.enum;
    }
  }
  const require = createRequire(new URL("../../../lib/db/package.json", import.meta.url));
  const { generateDrizzleJson, generateMigration } = await import(
    require.resolve("drizzle-kit/api")
  );
  const statements: string[] = await generateMigration(
    generateDrizzleJson({}),
    generateDrizzleJson(selected),
  );
  for (const statement of statements) {
    // Unrelated foreign-key parents are deliberately outside this fixture.
    if (/^\s*ALTER TABLE[\s\S]*FOREIGN KEY/.test(statement)) continue;
    assert.match(statement, /^\s*CREATE (TYPE|TABLE|UNIQUE INDEX|INDEX)\b/);
    await schema.pool.query(statement);
  }
}
main().finally(() => schema.pool.end());
