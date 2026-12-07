import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// Orval's newer nullish-only checks enable queries for empty IDs. Keep the
// existing truthy-ID behavior without editing generated code or overriding a
// caller's explicit query options, which are spread after this default.
const file = fileURLToPath(new URL("../../api-client-react/src/generated/api.ts", import.meta.url));
const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);

function legacyEnabled(expression) {
  const identifiers = new Map();
  function collect(node) {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
    ) {
      return collect(node.left) && collect(node.right);
    }
    if (
      !ts.isBinaryExpression(node) ||
      node.operatorToken.kind !== ts.SyntaxKind.ExclamationEqualsEqualsToken
    )
      return false;
    if (!ts.isIdentifier(node.left)) return false;
    const flag =
      node.right.kind === ts.SyntaxKind.NullKeyword
        ? 1
        : ts.isIdentifier(node.right) && node.right.text === "undefined"
          ? 2
          : 0;
    if (!flag) return false;
    identifiers.set(node.left.text, (identifiers.get(node.left.text) ?? 0) | flag);
    return true;
  }
  if (
    !collect(expression) ||
    !identifiers.size ||
    [...identifiers.values()].some((mask) => mask !== 3)
  )
    return undefined;
  return [...identifiers.keys()]
    .map((name) =>
      ts.factory.createPrefixUnaryExpression(
        ts.SyntaxKind.ExclamationToken,
        ts.factory.createPrefixUnaryExpression(
          ts.SyntaxKind.ExclamationToken,
          ts.factory.createIdentifier(name),
        ),
      ),
    )
    .reduce((left, right) =>
      ts.factory.createBinaryExpression(left, ts.SyntaxKind.AmpersandAmpersandToken, right),
    );
}

const result = ts.transform(source, [
  (context) => {
    function rewrite(node) {
      if (ts.isPropertyAssignment(node) && node.name.getText(source) === "enabled") {
        const expression = legacyEnabled(node.initializer);
        if (expression) return ts.factory.updatePropertyAssignment(node, node.name, expression);
      }
      return ts.visitEachChild(node, rewrite, context);
    }
    function visit(node) {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        /^(get|use).+QueryOptions$/.test(node.name.text) &&
        node.initializer
      ) {
        return ts.factory.updateVariableDeclaration(
          node,
          node.name,
          node.exclamationToken,
          node.type,
          ts.visitNode(node.initializer, rewrite),
        );
      }
      return ts.visitEachChild(node, visit, context);
    }
    return (node) => ts.visitNode(node, visit);
  },
]);

try {
  writeFileSync(file, ts.createPrinter().printFile(result.transformed[0]));
} finally {
  result.dispose();
}
