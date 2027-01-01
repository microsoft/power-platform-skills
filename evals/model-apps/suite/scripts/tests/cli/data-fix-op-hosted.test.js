'use strict'; // @test area=cli layer=unit kind=behaviour
// The engine's data fix (engine/operations/data-fix.js, data.fix) WRITES existing rows in a user's environment. Its vectors — a plan,
// an apply refused while a lease is held and while a build holds the app, an apply bound to the app, applied again, a resume, a revert
// review, the revert and the revert again, and an apply whose SDK throws mid-send then retried — run through the engine over the same
// in-memory folder, clock, leases and stand-in SDK as the runner's own vectors (engine/tests/helpers/data-fix-port-vectors.js), and must
// answer, write, lease and send exactly what the runner called directly does. A host missing a port is refused by name before any I/O.
// Run on Node's modules and inside a hosted realm (the hosting worker's globals only, the engine one bundle), both answer the same.
const test = require('node:test');
const assert = require('node:assert/strict');
const { dataFixOpVectors } = require('../../../engine/tests/helpers/data-fix-op-vectors.js');
const { dataFixPortVectors } = require('../../../engine/tests/helpers/data-fix-port-vectors.js');
// "Through the engine" here is the command line's engine (helpers/command-line-engine.js): it is the command line that these vectors
// hold to the runner call for call, the thrown error itself included. (In the hosted realm below the engine is the public entry's,
// and is held to the same vectors run through that entry on Node.)
const { createCommandLineEngine } = require('../../../engine/tests/helpers/command-line-engine.js');

test('data fix through the engine: the runner\'s steps, files and port calls, call for call', async () => {
  const viaOp = await dataFixOpVectors({ createEngine: createCommandLineEngine });
  const direct = await dataFixPortVectors(require('../../../../../../plugins/model-apps/engine/data/fix-runner.js'));
  assert.deepEqual(viaOp.steps, direct);
  assert.ok(direct.steps.some((s) => s.step === 'revert' && s.ok), 'the vectors reach a revert that ran');
  assert.ok(direct.steps.some((s) => s.step === 'apply again' && s.error), 'an apply of an applied plan is refused');
  for (const [name, refusal] of Object.entries(viaOp.refusals)) {
    assert.equal(refusal.code, 'CAPABILITY_UNAVAILABLE', name);
    assert.deepEqual(refusal.log, [], `${name}: refused before any file, lease or request`);
  }
  assert.match(viaOp.refusals['no withSession on the environment port'].message, /environment/);
  assert.match(viaOp.refusals['no now on the journal port'].message, /journal/);
  // A host that embeds the engine (the public entry) is not handed what the runner threw; it is handed each of the runner's codes.
  const embedded = await dataFixOpVectors();
  const codes = (steps) => steps.filter((s) => s.error && /^DATA_FIX_/.test(String(s.error.code))).map((s) => [s.step, s.error.code]);
  assert.deepEqual(codes(embedded.steps.steps), codes(direct.steps));
  assert.ok(codes(direct.steps).some(([step, code]) => step === 'apply while the lease is held' && code === 'DATA_FIX_BUSY'));
});

test('data fix through the engine: the same in a hosted realm (bare V8) as on Node', async () => {
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../../engine/tests/helpers/realm-copy.js');
  const hosted = createHostedRealm({
    entries: { index: 'index.js', runner: 'data/fix-runner.js', hash: 'support/hash.js' },
    helpers: { steps: 'data-fix-port-vectors.js', vectors: 'data-fix-op-vectors.js' },
  });
  const copy = createRealmCopy({ realm: hosted.realm });
  const inRealm = await copy.toHost(hosted.helpers.vectors.dataFixOpVectors)();
  assert.deepEqual(inRealm, await dataFixOpVectors());
  assert.deepEqual(hosted.trespass(), [], 'the operation reached for nothing the hosting worker lacks');
});
