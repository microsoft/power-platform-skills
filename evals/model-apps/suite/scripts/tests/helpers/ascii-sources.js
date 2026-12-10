#!/usr/bin/env node
'use strict';
// ASCII-only module sources for the shipped JavaScript of model-apps (and the files pcf copies from it).
//
// WHY. V8 keeps a script's source as a one-byte string only when every character is Latin-1, and Node reads a module's file as
// UTF-8: a single em dash in a comment makes V8 hold the WHOLE source as a two-byte string, for as long as the functions it
// defines live (lazy compilation reads the source again). Most shipped modules held such a character in a comment or a string,
// so the engine's sources cost about twice the memory they need. This tool writes them in ASCII.
//
// THE BOUNDARY. Automatically escape ordinary literals; replay only explicitly reviewed prose edits; refuse everything whose
// meaning depends on identifying a consumer, a tag or a tooling directive.
//   - A non-ASCII character in a string literal or in the text of an UNTAGGED template becomes its escape (`\u00e9`,
//     `\u{1f600}`): the cooked value is the same string, so every message keeps its characters.
//   - A comment is spelled in ASCII (COMMENT_SPELLING) ONLY when the file's exact bytes were reviewed: the committed manifest
//     ascii-sources-approved.txt holds, per path, the SHA-256 of the input blob and the SHA-256 of the output, and the tool
//     replays exactly that. It never adds an approval; `--propose` prints the rewrite and the manifest line for a person to
//     review and commit in the input commit.
//   - REFUSED, whatever the manifest says: a non-ASCII character in a regular expression literal (an escape changes its
//     `.source`) or in the text of ANY tagged template, String.raw included (the tag reads the raw text); a non-ASCII comment
//     that is a JSDoc block (`/** ... */`), that a known tool acts on (toolingComment), or that the directive screen catches
//     (screenLine: a line starting with `@`, `#`, `!`, `/`, or an identifier-like word followed by `:` or `=`) - the whole
//     comment is refused; one outside any literal or comment (an identifier, a space between tokens); U+2028 / U+2029; one
//     right after a backslash; a byte-order mark; a file the parser cannot read or that is not valid UTF-8; a byte copy of a
//     file outside the scope. Each of these is written in ASCII by hand, in the input commit, where a person reviews it.
// It is syntax-aware: the source is tokenized by the suite's vendored JavaScript parser (../vendor/acorn.cjs), never by a regular
// expression, so a quote in a comment or a '/' in a string cannot mislead it.
//
// WHAT IS NOT PROMISED. The source TEXT changes, so whatever reads the text itself changes too: a bundle's bytes, size and hash
// and its per-module byte counts (scripts/host/bundle-engine.js), a function's `Function.prototype.toString()`, a source hash,
// the columns in a stack trace. plugins/model-apps/AGENTS.md ("ASCII-only sources") lists each such reader in this repository.
//
// THE PLANNER (plan), one for --write, --check and --verify. Its input is a COMMIT (HEAD for --write and --check, the named
// input commit for --verify), read as canonical Git blob bytes; the manifest is read from that commit too. It enumerates the
// complete scope of that commit, plans the output of every path in it (an unchanged file and an exception plan themselves), and
// then compares, for EVERY path, the working-tree bytes with the planned result in checkout form (the blob as `git cat-file
// --filters` writes it here: identical, or LF written CRLF) - byte for byte, so a line-ending change Git would hide is found.
// It rejects: a path added to or missing from the scope, an untracked file, an index entry that is neither the input nor the
// planned blob or that has another mode, a working-tree path that is not a regular file or sits in a folder that is not one
// (never followed) or whose executable bit differs where Git records it, a file a filter / ident / working-tree-encoding
// attribute applies to whatever its printed value (read with `git check-attr --all` before any checkout form is made - a
// driver may be NAMED `unset` or `unspecified`) or whose rewrite would change
// Git's text-or-binary class (Git's checkout of the input does not show its checkout of the output), a change outside the scope,
// invalid UTF-8 outside the exceptions, a named pcf copy pair with an end that is not a planned regular file, a pcf verbatim copy
// that is not a byte copy of its planned source, and a subset copy that fails scripts/validate-plugin-copies.js's subset check on
// the planned tree. All of that is done before anything is written; --write then writes the planned bytes of each path still in
// its input form, so a rerun on a completed plan writes nothing. --verify loads no module of a working tree that failed the
// file-type check or holds any link or special file under plugins/model-apps. Input extraction and checkout-form computation
// do not run drivers for refused paths. Later Git status or diff checks may invoke a configured clean filter.
//
// THE PROOF (compareSources), run on every planned rewrite before it is accepted: the two syntax trees are the same node for
// node (every string value and untagged-template cooked value equal, every regular expression and every tagged template's raw
// text identical); the token streams, comments included, are the same items in the same order with identical bytes between
// them; a string or untagged template differs only where a non-ASCII character is now exactly this tool's escape, at a position
// where an escape reads the same; an unprotected comment is exactly its COMMENT_SPELLING and a protected one is unchanged; the
// line terminators are the same sequence.
//
// SCOPE (scopeFiles / plan). Every .js / .cjs / .mjs file under plugins/model-apps/engine, plugins/model-apps/scripts and
// plugins/model-apps/hooks, and every such file pcf copies from model-apps (scripts/validate-plugin-copies.js COPY_SETS, the
// subset copy of dataverse-auth.js included). EXCEPTIONS lists the files left as they are, each with why.
//
// Usage, from the repository root (exit 0 = done / clean, 1 = a finding or a refusal, 2 = cannot run):
//   node evals/model-apps/suite/scripts/tests/helpers/ascii-sources.js --check
//       plan against HEAD and report each file --write would change and every refusal; writes nothing
//   node evals/model-apps/suite/scripts/tests/helpers/ascii-sources.js --write
//       plan against HEAD (the input commit) and write the planned output, or nothing if the plan has any problem
//   node evals/model-apps/suite/scripts/tests/helpers/ascii-sources.js --verify <input commit> [--no-load]
//       plan against <input commit> and require the working tree to be exactly that plan; then (unless --no-load) load every
//       module under engine/, scripts/host/ and scripts/lib/ in both trees and compare their exports
//   node evals/model-apps/suite/scripts/tests/helpers/ascii-sources.js --propose <path>... | --propose --all
//       print, for each path at HEAD, the comment rewrite the tool would make and its manifest line; writes nothing
//   [--root <repository root>] (default: the repository holding this suite)
// The steps that regenerate the mechanical commit on a newer tip: plugins/model-apps/AGENTS.md, "ASCII-only sources".

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const acorn = require('../vendor/acorn.cjs');

const SCOPE_ROOTS = ['plugins/model-apps/engine/', 'plugins/model-apps/scripts/', 'plugins/model-apps/hooks/'];
const EXTENSIONS = /\.(?:js|cjs|mjs)$/;
// The manifest of reviewed comment rewrites, repository-relative: the planner reads it from the input commit, so an approval is
// part of the reviewed input, never something --write produces.
const MANIFEST_PATH = 'evals/model-apps/suite/scripts/tests/helpers/ascii-sources-approved.txt';

// Files in scope left as they are. Each is checked to exist and to still hold a non-ASCII byte, so an entry cannot outlive its
// reason silently.
const EXCEPTIONS = Object.freeze([
  {
    path: 'plugins/model-apps/scripts/vendor/cds-maker-sdk.v2.core.cjs',
    why: 'the vendored SDK core, pinned by its SHA-256 in cds-maker-sdk.provenance.json; it changes only through the vendor build',
  },
  {
    path: 'plugins/model-apps/scripts/vendor/cds-maker-sdk.node.cjs',
    why: 'the vendored SDK Node adapter, pinned by its SHA-256 in cds-maker-sdk.provenance.json; it changes only through the vendor build',
  },
  {
    path: 'plugins/pcf/scripts/vendor/cds-maker-sdk.v2.core.cjs',
    why: "pcf's byte copy of the vendored SDK core; it changes with the core",
  },
  {
    prefix: 'plugins/model-apps/scripts/lib/telemetry/lib/',
    why: 'a byte copy of shared/telemetry/lib, which every plugin that sends telemetry holds unchanged; it changes in shared/telemetry first',
  },
  {
    prefix: 'plugins/model-apps/scripts/lib/telemetry/region/',
    why: "a byte copy of power-pages' telemetry region router (telemetry-lib-copy.test.js), which pcf and power-automate hold too; it changes in power-pages first",
  },
]);

// How a non-ASCII character in an approved comment is written. A comment is read by people only, so an ASCII spelling that means
// the same is better than an escape there: punctuation, arrows and mathematical signs take their usual ASCII spelling. Where the
// comment is about the character itself - a letter or script in a Unicode example, a glyph the command line prints, a quotation
// mark a parser must recognise, a byte sequence - no ASCII spelling means the same, so the comment takes the escape the literals
// use (`\u00e9`, `\u{1f600}`), which names exactly that character. A character this table does not list is refused (add it here),
// never guessed. The table is keyed by the character's code point so that this file stays ASCII.
const ESCAPE = (cp) => (cp > 0xffff ? `\\u{${cp.toString(16).padStart(5, '0')}}` : `\\u${cp.toString(16).padStart(4, '0')}`);
const COMMENT_SPELLING = Object.freeze(Object.fromEntries([
  // Punctuation and lines.
  [0x2014, '-'], // em dash
  [0x2013, '-'], // en dash (ranges: 1-7)
  [0x2212, '-'], // minus sign
  [0x2026, '...'], // horizontal ellipsis
  [0x00b7, '-'], // middle dot (a list bullet, or a separator between names)
  [0x00a7, 'section '], // section sign ("design section 14")
  [0x2500, '-'], // box drawing: horizontal line
  [0x2514, '+'], // box drawing: up and right (a corner)
  [0x2518, '+'], // box drawing: up and left (a corner)
  [0x23ce, '<NL>'], // return symbol: a line break inside a one-line example
  [0x240d, '<CR>'], // symbol for carriage return, inside a shown value
  [0x240a, '<LF>'], // symbol for line feed, inside a shown value
  // Arrows.
  [0x2192, '->'],
  [0x2190, '<-'],
  [0x2194, '<->'],
  [0x21c4, '<->'],
  [0x21d2, '=>'],
  [0x27fa, '<=>'],
  [0x25b6, ESCAPE(0x25b6)], // a phase marker the build prints; as an arrow head after a box line, see COMMENT_SEQUENCES
  // Mathematics and sets.
  [0x2264, '<='],
  [0x2265, '>='],
  [0x2260, '!='],
  [0x00d7, 'x'],
  [0x00b1, '+/-'],
  [0x2208, 'in'],
  [0x2229, '&'],
  [0x2286, 'subset-of'],
  // The character itself is the point: its escape.
  ...[
    0x221e, // infinity: the text en-US writes for Infinity
    0x00b2, 0x00b3, 0x00b9, // superscript digits a device name may end in (n squared: see COMMENT_SEQUENCES)
    0x2713, 0x2717, 0x2298, 0x25a2, 0x26a0, // check, cross, slashed circle, square, warning sign: glyphs the command line prints
    0x2018, 0x2019, 0x201a, 0x201b, 0x201d, 0x00bb, // quotation marks a parser recognises, or that a captured message holds
    0x20ac, // euro sign: a UTF-8 byte example
    0x00c6, 0x00c7, 0x00d1, 0x00d8, 0x00dc, 0x00df, 0x00e0, 0x00e1, 0x00e4, 0x00e7, 0x00e9, 0x00ed, 0x00f6, // Latin letters
    0x0110, 0x0131, 0x0141, 0x0152, 0x017f, 0xfb01, // Latin letters and a ligature that fold or decompose
    0x0393, 0x03c0, // Greek
    0x0435, 0x0438, 0x0439, 0x0443, 0x0451, 0x045e, // Cyrillic
    0x0915, 0x0930, 0x093e, // Devanagari
    0x4eac, 0x6771, // CJK ideographs
    0x1f600, // an emoji: a character outside the BMP
  ].map((cp) => [cp, ESCAPE(cp)]),
].map(([cp, spelling]) => [String.fromCodePoint(cp), spelling])));

// Spellings of a short sequence, which win over the characters' own (tried at every position, longest first), where a word or an
// arrow reads better in ASCII as a whole than character by character.
const COMMENT_SEQUENCES = Object.freeze([
  ['fa\u00e7ade', 'facade'],
  ['K\u00f6nig', 'Koenig'],
  ['n\u00b2', 'n^2'], // n squared, not the superscript digit a device name may end in
  ['\u2500\u25b6', '->'], // an arrow head at the end of a box-drawing line: "--withAttempt-->"
].sort((x, y) => y[0].length - x[0].length));

// The comment text spelled in ASCII. `onUnlisted(index, cp)` is called for each character no entry spells (it is then kept).
function spellText(text, onUnlisted = () => {}) {
  let out = '';
  let i = 0;
  outer: while (i < text.length) {
    for (const [sequence, spelling] of COMMENT_SEQUENCES) {
      if (text.startsWith(sequence, i)) { out += spelling; i += sequence.length; continue outer; }
    }
    const cp = text.codePointAt(i);
    const ch = String.fromCodePoint(cp);
    if (cp <= 0x7f) out += ch;
    else if (Object.prototype.hasOwnProperty.call(COMMENT_SPELLING, ch)) out += COMMENT_SPELLING[ch];
    else { onUnlisted(i, cp); out += ch; }
    i += ch.length;
  }
  return out;
}

const isAscii = (text) => !/[^\x00-\x7f]/.test(text);
const hasNonAscii = (buf) => buf.some((byte) => byte > 0x7f);
const hex = (n, width) => n.toString(16).padStart(width, '0');
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// The escape of one code point in a string or template literal: `\uXXXX`, or `\u{XXXXX}` above the BMP (ES2015).
function stringEscape(cp) {
  return cp > 0xffff ? `\\u{${hex(cp, 5)}}` : `\\u${hex(cp, 4)}`;
}

const lineCol = (text, index) => {
  const before = text.slice(0, index);
  const line = before.split('\n').length;
  return { line, column: index - before.lastIndexOf('\n') };
};

// Parsed as a CommonJS script first (top-level `return` is allowed, as in Node's module wrapper), then as an ES module.
function parse(text) {
  const tokens = [];
  const comments = [];
  const base = { ecmaVersion: 'latest', allowHashBang: true, onToken: tokens, onComment: comments };
  let ast;
  try {
    ast = acorn.parse(text, { ...base, sourceType: 'script', allowReturnOutsideFunction: true });
  } catch (scriptError) {
    tokens.length = 0;
    comments.length = 0;
    try {
      ast = acorn.parse(text, { ...base, sourceType: 'module' });
    } catch {
      throw scriptError;
    }
  }
  return { ast, tokens, comments };
}

function forEachNode(node, visit, parent = null) {
  if (!node || typeof node.type !== 'string') return;
  visit(node, parent);
  for (const key of Object.keys(node)) {
    const child = node[key];
    if (Array.isArray(child)) for (const c of child) forEachNode(c, visit, node);
    else if (child && typeof child.type === 'string') forEachNode(child, visit, node);
  }
}

// The start offsets of every template text chunk that belongs to a TAGGED template, whatever the tag: a tag reads the raw text,
// which an escape changes, so none of them is rewritten (String.raw included: no analysis of which `String` a file reaches).
function taggedQuasiStarts(ast) {
  const starts = new Set();
  forEachNode(ast, (node) => {
    if (node.type === 'TaggedTemplateExpression') for (const q of node.quasi.quasis) starts.add(q.start);
  });
  return starts;
}

// Lint, coverage and formatter directives, by the word they start with. ESLint's and JSHint's `global` / `globals` / `exported`
// / `eslint` / `eslint-env` work only in a block comment (https://eslint.org/docs/latest/use/configure/rules).
const LINT_COVERAGE_FORMAT = /^(?:eslint-disable-(?:next-)?line\b|jshint\b|jslint\b|jscs:|tslint:|prettier-ignore\b|biome-ignore|deno-lint-ignore|deno-fmt-ignore|dprint-ignore|oxlint-|istanbul\s+ignore\b|c8\s+ignore\b|v8\s+ignore\b|node:coverage\b|cspell:|spell-checker:|#(?:end)?region\b)/;
const BLOCK_ONLY_DIRECTIVES = /^(?:eslint(?:-disable|-enable|-env)?\b|globals?\s|exported\s)/;
// Pragmas that start a comment with an @word: Flow, JSX factories, formatters, React Refresh.
const AT_PRAGMAS = /^@(?:flow|noflow|jsx|jsxFrag|jsxImportSource|jsxRuntime|format|noformat|prettier|refresh)\b/;

// The known directives: why a named tool (not only people) reads this comment, or null. A spelling there could change what the
// tool does: a source map URL, a license a bundler keeps, a type a checker reads, a line a linter or a coverage tool skips.
function toolingComment(comment, text) {
  const v = comment.value;
  const t = v.trim();
  if (comment.start === 0 && text.startsWith('#!')) return 'a shebang line';
  if (/^[#@]/.test(v)) return 'a pragma (//# or //@, /*# ... */)';
  if (comment.type === 'Block' && v.startsWith('!')) return 'a license header (/*! ... */)';
  if (comment.type === 'Line' && /^\/\s*</.test(v)) return 'a triple-slash directive';
  if (/@license\b|@preserve\b|SPDX-License-Identifier|^[\s*]*copyright\b|copyright\s+(?:\(c\)|\u00a9|\d{4})|\u00a9/im.test(v)) return 'a license or copyright header';
  if (/@ts-(?:check|nocheck|ignore|expect-error)\b/.test(v)) return 'a TypeScript directive (@ts-)';
  if (/[#@]__[A-Z_]+__/.test(v) || /\bwebpack[A-Z]\w*\s*:|@vite-ignore|turbopackIgnore/.test(v)) return 'a bundler annotation';
  if (LINT_COVERAGE_FORMAT.test(t) || (comment.type === 'Block' && BLOCK_ONLY_DIRECTIVES.test(t))) return 'a lint, coverage or formatter directive';
  if (AT_PRAGMAS.test(t)) return 'a pragma (@flow, @jsx, @format, ...)';
  if (/^[a-z]+(?:-[a-z]+)*-(?:ignore|disable|enable)(?:-[a-z]+)*\b/i.test(t)) return 'a comment that looks like a directive this tool does not know';
  return null;
}

// The conservative directive screen. Each logical line of the comment, after removing the delimiter, the indentation and an
// optional block-decoration `*`, is looked at; a line that starts with `@`, `#`, `!`, `/`, or an ASCII identifier-like word
// followed by `:` or `=` (`key: value`, `x = 1`, `eslint-env: ...`) could be read by some tool, so the whole comment is refused.
// Passing this screen is NOT proof that a comment is prose: that proof is the person who reviews its manifest line.
const SCREEN = /^(?:[@#!/]|[A-Za-z_$][\w$-]*\s*[:=])/;
function screenLine(comment) {
  for (const raw of comment.value.split(/\r\n|[\r\n\u2028\u2029]/)) {
    let line = raw.replace(/^\s+/, '');
    if (comment.type === 'Block') line = line.replace(/^\*\s*/, '');
    if (SCREEN.test(line)) return line;
  }
  return null;
}

// Why a comment may never be rewritten by this tool, or null: a JSDoc block, a known directive, or the directive screen.
function protectedComment(comment, text) {
  const tooling = toolingComment(comment, text);
  if (tooling) return tooling;
  if (comment.type === 'Block' && comment.value.startsWith('*')) return 'a JSDoc block (/** ... */), which type checkers and documentation tools read';
  const line = screenLine(comment);
  if (line !== null) return `a comment with a line that starts like a directive (${JSON.stringify(line.slice(0, 32))})`;
  return null;
}

// The number of backslashes right before `index` in `text`: odd means the character at `index` is escaped.
function backslashesBefore(text, index, floor) {
  let n = 0;
  for (let k = index - 1; k >= floor && text[k] === '\\'; k -= 1) n += 1;
  return n;
}

function codePoints(text, from, to) {
  const out = [];
  for (let k = from; k < to;) {
    const cp = text.codePointAt(k);
    out.push({ index: k, cp, length: cp > 0xffff ? 2 : 1 });
    k += cp > 0xffff ? 2 : 1;
  }
  return out;
}

const isLineTerminator = (cp) => cp === 0x2028 || cp === 0x2029;

// ---------------------------------------------------------------------------------------------------------------------------
// The manifest of reviewed comment rewrites. One line per approval:
//   <sha256 of the input blob> <sha256 of the output> <repository-relative path>
// for example
//   3f0a...e1 9b7c...02 plugins/model-apps/engine/contract/app-spec.js
// Lines that start with '#' and empty lines are notes. The digests are of canonical Git blob bytes (what `git cat-file blob`
// prints), so a line means the same on every checkout, whatever its line endings.

function parseManifest(text) {
  const entries = [];
  const problems = [];
  String(text || '').split(/\r?\n/).forEach((line, k) => {
    if (!line.trim() || line.startsWith('#')) return;
    const m = /^([0-9a-f]{64}) ([0-9a-f]{64}) (\S+)$/.exec(line);
    if (!m) { problems.push(`line ${k + 1} is not "<sha256 in> <sha256 out> <path>": ${JSON.stringify(line.slice(0, 80))}`); return; }
    entries.push({ input: m[1], output: m[2], path: m[3], line: k + 1 });
  });
  return { entries, problems };
}

// Why the comment rewrite of `file` (input bytes -> output bytes) is not approved by `entries`, or null when one entry is exactly it.
function approvalWhy(entries, file, input, output) {
  const inSha = sha256(input);
  const outSha = sha256(output);
  const mine = entries.filter((e) => e.path === file);
  const line = `${inSha} ${outSha} ${file}`;
  if (mine.some((e) => e.input === inSha && e.output === outSha)) return null;
  if (mine.some((e) => e.input === inSha)) return `the manifest approves another output for these bytes (the comment spelling changed since the review): review again with --propose and replace its line with: ${line}`;
  if (mine.length) return `the manifest approves other bytes of this file (it changed since its review): write the comment in ASCII by hand, or review again with --propose and add: ${line}`;
  return `a comment rewrite nobody has reviewed: write the comment in ASCII by hand in the input commit, or review it with --propose and add to ${MANIFEST_PATH}: ${line}`;
}

// ---------------------------------------------------------------------------------------------------------------------------
// One source.

/**
 * Rewrites one source. `file` (repository-relative, '/') names the file in refusals and is the path the manifest is keyed by.
 * `approve(input, output)` answers why a comment rewrite is not approved, or null; by default nothing is approved.
 * @returns {{ text: string, refusals: Array<{ line, column, char, why }>, counts: object, comments: Array<{ line, before, after }> }}
 *   `text` is the input unchanged when there is any refusal.
 */
function rewriteSource(text, file = '<source>', { approve = () => 'no manifest was given' } = {}) {
  const counts = { comment: 0, string: 0, template: 0, chars: {} };
  const refusals = [];
  const comments = [];
  const refuse = (index, why, cp) => refusals.push({ file, ...lineCol(text, index), char: cp === undefined ? '' : `U+${hex(cp, 4).toUpperCase()}`, why });
  const unchanged = () => ({ text, refusals, counts, comments });
  if (isAscii(text)) return unchanged();
  if (text.charCodeAt(0) === 0xfeff) {
    refuse(0, 'the file starts with a byte-order mark', 0xfeff);
    return unchanged();
  }
  let parsed;
  try {
    parsed = parse(text);
  } catch (error) {
    refuse(error.pos || 0, `the parser cannot read the file: ${error.message}`);
    return unchanged();
  }
  const tagged = taggedQuasiStarts(parsed.ast);
  // Every place a non-ASCII character may stand, in source order: comments and the literal tokens.
  const spans = [];
  for (const c of parsed.comments) spans.push({ kind: 'comment', start: c.start, end: c.end, comment: c });
  for (const t of parsed.tokens) {
    const label = t.type.label;
    if (label === 'string') spans.push({ kind: 'string', start: t.start, end: t.end });
    else if (label === 'template' || label === 'invalidTemplate') spans.push({ kind: tagged.has(t.start) ? 'taggedTemplate' : 'template', start: t.start, end: t.end });
    else if (label === 'regexp') spans.push({ kind: 'regexp', start: t.start, end: t.end });
  }
  spans.sort((a, b) => a.start - b.start);

  let spanIndex = 0;
  const touched = new Map();
  for (const p of codePoints(text, 0, text.length)) {
    if (p.cp <= 0x7f) continue;
    if (isLineTerminator(p.cp)) { refuse(p.index, 'a line terminator (U+2028 / U+2029): an escape or a spelling of it would change the lines of the file', p.cp); continue; }
    while (spanIndex < spans.length && spans[spanIndex].end <= p.index) spanIndex += 1;
    const span = spans[spanIndex];
    if (!span || span.start > p.index) { refuse(p.index, 'outside any literal or comment (an identifier, or a space between tokens)', p.cp); continue; }
    if (!touched.has(span)) touched.set(span, []);
    touched.get(span).push(p);
  }
  for (const [span, points] of touched) {
    const raw = text.slice(span.start, span.end);
    const first = points[0];
    let next = null;
    if (span.kind === 'regexp') {
      refuse(first.index, 'in a regular expression literal: an escape changes its .source, so write it in ASCII by hand in the input commit', first.cp);
    } else if (span.kind === 'taggedTemplate') {
      refuse(first.index, 'in the text of a tagged template (String.raw or any other tag reads the raw text, which an escape changes): write it in ASCII by hand in the input commit', first.cp);
    } else if (span.kind === 'comment') {
      const why = protectedComment(span.comment, text);
      if (why) refuse(first.index, `in ${why}: the whole comment is refused; write it in ASCII by hand in the input commit`, first.cp);
      else next = spellComment(span, raw, refuse);
      if (next !== null) comments.push({ line: lineCol(text, span.start).line, before: raw, after: next });
    } else {
      next = escapeLiteral(span, raw, points, refuse);
    }
    if (next === null) continue;
    span.text = next;
    counts[span.kind] += points.length;
    for (const p of points) {
      const key = `U+${hex(p.cp, 4).toUpperCase()}`;
      counts.chars[key] = (counts.chars[key] || 0) + 1;
    }
  }
  if (refusals.length) return unchanged();
  let out = '';
  let at = 0;
  for (const span of [...touched.keys()].sort((a, b) => a.start - b.start)) {
    out += text.slice(at, span.start) + span.text;
    at = span.end;
  }
  out += text.slice(at);
  // The proof, before anything is accepted: the rewritten text must read as the original did.
  const findings = compareSources(text, out);
  if (findings.length) {
    for (const f of findings) refusals.push({ file, line: f.line || 0, column: f.column || 0, char: '', why: `the rewrite does not compare equal: ${f.what}` });
    return unchanged();
  }
  if (comments.length) {
    const why = approve(Buffer.from(text, 'utf8'), Buffer.from(out, 'utf8'));
    if (why) {
      refusals.push({ file, ...lineCol(text, [...touched.keys()].find((s) => s.kind === 'comment').start), char: '', why });
      return unchanged();
    }
  }
  return { text: out, refusals, counts, comments };
}

function spellComment(span, raw, refuse) {
  let ok = true;
  const out = spellText(raw, (i, cp) => { refuse(span.start + i, 'a comment character COMMENT_SPELLING does not list', cp); ok = false; });
  if (!ok) return null;
  if (span.comment.type === 'Block' && out.slice(2, -2).includes('*/')) { refuse(span.start, 'the spelling would end the block comment early'); return null; }
  return out;
}

// A string or an untagged template's text: each character becomes its escape, unless a backslash escapes it.
function escapeLiteral(span, raw, points, refuse) {
  let out = '';
  let at = span.start;
  let ok = true;
  for (const p of points) {
    if (backslashesBefore(raw, p.index - span.start, 0) % 2 === 1) { refuse(p.index, 'right after a backslash (an escape or a line continuation)', p.cp); ok = false; continue; }
    out += raw.slice(at - span.start, p.index - span.start) + stringEscape(p.cp);
    at = p.index + p.length;
  }
  if (!ok) return null;
  return out + raw.slice(at - span.start);
}

// `a` aligned with `b`, where `b` may write a non-ASCII character of `a` as `expect(cp)`: answers why not, or null.
function alignEscapes(a, b, { unsafe, expect }) {
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j] && a.charCodeAt(i) <= 0x7f) { i += 1; j += 1; continue; }
    if (i >= a.length) return `the rewrite has more text at ${j}`;
    const cp = a.codePointAt(i);
    if (cp <= 0x7f) return `the texts differ at ${i}: ${JSON.stringify(a.slice(i, i + 12))} / ${JSON.stringify(b.slice(j, j + 12))}`;
    const why = unsafe(i);
    if (why) return `U+${hex(cp, 4).toUpperCase()} at ${i} is ${why}`;
    const esc = expect(cp);
    if (!b.startsWith(esc, j)) return `U+${hex(cp, 4).toUpperCase()} at ${i} is not written as ${esc} (the escape this tool writes)`;
    i += cp > 0xffff ? 2 : 1;
    j += esc.length;
  }
  return null;
}

const SKIP_KEYS = new Set(['start', 'end', 'loc', 'range', 'raw']);
const lineTerminators = (text) => text.match(/\r\n|[\r\n\u2028\u2029]/g) || [];

/**
 * Compares an original source with a rewritten one. Answers the differences that are not this tool's escape of the same
 * character in a string or untagged template, or its spelling of an unprotected comment, each as { what, line, column }
 * (positions in the original).
 */
function compareSources(before, after) {
  const findings = [];
  let a;
  let b;
  try { a = parse(before); } catch (error) { return [{ what: `the original does not parse: ${error.message}` }]; }
  try { b = parse(after); } catch (error) { return [{ what: `the rewrite does not parse: ${error.message}` }]; }
  if (!isAscii(after)) findings.push({ what: 'the rewrite still holds a non-ASCII character' });
  const finding = (node, what) => findings.push({ what, ...lineCol(before, node ? node.start : 0) });
  const taggedA = taggedQuasiStarts(a.ast);
  const backslashed = (text) => (i) => (backslashesBefore(text, i, 0) % 2 === 1 ? 'right after a backslash' : null);

  // 1. The syntax trees: the same nodes, the same values; regular expressions and tagged templates' raw text identical.
  const same = (x, y, where, inTag = false) => {
    if (Array.isArray(x) || Array.isArray(y)) {
      if (!Array.isArray(x) || !Array.isArray(y) || x.length !== y.length) { finding(where, 'a list of nodes differs in length'); return; }
      x.forEach((xi, k) => same(xi, y[k], where, inTag));
      return;
    }
    if (x === null || y === null || typeof x !== 'object' || typeof y !== 'object') {
      if (!Object.is(x, y)) finding(where, `${JSON.stringify(x)} became ${JSON.stringify(y)}`);
      return;
    }
    if (x.type !== y.type) { finding(x, `a ${x.type} became a ${y.type}`); return; }
    if (x.type === 'Literal') {
      if (x.regex || y.regex) {
        if (!x.regex || !y.regex || x.regex.pattern !== y.regex.pattern || x.regex.flags !== y.regex.flags) finding(x, 'a regular expression changed in the syntax tree (its pattern or flags; this tool never rewrites one)');
        return;
      }
      if (x.bigint !== undefined || y.bigint !== undefined) { if (x.bigint !== y.bigint) finding(x, 'a bigint differs'); return; }
      if (!Object.is(x.value, y.value)) finding(x, `the value ${JSON.stringify(x.value)} became ${JSON.stringify(y.value)}`);
      return;
    }
    if (x.type === 'TaggedTemplateExpression') {
      same(x.tag, y.tag, x);
      same(x.quasi, y.quasi, x, true);
      return;
    }
    if (x.type === 'TemplateLiteral' && !inTag) {
      same(x.quasis, y.quasis, x);
      same(x.expressions, y.expressions, x);
      return;
    }
    if (x.type === 'TemplateLiteral') {
      same(x.quasis, y.quasis, x, true);
      same(x.expressions, y.expressions, x);
      return;
    }
    if (x.type === 'TemplateElement') {
      if (x.value.cooked !== y.value.cooked) finding(x, `a template's text ${JSON.stringify(x.value.cooked)} became ${JSON.stringify(y.value.cooked)}`);
      if (inTag && x.value.raw !== y.value.raw) finding(x, `a tagged template's raw text ${JSON.stringify(x.value.raw)} became ${JSON.stringify(y.value.raw)}`);
      return;
    }
    if (x.type === 'ExpressionStatement' && x.directive !== y.directive) finding(x, 'a directive changed');
    const keys = new Set([...Object.keys(x), ...Object.keys(y)]);
    for (const key of keys) {
      if (SKIP_KEYS.has(key)) continue;
      same(x[key], y[key], x);
    }
  };
  same(a.ast, b.ast, a.ast);

  // 2. The token streams: the same items in the same order, the same bytes between them, each item's text the same but for
  // this tool's escapes and spellings.
  const itemsOf = (p) => [
    ...p.tokens.filter((t) => t.type.label !== 'eof').map((t) => ({ kind: t.type.label, start: t.start, end: t.end, token: t })),
    ...p.comments.map((c) => ({ kind: `${c.type} comment`, start: c.start, end: c.end, comment: c })),
  ].sort((x, y) => x.start - y.start);
  const ia = itemsOf(a);
  const ib = itemsOf(b);
  const at = (index) => lineCol(before, index);
  let endA = 0;
  let endB = 0;
  for (let k = 0; k <= Math.max(ia.length, ib.length); k += 1) {
    const x = ia[k];
    const y = ib[k];
    const gapA = before.slice(endA, x ? x.start : before.length);
    const gapB = after.slice(endB, y ? y.start : after.length);
    if (gapA !== gapB) { findings.push({ what: `the text between tokens changed: ${JSON.stringify(gapA.slice(0, 24))} became ${JSON.stringify(gapB.slice(0, 24))}`, ...at(endA) }); break; }
    if (!x || !y) {
      if (x || y) findings.push({ what: `the token stream differs: ${ia.length} tokens and comments became ${ib.length}`, ...at(endA) });
      break;
    }
    if (x.kind !== y.kind) { findings.push({ what: `the token stream differs: a ${x.kind} became a ${y.kind}`, ...at(x.start) }); break; }
    endA = x.end;
    endB = y.end;
    const sa = before.slice(x.start, x.end);
    const sb = after.slice(y.start, y.end);
    if (sa === sb) continue;
    const here = (what) => findings.push({ what, ...at(x.start) });
    if (x.kind === 'string') {
      if (x.token.value !== y.token.value) here(`a string's value ${JSON.stringify(x.token.value)} became ${JSON.stringify(y.token.value)}`);
      const why = alignEscapes(sa, sb, { unsafe: backslashed(sa), expect: stringEscape });
      if (why) here(`a string: ${why}`);
    } else if (x.kind === 'template' || x.kind === 'invalidTemplate') {
      if (taggedA.has(x.start)) { here('the raw text of a tagged template changed'); continue; }
      if (x.token.value !== y.token.value) here(`a template's value ${JSON.stringify(x.token.value)} became ${JSON.stringify(y.token.value)}`);
      const why = alignEscapes(sa, sb, { unsafe: backslashed(sa), expect: stringEscape });
      if (why) here(`a template's text: ${why}`);
    } else if (x.kind === 'regexp') {
      here('a regular expression literal changed (this tool never rewrites one)');
    } else if (x.comment) {
      const why = protectedComment(x.comment, before);
      if (why) here(`a protected comment changed (${why})`);
      else if (sb !== spellText(sa)) here('a comment is not the original spelled by COMMENT_SPELLING');
    } else {
      here(`a token changed: ${JSON.stringify(sa.slice(0, 40))} became ${JSON.stringify(sb.slice(0, 40))}`);
    }
  }

  // 3. The line structure: the same line terminators, in the same order (U+2028 / U+2029 inside a literal included).
  const la = lineTerminators(before);
  const lb = lineTerminators(after);
  const firstDiff = la.findIndex((t, k) => t !== lb[k]);
  if (la.length !== lb.length || firstDiff !== -1) {
    findings.push({ what: `the line terminators changed (${la.length} became ${lb.length}; the first that differs is number ${firstDiff === -1 ? Math.min(la.length, lb.length) + 1 : firstDiff + 1})` });
  }
  return findings;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Scope.

function defaultRoot() {
  return require('./plugin-root.js').REPO_ROOT;
}

const toPosix = (p) => p.split(path.sep).join('/');

function exceptionFor(rel) {
  return EXCEPTIONS.find((e) => (e.path ? e.path === rel : rel.startsWith(e.prefix))) || null;
}

// scripts/validate-plugin-copies.js of the tree at `root`, loaded fresh (a test may replace it between two runs).
function copyValidator(root) {
  const file = path.join(root, 'scripts', 'validate-plugin-copies.js');
  delete require.cache[require.resolve(file)];
  return require(file);
}

// The pcf files copied from model-apps: [{ source, copy }] for every verbatim .js / .cjs / .mjs pair, and the subset copy (its
// copied functions must keep the source's text, so it is rewritten like any file in scope).
function pcfCopies(root) {
  const { COPY_SETS } = copyValidator(root);
  const set = COPY_SETS.find((s) => s.name === 'pcf-from-model-apps');
  if (!set) throw new Error('scripts/validate-plugin-copies.js has no pcf-from-model-apps copy set');
  const verbatim = set.verbatim
    .filter((p) => p.source.startsWith('plugins/model-apps/') && EXTENSIONS.test(p.copy))
    .map((p) => ({ source: p.source, copy: p.copy }));
  const subset = set.subset && EXTENSIONS.test(set.subset.copy) ? [set.subset.copy] : [];
  return { set, verbatim, subset };
}

const inScopeShape = (rel, copyPaths) => EXTENSIONS.test(rel) && (SCOPE_ROOTS.some((r) => rel.startsWith(r)) || copyPaths.has(rel));

function gitFiles(root, roots) {
  const r = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...roots], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ls-files failed: ${r.stderr || r.error}`);
  return [...new Set(r.stdout.split('\0').filter(Boolean))].filter((f) => fs.existsSync(path.join(root, f)));
}

/** The files in scope in the WORKING TREE (tracked or new, not ignored), repository-relative with '/', sorted; the guard reads these. */
function scopeFiles(root = defaultRoot()) {
  const own = gitFiles(root, SCOPE_ROOTS).filter((f) => EXTENSIONS.test(f));
  const { verbatim, subset } = pcfCopies(root);
  return [...new Set([...own, ...verbatim.map((p) => p.copy), ...subset])].sort();
}

// ---------------------------------------------------------------------------------------------------------------------------
// Git.

function git(root, args, { input, encoding = 'utf8' } = {}) {
  const r = spawnSync('git', args, { cwd: root, encoding, input: typeof input === 'string' ? Buffer.from(input, 'utf8') : input, maxBuffer: 1024 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr || r.error}`);
  return r.stdout;
}

// Canonical blob bytes through one `git cat-file --batch` process: each request line is `<oid>`, each answer
// `<oid> blob <size>\n<content>\n` (or `<oid> missing\n`).
function catFile(root, oids) {
  if (!oids.length) return [];
  const out = git(root, ['cat-file', '--batch'], { input: `${oids.join('\n')}\n`, encoding: 'buffer' });
  const result = [];
  let off = 0;
  for (const oid of oids) {
    const nl = out.indexOf(10, off);
    const header = out.subarray(off, nl).toString('utf8');
    const m = /^(\S+) (\S+) (\d+)$/.exec(header);
    if (!m || m[2] !== 'blob') throw new Error(`git cat-file: ${oid} is not a blob (${header})`);
    const size = Number(m[3]);
    result.push(Buffer.from(out.subarray(nl + 1, nl + 1 + size)));
    off = nl + 1 + size + 1;
  }
  return result;
}

// How Git checks each blob out at its path here (core.autocrlf, core.eol, .gitattributes), through one
// `git cat-file --batch --filters` process with request lines `<oid> <path>` (a `<rev>:<path>` request answers "missing path").
// The answer header carries the size of the UNFILTERED blob (git 2.56 writes `<oid> blob 6036` and then 6153 filtered bytes), so
// the size cannot delimit the content. Instead each answer is matched exactly against the only two forms this tool can reproduce:
// the blob itself, or the blob with each bare LF written CRLF. The answer is accepted only when one of them is followed by the
// record's closing LF and then the next request's header (or the end of the output); anything else - another filter, a smudge,
// an ident expansion - is 'unknown', and the planner refuses that file.
function checkoutForms(root, entries, canonical) {
  if (!entries.length) return [];
  const out = git(root, ['cat-file', '--batch', '--filters'], { input: `${entries.map((e) => `${e.oid} ${e.rel}`).join('\n')}\n`, encoding: 'buffer' });
  const result = [];
  let off = 0;
  entries.forEach((e, k) => {
    const nl = out.indexOf(10, off);
    const header = nl < 0 ? '' : out.subarray(off, nl).toString('utf8');
    if (!header.startsWith(`${e.oid} blob `)) throw new Error(`git cat-file --filters: ${e.rel} is not a blob (${header})`);
    const nextHeader = k + 1 < entries.length ? Buffer.from(`\n${entries[k + 1].oid} `, 'utf8') : null;
    let found = null;
    for (const [form, bytes] of [['none', canonical[k]], ['crlf', toCrlf(canonical[k])]]) {
      const end = nl + 1 + bytes.length;
      if (!out.subarray(nl + 1, end).equals(bytes)) continue;
      const closes = nextHeader ? out.subarray(end, end + nextHeader.length).equals(nextHeader) : end + 1 === out.length && out[end] === 10;
      if (closes) { found = [form, end + 1]; break; }
    }
    if (!found) {
      // Not one of the two forms: skip to the next request's header to keep reading, and record the file as unknown.
      const next = nextHeader ? out.indexOf(nextHeader, nl + 1) : out.length - 1;
      if (next < 0) throw new Error(`git cat-file --filters: cannot find the answer after ${e.rel}`);
      result.push('unknown');
      off = next + 1;
      return;
    }
    result.push(found[0]);
    off = found[1];
  });
  return result;
}

// The checkout attributes this tool cannot reproduce for bytes that are not yet a blob, per path: [[attribute, value]] for each one
// Git lists. `git check-attr --all -z --stdin` reads NUL-separated paths and answers `<path>\0<attribute>\0<value>\0` for every
// attribute that is not unspecified, in request order, e.g. `plugins/a.js\0filter\0lfs\0` or `plugins/a.js\0text\0set\0`.
// The printed value is NOT read: a filter driver may itself be named `unset` or `unspecified` (`a.js filter=unset` prints
// `filter\0unset`, and Git runs `filter.unset.smudge`), so the strings cannot tell an active driver from a disabled one. Any
// listed filter, ident or working-tree-encoding entry is refused, an explicitly disabled one (`-filter`) included.
// text / eol are not here: their effect (none, or LF written CRLF) is the one checkoutForms reproduces.
const UNSUPPORTED_ATTRIBUTES = new Set(['filter', 'ident', 'working-tree-encoding']);
function checkoutAttributes(root, rels) {
  const result = rels.map(() => []);
  if (!rels.length) return result;
  const at = new Map(rels.map((rel, k) => [rel, k]));
  const fields = git(root, ['check-attr', '--all', '-z', '--stdin'], { input: `${rels.join('\0')}\0` }).split('\0');
  for (let k = 0; k + 2 < fields.length; k += 3) {
    const [rel, attr, value] = fields.slice(k, k + 3);
    if (!at.has(rel)) throw new Error(`git check-attr: an answer for ${rel}, which was not asked`);
    if (UNSUPPORTED_ATTRIBUTES.has(attr)) result[at.get(rel)].push([attr, value]);
  }
  return result;
}

// The object id Git gives a blob of these bytes (SHA-1 or SHA-256, as the repository's object format).
function blobId(buf, format) {
  return crypto.createHash(format === 'sha256' ? 'sha256' : 'sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');
}

// How the checkout form of a blob is made from its canonical bytes here: 'none' (the same bytes) or 'crlf' (each LF not already
// after a CR written CRLF: core.autocrlf=true, or eol=crlf). Any other filter is not one this tool can reproduce for bytes that are
// not yet a blob, so it is refused.
function toCrlf(buf) {
  const out = [];
  let from = 0;
  for (let k = 0; k < buf.length; k += 1) {
    if (buf[k] === 0x0a && (k === 0 || buf[k - 1] !== 0x0d)) { out.push(buf.subarray(from, k), Buffer.from([0x0d])); from = k; }
  }
  out.push(buf.subarray(from));
  return Buffer.concat(out);
}

const applyTransform = (buf, transform) => (transform === 'crlf' ? toCrlf(buf) : buf);

const validUtf8 = (buf) => Buffer.from(buf.toString('utf8'), 'utf8').equals(buf);

// `git status --porcelain=v1 -z --untracked-files=all` records: `XY <path>\0`, and after an R or C status the original path as
// its own record (`R  new\0old\0`).
function statusPaths(root) {
  const records = git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']).split('\0');
  const out = [];
  for (let k = 0; k < records.length; k += 1) {
    const rec = records[k];
    if (!rec) continue;
    const xy = rec.slice(0, 2);
    out.push({ xy, path: rec.slice(3) });
    if (/[RC]/.test(xy)) { k += 1; out.push({ xy, path: records[k] }); }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------------
// The planner.

/**
 * Plans the output of the complete scope of commit `rev` and compares the working tree and the index with it.
 * mode 'write' / 'check': each in-scope path may hold its input or its planned bytes (in checkout form); nothing else may differ
 *   from the commit (git status, the whole repository).
 * mode 'verify': each in-scope path must hold exactly its planned bytes; nothing outside the scope may differ from the commit.
 * Answers { commit, files: [{ rel, canonical, planned, transform, state }], problems: [line], totals }; it writes nothing.
 */
function plan(root, rev, mode, log = () => {}) {
  const commit = git(root, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`]).trim();
  // The input commit's own plugins and copy validator, extracted: the copy sets are read from the input (not from whatever the
  // working tree holds), and the subset check runs there with the planned bytes written over it.
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ascii-sources-plan-'));
  try {
    extractTree(root, commit, scratch);
    return planIn(root, rev, commit, mode, log, scratch);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function planIn(root, rev, commit, mode, log, scratch) {
  const problems = [];
  const problem = (line) => { problems.push(line); log(line); };
  const totals = { scope: 0, nonAscii: 0, planned: 0, comment: 0, string: 0, template: 0, chars: {} };
  const format = (() => { try { return git(root, ['rev-parse', '--show-object-format']).trim(); } catch { return 'sha1'; } })();

  // The input: the commit's tree, every entry.
  const entries = git(root, ['ls-tree', '-r', '-z', '--full-tree', commit]).split('\0').filter(Boolean).map((line) => {
    const tab = line.indexOf('\t');
    const [entryMode, type, oid] = line.slice(0, tab).split(' ');
    return { mode: entryMode, type, oid, rel: line.slice(tab + 1) };
  });
  const byPath = new Map(entries.map((e) => [e.rel, e]));
  const copies = pcfCopies(scratch);
  const copyPaths = new Set([...copies.verbatim.map((p) => p.copy), ...copies.subset]);
  for (const c of copyPaths) if (!byPath.has(c)) problem(`MISSING ${c}: a pcf copy scripts/validate-plugin-copies.js names is not in ${rev}`);
  const scope = entries.filter((e) => inScopeShape(e.rel, copyPaths));
  totals.scope = scope.length;
  for (const e of scope) if (e.type !== 'blob' || !/^100(?:644|755)$/.test(e.mode)) problem(`REFUSED ${e.rel}: not a regular file in ${rev} (mode ${e.mode})`);
  const files = scope.filter((e) => e.type === 'blob' && /^100(?:644|755)$/.test(e.mode));

  // The manifest, from the input commit.
  const manifestEntry = byPath.get(MANIFEST_PATH);
  const manifest = parseManifest(manifestEntry ? catFile(root, [manifestEntry.oid])[0].toString('utf8') : '');
  for (const p of manifest.problems) problem(`MANIFEST ${MANIFEST_PATH}: ${p}`);

  const canonical = catFile(root, files.map((e) => e.oid));
  // checkoutForms only shows what Git does to the INPUT. A filter, an ident expansion or a working-tree encoding can leave the
  // input as it is and still change the ASCII output (a smudge that acts only on ASCII text, say), so any such attribute on a
  // file in scope is refused outright rather than inferred from the input. The attributes are read FIRST, and a file that has
  // one is never passed to checkoutForms: `cat-file --filters` would run its driver.
  const attrs = checkoutAttributes(root, files.map((e) => e.rel));
  const plain = files.map((e, k) => k).filter((k) => !attrs[k].length);
  const plainForms = checkoutForms(root, plain.map((k) => files[k]), plain.map((k) => canonical[k]));
  const forms = files.map(() => 'attribute');
  plain.forEach((k, j) => { forms[k] = plainForms[j]; });

  // checkoutForms reads the input's form from Git; the output's form is the same only if Git's own text detection classes the
  // output as it classes the input. That detection (git convert.c, gather_stats + convert_is_binary) decides, under text=auto or
  // core.autocrlf, whether a file is converted at all: a lone CR or a NUL makes it binary, and so does having more
  // non-printable bytes than its printable bytes / 128 (DEL and the controls other than BS, TAB, ESC and FF are non-printable,
  // a trailing ^Z is not counted; bytes 0x80-0xff are printable). A rewrite keeps every CR, NUL and control byte but changes the
  // printable count (a comment's dash, 3 bytes, becomes 1), so the two are compared and a file whose class would change is
  // refused. https://github.com/git/git/blob/master/convert.c
  const gitBinary = (buf) => {
    let printable = 0;
    let nonprintable = 0;
    for (let k = 0; k < buf.length; k += 1) {
      const c = buf[k];
      if (c === 0x0d) { if (buf[k + 1] === 0x0a) { k += 1; continue; } return true; }
      if (c === 0x0a) continue;
      if (c === 0x00) return true;
      if (c === 0x7f) nonprintable += 1;
      else if (c < 0x20) {
        if (c === 0x08 || c === 0x09 || c === 0x1b || c === 0x0c) printable += 1;
        else if (!(c === 0x1a && k === buf.length - 1)) nonprintable += 1;
      } else printable += 1;
    }
    return (printable >> 7) < nonprintable;
  };

  // A file in scope that is a byte copy of a tracked file outside it (another plugin's, or shared/'s) belongs to that file's owner:
  // rewriting the copy alone would make the two drift. Map: sha256 of the text with CRLF as LF -> the outside path.
  const outsideDigest = (buf) => sha256(Buffer.from(buf.toString('latin1').replace(/\r\n/g, '\n'), 'latin1'));
  const outside = entries.filter((e) => e.type === 'blob' && EXTENSIONS.test(e.rel) && !inScopeShape(e.rel, copyPaths) && !e.rel.split('/').includes('node_modules'));
  const outsideCopy = new Map();
  catFile(root, outside.map((e) => e.oid)).forEach((buf, k) => { if (hasNonAscii(buf)) outsideCopy.set(outsideDigest(buf), outside[k].rel); });

  const planned = new Map();
  const records = [];
  const prefixesHeld = new Set();
  files.forEach((e, k) => {
    const C = canonical[k];
    const transform = forms[k] === 'unknown' || forms[k] === 'attribute' ? null : forms[k];
    if (forms[k] === 'unknown') problem(`REFUSED ${e.rel}: its checkout form is neither its blob nor its blob with LF written CRLF (a filter this tool cannot reproduce)`);
    for (const [attr, value] of attrs[k]) problem(`REFUSED ${e.rel}: the checkout attribute ${attr}=${value} applies to it; this tool cannot know what it makes of the planned output`);
    let P = C;
    const exception = exceptionFor(e.rel);
    if (exception) {
      if (exception.path && !hasNonAscii(C)) problem(`STALE EXCEPTION ${e.rel}: it is ASCII now; remove it from EXCEPTIONS`);
      if (exception.prefix && hasNonAscii(C)) prefixesHeld.add(exception.prefix);
    } else if (hasNonAscii(C)) {
      totals.nonAscii += 1;
      if (!validUtf8(C)) problem(`REFUSED ${e.rel}: not valid UTF-8`);
      else if (outsideCopy.has(outsideDigest(C))) problem(`REFUSED ${e.rel}: a byte copy of ${outsideCopy.get(outsideDigest(C))}, outside the files this tool writes; list it in EXCEPTIONS or rewrite its source first`);
      else {
        const r = rewriteSource(C.toString('utf8'), e.rel, { approve: (input, output) => approvalWhy(manifest.entries, e.rel, input, output) });
        for (const x of r.refusals) problem(`REFUSED ${e.rel}:${x.line}:${x.column}${x.char ? ` ${x.char}` : ''} ${x.why}`);
        const binaryChanges = !r.refusals.length && gitBinary(C) !== gitBinary(Buffer.from(r.text, 'utf8'));
        if (binaryChanges) problem(`REFUSED ${e.rel}: Git's text detection classes its output ${gitBinary(C) ? 'as text and its input as binary' : 'as binary and its input as text'}, so the output may not check out as the input does`);
        else if (!r.refusals.length) {
          P = Buffer.from(r.text, 'utf8');
          totals.planned += 1;
          for (const key of ['comment', 'string', 'template']) totals[key] += r.counts[key];
          for (const [c, n] of Object.entries(r.counts.chars)) totals.chars[c] = (totals.chars[c] || 0) + n;
        }
      }
    }
    planned.set(e.rel, P);
    records.push({ rel: e.rel, mode: e.mode, oid: e.oid, canonical: C, planned: P, transform: transform || 'none', state: null });
  });
  for (const ex of EXCEPTIONS) {
    if (ex.path && !byPath.has(ex.path)) problem(`STALE EXCEPTION ${ex.path}: not in scope`);
    if (ex.prefix && !prefixesHeld.has(ex.prefix)) problem(`STALE EXCEPTION ${ex.prefix}: no file under it holds a non-ASCII character`);
  }

  // The copies, on the input and on the plan: a pcf verbatim copy is a byte copy of its source.
  const canonicalOf = new Map(records.map((r) => [r.rel, r.canonical]));
  for (const { source, copy } of copies.verbatim) {
    // Both ends of every named pair must be planned regular files: a pair that cannot be checked is a problem, never skipped.
    const absent = [source, copy].filter((p) => !canonicalOf.has(p));
    if (absent.length) { problem(`COPY UNCHECKABLE ${copy}: ${absent.join(' and ')} ${absent.length > 1 ? 'are' : 'is'} not a planned regular file in ${rev}; the pair with ${source} cannot be checked`); continue; }
    if (!canonicalOf.get(source).equals(canonicalOf.get(copy))) problem(`COPY DRIFT ${copy}: in ${rev} it is not a byte copy of ${source}`);
    else if (!planned.get(source).equals(planned.get(copy))) problem(`COPY DRIFT ${copy}: its planned output is not a byte copy of the planned ${source}`);
  }
  // The subset copy (pcf's dataverse-auth.js) holds some of its source's functions: the repository's own subset check runs on the
  // PLANNED tree (the commit extracted, every planned file written over it), so a rewrite cannot make the two drift.
  if (copies.set.subset && copies.subset.length) {
    for (const p of [copies.set.subset.source, copies.set.subset.copy]) if (!canonicalOf.has(p)) problem(`COPY UNCHECKABLE ${copies.set.subset.copy}: ${p} is not a planned regular file in ${rev}; the subset copy cannot be checked`);
    for (const r of records) if (!r.planned.equals(r.canonical)) fs.writeFileSync(path.join(scratch, r.rel), r.planned);
    for (const f of copyValidator(scratch).checkSubset(scratch, copies.set.name, copies.set.subset)) {
      problem(`SUBSET DRIFT ${f.copy || copies.set.subset.copy}: ${f.kind} ${f.source || ''} (validate-plugin-copies' subset check on the planned tree)`);
    }
  }

  // The working tree and the index, path by path, in checkout form, byte for byte.
  // The index, `git ls-files -s -z` records: `<mode> <oid> <stage>\t<path>\0`, e.g. `100644 3b18e5... 0\tplugins/a.js`. The mode
  // is kept: an index entry with the input's blob but another mode (100644 -> 100755, or a symlink 120000) is not the input.
  const index = new Map();
  for (const rec of git(root, ['ls-files', '-s', '-z', '--full-name']).split('\0').filter(Boolean)) {
    const m = /^(\d+) ([0-9a-f]+) (\d)\t(.*)$/s.exec(rec);
    if (!m) continue;
    if (m[3] !== '0') { index.set(m[4], 'conflict'); continue; }
    index.set(m[4], { mode: m[1], oid: m[2] });
  }
  // With core.filemode on (Git's default; Git for Windows turns it off at init), Git records the working tree's executable bit.
  const fileMode = (() => { try { return git(root, ['config', '--type=bool', '--get', 'core.filemode']).trim() !== 'false'; } catch { return true; } })();
  // The file-type preflight: the paths whose working-tree entry (or one of its folders) is not what the input commit has. They
  // are never read or followed, and --verify does not load a working tree that holds one (require() would follow the link).
  const nonRegular = new Set();
  const folderKind = new Map();
  const linkedFolder = (rel) => {
    const parts = rel.split('/');
    for (let i = 1; i < parts.length; i += 1) {
      const dir = parts.slice(0, i).join('/');
      if (!folderKind.has(dir)) {
        let s = null;
        try { s = fs.lstatSync(path.join(root, dir)); } catch { /* missing: the file's own check names it */ }
        folderKind.set(dir, s === null || s.isDirectory() ? 'ok' : 'not a folder');
      }
      if (folderKind.get(dir) !== 'ok') return dir;
    }
    return null;
  };
  for (const r of records) {
    const file = path.join(root, r.rel);
    const wantInput = applyTransform(r.canonical, r.transform);
    const wantPlanned = applyTransform(r.planned, r.transform);
    // lstat, not stat: a path that became a symlink or a folder is refused, never followed (a write through a link would land
    // outside the scope). Its folders are checked too: lstat follows a folder that became a link (or a Windows junction).
    const via = linkedFolder(r.rel);
    if (via) { nonRegular.add(r.rel); problem(`NOT A REGULAR FILE ${r.rel}: its folder ${via} is not a folder in the working tree (a link, or a file); it is not followed`); continue; }
    let st = null;
    try { st = fs.lstatSync(file); } catch { /* missing */ }
    if (st === null) { problem(`MISSING ${r.rel}: in ${rev} but not in the working tree`); continue; }
    if (!st.isFile()) { nonRegular.add(r.rel); problem(`NOT A REGULAR FILE ${r.rel}: the working tree holds a ${st.isSymbolicLink() ? 'symbolic link' : st.isDirectory() ? 'folder' : 'special file'} where ${rev} has a file (mode ${r.mode}); it is not followed`); continue; }
    if (fileMode && ((st.mode & 0o100) !== 0) !== (r.mode === '100755')) problem(`MODE ${r.rel}: the working tree's executable bit is not ${rev}'s mode ${r.mode}`);
    const W = fs.readFileSync(file);
    const crlfOnly = (x) => x.toString('latin1').replace(/\r\n/g, '\n');
    const detail = (want) => (crlfOnly(W) === crlfOnly(want) ? ' (its line endings differ - a change Git may not show)' : '');
    if (W.equals(wantPlanned)) r.state = 'planned';
    else if (mode !== 'verify' && W.equals(wantInput)) r.state = 'input';
    else if (mode === 'verify') problem(`NOT THE PLANNED OUTPUT ${r.rel}: the working tree is not what --write makes of ${rev}${W.equals(wantInput) && !r.planned.equals(r.canonical) ? ' (it is still the input: a rewrite is missing)' : detail(wantPlanned)}`);
    else problem(`CHANGED ${r.rel}: the working tree is neither ${rev} nor its planned output${detail(wantInput)}; commit the change as the input first`);
    const staged = index.get(r.rel);
    const ok = [blobId(r.canonical, format), blobId(r.planned, format)];
    if (staged === undefined) problem(`NOT IN THE INDEX ${r.rel}`);
    else if (staged === 'conflict' || !ok.includes(staged.oid)) problem(`STAGED ${r.rel}: the index holds neither ${rev}'s blob nor the planned one`);
    else if (staged.mode !== r.mode) problem(`STAGED MODE ${r.rel}: the index holds mode ${staged.mode}, ${rev} has ${r.mode}`);
  }
  // Paths: nothing added to the scope, and nothing outside it changed.
  const inputScope = new Set(records.map((r) => r.rel));
  for (const rel of git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--full-name']).split('\0').filter(Boolean)) {
    if (inScopeShape(rel, copyPaths) && !byPath.has(rel)) problem(`ADDED ${rel}: in scope here but not in ${rev}; commit it to the input`);
  }
  if (mode === 'verify') {
    const outsideChanged = new Set([
      ...git(root, ['diff', '--name-only', '-z', commit, '--']).split('\0'),
      ...git(root, ['diff', '--cached', '--name-only', '-z', commit, '--']).split('\0'),
    ].filter(Boolean));
    for (const rel of [...outsideChanged].sort()) if (!inputScope.has(rel)) problem(`NOT TOOL OUTPUT ${rel}: it differs from ${rev} and is outside the files this tool writes`);
    for (const rel of git(root, ['ls-files', '-z', '--others', '--exclude-standard', '--full-name']).split('\0').filter(Boolean)) {
      if (!inScopeShape(rel, copyPaths)) problem(`UNTRACKED ${rel}: commit it to the input, or remove it`);
    }
  } else {
    for (const s of statusPaths(root)) {
      if (inputScope.has(s.path) && s.xy !== '??') continue;
      if (inScopeShape(s.path, copyPaths)) continue; // named above as ADDED or MISSING
      problem(`${s.xy === '??' ? 'UNTRACKED' : 'UNCOMMITTED'} ${s.path}: commit it to the input first, so the output holds only this tool's changes`);
    }
  }
  return { commit, files: records, problems, totals, manifest, nonRegular: [...nonRegular] };
}

// ---------------------------------------------------------------------------------------------------------------------------
// The runtime comparison for --verify: what each module exports, in both trees.

const LOAD_ROOTS = ['plugins/model-apps/engine/', 'plugins/model-apps/scripts/host/', 'plugins/model-apps/scripts/lib/'];

// `roots`: the tree's own folder, written `<root>` in every string, so a path a module builds from __dirname compares equal.
function fingerprintExports(value, roots = []) {
  const out = [];
  const seen = new Map();
  const walk = (v, at, depth) => {
    const t = typeof v;
    if (v === null || (t !== 'object' && t !== 'function')) {
      out.push([at, t, t === 'symbol' ? String(v.description) : t === 'bigint' ? String(v) : v === undefined ? 'undefined' : t === 'string' ? roots.reduce((s, r) => s.split(r).join('<root>'), v) : v]);
      return;
    }
    if (seen.has(v)) { out.push([at, 'ref', seen.get(v)]); return; }
    seen.set(v, at);
    if (v instanceof RegExp) { out.push([at, 'regexp', v.source, v.flags]); return; }
    if (t === 'function') out.push([at, 'function', v.name, v.length]);
    else out.push([at, Array.isArray(v) ? 'array' : v instanceof Map ? 'map' : v instanceof Set ? 'set' : 'object', Object.isFrozen(v)]);
    if (depth >= 12) return;
    if (v instanceof Map) { let k = 0; for (const [key, val] of v) { walk(key, `${at}<${k}k>`, depth + 1); walk(val, `${at}<${k}v>`, depth + 1); k += 1; } }
    if (v instanceof Set) { let k = 0; for (const val of v) { walk(val, `${at}<${k}>`, depth + 1); k += 1; } }
    for (const key of Object.keys(v)) {
      const d = Object.getOwnPropertyDescriptor(v, key);
      if (!d || !('value' in d)) { out.push([`${at}.${key}`, 'accessor']); continue; }
      walk(d.value, `${at}.${key}`, depth + 1);
    }
  };
  walk(value, '', 0);
  return out;
}

// In a child process: require every module under LOAD_ROOTS of the repository copy `repoRoot` and print its fingerprint.
function fingerprintTree(repoRoot) {
  const files = [];
  const walkDir = (rel) => {
    for (const ent of fs.readdirSync(path.join(repoRoot, rel), { withFileTypes: true }).sort((x, y) => (x.name < y.name ? -1 : 1))) {
      const child = `${rel}${ent.name}`;
      if (ent.isDirectory()) { if (ent.name !== 'node_modules') walkDir(`${child}/`); } else if (/\.(?:js|cjs)$/.test(ent.name) && !exceptionFor(child)) files.push(child);
    }
  };
  for (const r of LOAD_ROOTS) if (fs.existsSync(path.join(repoRoot, r))) walkDir(r);
  const result = {};
  for (const rel of files) {
    try {
      result[rel] = fingerprintExports(require(path.join(repoRoot, rel)), [repoRoot, toPosix(repoRoot)]);
    } catch (error) {
      result[rel] = [['', 'throws', String(error && error.message)]];
    }
  }
  return result;
}

// The commit's files under these paths, written as their CANONICAL blob bytes. `git archive` is not used: it writes each file in
// checkout form, so it would run a configured smudge filter - the very driver the planner refuses without running. Only regular
// files (100644 / 100755) are written; a link or a submodule entry is not.
function extractTree(root, rev, into) {
  const entries = git(root, ['ls-tree', '-r', '-z', '--full-tree', rev, '--', 'plugins/model-apps', 'plugins/pcf', 'scripts/validate-plugin-copies.js'])
    .split('\0').filter(Boolean).map((line) => {
      const tab = line.indexOf('\t');
      const [mode, type, oid] = line.slice(0, tab).split(' ');
      return { mode, type, oid, rel: line.slice(tab + 1) };
    }).filter((e) => e.type === 'blob' && /^100(?:644|755)$/.test(e.mode));
  const blobs = catFile(root, entries.map((e) => e.oid));
  entries.forEach((e, k) => {
    fs.mkdirSync(path.dirname(path.join(into, e.rel)), { recursive: true });
    fs.writeFileSync(path.join(into, e.rel), blobs[k]);
  });
}

// Every entry under `dirRel` of the working tree that is neither a folder nor a regular file (a symbolic link, a Windows junction,
// a special file), repository-relative. Dirent types come from readdir without following anything.
function nonRegularEntries(root, dirRel) {
  const found = [];
  const walk = (rel) => {
    let ents = [];
    try { ents = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return; }
    for (const ent of ents) {
      const child = `${rel}/${ent.name}`;
      if (ent.isDirectory()) walk(child);
      else if (!ent.isFile()) found.push(child);
    }
  };
  walk(dirRel);
  return found;
}

function runFingerprint(repoRoot) {
  const r = spawnSync(process.execPath, [__filename, '--fingerprint', repoRoot], {
    encoding: 'utf8',
    maxBuffer: 1024 * 1024 * 1024,
    env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', POWER_PLATFORM_SKILLS_TELEMETRY_PCF_OPTOUT: '1' },
  });
  if (r.status !== 0) throw new Error(`loading the modules of ${repoRoot} failed: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

// ---------------------------------------------------------------------------------------------------------------------------
// Commands.

function check(root, log) {
  const p = plan(root, 'HEAD', 'check', log);
  let wouldChange = 0;
  for (const r of p.files) if (r.state === 'input' && !r.planned.equals(r.canonical)) { wouldChange += 1; log(`WOULD WRITE ${r.rel}`); }
  return { problems: p.problems.length + wouldChange, wouldChange, totals: p.totals, commit: p.commit };
}

function write(root, log) {
  const p = plan(root, 'HEAD', 'write', log);
  log(`input commit: ${p.commit}`);
  // All or nothing: the whole plan is checked before one byte is written, so a partial pass can never be committed as the output.
  if (p.problems.length) { log(`wrote nothing: ${p.problems.length} problems`); return { problems: p.problems.length, written: 0, totals: p.totals, commit: p.commit }; }
  let written = 0;
  for (const r of p.files) {
    if (r.state !== 'input' || r.planned.equals(r.canonical)) continue;
    const bytes = applyTransform(r.planned, r.transform);
    fs.writeFileSync(path.join(root, r.rel), bytes);
    if (!fs.readFileSync(path.join(root, r.rel)).equals(bytes)) throw new Error(`${r.rel} does not read back as written`);
    written += 1;
  }
  return { problems: 0, written, totals: p.totals, commit: p.commit };
}

function verify(root, rev, log, { load = true } = {}) {
  const p = plan(root, rev, 'verify', log);
  let problems = p.problems.length;
  const changed = p.files.filter((r) => !r.planned.equals(r.canonical)).length;
  let loaded = 0;
  // Loading runs the working tree's code through require(), which follows links. A working tree that failed the file-type
  // preflight (a tracked path that is now a link, a folder or a special file, or sits in a folder that is a link), or that holds
  // any link or special file anywhere under plugins/model-apps (an untracked one too), is not loaded at all.
  const unsafe = load ? [...new Set([...p.nonRegular, ...nonRegularEntries(root, 'plugins/model-apps')])].sort() : [];
  for (const rel of unsafe) if (!p.nonRegular.includes(rel)) { log(`NOT A REGULAR FILE ${rel}: a link or special file in the working tree; it is not followed`); problems += 1; }
  if (unsafe.length) log(`NOT LOADED: the working tree failed the file-type preflight (${unsafe.length} paths), so its modules are not loaded`);
  if (load && !unsafe.length) {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'ascii-sources-'));
    try {
      extractTree(root, p.commit, scratch);
      const was = runFingerprint(scratch);
      const now = runFingerprint(root);
      for (const rel of Object.keys({ ...was, ...now }).sort()) {
        loaded += 1;
        const x = was[rel] || [];
        const y = now[rel] || [];
        if (JSON.stringify(x) === JSON.stringify(y)) continue;
        if (x.length !== y.length) { log(`EXPORTS DIFFER ${rel}: ${x.length} values became ${y.length}`); problems += 1; continue; }
        x.forEach((vx, k) => {
          const vy = y[k];
          if (JSON.stringify(vx) === JSON.stringify(vy)) return;
          log(`EXPORTS DIFFER ${rel} ${vx[0]}: ${JSON.stringify(vx).slice(0, 200)} became ${JSON.stringify(vy).slice(0, 200)}`);
          problems += 1;
        });
      }
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  }
  return { problems, compared: p.files.length, changed, loaded, commit: p.commit };
}

// The comment rewrite of each path at HEAD and its manifest line, for a person to review. Writes nothing.
function propose(root, paths, log) {
  const commit = git(root, ['rev-parse', 'HEAD']).trim();
  const copies = pcfCopies(root);
  const copyPaths = new Set([...copies.verbatim.map((p) => p.copy), ...copies.subset]);
  const entries = git(root, ['ls-tree', '-r', '-z', '--full-tree', commit]).split('\0').filter(Boolean).map((line) => {
    const tab = line.indexOf('\t');
    return { oid: line.slice(0, tab).split(' ')[2], rel: line.slice(tab + 1) };
  });
  const byPath = new Map(entries.map((e) => [e.rel, e]));
  const wanted = paths === 'all'
    ? entries.filter((e) => inScopeShape(e.rel, copyPaths) && !exceptionFor(e.rel)).map((e) => e.rel)
    : paths.map((p) => toPosix(path.relative(root, path.resolve(root, p))));
  const lines = [];
  let refused = 0;
  for (const rel of wanted) {
    const e = byPath.get(rel);
    if (!e || !inScopeShape(rel, copyPaths) || exceptionFor(rel)) { log(`NOT IN SCOPE ${rel} (at HEAD ${commit})`); refused += 1; continue; }
    const C = catFile(root, [e.oid])[0];
    if (!hasNonAscii(C)) { if (paths !== 'all') log(`ASCII ${rel}: nothing to propose`); continue; }
    if (!validUtf8(C)) { log(`REFUSED ${rel}: not valid UTF-8`); refused += 1; continue; }
    const r = rewriteSource(C.toString('utf8'), rel, { approve: () => null });
    if (r.refusals.length) {
      for (const x of r.refusals) log(`REFUSED ${rel}:${x.line}:${x.column}${x.char ? ` ${x.char}` : ''} ${x.why}`);
      refused += 1;
      continue;
    }
    if (!r.comments.length) { if (paths !== 'all') log(`NO COMMENT ${rel}: only literals change, which needs no approval`); continue; }
    log(`=== ${rel}`);
    for (const c of r.comments) {
      log(`@@ line ${c.line}`);
      for (const l of c.before.split(/\r?\n/)) log(`- ${l}`);
      for (const l of c.after.split(/\r?\n/)) log(`+ ${l}`);
    }
    lines.push(`${sha256(C)} ${sha256(Buffer.from(r.text, 'utf8'))} ${rel}`);
  }
  log('# manifest lines (review the rewrites above, then add these to the input commit):');
  for (const l of lines) log(l);
  return { refused, lines };
}

function main(argv) {
  const args = argv.slice(2);
  const rootAt = args.indexOf('--root');
  const root = rootAt >= 0 ? path.resolve(args[rootAt + 1]) : defaultRoot();
  const rest = rootAt >= 0 ? args.filter((a, k) => k !== rootAt && k !== rootAt + 1) : args;
  const log = (line) => process.stdout.write(`${line}\n`);
  const summary = (t) => `characters: ${t.comment} in comments, ${t.string} in strings, ${t.template} in templates\n`
    + `by character: ${Object.entries(t.chars).sort((p, q) => q[1] - p[1] || (p[0] < q[0] ? -1 : 1)).map(([c, n]) => `${c} ${n}`).join(', ')}`;
  try {
    if (rest[0] === '--fingerprint') {
      process.stdout.write(JSON.stringify(fingerprintTree(path.resolve(rest[1]))));
      return 0;
    }
    if (rest[0] === '--check') {
      const { problems, wouldChange, totals, commit } = check(root, log);
      log(`check of ${commit}: ${totals.scope} files in scope, ${totals.nonAscii} hold a non-ASCII character outside the exceptions; --write would change ${wouldChange}; ${problems} problems`);
      log(summary(totals));
      return problems ? 1 : 0;
    }
    if (rest[0] === '--write') {
      const { problems, written, totals } = write(root, log);
      log(`scanned ${totals.scope} files; planned ${totals.planned} rewrites; wrote ${written}; ${problems} problems`);
      log(summary(totals));
      return problems ? 1 : 0;
    }
    if (rest[0] === '--verify') {
      const rev = rest[1] && !rest[1].startsWith('--') ? rest[1] : 'HEAD';
      const { problems, compared, changed, loaded } = verify(root, rev, log, { load: !rest.includes('--no-load') });
      log(`verify against ${rev}: ${compared} files in scope compared byte for byte (${changed} rewritten), ${loaded} modules loaded in both trees, ${problems} problems`);
      return problems ? 1 : 0;
    }
    if (rest[0] === '--propose') {
      const targets = rest.slice(1);
      if (!targets.length) throw new Error('--propose needs paths, or --all');
      const { refused } = propose(root, targets.includes('--all') ? 'all' : targets, log);
      return refused ? 1 : 0;
    }
  } catch (error) {
    process.stderr.write(`cannot run: ${error.message}\n`);
    return 2;
  }
  process.stderr.write('usage: ascii-sources.js --check | --write | --verify <input commit> [--no-load] | --propose <path>... | --propose --all [--root <repository root>]\n');
  return 2;
}

if (require.main === module) process.exitCode = main(process.argv);

module.exports = {
  COMMENT_SPELLING,
  EXCEPTIONS,
  MANIFEST_PATH,
  SCOPE_ROOTS,
  SCREEN,
  rewriteSource,
  compareSources,
  parseManifest,
  approvalWhy,
  protectedComment,
  screenLine,
  stringEscape,
  spellText,
  toolingComment,
  scopeFiles,
  exceptionFor,
  pcfCopies,
  fingerprintExports,
  plan,
  check,
  write,
  verify,
  propose,
  main,
};
