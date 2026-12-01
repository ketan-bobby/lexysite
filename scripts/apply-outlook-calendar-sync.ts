import { readFile } from "node:fs/promises";
import { pool } from "../lib/db/src/index";

try {
  const expectedDatabase = process.argv
    .find((arg) => arg.startsWith("--expect-database="))
    ?.split("=")[1];
  const expectedOid = process.argv.find((arg) => arg.startsWith("--expect-oid="))?.split("=")[1];
  if (expectedDatabase || expectedOid) {
    const result = await pool.query(
      "SELECT current_database() AS name, (SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid",
    );
    if (result.rows[0]?.name !== expectedDatabase || result.rows[0]?.oid !== expectedOid)
      throw new Error(
        "Database target differs from the verified development database; no migration was applied.",
      );
  }
  const ddl = await readFile(
    new URL("../lib/db/drizzle/0119_outlook_calendar_sync.sql", import.meta.url),
    "utf8",
  );
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('outlook-calendar-sync-schema', 0))",
    );
    await client.query(ddl);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
} finally {
  await pool.end();
}
