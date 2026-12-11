'use strict'; // @test area=build layer=recorded kind=golden
// The route oracle records a scenario of each concern twice and both runs give the committed bytes (route-oracle-build.test.js
// holds the rest of the oracle's proofs).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const kit = require('./helpers/route-oracle-kit.js');
const { readFixture } = require('./record-route-oracle.js');
const { recordingsSkip } = require('./helpers/recordings-dir.js');

const { ORACLE, tempDir, runner } = kit;
const skip = recordingsSkip('route-oracle');
const linesOf = (op, name) => kit.linesOf(path.join(ORACLE, op), name);

// Recording is reproducible to the byte, and today's code still records what is committed: a scenario of each concern is
// recorded twice, stamped with the commit its own recording names, and both runs must equal the committed file, header
// included. The picks need not name one commit: a later change re-records only the runs it moved, so each pick is grouped by
// its own header's commit. Verify answers on the settled turn because its throwaway workspace races its first reads, so
// built-app is the one that proves that turn holds.
test('recording twice gives the committed bytes', { skip }, (t) => {
  const picks = { build: ['theme-cold-publish', 'workflow-rule-new', 'managed-create-retry'], data: ['stage-cold'], verify: ['built-app'] };
  const bySha = new Map();
  for (const [op, names] of Object.entries(picks)) {
    for (const name of names) {
      const sha = linesOf(op, name)[0].source.sha;
      assert.match(sha, /^[0-9a-f]{40}$/, `${op}/${name} names a whole commit`);
      if (!bySha.has(sha)) bySha.set(sha, []);
      bySha.get(sha).push([op, name]);
    }
  }
  const work = tempDir(t, 'record-build');
  for (const [sha, group] of bySha) {
    const ops = [...new Set(group.map(([op]) => op))].flatMap((op) => ['--operation', op]);
    const only = group.flatMap(([, name]) => ['--only', name]);
    for (const run of ['first', 'second']) {
      const { status, out } = runner([...ops, ...only, '--source-sha', sha, '--out-dir', path.join(work, sha, run)], { work });
      assert.equal(status, 0, out);
    }
    for (const [op, name] of group) {
      const committed = readFixture(path.join(ORACLE, op, `${name}.jsonl`));
      for (const run of ['first', 'second']) {
        assert.ok(readFixture(path.join(work, sha, run, op, `${name}.jsonl`)) === committed, `${op}/${name}: the ${run} recording differs from the committed one`);
      }
    }
  }
});
