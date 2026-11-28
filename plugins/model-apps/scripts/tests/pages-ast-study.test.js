'use strict';
// Can the TypeScript parser answer the questions the hand-written TSX lexer (source-literals.js) answers for the page checks? A differential study, not a
// replacement: each consumer's lexer path (as it runs today, the parser consulted on a guess) against a parser-only prototype of the same question
// (engine/pages/ast/), over the committed pages, a deterministic sample of the generated corpora, and a malformed set made from the committed pages.
//
// Two parser variants are run. RAW asks TypeScript's parse alone. GUARDED also refuses to vouch for a page holding a node another reader reads differently
// (typescript-views.js readAnotherWay) — the guard the shipped parser path already keeps.
//
// Every disagreement must fall in a recorded class (CLASSES); one that falls in none fails the test, so a new kind cannot arrive silently. And the lexer's trust
// frontier must not loosen: under either variant, a page the parser ACCEPTS where the lexer path REFUSES fails the test — there is none.
//
// What that claim covers, and only that: zero such pages over the corpora listed here — the committed pages, the generated sample, the malformed set, and the
// default-export layout family (helpers/ast-study.js defaultExportLayoutCorpus: an explicit adversarial set of split, commented, decorated, escaped and unspaced
// exports, and every accepted export form with a newline, CRLF, tab, block comment or line comment inserted at each token boundary). It is a measurement over
// these inputs, not a proof for all inputs: the layout family exists because an export split over two lines was accepted by the parser and refused by the lexer
// while every corpus before it measured zero.
// Set PAGES_POC_REPORT to a file to have the counts written there as JSON.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const study = require('./helpers/ast-study.js');
const { committedPages } = require('./helpers/page-corpus.js');
const { readAnotherWay } = require('../lib/typescript-views.js');
const { loadVendoredTypeScript } = require('../lib/typescript-compiler.js');

const ASYNC_THEN_LINE_BREAK = /\bexport\s+default\s+async[ \t]*(?:\r|\n|\/\/)/;

// [class, why] for a disagreement, or null where it is in no recorded class.
function classify(row, source) {
  const { consumer, direction } = row;
  const L = row.lexer.reason;
  const P = row.parser.reason;
  // `export default async` and then a line break: no line break may stand between `async` and `function`, so TypeScript (and JavaScript) read
  // `export default async;` — an undeclared name, which throws at load — followed by a separate function declaration. The lexer reads an async function.
  if (direction === 'parser-refuses' && consumer === 'structure' && L === 'ok' && P === 'no-default-export' && ASYNC_THEN_LINE_BREAK.test(source)) {
    return ['parser right', '`export default async` then a line break exports the undeclared name `async`, not an async function; the lexer path reads an async function'];
  }
  if (direction === 'parser-refuses' && P === 'does-not-parse') {
    if (consumer === 'structure') return ['parser right', 'the page does not parse; the lexer path passes it, and the SDK compile refuses it (genpage-source-syntax)'];
    return ['parser cannot answer', 'the page does not parse, so the parser has no answer to this question and fails closed; the lexer path answers it'];
  }
  if (direction === 'parser-refuses' && P === 'distrusted') {
    return ['parser cannot answer', 'the page parses, but holds a node another reader reads differently (readAnotherWay); the guard vouches for nothing, and fails closed'];
  }
  if (direction === 'same-verdict' && (P === 'does-not-parse' || P === 'distrusted')) return ['both defensible', 'both refuse; the lexer names its own reason, the parser reports a parse error or distrust'];
  if (direction === 'same-verdict' && consumer === 'structure') return ['both defensible', 'both refuse, under different category names'];
  if (direction === 'parser-refuses' && consumer === 'structure' && /\breserved-word\b/.test(P)) {
    return ['parser right', 'a strict-mode reserved word used as a name (`class interface {}`): TypeScript parses it, its binder and Babel refuse it in a module, and the emitted code throws at load; the lexer path passes it'];
  }
  if (direction === 'parser-refuses' && consumer === 'structure' && /\bempty-type-list\b/.test(P)) {
    return ['both defensible', 'an empty type parameter or argument list `<>`: TypeScript parses it and its emit erases it, so the code runs; its checker and Babel refuse it, so the parser-only gate fails closed; the lexer path passes it'];
  }
  if (direction === 'same-verdict' && consumer === 'navigation' && /^frontier:/.test(L)) {
    return ['parser right', 'both refuse; the lexer stops at its trust frontier and counts the text after it as targets and strays, the parser reads each call exactly'];
  }
  if (direction === 'same-verdict' && consumer === 'navigation' && L === 'stray' && P === 'malformed') {
    return ['both defensible', 'both refuse a call whose argument object the parse cannot name every key of'];
  }
  return null;
}

test('the parser-only page checks against the lexer path, every disagreement counted and classified', { timeout: 30 * 60 * 1000 }, () => {
  const ts = loadVendoredTypeScript();
  const committed = committedPages().map((p) => ({ ...p, family: 'committed' }));
  const families = study.generatedCorpus();
  const generated = families.flatMap((f) => f.pages.map((p) => ({ ...p, family: f.name })));
  const malformed = study.malformedCorpus(committed);
  const layout = study.defaultExportLayoutCorpus(ts);
  assert.ok(layout.length >= 1000, `the default-export layout family has ${layout.length} pages`);
  const corpora = { committed, generated, malformed, layout };
  const report = { corpora: {}, sample: families.map((f) => ({ family: f.name, read: f.pages.length, of: f.of })), variants: {} };
  for (const [name, pages] of Object.entries(corpora)) report.corpora[name] = pages.length;
  const sourceOf = new Map(Object.values(corpora).flat().map((p) => [p.id, p.source]));
  const compileRefuses = { checked: 0, notRefused: [] };
  report.compileRefuses = compileRefuses;

  for (const [variant, options] of [['raw', {}], ['guarded', { distrust: readAnotherWay }]]) {
    const table = {};
    const loosenings = [];
    const unclassified = [];
    let disagreements = 0;
    for (const [corpus, pages] of Object.entries(corpora)) {
      for (const row of study.compare(ts, corpus, pages, options)) {
        disagreements += 1;
        if (row.direction === 'parser-accepts') loosenings.push(`${corpus} ${row.id} ${row.consumer} L=${row.lexer.reason} P=${row.parser.reason}`);
        const cls = classify(row, sourceOf.get(row.id));
        if (!cls) {
          unclassified.push(`${corpus} ${row.id} ${row.consumer} ${row.direction} L=${row.lexer.reason} P=${row.parser.reason}`);
          continue;
        }
        const key = `${corpus}|${row.consumer}|${row.direction}|${cls[0]}|L=${row.lexer.reason}|P=${row.parser.reason}`;
        table[key] = table[key] || { corpus, consumer: row.consumer, direction: row.direction, class: cls[0], why: cls[1], lexer: row.lexer.reason, parser: row.parser.reason,
          count: 0, example: row.id };
        table[key].count += 1;
        // "Parser right" on a page that does not parse rests on the SDK's compile refusing it too: its transpileModule reports the same syntax error.
        if (variant === 'raw' && cls[0] === 'parser right' && row.parser.reason === 'does-not-parse') {
          const out = ts.transpileModule(sourceOf.get(row.id), { reportDiagnostics: true, compilerOptions: { jsx: ts.JsxEmit.React } });
          compileRefuses.checked += 1;
          if (!out.diagnostics.some((d) => d.category === ts.DiagnosticCategory.Error)) compileRefuses.notRefused.push(row.id);
        }
      }
    }
    const byClass = {};
    for (const r of Object.values(table)) byClass[r.class] = (byClass[r.class] || 0) + r.count;
    report.variants[variant] = { disagreements, byClass, table: Object.values(table).sort((a, b) => b.count - a.count), loosenings };
    t_log(`${variant}: ${disagreements} disagreements ${JSON.stringify(byClass)}; parser accepts what the lexer refuses: ${loosenings.length}`);
    assert.deepStrictEqual(unclassified.slice(0, 20), [], `${variant}: disagreements in no recorded class (${unclassified.length})`);
    assert.deepStrictEqual(loosenings.slice(0, 20), [], `${variant}: the parser accepts a page the lexer path refuses (${loosenings.length})`);
  }
  // No disagreement at all on the committed pages, under either variant.
  for (const variant of ['raw', 'guarded']) assert.strictEqual(report.variants[variant].table.filter((r) => r.corpus === 'committed').length, 0);
  assert.deepStrictEqual(compileRefuses.notRefused, [], 'a page the parser refuses as unparseable that the compile would accept');
  if (process.env.PAGES_POC_REPORT) fs.writeFileSync(process.env.PAGES_POC_REPORT, JSON.stringify(report, null, 2));
});

function t_log(line) {
  process.stdout.write(`# ${line}\n`);
}
