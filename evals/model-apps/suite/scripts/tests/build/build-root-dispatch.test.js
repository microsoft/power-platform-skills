'use strict'; // @test area=build layer=root kind=behaviour
// The build's dispatch port (engine/gates/build-dispatch.js) over a real write root's run: the managed attempt's send window
// with its owner-only end, a dashboard create's receipt, a publication's permit, a lease-owned reader — and the role rows the
// build's connections are minted from.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createBuildDispatch, createLeaseReader, DISPATCH_CODES: C } = require('../../../../../../plugins/model-apps/engine/gates/build-dispatch.js');
const { createAttemptLeases } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { createWriteRoot } = require('../../../../../../plugins/model-apps/engine/gates/write-root.js');
const { ROLES } = require('../../../../../../plugins/model-apps/engine/gates/roles.js');
const { createMemoryHost } = require('../../../engine/tests/helpers/memory-host.js');
const { offerBinding } = require('../../../engine/tests/helpers/offer-binding.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const D = require('../helpers/gate-pairs-dispatch.js');
const S = require('../helpers/request-scope-scenarios.js');

const TOKEN = 'build-dispatch-token-0123456789abcdef';
const NO_EFFECTS = Object.freeze({ snapshot: () => ({ envelope: { workflowEffects: [], attempts: [] } }) });
const ACCOUNTS = '/api/data/v9.2/accounts';
const codeOf = (fn) => { try { fn(); return 'no refusal'; } catch (e) { return e.code || `${e.name}: ${e.message}`; } };
const settled = (p) => Promise.resolve(p).then((r) => (r && r.status) || r, (e) => e.code || `${e.name}: ${e.message}`);

// A root over the memory host, as scripts/tests/gates/write-root.test.js composes one: each port call is recorded as an attempt.
function world({ barrier = null, roles = ['dataverse'] } = {}) {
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
  const root = createWriteRoot({ transport, evidence, effects: NO_EFFECTS, dispatch: D.D_KIT, sources: { dataverse: { audience: 'dataverse', getToken: () => TOKEN } }, barrier });
  for (const role of roles) root.connect(role);
  let view = null;
  return { host, root, attempts, views: () => view || (view = root.views()) };
}
// The owner's attempt store: counts each send its window counted, and holds a fenced window's epoch through the handoff.
function windowStore() {
  const counted = [];
  return { counted, noteAttemptDispatch: (token) => { counted.push(token); }, noteAttemptNotStarted() {}, holdEpoch: (t, e, handOff) => handOff() };
}
const post = (w) => { w.host.http.expect({ method: 'POST', path: ACCOUNTS, anyBody: true, reply: { status: 204 } }); return settled(w.views().dataverse.post(`${S.ORG}${ACCOUNTS}`, { name: 'a' })); };
// The run with its window opener counted, so a refusal can be shown to reach no window at all.
const countedRun = (run, calls) => Object.freeze({ ...run, openAttemptWindow: (...args) => { calls.push(args); return run.openAttemptWindow(...args); }, runDashboardReceipt: run.runDashboardReceipt, runPublishPermit: run.runPublishPermit });

test('build dispatch: a window needs its epoch — omitted or explicitly undefined is refused before the run is asked; null stays fenced (control: the run itself opens an undefined epoch unfenced)', async () => {
  const w = world();
  const calls = [];
  const store = windowStore();
  const d = createBuildDispatch({ run: countedRun(w.root.run, calls), store, live: () => true });
  assert.deepEqual([codeOf(() => d.owner.window('attempt-1')), codeOf(() => d.owner.window('attempt-1', undefined))], [C.EPOCH, C.EPOCH]);
  assert.equal(calls.length, 0);
  d.owner.window('attempt-1', null);
  d.owner.window('attempt-2', 3);
  assert.deepEqual(calls.map((a) => a.slice(1)), [['attempt-1', null], ['attempt-2', 3]]);
  // Today's limit the port closes: the run counts a window opened with an explicit undefined unfenced, with no store that holds it.
  const unheld = { noteAttemptDispatch() {}, noteAttemptNotStarted() {} };
  assert.doesNotThrow(() => w.root.run.openAttemptWindow(unheld, 'direct', undefined));
  assert.throws(() => w.root.run.openAttemptWindow(unheld, 'direct', null), /holds it through the hand-off/);
  // A lease that is not ready opens no window.
  const dead = createBuildDispatch({ run: countedRun(w.root.run, calls), store, live: () => false });
  assert.equal(codeOf(() => dead.owner.window('attempt-3', 1)), C.NOT_LIVE);
  assert.equal(calls.length, 2);
  assert.equal((await w.root.end()).status, 'ok');
});

test('build dispatch: a window the owner closed and whose commit FAILED is not ended — it stays trailing and still counts a send; one whose commit succeeded ends and counts no more', async () => {
  const r = {};
  for (const outcome of ['failed', 'ok']) {
    const w = world();
    const store = windowStore();
    const d = createBuildDispatch({ run: w.root.run, store, live: () => true });
    const h = d.owner.window('attempt-1', 1);
    const sent = await post(w);
    h.close();
    const commit = await settled(d.owner.commit(h, async () => { if (outcome === 'failed') throw Object.assign(new Error('the commit failed'), { code: 'commit-failed' }); return 'committed'; }));
    const end = codeOf(() => d.owner.endCommitted(h));
    const after = await post(w);
    r[outcome] = { sent, commit, end, after, counted: store.counted.length, again: await settled(d.owner.commit(h, async () => 'twice')) };
    assert.equal((await w.root.end()).status, 'ok');
    w.host.assertDone();
  }
  assert.deepEqual(r, {
    failed: { sent: 204, commit: 'commit-failed', end: C.NOT_COMMITTED, after: 204, counted: 2, again: C.COMMITTED },
    ok: { sent: 204, commit: 'committed', end: 'no refusal', after: 204, counted: 1, again: C.ENDED },
  });
});

test('build dispatch: only this owner\'s exact, closed window can be committed through and ended — an open one, a copy, another owner\'s handle and an ended one are refused', async () => {
  const w = world();
  const a = createBuildDispatch({ run: w.root.run, store: windowStore(), live: () => true });
  const b = createBuildDispatch({ run: w.root.run, store: windowStore(), live: () => true });
  const h = a.owner.window('attempt-1', 1);
  assert.deepEqual(Object.keys(h), ['close']);
  assert.equal(await settled(a.owner.commit(h, async () => 'early')), C.OPEN);
  assert.equal(codeOf(() => a.owner.endCommitted(h)), C.OPEN);
  h.close();
  assert.equal(codeOf(() => a.owner.endCommitted(h)), C.NOT_COMMITTED);
  assert.equal(await settled(b.owner.commit(h, async () => 'foreign')), C.FOREIGN);
  assert.equal(await settled(a.owner.commit({ ...h }, async () => 'copy')), C.FOREIGN);
  assert.equal(await a.owner.commit(h, async () => 'own'), 'own');
  assert.equal(codeOf(() => b.owner.endCommitted(h)), C.FOREIGN);
  a.owner.endCommitted(h);
  assert.equal(codeOf(() => a.owner.endCommitted(h)), C.ENDED);
  assert.equal((await w.root.end()).status, 'ok');
});

test('build dispatch: a receipt is the owner\'s — a caller\'s store or role is refused by its presence before any other argument is read; without a pinnable barrier, a token or an epoch it is not taken and nothing is sent', async () => {
  const base = D.receiptOf(null);
  const args = { token: base.token, sendEpoch: base.sendEpoch, rootId: base.rootId, bodySha256: base.bodySha256 };
  const reads = { n: 0 };
  const trapped = (extra) => Object.defineProperties({ ...extra }, { token: { enumerable: true, get: () => { reads.n += 1; return base.token; } } });
  const bound = createPublicationBarrier();
  const w = world({ barrier: bound });
  const d = createBuildDispatch({ run: w.root.run, store: D.fakeStore([]), live: () => true, barrier: bound });
  const take = (dispatch, a) => settled(w.views().withScope(w.root.run.configurationWrite(), (s) => dispatch.port.receipt(s, a, (x) => x.dataverse.post(D.FORMS, D.FORM))));
  assert.deepEqual([await take(d, trapped({ store: {} })), await take(d, trapped({ role: 'dataverse' })), reads.n], [C.OWNER_KEY, C.OWNER_KEY, 0]);
  const unbound = createBuildDispatch({ run: w.root.run, store: D.fakeStore([]), live: () => true, barrier: createPublicationBarrier() });
  const none = createBuildDispatch({ run: w.root.run, store: D.fakeStore([]), live: () => true });
  const dead = createBuildDispatch({ run: w.root.run, store: D.fakeStore([]), live: () => false, barrier: bound });
  assert.deepEqual([
    await take(unbound, args), await take(none, args), await take(d, { ...args, token: '' }),
    await take(d, { ...args, sendEpoch: 0 }), await take(d, { ...args, sendEpoch: '1' }), await take(dead, args),
  ], [C.NOT_READY, C.NOT_READY, C.NOT_READY, C.NOT_READY, C.NOT_READY, C.NOT_LIVE]);
  assert.deepEqual([d.port.receiptReady(base.token, 1), unbound.port.receiptReady(base.token, 1), dead.port.receiptReady(base.token, 1)], [true, false, false]);
  assert.equal(w.attempts.length, 0);
  assert.equal((await w.root.end()).status, 'ok');
  w.host.assertDone();
});

// A caller's `view: true` is not read: a view create's refusal witness is only ever the owner's prepared one (view-create-refusal.js).
test('build dispatch: a receipt notes the create it binds to the OWNER\'s store, on the dataverse connection; a create of another root or body is not its create and notes nothing', async () => {
  const base = D.receiptOf(null);
  const r = {};
  for (const [name, over] of [['own', {}], ['another root', { rootId: '66666666-6666-4666-8666-666666666666' }], ['another body', { bodySha256: 'a'.repeat(64) }], ['a caller asking for a view witness', { view: true }]]) {
    const trace = [];
    const barrier = createPublicationBarrier();
    const w = world({ barrier });
    w.host.http.expect({ method: 'POST', path: '/api/data/v9.2/systemforms', anyBody: true, reply: { status: 204 } });
    const d = createBuildDispatch({ run: w.root.run, store: D.fakeStore(trace), live: () => true, barrier });
    const a = { token: base.token, sendEpoch: base.sendEpoch, rootId: base.rootId, bodySha256: base.bodySha256, ...over };
    const status = await settled(w.views().withScope(w.root.run.configurationWrite(), (s) => d.port.receipt(s, a, (x) => x.dataverse.post(D.FORMS, D.FORM))));
    r[name] = { status, notes: trace.filter((t) => t.startsWith('note receipt')).length, sends: w.attempts.length };
    assert.equal((await w.root.end()).status, 'ok');
    w.host.assertDone();
  }
  assert.deepEqual(r, { own: { status: 204, notes: 2, sends: 1 }, 'another root': { status: 204, notes: 0, sends: 1 }, 'another body': { status: 204, notes: 0, sends: 1 }, 'a caller asking for a view witness': { status: 204, notes: 2, sends: 1 } });
});

test('build dispatch: a receipt the owner prepared over its window is taken by that descriptor only, once, while the window is open — noting to the prepared notes, never the owner\'s store; a copy of the descriptor is no receipt', async () => {
  const base = D.receiptOf(null);
  const barrier = createPublicationBarrier();
  const w = world({ barrier });
  const [ownerTrace, trace] = [[], []];
  const d = createBuildDispatch({ run: w.root.run, store: D.fakeStore(ownerTrace), live: () => true, barrier });
  const spec = { rootId: base.rootId, bodySha256: base.bodySha256, store: D.fakeStore(trace) };
  const [descriptor, unprepared] = [Object.freeze({}), Object.freeze({})];
  const notesOf = (desc, take) => ({ ...D.fakeStore(trace), receipt: Object.freeze({ descriptor: desc, take }) });
  const h = d.owner.window(base.token, base.sendEpoch, notesOf(descriptor, () => spec));
  const other = d.owner.window('attempt-2', 1, notesOf(unprepared, () => null));
  const take = (a) => settled(w.views().withScope(w.root.run.configurationWrite(), (s) => d.port.receipt(s, a, (x) => x.dataverse.post(D.FORMS, D.FORM))));
  const copy = await take({ ...descriptor });
  w.host.http.expect({ method: 'POST', path: '/api/data/v9.2/systemforms', anyBody: true, reply: { status: 204 } });
  const own = await take(descriptor);
  const r = { copy, own, again: await take(descriptor), unprepared: await take(unprepared), unpreparedAgain: await take(unprepared) };
  h.close();
  other.close();
  assert.deepEqual(r, { copy: C.NOT_READY, own: 204, again: C.ENDED, unprepared: C.NOT_READY, unpreparedAgain: C.ENDED });
  assert.deepEqual([trace.filter((t) => t.startsWith('note receipt')).length, ownerTrace.length, w.attempts.length], [2, 0, 1]);
  // A window closed before its receipt was taken refuses it, and sends nothing.
  const late = Object.freeze({});
  d.owner.window('attempt-3', 1, notesOf(late, () => spec)).close();
  assert.equal(await take(late), C.ENDED);
  assert.equal(w.attempts.length, 1);
  assert.equal((await w.root.end()).status, 'ok');
  w.host.assertDone();
});

test('build dispatch: a receipt prepared in one dispatch is no receipt in another — offered there, it is not taken, notes nothing and sends nothing', async () => {
  const base = D.receiptOf(null);
  const barrier = createPublicationBarrier();
  const w = world({ barrier });
  const trace = [];
  const [a, b] = [0, 1].map(() => createBuildDispatch({ run: w.root.run, store: D.fakeStore(trace), live: () => true, barrier }));
  const descriptor = Object.freeze({});
  const spec = { rootId: base.rootId, bodySha256: base.bodySha256, store: D.fakeStore(trace) };
  const h = a.owner.window(base.token, base.sendEpoch, { ...D.fakeStore(trace), receipt: Object.freeze({ descriptor, take: () => spec }) });
  const status = await settled(w.views().withScope(w.root.run.configurationWrite(), (s) => b.port.receipt(s, descriptor, (x) => x.dataverse.post(D.FORMS, D.FORM))));
  h.close();
  assert.deepEqual({ status, notes: trace.filter((t) => t.startsWith('note receipt')).length, sends: w.attempts.length }, { status: C.NOT_READY, notes: 0, sends: 0 });
  assert.equal((await w.root.end()).status, 'ok');
  w.host.assertDone();
});

test('build dispatch: a permit is issued for the dataverse connection whatever the caller wanted — a caller\'s role is refused unread; the port\'s permit publishes once, marked', async () => {
  const scope = { type: 'table', table: 'account' };
  const barrier = createPublicationBarrier();
  const w = world({ barrier });
  const journal = [];
  const d = createBuildDispatch({ run: w.root.run, store: windowStore(), live: () => true, barrier });
  const { role, ...args } = D.permitOf(journal, 'permit-1', scope);
  assert.equal(role, 'dataverse');
  const views = w.views();
  const publish = (a) => settled(w.root.command(views, (s) => d.port.permit(s, a, (p) => p.dataverse.post(`${S.API}/PublishXml`, D.publishOf(['account'])))));
  const reads = { n: 0 };
  const withRole = Object.defineProperty({ ...args, role: 'dataverse' }, 'scope', { enumerable: true, get: () => { reads.n += 1; return scope; } });
  assert.deepEqual([await publish(withRole), reads.n, w.attempts.length], [C.OWNER_KEY, 0, 0]);
  w.host.http.expect({ method: 'POST', path: '/api/data/v9.2/PublishXml', anyBody: true, reply: { status: 204 } });
  assert.equal(await publish(args), 204);
  assert.deepEqual([journal, w.attempts.length], [['permit dispatch'], 1]);
  assert.equal((await w.root.end()).status, 'ok');
  w.host.assertDone();
});

test('build dispatch: a lease-owned reader is released once — by its caller, or by the lease when the caller never disposed it; never twice', async () => {
  const disposed = [];
  let n = 0;
  const make = async () => { n += 1; const id = n; return { sdk: { id }, dispose: () => { disposed.push(id); } }; };
  const leases = createAttemptLeases({
    run: { newAttempt() {}, seal: async () => {} },
    top: { withScope: async (handle, fn) => fn(Object.freeze({ dataverse: null })) },
    scope: () => Object.freeze({}),
    project: async (view, made) => ({ reader: createLeaseReader(make, made.adopt) }),
    end: async () => {},
  });
  const kept = await leases.withAttempt('attempt', async (lease) => {
    const first = await lease.reader();
    first.dispose();
    first.dispose();
    const leaked = await lease.reader();
    assert.deepEqual(disposed, [1]);
    return leaked;
  });
  assert.deepEqual(disposed, [1, 2]);
  kept.dispose();
  assert.deepEqual(disposed, [1, 2]);
  await leases.withAttempt('post', async (lease) => { await lease.reader(); });
  assert.deepEqual(disposed, [1, 2, 3]);
  await leases.settle();
});

test('build dispatch: the role rows the build\'s connections are minted from — each auxiliary row refuses a method it does not send, unsent; the main role refuses a path outside the Web API root, unsent', async () => {
  assert.deepEqual(JSON.parse(JSON.stringify(ROLES)), {
    dataverse: { audience: 'dataverse', methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'], once: [] },
    'command-state': { audience: 'dataverse', methods: ['GET', 'PATCH'], once: ['PATCH'] },
    'translation-export': { audience: 'dataverse', methods: ['POST'], once: ['POST'] },
    compat: { audience: 'powerapps', methods: ['GET'], once: [] },
  });
  const w = world({ roles: ['dataverse', 'command-state', 'translation-export'] });
  const v = w.views();
  const refused = [
    await settled(v['command-state'].post(`${S.API}/appactions`, {})),
    await settled(v['translation-export'].get(`${S.API}/solutions/Microsoft.Dynamics.CRM.ExportTranslation`)),
    await settled(v.dataverse.get(`${S.ORG}/WebResources/contoso_x.js`)),
  ];
  assert.equal(w.attempts.length, 0);
  assert.deepEqual(refused, ['WRITE_METHOD_REFUSED', 'WRITE_METHOD_REFUSED', 'WRITE_TARGET_REFUSED']);
  w.host.http.expect({ method: 'GET', path: '/api/data/v9.2/WhoAmI', reply: { status: 200, body: {} } });
  assert.equal(await settled(v.dataverse.get(`${S.API}/WhoAmI`)), 200);
  assert.equal(w.attempts.length, 1);
  assert.equal((await w.root.end()).status, 'ok');
  w.host.assertDone();
});

test('build dispatch: a reader whose making finishes after its lease has ended is disposed once and refused to its caller, never handed out live', async () => {
  let resolveMake;
  let pending;
  let releases = 0;
  const made = new Promise((resolve) => { resolveMake = resolve; });
  const leases = createAttemptLeases({
    run: { newAttempt() {}, async seal() {} },
    scope: () => ({}),
    async end() {},
    top: { withScope: async (_, use) => use({}) },
    project: async (_, { adopt }) => ({ reader: createLeaseReader(() => made, adopt) }),
  });
  await leases.withAttempt('attempt', (lease) => { pending = lease.reader(); });
  await leases.settle();
  resolveMake({ sdk: {}, dispose: () => { releases += 1; } });
  const [outcome] = await Promise.allSettled([pending]);
  assert.equal(releases, 1, 'the late reader was released once');
  assert.equal(outcome.status, 'rejected', 'and its caller was not handed it');
  assert.equal(outcome.reason && outcome.reason.code, 'lease-finished');
});

test('build dispatch: the caller is checked before any argument of its is read — on a dead lease, or from something that is not a view of this run (a plain object, a name, another root\'s view), a receipt and a permit are refused with no getter run', async () => {
  const reads = { n: 0 };
  const trapped = () => Object.defineProperties({}, Object.fromEntries(['token', 'sendEpoch', 'rootId', 'bodySha256', 'scope', 'onDispatch'].map((k) => [k, {
    enumerable: true, get: () => { reads.n += 1; throw Object.assign(new Error(`${k} was read`), { code: 'argument-read' }); },
  }])));
  const bound = createPublicationBarrier();
  const w = world({ barrier: bound });
  const other = world();
  const store = D.fakeStore([]);
  const live = createBuildDispatch({ run: w.root.run, store, live: () => true, barrier: bound });
  const dead = createBuildDispatch({ run: w.root.run, store, live: () => false, barrier: bound });
  const never = () => { throw new Error('never run'); };
  const both = (d, from) => Promise.all([
    settled(Promise.resolve().then(() => d.port.receipt(from, trapped(), never))),
    settled(Promise.resolve().then(() => d.port.permit(from, trapped(), never))),
  ]);
  const own = w.views();
  assert.deepEqual(await both(dead, own), [C.NOT_LIVE, C.NOT_LIVE]);
  for (const from of [{}, 'dataverse', null, other.views()]) assert.deepEqual(await both(live, from), [C.FOREIGN_VIEW, C.FOREIGN_VIEW]);
  assert.equal(reads.n, 0, 'no argument of a refused caller was read');
  assert.equal(w.attempts.length, 0);
  assert.equal((await w.root.end()).status, 'ok');
  assert.equal((await other.root.end()).status, 'ok');
});

test('build dispatch: a caller\'s arguments that are a Proxy run none of its traps before the lease and the caller are checked', async () => {
  const traps = { n: 0 };
  const proxied = () => new Proxy({}, Object.fromEntries(['getOwnPropertyDescriptor', 'has', 'get', 'ownKeys'].map((t) => [t, () => { traps.n += 1; throw Object.assign(new Error(`${t} trap ran`), { code: 'trap-ran' }); }])));
  const bound = createPublicationBarrier();
  const w = world({ barrier: bound });
  const store = D.fakeStore([]);
  const live = createBuildDispatch({ run: w.root.run, store, live: () => true, barrier: bound });
  const dead = createBuildDispatch({ run: w.root.run, store, live: () => false, barrier: bound });
  const never = () => { throw new Error('never run'); };
  const both = (d, from) => Promise.all([
    settled(Promise.resolve().then(() => d.port.receipt(from, proxied(), never))),
    settled(Promise.resolve().then(() => d.port.permit(from, proxied(), never))),
  ]);
  assert.deepEqual(await both(dead, w.views()), [C.NOT_LIVE, C.NOT_LIVE]);
  assert.deepEqual(await both(live, {}), [C.FOREIGN_VIEW, C.FOREIGN_VIEW]);
  assert.equal(traps.n, 0, 'no trap of a refused caller\'s arguments ran');
  assert.equal((await w.root.end()).status, 'ok');
});
test('build dispatch: closing the owner\'s handle closes the run\'s window — a not-started answer before the close is noted on it, one after the close is not (a closed window only counts)', async () => {
  const w = world();
  const notes = [];
  const store = { ...windowStore(), noteAttemptNotStarted: (token) => { notes.push(token); } };
  const d = createBuildDispatch({ run: w.root.run, store, live: () => true });
  const h = d.owner.window('attempt-1', 1);
  // A 400 with a Dataverse error code to a single PATCH: an answer that says the write did not start.
  const notStarted = () => {
    w.host.http.expect({ method: 'PATCH', path: `${ACCOUNTS}(${S.ROW_A})`, anyBody: true, reply: { status: 400, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040217', message: 'not found' } }) } });
    return settled(w.views().dataverse.patch(`${S.ORG}${ACCOUNTS}(${S.ROW_A})`, { name: 'a' }));
  };
  await notStarted();
  assert.deepEqual(notes, ['attempt-1'], 'the open window noted the not-started answer');
  h.close();
  await notStarted();
  assert.deepEqual(notes, ['attempt-1'], 'the closed window did not');
  assert.equal(store.counted.length, 2, 'and still counted both sends');
  assert.equal((await w.root.end()).status, 'ok');
  w.host.assertDone();
});