'use strict'; // @test area=engine-core layer=unit kind=behaviour
// solution.addPage and dataverse.request run in a bare V8 realm with no Node — the engine bundled and evaluated in a strict realm
// that throws on any Node global (helpers/strict-sdk-realms.js engineRealm), under the hosting profile with safe diagnostics — and
// the HTTP requests that leave the host are compared with the ones the command line sends for the same input: as
// page-write-scripts-pinned.test.js recorded them (scripts/tests/golden/page-write-pins-*.json, the `makeRequest` entries: method,
// URL, headers, body, order and count — a retry is one more), and as the same operation run on Node through the command line's own
// engine (host/engine-node-core.js createNodeEngine) sends them, with the waits between the sends.
//
// Why the port is the host's and not built in the realm: neither operation reaches Dataverse through the SDK. Each calls ONE
// environment port, `request({ method, path, body, includeHeaders, timeout })` (and, for solution.addPage, `ensureOk`), whose
// contract is the command line's lib/dataverse-auth.js dataverseRequest — the Web API v9.2 URL, its headers, the Azure CLI token,
// two retries with a 2 s and 4 s wait on 429/500/502/503, a 401 answered by a fresh token, a cut-off POST never sent again, every
// token sent taken out of a failure. That policy is the host transport's (it is Node code the engine has no pure copy of), so the
// realm is handed the command line's port itself — the ports the entry scripts run, over a scripted socket — and what this
// proves is that the engine and the operation, with nothing of Node, make the same port calls in the same order, so the same
// requests and waits leave the host. Only text crosses the bridge.
//
// Leaks: after each run the realm is drained and must have trapped nothing, no request may arrive after the run answered, and no
// wait may be left pending.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { registeredEngine } = require('../../engine/tests/helpers/registered-engine.js');
const { engineRealm, disposeSdkRealm } = require('../../engine/tests/helpers/strict-sdk-realms.js');
const { nodeUrlFacts } = require('../../engine/tests/helpers/node-url-facts.js');
const fs = require('node:fs');
const Module = require('node:module');
const { createNodeEngine } = require('../host/engine-node-core.js');
const nodeSocket = require('../host/node-transport.js');

// The command line's ports are the ones its entry scripts run (add-page-to-solution.js `nodeEnvironment`, and
// host/dataverse-request-run.js `nodeEnvironment` over dataverse-request.js's `sendOn`), over the socket each request composes
// (host/node-transport.js nodeTransport(env)). That composer is swapped for the case's scripted socket BEFORE the entries load (they
// take it when loaded), as helpers/page-pin-org-preload.js swaps it for the pins; the port code itself is the entries', unchanged.
let socketNow = null;
const realNodeTransport = nodeSocket.nodeTransport;
nodeSocket.nodeTransport = () => socketNow;
test.after(() => { nodeSocket.nodeTransport = realNodeTransport; });
const addPageEntry = require('../add-page-to-solution.js');
// dataverse-request.js runs its command line when loaded (its tests load it that way), so its source is compiled here without that
// last call, and with its transport (`sendOn`) exported: that is its text as it is. Its port is host/dataverse-request-run.js nodeEnvironment.
function entryWithoutMain(file) {
  const source = fs.readFileSync(file, 'utf8');
  const body = source.replace(/^#!.*/, '').replace(/\r?\nmain\(\);\s*$/, '\nmodule.exports = { sendOn };\n');
  assert.ok(body.endsWith('module.exports = { sendOn };\n'), `${file} no longer ends with its main() call`);
  const loaded = new Module(file, module);
  loaded.filename = file;
  loaded.paths = Module._nodeModulePaths(path.dirname(file));
  loaded._compile(body, file);
  return loaded.exports;
}
const requestEntry = entryWithoutMain(path.join(__dirname, '..', 'dataverse-request.js'));
const { nodeEnvironment: requestPort } = require('../host/dataverse-request-run.js');

const GOLDEN = path.join(__dirname, 'golden');
const { engineDir } = registeredEngine();
test.after(disposeSdkRealm);

const ENV = 'https://contoso.crm.dynamics.com';
const APP = '11111111-1111-4111-8111-111111111111';
const PAGE = '22222222-2222-4222-8222-222222222222';
const PAGE2 = '33333333-3333-4333-8333-333333333333';
const REF = '44444444-4444-4444-8444-444444444444';
// The fake az token the pins ran with (helpers/page-pin-org-preload.js), and the one a 401 is answered with.
const TOKEN = 'page-pin-token';
const FRESH_TOKEN = 'page-pin-token-fresh';

// The scripted org of the pins (helpers/page-pin-org-preload.js): the first rule a request matches answers it, `error` is no answer
// at all, and a request no rule matches is a 404 with a Dataverse error body. A rule with `times` answers that many requests, then
// stands aside (a retry's later sends reach the next rule). Every request is recorded as the pin recorder writes it.
function scriptedSocket(answers, { noToken = false } = {}) {
  const sent = [];
  const used = new Map();
  const request = async (req) => {
    sent.push({
      method: String(req.method || 'GET').toUpperCase(),
      url: String(req.url),
      headers: Object.fromEntries(Object.entries(req.headers || {}).map(([k, v]) => [k.toLowerCase(), String(v)]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
      body: req.body === undefined || req.body === null ? null : String(req.body),
    });
    const where = new URL(req.url);
    const rule = answers.find((r, i) => (!r.method || r.method === String(req.method).toUpperCase())
      && (!r.pathIncludes || decodeURIComponent(where.pathname + where.search).includes(r.pathIncludes))
      && (r.times === undefined || (used.get(i) || 0) < r.times) && used.set(i, (used.get(i) || 0) + 1));
    if (rule && rule.error !== undefined) return { error: rule.error };
    const status = rule ? rule.status : 404;
    const body = rule ? rule.body : { error: { code: '0x80060888', message: 'Resource not found for the segment.' } };
    return { statusCode: status, headers: { 'content-type': 'application/json', ...((rule && rule.headers) || {}) }, body: body === undefined || body === null ? '' : JSON.stringify(body) };
  };
  const getToken = (_origin, { fresh }) => (noToken ? null : fresh ? FRESH_TOKEN : TOKEN);
  return { sent, transport: { request, getToken } };
}

// The waits the port asks for (dataverseRequest's `setTimeout` before a resend), recorded and let elapse at once, on both sides.
async function recordingWaits(run) {
  const real = global.setTimeout;
  const waits = [];
  global.setTimeout = (fn, ms, ...args) => { waits.push(ms); return real(fn, 0, ...args); };
  try {
    return { answer: await run(), waits };
  } finally {
    global.setTimeout = real;
  }
}

// Evaluated in the engine realm: the environment port is the host's, reached through text — a request's call and answer as JSON, a
// failure as its words — and the engine runs under the hosting profile with safe diagnostics and the host's URL parser.
function compose(engineApi, outer) {
  const { hostRequest, hostEnsureOk, hostUrl } = outer;
  const url = { parse: (text, base) => JSON.parse(hostUrl(String(text), base === undefined ? undefined : String(base))) };
  const environment = {
    request: (call) => hostRequest(JSON.stringify(call)).then((text) => {
      const out = JSON.parse(text);
      if (!out.ok) throw new Error(out.message);
      return out.value;
    }),
    ensureOk: (res, context) => {
      const words = hostEnsureOk(JSON.stringify(res), String(context));
      if (words !== '') throw new Error(words);
      return res;
    },
  };
  const engine = engineApi.createEngine({ environment }, { profile: 'hosting', capabilities: ['environment'], diagnostics: 'safe', services: { url } });
  return { run: (op, inputText) => engine.run({ op, input: JSON.parse(inputText) }).then((answer) => JSON.stringify(answer)) };
}

const realms = engineRealm({ root: engineDir });
const made = realms.realm.evaluate(`(${compose.toString()})`, { filename: 'page-write-ops-compose.js', owner: 'driver' });

// One run in the realm over `port` (the host's): the answer, and nothing left behind.
async function inRealm(op, input, port, socket) {
  const hostRequest = (text) => Promise.resolve().then(() => port.request(JSON.parse(text)))
    .then((value) => JSON.stringify({ ok: true, value }), (error) => JSON.stringify({ ok: false, message: String(error && error.message) }));
  const hostEnsureOk = (resText, context) => {
    try {
      port.ensureOk(JSON.parse(resText), context);
      return '';
    } catch (error) {
      return String(error.message);
    }
  };
  const hostUrl = (text, base) => JSON.stringify(nodeUrlFacts(text, base));
  const driver = made(realms.engineApi, realms.bridge.toInner({ hostRequest, hostEnsureOk, hostUrl }));
  const run = await recordingWaits(async () => JSON.parse(await driver.run(op, JSON.stringify(input))));
  const before = socket.sent.length;
  await realms.realm.drain();
  assert.deepEqual(realms.realm.leaks(), [], `${op}: the engine realm trapped something`);
  assert.equal(socket.sent.length, before, `${op}: a request left after the run answered`);
  return run;
}

async function onNode(op, input, port) {
  const engine = createNodeEngine({ env: {}, capabilities: ['environment'], environment: port });
  return recordingWaits(() => engine.run({ op, input }));
}

// A request as the pin recorder writes it, GUIDs renamed `<guid-N>` in order of first appearance.
function comparable(requests) {
  const names = new Map();
  const rename = (s) => (typeof s === 'string' ? s.replace(/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/g, (g) => {
    if (!names.has(g.toLowerCase())) names.set(g.toLowerCase(), `<guid-${names.size + 1}>`);
    return names.get(g.toLowerCase());
  }) : s);
  return requests.map(({ method, url, headers, body }) => ({ method, url: rename(url), headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, rename(v)])), body: rename(body) }));
}
const pinned = (script, id) => require(path.join(GOLDEN, `page-write-pins-${script}.json`))[id].requests.filter((r) => r.via === 'makeRequest').map(({ via, ...sent }) => sent);

const typeOf = (logicalName, code) => ({ method: 'GET', pathIncludes: `EntityDefinitions(LogicalName='${logicalName}')`, status: 200, body: { ObjectTypeCode: code } });
const refRow = { method: 'GET', pathIncludes: "connectionreferencelogicalname eq 'contoso_ref'", status: 200, body: { value: [{ connectionreferenceid: REF }] } };
const added = { method: 'POST', pathIncludes: 'AddSolutionComponent', status: 200, body: { id: '55555555-5555-4555-8555-555555555555' } };
const PACKAGED = [typeOf('uxagentproject', 10200), typeOf('connectionreference', 10300), refRow, added];
const add = (appId, pageIds, connectionRefs) => ({ solutionUniqueName: 'ContosoCore', ...(appId ? { appId } : {}), pageIds, connectionRefs });
const req = (method, apiPath, body = null, more = {}) => ({ env: ENV, method, path: apiPath, body, includeHeaders: false, ...more });
const whoAmI = { method: 'GET', pathIncludes: 'WhoAmI', status: 200, body: { UserId: PAGE } };

// The pins' cases, as the entry scripts hand them to the operation (scripts/tests/page-write-scripts-pinned.test.js), and three the
// pins do not hold — a throttled read, a read that stays throttled, and a 401 — for the retries and waits on both sides.
const CASES = [
  { pin: 'pin/app-pages-refs', op: 'solution.addPage', input: add(APP, [PAGE, PAGE2.toUpperCase(), PAGE], ['contoso_ref']), answers: PACKAGED },
  { pin: 'pin/pages-only', op: 'solution.addPage', input: add(null, [PAGE], []), answers: PACKAGED },
  { pin: 'pin/app-only', op: 'solution.addPage', input: add(APP, [], []), answers: PACKAGED },
  { pin: 'pin/refs-only-not-found', op: 'solution.addPage', input: add(null, [], ['contoso_missing']), answers: PACKAGED, refused: 'OPERATION_FAILED' },
  { pin: 'pin/ref-id-not-guid', op: 'solution.addPage', input: add(null, [], ['contoso_ref']), answers: [typeOf('connectionreference', 10300), { ...refRow, body: { value: [{ connectionreferenceid: 42 }] } }], refused: 'OPERATION_FAILED' },
  { pin: 'pin/type-unresolved', op: 'solution.addPage', input: add(null, [PAGE], []), answers: [{ ...typeOf('uxagentproject', 0), body: { ObjectTypeCode: 'x' } }], refused: 'OPERATION_FAILED' },
  { pin: 'pin/add-refused-403', op: 'solution.addPage', input: add(APP, [PAGE], []), answers: [typeOf('uxagentproject', 10200), { ...added, status: 403, body: { error: { code: '0x80040220', message: 'Principal user is missing prvWriteSolution privilege.' } } }], refused: 'OPERATION_FAILED' },
  { pin: 'pin/add-no-answer', op: 'solution.addPage', input: add(APP, [], []), answers: [{ method: 'POST', pathIncludes: 'AddSolutionComponent', error: 'socket hang up' }], refused: 'OPERATION_FAILED' },
  { pin: 'pin/nothing-to-add', op: 'solution.addPage', input: add(null, [], []), answers: PACKAGED, refused: 'INVALID_INPUT' },
  { pin: 'pin/no-token', op: 'solution.addPage', input: add(APP, [], []), answers: PACKAGED, noToken: true, refused: 'OPERATION_FAILED' },
  { pin: 'pin/post-inline-headers', op: 'dataverse.request', input: req('POST', 'accounts', { name: 'A' }, { includeHeaders: true, timeout: 5000 }), answers: [{ method: 'POST', pathIncludes: 'accounts', status: 204, body: null, headers: { 'odata-entityid': `${ENV}/api/data/v9.2/accounts(${PAGE})` } }] },
  { pin: 'pin/patch-refused-412', op: 'dataverse.request', input: req('PATCH', `accounts(${PAGE})`, { name: 'B' }), answers: [{ method: 'PATCH', status: 412, body: { error: { code: '0x80060882', message: 'The version of the existing record does not match the RowVersion property provided.' } } }] },
  { pin: 'pin/delete', op: 'dataverse.request', input: req('DELETE', `accounts(${PAGE})`), answers: [{ method: 'DELETE', status: 204, body: null }] },
  { pin: 'pin/path-escapes-root', op: 'dataverse.request', input: req('GET', '..%2Fv9.0%2FWhoAmI'), answers: [], refused: 'INVALID_INPUT' },
  { pin: 'pin/path-escapes-plain', op: 'dataverse.request', input: req('GET', '../../XRMServices/2011/Organization.svc'), answers: [], refused: 'INVALID_INPUT' },
  { pin: 'pin/post-no-answer', op: 'dataverse.request', input: req('POST', 'accounts', { name: 'A' }), answers: [{ method: 'POST', error: 'socket hang up' }], refused: 'OPERATION_FAILED' },
  { pin: 'pin/get-no-answer', op: 'dataverse.request', input: req('GET', 'WhoAmI'), answers: [{ method: 'GET', error: 'socket hang up' }], refused: 'OPERATION_FAILED' },
  { pin: 'pin/no-token', op: 'dataverse.request', input: req('GET', 'WhoAmI'), answers: [], noToken: true, refused: 'OPERATION_FAILED' },
  { pin: 'pin/bad-method', op: 'dataverse.request', input: req('FETCH', 'WhoAmI'), answers: [{ status: 200, body: { UserId: PAGE } }] },
  { pin: 'pin/bad-env-with-path', op: 'dataverse.request', input: { ...req('GET', 'WhoAmI'), env: `${ENV}/api` }, answers: [], refused: 'INVALID_INPUT' },
  { name: 'a throttled read, answered on the second send', op: 'dataverse.request', input: req('GET', 'WhoAmI'), answers: [{ method: 'GET', status: 429, body: { error: { message: 'throttled' } }, times: 1 }, whoAmI], waits: [2000], sends: 2 },
  { name: 'a read that stays unavailable', op: 'dataverse.request', input: req('GET', 'WhoAmI'), answers: [{ method: 'GET', status: 503, body: { error: { message: 'unavailable' } } }], waits: [2000, 4000], sends: 3 },
  { name: 'a 401, answered with a fresh token', op: 'dataverse.request', input: req('GET', 'WhoAmI'), answers: [{ method: 'GET', status: 401, body: null, times: 1 }, whoAmI], waits: [], sends: 2 },
  { name: 'an add throttled once', op: 'solution.addPage', input: add(APP, [], []), answers: [{ ...added, status: 429, body: { error: { message: 'throttled' } }, times: 1 }, added], waits: [2000], sends: 2 },
];

// The case's port: the entry's, over the case's socket (each request composes the socket when it is sent, so socketNow is set first).
const portOf = (c, socket) => {
  const port = c.op === 'solution.addPage' ? addPageEntry.nodeEnvironment(ENV) : requestPort(requestEntry.sendOn(ENV));
  const bound = {};
  for (const [name, fn] of Object.entries(port)) bound[name] = (...args) => { socketNow = socket.transport; return fn(...args); };
  return bound;
};
const scriptOf = (c) => (c.op === 'solution.addPage' ? 'add-page-to-solution' : 'dataverse-request');

for (const c of CASES) {
  test(`${c.op} in a bare V8 host sends what the command line sends (${c.pin || c.name})`, async () => {
    const node = scriptedSocket(c.answers, c);
    const nodeRun = await onNode(c.op, c.input, portOf(c, node));
    const realm = scriptedSocket(c.answers, c);
    const realmRun = await inRealm(c.op, c.input, portOf(c, realm), realm);

    assert.deepEqual(realm.sent, node.sent, 'the requests that leave the host');
    assert.deepEqual(realmRun.waits, nodeRun.waits, 'the waits between them');
    if (c.pin) assert.deepEqual(comparable(realm.sent), pinned(scriptOf(c), c.pin), 'the requests the command line was pinned sending');
    if (c.waits) assert.deepEqual(realmRun.waits, c.waits);
    if (c.sends !== undefined) assert.equal(realm.sent.length, c.sends);

    assert.equal(realmRun.answer.ok, nodeRun.answer.ok, JSON.stringify(realmRun.answer));
    if (c.refused) {
      assert.equal(realmRun.answer.error.code, c.refused);
      assert.equal(nodeRun.answer.error.code, c.refused);
    } else {
      assert.equal(realmRun.answer.ok, true, JSON.stringify(realmRun.answer.error));
    }
    if (c.refused === 'INVALID_INPUT') assert.deepEqual(realm.sent, [], 'a refusal of the operation\'s own comes before any request');
  });
}

test('page write operations in a bare V8 host: the safe envelope answers what a hosting caller may see', async () => {
  const ok = scriptedSocket(PACKAGED);
  const added3 = await inRealm('solution.addPage', add(APP, [PAGE], ['contoso_ref']), portOf({ op: 'solution.addPage' }, ok), ok);
  assert.equal(added3.answer.ok, true, JSON.stringify(added3.answer.error));
  assert.deepEqual(added3.answer.result.added.map((a) => a.type), ['appmodule', 'uxagentproject', 'connectionreference']);
  assert.ok(added3.answer.result.added.every((a) => a.id === true), 'an id is answered as present, not as itself');
  const read = scriptedSocket([whoAmI]);
  const answered = await inRealm('dataverse.request', req('GET', 'WhoAmI', null, { includeHeaders: true }), portOf({ op: 'dataverse.request' }, read), read);
  assert.deepEqual(answered.answer.result, { status: 200, data: true, headers: true });
  // A refusal under safe diagnostics keeps the field it names, never the caller's URL or path.
  const escaped = scriptedSocket([]);
  const refused = await inRealm('dataverse.request', req('GET', '../../XRMServices/2011/Organization.svc'), portOf({ op: 'dataverse.request' }, escaped), escaped);
  assert.deepEqual(refused.answer.error.details.findings.map((f) => f.path), [['path']]);
  assert.doesNotMatch(JSON.stringify(refused.answer), /XRMServices/);
});

test('page write operations in a bare V8 host: no environment port, or one without a method the operation calls, is refused naming the port before any request', async () => {
  const unbound = realms.realm.evaluate(`(function (engineApi, op, inputText, hostRequest) {
    const ports = hostRequest ? { environment: { request: (call) => hostRequest(JSON.stringify(call)).then((text) => JSON.parse(text)) } } : {};
    const engine = engineApi.createEngine(ports, { profile: 'hosting', capabilities: hostRequest ? ['environment'] : [], diagnostics: 'safe', services: { url: { parse: () => null } } });
    return engine.run({ op, input: JSON.parse(inputText) }).then((a) => JSON.stringify(a));
  })`, { filename: 'page-write-ops-unbound.js', owner: 'driver' });
  // [operation, whether the host supplies a port that has `request` but not `ensureOk`]
  for (const [op, half] of [['solution.addPage', false], ['dataverse.request', false], ['solution.addPage', true]]) {
    const sent = [];
    const hostRequest = half ? realms.bridge.toInner((text) => { sent.push(text); return Promise.resolve('{"status":200,"data":null}'); }) : null;
    const input = op === 'solution.addPage' ? add(APP, [], []) : req('GET', 'WhoAmI');
    const answer = JSON.parse(await unbound(realms.engineApi, op, JSON.stringify(input), hostRequest));
    assert.equal(answer.ok, false, `${op}${half ? ' (half a port)' : ''}`);
    assert.equal(answer.error.code, 'CAPABILITY_UNAVAILABLE', JSON.stringify(answer.error));
    assert.equal(answer.error.outcome, 'nothing');
    assert.match(JSON.stringify(answer.error), /environment/, 'the refusal names the port');
    assert.deepEqual(sent, [], 'nothing was sent');
    await realms.realm.drain();
    assert.deepEqual(realms.realm.leaks(), []);
  }
});