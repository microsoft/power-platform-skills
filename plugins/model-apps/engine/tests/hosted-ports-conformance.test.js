'use strict'; // @test area=engine-core layer=root kind=behaviour
// The hosted write ports (helpers/hosted-ports.js) and the workspace storage port they run beside
// (engine/transport/memory-storage-port.js), each made INSIDE a hosted realm (helpers/hosted-realm.js: the hosting worker's
// globals and nothing of Node's) and held to the SAME conformance modules the memory host and the Node adapters pass
// (engine/tests/port-conformance/): clock, entropy, cancel, storage, records — at the root and through a namespaced view — and
// the hosted-only parts the modules cannot know (a planted holder's TERM that ends on the clock, a view's own name checks,
// assertDone's watch on planted holders, a clock that never runs backwards).
//
// What is skipped, and why (each by the module's own rule, for a capability this port declares it lacks; a write proof leans
// on none of them):
//   'the port grants no unguarded …' (page-ownership, distrust-marker, page-published; and the masking cases, which need the
//       page-published grant and a fixture that notes a secret): the hosted store is plain compare-and-swap with no unguarded
//       grant, as the Dataverse-backed store a hosted run writes through is;
//   'the port advertises cas writes' / 'writes by compare-and-swap, not createExclusive': the cases for the other two write
//       modes ('under-lease', 'createExclusive');
//   'the port has no owner service', 'the port publishes nothing': a hosted run has neither;
//   the holds view only — 'does not give the snapshot / app / pages family': a view gives the record family alone (what it
//       holds are records), so the cases of the other families run at the root.// Every other case runs.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHostedRealm } = require('./helpers/hosted-realm.js');
const { createRealmCopy } = require('./helpers/realm-copy.js');
const { registerRecordsConformance } = require('./port-conformance/records.js');
const { registerStorageConformance } = require('./port-conformance/storage.js');
const { registerClockConformance } = require('./port-conformance/clock.js');
const { registerEntropyConformance } = require('./port-conformance/entropy.js');
const { registerCancelConformance } = require('./port-conformance/cancel.js');

// One realm for the whole file: every case makes fresh ports inside it, so no state crosses cases, and the engine modules the
// ports require are the realm's bundled copies — never this realm's. The conformance modules compare answers by
// deepStrictEqual (prototypes included) and errors by class, so everything crosses through a copying membrane
// (helpers/realm-copy.js): answers arrive as this realm's values, a lease handle handed back arrives as the realm original,
// and what this realm hands in (a hook, a callback, bytes) is rebuilt there by realm code.
const hosted = createHostedRealm({
  entries: { entropy: 'ports/entropy.js', compiler: 'ports/compiler.js', shape: 'ports/shape.js', records: 'ports/records.js', cancel: 'ports/cancel.js', storage: 'transport/memory-storage-port.js' },
  helpers: { ports: 'hosted-ports.js' },
});
const copy = createRealmCopy({ realm: hosted.realm });
const ports = copy.toHost(hosted.helpers.ports);
const engine = copy.toHost(hosted.engine);

test.after(() => assert.deepEqual(hosted.trespass(), [], 'the ports reached for nothing the hosting worker lacks'));

// ---- clock, entropy, cancel ----------------------------------------------------------------------------------------------
registerClockConformance('hosted clock', async () => {
  const clock = ports.createHostedClock();
  return { port: clock.port, elapse: (ms) => clock.advance(ms), pendingTimers: clock.pendingTimers };
});
registerEntropyConformance('hosted entropy', async () => ({ port: ports.createHostedEntropy().port }));
registerCancelConformance('hosted cancel (engine/ports/cancel.js in the realm)', async () => {
  const controller = engine.cancel.createCancelController();
  return { signal: controller.signal, cancel: controller.cancel };
});

// ---- storage -------------------------------------------------------------------------------------------------------------
// engine/transport/memory-storage-port.js made in the realm, as the memory-storage-port registration in
// port-conformance.test.js makes it in Node: its refusals counted, an injected failure failing the next open after it allocated.
registerStorageConformance('hosted storage (memory storage port in the realm)', async () => {
  let failNext = false;
  let refused = 0;
  const made = engine.storage.createMemoryStoragePort({
    hooks: {
      refuse: (message) => { refused += 1; return Promise.reject(new TypeError(message)); },
      failOpen: () => { const fail = failNext; failNext = false; return fail ? new Error('storage.open failed (injected)') : null; },
    },
  });
  return {
    port: made.port,
    allocated: () => made.state().allocated,
    inject: (target, spec) => { assert.equal(target, 'storage.open'); failNext = Boolean(spec && spec.fail); },
    finish: async ({ misuse }) => {
      assert.equal(refused, misuse, 'the calls the contract refuses, and no other');
      assert.deepEqual([...made.livePurposes()], [], 'every session was released');
    },
  };
});

// ---- records -------------------------------------------------------------------------------------------------------------
function recordsFixture(viewName = null) {
  return async () => {
    const clock = ports.createHostedClock();
    const made = ports.createHostedRecords({ clock, listMax: 3 });
    // A view's fixture plants, damages and injects through the view's own names, as a proof's holds would be.
    const at = (name) => (viewName === null ? name : `${viewName}/${name}`);
    const planted = [];
    return {
      port: viewName === null ? made.port : made.view(viewName),
      elapse: (ms) => clock.advance(ms),
      recordWaitMs: 1000,
      inject: (target, spec) => made.inject(target, spec),
      writeInjections: ['busy', 'unreadable', 'conflict'],
      damage: (name, kind) => made.damage(at(name), kind),
      plantLease: (name, family, holder) => { planted.push([at(name), family]); made.plantLease(at(name), family, holder); },
      releasePlanted: (name, family) => made.releasePlanted(at(name), family),
      listMax: 3,
      // Measured, not assumed: the store's Map and its lock names keep case, so 'App' and 'APP' are two locks.
      foldsCase: false,
      // The modules plant holders and leave them (a case ends on the holder's verdict), and assertDone flags a planted holder a
      // PROOF forgot: the fixture, not the store, lets go of what the module planted, so assertDone stays strict.
      finish: async ({ misuse = 0 } = {}) => {
        for (const [name, family] of planted.splice(0)) made.releasePlanted(name, family);
        made.assertDone({ misuse });
      },
    };
  };
}
registerRecordsConformance('hosted records (cas)', recordsFixture());
// The same store seen through a namespace: the run's holds and dispatch evidence live in views like this one, so a view must
// keep the whole contract, not only the happy path.
registerRecordsConformance('hosted records (cas, the holds view)', recordsFixture('holds'));

// ---- what the modules cannot know ----------------------------------------------------------------------------------------
test('hosted records: a planted TERM holds its lock until the clock reaches its end, and assertDone flags a planted holder the proof forgot', async () => {
  const clock = ports.createHostedClock();
  const made = ports.createHostedRecords({ clock, waitMs: 1000 });
  made.plantTerm('app/1', 'app', clock.now() + 5_000);
  assert.throws(() => made.assertDone(), /a planted holder still holds/, 'a term not yet over is a holder the proof left behind');
  await clock.advance(4_999);
  assert.deepEqual(await made.port.withLease('app/1', { family: 'app' }, async () => 'early'), { kind: 'busy' }, 'the term is not over: its holder is live');
  await clock.advance(1);
  assert.deepEqual(await made.port.withLease('app/1', { family: 'app' }, async () => 'in'), { kind: 'held', value: 'in' }, 'the term is over: its holder is gone, and the lock is reclaimed');
  made.assertDone();

  made.plantLease('app/2', 'app', 'live');
  assert.throws(() => made.assertDone(), /a planted holder still holds: /);
  made.releasePlanted('app/2', 'app');
  made.assertDone();
});

test('hosted records: a view judges the name its caller gave, before it is prefixed — an empty or non-text name, or a non-text prefix, is refused', async () => {
  const clock = ports.createHostedClock();
  const made = ports.createHostedRecords({ clock });
  const view = made.view('holds');
  for (const attempt of [() => view.read(''), () => view.probe(''), () => view.read(undefined), () => view.write('', new Uint8Array(1), { ifVersion: null }), () => view.remove(7, { ifVersion: 'v' }), () => view.list(5), () => view.list(undefined)]) {
    await assert.rejects(attempt(), TypeError);
  }
  made.assertDone({ misuse: 7 });
});

// The clock module checks one sleep at a time; a proof arms several (a lease wait under a retry back-off), and its order of
// events is only the recordings' order if timers fire in time order — the order an advance past all of them must keep.
test('hosted clock: one advance past several timers fires them in time order, an equal time in the order armed, each at its own time', async () => {
  const clock = ports.createHostedClock({ start: 0 });
  const fired = [];
  for (const [label, ms] of [['c', 30], ['a', 10], ['b1', 20], ['b2', 20]]) clock.setTimeout(() => fired.push(`${label}@${clock.now()}`), ms);
  await clock.advance(100);
  assert.deepEqual([...fired], ['a@10', 'b1@20', 'b2@20', 'c@30']);
  assert.equal(clock.now(), 100);
});

test('hosted clock: time never runs backwards — advance refuses a negative or non-finite step and leaves the clock where it was', async () => {
  const clock = ports.createHostedClock({ start: 1000 });
  for (const step of [-1, Number.NaN, Number.POSITIVE_INFINITY, '5']) await assert.rejects(clock.advance(step), TypeError);
  assert.equal(clock.now(), 1000);
});
