'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The two write-script operations this branch adds, solution.provision and app.list, run in a bare V8 realm with no Node — the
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
const { engineRealm, sdkRealm, ORG, memoryStorage, disposeSdkRealm } = require('./helpers/strict-sdk-realms.js');
const { createStrictWebApi } = require('./helpers/strict-web-api.js');
const { nodeUrlFacts } = require('./helpers/node-url-facts.js');

const GOLDEN = path.join(__dirname, '..', '..', 'scripts', 'tests', 'golden');
const { engineDir } = registeredEngine();
test.after(disposeSdkRealm);

// Evaluated in the engine realm: the host's HTTP client — the engine's own (transport/http-client.js), as the command line's
// az client is (scripts/lib/sdk-http-client.js), stamping the same Authorization, Accept, OData and Content-Type headers —
// over the host's byte transport, which only the fake answers; the maker client over it; the environment port made of that;
// and the engine run under the hosting profile with safe diagnostics. Only text crosses the bridge.
function compose(engineApi, compat, http, parseUrl, outer) {
  const { sdk, storage, org, token, hostSend, hostUrl } = outer;
  const url = { parse: (text, base) => JSON.parse(hostUrl(String(text), base === undefined ? undefined : String(base))) };
  const client = http.createHttpClient(org, {
    request: (opts) => hostSend(JSON.stringify({ method: opts.method, url: opts.url, headers: opts.headers, body: opts.body === undefined || opts.body === null ? null : String(opts.body) })).then((text) => JSON.parse(text)),
    getToken: () => token,
    now: () => 0,
    random: () => 0,
    sleep: () => Promise.resolve(),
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
  };
  const engine = engineApi.createEngine({ environment }, { profile: 'hosting', capabilities: ['environment'], diagnostics: 'safe' });
  return {
    run: (op, inputText) => engine.run({ op, input: JSON.parse(inputText) }).then((answer) => JSON.stringify(answer)),
    dispose: () => maker.dispose(),
  };
}

function host(token) {
  const realms = engineRealm({ root: engineDir, more: { http: 'transport/http-client.js' } });
  const { sdk } = sdkRealm();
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
  const made = realms.realm.evaluate(`(${compose.toString()})`, { filename: 'write-ops-compose.js', owner: 'driver' });
  // The engine's own objects are handed over as they are (through the bridge they would come back as the host's, and the engine
  // would refuse a request made of them as not plain data); only the SDK realm's and the host's go through the bridge.
  const driver = made(realms.engineApi, realms.compat, realms.http, realms.parseUrl,
    realms.bridge.toInner({ sdk, storage: memoryStorage([]), org: ORG, token, hostSend, hostUrl }));
  return { api, driver, realm: realms.realm };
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

test('solution.provision in a bare V8 host sends the requests the command line sends for the same input (org/create)', async () => {
  const { api, driver } = host(PIN_TOKEN);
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
});

test('solution.provision in a bare V8 host refuses an invalid name before any request', async () => {
  const { api, driver } = host('test-token');
  const answer = JSON.parse(await driver.run('solution.provision', JSON.stringify({ uniqueName: '1Bad', friendlyName: 'Bad' })));
  driver.dispose();
  api.assertDone();
  assert.equal(answer.error.code, 'INVALID_INPUT');
  assert.deepEqual(answer.error.details.findings.map((f) => f.path), [['uniqueName']], JSON.stringify(answer.error));
  assert.deepEqual(api.sent, []);
});

test('app.list in a bare V8 host sends the requests the command line sends (fake/list)', async () => {
  const { api, driver } = host('test-token');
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
});
