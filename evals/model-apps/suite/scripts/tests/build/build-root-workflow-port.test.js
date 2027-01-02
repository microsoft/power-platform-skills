'use strict'; // @test area=build layer=root kind=behaviour

// The workflow family's port, made by its production maker over what the root hands it: `effect(record, work)` opens the build
// run's workflow effect for that record beneath the lease's own view and hands `work` a child that is exactly the two ways a workflow
// write reaches the service (the provision SDK's prepared push and the raw conditional PATCH), each sending under that effect;
// `bindStore()` binds the build's workflow gate to the store its owner latched, and never to one it is handed.

const test = require('node:test');
const assert = require('node:assert');
const { witness } = require('../helpers/build-root-witness.js');
const { makeBuildBases } = require('../../../../../../plugins/model-apps/scripts/host/build-root-bases.js');
const { makers: { workflow } } = require('../../../../../../plugins/model-apps/engine/build/lease-makers.js');
const { currentWorkflowEffect } = require('../../../../../../plugins/model-apps/scripts/host/workflow-effect-context.js');
const { MISMATCH } = require('../../../../../../plugins/model-apps/engine/context/workflow-effect-gate.js');

const end = async (w) => { await w.built.settle({ r: { ok: true }, thrown: null }); await w.server.close(); };
const ROW = '00000000-0000-0000-0000-0000000000a1';
const RECORD = Object.freeze({
  token: 'effect-1', attemptToken: 'attempt-1', family: 'businessRules', key: 'account/rule', rowId: ROW, effect: 'state',
  request: { method: 'PATCH', shape: 'workflow-patch' }, desiredSha256: null, desiredState: 'Active', expectedVersion: 'W/"7"',
});
const ACTIVE = Object.freeze({ statecode: 1, statuscode: 2 });
// The port the root sealed for the lease being run: the witness's sealer records each bag it seals.
const portOf = (w) => w.counts.sealed[w.counts.sealed.length - 1].ops.workflow;
const patches = (w) => w.server.seen.filter((s) => s.method === 'PATCH');

test('the workflow port\'s effect hands its work a child of exactly a prepared push and a conditional PATCH, and the PATCH goes out with the row version under the effect, never the process-wide one', async () => {
  const w = await witness({ makers: { workflow } });
  try {
    await w.built.withAttempt('attempt', async () => {
      const port = portOf(w);
      assert.deepEqual(Reflect.ownKeys(port).sort(), ['bindStore', 'effect']);
      let ambient;
      const answered = await port.effect(RECORD, async (child) => {
        ambient = currentWorkflowEffect();
        assert.deepEqual(Reflect.ownKeys(child), ['provision', 'raw'], 'the child is the two senders only');
        assert.deepEqual(Reflect.ownKeys(child.provision), ['pushPrepared']);
        assert.deepEqual(Reflect.ownKeys(child.raw), ['patchIfMatch']);
        assert.ok(Object.isFrozen(child) && Object.isFrozen(child.provision) && Object.isFrozen(child.raw), 'the child is frozen');
        assert.strictEqual(typeof child.provision.pushPrepared, 'function');
        return child.raw.patchIfMatch(`${w.server.origin}/api/data/v9.2/workflows(${ROW})`, ACTIVE, 'W/"7"');
      });
      assert.ok(answered && answered.status === 200, 'the work\'s answer is the effect\'s');
      assert.strictEqual(ambient, null, 'the effect is opened on the request\'s own scope, not the process-wide context');
    });
    const sent = patches(w);
    assert.strictEqual(sent.length, 1, 'one PATCH is sent');
    assert.strictEqual(sent[0].path, `/api/data/v9.2/workflows(${ROW})`);
    assert.strictEqual(sent[0].headers['if-match'], 'W/"7"', 'it carries the row version it was handed');
    assert.deepEqual(JSON.parse(sent[0].body.toString('utf8')), ACTIVE);
  } finally { await end(w); }
});

test('the child\'s prepared push goes through the provision SDK the effect\'s scope derived, never the lease\'s own', async () => {
  // The real bases, with every provision SDK a view derives numbered, and each push noted with the number of the SDK it reached.
  const derived = [];
  const pushed = [];
  const bases = async (...args) => {
    const real = await makeBuildBases(...args);
    const provision = real.provisionSdk;
    const tracked = Object.freeze({
      withTransport: (bindTransport) => {
        const sdk = provision.withTransport(bindTransport);
        const n = derived.push(sdk);
        return new Proxy(sdk, { get: (target, key) => (key === 'pushPrepared' ? (prep) => { pushed.push(n); return target.pushPrepared(prep); } : Reflect.get(target, key)) });
      },
    });
    return { ...real, provisionSdk: tracked };
  };
  const w = await witness({ makers: { workflow }, bases });
  try {
    await w.built.withAttempt('attempt', async (lease) => {
      // Not a preparation of the session: the SDK refuses it before any request, which is all this needs of it.
      await assert.rejects(lease.provisionSdk.pushPrepared({}), (e) => e.code === 'INVALID_ARGUMENT');
      const own = pushed.at(-1);
      let opened;
      await assert.rejects(portOf(w).effect(RECORD, (child) => { opened = derived.length; return child.provision.pushPrepared({}); }), (e) => e.code === 'INVALID_ARGUMENT');
      assert.notStrictEqual(pushed.at(-1), own, 'the push did not reach the lease\'s own provision SDK');
      assert.strictEqual(pushed.at(-1), opened, 'it reached the one derived as the effect\'s scope opened');
    });
  } finally { await end(w); }
});

test('a deferred build\'s effect sends nothing before its gate is bound: the child\'s PATCH is refused, unsent, as a write under the effect', async () => {
  const w = await witness({ makers: { workflow }, workflow: 'deferred' });
  try {
    await w.built.withAttempt('attempt', async () => {
      const before = w.server.seen.length;
      await assert.rejects(portOf(w).effect(RECORD, (child) => child.raw.patchIfMatch(`${w.server.origin}/api/data/v9.2/workflows(${ROW})`, ACTIVE, 'W/"7"')),
        (e) => e.code === MISMATCH && /not bound to its managed binding store/.test(e.message), 'the PATCH is screened as the effect\'s write');
      assert.strictEqual(w.server.seen.length, before, 'nothing was sent');
    });
  } finally { await end(w); }
});

test('bindStore takes no store: an argument is refused and binds nothing; it binds the latched store, answers false when the build has no workflow gate, and a port kept past its lease refuses unsent', async () => {
  const off = await witness({ makers: { workflow } });
  try {
    let kept;
    await off.built.withAttempt('attempt', async () => {
      kept = portOf(off);
      assert.strictEqual(kept.bindStore(), false, 'a build whose workflow mode is off has no gate to bind');
      const store = Object.freeze({ snapshot: () => ({ envelope: { workflowEffects: [], attempts: [] } }) });
      for (const given of [store, undefined, null]) assert.throws(() => kept.bindStore(given), TypeError, 'a store handed to it is refused');
    });
    let ran = false;
    const before = off.server.seen.length;
    await assert.rejects(kept.effect(RECORD, () => { ran = true; }), (e) => e.code === 'lease-finished');
    assert.throws(() => kept.bindStore(), (e) => e.code === 'lease-finished');
    assert.strictEqual(ran, false, 'the refused work never ran');
    assert.strictEqual(off.server.seen.length, before, 'nothing was sent');
  } finally { await end(off); }

  const deferred = await witness({ makers: { workflow }, workflow: 'deferred' });
  try {
    const opened = Object.freeze({ snapshot: () => ({ envelope: { workflowEffects: [], attempts: [] } }) });
    await deferred.built.withAttempt('attempt', async () => {
      const port = portOf(deferred);
      assert.throws(() => port.bindStore(opened), TypeError, 'the store the body opened is not bound');
      assert.throws(() => port.bindStore(), (e) => e.code === 'workflow-store-not-latched', 'with nothing latched there is nothing to bind');
      deferred.built.latchBindingGroups(Object.freeze({ store: opened }));
      assert.strictEqual(port.bindStore(), true, 'the latched store is bound');
    });
  } finally { await end(deferred); }
});

test('the root\'s own bind refuses a store as well: a maker that answers it as its bindStore cannot let a caller believe it bound a store it chose', async () => {
  const bare = (input) => Object.freeze({ effect: input.runEffect, bindStore: input.bindLatchedWorkflow });
  const w = await witness({ makers: { workflow: bare }, workflow: 'deferred' });
  try {
    const opened = Object.freeze({ snapshot: () => ({ envelope: { workflowEffects: [], attempts: [] } }) });
    await w.built.withAttempt('attempt', async () => {
      const port = portOf(w);
      w.built.latchBindingGroups(Object.freeze({ store: opened }));
      for (const given of [opened, undefined, null]) assert.throws(() => port.bindStore(given), TypeError, 'a store handed to it is refused');
      assert.strictEqual(port.bindStore(), true, 'the latched store is bound');
    });
  } finally { await end(w); }
});