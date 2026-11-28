'use strict';

// Parser-versus-lexer latency: the lexer path against the parser-only path (engine/pages/ast/), for the two ways the page checks run.
//   HOOK:  one page, a fresh process — what a PostToolUse hook pays on every write. Each path is timed in its own child process, from the first require to the
//          answer, cold (nothing loaded) and then once more warm in that same process.
//   BUILD: many pages, one process — what a deploy or a test run pays. Every consumer over every page, after one page has warmed each path.
// Usage: node scripts/tests/helpers/ast-latency.js [runs]   (prints JSON)

const { spawnSync } = require('child_process');
const path = require('path');

const PLUGIN = path.resolve(__dirname, '..', '..', '..');

// Run in the child: `which` is 'lexer' or 'parser'; the page is the committed page at `index`.
function child(which, index) {
  const t0 = process.hrtime.bigint();
  const { committedPages } = require('./page-corpus.js');
  const page = committedPages()[index].source;
  const tPage = process.hrtime.bigint();
  const ms = (a, b) => Number(b - a) / 1e6;
  let answer;
  let tLoaded;
  if (which === 'lexer') {
    const { pageStructure } = require('../../lib/page-structure.js');
    const { griffelStyleProblems } = require('../../../engine/features/pages/griffel-styles.js');
    const nav = require('../../lib/pageref-resolver.js');
    const { loadIconHook } = require('./ast-study.js');
    const hook = loadIconHook();
    tLoaded = process.hrtime.bigint();
    answer = () => [pageStructure(page).problems.length, griffelStyleProblems(page).problems.length, nav.extractNavTargets(page).length, nav.strayPageRefs(page).length,
      hook.extractIconImports(page).length, hook.extractUnsupportedIconImports(page).length];
  } else {
    const ts = require('../../lib/typescript-compiler.js').loadVendoredTypeScript();
    const { findElisionMarker } = require('../../../engine/features/pages/source-literals.js');
    const { structureAst } = require('../../../engine/pages/ast/structure.js');
    const { navigationAst } = require('../../../engine/pages/ast/navigation.js');
    const { griffelAst } = require('../../../engine/pages/ast/griffel.js');
    const { iconsAst } = require('../../../engine/pages/ast/icons.js');
    tLoaded = process.hrtime.bigint();
    // A fresh string each warm run, so the parse cache does not answer it.
    answer = (src = page) => [structureAst(ts, src, { findElisionMarker }).categories.length, griffelAst(ts, src).problems.length, navigationAst(ts, src).targets.length,
      iconsAst(ts, src).names.length];
  }
  const tA = process.hrtime.bigint();
  answer();
  const tCold = process.hrtime.bigint();
  if (which === 'parser') answer(`${page}\n`);
  else answer();
  const tWarm = process.hrtime.bigint();
  return { readCorpus: ms(t0, tPage), load: ms(tPage, tLoaded), firstAnswer: ms(tA, tCold), warmAnswer: ms(tCold, tWarm), total: ms(tPage, tCold),
    heapMB: process.memoryUsage().heapUsed / 1048576 };
}

function hook(runs, index) {
  const out = { lexer: [], parser: [] };
  for (let k = 0; k < runs; k += 1) {
    for (const which of ['lexer', 'parser']) {
      const t0 = Date.now();
      const r = spawnSync(process.execPath, [__filename, '--child', which, String(index)], { cwd: PLUGIN, encoding: 'utf8',
        env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' } });
      if (r.status !== 0) throw new Error(r.stderr);
      out[which].push({ ...JSON.parse(r.stdout), process: Date.now() - t0 });
    }
  }
  return out;
}

function build() {
  const { committedPages } = require('./page-corpus.js');
  const study = require('./ast-study.js');
  const ts = require('../../lib/typescript-compiler.js').loadVendoredTypeScript();
  const pages = committedPages().map((p) => p.source);
  const generated = study.generatedCorpus(60).flatMap((f) => f.pages.map((p) => p.source));
  const result = {};
  for (const [name, set] of [['committed', pages], ['generated', generated]]) {
    for (const which of ['lexer', 'parser']) {
      const run = (src) => {
        for (const c of Object.values(study.CONSUMERS)) (which === 'lexer' ? c.lexer(src) : c.parser(ts, src, {}));
      };
      run(`${set[0]}\n//warm`);
      const t0 = process.hrtime.bigint();
      // A suffix that changes no answer, so neither path's per-text cache (lexer views, parse cache) answers from an earlier run.
      for (const src of set) run(`${src}\n//${which}`);
      const total = Number(process.hrtime.bigint() - t0) / 1e6;
      result[`${name}/${which}`] = { pages: set.length, totalMs: Math.round(total), perPageMs: +(total / set.length).toFixed(2) };
    }
  }
  return result;
}

if (process.argv[2] === '--child') {
  process.stdout.write(JSON.stringify(child(process.argv[3], Number(process.argv[4]))));
} else if (require.main === module) {
  const runs = Number(process.argv[2] || 5);
  const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
  const summary = {};
  for (const index of [0]) {
    const h = hook(runs, index);
    for (const which of ['lexer', 'parser']) {
      const keys = Object.keys(h[which][0]);
      summary[`hook/${which}`] = Object.fromEntries(keys.map((k) => [k, +median(h[which].map((r) => r[k])).toFixed(2)]));
    }
  }
  Object.assign(summary, build());
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
}

module.exports = { child, hook, build };
