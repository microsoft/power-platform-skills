'use strict'; // @test area=genpage layer=unit kind=behaviour
// A page's text is lexed once for all the checks that read it one after another (engine/features/pages/typescript-views.js guessedPageViews
// keeps the lexer's reading of the last text), once for the Griffel check (griffel-styles.js), and an ASCII character of it is judged as
// part of a name without a regular expression (pageref-resolver.js readIdentifier). A page used to be lexed four times by the navigation
// checks of a build's scan and twice by the Griffel check. Counted here at the lexer's two entry points, which are wrapped before the
// modules that take them are loaded, so this file loads those modules itself, in this order; no time is measured.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');

const literals = require('../../../../../../plugins/model-apps/engine/features/pages/source-literals.js');
const { blankLiterals, blankNonCodePreservingTemplateExpressions } = literals;
let lexes = 0;
literals.blankLiterals = (...args) => { lexes += 1; return blankLiterals(...args); };
literals.blankNonCodePreservingTemplateExpressions = (...args) => { lexes += 1; return blankNonCodePreservingTemplateExpressions(...args); };
const lexesOf = (work) => { const before = lexes; work(); return lexes - before; };

const { createPageViews } = require('../../../../../../plugins/model-apps/engine/features/pages/typescript-views.js');
const resolver = require('../../../../../../plugins/model-apps/engine/features/pages/pageref-resolver.js');
const { griffelStyleProblems } = require('../../../../../../plugins/model-apps/engine/features/pages/griffel-styles.js');
const { setupPageCreation, refuseParserlessReader } = require('../../../../../../plugins/model-apps/engine/build/writer/pages-create.js');
const { loadVendoredTypeScript } = require('../../../../../../plugins/model-apps/scripts/host/typescript-compiler.js');
const { PAGES } = require('../helpers/page-views-contract.js');
const live = require('../helpers/live-shaped-pages.js');
const misread = require('../helpers/misread-page.js');

const samples = path.join(PLUGIN_ROOT, 'samples');
const CORPUS = [
  ...Object.values(PAGES),
  ...fs.readdirSync(samples).filter((name) => name.endsWith('.tsx')).map((name) => fs.readFileSync(path.join(samples, name), 'utf8')),
  ...[...live.RESOLVED_PAGES, ...live.REFUSED_PAGES, ...Object.values(misread.MISREAD_PAGES), ...misread.ELEMENT_AFTER_OPERATOR_PAGES, ...misread.FUNCTION_TYPE_PAGES].map((entry) => entry.code),
];

// The two-page app of the build cases: one page that navigates to the other, and one that navigates nowhere.
const SOURCES = {
  'overview.tsx': 'export default function Overview() { Xrm.Navigation.navigateTo({ pageType: "generative", pageId: "PAGEREF_detail", data: {} }); return null; }\n',
  'detail.tsx': 'export default function Detail() { return null; }\n',
};
const pagesRunOf = (pageViews) => ({
  spec: {
    schemaVersion: 2,
    pages: [
      { key: 'overview', name: 'Overview', source: { kind: 'tsx', codeFile: 'overview.tsx' }, navigatesTo: [{ targetKey: 'detail' }] },
      { key: 'detail', name: 'Detail', source: { kind: 'tsx', codeFile: 'detail.tsx' } },
    ],
  },
  opts: { appDir: 'app', warn: () => {} },
  provision: {},
  phases: ['pages'],
  runner: { skip: () => {} },
  appUnique: 'contoso_app',
  resumeIds: new Map(),
  resumeSent: new Map(),
  keyToId: new Map(),
  callInputs: {
    pageCheck: 'streaming',
    ports: {
      pageViews,
      stores: { pageOwnership: {} },
      files: { appSource: (appDir, codeFile) => codeFile, readBytes: (file) => Buffer.from(SOURCES[file]) },
      hash: { sha256Hex: (data) => createHash('sha256').update(data).digest('hex') },
    },
  },
});

test('the navigation checks of one page lex it once, whether or not the lexer guessed in it', () => {
  for (const [name, src] of Object.entries({ PLAIN: PAGES.PLAIN, GUESSED: PAGES.GUESSED })) {
    const loads = [];
    const readers = { pageViews: createPageViews({ defaultLoader: () => { loads.push(name); return loadVendoredTypeScript(); } }) };
    assert.equal(lexesOf(() => {
      assert.deepEqual(resolver.navMalformedRefs(src, readers), []);
      assert.deepEqual(resolver.navReferencedKeys(src, readers), ['detail']);
      assert.equal(resolver.extractNavTargets(src, readers).length, 1);
      assert.deepEqual(resolver.strayPageRefs(src, readers), []);
    }), 1, name);
    assert.deepEqual(loads, name === 'GUESSED' ? ['GUESSED'] : [], `${name}: the parser is loaded where the page needs it, and once`);
  }
});

test('the Griffel check lexes a page once', () => {
  const styled = "import { makeStyles } from '@fluentui/react-components';\nconst useStyles = makeStyles({ root: { borderColor: 'red' } });\n";
  assert.equal(lexesOf(() => assert.deepEqual(griffelStyleProblems(styled).problems.map((p) => p.property), ['borderColor'])), 1);
});

test('the pages phase: its parser check lexes a page once and a resolved copy once, and its scan lexes each page once for navigation and once for styles', () => {
  const run = pagesRunOf(createPageViews({ defaultLoader: loadVendoredTypeScript }));
  // Overview, Overview with its target's id in place, Detail: the check used to lex Overview twice (4).
  assert.equal(lexesOf(() => refuseParserlessReader(run)), 3);
  // Two pages, twice each: the scan used to lex each page six times (12).
  assert.equal(lexesOf(() => setupPageCreation(run)), 4);
  assert.deepEqual([...run.sourceByKey], [['overview', SOURCES['overview.tsx']], ['detail', SOURCES['detail.tsx']]]);
});

// What a build lets go of a page's text must not be held here instead: the reader keeps one text, so an earlier page is lexed again if it is asked about again.
test('the reader keeps the reading of one text and no more', () => {
  const { guessedPageViews } = createPageViews();
  const other = PAGES.PLAIN.replace('a/b', 'c/d');
  assert.equal(lexesOf(() => { for (const src of [PAGES.PLAIN, PAGES.PLAIN, other, other, PAGES.PLAIN]) guessedPageViews(src); }), 3);
});

test('a kept reading is the answer a fresh reader gives, on every page of the corpus, and is not changed by a caller that writes on it', () => {
  const kept = createPageViews({ defaultLoader: loadVendoredTypeScript });
  assert.ok(CORPUS.length > 50, `${CORPUS.length} pages`);
  assert.ok(CORPUS.every((src) => typeof src === 'string' && src.length > 0));
  let guessed = 0;
  for (const src of CORPUS) {
    const fresh = createPageViews({ defaultLoader: loadVendoredTypeScript }).guessedPageViews(src);
    assert.equal(fresh.keep, blankNonCodePreservingTemplateExpressions(src));
    const first = kept.guessedPageViews(src);
    assert.deepEqual(first, fresh);
    if (first.frontier) { guessed += 1; first.frontier.at = -1; }
    assert.deepEqual(kept.guessedPageViews(src), fresh);
  }
  assert.ok(guessed > 10, `${guessed} pages hold a guess`);
});

test('the parser is asked about a guess on every call, as before: the switch each time, and a reader with no parser refuses each time', () => {
  let asked = 0;
  const switched = createPageViews({ parserCheck: () => { asked += 1; return false; } });
  for (let i = 0; i < 3; i += 1) assert.equal(switched.guessedPageViews(PAGES.GUESSED).views, null);
  assert.equal(asked, 3);
  const none = createPageViews();
  for (let i = 0; i < 2; i += 1) assert.throws(() => none.guessedPageViews(PAGES.GUESSED), { code: 'PAGE_PARSER_UNAVAILABLE' });
  // The same text, a compiler handed in after a refusal: the kept reading does not stand in for the parse.
  assert.ok(none.guessedPageViews(PAGES.GUESSED, { ts: loadVendoredTypeScript() }).views);
});

test('the literal view and the guesses of one pass are those of the two passes it replaces, on every page of the corpus', () => {
  for (const src of CORPUS) {
    const together = [];
    const apart = [];
    const mask = blankLiterals(src, { onAmbiguity: (at, kind) => together.push([at, kind]) });
    blankNonCodePreservingTemplateExpressions(src, { onAmbiguity: (at, kind) => apart.push([at, kind]) });
    assert.equal(mask, blankLiterals(src));
    assert.deepEqual(together, apart);
  }
});

// Page readers that answer the text itself for the lexer's view: the cases below hold no literal the lexer would blank that matters to them.
const AS_WRITTEN = { pageViews: { guessedPageViews: (src) => ({ keep: src, frontier: null, views: null, tooDeep: false }) } };
const targetKinds = (code) => resolver.extractNavTargets(code, AS_WRITTEN).map((target) => target.kind);
const CALL = 'navigateTo({ pageType: "generative", pageId: "PAGEREF_detail" })';

test('an ASCII page is read for its navigation calls without a regular expression for any name character', () => {
  const { test: realTest } = RegExp.prototype;
  let asked = 0;
  RegExp.prototype.test = function counted(...args) {
    if (this.source.includes('ID_Start') || this.source.includes('ID_Continue')) asked += 1;
    return realTest.apply(this, args);
  };
  let kinds;
  try { kinds = targetKinds(`/* ${'x'.repeat(200)} */ const first1 = $a_b; ${CALL};`); } finally { RegExp.prototype.test = realTest; }
  assert.deepEqual(kinds, ['pageref']);
  assert.equal(asked, 0);
});

// Read before `navigateTo`, a character that starts a name makes it another name, and the call is no navigation (so does `#`, a private name).
// Read after `pageId`, a character that continues a name makes the method another member, and the page id stands; any other leaves a member
// named `pageId`, which replaces it.
test('every BMP character starts and continues a name exactly where JavaScript says it does', () => {
  const START = /^[\p{ID_Start}$_#]$/u;
  const PART = /^[\p{ID_Continue}$\u200c\u200d]$/u;
  const wrong = [];
  for (let unit = 0; unit <= 0xffff; unit += 1) {
    const ch = String.fromCharCode(unit);
    if ((targetKinds(`${ch}${CALL}`).length === 0) !== START.test(ch)) wrong.push(`start ${unit.toString(16)}`);
    if ((targetKinds(CALL.replace(' })', `, pageId${ch}() {} })`))[0] === 'pageref') !== PART.test(ch)) wrong.push(`part ${unit.toString(16)}`);
  }
  assert.deepEqual(wrong, []);
});

test('a name written with an escape, or with a character beyond the BMP, is read whole', () => {
  // [the text, whether a call of `navigateTo` is read in it]; an escape that names no letter is passed over, and `u0020navigateTo` is read after it.
  for (const [text, navigates] of [
    [`\\u0061${CALL}`, false], [`\\u{1d400}${CALL}`, false], [`\u{1d400}${CALL}`, false], [`\u{1f600}${CALL}`, true], [`a\\u0062${CALL}`, false], [`\\u0020${CALL}`, false],
    [CALL.replace('navigate', 'n\\u0061vig\\u{61}te'), true], [CALL.replace('navigate', 'navigat\u00e9'), false], ['navigateTo', false], ['', false],
  ]) assert.equal(targetKinds(text).length === 1, navigates, JSON.stringify(text));
});
