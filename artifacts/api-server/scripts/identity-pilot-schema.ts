/**
 * Bootstrap only the tables cloned by the journey fixture from native Drizzle
 * definitions. This process can connect only to its caller's new local cluster.
 * Deliberately does not claim shared-database RLS/foreign-key acceptance.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { getTableConfig } from "drizzle-orm/pg-core";
import * as schema from "@workspace/db";

async function main() {
  const expected = process.env.IDENTITY_FIXTURE_DATA_DIRECTORY;
  assert.ok(expected?.includes("/identity-pilot-"));
  const [identity] = (
    await schema.pool.query(
      "SELECT current_setting('data_directory') AS directory, inet_server_addr() AS address",
    )
  ).rows;
  assert.equal(identity.directory, expected);
  assert.equal(identity.address, null);
  const suite = await readFile(
    new URL("../src/routes/recruiting-workflow-journey.integration.test.ts", import.meta.url),
    "utf8",
  );
  const declarations = suite.split("fixture = await createTransactionalDb([")[1]?.split("]);")[0];
  assert.ok(declarations);
  const names = [...declarations.matchAll(/tables\.(\w+)/g)].map((m) => m[1]);
  assert.ok(names.length > 25);
  const selected: Record<string, unknown> = {};
  for (const name of names) {
    const table = schema[name as keyof typeof schema];
    assert.ok(table);
    selected[name] = table;
    for (const column of getTableConfig(table as Parameters<typeof getTableConfig>[0]).columns) {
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
    // Preserve native columns/defaults/unique indexes used by the private clone.
    // Foreign keys would require unrelated app tables outside this fixture.
    if (/^\s*ALTER TABLE[\s\S]*FOREIGN KEY/.test(statement)) continue;
    assert.match(statement, /^\s*CREATE (TYPE|TABLE|UNIQUE INDEX|INDEX)\b/);
    await schema.pool.query(statement);
  }
}
main().finally(() => schema.pool.end());
