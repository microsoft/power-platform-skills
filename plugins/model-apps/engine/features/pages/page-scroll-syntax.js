'use strict';
// The small TypeScript helpers of the page-scroll check (page-scroll.js), and the read/unread value shape they answer in. Each takes the
// compiler the check was handed as `ts`; none reads anything else. A cohesive part moved out of the check's
// own file, which is over the line budget.

// A value read from a style object: known (`{ known: true, value }`) or not (`{ known: false, reason, node }`).
const known = (value) => ({ known: true, value });
const unread = (reason, node) => ({ known: false, reason, node });

function strip(ts, node) {
  let n = node;
  while (n && (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) || ts.isTypeAssertionExpression(n) || (ts.isSatisfiesExpression && ts.isSatisfiesExpression(n)))) n = n.expression;
  return n;
}

function isNothing(ts, e) {
  return e.kind === ts.SyntaxKind.NullKeyword || e.kind === ts.SyntaxKind.TrueKeyword || e.kind === ts.SyntaxKind.FalseKeyword
    || (ts.isIdentifier(e) && e.text === 'undefined') || ts.isVoidExpression(e);
}

function lastSegment(tag) {
  return tag.slice(tag.lastIndexOf('.') + 1);
}

function isIntrinsic(tag) {
  return /^[a-z]/.test(tag) && !tag.includes('.');
}

function propertyName(ts, name) {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) return name.text;
  if (ts.isComputedPropertyName(name)) {
    const e = strip(ts, name.expression);
    if (ts.isStringLiteralLike(e) || ts.isNumericLiteral(e)) return e.text;
  }
  return null;
}

// A value as written: a string or a number. Anything else (a token, a variable, a call, a template with a substitution) is unread.
function readValue(ts, node) {
  const e = strip(ts, node);
  if (ts.isStringLiteralLike(e)) return known(e.text);
  if (ts.isNumericLiteral(e)) return known(Number(e.text));
  if (ts.isPrefixUnaryExpression(e) && e.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(e.operand)) return known(-Number(e.operand.text));
  return unread('unread-value', e);
}

// Every `return` of a function body, in source order, not counting functions and classes nested in it.
function returnsOf(ts, body) {
  const out = [];
  const visit = (n) => {
    if (ts.isReturnStatement(n)) {
      if (n.expression) out.push(n.expression);
      return;
    }
    if (n !== body && (ts.isFunctionLike(n) || ts.isClassLike(n))) return;
    ts.forEachChild(n, visit);
  };
  visit(body);
  return out;
}

module.exports = { known, unread, strip, isNothing, lastSegment, isIntrinsic, propertyName, readValue, returnsOf };
