'use strict'; // @test area=support layer=entry kind=guard
// The strict page observer is transparent, and the 92 ordered page scenarios under it.
//
//   * Transparency: one scenario of one tree run four times with one seed - with the observer in full, without its inspector probe, with
//     the observer installed and writing nothing, and with no observer at all. Everything the run itself did (its harness files but the
//     observer's own, its streams, its snapshot and its exit) must be the same in all four; the observer is then not a cause of anything a
//     comparison under it finds. The pilots cover both upload entries, a clean placed upload and its two cuts (interrupted at the first
//     write, killed after the first batch), on the checked-in plugin.
//   * The matrix: only when STRICT_PAGE_MATRIX names a receipts folder, and STRICT_PAGE_BASE / STRICT_PAGE_HEAD the two commits. Each of the
//     92 scenarios is run three times (the head twice, then the base) and judged (helpers/strict-page-runner.js judgeTriple); every one
//     must be the same, and the folder must hold exactly the 92 receipts. It is long (276 runs), so it is left to a deliberate run:
//       STRICT_PAGE_MATRIX=<folder> STRICT_PAGE_BASE=<commit> STRICT_PAGE_HEAD=<commit> node --test strict-page-matrix.test.js
//     helpers/strict-page-runner.js `matrix` is the same run from the command line.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const runner = require('./helpers/strict-page-runner.js');
const completeness = require('./helpers/strict-page-completeness.js');
const rules = require('./helpers/strict-page-rules.js');
const { extractTree } = require('./helpers/cli-differential.js');

const roots = fs.mkdtempSync(path.join(os.tmpdir(), 'strict-matrix-'));
process.on('exit', () => fs.rmSync(roots, { recursive: true, force: true, maxRetries: 5 }));
// The checked-in plugin read out of git: a checkout's own folder is a development install, which keeps no telemetry and so starts no child.
const HEAD_TREE = extractTree('HEAD', path.join(roots, 'trees')).plugin;
const scenario = (key) => {
  const sc = runner.SCENARIOS.find((s) => s.key === key);
  assert.ok(sc, `no scenario ${key}`);
  return sc;
};
const shown = (r) => JSON.stringify(r, null, 1).slice(0, 4000);

describe('the observer changes nothing the run does', { concurrency: 2 }, () => {
  const PILOTS = ['upload/create-placed', 'upload/sigint-placed', 'upload/placed-killed-after-batch'].flatMap((k) => [`script:${k}`, `dispatch:${k}`]);
  for (const key of PILOTS) {
    it(`${key}: in full, without the probe, silent and absent, the same run`, async () => {
      const out = path.join(roots, 'parity', runner.slug(key));
      const r = await runner.parity(scenario(key), { tree: HEAD_TREE, root: path.join(roots, 'runs', runner.slug(key)), out });
      assert.deepEqual(r.differ, [], shown(r.differ));
      assert.equal(r.ok, true, shown(JSON.parse(fs.readFileSync(path.join(out, 'parity.json'), 'utf8'))));
      // The pilot is of a run that reached what it was meant to reach: the full run is complete, and the absent one was not observed.
      const full = runner.loadRun(path.join(out, 'full'));
      const bare = runner.loadRun(path.join(out, 'bare'));
      assert.deepEqual(completeness.complete(scenario(key), full, { P: rules.plan(), side: 'full' }), []);
      assert.deepEqual(Object.keys(bare.observe), [], 'the run with no observer has no observer sequence');
      assert.ok(full.traces.main.length > 0 && bare.traces.main.length > 0);
    });
  }
});

describe('the 92 ordered page scenarios, each the same under the observer', () => {
  const out = process.env.STRICT_PAGE_MATRIX;
  const skip = !out && 'set STRICT_PAGE_MATRIX, STRICT_PAGE_BASE and STRICT_PAGE_HEAD to run the matrix';
  it('every scenario is the same, and the receipts are exactly the 92', { skip, timeout: 60 * 60 * 1000 }, async () => {
    assert.ok(process.env.STRICT_PAGE_BASE && process.env.STRICT_PAGE_HEAD, 'STRICT_PAGE_BASE and STRICT_PAGE_HEAD name the two commits');
    const cache = path.join(roots, 'trees');
    const baseTree = extractTree(process.env.STRICT_PAGE_BASE, cache).plugin;
    const headTree = extractTree(process.env.STRICT_PAGE_HEAD, cache).plugin;
    const folder = path.resolve(out);
    fs.mkdirSync(folder, { recursive: true });
    const { chosen, results, stopped } = await runner.matrix({ baseTree, headTree, scratch: path.join(roots, 'matrix'), out: folder });
    const rejected = [...results.entries()].filter(([, v]) => !v.ok).map(([k, v]) => [k, v.rejection]);
    assert.equal(stopped, null, `stopped at ${stopped}: ${shown(rejected)}`);
    assert.equal(chosen.length, 92);
    assert.equal(results.size, 92);
    assert.deepEqual(rejected, []);
    // The receipts read back from their bytes: exactly the 92, each bound to its plan and its verdict given again by the full judge.
    const receipts = completeness.manifest(folder, chosen, {
      P: rules.plan(), plan: { headTree, baseTree, node: process.version }, scenarios: [...runner.SCENARIOS, ...runner.SUPPLEMENTAL], replay: runner.replayOf,
    });
    assert.deepEqual(receipts, [], shown(receipts));
  });
});
