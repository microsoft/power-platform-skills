'use strict';
/*
 * The vendored SDK's type declarations (../vendor/cds-maker-sdk.v2.d.ts) are committed to this PUBLIC repository, so they
 * ship as ONE self-contained file with NO comments and NO module specifiers:
 *
 *   - no comments, because the SDK's doc comments cite documents that are not public, and a denylist of known
 *     citations would miss the next one; removing every comment needs no list;
 *   - no specifier (`import … from 'x'`, `export … from 'x'`, `import('x')`, `declare module 'x'`, `require('x')`,
 *     `/// <reference …>`), because each one names a package or path outside the file; the SDK's own packages are
 *     inlined when the file is bundled, so nothing else is needed to read it;
 *   - no source map and no `sourcesContent` (a `//# sourceMappingURL` line is a comment, so it is refused too).
 *
 * build-dts.js (run by `build.js --v2`) emits the declarations with tsc and bundles them into one file; this module is
 * its last step: it removes every comment and re-checks the result, and the build refuses to write a file that fails.
 * scripts/tests/vendor-dts-hygiene.test.js runs the same check over the committed file.
 */

function parse(ts, text) {
  return ts.createSourceFile('vendor.d.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

/**
 * Every comment in the file as [start, end] pairs, read from the syntax tree: all trivia sits between two tokens, so
 * the leading and trailing comment ranges of every token cover every comment. A plain token scan would not do: outside
 * the parser it misreads the tail of a template literal type and can hide a comment inside it.
 */
function commentRanges(ts, file) {
  const text = file.text;
  const ranges = new Map();
  const add = (list) => {
    for (const r of list || []) ranges.set(r.pos, r.end);
  };
  const visit = (node) => {
    add(ts.getLeadingCommentRanges(text, node.pos));
    add(ts.getTrailingCommentRanges(text, node.end));
    for (const child of node.getChildren(file)) visit(child);
  };
  visit(file);
  return [...ranges].sort((x, y) => x[0] - y[0]);
}

/**
 * Remove every comment, then re-print. The printer's `removeComments` keeps `/*!` "pinned" comments (copyright
 * banners), so the comment ranges are cut out of the text first and the printer only normalises the layout.
 */
function stripComments(ts, source) {
  // A leading hashbang (`#!/path`) is trivia the comment-range APIs never report, so it is cut here or it would survive.
  const shebang = ts.getShebang(source);
  const text = shebang ? source.slice(shebang.length) : source;
  let out = '';
  let at = 0;
  for (const [start, end] of commentRanges(ts, parse(ts, text))) {
    out += text.slice(at, start) + ' ';
    at = end;
  }
  out += text.slice(at);
  const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed });
  return printer.printFile(parse(ts, out));
}

/** Every hygiene problem in `text`, as `line N: what`. An empty list means the file may be committed. */
function dtsProblems(ts, text) {
  const problems = [];
  const lineOf = (pos) => text.slice(0, pos).split('\n').length;
  const file = parse(ts, text);
  if (ts.getShebang(text)) problems.push('line 1: hashbang');
  for (const [start] of commentRanges(ts, file)) {
    problems.push(`line ${lineOf(start)}: comment`);
  }
  if (file.parseDiagnostics && file.parseDiagnostics.length) {
    problems.push(`line ${lineOf(file.parseDiagnostics[0].start)}: does not parse`);
  }
  const visit = (node) => {
    const at = () => `line ${lineOf(node.getStart(file))}`;
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      problems.push(`${at()}: specifier ${node.moduleSpecifier.getText(file)}`);
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      problems.push(`${at()}: specifier ${node.moduleReference.expression.getText(file)}`);
    } else if (ts.isImportTypeNode(node)) {
      problems.push(`${at()}: specifier ${node.argument.getText(file)}`);
    } else if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name)) {
      problems.push(`${at()}: specifier ${node.name.getText(file)}`);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      problems.push(`${at()}: specifier import()`);
    } else if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'require') {
      problems.push(`${at()}: specifier require()`);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return problems;
}

/** The names the declarations export, sorted. */
function exportedNames(ts, text) {
  const file = parse(ts, text);
  const names = new Set();
  for (const statement of file.statements) {
    if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      for (const element of statement.exportClause.elements) {
        names.add(element.name.text);
      }
    }
  }
  return [...names].sort();
}

module.exports = { stripComments, dtsProblems, exportedNames };

