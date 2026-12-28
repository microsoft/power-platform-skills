'use strict';
// The matrix of the strict page observer: the 92 ordered page scenarios, each run three times (the head twice, then the base) and judged
// (strict-page-runner.js judgeTriple). Every one must be the same, and the receipts folder must hold exactly the 92 receipts. It is 276 runs,
// so it is no test file: a run of the suite would have to skip it, and a skipped test reads like one that could not run. It is started on purpose:
//
//   STRICT_PAGE_MATRIX=<receipts folder> STRICT_PAGE_BASE=<commit> STRICT_PAGE_HEAD=<commit> node scripts/tests/helpers/strict-page-matrix-run.js
//
// Exit 0: all 92 the same and the folder proved from its bytes. Exit 1: a scenario rejected, or a receipt missing, extra or not what its verdict
// says (each named on stderr). Exit 2: not started - a variable is missing - or the run itself failed. strict-page-runner.js `matrix` runs any
// selection of the scenarios; this one takes no selection, so its exit 0 always means the whole matrix.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const NAMES = ['STRICT_PAGE_MATRIX', 'STRICT_PAGE_BASE', 'STRICT_PAGE_HEAD'];
const SCENARIO_COUNT = 92;

async function runMatrix({ out, base, head, roots }) {
  const runner = require('./strict-page-runner.js');
  const completeness = require('./strict-page-completeness.js');
  const rules = require('./strict-page-rules.js');
  const { extractTree } = require('./cli-differential.js');
  const shown = (r) => JSON.stringify(r, null, 1).slice(0, 4000);
  const cache = path.join(roots, 'trees');
  const baseTree = extractTree(base, cache).plugin;
  const headTree = extractTree(head, cache).plugin;
  const folder = path.resolve(out);
  fs.mkdirSync(folder, { recursive: true });
  const { chosen, results, stopped } = await runner.matrix({ baseTree, headTree, scratch: path.join(roots, 'matrix'), out: folder });
  const rejected = [...results.entries()].filter(([, v]) => !v.ok).map(([k, v]) => [k, v.rejection]);
  assert.equal(stopped, null, `stopped at ${stopped}: ${shown(rejected)}`);
  assert.equal(chosen.length, SCENARIO_COUNT);
  assert.equal(results.size, SCENARIO_COUNT);
  assert.deepEqual(rejected, []);
  // The receipts read back from their bytes: exactly the 92, each bound to its plan and its verdict given again by the full judge.
  const receipts = completeness.manifest(folder, chosen, {
    P: rules.plan(), plan: { headTree, baseTree, node: process.version }, scenarios: [...runner.SCENARIOS, ...runner.SUPPLEMENTAL], replay: runner.replayOf,
  });
  assert.deepEqual(receipts, [], shown(receipts));
  return { base, head, node: process.version, scenarios: results.size, same: results.size, receipts: chosen.length };
}

async function main(env = process.env) {
  const missing = NAMES.filter((name) => !env[name]);
  if (missing.length) {
    process.stderr.write(`the matrix was not started: set ${missing.join(', ')}\n`);
    return 2;
  }
  const roots = fs.mkdtempSync(path.join(os.tmpdir(), 'strict-matrix-'));
  try {
    const summary = await runMatrix({ out: env.STRICT_PAGE_MATRIX, base: env.STRICT_PAGE_BASE, head: env.STRICT_PAGE_HEAD, roots });
    process.stdout.write(`${JSON.stringify(summary)}\n`);
    return 0;
  } catch (e) {
    process.stderr.write(`${(e && e.stack) || e}\n`);
    return e && e.code === 'ERR_ASSERTION' ? 1 : 2;
  } finally {
    fs.rmSync(roots, { recursive: true, force: true, maxRetries: 5 });
  }
}

module.exports = { NAMES, main };

if (require.main === module) main().then((code) => { process.exitCode = code; });
