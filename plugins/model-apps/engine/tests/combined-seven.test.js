'use strict'; // @test area=gates layer=root kind=behaviour
// The seven write facets TOGETHER through the write root (engine/gates/write-root.js), in the strict bundle: the root and the
// request scope module bundled by the engine's own bundler into ONE bundle (one copy of every module, as in the host's), the
// bundle scanned with no finding allowed, and evaluated in a strict realm of mode 'throw' (helpers/strict-realm.js) — every
// ambient lookup refused — whose only reach to the host is the bridge (helpers/realm-bridge.js). The host's pieces cross it:
// the memory host's ports (its http port is the strict fake Web API, so every request is an expectation and every byte is
// in `api.sent`), the evidence beside the port, the stores, the barrier and the content kits. Nothing here is a stand-in for a
// module: each facet is the real one of the bundle, reached through the root's own gate run.
//
// The realm's denial is checked before anything runs in it: a canary's read of a host global and of the clock must be
// refused and recorded, and they stay the realm's only record (a realm with its denial switched off fails every test).
//
// Built here: configuration (the root's command), a workflow effect nested beneath it, a theme read, a create run's pin and
// push, a managed create set, a dashboard receipt and a publish permit in one run on the Dataverse audience, with the compat
// audience beside it; two runs with equal ids over isolated stores and barriers, one barrier holding the table back — the
// held run's publish withheld, the other's sent (and, as the control, one shared barrier holding both back); a ticket lifted
// from one run refused by the other, both ways; nested and sibling scopes, a sibling's row refused before the scope's own
// effect is spent; a $batch — malformed, a duplicate, missing or non-numeric Content-ID and a wrong inner If-Match refused
// whole with no row sealed, and a reads-only batch counted as ONE outer POST by an attempt window; normal, failed, cancelled
// and closed at the port's wait, at a managed create set's seal (the store's own seal held) and at the receipt's answer note
// (and closed while that note is held); the receipt saved before its answer is delivered; a late success and a late 412 for
// the original attempt kept as evidence. Codes and the exact bytes sent are asserted, not statuses alone.
//
// OPTIONS: no role of the root admits it and no client of the root has a method that sends it, so it cannot reach a counter
// through the root; that is pinned at the root (write-root.test.js, every role's rule refuses it) and below it, where the
// hand-off reads it as a read like the run's own count (gate-dispatch.test.js, request-snapshot.js READS).
//
// The other mark and journal waits, and where each is held — not here unless named above:
//   - an attempt window's dispatch note (store.noteAttemptDispatch): write-root.test.js (a request held in the mark, the end
//     draining it; a policy, a hold or a cancel while it waits) and gate-dispatch.test.js;
//   - a window store's lease around the port call (holdEpoch): write-root.test.js (a publication hold, a cancel inside it);
//   - the receipt's dispatch note (noteDashboardCreateDispatch): write-root.test.js (a rejected note) and gate-dispatch.test.js;
//   - a workflow effect's dispatching mark (the effect store's): gate-run.test.js, below the root;
//   - a managed completion effect's seal (markRowEffectDispatch) and a held seal rechecked at the hand-off:
//     gate-managed-create.test.js, below the root;
//   - a create run's draft prepare: gate-managed-create.test.js, below the root;
//   - the permit's dispatch journal (onDispatch) is answered synchronously at the send by contract (scripts/lib/publication-barrier.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { bundleEngine } = require('../../scripts/host/bundle-engine.js');
const { scanBundle, createStrictRealm } = require('./helpers/strict-realm.js');
const { createBridge } = require('./helpers/realm-bridge.js');
const { createMemoryHost } = require('./helpers/memory-host.js');
const { offerBinding } = require('./helpers/offer-binding.js');
const { canonicalJson } = require('../contract/canonical.js');
const { sha256Hex } = require('../support/sha256.js');
const { createPublicationBarrier } = require('../../scripts/lib/publication-barrier.js');
const S = require('../../scripts/tests/helpers/request-scope-scenarios.js');
const D = require('../../scripts/tests/helpers/gate-pairs-dispatch.js');
const R = require('../../scripts/tests/helpers/managed-rows.js');
const B = require('../../scripts/tests/helpers/managed-batch.js');
const MCT = require('../../scripts/lib/managed-create-transport.js');
const MCB = require('../../scripts/lib/managed-create-batch.js');
const { notStartedAnswer, dataverseErrorCode } = require('../../scripts/lib/managed-feature-contract.js');
const { apiPath } = require('../../scripts/lib/workflow-effect-context.js');

const ORIGIN = S.ORG;
const API = '/api/data/v9.2';
const TOKEN = 'combined-seven-token-0123456789abcdef';
const APP = '11111111-1111-4111-8111-111111111111';
const VIEW_ID = 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1';
const ENV_VALUE = `${API}/environmentvariablevalues(c3c3c3c3-c3c3-4c3c-8c3c-c3c3c3c3c3c3)`;
const PUBLISHERS = `${API}/publishers?$select=publisherid&$filter=${encodeURIComponent("customizationprefix eq 'x'")}`;
const ACCOUNT = Object.freeze({ type: 'table', table: 'account' });
const sha256Of = (body) => sha256Hex(canonicalJson(body));
// The managed create set's content kit, as scripts/tests/helpers/gate-pairs.js hands it to its explicit side.
const KIT = Object.freeze({
  apiPath, sentProjection: MCT.sentProjection, answerOf: MCT.answerOf, batchConfig: MCB.batchConfig, parseCustomApiChangeset: MCB.parseCustomApiChangeset,
  constituentFault: MCB.constituentFault, readChangesetAnswer: MCB.readChangesetAnswer, MAX_BATCH_PARTS: MCB.MAX_BATCH_PARTS, ROLES: MCB.ROLES,
  notStartedAnswer, dataverseErrorCode,
});

const dirs = [];
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });
const newDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'combined-seven-')); dirs.push(d); return d; };
const refusal = (code, message) => Object.assign(new Error(message), { code });
const codeOf = (e) => (e !== null && typeof e === 'object' && typeof e.code === 'string' ? e.code : `${e && e.name}: ${e && e.message}`);
const settle = (p) => Promise.resolve(p).then((res) => res.status, codeOf);
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

// THE STRICT BUNDLE: built once for the file.
let built = null;
function strict() {
  if (built) return built;
  const bundle = bundleEngine({ entries: { writeRoot: 'gates/write-root.js', scope: 'context/request-scope.js' } });
  const findings = scanBundle(bundle);
  assert.deepEqual(findings.map((f) => `${f.file}:${f.line} ${f.kind} ${f.name}`), [], 'the bundle holds no code the engine may not run');
  const realm = createStrictRealm({ mode: 'throw' });
  const bridge = createBridge({ inner: realm });
  const X = bridge.toOuter(realm.evaluate(bundle.code, { filename: 'combined-seven.bundle.js', owner: 'engine', modules: bundle.modules }));
  // The negative control: the realm the bundle runs in really refuses an ambient reach — a read of a host global and a
  // read of the clock — and records it. A realm whose denial or record were switched off would run every test below just
  // as green, so the proof stops here instead. The two canary lines stay the realm's only record: realmClean holds every
  // test to exactly them.
  const canary = (code) => { try { realm.evaluate(code, { filename: 'combined-seven.canary.js', owner: 'canary' }); return 'not refused'; } catch (e) { return String(e && e.message); } };
  assert.deepEqual([canary('process.version'), canary('Date.now()')], [
    "strict realm: a read of the global 'process' at combined-seven.canary.js:1",
    "strict realm: a call of 'Date.now' at combined-seven.canary.js:1",
  ], 'the realm refuses an ambient read');
  const canaries = realm.leaks();
  assert.equal(canaries.length, 2, 'the realm recorded each refusal');
  built = { realm, X, canaries, modules: bundle.modules.map((m) => m.path) };
  return built;
}

// One write operation: the memory host (its http port the strict fake Web API), the port's evidence beside it — each port call
// recorded as accepted and flushed, as the Node adapter's evidenced port records them — and a root made by the
// bundle's createWriteRoot. `hold(call)` answers a promise the call's reply waits for after it arrived (a reply held on the
// wire), or nothing.
function operation({ effects = S.emptyEffectStore(), barrier = null, compat = null, hold = () => null, admitSend } = {}) {
  const { X } = strict();
  const host = createMemoryHost({ credentials: 'engine' });
  const attempts = [];
  const binding = offerBinding();
  const http = host.ports.http;
  const port = {
    ...http,
    send: (call) => {
      const offer = binding.offerOf(call);
      const out = http.send(call);
      attempts.push(Object.freeze({ method: call.method, offer, accepted: true, delivery: 'flushed' }));
      const held = hold(call);
      return held ? out.then((o) => held.then(() => o)) : out;
    },
  };
  const evidence = { covers: (h) => h === port, attempts: () => attempts.slice(), offers: binding.offers };
  const root = X.writeRoot.createWriteRoot({
    transport: {
      http: port, clock: host.ports.clock, entropy: host.ports.entropy, url: host.ports.url, cancel: host.ports.cancel,
      dataverseOrigin: (text) => (text.replace(/\/+$/, '') === ORIGIN ? ORIGIN : null),
      target: ORIGIN, makeError: refusal, deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024,
    },
    evidence, effects, dispatch: D.D_KIT, managedCreate: KIT, barrier, ...(admitSend ? { admitSend } : {}),
    sources: { dataverse: { audience: 'dataverse', getToken: () => TOKEN }, ...(compat ? { powerapps: { audience: 'powerapps', ...compat } } : {}) },
  });
  // Every request the port sent, as `METHOD path body-text`, in order: the bytes, not a summary of them.
  const sent = () => host.http.sent.map((r) => `${r.method} ${r.url.slice(ORIGIN.length)}${r.body ? ` ${r.body.toString('utf8')}` : ''}`);
  return { host, root, attempts, sent };
}

// The engine realm touched nothing outside its allow-list, after its microtasks have drained.
async function realmClean() {
  const { realm, canaries } = strict();
  await realm.drain();
  assert.deepEqual(realm.leaks(), canaries);
}

// A managed binding store with one attempt prepared and marked sending, and the create set over it (gate-managed-create.test.js).
function storeWithSet(dir = newDir()) {
  const store = R.open(dir);
  const [token] = store.prepareAttemptSet([R.apiPlan()]);
  const [entry] = store.markAttemptSetSending([{ token, expected: R.apiExpected() }]);
  return { store, token, set: { store, entries: [entry], classify: R.apiClassifier(token), deleteCode: 'configuration-protected-removal-unsupported' } };
}
const CREATED = () => ({ status: 201, body: { customapiid: R.API, CustomAPIRequestParameters: [{ customapirequestparameterid: R.REQ, uniquename: 'p' }] } });
const VIEW_FAMILIES = Object.freeze({ view: { collection: 'savedqueries', idField: 'savedqueryid' } });
const viewDraft = (id) => ({ savedqueryid: id, name: 'Active Accounts' });

const msg = (p) => Promise.resolve().then(() => p()).then((r) => r.status, (e) => `${e.code || e.name}: ${e.message}`);
const PUBLISH = `${S.API}/PublishXml`;
const twice = async (p) => [await settle(p.dataverse.post(PUBLISH, D.publishOf(['account']))), await settle(p.dataverse.post(PUBLISH, D.publishOf(['account'])))];

test('the strict bundle: the root and the request scope module in one bundle — one copy of each module, nothing the engine may not run', async () => {
  const { modules } = strict();
  assert.equal(new Set(modules).size, modules.length);
  for (const m of ['gates/write-root.js', 'gates/gate-run.js', 'gates/dispatch-facets.js', 'gates/create-facets.js', 'gates/theme-facets.js', 'context/request-scope.js', 'transport/run-transport.js']) assert.ok(modules.includes(m), m);
  await realmClean();
});

test('one write operation runs the seven facets beneath its command: configuration, a workflow effect, a theme read, a create run, a managed create set, a dashboard receipt and a publish permit on the Dataverse audience, the compat audience beside them — each request sent once, with its exact bytes', async () => {
  const f = S.fakeEffectStore(sha256Of);
  f.effect.expectedVersion = 'W/"1"';
  const compatCalls = [];
  const w = operation({ effects: f.store, barrier: createPublicationBarrier(), compat: { get: async (url) => { compatCalls.push(url); return { status: 200, body: {} }; } } });
  const { host, root } = w;
  const run = root.run;
  host.http.expect({ method: 'PATCH', path: ENV_VALUE, body: { value: 'x' }, reply: { status: 204 } });
  host.http.expect({ method: 'PATCH', path: `${API}/workflows(${S.ROW_A})`, headers: { 'If-Match': 'W/"1"' }, body: f.body, reply: { status: 204 } });
  host.http.expect({ method: 'GET', path: PUBLISHERS, reply: { status: 200, body: { value: [{ publisherid: 'd4d4d4d4-d4d4-4d4d-8d4d-d4d4d4d4d4d4' }] } } });
  host.http.expect({ method: 'PATCH', path: ENV_VALUE, body: { value: 'y' }, reply: { status: 204 } });
  host.http.expect({ method: 'POST', path: `${API}/savedqueries`, body: viewDraft(VIEW_ID), reply: { status: 204 } });
  host.http.expect({ method: 'POST', path: `${API}/customapis`, anyBody: true, reply: CREATED() });
  host.http.expect({ method: 'POST', path: `${API}/systemforms`, body: D.FORM, reply: { status: 204 } });
  host.http.expect({ method: 'POST', path: `${API}/PublishXml`, body: D.publishOf(['account']), reply: { status: 204 } });
  root.connect('dataverse');
  const compat = root.connect('compat');
  const trace = [];
  const { store: mcStore, set } = storeWithSet();
  run.bindManagedCreateStore(mcStore);
  const hook = run.materialisedHook({ store: {}, families: VIEW_FAMILIES, prepare: async ({ id }) => viewDraft(id) });
  const out = await root.command(root.views(), async (s) => ({
    configuration: await settle(s.dataverse.patch(`${ORIGIN}${ENV_VALUE}`, { value: 'x' })),
    workflow: await s.withScope(run.workflowEffect(f.effect), (e) => settle(e.dataverse.patch(`${S.API}/workflows(${S.ROW_A})`, f.body, { headers: { 'If-Match': 'W/"1"' } }))),
    // The theme operation's scope counts what it sends: its read, and a write of its own.
    theme: await s.withScope(run.themeRead({ appId: APP }), async (t) => [await settle(t.dataverse.get(`${ORIGIN}${PUBLISHERS}`)), await settle(t.dataverse.patch(`${ORIGIN}${ENV_VALUE}`, { value: 'y' })), t.themeRead.reads, t.themeRead.writes, t.themeRead.incomplete]),
    // The create's pin: a create of the pinned row whose content is not the draft is refused unsent; the draft itself leaves.
    create: await s.withScope(run.createRun(), async (c) => {
      await hook(c, { kind: 'view', id: VIEW_ID });
      return [c.createRun.pinned, await settle(c.dataverse.post(`${S.API}/savedqueries`, { ...viewDraft(VIEW_ID), name: 'Other' })), await settle(c.dataverse.post(`${S.API}/savedqueries`, viewDraft(VIEW_ID)))];
    }),
    managed: await run.runManagedCreateSet(s, set, (m) => settle(m.dataverse.post(`${S.API}/customapis`, R.apiBody()))),
    receipt: await run.runDashboardReceipt(s, D.receiptOf(D.fakeStore(trace)), (x) => settle(x.dataverse.post(D.FORMS, D.FORM))),
    permit: await run.runPublishPermit(s, D.permitOf(trace, 'p1', ACCOUNT), twice),
    compat: [await settle(compat.get('https://api.powerapps.com/providers/Microsoft.PowerApps/connections')), await settle(compat.patch('https://api.powerapps.com/providers/x', {}))],
  }));
  assert.deepEqual(JSON.parse(JSON.stringify({ ...out, managed: [out.managed.value, out.managed.error, out.managed.localError, Array.from(out.managed.facts, (x) => [x.kind, x.outcome, x.status])] })), {
    configuration: 204,
    workflow: 204,
    theme: [200, 204, 1, 1, null],
    create: [1, 409, 204],
    managed: [201, null, null, [['customApi', 'acknowledged', 201], ['customApiRequestParameter', 'acknowledged', 201]]],
    receipt: 204,
    permit: [204, 409],
    compat: [200, 'WRITE_METHOD_REFUSED'],
  });
  assert.deepEqual(w.sent(), [
    `PATCH ${ENV_VALUE} {"value":"x"}`,
    `PATCH ${API}/workflows(${S.ROW_A}) {"name":"rule","clientdata":"{}"}`,
    `GET ${PUBLISHERS}`,
    `PATCH ${ENV_VALUE} {"value":"y"}`,
    `POST ${API}/savedqueries {"savedqueryid":"${VIEW_ID}","name":"Active Accounts"}`,
    `POST ${API}/customapis {"uniquename":"contoso_api","customapiid":"${R.API}","CustomAPIRequestParameters":[{"uniquename":"p","customapirequestparameterid":"${R.REQ}","parent":"${R.API}"}]}`,
    `POST ${API}/systemforms ${JSON.stringify(D.FORM)}`,
    `POST ${API}/PublishXml {"ParameterXml":"<importexportxml><entities><entity>account</entity></entities></importexportxml>"}`,
  ]);
  assert.equal(w.attempts.length, 8, 'each request one physical attempt, its acceptance and bytes on the evidence');
  assert.deepEqual([f.marks, f.effect.state], [['dispatching effect-1'], 'dispatching']);
  assert.deepEqual(trace, ['note receipt-dispatch attempt-1', 'note receipt-answer attempt-1 dt-1', 'permit dispatch']);
  assert.deepEqual(mcStore.snapshot().envelope.attempts[0].rowProtocol.rows.map((r) => [r.kind, r.dispatched]), [['customApi', true], ['customApiRequestParameter', true]]);
  assert.deepEqual(compatCalls, ['https://api.powerapps.com/providers/Microsoft.PowerApps/connections']);
  assert.deepEqual([...run.draftRefusals().keys()], [`view\u0000${VIEW_ID}`], 'the refused push is the draft\'s refusal');
  const end = await root.end();
  assert.deepEqual([end.status, end.cleanup.length], ['ok', 0]);
  host.assertDone();
  await realmClean();
});

// Two operations with equal ids, run at once, the first one's barrier holding `account` back (a block, as a refused view of
// that table sets one): each run's facets read only the barrier its root was made with, so the held run's publish is
// withheld unsent and the other's leaves. `barriers` hands each run its barrier: two of its own, or one shared.
async function heldAndFree(barriers) {
  const one = (barrier, held) => {
    const f = S.fakeEffectStore(sha256Of);
    f.effect.expectedVersion = 'W/"1"';
    const w = operation({ effects: f.store, barrier });
    w.host.http.expect({ method: 'PATCH', path: `${API}/workflows(${S.ROW_A})`, anyBody: true, reply: { status: 204 } });
    w.host.http.expect({ method: 'POST', path: `${API}/systemforms`, anyBody: true, reply: { status: 204 } });
    if (!held) w.host.http.expect({ method: 'POST', path: `${API}/PublishXml`, anyBody: true, reply: { status: 204 } });
    w.root.connect('dataverse');
    return { w, f, trace: [] };
  };
  barriers[0].block('account', 'a view of account whose save was not read back');
  const runs = [one(barriers[0], true), one(barriers[1], barriers[1] === barriers[0])];
  const outs = await Promise.all(runs.map(({ w, f, trace }) => w.root.command(w.root.views(), async (s) => [
    await s.withScope(w.root.run.workflowEffect(f.effect), (e) => settle(e.dataverse.patch(`${S.API}/workflows(${S.ROW_A})`, f.body, { headers: { 'If-Match': 'W/"1"' } }))),
    await w.root.run.runDashboardReceipt(s, D.receiptOf(D.fakeStore(trace)), (x) => settle(x.dataverse.post(D.FORMS, D.FORM))),
    await w.root.run.runPublishPermit(s, D.permitOf(trace, 'p1', ACCOUNT), twice),
  ])));
  const got = [];
  for (const [i, { w, f, trace }] of runs.entries()) {
    got.push([outs[i], w.sent().map((line) => line.split(' ')[1].slice(API.length + 1).replace(/\(.*$/, '')), w.attempts.length, f.marks, trace]);
    assert.equal((await w.root.end()).status, 'ok');
    w.host.assertDone();
  }
  return JSON.parse(JSON.stringify(got));
}

test('two operations with equal ids — the same effect, attempt, receipt and permit tokens — over their own stores and barriers, run at once, the first one\'s barrier holding the table back: the held run\'s publish is withheld unsent, the other\'s leaves once, and neither sees the other\'s marks (control: given ONE barrier, both are withheld)', async () => {
  const notes = ['note receipt-dispatch attempt-1', 'note receipt-answer attempt-1 dt-1'];
  // A withheld publish is answered as the barrier answers one (a local 204, nothing sent), so the wire and the permit's
  // journal tell the two runs apart, not the status.
  const held = [[204, 204, [204, 204]], ['workflows', 'systemforms'], 2, ['dispatching effect-1'], [...notes, 'permit withheld', 'permit withheld']];
  const free = [[204, 204, [204, 409]], ['workflows', 'systemforms', 'PublishXml'], 3, ['dispatching effect-1'], [...notes, 'permit dispatch']];
  const own = await heldAndFree([createPublicationBarrier(), createPublicationBarrier()]);
  assert.deepEqual(own, [held, free], 'each run reads only its own barrier');
  const shared = createPublicationBarrier();
  assert.deepEqual(await heldAndFree([shared, shared]), [held, held], 'one barrier holds both runs back: the check above tells a shared barrier apart');
  await realmClean();
});

test('across two operations: a ticket lifted from one is refused by the other, both ways; another run\'s handle, view or permit is refused — nothing is sent (control: the lifted ticket is a real one, refused on its own run as borrowed)', async () => {
  const { X } = strict();
  const lifted = { a: [], b: [] };
  const a = operation({ barrier: createPublicationBarrier(), admitSend: (scope) => { lifted.a.push(scope); } });
  const b = operation({ barrier: createPublicationBarrier(), admitSend: (scope) => { lifted.b.push(scope); } });
  for (const w of [a, b]) w.host.http.expect({ method: 'PATCH', path: ENV_VALUE, anyBody: true, reply: { status: 204 } });
  const rawA = a.root.connect('dataverse');
  const rawB = b.root.connect('dataverse');
  const va = a.root.views();
  const vb = b.root.views();
  assert.equal(await settle(a.root.command(va, (s) => s.dataverse.patch(`${ORIGIN}${ENV_VALUE}`, { value: 'a' }))), 204);
  assert.equal(await settle(b.root.command(vb, (s) => s.dataverse.patch(`${ORIGIN}${ENV_VALUE}`, { value: 'b' }))), 204);
  const replay = (client, stolen) => () => client.patch(`${ORIGIN}${ENV_VALUE}`, { value: 'stolen' }, X.scope.withRequestScope({}, stolen));
  // Each run's transport claims its own ticket issuer, so another run's ticket is not even read as a ticket: it is no
  // ticket of this run.
  assert.deepEqual([
    await msg(replay(rawB, lifted.a[0])),
    await msg(replay(rawA, lifted.b[0])),
    await msg(replay(rawA, lifted.a[0])),
    await msg(() => va.withScope(b.root.run.configurationWrite(), (s) => s.dataverse.patch(`${ORIGIN}${ENV_VALUE}`, {}))),
    await msg(() => a.root.run.runDashboardReceipt(vb, D.receiptOf(D.fakeStore([])), (x) => x.dataverse.post(D.FORMS, D.FORM))),
    await msg(() => b.root.run.runPublishPermit(va, D.permitOf([], 'p1', ACCOUNT), (x) => x.dataverse.post(PUBLISH, D.publishOf(['account'])))),
  ], [
    'gate-scope-refused: a request was not sent: it carries no ticket of this run',
    'gate-scope-refused: a request was not sent: it carries no ticket of this run',
    'gate-scope-refused: a request was not sent: it carries a ticket its own call did not hand on',
    'gate-scope-refused: a configurationWrite scope was not opened: its handle belongs to another run',
    'TypeError: runDashboardReceipt: a view of this run is required (one the run made, not a copy of one or another run\'s)',
    'TypeError: runPublishPermit: a view of this run is required (one the run made, not a copy of one or another run\'s)',
  ]);
  assert.deepEqual([a.sent().length, b.sent().length, a.attempts.length, b.attempts.length], [1, 1, 1, 1]);
  for (const w of [a, b]) { await w.root.end(); w.host.assertDone(); }
  await realmClean();
});

test('sibling scopes at once, each its own effect\'s one write — a write of the sibling\'s row from the other, before its own effect is spent, is refused unsent for the row it names — and a theme read nested beneath one counts in its own scope', async () => {
  const f = S.fakeEffectStore(sha256Of, { rows: [S.ROW_B] });
  const second = f.extra[0];
  const w = operation({ effects: f.store });
  w.host.http.expect({ method: 'PATCH', path: `${API}/workflows(${S.ROW_A})`, body: f.body, reply: { status: 204 } });
  w.host.http.expect({ method: 'PATCH', path: `${API}/workflows(${S.ROW_B})`, body: second.body, reply: { status: 204 } });
  w.host.http.expect({ method: 'GET', path: PUBLISHERS, reply: { status: 200, body: { value: [] } } });
  w.root.connect('dataverse');
  const out = await w.root.command(w.root.views(), (s) => Promise.all([
    s.withScope(w.root.run.workflowEffect(f.effect), async (e) => [
      // The sibling's row FIRST, while this scope's own effect is still unspent: refused for the row it names, not as a
      // second change.
      await msg(() => e.dataverse.patch(`${S.API}/workflows(${S.ROW_B})`, second.body)),
      await msg(() => e.dataverse.patch(`${S.API}/workflows(${S.ROW_A})`, f.body)),
      await e.withScope(w.root.run.themeRead({ appId: APP }), async (t) => [await msg(() => t.dataverse.get(`${ORIGIN}${PUBLISHERS}`)), t.themeRead.reads, t.themeRead.writes]),
    ]),
    s.withScope(w.root.run.workflowEffect(second.effect), async (e) => [await msg(() => e.dataverse.patch(`${S.API}/workflows(${S.ROW_B})`, second.body))]),
  ]));
  assert.deepEqual(JSON.parse(JSON.stringify(out)), [
    ['managed-workflow-effect-mismatch: a request inside the body of businessRules "r1" was not sent: it targets another workflow row', 204, [200, 1, 0]],
    [204],
  ]);
  // The sibling's write left while this scope's refusal was being answered; the refused write spent nothing of effect-1.
  assert.deepEqual(f.marks, ['dispatching effect-2', 'dispatching effect-1']);
  assert.equal(w.sent().length, 3);
  await w.root.end();
  w.host.assertDone();
  await realmClean();
});

const READS_BATCH = 'batch_reads_0b0b0b0b-0000-4000-8000-000000000001';
const readsBatch = () => [
  `--${READS_BATCH}`, 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', '', `GET ${S.API}/accounts?$select=name HTTP/1.1`, 'Accept: application/json', '',
  `--${READS_BATCH}`, 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', '', `GET ${S.API}/contacts?$select=fullname HTTP/1.1`, 'Accept: application/json', '',
  `--${READS_BATCH}--`, '',
].join('\r\n');
const batchReply = (a) => ({ status: a.statusCode, headers: { 'Content-Type': a.headers['content-type'] }, body: a.body });

test('a $batch of a managed create set: the change set the set prepared leaves once, every row sealed; a preamble, a missing closing delimiter, a duplicate, a missing and a non-numeric Content-ID and a stale inner If-Match are each refused whole — no row sealed, nothing sent', async () => {
  const ok = B.changeset([B.rootOp(), B.reqOp(), B.respOp()]);
  const cases = {
    ok,
    'a preamble': `preamble\r\n${ok}`,
    'no closing delimiter': ok.replace(/--changeset_[^\r]*--\r\n/, ''),
    'a duplicate Content-ID': B.changeset([B.rootOp(), B.reqOp(B.reqBody(), { contentId: 1 }), B.respOp()]),
    'a missing Content-ID': B.changeset([B.rootOp(), B.reqOp(B.reqBody(), { mime: ['Content-Type: application/http', 'Content-Transfer-Encoding: binary'] }), B.respOp()]),
    'a non-numeric Content-ID': B.changeset([B.rootOp(), B.reqOp(B.reqBody(), { contentId: 'two' }), B.respOp()]),
    'a stale inner If-Match': B.changeset([B.rootOp(B.rootBody(), { etag: 'W/"14860001"' }), B.reqOp(), B.respOp()]),
  };
  const got = {};
  for (const [name, body] of Object.entries(cases)) {
    const w = operation();
    if (name === 'ok') w.host.http.expect({ method: 'POST', path: '/api/data/v9.0/$batch', body, reply: batchReply(B.answer(200, [B.rootPart(1), B.reqPart(2), B.respPart(3)])) });
    w.root.connect('dataverse');
    const { store, attempts, token } = await B.boundEdit(newDir());
    w.root.run.bindManagedCreateStore(store);
    const set = { store, entries: attempts.map(({ token: t, epoch }) => ({ token: t, epoch })), classify: B.driver(token), batch: { apiBase: B.API9, solution: R.SOL } };
    const out = await w.root.run.runManagedCreateSet(w.root.views(), set, (m) => settle(m.dataverse.postRaw(B.BATCH_URL, body, { headers: { 'Content-Type': `multipart/mixed;boundary=${B.BATCH_ID}` } })));
    const sealed = store.snapshot().envelope.attempts.filter((a) => a.token === token).flatMap((a) => a.rowProtocol.rows.filter((r) => r.dispatched)).length;
    got[name] = [out.value, out.localError && out.localError.message, sealed, w.sent().length, w.attempts.length];
    await w.root.end();
    w.host.assertDone();
  }
  const refused = (why) => ['managed-create-request-mismatch', `a $batch was not sent: ${why}`, 0, 0, 0];
  assert.deepEqual(got, {
    ok: [200, null, 3, 1, 1],
    'a preamble': refused('its framing is not one change set as the SDK writes it (it does not open with its batch boundary)'),
    'no closing delimiter': refused('its framing is not one change set as the SDK writes it (a body holds a boundary)'),
    'a duplicate Content-ID': refused('its framing is not one change set as the SDK writes it (its Content-IDs are not 1..N in order)'),
    'a missing Content-ID': refused('its framing is not one change set as the SDK writes it (a part does not have exactly the MIME headers of one HTTP operation)'),
    'a non-numeric Content-ID': refused('its framing is not one change set as the SDK writes it (a part does not have exactly the MIME headers of one HTTP operation)'),
    'a stale inner If-Match': refused('its part 1 is not conditional on the version the set holds'),
  });
  await realmClean();
});

test('a reads-only $batch in an open attempt window is ONE outer POST: one dispatch noted, one mutation counted, one request sent', async () => {
  const w = operation();
  const notes = [];
  w.host.http.expect({ method: 'POST', path: `${API}/$batch`, body: readsBatch(), reply: { status: 200, headers: { 'Content-Type': 'multipart/mixed; boundary=batchresponse_r' }, body: '--batchresponse_r--\r\n' } });
  w.root.connect('dataverse');
  const v = w.root.views();
  w.root.run.openAttemptWindow({ noteAttemptDispatch: (t) => { notes.push(`dispatch ${t}`); }, noteAttemptNotStarted: (t) => { notes.push(`not-started ${t}`); }, holdEpoch: (t, e, h) => h() }, 'attempt-1', 1);
  const counted = w.root.run.openWindow();
  assert.equal(await settle(v.dataverse.postRaw(`${S.API}/$batch`, readsBatch(), { headers: { 'Content-Type': `multipart/mixed;boundary=${READS_BATCH}` } })), 200);
  assert.deepEqual([notes, counted.count, w.sent().length, w.attempts.length], [['dispatch attempt-1'], 1, 1, 1]);
  await w.root.end();
  w.host.assertDone();
  await realmClean();
});

test('OPTIONS: no client of the root has a method that sends it, so it reaches no counter through the root (its rule is pinned at the root\'s roles and the hand-off; see this file\'s header)', async () => {
  const w = operation({ compat: { get: async () => ({ status: 200 }) } });
  const raw = w.root.connect('dataverse');
  const compat = w.root.connect('compat');
  const v = w.root.views();
  for (const client of [raw, compat, v.dataverse]) assert.equal(Object.keys(client).some((k) => /options/i.test(k)), false);
  assert.equal(w.sent().length, 0);
  await w.root.end();
  await realmClean();
});

// ---- waits: normal, failed, cancelled and closed, at the port's reply and at the receipt's answer note ----

test('the wait at a managed create set\'s seal: the store\'s own seal held under the root — normal (it records, then the create leaves), rejected (ambiguous: nothing sent, counted unknown), the run cancelled while it is held, or the set\'s function returned first (the close counts it unknown; once the seal settles nothing is sent)', async () => {
  const got = {};
  for (const mode of ['normal', 'rejected', 'cancelled', 'closed']) {
    const gate = deferred();
    const entered = deferred();
    const w = operation();
    if (mode === 'normal') w.host.http.expect({ method: 'POST', path: `${API}/customapis`, body: R.apiBody(), reply: CREATED() });
    w.root.connect('dataverse');
    const { store, set } = storeWithSet();
    const held = Object.create(store);
    held.sealRowDispatch = (a) => {
      store.sealRowDispatch(a);
      entered.resolve();
      return gate.promise.then(() => { if (mode === 'rejected') throw new Error('the seal\'s save failed'); });
    };
    w.root.run.bindManagedCreateStore(held);
    let pending;
    const out = w.root.run.runManagedCreateSet(w.root.views(), { ...set, store: held }, (m) => {
      pending = msg(() => m.dataverse.post(`${S.API}/customapis`, R.apiBody()));
      return mode === 'closed' ? 'returned' : pending;
    });
    await entered.promise;
    if (mode === 'cancelled') w.root.run.cancel();
    const early = mode === 'closed' ? await out : null;
    gate.resolve();
    const o = early || await out;
    const sealed = store.snapshot().envelope.attempts[0].rowProtocol.rows.map((r) => r.dispatched);
    got[mode] = [await pending, o.value, o.localError && o.localError.message, Array.from(o.facts, (x) => x.outcome), sealed, w.sent().length, w.attempts.length, (await w.root.end()).status];
    w.host.assertDone();
  }
  // The seal wrote the rows before it answered, so the store holds them dispatched in every mode: what did not leave after
  // that is unknown (as the store will read it), never unsent — a seal may be durable whatever it answered.
  const unsent = (why, value = why, failure = null) => [why, value, failure, ['unknown', 'unknown'], [true, true], 0, 0, 'ok'];
  assert.deepEqual(JSON.parse(JSON.stringify(got)), {
    normal: [201, 201, null, ['acknowledged', 'acknowledged'], [true, true], 1, 1, 'ok'],
    rejected: unsent('Error: the seal\'s save failed', 'Error: the seal\'s save failed', 'the seal\'s save failed'),
    cancelled: unsent('gate-scope-refused: a request was not handed off: its scope closed before it left'),
    closed: unsent('managed-create-request-mismatch: a row request was sent after its create set ended; it was not sent', 'returned'),
  });
  await realmClean();
});

test('the wait at the port: a reply held on the wire is the caller\'s once it comes — normal, failed (a 500), the run cancelled while it waits (what left is not settled by the cancel), or its scope returned first', async () => {
  const got = {};
  for (const mode of ['normal', 'failed', 'cancelled', 'closed']) {
    const gate = deferred();
    const entered = deferred();
    const w = operation({ hold: () => { entered.resolve(); return gate.promise; } });
    w.host.http.expect({ method: 'PATCH', path: ENV_VALUE, body: { value: 'x' }, reply: mode === 'failed' ? { status: 500, body: { error: { code: '0x80040216', message: 'An unexpected error occurred.' } } } : { status: 204 } });
    w.root.connect('dataverse');
    let pending;
    const scoped = w.root.views().withScope(w.root.run.configurationWrite(), async (s) => {
      pending = settle(s.dataverse.patch(`${ORIGIN}${ENV_VALUE}`, { value: 'x' }));
      return mode === 'closed' ? 'returned' : pending;
    }).then((x) => x, codeOf);
    await entered.promise;
    if (mode === 'cancelled') w.root.run.cancel();
    const early = mode === 'closed' ? await scoped : null;
    gate.resolve();
    got[mode] = [await pending, await scoped, early, w.sent().length, w.attempts.length, w.root.run.failure(), (await w.root.end()).status];
    w.host.assertDone();
  }
  assert.deepEqual(got, {
    normal: [204, 204, null, 1, 1, null, 'ok'],
    failed: [500, 500, null, 1, 1, null, 'ok'],
    cancelled: [204, 204, null, 1, 1, null, 'ok'],
    closed: [204, 'returned', 'returned', 1, 1, null, 'ok'],
  });
  await realmClean();
});

test('the wait at the receipt\'s answer note: the answer is noted before the reply is delivered — normal, failed (the run keeps the note\'s failure, the 204 still delivered), cancelled while the note is held, or the receipt\'s function returned before its answer came, or a new attempt began while it was in flight (the owner is told it was sent and its outcome is unknown; nothing noted for it), or the function returned while its note was held (the note settles and is kept)', async () => {
  const got = {};
  for (const mode of ['normal', 'failed', 'cancelled', 'closed', 'a new attempt began', 'closed while noting']) {
    const gate = deferred();
    const entered = deferred();
    const trace = [];
    // A new attempt begun at the port: the create has left, its reply has not come.
    const w = operation({ hold: () => { trace.push('port'); if (mode === 'a new attempt began') w.root.run.newAttempt(); return null; } });
    w.host.http.expect({ method: 'POST', path: `${API}/systemforms`, body: D.FORM, reply: { status: 204 } });
    w.root.connect('dataverse');
    const store = D.fakeStore(trace, { hold: { noteDashboardCreateAnswer: () => { entered.resolve(); return gate.promise.then(() => { if (mode === 'failed') throw new Error('the answer note failed'); }); } } });
    let pending;
    const owner = w.root.run.runDashboardReceipt(w.root.views(), D.receiptOf(store), async (x) => {
      pending = x.dataverse.post(D.FORMS, D.FORM).then((r) => { trace.push(`delivered ${r.status}`); return r.status; }, (e) => { trace.push(`delivered ${codeOf(e)}`); return codeOf(e); });
      // Returned while the answer note is held — the reply came, its note started and has not settled.
      if (mode === 'closed while noting') { await entered.promise; return 'returned'; }
      return mode === 'closed' ? 'returned' : pending;
    }).then((x) => x, (e) => `${codeOf(e)}: ${e.message}`);
    await Promise.race([entered.promise, owner.then(() => pending)]);
    const before = trace.slice();
    if (mode === 'cancelled') w.root.run.cancel();
    gate.resolve();
    const answers = [await pending, await owner];
    const failure = w.root.run.failure();
    got[mode] = [before, ...answers, trace, w.sent().length, failure && failure.message];
    await w.root.end();
    w.host.assertDone();
  }
  const noted = ['note receipt-dispatch attempt-1', 'port', 'note receipt-answer attempt-1 dt-1'];
  assert.deepEqual(got, {
    normal: [noted, 204, 204, [...noted, 'noted receipt-answer attempt-1 dt-1', 'delivered 204'], 1, null],
    failed: [noted, 204, 'Error: the answer note failed: the answer note failed', [...noted, 'delivered 204'], 1, 'the answer note failed'],
    cancelled: [noted, 204, 204, [...noted, 'noted receipt-answer attempt-1 dt-1', 'delivered 204'], 1, null],
    // The reply came after the receipt's scope closed, or once a new attempt began: the run no longer holds it, so no answer
    // is noted (the record stays dispatched and unanswered: unknown) and the owner is told the create was sent and its outcome
    // is unknown — never that it was not handed off, which would invite sending it again.
    closed: [['note receipt-dispatch attempt-1', 'port', 'delivered 204'], 204, 'gate-scope-refused: a request was sent; its scope closed before its reply could be recorded; the outcome is unknown', ['note receipt-dispatch attempt-1', 'port', 'delivered 204'], 1, null],
    'a new attempt began': [['note receipt-dispatch attempt-1', 'port', 'delivered 204'], 204, 'gate-scope-refused: a request was sent; a new attempt of the run began before its reply could be recorded; the outcome is unknown', ['note receipt-dispatch attempt-1', 'port', 'delivered 204'], 1, null],
    // The function returned while the answer's note was held: a note already started is not undone — it settles, is kept,
    // and the reply it held back is delivered; the owner has the function's own value.
    'closed while noting': [noted, 204, 'returned', [...noted, 'noted receipt-answer attempt-1 dt-1', 'delivered 204'], 1, null],
  });
  await realmClean();
});

test('a late answer for the original attempt, after a new attempt began: a 204 is its dispatch\'s answer and changes nothing; a 412 is kept as late evidence and notes nothing — the effect stays dispatching', async () => {
  const got = {};
  for (const status of [204, 412]) {
    const f = S.fakeEffectStore(sha256Of);
    f.effect.expectedVersion = 'W/"1"';
    const gate = deferred();
    const entered = deferred();
    const w = operation({ effects: f.store, hold: () => { entered.resolve(); return gate.promise; } });
    w.host.http.expect({ method: 'PATCH', path: `${API}/workflows(${S.ROW_A})`, headers: { 'If-Match': 'W/"1"' }, body: f.body, reply: { status } });
    w.root.connect('dataverse');
    let sent;
    const out = w.root.views().withScope(w.root.run.workflowEffect(f.effect), (e) => { sent = settle(e.dataverse.patch(`${S.API}/workflows(${S.ROW_A})`, f.body, { headers: { 'If-Match': 'W/"1"' } })); return sent; }).then((x) => x, codeOf);
    await entered.promise;
    const ours = f.effect.dispatchToken;
    w.root.run.newAttempt();
    gate.resolve();
    got[status] = [await sent, await out, f.effect.state, f.marks, Array.from(w.root.run.lateEvidence(), (e) => [e.token, e.status, e.state, e.dispatchToken === ours]), Array.from(w.root.run.effectAnswers(), (e) => [e.status, e.handedOff])];
    await w.root.end();
    w.host.assertDone();
  }
  assert.deepEqual(JSON.parse(JSON.stringify(got)), {
    204: [204, 204, 'dispatching', ['dispatching effect-1'], [], [[204, true]]],
    412: [412, 412, 'dispatching', ['dispatching effect-1'], [['effect-1', 412, 'dispatching', true]], []],
  });
  await realmClean();
});