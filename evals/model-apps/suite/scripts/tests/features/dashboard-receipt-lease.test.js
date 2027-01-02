'use strict'; // @test area=features layer=root kind=behaviour
// A declared dashboard's create end to end on the engine route: the family's own settle (host/dashboard-reconcile.js, inside
// host/dashboard-recovery-workspace.js's scope) through the REAL lease publication, managed lifecycle and dispatch over a write
// root on Node's HTTP, and the real binding store on disk (helpers/epoch-grant-lease.js). The scope names its declared row, so
// its selection's face answers a dry create over the registered workspace; the create's apply is handed the lifecycle's own
// `prepareDashboardReceipt`, and the one create POST leaves through the receipt facet: the registered workspace forked over the
// gate's child, as the build root forks it. The loopback server is a front over the in-memory Dataverse of
// helpers/managed-wire.js, which the settle's own SDK reads too, so what the push created is what the proof reads back.
require('../helpers/own-temp-folder.js');
const crypto = require('node:crypto');
const test = require('node:test');
const assert = require('node:assert/strict');
const { grantLease, settled, SOL } = require('../helpers/epoch-grant-lease.js');
const { createManagedWire } = require('../helpers/managed-wire.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { canonicalJson } = require('../../../../../../plugins/model-apps/engine/contract/declared-reconcile.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');
const { expectedCreateBody } = require('../../../../../../plugins/model-apps/scripts/host/create-request-body.js');
const { withDashboardWorkspaceScope, boundCoordinator, declaredScope } = require('../../../../../../plugins/model-apps/scripts/host/dashboard-recovery-workspace.js');
const { catalogFor, declared, settle } = require('../helpers/dashboard-maker-run.js');

const FAMILY = Object.freeze({ kind: 'dashboard', collection: 'systemforms', idField: 'formid', load: 'write' });
const DASH = declared([{ key: 'open', type: 'list', view: 'Open cases' }]);
const ID = catalogFor(DASH).identityFor('dashboard', 'ops').derivedId;
const NOTES = ['noteDashboardCreateDraft', 'noteDashboardCreateDispatch', 'noteDashboardCreateAnswer', 'noteSaved'];
const K = Symbol('forks');
const hash = (v) => crypto.createHash('sha256').update(canonicalJson(v)).digest('hex');
// The dashboard create receipt of the attempt still open in the store (the commit retires it).
const receiptOf = (store) => { const a = store.snapshot().envelope.attempts.find((x) => x.dashboardCreate); return a ? a.dashboardCreate : null; };
const codesOf = (err) => { const out = []; for (let e = err; e && out.length < 8; e = e.cause) out.push(e.code); return out; };

// One engine settle of DASH. `dry(predicted)`: what the selection's dry create answers in place of the body it worked out;
// `status(entry, n)`: the server's answer to the n-th create POST in place of the in-memory Dataverse's; `note[name](a)`: runs
// before the store's own note `name` (it may throw); `beforeAdd(ctx)`: runs in the membership callback before its add.
// `world`: the service, the maker's SDK workspace folder and the binding store's folder a later run reopens (one lease is one
// run); `storage(s)`: the provision SDK's workspace storage in place of `s`; `ready()`: runs once that workspace is initialized.
async function engineCreate({ dry = (b) => b, status = () => null, note = {}, beforeAdd = null, ends = 'ok', world = null, storage = (s) => s, ready = () => {} } = {}) {
  const wire = world ? world.wire : createManagedWire({ platform: { createPublishesDashboardCaptions: false } });
  const out = { events: [], membership: null, tokens: [] };
  const ev = out.events;
  const real = {};
  // `note.noteAttemptNotStarted`, when given, stands in front of the store's not-started note as `note` does for the others.
  const override = Object.fromEntries([...NOTES, 'commitGroup', ...(note.noteAttemptNotStarted ? ['noteAttemptNotStarted'] : [])].map((name) => [name, (...a) => {
    ev.push(NOTES.includes(name) ? `${name.replace(/^note(DashboardCreate)?/, '').toLowerCase()} ${a[2] ? 'keyed' : 'unkeyed'}` : name);
    if (note[name]) note[name](a);
    const r = real.store[name](...a);
    if (name === 'noteDashboardCreateDispatch') out.tokens.push(receiptOf(real.store).dispatchToken);
    return r;
  }]));
  let posts = 0;
  const answer = async (req, entry) => {
    if (entry.method !== 'GET') ev.push(`${entry.method} ${entry.path.split('?')[0].split('/').pop()}`);
    if (/AddSolutionComponent$/.test(entry.path)) return 204;
    if (entry.method === 'POST' && /\/systemforms(\?|$)/.test(entry.path)) { const s = status(entry, ++posts); if (s) return s; }
    const r = await wire.request({ method: entry.method, url: `${real.origin}${entry.path}`, body: entry.body || null, headers: {} });
    return { status: r.statusCode, headers: { ...(r.body ? { 'Content-Type': 'application/json' } : {}), ...(r.headers || {}) }, body: r.body || '' };
  };
  // The root's dry create for the scope's declared row over the workspace it registered (engine/build/dry-opener.js dryFor, the
  // recipe stood in for by the push's own body worked out over that workspace).
  const dryFor = ({ kinds, sdk, id }) => async (kind, i, artifact) => {
    ev.push('dry');
    assert.deepEqual([kinds, kind, i], [['dashboard'], 'dashboard', id]);
    return dry(await expectedCreateBody(sdk, FAMILY, i, artifact));
  };
  // The lease's provision base: the real maker SDK over the attempt's own Dataverse client, as the build root makes its bases.
  const basesOf = async ({ view, origin }) => {
    if (world) world.port = Number(new URL(origin).port);
    const sdk = createMakerSdk({ workspaceStorage: storage(createNodeWorkspaceStorage(world ? world.workspaceDir : makeTempDir('dash-lease-'))), instanceUrl: origin, httpClient: { ...view.dataverse }, languageCode: 1033 });
    await sdk.initWorkspace();
    ready();
    return Object.freeze({ provision: sdk, sdk });
  };
  const derive = (_clients, bind) => ({ [K]: { fork: (ws) => ws.withTransport((t) => bind(t, 'dataverse')) } });
  await grantLease(async (ctx) => {
    Object.assign(real, { store: ctx.real, origin: ctx.origin });
    const sdk = ctx.bases.provision;
    const scope = declaredScope({ purpose: 'dashboard', operation: 'build', base: 'provision' }, { group: null, pinned: undefined, found: null, catalog: catalogFor(DASH), key: 'ops' });
    assert.equal(scope.target, ID);
    const coordinator = boundCoordinator({ workspaces: (s) => ctx.lc.workspaces(s) }, scope, ctx.lp.publication);
    const ensureMembership = async (arg, m) => {
      out.atAdd = receiptOf(ctx.real);
      if (beforeAdd) beforeAdd(ctx);
      out.membership = m ? await settled(m.addSolutionComponent({ componentId: ID, componentType: 60, solutionUniqueName: SOL })) : 'no child';
    };
    const w = { sdk, store: ctx.store, barrier: ctx.barrier, wire };
    out.result = await withDashboardWorkspaceScope({ sourceSdk: sdk, coordinator }, async (s) => {
      try { return await settle(w, DASH, { workspaceScope: s, sendObserver: null, approvals: {}, ensureMembership }); } finally { out.isolated = s.isolated; }
    }).catch((err) => ({ err }));
    out.receipt = receiptOf(ctx.real) || out.atAdd || null;
    out.group = ctx.real.readGroup('dashboard', 'ops');
    out.creates = ctx.seen.filter((x) => x.method === 'POST' && /\/systemforms(\?|$)/.test(x.path)).map((x) => JSON.parse(x.body));
  }, { receipts: true, fork: (child, ws) => child[K].fork(ws), dryFor, derive, override, answer, basesOf, ends, storeDir: world ? world.storeDir : null, listenPort: world ? world.port || 0 : 0 });
  return out;
}

test('a new declared dashboard on the engine route: dry create, then its draft, dispatch and answer noted with the claim\'s key around the one create POST, then saved, the add and the commit; the body is the one the dry create worked out', async () => {
  const out = await engineCreate();
  assert.equal(out.result.err, undefined, String(out.result.err && out.result.err.stack));
  assert.deepEqual(out.events, ['dry', 'draft keyed', 'dispatch keyed', 'POST systemforms', 'answer keyed', 'saved keyed', 'POST AddSolutionComponent', 'commitGroup']);
  assert.equal(out.membership, 204);
  assert.equal(out.creates.length, 1);
  assert.deepEqual({ ...out.receipt, dispatchToken: typeof out.receipt.dispatchToken, sendEpoch: typeof out.receipt.sendEpoch }, {
    formatVersion: 1, rootId: ID, sendEpoch: 'number', draftSha256: out.receipt.draftSha256, bodySha256: hash(out.creates[0]), dispatchToken: 'string', acknowledged: true,
  });
});

test('a dry create that fails is a draft not worked out: no note, no mark and no POST, and nothing joins the solution', async () => {
  const out = await engineCreate({ dry: () => { throw new Error('the dry create could not read the draft'); } });
  assert.ok(codesOf(out.result.err).includes('create-local-draft-changed'), `coded: ${codesOf(out.result.err)}`);
  assert.deepEqual([out.events, out.creates.length, out.membership], [['dry'], 0, null]);
});

test('a dry create whose body is not the one the push sends: the receipt is prepared for the dry body, the pin refuses the other, and no mark, POST or add follows', async () => {
  const out = await engineCreate({ dry: (b) => ({ ...b, description: 'not the body the push sends' }) });
  assert.ok(out.result.err, 'refused');
  assert.deepEqual([out.events, out.creates.length, out.membership], [['dry', 'draft keyed'], 0, null]);
  assert.deepEqual([out.receipt.dispatchToken, out.receipt.acknowledged], [null, false]);
});

test('a create the service answers as a deadlock victim is sent once inside its one receipt: the write is unknown, never acknowledged, and no add follows', async () => {
  // A SQL deadlock victim (final SQL number 1205) answers a 500. The client re-sends only a service-protection 429 that asks for a wait,
  // so the create is handed back after its one send and its outcome is unknown: the receipt keeps its one dispatch identity, never
  // acknowledged, and the group stays in `sending` for the next run to settle by reading, never by sending another create.
  const deadlock = { status: 500, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80044150', message: ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205' } }) };
  const out = await engineCreate({ status: (entry, n) => (n === 1 ? deadlock : null) });
  assert.ok(codesOf(out.result.err).includes('dashboard-write-unknown'), `coded: ${codesOf(out.result.err)}`);
  assert.deepEqual(out.events, ['dry', 'draft keyed', 'dispatch keyed', 'POST systemforms']);
  assert.deepEqual([out.creates.length, out.tokens.length, out.membership], [1, 1, null]);
  assert.deepEqual([out.receipt.dispatchToken, out.receipt.acknowledged], [out.tokens[0], false]);
  assert.equal(out.group.pending.phase, 'sending');
});

test('a create whose answer note fails surfaces that failure: never acknowledged, never saved, nothing joins the solution', async () => {
  const failure = Object.assign(new Error('the answer note could not be written'), { code: 'EIO' });
  const out = await engineCreate({ note: { noteDashboardCreateAnswer: () => { throw failure; } }, ends: 'failed' });
  assert.ok(out.result.err, 'refused');
  assert.ok(codesOf(out.result.err).includes('EIO') || String(out.result.err.stack).includes(failure.message), `the original failure: ${codesOf(out.result.err)}`);
  assert.deepEqual([out.events, out.membership, out.receipt.acknowledged], [['dry', 'draft keyed', 'dispatch keyed', 'POST systemforms', 'answer keyed'], null, false]);
});

test('a raw write of the store\'s own handle after the receipt and before the membership breaks the claim: the add is refused unsent', async () => {
  const out = await engineCreate({ beforeAdd: (ctx) => { const a = ctx.real.snapshot().envelope.attempts.find((x) => x.sendWindow); ctx.real.noteAttemptDispatch(a.token, a.sendWindow.epoch); } });
  assert.equal(out.membership, 'gate-scope-refused');
  assert.ok(!out.events.includes('POST AddSolutionComponent'));
  assert.equal(out.receipt.acknowledged, true);
});
// The next run of a create an earlier run left in `sending`: each run is its own lease over the same service, the maker's SDK
// workspace and the binding store, as one build process is one lease.
const nextWorld = () => ({ wire: createManagedWire({ platform: { createPublishesDashboardCaptions: false } }), workspaceDir: makeTempDir('dash-lease-ws-'), storeDir: makeTempDir('dash-lease-store-') });

// The maker's SDK workspace that cannot record what it is handed once `armed`: the local write of the draft (before any
// receipt) or of the create's answer (after the receipt is acknowledged) fails, as a full or read-only disk does.
const failingStorage = (state) => (s) => Object.create(s, { writeTextAtomic: { value: (...a) => { if (state.armed) throw Object.assign(new Error('the workspace could not record it'), { code: 'EIO' }); return s.writeTextAtomic(...a); } } });
const RECEIPTED = ['dry', 'draft keyed', 'dispatch keyed', 'POST systemforms', 'answer keyed', 'saved keyed', 'POST AddSolutionComponent', 'commitGroup'];

test('a create an earlier run left in sending with nothing sent continues in the next run, receipted: the claim is handed the receipt and one create POST leaves through it', async () => {
  const world = nextWorld();
  const state = { armed: false };
  const first = await engineCreate({ world, storage: failingStorage(state), ready: () => { state.armed = true; } });
  assert.ok(codesOf(first.result.err).includes('EIO'), `coded: ${codesOf(first.result.err)}`);
  assert.deepEqual([first.events, first.creates.length, first.receipt, first.group.pending.phase], [[], 0, null, 'sending']);
  const out = await engineCreate({ world });
  assert.equal(out.result.err, undefined, String(out.result.err && out.result.err.stack));
  assert.deepEqual([out.result.result, out.isolated], [{ committed: true, recovered: true, continued: true }, false]);
  assert.deepEqual([out.events, out.creates.length, out.membership], [RECEIPTED, 1, 204]);
  assert.deepEqual([out.receipt.rootId, out.receipt.acknowledged, out.receipt.bodySha256], [ID, true, hash(out.creates[0])]);
});

test('a create acknowledged by its receipt that the earlier run could not record resumes in the next run in an isolated recovery workspace, receipted: one create POST leaves through the receipt', async () => {
  const world = nextWorld();
  const state = { armed: false };
  const first = await engineCreate({ world, storage: failingStorage(state), status: () => { state.armed = true; return null; } });
  assert.ok(codesOf(first.result.err).includes('dashboard-write-unknown'), `coded: ${codesOf(first.result.err)}`);
  assert.deepEqual([first.events, first.receipt.acknowledged, first.group.pending.phase], [['dry', 'draft keyed', 'dispatch keyed', 'POST systemforms', 'answer keyed'], true, 'sending']);
  // The service lost what the acknowledged create made, so the next run has it to make again.
  world.wire.saved.delete(ID);
  world.wire.published.delete(ID);
  const out = await engineCreate({ world });
  assert.equal(out.result.err, undefined, String(out.result.err && out.result.err.stack));
  assert.deepEqual([out.result.result, out.isolated], [{ committed: true, recovered: true, resumed: true }, true]);
  assert.deepEqual([out.events, out.creates.length, out.membership], [RECEIPTED, 1, 204]);
  assert.deepEqual([out.receipt.rootId, out.receipt.acknowledged, out.receipt.bodySha256, out.receipt.draftSha256], [ID, true, hash(out.creates[0]), first.receipt.draftSha256]);
  assert.ok(out.receipt.sendEpoch > first.receipt.sendEpoch);
});
// What a write whose outcome the push could not report tells the maker (dashboard-write-unknown): it says what the store's receipt
// proves of the create and no more, and offers the adoption approval only for a create its receipt shows was sent unacknowledged.
// The stop's own message: the innermost error carrying the code (the settle's wrappers carry it with their own summary).
const unknownWrite = (err) => { let said = null; for (let e = err; e; e = e.cause) if (e.code === 'dashboard-write-unknown') said = e.message; return said; };
const unconfirmed = `The build could not confirm the create of dashboard 'ops'. It may exist at ${ID}. The build stopped rather than sending another create to find out. Keep the workspace copy and check that ID.`;
// A stop whose create may have run carries, in words, the write receipt of the typed SDK's push facts (what was written for certain, what
// is not known, the server's answer); a stop the store proves never started carries none, so it cannot say the row is not known.
const receiptWords = `(nothing written for certain; not known: dashboard ${ID}; the server's answer: CONNECTION_ERROR)`;

test('a create acknowledged by its receipt whose answer the workspace could not record says the create was acknowledged, and offers no adoption', async () => {
  const state = { armed: false };
  const out = await engineCreate({ world: nextWorld(), storage: failingStorage(state), status: () => { state.armed = true; return null; } });
  assert.equal(out.receipt.acknowledged, true);
  const said = unknownWrite(out.result.err);
  assert.ok(said && said.includes(`Dataverse acknowledged the create of dashboard 'ops' at ${ID}, but the build did not finish this step. Keep the workspace copy and run the build again to check that ID.`), said);
  assert.ok(!/authorize|adopt/.test(said), said);
});

test('a create sent and left unacknowledged, its outcome unknown, says it may exist at its ID and how to adopt it', async () => {
  // A 503 may sit in front of a create that ran: the create is not sent again and its outcome stays unknown.
  const unavailable = { status: 503, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040216', message: 'Service unavailable' } }) };
  const out = await engineCreate({ status: () => unavailable });
  assert.deepEqual([out.creates.length, out.receipt.acknowledged, typeof out.receipt.dispatchToken], [1, false, 'string']);
  const said = unknownWrite(out.result.err);
  assert.equal(said, `${unconfirmed} If it is the dashboard you want to adopt, run the build again with --authorize adopt:dashboard:ops. ${receiptWords}`);
});

// A create refused by the service protection limits, its wait declined: its not-started note lets the store prove the attempt never
// started, and only then does the stop say no attempt created the row. A note the store could not write proves nothing: the stop
// reports the 429, says the row may exist and offers the adoption approval, and promises no retry.
const throttled = { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '3600' }, body: JSON.stringify({ error: { code: '0x80072322', message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } }) };
test('a create the service protection limits refused says no attempt created the row only when its not-started note was written; with that note failed it reports the 429 as uncertain and offers adoption', async () => {
  const noted = await engineCreate({ status: () => throttled });
  assert.deepEqual([noted.creates.length, noted.receipt.acknowledged], [1, false]);
  assert.equal(unknownWrite(noted.result.err), 'Dataverse rate-limited this create (HTTP 429). No attempt created the row. Wait before running the build again.');
  const failure = Object.assign(new Error('the not-started note could not be written'), { code: 'EIO' });
  const failed = await engineCreate({ status: () => throttled, note: { noteAttemptNotStarted: () => { throw failure; } } });
  assert.deepEqual([failed.creates.length, failed.receipt.acknowledged, failed.events.includes('noteAttemptNotStarted')], [1, false, true]);
  assert.equal(unknownWrite(failed.result.err), `Dataverse rate-limited the create of dashboard 'ops' (HTTP 429), but this workspace does not prove that nothing the attempt sent was carried out, so the row at ${ID} may exist. The build stopped rather than sending the create again. Keep the workspace. Check that ID. If it is the dashboard you want to adopt, run the build again with --authorize adopt:dashboard:ops. ${receiptWords}`);
});

test('a create with no usable receipt, its outcome unknown, says it may exist at its ID and offers no adoption; an edit says it may have been applied', () => {
  const { unknownWriteMessage } = require('../../../../../../plugins/model-apps/scripts/host/dashboard-recovery-workspace.js');
  const pending = { root: { id: ID }, baseGeneration: null };
  const store = (p) => ({ readGroup: () => ({ pending: p }) });
  for (const p of [null, pending, { ...pending, dashboardCreate: { formatVersion: 1, rootId: ID, draftSha256: 'a'.repeat(64), dispatchToken: null, acknowledged: false } }]) {
    assert.equal(unknownWriteMessage({ key: 'ops', store: store(p) }, { id: ID, create: true }), unconfirmed);
  }
  assert.equal(unknownWriteMessage({ key: 'ops', store: { readGroup: () => { throw new Error('unreadable'); } } }, { id: ID, create: true }), unconfirmed);
  assert.equal(unknownWriteMessage({ key: 'ops', store: store(pending) }, { id: ID, create: false }),
    `Run the same command again: it reads the dashboard first, and goes on, or shows what is there and asks. The build could not confirm the edit of dashboard 'ops' at ${ID}, and it may have been applied.`);
});
