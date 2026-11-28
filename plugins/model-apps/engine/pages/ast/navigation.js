'use strict';

// PROTOTYPE (parser-versus-lexer study). The navigation oracle's question (pageref-resolver.js) asked of the parse alone: which `navigateTo({ pageType: 'generative', pageId })` calls does
// the page make, what kind of pageId does each pass, and which PAGEREF_ tokens stand anywhere else (stray)?

const { parsePage, unwrap, propertyName } = require('./parse.js');

const PAGEREF_TOKEN = /PAGEREF_([A-Za-z0-9_-]+)/g;
const CANONICAL = /^"PAGEREF_([A-Za-z0-9_-]+)"$/;

function calleeName(ts, callee) {
  const c = unwrap(ts, callee);
  if (ts.isIdentifier(c)) return c.text;
  if (ts.isPropertyAccessExpression(c)) return c.name.text;
  if (ts.isElementAccessExpression(c) && ts.isStringLiteralLike(c.argumentExpression)) return c.argumentExpression.text;
  return null;
}

function lastProperty(ts, object, name) {
  let found = null;
  for (const p of object.properties) if (ts.isPropertyAssignment(p) && propertyName(ts, p.name) === name) found = p;
  return found;
}

/**
 * @returns {{ parses: boolean, targets: object[], strays: object[] }} `parses` false: the parser cannot answer, and the caller must refuse.
 */
function navigationAst(ts, src, options = {}) {
  const text = String(src == null ? '' : src);
  const page = parsePage(ts, text, options);
  if (!page.parses) return { parses: false, targets: [], strays: [] };
  const targets = [];
  const visit = (node) => {
    if (ts.isCallExpression(node) && calleeName(ts, node.expression) === 'navigateTo' && node.arguments.length > 0) {
      const arg = unwrap(ts, node.arguments[0]);
      const pageType = ts.isObjectLiteralExpression(arg) ? lastProperty(ts, arg, 'pageType') : null;
      const pageTypeValue = pageType && unwrap(ts, pageType.initializer);
      // A key the parse cannot name (a spread, an accessor, a method, a computed key) may set pageType or pageId at run time. Written AFTER the literal keys it
      // overrides them; written before, the literal keys override it:
      //   navigateTo({ ...{ pageId: "ignored" }, pageType: "generative", pageId: "PAGEREF_x" })                          the spread is overridden
      //   navigateTo({ pageType: "generative", pageId: "PAGEREF_x", get [typeKey]() { return "entityrecord"; } })   the getter overrides
      // so a call with one after either literal key is read by its tokens alone, as malformed, and refused.
      const props = ts.isObjectLiteralExpression(arg) ? arg.properties : [];
      const literalAt = [props.indexOf(pageType), props.indexOf(lastProperty(ts, arg, 'pageId'))].filter((k) => k >= 0);
      const firstLiteral = literalAt.length ? Math.min(...literalAt) : -1;
      const opaque = props.some((p, k) => firstLiteral >= 0 && k > firstLiteral
        && ((!ts.isPropertyAssignment(p) && !ts.isShorthandPropertyAssignment(p)) || (p.name && propertyName(ts, p.name) === null)));
      if (opaque && /PAGEREF_/.test(text.slice(arg.getStart(page.sf), arg.end))) {
        const m = /PAGEREF_([A-Za-z0-9_-]+)/.exec(text.slice(arg.getStart(page.sf), arg.end));
        targets.push({ kind: 'pageref-malformed', key: m[1], raw: 'opaque object', valueStart: arg.getStart(page.sf), valueEnd: arg.end });
      } else if (pageTypeValue && ts.isStringLiteralLike(pageTypeValue) && pageTypeValue.text === 'generative') {
        const pageId = lastProperty(ts, arg, 'pageId');
        if (pageId) {
          let value = pageId.initializer;
          while (ts.isAsExpression(value) || ts.isSatisfiesExpression(value)) value = value.expression;
          const valueStart = pageId.initializer.getStart(page.sf);
          const valueEnd = pageId.initializer.end;
          const raw = text.slice(value.getStart(page.sf), value.end);
          const tokens = [...text.slice(valueStart, valueEnd).matchAll(PAGEREF_TOKEN)];
          const canonical = CANONICAL.exec(raw);
          if (ts.isStringLiteral(value) && canonical) targets.push({ kind: 'pageref', key: canonical[1], valueStart, valueEnd });
          else if (tokens.length > 0) targets.push({ kind: 'pageref-malformed', key: tokens[0][1], raw, valueStart, valueEnd });
          else if (ts.isStringLiteral(value)) targets.push({ kind: 'literal', pageId: value.text, valueStart, valueEnd });
          else targets.push({ kind: 'dynamic', raw, valueStart, valueEnd });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(page.sf);
  const counted = targets.filter((t) => t.kind === 'pageref' || t.kind === 'pageref-malformed');
  const strays = [];
  for (const m of text.matchAll(PAGEREF_TOKEN)) {
    if (counted.some((t) => m.index >= t.valueStart && m.index < t.valueEnd)) continue;
    strays.push({ token: m[0], key: m[1], start: m.index });
  }
  return { parses: true, targets, strays };
}

module.exports = { navigationAst };
