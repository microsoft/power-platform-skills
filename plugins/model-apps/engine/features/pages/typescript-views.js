'use strict';
// The two views of a page that the lexer gives (source-literals.js: blankLiterals and blankNonCodePreservingTemplateExpressions), built from TypeScript's own parse of
// the page - so that a reading the lexer had to guess at can be checked against the parser's (pageref-resolver.js, lexNavigation).
//
// WHY. The lexer has no parser, so some of what it decides is a guess (a `/` after a `}`, a `<` that opens an element or type parameters, ...), and it says where
// (`onAmbiguity`). Where a guess was wrong, its view of the page - which characters are code, which are a string's, a comment's, a regex's or JSX text - is wrong
// from there on, so the navigation oracle trusts nothing at or after the first guess. A parser settles every one of those guesses, and the plugin ships one: the
// TypeScript compiler the pages are compiled with (scripts/host/typescript-compiler.js, 5.8, the version the maker portal compiles with). It is loaded lazily, and only for a
// page on which the lexer guessed - pages that do are rare, so the cost (~200 ms and ~20 MB once per process, a few milliseconds a page) is paid by those alone.
//
// WHAT IT BUILDS. The same two views the lexer builds, character for character, from the tokens of TypeScript's parse (every token of the tree, read with the
// compiler's `getChildren`, and the comments in the trivia before each one):
//   - a string's body is blanked between its quotes (a JSX attribute's too); a template's text and its `${` and `}` are blanked, and its substitutions are code in
//     the executable view (`keep`), where the `}` that closes one becomes `;`, and blank in the literal view; a regex's body is blanked between its slashes, its
//     flags kept; JSX text is blanked; a comment, and a hashbang at offset 0, are blanked;
//   - blanking writes a space for every character but a line terminator, which stays.
// Where TypeScript reports any parse diagnostic, or its parse cannot be read (an exception), there is no view: the page is not one the parser vouches for.
//
// WHERE TYPESCRIPT IS NOT THE ONLY READER. Other tools read a page too - Babel's parser and esbuild compile TSX - and TypeScript's parser is more lenient than the
// language, and than theirs, in a few places. There the parse vouches for nothing either, and the lexer's reading (its frontier) stands, for every consumer alike -
// told from the parse itself, not from the lexer, whose earlier misread can hide what comes after it:
//   - a JSX attribute string after trivia (`x= '...'`) that holds a backslash: TypeScript scans it as a JavaScript string, with escapes - it scans a JSX string, with none,
//     only where the quote follows the `=` at once (scanJsxAttributeValue) - and Babel and esbuild as a JSX string, so the two end it at different quotes and read
//     different code after it: `<C x= '\'/>;//' />; navigateTo(...)` holds a call to TypeScript, and a comment to Babel;
//   - grammar the parser takes and leaves to the checker, which Babel's parser refuses: a word that strict code reserves used as a name (`await`, `yield`, `let`,
//     `static`, ... - a module is strict code; https://tc39.es/ecma262/#sec-keywords-and-reserved-words) or a reserved word used as one (`type X = if`), outside the
//     places a keyword may name something (a property, a member, a JSX tag: isIdentifierName); a JSDoc type (`?T`, `T!`, `*`); a type predicate outside a return
//     type (`asserts x`); `readonly` before a type that is no array or tuple; and an empty list of type arguments or type parameters (`A<>`).
//
// WHERE THE PARSER COMES FROM, AND WHAT IS KEPT. This module has no compiler and no state of its own: createPageViews makes the readers (parseViews,
// typescriptViews, guessedPageViews) over one set of caches - the parser's views of the last few texts, and the lexer's reading of the last one - and is
// handed the compiler, or a loader for it, by its caller. The Node host keeps one such set
// for its process, with the vendored compiler as the default loader and the lexer-alone switch the tests use (scripts/host/typescript-views.js); the download's
// read makes its own per read, and is handed its loader (download-model-app.js readModelApp `parser`).
const { blankNonCodePreservingTemplateExpressions, isLineTerminator } = require('./source-literals.js');
const { isStackOverflow } = require('../../support/page-nesting.js');

// The views of the last sources asked about: the oracle lexes one source several times per call (resolve, stray, residual), and each would parse it again.
const CACHE_LIMIT = 8;
const NO_VIEWS = Object.freeze({ views: null, tooDeep: false });

/**
 * The page readers over one set of caches: one cache per compiler or loader, keyed by its identity - the views of a text are a function of the text and of the
 * parser that read it, so a cache shared across compilers could answer for a parse that compiler never made. A WeakMap, so a caller's compiler is not kept alive
 * by having been asked once.
 * @param {{ defaultLoader?: () => object, parserCheck?: () => boolean }} [options] `defaultLoader`: the loader used where a call names neither `ts` nor
 *   `loadParser` (none: such a call has no parser, PAGE_PARSER_UNAVAILABLE); `parserCheck`: asked before each parse that names no `ts` - false, and the page
 *   has no views and nothing is kept (the host's lexer-alone switch); always on when omitted
 * @returns {{ parseViews: Function, typescriptViews: Function, guessedPageViews: Function, parser: boolean }} `parser`: whether the set has a loader of its own
 *   (`defaultLoader`), so a call that names neither `ts` nor `loadParser` can parse - a plain value, so a host can say what its readers can do without
 *   asking them to read a page (false: a page that needs the parser is refused with PAGE_PARSER_UNAVAILABLE)
 */
function createPageViews({ defaultLoader = noParser, parserCheck = () => true } = {}) {
  const cacheByCompiler = new WeakMap();
  // The cache of one compiler, or of one loader (its compiler is the one it answers). A compiler that is no object (a test's primitive stand-in) cannot key a
  // WeakMap, and is given a cache of its own each time: nothing is kept for it.
  const cacheOf = (key) => {
    if ((typeof key !== 'object' && typeof key !== 'function') || key === null) return new Map();
    let kept = cacheByCompiler.get(key);
    if (!kept) {
      kept = new Map();
      cacheByCompiler.set(key, kept);
    }
    return kept;
  };

  // The lexer's reading of the last text guessedPageViews was asked about: a build's page scan asks four times running about each page (one navigation check after
  // another reads it), and each ask lexed the whole of it again. The reading is a function of the text alone - no compiler, loader or switch has a part in it - so
  // it cannot go stale. One text and no more: a build reads its pages one after another and lets each go (engine/build/writer/pages-create.js
  // streamedPageNeedingParser), so a longer list would hold pages nobody asks about again.
  let lexed = null;
  const lexedPage = (src) => {
    if (lexed !== null && lexed.src === src) return lexed;
    lexed = null; // let go before the next text is lexed, not after, so its views are not held while the next one's are made
    const reading = lexPage(src);
    // A source that is no string is read as the text it makes of itself each time it is asked (source-literals.js), which need not be the same text twice.
    if (typeof src === 'string') lexed = reading;
    return reading;
  };

  // typescriptViews, and whether the parse work failed for want of stack (`tooDeep`) - the one failure told apart from the others, because it is the page's fault
  // and the maker can fix it (page-nesting.js). The caller that has no use for the difference reads `views`, which is null for it as for every other failure.
  // The compiler is asked for where it is first needed: a caller that hands in its own (`{ ts }`) never calls a loader, and a loader is called only where a parse is
  // needed. A loader that throws an error coded PAGE_PARSER_UNAVAILABLE says it has no parser to give (download-model-app.js readModelApp, with none handed
  // in): that is the caller's to answer, not a page the parser vouches nothing for, so it is thrown on and nothing is kept for the text.
  const parseViews = (src, { ts = null, loadParser = null } = {}) => {
    if (!ts && !parserCheck()) return NO_VIEWS;
    const text = String(src == null ? '' : src);
    const load = loadParser || defaultLoader;
    const kept = cacheOf(ts || load);
    if (kept.has(text)) return kept.get(text);
    let result;
    try {
      result = { views: buildViews(ts || load(), text), tooDeep: false };
    } catch (error) {
      if (error && error.code === 'PAGE_PARSER_UNAVAILABLE') throw error;
      // Fail closed: a compiler that cannot be loaded (its provenance check failed) or a parse that cannot be walked vouches for nothing, and the lexer's
      // guesses stand. A stack overflow in the parse or in the walk over it (one level of recursion per nested element) is the same failure, but is kept apart:
      // it says the page nests too deeply, not that it is cut off. It is recognised by what was thrown, not by a depth, as the compile's is (page-nesting.js).
      result = { views: null, tooDeep: isStackOverflow(error) };
    }
    if (kept.size >= CACHE_LIMIT) kept.delete(kept.keys().next().value);
    kept.set(text, result);
    return result;
  };

  /**
   * The lexer's two views of `src`, built from TypeScript's parse of it as a `.tsx` file, or null where TypeScript reports a parse diagnostic or cannot be loaded.
   * @param {string} src
   * @param {{ ts?: object, loadParser?: () => object }} [options] `ts`: a TypeScript namespace to parse with (a caller's compiler - prepare-genpage.js - or a
   *   test's); `loadParser`: a function that answers one, called only when a parse is needed (parseViews); `defaultLoader` otherwise
   * @returns {null | { literal: string, keep: string, comments: Array<{ start: number, end: number, text: string }>, regexEnds: Set<number>, jsxTagEnds: Set<number> }}
   */
  const typescriptViews = (src, options) => parseViews(src, options).views;

  /**
   * The lexer's executable view of `src` and its first guess (`onAmbiguity`: { at, kind }, or null), and - where it guessed - the parser's views of the page
   * (typescriptViews), which settle the guess: null where the lexer did not guess, where it guessed a JSX attribute string after trivia (no parser settles that
   * one), and where typescriptViews has none. The one place the navigation oracle (pageref-resolver.js) and the structure gate (page-structure.js) decide which
   * reading stands, so the two never decide it differently. `tooDeep` is true where that parse ran out of stack space (page-nesting.js): the page is valid, and
   * the lexer's view of it, which stands, is the wrong one - the gates say the page nests too deeply, not that it is cut off.
   * @param {string} src
   * @param {{ ts?: object, loadParser?: () => object }} [options] `ts`, or `loadParser`: the compiler to settle a guess with (parseViews); `defaultLoader` otherwise
   * @returns {{ keep: string, frontier: null | { at: number, kind: string }, views: null | object, tooDeep: boolean }}
   */
  const guessedPageViews = (src, { ts = null, loadParser = null } = {}) => {
    const { keep, frontier, jsxAttribute } = lexedPage(src);
    // Asked on every call, whether or not the lexer's reading was kept: if there is a parser, and which, is the caller's and the switch's to say each time.
    const parsed = frontier !== null && !jsxAttribute ? parseViews(src, { ts, loadParser }) : NO_VIEWS;
    // A frontier of the caller's own, so one that writes on it changes nobody else's answer.
    return { keep, frontier: frontier && { ...frontier }, views: parsed.views, tooDeep: parsed.tooDeep };
  };

  return Object.freeze({ parseViews, typescriptViews, guessedPageViews, parser: defaultLoader !== noParser });
}

// One lexing pass over `src`: its executable view, the first guess, and whether any guess was a JSX attribute string after trivia (guessedPageViews says why each is asked for).
function lexPage(src) {
  let frontier = null;
  let jsxAttribute = false;
  const keep = blankNonCodePreservingTemplateExpressions(src, {
    onAmbiguity: (at, kind) => {
      if (kind === 'jsx-attribute') jsxAttribute = true;
      if (!frontier || at < frontier.at) frontier = { at, kind };
    },
  });
  return { src, keep, frontier, jsxAttribute };
}

// The loader of a set of readers made with none: there is no parser to give, which is the caller's to answer (parseViews).
function noParser() {
  const error = new Error('No TypeScript parser was handed to the page reader.');
  error.code = 'PAGE_PARSER_UNAVAILABLE';
  throw error;
}

function buildViews(ts, src) {
  const sf = ts.createSourceFile('page.tsx', src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  if (sf.parseDiagnostics.length > 0) return null;
  const literal = src.split('');
  const keep = src.split('');
  // What the lexer reports besides its views, for the structure gate (page-structure.js): every comment (commentRanges), the closing `/` of every regex and the `>` of
  // every JSX tag (endsMidStatement: a file may end on one of those, and on no other `/` or `>`).
  const comments = [];
  const regexEnds = new Set();
  const jsxTagEnds = new Set();
  const blank = (from, to, views) => {
    for (let k = from; k < to; k += 1) {
      if (isLineTerminator(src[k])) continue;
      for (const view of views) view[k] = ' ';
    }
  };
  const both = [literal, keep];
  // A comment can stand in the trivia of more than one leaf of the tree (an empty list of type arguments starts where the next token's trivia does), so each is
  // taken once.
  const seen = new Set();
  const comment = (from, to) => {
    if (seen.has(from)) return;
    seen.add(from);
    blank(from, to, both);
    comments.push({ start: from, end: to, text: src.slice(from, to) });
  };
  // A hashbang is trivia to TypeScript's scanner to the end of its line, and the comment ranges below begin after it.
  if (src.startsWith('#!')) {
    let end = 2;
    while (end < src.length && !isLineTerminator(src[end])) end += 1;
    comment(0, end);
  }
  const JSX_TAGS = new Set([ts.SyntaxKind.JsxOpeningElement, ts.SyntaxKind.JsxClosingElement, ts.SyntaxKind.JsxSelfClosingElement, ts.SyntaxKind.JsxOpeningFragment,
    ts.SyntaxKind.JsxClosingFragment]);
  // Set where the parse holds what another reader reads differently or refuses (WHERE TYPESCRIPT IS NOT THE ONLY READER, above): the parse then vouches for nothing.
  let otherReaders = false;
  const visit = (node) => {
    // JSDoc is held as a child of the node it documents and is also the leading trivia of its first token, where it is blanked as the comment it is.
    if (otherReaders || ts.isJSDoc(node)) return;
    if (readAnotherWay(ts, src, sf, node)) {
      otherReaders = true;
      return;
    }
    const children = node.getChildren(sf);
    if (children.length > 0 && !ts.isToken(node)) {
      for (const child of children) visit(child);
      return;
    }
    token(node);
  };
  const token = (node) => {
    const start = node.getStart(sf);
    // The comments in the trivia before the token: those on the line of the token before it (TypeScript's "trailing" ranges) and those after a line break (its
    // "leading" ones) - getLeadingCommentRanges alone starts collecting only at a line break. A JSX text token has no trivia: its own text, a `//` in it included,
    // is text.
    if (node.pos < start && node.kind !== ts.SyntaxKind.JsxText && node.kind !== ts.SyntaxKind.JsxTextAllWhiteSpaces) {
      for (const range of [...(ts.getTrailingCommentRanges(src, node.pos) || []), ...(ts.getLeadingCommentRanges(src, node.pos) || [])]) {
        if (range.end <= start) comment(range.pos, range.end);
      }
    }
    const end = node.end;
    if (node.kind === ts.SyntaxKind.GreaterThanToken && node.parent && JSX_TAGS.has(node.parent.kind)) jsxTagEnds.add(start);
    switch (node.kind) {
      case ts.SyntaxKind.StringLiteral:
      case ts.SyntaxKind.NoSubstitutionTemplateLiteral:
        blank(start + 1, end - 1, both);
        break;
      case ts.SyntaxKind.TemplateHead:
        // `text${`: the text and the `${` are blank in both views; the substitution after it is code in `keep`.
        blank(start + 1, end, both);
        break;
      case ts.SyntaxKind.TemplateMiddle:
      case ts.SyntaxKind.TemplateTail: {
        // `}text${` or `}text\``: the `}` that closes a substitution is `;` in `keep` (so two substitutions with only text between them cannot read as one call).
        literal[start] = ' ';
        keep[start] = ';';
        blank(start + 1, node.kind === ts.SyntaxKind.TemplateTail ? end - 1 : end, both);
        break;
      }
      case ts.SyntaxKind.RegularExpressionLiteral: {
        const close = src.lastIndexOf('/', end - 1);
        blank(start + 1, close, both);
        regexEnds.add(close);
        break;
      }
      case ts.SyntaxKind.JsxText:
      case ts.SyntaxKind.JsxTextAllWhiteSpaces:
        blank(start, end, both);
        break;
      default:
        break;
    }
  };
  visit(sf);
  if (otherReaders) return null;
  // A template's substitutions are code only in `keep`: in the literal view the whole of a template between its back-ticks is blank.
  const templates = (node) => {
    if (node.kind === ts.SyntaxKind.TemplateExpression || node.kind === ts.SyntaxKind.TemplateLiteralType) {
      blank(node.getStart(sf) + 1, node.end - 1, [literal]);
      return;
    }
    ts.forEachChild(node, templates);
  };
  templates(sf);
  comments.sort((a, b) => a.start - b.start);
  return { literal: literal.join(''), keep: keep.join(''), comments, regexEnds, jsxTagEnds };
}

// Whether `node` of the parse of `src` is read another way, or refused, by another reader (WHERE TYPESCRIPT IS NOT THE ONLY READER, above).
function readAnotherWay(ts, src, sf, node) {
  const kind = node.kind;
  const SK = ts.SyntaxKind;
  if (kind === SK.StringLiteral && node.parent && node.parent.kind === SK.JsxAttribute && node.parent.initializer === node) {
    // `x='...'` (the quote right after the `=`) is a JSX string to every reader; a comment cannot end in `=`, so a `=` right before the quote is the attribute's.
    const start = node.getStart(sf);
    return src[start - 1] !== '=' && src.slice(start, node.end).includes('\\');
  }
  if (kind === SK.Identifier) {
    // identifierToKeywordKind: the keyword the name spells, written with an escape or not (`\u0061wait` is `await`).
    const keyword = ts.identifierToKeywordKind(node);
    if (keyword === undefined || ts.isIdentifierName(node)) return false;
    // `x as const`: to the parser the `const` is a type reference so named; it is a const assertion, which every reader takes - written plainly, not with an escape.
    if (keyword === SK.ConstKeyword && src.slice(node.getStart(sf), node.end) === 'const' && node.parent && ts.isTypeReferenceNode(node.parent) && node.parent.parent
      && (ts.isAsExpression(node.parent.parent) || ts.isTypeAssertionExpression(node.parent.parent))) return false;
    return (keyword >= SK.FirstReservedWord && keyword <= SK.LastReservedWord) || (keyword >= SK.FirstFutureReservedWord && keyword <= SK.LastFutureReservedWord)
      || keyword === SK.AwaitKeyword;
  }
  // A JSDoc type outside a JSDoc comment (visit does not enter those): JSDocAllType, JSDocNullableType and the rest, which only TypeScript parses in a .tsx file.
  if (kind >= SK.FirstJSDocNode && kind <= SK.LastJSDocNode) return true;
  if (kind === SK.TypePredicate) return !(node.parent && ts.isFunctionLike(node.parent) && node.parent.type === node);
  if (kind === SK.TypeOperator && node.operator === SK.ReadonlyKeyword) return !ts.isArrayTypeNode(node.type) && !ts.isTupleTypeNode(node.type);
  return (node.typeArguments !== undefined && node.typeArguments !== null && node.typeArguments.length === 0)
    || (node.typeParameters !== undefined && node.typeParameters !== null && node.typeParameters.length === 0);
}

module.exports = { createPageViews, buildViews, readAnotherWay, NO_VIEWS };
