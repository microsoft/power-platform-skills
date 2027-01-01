'use strict'; // @test area=build layer=root kind=behaviour
// The build root's theme port. A lease's theme maker is handed `openNamed(name)`, which answers the theme run of one of the root's
// two original SDK bases by its name ('provision' or 'sdk'), never by an SDK: the root keeps one run per base for its whole life,
// so a later lease, a retry or the inline verify finds what an earlier lease learned. What a base learns stays its own, and the key
// proof is shared by both bases because both read through the root's one Dataverse session. A run's reads port recognises only
// an SDK a lease of this root was handed for that base, and opens its theme scope under THAT lease: once the lease has finished,
// a run kept from it refuses the lease's SDK unsent rather than borrowing whichever lease is current.
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const { witness, failure } = require('../helpers/build-root-witness.js');
const { makers: { theme } } = require('../../../../../../plugins/model-apps/engine/build/lease-makers.js');

const end = async (w) => { await w.built.settle({ r: { ok: true }, thrown: null }); await w.server.close(); };
const portOf = (w) => w.counts.sealed[w.counts.sealed.length - 1].ops.theme;
const APP = Object.freeze({ appId: '00000000-0000-0000-0000-0000000000a1' });

test('each base has one run for the life of the root: two leases share it, the two bases keep their own knowledge and one key proof', async () => {
  const w = await witness({ makers: { theme } });
  try {
    const seen = [];
    for (const kind of ['attempt', 'post']) {
      await w.built.withAttempt(kind, async (lease) => {
        const port = portOf(w);
        seen.push({ lease, provision: port.open('provision'), sdk: port.open('sdk') });
      });
    }
    const [first, second] = seen;
    assert.equal(first.provision, second.provision, 'one provision run across leases');
    assert.equal(first.sdk, second.sdk, 'one solution run across leases');
    assert.notEqual(first.provision, first.sdk, 'a run per base');
    assert.notEqual(first.provision.unknown, first.sdk.unknown, 'what a base learned stays its own');
    first.provision.keyProven = true;
    assert.equal(second.sdk.keyProven, true, 'the key proof is shared: both bases read through the root\'s one session');
    for (const { lease, provision, sdk } of seen) {
      assert.ok(Object.isFrozen(provision.reads));
      assert.deepEqual(Reflect.ownKeys(provision.reads), ['guarded', 'open'], 'the reads port, nothing of the root');
      assert.equal(provision.reads.guarded(lease.provisionSdk), true);
      assert.equal(provision.reads.guarded(lease.sdk), false, 'the provision run guards the provision SDK only');
      assert.equal(sdk.reads.guarded(lease.sdk), true);
      assert.equal(sdk.reads.guarded(lease.provisionSdk), false);
    }
    assert.equal(w.server.seen.length, 0, 'opening a run sends nothing');
  } finally { await end(w); }
});

test('a name that is not one of the root\'s bases, an SDK given as the name, and an open outside the lease\'s work are refused, unsent', async () => {
  const w = await witness({ makers: { theme } });
  try {
    let kept;
    await w.built.withAttempt('attempt', async (lease) => {
      kept = portOf(w);
      for (const name of ['isolate', 'Provision', lease.provisionSdk, lease.sdk, undefined]) {
        assert.throws(() => kept.open(name), TypeError, `refused: ${String(name)}`);
      }
    });
    assert.throws(() => kept.open('provision'), { code: 'lease-finished' }, 'a port kept past its lease opens nothing');
    assert.equal(w.server.seen.length, 0);
  } finally { await end(w); }
});

test('a run\'s scope opens under the lease that was handed the SDK; a run kept from a finished lease refuses that lease\'s SDK unsent', async () => {
  const w = await witness({ makers: { theme } });
  try {
    let run;
    let firstSdk;
    let scopeSeen;
    let themed;
    await w.built.withAttempt('attempt', async (lease) => {
      run = portOf(w).open('provision');
      firstSdk = lease.provisionSdk;
      assert.equal(await run.reads.open(firstSdk, APP, async (scope, sdk) => { scopeSeen = scope; themed = sdk; return 'read'; }), 'read');
    });
    assert.deepEqual(Reflect.ownKeys(scopeSeen).sort(), ['definitions', 'failedRead', 'incomplete', 'join', 'reads', 'seal', 'writes']);
    assert.equal(scopeSeen.writes, 0);
    assert.notEqual(themed, firstSdk, 'the work reads through the SDK seen by its own scope');
    await w.built.withAttempt('post', async (lease) => {
      let ran = 0;
      const stale = await failure(run.reads.open(firstSdk, APP, async () => { ran += 1; }));
      assert.equal(stale && stale.code, 'lease-finished', 'never the current lease in place of the finished one');
      const foreign = await failure(run.reads.open(lease.sdk, APP, async () => { ran += 1; }));
      assert.equal(foreign && foreign.code, 'APP_THEME_READ_INCOMPLETE', 'another base\'s SDK');
      const outsider = await failure(run.reads.open(Object.freeze({}), APP, async () => { ran += 1; }));
      assert.equal(outsider && outsider.code, 'APP_THEME_READ_INCOMPLETE', 'an SDK no lease was handed');
      assert.equal(ran, 0, 'no refused work ran');
      assert.equal(await run.reads.open(lease.provisionSdk, APP, async () => 'again'), 'again', 'the same run reads through the current lease\'s own SDK');
    });
    assert.equal(w.server.seen.length, 0);
  } finally { await end(w); }
});
