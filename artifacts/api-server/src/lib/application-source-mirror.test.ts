import assert from "node:assert/strict";
import { test } from "node:test";
import { PgDialect } from "drizzle-orm/pg-core";
import { applicationSourceMirrorScope } from "./application-source-mirror";

test("application stage mirrors are scoped to both canonical candidate and requisition", () => {
  const dialect = new PgDialect();
  const first = dialect.sqlToQuery(
    applicationSourceMirrorScope("fixture-candidate", "fixture-job-a")!,
  );
  assert.match(first.sql, /normalized_candidate_id/);
  assert.match(first.sql, /raw_data.*->>'jobId'/);
  assert.match(first.sql, / and /i);
  assert.deepEqual(first.params, ["fixture-candidate", "fixture-job-a"]);

  const second = dialect.sqlToQuery(
    applicationSourceMirrorScope("fixture-candidate", "fixture-job-b")!,
  );
  assert.deepEqual(second.params, ["fixture-candidate", "fixture-job-b"]);
  assert.notDeepEqual(first.params, second.params);
  // SQL equality deliberately excludes unbound (NULL jobId) legacy mirrors.
  assert.doesNotMatch(first.sql, /is null| or /i);
});
