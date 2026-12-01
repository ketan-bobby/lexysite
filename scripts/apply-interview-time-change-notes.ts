import { readFile } from "node:fs/promises";
import { pool } from "../lib/db/src/index";

try {
  const expected = process.argv
    .find((arg) => arg.startsWith("--expect-fingerprint="))
    ?.split("=")[1];
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (expected) {
      const result = await client.query(`
        SELECT md5(current_database() || ':' ||
          (SELECT oid::text FROM pg_database WHERE datname = current_database()) ||
          ':' || extract(epoch FROM pg_postmaster_start_time())::text) AS fingerprint
      `);
      if (result.rows[0]?.fingerprint !== expected)
        throw new Error("Unverified database target; no migration applied.");
    }
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('interview-time-change-notes-schema', 0))",
    );
    await client.query(
      await readFile(
        new URL("../lib/db/drizzle/0120_interview_time_change_notes.sql", import.meta.url),
        "utf8",
      ),
    );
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
