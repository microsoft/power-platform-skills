'use strict';

// The engine files the bare-V8 proofs of the protected configuration write modules swap (configuration-foldb-bare-v8*.test.js):
// the moved modules, and the configuration modules they call through their old paths, swapped too so the whole write path runs bare.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { runSwapped } = require('./bare-engine-swap.js');

const MOVED = Object.freeze([
  ...['value-entrance', 'create-writer', 'create-guard', 'build', 'protected'].map((name) => `features/configuration/configuration-${name}.js`),
  'managed/declared-configuration-io.js',
]);
const MODULES = Object.freeze(['contract/cli-failure.js', ...['protected-sets', 'create-bindings', 'create-plan', 'artifacts']
  .map((name) => `features/configuration/configuration-${name}.js`), ...MOVED]);

// The pin files each bare proof runs again over the swapped modules, one child `node --test` per group, and the fewest tests the
// group's child must count. With all of them in one child, the fault pins took the whole of the 60 s the child allows a file (its
// --test-timeout, helpers/bare-engine-swap.js) on a slow Windows runner and were cut off; each pin file now runs in about a third
// of that there, and each group in a test file of its own.
const suiteGroup = (label, suites, tests) => Object.freeze({ label, suites: Object.freeze(suites.map((name) => `configuration-foldb-${name}`)), tests });
const SUITE_GROUPS = Object.freeze({
  pins: suiteGroup('pins and host-port refusals', ['pins', 'host-ports'], 17),
  faults: suiteGroup('fault pins', ['faults', 'faults-400-401', 'faults-412-500'], 8),
  recovery: suiteGroup('recovery pins', ['recovery', 'recovery-defer-500'], 6),
});

// The pin files of the protected configuration write modules that are in scripts/tests now, by the names the groups use: every one of
// them must be in exactly one group, so a pin file added (or a split one) is run bare too, and a group naming a file that is gone fails.
const PIN_FILE = /^configuration-foldb-(?:pins|host-ports|faults(?:-[\w-]+)?|recovery(?:-[\w-]+)?)\.test\.js$/;
const pinFiles = () => fs.readdirSync(path.join(__dirname, '..'), { recursive: true }).map((name) => path.basename(name)).filter((name) => PIN_FILE.test(name)).map((name) => name.replace(/\.test\.js$/, ''));

// One bare proof: the pin files of group `name` pass over MODULES with every Node global shadowed, compared against the answers
// recorded from the code before it moved. With `coverage`, also the check that the groups together name every pin file once.
function bareGroupProof(name, { coverage = false } = {}) {
  const group = SUITE_GROUPS[name];
  if (!group) throw new Error(`configuration-foldb-bare: no suite group ${JSON.stringify(name)}`);
  if (coverage) {
    test('the bare proofs\' groups together run every protected configuration pin file, each once', () => {
      const listed = Object.values(SUITE_GROUPS).flatMap((g) => g.suites);
      assert.equal(new Set(listed).size, listed.length, 'a pin file is in two groups');
      assert.deepEqual([...listed].sort(), pinFiles().sort());
    });
  }
  test(`the protected configuration ${group.label} pass over the moved modules with every Node global shadowed`, () => {
    const run = runSwapped({ modules: MODULES, suites: group.suites });
    assert.equal(run.status, 0, run.out.slice(-4000));
    assert.ok(run.tests >= group.tests && run.fail === 0, `${run.tests} tests, ${run.fail} failed`);
  });
}

module.exports = { MOVED, MODULES, SUITE_GROUPS, bareGroupProof };
