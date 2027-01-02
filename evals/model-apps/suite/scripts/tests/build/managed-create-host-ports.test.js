'use strict'; // @test area=build layer=unit kind=behaviour
// Each operation of the managed create chain's engine factories takes exactly the host members IT uses, when it first uses them and
// before its first effect (a seal, a send, a mutation of held state): a host that hands only what the operations it runs need is
// never refused for a member it does not reach, and one missing a member an operation needs is refused (PORT_MISSING) with
// nothing sealed, sent or changed. The exported collections of those modules are frozen all the way down.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { open, apiPlan, apiExpected, apiBody, apiClassifier, URL_API, API } = require('../helpers/managed-rows.js');
const { createManagedCreateBatch } = require('../../../../../../plugins/model-apps/engine/managed/managed-create-batch.js');
const { createManagedCreateTransport } = require('../../../../../../plugins/model-apps/engine/managed/managed-create-transport.js');
const { createManagedCreateContextKit } = require('../../../../../../plugins/model-apps/engine/managed/managed-create-context.js');
const { createStableBuild } = require('../../../../../../plugins/model-apps/engine/managed/creates-stable-build.js');
const { COMPANION, createStableViewRefusal } = require('../../../../../../plugins/model-apps/engine/managed/stable-view-refusal.js');
const { createCompositePortForSpec } = require('../../../../../../plugins/model-apps/scripts/host/creates-port.js');
const { stableViewIdentityFor } = require('../../../../../../plugins/model-apps/scripts/host/creates-stable-build.js');

const API9 = 'https://contoso.crm.dynamics.com/api/data/v9.0';
// A host member whose every read throws: taking it is what the test sees.
const untouchable = (names, base = {}) => {
  const host = { ...base };
  for (const name of names) Object.defineProperty(host, name, { get() { throw new Error(`${name} was taken`); }, enumerable: true });
  return host;
};
const missing = (fn) => {
  try { fn(); } catch (e) { return e.code === 'PORT_MISSING' ? [...e.ports] : `${e.code || e.name}: ${e.message}`; }
  return 'nothing refused';
};

// A sending Custom API attempt and the create set over it; `asPost` classifies any write as the deep insert's POST, so a PATCH
// reaches a row handle as a create's request would.
function sendingSet({ asPost = false } = {}) {
  const store = open(makeTempDir('mc-host-ports-'));
  const [token] = store.prepareAttemptSet([apiPlan()]);
  const [entry] = store.markAttemptSetSending([{ token, expected: apiExpected() }]);
  const classify = apiClassifier(token);
  return { store, set: { store, entries: [entry], classify: asPost ? (req) => classify({ ...req, method: 'POST' }) : classify, deleteCode: 'configuration-protected-removal-unsupported' } };
}
const dispatched = (store) => store.refresh().envelope.attempts[0].rowProtocol.rows.filter((r) => r.dispatched).length;

test('the batch option takes only the URL parser, and a parser that answers nothing is the batch option\'s own refusal', () => {
  const kit = createManagedCreateBatch(untouchable(['bytesText', 'apiPath'], { parseUrl: (text) => new URL(text) }));
  assert.deepEqual(kit.batchConfig({ apiBase: API9, solution: null }), { apiBase: API9, solution: null });
  const blank = createManagedCreateBatch({ parseUrl: () => null });
  assert.throws(() => blank.batchConfig({ apiBase: 'not-a-url', solution: null }), { name: 'TypeError', message: 'the batch option names no API base URL' });
});

test('a row request answered successfully takes no rejection reader; a PATCH whose answer reader is missing is refused at its screen, unsealed', () => {
  const host = untouchable(['rejectionReaders'], { parseUrl: (t) => new URL(t), bytesText: () => undefined, apiPath: (url) => require('../../../../../../plugins/model-apps/scripts/host/workflow-effect-context.js').apiPath(url) });
  const kit = createManagedCreateTransport(host);
  const { store, set } = sendingSet();
  const gate = kit.createDeferredManagedCreateGate();
  gate.bind(store);
  const run = kit.managedCreateSetFacets(set);
  const h = gate.screen({ method: 'POST', url: URL_API, body: JSON.stringify(apiBody()), headers: {}, scope: run.facets });
  h.dispatching();
  h.answered({ statusCode: 204, headers: { 'OData-EntityId': `${URL_API}(${API})` }, body: '' });
  assert.deepEqual(run.end().facts.map((f) => [f.kind, f.outcome]), [['customApi', 'acknowledged'], ['customApiRequestParameter', 'acknowledged']]);

  const bare = createManagedCreateTransport({});
  const patched = sendingSet({ asPost: true });
  const g2 = bare.createDeferredManagedCreateGate();
  g2.bind(patched.store);
  const r2 = bare.managedCreateSetFacets(patched.set);
  assert.deepEqual(missing(() => g2.screen({ method: 'PATCH', url: URL_API, body: JSON.stringify(apiBody()), headers: {}, scope: r2.facets })), ['apiPath', 'bytesText']);
  const out = r2.end();
  assert.equal(dispatched(patched.store), 0, 'nothing sealed');
  assert.deepEqual([out.localError && out.localError.code, out.facts], ['PORT_MISSING', []]);
});

test('a context is sealed without the read-only capture; a capture without it is refused before the store is read', () => {
  let refreshed = 0;
  const store = { prepareAttemptSet() {}, refresh() { refreshed += 1; }, snapshot: () => ({ envelope: { attempts: [{ token: 't' }] } }) };
  const kit = createManagedCreateContextKit(untouchable(['withManagedCreateSetView', 'readOnlyCapture'], { sealCheckedRun: (ctx) => ctx }));
  const ctx = kit.createManagedCreateContext({ store, notFoundCode: 'not-found' });
  assert.equal(typeof ctx.captureReadOnly, 'function');
  assert.deepEqual(missing(() => ctx.captureReadOnly(['t'])), ['readOnlyCapture']);
  assert.equal(refreshed, 0, 'the store was not read');
});

test('one stable view id is derived through the composite port alone', () => {
  const spec = {
    createIdentity: 'stable-v1',
    solution: { uniqueName: 'ContosoStable', displayName: 'Contoso Stable', publisherPrefix: 'contoso' },
    app: { name: 'Stable Ids', uniqueName: 'contoso_stableids' },
    entities: [{ schemaName: 'contoso_item', displayName: 'Item', existing: true, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
    views: [{ entity: 'contoso_item', name: 'Declared Items', reconcile: 'declared', columns: ['contoso_name'] }],
  };
  const others = ['markPreSend', 'expectedCreateBody', 'refusal', 'bindings', 'featureContract'];
  const kit = createStableBuild(untouchable(others, { compositePortForSpec: (...args) => createCompositePortForSpec(...args) }));
  const id = kit.stableViewIdentityFor(spec, spec.views[0]);
  assert.ok(id && id.id);
  assert.deepEqual(id, stableViewIdentityFor(spec, spec.views[0]));
});

test('a held-refusal lookup with no record takes no body maker; a retirement without its store is refused before the held map changes', () => {
  const companion = { placeOf: () => null, readAt: () => null, underLease: () => null, fileOf: () => '' };
  const kit = createStableViewRefusal(untouchable(['expectedCreateBody'], { refusedViewCreates: companion }));
  const pending = { token: 't', baseGeneration: null, sendWindow: { epoch: 1 }, root: { id: API } };
  assert.equal(kit.heldRefusal({}, { kind: 'view', key: 'k', committed: null, pending, effects: [], provenUnsent: () => true }), null);

  const bare = createStableViewRefusal({});
  const heldByKey = new Map([['view\u0000v1', { token: 't1' }]]);
  assert.deepEqual(missing(() => bare.retireRefusal(heldByKey, {}, 'view', 'v1')), ['refusedViewCreates.placeOf', 'refusedViewCreates.underLease']);
  assert.equal(heldByKey.size, 1, 'the held map is as it was');
});

// The companion store is held once, and each operation takes only the store methods it calls: a held lookup reads where the record
// is, and reads it only when there is a place, as the library's lookup did (one lstat for an absent record, no file I/O for no place);
// the change and file-name methods are taken only where a record is changed or named, and a change takes them before it mutates.
test('a held lookup takes only the companion\'s place and, when there is one, its read; a change takes its own methods before it mutates', () => {
  const pending = { token: 't', baseGeneration: null, sendWindow: { epoch: 1 }, root: { id: API } };
  const lookup = { kind: 'view', key: 'k', committed: null, pending, effects: [], provenUnsent: () => true };
  const reads = [];
  let held = 0;
  const absent = untouchable(['underLease', 'fileOf'], { placeOf: () => ({ file: 'companion' }), readAt: (at) => { reads.push(at); return null; } });
  const host = Object.defineProperty({}, 'refusedViewCreates', { get() { held += 1; return absent; }, enumerable: true });
  const kit = createStableViewRefusal(host);
  assert.equal(kit.heldRefusal({}, lookup), null, 'an absent record');
  assert.equal(kit.heldRefusal({}, lookup), null);
  assert.deepEqual([reads, held], [[{ file: 'companion' }, { file: 'companion' }], 1], 'read at its place each time; the store held once');
  const nowhere = untouchable(['readAt', 'underLease', 'fileOf'], { placeOf: () => null });
  assert.equal(createStableViewRefusal({ refusedViewCreates: nowhere }).heldRefusal({}, lookup), null, 'no place');

  const heldByKey = new Map([['view\u0000v1', { token: 't1' }]]);
  const unchangeable = untouchable(['underLease'], { placeOf: () => ({ file: 'companion' }), readAt: () => null, fileOf: () => 'companion' });
  assert.deepEqual(missing(() => createStableViewRefusal({ refusedViewCreates: unchangeable }).retireRefusal(heldByKey, {}, 'view', 'v1')), ['refusedViewCreates.underLease']);
  assert.equal(heldByKey.size, 1, 'the held map is as it was');
});

test('the refusal companion\'s exported constants are frozen all the way down', () => {
  assert.ok(Object.isFrozen(COMPANION));
  assert.ok(Object.isFrozen(COMPANION.FIELDS));
  assert.ok(Object.isFrozen(COMPANION.HEX64));
  assert.throws(() => { 'use strict'; COMPANION.FIELDS.push('extra'); }, TypeError);
});
