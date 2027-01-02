'use strict'; // @test area=hosts layer=unit kind=guard
// engine/native-views.js, for a run its host signs and for an operation that takes no selection:
//   - `selectionRefusal`: a row's selection rule judged against the invocation's `app` and the operation's input. 'invocation'
//     requires the app; 'none' takes no app, and an app handed to it is never ignored - misshapen, or naming another app than the
//     input does, it is INVALID_INPUT at admission;
//   - `composeHost` carries a host-signing port's issuance to the run's http view as own data only;
//   - `openNative` refuses to open a run with no selection (it has no binding to hand), and opens a host-signed read with no way
//     to ask for a token: its reads leave as images for the run's issuance, with no Authorization.
//   - the routes this unit leaves CLOSED stay closed: no native run, no read policy, no selection-less row, no write transport.
// The transport's own guards are proved in host-signed-reads.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createMemoryHost } = require('./helpers/memory-host.js');
const appRead = require('../../../../../plugins/model-apps/engine/operations/app-read.js');
const { admitNative, openNative, selectionRefusal } = require('../../../../../plugins/model-apps/engine/native-views.js');
const { takeUrl, contractParse } = require('../../../../../plugins/model-apps/engine/ports/url.js');
const { HOST_SIGNING_UNSUPPORTED } = require('../../../../../plugins/model-apps/engine/transport/run-transport.js');
const { composeHost } = require('../../../../../plugins/model-apps/engine/ports/capabilities.js');
const { createReadPolicy } = require('../../../../../plugins/model-apps/engine/transport/read-policy.js');
const { createWriteTransport } = require('../../../../../plugins/model-apps/engine/transport/run-transport.js');
const teardownPlan = require('../../../../../plugins/model-apps/engine/operations/app-teardown-plan.js');

require('../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.node.cjs');
const core = require('../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.core.cjs');

const SDK_PORT = Object.freeze({ core, attestation: Object.freeze({ sha256: '0'.repeat(64), byteLength: 1 }) });
const TARGET = 'https://contoso.crm.dynamics.com';
const ISSUANCE = Object.freeze({ issuanceId: 'issuance-0001', tenant: 'tenant-placeholder', subject: 'subject-placeholder', organisation: TARGET, audience: TARGET, generation: 'generation-1' });
const ATTESTED = Object.freeze({ issuanceId: 'issuance-0001', generation: 'generation-1', tenant: 'tenant-placeholder', subject: 'subject-placeholder', audience: TARGET });

test('a row\'s selection rule: \'invocation\' requires the app; \'none\' takes none and never ignores one it is handed', () => {
  const invocationRow = Object.freeze({ selection: 'invocation' });
  assert.deepEqual(selectionRefusal(invocationRow, { uniqueName: 'contoso_app' }, {}), { selection: { uniqueName: 'contoso_app' } });
  for (const given of [undefined, null, 'contoso_app', {}, { uniqueName: '' }, { uniqueName: 'contoso_app', extra: 'x' }]) {
    assert.deepEqual(selectionRefusal(invocationRow, given, {}), { refusal: { capability: 'selection', why: 'which this host did not supply' } }, JSON.stringify(given));
  }

  let named = 0;
  const noneRow = Object.freeze({ selection: 'none', namedApp: (input) => { named += 1; return input.app; } });
  assert.deepEqual(selectionRefusal(noneRow, undefined, { app: 'contoso_app' }), { selection: null }, 'no app handed: none taken');
  assert.equal(named, 0, 'the input is not read when no app is handed');
  assert.deepEqual(selectionRefusal(noneRow, { uniqueName: 'CONTOSO_App' }, { app: 'contoso_app' }), { selection: null }, 'the app its input names, in any letter case');
  const another = selectionRefusal(noneRow, { uniqueName: 'fabrikam_app' }, { app: 'contoso_app' });
  assert.match(another.invalid, /another app than the one this operation's input names/);
  assert.deepEqual(Object.keys(another), ['invalid']);
  for (const given of [null, 'contoso_app', [], {}, { uniqueName: 'contoso_app', extra: 'x' }, { uniqueName: 1 }]) {
    assert.match(selectionRefusal(noneRow, given, { app: 'contoso_app' }).invalid, /the one handed is misshapen/, JSON.stringify(given));
  }
  // An app handed through a getter is never read: misshapen.
  let ran = 0;
  const accessor = Object.defineProperty({}, 'uniqueName', { enumerable: true, get: () => { ran += 1; return 'contoso_app'; } });
  assert.match(selectionRefusal(noneRow, accessor, { app: 'contoso_app' }).invalid, /misshapen/);
  assert.equal(ran, 0);
  // An inherited name is no name.
  assert.match(selectionRefusal(noneRow, Object.create({ uniqueName: 'contoso_app' }), { app: 'contoso_app' }).invalid, /misshapen/);
  // An input that names no app, or a row with no way to read one: any app handed is another.
  assert.match(selectionRefusal(noneRow, { uniqueName: 'contoso_app' }, {}).invalid, /another app/);
  assert.match(selectionRefusal(Object.freeze({ selection: 'none' }), { uniqueName: 'contoso_app' }, { app: 'contoso_app' }).invalid, /another app/);
  assert.deepEqual(selectionRefusal(Object.freeze({ selection: 'none' }), undefined, {}), { selection: null });

  for (const rule of [undefined, 'app', 'INVOCATION', '', null]) {
    assert.throws(() => selectionRefusal({ selection: rule }, { uniqueName: 'contoso_app' }, {}), TypeError, String(rule));
  }
  assert.throws(() => selectionRefusal(Object.create({ selection: 'none' }), undefined, {}), TypeError, 'an inherited rule is none');
});

// The host's signing port: what the engine hands it is kept; each read is answered 200 with an empty page, attested.
function signingPort({ issuance = ISSUANCE } = {}) {
  const calls = [];
  const port = {
    credentials: 'host', audiences: ['dataverse'], idleTimeout: false, ...(issuance ? { issuance: { ...issuance } } : {}),
    send(call) {
      calls.push(call);
      return Promise.resolve({ kind: 'reply', status: 200, headers: { 'content-type': ['application/json'] }, body: new Uint8Array(Buffer.from('{"value":[]}')), attestation: { ...ATTESTED } });
    },
  };
  return { port, calls };
}
const invocationOver = (host, http, app = { uniqueName: 'contoso_app' }) => ({
  ports: { ...host.ports, http, sdk: SDK_PORT }, target: TARGET, deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024, app,
});
const opened = (host, native) => openNative({
  op: appRead, native, input: { app: 'contoso_app' }, scope: { note() {} }, parseUrl: contractParse(takeUrl(host.ports.url).port), warn: () => {},
});

test('openNative refuses a run with no selection before anything is made, and opens a host-signed read with no token to ask for', async () => {
  const host = createMemoryHost({ credentials: 'host', sources: { form: 'files', files: {} }, staging: {} });
  const signing = signingPort();
  const admitted = admitNative(appRead, invocationOver(host, signing.port), 'hosting');
  assert.ok(admitted.native, JSON.stringify(admitted));
  assert.throws(() => opened(host, { ...admitted.native, selection: null }), /takes no selection, and a native run without one cannot be opened yet/);
  assert.deepEqual(signing.calls, []);

  const { ports } = opened(host, admitted.native);
  const outcome = await ports.session.read(async (sessions) => { await sessions.app.dataverse.getAbsolute(`${TARGET}/api/data/v9.2/appmodules`); return 'read'; });
  assert.equal(outcome.status, 'ok', outcome.error && outcome.error.message);
  assert.equal(signing.calls.length, 1);
  const [call] = signing.calls;
  assert.equal(call.issuanceId, 'issuance-0001');
  assert.equal(call.method, 'GET');
  assert.equal(call.headers.some(([name]) => name.toLowerCase() === 'authorization'), false);

  // A host port that signs with no issuance is still refused as the run opens, nothing sent.
  const bare = signingPort({ issuance: null });
  const without = admitNative(appRead, invocationOver(host, bare.port), 'hosting');
  assert.ok(without.native, JSON.stringify(without));
  assert.throws(() => opened(host, without.native), { code: HOST_SIGNING_UNSUPPORTED });
  assert.deepEqual(bare.calls, []);
});

test('composeHost carries a host-signing port\'s own issuance to its view, and offers no credentials for any other', () => {
  const credentialsOffered = (composed) => composed.offers.some((offer) => offer.capability === 'credentials');
  const own = composeHost({ http: signingPort().port });
  assert.deepEqual({ ...own.views.http.issuance }, { ...ISSUANCE });
  assert.ok(Object.isFrozen(own.views.http.issuance));
  assert.equal(credentialsOffered(own), true);

  let ran = 0;
  const accessor = signingPort({ issuance: null }).port;
  Object.defineProperty(accessor, 'issuance', { enumerable: true, get: () => { ran += 1; return { ...ISSUANCE }; } });
  const fromAccessor = composeHost({ http: accessor });
  assert.equal(fromAccessor.views.http, null, 'an accessor issuance: no view');
  assert.equal(credentialsOffered(fromAccessor), false);
  assert.equal(fromAccessor.offers.some((offer) => offer.capability === 'http'), true, 'the send is still offered, so admission names the credential');
  assert.equal(ran, 0, 'the getter was never invoked');

  const inherited = Object.assign(Object.create({ issuance: { ...ISSUANCE } }), signingPort({ issuance: null }).port);
  assert.equal(Object.hasOwn(composeHost({ http: inherited }).views.http, 'issuance'), false, 'an inherited issuance is none');
  assert.equal(composeHost({ http: signingPort({ issuance: { ...ISSUANCE, extra: 'x' } }).port }).views.http, null, 'an issuance with another member');
  const engineWithIssuance = { ...signingPort().port, credentials: 'engine', tokens: { identity: () => 'profile-placeholder', read: () => null } };
  assert.equal(composeHost({ http: engineWithIssuance }).views.http, null, 'an engine-signing port carries none');
  const { issuance: _dropped, ...engineAlone } = engineWithIssuance;
  assert.notEqual(composeHost({ http: engineAlone }).views.http, null, 'the same port without it is composed');
  // A port without one is composed exactly as before: no issuance member on its view.
  assert.equal(Object.hasOwn(composeHost({ http: signingPort({ issuance: null }).port }).views.http, 'issuance'), false);
});

// These hosted routes stay closed until the conditions below hold:
//   - a hosted plan, until a plan's read identity is bound to the issuance: app.plan / app.build have no native run and no read policy;
//   - operation tables beyond app.read and app.teardown.plan, and dataverse.read's path authority: no read policy is made for them;
//   - teardown's hosted binding from its validated spec: a teardown preview handed no app is refused at admission. The one row that binds to no
//     app is app.list's (engine/tests/app-list-hosted.test.js), and a run of any other row is never opened without one;
//   - a host-signed WRITE: no write transport is made over a signing port.
test('the routes left for later units stay closed under host signing', () => {
  const host = createMemoryHost({ credentials: 'host', sources: { form: 'files', files: {} }, staging: {} });
  const signing = signingPort();
  for (const id of ['app.plan', 'app.build', 'dataverse.read', 'app.teardown', 'constructor', '__proto__', 'toString']) {
    assert.throws(() => admitNative({ id }, invocationOver(host, signing.port), 'hosting'), /no native run for operation/, id);
    assert.throws(() => createReadPolicy({ origin: TARGET, operation: id, makeError: Error, signing: { mode: 'host', issuanceId: 'issuance-0001' } }), TypeError, id);
  }
  const rows = ['app.read', 'app.teardown.plan'].map((id) => admitNative({ id }, invocationOver(host, signing.port), 'hosting'));
  for (const admitted of rows) assert.notEqual(admitted.native.selection, null, 'both bind by the invocation\'s app');
  const withApp = (app) => { const invocation = invocationOver(host, signing.port); if (app === undefined) delete invocation.app; else invocation.app = app; return invocation; };
  for (const app of [undefined, null, {}, { uniqueName: '' }]) {
    assert.deepEqual(admitNative(teardownPlan, withApp(app), 'hosting'), { refusal: { capability: 'selection', why: 'which this host did not supply' } }, String(JSON.stringify(app)));
  }
  const parts = {
    http: signing.port, clock: host.ports.clock, entropy: host.ports.entropy, url: host.ports.url, cancel: host.ports.cancel,
    dataverseOrigin: (text) => (text === TARGET ? TARGET : null), target: TARGET, makeError: (code, message) => Object.assign(new Error(message), { code }),
    deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024, hosted: true,
  };
  assert.throws(() => createWriteTransport(parts), { code: HOST_SIGNING_UNSUPPORTED });
  assert.deepEqual(signing.calls, [], 'nothing was sent');
});
