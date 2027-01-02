'use strict'; // @test area=engine-core layer=root kind=behaviour
// A managed scope publish (host/managed-feature-contract.js publishManagedScope) taken under the build's producer half of its
// dispatch (engine/gates/build-dispatch.js createBuildDispatch `port.permit`, bound to a view of the run) in place of the
// ambient barrier's withSendPermit. The permit's mark is the dispatch journal (store.markPublishDispatch): the publish
// never leaves before that mark has settled, a mark that answers a promise is waited on, and a mark that throws or rejects
// may have been written — so nothing is sent, the dispatch is never journaled a second time by the no-request fallback,
// and the publish fails, even when the publisher swallows its own failure.
// The layers are read over the managed wire (helpers/managed-wire.js); the publish leaves through a real write root on the
// memory host, bound to the same publication barrier the store holds the scope in, and is mirrored to the wire once sent.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createBuildDispatch } = require('../../../../../../plugins/model-apps/engine/gates/build-dispatch.js');
const { createWriteRoot } = require('../../../../../../plugins/model-apps/engine/gates/write-root.js');
const { createMemoryHost } = require('../../../engine/tests/helpers/memory-host.js');
const { offerBinding } = require('../../../engine/tests/helpers/offer-binding.js');
const { readSystemFormPublication, systemFormLayerSha256 } = require('../../../../../../plugins/model-apps/engine/managed/systemform-published.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createManagedWire, sdkOver, ORIGIN } = require('../helpers/managed-wire.js');
const { openManagedContext } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { publishManagedScope } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const { createPublicationBarrier, describeWithheld } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { environmentFingerprint } = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');
const D = require('../helpers/gate-pairs-dispatch.js');
const S = require('../helpers/request-scope-scenarios.js');

const APP = 'contoso_app';
const SOL = 'contoso_solution';
const FP = environmentFingerprint(ORIGIN);
const H = (c) => c.repeat(64);
const MAIN = '11111111-1111-4111-8111-111111111111';
const ACCOUNT = { type: 'table', table: 'account' };
const KEY = 'account/main';
const GROUPS = [{ family: 'form', key: KEY }];
const PROOF = { savedSha256: H('1'), semanticSha256: H('2'), preservationSha256: H('3'), expectedChildrenSha256: null };
const PUBLISH_XML = '/api/data/v9.2/PublishXml';
const NO_EFFECTS = Object.freeze({ snapshot: () => ({ envelope: { workflowEffects: [], attempts: [] } }) });
const errorOf = async (p) => { try { await p; } catch (e) { return e; } return null; };

// A write root over the memory host, bound to `barrier`; each request that reaches the host is pushed to `trace`.
function engineWorld(barrier, trace) {
  const host = createMemoryHost({ credentials: 'engine' });
  const binding = offerBinding();
  const attempts = [];
  const port = { ...host.ports.http, send: (call) => { const offer = binding.offerOf(call); trace.push(`${call.method} PublishXml`); attempts.push({ method: call.method, offer }); return host.ports.http.send(call); } };
  const transport = {
    http: port, clock: host.ports.clock, entropy: host.ports.entropy, url: host.ports.url, cancel: host.ports.cancel,
    dataverseOrigin: (text) => (text.replace(/\/+$/, '') === S.ORG ? S.ORG : null),
    target: S.ORG, makeError: (code, message) => Object.assign(new Error(message), { code }), deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024,
  };
  const evidence = { covers: (h) => h === port, attempts: () => attempts.slice(), offers: binding.offers };
  const root = createWriteRoot({ transport, evidence, effects: NO_EFFECTS, dispatch: D.D_KIT, sources: { dataverse: { audience: 'dataverse', getToken: () => 'publication-permit-token-0123456789ab' } }, barrier });
  root.connect('dataverse');
  return { host, root, attempts };
}

// The store's members named in `names` pushed to `trace` as they are called; `override` replaces members.
function traced(store, trace, names, override = {}) {
  return new Proxy(store, {
    get(t, k) {
      if (Object.prototype.hasOwnProperty.call(override, k)) return override[k];
      const v = Reflect.get(t, k, t);
      if (typeof v !== 'function') return v;
      return names.includes(k) ? (...a) => { trace.push(k); return v.apply(t, a); } : v.bind(t);
    },
  });
}

// An earlier run committed the saved `<form v="2"/>` over the published `<form v="1"/>` and did not publish it.
async function setup() {
  const trace = [];
  const wire = createManagedWire();
  const { sdk } = await sdkOver(wire);
  const barrier = createPublicationBarrier();
  const { store } = openManagedContext({ workspaceDir: makeTempDir('pub-permit-'), environment: ORIGIN, appUniqueName: APP, solutionUniqueName: SOL, barrier });
  wire.putForm({ formid: MAIN, name: 'Main', objecttypecode: 'account', type: 2, formxml: '<form v="1"/>' }, { publishedToo: true });
  wire.saved.get(MAIN).formxml = '<form v="2"/>';
  const t = store.prepareAttempt({ family: 'form', key: KEY, baseGeneration: null, root: { kind: 'form', key: KEY, id: MAIN }, knownScopes: [ACCOUNT], declarationSha256: H('e'), publication: { scope: ACCOUNT, state: 'owed' } });
  store.markSending(t, { proofVersion: 1, proofSchema: 'form-v1', rootId: MAIN, baseProofSha256: null, sentProjectionSha256: H('b'), preservationSha256: H('c'), baseObservation: null, children: [] });
  store.noteSaved(t, { proof: null, acknowledgedRoot: true });
  store.commitGroup({ token: t, baseGeneration: null, records: [{ formatVersion: 1, appUniqueName: APP, environmentFingerprint: FP, kind: 'form', key: KEY, id: MAIN, intentSha256: H('a'), origin: 'created' }], proof: PROOF, consumerState: { declaration: {}, children: {}, proofSchema: 'form-v1' }, publication: { scope: ACCOUNT, state: 'owed', desiredSha256: systemFormLayerSha256((await readSystemFormPublication(sdk.dataverse, MAIN)).saved), dispatchToken: null } });
  const w = engineWorld(barrier, trace);
  const d = createBuildDispatch({ run: w.root.run, store, live: () => true, barrier });
  const views = w.root.views();
  const permits = [];
  // The producer half as a lease hands it: the port's permit, taken for the lease's own view.
  const publication = Object.freeze({ permit: (a, fn) => { trace.push('permit'); permits.push({ keys: Object.keys(a), fn }); return w.root.command(views, (s) => d.port.permit(s, a, fn)); } });
  // The PublishXml of account through the permit's view; once the host answered, the wire publishes it too.
  const publish = async (p) => {
    w.host.http.expect({ method: 'POST', path: PUBLISH_XML, anyBody: true, reply: { status: 204 } });
    await p.dataverse.post(`${S.API}/PublishXml`, D.publishOf(['account']));
    await wire.request({ method: 'POST', url: `${ORIGIN}${PUBLISH_XML}`, body: JSON.stringify(D.publishOf(['account'])) });
  };
  return { trace, wire, sdk, barrier, store, w, publication, permits, publish };
}

const CALLS = ['markPublishDispatch', 'notePublishOutcome', 'confirmPublished', 'blockScope'];
const publishTable = (s, store, publish = s.publish) => publishManagedScope({
  store, barrier: s.barrier, scope: ACCOUNT, groups: GROUPS, client: s.sdk.dataverse, path: 'managed forms of account', newToken: () => 'dispatch-1', publication: s.publication, publish,
});
const stateOf = (s) => s.store.readGroup('form', KEY).committed.publication;

test('under the producer half, a managed scope publish takes one permit from it, the dispatch is journaled at the send, then the one PublishXml leaves and is confirmed', async () => {
  const s = await setup();
  const out = await publishTable(s, traced(s.store, s.trace, CALLS));
  assert.deepEqual(out, { sent: true, withheld: false, confirmed: GROUPS });
  assert.deepEqual(s.trace, ['permit', 'markPublishDispatch', 'POST PublishXml', 'confirmPublished']);
  assert.deepEqual(s.permits.map((p) => [p.keys, p.fn === s.publish]), [[['token', 'scope', 'onDispatch', 'onWithheld', 'onRefused'], true]]);
  assert.equal(stateOf(s).state, 'confirmed');
  assert.equal((await s.w.root.end()).status, 'ok');
  s.w.host.assertDone();
});

test('under the producer half, a mark that answers a promise is waited on: the publish leaves only once the journal settled', async () => {
  const s = await setup();
  const real = s.store.markPublishDispatch.bind(s.store);
  const store = traced(s.store, s.trace, CALLS, {
    markPublishDispatch: (a) => { s.trace.push('markPublishDispatch'); return new Promise((ok) => setImmediate(() => { real(a); s.trace.push('mark settled'); ok(); })); },
  });
  const out = await publishTable(s, store);
  assert.deepEqual(out, { sent: true, withheld: false, confirmed: GROUPS });
  assert.deepEqual(s.trace, ['permit', 'markPublishDispatch', 'mark settled', 'POST PublishXml', 'confirmPublished']);
  assert.equal((await s.w.root.end()).status, 'ok');
  s.w.host.assertDone();
});

for (const [how, mark] of [
  ['throws', (failing) => () => { throw failing; }],
  ['rejects', (failing) => () => new Promise((ok, fail) => setImmediate(() => fail(failing)))],
]) {
  for (const swallowed of [false, true]) {
    test(`under the producer half, a mark that ${how} sends nothing, is never journaled again by the fallback, and fails the publish${swallowed ? ', even when the publisher swallows the failure' : ''}`, async () => {
      const s = await setup();
      const failing = Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      const store = traced(s.store, s.trace, CALLS, { markPublishDispatch: (...a) => { s.trace.push('markPublishDispatch'); return mark(failing)(...a); } });
      const publish = async (p) => {
        try {
          await p.dataverse.post(`${S.API}/PublishXml`, D.publishOf(['account']));
        } catch (e) {
          if (!swallowed) throw e;
        }
      };
      const e = await errorOf(publishTable(s, store, publish));
      assert.equal(e, failing, 'the error of the store itself stops the publish');
      assert.deepEqual(s.trace, ['permit', 'markPublishDispatch']);
      assert.equal(s.w.attempts.length, 0, 'nothing left');
      assert.deepEqual([stateOf(s).state, stateOf(s).dispatchToken], ['owed', null], 'the debt is as the failed mark left it');
      assert.equal((await s.w.root.end()).status, 'failed', 'the run keeps the failed mark as its own failure');
    });
  }
}

// What a run withheld is recorded where the decision is made: the run's publication barrier, the one the dispatch and the
// write root are bound to. A scope the engine permit withholds (another artifact's failure blocks it while its publish is in
// flight) is listed once by the barrier's withheld(), with the scope and the reason the final halt reports; a scope that was
// sent is not listed.
test('under the producer half, a scope the permit withholds is listed once by the run barrier\'s withheld(), with its reason; a sent scope is not', async () => {
  const why = 'managed form contact/main (its proof failed)';
  const s = await setup();
  const publish = async (p) => {
    s.barrier.quarantine([ACCOUNT], [], why);
    await p.dataverse.post(`${S.API}/PublishXml`, D.publishOf(['account']));
  };
  const out = await publishTable(s, s.store, publish);
  assert.deepEqual(out, { sent: false, withheld: true, confirmed: [] }, 'the publish is withheld by the permit, not refused or unconfirmed');
  assert.deepEqual(s.trace, ['permit'], 'the permit was taken');
  assert.equal(s.w.attempts.length, 0, 'nothing left');
  const withheld = s.barrier.withheld();
  assert.deepEqual(withheld, [{ table: 'account', blockedBy: [why], skipped: ['publish request (checked when sent)'] }], 'listed once, with its scope and reason');
  assert.match(describeWithheld(withheld[0]), /^table account was not published: managed form contact\/main \(its proof failed\) /, 'the line the final halt reports');
  const sent = await setup();
  assert.deepEqual(await publishTable(sent, sent.store), { sent: true, withheld: false, confirmed: GROUPS });
  assert.deepEqual(sent.barrier.withheld(), [], 'a sent scope is not listed');
});

// A producer permit that runs the mark and swallows whatever it answers, then resolves without sending: the publisher-side
// latch alone must keep the mark's failure (the engine's own permit rethrows it, so it cannot show this). The receiver of
// each call is kept: the permit is called on the producer half it belongs to.
function swallowingProducer(s, receivers) {
  const publication = Object.freeze({
    permit(args) {
      receivers.push(this);
      s.trace.push('permit');
      return Promise.resolve().then(() => args.onDispatch()).then(() => undefined, () => undefined);
    },
  });
  return publication;
}
const publishUnder = (s, store, publication) => publishManagedScope({
  store, barrier: s.barrier, scope: ACCOUNT, groups: GROUPS, client: s.sdk.dataverse, path: 'managed forms of account', newToken: () => 'dispatch-1', publication, publish: s.publish,
});
// A mark answer whose `then` is a getter, counted on each read.
const thenable = (reads, then) => Object.defineProperty({}, 'then', { get() { reads.push('then'); return then(); } });

for (const [how, answer, expect] of [
  ['rejects', (failing) => new Promise((ok, fail) => setImmediate(() => fail(failing))), (e, failing) => assert.equal(e, failing)],
  ['answers a value other than "recorded"', () => 'recorded', (e) => assert.match(`${e.code} ${e.message}`, /^managed-not-settled the dispatch journal answered string, not "recorded"/)],
  ['answers a promise of a value other than "recorded"', () => Promise.resolve(0), (e) => assert.match(`${e.code} ${e.message}`, /^managed-not-settled the dispatch journal answered number, not "recorded"/)],
]) {
  test(`under a producer permit that swallows the mark's failure, a mark that ${how} still fails the publish: journaled once, never by the fallback, nothing sent`, async () => {
    const s = await setup();
    const failing = Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    const store = traced(s.store, s.trace, CALLS, { markPublishDispatch: () => { s.trace.push('markPublishDispatch'); return answer(failing); } });
    const receivers = [];
    const publication = swallowingProducer(s, receivers);
    const e = await errorOf(publishUnder(s, store, publication));
    assert.ok(e, 'the publish fails');
    expect(e, failing);
    assert.deepEqual(s.trace, ['permit', 'markPublishDispatch'], 'one journal, no fallback journal, no block');
    assert.equal(s.w.attempts.length, 0, 'nothing left');
    assert.equal(receivers[0], publication, 'the permit is called on its own producer half');
  });
}

for (const [how, then] of [
  ['whose then getter throws', (failing) => () => { throw failing; }],
  ['whose then rejects', (failing) => () => (ok, fail) => fail(failing)],
]) {
  test(`under a producer permit that swallows the mark's failure, a mark answer ${how} is read for then once and latched: journaled once, nothing sent`, async () => {
    const s = await setup();
    const failing = Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    const reads = [];
    const store = traced(s.store, s.trace, CALLS, { markPublishDispatch: () => { s.trace.push('markPublishDispatch'); return thenable(reads, then(failing)); } });
    const e = await errorOf(publishUnder(s, store, swallowingProducer(s, [])));
    assert.equal(e, failing, 'the mark\'s own error stops the publish');
    assert.deepEqual(reads, ['then'], 'then is read exactly once');
    assert.deepEqual(s.trace, ['permit', 'markPublishDispatch'], 'one journal, no fallback journal, no block');
    assert.equal(s.w.attempts.length, 0, 'nothing left');
  });
}