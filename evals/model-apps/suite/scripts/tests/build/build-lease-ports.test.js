'use strict'; // @test area=build layer=unit kind=behaviour
// The ports of a build lease that no family's member list decides, each made per lease over what the root owns (the lease's
// liveness, its SDKs) and handed out frozen, without any of that state as a member. Driven over a real build root on a loopback
// Dataverse: the lease's liveness is the root's own (the state its sealer is handed), so a port kept past its lease is seen to refuse.

require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const leasePorts = require('../../../../../../plugins/model-apps/engine/build/apply-lease-ports.js');
const { createPlainFacet, createLeasePublication } = leasePorts;
const { witness, failure, reachable } = require('../helpers/build-root-witness.js');
const { DISPATCH_CODES: C } = require('../../../../../../plugins/model-apps/engine/gates/build-dispatch.js');
const { TERMINAL_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { createWriteRoot } = require('../../../../../../plugins/model-apps/engine/gates/write-root.js');
const { createMemoryHost } = require('../../../engine/tests/helpers/memory-host.js');
const { offerBinding } = require('../../../engine/tests/helpers/offer-binding.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const D = require('../helpers/gate-pairs-dispatch.js');
const S = require('../helpers/request-scope-scenarios.js');

const codeOf = (p) => failure(p).then((e) => (e && e.code) || (e && e.message) || e);
const done = async (w) => { try { if (w.built) await w.built.settle({ r: { ok: true }, thrown: null }); } finally { await w.server.close(); } };
// The liveness of the lease being worked: the state the root hands that lease's sealer, read at each call.
const readyOf = (w) => { const { ref } = w.counts.sealed[w.counts.sealed.length - 1]; return () => ref.state() === 'ready'; };

test('the plain facet exposes exactly what the web resource reconcile calls on the provision SDK, frozen at every level', async () => {
  const w = await witness();
  try {
    await w.built.withAttempt('attempt', async (lease) => {
      const facet = createPlainFacet({ provisionSdk: lease.provisionSdk, ready: readyOf(w) });
      assert.ok(Object.isFrozen(facet) && Object.isFrozen(facet.provision) && Object.isFrozen(facet.provision.dataverse));
      assert.deepEqual(Reflect.ownKeys(facet), ['provision']);
      assert.deepEqual(Reflect.ownKeys(facet.provision).sort(), ['createWebResource', 'dataverse', 'updateWebResource']);
      assert.deepEqual(Reflect.ownKeys(facet.provision.dataverse).sort(), ['apiUrl', 'get', 'getAbsolute']);
      const res = await facet.provision.dataverse.get('/solutions?$select=solutionid&$top=1');
      assert.equal(res.status, 200);
      assert.match(facet.provision.dataverse.apiUrl('/webresourceset'), /\/api\/data\/v9\.\d\/webresourceset$/);
    });
    assert.equal(w.server.seen.filter((s) => /\/solutions/.test(s.path)).length, 1, 'the read went out once, through the lease');
  } finally { await done(w); }
});

test('a plain facet kept past its lease refuses unsent, and each lease derives its own', async () => {
  const w = await witness();
  try {
    const facets = [];
    for (const kind of ['attempt', 'post']) {
      await w.built.withAttempt(kind, async (lease) => {
        facets.push(createPlainFacet({ provisionSdk: lease.provisionSdk, ready: readyOf(w) }));
        if (kind === 'post') {
          assert.notEqual(facets[1], facets[0]);
          assert.equal((await facets[1].provision.dataverse.get('/solutions?$top=1')).status, 200, 'the live lease\'s facet reads');
          assert.equal(await codeOf(facets[0].provision.dataverse.get('/solutions?$top=1')), 'lease-finished', 'the earlier lease\'s refuses');
        }
      });
    }
    const sent = w.server.seen.length;
    const [kept] = facets;
    assert.deepEqual([
      await codeOf(kept.provision.dataverse.get('/solutions?$top=1')),
      await codeOf(kept.provision.dataverse.getAbsolute(`${w.server.origin}/api/data/v9.2/solutions`)),
      await codeOf(kept.provision.createWebResource({ name: 'contoso_/a.js', type: 'js', content: 'x' })),
      await codeOf(kept.provision.updateWebResource('00000000-0000-4000-8000-000000000001', { content: 'x' })),
    ], ['lease-finished', 'lease-finished', 'lease-finished', 'lease-finished']);
    assert.equal(w.server.seen.length, sent, 'nothing was sent');
  } finally { await done(w); }
});

test('a plain facet over an SDK that lacks a member the reconcile calls is refused not-composed when it is made', () => {
  const dataverse = { get: async () => ({}), getAbsolute: async () => ({}), apiUrl: (p) => p };
  const whole = { dataverse, createWebResource: async () => ({}), updateWebResource: async () => {} };
  const ready = () => true;
  assert.doesNotThrow(() => createPlainFacet({ provisionSdk: whole, ready }));
  for (const lacking of [{ ...whole, dataverse: undefined }, { ...whole, createWebResource: undefined }, { ...whole, dataverse: { ...dataverse, getAbsolute: 1 } }]) {
    assert.throws(() => createPlainFacet({ provisionSdk: lacking, ready }), { code: 'not-composed' });
  }
  assert.throws(() => createPlainFacet({ provisionSdk: whole }), { code: 'not-composed' });
});

// A write root over the memory host, as the dispatch tests compose one: each send is recorded as an attempt, and nothing leaves
// the process. The lease's scope is the run's attempt scope, as the build root's leases hold it.
function world(barrier) {
  const host = createMemoryHost({ credentials: 'engine' });
  const attempts = [];
  const binding = offerBinding();
  const port = { ...host.ports.http, send: (call) => { const offer = binding.offerOf(call); const p = host.ports.http.send(call); attempts.push(Object.freeze({ method: call.method, offer, accepted: true, delivery: 'flushed' })); return p; } };
  const transport = {
    http: port, clock: host.ports.clock, entropy: host.ports.entropy, url: host.ports.url, cancel: host.ports.cancel,
    dataverseOrigin: (text) => (text.replace(/\/+$/, '') === S.ORG ? S.ORG : null),
    target: S.ORG, makeError: (code, message) => Object.assign(new Error(message), { code }), deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024,
  };
  const evidence = { covers: (h) => h === port, attempts: () => attempts.slice(), offers: binding.offers };
  const effects = Object.freeze({ snapshot: () => ({ envelope: { workflowEffects: [], attempts: [] } }) });
  const root = createWriteRoot({ transport, evidence, effects, dispatch: D.D_KIT, sources: { dataverse: { audience: 'dataverse', getToken: () => 'lease-ports-token-0123456789abcdef' } }, barrier });
  root.connect('dataverse');
  const top = root.views();
  return { host, root, top, attempts, inLease: (fn) => top.withScope(root.run.attempt(), fn) };
}
const settled = (p) => Promise.resolve(p).then((r) => (r && r.status) || r, (e) => e.code || `${e.name}: ${e.message}`);
const receiptArgs = () => { const r = D.receiptOf(null); return { token: r.token, sendEpoch: r.sendEpoch, rootId: r.rootId, bodySha256: r.bodySha256 }; };
// The lease's two bases, checked by identity only. A selection answers only once registered, as the trusted workspace code
// registers one: here each in a scope of its own, its source the provision base.
const BASES = Object.freeze({ provision: Object.freeze({}), sdk: Object.freeze({}) });
function leasePublication(parts) {
  const made = createLeasePublication({ ...parts, bases: BASES });
  const select = (sel) => { made.workspaces({ purpose: 'base', operation: 'receipt', base: 'provision' }).register(sel, BASES.provision); return sel; };
  return Object.freeze({ ...made, select });
}

test('a lease publication answers a selection\'s producer half, and its owner half only through a separate take, once; neither half reaches the other', async () => {
  const barrier = createPublicationBarrier();
  const w = world(barrier);
  const store = D.fakeStore([]);
  await w.inLease(async (view) => {
    const { publication, takeOwner, select } = leasePublication({ run: w.root.run, store: () => store, live: () => true, barrier, from: view });
    assert.equal(typeof publication, 'function');
    assert.ok(Object.isFrozen(publication));
    assert.deepEqual(Reflect.ownKeys(publication).filter((k) => k !== 'length' && k !== 'name'), [], 'no member carries the owner half');
    const [a, b] = [select(Object.freeze({ workspace: 'a' })), select(Object.freeze({ workspace: 'b' }))];
    const port = publication(a);
    assert.ok(Object.isFrozen(port));
    assert.deepEqual(Reflect.ownKeys(port).sort(), ['permit', 'ready', 'receipt', 'receiptReady'], 'no window, commit or end');
    assert.equal(publication(a), port, 'one producer half per selection');
    assert.notEqual(publication(b), port, 'and another for another');
    const owner = takeOwner(publication, a);
    assert.ok(Object.isFrozen(owner));
    assert.deepEqual(Reflect.ownKeys(owner).sort(), ['commit', 'endCommitted', 'membership', 'window']);
    assert.throws(() => takeOwner(publication, a), { code: TERMINAL_CODES.REFUSED }, 'a second take of one selection\'s owner half is refused');
    assert.equal(publication(a), port, 'and leaves its producer half as it was');
    const ownerB = takeOwner(publication, b);
    assert.notEqual(ownerB, owner, 'another selection\'s owner half is its own');
    for (const half of [port, owner, () => {}, null]) {
      assert.throws(() => takeOwner(half, Object.freeze({})), { code: TERMINAL_CODES.NOT_COMPOSED }, 'only a publication yields an owner half');
    }
    const fromProducers = reachable(publication, port, publication(b));
    for (const value of [owner, ownerB, ...Object.values(owner), ...Object.values(ownerB)]) assert.equal(fromProducers.has(value), false, 'the producer side reaches no owner member');
    const fromOwners = reachable(owner, ownerB);
    for (const value of [publication, port, ...Object.values(port)]) assert.equal(fromOwners.has(value), false, 'the owner half reaches no producer member');
    const next = leasePublication({ run: w.root.run, store: () => store, live: () => true, barrier, from: view });
    assert.throws(() => takeOwner(next.publication, a), { code: TERMINAL_CODES.NOT_COMPOSED }, 'only its own publication yields an owner half');
    assert.throws(() => next.takeOwner(next.publication, a), { code: TERMINAL_CODES.REFUSED }, 'another lease\'s publication answers no selection of this lease');
    assert.deepEqual([port.ready(), port.receiptReady('attempt-1', 1), port.receiptReady('', 1)], [true, true, false]);
    assert.throws(() => publication('a'), { code: TERMINAL_CODES.NOT_COMPOSED }, 'a selection is an object');
    assert.throws(() => takeOwner(publication, 'a'), { code: TERMINAL_CODES.NOT_COMPOSED });
    assert.ok(Object.isFrozen(next) && Object.isFrozen(next.takeOwner));
  });
  assert.equal(Object.hasOwn(leasePorts, 'takeLeaseOwner'), false, 'no owner taker is exported: the owner half is the root\'s alone');
  assert.deepEqual(Object.values(leasePorts).filter((v) => typeof v === 'function' && /owner/i.test(v.name)), []);
  assert.equal((await w.root.end()).status, 'ok');
});

test('a selection is never read: the selector and the owner take run no trap of the object they are handed', async () => {
  const barrier = createPublicationBarrier();
  const w = world(barrier);
  const store = D.fakeStore([]);
  await w.inLease(async (view) => {
    const { publication, takeOwner, select } = leasePublication({ run: w.root.run, store: () => store, live: () => true, barrier, from: view });
    assert.equal(publication.length, 1, 'a unary selector');
    let traps = 0;
    const count = () => { traps += 1; };
    const sel = new Proxy(Object.freeze({}), {
      get: (t, k, r) => { count(); return Reflect.get(t, k, r); }, has: (t, k) => { count(); return Reflect.has(t, k); },
      ownKeys: (t) => { count(); return Reflect.ownKeys(t); }, getOwnPropertyDescriptor: (t, k) => { count(); return Reflect.getOwnPropertyDescriptor(t, k); },
      getPrototypeOf: (t) => { count(); return Reflect.getPrototypeOf(t); },
    });
    const port = publication(select(sel));
    assert.equal(publication(sel), port);
    takeOwner(publication, sel);
    assert.throws(() => takeOwner(publication, sel), { code: TERMINAL_CODES.REFUSED });
    assert.equal(traps, 0, 'nothing of the selection was read');
  });
  assert.equal((await w.root.end()).status, 'ok');
});

test('a receipt through the producer is taken for the lease\'s own view and noted to the store the build latched, whatever store the caller names', async () => {
  const barrier = createPublicationBarrier();
  const w = world(barrier);
  const other = world(null);
  const [latched, named] = [[], []];
  w.host.http.expect({ method: 'POST', path: '/api/data/v9.2/systemforms', anyBody: true, reply: { status: 204 } });
  const status = await w.inLease(async (view) => {
    const { publication, select } = leasePublication({ run: w.root.run, store: () => D.fakeStore(latched), live: () => true, barrier, from: view });
    const port = publication(select(Object.freeze({ workspace: 'a' })), D.fakeStore(named));
    assert.deepEqual([
      await settled(port.receipt({ ...receiptArgs(), store: D.fakeStore(named) }, () => 'unsent')),
      await settled(port.receipt({ ...receiptArgs(), role: 'compat' }, () => 'unsent')),
    ], [C.OWNER_KEY, C.OWNER_KEY], 'a store or role the caller names is refused');
    // A view the caller passes along is never the one the receipt is taken for.
    return settled(port.receipt(receiptArgs(), (x) => x.dataverse.post(D.FORMS, D.FORM), other.top));
  });
  assert.equal(status, 204);
  assert.equal(latched.filter((t) => t.startsWith('note receipt')).length, 2, 'noted to the latched store');
  assert.deepEqual(named, [], 'never to one the caller named');
  assert.deepEqual([w.attempts.length, other.attempts.length], [1, 0]);
  assert.equal((await w.root.end()).status, 'ok');
  assert.equal((await other.root.end()).status, 'ok');
  w.host.assertDone();
});

test('a permit through the producer publishes once over the lease\'s own view; once the lease is not ready it is refused unsent', async () => {
  const barrier = createPublicationBarrier();
  const w = world(barrier);
  const other = world(null);
  const journal = [];
  let live = true;
  let port;
  w.host.http.expect({ method: 'POST', path: '/api/data/v9.2/PublishXml', anyBody: true, reply: { status: 204 } });
  const { role, ...args } = D.permitOf(journal, 'permit-1', { type: 'table', table: 'account' });
  assert.equal(role, 'dataverse');
  await w.inLease(async (view) => {
    const lp = leasePublication({ run: w.root.run, store: () => D.fakeStore([]), live: () => live, barrier, from: view });
    port = lp.publication(lp.select(Object.freeze({})));
    assert.equal(await settled(port.permit({ ...args, role: 'dataverse' }, () => 'unsent')), C.OWNER_KEY);
    // A view the caller passes along is never the one the permit is taken for.
    assert.equal(await settled(port.permit(args, (p) => p.dataverse.post(`${S.API}/PublishXml`, D.publishOf(['account'])), other.top)), 204);
    live = false;
    assert.equal(port.ready(), false);
    assert.equal(await settled(port.permit(args, () => 'unsent')), C.NOT_LIVE);
  });
  assert.deepEqual([journal, w.attempts.length], [['permit dispatch'], 1], 'one publish, sent once');
  assert.equal((await w.root.end()).status, 'ok');
  assert.equal((await other.root.end()).status, 'ok');
  w.host.assertDone();
});

test('without a latched store no publication is made: the producer selected is not ready and refuses at use, and the store is read when a selection is first made', async () => {
  const barrier = createPublicationBarrier();
  const w = world(barrier);
  let store = null;
  const called = [];
  await w.inLease(async (view) => {
    const { publication, takeOwner, select } = leasePublication({ run: w.root.run, store: () => store, live: () => true, barrier, from: view });
    const sel = select(Object.freeze({}));
    const missing = publication(sel);
    assert.ok(Object.isFrozen(missing));
    assert.deepEqual(Reflect.ownKeys(missing).sort(), ['permit', 'ready', 'receipt', 'receiptReady']);
    assert.deepEqual([missing.ready(), missing.receiptReady('attempt-1', 1)], [false, false]);
    const { role, ...args } = D.permitOf([], 'permit-1', { type: 'table', table: 'account' });
    assert.equal(role, 'dataverse');
    assert.deepEqual([
      await settled(missing.receipt(receiptArgs(), () => { called.push('receipt'); })),
      await settled(missing.permit(args, () => { called.push('permit'); })),
    ], [TERMINAL_CODES.STORE_MISSING, TERMINAL_CODES.STORE_MISSING], 'refused at use, before any mark, callback or send');
    assert.throws(() => takeOwner(publication, sel), { code: TERMINAL_CODES.STORE_MISSING });
    assert.equal(barrier.withheld().length + w.attempts.length + called.length, 0, 'never a plain publish in its place');
    store = D.fakeStore([]);
    assert.deepEqual(Reflect.ownKeys(takeOwner(publication, sel)).sort(), ['commit', 'endCommitted', 'membership', 'window'], 'a take refused for want of a store is not spent');
    assert.deepEqual(Reflect.ownKeys(publication(sel)).sort(), ['permit', 'ready', 'receipt', 'receiptReady']);
    assert.equal(publication(sel).ready(), true);
  });
  for (const parts of [{}, { run: w.root.run, store: () => store, live: () => true, bases: BASES }, { run: w.root.run, store, live: () => true, from: {}, bases: BASES }]) {
    assert.throws(() => createLeasePublication(parts), { code: TERMINAL_CODES.NOT_COMPOSED });
  }
  assert.equal((await w.root.end()).status, 'ok');
});

// With no store there is no managed dispatch, and the producer a selection answers says so at each use: never ready, its receipt,
// permit and owner take refused protected-store-missing before anything is marked or sent. It is ONE producer per selection, the
// store read again at each use until the build latches one, so an early miss never poisons the later latch; and a store that
// cannot be read is not a store that is absent: its own failure is what the caller sees.
test('a selection\'s producer is one value across the latch: refused for want of a store, then real; an unreadable store is never taken for an absent one', async () => {
  const barrier = createPublicationBarrier();
  const w = world(barrier);
  let store = null;
  const unreadable = new Error('the store could not be read');
  const called = [];
  await w.inLease(async (view) => {
    const { publication, takeOwner, select } = leasePublication({ run: w.root.run, store: () => { if (store === 'throw') throw unreadable; return store; }, live: () => true, barrier, from: view });
    const sel = select(Object.freeze({}));
    const port = publication(sel);
    const { role, ...args } = D.permitOf(called, 'permit-1', { type: 'table', table: 'account' });
    assert.equal(role, 'dataverse');
    store = 'throw';
    assert.throws(() => port.ready(), (e) => e === unreadable);
    assert.throws(() => port.receiptReady('attempt-1', 1), (e) => e === unreadable);
    assert.deepEqual([
      await failure(port.permit(args, () => called.push('work'))),
      await failure(port.receipt(receiptArgs(), () => called.push('work'))),
    ], [unreadable, unreadable], 'the store\'s own failure, as a rejection');
    assert.throws(() => takeOwner(publication, sel), (e) => e === unreadable);
    assert.equal(called.length + w.attempts.length + barrier.withheld().length, 0, 'nothing marked, run or sent');
    store = D.fakeStore([]);
    assert.equal(publication(sel), port, 'the same producer once the store is latched');
    assert.deepEqual([port.ready(), port.receiptReady('attempt-1', 1)], [true, true]);
    assert.deepEqual(Reflect.ownKeys(takeOwner(publication, sel)).sort(), ['commit', 'endCommitted', 'membership', 'window'], 'neither refusal spent the take');
  });
  assert.equal((await w.root.end()).status, 'ok');
});

// An ordinary publish (a plain dashboard's, recorded in its own journal) needs no store: it is the run's own permit over the same
// barrier, its mark the caller's journal, and nothing of the managed dispatch. What makes a selection ordinary is the root's
// registration of it, for one dashboard and that journal's hold token, which only the root's guard admits.
const DASH = Object.freeze({ type: 'dashboard', id: D.DASHBOARD });
const publishDashboard = (p) => p.dataverse.post(`${S.API}/PublishXml`, D.publishOf([], [D.DASHBOARD]));
const ordinaryArgs = (journal, token, opts) => { const { role, ...args } = D.permitOf(journal, token, DASH, opts); assert.equal(role, 'dataverse'); return args; };
// The root's guard as these tests stand it in: the claim's hold placed on the barrier (as the plain record holds its dashboard
// before it registers) and that hold's identity answered, which the selection keeps for its permit and mark. `admit(admitted)`
// false refuses, placing nothing; `release()` ends the holds it placed, so they withhold no later lease's claim.
const holding = (barrier, admit = () => true) => {
  const tokens = [];
  const guard = (claim, admitted) => {
    if (!admit(admitted)) return false;
    barrier.hold(admitted.token, [{ type: 'dashboard', id: admitted.dashboardId }], [admitted.dashboardId], `the journal's hold ${admitted.token}`);
    tokens.push(admitted.token);
    return barrier.publishScreen().ordinaryHold(admitted.token, admitted.dashboardId);
  };
  return Object.assign(guard, { release: () => { for (const t of tokens.splice(0)) barrier.release(t); } });
};

test('an ordinary publish the root registered needs no store: sent, withheld and failed-mark as the run\'s permit answers them, while a protected permit without a store does nothing at all', async () => {
  const barrier = createPublicationBarrier();
  const w = world(barrier);
  const claims = [];
  const [sent, withheld, failedMark, protectedTrace] = [[], [], [], []];
  w.host.http.expect({ method: 'POST', path: '/api/data/v9.2/PublishXml', anyBody: true, reply: { status: 204 } });
  const guard = holding(barrier, (claim) => { claims.push(claim); return claim.dashboardId === D.DASHBOARD; });
  // Each in a lease of its own: a failed mark fails the attempt scope it ran in, as the run answers one.
  const inLease = (fn) => w.inLease(async (view) => {
    const lp = leasePublication({ run: w.root.run, store: () => null, live: () => true, barrier, from: view, ordinaryGuard: guard });
    try {
      return await fn(lp, (token) => { const sel = Object.freeze({}); lp.ordinary(sel, { dashboardId: D.DASHBOARD, token }); return lp.publication(sel); });
    } finally { guard.release(); }
  });
  const out = {};
  out.sent = await inLease((lp, ordinary) => settled(ordinary('hold-sent').permit(ordinaryArgs(sent, 'hold-sent'), publishDashboard)));
  out.failedMark = await settled(inLease((lp, ordinary) => ordinary('hold-mark').permit(ordinaryArgs(failedMark, 'hold-mark', { throwOnDispatch: 'the journal mark failed' }), publishDashboard)));
  const answers = await inLease(async (lp, ordinary) => {
    const attemptsBefore = w.attempts.length;
    barrier.blockScope(DASH, 'a managed create of the dashboard ended unknown');
    out.withheld = await settled(ordinary('hold-withheld').permit(ordinaryArgs(withheld, 'hold-withheld'), publishDashboard));
    out.withheldSends = w.attempts.length - attemptsBefore;
    // The same dashboard, the same arguments, through a protected selection while no store is latched.
    const work = [];
    const protectedPort = lp.publication(lp.select(Object.freeze({})));
    out.protectedAnswer = await settled(protectedPort.permit(ordinaryArgs(protectedTrace, 'hold-sent'), () => work.push('work')));
    out.protectedWork = work.length;
    return out;
  });
  Object.assign(answers, out);
  assert.deepEqual(claims.map((c) => [c.dashboardId, c.token, Object.isFrozen(c)]), [[D.DASHBOARD, 'hold-sent', true], [D.DASHBOARD, 'hold-mark', true], [D.DASHBOARD, 'hold-withheld', true]]);
  assert.equal(answers.sent, 204);
  assert.deepEqual(sent, ['permit dispatch'], 'marked in its own journal, then sent once');
  assert.deepEqual([failedMark, answers.failedMark], [['permit dispatch'], 'Error: the journal mark failed'], 'a failed mark sends nothing');
  assert.deepEqual([withheld, answers.withheld, answers.withheldSends], [['permit withheld'], 204, 0], 'withheld by the same barrier, unsent, answered as the barrier answers it');
  assert.deepEqual(barrier.withheld().map((x) => x.dashboard), [D.DASHBOARD]);
  assert.equal(answers.protectedAnswer, TERMINAL_CODES.STORE_MISSING);
  assert.deepEqual([protectedTrace, answers.protectedWork], [[], 0], 'the protected permit: no mark, no work, no send');
  assert.equal(w.attempts.length, 1, 'one publish in all');
  assert.equal((await w.root.end()).status, 'failed', 'the failed mark is the run\'s own failure, reported at its end');
  w.host.assertDone();
});

test('ordinary authority is the root\'s registration alone: never a missing store, the arguments or a guard that did not admit it; refused before anything is marked', async () => {
  const barrier = createPublicationBarrier();
  const w = world(barrier);
  const journal = [];
  await w.inLease(async (view) => {
    const parts = { run: w.root.run, store: () => D.fakeStore([]), live: () => true, barrier, from: view };
    const claim = { dashboardId: D.DASHBOARD, token: 'hold-1' };
    // No guard composed, or one that answers no hold: nothing is registered.
    for (const ordinaryGuard of [undefined, () => false, () => null]) {
      const lp = leasePublication({ ...parts, ordinaryGuard });
      const sel = Object.freeze({});
      assert.throws(() => lp.ordinary(sel, claim), { code: TERMINAL_CODES.REFUSED });
      assert.throws(() => lp.publication(sel), { code: TERMINAL_CODES.REFUSED }, 'and the selection answers nothing');
    }
    let live = true;
    let guarded = 0;
    const held = holding(barrier);
    const lp = leasePublication({ ...parts, live: () => live, ordinaryGuard: (...asked) => { guarded += 1; return held(...asked); } });
    // A claim is two own data properties: a getter is refused unrun, a dashboard that is not one, an empty token, a key twice.
    let ran = 0;
    const getter = Object.defineProperty({ token: 'hold-1' }, 'dashboardId', { get: () => { ran += 1; return D.DASHBOARD; }, enumerable: true });
    for (const bad of [getter, { dashboardId: 'not-a-dashboard', token: 'hold-1' }, { dashboardId: D.DASHBOARD, token: '' }, null]) {
      assert.throws(() => lp.ordinary(Object.freeze({}), bad), { code: TERMINAL_CODES.REFUSED });
    }
    assert.deepEqual([ran, guarded], [0, 0], 'refused before the guard is asked');
    const sel = Object.freeze({});
    lp.ordinary(sel, claim);
    assert.throws(() => lp.ordinary(sel, claim), { code: TERMINAL_CODES.REFUSED }, 'a selection is registered once');
    const port = lp.publication(sel);
    assert.equal(lp.publication(sel), port);
    assert.deepEqual(Reflect.ownKeys(port).sort(), ['permit', 'ready', 'receipt', 'receiptReady']);
    // Even with a store latched it is not a managed dispatch: not ready, no receipt, no owner half.
    assert.deepEqual([port.ready(), port.receiptReady('attempt-1', 1)], [false, false]);
    assert.equal(await settled(port.receipt(receiptArgs(), () => 'unsent')), TERMINAL_CODES.REFUSED);
    assert.throws(() => lp.takeOwner(lp.publication, sel), { code: TERMINAL_CODES.REFUSED });
    // Its exact target and its own hold token only; a caller's role is the build's.
    const unsent = () => journal.push('work');
    assert.deepEqual([
      await settled(port.permit({ ...ordinaryArgs(journal, 'hold-other') }, unsent)),
      await settled(port.permit({ ...ordinaryArgs(journal, 'hold-1'), scope: { type: 'dashboard', id: '66666666-6666-4666-8666-666666666666' } }, unsent)),
      await settled(port.permit({ ...ordinaryArgs(journal, 'hold-1'), scope: { type: 'table', table: 'account' } }, unsent)),
      await settled(port.permit({ ...ordinaryArgs(journal, 'hold-1'), role: 'dataverse' }, unsent)),
      await settled(port.permit(null, unsent)),
    ], [TERMINAL_CODES.REFUSED, TERMINAL_CODES.REFUSED, TERMINAL_CODES.REFUSED, C.OWNER_KEY, TERMINAL_CODES.REFUSED]);
    // The lease's liveness is checked before anything of the arguments is read.
    live = false;
    let traps = 0;
    const args = new Proxy(ordinaryArgs(journal, 'hold-1'), { get: (t, k, r) => { traps += 1; return Reflect.get(t, k, r); }, getOwnPropertyDescriptor: (t, k) => { traps += 1; return Reflect.getOwnPropertyDescriptor(t, k); } });
    assert.equal(await settled(port.permit(args, unsent)), C.NOT_LIVE);
    assert.equal(traps, 0, 'nothing of the arguments was read');
    live = true;
    lp.retire();
    assert.equal(await settled(port.permit(ordinaryArgs(journal, 'hold-1'), unsent)), TERMINAL_CODES.REFUSED, 'nor once the lease is retired');
    assert.throws(() => lp.ordinary(Object.freeze({}), claim), { code: TERMINAL_CODES.REFUSED });
  });
  assert.deepEqual([journal, w.attempts.length], [[], 0], 'nothing marked, run or sent');
  assert.equal((await w.root.end()).status, 'ok');
});

// An ordinary registration licenses ONE physical publish: the run is handed the root's own frozen target (never the caller's
// object, which could answer one dashboard to the check and another to the run), and the registration is spent by its first
// admitted dispatch, so a later permit on it is refused before anything is marked, run or sent.
const OTHER_DASHBOARD = '66666666-6666-4666-8666-666666666666';
test('an ordinary registration is one publish of the root\'s own target: spent by its admitted dispatch, a later permit refused unmarked', async () => {
  const barrier = createPublicationBarrier();
  const w = world(barrier);
  const [journal, work, seen] = [[], [], []];
  w.host.http.expect({ method: 'POST', path: '/api/data/v9.2/PublishXml', anyBody: true, reply: { status: 204 } });
  const answers = await w.inLease(async (view) => {
    const run = Object.freeze({
      pending: (v) => w.root.run.pending(v),
      runPublishPermit: (from, args, fn) => { seen.push(args.scope); return w.root.run.runPublishPermit(from, args, fn); },
    });
    const lp = leasePublication({ run, store: () => null, live: () => true, barrier, from: view, ordinaryGuard: holding(barrier) });
    const sel = Object.freeze({});
    lp.ordinary(sel, { dashboardId: D.DASHBOARD, token: 'hold-1' });
    const port = lp.publication(sel);
    // A target that answers the registered dashboard to its first read and another to any later one.
    let reads = 0;
    const scope = { type: 'dashboard', get id() { reads += 1; return reads === 1 ? D.DASHBOARD : OTHER_DASHBOARD; } };
    const first = await settled(port.permit({ ...ordinaryArgs(journal, 'hold-1'), scope }, (p) => { work.push('first'); return publishDashboard(p); }));
    const second = await settled(port.permit(ordinaryArgs(journal, 'hold-1'), (p) => { work.push('second'); return publishDashboard(p); }));
    return { first, second, reads, scope };
  });
  assert.equal(answers.first, 204);
  assert.equal(seen.length, 1, 'the spent registration never reached the run');
  assert.ok(seen[0] !== answers.scope && Object.isFrozen(seen[0]), 'the run reads the root\'s frozen target, not the caller\'s object');
  assert.deepEqual({ ...seen[0] }, DASH);
  assert.equal(answers.reads, 1, 'the caller\'s target was read once, by the check');
  assert.equal(answers.second, TERMINAL_CODES.REFUSED);
  assert.deepEqual([journal, work, w.attempts.length], [['permit dispatch'], ['first'], 1], 'one mark, one run of the work, one PublishXml');
  assert.equal((await w.root.end()).status, 'ok');
  w.host.assertDone();
});

test('an ordinary claim registers once per lease, its dashboard compared as the run compares one; a withheld permit spends nothing; a lease not exactly live refuses unread', async () => {
  const barrier = createPublicationBarrier();
  const w = world(barrier);
  const withheld = [];
  let live = true;
  await w.inLease(async (view) => {
    const lp = leasePublication({ run: w.root.run, store: () => null, live: () => live, barrier, from: view, ordinaryGuard: holding(barrier) });
    const sel = Object.freeze({});
    lp.ordinary(sel, { dashboardId: D.DASHBOARD, token: 'hold-1' });
    for (const dashboardId of [D.DASHBOARD, D.DASHBOARD.toUpperCase(), `{${D.DASHBOARD}}`]) {
      assert.throws(() => lp.ordinary(Object.freeze({}), { dashboardId, token: 'hold-1' }), { code: TERMINAL_CODES.REFUSED }, `${dashboardId} under the same hold token, on a second selection`);
    }
    // A re-publish is a new claim, under the journal's next hold token.
    lp.ordinary(Object.freeze({}), { dashboardId: D.DASHBOARD, token: 'hold-2' });
    const port = lp.publication(sel);
    barrier.blockScope(DASH, 'a managed create of the dashboard ended unknown');
    const answers = [];
    for (let i = 0; i < 2; i += 1) answers.push(await settled(port.permit(ordinaryArgs(withheld, 'hold-1'), publishDashboard)));
    assert.deepEqual([answers, withheld], [[204, 204], ['permit withheld', 'permit withheld']], 'withheld each time, never spent');
    // A liveness that answers anything but true refuses before the arguments are read.
    live = 1;
    let traps = 0;
    const args = new Proxy(ordinaryArgs(withheld, 'hold-1'), { get: (t, k, r) => { traps += 1; return Reflect.get(t, k, r); }, getOwnPropertyDescriptor: (t, k) => { traps += 1; return Reflect.getOwnPropertyDescriptor(t, k); }, has: (t, k) => { traps += 1; return Reflect.has(t, k); } });
    assert.equal(await settled(port.permit(args, publishDashboard)), C.NOT_LIVE);
    assert.equal(traps, 0, 'nothing of the arguments was read');
  });
  assert.deepEqual([withheld.length, w.attempts.length], [2, 0], 'nothing sent');
  assert.equal((await w.root.end()).status, 'ok');
});
test('two ordinary permits under way at once on one registration: the one admitted second fails its own mark and sends nothing', async () => {
  const barrier = createPublicationBarrier();
  const w = world(barrier);
  const journal = [];
  let answers = null;
  w.host.http.expect({ method: 'POST', path: '/api/data/v9.2/PublishXml', anyBody: true, reply: { status: 204 } });
  // A failed mark fails the attempt scope it ran in, as the run answers one.
  const scoped = await settled(w.inLease(async (view) => {
    const lp = leasePublication({ run: w.root.run, store: () => null, live: () => true, barrier, from: view, ordinaryGuard: holding(barrier) });
    const sel = Object.freeze({});
    lp.ordinary(sel, { dashboardId: D.DASHBOARD, token: 'hold-1' });
    const port = lp.publication(sel);
    // The first permit's work waits until the second has been admitted, so both are past the permit's own checks at once.
    let admitted;
    const second = new Promise((resolve) => { admitted = resolve; });
    const first = settled(port.permit(ordinaryArgs(journal, 'hold-1'), async (p) => { await second; return publishDashboard(p); }));
    const later = settled(port.permit(ordinaryArgs(journal, 'hold-1'), async (p) => { try { return await publishDashboard(p); } finally { admitted(); } }));
    answers = await Promise.all([first, later]);
  }));
  assert.equal(scoped, TERMINAL_CODES.REFUSED);
  assert.deepEqual(answers, [TERMINAL_CODES.REFUSED, 204], 'the one admitted first is sent; the other is refused at its mark');
  assert.deepEqual([journal, w.attempts.length], [['permit dispatch'], 1], 'one mark, one PublishXml');
  assert.equal((await w.root.end()).status, 'failed', 'the refused mark is the run\'s own failure, reported at its end');
  w.host.assertDone();
});