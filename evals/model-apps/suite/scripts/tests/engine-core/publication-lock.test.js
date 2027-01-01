'use strict'; // @test area=engine-core layer=root kind=behaviour
// The order in which the managed settlement sends and records, on the run's ambient connection (the real publication
// barrier, the real send observer, the real binding store and the plugin's real client over a fake Dataverse): the
// attempt window of a managed change (host/managed-feature-contract.js runManagedFeature), the scope permit of a managed
// publish (publishManagedScope) with each kind of mark, a withheld scope, the receipted create of a new dashboard
// (host/dashboard-reconcile.js) and the table publish of declared form layouts (engine/features/forms/form-layout-reconcile.js).
// Each case records the store, barrier and observer calls and the requests that reach the wire, as they happen, and
// compares the whole sequence: a send that leaves before its mark, or a window ended after a commit that failed, shows
// here as a different sequence.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createManagedWire, sdkOver, ORIGIN } = require('../helpers/managed-wire.js');
const { openManagedContext } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { runManagedFeature, publishManagedScope, createAttemptSendObserver } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { readSystemFormPublication, systemFormLayerSha256 } = require('../../../../../../plugins/model-apps/engine/managed/systemform-published.js');
const { publishTablesXml } = require('../../../../../../plugins/model-apps/engine/managed/table-publish.js');
const { publishDeclaredFormTable } = require('../../../../../../plugins/model-apps/scripts/host/form-layout-reconcile.js');
const { environmentFingerprint } = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');
const { APP, SOL, catalogFor, declared, settle } = require('../helpers/dashboard-maker-run.js');

const FP = environmentFingerprint(ORIGIN);
const H = (c) => c.repeat(64);
const MAIN = '11111111-1111-4111-8111-111111111111';
const QUICK = '12121212-1212-4121-8121-121212121212';
const ACCOUNT = { type: 'table', table: 'account' };
const KEY = 'account/main';
const GROUPS = [{ family: 'form', key: KEY }];
const PROOF = { savedSha256: H('1'), semanticSha256: H('2'), preservationSha256: H('3'), expectedChildrenSha256: null };
const rec = (id) => ({ formatVersion: 1, appUniqueName: APP, environmentFingerprint: FP, kind: 'form', key: KEY, id, intentSha256: H('a'), origin: 'created' });
const expected = (rootId) => ({ proofVersion: 1, proofSchema: 'form-v1', rootId, baseProofSha256: null, sentProjectionSha256: H('b'), preservationSha256: H('c'), baseObservation: null, children: [] });
const formRow = (formxml) => ({ formid: MAIN, name: 'Main', objecttypecode: 'account', type: 2, formxml });
const halt = (phase, label, code, { cause } = {}) => Object.assign(new Error(`${label}: ${code}`), { phase, code, cause, retry: 'never' });
const errorOf = async (p) => { try { await p; } catch (e) { return e; } return null; };

// `target`, with the calls named in `names` pushed to `trace` as they are made (then made on `target` itself). Every
// other member reads through unchanged, bound to `target`, so the code under test sees the object it was given.
function traced(target, trace, names, override = {}) {
  return new Proxy(target, {
    get(t, k) {
      if (Object.prototype.hasOwnProperty.call(override, k)) return override[k];
      const v = Reflect.get(t, k, t);
      if (typeof v !== 'function') return v;
      if (!names.includes(k)) return v.bind(t);
      return (...a) => { trace.push(k); return v.apply(t, a); };
    },
  });
}

// The wire, with each mutation that reaches it pushed to `trace` as `<METHOD> <path>` before the fake service answers it.
function tappedWire(wire, trace) {
  return {
    ...wire,
    request: (req) => {
      const method = String(req.method || 'GET').toUpperCase();
      if (method !== 'GET') trace.push(`${method} ${new URL(req.url).pathname.replace(/^\/api\/data\/v[\d.]+\//, '').replace(/\(.*$/, '')}`);
      return wire.request(req);
    },
  };
}

// The send observer, with its window opened, closed and ended pushed to `trace` (and its receipt scope, when named).
function tracedObserver(observer, trace) {
  return traced(observer, trace, ['withDashboardReceiptView'], {
    open: (store, token, epoch) => {
      trace.push('open');
      const w = observer.open(store, token, epoch);
      return { close: () => { trace.push('close'); w.close(); }, end: () => { trace.push('end'); w.end(); } };
    },
  });
}

async function setup() {
  const trace = [];
  const wire = createManagedWire();
  const barrier = createPublicationBarrier();
  const observer = createAttemptSendObserver();
  const { sdk } = await sdkOver(tappedWire(wire, trace), { barrier, observer });
  const { store } = openManagedContext({ workspaceDir: makeTempDir('pub-lock-'), environment: ORIGIN, appUniqueName: APP, solutionUniqueName: SOL, barrier });
  return { trace, wire, barrier, observer, sdk, store };
}

// The ports of the managed main form of account: the change saves `formxml` over the published form, the proof reads it back.
function formPorts(s, formxml) {
  const step = (name, fn) => async (...a) => { s.trace.push(name); return fn(...a); };
  return {
    phase: 'forms', family: 'form', key: KEY, knownScopes: [ACCOUNT], knownIds: [MAIN], halt,
    preflight: async () => undefined,
    resolve: async () => ({}),
    plan: async () => ({ root: { kind: 'form', key: KEY, id: MAIN }, expected: expected(MAIN), declarationSha256: H('e'), publication: { scope: ACCOUNT, state: 'owed' } }),
    apply: step('apply', async () => { await s.sdk.dataverse.patch(`/systemforms(${MAIN})`, { formxml }); return { sent: true }; }),
    prove: step('prove', async () => {
      const read = await readSystemFormPublication(s.sdk.dataverse, MAIN);
      return {
        savedProof: { savedSha256: systemFormLayerSha256(read.saved) }, acknowledgedRoot: true, records: [rec(MAIN)], proof: PROOF,
        consumerState: { declaration: {}, children: {}, proofSchema: 'form-v1' },
        publication: { scope: ACCOUNT, state: 'owed', desiredSha256: systemFormLayerSha256(read.saved), dispatchToken: null },
      };
    }),
    ensureMembership: step('membership', async () => undefined),
  };
}

const WINDOW_CALLS = ['markSending', 'noteAttemptDispatch', 'noteSaved', 'commitGroup'];

test('a managed change is sent inside its attempt window: marked, opened, applied and counted, closed, proved, saved, committed, then ended and released', async () => {
  const s = await setup();
  s.wire.putForm(formRow('<form v="1"/>'), { publishedToo: true });
  const store = traced(s.store, s.trace, WINDOW_CALLS);
  const barrier = traced(s.barrier, s.trace, ['release']);
  const out = await runManagedFeature({ ...formPorts(s, '<form v="2"/>'), store, barrier, sendObserver: tracedObserver(s.observer, s.trace) });
  assert.deepEqual(out.result, { committed: true, recovered: false });
  assert.deepEqual(s.trace, ['markSending', 'open', 'apply', 'noteAttemptDispatch', 'PATCH systemforms', 'close', 'prove', 'noteSaved', 'membership', 'commitGroup', 'end', 'release']);
});

test('a commit that fails leaves the attempt window trailing: it is never ended, the hold is kept, and a later mutation is still counted on the attempt', async () => {
  const s = await setup();
  s.wire.putForm(formRow('<form v="1"/>'), { publishedToo: true });
  const failing = Object.assign(new Error('disk full'), { code: 'ENOSPC' });
  const store = traced(s.store, s.trace, WINDOW_CALLS, { commitGroup: () => { s.trace.push('commitGroup'); throw failing; } });
  const barrier = traced(s.barrier, s.trace, ['release']);
  const e = await errorOf(runManagedFeature({ ...formPorts(s, '<form v="2"/>'), store, barrier, sendObserver: tracedObserver(s.observer, s.trace) }));
  assert.equal(e && e.cause, failing);
  assert.deepEqual(s.trace, ['markSending', 'open', 'apply', 'noteAttemptDispatch', 'PATCH systemforms', 'close', 'prove', 'noteSaved', 'membership', 'commitGroup']);
  assert.equal(s.barrier.allowScope(ACCOUNT, 'after'), false, 'the attempt still holds its table');
  s.trace.length = 0;
  await s.sdk.dataverse.patch(`/systemforms(${MAIN})`, { formxml: '<form v="3"/>' });
  assert.deepEqual(s.trace, ['noteAttemptDispatch', 'PATCH systemforms'], 'the window still counts what leaves, before it leaves');
});

// An earlier run committed the saved `<form v="2"/>` over the published `<form v="1"/>` and did not publish it.
function owedForm(s) {
  s.wire.putForm(formRow('<form v="1"/>'), { publishedToo: true });
  s.wire.saved.get(MAIN).formxml = '<form v="2"/>';
  const t = s.store.prepareAttempt({ family: 'form', key: KEY, baseGeneration: null, root: { kind: 'form', key: KEY, id: MAIN }, knownScopes: [ACCOUNT], declarationSha256: H('e'), publication: { scope: ACCOUNT, state: 'owed' } });
  s.store.markSending(t, expected(MAIN));
  s.store.noteSaved(t, { proof: null, acknowledgedRoot: true });
  s.store.commitGroup({ token: t, baseGeneration: null, records: [rec(MAIN)], proof: PROOF, consumerState: { declaration: {}, children: {}, proofSchema: 'form-v1' }, publication: { scope: ACCOUNT, state: 'owed', desiredSha256: systemFormLayerSha256(s.wire.saved.get(MAIN)), dispatchToken: null } });
  s.trace.length = 0;
}

const PUBLISH_CALLS = ['markPublishDispatch', 'notePublishOutcome', 'confirmPublished', 'blockScope'];

// The barrier, with each permit it grants pushed to `trace` and its arguments and onDispatch answers kept in `permits`.
// A managed publish asks for its permit as request facets (sendPermitFacets) and sends through the view it hands its
// publish callback; a publish run under an ambient permit (withSendPermit) is recorded the same way.
function permitBarrier(s, permits) {
  const seen = (o) => {
    s.trace.push('permit');
    const at = { keys: Object.keys(o), token: o.token, scope: o.scope, answers: [] };
    permits.push(at);
    return { ...o, onDispatch: () => { const r = o.onDispatch(); at.answers.push(r); return r; } };
  };
  return traced(s.barrier, s.trace, ['blockScope'], {
    withSendPermit: (o, fn) => s.barrier.withSendPermit(seen(o), fn),
    sendPermitFacets: (o) => s.barrier.sendPermitFacets(seen(o)),
  });
}

const publishTable = (s, store, barrier, publish) => publishManagedScope({
  store, barrier, scope: ACCOUNT, groups: GROUPS, client: s.sdk.dataverse, path: 'managed forms of account', newToken: () => 'dispatch-1',
  publish: publish || (async (_facet, view) => { const r = await publishTablesXml(view(s.sdk.dataverse), ['account']); if (!r.ok) throw Object.assign(new Error(r.reason), { code: 'publish-failed' }); }),
});

test('a managed scope publish: one permit for its token and scope, the dispatch journaled synchronously at the send, then the one PublishXml, then confirmed', async () => {
  const s = await setup();
  owedForm(s);
  const permits = [];
  const calls = [];
  const publish = async (...a) => { calls.push(a); const r = await publishTablesXml(a[1](s.sdk.dataverse), ['account']); if (!r.ok) throw new Error(r.reason); };
  const out = await publishTable(s, traced(s.store, s.trace, PUBLISH_CALLS), permitBarrier(s, permits), publish);
  assert.deepEqual(out, { sent: true, withheld: false, confirmed: GROUPS });
  assert.deepEqual(s.trace, ['permit', 'markPublishDispatch', 'POST PublishXml', 'confirmPublished']);
  assert.equal(permits.length, 1);
  assert.deepEqual(permits[0].keys, ['token', 'scope', 'onDispatch', 'onWithheld', 'onRefused']);
  assert.equal(permits[0].token, 'dispatch-1');
  assert.deepEqual(permits[0].scope, ACCOUNT);
  assert.equal(calls.length, 1, 'the caller\'s publish runs once, as it was given');
  assert.equal(typeof calls[0][1], 'function', 'handed the permit\'s view to send through');
  assert.deepEqual(permits[0].answers, [undefined], 'the dispatch is journaled once, synchronously');
});

// `fn` behind a Proxy that logs every trap a function answers (`get <key>` and `has <key>` with the key), and the receiver
// of each call in `receivers`.
const TRAPS = ['get', 'has', 'set', 'ownKeys', 'getOwnPropertyDescriptor', 'defineProperty', 'deleteProperty', 'getPrototypeOf', 'setPrototypeOf', 'isExtensible', 'preventExtensions', 'apply', 'construct'];
const recordingFunction = (fn, log, receivers) => new Proxy(fn, Object.fromEntries(TRAPS.map((trap) => [trap, (t, ...a) => {
  log.push(trap === 'get' || trap === 'has' ? `${trap} ${String(a[0])}` : trap);
  if (trap === 'apply') receivers.push(a[0]);
  return Reflect[trap](t, ...a);
}])));

test('the request permit is the barrier\'s own sendPermitFacets, called as a method of the barrier and read for nothing else', async () => {
  const s = await setup();
  owedForm(s);
  // What a plain method call `holder.sendPermitFacets(args)` does to the function: the trace the publish must match.
  const plain = [];
  const holder = { sendPermitFacets: recordingFunction(() => undefined, plain, []) };
  holder.sendPermitFacets({});
  const log = [];
  const receivers = [];
  const barrier = traced(s.barrier, s.trace, [], { sendPermitFacets: recordingFunction((o) => s.barrier.sendPermitFacets(o), log, receivers) });
  const out = await publishTable(s, s.store, barrier);
  assert.deepEqual(out, { sent: true, withheld: false, confirmed: GROUPS });
  assert.deepEqual(log, plain, 'the permit function is called, and nothing is read off it');
  assert.equal(receivers[0], barrier, 'called on the barrier it was handed');
  assert.equal(s.wire.publishes().length, 1);
});

test('a mark whose answer is a promise: the permit does not wait on it, and the publish settles as for a synchronous mark', async () => {
  const s = await setup();
  owedForm(s);
  const permits = [];
  const real = s.store.markPublishDispatch.bind(s.store);
  const store = traced(s.store, s.trace, PUBLISH_CALLS, { markPublishDispatch: (a) => { s.trace.push('markPublishDispatch'); real(a); return new Promise((r) => setImmediate(r)); } });
  const out = await publishTable(s, store, permitBarrier(s, permits));
  assert.deepEqual(out, { sent: true, withheld: false, confirmed: GROUPS });
  assert.deepEqual(s.trace, ['permit', 'markPublishDispatch', 'POST PublishXml', 'confirmPublished']);
  assert.equal(permits[0].answers.length, 1);
});

for (const swallowed of [false, true]) {
  test(`a mark that throws at the send: nothing is sent, the dispatch is not journaled again, and the store's error is what stops the publish${swallowed ? ', even when the publisher swallows it' : ''}`, async () => {
    const s = await setup();
    owedForm(s);
    const failing = Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    const store = traced(s.store, s.trace, PUBLISH_CALLS, { markPublishDispatch: () => { s.trace.push('markPublishDispatch'); throw failing; } });
    const publish = async (_facet, view) => {
      const r = await publishTablesXml(view(s.sdk.dataverse), ['account']);
      if (!r.ok && !swallowed) throw Object.assign(new Error(r.reason), { code: 'publish-failed' });
    };
    const e = await errorOf(publishTable(s, store, permitBarrier(s, []), publish));
    if (swallowed) assert.equal(e, failing, 'the store\'s own error, never a fallback journal of a publish nobody sent');
    else assert.equal(e && e.code, 'publish-failed', 'a failure the publisher reports itself keeps its own code');
    assert.deepEqual(s.trace, ['permit', 'markPublishDispatch']);
    assert.equal(s.wire.publishes().length, 0);
  });
}

test('a scope a sibling holds at the send is withheld: one permit, no mark, nothing sent, the debt still owed', async () => {
  const s = await setup();
  owedForm(s);
  const permits = [];
  const publish = async (_facet, view) => {
    s.barrier.hold('sibling', [ACCOUNT], [QUICK], 'form quick (being saved)');
    const r = await publishTablesXml(view(s.sdk.dataverse), ['account']);
    if (!r.ok) throw new Error(r.reason);
  };
  const out = await publishTable(s, traced(s.store, s.trace, PUBLISH_CALLS), permitBarrier(s, permits), publish);
  assert.deepEqual(out, { sent: false, withheld: true, confirmed: [] });
  assert.deepEqual(s.trace, ['permit']);
  assert.deepEqual(permits[0].answers, []);
  assert.equal(s.store.readGroup('form', KEY).committed.publication.state, 'owed');
});

test('the table publish of declared form layouts runs under the same permit and mark, then sends the one PublishXml of its table', async () => {
  const s = await setup();
  owedForm(s);
  const permits = [];
  const out = await publishDeclaredFormTable({ store: traced(s.store, s.trace, PUBLISH_CALLS), barrier: permitBarrier(s, permits), sdk: s.sdk, table: 'account', keys: [KEY] });
  assert.deepEqual(out, { sent: true, withheld: false, confirmed: GROUPS });
  assert.deepEqual(s.trace, ['permit', 'markPublishDispatch', 'POST PublishXml', 'confirmPublished']);
  assert.deepEqual(permits[0].keys, ['token', 'scope', 'onDispatch', 'onWithheld', 'onRefused']);
  assert.deepEqual(permits[0].scope, ACCOUNT);
  assert.match(s.wire.publishes()[0].body.ParameterXml, /^<importexportxml><entities><entity>account<\/entity><\/entities>/);
});

test('the receipted create of a new dashboard: its draft and body recorded, its create pinned, then sent once inside its receipt scope and the attempt window', async () => {
  const s = await setup();
  const d = declared([{ key: 'open', type: 'list', view: 'Open cases' }]);
  const id = catalogFor(d).identityFor('dashboard', 'ops').derivedId;
  const store = traced(s.store, s.trace, ['markSending', 'noteDashboardCreateDraft', 'noteDashboardCreateDispatch', 'noteDashboardCreateAnswer', 'noteSaved', 'commitGroup']);
  const barrier = traced(s.barrier, s.trace, ['release'], {
    pinCreate: (o) => { s.trace.push('pinCreate'); const pin = s.barrier.pinCreate(o); const release = pin.release; pin.release = () => { s.trace.push('pin.release'); release(); }; return pin; },
  });
  const out = await settle({ ...s, store, barrier, observer: tracedObserver(s.observer, s.trace) }, d);
  assert.equal(out.result.committed, true);
  assert.equal(out.id, id);
  const create = s.trace.indexOf('POST systemforms');
  assert.ok(create > 0, 'the create reached the wire');
  assert.deepEqual(s.trace.filter((x) => !/^(PATCH|POST|PUT|DELETE) /.test(x) || x === 'POST systemforms'), [
    'markSending', 'open', 'noteDashboardCreateDraft', 'pinCreate', 'withDashboardReceiptView', 'noteDashboardCreateDispatch', 'POST systemforms',
    'noteDashboardCreateAnswer', 'pin.release', 'close', 'noteSaved', 'commitGroup', 'end', 'release',
  ]);
});
