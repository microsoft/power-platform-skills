'use strict'; // @test area=hosts layer=root kind=behaviour
// A build's write root (engine/gates/write-root.js `createBuildWriteRoot`): the ordinary write root's parts without an effect
// store, over a transport whose ONE deferred workflow effect gate (engine/gates/build-workflow-gate.js) screens every Dataverse
// connection, and the latch its owner holds beside it. Driven over the evidenced Node port and a loopback server, so what is
// counted is what arrived. The fixed constructors keep their parts: an ordinary root handed a holder-shaped store is screened
// against it as a store, as today.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { WORKFLOW_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-workflow-gate.js');
const { WRITE_ROOT_CODES } = require('../../../../../../plugins/model-apps/engine/gates/write-root.js');
const { canonicalJson } = require('../../../../../../plugins/model-apps/engine/contract/canonical.js');
const { evidencedRoot, evidencedBuildRoot, serve } = require('../helpers/write-root-probe.js');
const S = require('../helpers/request-scope-scenarios.js');

const TOKEN = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.build-write-root';
const MISMATCH = 'managed-workflow-effect-mismatch';
const sources = () => ({ dataverse: { audience: 'dataverse', getToken: () => TOKEN } });
const sha256Of = (body) => crypto.createHash('sha256').update(canonicalJson(body), 'utf8').digest('hex');
const outcome = (p) => Promise.resolve(p).then(() => 'ok', (e) => (e && e.code) || (e && e.message) || String(e));

// The effect store of request-scope-scenarios.js with its snapshot reads counted; `uncertain` marks its effect's row as a change
// that may have been sent and is not yet confirmed.
function storeOf({ uncertain = false } = {}) {
  const f = S.fakeEffectStore(sha256Of);
  if (uncertain) { f.effect.state = 'unconfirmed'; f.effect.dispatchToken = 'earlier'; }
  const reads = { n: 0 };
  const store = { ...f.store, snapshot: () => { reads.n += 1; return f.store.snapshot(); } };
  return { ...f, store, reads };
}

async function org() {
  const server = await serve((s) => (s.method === 'GET' ? { status: 200, body: { value: [] } } : { status: 204 }));
  const row = `${server.origin}/api/data/v9.2/workflows(${S.ROW_A})`;
  const writes = () => server.seen.filter((s) => s.method !== 'GET').length;
  return { ...server, row, writes };
}

// The build root, its mode set and its Dataverse client connected, with a view to scope requests under.
function built(server, mode) {
  const b = evidencedBuildRoot(server.origin, sources()).make();
  if (mode) b.workflow.mode(mode);
  b.root.connect('dataverse');
  return { ...b, top: b.root.views() };
}
const inEffect = (b, f, fn) => b.top.withScope(b.root.run.workflowEffect(f.effect), fn);

test('a build write root takes the ordinary parts but an effect store: an own effects key is refused by its presence, never read, and leaves the evidence unbound', async () => {
  const server = await org();
  try {
    let read = 0;
    const probe = evidencedBuildRoot(server.origin, sources());
    for (const define of [
      (p) => Object.defineProperty(p, 'effects', { get() { read += 1; return storeOf().store; }, enumerable: false }),
      (p) => Object.defineProperty(p, 'effects', { get() { read += 1; return storeOf().store; }, enumerable: true }),
      (p) => Object.assign(p, { effects: undefined }),
    ]) {
      assert.throws(() => probe.make(define({ ...probe.parts })), { name: 'TypeError', message: /effects/ });
    }
    assert.equal(read, 0, 'the refused key was never read');
    // A store on the prototype is not an own part: it is not taken, and the root it makes screens nothing until bound.
    const b = probe.make(Object.assign(Object.create({ effects: storeOf({ uncertain: true }).store }), probe.parts));
    b.workflow.mode('deferred');
    b.root.connect('dataverse');
    assert.equal(await outcome(b.root.views().dataverse.patch(server.row, { x: 1 })), 'ok', 'the evidence was still unbound for the root made after the refusals');
    assert.equal(server.writes(), 1);
    await b.root.end();
  } finally {
    await server.close();
  }
});

test('a build write root answers a frozen façade of the root and its workflow latch; the root carries nothing of the latch', async () => {
  const server = await org();
  try {
    const b = evidencedBuildRoot(server.origin, sources()).make();
    assert.ok(Object.isFrozen(b) && Object.isFrozen(b.root) && Object.isFrozen(b.workflow));
    assert.deepEqual(Reflect.ownKeys(b), ['root', 'workflow']);
    assert.deepEqual(Reflect.ownKeys(b.workflow).sort(), ['bind', 'latch', 'mode', 'state']);
    const ordinary = evidencedRoot(server.origin, sources());
    assert.deepEqual(Reflect.ownKeys(b.root).sort(), Reflect.ownKeys(ordinary).sort(), 'the members of an ordinary write root, no more');
    for (const value of Object.values(b.root)) assert.ok(value !== b.workflow && !Object.values(b.workflow).includes(value));
    assert.equal(b.workflow.state(), 'unset');
    await Promise.all([b.root.end(), ordinary.end()]);
  } finally {
    await server.close();
  }
});

test('a build write root\'s workflow mode is fixed once, before its first connection: a later mode is refused, and with no mode nothing is sent', async () => {
  const server = await org();
  try {
    const early = built(server, 'deferred');
    assert.throws(() => early.workflow.mode('off'), { code: WORKFLOW_CODES.modeFixed });
    const late = built(server, null);
    assert.throws(() => late.workflow.mode('deferred'), { code: WORKFLOW_CODES.modeFixed }, 'a mode after the first connection');
    assert.equal(late.workflow.state(), 'unset');
    assert.equal(await outcome(late.top.dataverse.patch(server.row, { x: 1 })), WORKFLOW_CODES.modeUnset);
    assert.equal(await outcome(late.top.dataverse.get(server.row)), WORKFLOW_CODES.modeUnset);
    assert.equal(server.seen.length, 0, 'nothing arrived');
    await Promise.all([early.root.end(), late.root.end()]);
  } finally {
    await server.close();
  }
});

test('off: the build root passes every request, an explicit effect\'s mutation included, as a build with no gate does; bind answers false and no store is read', async () => {
  const server = await org();
  try {
    const b = built(server, 'off');
    const f = storeOf({ uncertain: true });
    assert.equal(await inEffect(b, f, (v) => outcome(v.dataverse.patch(server.row, f.body))), 'ok');
    assert.equal(await outcome(b.top.dataverse.patch(server.row, { x: 1 })), 'ok');
    b.workflow.latch({ store: f.store });
    assert.equal(b.workflow.bind(), false);
    assert.equal(b.workflow.state(), 'off');
    assert.deepEqual([server.writes(), f.reads.n], [2, 0]);
    await b.root.end();
  } finally {
    await server.close();
  }
});

test('unbound: the build root passes every write outside an effect and every read; a mutation inside an explicit effect is refused unsent, and no store is read', async () => {
  const server = await org();
  try {
    const b = built(server, 'deferred');
    const f = storeOf({ uncertain: true });
    b.workflow.latch({ store: f.store });
    assert.equal(b.workflow.state(), 'unbound');
    const inScope = await inEffect(b, f, async (v) => [await outcome(v.dataverse.patch(server.row, f.body)), await outcome(v.dataverse.get(server.row))]);
    assert.deepEqual(inScope, [MISMATCH, 'ok']);
    assert.equal(server.writes(), 0, 'the refused mutation never arrived');
    assert.equal(await outcome(b.top.dataverse.patch(server.row, { x: 1 })), 'ok', 'outside an effect it passes, even for a row the latched store holds uncertain');
    assert.deepEqual([server.writes(), f.reads.n], [1, 0]);
    await b.root.end();
  } finally {
    await server.close();
  }
});

test('bound: the build root is screened by the latched store\'s gate — the effect\'s one write leaves and is marked, a second is refused; a second bind is a no-op and another store is refused', async () => {
  const server = await org();
  try {
    const b = built(server, 'deferred');
    const f = storeOf();
    b.workflow.latch({ store: f.store });
    assert.equal(b.workflow.bind(), true);
    assert.equal(b.workflow.bind(), true, 'the same store again: no-op');
    assert.throws(() => b.workflow.latch({ store: storeOf().store }), { code: WORKFLOW_CODES.latched }, 'another store');
    assert.equal(b.workflow.state(), 'bound');
    const out = await inEffect(b, f, async (v) => [await outcome(v.dataverse.patch(server.row, f.body)), await outcome(v.dataverse.patch(server.row, f.body))]);
    assert.deepEqual(out, ['ok', MISMATCH]);
    assert.equal(server.writes(), 1);
    assert.deepEqual(f.marks.slice(0, 1), ['dispatching effect-1']);
    await b.root.end();
  } finally {
    await server.close();
  }
});

// A run host that makes its managed settlements from its own ports (engine/build/run-settlements.js) hands its transport their ONE
// effect kit's gates (`effectGates`), so the build's workflow writes are screened by the kit the run's effect context is made over,
// never by a second kit the transport would make of its own; the answers are the ones its own kit gives (the bound test above).
test('bound over the run host\'s one effect kit: a build root handed the run settlements\' gates is screened by them, and answers as with its own kit', async () => {
  const server = await org();
  try {
    const { createRunSettlements } = require('../../../../../../plugins/model-apps/engine/build/run-settlements.js');
    const { createMemoryWriterPorts } = require('../helpers/memory-writer-ports.js');
    const memory = createMemoryWriterPorts();
    const settlements = createRunSettlements({ clock: memory.ports.clock, entropy: memory.ports.entropy, url: memory.ports.url, hash: memory.ports.hash, redact: (x) => x });
    let asked = 0;
    const effectGates = { createRunWorkflowEffectGate(options) { asked += 1; return settlements.effectGates.createRunWorkflowEffectGate(options); } };
    const probe = evidencedBuildRoot(server.origin, sources());
    const b = probe.make({ ...probe.parts, transport: { ...probe.parts.transport, effectGates } });
    b.workflow.mode('deferred');
    b.root.connect('dataverse');
    const f = storeOf();
    b.workflow.latch({ store: f.store });
    assert.equal(b.workflow.bind(), true);
    assert.equal(asked, 1, 'the build\'s one gate was made from the run host\'s kit');
    const top = b.root.views();
    const out = await top.withScope(b.root.run.workflowEffect(f.effect), async (v) => [await outcome(v.dataverse.patch(server.row, f.body)), await outcome(v.dataverse.patch(server.row, f.body))]);
    assert.deepEqual(out, ['ok', MISMATCH]);
    assert.equal(server.writes(), 1);
    assert.deepEqual(f.marks.slice(0, 1), ['dispatching effect-1']);
    assert.equal(asked, 1);
    await b.root.end();
    for (const odd of [{}, { createRunWorkflowEffectGate: 1 }, null]) {
      assert.throws(() => probe.make({ ...probe.parts, transport: { ...probe.parts.transport, effectGates: odd } }), { name: 'TypeError', message: /effectGates\.createRunWorkflowEffectGate/ }, String(odd));
    }
  } finally {
    await server.close();
  }
});

test('an ordinary write root handed a holder-shaped store is screened against it as a store, as today: none of its latch members is called', async () => {
  const server = await org();
  try {
    const f = storeOf({ uncertain: true });
    const called = [];
    const holder = { snapshot: f.store.snapshot };
    for (const name of ['mode', 'latch', 'bind', 'state', 'gate']) holder[name] = () => { called.push(name); return 'bound'; };
    const root = evidencedRoot(server.origin, sources(), {}, holder);
    root.connect('dataverse');
    assert.equal(await outcome(root.views().dataverse.patch(server.row, { x: 1 })), MISMATCH, 'the uncertain row is refused by the store\'s gate');
    assert.deepEqual([server.writes(), called], [0, []]);
    await root.end();
    const noSnapshot = { ...holder };
    delete noSnapshot.snapshot;
    assert.throws(() => evidencedRoot(server.origin, sources(), {}, noSnapshot), { code: WRITE_ROOT_CODES.STORE_REQUIRED });
    assert.deepEqual(called, []);
  } finally {
    await server.close();
  }
});

// ---- the build transport: one gate for every Dataverse connection ----

const ACTION = '33333333-3333-4333-8333-333333333333';
// One request each Dataverse role sends, as its role allows it (roles.js): the requests differ, the gate screening them is one.
const ROLE_SENDS = Object.freeze({
  dataverse: (v, o, f) => v.dataverse.patch(`${o}/api/data/v9.2/workflows(${S.ROW_A})`, f.body),
  'command-state': (v, o) => v['command-state'].patch(`${o}/api/data/v9.2/appactions(${ACTION})`, { hidden: true }, { headers: { 'If-Match': 'W/"7"' } }),
  'translation-export': (v, o) => v['translation-export'].post(`${o}/api/data/v9.2/solutions/Microsoft.Dynamics.CRM.ExportTranslation`, { SolutionName: 'contoso' }),
});
const ROLES = Object.keys(ROLE_SENDS);
// A refusal told by its code and by which gate worded it: the deferred gate, unbound, says so; the store's gate does not.
const screened = (p) => Promise.resolve(p).then(() => 'ok', (e) => `${e && e.code}${/is not bound/.test(String(e && e.message)) ? ' (unbound)' : ''}`);

test('one gate screens every Dataverse connection of a build root, whatever its role: with no mode each sends nothing, unbound each refuses an effect\'s mutation as unbound, and one bind reaches them all', async () => {
  const server = await org();
  try {
    const unset = evidencedBuildRoot(server.origin, sources()).make();
    for (const role of ROLES) unset.root.connect(role);
    const top = unset.root.views();
    for (const role of ROLES) assert.equal(await screened(ROLE_SENDS[role](top, server.origin, storeOf())), WORKFLOW_CODES.modeUnset, role);

    const b = evidencedBuildRoot(server.origin, sources()).make();
    b.workflow.mode('deferred');
    for (const role of ROLES) b.root.connect(role);
    const view = b.root.views();
    const f = storeOf();
    b.workflow.latch({ store: f.store });
    const inScope = () => Promise.all(ROLES.map((role) => view.withScope(b.root.run.workflowEffect(f.effect), (v) => screened(ROLE_SENDS[role](v, server.origin, { body: { name: 'not the effect\'s body' } })))));
    assert.deepEqual(await inScope(), ROLES.map(() => `${MISMATCH} (unbound)`));
    assert.equal(b.workflow.bind(), true);
    assert.deepEqual(await inScope(), ROLES.map(() => MISMATCH), 'each role is now screened by the store\'s gate');
    assert.equal(f.reads.n > 0, true, 'the bound gate read the latched store');
    assert.equal(server.seen.length, 0, 'nothing arrived');
    await Promise.all([unset.root.end(), b.root.end()]);
  } finally {
    await server.close();
  }
});

// The bind falls inside a write's hand-off: after its screen admitted it unbound, before the gate's recheck — the latest point it
// can fall (a dispatch observer, the run's own code, runs there). The recheck is the bound gate's, so an unscoped write of a row the
// store holds uncertain leaves nothing. Controls: with no bind it arrives; bound first, the screen refuses it.
test('a build root\'s write admitted unbound and handed off after the bind is rechecked by the bound gate: nothing arrives (controls: no bind, it arrives; bound first, refused at the screen)', async () => {
  for (const when of ['between', 'never', 'before']) {
    const server = await org();
    try {
      const f = storeOf({ uncertain: true });
      const seen = [];
      let b = null;
      const observe = () => {
        seen.push('handoff');
        if (when === 'between') b.workflow.bind();
      };
      const probe = evidencedBuildRoot(server.origin, sources());
      b = probe.make({ ...probe.parts, transport: { ...probe.parts.transport, onDispatch: [observe] } });
      b.workflow.mode('deferred');
      b.workflow.latch({ store: f.store });
      if (when === 'before') b.workflow.bind();
      b.root.connect('dataverse');
      const out = await outcome(b.root.views().dataverse.patch(server.row, { x: 1 }));
      assert.equal(out, when === 'never' ? 'ok' : MISMATCH, when);
      assert.deepEqual([server.writes(), seen.length], when === 'never' ? [1, 1] : when === 'between' ? [0, 1] : [0, 0], when);
      await b.root.end();
    } finally {
      await server.close();
    }
  }
});

test('the fixed openers take no gate and the build opener no store: a gate handed to an ordinary or a teardown write connection, or a store to a build one, is never read', async () => {
  const { transportOver } = require('../helpers/write-root-probe.js');
  const { createWriteTransport, createTeardownWriteTransport, createBuildWriteTransport } = require('../../../../../../plugins/model-apps/engine/transport/run-transport.js');
  const { evidencedEngineHttp } = require('../../../../../../plugins/model-apps/scripts/host/node-transport.js');
  const { createDeferredBuildGate } = require('../../../../../../plugins/model-apps/engine/gates/build-workflow-gate.js');
  const origin = 'https://contoso.crm.dynamics.com';
  const parts = () => ({ ...transportOver(origin, evidencedEngineHttp(origin, { identity: () => null, read: () => ({ token: null }) }).port), getToken: () => TOKEN });
  let reads = 0;
  const holding = (key, base) => Object.defineProperty({ ...base }, key, { get() { reads += 1; return createDeferredBuildGate({ makeGate: () => null }).gate; }, enumerable: true });
  const options = () => ({ admitSend: () => {}, report: () => {} });
  // Each fixed opener takes its write in full and goes on to the session (which then wants its gate run's connection): the key was passed over.
  const fixed = [
    () => createWriteTransport(parts()).openWriteSession(options(), holding('gate', { role: 'dataverse', effects: storeOf().store })),
    () => createTeardownWriteTransport(parts()).openWriteSession(options(), holding('gate', { role: 'dataverse' })),
  ];
  for (const open of fixed) assert.throws(open, /is a gated (session|one); give the gate too/);
  const build = createBuildWriteTransport(parts(), (makeGate) => createDeferredBuildGate({ makeGate }).gate);
  assert.throws(() => build.openWriteSession(options(), holding('effects', { role: 'dataverse' })), /takes no effects/);
  assert.equal(reads, 0);
});

test('a build transport takes, at construction, the workflow effect gate its factory answers — anything else is refused, and its sessions open by the build opener alone', () => {
  const { createBuildWriteTransport } = require('../../../../../../plugins/model-apps/engine/transport/run-transport.js');
  const { transportOver } = require('../helpers/write-root-probe.js');
  const { evidencedEngineHttp } = require('../../../../../../plugins/model-apps/scripts/host/node-transport.js');
  const { createDeferredBuildGate } = require('../../../../../../plugins/model-apps/engine/gates/build-workflow-gate.js');
  const origin = 'https://contoso.crm.dynamics.com';
  const parts = () => ({ ...transportOver(origin, evidencedEngineHttp(origin, { identity: () => null, read: () => ({ token: null }) }).port), getToken: () => TOKEN });
  const fns = { screen: () => null, recheck: () => undefined, effectRecord: () => null };
  for (const answer of [null, undefined, 'gate', {}, { ...fns, effectRecord: 1 }, { screen: fns.screen, recheck: fns.recheck }]) {
    assert.throws(() => createBuildWriteTransport(parts(), () => answer), /deferGate must answer the build's workflow effect gate/, String(answer && Object.keys(answer)));
  }
  const build = createBuildWriteTransport(parts(), (makeGate) => createDeferredBuildGate({ makeGate }).gate);
  assert.throws(() => build.openWriteSession({ admitSend: () => {}, report: () => {} }, { role: 'dataverse', effects: storeOf().store }), /takes no effects/);
});
