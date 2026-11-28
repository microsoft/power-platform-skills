'use strict';

// PROTOTYPE (parser-versus-lexer study). The structure gate's question (page-structure.js) asked of the parse alone: is this a whole module the host can mount?
// Categories: empty, does-not-parse (stands in for the lexer's unbalanced-brackets and stops-mid-statement), reserved-word and empty-type-list (it parses, but the compiler
// refuses it in a module), no-default-export (none, or one that is not a function or class the host can mount), fence, elision, too-deep.
// The elision RULES (which comment text marks elided code) are text rules over comments, not lexing; they are handed in so the prototype asks the same question.

const { parsePage, unwrap, isStackOverflow } = require('./parse.js');

const WS = '[\\t\\v\\f \\u00a0\\u1680\\u2000-\\u200a\\u202f\\u205f\\u3000\\ufeff]';
const MARKDOWN_FENCE = new RegExp(`^${WS}*(\`\`\`|~~~)`, 'm');

function hasModifier(ts, node, kind) {
  return Boolean(node.modifiers) && node.modifiers.some((m) => m.kind === kind);
}

// The calls a default export may be wrapped in and still be a component: each returns a component made from its first argument. Bare, or as a member of
// `React` (`React.memo`). Any other call is refused — the gate cannot know what it returns.
const COMPONENT_WRAPPERS = new Set(['memo', 'forwardRef', 'observer']);

function isComponentWrapper(ts, callee) {
  if (ts.isIdentifier(callee)) return COMPONENT_WRAPPERS.has(callee.text);
  return ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === 'React' && ts.isIdentifier(callee.name)
    && COMPONENT_WRAPPERS.has(callee.name.text);
}

// The module's top-level bindings that can hold a component, by name: function and class declarations, and variables declared with a value. An import is not
// among them — what it holds is in another module, which the gate cannot see.
function localBindings(ts, sf) {
  const bindings = new Map();
  for (const st of sf.statements) {
    if ((ts.isFunctionDeclaration(st) && st.body) || ts.isClassDeclaration(st)) {
      if (st.name) bindings.set(st.name.text, st);
    } else if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name) && d.initializer) bindings.set(d.name.text, d.initializer);
    }
  }
  return bindings;
}

// How many steps the walk below takes from the exported expression — one per name it follows, one per wrapper it looks inside — before it gives up. A page names its
// component once or twice (`const Page = memo(Inner); export default Page;`); 256 is two orders of magnitude past that, and still a small, fixed amount of work. Each
// link of a chain is its own top-level statement, so the syntax tree stays shallow and the parse's depth guard never sees a long one: without this bound the walk
// would run until the stack did (a recursive walk gave out near 10,000 links). Past it the page is refused as too deep — fail closed, the answer the gate gives any
// page it cannot finish reading — and the answer does not depend on how much stack the host has.
const MAX_EXPORT_HOPS = 256;

// Whether `node` is something a host can mount: a function or a class, a known wrapper around one, or a name this module binds to one — 'yes', 'no', or
// 'too-deep' past MAX_EXPORT_HOPS. Fails closed on every other shape (an element, a literal, an object, an unknown call, a member chain, an imported name).
// Iterative, with a visited set of names, so names that only refer to each other end as 'no' and a long chain cannot exhaust the stack.
function isMountable(ts, node, bindings) {
  const seen = new Set();
  let n = node;
  for (let hops = 0; hops <= MAX_EXPORT_HOPS; hops += 1) {
    n = unwrap(ts, n);
    if (ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isClassExpression(n)) return 'yes';
    if (ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n)) return 'yes';
    if (ts.isCallExpression(n)) {
      if (!isComponentWrapper(ts, n.expression) || n.arguments.length === 0) return 'no';
      n = n.arguments[0];
    } else if (ts.isIdentifier(n)) {
      if (seen.has(n.text) || !bindings.has(n.text)) return 'no';
      seen.add(n.text);
      n = bindings.get(n.text);
    } else {
      return 'no';
    }
  }
  return 'too-deep';
}

// 'yes', 'no', 'too-deep' (isMountable), or 'layout': a default export the host could mount, written in a layout the lexer path does not recognise (writtenOnOneLine).
function hasDefaultExport(ts, sf, code) {
  const SK = ts.SyntaxKind;
  const bindings = localBindings(ts, sf);
  let laidOut = false;
  for (const st of sf.statements) {
    let answer = 'no';
    let layout = false;
    if (ts.isExportAssignment(st) && !st.isExportEquals) {
      answer = isMountable(ts, st.expression, bindings);
      const children = st.getChildren(sf);
      const exportKeyword = children.find((c) => c.kind === SK.ExportKeyword);
      const defaultKeyword = children.find((c) => c.kind === SK.DefaultKeyword);
      layout = answer === 'yes' && writtenOnOneLine(ts, sf, code, exportKeyword, defaultKeyword);
    } else if (hasModifier(ts, st, SK.ExportKeyword) && hasModifier(ts, st, SK.DefaultKeyword)) {
      // `export default function P(props)` with no body is an overload signature to the parser, and mounts nothing.
      // Only a function or a class: `export default interface X {}` (or a type alias) exports a type, which the host cannot mount.
      if ((ts.isFunctionDeclaration(st) && st.body) || ts.isClassDeclaration(st)) answer = 'yes';
      const exportKeyword = st.modifiers.find((m) => m.kind === SK.ExportKeyword);
      const defaultKeyword = st.modifiers.find((m) => m.kind === SK.DefaultKeyword);
      layout = answer === 'yes' && writtenOnOneLine(ts, sf, code, exportKeyword, defaultKeyword);
    } else if (ts.isExportDeclaration(st) && !st.isTypeOnly && !st.moduleSpecifier && st.exportClause && ts.isNamedExports(st.exportClause)) {
      // `export { Page as default }` names a local binding; `export { default } from './x'` names one in another module, which the gate cannot see.
      const named = st.exportClause.elements.find((e) => !e.isTypeOnly && e.name.text === 'default');
      if (named) answer = isMountable(ts, named.propertyName || named.name, bindings);
      // The lexer reads `default` as the plain word: `as "default"` (a string export name) and `as d\u0065fault` (an escape) it does not see.
      layout = answer === 'yes' && writtenOnOneLine(ts, sf, code, st.getChildren(sf).find((c) => c.kind === SK.ExportKeyword), null, st.exportClause)
        && sf.text.slice(named.name.getStart(sf), named.name.end) === 'default';
    }
    if (answer === 'too-deep') return answer;
    if (answer === 'yes' && layout) return 'yes';
    if (answer === 'yes') laidOut = true;
  }
  return laidOut ? 'layout' : 'no';
}

// The layout the lexer path's export recognizer reads (source-literals.js, DEFAULT_EXPORT and NAMED_DEFAULT_EXPORT, over the page with every comment and string
// blanked and its line breaks kept — which `code`, parse.js's view, is too):
//   * `export` starts a statement: nothing but single-line white space (or a comment on that line) between it and the start of its line, a `;` or a `}`. A
//     decorator before it on the same line (`@dec export default class`) is not;
//   * no line break between `export` and `default` (or the `{` of `export { X as default }`) — a comment that holds one counts as one;
//   * after `default`, at least one white space character or comment, then a name character, `$`, `(`, `{`, `[`, `*` or `<`: not `export default(...)`, nor a
//     decorator (`export default @dec class`), nor a name that starts with an escape (`export default \u0050age`).
// Every one of these is valid TypeScript that the parser accepts, and the rule for replacing a check is that the parser accepts nothing the lexer refuses, so
// the gate refuses them too (fail closed), as no default export with a detail saying how to write it. The rule is the lexer's, read off its recognizer. That the
// two now agree is MEASURED, not proved: zero parser-accepts / lexer-refuses over the committed pages, the generated and malformed corpora, and a generated family of
// every default-export form with a line break, a tab or a comment at each token boundary (pages-ast-study.test.js). It is not a proof for all inputs.
const LINE_BREAK = /[\n\r\u2028\u2029]/;
// TypeScript's single-line white space (scanner.ts isWhiteSpaceSingleLine), which is the lexer's (source-literals.js TRIVIA_SINGLE_LINE_CLASS).
const SINGLE_LINE_SPACE = /[\t\v\f \u0085\u00a0\u1680\u2000-\u200b\u202f\u205f\u3000\ufeff]/;
const STARTS_EXPORTED = /^[\p{ID_Continue}$({[*<]/u;
const ONE_LINE_EXPORT = 'the default export must be written on one line, as the page checks read it: `export default` then a space and the function, class or name '
  + '(or `export { Name as default }`), with `export` first on its line — no line break or comment holding one inside it, no decorator, escape or string name';
function writtenOnOneLine(ts, sf, code, exportKeyword, defaultKeyword, openBrace = null) {
  const text = sf.text;
  const exportStart = exportKeyword.getStart(sf);
  let k = exportStart - 1;
  while (k >= 0 && SINGLE_LINE_SPACE.test(code[k])) k -= 1;
  if (k >= 0 && !LINE_BREAK.test(code[k]) && code[k] !== ';' && code[k] !== '}') return false;
  const next = defaultKeyword || openBrace;
  if (LINE_BREAK.test(text.slice(exportKeyword.end, next.getStart(sf)))) return false;
  if (!defaultKeyword) return true;
  const exported = ts.skipTrivia(text, defaultKeyword.end);
  return exported > defaultKeyword.end && STARTS_EXPORTED.test(text.slice(exported, exported + 2));
}

// What TypeScript's parse accepts but its compiler, and Babel's parser, refuse in a module — returned as categories:
//   reserved-word     a strict-mode reserved word (`static`, `let`, `yield`, `implements` …) used as a name. A module is strict code, so the binder reports it, and
//                     the emitted `class static {}` throws at load. A property or member name may be any word (isIdentifierName), and is not counted.
//   empty-type-list   an empty type parameter or type argument list (`f<>()`): the checker reports it; the emit erases it, so the code would run.
function refusedInModule(ts, sf) {
  const SK = ts.SyntaxKind;
  const found = new Set();
  const visit = (node) => {
    if (ts.isIdentifier(node)) {
      const keyword = ts.identifierToKeywordKind(node);
      if (keyword !== undefined && keyword >= SK.FirstFutureReservedWord && keyword <= SK.LastFutureReservedWord && !ts.isIdentifierName(node)) found.add('reserved-word');
    } else if ((node.typeParameters && node.typeParameters.length === 0) || (node.typeArguments && node.typeArguments.length === 0)) {
      found.add('empty-type-list');
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return [...found].sort();
}

/**
 * @param {object} ts
 * @param {string} src
 * @param {{ findElisionMarker: (src: string, views: object) => string|null }} rules
 * @returns {{ categories: string[], parses: boolean, details: string[] }}
 *   `details`: what to change, where a category's name does not say it (today: a default export the page checks do not read in its layout).
 */
function structureAst(ts, src, options) {
  const { findElisionMarker } = options;
  const text = String(src == null ? '' : src);
  const page = parsePage(ts, text, options);
  if (page.tooDeep) return { categories: ['too-deep'], parses: false, details: [] };
  const categories = [];
  const details = [];
  if (!text.trim()) return { categories: ['empty'], parses: page.parses, details };
  if (!page.parses) categories.push('does-not-parse');
  else {
    let refused;
    try {
      refused = refusedInModule(ts, page.sf);
    } catch (error) {
      // The walk recurses once per nested node, as parse.js's does: out of stack, the page nests too deeply.
      if (!isStackOverflow(error)) throw error;
      return { categories: ['too-deep'], parses: false, details };
    }
    if (refused.length > 0) categories.push(...refused);
    else {
      const exported = hasDefaultExport(ts, page.sf, page.code);
      if (exported === 'too-deep') return { categories: ['too-deep'], parses: false, details };
      if (exported === 'no' || exported === 'layout') categories.push('no-default-export');
      if (exported === 'layout') details.push(ONE_LINE_EXPORT);
    }
  }
  if (MARKDOWN_FENCE.test(page.code)) categories.push('fence');
  if (findElisionMarker(text, { keep: page.code, comments: page.comments, literal: page.code })) categories.push('elision');
  return { categories, parses: page.parses, details };
}

module.exports = { structureAst, hasDefaultExport };
