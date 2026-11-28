'use strict';

// PROTOTYPE (parser-versus-lexer study). The Griffel check's question (griffel-styles.js griffelStyleProblems) asked of the parse alone: does a makeStyles call write one of Griffel's ten
// unsupported shorthands (unsupported-shorthand), or hold a style object the check cannot see (unread-style-object)? The core rules only — the checker's messages,
// owners, branches and arms are not reproduced; the study compares the multiset of `code:property`.

const { parsePage, unwrap, propertyName } = require('./parse.js');

const UNSUPPORTED = new Set(['all', 'borderColor', 'borderStyle', 'borderWidth', 'borderBlock', 'borderBlockStart', 'borderBlockEnd', 'borderInline',
  'borderInlineStart', 'borderInlineEnd']);
const GRIFFEL_MODULES = new Set(['@fluentui/react-components', '@griffel/react', '@griffel/core']);
const PROPERTY_KEY = /^-?[A-Za-z][A-Za-z0-9-]*$/;
const isPropertyKey = (name) => name.startsWith('--') || PROPERTY_KEY.test(name);

function bindings(ts, sf) {
  const styleFns = new Set(['makeStyles']);
  const namespaces = new Set();
  const helpers = new Map();
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || !GRIFFEL_MODULES.has(st.moduleSpecifier.text) || !st.importClause) continue;
    const nb = st.importClause.namedBindings;
    if (nb && ts.isNamespaceImport(nb)) namespaces.add(nb.name.text);
    if (nb && ts.isNamedImports(nb)) {
      for (const el of nb.elements) {
        const imported = (el.propertyName || el.name).text;
        if (imported === 'makeStyles') styleFns.add(el.name.text);
        if (imported === 'shorthands' || imported === 'typographyStyles') helpers.set(el.name.text, imported);
      }
    }
  }
  return { styleFns, namespaces, helpers };
}

/**
 * @returns {{ parses: boolean, calls: number, problems: { code: string, property?: string, at: number }[] }}
 */
function griffelAst(ts, src, options = {}) {
  const text = String(src == null ? '' : src).replace(/^\uFEFF/, '');
  const page = parsePage(ts, text, options);
  if (!page.parses) return { parses: false, calls: 0, problems: [] };
  const sf = page.sf;
  const { styleFns, namespaces, helpers } = bindings(ts, sf);
  const problems = [];
  const at = (node) => node.getStart(sf);
  const unread = (node) => problems.push({ code: 'unread-style-object', at: at(node) });
  // The helper a member names (`shorthands.borderColor`, `ns.typographyStyles.body1`), or null.
  const helperOf = (expr) => {
    const e = unwrap(ts, expr);
    if (ts.isIdentifier(e)) return helpers.get(e.text) || null;
    if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression) && namespaces.has(e.expression.text)
      && (e.name.text === 'shorthands' || e.name.text === 'typographyStyles')) return e.name.text;
    return null;
  };
  const trustedSpread = (expr) => {
    const e = unwrap(ts, expr);
    if (ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && helperOf(e.expression.expression) === 'shorthands') {
      if (e.expression.name.text !== 'transition') return true;
      return e.arguments.length !== 1 || ts.isArrayLiteralExpression(e.arguments[0]) || ts.isStringLiteralLike(e.arguments[0]);
    }
    return ts.isPropertyAccessExpression(e) && helperOf(e.expression) === 'typographyStyles';
  };
  const isPrimitive = (v) => ts.isStringLiteralLike(v) || ts.isNumericLiteral(v) || ts.isTemplateExpression(v)
    || v.kind === ts.SyntaxKind.TrueKeyword || v.kind === ts.SyntaxKind.FalseKeyword || v.kind === ts.SyntaxKind.NullKeyword
    || (ts.isPrefixUnaryExpression(v) && ts.isNumericLiteral(v.operand));
  // A value that stands where a style object does.
  const readStyle = (node) => {
    const v = unwrap(ts, node);
    if (ts.isObjectLiteralExpression(v)) return readObject(v);
    if (ts.isBinaryExpression(v) && v.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return readStyle(v.right);
    if (ts.isConditionalExpression(v)) {
      readStyle(v.whenTrue);
      return readStyle(v.whenFalse);
    }
    if (ts.isPrefixUnaryExpression(v) && v.operator === ts.SyntaxKind.ExclamationToken) return undefined;
    return unread(v);
  };
  const readObject = (obj) => {
    for (const m of obj.properties) {
      if (ts.isSpreadAssignment(m)) {
        if (!trustedSpread(m.expression)) readStyle(m.expression);
        continue;
      }
      if (ts.isMethodDeclaration(m) || ts.isGetAccessorDeclaration(m) || ts.isSetAccessorDeclaration(m)) {
        unread(m);
        continue;
      }
      const name = propertyName(ts, m.name);
      if (name === null) {
        // A computed key: a template whose head no unsupported name begins with cannot spell one (the checker's exemption); anything else may be any key.
        const e = ts.isComputedPropertyName(m.name) ? unwrap(ts, m.name.expression) : null;
        if (e && ts.isTemplateExpression(e) && ![...UNSUPPORTED].some((u) => u.startsWith(e.head.text))) continue;
        unread(m);
        continue;
      }
      if (UNSUPPORTED.has(name)) {
        problems.push({ code: 'unsupported-shorthand', property: name, at: at(m.name) });
        continue;
      }
      if (name === 'animationName' || isPropertyKey(name) || ts.isShorthandPropertyAssignment(m)) continue;
      if (!isPrimitive(unwrap(ts, m.initializer))) readStyle(m.initializer);
    }
  };
  const readSlots = (obj) => {
    for (const m of obj.properties) {
      if (ts.isSpreadAssignment(m) || ts.isShorthandPropertyAssignment(m) || ts.isMethodDeclaration(m) || ts.isGetAccessorDeclaration(m) || ts.isSetAccessorDeclaration(m)) {
        unread(m);
        continue;
      }
      if (ts.isPropertyAssignment(m)) readStyle(m.initializer);
    }
  };
  let calls = 0;
  const isStyleCallee = (callee) => {
    const c = unwrap(ts, callee);
    if (ts.isIdentifier(c)) return styleFns.has(c.text);
    return ts.isPropertyAccessExpression(c) && ts.isIdentifier(c.expression) && namespaces.has(c.expression.text) && c.name.text === 'makeStyles';
  };
  const visit = (node) => {
    if (ts.isCallExpression(node) && isStyleCallee(node.expression)) {
      calls += 1;
      const arg = node.arguments.length > 0 ? unwrap(ts, node.arguments[0]) : null;
      if (arg && ts.isObjectLiteralExpression(arg)) readSlots(arg);
      else if (arg) unread(arg);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  problems.sort((a, b) => a.at - b.at);
  return { parses: true, calls, problems };
}

module.exports = { griffelAst };
