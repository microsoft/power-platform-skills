'use strict';

// Parser-versus-lexer differential study: the lexer path each page check takes today against a parser-only prototype of the same question (engine/pages/ast/). Not a replacement —
// a measurement. Each consumer's answer is projected to a verdict (refuse/accept) and a detail string, so the two can be compared line for line.

const fs = require('fs');
const path = require('path');
const Module = require('module');

const PLUGIN = path.resolve(__dirname, '..', '..', '..');
const { pageStructure } = require('../../lib/page-structure.js');
const { griffelStyleProblems } = require('../../../engine/features/pages/griffel-styles.js');
const nav = require('../../lib/pageref-resolver.js');
const { findElisionMarker } = require('../../../engine/features/pages/source-literals.js');
const { structureAst } = require('../../../engine/pages/ast/structure.js');
const { navigationAst } = require('../../../engine/pages/ast/navigation.js');
const { griffelAst } = require('../../../engine/pages/ast/griffel.js');
const { iconsAst } = require('../../../engine/pages/ast/icons.js');
const { parsePage } = require('../../../engine/pages/ast/parse.js');

// The icon hook is a script that reads stdin at its tail; its functions are taken by compiling it without that tail (the file itself is not changed).
let iconHook = null;
function loadIconHook() {
  if (iconHook) return iconHook;
  const file = path.join(PLUGIN, 'hooks', 'validate-icon-imports.js');
  const text = fs.readFileSync(file, 'utf8');
  const cut = text.indexOf('readUtf8Stream(process.stdin)');
  const m = new Module(file, module);
  m.filename = file;
  m.paths = Module._nodeModulePaths(path.dirname(file));
  m._compile(`${text.slice(0, cut)}\nmodule.exports = { extractIconImports, extractUnsupportedIconImports, loadVerifiedIcons };\n`, file);
  iconHook = m.exports;
  iconHook.verified = iconHook.loadVerifiedIcons();
  return iconHook;
}

const STRUCTURE_CATEGORY = [
  [/^file is empty/, 'empty'],
  [/^no complete default export/, 'no-default-export'],
  [/^unbalanced brackets/, 'truncated'],
  [/^stops mid-statement/, 'truncated'],
  [/markdown code fence/, 'fence'],
  [/the page is incomplete$/, 'elision'],
];

function structureLexer(code) {
  const r = pageStructure(code);
  if (r.code) return { refuse: true, detail: 'too-deep', reason: 'too-deep' };
  const cats = [...new Set(r.problems.map((p) => (STRUCTURE_CATEGORY.find(([re]) => re.test(p)) || [null, `other:${p}`])[1]))].sort();
  return { refuse: cats.length > 0, detail: cats.join(','), reason: cats.join(',') || 'ok' };
}
function structureParser(ts, code, options) {
  const r = structureAst(ts, code, { ...options, findElisionMarker });
  // The lexer's truncation verdicts (unbalanced, mid-statement, and the "ends inside its export" half of no-default-export) are all a parse error to the parser.
  const cats = [...new Set(r.categories.map((c) => (c === 'does-not-parse' ? 'truncated' : c)))].sort();
  return { refuse: cats.length > 0, detail: cats.join(','), reason: r.parses ? (cats.join(',') || 'ok') : whyNot(ts, code, options), parses: r.parses };
}

function navProject(targets, strays) {
  const t = targets.map((x) => `${x.kind}:${x.key ?? x.pageId ?? x.raw}`).sort();
  const s = strays.map((x) => x.key).sort();
  return `targets[${t.join('|')}] strays[${s.join('|')}]`;
}
function navLexer(code) {
  const frontier = nav.navigationFrontier(code);
  const targets = nav.extractNavTargets(code);
  const strays = nav.strayPageRefs(code);
  const malformed = targets.some((x) => x.kind === 'pageref-malformed');
  const reason = frontier ? `frontier:${frontier.kind || 'guess'}` : strays.length ? 'stray' : malformed ? 'malformed' : 'ok';
  return { refuse: Boolean(frontier) || strays.length > 0 || malformed, detail: navProject(targets, strays), reason };
}
function navParser(ts, code, options) {
  const r = navigationAst(ts, code, options);
  if (!r.parses) return { refuse: true, detail: 'cannot-answer', reason: whyNot(ts, code, options), parses: false };
  const malformed = r.targets.some((x) => x.kind === 'pageref-malformed');
  return { refuse: r.strays.length > 0 || malformed, detail: navProject(r.targets, r.strays), reason: r.strays.length ? 'stray' : malformed ? 'malformed' : 'ok', parses: true };
}

function griffelProject(problems) {
  return problems.map((p) => (p.code === 'unsupported-shorthand' ? `${p.code}:${p.property}` : p.code)).sort().join('|');
}
function griffelLexer(code) {
  const r = griffelStyleProblems(code);
  const detail = griffelProject(r.problems);
  const reason = r.problems.some((p) => p.code === 'unverifiable-style-call') ? 'unverifiable' : r.problems.length ? [...new Set(r.problems.map((p) => p.code))].sort().join(',') : 'ok';
  return { refuse: r.problems.length > 0, detail, reason };
}
function griffelParser(ts, code, options) {
  const r = griffelAst(ts, code, options);
  if (!r.parses) return { refuse: true, detail: 'cannot-answer', reason: whyNot(ts, code, options), parses: false };
  return { refuse: r.problems.length > 0, detail: griffelProject(r.problems), reason: r.problems.length ? [...new Set(r.problems.map((p) => p.code))].sort().join(',') : 'ok', parses: true };
}

function iconVerdict(names, unsupported) {
  const { verified } = loadIconHook();
  const invalid = [...new Set(names.filter((n) => !verified || !verified.has(n)))];
  return {
    refuse: unsupported.length > 0 || invalid.length > 0,
    detail: `names[${[...names].sort().join('|')}] unsupported[${[...unsupported].sort().join('|')}]`,
    reason: unsupported.length ? 'unsupported-form' : invalid.length ? 'unverified-icon' : 'ok',
  };
}
function iconsLexer(code) {
  const hook = loadIconHook();
  return iconVerdict(hook.extractIconImports(code), hook.extractUnsupportedIconImports(code));
}
function iconsParser(ts, code, options) {
  const r = iconsAst(ts, code, options);
  if (!r.parses) return { refuse: true, detail: 'cannot-answer', reason: whyNot(ts, code, options), parses: false };
  return { ...iconVerdict(r.names, r.unsupported), parses: true };
}

// Why the parser has no answer: the page does not parse, or it parses and the guard refuses to vouch for it (parse.js `distrust`).
function whyNot(ts, code, options) {
  const { diagnostics } = parsePage(ts, String(code), options);
  return diagnostics.length === 1 && diagnostics[0] === 'distrusted' ? 'distrusted' : 'does-not-parse';
}

const CONSUMERS = {
  structure: { lexer: structureLexer, parser: structureParser },
  navigation: { lexer: navLexer, parser: navParser },
  griffel: { lexer: griffelLexer, parser: griffelParser },
  icons: { lexer: iconsLexer, parser: iconsParser },
};

// --- corpora ---------------------------------------------------------------------------------------------------------------------------------------------------

// Every `stride`-th item, so a sample is the same on every run and spread over the whole generated family.
function sample(iterable, cap) {
  const all = [...iterable];
  if (all.length <= cap) return { items: all, of: all.length };
  const stride = all.length / cap;
  const items = [];
  for (let k = 0; k < cap; k += 1) items.push(all[Math.floor(k * stride)]);
  return { items, of: all.length };
}

function generatedCorpus(cap = 300) {
  const vp = require('./valid-pages.js');
  const th = require('./type-head-pages.js');
  const hc = require('./hidden-closing-pages.js');
  const ls = require('./live-shaped-pages.js');
  const mp = require('./misread-page.js');
  const families = [];
  const add = (name, iterable, limit = cap) => {
    const { items, of } = sample(iterable, limit);
    families.push({ name, of, pages: items.map((x, k) => ({ id: `${name}#${k}`, source: typeof x === 'string' ? x : x.code })).filter((p) => typeof p.source === 'string') });
  };
  add('valid-pages', vp.validPages(), 1000);
  add('held-open-lines', vp.heldOpenLinePages());
  for (const k of ['newlinePages', 'keywordLinePages', 'decoratedPages', 'decoratorEndPages', 'decimalPointPages', 'keywordNamedPages', 'unreadableListPages',
    'escapedHeadPages', 'containerPages']) add(`type-head/${k}`, th[k]());
  add('type-head/typeHeadPages', th.typeHeadPages(20260101, cap));
  add('hidden-closing/numberedMemberPages', hc.numberedMemberPages());
  for (const k of ['nestedTextPages', 'literalTagPages', 'nestedSoupPages', 'nestedCodePages', 'nestedPairPages', 'taggedStringPages', 'importTypePages', 'accessorNamePages']) {
    add(`hidden-closing/${k}`, hc[k](20260101, 100));
  }
  for (const k of ['RESOLVED_PAGES', 'REFUSED_PAGES', 'HIDDEN_CLOSING_TAG_PAGES', 'TYPE_HEAD_PAGES', 'TYPE_HEAD_HIDDEN_PAGES']) add(`live-shaped/${k}`, ls[k]);
  add('misread/MISREAD_PAGES', Object.values(mp.MISREAD_PAGES));
  for (const k of ['ELEMENT_AFTER_OPERATOR_PAGES', 'ELEMENT_LOOKALIKE_PAGES', 'FUNCTION_TYPE_PAGES']) add(`misread/${k}`, mp[k]);
  return families;
}

// Pages cut or broken on purpose. A gate must refuse every one of them that does not still parse to a whole page.
function malformedCorpus(pages, cuts = 20) {
  const out = [];
  for (const { id, source } of pages) {
    for (let k = 1; k <= cuts; k += 1) out.push({ id: `${id}@cut${k}`, family: 'cut', source: source.slice(0, Math.floor((source.length * k) / (cuts + 1))) });
    const lastBrace = source.lastIndexOf('}');
    out.push({ id: `${id}@drop-last-brace`, family: 'unbalanced', source: source.slice(0, lastBrace) + source.slice(lastBrace + 1) });
    out.push({ id: `${id}@extra-open-brace`, family: 'unbalanced', source: `${source}\n{\n` });
    const at = source.indexOf('export default');
    const before = at < 0 ? source.length : at;
    out.push({ id: `${id}@open-string`, family: 'unterminated', source: `${source.slice(0, before)}const __open = "never closed;\n${source.slice(before)}` });
    out.push({ id: `${id}@open-template`, family: 'unterminated', source: `${source.slice(0, before)}const __open = \`never closed \${1};\n${source.slice(before)}` });
    const lastClose = source.lastIndexOf('</');
    if (lastClose >= 0) {
      const end = source.indexOf('>', lastClose);
      out.push({ id: `${id}@open-jsx`, family: 'unterminated', source: source.slice(0, lastClose) + source.slice(end + 1) });
    }
  }
  return out;
}

// Default exports written in an unusual layout: valid TypeScript, but with a line break or a comment where a page puts one space. The lexer's export recognizer
// (source-literals.js, DEFAULT_EXPORT and NAMED_DEFAULT_EXPORT) reads the export by its layout, the parser by its grammar, so this is where the two can disagree in
// the direction that matters: the parser accepting an export the lexer refuses. An explicit adversarial family first, then a generated one.
const LAYOUT_IMPORTS = "import * as React from 'react';\nimport { memo, forwardRef } from 'react';\nimport { observer } from 'mobx-react-lite';\n";
const SPLIT_EXPORT_PAGES = {
  'export, newline, default function': 'export\ndefault function Page() { return null; }',
  'export, CRLF, default function': 'export\r\ndefault function Page() { return null; }',
  'export, block comment, default function': 'export /* x */ default function Page() { return null; }',
  'export, multi-line block comment, default function': 'export /* x\n */ default function Page() { return null; }',
  'export, line comment, default function': 'export // x\ndefault function Page() { return null; }',
  'export default, newline, function': 'export default\nfunction Page() { return null; }',
  'export default, block comment, function': 'export default /* x */ function Page() { return null; }',
  'export default, line comment, function': 'export default // x\nfunction Page() { return null; }',
  'export, newline, default class': 'export\ndefault class Page extends React.Component { render() { return null; } }',
  'export, block comment, default class': 'export /* x */ default class Page extends React.Component { render() { return null; } }',
  'export, line comment, default class': 'export // x\ndefault class Page extends React.Component { render() { return null; } }',
  'export default, newline, class': 'export default\nclass Page extends React.Component { render() { return null; } }',
  'export, newline, default async function': 'export\ndefault async function Page() { return null; }',
  'export, block comment, default async function': 'export /* x */ default async function Page() { return null; }',
  'export default, newline, async function': 'export default\nasync function Page() { return null; }',
  'export default async, newline, function': 'export default async\nfunction Page() { return null; }',
  'export default, newline, name': 'const Page = () => null;\nexport default\nPage;',
  'export, newline, default name': 'const Page = () => null;\nexport\ndefault Page;',
  'export default, no space, parenthesized arrow': 'export default(() => null);',
  'export, newline, { name as default }': 'const Page = () => null;\nexport\n{ Page as default };',
  'export { name as default } across lines': 'const Page = () => null;\nexport {\n  Page as default,\n};',
  'export { name, newline, as, newline, default }': 'const Page = () => null;\nexport { Page\nas\ndefault };',
  'export, line comment, { name as default }': 'const Page = () => null;\nexport // x\n{ Page as default };',
  'decorator before export default class': 'declare const dec: any;\n@dec export default class Page extends React.Component {}',
  'decorator after export default': 'declare const dec: any;\nexport default @dec class Page extends React.Component {}',
  'decorator on the line before export default class': 'declare const dec: any;\n@dec\nexport default class Page extends React.Component {}',
  'export default, escaped name': 'const Page = () => null;\nexport default \\u0050age;',
  'export { name as "default" }': 'const Page = () => null;\nexport { Page as "default" };',
  'export { name as escaped default }': 'const Page = () => null;\nexport { Page as d\\u0065fault };',
  'export default, no space, generic arrow': 'export default<T,>(props: { x: T }) => null;',
};
const LAYOUT_FORMS = {
  function: 'export default function Page() { return null; }',
  'anonymous function': 'export default function () { return null; }',
  'async function': 'export default async function Page() { return null; }',
  class: 'export default class Page extends React.Component { render() { return null; } }',
  'name of a const arrow': 'const Page = () => null;\nexport default Page;',
  arrow: 'export default () => null;',
  'async arrow': 'export default async () => null;',
  'generic arrow': 'export default <T,>(props: { x: T }) => null;',
  'parenthesized function': 'export default (function Page() { return null; });',
  memo: 'const Page = () => null;\nexport default memo(Page);',
  'React.memo': 'const Page = () => null;\nexport default React.memo(Page);',
  forwardRef: 'export default forwardRef((props, ref) => null);',
  observer: 'const Page = () => null;\nexport default observer(Page);',
  'export { name as default }': 'const Page = () => null;\nexport { Page as default };',
};
const LAYOUT_SEPARATORS = { newline: '\n', crlf: '\r\n', tab: '\t', 'block comment': '/* c */', 'line comment': '// c\n' };

// Each separator inserted at each token boundary of each accepted form (before its first token, between two tokens, after its last), one insertion per page.
function defaultExportLayoutCorpus(ts) {
  const pages = Object.entries(SPLIT_EXPORT_PAGES).map(([label, body]) => ({ id: `split-export/${label}`, family: 'split-export', source: LAYOUT_IMPORTS + body }));
  for (const [form, body] of Object.entries(LAYOUT_FORMS)) {
    const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.JSX, body);
    const boundaries = [0];
    while (scanner.scan() !== ts.SyntaxKind.EndOfFileToken) boundaries.push(scanner.getTokenEnd());
    for (const at of boundaries) {
      for (const [sepName, sep] of Object.entries(LAYOUT_SEPARATORS)) {
        pages.push({ id: `export-layout/${form}@${at}+${sepName}`, family: 'export-layout', source: LAYOUT_IMPORTS + body.slice(0, at) + sep + body.slice(at) });
      }
    }
  }
  return pages;
}

// --- comparison ------------------------------------------------------------------------------------------------------------------------------------------------

// The lexer path's answers do not depend on the parser variant, so each is computed once per page and consumer.
const lexerAnswers = new Map();
function lexerAnswer(consumer, lexer, source) {
  const key = `${consumer}\u0000${source}`;
  if (!lexerAnswers.has(key)) lexerAnswers.set(key, lexer(source));
  return lexerAnswers.get(key);
}

// `options.distrust`: typescript-views.js readAnotherWay for the guarded variant, absent for the raw parse.
function compare(ts, corpusName, pages, options = {}) {
  const rows = [];
  for (const page of pages) {
    // One memo per page: the four consumers share one parse of it, as a build that checks a page once would.
    const perPage = { ...options, memo: new Map() };
    for (const [consumer, { lexer, parser }] of Object.entries(CONSUMERS)) {
      const l = lexerAnswer(consumer, lexer, page.source);
      const p = parser(ts, page.source, perPage);
      if (l.refuse === p.refuse && l.detail === p.detail) continue;
      rows.push({ corpus: corpusName, family: page.family, id: page.id, consumer, lexer: l, parser: p,
        direction: l.refuse === p.refuse ? 'same-verdict' : p.refuse ? 'parser-refuses' : 'parser-accepts' });
    }
  }
  return rows;
}

module.exports = { CONSUMERS, generatedCorpus, malformedCorpus, defaultExportLayoutCorpus, compare, sample, parsePage, loadIconHook };
