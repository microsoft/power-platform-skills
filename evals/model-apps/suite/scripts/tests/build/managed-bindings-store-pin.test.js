'use strict'; // @test area=build layer=root kind=pin
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The managed binding store's files, pinned from the code before its rules moved into the engine (engine/managed/managed-bindings.js)
// and its file work moved behind the store port (scripts/host/node/managed-bindings-store.js). For each scenario — a create, a rerun
// that reads the record back, an adoption, a refused change, a retired attempt, a torn record, two builds in one workspace and a
// reopened record of the original format — every file effect under the workspace, in order, and the bytes left there are what the
// unchanged code made (fixtures/managed-bindings-store/effects.json). Its child (helpers/managed-bindings-effects-child.js) makes the
// clock, the UUIDs and the temporary names deterministic, and records only the outermost `fs` call — what the store asks for, not
// the calls one Node version's `fs` makes inside it — so the golden is the same on every supported Node.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const PLUGIN = path.join(PLUGIN_ROOT);
const GOLDEN = path.join(SORTED_TESTS_DIR, 'fixtures', 'managed-bindings-store', 'effects.json');
const SCENARIOS = 'create,rerun,adopt,refuse,retire,torn,twoBuilds,olderFormat';

test('the managed binding store makes the same file effects, in the same order, and leaves the same bytes', () => {
  const ws = makeTempDir('mb-effects-');
  const child = spawnSync(process.execPath, [path.join(SORTED_TESTS_DIR, 'helpers', 'managed-bindings-effects-child.js'), PLUGIN, ws, SCENARIOS], {
    encoding: 'utf8', env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' }, maxBuffer: 16 * 1024 * 1024,
  });
  assert.equal(child.status, 0, child.stderr);
  const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
  const got = JSON.parse(child.stdout);
  for (const name of SCENARIOS.split(',')) {
    assert.deepEqual(got[name].log, golden[name].log, `${name}: the file effects`);
    assert.deepEqual(got[name].files, golden[name].files, `${name}: the record bytes`);
  }
});
