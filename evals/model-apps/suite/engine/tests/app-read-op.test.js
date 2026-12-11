'use strict'; // @test area=engine-core layer=unit kind=behaviour
// engine/operations/app-read.js, the NATIVE app.read: admitted on the host's invocation ports (native-views.js) through the
// engine's run order (create-with-profile.js), read through the session root over the real vendored SDK core and the run
// transport, and published through the staging port's one commit. Each engine case runs over the strict in-memory host
// (helpers/memory-host.js): a request the case did not declare fails it, and `host.assertDone()` fails a case that leaves storage,
// a staging session or a sleep behind. The read itself (read/model-app.js) is the download's and is proved where it lives; the cases
// at the end drive the operation's own steps around it (the prior spec, the publication) with a session the test plays.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createMemoryHost } = require('./helpers/memory-host.js');
const { createEngine, CODES } = require('../../../../../plugins/model-apps/engine/index.js');
const appRead = require('../../../../../plugins/model-apps/engine/operations/app-read.js');
const { openStagingPublish } = require('../../../../../plugins/model-apps/engine/read/staging-publish.js');
const { capturePriorSpec } = require('../../../../../plugins/model-apps/engine/read/prior-snapshot.js');
const { takeUrl, contractParse } = require('../../../../../plugins/model-apps/engine/ports/url.js');
const { pagesApp } = require('../../scripts/tests/helpers/pages-app.js');

// The Node adapters first, in the order host/sdk-bundle.js loads them.
require('../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.node.cjs');
const core = require('../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.v2.core.cjs');

const SDK_PORT = Object.freeze({ core, attestation: Object.freeze({ sha256: '0'.repeat(64), byteLength: 1 }) });
const TARGET = 'https://contoso.crm.dynamics.com';

function hostFor(options = {}) {
  return createMemoryHost({ credentials: 'engine', sources: { form: 'files', files: options.files || {} }, staging: {}, ...options.host });
}
// The deadline is absolute, in the host clock's domain; time moves here only when a case moves it.
// `app` is the host's selection: the app it opened its staging for (read/app-selection.js).
const invocationOf = (host, ports = {}, app = { uniqueName: 'contoso_app' }) => ({ ports: { ...host.ports, sdk: SDK_PORT, ...ports }, target: TARGET, deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024, app });
const engineOver = (host, profile = 'local') => createEngine({}, { profile, services: { url: host.ports.url, facts: { pluginVersion: '0.0.0-test' } } });

test('hosting refuses app.read by its profile cell, before the invocation is looked at', async () => {
  const host = hostFor();
  let looked = 0;
  const hooks = { get invocation() { looked += 1; return invocationOf(host); } };
  const answer = await engineOver(host, 'hosting').run({ op: 'app.read', input: { app: 'contoso_app' } }, hooks);
  assert.equal(answer.ok, false);
  assert.equal(answer.error.code, CODES.NOT_ENABLED_IN_PROFILE);
  assert.equal(looked, 0);
  assert.deepEqual(host.events, []);
});

test('a local host without the staging port is refused by name, and nothing is sent or read', async () => {
  const host = createMemoryHost({ credentials: 'engine', sources: { form: 'files', files: {} } });
  const answer = await engineOver(host).run({ op: 'app.read', input: { app: 'contoso_app' } }, { invocation: invocationOf(host) });
  assert.equal(answer.ok, false);
  assert.equal(answer.error.code, CODES.CAPABILITY_UNAVAILABLE);
  assert.deepEqual(answer.error.details, { operation: 'app.read', capability: 'staging' });
  assert.deepEqual(host.events, []);
  // No invocation at all is no ports: refused by the first need, the same way.
  const none = await engineOver(host).run({ op: 'app.read', input: { app: 'contoso_app' } });
  assert.equal(none.error.code, CODES.CAPABILITY_UNAVAILABLE);
});

test('an input the download has no flag for is refused as input, whatever the host offers', async () => {
  const host = hostFor();
  for (const input of [{ app: 'contoso_app', includeManaged: 'yes' }, { app: 'contoso_app', outDir: 'x' }, {}]) {
    const answer = await engineOver(host).run({ op: 'app.read', input }, { invocation: invocationOf(host) });
    assert.equal(answer.error.code, CODES.INVALID_INPUT, JSON.stringify(input));
  }
  assert.deepEqual(host.events, []);
});

// The managed restore is the local host's (its binding store): asked of a host that hands none, the run reads nothing at all.
test('a managed read a host offers no restore for is refused before anything is captured or sent', async () => {
  const host = hostFor();
  const answer = await engineOver(host).run({ op: 'app.read', input: { app: 'contoso_app', includeManaged: true } }, { invocation: invocationOf(host) });
  assert.equal(answer.ok, false);
  assert.equal(answer.error.code, CODES.OPERATION_FAILED);
  assert.equal(answer.error.outcome, 'nothing');
  assert.deepEqual(host.events, []);
  host.assertDone();
});

test('the managed views are offered only to a local run that asks for the restore and is handed one', async () => {
  const { admitNative, openNative } = require('../../../../../plugins/model-apps/engine/native-views.js');
  const host = hostFor();
  let restored = 0;
  const port = { restore: async () => { restored += 1; return { restoredIds: { views: ['a'], charts: [] }, extra: 'dropped' }; } };
  const open = (input, managed, profile = 'local') => {
    const invocation = { ...invocationOf(host), ...(managed === undefined ? {} : { managed }) };
    const admitted = admitNative(appRead, invocation, profile);
    assert.ok(admitted.native, JSON.stringify(admitted));
    return openNative({
      op: appRead, native: admitted.native, input, scope: { note() {} },
      parseUrl: contractParse(takeUrl(host.ports.url).port), warn: () => {},
    }).ports;
  };
  const asked = open({ app: 'contoso_app', includeManaged: true }, port);
  assert.equal(asked.managed.offered(), true);
  const answered = await asked.managed.restore({});
  assert.equal(Object.isFrozen(answered.restoredIds), true);
  assert.deepEqual(JSON.parse(JSON.stringify(answered)), { restoredIds: { views: ['a'], charts: [] } });
  assert.equal(restored, 1);
  // A plain run, even one whose host hands a restore, is no managed run; nor is one asked of a host that hands none.
  for (const plain of [open({ app: 'contoso_app' }, port), open({ app: 'contoso_app', includeManaged: true }, undefined)]) {
    assert.equal(plain.managed.offered(), false);
    await assert.rejects(plain.managed.restore({}), { code: 'MANAGED_RESTORE_UNAVAILABLE' });
  }
  assert.equal(restored, 1);
  // A hosting host has no maker's store to restore from, and a restore is a port, not data.
  assert.throws(() => open({ app: 'contoso_app', includeManaged: true }, port, 'hosting'), /only a local host hands the run a managed restore/);
  assert.throws(() => open({ app: 'contoso_app', includeManaged: true }, { restore: 'x' }), /a managed restore is \{ restore\(args\) \}/);
  const misshapen = open({ app: 'contoso_app', includeManaged: true }, { restore: async () => ({ restoredIds: { views: [1] } }) });
  await assert.rejects(misshapen.managed.restore({}), /answers its restored views as ids/);
});

test('an app that is not there is a failure that changed nothing: the session closes, nothing is staged or published', async () => {
  const host = hostFor();
  const api = host.http;
  api.expect({ method: 'GET', path: "/api/data/v9.0/EntityDefinitions(LogicalName='appmodule')?$select=EntitySetName", reply: { status: 200, body: { EntitySetName: 'appmodules' } } });
  api.expect({ method: 'GET', path: "/api/data/v9.0/appmodules?$select=appmoduleid&$filter=uniquename%20eq%20'contoso_app'&$top=1", reply: { status: 200, body: { value: [] } } });
  // The second query is sent to the set name the first one asked for: the run asks each table's set name once.
  api.expect({ method: 'GET', path: "/api/data/v9.0/appmodules?$select=appmoduleid%2Cuniquename%2Cname&$filter=name%20eq%20'contoso_app'&$top=50", reply: { status: 200, body: { value: [] } } });
  const answer = await engineOver(host).run({ op: 'app.read', input: { app: 'contoso_app', languageCode: 1033 } }, { invocation: invocationOf(host) });
  assert.equal(answer.ok, false, JSON.stringify(answer));
  assert.equal(answer.error.code, CODES.OPERATION_FAILED);
  assert.equal(answer.error.outcome, 'nothing');
  assert.deepEqual(host.stagingState(), { fragments: null, tree: {}, spec: null, baseline: null, unpublished: 0 });
  host.assertDone();
});

const APP_ID = '5d1a7c3e-0000-4000-8000-0000000000a1';
const OTHER_ID = '5d1a7c3e-0000-4000-8000-0000000000a2';
const NOTHING_STAGED = Object.freeze({ fragments: null, tree: {}, spec: null, baseline: null, unpublished: 0 });

// THE SDK PORT'S REALM RULE ON THE COMPOSED PATH: the registered operation, its session root, the gate view, the checked transport
// and the sending client are all real; only the sdk port's core is a host that did NOT marshal — its records family answers each
// query as a live graph of another realm (a vm context). The first answer is refused at the facade, so the read fails having sent
// only that query, and nothing is staged. The page view the read is handed is frozen with no prototype.
test('a core that hands the engine a live graph of another realm is refused at the facade on the composed path: the read stops, nothing staged', async () => {
  const vm = require('node:vm');
  const parseThere = vm.runInContext('(text) => JSON.parse(text)', vm.createContext({}));
  const unmarshalled = Object.create(null);
  for (const key of Object.keys(core)) unmarshalled[key] = core[key];
  unmarshalled.createRecordsApi = (...made) => {
    const api = core.createRecordsApi(...made);
    // The family is frozen, so the one member is shadowed by definition on an object that inherits the rest.
    return Object.create(api, { queryRecords: { value: async (...args) => parseThere(JSON.stringify(await api.queryRecords(...args))) } });
  };
  const host = hostFor();
  host.http.expect({ method: 'GET', path: "/api/data/v9.0/EntityDefinitions(LogicalName='appmodule')?$select=EntitySetName", reply: { status: 200, body: { EntitySetName: 'appmodules' } } });
  host.http.expect({ method: 'GET', path: "/api/data/v9.0/appmodules?$select=appmoduleid&$filter=uniquename%20eq%20'contoso_app'&$top=1", reply: { status: 200, body: { value: [] } } });
  const sdk = { core: unmarshalled, attestation: SDK_PORT.attestation };
  const engine = createEngine({}, { profile: 'local', diagnostics: 'full', services: { url: host.ports.url, facts: { pluginVersion: '0.0.0-test' } } });
  const answer = await engine.run({ op: 'app.read', input: { app: 'contoso_app', languageCode: 1033 } }, { invocation: invocationOf(host, { sdk }) });
  assert.equal(answer.ok, false, JSON.stringify(answer));
  assert.equal(answer.error.outcome, 'nothing');
  assert.match(JSON.stringify(answer.error), /SESSION_RESULT_UNAPPROVED|other than plain data/);
  assert.deepEqual(host.stagingState(), { fragments: null, tree: {}, spec: null, baseline: null, unpublished: 0 });
  host.assertDone();
  const view = require('../../../../../plugins/model-apps/engine/read/genpage-view.js').genpageReadView({});
  assert.ok(Object.isFrozen(view) && Object.getPrototypeOf(view) === null);
});

// A NULL-PROTOTYPE dictionary names no realm, so at the SDK boundary — only there — one is refused: here the core sends the real
// query and answers it with an array of THIS realm holding rows made with no prototype in another realm (a vm context). The facade
// refuses the answer, so the read stops after that one query, nothing staged. The clone keeps such an object everywhere else.
test('an answer holding a null-prototype dictionary of another realm is refused at the facade on the composed path; the clone elsewhere keeps one', async () => {
  const vm = require('node:vm');
  const bareThere = vm.runInContext('() => Object.create(null)', vm.createContext({}));
  const unmarshalled = Object.create(null);
  for (const key of Object.keys(core)) unmarshalled[key] = core[key];
  unmarshalled.createRecordsApi = (...made) => {
    const api = core.createRecordsApi(...made);
    return Object.create(api, { queryRecords: { value: async (...args) => (await api.queryRecords(...args)).map((row) => Object.assign(bareThere(), row)) } });
  };
  const host = hostFor();
  host.http.expect({ method: 'GET', path: "/api/data/v9.0/EntityDefinitions(LogicalName='appmodule')?$select=EntitySetName", reply: { status: 200, body: { EntitySetName: 'appmodules' } } });
  host.http.expect({ method: 'GET', path: "/api/data/v9.0/appmodules?$select=appmoduleid&$filter=uniquename%20eq%20'contoso_app'&$top=1", reply: { status: 200, body: { value: [{ appmoduleid: APP_ID }] } } });
  const sdk = { core: unmarshalled, attestation: SDK_PORT.attestation };
  const engine = createEngine({}, { profile: 'local', diagnostics: 'full', services: { url: host.ports.url, facts: { pluginVersion: '0.0.0-test' } } });
  const answer = await engine.run({ op: 'app.read', input: { app: 'contoso_app', languageCode: 1033 } }, { invocation: invocationOf(host, { sdk }) });
  assert.equal(answer.ok, false, JSON.stringify(answer));
  assert.equal(answer.error.outcome, 'nothing');
  assert.match(JSON.stringify(answer.error), /SESSION_RESULT_UNAPPROVED|other than plain data|no prototype/);
  assert.deepEqual(host.stagingState(), NOTHING_STAGED);
  host.assertDone();
  // The control: the general clone, ownRealm included, still copies a null-prototype dictionary as one.
  const { clonePlain } = require('../../../../../plugins/model-apps/engine/support/clone.js');
  for (const options of [undefined, { ownRealm: true }]) {
    const copy = clonePlain(Object.assign(Object.create(null), { appmoduleid: APP_ID }), options);
    assert.equal(Object.getPrototypeOf(copy), null);
    assert.equal(copy.appmoduleid, APP_ID);
  }
});

// CANCELLATION OWNS EVERY EFFECT, at the run's own boundaries on the composed path: a cancel that arrives while a port answers is
// seen before the next effect starts — no staging is opened after the earlier spec's snapshot, a handle snapshot is read no further
// (only released), and a staging session opened as the cancel came is aborted with nothing written. The answer is the cancellation.
const portsEvents = (host) => host.events.filter((e) => e.port === 'sources' || e.port === 'staging' || e.port === 'http').map((e) => `${e.port}.${e.op}`);
for (const form of ['files', 'handle']) {
  test(`a cancel while the earlier spec's ${form} snapshot answers opens no staging and reads nothing more from the snapshot`, async () => {
    const host = createMemoryHost({ credentials: 'engine', sources: { form, files: { 'app-spec.json': '{"languageCode":1033}' } }, staging: {} });
    const sources = Object.freeze({ form, snapshot: async (request) => { const answered = await host.ports.sources.snapshot(request); host.cancel(); return answered; } });
    const engine = createEngine({}, { profile: 'local', diagnostics: 'full', services: { url: host.ports.url, facts: { pluginVersion: '0.0.0-test' } } });
    const answer = await engine.run({ op: 'app.read', input: { app: 'contoso_app' } }, { invocation: invocationOf(host, { sources }) });
    assert.equal(answer.ok, false, JSON.stringify(answer));
    assert.equal(answer.error.outcome, 'nothing');
  assert.match(answer.error.message, /cancelled/, JSON.stringify(answer.error));
    assert.deepEqual(portsEvents(host), form === 'files' ? ['sources.snapshot'] : ['sources.snapshot', 'sources.release']);
    assert.deepEqual(host.stagingState(), NOTHING_STAGED);
    host.assertDone();
  });
}

test('a cancel while the staging port opens its session aborts that session before anything is written or sent', async () => {
  const host = hostFor();
  const staging = Object.freeze({ purposes: host.ports.staging.purposes, limits: host.ports.staging.limits, open: async (request) => { const opened = await host.ports.staging.open(request); host.cancel(); return opened; } });
  const engine = createEngine({}, { profile: 'local', diagnostics: 'full', services: { url: host.ports.url, facts: { pluginVersion: '0.0.0-test' } } });
  const answer = await engine.run({ op: 'app.read', input: { app: 'contoso_app', languageCode: 1033 } }, { invocation: invocationOf(host, { staging }) });
  assert.equal(answer.ok, false, JSON.stringify(answer));
  assert.equal(answer.error.outcome, 'nothing');
  assert.match(answer.error.message, /cancelled/, JSON.stringify(answer.error));
  assert.deepEqual(portsEvents(host), ['sources.snapshot', 'staging.open', 'staging.abort']);
  assert.deepEqual(host.stagingState(), NOTHING_STAGED);
  host.assertDone();
});

test('a read is refused unless the host names the app it opened the read for, and nothing is sent or read', async () => {
  const host = hostFor();
  let touched = 0;
  const selections = [
    undefined, null, 'contoso_app', {}, { uniqueName: '' }, { uniqueName: 'contoso_app', extra: 1 }, { uniqueName: 'contoso_app', appId: 'not-a-guid' },
    { get uniqueName() { touched += 1; return 'contoso_app'; } }, Object.create({ uniqueName: 'contoso_app' }), { uniqueName: 7 },
  ];
  for (const [at, app] of selections.entries()) {
    const answer = await engineOver(host).run({ op: 'app.read', input: { app: 'contoso_app' } }, { invocation: { ...invocationOf(host), app } });
    assert.equal(answer.ok, false);
    assert.equal(answer.error.code, CODES.CAPABILITY_UNAVAILABLE, `selection ${at}`);
    assert.deepEqual(answer.error.details, { operation: 'app.read', capability: 'selection' });
  }
  assert.equal(touched, 0);
  assert.deepEqual(host.events, []);
});

test('the app a request resolves to is bound to the host\'s selection as each part is known: another app is refused, nothing staged', async () => {
  const entitySet = { method: 'GET', path: "/api/data/v9.0/EntityDefinitions(LogicalName='appmodule')?$select=EntitySetName", reply: { status: 200, body: { EntitySetName: 'appmodules' } } };
  const refusedOnce = async (host, input, selection) => {
    // Full diagnostics, so the case sees which refusal it was (the safe answer says only that nothing changed).
    const engine = createEngine({}, { profile: 'local', diagnostics: 'full', services: { url: host.ports.url, facts: { pluginVersion: '0.0.0-test' } } });
    const answer = await engine.run({ op: 'app.read', input: { languageCode: 1033, ...input } }, { invocation: invocationOf(host, {}, selection) });
    assert.equal(answer.ok, false, JSON.stringify(answer));
    assert.equal(answer.error.code, CODES.OPERATION_FAILED);
    assert.equal(answer.error.outcome, 'nothing');
    assert.match(answer.error.message, /is not the app the host opened this read for/);
    assert.deepEqual(host.stagingState(), NOTHING_STAGED);
    host.assertDone();
  };
  // The id the host named: a request naming another id is refused before anything is sent.
  await refusedOnce(hostFor(), { app: OTHER_ID }, { uniqueName: 'contoso_app', appId: APP_ID });
  // The unique name, as the lookup by unique name finds it: refused right after that lookup.
  const byName = hostFor();
  byName.http.expect(entitySet);
  byName.http.expect({ method: 'GET', path: "/api/data/v9.0/appmodules?$select=appmoduleid&$filter=uniquename%20eq%20'contoso_app'&$top=1", reply: { status: 200, body: { value: [{ appmoduleid: APP_ID }] } } });
  await refusedOnce(byName, { app: 'contoso_app' }, { uniqueName: 'other_app' });
  // An id whose unique name the host did not name: refused after the unique-name read, before anything of the app is read.
  const byId = hostFor();
  byId.http.expect(entitySet);
  byId.http.expect({ method: 'GET', path: `/api/data/v9.0/appmodules?$select=uniquename&$filter=appmoduleid%20eq%20${APP_ID}&$top=1`, reply: { status: 200, body: { value: [{ uniquename: 'contoso_app' }] } } });
  await refusedOnce(byId, { app: APP_ID }, { uniqueName: 'other_app' });
});

test('a binding holds only once the unique name (and the id the host named) matched; a mismatch stays refused; an unbound publish never reaches the port', () => {
  const { createAppBinding, boundPublish } = require('../../../../../plugins/model-apps/engine/read/app-selection.js');
  const both = createAppBinding({ uniqueName: 'contoso_app', appId: APP_ID });
  assert.equal(both.bound(), false);
  assert.equal(both.bind({ appId: APP_ID.toUpperCase() }), true);
  assert.equal(both.bound(), false);
  assert.equal(both.bind({ uniqueName: 'Contoso_App' }), true);
  assert.equal(both.bound(), true);
  const nameOnly = createAppBinding({ uniqueName: 'contoso_app' });
  assert.equal(nameOnly.bind({ appId: OTHER_ID }), true, 'the host named no id, so any id is not a mismatch');
  assert.equal(nameOnly.bind({ uniqueName: undefined }), true, 'an absent name (a draft\'s empty published lookup) binds nothing and refuses nothing');
  assert.equal(nameOnly.bind({ uniqueName: '' }), true);
  assert.equal(nameOnly.bound(), false);
  assert.equal(nameOnly.bind({ uniqueName: 'contoso_other' }), false, 'a name that conflicts refuses');
  assert.equal(nameOnly.bind({ uniqueName: 'contoso_app' }), false, 'a refused binding stays refused');
  assert.equal(nameOnly.bound(), false);
  let published = 0;
  assert.throws(() => boundPublish(nameOnly, () => { published += 1; })(), { code: 'APP_NOT_BOUND' });
  assert.equal(published, 0);
  boundPublish(both, () => { published += 1; })();
  assert.equal(published, 1);
});

test('a native operation is handed only the views its descriptor declares, each group frozen with no prototype', () => {
  const { admitNative, openNative } = require('../../../../../plugins/model-apps/engine/native-views.js');
  const host = hostFor();
  const admitted = admitNative(appRead, invocationOf(host), 'local');
  assert.ok(admitted.native, JSON.stringify(admitted));
  const open = (views) => openNative({
    op: { ...appRead, views }, native: admitted.native, input: { app: 'contoso_app' }, scope: { note() {} },
    parseUrl: contractParse(takeUrl(host.ports.url).port), warn: () => {},
  }).ports;
  const narrow = open(['prior.capture']);
  assert.deepEqual(Reflect.ownKeys(narrow), ['prior']);
  assert.deepEqual(Reflect.ownKeys(narrow.prior), ['capture']);
  for (const group of [narrow, narrow.prior]) {
    assert.equal(Object.getPrototypeOf(group), null);
    assert.equal(Object.isFrozen(group), true);
  }
  assert.deepEqual(appRead.views, ['session.read', 'prior.capture', 'staging.open', 'compiler.offered', 'compiler.ensure', 'compiler.parser', 'managed.offered', 'managed.restore']);
  const all = open(appRead.views);
  assert.deepEqual(Reflect.ownKeys(all), ['session', 'prior', 'staging', 'compiler', 'managed']);
  assert.deepEqual(Reflect.ownKeys(all.compiler), ['offered', 'ensure', 'parser']);
});

// The earlier spec of a LOCAL run is bounded as the command line's own read of it was (prior-snapshot.js
// LOCAL_PRIOR_SPEC_MAX_BYTES), not by the sources port's 64 MiB, which still bounds a capture asked without it.
test('the prior view of a local run captures an earlier spec over the sources port\'s own bound', async () => {
  const { admitNative, openNative } = require('../../../../../plugins/model-apps/engine/native-views.js');
  const { MAX_SOURCE_BYTES } = require('../../../../../plugins/model-apps/engine/ports/sources.js');
  const bytes = new Uint8Array(MAX_SOURCE_BYTES + 2);
  bytes.fill(0x20);
  bytes[0] = 0x7b;
  bytes[bytes.length - 1] = 0x7d;
  const host = hostFor();
  const sha256 = require('node:crypto').createHash('sha256').update(bytes).digest('hex');
  const answer = { kind: 'files', files: [{ path: 'app-spec.json', bytes, sha256 }], problems: [] };
  const sources = Object.freeze({ form: 'files', snapshot: async () => answer });
  const admitted = admitNative(appRead, invocationOf(host, { sources }), 'local');
  assert.ok(admitted.native, JSON.stringify(admitted));
  const { prior } = openNative({
    op: { ...appRead, views: ['prior.capture'] }, native: admitted.native, input: { app: 'contoso_app' }, scope: { note() {} },
    parseUrl: contractParse(takeUrl(host.ports.url).port), warn: () => {},
  }).ports;
  const capture = await prior.capture();
  assert.equal(capture.state, 'present');
  assert.equal(capture.bytes.length, bytes.length);
  await assert.rejects(capturePriorSpec(sources), /the port contract refuses/);
});

// THE SESSION FAULT reaches the publication (gates/session-fault.js): a call the engine refused after the read session closed —
// through a facade the operation kept — leaves the read it made unpublishable. The commit is refused with that fault, before the
// app binding is asked, and the staging port is never handed a commit.
test('a faulted read session is never published: a call after close, swallowed, refuses the commit', async () => {
  const { admitNative, openNative } = require('../../../../../plugins/model-apps/engine/native-views.js');
  const host = hostFor();
  const admitted = admitNative(appRead, invocationOf(host), 'local');
  assert.ok(admitted.native, JSON.stringify(admitted));
  const { ports } = openNative({
    op: appRead, native: admitted.native, input: { app: 'contoso_app' }, scope: { note() {} },
    parseUrl: contractParse(takeUrl(host.ports.url).port), warn: () => {},
  });
  let held = null;
  // Bound to the host's selection, so nothing but the fault stands between this read and its commit.
  const outcome = await ports.session.read((sessions, _themes, bind) => { held = sessions.app; return bind({ uniqueName: 'contoso_app' }); });
  assert.equal(outcome.value, true);
  assert.equal(outcome.status, 'ok', outcome.error && outcome.error.message);
  const staging = await ports.staging.open();
  await staging.write('app-spec.json', new TextEncoder().encode('{}'));
  await held.queryRecords('appmodule', {}).catch(() => 'swallowed');
  assert.throws(() => staging.publish(), { code: 'SESSION_CLOSED' });
  await staging.abort();
  assert.deepEqual(host.stagingState(), { fragments: null, tree: {}, spec: null, baseline: null, unpublished: 0 });
});

// A failure's body a token was sent for is copied with the token taken out before the SDK sees it (transport/http-client.js
// `deliver`). A hosted session's copy keeps each key the body has as its own: a `__proto__` key stays a key and sets no
// prototype, so the answer is plain data the read-only session hands out. A local session's copy is made as it always was.
test('a hosted read session keeps a failure body\'s own __proto__ key as data; a local one answers as before', async () => {
  const { admitNative, openNative } = require('../../../../../plugins/model-apps/engine/native-views.js');
  const BODY = '{"error":{"code":"0x80040217","message":"Does not exist","__proto__":{"nested":1}},"__proto__":{"polluted":1}}';
  const readOnce = async (profile) => {
    const host = hostFor();
    host.http.expect({ method: 'GET', path: '/api/data/v9.2/appmodules', reply: { status: 404, body: BODY } });
    const admitted = admitNative(appRead, invocationOf(host), profile);
    assert.ok(admitted.native, JSON.stringify(admitted));
    const { ports } = openNative({
      op: appRead, native: admitted.native, input: { app: 'contoso_app' }, scope: { note() {} },
      parseUrl: contractParse(takeUrl(host.ports.url).port), warn: () => {},
    });
    let answer;
    const outcome = await ports.session.read(async (sessions) => { answer = await sessions.app.dataverse.getAbsolute(`${TARGET}/api/data/v9.2/appmodules`); return 'read'; });
    host.assertDone();
    return { outcome, answer };
  };
  const hosted = await readOnce('hosting');
  assert.equal(hosted.outcome.status, 'ok', hosted.outcome.error && hosted.outcome.error.message);
  const { body } = hosted.answer;
  assert.equal(hosted.answer.status, 404);
  for (const [value, own] of [[body, { polluted: 1 }], [body.error, { nested: 1 }]]) {
    assert.equal(Object.getPrototypeOf(value), Object.prototype);
    assert.ok(Object.hasOwn(value, '__proto__'));
    assert.deepEqual(Object.getOwnPropertyDescriptor(value, '__proto__'), { value: own, enumerable: true, writable: true, configurable: true });
    assert.equal(value.polluted, undefined);
    assert.equal(value.nested, undefined);
  }
  assert.deepEqual(Object.keys(body), ['error', '__proto__']);
  assert.deepEqual(Object.keys(body.error), ['code', 'message', '__proto__']);
  assert.equal(JSON.stringify(body), BODY);
  // Today's local copy assigns each key, so its `__proto__` sets the copy's prototype, which no read-only session hands out.
  const local = await readOnce('local');
  assert.equal(local.outcome.status, 'failed');
  assert.equal(local.outcome.error.code, 'SESSION_RESULT_UNAPPROVED');
  assert.equal(local.answer, undefined);
});

test('the registry refuses a native descriptor that does not declare its views, or names a view the engine does not have', () => {
  const { checkDescriptor } = require('../../../../../plugins/model-apps/engine/operations/registry.js');
  assert.doesNotThrow(() => checkDescriptor(appRead));
  for (const views of [undefined, [], ['session.read', 'session.read'], ['session.write'], ['session'], 'session.read', [7]]) {
    assert.throws(() => checkDescriptor({ ...appRead, views }), /views/, JSON.stringify(views));
  }
  // An operation that is not native has no views to declare.
  assert.throws(() => checkDescriptor({ ...require('../../../../../plugins/model-apps/engine/operations/spec-validate.js'), views: ['prior.capture'] }), /views/);
});

// ---- the operation's own steps, around a read the test plays ------------------------------------------------------------------

// A session that runs the operation's preparation over `prepared` and its use over the pageless app (scripts/tests/helpers/pages-app.js).
function playedSession({ prepared = { status: 200, headers: {}, body: { value: [{ languagecode: 1033 }] } }, status = 'ok' } = {}) {
  const { sdk } = pagesApp([]);
  return {
    async read(use, { prepare }) {
      await prepare(async () => prepared);
      const value = await use({ app: sdk }, { app: null }, () => true);
      return { ok: status === 'ok', status, value, error: null, leaks: [], releaseFailures: [], retained: [], quarantined: [] };
    },
  };
}

function portsFor(host, session) {
  return {
    session,
    prior: { capture: () => capturePriorSpec(host.ports.sources) },
    staging: {
      async open() {
        const publication = await openStagingPublish(host.ports.staging);
        return { ...publication, publish: () => publication.publish({ cancel: host.ports.cancel }) };
      },
    },
    compiler: { offered: () => false, ensure: async () => false, parser: () => { throw Object.assign(new Error('none'), { code: 'PAGE_PARSER_UNAVAILABLE' }); } },
  };
}

function runOp(host, session, input = {}) {
  const warnings = [];
  const FAILURE = Symbol('failure');
  const failure = (code, message, extra = {}) => ({ [FAILURE]: { code, message, ...extra } });
  const facts = { pluginVersion: '0.0.0-test', parseUrl: contractParse(takeUrl(host.ports.url).port) };
  return appRead.run({ input: { app: 'pagesapp', languageCode: 1033, ...input }, ports: portsFor(host, session), facts, warn: (w) => warnings.push(w), failure, CODES })
    .then((answer) => ({ answer: answer && answer[FAILURE] ? { failed: answer[FAILURE] } : answer, warnings }));
}

test('a read that succeeded is published once, through the staging commit: the spec is what the maker\'s folder shows', async () => {
  const host = hostFor();
  const { answer } = await runOp(host, playedSession());
  assert.equal(answer.failed, undefined, JSON.stringify(answer));
  assert.equal(answer.spec, 'app-spec.json');
  assert.equal(answer.publication.state, 'published');
  const shown = host.stagingState();
  assert.equal(JSON.parse(shown.spec).app.uniqueName !== undefined, true);
  assert.equal(shown.unpublished, 0);
  host.assertDone();
});

test('a commit that stops part-way says what may have changed — never "nothing" for a publication that may be visible', async () => {
  const host = hostFor();
  host.inject('staging.commit', { at: 'spec', took: false });
  const { answer } = await runOp(host, playedSession());
  assert.equal(answer.failed.code, CODES.OPERATION_FAILED);
  assert.notEqual(answer.failed.outcome, 'nothing');
  host.assertDone();
});

test('a session that did not close clean publishes nothing and stages nothing it keeps', async () => {
  const host = hostFor();
  const { answer } = await runOp(host, playedSession({ status: 'cancelled' }));
  assert.equal(answer.failed.code, CODES.OPERATION_FAILED);
  assert.equal(answer.failed.outcome, 'nothing');
  assert.deepEqual(host.stagingState(), { fragments: null, tree: {}, spec: null, baseline: null, unpublished: 0 });
  host.assertDone();
});

test('a languageCode the earlier spec pins otherwise is refused before the session or the staging opens', async () => {
  const host = hostFor({ files: { 'app-spec.json': JSON.stringify({ app: { uniqueName: 'pagesapp' }, languageCode: 1036 }) } });
  let ran = 0;
  const { answer } = await runOp(host, { read: async () => { ran += 1; } });
  assert.equal(answer.failed.code, CODES.OPERATION_FAILED);
  assert.match(answer.failed.message, /names another language than the one the app-spec\.json in the output folder pins/);
  assert.equal(ran, 0);
  host.assertDone();
});

// ---- the steps after the read, over a read result the test chooses ---------------------------------------------------------------
// The cases a wire fake makes only at great cost: a subarea dropped with no per-dashboard reason, a spec that fails validation, pages
// whose directEntry was defaulted, an empty list of nav ids left. The command line's wording of the same answers over a fake
// environment is in scripts/tests/download-workspace-isolation.test.js.
const { sessionReturning } = require('../../scripts/tests/helpers/app-read-finish.js');
const minimalSpec = () => ({ schemaVersion: 2, solution: { uniqueName: 'PagesSolution', publisherPrefix: 'test' }, app: { name: 'Pages App', uniqueName: 'pagesapp' }, entities: [], pages: [],
  appShell: { areas: [{ label: 'A', groups: [{ label: 'G', subAreas: [{ title: 'Site', url: 'https://contoso.example' }] }] }] } });
const readOf = (extra = {}) => ({ ok: true, spec: minimalSpec(), pages: [], entities: [], webResources: [], droppedSubareas: 0, droppedSubareaDetails: [], dashboardWarnings: [], ...extra });
const NOTHING_PUBLISHED = { fragments: null, tree: {}, spec: null, baseline: null, unpublished: 0 };

test('a subarea dropped with no per-dashboard reason: the refusal names what dropped and no cause it does not know; allowed, it is a warning and the spec is published', async () => {
  const dropped = { droppedSubareas: 1, droppedSubareaDetails: [{ type: 'DashBoard', id: 'dash-1', title: 'Operations' }] };
  const host = hostFor();
  const { answer } = await runOp(host, sessionReturning(readOf(dropped)));
  assert.equal(answer.failed.code, CODES.OPERATION_FAILED);
  assert.equal(answer.failed.outcome, 'nothing');
  assert.equal(answer.failed.message, '1 sitemap subarea(s) could not be round-tripped: DashBoard:dash-1 (Operations). A rebuild from this spec will DROP them from the app nav.');
  assert.equal('dashboardWarnings' in answer.failed.details, false, 'no empty list of reasons');
  assert.deepEqual(host.stagingState(), NOTHING_PUBLISHED);
  host.assertDone();

  const allowedHost = hostFor();
  const allowed = await runOp(allowedHost, sessionReturning(readOf(dropped)), { allowLossy: true });
  assert.equal(allowed.answer.spec, 'app-spec.json');
  assert.equal(allowed.answer.droppedSubareas, 1);
  assert.ok(allowed.warnings.some((w) => w.startsWith('WARNING: 1 sitemap subarea(s) could not be round-tripped: DashBoard:dash-1 (Operations).')), allowed.warnings.join(''));
  allowedHost.assertDone();
});

test('a read whose spec fails validation publishes nothing, and the refusal carries the errors', async () => {
  const spec = { ...minimalSpec(), appShell: { areas: [{ label: 'A', groups: [{ label: 'G', subAreas: [{ title: 'Bad', url: 'javascript:alert(1)' }] }] }] } };
  const host = hostFor();
  const { answer } = await runOp(host, sessionReturning(readOf({ spec })));
  assert.equal(answer.failed.code, CODES.SPEC_INVALID);
  assert.equal(answer.failed.message, 'downloaded App Spec failed validation');
  assert.ok(answer.failed.details.errors.some((e) => /javascript:/.test(e)), JSON.stringify(answer.failed.details.errors));
  assert.deepEqual(host.stagingState(), NOTHING_PUBLISHED);
  host.assertDone();
});

test('pages whose directEntry was defaulted are warned about and named in the answer, beside what was not round-tripped and the solution candidates', async () => {
  const spec = minimalSpec();
  // Non-enumerable, as the read leaves it (scripts/tests/hydrate-spec.test.js): the spec written must not carry it.
  Object.defineProperty(spec, 'directEntryDefaulted', { value: ['overview'], enumerable: false });
  const host = hostFor();
  const { answer, warnings } = await runOp(host, sessionReturning(readOf({
    spec, entities: [{ schemaName: 'new_ticket' }], webResources: [{ name: 'new_icon' }],
    notRoundTripped: { views: ['Active Tickets'] }, solutionCandidates: { recovered: true },
  })));
  assert.equal(answer.failed, undefined, JSON.stringify(answer));
  assert.ok(warnings.some((w) => /^WARNING: 1 page\(s\) declare pageInput but predate directEntry — defaulted to \{ "behavior": "emptyState" \}: overview\./.test(w)), warnings.join(''));
  assert.deepEqual(answer.directEntryDefaulted, ['overview']);
  assert.deepEqual(answer.notRoundTripped, { views: ['Active Tickets'] });
  assert.deepEqual(answer.solutionCandidates, { recovered: true });
  assert.equal(answer.entities, 1);
  assert.equal(answer.webResources, 1);
  assert.equal('directEntryDefaulted' in JSON.parse(host.stagingState().spec), false);
  host.assertDone();
});

// The answer names the page ids a read left in the page source only when it left some, like every other optional field: an empty list is
// no finding, so it adds no field — a check on whether the list is THERE would report an empty one as a finding.
test('the answer carries navIdsLeft only when ids are left: none, or an empty list, adds no field', async () => {
  const left = [{ page: 'Overview', key: 'detail', id: 'a1b2c3d4-0000-4000-8000-000000000001', line: 3, column: 5, why: 'quote' }];
  for (const [what, extra, expected] of [['no list', {}, null], ['an empty list', { navIdsLeft: [] }, null], ['one id', { navIdsLeft: left }, left]]) {
    const host = hostFor();
    const { answer } = await runOp(host, sessionReturning(readOf(extra)));
    assert.equal(answer.spec, 'app-spec.json', what);
    assert.equal('navIdsLeft' in answer, expected !== null, `${what}: the field is there only when ids are left`);
    if (expected) assert.deepEqual(answer.navIdsLeft, expected, what);
    host.assertDone();
  }
});
