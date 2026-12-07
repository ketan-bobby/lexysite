import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";

// Guard candidate-facing reads against accidentally reusing internally approved
// work orders as if they were employer-published opportunities.
function routeHandler(file: string, route: string) {
  const source = ts.createSourceFile(
    file,
    readFileSync(new URL(file, import.meta.url), "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const matches: ts.CallExpression[] = [];
  function visit(node: ts.Node) {
    if (
      ts.isCallExpression(node) &&
      node.expression.getText(source) === "router.get" &&
      ts.isStringLiteral(node.arguments[0]) &&
      node.arguments[0].text === route
    )
      matches.push(node);
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.equal(matches.length, 1, `${route} must have exactly one GET controller`);
  return { source, body: matches[0]!.arguments.at(-1)!.getText(source) };
}

test("candidate opportunity list only queries employer-published, non-confidential roles", () => {
  const { body } = routeHandler("./career-profile.ts", "/portal/opportunities");
  assert.match(
    body,
    /\.where\(and\(eq\(jobsTable\.status, "published"\), eq\(jobsTable\.isConfidential, false\)\)\)/,
  );
  assert.doesNotMatch(body, /\.where\(inArray\(jobsTable\.status, \["active", "paused"\]\)\)/);
});

test("public career list and detail do not disclose confidential jobs", () => {
  const list = routeHandler("./public.ts", "/jobs").body;
  const detail = routeHandler("./public.ts", "/jobs/:id").body;
  assert.match(
    list,
    /\.where\(and\(eq\(jobsTable\.status, "published"\), eq\(jobsTable\.isConfidential, false\)\)\)/,
  );
  assert.match(
    detail,
    /\.where\(and\(eq\(jobsTable\.id, req\.params\.id\), eq\(jobsTable\.isConfidential, false\)\)\)/,
  );
  assert.match(detail, /rows\[0\]\.status !== "published"/);
});
