'use strict'; // @test area=build layer=unit kind=behaviour
// Declared-dashboard work is handed its SELECTED workspace's facet, never the dispatch's child. For a selection of a dashboard
// workspace scope, the publication's permit and receipt call `work(facet)` with exactly one argument: a fresh frozen
// {fetchArtifact, publishArtifact} (permit) or {pushArtifact} (receipt), each taking exactly ('dashboard', row) for the one row
// the work was opened for, over that selection's own registered workspace forked over the dispatch's child (so its requests are
// that scope's, under its permit or receipt). A facet answers nothing once its work has returned, thrown or settled, nor once its
// selection, its lease or the root has ended; one declared-dashboard callback runs per lease at a time.
//
// Over a write root on the memory host, with workspace doubles whose fork sends through the transport the child binds (each call
// logged with the workspace it ran on); the last case is the real build root, with real SDKs, a real isolated workspace and a
// loopback Dataverse.

require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const { TERMINAL_CODES, LEASE_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const makerSdk = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { expectedCreateBody } = require('../../../../../../plugins/model-apps/scripts/host/create-request-body.js');
const { engineBuildParts } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-parts.js');
const G = require('../helpers/gate-pairs.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { DISPATCH_CODES: C } = require('../../../../../../plugins/model-apps/engine/gates/build-dispatch.js');
const D = require('../helpers/gate-pairs-dispatch.js');
const S = require('../helpers/request-scope-scenarios.js');
const { inLeasePublication } = require('../helpers/lease-publication-host.js');
const { witness, answer, reachable, failure } = require('../helpers/build-root-witness.js');

const { ROOT } = D;
const OTHER = 'e4e4e4e4-e4e4-4e4e-8e4e-e4e4e4e4e4e4';
const K = Symbol('test sdks');
const mint = () => Object.freeze(Object.create(null));
const codeOf = (p) => failure(p).then((e) => (e ? e.code || e.message : 'answered'));
const ALTERED = Object.freeze({ ...D.FORM, name: 'Isolated Draft' });
const wire = (call) => `send ${call.method} ${String(call.url).replace(/^.*\/api\/data\/v9\.\d\//, '')}`;

// A workspace double named for the files it holds. Its fork (withTransport) sends each method's request through the transport
// the view binds; its own methods (what a captured, unforked SDK would do) through the run's client as it is.
function workspace(name, client, log, form = D.FORM) {
  const pieces = (t, via) => {
    const call = (method, send) => (...given) => { log.push(`${name}${via} ${method} ${given.map(String).join(' ')}`); return send(given); };
    return {
      fetchArtifact: call('fetch', ([, id]) => t.get(`${S.API}/systemforms(${id})`)),
      publishArtifact: call('publish', ([, id]) => t.post(D.PUBLISH, D.publishOf([], [id]))),
      pushArtifact: call('push', () => t.post(D.FORMS, form)),
      getArtifact: call('get', async () => form),
    };
  };
  return Object.freeze({ name, ...pieces(client, ' unforked'), withTransport: (wrap) => Object.freeze({ ...pieces(wrap(client), ''), dataverse: Object.freeze({}) }) });
}

// One lease publication over the memory host whose views carry the fork the build root's derive does, with a dashboard scope over
// the provision base (declaring `target` unless it is null) and its source selection registered.
function declared(fn, { target = ROOT, store = D.fakeStore([]), parts = {}, onSend = () => {}, live } = {}) {
  const log = [];
  const forks = [];
  let B;
  const derive = (_clients, bind) => ({ [K]: { fork: (ws) => { const made = ws.withTransport((t) => bind(t, 'dataverse')); forks.push(made); return made; } } });
  return inLeasePublication(async (h) => {
    const coordinator = h.lp.workspaces({ purpose: 'dashboard', operation: 'receipt', base: 'provision', ...(target === null ? {} : { target }) });
    const sel = mint();
    coordinator.register(sel, B.provision);
    const made = (name, form) => workspace(name, h.client, log, form);
    const isolate = (name, form) => { const ws = made(name, form); const iso = mint(); coordinator.register(iso, ws); return { ws, sel: iso, face: h.lp.publication(iso) }; };
    return fn({ ...h, log, forks, B, sel, coordinator, face: h.lp.publication(sel), isolate, workspace: made });
  }, {
    bases: (client) => (B = { provision: workspace('source', client, log), sdk: workspace('sdk', client, log) }),
    derive, store, onSend, ...(live ? { live } : {}),
    parts: { forkOf: (child, ws) => child[K].fork(ws), dryFor: () => async () => null, ...parts },
  });
}
const permitArgs = (trace, token, id = ROOT, over = {}) => { const { role, ...args } = D.permitOf(trace, token, { type: 'dashboard', id }, over); assert.equal(role, 'dataverse'); return args; };
const receiptArgs = () => { const r = D.receiptOf(null); return Object.freeze({ token: r.token, sendEpoch: r.sendEpoch, rootId: r.rootId, bodySha256: r.bodySha256 }); };

test('a declared dashboard\'s permit runs its work with ONE frozen {fetchArtifact, publishArtifact} of its selected workspace: the fixed row fetched, then its exact publish, its mark the one thing before the socket', async () => {
  const trace = [];
  await declared(async ({ face, log, host }) => {
    host.http.expect({ method: 'GET', path: `/api/data/v9.2/systemforms(${ROOT})`, reply: { status: 200, body: D.FORM } });
    host.http.expect({ method: 'POST', path: '/api/data/v9.2/PublishXml', anyBody: true, reply: { status: 204 } });
    let given;
    const answer = await face.permit(permitArgs(trace, 'permit-1', `{${ROOT.toUpperCase()}}`), async function work(...args) {
      given = args;
      const [facet] = args;
      trace.push(`fetched ${(await facet.fetchArtifact('dashboard', ROOT)).status}`);
      return facet.publishArtifact('dashboard', `{${ROOT.toUpperCase()}}`);
    });
    assert.equal(answer.status, 204, 'the SDK\'s answer, as it gave it');
    assert.equal(given.length, 1, 'work is called with the facet alone');
    assert.ok(Object.isFrozen(given[0]));
    assert.deepEqual(Reflect.ownKeys(given[0]), ['fetchArtifact', 'publishArtifact'], 'no push, no SDK, no connection');
    assert.deepEqual(log, [`source fetch dashboard ${ROOT}`, `source publish dashboard ${ROOT}`], 'the fixed row, on the selected workspace\'s fork');
    assert.deepEqual(trace, [`send GET systemforms(${ROOT})`, 'fetched 200', 'permit dispatch', 'send POST PublishXml']);
    assert.deepEqual(D.publishOf([], [ROOT]).ParameterXml, `<importexportxml><dashboards><dashboard>${ROOT}</dashboard></dashboards></importexportxml>`);
    host.assertDone();
  }, { onSend: (call) => trace.push(wire(call)) });
});

test('a declared permit whose mark fails sends no publish, and its failure is the attempt\'s', async () => {
  const trace = [];
  const failed = await failure(declared(async ({ face, log, host }) => {
    assert.notEqual(await codeOf(face.permit(permitArgs(trace, 'permit-1', ROOT, { throwOnDispatch: 'the journal is down' }), (f) => f.publishArtifact('dashboard', ROOT))), 'answered');
    assert.deepEqual(log, [`source publish dashboard ${ROOT}`]);
    host.assertDone();
  }, { onSend: (call) => trace.push(wire(call)) }));
  assert.equal(failed && failed.message, 'the journal is down');
  assert.deepEqual(trace, ['permit dispatch'], 'marked, and nothing reached the socket');
});

test('a declared receipt runs its work with ONE frozen {pushArtifact}: the pinned body is sent with its keyed notes around it', async () => {
  const trace = [];
  await declared(async ({ face, log, host }) => {
    host.http.expect({ method: 'POST', path: '/api/data/v9.2/systemforms', anyBody: true, reply: { status: 204 } });
    let given;
    const answer = await face.receipt(receiptArgs(), (...args) => { given = args; return args[0].pushArtifact('dashboard', ROOT).then((r) => { trace.push('pushed'); return r; }); });
    assert.equal(answer.status, 204);
    assert.equal(given.length, 1);
    assert.ok(Object.isFrozen(given[0]));
    assert.deepEqual(Reflect.ownKeys(given[0]), ['pushArtifact'], 'no fetch, no publish');
    assert.deepEqual(log, [`source push dashboard ${ROOT}`]);
    assert.deepEqual(trace, ['note receipt-dispatch attempt-1', 'send POST systemforms', 'note receipt-answer attempt-1 dt-1', 'pushed']);
    host.assertDone();
  }, { store: D.fakeStore(trace), onSend: (call) => trace.push(wire(call)) });
});

test('refused before the work or before the SDK: another kind or row, other arguments, a table permit, another target, an untargeted receipt; the ingress, store and composition codes stay', async () => {
  const trace = [];
  await declared(async ({ face, log, host }) => {
    const inside = [];
    await face.permit(permitArgs(trace, 'permit-1'), async (f) => {
      for (const args of [['view', ROOT], ['dashboard', OTHER], ['dashboard'], ['dashboard', ROOT, {}], ['dashboard', ROOT, undefined], [], ['dashboard', 1]]) inside.push(await codeOf(f.publishArtifact(...args)), await codeOf(f.fetchArtifact(...args)));
      return 'nothing published';
    });
    assert.deepEqual([...new Set(inside)], [TERMINAL_CODES.REFUSED]);
    const outside = [];
    const work = () => { outside.push('work ran'); };
    outside.push(await codeOf(face.permit({ ...permitArgs(trace, 'permit-2'), scope: { type: 'table', table: 'account' } }, work)));
    outside.push(await codeOf(face.permit(permitArgs(trace, 'permit-3', OTHER), work)));
    outside.push(await codeOf(face.permit(permitArgs(trace, 'permit-4', 'not-a-guid'), work)));
    outside.push(await codeOf(face.permit({ ...permitArgs(trace, 'permit-5'), role: 'dataverse' }, work)));
    outside.push(await codeOf(face.permit(null, work)));
    assert.deepEqual(outside, [TERMINAL_CODES.REFUSED, TERMINAL_CODES.REFUSED, TERMINAL_CODES.REFUSED, C.OWNER_KEY, TERMINAL_CODES.REFUSED]);
    assert.deepEqual([log, trace], [[], []], 'no SDK call, no mark');
    host.assertDone();
  });
  await declared(async ({ face }) => {
    assert.equal(await codeOf(face.receipt(receiptArgs(), () => assert.fail('no work for an untargeted receipt'))), TERMINAL_CODES.REFUSED);
    // Its row is only GUID-shaped here: that it is the declared dashboard is the family's own check.
    assert.equal(await codeOf(face.permit(permitArgs([], 'permit-0', 'not-a-guid'), () => assert.fail('no work'))), TERMINAL_CODES.REFUSED);
    // An untargeted scope publishes the dashboard its permit names.
    assert.equal(await face.permit(permitArgs([], 'permit-1', OTHER), (f) => f.publishArtifact('dashboard', OTHER).then(() => assert.fail('not sent')).catch(() => 'no answer scripted')), 'no answer scripted');
  }, { target: null });
  await declared(async ({ face }) => {
    assert.equal(await codeOf(face.permit(permitArgs([], 'permit-1'), () => assert.fail('no work'))), C.NOT_LIVE);
  }, { live: () => 1 });
  await declared(async ({ face }) => {
    assert.equal(await codeOf(face.permit(permitArgs([], 'permit-1'), () => assert.fail('no work'))), TERMINAL_CODES.STORE_MISSING);
    assert.equal(await codeOf(face.receipt(receiptArgs(), () => assert.fail('no work'))), TERMINAL_CODES.STORE_MISSING);
  }, { store: null });
  for (const forkOf of [undefined, null, () => Object.freeze({ fetchArtifact: () => {} }), () => { throw new Error('no fork'); }]) {
    await declared(async ({ face }) => {
      assert.equal(await codeOf(face.permit(permitArgs([], 'permit-1'), () => assert.fail('no work'))), TERMINAL_CODES.NOT_COMPOSED);
      assert.equal(await codeOf(face.receipt(receiptArgs(), () => assert.fail('no work'))), TERMINAL_CODES.NOT_COMPOSED);
    }, { parts: { forkOf } });
  }
});

test('a facet is revoked once its work returns, throws or settles, and once its selection or lease ends: a retained method calls no SDK, marks nothing, sends nothing', async () => {
  const trace = [];
  const state = { closed: null };
  const kept = [];
  await declared(async ({ face, log, host, coordinator }) => {
    host.http.expect({ method: 'GET', path: `/api/data/v9.2/systemforms(${ROOT})`, reply: { status: 200, body: D.FORM } });
    host.http.expect({ method: 'POST', path: '/api/data/v9.2/PublishXml', anyBody: true, reply: { status: 204 } });
    assert.equal((await face.permit(permitArgs(trace, 'permit-1'), (f) => { kept.push(f); return f.publishArtifact('dashboard', ROOT); })).status, 204);
    assert.equal(await codeOf(face.permit(permitArgs(trace, 'permit-2'), (f) => { kept.push(f); throw new Error('thrown'); })), 'thrown');
    assert.equal(await codeOf(face.permit(permitArgs(trace, 'permit-3'), async (f) => { kept.push(f); await f.fetchArtifact('dashboard', ROOT); throw new Error('rejected'); })), 'rejected');
    assert.equal(face.permit(permitArgs(trace, 'permit-4'), (f) => { kept.push(f); return 'returned'; }) instanceof Promise, true);
    await new Promise((r) => setImmediate(r));
    const [before, marks] = [log.length, trace.length];
    const replays = [];
    for (const f of kept) replays.push(await codeOf(f.publishArtifact('dashboard', ROOT)), await codeOf(f.fetchArtifact('dashboard', ROOT)));
    assert.deepEqual([...new Set(replays)], [TERMINAL_CODES.REFUSED], 'stale in a live lease');
    // A scope that ends while its work runs revokes the facet in hand.
    const during = await face.permit(permitArgs(trace, 'permit-5'), (f) => { coordinator.close(); return codeOf(f.fetchArtifact('dashboard', ROOT)); });
    assert.equal(during, TERMINAL_CODES.REFUSED);
    assert.equal(await codeOf(face.permit(permitArgs(trace, 'permit-6'), () => assert.fail('no work'))), TERMINAL_CODES.REFUSED, 'a revoked selection');
    assert.deepEqual([log.length, trace.length], [before, marks], 'no SDK call, no mark after the first');
    assert.deepEqual(log, [`source publish dashboard ${ROOT}`, `source fetch dashboard ${ROOT}`]);
    host.assertDone();
  }, { parts: { closed: () => state.closed } });
  state.closed = Object.assign(new Error('the lease has finished'), { code: LEASE_CODES.FINISHED });
  assert.deepEqual([...new Set(await Promise.all(kept.map((f) => codeOf(f.fetchArtifact('dashboard', ROOT)))))], [LEASE_CODES.FINISHED], 'past its lease, the lease\'s own code');
});

test('one row on two selections: the isolate revokes its source; a declared callback nested in another is refused before its facet exists, spending neither mark, and then succeeds on its own selection alone', async () => {
  const [traceA, traceB] = [[], []];
  await declared(async ({ lp, face: a, log, host, B, workspace: made }) => {
    host.http.expect({ method: 'POST', path: '/api/data/v9.2/PublishXml', anyBody: true, reply: { status: 204 } });
    // The second scope for the same row: its source, then its isolate, which revokes it.
    const other = lp.workspaces({ purpose: 'dashboard', operation: 'receipt', base: 'provision', target: ROOT });
    const source = mint();
    other.register(source, B.provision);
    const was = lp.publication(source);
    const iso = mint();
    other.register(iso, made('isolate'));
    const b = lp.publication(iso);
    assert.equal(await codeOf(was.permit(permitArgs(traceB, 'permit-0'), () => assert.fail('no work'))), TERMINAL_CODES.REFUSED, 'the replaced source');
    assert.equal(await codeOf(was.receipt(receiptArgs(), () => assert.fail('no work'))), TERMINAL_CODES.REFUSED);
    let inner = null;
    let keptA = null;
    const outer = await a.permit(permitArgs(traceA, 'permit-a'), async (fa) => {
      keptA = fa;
      inner = await codeOf(b.permit(permitArgs(traceB, 'permit-b'), (fb) => fb.publishArtifact('dashboard', ROOT)));
      return 'a returned';
    });
    assert.deepEqual([outer, inner], ['a returned', TERMINAL_CODES.REFUSED]);
    assert.deepEqual([traceA, traceB, log], [[], [], []], 'neither marked, nothing called');
    assert.equal((await b.permit(permitArgs(traceB, 'permit-b2'), async (fb) => {
      assert.equal(await codeOf(keptA.publishArtifact('dashboard', ROOT)), TERMINAL_CODES.REFUSED, 'the first selection\'s facet, kept, does nothing here');
      return fb.publishArtifact('dashboard', ROOT);
    })).status, 204);
    assert.deepEqual([traceA, traceB, log], [[], ['permit dispatch'], [`isolate publish dashboard ${ROOT}`]]);
    host.assertDone();
  });
});

test('from a facet only its own methods are reachable: no child, fork, workspace, SDK, face, dry, view or client', async () => {
  await declared(async ({ face, forks, B, client, view, lp, host }) => {
    host.http.expect({ method: 'POST', path: '/api/data/v9.2/PublishXml', anyBody: true, reply: { status: 204 } });
    host.http.expect({ method: 'POST', path: '/api/data/v9.2/systemforms', anyBody: true, reply: { status: 204 } });
    const facets = [];
    await face.permit(permitArgs([], 'permit-1'), (f) => { facets.push(f); return f.publishArtifact('dashboard', ROOT); });
    await face.receipt(receiptArgs(), (f) => { facets.push(f); return f.pushArtifact('dashboard', ROOT); });
    assert.equal(forks.length, 2, 'one fork of the selected workspace per callback');
    assert.equal(typeof face.dry, 'function', 'a five-member face');
    const seen = reachable(...facets);
    for (const [name, value] of [['face', face], ['dry', face.dry], ['source', B.provision], ['sdk', B.sdk], ['view', view], ['client', client], ['publication', lp], ...forks.map((x, i) => [`fork ${i}`, x])]) {
      assert.equal(seen.has(value), false, name);
    }
    host.assertDone();
  }, { store: D.fakeStore([]) });
});

test('every method checks its lease, then the lease\'s liveness and its selection, before its arguments or the SDK: a facet whose lease is not live, or has finished, inside its own work answers so and calls, marks and sends nothing', async () => {
  const trace = [];
  const state = { live: true, closed: null };
  await declared(async ({ face, log, host }) => {
    const all = (f) => Object.keys(f).map((m) => codeOf(f[m]('dashboard', ROOT)));
    const within = async (f, flip) => { Object.assign(state, flip); const codes = await Promise.all(all(f)); Object.assign(state, { live: true, closed: null }); return codes; };
    const notLive = [...await face.permit(permitArgs(trace, 'permit-1'), (f) => within(f, { live: false })), ...await face.receipt(receiptArgs(), (f) => within(f, { live: false }))];
    assert.deepEqual(notLive, [TERMINAL_CODES.REFUSED, TERMINAL_CODES.REFUSED, TERMINAL_CODES.REFUSED], 'fetch, publish and push');
    const finished = Object.assign(new Error('the lease has finished'), { code: LEASE_CODES.FINISHED });
    const past = [...await face.permit(permitArgs(trace, 'permit-2'), (f) => within(f, { closed: finished })), ...await face.receipt(receiptArgs(), (f) => within(f, { closed: finished }))];
    assert.deepEqual(past, [LEASE_CODES.FINISHED, LEASE_CODES.FINISHED, LEASE_CODES.FINISHED], 'the lease\'s own code first');
    assert.deepEqual([log, trace], [[], []], 'no SDK call, no mark, nothing sent');
    host.assertDone();
  }, { store: D.fakeStore(trace), live: () => state.live, parts: { closed: () => state.closed } });
});

test('a declared permit is dispatched on the row fixed when it was asked: its scope is read once, and the caller\'s arguments changed during or after its work change neither the row, the mark nor the send', async () => {
  const trace = [];
  const bodies = [];
  let reads = 0;
  await declared(async ({ face, host }) => {
    host.http.expect({ method: 'POST', path: '/api/data/v9.2/PublishXml', anyBody: true, reply: { status: 204 } });
    const scope = { type: 'dashboard', get id() { reads += 1; return reads === 1 ? ROOT : OTHER; } };
    const args = { ...permitArgs(trace, 'permit-1'), scope };
    const swap = () => Object.assign(args, { token: 'permit-x', scope: { type: 'dashboard', id: OTHER }, onDispatch: () => trace.push('another mark') });
    assert.equal((await face.permit(args, (f) => { swap(); return f.publishArtifact('dashboard', ROOT); })).status, 204);
    swap();
    host.assertDone();
  }, { onSend: (call) => { trace.push(wire(call)); bodies.push(Buffer.from(call.body).toString('utf8')); } });
  assert.equal(reads, 1, 'the caller\'s scope read once');
  assert.deepEqual(trace, ['permit dispatch', 'send POST PublishXml']);
  assert.ok(bodies[0].includes(ROOT) && !bodies[0].includes(OTHER), 'the fixed row published');
});

test('a receipted push is screened by the create pin the family holds for its prepared body, and without that pin it is not: holding the pin for the canonical body before the receipt is the family\'s obligation', async () => {
  const run = (form, pinned) => {
    const trace = [];
    return declared(async ({ isolate, barrier, log, host }) => {
      if (form === D.FORM || !pinned) host.http.expect({ method: 'POST', path: '/api/data/v9.2/systemforms', anyBody: true, reply: { status: 204 } });
      const pin = pinned ? barrier.pinCreate({ collection: 'systemforms', idField: 'formid', id: ROOT, matches: (b) => G.sha256Of(b) === G.sha256Of(D.FORM) }) : null;
      const { face } = isolate('isolate', form);
      let answered;
      try { answered = await face.receipt(receiptArgs(), (f) => f.pushArtifact('dashboard', ROOT)); } finally { if (pin) pin.release(); }
      assert.deepEqual(log, [`isolate push dashboard ${ROOT}`]);
      host.assertDone();
      return { status: answered && answered.status, refused: pin ? pin.refused : null, trace };
    }, { store: D.fakeStore(trace), onSend: (call) => trace.push(wire(call)) });
  };
  const altered = await run(ALTERED, true);
  assert.equal(altered.refused, true, 'the pin answers refused');
  assert.notEqual(altered.status, 204);
  assert.deepEqual(altered.trace, [], 'an altered body under the pin: zero POST, no receipt notes');
  const matching = await run(D.FORM, true);
  assert.deepEqual([matching.status, matching.refused, matching.trace], [204, false, ['note receipt-dispatch attempt-1', 'send POST systemforms', 'note receipt-answer attempt-1 dt-1']], 'the pinned body: one POST, receipted');
  const unpinned = await run(ALTERED, false);
  assert.deepEqual([unpinned.status, unpinned.trace], [204, ['send POST systemforms']], 'with no pin, an altered body leaves as an ordinary unreceipted create');
});

test('a work answering a hijacked promise or a thenable still ends its facet and frees the lease for the next declared callback', async () => {
  await declared(async ({ face, log }) => {
    const kept = [];
    const hijacked = () => { const p = Promise.resolve('hijacked'); p.then = () => p; return p; };
    const throwing = () => { const p = Promise.resolve('getter'); Object.defineProperty(p, 'then', { get() { throw new Error('then read'); } }); return p; };
    const answers = [hijacked, () => ({ then() {} }), () => ({ then() { throw new Error('then threw'); } }), throwing];
    for (const [i, make] of answers.entries()) {
      void face.permit(permitArgs([], `permit-${i}`), (f) => { kept.push(f); return make(); }).catch(() => {});
      await new Promise((r) => setImmediate(r));
      assert.equal(await face.permit(permitArgs([], `next-${i}`), () => 'admitted'), 'admitted', `after answer ${i}`);
    }
    const codes = await Promise.all(kept.flatMap((f) => Object.keys(f).map((m) => codeOf(f[m]('dashboard', ROOT)))));
    assert.deepEqual([...new Set(codes)], [TERMINAL_CODES.REFUSED], 'each facet revoked');
    assert.deepEqual(log, []);
  });
});

test('a declared receipt is for its scope\'s target, read from a descriptor whose root cannot change: another root, a root that is not a fixed own value, or no target is refused before its work; the target\'s other spellings are accepted', async () => {
  const trace = [];
  await declared(async ({ face, log, host }) => {
    host.http.expect({ method: 'POST', path: '/api/data/v9.2/systemforms', anyBody: true, reply: { status: 204 } });
    const work = () => assert.fail('no work');
    const base = { ...receiptArgs() };
    const codes = [];
    for (const d of [Object.freeze({ ...base, rootId: OTHER }), { ...base }, Object.freeze(Object.defineProperty({ ...base }, 'rootId', { get: () => ROOT, enumerable: true }))]) codes.push(await codeOf(face.receipt(d, work)));
    assert.deepEqual(codes, [TERMINAL_CODES.REFUSED, TERMINAL_CODES.REFUSED, TERMINAL_CODES.REFUSED]);
    assert.deepEqual([log, trace], [[], []], 'no work, no mark, nothing sent');
    assert.equal((await face.receipt(Object.freeze({ ...base, rootId: `{${ROOT.toUpperCase()}}` }), (f) => f.pushArtifact('dashboard', ROOT))).status, 204);
    assert.deepEqual(trace, ['note receipt-dispatch attempt-1', 'send POST systemforms', 'note receipt-answer attempt-1 dt-1']);
    host.assertDone();
  }, { store: D.fakeStore(trace), onSend: (call) => trace.push(wire(call)) });
  await declared(async ({ face }) => {
    assert.equal(await codeOf(face.receipt(receiptArgs(), () => assert.fail('no work for an untargeted receipt'))), TERMINAL_CODES.REFUSED);
  }, { target: null });
});

// The real root: its own fork of each registered workspace, real SDKs over local files, the dispatch kit, a loopback Dataverse.
test('at the build root a declared dashboard\'s facet is its selected workspace\'s own: the source\'s publish without a solution header, the isolate\'s fetch, publish and receipted push with its own files, language and header, each through the lease\'s child; kept past its lease it answers the lease\'s code', async () => {
  const FAMILY = { kind: 'dashboard', collection: 'systemforms', idField: 'formid', load: 'write' };
  let row = null;
  const serverAnswer = (s) => (s.method === 'GET' && /RetrieveUnpublished/.test(s.path) ? { status: 200, body: row }
    : s.method === 'POST' && /systemforms/.test(s.path) ? { status: 204, headers: { 'odata-entityid': `${w.server.origin}/api/data/v9.0/systemforms(${ROOT})` } }
      : s.method === 'POST' ? { status: 204 } : answer(s));
  const w = await witness({ writeRootExtra: { barrier: createPublicationBarrier(), dispatch: D.D_KIT }, serverAnswer, readers: engineBuildParts('https://contoso.crm.dynamics.com').readers });
  const trace = [];
  const kept = [];
  const seen = () => w.server.seen.map((x) => `${x.method} ${x.path.replace(/^\/api\/data\/v9\.\d\//, '').replace(/\?.*$/, '')} ${x.headers['mscrm.solutionuniquename'] || '-'}`);
  try {
    w.built.latchBindingGroups({ store: { ...D.fakeStore(trace), snapshot: () => ({}) } });
    await w.built.withAttempt('attempt', async (lease) => {
      const { ref, ops } = w.counts.sealed.at(-1);
      const scope = ref.bound.workspaces({ purpose: 'dashboard', operation: 'receipt', base: 'provision', target: ROOT });
      const source = mint();
      scope.register(source, lease.provisionSdk);
      await lease.provisionSdk.createArtifact('dashboard', { id: ROOT, name: 'Source Dashboard' });
      const was = ops.publication(source);
      assert.equal(await codeOf(was.permit(permitArgs(trace, 'permit-1'), (f) => { kept.push(f); return f.publishArtifact('dashboard', ROOT); })), 'answered');
      assert.deepEqual([trace, seen()], [['permit dispatch'], ['POST PublishXml -']], 'the source\'s publish, marked, then sent with no solution header');
      // The isolate: its own folder, language and solution, over the same connection, registered in place of the source.
      const isolated = makerSdk.createMakerSdk({ workspaceStorage: makerSdk.createNodeWorkspaceStorage(makeTempDir('lease-facet-isolate-')), instanceUrl: w.server.origin, httpClient: lease.provisionSdk.dataverse.httpClient, languageCode: 1036, solutionUniqueName: 'contoso_app' });
      await isolated.initWorkspace();
      // Each fork the root makes of it, kept: its language and solution are the isolate's.
      const forks = [];
      const withTransport = isolated.withTransport;
      isolated.withTransport = (wrap) => { const made = withTransport.call(isolated, wrap); forks.push(made); return made; };
      const draft = await isolated.createArtifact('dashboard', { id: ROOT, name: 'Isolated Dashboard' });
      const iso = mint();
      scope.register(iso, isolated);
      assert.equal(await codeOf(was.permit(permitArgs(trace, 'permit-0'), () => assert.fail('no work'))), TERMINAL_CODES.REFUSED, 'the source is replaced');
      const face = ops.publication(iso);
      const body = await expectedCreateBody(isolated, FAMILY, ROOT, draft);
      const r = D.receiptOf(null, { bodySha256: G.sha256Of(body) });
      assert.equal(await codeOf(face.receipt(Object.freeze({ token: r.token, sendEpoch: r.sendEpoch, rootId: r.rootId, bodySha256: r.bodySha256 }), (f) => { kept.push(f); return f.pushArtifact('dashboard', ROOT); })), 'answered');
      const pushed = JSON.parse(w.server.seen.at(-1).body.toString('utf8'));
      assert.equal(pushed.name, 'Isolated Dashboard', 'the isolate\'s own draft');
      row = { ...pushed, name: 'Fetched Dashboard', type: 0 };
      assert.equal(await codeOf(face.permit(permitArgs(trace, 'permit-2'), async (f) => { kept.push(f); await f.fetchArtifact('dashboard', ROOT); return f.publishArtifact('dashboard', ROOT); })), 'answered');
      assert.deepEqual(trace, ['permit dispatch', 'note receipt-dispatch attempt-1', 'note receipt-answer attempt-1 dt-1', 'permit dispatch']);
      // The fetch reads the dashboard's id alone before and after its saved layer (`systemforms(<id>)?$select=formid`, the newer SDK's
      // read for the token of its next write); like the fetch itself they carry no solution header.
      assert.deepEqual(seen(), ['POST PublishXml -', 'POST systemforms contoso_app', `GET systemforms(${ROOT}) -`, `GET systemforms(${ROOT})/Microsoft.Dynamics.CRM.RetrieveUnpublished() -`, `GET systemforms(${ROOT}) -`, 'POST PublishXml contoso_app']);
      assert.deepEqual(w.server.seen.filter((x) => /systemforms\([^)]+\)\?/.test(x.path)).map((x) => x.path.replace(/^.*\?/, '')), ['$select=formid', '$select=formid']);
      assert.deepEqual(forks.map((x) => [x.languageCode, x.dataverse.solutionUniqueName, x.dataverse.instanceUrl]), [[1036, 'contoso_app', w.server.origin], [1036, 'contoso_app', w.server.origin]], 'one fork per callback, of the isolate itself');
      assert.equal((await isolated.getArtifact('dashboard', ROOT)).name, 'Fetched Dashboard', 'the fetch wrote the isolate\'s files');
      assert.equal((await lease.provisionSdk.getArtifact('dashboard', ROOT)).name, 'Source Dashboard', 'and not the source\'s');
    });
    const sent = w.server.seen.length;
    const after = await Promise.all(kept.flatMap((f) => Object.values(f).map((m) => codeOf(m('dashboard', ROOT)))));
    assert.deepEqual([...new Set(after)], [LEASE_CODES.FINISHED], 'past its lease');
    await w.built.settle({ r: { ok: true }, thrown: null });
    assert.deepEqual([...new Set(await Promise.all(kept.map((f) => codeOf(Object.values(f)[0]('dashboard', ROOT)))))], [LEASE_CODES.CLOSED], 'past the root');
    assert.equal(w.server.seen.length, sent, 'nothing sent after');
  } finally { await w.server.close(); }
});
