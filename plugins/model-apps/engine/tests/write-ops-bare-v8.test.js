'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The write-script operations solution.provision and app.list, and the read-script operations (ai.preflight, …), run in a bare V8 realm with no Node — the
// engine bundled from an engine folder whose generated registry lists them (helpers/registered-engine.js), evaluated in a
// strict realm that throws on any Node global (helpers/strict-sdk-realms.js engineRealm), over the vendored SDK core in its own
// realm (sdkRealm) through the compat layer, as a host builds its maker client — and the HTTP requests that leave that host are
// compared with the ones the command line sends for the same input, as write-scripts-pinned.test.js recorded them under Node
// (scripts/tests/golden/write-pins-*.json): method, URL, headers, body, order and count (a retry would be one more).
//
// Why these realms and not helpers/hosted-write-host.js: that harness assembles the write root's raw Dataverse views and has no
// SDK, while both operations reach Dataverse only through the SDK a host hands them (queryRecords / createSolution, and the
// SDK's Dataverse client for the two collection reads), so the SDK has to be in the proof for its requests to be the ones a host
// sends. The strict web API fake (helpers/strict-web-api.js) is the server: a request it was not told to expect fails the run.
//
// The headers compared are the whole set that leaves the host: the SDK's own (Consistency, Prefer, MSCRM.*) and the ones the
// HTTP client stamps below it (Authorization, Accept, OData-MaxVersion, OData-Version, Content-Type). The command line's client
// is the engine's (transport/http-client.js, through scripts/lib/sdk-http-client.js), so the realm runs that same client over a
// byte transport whose far side is the fake; the token is the recorder's fake az token. Only GUIDs differ by run: they are
// renamed `<guid-N>` in order of first appearance, as the Node recorder renames them.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { registeredEngine } = require('./helpers/registered-engine.js');
const { engineRealm, sdkRealm, ORG, memoryStorage, disposeSdkRealm, settleThenJudge } = require('./helpers/strict-sdk-realms.js');
const { createAzHttpClient } = require('../../scripts/lib/sdk-http-client.js');
const { createStrictWebApi } = require('./helpers/strict-web-api.js');
const { nodeUrlFacts } = require('./helpers/node-url-facts.js');

const GOLDEN = path.join(__dirname, '..', '..', 'scripts', 'tests', 'golden');
const { engineDir } = registeredEngine();
test.after(disposeSdkRealm);

// Evaluated in the engine realm: the host's HTTP client — the engine's own (transport/http-client.js), as the command line's
// az client is (scripts/lib/sdk-http-client.js), stamping the same Authorization, Accept, OData and Content-Type headers —
// over the host's byte transport, which only the fake answers; the maker client over it; the environment port made of that;
// and the engine run under the hosting profile with safe diagnostics. Only text crosses the bridge. Each backoff wait the client asks
// for is recorded (and elapses at once), with a fixed draw for its jitter, so the waits can be set beside the command line's.
function compose(engineApi, compat, http, parseUrl, outer) {
  const { sdk, storage, org, token, hostSend, hostUrl } = outer;
  const url = { parse: (text, base) => JSON.parse(hostUrl(String(text), base === undefined ? undefined : String(base))) };
  const waits = [];
  const client = http.createHttpClient(org, {
    request: (opts) => hostSend(JSON.stringify({ method: opts.method, url: opts.url, headers: opts.headers, body: opts.body === undefined || opts.body === null ? null : String(opts.body) })).then((text) => JSON.parse(text)),
    getToken: () => token,
    now: () => 0,
    random: () => JITTER_DRAW,
    sleep: (ms) => { waits.push(ms); return Promise.resolve(); },
    parseDate: () => NaN,
    dataverseOrigin: (text) => (String(text).replace(/\/+$/, '').toLowerCase() === org ? org : null),
    url,
  });
  const maker = compat.createCompatMakerSdkFactory(sdk, { parseUrl })({ instanceUrl: org, httpClient: client, workspaceStorage: storage });
  const environment = {
    queryRecords: (table, options) => maker.queryRecords(table, options),
    createSolution: (request) => maker.createSolution(request),
    get: (p) => maker.dataverse.get(p),
    getAbsolute: (url) => maker.dataverse.getAbsolute(url),
    apiUrl: (p) => maker.dataverse.apiUrl(p),
    getAiReadiness: (options) => maker.getAiReadiness(options),
  };
  const engine = engineApi.createEngine({ environment }, { profile: 'hosting', capabilities: ['environment'], diagnostics: 'safe' });
  return {
    run: (op, inputText) => engine.run({ op, input: JSON.parse(inputText) }).then((answer) => JSON.stringify(answer)),
    // The workspace the SDK keeps what it read in, made before a run as the command line makes it: local, no request.
    init: () => maker.initWorkspace().then(() => ''),
    waits: () => JSON.stringify(waits),
    dispose: () => maker.dispose(),
  };
}

function host(token) {
  const realms = engineRealm({ root: engineDir, more: { http: 'transport/http-client.js' } });
  const { sdk, realm: sdkSide, scheduler } = sdkRealm();
  const sdkMark = sdkSide.events.length;
  const storageTrail = [];
  const api = createStrictWebApi({ origin: ORG });
  // The host's byte transport, as text: the request the engine's client built, sent to the fake's byte face exactly as given,
  // and its answer in the shape the client takes (lib/dataverse-auth.js makeRequest: { statusCode, headers, body }).
  const hostSend = (text) => {
    const o = JSON.parse(text);
    return api.send({ method: o.method, url: o.url, headers: o.headers, ...(o.body === null ? {} : { body: new TextEncoder().encode(o.body) }) })
      .then((r) => JSON.stringify(r.kind === 'reply'
        ? { statusCode: r.status, headers: Object.fromEntries(Object.entries(r.headers).map(([k, v]) => [k, v.join(', ')])), body: Buffer.from(r.body).toString('utf8') }
        : { error: `no answer (${r.cause})`, code: 'ECONNRESET' }));
  };
  const hostUrl = (text, base) => JSON.stringify(nodeUrlFacts(text, base));
  const made = realms.realm.evaluate(`(${compose.toString().replace('JITTER_DRAW', String(JITTER_DRAW))})`, { filename: 'write-ops-compose.js', owner: 'driver' });
  // The engine's own objects are handed over as they are (through the bridge they would come back as the host's, and the engine
  // would refuse a request made of them as not plain data); only the SDK realm's and the host's go through the bridge.
  const driver = made(realms.engineApi, realms.compat, realms.http, realms.parseUrl,
    realms.bridge.toInner({ sdk, storage: memoryStorage(storageTrail), org: ORG, token, hostSend, hostUrl }));
  // Nothing the run leaves may outlive it: no timer, no unmet or unexpected request, no workspace touch, nothing the engine realm
  // trapped, nothing outside the SDK core touched in its realm and no new global there (strict-sdk-realms.js settleThenJudge).
  // `expectedStorage`: the workspace touches the host's own setup made before the operation ran (driver.init), if any.
  const judge = async (expectedStorage = []) => {
    const { problems } = await settleThenJudge({ engine: realms.realm, sdk: sdkSide, sdkMark, scheduler, api, storageTrail, expectedStorage });
    assert.deepEqual(problems, [], 'the run left something behind in a realm');
  };
  return { api, driver, judge };
}

// A request as the Node recorder writes it, less `via`; GUIDs renamed in order of first appearance.
function comparable(requests) {
  const names = new Map();
  const rename = (s) => (typeof s === 'string' ? s.replace(/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/g, (g) => {
    if (!names.has(g.toLowerCase())) names.set(g.toLowerCase(), `<guid-${names.size + 1}>`);
    return names.get(g.toLowerCase());
  }) : s);
  return requests.map(({ method, url, headers, body }) => ({
    method,
    url: rename(url),
    headers: Object.fromEntries(Object.keys(headers).sort().map((h) => [h, rename(headers[h])])),
    body: rename(body),
  }));
}
const fromRealm = (api) => api.sent.map((r) => ({
  method: r.method,
  url: r.url,
  headers: Object.fromEntries(Object.keys(r.headers).map((h) => [h.toLowerCase(), r.headers[h].join(', ')])),
  body: r.body === null ? null : r.body.toString('utf8'),
}));
const golden = (script, id) => require(path.join(GOLDEN, `write-pins-${script}.json`))[id].requests;

const PUBLISHER = '7d0c0000-0000-4000-8000-0000000000b1';
const API = '/api/data/v9.0';
// The fake az tokens the two recordings ran with (write-scripts-pinned.test.js: WRITE_PIN_AZ_TOKEN for provision-solution).
const PIN_TOKEN = 'test-token-0123456789abcdef';
// The jitter draw both clients are given, so a backoff's random part is the same number on both sides.
const JITTER_DRAW = 0.5;

test('solution.provision in a bare V8 host sends the requests the command line sends for the same input (org/create)', async () => {
  const { api, driver, judge } = host(PIN_TOKEN);
  api.expect({ method: 'GET', path: `${API}/EntityDefinitions(LogicalName='solution')`, anyQuery: true, reply: { status: 200, body: { EntitySetName: 'solutions' } } });
  api.expect({ method: 'GET', path: `${API}/solutions`, anyQuery: true, reply: { status: 200, body: { value: [] } } });
  api.expect({ method: 'GET', path: `${API}/EntityDefinitions(LogicalName='publisher')`, anyQuery: true, reply: { status: 200, body: { EntitySetName: 'publishers' } } });
  api.expect({ method: 'GET', path: `${API}/publishers`, anyQuery: true, reply: { status: 200, body: { value: [{ publisherid: PUBLISHER, uniquename: 'contoso', customizationprefix: 'contoso' }] } } });
  api.expect({ method: 'POST', path: `${API}/solutions`, anyBody: true, reply: { status: 204, headers: { 'OData-Version': '4.0', 'OData-EntityId': `${ORG}${API}/solutions(5a1e0000-0000-4000-8000-000000000001)` }, body: '' } });
  const answer = JSON.parse(await driver.run('solution.provision', JSON.stringify({ uniqueName: 'ContosoCore', friendlyName: 'Contoso Core' })));
  driver.dispose();
  assert.equal(answer.ok, true, JSON.stringify(answer.error));
  api.assertDone();
  assert.deepEqual(answer.result, { solutionId: true, uniqueName: 'ContosoCore', friendlyName: 'Contoso Core', publisherUniqueName: true, publisherPrefix: true });
  assert.deepEqual(comparable(fromRealm(api)), comparable(golden('provision-solution', 'org/create')));
  await judge();
});

test('solution.provision in a bare V8 host refuses an invalid name before any request', async () => {
  const { api, driver, judge } = host('test-token');
  const answer = JSON.parse(await driver.run('solution.provision', JSON.stringify({ uniqueName: '1Bad', friendlyName: 'Bad' })));
  driver.dispose();
  api.assertDone();
  assert.equal(answer.error.code, 'INVALID_INPUT');
  assert.deepEqual(answer.error.details.findings.map((f) => f.path), [['uniqueName']], JSON.stringify(answer.error));
  assert.deepEqual(api.sent, []);
  await judge();
});

test('app.list in a bare V8 host sends the requests the command line sends (fake/list)', async () => {
  const { api, driver, judge } = host('test-token');
  api.expect({
    method: 'GET', path: `${API}/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appmoduleid,name,uniquename,description,componentstate`,
    reply: { status: 200, body: { value: [
      { appmoduleid: '00000000-0000-4000-8000-000000000001', name: 'Showcase', uniquename: 'showcase', description: null, componentstate: 0 },
      { appmoduleid: '00000000-0000-4000-8000-000000000002', name: 'Draft', uniquename: 'draft', description: 'A draft', componentstate: 1 },
    ] } },
  });
  api.expect({ method: 'GET', path: `${API}/appmodules?$select=appmoduleid`, reply: { status: 200, body: { value: [{ appmoduleid: '00000000-0000-4000-8000-000000000001' }] } } });
  const answer = JSON.parse(await driver.run('app.list', '{}'));
  driver.dispose();
  assert.equal(answer.ok, true, JSON.stringify(answer.error));
  api.assertDone();
  assert.deepEqual(answer.result, { count: 2, apps: 2 });
  assert.deepEqual(comparable(fromRealm(api)), comparable(golden('apps', 'fake/list')));
  await judge();
});

// A refused read is retried by the client: the realm must resend what the command line resent (each attempt, in order), and wait
// what it waited. The requests are the Node pin's (fake/list-refused-<status>, answered as fake-apps-org-preload.js answers it:
// that status and `{ error: { message } }`, no Retry-After). The waits are the command line's own client
// (scripts/lib/sdk-http-client.js createAzHttpClient) asked the same question with the same draw, since the pin records no wait.
const LIST_URL = `${ORG}${API}/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appmoduleid,name,uniquename,description,componentstate`;
const REFUSED = { 429: 'Number of requests exceeded the limit.', 500: 'Internal error.' };

async function nodeWaits(status) {
  const waits = [];
  let sent = 0;
  const client = createAzHttpClient(ORG, {
    getToken: () => 'test-token',
    request: async () => { sent += 1; return { statusCode: status, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { message: REFUSED[status] } }) }; },
    sleep: async (ms) => { waits.push(ms); },
    random: () => JITTER_DRAW,
    now: () => 0,
  });
  // The client answers a refusal it gave up on rather than throwing it; either way the read did not succeed.
  const answer = await client.get(LIST_URL).catch((error) => ({ ok: false, error }));
  assert.notEqual(answer.ok, true);
  return { waits, sent };
}

for (const status of [429, 500]) {
  test(`app.list in a bare V8 host resends a refused read as the command line does, and waits as long (fake/list-refused-${status})`, async () => {
    const pinned = golden('apps', `fake/list-refused-${status}`);
    const { api, driver, judge } = host('test-token');
    for (let i = 0; i < pinned.length; i += 1) {
      api.expect({ method: 'GET', path: LIST_URL.slice(ORG.length), reply: { status, body: { error: { message: REFUSED[status] } } } });
    }
    const answer = JSON.parse(await driver.run('app.list', '{}'));
    const waits = JSON.parse(driver.waits());
    driver.dispose();
    assert.equal(answer.ok, false);
    assert.equal(answer.error.code, 'OPERATION_FAILED', JSON.stringify(answer.error));
    api.assertDone();
    assert.deepEqual(comparable(fromRealm(api)), comparable(pinned), 'the same attempts, in the same order, with the same headers');
    const onNode = await nodeWaits(status);
    assert.equal(onNode.sent, pinned.length, 'the command line client gives up after as many attempts as the pin recorded');
    assert.ok(waits.length > 0 && waits.length === pinned.length - 1, `one wait between attempts: ${JSON.stringify(waits)}`);
    assert.deepEqual(waits, onNode.waits, 'the same backoff waits, in order');
    await judge();
  });
}
// The read operations: the same harness, compared with the read scripts' pins (read-scripts-pinned.test.js,
// scripts/tests/golden/read-pins-*.json), which ran with the fake az token below.
const readGolden = (script, id) => require(path.join(GOLDEN, `read-pins-${script}.json`))[id];
const READ_PIN_TOKEN = 'dataverse-test-token';
// The readiness gates the SDK reads, one RetrieveSetting each, in the SDK's order, and what the pins' fake answered each.
const AI_GATES = ['FormFillBarUXEnabled', 'FormPredictEnabled', 'FormPredictSmartPasteEnabled', 'FormFillFileUploadEnabled', 'EnableNLGridSearch',
  'NLChartVisualizationSetting', 'EnableFormInsights', 'm365copilotmodelappenabled'];
const GATE_ANSWER = { status: 200, body: { SettingDetail: { SettingName: 'x', Value: '1', DataType: 1 } } };
// An entity-set lookup the environment refuses: the setting reads are best-effort, so each feature is then reported from its gate.
const NOT_FOUND = { status: 404, body: { error: { code: '0x80060888', message: 'Resource not found for the segment.' } } };

for (const [pin, app, lookups] of [['fake/settings', undefined, Array(7).fill('settingdefinition')], ['fake/settings-unknown-app', 'contoso_app', ['appmodule']]]) {
  test(`ai.preflight in a bare V8 host sends the requests the command line sends (${pin})`, async () => {
    const { api, driver, judge } = host(READ_PIN_TOKEN);
    const scope = app ? `,AppUniqueName='${app}'` : '';
    for (const gate of AI_GATES) api.expect({ method: 'GET', path: `${API}/RetrieveSetting(SettingName='${gate}'${scope})`, reply: GATE_ANSWER });
    for (const table of lookups) api.expect({ method: 'GET', path: `${API}/EntityDefinitions(LogicalName='${table}')?$select=EntitySetName`, reply: NOT_FOUND });
    await driver.init();
    const answer = JSON.parse(await driver.run('ai.preflight', JSON.stringify(app ? { app } : {})));
    driver.dispose();
    assert.equal(answer.ok, true, JSON.stringify(answer.error));
    api.assertDone();
    const printed = JSON.parse(readGolden('ai-preflight', pin).stdout);
    // The safe answer keeps the engine's words of what the command line printed: each feature and whether it is enabled.
    assert.deepEqual(answer.result.features.map(({ feature, enabled }) => ({ feature, enabled })), printed.features.map(({ feature, enabled }) => ({ feature, enabled })));
    assert.equal(answer.result.adminActions, printed.adminActions.length);
    assert.equal(answer.result.appError, app ? true : undefined);
    assert.deepEqual(comparable(fromRealm(api)), comparable(readGolden('ai-preflight', pin).requests));
    // The manifest reads and write are initWorkspace's, before the run; the operation itself touches no workspace.
    await judge(['read manifest.json', 'read manifest.json', 'write manifest.json']);
  });
}
// page.sharedCheck: the scan of every app's navigation is the page backend's (scripts/lib/genpage-sdk.js sharedWith), which is not
// in the engine yet, so no HTTP of it can be set beside the command line's here — and the command line's pins reach no scan (the
// page backend takes its token through its own client, which no fake answers). The proof is at the port: in the bare realm, over an
// in-memory scan, the operation makes the same port calls and answers the same envelope as on Node for the same input, under both
// profiles; and it leaves nothing behind in the realm.
function composeShared(engineApi, outer) {
  const calls = [];
  const environment = { pageSharedWith: (pageId, appId) => { calls.push([pageId, appId]); return outer.scan(pageId, appId).then((text) => JSON.parse(text)); } };
  const engineFor = (profile) => engineApi.createEngine({ environment }, { profile, capabilities: ['environment'], diagnostics: profile === 'local' ? 'full' : 'safe' });
  return {
    run: (profile, inputText) => engineFor(profile).run({ op: 'page.sharedCheck', input: JSON.parse(inputText) }).then((answer) => JSON.stringify(answer)),
    calls: () => JSON.stringify(calls.splice(0)),
  };
}

const SHARED_APPS = [
  { uniqueName: 'contoso_ops', name: 'Operations', appId: '11111111-0000-4000-8000-000000000001', savedOnly: false },
  { uniqueName: 'contoso_hr', name: '', appId: '11111111-0000-4000-8000-000000000002', savedOnly: true },
];
const SHARED_PAGE = '0f8fad5b-d9cb-469f-a165-70867728950e';
const SHARED_FROM = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

test('page.sharedCheck in a bare V8 host makes the port calls and answers what it answers on Node for the same input', async () => {
  const realms = engineRealm({ root: engineDir });
  const scan = (pageId, appId) => Promise.resolve(JSON.stringify({ pageId, appId, apps: SHARED_APPS }));
  const driver = realms.realm.evaluate(`(${composeShared.toString()})`, { filename: 'shared-check-compose.js', owner: 'driver' })(realms.engineApi, realms.bridge.toInner({ scan }));
  const { engine: E } = registeredEngine();
  for (const confirmed of [[], ['contoso_ops'], ['CONTOSO_OPS', 'contoso_hr'], ['']]) {
    const input = { pageId: SHARED_PAGE.toUpperCase(), appId: SHARED_FROM, confirmed };
    for (const profile of ['local', 'hosting']) {
      const nodeCalls = [];
      const onNode = await E.createEngine({ environment: { pageSharedWith: (pageId, appId) => { nodeCalls.push([pageId, appId]); return scan(pageId, appId).then((text) => JSON.parse(text)); } } },
        { profile, capabilities: ['environment'], diagnostics: profile === 'local' ? 'full' : 'safe' }).run({ op: 'page.sharedCheck', input });
      const inRealm = JSON.parse(await driver.run(profile, JSON.stringify(input)));
      assert.deepEqual(inRealm, JSON.parse(JSON.stringify(onNode)), `${profile} ${JSON.stringify(confirmed)}`);
      assert.deepEqual(JSON.parse(driver.calls()), nodeCalls, `${profile} ${JSON.stringify(confirmed)}`);
    }
  }
  await realms.realm.drain();
  assert.deepEqual(realms.realm.leaks(), [], 'the run left something behind in the engine realm');
});
// page.baseCheck: local only (the maker's working tree), so the proof runs the local profile in the bare realm — the engine the
// command line runs, with no Node under it — over an in-memory tree and page read, and sets its calls and answer beside Node's.
function composeBase(engineApi, outer) {
  const calls = [];
  const plain = { isFile: () => true, isSymbolicLink: () => false, nlink: 1 };
  const tree = JSON.parse(outer.tree);
  const files = {
    resolve: (p) => { calls.push(['resolve', p]); return p; },
    join: (...parts) => { calls.push(['join', ...parts]); return parts.join('/'); },
    dirname: (p) => { calls.push(['dirname', p]); return p.slice(0, p.lastIndexOf('/')); },
    basename: (p) => { calls.push(['basename', p]); return p.slice(p.lastIndexOf('/') + 1); },
    lstat: (p) => { calls.push(['lstat', p]); if (!(p in tree)) throw new Error(`ENOENT: ${p}`); return plain; },
    readText: (p) => { calls.push(['readText', p]); return tree[p]; },
  };
  const environment = { pageRead: (pageId) => { calls.push(['pageRead', pageId]); return outer.page(pageId).then((text) => JSON.parse(text)); } };
  const engine = engineApi.createEngine({ files, environment }, { profile: 'local', capabilities: ['files', 'environment'], diagnostics: 'full' });
  return {
    run: (inputText) => engine.run({ op: 'page.baseCheck', input: JSON.parse(inputText) }).then((answer) => JSON.stringify(answer)),
    calls: () => JSON.stringify(calls.splice(0)),
  };
}

test('page.baseCheck in a bare V8 host reads what it reads on Node and answers the same for the same input', async () => {
  const realms = engineRealm({ root: engineDir });
  const { engine: E } = registeredEngine();
  const { pageHash } = require('../state/genpage-base.js');
  const local = 'export default 1;\n';
  const marker = JSON.stringify({ version: 1, pageId: SHARED_PAGE, appId: SHARED_FROM, deployedSha256: pageHash('export default 2;'), localSha256: pageHash(local), source: 'download' });
  for (const [tree, deployed] of [
    [{ '/w/page.tsx': local, '/w/.page.tsx.genpage-base.json': marker }, '\uFEFFexport default 2;\r\n'],
    [{ '/w/page.tsx': local }, local],
    [{}, local],
  ]) {
    const page = () => Promise.resolve(JSON.stringify({ source: deployed }));
    const driver = realms.realm.evaluate(`(${composeBase.toString()})`, { filename: 'base-check-compose.js', owner: 'driver' })(realms.engineApi, realms.bridge.toInner({ tree: JSON.stringify(tree), page }));
    const input = { pageId: SHARED_PAGE, appId: SHARED_FROM, file: '/w/page.tsx' };
    const inRealm = JSON.parse(await driver.run(JSON.stringify(input)));
    const realmCalls = JSON.parse(driver.calls());
    // The same host on Node: the same functions, compiled here.
    const nodeDriver = composeBase(E, { tree: JSON.stringify(tree), page });
    const onNode = JSON.parse(await nodeDriver.run(JSON.stringify(input)));
    assert.deepEqual(inRealm, onNode, JSON.stringify(tree));
    assert.deepEqual(realmCalls, JSON.parse(nodeDriver.calls()), JSON.stringify(tree));
    assert.ok(realmCalls.length > 0);
  }
  await realms.realm.drain();
  assert.deepEqual(realms.realm.leaks(), [], 'the run left something behind in the engine realm');
});
// table.lookupMetadata: the lookup reader is the plugin's (scripts/lib/lookup-metadata.js, over the SDK's table metadata and the
// relationship read), which is not in the engine yet, so its HTTP cannot be set beside the command line's here. The proof is at the
// port, as page.sharedCheck's: in the bare realm, over an in-memory reader, the operation makes the same port calls and answers the
// same envelope as on Node for the same input, under both profiles (a refused input too); and it leaves nothing behind in the realm.
function composeLookups(engineApi, outer) {
  const calls = [];
  const environment = { lookupMetadata: (tables) => { calls.push(tables.slice()); return outer.read(JSON.stringify(tables)).then((text) => JSON.parse(text)); } };
  const engineFor = (profile) => engineApi.createEngine({ environment }, { profile, capabilities: ['environment'], diagnostics: profile === 'local' ? 'full' : 'safe' });
  return {
    run: (profile, inputText) => engineFor(profile).run({ op: 'table.lookupMetadata', input: JSON.parse(inputText) }).then((answer) => JSON.stringify(answer)),
    calls: () => JSON.stringify(calls.splice(0)),
  };
}

test('table.lookupMetadata in a bare V8 host makes the port calls and answers what it answers on Node for the same input', async () => {
  const realms = engineRealm({ root: engineDir });
  const read = (tablesText) => Promise.resolve(JSON.stringify({ ok: true, tables: JSON.parse(tablesText).map((logicalName) => ({
    logicalName, primaryIdAttribute: `${logicalName}id`, primaryNameAttribute: 'name',
    lookups: [{ column: 'ownerid', readProperty: '_ownerid_value', attributeType: 'Owner', targets: ['systemuser', 'team'], paths: [], sharedPaths: [] }],
  })) }));
  const driver = realms.realm.evaluate(`(${composeLookups.toString()})`, { filename: 'lookup-metadata-compose.js', owner: 'driver' })(realms.engineApi, realms.bridge.toInner({ read }));
  const { engine: E } = registeredEngine();
  for (const tables of [['opportunity'], ['opportunity', 'account'], ['Opportunity'], []]) {
    const input = { tables };
    for (const profile of ['local', 'hosting']) {
      const nodeCalls = [];
      const onNode = await E.createEngine({ environment: { lookupMetadata: (names) => { nodeCalls.push(names.slice()); return read(JSON.stringify(names)).then((text) => JSON.parse(text)); } } },
        { profile, capabilities: ['environment'], diagnostics: profile === 'local' ? 'full' : 'safe' }).run({ op: 'table.lookupMetadata', input });
      const inRealm = JSON.parse(await driver.run(profile, JSON.stringify(input)));
      assert.deepEqual(inRealm, JSON.parse(JSON.stringify(onNode)), `${profile} ${JSON.stringify(tables)}`);
      assert.deepEqual(JSON.parse(driver.calls()), nodeCalls, `${profile} ${JSON.stringify(tables)}`);
    }
  }
  await realms.realm.drain();
  assert.deepEqual(realms.realm.leaks(), [], 'the run left something behind in the engine realm');
});
// app.commandStates: its reads are the engine's own (features/commands/command-state-transport.js and command-state-read.js), so the
// proof is at the HTTP: in the bare realm, the engine's HTTP client over a byte transport to the command line's fake environment
// (scripts/tests/helpers/command-state-org.js) is the port, and the GETs that leave it — method, URL, headers, order, count — and the
// answer are set beside the ones scripts/list-command-states.js sends and prints on Node, through the plugin's az client and its
// throwaway SDK, for the same input.
function composeCommands(engineApi, http, outer) {
  const { org, root, token, hostSend, hostUrl } = outer;
  const url = { parse: (text, base) => JSON.parse(hostUrl(String(text), base === undefined ? undefined : String(base))) };
  const client = http.createHttpClient(org, {
    request: (opts) => hostSend(JSON.stringify({ method: opts.method, url: opts.url, headers: opts.headers })).then((text) => JSON.parse(text)),
    getToken: () => token,
    now: () => 0,
    random: () => 0.5,
    sleep: () => Promise.resolve(),
    parseDate: () => NaN,
    dataverseOrigin: (text) => (String(text).replace(/\/+$/, '').toLowerCase() === org ? org : null),
    url,
  });
  const environment = { commandStateGet: (target) => client.get(target), apiUrl: (p) => `${root}${p}` };
  const engineFor = (profile) => engineApi.createEngine({ environment }, { profile, capabilities: ['environment'], diagnostics: profile === 'local' ? 'full' : 'safe', services: { url } });
  return { run: (profile, inputText) => engineFor(profile).run({ op: 'app.commandStates', input: JSON.parse(inputText) }).then((answer) => JSON.stringify(answer)) };
}

test('app.commandStates in a bare V8 host sends the GETs the command line sends and answers what it prints, for the same input', async () => {
  const { listCommandStates } = require('../../scripts/list-command-states.js');
  const { createCommandStateOrg, commandRow, ORIGIN, APP_ID } = require('../../scripts/tests/helpers/command-state-org.js');
  const { nodeUrlFacts } = require('./helpers/node-url-facts.js');
  const NOTE = '44444444-4444-4444-8444-444444444444';
  const TICKET = '66666666-6666-4666-8666-666666666666';
  const makeOrg = () => createCommandStateOrg({
    tables: { contoso_note: { metadataId: NOTE }, contoso_ticket: { metadataId: TICKET } },
    rows: [
      commandRow('55555555-5555-4555-8555-555555555555', 'contoso_note', NOTE, { _appmoduleid_value: APP_ID }),
      commandRow('77777777-7777-4777-8777-777777777777', 'contoso_note', NOTE, { location: 1 }),
      commandRow('88888888-8888-4888-8888-888888888888', 'contoso_ticket', TICKET, { hidden: true }),
    ],
  });
  const sent = (org) => org.requests.map(({ method, url, headers }) => ({ method, url, headers: Object.fromEntries(Object.keys(headers).map((h) => [h.toLowerCase(), String(headers[h])]).sort()) }));
  const realms = engineRealm({ root: engineDir, more: { http: 'transport/http-client.js' } });
  for (const args of [{ app: 'contoso_Support' }, { app: 'contoso_Support', entity: 'contoso_note', location: 'HomeTab' }]) {
    const nodeOrg = makeOrg();
    const printed = await listCommandStates(ORIGIN, args, createAzHttpClient(ORIGIN, { getToken: () => 'test-token', request: nodeOrg.request, sleep: async () => {} }));
    const root = /^(https:\/\/[^/]+\/api\/data\/v9\.\d+)\//.exec(nodeOrg.requests[0].url)[1];
    for (const profile of ['local', 'hosting']) {
      const realmOrg = makeOrg();
      const hostSend = (text) => realmOrg.request(JSON.parse(text)).then((answer) => JSON.stringify(answer));
      const hostUrl = (text, base) => JSON.stringify(nodeUrlFacts(text, base));
      const driver = realms.realm.evaluate(`(${composeCommands.toString()})`, { filename: 'command-states-compose.js', owner: 'driver' })(realms.engineApi, realms.http,
        realms.bridge.toInner({ org: ORIGIN, root, token: 'test-token', hostSend, hostUrl }));
      const answer = JSON.parse(await driver.run(profile, JSON.stringify(args)));
      assert.equal(answer.ok, true, JSON.stringify(answer.error));
      assert.deepEqual(sent(realmOrg), sent(nodeOrg), `${profile} ${JSON.stringify(args)}`);
      assert.deepEqual(realmOrg.unexpected, []);
      if (profile === 'local') assert.deepEqual({ ok: true, ...answer.result }, JSON.parse(JSON.stringify(printed)), JSON.stringify(args));
      else assert.deepEqual([answer.result.count, answer.result.commands, answer.result.tables], [printed.count, printed.commands.length, printed.tables.length]);
    }
  }
  await realms.realm.drain();
  assert.deepEqual(realms.realm.leaks(), [], 'the run left something behind in the engine realm');
});

// connector.describe: the SDK-first read with its pac fallback is the command line's (lib/sdk-first.js and lib/pac-fallback.js, a local
// tool), so the proof is at the port, as table.lookupMetadata's: in the bare realm, over an in-memory reader, the operation asks the
// same normalized questions and answers the same envelope as on Node for the same input, under both profiles (a refused one too).
function composeConnector(engineApi, outer) {
  const calls = [];
  const environment = { connectorAnswer: (request) => { calls.push(JSON.parse(JSON.stringify(request))); return outer.read(JSON.stringify(request)).then((text) => JSON.parse(text)); } };
  const engineFor = (profile) => engineApi.createEngine({ environment }, { profile, capabilities: ['environment'], diagnostics: profile === 'local' ? 'full' : 'safe' });
  return {
    run: (profile, inputText) => engineFor(profile).run({ op: 'connector.describe', input: JSON.parse(inputText) }).then((answer) => JSON.stringify(answer)),
    calls: () => JSON.stringify(calls.splice(0)),
  };
}

test('connector.describe in a bare V8 host asks what it asks on Node and answers the same for the same input', async () => {
  const realms = engineRealm({ root: engineDir });
  const read = (requestText) => {
    const request = JSON.parse(requestText);
    const value = request.form === 'operations' ? { operations: [{ name: 'MyProfile_V2', summary: 'Get my profile (V2)' }] }
      : request.form === 'operation' ? { operation: request.operation, parameters: [{ name: 'id', required: true }], response: {} }
        : { table: request.table, columns: [{ name: 'Title', type: 'string', required: false }] };
    return Promise.resolve(JSON.stringify(request.form === 'table' ? { source: 'pac', value } : { source: 'sdk', value }));
  };
  const driver = realms.realm.evaluate(`(${composeConnector.toString()})`, { filename: 'connector-compose.js', owner: 'driver' })(realms.engineApi, realms.bridge.toInner({ read }));
  const { engine: E } = registeredEngine();
  const connectionId = 'shared-office365users-0f8fad5b';
  for (const input of [
    { form: 'operations', connector: 'shared_office365users', connectionId },
    { form: 'operation', connector: '/providers/Microsoft.PowerApps/apis/shared_office365users', connectionId, operation: 'MyProfile_V2' },
    { form: 'table', connector: 'shared_sharepointonline', connectionId, dataset: 'https://contoso.sharepoint.com/sites/pets', table: 'Pets' },
    { form: 'operation', connector: 'shared_office365users', connectionId },
  ]) {
    for (const profile of ['local', 'hosting']) {
      const nodeCalls = [];
      const onNode = await E.createEngine({ environment: { connectorAnswer: (request) => { nodeCalls.push(JSON.parse(JSON.stringify(request))); return read(JSON.stringify(request)).then((text) => JSON.parse(text)); } } },
        { profile, capabilities: ['environment'], diagnostics: profile === 'local' ? 'full' : 'safe' }).run({ op: 'connector.describe', input });
      const inRealm = JSON.parse(await driver.run(profile, JSON.stringify(input)));
      assert.deepEqual(inRealm, JSON.parse(JSON.stringify(onNode)), `${profile} ${JSON.stringify(input)}`);
      assert.deepEqual(JSON.parse(driver.calls()), nodeCalls, `${profile} ${JSON.stringify(input)}`);
    }
  }
  await realms.realm.drain();
  assert.deepEqual(realms.realm.leaks(), [], 'the run left something behind in the engine realm');
});

// connection.list: the connections (SDK first, pac the fallback — a local tool) and the connection references are the command line's
// readers, so the proof is at the port: in the bare realm, over in-memory readers, the operation reads the same things in the same order
// and answers the same envelope as on Node, under both profiles, for an SDK answer, a pac one with its reason, and no references —
// the host's collation (compareNames) bound to the same code-unit order on both sides.
function composeConnections(engineApi, outer) {
  const calls = [];
  const environment = {
    compareNames: (a, b) => (a < b ? -1 : a > b ? 1 : 0),
    connections: () => { calls.push('connections'); return outer.read('connections').then((text) => JSON.parse(text)); },
    connectionReferences: () => { calls.push('connectionReferences'); return outer.read('connectionReferences').then((text) => JSON.parse(text)); },
  };
  const engineFor = (profile) => engineApi.createEngine({ environment }, { profile, capabilities: ['environment'], diagnostics: profile === 'local' ? 'full' : 'safe' });
  return {
    run: (profile) => engineFor(profile).run({ op: 'connection.list', input: {} }).then((answer) => JSON.stringify(answer)),
    calls: () => JSON.stringify(calls.splice(0)),
  };
}

test('connection.list in a bare V8 host reads what it reads on Node and answers the same', async () => {
  const rows = [
    { connectionId: 'shared-sql-1', connectorId: '/providers/Microsoft.PowerApps/apis/shared_sql', displayName: 'Sql' },
    { connectionId: 'shared-office365users-2', connectorId: '/providers/Microsoft.PowerApps/apis/shared_office365users', displayName: 'Users' },
  ];
  const refs = [
    { connectionreferencelogicalname: 'new_users', connectorid: '/providers/Microsoft.PowerApps/apis/shared_office365users', connectionid: 'shared-office365users-2' },
    { connectionreferencelogicalname: 'new_sql', connectorid: '/providers/Microsoft.PowerApps/apis/shared_sql' },
  ];
  const cases = [
    { connections: { source: 'sdk', value: rows }, connectionReferences: refs },
    { connections: { source: 'pac', value: rows, fallback: { code: 'CONNECTIVITY_CLOUD_UNSUPPORTED', message: 'm' } }, connectionReferences: [] },
    { connections: { source: 'sdk', value: [] }, connectionReferences: null },
  ];
  for (const answers of cases) {
    const read = (what) => Promise.resolve(JSON.stringify(answers[what]));
    const realms = engineRealm({ root: engineDir });
    const driver = realms.realm.evaluate(`(${composeConnections.toString()})`, { filename: 'connections-compose.js', owner: 'driver' })(realms.engineApi, realms.bridge.toInner({ read }));
    const { engine: E } = registeredEngine();
    for (const profile of ['local', 'hosting']) {
      const nodeCalls = [];
      const environment = {
        compareNames: (a, b) => (a < b ? -1 : a > b ? 1 : 0),
        connections: () => { nodeCalls.push('connections'); return read('connections').then((text) => JSON.parse(text)); },
        connectionReferences: () => { nodeCalls.push('connectionReferences'); return read('connectionReferences').then((text) => JSON.parse(text)); },
      };
      const onNode = await E.createEngine({ environment }, { profile, capabilities: ['environment'], diagnostics: profile === 'local' ? 'full' : 'safe' }).run({ op: 'connection.list', input: {} });
      assert.equal(onNode.ok, true, JSON.stringify(onNode.error));
      const inRealm = JSON.parse(await driver.run(profile));
      assert.deepEqual(inRealm, JSON.parse(JSON.stringify(onNode)), `${profile} ${JSON.stringify(answers)}`);
      assert.deepEqual(JSON.parse(driver.calls()), nodeCalls, profile);
      assert.deepEqual(nodeCalls, ['connections', 'connectionReferences'], profile);
    }
    await realms.realm.drain();
    assert.deepEqual(realms.realm.leaks(), [], 'the run left something behind in the engine realm');
  }
});