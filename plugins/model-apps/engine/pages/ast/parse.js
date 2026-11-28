'use strict';

// PROTOTYPE (parser-versus-lexer differential study). A parser-only reading of a generative page: TypeScript's own TSX parse, with no hand-written lexing. Every consumer prototype in
// this folder asks its question of what this returns and of nothing else. No Node built-ins: the compiler is handed in (`ts`), as the bare-V8 host hands it in.
//
// The one verdict this adds to a consumer's own is `parses`: a page with any parse diagnostic is one the parser "cannot answer" for, and every consumer here fails
// closed on it (its answer is a refusal), because the gate's subject is a page the compile will accept, and the compile reports the same diagnostics.

function isStackOverflow(error) {
  return Boolean(error) && error.name === 'RangeError' && /call stack/i.test(String(error.message));
}

function isLineTerminator(ch) {
  return ch === '\n' || ch === '\r' || ch === '\u2028' || ch === '\u2029';
}

/**
 * @returns {{ sf: object|null, parses: boolean, tooDeep: boolean, diagnostics: string[], code: string, comments: {start:number,end:number,text:string}[] }}
 *   `code`: the page with every comment, string body, template text, JSX text and regex body blanked (line terminators kept), template substitutions kept as code.
 *
 * `memo`: a Map the CALLER owns, so the consumers that ask about one page share one parse. The engine keeps no cache of its own: a module-level one would hold one
 * caller's page text in a process that serves the next caller. One memo belongs to one compiler; it is keyed by the `distrust` predicate and then by the page text.
 */
function parsePage(ts, src, { distrust = null, memo = null } = {}) {
  let perSource = null;
  if (memo) {
    perSource = memo.get(distrust);
    if (!perSource) {
      perSource = new Map();
      memo.set(distrust, perSource);
    }
    if (perSource.has(src)) return perSource.get(src);
  }
  let result;
  try {
    result = read(ts, src, distrust);
  } catch (error) {
    // The parse, or the walk over it (one level of recursion per nested node), ran out of stack: the page nests too deeply (page-nesting.js). Any other throw is a
    // parser that cannot answer, and is not caught.
    if (!isStackOverflow(error)) throw error;
    result = { sf: null, parses: false, tooDeep: true, diagnostics: ['too deep'], code: src, comments: [] };
  }
  if (perSource) perSource.set(src, result);
  return result;
}

function read(ts, src, distrust) {
  const SK = ts.SyntaxKind;
  const sf = ts.createSourceFile('page.tsx', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const diagnostics = sf.parseDiagnostics.map((d) => `${d.start}:${d.code}`);
  const code = src.split('');
  const comments = [];
  const seen = new Set();
  const blank = (from, to) => {
    for (let k = from; k < to; k += 1) if (!isLineTerminator(src[k])) code[k] = ' ';
  };
  const comment = (from, to) => {
    if (seen.has(from)) return;
    seen.add(from);
    blank(from, to);
    comments.push({ start: from, end: to, text: src.slice(from, to) });
  };
  if (src.startsWith('#!')) {
    let end = 2;
    while (end < src.length && !isLineTerminator(src[end])) end += 1;
    comment(0, end);
  }
  const token = (node) => {
    const start = node.getStart(sf);
    if (node.pos < start && node.kind !== SK.JsxText && node.kind !== SK.JsxTextAllWhiteSpaces) {
      for (const range of [...(ts.getTrailingCommentRanges(src, node.pos) || []), ...(ts.getLeadingCommentRanges(src, node.pos) || [])]) {
        if (range.end <= start) comment(range.pos, range.end);
      }
    }
    const end = node.end;
    switch (node.kind) {
      case SK.StringLiteral:
      case SK.NoSubstitutionTemplateLiteral:
        blank(start + 1, end - 1);
        break;
      case SK.TemplateHead:
        blank(start + 1, end - 2);
        break;
      case SK.TemplateMiddle:
        blank(start + 1, end - 2);
        break;
      case SK.TemplateTail:
        blank(start + 1, end - 1);
        break;
      case SK.RegularExpressionLiteral:
        blank(start + 1, src.lastIndexOf('/', end - 1));
        break;
      case SK.JsxText:
      case SK.JsxTextAllWhiteSpaces:
        blank(start, end);
        break;
      default:
        break;
    }
  };
  // `distrust`: a predicate over nodes that another reader reads differently or refuses (typescript-views.js readAnotherWay). One such node and the parse vouches
  // for nothing: the page is one the parser cannot answer for.
  let distrusted = false;
  const visit = (node) => {
    if (ts.isJSDoc(node)) return;
    if (distrust && !distrusted && distrust(ts, src, sf, node)) distrusted = true;
    const children = node.getChildren(sf);
    if (children.length > 0 && !ts.isToken(node)) {
      for (const child of children) visit(child);
      return;
    }
    token(node);
  };
  visit(sf);
  // The comments after the last token (before end of file) belong to the EndOfFileToken, which the walk reached as a token.
  comments.sort((a, b) => a.start - b.start);
  if (distrusted) diagnostics.push('distrusted');
  return { sf, parses: diagnostics.length === 0, tooDeep: false, diagnostics, code: code.join(''), comments };
}

// Strip what does not change a value: parentheses, `x as T`, `x satisfies T`, `x!`.
function unwrap(ts, node) {
  let n = node;
  for (;;) {
    if (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isSatisfiesExpression(n) || ts.isNonNullExpression(n) || ts.isTypeAssertionExpression(n)) n = n.expression;
    else return n;
  }
}

// The name of a property (identifier, string, number, or a computed string literal); null where it is computed from anything else.
function propertyName(ts, name) {
  if (!name) return null;
  if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name)) return name.text;
  if (ts.isStringLiteral(name) || ts.isNumericLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) return name.text;
  if (ts.isComputedPropertyName(name)) {
    const e = unwrap(ts, name.expression);
    if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e) || ts.isNumericLiteral(e)) return e.text;
  }
  return null;
}

function walk(ts, node, fn) {
  const go = (n) => {
    fn(n);
    ts.forEachChild(n, go);
  };
  go(node);
}

module.exports = { parsePage, unwrap, propertyName, walk, isStackOverflow, isLineTerminator };
