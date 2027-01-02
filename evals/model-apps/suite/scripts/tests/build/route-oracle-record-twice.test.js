'use strict'; // @test area=build layer=recorded kind=golden
// The route oracle records a scenario of each concern twice and both runs give the committed bytes (route-oracle-build.test.js
// holds the rest of the oracle's proofs).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const kit = require('../helpers/route-oracle-kit.js');
const { readFixture } = require('../record-route-oracle.js');
const { recordingsSkip } = require('../helpers/recordings-dir.js');

const { ORACLE, tempDir, runner } = kit;
const skip = recordingsSkip('route-oracle');
// Recording is reproducible to the byte, and today's code still records what is committed: a scenario of each concern is
// recorded twice, and both runs must equal the committed file, header included. Verify answers on the settled turn because
// its throwaway workspace races its first reads, so built-app is the one that proves that turn holds.
test('recording twice gives the committed bytes', { skip }, (t) => {
  const picks = { build: ['theme-cold-publish', 'workflow-rule-new', 'managed-create-retry'], data: ['stage-cold'], verify: ['built-app'] };
  const work = tempDir(t, 'record-build');
  const ops = Object.keys(picks).flatMap((op) => ['--operation', op]);
  const only = Object.values(picks).flat().flatMap((name) => ['--only', name]);
  for (const run of ['first', 'second']) {
    const { status, out } = runner([...ops, ...only, '--out-dir', path.join(work, run)], { work });
    assert.equal(status, 0, out);
    for (const [op, names] of Object.entries(picks)) {
      for (const name of names) {
        const committed = readFixture(path.join(ORACLE, op, `${name}.jsonl`));
        assert.ok(readFixture(path.join(work, run, op, `${name}.jsonl`)) === committed, `${op}/${name}: the ${run} recording differs from the committed one`);
      }
    }
  }
});
