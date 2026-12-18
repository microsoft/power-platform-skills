'use strict'; // @test area=hosts layer=unit kind=behaviour
// The SDK's per-operation transport hook (the SDK's `withTransport` / `withSessionTransport`, reached through the compatibility
// entry as `sdk.withTransport(wrap)`) carries the plugin's write gates EXPLICITLY, and allows and refuses exactly the
// sends the library's own views do (withConfigurationWriteView, withWorkflowEffectView), which replaced the ambient gates.
//
// request-scope-characterization.test.js pins the library's views against a stand-in SDK; engine/tests/request-scope-
// explicit.test.js shows the explicit scope gives the same trails when the stand-in is built over the scoped client.
// This file closes the gap between them: the REAL vendored SDK, which owns its own transport, metadata coordination and
// re-sends, run once with the library's view of one compat SDK and once with a per-operation view of that SDK whose
// transport is the scoped client — the same scenarios, asserted equal to one pinned trail.
//
// A trail is every request the fake Dataverse received, in order, as `<METHOD> <path> #<n>` (n counts sends of that
// method and path). The fake refuses the FIRST send of each method and path with an answer the HTTP client may send again on,
// so a request it may send again shows `#2`, and a send-once request shows only `#1`. Reads always keep their retry under both
// gates. A read's first answer is a 503. A write's is the service protection limits' 429 asking a wait (THROTTLE): the compat SDK
// sends every write once but for that answer (engine/transport/answer-evidence.js, THE SEND RULE OF A TYPED SDK'S WRITE), so it is
// the one first answer on which an ungated write is still sent again and a gated one still is not.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const S = require('./helpers/request-scope-scenarios.js');
const { createAzHttpClient } = require('../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { withConfigurationWriteView, configurationSendOnce } = require('../../../../../plugins/model-apps/scripts/host/configuration-transport.js');
const { withWorkflowEffectView, createWorkflowEffectGate } = require('../../../../../plugins/model-apps/scripts/host/workflow-effect-context.js');
const { canonicalJson } = require('../../../../../plugins/model-apps/engine/contract/declared-reconcile.js');
const { createMakerSdkFactory } = require('../../../../../plugins/model-apps/engine/transport/sdk-facade.js');
const { scopedClient, scopeOf } = require('../../../../../plugins/model-apps/engine/context/request-scope.js');
const { CONFIGURATION_WRITE } = require('../../../../../plugins/model-apps/engine/context/configuration-scope.js');
const { openWorkflowEffect } = require('../../../../../plugins/model-apps/engine/context/workflow-effect-gate.js');

// The vendored SDK is a hosted core plus Node adapters; under Node the adapters file is loaded first (it installs the
// headless `window` the core needs at load) and the compat entry is handed the core.
const SDK_NODE = require('../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.node.cjs');
const SDK_CORE = require('../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.v2.core.cjs');
const { ROW_A, ROW_B, deferred } = S;
const sha256Of = (body) => crypto.createHash('sha256').update(canonicalJson(body), 'utf8').digest('hex');
const json = (value) => ({ statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });
// A SQL deadlock victim as Dataverse answers it (host/sdk-http-client.js quotes the live capture), and the number of times the
// client sends a read that keeps losing one before it hands the 500 to the SDK (sdk-resend-layers.test.js pins that count).
const DEADLOCK = {
  statusCode: 500,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ error: { code: '0x80044150', message: ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205' } }),
};
const CLIENT_DEADLOCK_ATTEMPTS = 6;
// The service protection limits' refusal that asks for a wait (answer-evidence.js SERVICE_PROTECTION_CODES, refusedUnstarted): the
// documented answer to a request the service did not run. Its message holds no three-digit number, so `settle` reads its status.
const THROTTLE = {
  statusCode: 429,
  headers: { 'content-type': 'application/json', 'retry-after': '1' },
  body: JSON.stringify({ error: { code: '0x80072322', message: 'Number of requests exceeded the limit.' } }),
};

/**
 * The HTTP client over a fake Dataverse that answers enough for the SDK's record and form calls: an entity's metadata, a
 * form's unpublished row, an empty collection, and a created row's id.
 */
function harness({ sendOnce, workflowEffectGate, answer } = {}) {
  const trail = [];
  const seen = new Map();
  const request = async (req) => {
    // e.g. https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(LogicalName='workflow')
    const at = new URL(req.url).pathname.replace(/^\/api\/data\/v9\.\d\//, '');
    const key = `${req.method} ${at}`;
    const n = (seen.get(key) || 0) + 1;
    seen.set(key, n);
    trail.push(`${key} #${n}`);
    await S.tick();
    const scripted = answer && answer(key, n);
    if (scripted) return scripted;
    if (n === 1) return req.method === 'GET' ? { statusCode: 503, headers: {}, body: '' } : THROTTLE;
    if (req.method !== 'GET') return { statusCode: 204, headers: { 'odata-entityid': `${S.API}/rows(44444444-4444-4444-4444-444444444444)` }, body: '' };
    const entity = /^EntityDefinitions\(LogicalName='(\w+)'\)/.exec(at);
    if (entity) return json({ LogicalName: entity[1], EntitySetName: `${entity[1]}s`, PrimaryIdAttribute: `${entity[1]}id`, MetadataId: '33333333-3333-3333-3333-333333333333' });
    // A form's rows carry their version (`@odata.etag`): the SDK deletes a form only on a version it holds.
    if (/RetrieveUnpublished/.test(at)) return json({ '@odata.etag': 'W/"1"', formid: ROW_A, systemformid: ROW_A, type: 2, objecttypecode: 'account', name: 'Main', formxml: '<form/>' });
    if (/^systemforms\(/.test(at)) return json({ '@odata.etag': 'W/"1"', formid: ROW_A });
    return json({ value: [] });
  };
  const client = createAzHttpClient(S.ORG, {
    getToken: () => 'test-token-0123456789abcdefghijklmnopqrstuvwxyz', request, sleep: async () => {}, random: () => 0, now: () => 0, sendOnce, workflowEffectGate,
  });
  return { client, trail };
}

const dirs = [];
test.after(() => { for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true }); });

/** One compat SDK over the shared client: the only SDK object of the "process". */
function compatSdk(client, options = {}) {
  const dir = makeTempDir('sdk-transport-hook-');
  dirs.push(dir);
  return createMakerSdkFactory(SDK_CORE, { sleep: async () => {}, parseUrl: (text) => new URL(text) })({
    workspaceStorage: SDK_NODE.createNodeWorkspaceStorage(path.join(dir, 'ws')), instanceUrl: S.ORG, httpClient: client, ...options,
  });
}

// An operation's outcome. The SDK hands a client error back as its own ConnectionError, so the gate's refusal code is
// looked for along the `cause` chain; the `dataverse` client resolves with the response, whatever its status.
async function settle(promise) {
  try {
    const res = await promise;
    const status = res && Number.isInteger(res.status) ? res.status : null;
    return status !== null && status >= 400 ? `status ${status}` : 'ok';
  } catch (err) {
    for (let e = err; e; e = e.cause) {
      if (e.code === 'managed-workflow-effect-mismatch') return 'refused';
    }
    const status = /\b(\d{3})\b/.exec(String(err && err.message));
    return status ? `status ${status[1]}` : `error ${err && err.message}`;
  }
}

// The two ways of giving one operation its authority. Both modes use the SAME client, built with the plugin's own gate
// adapters, and ONE compat SDK over it: the library's views (each ended when its operation settles), and a scoped client
// built by hand (never ended). The ambient gates these scenarios first pinned answered every trail the two answer.
const MODES = {
  view: {
    configuration: (sdk, fn) => withConfigurationWriteView((view) => fn(view(sdk))),
    workflow: (sdk, effect, fn) => withWorkflowEffectView(effect, (view) => fn(view(sdk))),
  },
  explicit: {
    configuration: (sdk, fn) => fn(sdk.withTransport((transport) => scopedClient(transport, CONFIGURATION_WRITE))),
    workflow: (sdk, effect, fn) => fn(sdk.withTransport((transport) => scopedClient(transport, { workflowEffect: openWorkflowEffect(effect) }))),
  },
};

const CONFIGURATION_SCENARIOS = {
  // Two operations interleaved on one SDK; only A holds the gate. B sends while A waits between awaits.
  async interleaved(mode) {
    const h = harness({ sendOnce: configurationSendOnce });
    const sdk = compatSdk(h.client);
    const aMayGo = deferred();
    const a = mode.configuration(sdk, async (op) => {
      await aMayGo.promise;
      return settle(op.createRecord('environmentvariabledefinition', { schemaname: 'new_a' }));
    });
    const b = (async () => {
      const r = await settle(sdk.createRecord('account', { name: 'b' }));
      aMayGo.resolve();
      return r;
    })();
    return { trail: h.trail, outcomes: await Promise.all([a, b]) };
  },
  // Inside the gate, side by side: a create and an update are each sent once, a read keeps its retry. The `dataverse` client
  // (the plugin's raw path) is gated too.
  async parallel(mode) {
    const h = harness({ sendOnce: configurationSendOnce });
    const sdk = compatSdk(h.client);
    const outcomes = await mode.configuration(sdk, (op) => Promise.all([
      settle(op.createRecord('customapi', { uniquename: 'new_api' })),
      settle(op.updateRecord('solution', ROW_A, { version: '1.0.0.1' })),
      settle(op.queryRecords('solution', { top: 1 })),
      settle(op.dataverse.post('/duplicaterules', { name: 'rule' })),
    ]));
    return { trail: h.trail, outcomes };
  },
  // A write scheduled inside the gate that runs after the gated call has settled.
  async deferred(mode) {
    const h = harness({ sendOnce: configurationSendOnce });
    const sdk = compatSdk(h.client);
    const done = deferred();
    const r = await mode.configuration(sdk, async (op) => {
      setTimeout(() => settle(op.createRecord('connectionreference', { connectionreferencelogicalname: 'new_ref' })).then(done.resolve), 5);
      return 'scheduled';
    });
    return { trail: h.trail, outcomes: [r, await done.promise] };
  },
  async outside() {
    const h = harness({ sendOnce: configurationSendOnce });
    const sdk = compatSdk(h.client);
    return { trail: h.trail, outcomes: [await settle(sdk.createRecord('environmentvariablevalue', { value: 'x' }))] };
  },
};

const META = (entity, n) => `GET EntityDefinitions(LogicalName='${entity}') #${n}`;
const CONFIGURATION_EXPECTED = {
  interleaved: {
    // B (no gate) is sent again after its throttle and succeeds; A (gated) is sent once and handed its first answer.
    trail: [META('account', 1), META('account', 2), 'POST accounts #1', 'POST accounts #2',
      META('environmentvariabledefinition', 1), META('environmentvariabledefinition', 2), 'POST environmentvariabledefinitions #1'],
    outcomes: ['status 429', 'ok'],
  },
  parallel: {
    // Metadata reads interleave with the writes; a read keeps its retry inside the gate. The update and the query of `solution`
    // ask its collection name together and share the one lookup in flight (the SDK's per-connection cache, since SDK commit
    // 4e3a1001250e): one throttled send and its retry, for both.
    trail: [META('customapi', 1), META('solution', 1), 'POST duplicaterules #1', META('customapi', 2),
      META('solution', 2), 'POST customapis #1', `PATCH solutions(${ROW_A}) #1`, 'GET solutions #1', 'GET solutions #2'],
    outcomes: ['status 429', 'status 429', 'ok', 'status 429'],
  },
  deferred: {
    trail: [META('connectionreference', 1), META('connectionreference', 2), 'POST connectionreferences #1'],
    outcomes: ['scheduled', 'status 429'],
  },
  outside: {
    trail: [META('environmentvariablevalue', 1), META('environmentvariablevalue', 2), 'POST environmentvariablevalues #1', 'POST environmentvariablevalues #2'],
    outcomes: ['ok'],
  },
};

const WORKFLOW_SCENARIOS = {
  // A holds the effect and sends its one write; B, outside, writes another row (passes, sent again), then the effect's row
  // once A's write is uncertain (refused unsent).
  async interleaved(mode) {
    const f = S.fakeEffectStore(sha256Of);
    const h = harness({ workflowEffectGate: createWorkflowEffectGate({ store: f.store }) });
    const sdk = compatSdk(h.client);
    const aSent = deferred();
    const bFirst = deferred();
    const a = mode.workflow(sdk, f.effect, async (op) => {
      await bFirst.promise;
      const r = await settle(op.updateRecord('workflow', ROW_A, f.body));
      aSent.resolve();
      return r;
    });
    const b = (async () => {
      const r1 = await settle(sdk.updateRecord('workflow', ROW_B, { other: true }));
      bFirst.resolve();
      await aSent.promise;
      const r2 = await settle(sdk.updateRecord('workflow', ROW_A, f.body));
      return [r1, r2];
    })();
    const [ra, rb] = await Promise.all([a, b]);
    return { trail: h.trail, outcomes: [ra, ...rb], marks: f.marks };
  },
  // A session member (the authoring session, not a family) inside the effect: its reads pass, its delete of a row the
  // effect does not describe is refused before it is sent. The SDK deletes a form only on a version it holds and refuses
  // the delete itself, sending nothing, when it holds none, so the form is fetched first (as teardown's guarded handlers
  // do, engine/teardown/guarded.js): the delete then reaches the gate.
  async sessionMismatch(mode) {
    const f = S.fakeEffectStore(sha256Of);
    const h = harness({ workflowEffectGate: createWorkflowEffectGate({ store: f.store }) });
    const sdk = compatSdk(h.client);
    const outcomes = await mode.workflow(sdk, f.effect, async (op) => [
      await settle(op.fetchArtifact('form', ROW_A, { overwrite: true })),
      await settle(op.deleteRemoteArtifact('form', ROW_A)),
    ]);
    return { trail: h.trail, outcomes, marks: f.marks };
  },
  async secondWrite(mode) {
    const f = S.fakeEffectStore(sha256Of);
    const h = harness({ workflowEffectGate: createWorkflowEffectGate({ store: f.store }) });
    const sdk = compatSdk(h.client);
    const outcomes = await mode.workflow(sdk, f.effect, async (op) => [
      await settle(op.updateRecord('workflow', ROW_A, f.body)),
      await settle(op.updateRecord('workflow', ROW_A, f.body)),
    ]);
    return { trail: h.trail, outcomes, marks: f.marks };
  },
  // The effect's one write, scheduled inside the context and run after the context's call has settled.
  async deferred(mode) {
    const f = S.fakeEffectStore(sha256Of);
    const h = harness({ workflowEffectGate: createWorkflowEffectGate({ store: f.store }) });
    const sdk = compatSdk(h.client);
    const done = deferred();
    const r = await mode.workflow(sdk, f.effect, async (op) => {
      setTimeout(() => settle(op.updateRecord('workflow', ROW_A, f.body)).then(done.resolve), 5);
      return 'scheduled';
    });
    return { trail: h.trail, outcomes: [r, await done.promise], marks: f.marks };
  },
  // The client is the one layer that re-sends a deadlock victim: the metadata read before the effect's write loses a SQL deadlock on
  // every one of the client's six attempts, the client hands the 500 back, and the SDK — its own deadlock re-send off
  // (`deadlockResend: false`) — sends it no seventh time from a timer. So the effect's write is never sent, nor marked.
  async clientOwnsDeadlock(mode) {
    const f = S.fakeEffectStore(sha256Of);
    const victim = (key, n) => (key === "GET EntityDefinitions(LogicalName='workflow')" && n <= CLIENT_DEADLOCK_ATTEMPTS ? DEADLOCK : null);
    const h = harness({ workflowEffectGate: createWorkflowEffectGate({ store: f.store }), answer: victim });
    const sdk = compatSdk(h.client);
    const outcomes = [await mode.workflow(sdk, f.effect, (op) => settle(op.updateRecord('workflow', ROW_A, f.body)))];
    return { trail: h.trail, outcomes, marks: f.marks };
  },
  // The note of the effect's answer fails (the records port is down). Today's route passes the failure on to the operation
  // in place of the reply, and the context's outcome is what the operation made of it; the record stays as the failed note
  // left it (possibly sent), so nothing is sent again. The explicit route differs here on purpose (gate-pairs.test.js,
  // "a failed answer note"); a maker sees the same outcome on both (workflow-drive-routes.test.js).
  async noteFails(mode) {
    const f = S.fakeEffectStore(sha256Of);
    f.store.noteEffectOutcome = () => { throw Object.assign(new Error('the records port is down'), { code: 'records-port-down' }); };
    const h = harness({ workflowEffectGate: createWorkflowEffectGate({ store: f.store }) });
    const sdk = compatSdk(h.client);
    let seen = null;
    const out = await settle(mode.workflow(sdk, f.effect, async (op) => { seen = await settle(op.updateRecord('workflow', ROW_A, f.body)); return 'swallowed'; }));
    return { trail: h.trail, outcomes: [seen, out], marks: f.marks, state: f.effect.state };
  },
  // The dispatching mark fails: nothing is sent, and the failure is passed on to the operation; the context's outcome is
  // what the operation made of it (the explicit route differs on purpose, as for noteFails).
  async markFails(mode) {
    const f = S.fakeEffectStore(sha256Of);
    f.store.markEffectDispatching = () => { throw Object.assign(new Error('the records port is down'), { code: 'records-port-down' }); };
    const h = harness({ workflowEffectGate: createWorkflowEffectGate({ store: f.store }) });
    const sdk = compatSdk(h.client);
    let seen = null;
    const out = await settle(mode.workflow(sdk, f.effect, async (op) => { seen = await settle(op.updateRecord('workflow', ROW_A, f.body)); return 'swallowed'; }));
    return { trail: h.trail, outcomes: [seen, out], marks: f.marks, state: f.effect.state };
  },
  // Outside a context, the effect's own row is still writable while its record is definitely unsent: the legacy path.
  async outside() {
    const f = S.fakeEffectStore(sha256Of);
    const h = harness({ workflowEffectGate: createWorkflowEffectGate({ store: f.store }) });
    const sdk = compatSdk(h.client);
    const outcomes = [await settle(sdk.updateRecord('workflow', ROW_A, f.body))];
    return { trail: h.trail, outcomes, marks: f.marks };
  },
};

const ROW = (id) => `workflows(${id})`;
const MARKS = ['dispatching effect-1', 'unconfirmed effect-1'];
const WORKFLOW_EXPECTED = {
  interleaved: {
    // The entity's set name is read once (a 503, then its answer): the SDK remembers it, so the later writes read no metadata.
    trail: [META('workflow', 1), META('workflow', 2), `PATCH ${ROW(ROW_B)} #1`, `PATCH ${ROW(ROW_B)} #2`, `PATCH ${ROW(ROW_A)} #1`],
    outcomes: ['status 429', 'ok', 'refused'],
    marks: MARKS,
  },
  sessionMismatch: {
    // The fetch reads the form's rows (the first read of each a 503, then its answer); the delete reads the form again
    // and is then refused unsent: no DELETE in the trail.
    trail: [`GET systemforms(${ROW_A}) #1`, `GET systemforms(${ROW_A}) #2`,
      `GET systemforms(${ROW_A})/Microsoft.Dynamics.CRM.RetrieveUnpublished() #1`, `GET systemforms(${ROW_A})/Microsoft.Dynamics.CRM.RetrieveUnpublished() #2`,
      `GET systemforms(${ROW_A}) #3`, `GET systemforms(${ROW_A}) #4`, `GET systemforms(${ROW_A})/Microsoft.Dynamics.CRM.RetrieveUnpublished() #3`],
    outcomes: ['ok', 'refused'],
    marks: [],
  },
  secondWrite: {
    trail: [META('workflow', 1), META('workflow', 2), `PATCH ${ROW(ROW_A)} #1`],
    outcomes: ['status 429', 'refused'],
    marks: MARKS,
  },
  deferred: {
    trail: [META('workflow', 1), META('workflow', 2), `PATCH ${ROW(ROW_A)} #1`],
    outcomes: ['scheduled', 'status 429'],
    marks: MARKS,
  },
  outside: { trail: [META('workflow', 1), META('workflow', 2), `PATCH ${ROW(ROW_A)} #1`, `PATCH ${ROW(ROW_A)} #2`], outcomes: ['ok'], marks: [] },
  markFails: {
    trail: [META('workflow', 1), META('workflow', 2)],
    outcomes: [`error Transport failure reaching https://contoso.crm.dynamics.com/api/data/v9.0/${ROW(ROW_A)}: the records port is down`, 'ok'],
    marks: [],
    state: 'definitely-unsent',
  },
  noteFails: {
    trail: [META('workflow', 1), META('workflow', 2), `PATCH ${ROW(ROW_A)} #1`],
    outcomes: [`error Transport failure reaching https://contoso.crm.dynamics.com/api/data/v9.0/${ROW(ROW_A)}: the records port is down`, 'ok'],
    marks: ['dispatching effect-1'],
    state: 'dispatching',
  },
  clientOwnsDeadlock: {
    // Six client attempts and no SDK re-send; the write is not sent.
    trail: Array.from({ length: CLIENT_DEADLOCK_ATTEMPTS }, (_, i) => META('workflow', i + 1)),
    outcomes: ['status 500'],
    marks: [],
  },
};

// The one scenario where the library's view answers otherwise: it ends when its operation settles, so a write scheduled to
// run after that is not sent (the ambient gate followed the timer and sent it; a scoped client built by hand is never
// ended, so `explicit` still does). The workflow view refuses only the effect's write: its metadata read still goes.
const ENDED = (what) => `error Transport failure reaching https://contoso.crm.dynamics.com/api/data/v9.0/${what} was not sent: the operation its run scope was made for has ended`;
const VIEW_ENDED = {
  configuration: {
    deferred: { trail: [], outcomes: ['scheduled', ENDED("EntityDefinitions(LogicalName='connectionreference')?$select=EntitySetName: a request")] },
  },
  workflow: {
    deferred: { trail: [META('workflow', 1), META('workflow', 2)], outcomes: ['scheduled', ENDED(`workflows(${ROW_A}): a PATCH of a workflow`)], marks: [] },
  },
};

for (const [name, run] of Object.entries(CONFIGURATION_SCENARIOS)) {
  for (const [where, mode] of Object.entries(MODES)) {
    test(`configuration send-once gate, ${where}: ${name}`, async () => {
      assert.deepEqual(await run(mode), (where === 'view' && VIEW_ENDED.configuration[name]) || CONFIGURATION_EXPECTED[name]);
    });
  }
}

for (const [name, run] of Object.entries(WORKFLOW_SCENARIOS)) {
  for (const [where, mode] of Object.entries(MODES)) {
    test(`workflow effect gate, ${where}: ${name}`, async () => {
      assert.deepEqual(await run(mode), (where === 'view' && VIEW_ENDED.workflow[name]) || WORKFLOW_EXPECTED[name]);
    });
  }
}

test('explicit: every request of a view carries its scope, and no request of the SDK it came from does', async () => {
  // The client asks its send-once predicate about every request, with the request's explicit scope (or null).
  const asked = [];
  const h = harness({ sendOnce: (method, url, scope) => { asked.push(!!(scope && scope.configurationWrite)); return configurationSendOnce(method, url, scope); } });
  const sdk = compatSdk(h.client);
  const op = sdk.withTransport((transport) => scopedClient(transport, CONFIGURATION_WRITE));
  await settle(op.createRecord('customapi', { uniquename: 'new_api' }));
  await settle(op.fetchArtifactList('form'));
  await settle(op.dataverse.get('/solutions'));
  const viewAsked = asked.splice(0);
  await settle(sdk.createRecord('customapi', { uniquename: 'new_other' }));
  await settle(sdk.fetchArtifactList('form'));
  await settle(sdk.dataverse.get('/solutions'));
  // One question per request (the client's own re-sends are not asked again): the metadata read and the create, the form
  // list (a session member) and the `dataverse` read.
  assert.equal(viewAsked.length, 4);
  assert.deepEqual(viewAsked.filter((inScope) => !inScope), []);
  assert.ok(asked.length > 0);
  assert.deepEqual(asked.filter(Boolean), []);
});

test('explicit: views nest, the later wrap outermost, and the SDK they came from is unchanged', async () => {
  const order = [];
  const tag = (name) => (transport) => ({
    ...transport,
    get: (...args) => { order.push(name); return transport.get(...args); },
  });
  const h = harness();
  const sdk = compatSdk(h.client);
  const inner = sdk.withTransport(tag('inner'));
  const outer = inner.withTransport(tag('outer'));
  await settle(outer.queryRecords('solution', { top: 1 }));
  assert.deepEqual(order.slice(0, 2), ['outer', 'inner']);
  order.length = 0;
  await settle(sdk.queryRecords('solution', { top: 1 }));
  assert.deepEqual(order, []);
  assert.equal(typeof inner.dispose, 'undefined', 'a view does not own the session');
});

test('explicit: a wrap that is not a function, or does not return a transport, is refused before anything is sent', () => {
  const h = harness();
  const sdk = compatSdk(h.client);
  assert.throws(() => sdk.withTransport(null), (e) => e instanceof SDK_CORE.InvalidArgumentError);
  assert.throws(() => sdk.withTransport(() => ({})), (e) => e instanceof SDK_CORE.InvalidArgumentError);
  assert.deepEqual(h.trail, []);
});

test('explicit: a view of a disposed SDK sends nothing, through the session, a family or the raw client', async () => {
  const h = harness();
  const sdk = compatSdk(h.client);
  const op = sdk.withTransport((transport) => scopedClient(transport, CONFIGURATION_WRITE));
  await sdk.dispose();
  for (const target of [op, sdk]) {
    assert.notEqual(await settle(target.fetchArtifactList('form')), 'ok');
    const refusals = [
      await target.createRecord('account', { name: 'after' }).then(() => null, (e) => e),
      await target.dataverse.post('/accounts', { name: 'after' }).then(() => null, (e) => e),
      await target.dataverse.get('/accounts').then(() => null, (e) => e),
    ];
    assert.deepEqual(refusals.map((e) => e && e.code), ['SESSION_DISPOSED', 'SESSION_DISPOSED', 'SESSION_DISPOSED']);
    assert.ok(refusals.every((e) => e instanceof SDK_CORE.SdkError));
  }
  assert.throws(() => sdk.withTransport((transport) => transport), (e) => e.code === 'SESSION_DISPOSED');
  assert.deepEqual(h.trail, []);
});

// The connectivity reads go through the host's own audience clients (the Power Platform API and the connector runtime), not
// the Dataverse transport. A view must carry its scope onto each of them too, each wrapped on its own so each request still
// goes to its own audience's client. The fakes below screen every request with the same gate the Dataverse client uses.
const TEST_ORG = 'https://contoso.crmtest.dynamics.com';
const ENV = '3b8f1c52-7d5e-4f0a-9a47-2d6c1e8b9a10';
const SHAREPOINT = 'shared_sharepointonline';
const CONNECTION = '9b77d1104f40456c8dfb060c3ba1224b';
const SITE = 'https://contoso.sharepoint.com';
const RUNTIME_HOST = `${ENV}.tip2-001.tip2.azure-apihub.net`;

function connectivityWorld(gate) {
  const sent = [];
  const dataverse = createAzHttpClient(TEST_ORG, {
    getToken: () => 'test-token-0123456789abcdefghijklmnopqrstuvwxyz', sleep: async () => {}, random: () => 0, now: () => 0, workflowEffectGate: gate,
    // The only Dataverse read of a tabular read: RetrieveCurrentOrganization, which names the environment.
    request: async (req) => { sent.push(`dataverse ${req.method} ${new URL(req.url).host}`); return json({ Detail: { EnvironmentId: ENV } }); },
  });
  const audience = (name, answer) => {
    const send = (method, hasBody) => async (url, a, b) => {
      const options = hasBody ? b : a;
      gate.screen({ method, url, body: hasBody ? a : undefined, headers: (options && options.headers) || {}, scope: scopeOf(options) });
      sent.push(`${name} ${method} ${new URL(url).host} ${scopeOf(options) ? 'scoped' : 'unscoped'}`);
      return { status: 200, headers: {}, body: answer(url) };
    };
    return { get: send('GET', false), post: send('POST', true), patch: send('PATCH', true), delete: send('DELETE', false) };
  };
  // The connector record (its Test runtime on API Hub) and the connection, as the Power Platform API answers them.
  const platform = audience('platform', (url) => (/\/connections\//.test(url)
    ? { name: CONNECTION, properties: { apiId: `/providers/Microsoft.PowerApps/apis/${SHAREPOINT}`, environment: { name: ENV } } }
    : { name: SHAREPOINT, id: `/providers/Microsoft.PowerApps/apis/${SHAREPOINT}`, properties: { displayName: 'SharePoint', primaryRuntimeUrl: `https://${RUNTIME_HOST}/apim/sharepointonline`, interfaces: { CDPTabular1: { revisions: { 1: { status: 'Production', baseUrl: '/' } } } } } }));
  const runtime = audience('runtime', () => ({ value: [{ Name: 'Documents', DisplayName: 'Documents', Type: 'GenericList' }] }));
  return { sent, dataverse, platform, runtime };
}

for (const [where, mode] of Object.entries(MODES)) {
  test(`workflow effect gate, ${where}: a connector-table read inside an effect sends its reads, not its runtime POST`, async () => {
    const f = S.fakeEffectStore(sha256Of);
    const w = connectivityWorld(createWorkflowEffectGate({ store: f.store }));
    const sdk = compatSdk(w.dataverse, { instanceUrl: TEST_ORG, powerPlatformApiClient: w.platform, connectorRuntimeClient: w.runtime });
    const outcome = await mode.workflow(sdk, f.effect, (op) => settle(op.listConnectorTables(SHAREPOINT, CONNECTION, SITE)));
    assert.equal(outcome, 'refused');
    assert.deepEqual(w.sent.map((s) => s.split(' ').slice(0, 2).join(' ')), ['dataverse GET', 'platform GET', 'platform GET']);
  });
}

test('explicit: each connectivity client is wrapped on its own, and the SDK it came from reaches them unwrapped', async () => {
  const f = S.fakeEffectStore(sha256Of);
  const w = connectivityWorld(createWorkflowEffectGate({ store: f.store }));
  const sdk = compatSdk(w.dataverse, { instanceUrl: TEST_ORG, powerPlatformApiClient: w.platform, connectorRuntimeClient: w.runtime });
  const op = sdk.withTransport((transport) => scopedClient(transport, {}));
  assert.deepEqual(await op.listConnectorTables(SHAREPOINT, CONNECTION, SITE), { tables: [{ name: 'Documents', displayName: 'Documents', id: 'Documents' }] });
  assert.deepEqual(w.sent.filter((s) => !s.startsWith('dataverse ') && !s.endsWith(' scoped')), [], 'every audience request of the view carries its scope');
  const hosts = (name) => [...new Set(w.sent.filter((s) => s.startsWith(`${name} `)).map((s) => s.split(' ')[2]))];
  assert.deepEqual(hosts('runtime'), [RUNTIME_HOST]);
  assert.ok(hosts('platform').every((host) => host.endsWith('.powerplatform.com')), hosts('platform').join());
  w.sent.length = 0;
  assert.equal(await settle(sdk.listConnectorTables(SHAREPOINT, CONNECTION, SITE)), 'ok');
  assert.ok(w.sent.includes(`runtime POST ${RUNTIME_HOST} unscoped`));
});
