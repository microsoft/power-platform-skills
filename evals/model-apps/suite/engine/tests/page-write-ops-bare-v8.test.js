'use strict'; // @test area=engine-core layer=unit kind=behaviour
// solution.addPage and dataverse.request run in a bare V8 realm with no Node — the engine bundled from the engine folder
// (helpers/registered-engine.js), evaluated in a strict realm that throws on any Node global (helpers/strict-sdk-realms.js
// engineRealm) — over the in-memory environment port (helpers/memory-environment.js) evaluated in the same realm, and the requests
// that leave that port are compared with the ones the command line sent for the same input under Node, as
// scripts/tests/cli/page-write-scripts-pinned.test.js recorded them (golden/page-write-pins-*.json, the socket-level entries): method,
// URL, headers, body, order and count — a retry is one more. Both runs serve the same scripted environment
// (scripts/tests/helpers/page-pin-cases.js), and port-conformance/environment.js holds the in-memory port and the Node port to one
// behaviour, retries and waits included.
//
// The engine runs under the hosting profile with safe diagnostics, as a host runs it, except the one pin whose method the hosting
// profile refuses (FETCH, which the command line still sends): that one runs under the local profile. These runs use a hosting
// profile that sets the dataverse.request cell on itself (helpers/dataverse-request-guards.js probeEngineApi, evaluated in the realm),
// over an engine whose hosting profile has the solution.addPage cell opened (helpers/registered-engine.js hostingOn). The registered
// hosting profile has both off (engine/tests/hosted-scope.test.js), so a later change that opens either finds its hosted path proved;
// the last tests hold that it refuses dataverse.request by name, with nothing sent. Only text crosses the bridge.
// Each run ends with the realm drained and judged: no timer, no pending job, nothing the strict realm trapped.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { registeredEngine } = require('./helpers/registered-engine.js');
const { engineRealm, disposeSdkRealm } = require('./helpers/strict-sdk-realms.js');
const { nodeUrlFacts } = require('./helpers/node-url-facts.js');
const { MEMORY_ENVIRONMENT_SOURCE } = require('./helpers/memory-environment.js');
const { ENV: GUARD_ENV, JWT, guardCases, judgeGuardCase, RUN_GUARD_CASE_SOURCE, PROBE_ENGINE_API_SOURCE } = require('./helpers/dataverse-request-guards.js');
const { parseArgs } = require('../../scripts/tests/helpers/entry-argv.js');
const pinCases = require('../../scripts/tests/helpers/page-pin-cases.js');

const GOLDEN = path.join(__dirname, '..', '..', 'scripts', 'tests', 'golden');
const { engineDir } = registeredEngine({ hostingOn: ['solution.addPage'] });
test.after(disposeSdkRealm);

// A realm with the engine, and the engine API the runs use: the registered profiles, but hosting with dataverse.request on.
function probeRealm() {
  const realms = engineRealm({ root: engineDir, more: { withProfile: 'create-with-profile.js' } });
  const probe = realms.realm.evaluate(`(${PROBE_ENGINE_API_SOURCE})`, { filename: 'dataverse-request-probe.js', owner: 'driver' });
  return { ...realms, probeApi: probe(realms.engineApi, realms.withProfile.createEngineWithProfile, realms.engineApi.PROFILES) };
}

// Evaluated in the engine realm: the in-memory port, the host's URL parser (Node's, outside, as text), an optional token source,
// and the engine over them.
function compose(engineApi, makeEnvironment, outer) {
  const { origin, answersText, token, hostUrl, profile, sourceToken } = outer;
  const environment = makeEnvironment({ origin, answers: JSON.parse(answersText), token });
  const url = { parse: (text, base) => JSON.parse(hostUrl(String(text), base === undefined ? undefined : String(base))) };
  const ports = { environment: { origin: environment.origin, request: environment.request, ensureOk: environment.ensureOk } };
  if (sourceToken) ports.tokens = { read: () => ({ token: sourceToken }), now: () => 0, identity: () => 'maker' };
  const engine = engineApi.createEngine(ports, { profile, capabilities: ['environment'], diagnostics: profile === 'hosting' ? 'safe' : 'full', services: { url } });
  const plain = (answer) => (answer.ok ? answer : { ok: false, error: { code: answer.error.code, message: answer.error.message, ...(answer.error.findings ? { findings: answer.error.findings } : {}), ...(answer.error.cause ? { cause: String(answer.error.cause.message) } : {}) } });
  return {
    run: (op, inputText) => engine.run({ op, input: JSON.parse(inputText) }).then((answer) => JSON.stringify(plain(answer))),
    wire: () => JSON.stringify(environment.wire()),
    waits: () => JSON.stringify(environment.waits()),
  };
}

// The in-memory port composed in a realm, on the host's clock (Node's, read only for a Retry-After date): the realm's own Date throws.
const memoryEnvironmentIn = (realms) => realms.realm.evaluate(`(${MEMORY_ENVIRONMENT_SOURCE})`, { filename: 'memory-environment.js', owner: 'driver' })(realms.bridge.toInner({ now: () => Date.now() }));

/** A fresh realm and engine for one run: `{ run(op, input) -> answer, wire, waits, judge }`. */
function host({ origin = pinCases.ENV, answers = [], token = pinCases.PIN_TOKEN, profile = 'hosting', sourceToken = null } = {}) {
  const realms = probeRealm();
  const makeEnvironment = memoryEnvironmentIn(realms);
  const made = realms.realm.evaluate(`(${compose.toString()})`, { filename: 'page-write-ops-compose.js', owner: 'driver' });
  const hostUrl = (text, base) => JSON.stringify(nodeUrlFacts(text, base));
  const driver = made(realms.probeApi, makeEnvironment, realms.bridge.toInner({ origin, answersText: JSON.stringify(answers), token, hostUrl, profile, sourceToken }));
  return {
    run: async (op, input) => JSON.parse(await driver.run(op, JSON.stringify(input))),
    wire: () => JSON.parse(driver.wire()),
    waits: () => JSON.parse(driver.waits()),
    judge: async () => {
      await realms.realm.drain();
      assert.deepEqual(realms.realm.leaks(), [], 'the run left something behind in the realm');
    },
  };
}

// The command line's argument handling, as the two entry scripts do it, so the operation gets the input the script hands it.
const listOf = (value) => (value || '').split(',').map((s) => s.trim()).filter(Boolean);
function addPageInput(argv) {
  const { positional, flags } = parseArgs(argv);
  const [, solutionUniqueName, appId] = positional;
  return { solutionUniqueName, ...(appId === undefined ? {} : { appId }), pageIds: listOf(flags['page-ids']), connectionRefs: listOf(flags['connection-refs']) };
}
function requestInput(argv) {
  const { positional, flags } = parseArgs(argv);
  const [env, methodRaw, apiPath] = positional;
  const method = methodRaw.toUpperCase();
  return {
    env, method, path: apiPath,
    body: flags.body !== undefined ? JSON.parse(flags.body) : null,
    includeHeaders: flags['include-headers'] === true,
    ...(flags.timeout !== undefined ? { timeout: Number(flags.timeout) } : {}),
    confirm: method === 'DELETE',
  };
}

// The socket-level requests of a pin, as the recorder wrote them (GUIDs renamed `<guid-N>` in order of first appearance); the realm's,
// renamed the same way, with lower-cased header names.
const golden = (script, id) => require(path.join(GOLDEN, `page-write-pins-${script}.json`))[id];
const onWire = (pin) => pin.requests.filter((r) => r.via === 'makeRequest' || r.via === 'client').map(({ method, url, headers, body }) => ({ method, url, headers, body }));
function comparable(requests) {
  const names = new Map();
  const rename = (s) => (typeof s === 'string' ? s.replace(/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/g, (g) => {
    if (!names.has(g.toLowerCase())) names.set(g.toLowerCase(), `<guid-${names.size + 1}>`);
    return names.get(g.toLowerCase());
  }) : s);
  return requests.map(({ method, url, headers, body }) => ({
    method,
    url: rename(url),
    headers: Object.fromEntries(Object.keys(headers).map((h) => [h.toLowerCase(), rename(String(headers[h]))]).sort(([a], [b]) => (a < b ? -1 : 1))),
    body: rename(body),
  }));
}

for (const c of pinCases.addPageCases()) {
  test(`solution.addPage in a bare V8 host sends what add-page-to-solution.js sent: ${c.id}`, async () => {
    const h = host({ origin: c.argv[0], answers: c.answers, token: c.noToken ? null : pinCases.PIN_TOKEN });
    const answer = await h.run('solution.addPage', addPageInput(c.argv));
    const pin = golden('add-page-to-solution', c.id);
    assert.deepEqual(comparable(h.wire()), comparable(onWire(pin)));
    assert.equal(answer.ok, pin.exit === 0, JSON.stringify(answer));
    assert.deepEqual(h.waits(), []);
    await h.judge();
  });
}

const LOCAL_ONLY = new Set(['pin/bad-method']);
for (const c of pinCases.requestCases()) {
  test(`dataverse.request in a bare V8 host sends what dataverse-request.js sent: ${c.id}`, async () => {
    const profile = LOCAL_ONLY.has(c.id) ? 'local' : 'hosting';
    const h = host({ answers: c.answers, token: c.noToken ? null : pinCases.PIN_TOKEN, profile });
    const answer = await h.run('dataverse.request', requestInput(c.argv));
    const pin = golden('dataverse-request', c.id);
    assert.deepEqual(comparable(h.wire()), comparable(onWire(pin)));
    assert.equal(answer.ok, pin.exit === 0, JSON.stringify(answer));
    // What a host is answered is what the command line printed: the status and the data, not just whether each is there. A hosted run
    // asked for headers answers, in their place, the facts the engine read from them (none, of these).
    if (answer.ok) {
      const printed = JSON.parse(pin.stdout);
      if (profile === 'hosting' && printed.headers !== undefined) {
        delete printed.headers;
        printed.responseMetadata = {};
      }
      assert.deepEqual(answer.result, printed);
    }
    assert.deepEqual(h.waits(), []);
    await h.judge();
  });
}

test('a hosted request whose answer is throttled waits as the command line does, and answers the data', async () => {
  const h = host({ answers: [{ method: 'GET', status: 429, body: null, once: true }, { method: 'GET', status: 200, body: { UserId: pinCases.PAGE } }] });
  const answer = await h.run('dataverse.request', { env: pinCases.ENV, method: 'GET', path: 'WhoAmI', body: null, includeHeaders: false });
  assert.deepEqual(answer, { ok: true, op: 'dataverse.request', result: { status: 200, data: { UserId: pinCases.PAGE } }, warnings: [] });
  assert.equal(h.wire().length, 2);
  assert.deepEqual(h.waits(), [2000]);
  await h.judge();
});

test('a hosted POST refused by the service protection limits until a date ahead waits as the command line does, on the host\'s clock', async () => {
  const h = host({ answers: [
    { method: 'POST', status: 429, body: { error: { code: '0x80072322', message: 'Number of requests exceeded the limit.' } }, headers: { 'retry-after': 'Fri, 31 Dec 2100 23:59:59 GMT' }, once: true },
    { method: 'POST', status: 204, body: null },
  ] });
  const answer = await h.run('dataverse.request', { env: pinCases.ENV, method: 'POST', path: 'accounts', body: { name: 'A' }, includeHeaders: false });
  assert.deepEqual(answer, { ok: true, op: 'dataverse.request', result: { status: 204, data: null }, warnings: [] });
  assert.equal(h.wire().length, 2);
  assert.deepEqual(h.waits(), [2000]);
  await h.judge();
});

// The Retry-After rule, run by the in-memory port inside the strict realm, on a clock the host hands in: the realm's own Date throws.
// Evaluated in the realm; answers, per case, what the request ended with, the waits, and the attempts.
function retryAfterTable(makeEnvironment, casesText, clocks) {
  const cases = JSON.parse(casesText);
  const out = [];
  return cases.reduce((chain, c) => chain.then(() => {
    const environment = makeEnvironment({ origin: 'https://contoso.crm.dynamics.com', clock: clocks[c.clock], answers: [
      { method: 'POST', status: 429, body: { error: { code: '0x80072322', message: 'Number of requests exceeded the limit.' } }, headers: { 'retry-after': c.value }, once: true },
      { method: 'POST', status: 204, body: null },
    ] });
    return environment.request({ method: 'POST', path: 'accounts', body: { name: 'A' } }).then((answer) => answer.status, (error) => String(error.message))
      .then((ended) => { out.push({ ended, waits: environment.waits(), sent: environment.wire().length }); });
  }), Promise.resolve()).then(() => JSON.stringify(out));
}

test('the in-memory port in a bare V8 host reads Retry-After by the rule, and the host\'s clock only for a date', async () => {
  const fixed = Date.UTC(2015, 5, 30, 23, 59, 0);
  const reads = [];
  const clocks = {
    fixed: { now: () => { reads.push('fixed'); return fixed; } },
    broken: { now: () => { reads.push('broken'); throw new Error('the clock was read'); } },
  };
  const retried = { ended: 204, waits: [2000], sent: 2 };
  const handedBack = { ended: 429, waits: [], sent: 1 };
  const cases = [
    [{ value: `1${'0'.repeat(309)}`, clock: 'broken' }, retried],
    [{ value: '0', clock: 'broken' }, handedBack],
    [{ value: 'soon', clock: 'broken' }, handedBack],
    [{ value: 'Tue, 30 Jun 2015 23:59:60 GMT', clock: 'fixed' }, retried],
    [{ value: 'Tuesday, 30-Jun-15 23:59:30 GMT', clock: 'fixed' }, retried],
    [{ value: 'Tue Jun 30 23:59:30 2015', clock: 'fixed' }, retried],
    [{ value: 'Tue, 30 Jun 2015 23:58:00 GMT', clock: 'fixed' }, handedBack],
    [{ value: 'Mon, 30 Jun 2015 23:59:30 GMT', clock: 'fixed' }, handedBack],
    [{ value: 'Tue, 30 Jun 2015 23:59:30 GMT', clock: 'broken' }, handedBack],
  ];
  const realms = probeRealm();
  const makeEnvironment = memoryEnvironmentIn(realms);
  const table = realms.realm.evaluate(`(${retryAfterTable})`, { filename: 'retry-after-table.js', owner: 'driver' });
  const out = JSON.parse(await table(makeEnvironment, JSON.stringify(cases.map(([c]) => c)), realms.bridge.toInner(clocks)));
  cases.forEach(([c, expected], i) => assert.deepEqual(out[i], expected, c.value.slice(0, 40)));
  // Only the real dates asked the time, each once: five of them, the last on the clock that fails; the wrong weekday asked none.
  assert.deepEqual(reads, ['fixed', 'fixed', 'fixed', 'fixed', 'broken']);
  await realms.realm.drain();
  assert.deepEqual(realms.realm.leaks(), []);
});

test('a hosted solution.addPage signs with the token source the host gave, and answers no token', async () => {
  const sourceToken = 'hosted-add-page-source-token-0123456789';
  const c = pinCases.addPageCases().find((x) => x.id === 'pin/app-pages-refs');
  const h = host({ origin: c.argv[0], answers: c.answers, sourceToken });
  const answer = await h.run('solution.addPage', addPageInput(c.argv));
  assert.equal(answer.ok, true, JSON.stringify(answer));
  const bearers = [...new Set(h.wire().map((r) => r.headers.Authorization))];
  assert.deepEqual(bearers, [`Bearer ${sourceToken}`]);
  assert.ok(!JSON.stringify(answer).includes(sourceToken));
  await h.judge();
});
test('solution.addPage in a bare V8 host with no environment port is refused naming the port, before any request', async () => {
  const realms = probeRealm();
  const registered = realms.engineApi.createEngine({}, { profile: 'hosting', capabilities: [], diagnostics: 'safe' });
  const probe = realms.probeApi.createEngine({}, { profile: 'hosting', capabilities: [], diagnostics: 'safe' });
  for (const [engine, op, input] of [[registered, 'solution.addPage', { solutionUniqueName: 'ContosoCore', appId: pinCases.APP, pageIds: [], connectionRefs: [] }],
    [probe, 'dataverse.request', { env: pinCases.ENV, method: 'GET', path: 'WhoAmI', confirm: false }]]) {
    const answer = await engine.run({ op, input });
    assert.equal(answer.ok, false, op);
    assert.equal(answer.error.code, 'CAPABILITY_UNAVAILABLE', op);
    assert.match(JSON.stringify(answer.error), /environment/, op);
  }
  await realms.realm.drain();
  assert.deepEqual(realms.realm.leaks(), []);
});

// The registered hosting profile has dataverse.request off ([pro-dev]): a hosted run is refused by name with nothing sent, whatever the
// host supplies, while the probe profile, which opens the cell, sends the one request; without the url service the probe refuses it by name.
test('the registered hosting profile refuses dataverse.request by name in a bare V8 host, unsent; opened, it runs, and refuses it without the url service', async () => {
  const hostUrl = (text, base) => JSON.stringify(nodeUrlFacts(text, base));
  const answers = [{ method: 'GET', status: 200, body: { UserId: pinCases.PAGE } }];
  const input = JSON.stringify({ env: pinCases.ENV, method: 'GET', path: 'WhoAmI', body: null, confirm: false });
  const runs = [];
  for (const api of ['engineApi', 'probeApi']) {
    const realms = probeRealm();
    const makeEnvironment = memoryEnvironmentIn(realms);
    const made = realms.realm.evaluate(`(${compose.toString()})`, { filename: 'page-write-ops-compose.js', owner: 'driver' });
    const driver = made(realms[api], makeEnvironment, realms.bridge.toInner({ origin: pinCases.ENV, answersText: JSON.stringify(answers), token: pinCases.PIN_TOKEN, hostUrl, profile: 'hosting', sourceToken: null }));
    runs.push({ answer: JSON.parse(await driver.run('dataverse.request', input)), wire: JSON.parse(driver.wire()) });
    await realms.realm.drain();
    assert.deepEqual(realms.realm.leaks(), []);
  }
  assert.equal(runs[0].answer.ok, false, JSON.stringify(runs[0].answer));
  assert.equal(runs[0].answer.error.code, 'NOT_ENABLED_IN_PROFILE', JSON.stringify(runs[0].answer));
  assert.deepEqual(runs[0].wire, [], 'the registered profile sends nothing');
  assert.equal(runs[1].answer.ok, true, JSON.stringify(runs[1].answer));
  assert.equal(runs[1].wire.length, 1);
  const realms = probeRealm();
  const makeEnvironment = memoryEnvironmentIn(realms);
  const environment = makeEnvironment({ origin: pinCases.ENV, answers: [], token: pinCases.PIN_TOKEN });
  const noUrl = realms.probeApi.createEngine({ environment: { origin: environment.origin, request: environment.request } }, { profile: 'hosting', capabilities: ['environment'], diagnostics: 'safe' });
  const refused = await noUrl.run({ op: 'dataverse.request', input: JSON.parse(input) });
  assert.equal(refused.error.code, 'SERVICE_UNAVAILABLE', JSON.stringify(refused));
  assert.deepEqual(JSON.parse(JSON.stringify(refused.error.details)), { operation: 'dataverse.request', service: 'url' });
  assert.deepEqual(JSON.parse(JSON.stringify(environment.wire())), []);
  await realms.realm.drain();
  assert.deepEqual(realms.realm.leaks(), []);
});

// Every guard of dataverse.request, held in the realm as on Node (engine/tests/dataverse-request-guards.test.js): the same hostile
// typed inputs refused before any request or token read, no token in what a run hands back, and what dataverse.request and
// dataverse.read answer of the response headers. One realm runs them all.
test('every guard of dataverse.request holds in a bare V8 host', async () => {
  const realms = probeRealm();
  const makeEnvironment = memoryEnvironmentIn(realms);
  const runCase = realms.realm.evaluate(`(${RUN_GUARD_CASE_SOURCE})`, { filename: 'dataverse-request-guards.js', owner: 'driver' });
  const hostUrl = realms.bridge.toInner((text, base) => JSON.stringify(nodeUrlFacts(text, base)));
  for (const c of guardCases()) {
    const out = JSON.parse(await runCase(realms.probeApi, makeEnvironment, hostUrl, JSON.stringify(c), GUARD_ENV, JWT));
    try {
      judgeGuardCase(assert, c, out);
    } catch (error) {
      error.message = `${c.id}: ${error.message}`;
      throw error;
    }
  }
  await realms.realm.drain();
  assert.deepEqual(realms.realm.leaks(), []);
});