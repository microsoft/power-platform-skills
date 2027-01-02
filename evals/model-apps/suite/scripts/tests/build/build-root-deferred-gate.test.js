'use strict'; // @test area=build layer=root kind=behaviour
// The build's one workflow effect gate (engine/gates/build-workflow-gate.js `createDeferredBuildGate`), driven through the real gate
// run: its connections' `decisions`, their screen at the admission and their recheck at the handoff (engine/gates/gate-run.js,
// final-leave.js), over the real HTTP client and the real store gate of the kit (engine/context/workflow-effect-gate.js).
//
// The gate is composed here by hand, on purpose: what is proved is the gate's own states and its use by a run's connections. Its
// production composition — one gate for every Dataverse session of the build's run transport (engine/transport/run-transport.js
// `takeGate`), latched by the build write root's owner — is proved over the real root in build-write-root.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createDeferredBuildGate, WORKFLOW_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-workflow-gate.js');
const { createGateRun } = require('../../../../../../plugins/model-apps/engine/gates/gate-run.js');
const { createHttpClient } = require('../../../../../../plugins/model-apps/engine/transport/http-client.js');
const { createWorkflowEffectKit } = require('../../../../../../plugins/model-apps/engine/context/workflow-effect-gate.js');
const { canonicalJson } = require('../../../../../../plugins/model-apps/engine/contract/canonical.js');
const { nodeUrlFacts } = require('../../../engine/tests/helpers/node-url-facts.js');
const { dataverseOrigin } = require('../../../../../../plugins/model-apps/scripts/host/dataverse-origin.js');
const { createDeferredWorkflowGate } = require('../../../../../../plugins/model-apps/scripts/host/deferred-workflow-gate.js');
const { runWithWorkflowEffect } = require('../../../../../../plugins/model-apps/scripts/host/workflow-effect-context.js');
const S = require('../helpers/request-scope-scenarios.js');

const TOKEN = 'test-token-0123456789abcdefghijklmnopqrstuvwxyz';
const MISMATCH = 'managed-workflow-effect-mismatch';
const utf8 = (raw) => (raw === null || raw === undefined ? '' : typeof raw === 'string' ? raw
  : ArrayBuffer.isView(raw) ? Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('utf8') : String(raw));
const kit = createWorkflowEffectKit({
  sha256Hex: (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex'),
  newToken: () => crypto.randomUUID(),
  decodeText: utf8,
  pathnameOf: (url) => { try { return new URL(url, S.ORG).pathname; } catch { return null; } },
});
const sha256Of = (body) => crypto.createHash('sha256').update(canonicalJson(body), 'utf8').digest('hex');
const ROW_A = `${S.API}/workflows(${S.ROW_A})`;
const outcome = async (p) => { try { await p; return 'ok'; } catch (e) { return `${e.code}: ${e.message}`; } };
const unsent = (row) => `${MISMATCH}: a PATCH of a workflow was not sent: an earlier change of workflow ${row} may have been sent and is not yet confirmed`;
const unbound = `${MISMATCH}: the body of businessRules "r1" was not sent: the build's workflow effect gate is not bound to its managed binding store`;

// The store gate the build gate binds to: the kit's, with no ambient fallback, counting how often it is made.
function maker() {
  const made = [];
  return { made, makeGate: (store) => { made.push(store); return kit.createWorkflowEffectGate({ store }); } };
}
// The effect store of request-scope-scenarios.js with its snapshot reads counted; `uncertain` marks its effect's row as a
// change that may have been sent and is not yet confirmed.
function storeOf({ uncertain = false } = {}) {
  const f = S.fakeEffectStore(sha256Of);
  if (uncertain) { f.effect.state = 'unconfirmed'; f.effect.dispatchToken = 'earlier'; }
  const reads = { n: 0 };
  const store = { ...f.store, snapshot: () => { reads.n += 1; return f.store.snapshot(); } };
  return { ...f, store, reads };
}

// One gate run whose every connection (`roles`) is made with the SAME build gate, each fenced over one socket that records its
// handoffs; `wrap` may hold a request above the fence, after its admission and before its handoff.
function world(gate, { roles = ['dataverse'], wrap = (r) => r } = {}) {
  const handoffs = [];
  const socket = async (req) => { handoffs.push(`${req.method} ${new URL(req.url).pathname}`); return { statusCode: 204, headers: {}, body: '' }; };
  const run = createGateRun();
  const clients = {};
  for (const role of roles) {
    const connection = run.connection(role);
    const fence = connection.fence(socket);
    clients[role] = createHttpClient(S.ORG, {
      getToken: () => TOKEN, request: wrap(fence), sleep: async () => {}, random: () => 0, now: () => 0,
      url: { parse: nodeUrlFacts }, parseDate: Date.parse, dataverseOrigin, ...connection.decisions({ workflowEffectGate: gate }),
    });
  }
  return { run, root: run.views({ clients }), handoffs };
}

test('deferred build gate: today\'s stand-in cannot be a run connection\'s gate (it neither rechecks at the handoff nor reads an effect record); the build gate can', () => {
  assert.throws(() => createGateRun().connection('dataverse').decisions({ workflowEffectGate: createDeferredWorkflowGate() }), { name: 'TypeError' });
  const { gate } = createDeferredBuildGate(maker());
  assert.doesNotThrow(() => createGateRun().connection('dataverse').decisions({ workflowEffectGate: gate }));
  assert.throws(() => createDeferredBuildGate({}), { name: 'TypeError' });
});

test('deferred build gate: the mode is fixed once, before any request; a request before it is refused unsent', async () => {
  const { gate, latch } = createDeferredBuildGate(maker());
  const w = world(gate);
  assert.match(await outcome(w.root.dataverse.patch(`${S.API}/accounts(${S.ROW_B})`, { name: 'x' })), new RegExp(`^${WORKFLOW_CODES.modeUnset}: `));
  assert.throws(() => latch.bind(), { code: WORKFLOW_CODES.modeUnset });
  assert.throws(() => latch.mode('on'), { name: 'TypeError' });
  assert.equal(latch.state(), 'unset');
  latch.mode('deferred');
  assert.throws(() => latch.mode('off'), { code: WORKFLOW_CODES.modeFixed });
  assert.throws(() => latch.mode('deferred'), { code: WORKFLOW_CODES.modeFixed });
  assert.equal(latch.state(), 'unbound');
  assert.equal(await outcome(w.root.dataverse.patch(`${S.API}/accounts(${S.ROW_B})`, { name: 'x' })), 'ok');
  assert.deepEqual(w.handoffs, [`PATCH /api/data/v9.2/accounts(${S.ROW_B})`]);
});

test('deferred build gate: off passes every request, an explicit effect\'s included, as a build with no gate does; bind answers false and makes no gate', async () => {
  const m = maker();
  const { gate, latch } = createDeferredBuildGate(m);
  latch.mode('off');
  const f = storeOf({ uncertain: true });
  const w = world(gate);
  assert.equal(await outcome(w.root.dataverse.patch(ROW_A, { x: 1 })), 'ok');
  assert.equal(await w.root.withScope(w.run.workflowEffect(f.effect), (c) => outcome(c.dataverse.patch(ROW_A, f.body))), 'ok');
  latch.latch({ store: f.store });
  assert.equal(latch.bind(), false);
  assert.equal(latch.state(), 'off');
  assert.equal(gate.effectRecord(f.effect.token), null);
  assert.deepEqual([w.handoffs.length, m.made.length, f.reads.n], [2, 0, 0]);
});

test('deferred build gate: unbound, a mutation inside an explicit effect is refused unsent and every other request passes; no store is read and the ambient context is never asked', async () => {
  const { gate, latch } = createDeferredBuildGate(maker());
  latch.mode('deferred');
  const f = storeOf({ uncertain: true });
  latch.latch({ store: f.store });
  const w = world(gate);
  const inScope = await w.root.withScope(w.run.workflowEffect(f.effect), async (c) => [
    await outcome(c.dataverse.patch(ROW_A, f.body)),
    await outcome(c.dataverse.get(ROW_A)),
  ]);
  assert.deepEqual(inScope, [unbound, 'ok']);
  assert.equal(await outcome(w.root.dataverse.patch(ROW_A, { x: 1 })), 'ok', 'outside an effect: passes, even for a row the latched store holds uncertain');
  // No ambient context is left to open around an unscoped write: opening one refuses before the call runs. The effect's own
  // write sent without a scope is outside every effect, so the build gate passes it, and the library's stand-in, asked the
  // same, passes it too; only the effect a request's scope carries is refused.
  assert.equal(await Promise.resolve().then(() => runWithWorkflowEffect(f.effect, () => assert.fail('ran'))).then(() => 'ok', (e) => e.code), 'RUN_SCOPE_MISSING');
  assert.equal(await outcome(w.root.dataverse.patch(ROW_A, f.body)), 'ok');
  assert.equal(createDeferredWorkflowGate().screen({ method: 'PATCH', url: ROW_A, body: f.body }), null);
  assert.throws(() => createDeferredWorkflowGate().screen({ method: 'PATCH', url: ROW_A, body: f.body, scope: { workflowEffect: { effect: f.effect } } }), { code: MISMATCH });
  assert.equal(gate.effectRecord(f.effect.token), null);
  assert.deepEqual(w.handoffs, [`GET /api/data/v9.2/workflows(${S.ROW_A})`, `PATCH /api/data/v9.2/workflows(${S.ROW_A})`, `PATCH /api/data/v9.2/workflows(${S.ROW_A})`]);
  assert.equal(f.reads.n, 0, 'unbound, the gate reads no store');
});

test('deferred build gate: bind needs the owner\'s latch; it binds once, to that one store, and the latch is one-shot', () => {
  const m = maker();
  const { latch } = createDeferredBuildGate(m);
  latch.mode('deferred');
  assert.throws(() => latch.bind(), { code: WORKFLOW_CODES.notLatched }, 'a store opened outside the owner is never bound');
  assert.throws(() => latch.latch({}), { name: 'TypeError' });
  assert.throws(() => latch.latch(null), { name: 'TypeError' });
  const first = storeOf();
  latch.latch({ store: first.store });
  assert.throws(() => latch.latch({ store: storeOf().store }), { code: WORKFLOW_CODES.latched });
  assert.throws(() => latch.latch({ store: first.store }), { code: WORKFLOW_CODES.latched });
  assert.equal(latch.bind(), true);
  assert.equal(latch.bind(), true);
  assert.equal(latch.state(), 'bound');
  assert.deepEqual(m.made, [first.store], 'one gate, made once, over the latched store');
  const bad = createDeferredBuildGate({ makeGate: () => ({ screen() {} }) });
  bad.latch.mode('deferred');
  bad.latch.latch({ store: first.store });
  assert.throws(() => bad.latch.bind(), { name: 'TypeError' });
  assert.equal(bad.latch.state(), 'unbound');
});

test('deferred build gate: bound, it is the store\'s gate — the effect\'s one write leaves and is marked, a second is refused, its record is read', async () => {
  const { gate, latch } = createDeferredBuildGate(maker());
  latch.mode('deferred');
  const f = storeOf();
  latch.latch({ store: f.store });
  latch.bind();
  const w = world(gate);
  const out = await w.root.withScope(w.run.workflowEffect(f.effect), async (c) => [
    await outcome(c.dataverse.patch(ROW_A, f.body)),
    await outcome(c.dataverse.patch(ROW_A, f.body)),
  ]);
  assert.equal(out[0], 'ok');
  assert.match(out[1], new RegExp(`^${MISMATCH}: `));
  assert.deepEqual(w.handoffs, [`PATCH /api/data/v9.2/workflows(${S.ROW_A})`]);
  assert.deepEqual(f.marks, ['dispatching effect-1']);
  assert.equal(gate.effectRecord(f.effect.token).state, 'dispatching');
  assert.equal(gate.effectRecord('no-such-token'), null);
});

// The bind falls between a request's admission (screened unbound: passed) and its handoff: the handoff's recheck is the bound
// gate's, so an unscoped write of a row the store holds uncertain leaves nothing. Controls: with no bind in between it leaves;
// bound before it is made, the screen refuses it.
test('deferred build gate: a write admitted unbound and handed off after the bind is rechecked by the bound gate — nothing arrives (controls: no bind, it leaves; bound first, refused at the screen)', async () => {
  for (const when of ['between', 'never', 'before']) {
    const { gate, latch } = createDeferredBuildGate(maker());
    latch.mode('deferred');
    const f = storeOf({ uncertain: true });
    latch.latch({ store: f.store });
    if (when === 'before') latch.bind();
    const between = S.deferred();
    const go = S.deferred();
    const w = world(gate, { wrap: (fence) => (req) => { between.resolve(); return go.promise.then(() => fence(req)); } });
    const sent = outcome(w.root.dataverse.patch(ROW_A, { x: 1 }));
    if (when !== 'before') await between.promise;
    if (when === 'between') assert.equal(latch.bind(), true);
    go.resolve();
    const out = await sent;
    assert.equal(out, when === 'never' ? 'ok' : unsent(S.ROW_A), when);
    assert.equal(w.handoffs.length, when === 'never' ? 1 : 0, when);
  }
});

test('deferred build gate: one gate for every Dataverse connection of the run — one bind reaches them all', async () => {
  const { gate, latch } = createDeferredBuildGate(maker());
  latch.mode('deferred');
  const f = storeOf({ uncertain: true });
  latch.latch({ store: f.store });
  const roles = ['dataverse', 'command-state', 'translation-export'];
  const w = world(gate, { roles });
  for (const role of roles) assert.equal(await outcome(w.root[role].patch(ROW_A, { x: 1 })), 'ok', `${role}, unbound`);
  latch.bind();
  for (const role of roles) assert.equal(await outcome(w.root[role].patch(ROW_A, { x: 1 })), unsent(S.ROW_A), `${role}, bound`);
  assert.equal(w.handoffs.length, roles.length);
});

test('the latch and the bind are one-shot even when re-entered: a latch from inside the store getter, and a bind from inside makeGate, are refused; the first store is kept and one gate is made; a latch whose read throws latches nothing', () => {
  const first = storeOf();
  const second = storeOf();
  const m = maker();
  const inner = [];
  let build = null;
  const makeGate = (store) => {
    try { build.latch.bind(); inner.push('bound'); } catch (e) { inner.push(e.code); }
    return m.makeGate(store);
  };
  build = createDeferredBuildGate({ makeGate });
  build.latch.mode('deferred');
  assert.throws(() => build.latch.latch({ get store() { throw Object.assign(new Error('unreadable'), { code: 'groups-unreadable' }); } }), (e) => e.code === 'groups-unreadable');
  build.latch.latch({
    get store() {
      try { build.latch.latch({ store: second.store }); inner.push('latched'); } catch (e) { inner.push(e.code); }
      return first.store;
    },
  });
  assert.equal(build.latch.bind(), true);
  assert.deepEqual(inner, [WORKFLOW_CODES.latched, WORKFLOW_CODES.binding], 'each re-entrant call was refused');
  assert.equal(m.made.length, 1, 'one gate was made');
  assert.equal(m.made[0], first.store, 'over the first store');
  assert.equal(build.latch.state(), 'bound');
});

test('the engine factory refuses a null or missing host with its own message, not a destructuring error', () => {
  const { createDeferredWorkflowGate: engineFactory } = require('../../../../../../plugins/model-apps/engine/gates/deferred-workflow-gate.js');
  for (const host of [null, undefined, {}]) {
    assert.throws(() => engineFactory(host), { name: 'TypeError', message: 'createDeferredWorkflowGate: makeGate({ store }) is required' });
  }
});