'use strict'; // @test area=build layer=unit kind=behaviour
// Which selections a lease's publication answers. A selection is an opaque key the trusted workspace code mints; the lease's
// publication answers it only once that code has REGISTERED it, through a workspace coordinator the lease opened for one purpose,
// operation and base: the base's own SDK first (the source workspace), then at most one workspace made from it (the isolated
// one), which replaces the source. Everything else is refused unread: a copy, another lease's key, or an object the selector has
// never been told of is never registered by being presented, so no dispatch is made for it, no owner take is spent on it and no
// trap of it runs. A coordinator's close (its scope's exit) and the lease's retirement revoke what it registered.

require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createLeasePublication } = require('../../../../../../plugins/model-apps/engine/build/apply-lease-ports.js');
const { TERMINAL_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { createWriteRoot } = require('../../../../../../plugins/model-apps/engine/gates/write-root.js');
const { createMemoryHost } = require('../../../engine/tests/helpers/memory-host.js');
const { offerBinding } = require('../../../engine/tests/helpers/offer-binding.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const D = require('../helpers/gate-pairs-dispatch.js');
const S = require('../helpers/request-scope-scenarios.js');
const { witness, failure } = require('../helpers/build-root-witness.js');
const { createDryOpener } = require('../../../../../../plugins/model-apps/engine/build/dry-opener.js');
const { inLeasePublication } = require('../helpers/lease-publication-host.js');
const { DISPATCH_CODES: C } = require('../../../../../../plugins/model-apps/engine/gates/build-dispatch.js');

const REFUSED = { code: TERMINAL_CODES.REFUSED };
const mint = () => Object.freeze(Object.create(null));
// The lease's two bases as the coordinator verifies them: by identity only, so plain frozen objects stand in for the SDKs.
const BASES = Object.freeze({ provision: Object.freeze({ name: 'provision' }), sdk: Object.freeze({ name: 'sdk' }) });

// An object every trap of which is counted: a refusal that reads its selection would show here.
function trapped() {
  const box = { traps: 0 };
  const count = () => { box.traps += 1; };
  box.proxy = new Proxy(mint(), {
    get: (t, k, r) => { count(); return Reflect.get(t, k, r); }, has: (t, k) => { count(); return Reflect.has(t, k); },
    ownKeys: (t) => { count(); return Reflect.ownKeys(t); }, getOwnPropertyDescriptor: (t, k) => { count(); return Reflect.getOwnPropertyDescriptor(t, k); },
    getPrototypeOf: (t) => { count(); return Reflect.getPrototypeOf(t); },
  });
  return box;
}

// Lease publications over one write root on the memory host, each taken for the lease's own view, with a count of how many
// times a dispatch was made (each dispatch reads the latched store once, when it is made).
async function inLease(fn) {
  const barrier = createPublicationBarrier();
  const host = createMemoryHost({ credentials: 'engine' });
  const binding = offerBinding();
  const port = { ...host.ports.http, send: (call) => { binding.offerOf(call); return host.ports.http.send(call); } };
  const transport = {
    http: port, clock: host.ports.clock, entropy: host.ports.entropy, url: host.ports.url, cancel: host.ports.cancel,
    dataverseOrigin: (text) => (text.replace(/\/+$/, '') === S.ORG ? S.ORG : null),
    target: S.ORG, makeError: (code, message) => Object.assign(new Error(message), { code }), deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024,
  };
  const evidence = { covers: (h) => h === port, attempts: () => [], offers: binding.offers };
  const effects = Object.freeze({ snapshot: () => ({ envelope: { workflowEffects: [], attempts: [] } }) });
  const root = createWriteRoot({ transport, evidence, effects, dispatch: D.D_KIT, sources: { dataverse: { audience: 'dataverse', getToken: () => 'selection-token-0123456789abcdef' } }, barrier });
  root.connect('dataverse');
  const latched = D.fakeStore([]);
  await root.views().withScope(root.run.attempt(), (view) => {
    const made = { dispatches: 0, live: true };
    const open = (extra = {}) => createLeasePublication({ run: root.run, store: () => { made.dispatches += 1; return latched; }, live: () => made.live, barrier, from: view, bases: BASES, ...extra });
    return fn(open, made, latched);
  });
  assert.equal((await root.end()).status, 'ok');
}

// The source selection of a fresh coordinator: its base's own SDK, registered under a key the caller minted.
const sourceOf = (lp, base = 'provision') => {
  const coordinator = lp.workspaces({ purpose: 'dashboard', operation: 'receipt', base });
  const sel = mint();
  coordinator.register(sel, BASES[base]);
  return { coordinator, sel };
};

test('a copy, another lease\'s key or an object never registered is refused unread: no dispatch made, no take spent', async () => {
  await inLease(async (open, made) => {
    const lp = open();
    const other = open();
    const { sel } = sourceOf(lp);
    const { sel: foreign } = sourceOf(other);
    const arbitrary = trapped();
    const copy = trapped();
    for (const [what, key] of [['an object never registered', arbitrary.proxy], ['a copy of a registered key', copy.proxy], ['another lease\'s key', foreign], ['a copy', { ...sel }]]) {
      assert.throws(() => lp.publication(key), REFUSED, what);
      assert.throws(() => lp.takeOwner(lp.publication, key), REFUSED, what);
      assert.throws(() => lp.publication(key), REFUSED, `${what}, presented again: first sight registered nothing`);
    }
    assert.deepEqual([arbitrary.traps, copy.traps, made.dispatches], [0, 0, 0], 'nothing read, no dispatch made');
    const port = lp.publication(sel);
    assert.equal(made.dispatches, 1);
    const owner = lp.takeOwner(lp.publication, sel);
    assert.deepEqual(Reflect.ownKeys(owner).sort(), ['commit', 'endCommitted', 'membership', 'window'], 'the refused takes spent nothing');
    assert.equal(made.dispatches, 1, 'the producer and the owner of one selection share one dispatch');
    assert.equal(lp.publication(sel), port);
    assert.throws(() => other.takeOwner(other.publication, sel), REFUSED, 'a key is its own lease\'s only');
    assert.ok(Object.isFrozen(lp.publication) && lp.publication.length === 1, 'the selector is still a frozen unary function');
  });
});

test('a coordinator registers its base\'s own SDK first, then at most one isolated workspace, which revokes the source', async () => {
  await inLease(async (open) => {
    const lp = open();
    const coordinator = lp.workspaces({ purpose: 'dashboard', operation: 'receipt', base: 'provision' });
    assert.ok(Object.isFrozen(coordinator));
    assert.deepEqual(Reflect.ownKeys(coordinator).sort(), ['close', 'register']);
    const source = mint();
    assert.throws(() => coordinator.register(source, BASES.sdk), REFUSED, 'the source is the coordinator\'s own base, not another');
    assert.throws(() => coordinator.register(source, Object.freeze({})), REFUSED, 'nor an SDK the caller picked');
    assert.throws(() => lp.publication(source), REFUSED, 'a refused registration registers nothing');
    coordinator.register(source, BASES.provision);
    const sourcePort = lp.publication(source);
    assert.throws(() => coordinator.register(source, Object.freeze({})), REFUSED, 'a key is registered once');
    assert.throws(() => lp.workspaces({ purpose: 'dashboard', operation: 'receipt', base: 'provision' }).register(source, BASES.provision), REFUSED, 'by one coordinator');
    const isolated = mint();
    coordinator.register(isolated, Object.freeze({ name: 'isolated' }));
    assert.notEqual(lp.publication(isolated), sourcePort, 'the isolated workspace has a dispatch of its own');
    assert.throws(() => lp.publication(source), REFUSED, 'and the source it replaced is revoked');
    assert.throws(() => lp.takeOwner(lp.publication, source), REFUSED);
    assert.throws(() => coordinator.register(mint(), Object.freeze({})), REFUSED, 'a scope isolates once');
    for (const bad of [{}, { purpose: 'dashboard', operation: 'receipt', base: 'other' }, { purpose: '', operation: 'receipt', base: 'provision' }, { purpose: 'dashboard', base: 'sdk' }]) {
      assert.throws(() => lp.workspaces(bad), { code: TERMINAL_CODES.NOT_COMPOSED }, JSON.stringify(bad));
    }
    assert.throws(() => coordinator.register('key', BASES.provision), { code: TERMINAL_CODES.NOT_COMPOSED }, 'a key is an object');
  });
});

test('a coordinator\'s close revokes what it registered; the lease\'s retirement revokes every selection and every coordinator', async () => {
  await inLease(async (open, made) => {
    const lp = open();
    const a = sourceOf(lp);
    const b = sourceOf(lp, 'sdk');
    const kept = lp.publication(b.sel);
    a.coordinator.close();
    assert.throws(() => lp.publication(a.sel), REFUSED, 'revoked at its scope\'s exit');
    assert.throws(() => a.coordinator.register(mint(), Object.freeze({})), REFUSED, 'a closed coordinator registers nothing');
    assert.equal(lp.publication(b.sel), kept, 'another scope\'s selection is untouched');
    made.live = false;
    assert.throws(() => lp.takeOwner(lp.publication, b.sel), { code: TERMINAL_CODES.LEASE }, 'no owner is taken once the lease is not live');
    made.live = true;
    assert.deepEqual(Reflect.ownKeys(lp.takeOwner(lp.publication, b.sel)).sort(), ['commit', 'endCommitted', 'membership', 'window'], 'and that refusal spent nothing');
    lp.retire();
    assert.throws(() => lp.publication(b.sel), REFUSED, 'revoked at the lease\'s end');
    assert.throws(() => b.coordinator.register(mint(), Object.freeze({})), REFUSED);
    assert.throws(() => lp.workspaces({ purpose: 'dashboard', operation: 'receipt', base: 'provision' }), REFUSED, 'no coordinator after the lease');
  });
});

test('the root registers through the coordinator opener in the sealer\'s lease record, and a lease\'s selections are revoked when it ends', async () => {
  const w = await witness();
  try {
    w.built.latchBindingGroups({ store: Object.freeze({ snapshot: () => ({}) }) });
    let sel;
    let publication;
    await w.built.withAttempt('attempt', async (lease) => {
      const { ref, ops } = w.counts.sealed.at(-1);
      publication = ops.publication;
      assert.ok(Object.isFrozen(ref.bound));
      const coordinator = ref.bound.workspaces({ purpose: 'dashboard', operation: 'receipt', base: 'provision' });
      sel = mint();
      assert.throws(() => publication(sel), REFUSED, 'unregistered');
      coordinator.register(sel, lease.provisionSdk);
      assert.equal(publication(sel).ready(), true);
      assert.equal(Object.hasOwn(ops, 'workspaces') || Object.values(ops).some((port) => port && Object.hasOwn(port, 'register')), false, 'no family is handed the registration channel');
    });
    assert.throws(() => publication(sel), REFUSED, 'revoked at the lease\'s end');
    await w.built.withAttempt('post', async () => {
      assert.throws(() => w.counts.sealed.at(-1).ops.publication(sel), REFUSED, 'and never another lease\'s');
    });
    assert.equal(w.server.seen.length, 0);
  } finally {
    await w.built.settle({ r: { ok: true }, thrown: null });
    await w.server.close();
  }
});

// A declared dashboard's receipt selection: the one selection whose face carries a fifth member, `dry`, the lease's own dry
// create (engine/build/dry-opener.js) fixed to that selection's workspace and the scope's declared create target. The bases here
// are connected to the build's environment, as the dry opener reads the SDK whose push it predicts; the capture stands in for
// the readers part's, which alone reads a draft or sends a GET.
const DASH = 'd3d3d3d3-d3d3-4d3d-8d3d-d3d3d3d3d3d3';
const OTHER = 'e4e4e4e4-e4e4-4e4e-8e4e-e4e4e4e4e4e4';
const FOUR = ['permit', 'ready', 'receipt', 'receiptReady'];
const FIVE = ['dry', ...FOUR];
const connected = (name, languageCode) => Object.freeze({ name, languageCode, dataverse: Object.freeze({ instanceUrl: S.ORG, solutionUniqueName: 'contoso_app' }) });
const LIVE_BASES = Object.freeze({ provision: connected('provision', 1033), sdk: connected('sdk', 1033) });
function dryOpener(made, store) {
  const captured = [];
  const dry = createDryOpener({ env: S.ORG, closed: () => made.closedWhy || null, task: (name, fn) => fn(), store, capture: async (...a) => { captured.push(a); return Object.freeze({ formid: a[2] }); } });
  return { dryFor: dry.dryFor, captured };
}
function trappedDraft() {
  const traps = [];
  const draft = new Proxy({}, Object.fromEntries(['get', 'has', 'ownKeys', 'getOwnPropertyDescriptor', 'getPrototypeOf'].map((trap) => [trap, (...args) => { traps.push(trap); return Reflect[trap](...args); }])));
  return { draft, traps };
}

test('a declared dashboard\'s receipt selection answers five members, its dry fixed to that selection\'s workspace and declared row; every other selection, and the owner, answer what they did', async () => {
  await inLease(async (open, made, latched) => {
    const opener = dryOpener(made, () => latched);
    const lp = open({ bases: LIVE_BASES, dryFor: opener.dryFor, ordinaryGuard: () => true });
    const coordinator = lp.workspaces({ purpose: 'dashboard', operation: 'receipt', base: 'provision', target: `{${DASH.toUpperCase()}}` });
    const source = mint();
    coordinator.register(source, LIVE_BASES.provision);
    const cold = lp.publication(source);
    assert.ok(Object.isFrozen(cold));
    assert.deepEqual(Reflect.ownKeys(cold).sort(), FIVE);
    assert.equal(lp.publication(source), cold, 'one face per selection');
    assert.ok(Object.isFrozen(cold.dry) && Reflect.ownKeys(cold.dry).every((k) => k === 'length' || k === 'name'), 'a frozen function with no members');
    const draft = Object.freeze({ formid: DASH });
    const { dry } = cold;
    assert.deepEqual(await dry('dashboard', DASH.toUpperCase(), draft), { formid: DASH.toUpperCase() }, 'cold: over the source workspace');
    const isolate = mint();
    coordinator.register(isolate, connected('isolated', 1036));
    const retained = lp.publication(isolate);
    assert.deepEqual(Reflect.ownKeys(retained).sort(), FIVE);
    await retained.dry('dashboard', DASH, draft);
    assert.deepEqual(opener.captured.map(([predicted, kind, id, artifact]) => [predicted, kind, id, artifact === draft]), [
      [{ languageCode: 1033, solutionUniqueName: 'contoso_app' }, 'dashboard', DASH.toUpperCase(), true],
      [{ languageCode: 1036, solutionUniqueName: 'contoso_app' }, 'dashboard', DASH, true],
    ], 'retained: predicted for the isolated workspace the selection registered');
    // A publisher is handed the four (or the permit alone): each answers without its face as its receiver.
    const { ready, receiptReady, permit } = retained;
    assert.deepEqual([ready(), receiptReady('t', 1), typeof permit], [true, retained.receiptReady('t', 1), 'function']);
    assert.deepEqual(Reflect.ownKeys(lp.takeOwner(lp.publication, isolate)).sort(), ['commit', 'endCommitted', 'membership', 'window'], 'the owner never sees dry');
    const plain = mint();
    lp.workspaces({ purpose: 'dashboard', operation: 'receipt', base: 'provision' }).register(plain, LIVE_BASES.provision);
    const base = mint();
    lp.workspaces({ purpose: 'base', operation: 'build', base: 'sdk' }).register(base, LIVE_BASES.sdk);
    const ordinary = mint();
    lp.ordinary(ordinary, { dashboardId: DASH, token: 'hold-1' });
    for (const [what, sel] of [['a dashboard scope naming no target', plain], ['a base workspace', base], ['an ordinary publish', ordinary]]) {
      assert.deepEqual(Reflect.ownKeys(lp.publication(sel)).sort(), FOUR, what);
    }
    assert.deepEqual(Reflect.ownKeys(lp).sort(), ['ordinary', 'publication', 'retire', 'takeOwner', 'workspaces'], 'no second selector');
    assert.ok(Object.isFrozen(lp.publication) && lp.publication.length === 1 && Reflect.ownKeys(lp.publication).every((k) => k === 'length' || k === 'name'), 'the selector is still a frozen unary function with no members');
  });
});

test('a face\'s dry refuses before its draft is read or anything captured: no store, another kind or row, a lease no longer worked, a selection replaced, closed or retired; only a dashboard scope over the provision base of a lease with a dry opener names a target', async () => {
  await inLease(async (open, made, latched) => {
    let store = null;
    const opener = dryOpener(made, () => store);
    const lp = open({ bases: LIVE_BASES, dryFor: opener.dryFor });
    const scope = () => lp.workspaces({ purpose: 'dashboard', operation: 'receipt', base: 'provision', target: DASH });
    const a = scope();
    const source = mint();
    a.register(source, LIVE_BASES.provision);
    const face = lp.publication(source);
    const { draft, traps } = trappedDraft();
    const codes = [];
    const tryDry = async (f, kind = 'dashboard', id = DASH) => codes.push((await failure(f.dry(kind, id, draft))).code);
    await tryDry(face);
    store = latched;
    await tryDry(face, 'view');
    await tryDry(face, 'dashboard', OTHER);
    made.closedWhy = Object.assign(new Error('its lease has finished'), { code: 'lease-finished' });
    await tryDry(face);
    made.closedWhy = null;
    const isolate = mint();
    a.register(isolate, connected('isolated', 1036));
    await tryDry(face);
    const isolated = lp.publication(isolate);
    a.close();
    await tryDry(isolated);
    const b = scope();
    const kept = mint();
    b.register(kept, LIVE_BASES.provision);
    const keptFace = lp.publication(kept);
    lp.retire();
    await tryDry(keptFace);
    assert.deepEqual(codes, [TERMINAL_CODES.STORE_MISSING, 'dry-create-refused', 'dry-create-refused', 'lease-finished', TERMINAL_CODES.REFUSED, TERMINAL_CODES.REFUSED, TERMINAL_CODES.REFUSED]);
    assert.deepEqual([traps, opener.captured], [[], []], 'no draft read, nothing captured');
  });
  await inLease(async (open, made) => {
    const bare = open({ bases: LIVE_BASES });
    const lp = open({ bases: LIVE_BASES, dryFor: dryOpener(made, () => null).dryFor });
    const named = { purpose: 'dashboard', operation: 'receipt', base: 'provision', target: DASH };
    for (const [what, port, scope] of [
      ['a lease composed with no dry opener', bare, named],
      ['a scope that is not a dashboard\'s', lp, { ...named, purpose: 'base' }],
      ['a dashboard scope over the build SDK', lp, { ...named, base: 'sdk' }],
      ['a target that is not a row', lp, { ...named, target: 'not-a-row' }],
      ['a target that is not a string', lp, { ...named, target: { toString: () => DASH } }],
    ]) {
      assert.throws(() => port.workspaces(scope), { code: TERMINAL_CODES.NOT_COMPOSED }, what);
    }
  });
});

test('each declared dashboard scope binds its own row, fixed as the scope opens: two scopes of one lease each work out only their own row, and a caller\'s scope object changed later moves neither', async () => {
  await inLease(async (open, made, latched) => {
    const opener = dryOpener(made, () => latched);
    const lp = open({ bases: LIVE_BASES, dryFor: opener.dryFor });
    const named = { purpose: 'dashboard', operation: 'receipt', base: 'provision', target: DASH };
    const first = lp.workspaces(named);
    named.target = OTHER;
    const a = mint();
    first.register(a, LIVE_BASES.provision);
    const b = mint();
    lp.workspaces({ purpose: 'dashboard', operation: 'receipt', base: 'provision', target: OTHER }).register(b, LIVE_BASES.provision);
    named.target = 'f5f5f5f5-f5f5-4f5f-8f5f-f5f5f5f5f5f5';
    const draft = Object.freeze({});
    const outcomes = [];
    for (const [sel, id] of [[a, DASH], [a, OTHER], [b, OTHER], [b, DASH]]) {
      outcomes.push(await lp.publication(sel).dry('dashboard', id, draft).then(() => 'worked out', (error) => error.code));
    }
    assert.deepEqual(outcomes, ['worked out', 'dry-create-refused', 'worked out', 'dry-create-refused']);
    assert.deepEqual(opener.captured.map(([, , id]) => id), [DASH, OTHER]);
  });
});

test('an isolated workspace whose dry create cannot be bound is not registered, and leaves the source the scope\'s selection', async () => {
  await inLease(async (open, made, latched) => {
    const opener = dryOpener(made, () => latched);
    const broken = new Error('no binding');
    const lp = open({ bases: LIVE_BASES, dryFor: (binding) => { if (binding.sdk !== LIVE_BASES.provision) throw broken; return opener.dryFor(binding); } });
    const coordinator = lp.workspaces({ purpose: 'dashboard', operation: 'receipt', base: 'provision', target: DASH });
    const source = mint();
    coordinator.register(source, LIVE_BASES.provision);
    const isolate = mint();
    assert.throws(() => coordinator.register(isolate, connected('isolated', 1036)), (thrown) => thrown === broken);
    assert.deepEqual(Reflect.ownKeys(lp.publication(source)).sort(), FIVE, 'the source is still registered');
    assert.throws(() => lp.publication(isolate), REFUSED, 'the isolate never was');
  });
});

// The build body opens its dashboard workspace scope in the build writer (host/sdk-build.js and its parts, lib/build-writer/). A scope there names a declared create target only through
// declaredScope (host/dashboard-recovery-workspace.js), and its publisher is handed only the four members of the face its
// selection answers (publisherOf), never the face itself: the publisher must never be handed `dry`.
test('a workspace scope the build body opens names a declared create target only through declaredScope, and its publisher is handed only the four members', () => {
  const body = require('../helpers/fresh-writer.js').writerSource().text;
  const scopes = [...body.matchAll(/boundCoordinator\(\s*[\w.]+\s*,\s*(declaredScope\(\s*)?(\{[^}]*\})/g)];
  assert.ok(scopes.length > 0, 'the dashboard scope is still opened through boundCoordinator');
  assert.deepEqual(scopes.filter((m) => !m[1] && /\btarget\b/.test(m[2])).map((m) => m[2]), [], 'a scope names its target only through declaredScope');
  assert.ok(scopes.some((m) => m[1]), 'the dashboard scope names its declared create target');
  assert.match(body, /publication: publication \? publisherOf\(publication\(workspaceScope\.selection\)\) : undefined/, 'the publisher is handed the four members; move the pin with the hand-off');
  assert.doesNotMatch(body, /publication: publication \? publication\(workspaceScope\.selection\) :/, 'never the whole face');
  const { publisherOf } = require('../../../../../../plugins/model-apps/scripts/host/dashboard-recovery-workspace.js');
  const face = Object.freeze({ ready: () => 1, receiptReady: () => 2, receipt: () => 3, permit: () => 4, dry: () => 5 });
  const handed = publisherOf(face);
  assert.deepEqual([Reflect.ownKeys(handed).sort(), Object.isFrozen(handed)], [['permit', 'ready', 'receipt', 'receiptReady'], true]);
  assert.deepEqual(['ready', 'receiptReady', 'receipt', 'permit'].map((k) => handed[k] === face[k]), [true, true, true, true]);
});

// A managed table publish (host/managed-scope-publisher.js) selects a short-lived provision workspace of purpose 'managed-table', and
// its permit hands the work no gate child: ONE frozen {post}, over that child's provision Dataverse client (`provisionOf(child)`),
// that sends only `/PublishXml` with a string ParameterXml (the codec's request, engine/codec/publish-xml.js), and nothing once the
// work has settled. The gate still screens what the request names. Its face keeps the four members; every other purpose is as it was.
const TABLE_SDK = Symbol('test provision sdk');
function tableLease(fn, { store, live, parts = {}, onSend = () => {} } = {}) {
  let client;
  const derive = (_clients, bind) => ({ [TABLE_SDK]: { dataverse: Object.freeze({ post: (p, body) => bind(client, 'dataverse').post(`${S.API}${p}`, body), get: () => assert.fail('no read') }) } });
  return inLeasePublication(async (h) => {
    const coordinator = h.lp.workspaces({ purpose: 'managed-table', operation: 'build', base: 'provision' });
    const sel = mint();
    coordinator.register(sel, BASES.provision);
    return fn({ ...h, sel, coordinator, face: h.lp.publication(sel) });
  }, {
    bases: (c) => { client = c; return BASES; }, derive, onSend, ...(store !== undefined ? { store } : {}), ...(live ? { live } : {}),
    parts: { provisionOf: (child) => child[TABLE_SDK], ...parts },
  });
}
const tablePermit = (trace, token, table = 'contoso_task', over = {}) => { const { role, ...args } = D.permitOf(trace, token, { type: 'table', table }, over); assert.equal(role, 'dataverse'); return args; };
const codeOf = (p) => failure(p).then((e) => (e ? e.code || e.message : 'answered'));

test('a managed table selection\'s permit runs its work with ONE frozen {post} for /PublishXml over the permit\'s child; a kept facet, another path or body, a non-table scope or a closed selection sends nothing', async () => {
  const trace = [];
  const sent = (call) => trace.push(`send ${call.method} ${String(call.url).replace(/^.*\/api\/data\/v9\.\d\//, '')}`);
  await tableLease(async ({ face, coordinator, host }) => {
    assert.deepEqual(Reflect.ownKeys(face).sort(), FOUR, 'the face keeps its four members');
    host.http.expect({ method: 'POST', path: '/api/data/v9.2/PublishXml', anyBody: true, reply: { status: 204 } });
    let given;
    const inside = [];
    const answer = await face.permit(tablePermit(trace, 'permit-1'), async (...args) => {
      given = args;
      const [facet] = args;
      for (const [p, body] of [['/PublishXml/extra', D.publishOf(['contoso_task'])], ['/systemforms', D.publishOf(['contoso_task'])], ['/PublishXml', {}], ['/PublishXml', { ParameterXml: 1 }], ['/PublishXml', null]]) inside.push(await codeOf(facet.post(p, body)));
      return facet.post('/PublishXml', D.publishOf(['contoso_task']));
    });
    assert.equal(answer.status, 204, 'the client\'s answer, as it came');
    assert.equal(given.length, 1, 'work is called with the facet alone');
    assert.ok(Object.isFrozen(given[0]) && Object.isFrozen(given[0].post));
    assert.deepEqual(Reflect.ownKeys(given[0]), ['post'], 'no child, no SDK, no read');
    assert.deepEqual([...new Set(inside)], [TERMINAL_CODES.REFUSED], 'another path or body is refused before the client');
    assert.deepEqual(trace, ['permit dispatch', 'send POST PublishXml'], 'the mark, then the one publish at the socket');
    assert.equal(await codeOf(given[0].post('/PublishXml', D.publishOf(['contoso_task']))), TERMINAL_CODES.REFUSED, 'a facet kept past its permit sends nothing');
    const work = () => { trace.push('work ran'); };
    const outside = [
      await codeOf(face.permit({ ...tablePermit(trace, 'permit-2'), scope: { type: 'dashboard', id: D.ROOT } }, work)),
      await codeOf(face.permit({ ...tablePermit(trace, 'permit-2'), scope: { type: 'view', table: 'contoso_task' } }, work)),
      await codeOf(face.permit({ ...tablePermit(trace, 'permit-3'), scope: { type: 'table', table: '' } }, work)),
      await codeOf(face.permit(null, work)),
    ];
    coordinator.close();
    outside.push(await codeOf(face.permit(tablePermit(trace, 'permit-4'), work)));
    assert.deepEqual(outside, Array(5).fill(TERMINAL_CODES.REFUSED), 'a non-table scope, or a closed selection, before the work');
    assert.deepEqual(trace, ['permit dispatch', 'send POST PublishXml'], 'no work, no mark, nothing sent');
    host.assertDone();
  }, { onSend: sent });
  // A request naming another table is the gate's to refuse: unmarked and unsent.
  const refused = [];
  await tableLease(async ({ face, host }) => {
    const answer = await face.permit(tablePermit(refused, 'permit-1'), (f) => f.post('/PublishXml', D.publishOf(['account'])).catch((e) => e));
    assert.equal(answer.status, 409, 'the gate\'s final refusal, answered unsent');
    assert.deepEqual(refused, ['permit refused'], 'refused at the gate, never marked');
    host.assertDone();
  }, { onSend: (call) => refused.push(`send ${call.method}`) });
  await tableLease(async ({ face }) => assert.equal(await codeOf(face.permit(tablePermit([], 'permit-1'), () => assert.fail('no work'))), TERMINAL_CODES.STORE_MISSING), { store: null });
  await tableLease(async ({ face }) => assert.equal(await codeOf(face.permit(tablePermit([], 'permit-1'), () => assert.fail('no work'))), C.NOT_LIVE), { live: () => 1 });
  await tableLease(async ({ face }) => assert.equal(await codeOf(face.permit(tablePermit([], 'permit-1'), () => assert.fail('no work'))), TERMINAL_CODES.NOT_COMPOSED), { parts: { provisionOf: null } });
  // Every other purpose's permit is as it was: its work is handed the gate's child.
  await inLeasePublication(async ({ lp }) => {
    const sel = mint();
    lp.workspaces({ purpose: 'base', operation: 'build', base: 'provision' }).register(sel, BASES.provision);
    const handed = await lp.publication(sel).permit(tablePermit([], 'permit-1'), (child) => Reflect.ownKeys(child).includes('post'));
    assert.equal(handed, false, 'a base selection\'s work gets the child, not a table facet');
  }, { bases: BASES });
});