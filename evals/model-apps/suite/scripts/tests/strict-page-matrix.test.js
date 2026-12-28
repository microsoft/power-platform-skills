'use strict'; // @test area=support layer=entry kind=guard
// The strict page observer is transparent.
//
//   * Transparency: one scenario of one tree run four times with one seed - with the observer in full, without its inspector probe, with
//     the observer installed and writing nothing, and with no observer at all. Everything the run itself did (its harness files but the
//     observer's own, its streams, its snapshot and its exit) must be the same in all four; the observer is then not a cause of anything a
//     comparison under it finds. The pilots cover both upload entries, a clean placed upload and its two cuts (interrupted at the first
//     write, killed after the first batch), on the checked-in plugin.
//   * The matrix - the 92 ordered page scenarios of two commits under the observer, 276 runs - is started on purpose from the command line
//     (helpers/strict-page-matrix-run.js), so no test here is skipped. What is tested here is that it never passes without having run.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const runner = require('./helpers/strict-page-runner.js');
const completeness = require('./helpers/strict-page-completeness.js');
const rules = require('./helpers/strict-page-rules.js');
const { NAMES } = require('./helpers/strict-page-matrix-run.js');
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

describe('the matrix of the 92 scenarios is started on purpose', () => {
  const DRIVER = path.join(__dirname, 'helpers', 'strict-page-matrix-run.js');
  // Off (the check of the variables in the driver's main): it goes on without a commit to compare and ends in another way than this one.
  for (const missing of NAMES) {
    it(`without ${missing} it says so, exits 2 and makes no receipt`, () => {
      const out = path.join(roots, `no-${missing}`);
      const env = { ...process.env, STRICT_PAGE_MATRIX: out, STRICT_PAGE_BASE: 'HEAD', STRICT_PAGE_HEAD: 'HEAD' };
      delete env[missing];
      const r = spawnSync(process.execPath, [DRIVER], { env, encoding: 'utf8', windowsHide: true, timeout: 60000 });
      assert.deepEqual([r.status, r.stdout, r.stderr], [2, '', `the matrix was not started: set ${missing}\n`]);
      assert.equal(fs.existsSync(out), false, 'no receipts folder');
    });
  }
});
