/**
 * Native columns/defaults for the erasure SQL dependency closure only.
 * This is not a deployed RLS, provider, storage, or full-schema migration test.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { isTable, getTableName } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import * as schema from "@workspace/db";
import { CANDIDATE_LINKED_TABLES } from "../src/lib/candidate-erasure";

async function main() {
  const expected = process.env.ERASURE_FIXTURE_DATA_DIRECTORY;
  assert.match(expected ?? "", /^\/tmp\/erasure-sandbox-[^/]+\/data$/);
  const {
    rows: [identity],
  } = await schema.pool.query(
    "SELECT current_setting('data_directory') AS directory, inet_server_addr() AS address",
  );
  assert.equal(identity.directory, expected);
  assert.equal(identity.address, null);
  const required = new Set<string>(CANDIDATE_LINKED_TABLES);
  // Include indirect children and retained compliance dependencies. No fallback
  // to another database or schema is possible in this empty cluster.
  for (const path of [
    "../src/lib/candidate-erasure.ts",
    "../src/lib/candidate-account-erasure.ts",
    "../src/lib/qor-interview-erasure.ts",
    "../src/lib/erasure-cleanup.ts",
  ]) {
    const source = readFileSync(new URL(path, import.meta.url), "utf8");
    for (const match of source.matchAll(/\b(?:FROM|JOIN|UPDATE|INTO|USING)\s+([a-z_]+)/g))
      required.add(match[1]!);
  }
  for (const name of [
    "tenants",
    "jobs",
    "interview_summaries",
    "interview_schedules",
    "recruiting_journeys",
    "decision_events",
    "fee_line_items",
    "auth_session_revocations",
    "http_access_logs",
  ])
    required.add(name);
  const selected: Record<string, unknown> = {};
  for (const [name, table] of Object.entries(schema)) {
    if (!isTable(table) || !required.has(getTableName(table))) continue;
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
  for (const original of statements) {
    if (/^\s*ALTER TABLE[\s\S]*FOREIGN KEY/.test(original)) continue;
    // Embeddings are deleted by owner only; this local PostgreSQL distribution
    // has no pgvector. No embedding values or similarity logic are exercised.
    const statement = original.replace(/\bvector\(\d+\)/g, "text");
    if (/\bUSING hnsw\b/i.test(statement)) continue;
    assert.match(
      statement,
      /^\s*(CREATE (TYPE|TABLE|UNIQUE INDEX|INDEX)\b|ALTER TABLE "[a-z_]+" ENABLE ROW LEVEL SECURITY;)/,
    );
    await schema.pool.query(statement);
  }
  await schema.pool.query(`
    ALTER TABLE interview_summaries ADD FOREIGN KEY (interview_session_id)
      REFERENCES interview_sessions(id) ON DELETE RESTRICT;
    ALTER TABLE interview_schedules ADD FOREIGN KEY (application_id)
      REFERENCES applications(id) ON DELETE RESTRICT;
    CREATE ROLE lexy_app;
    GRANT USAGE ON SCHEMA public TO lexy_app;
    GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO lexy_app;
  `);
}
main().finally(() => schema.pool.end());
