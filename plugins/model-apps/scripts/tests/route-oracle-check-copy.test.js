'use strict'; // @test area=build layer=recorded kind=golden
// The route oracle's --check where the recordings must still be read: a copy of the plugin with no git and no scenario module
// (route-oracle-build.test.js holds the rest of the oracle's proofs).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const kit = require('./helpers/route-oracle-kit.js');
const { recordingsSkip } = require('./helpers/recordings-dir.js');

const { runner, copyPlugin, deniedAfterSwitch } = kit;
const OPERATIONS = ['build', 'data', 'verify'];
const skip = recordingsSkip('route-oracle');

test('--check passes for build, data and verify in a copy of the plugin with no git and no scenario module', { skip }, (t) => {
  const { root, copy, runnerPath } = copyPlugin(t);
  for (const op of OPERATIONS) assert.equal(fs.existsSync(path.join(copy, 'scripts', 'tests', 'fixtures', 'route-oracle', op, 'scenarios.js')), false);
  // One of each operation keeps this fast; the full set is replayed by the route-oracle-check-<part>.test.js files.
  // A recording that still needs a module the switched route deleted fails here (kit.deniedAfterSwitch; none until the switch).
  const deny = deniedAfterSwitch().flatMap((m) => ['--deny', m]);
  const { status, out } = runner(['--check', '--only', 'cold-representative', '--only', 'build-embedded', '--only', 'built-app', ...deny], { work: root, runnerPath });
  assert.equal(status, 0, out);
  assert.match(out, /ok {3}build\/cold-representative: identical/);
  assert.match(out, /ok {3}data\/build-embedded: identical/);
  assert.match(out, /ok {3}verify\/built-app: identical/);
  assert.match(out, /route oracle check: 3 ok, 0 failed/);
});
