'use strict'; // @test area=teardown layer=unit kind=behaviour
// The engine's teardown apply (engine/operations/app-teardown.js, app.teardown) DELETES in a user's environment. Its scenarios
// (engine/tests/helpers/teardown-op-vectors.js) — a clean teardown, a delete that fails in the middle and the same teardown resumed over
// what it left, a refusal at each gate, and a host missing a port — run through the engine with every port in memory: the build lease,
// the changed-only tombstone and its heartbeat, the configuration create evidence and the SDK are the scenario's. Run on Node's modules
// and inside a hosted realm (the hosting worker's globals only, the engine one bundle), each asks for the same calls in the same order
// and answers the same.
const test = require('node:test');
const assert = require('node:assert/strict');
const { nodeUrlFacts } = require('../../../engine/tests/helpers/node-url-facts.js');
const { teardownOpVectors } = require('../../../engine/tests/helpers/teardown-op-vectors.js');

const urlText = (text, base) => JSON.stringify(nodeUrlFacts(text, base));
const byName = (vectors) => Object.fromEntries(vectors.map((v) => [v.name, v]));

test('teardown apply through the engine: deletes, journal calls and answers, per scenario', async () => {
  const v = byName(await teardownOpVectors(urlText));
  const clean = v['clean teardown in a workspace it makes'];
  assert.deepEqual(clean.answer, { ok: true, result: { ok: true, dryRun: false, deleted: true, skipped: 3, errors: 0 } });
  assert.deepEqual(clean.sdk.filter(([m]) => /^delete/.test(m)).map(([m]) => m), ['deleteTable', 'deleteWebResource', 'deleteSolution']);
  assert.deepEqual(clean.journal.map(([call]) => call), ['missingTop', 'withLease', 'unresolved', 'rereadFence', 'tombstone', 'beat', 'fenceOpened', 'beatStopped', 'release', 'underLease', 'leaseReleased', 'removeCreatedDir']);
  assert.equal(clean.world.snapshot, null, 'a clean teardown, the last to finish, deletes the snapshot');

  const interrupted = v['a delete that fails in the middle'];
  assert.equal(interrupted.answer.result.ok, false);
  assert.deepEqual(interrupted.sdk.filter(([m]) => /^delete/.test(m)).map(([m]) => m), ['deleteTable', 'deleteWebResource'], 'nothing is deleted after the failed step\'s dependents');
  assert.deepEqual(interrupted.journal.find(([call]) => call === 'release'), ['release', 'teardown-1', true], 'the tombstone is kept');
  assert.ok(!interrupted.journal.some(([call]) => call === 'removeCreatedDir'), 'the workspace it made is kept');
  assert.deepEqual(interrupted.world.snapshot, { tombstoned: true, inFlight: [] });

  const resumed = v['the interrupted teardown resumed'];
  assert.equal(resumed.answer.result.ok, true);
  assert.deepEqual(resumed.sdk.filter(([m]) => /^delete/.test(m)).map(([m, id]) => `${m} ${id}`), ['deleteTable new_ticket', 'deleteWebResource webResource:new_supportdesk_icon', 'deleteSolution solution:SupportDesk']);
  assert.equal(resumed.world.snapshot, null);

  assert.deepEqual(v['not authorized: refused, nothing read'].journal, []);
  assert.deepEqual(v['not authorized: refused, nothing read'].sdk, []);
  assert.deepEqual(v['a dry run: nothing fenced or leased'].journal, []);
  assert.deepEqual(v['the build lease held: refused before the fence'].journal.map(([call]) => call), ['missingTop', 'withLease']);
  assert.equal(v['the build lease held: refused before the fence'].answer.code, 'OPERATION_FAILED');
  assert.deepEqual(v['configuration create evidence: refused under the lease'].sdk, []);
  assert.deepEqual(v['a tombstone that cannot be written: nothing deleted'].sdk, []);
  assert.deepEqual(v['no workspace: no lease, no tombstone'].journal, [['fenceOpened']]);
  for (const name of ['no rereadFence on the environment port', 'no release on the journal port']) {
    assert.equal(v[name].answer.code, 'CAPABILITY_UNAVAILABLE', name);
    assert.deepEqual([v[name].sdk, v[name].journal, v[name].printed], [[], [], []], `${name}: refused before any I/O`);
  }
});

test('teardown apply through the engine: the same in a hosted realm (bare V8) as on Node', async () => {
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../../engine/tests/helpers/realm-copy.js');
  const hosted = createHostedRealm({
    entries: { index: 'index.js', apply: 'teardown/apply.js', run: 'teardown/run.js', record: 'contract/creation-record.js', base64: 'support/base64.js', utf8: 'support/utf8.js', sha256: 'support/sha256.js' },
    helpers: { vectors: 'teardown-op-vectors.js' },
  });
  const copy = createRealmCopy({ realm: hosted.realm });
  const inRealm = await copy.toHost(hosted.helpers.vectors.teardownOpVectors)(copy.toBare(urlText));
  assert.deepEqual(inRealm, await teardownOpVectors(urlText));
  assert.deepEqual(hosted.trespass(), [], 'the operation reached for nothing the hosting worker lacks');
});
