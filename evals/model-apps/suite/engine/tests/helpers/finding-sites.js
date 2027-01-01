'use strict';
// The places where the App Spec's gates make a message, read from their sources: which name their rule (engine/contract/spec-shape.js tag) and which do not
// yet. A message is a text handed to `<list>.push(...)`, or to the lint's own E(...) and W(...), in a file of the contract the gates load. A text a function
// answers and its caller lists is the caller's place.

const fs = require('node:fs');
const path = require('node:path');
const { PLUGIN_ROOT } = require('../../../scripts/tests/helpers/plugin-root.js');
const { loadVendoredTypeScript } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'typescript-compiler.js'));

const CONTRACT = path.join(PLUGIN_ROOT, 'engine', 'contract');
const FILES = Object.freeze(['app-spec.js', 'app-theme.js', 'bpf-settlement.js', 'chart-reconcile.js', 'command-reconcile.js', 'configuration-artifacts.js', 'dashboard-reconcile.js', 'form-page-embeds.js',
  'reconcile-common.js', 'rule-settlement.js', 'sample-row-values.js', 'schema-feature-contract.js', 'spec-lint.js', 'spec-shape.js']);

/** { rules: Set of the rules named, untagged: { file: [the text, each value in it as {}] } }, in the order of the source. */
function findingSites() {
  const ts = loadVendoredTypeScript();
  const { SyntaxKind } = ts;
  const rules = new Set();
  const untagged = {};
  const textOf = (node) => {
    if (ts.isParenthesizedExpression(node)) return textOf(node.expression);
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
    if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map((span) => `{}${span.literal.text}`).join('');
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === SyntaxKind.PlusToken) {
      const parts = [textOf(node.left), textOf(node.right)];
      return parts.every((p) => p === null) ? null : parts.map((p) => (p === null ? '{}' : p)).join('');
    }
    if (ts.isConditionalExpression(node)) return textOf(node.whenTrue);
    return null;
  };
  for (const file of FILES) {
    const source = ts.createSourceFile(file, fs.readFileSync(path.join(CONTRACT, file), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    (function visit(node) {
      if (ts.isCallExpression(node)) {
        const called = node.expression;
        const [first, named] = node.arguments; // tag(list, rule, ...), during(list, rule, ...)
        if (ts.isIdentifier(called) && ['tag', 'during'].includes(called.text) && named && ts.isStringLiteral(named)) rules.add(named.text);
        const lists = (ts.isPropertyAccessExpression(called) && called.name.text === 'push') || (ts.isIdentifier(called) && ['E', 'W', 'warn', 'error'].includes(called.text));
        // tag(list, null, at, text): its place is known, and no rule.
        const placed = first && ts.isCallExpression(first) && ts.isIdentifier(first.expression) && first.expression.text === 'tag' && first.arguments[1].kind === SyntaxKind.NullKeyword ? first.arguments[3] : first;
        const text = lists && node.arguments.length === 1 ? textOf(placed) : null;
        // A text of one word is a value of some other list.
        if (text !== null && /[A-Za-z]{2,}[\s\S]* [\s\S]*[A-Za-z]{2,}/.test(text)) (untagged[file] = untagged[file] || []).push(text.length > 160 ? `${text.slice(0, 160)}...` : text);
      }
      ts.forEachChild(node, visit);
    })(source);
  }
  return { rules, untagged };
}

module.exports = { findingSites };
