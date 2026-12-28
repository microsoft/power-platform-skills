'use strict'; // @test area=engine-core layer=unit kind=behaviour
// WHAT AN SDK SESSION DOES TO EVERY REQUEST AND CALL, ONE CASE PER BEHAVIOUR, PINNED ON EVERY HOME THAT PROVIDES IT.
//
// The engine's callers reach the SDK bundle (scripts/vendor/cds-maker-sdk.core.cjs) through one composition that adds a fixed
// set of behaviours to it: the raw Dataverse client's URLs and headers, the wording of a transport failure, the typed gate refusal,
// the session's lifetime, the per-environment collection-name memo, the label language fill, the transport views. Each case below
// pins one of them, over the real bundle and a recording host client (verb, URL, headers, body of every request), on each HOME in
// HOMES: every object that composes the bundle this way must pass every case, so a behaviour that moves between them is proven the
// same before and after. A case that only one home provides says so in its name.
const { PLUGIN_ROOT } = require('../../scripts/tests/helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createMakerSdkFactory } = require('../../../../../plugins/model-apps/engine/transport/sdk-facade.js');
const { openSdkSession, CONNECTION } = require('../../../../../plugins/model-apps/engine/transport/sdk-session.js');
const { KNOWN_SET_NAMES } = require('../../../../../plugins/model-apps/engine/transport/dataverse-shim.js');
const { wordedClient } = require('../../../../../plugins/model-apps/engine/transport/dataverse-shim.js');
const { requestClientOf } = require('../../../../../plugins/model-apps/engine/transport/dataverse-requests.js');
const { guardedDeletesOf, answersTypedOutcomes, sendsWritesOnce, createPushResultAdapter } = require('../../../../../plugins/model-apps/engine/transport/push-result.js');
const { writeOutcomeOf } = require('../../../../../plugins/model-apps/engine/transport/write-outcome.js');

const VENDOR = path.join(PLUGIN_ROOT, 'scripts', 'vendor');
const SDK_NODE_PATH = path.join(VENDOR, 'cds-maker-sdk.node.cjs');
// Node adapters first: they install what the hosted core needs at load, then the core.
const CORE = fs.existsSync(SDK_NODE_PATH) ? (require(SDK_NODE_PATH), require(path.join(VENDOR, 'cds-maker-sdk.core.cjs'))) : null;
const skip = CORE ? false : 'the SDK bundle is not vendored';

const ORG = 'https://contoso.crm.dynamics.com';
const API = `${ORG}/api/data/v9.0`;
const ID = '00000000-0000-0000-0000-0000000000a1';
const ENV_ID = '00000000-0000-0000-0000-0000000000e1';
const PPAPI = `https://${ENV_ID.replace(/-/g, '').slice(0, -2)}.${ENV_ID.replace(/-/g, '').slice(-2)}.environment.api.powerplatform.com`;
const parseUrl = (text) => new URL(text);
const GATE_REFUSAL = Symbol.for('power-platform-skills.gate-refusal');
const GATE_VIEW = Symbol.for('power-platform-skills.model-apps.gate-view');
const WRITE_ONCE = Symbol.for('power-platform-skills.model-apps.typed-write-once');
const VERBS = ['get', 'post', 'patch', 'delete', 'put', 'postRaw', 'patchRaw'];
const SET_NAME = /\/EntityDefinitions\(LogicalName='(\w+)'\)\?\$select=EntitySetName$/;

// What the fake Dataverse answers: a table's collection name, the organization's environment id (the connectivity family's first
// read), a created row's id, an empty list for any other read and 204 for any other write.
function answerOk({ verb, url }) {
  const set = SET_NAME.exec(url);
  if (set) return { status: 200, headers: {}, body: { EntitySetName: `${set[1]}s` } };
  if (/RetrieveCurrentOrganization/.test(url)) return { status: 200, headers: {}, body: { Detail: { EnvironmentId: ENV_ID } } };
  if (verb === 'post') return { status: 204, headers: { 'odata-entityid': `${ORG}/api/data/v9.2/accounts(${ID})` }, body: undefined };
  if (verb === 'get') return { status: 200, headers: {}, body: { value: [] } };
  return { status: 204, headers: {}, body: undefined };
}

// A host client that records every request it is handed, in the order it is handed it, and answers through `answer` (a value, a
// thrown error or a rejected promise). `without` names verbs it lacks; `extra` is copied onto it as it is.
function hostClient({ answer = answerOk, without = [], extra = {}, sent = [] } = {}) {
  const client = { ...extra };
  for (const verb of VERBS) {
    if (without.includes(verb)) continue;
    client[verb] = (url, ...rest) => {
      const at = verb === 'get' || verb === 'delete' ? 0 : 1;
      const options = rest[at];
      sent.push({ verb, url, headers: options && options.headers ? { ...options.headers } : undefined, body: at === 1 ? rest[0] : undefined, options });
      return Promise.resolve().then(() => answer({ verb, url, options }));
    };
  }
  return { client, sent };
}

// The workspace the session requires, in memory: nothing in these cases reads or writes it.
function memoryStorage() {
  const files = new Map();
  const key = (parts) => [...parts].join('/');
  return {
    readText: async (k) => (files.has(key(k)) ? files.get(key(k)) : null),
    writeTextAtomic: async (k, text) => { files.set(key(k), String(text)); },
    deleteFile: async (k) => { files.delete(key(k)); },
    deleteByPrefix: async (k) => { for (const name of [...files.keys()]) if (name.startsWith(key(k))) files.delete(name); },
  };
}

// A home, as the cases use it: `holder` is the object a caller reads the request client and the capabilities from; `member(family,
// name)` the callable member as a caller gets it; `promotionSource()` what a caller hands another home's `planPromotion` as the source.
const facadeHandle = (sdk) => ({
  holder: sdk,
  dataverse: () => sdk.dataverse,
  settings: () => ({ languageCode: sdk.languageCode, readConcurrency: sdk.readConcurrency }),
  setSetting: (name, value) => { sdk[name] = value; },
  member: (family, name) => sdk[name],
  withTransport: (wrap) => facadeHandle(sdk.withTransport(wrap)),
  promotionSource: () => sdk,
  dispose: typeof sdk.dispose === 'function' ? () => sdk.dispose() : undefined,
});

const opened = [];
test.after(() => {
  for (const handle of opened.splice(0)) {
    try { handle.dispose(); } catch { /* disposed by its case */ }
  }
});
const keep = (handle) => { opened.push(handle); return handle; };
const optionsOf = (options) => ({ instanceUrl: ORG, workspaceStorage: memoryStorage(), ...options });

// The session's own view (engine/transport/sdk-session.js openSdkSession): its members are its bound `members`, called as they are;
// a promotion's source is another view, as a facade's is another facade.
const sessionHandle = (view) => ({
  holder: view,
  dataverse: () => view.dataverse,
  settings: () => view.settings,
  setSetting: (name, value) => { view.settings[name] = value; },
  member: (family, name) => view.members[name],
  withTransport: (wrap) => sessionHandle(view.withTransport(wrap)),
  promotionSource: () => view,
  dispose: typeof view.dispose === 'function' ? () => view.dispose() : undefined,
});

const HOMES = [
  ['facade', (options, core = CORE) => keep(facadeHandle(createMakerSdkFactory(core, { parseUrl })(optionsOf(options))))],
  ['session', (options, core = CORE) => keep(sessionHandle(openSdkSession(core, { parseUrl }, optionsOf(options))))],
];

// One test per home for the case `name`.
function eachHome(name, body) {
  for (const [home, open] of HOMES) test(`${name} (${home})`, { skip }, () => body(open));
}

const sentOf = (sent) => sent.map((s) => `${s.verb} ${s.url}`);
const lostSocket = () => Promise.reject(new Error('socket closed'));

eachHome('the raw client sends each verb to <instance>/api/data/v9.0<path>', async (open) => {
  const { client, sent } = hostClient();
  const dv = open({ instanceUrl: `${ORG}/`, httpClient: client }).dataverse();
  assert.equal(dv.apiUrl('accounts'), `${API}/accounts`);
  await dv.get('/accounts');
  await dv.get('accounts');
  await dv.post('/accounts', { a: 1 });
  await dv.patch('/accounts(1)', { a: 1 });
  await dv.put('/EntityDefinitions(1)', { a: 1 });
  await dv.delete('/accounts(1)');
  await dv.postBatch('--b--', 'b');
  await dv.patchRaw('/webresourceset(1)/content', new Uint8Array([1]));
  assert.deepEqual(sentOf(sent), [
    `get ${API}/accounts`, `get ${API}/accounts`, `post ${API}/accounts`, `patch ${API}/accounts(1)`, `put ${API}/EntityDefinitions(1)`,
    `delete ${API}/accounts(1)`, `postRaw ${API}/$batch`, `patchRaw ${API}/webresourceset(1)/content`,
  ]);
});

eachHome('a request the request call takes is made by it with the caller\'s own body; one it refuses goes once through the raw client; one that reached the transport is never sent again', async (open) => {
  const { client, sent } = hostClient();
  const asked = [];
  const recording = { ...CORE, sendRequest: (target, request) => { asked.push(request); return CORE.sendRequest(target, request); } };
  const h = open({ httpClient: client }, recording);
  // A request the request call takes is made by it: the SDK's call is asked, with the caller's own body.
  const body = { a: 1 };
  await requestClientOf(h.holder).post('/accounts', body);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].method, 'POST');
  assert.equal(asked[0].path, '/accounts');
  assert.equal(asked[0].body, body);
  // One it refuses is asked of it too, then sent once by the raw client.
  await requestClientOf(h.holder).get('/accounts/../solutions');
  assert.equal(asked.length, 2);
  assert.deepEqual(sentOf(sent), [`post ${API}/accounts`, `get ${API}/accounts/../solutions`]);

  const failing = hostClient({ answer: () => { throw new Error('socket closed'); } });
  const port = requestClientOf(open({ httpClient: failing.client }, recording).holder);
  await assert.rejects(port.post('/accounts', { a: 1 }), (error) => error instanceof CORE.ConnectionError);
  assert.equal(asked.length, 3);
  assert.deepEqual(sentOf(failing.sent), [`post ${API}/accounts`]);
});

eachHome('a metadata read carries Consistency: Strong unless the caller set it', async (open) => {
  const { client, sent } = hostClient();
  const dv = open({ httpClient: client }).dataverse();
  await dv.get("/EntityDefinitions(LogicalName='account')?$select=EntitySetName");
  await dv.get('/RelationshipDefinitions', { headers: { consistency: 'Eventual' } });
  await dv.get('/accounts');
  await dv.get('/EntityDefinitionsX');
  await dv.getAbsolute(`${API}/GlobalOptionSetDefinitions?$skiptoken=2`);
  assert.deepEqual(sent.map((s) => s.headers), [{ Consistency: 'Strong' }, { consistency: 'Eventual' }, undefined, undefined, { Consistency: 'Strong' }]);
});

eachHome('every write carries the session\'s solution header, after the caller\'s headers and over its own solution header; a read does not', async (open) => {
  const { client, sent } = hostClient();
  const dv = open({ httpClient: client, solutionUniqueName: 'ContosoCore' }).dataverse();
  const prefer = { headers: { Prefer: 'return=representation' } };
  await dv.get('/accounts', prefer);
  await dv.post('/accounts', { a: 1 }, prefer);
  await dv.patch('/accounts(1)', { a: 1 });
  await dv.put('/EntityDefinitions(1)', { a: 1 });
  await dv.delete('/accounts(1)');
  await dv.patchRaw('/webresourceset(1)/content', new Uint8Array([1]));
  // A caller's own solution header is overruled by the session's.
  await dv.patch('/accounts(2)', { a: 1 }, { headers: { 'MSCRM.SolutionUniqueName': 'Other', 'If-Match': '*' } });
  const solution = { 'MSCRM.SolutionUniqueName': 'ContosoCore' };
  assert.deepEqual(sent.map((s) => s.headers), [{ Prefer: 'return=representation' }, { Prefer: 'return=representation', ...solution }, solution, solution, solution, solution, { 'If-Match': '*', ...solution }]);
  assert.deepEqual(Object.keys(sent[1].headers), ['Prefer', 'MSCRM.SolutionUniqueName']);
  assert.equal(dv.solutionName, 'ContosoCore');
});

eachHome('the solution-less view writes without the solution header', async (open) => {
  const { client, sent } = hostClient();
  const dv = open({ httpClient: client, solutionUniqueName: 'ContosoCore' }).dataverse();
  const bare = dv.withoutSolution();
  await bare.post('/environmentvariablevalues', { value: 'x' });
  await bare.patch('/accounts(1)', { a: 1 }, { headers: { 'If-Match': '*' } });
  assert.deepEqual(sent.map((s) => s.headers), [undefined, { 'If-Match': '*' }]);
  assert.equal(bare.solutionName, undefined);
});

eachHome('a read that lost a SQL deadlock is sent once (the host\'s transport owns the re-send)', async (open) => {
  const deadlock = { status: 500, headers: {}, body: { error: { code: '0x80044150', message: 'Transaction (Process ID 61) was deadlocked. Sql Number: 1205' } } };
  const { client, sent } = hostClient({ answer: (request) => (/\/accounts\(/.test(request.url) ? deadlock : answerOk(request)) });
  const getRecord = open({ httpClient: client }).member('records', 'getRecord');
  await assert.rejects(getRecord('account', ID), (error) => error.code === 'CONNECTION_ERROR' && error.statusCode === 500);
  assert.equal(sent.filter((s) => /\/accounts\(/.test(s.url)).length, 1);
});

eachHome('a next-page link to another origin is refused and nothing is sent', async (open) => {
  const { client, sent } = hostClient();
  const dv = open({ httpClient: client }).dataverse();
  assert.throws(() => dv.getAbsolute('https://fabrikam.example.org/api/data/v9.0/accounts?$skiptoken=2'), (error) => error instanceof CORE.InvalidArgumentError && /cross-origin link/.test(error.message));
  assert.deepEqual(sent, []);
});

eachHome('a transport rejection, of the raw client or of a family member\'s request, is the SDK\'s ConnectionError with status 0, the transport\'s words and the transport\'s error as its hidden cause', async (open) => {
  const lost = new Error("Failed to get Azure CLI token. Run 'az login' first.");
  const { client } = hostClient({ answer: () => Promise.reject(lost) });
  const dv = open({ httpClient: client }).dataverse();
  const error = await dv.get('/organizations').then(() => assert.fail('no rejection'), (e) => e);
  assert.ok(error instanceof CORE.ConnectionError);
  assert.equal(error.statusCode, 0);
  assert.equal(error.message, `Transport failure reaching ${API}/organizations: ${lost.message}`);
  const cause = Object.getOwnPropertyDescriptor(error, 'cause');
  assert.equal(cause.value, lost);
  assert.equal(cause.enumerable, false);

  // The same words for a family member's request, which the SDK's connection sends through the session's worded transport.
  const lostRead = hostClient({ answer: (request) => (/\/accounts\(/.test(request.url) ? Promise.reject(lost) : answerOk(request)) });
  const read = await open({ httpClient: lostRead.client }).member('records', 'getRecord')('account', ID).then(() => assert.fail('no rejection'), (e) => e);
  assert.ok(read instanceof CORE.ConnectionError);
  assert.equal(read.statusCode, 0);
  assert.match(read.message, new RegExp(`^Transport failure reaching ${ORG.replace(/\./g, '\\.')}/api/data/v9\\.\\d/accounts\\(`));
  assert.ok(read.message.endsWith(`: ${lost.message}`), read.message);
  assert.equal(Object.getOwnPropertyDescriptor(read, 'cause').value, lost);
});

eachHome('a write\'s transport failure carries the SDK\'s outcome of that write', async (open) => {
  const { client } = hostClient({ answer: (request) => (request.verb === 'delete' ? lostSocket() : answerOk(request)) });
  const deleteRecord = open({ httpClient: client }).member('records', 'deleteRecord');
  const error = await deleteRecord('account', ID).then(() => assert.fail('no rejection'), (e) => e);
  assert.ok(error instanceof CORE.ConnectionError);
  assert.equal(writeOutcomeOf(error).outcome, 'unknown');
});

eachHome('a gate run\'s marked refusal is the typed GATE_SCOPE_REFUSED with the gate\'s error as its cause, from the host client and from a gate view\'s answer', async (open) => {
  const marker = { sentBefore: 2 };
  const refusals = [];
  const refusal = () => { const made = Object.assign(new Error('the gate scope is closed'), { [GATE_REFUSAL]: marker }); refusals.push(made); return made; };
  const { client } = hostClient({ answer: () => Promise.reject(refusal()) });
  const h = open({ httpClient: client });
  const error = await h.dataverse().get('/accounts').then(() => assert.fail('no rejection'), (e) => e);
  assert.ok(error instanceof CORE.SdkError);
  assert.equal(error.code, 'GATE_SCOPE_REFUSED');
  assert.equal(error[GATE_REFUSAL], marker);
  assert.equal(error.message, 'the gate scope is closed');
  assert.equal(Object.getOwnPropertyDescriptor(error, 'cause').value, refusals[0]);

  // A view whose wrapper answers as a gate run's view does: the refusal reaches the SDK typed, not worded as a lost answer.
  const fine = hostClient();
  const viewed = open({ httpClient: fine.client }).withTransport((transport) => ({
    ...Object.fromEntries(VERBS.filter((verb) => typeof transport[verb] === 'function').map((verb) => [verb, (...args) => transport[verb](...args)])),
    get: () => Object.defineProperty(Promise.reject(refusal()), GATE_VIEW, { value: true }),
  }));
  const typed = await viewed.member('records', 'createRecord')('account', { name: 'a' }).then(() => assert.fail('no rejection'), (e) => e);
  assert.equal(typed.code, 'GATE_SCOPE_REFUSED');
  assert.equal(typed[GATE_REFUSAL], marker);
  assert.equal(Object.getOwnPropertyDescriptor(typed, 'cause').value, refusals[1]);
  assert.deepEqual(fine.sent, []);
});

eachHome('a client missing a required verb is refused with CLIENT_VERB_MISSING, and the request that needs it is not sent', async (open) => {
  const { client, sent } = hostClient({ without: ['patch', 'delete'] });
  const h = open({ httpClient: client });
  for (const [call, verb] of [[() => h.member('records', 'updateRecord')('account', ID, { name: 'b' }), 'PATCH'], [() => h.member('records', 'deleteRecord')('account', ID), 'DELETE']]) {
    const error = await call().then(() => assert.fail('no rejection'), (e) => e);
    assert.ok(error instanceof CORE.SdkError);
    assert.equal(error.code, 'CLIENT_VERB_MISSING');
    assert.equal(error.outcome, 'nothing');
    assert.match(error.message, new RegExp(`the ${verb} was not sent\\.$`));
    assert.equal(writeOutcomeOf(error), null);
  }
  const ported = await requestClientOf(h.holder).patch('/accounts(1)', { a: 1 }).then(() => assert.fail('no rejection'), (e) => e);
  assert.equal(ported.code, 'CLIENT_VERB_MISSING');
  // Only the collection-name read (once, then remembered) left: no write reached the host.
  assert.deepEqual(sentOf(sent), [`get ${API}/EntityDefinitions(LogicalName='account')?$select=EntitySetName`]);
});

eachHome('an optional verb the client lacks fails only the call that needs it, and is seen once the client has it; a service client is handed over with only the verbs it has', async (open) => {
  const { client, sent } = hostClient({ without: ['put', 'postRaw', 'patchRaw'] });
  const dv = open({ httpClient: client }).dataverse();
  assert.equal(dv.supportsPut, false);
  assert.equal(dv.supportsAtomicBatch, false);
  assert.equal(dv.supportsBinaryPatch, false);
  await dv.get('/accounts');
  assert.throws(() => dv.put('/EntityDefinitions(1)', { a: 1 }), (error) => error instanceof CORE.InvalidArgumentError && /does not implement put\(\)/.test(error.message));
  client.put = async (url) => { sent.push({ verb: 'put', url }); return { status: 204, headers: {}, body: undefined }; };
  assert.equal(dv.supportsPut, true);
  await dv.put('/EntityDefinitions(1)', { a: 1 });
  assert.deepEqual(sentOf(sent), [`get ${API}/accounts`, `put ${API}/EntityDefinitions(1)`]);

  // A service client is handed to the SDK with the verbs it has, and no other: the SDK's connectivity decides what a missing one means.
  const handed = [];
  const recording = { ...CORE, createConnectivityApi: (over, clients) => { handed.push(clients); return CORE.createConnectivityApi(over, clients); } };
  open({ httpClient: hostClient().client, powerPlatformApiClient: { get: async () => ({ status: 200, headers: {}, body: {} }) } }, recording);
  assert.equal(typeof handed[0].powerPlatformApiClient.get, 'function');
  for (const verb of ['post', 'patch', 'delete']) assert.equal(handed[0].powerPlatformApiClient[verb], undefined, verb);
});

eachHome('a gated client\'s call entry is opened before the caller\'s options are read; a refused entry reads nothing and answers typed', async (open) => {
  const events = [];
  const options = { get headers() { events.push('options read'); return { Prefer: 'x' }; } };
  const refusingEntry = { open: (verb) => { events.push(`open ${verb}`); return { refuse: () => Promise.reject(Object.assign(new Error('closed scope'), { [GATE_REFUSAL]: { sentBefore: 0 } })) }; } };
  const refused = hostClient();
  const refusedDv = open({ httpClient: refused.client, callEntryOf: () => refusingEntry }).dataverse();
  await assert.rejects(refusedDv.post('/accounts', { a: 1 }, options), (error) => error.code === 'GATE_SCOPE_REFUSED');
  assert.deepEqual(events, ['open post']);
  assert.deepEqual(refused.sent, []);

  events.length = 0;
  const entry = { open: (verb) => { events.push(`open ${verb}`); return { send: (go) => { events.push('send'); return go(); }, close: () => events.push('close') }; } };
  const opened = hostClient();
  // With a solution, the write's headers are read to merge the solution's in: inside the opened call, before it is sent.
  await open({ httpClient: opened.client, callEntryOf: () => entry, solutionUniqueName: 'ContosoCore' }).dataverse().post('/accounts', { a: 1 }, options);
  assert.deepEqual([...new Set(events)], ['open post', 'options read', 'send', 'close']);
  assert.deepEqual(sentOf(opened.sent), [`post ${API}/accounts`]);

  assert.throws(() => open({ httpClient: hostClient().client, callEntryOf: 'entry' }), (error) => error instanceof CORE.InvalidArgumentError);
});

eachHome('after dispose a family member, the raw client and a transport kept by a wrapper are refused and nothing is sent', async (open) => {
  const { client, sent } = hostClient();
  const h = open({ httpClient: client });
  let kept;
  const view = h.withTransport((transport) => { kept = transport; return transport; });
  h.dispose();
  await assert.rejects(h.member('records', 'createRecord')('account', { name: 'a' }), (error) => error.code === 'SESSION_DISPOSED');
  await assert.rejects(h.dataverse().get('/accounts'), (error) => error.code === 'SESSION_DISPOSED');
  await assert.rejects(view.member('records', 'getRecord')('account', ID), (error) => error.code === 'SESSION_DISPOSED');
  // A send the SDK made from a timer after the session ended (a deferred re-send) reaches the transport it was handed: refused there.
  await new Promise((resolve) => setTimeout(resolve, 0));
  await assert.rejects(async () => kept.get(`${API}/accounts`), (error) => error.code === 'SESSION_DISPOSED');
  assert.deepEqual(sent, []);
});

eachHome('the guarded client shows the host client\'s other members as they are, and refuses its methods after dispose', async (open) => {
  const scope = { name: 'the host\'s marker' };
  const { client, sent } = hostClient({ extra: { scope } });
  const h = open({ httpClient: client });
  const guardedClient = h.dataverse().httpClient;
  assert.equal(guardedClient.scope, scope);
  assert.equal(typeof guardedClient.postRaw, 'function');
  h.dispose();
  assert.equal(guardedClient.scope, scope);
  assert.throws(() => guardedClient.get(`${API}/accounts`), (error) => error.code === 'SESSION_DISPOSED');
  assert.deepEqual(sent, []);
});

eachHome('a table\'s collection name is read once for the session and its views; a failed read is asked again', async (open) => {
  let failNext = true;
  const { client, sent } = hostClient({ answer: (request) => (SET_NAME.test(request.url) && request.url.includes("'contact'") && failNext ? (failNext = false, { status: 503, headers: {}, body: {} }) : answerOk(request)) });
  const h = open({ httpClient: client });
  const wrapped = [];
  const view = h.withTransport((transport) => ({ ...Object.fromEntries(VERBS.filter((verb) => typeof transport[verb] === 'function').map((verb) => [verb, (url, ...rest) => { wrapped.push(`${verb} ${url}`); return transport[verb](url, ...rest); }])) }));
  await h.member('records', 'createRecord')('account', { name: 'a' });
  await h.member('records', 'createRecord')('account', { name: 'b' });
  await view.member('records', 'createRecord')('account', { name: 'c' });
  await assert.rejects(h.member('records', 'createRecord')('contact', { lastname: 'a' }));
  await h.member('records', 'createRecord')('contact', { lastname: 'b' });
  const lookups = sentOf(sent).filter((line) => SET_NAME.test(line));
  assert.deepEqual(lookups, [
    `get ${API}/EntityDefinitions(LogicalName='account')?$select=EntitySetName`,
    `get ${API}/EntityDefinitions(LogicalName='contact')?$select=EntitySetName`,
    `get ${API}/EntityDefinitions(LogicalName='contact')?$select=EntitySetName`,
  ]);
  assert.deepEqual(wrapped, [`post ${API}/accounts`]);
});

// The switch-off: with KNOWN_SET_NAMES empty (or its line in `remembered` taken out), every table below is asked first and this fails.
eachHome('a platform table\'s collection name is known, so a read or write of its rows is the only request, through the session and its views; a name not listed is asked', async (open) => {
  const { client, sent } = hostClient();
  const h = open({ httpClient: client });
  const wrapped = [];
  const view = h.withTransport((transport) => ({ ...Object.fromEntries(VERBS.filter((verb) => typeof transport[verb] === 'function').map((verb) => [verb, (url, ...rest) => { wrapped.push(`${verb} ${url}`); return transport[verb](url, ...rest); }])) }));
  for (const [table, set] of Object.entries(KNOWN_SET_NAMES)) {
    const read = `get ${API}/${set}?$select=${table}id&$top=1`;
    sent.length = 0;
    await h.member('records', 'queryRecords')(table, { select: [`${table}id`], top: 1 });
    await view.member('records', 'queryRecords')(table, { select: [`${table}id`], top: 1 });
    assert.deepEqual(sentOf(sent), [read, read], table);
    assert.equal(wrapped.pop(), read, 'the view\'s wrap sees the read itself');
  }
  assert.deepEqual(wrapped, []);
  // A name an object inherits and a custom table's are not in the list: each is asked as it always was.
  for (const table of ['constructor', 'contoso_task']) {
    sent.length = 0;
    await h.member('records', 'queryRecords')(table, { select: ['name'], top: 1 });
    assert.deepEqual(sentOf(sent), [`get ${API}/EntityDefinitions(LogicalName='${table}')?$select=EntitySetName`, `get ${API}/${table}s?$select=name&$top=1`], table);
  }
});

test('every collection name the session knows is the one recorded from an environment or documented for that table', () => {
  const { entitySets } = require('../../scripts/tests/fixtures/dataverse-route-names.json');
  for (const [table, set] of Object.entries(KNOWN_SET_NAMES)) assert.equal(entitySets[set] && entitySets[set].table, table, `${table} -> ${set}`);
});

eachHome('a typed bundle\'s every write (POST, PATCH, DELETE) is marked send-once; a read is not', async (open) => {
  assert.equal(answersTypedOutcomes(CORE), true);
  const { client, sent } = hostClient();
  const h = open({ httpClient: client });
  await h.member('records', 'createRecord')('account', { name: 'a' });
  await h.member('records', 'updateRecord')('account', ID, { name: 'b' });
  await h.member('records', 'deleteRecord')('account', ID);
  assert.deepEqual(sent.map((s) => `${s.verb} ${Object.getOwnPropertyDescriptor(s.options || {}, WRITE_ONCE)?.value === true}`), ['get false', 'post true', 'patch true', 'delete true']);
});

eachHome('a typed bundle\'s session and every view of it say they guard their deletes; an untyped bundle\'s do not', async (open) => {
  const h = open({ httpClient: hostClient().client });
  assert.equal(guardedDeletesOf(h.holder), true);
  assert.equal(guardedDeletesOf(h.withTransport((transport) => transport).holder), true);
  // A bundle that does not answer typed outcomes does not guard its deletes, and no view of it says it does.
  const untyped = { ...CORE, WorkspaceManifestNotRecordedError: undefined };
  assert.equal(answersTypedOutcomes(untyped), false);
  const plain = open({ httpClient: hostClient().client }, untyped);
  assert.equal(guardedDeletesOf(plain.holder), false);
  assert.equal(guardedDeletesOf(plain.withTransport((transport) => transport).holder), false);
});

eachHome('a label that names no language is written in the session\'s language; the caller\'s language is kept; no language, no fill', async (open) => {
  const received = [];
  const recording = { ...CORE, createSchemaApi: () => new Proxy({}, { get: (target, name) => (typeof name === 'string' && /^(create|update|insert)/.test(name) ? (...args) => { received.push([name, args]); return Promise.resolve('recorded'); } : undefined) }) };
  const fr = open({ httpClient: hostClient().client, languageCode: 1036 }, recording);
  assert.equal(fr.settings().languageCode, 1036);
  await fr.member('schema', 'createTable')({ schemaName: 'new_A' });
  await fr.member('schema', 'createColumn')('account', { schemaName: 'new_b', languageCode: 1033 });
  await fr.member('schema', 'createColumns')('account', [{ schemaName: 'new_c' }, { schemaName: 'new_d', languageCode: 1031 }]);
  await fr.member('schema', 'updateColumn')({ columnId: ID }, { displayName: 'B' });
  await fr.member('schema', 'updateTable')('account', { displayName: 'Accounts' });
  await fr.member('schema', 'createRelationship')({ schemaName: 'new_a_b' });
  await fr.member('schema', 'createGlobalOptionSet')({ name: 'new_set' });
  await fr.member('schema', 'createCustomerColumn')('account', { schemaName: 'new_customer' });
  await fr.member('schema', 'createAlternateKey')('account', { schemaName: 'new_key' });
  await fr.member('schema', 'insertStatusValue')('account', { label: 'Open' });
  assert.deepEqual(received, [
    ['createTable', [{ schemaName: 'new_A', languageCode: 1036 }]],
    ['createColumn', ['account', { schemaName: 'new_b', languageCode: 1033 }]],
    ['createColumns', ['account', [{ schemaName: 'new_c', languageCode: 1036 }, { schemaName: 'new_d', languageCode: 1031 }]]],
    ['updateColumn', [{ columnId: ID }, { displayName: 'B' }]],
    ['updateTable', ['account', { displayName: 'Accounts', languageCode: 1036 }]],
    ['createRelationship', [{ schemaName: 'new_a_b', languageCode: 1036 }]],
    ['createGlobalOptionSet', [{ name: 'new_set', languageCode: 1036 }]],
    ['createCustomerColumn', ['account', { schemaName: 'new_customer', languageCode: 1036 }]],
    ['createAlternateKey', ['account', { schemaName: 'new_key', languageCode: 1036 }]],
    ['insertStatusValue', ['account', { label: 'Open', languageCode: 1036 }]],
  ]);

  const { client, sent } = hostClient();
  const none = open({ httpClient: client });
  assert.equal(none.settings().languageCode, undefined);
  await assert.rejects(none.member('schema', 'createColumn')('account', { schemaName: 'new_e', displayName: 'E', type: 'string' }), (error) => error.code === 'INVALID_ARGUMENT' && /languageCode/.test(error.message));
  assert.deepEqual(sent, []);
});

eachHome('the session\'s connection is made with the read concurrency it was given, and the session reports 1 unless given one', async (open) => {
  const made = [];
  const recording = { ...CORE, createDataverseConnection: (options) => { made.push(options); return CORE.createDataverseConnection(options); } };
  const one = open({ httpClient: hostClient().client }, recording);
  assert.equal(one.settings().readConcurrency, 1);
  assert.equal(one.dataverse().readConcurrency, 1);
  // The session's connection is made with the concurrency it was given, and none of its own when it was given none.
  assert.equal('readConcurrency' in made[0], false);
  assert.equal(made[0].deadlockResend, false);
  made.length = 0;
  const four = open({ httpClient: hostClient().client, readConcurrency: 4 }, recording);
  assert.equal(four.settings().readConcurrency, 4);
  assert.equal(four.dataverse().readConcurrency, 4);
  assert.equal(made[0].readConcurrency, 4);
  assert.equal(made[0].deadlockResend, false);
});

eachHome('the one synchronous member throws in the caller\'s turn; every other calls the SDK in the caller\'s turn and refuses as a rejected promise', async (open) => {
  const h = open({ httpClient: hostClient().client });
  assert.throws(() => h.member('appSettings', 'setHeaderAndNavigationRefresh')(), (error) => /enabled must be a boolean/.test(error.message));
  for (const [family, name] of [['schema', 'createTable'], ['records', 'createRecord'], ['solutions', 'createSolution'], ['session', 'getArtifact']]) {
    let answer;
    assert.doesNotThrow(() => { answer = h.member(family, name)(); }, `${name} threw in the caller's turn`);
    assert.ok(answer instanceof Promise, `${name} answered a promise`);
    await assert.rejects(answer);
  }
  // A family member that refuses its arguments before it returns a promise (a bundle's member may check them first) still answers
  // a rejection, never a throw in the caller's turn.
  const refusal = new CORE.InvalidArgumentError('refused in the caller\'s turn');
  const throwing = { ...CORE, createRecordsApi: () => ({ createRecord: () => { throw refusal; } }) };
  let answer;
  assert.doesNotThrow(() => { answer = open({ httpClient: hostClient().client }, throwing).member('records', 'createRecord')('account', {}); });
  await assert.rejects(answer, (error) => error === refusal);
  // The SDK's member is called in the caller's turn, as the retired facade called it: nothing is awaited before it.
  const called = [];
  const watching = { ...CORE, createRecordsApi: () => ({ createRecord: async (...args) => { called.push(args); return 'created'; } }) };
  const args = ['account', { name: 'a' }];
  const pending = open({ httpClient: hostClient().client }, watching).member('records', 'createRecord')(...args);
  assert.equal(called.length, 1);
  assert.equal(called[0][1], args[1]);
  assert.equal(await pending, 'created');
});

eachHome('a view, its authoring session included, sends through its wrapper and the session does not; a view has no dispose and ends with the session', async (open) => {
  const { client, sent } = hostClient();
  const h = open({ httpClient: client });
  assert.throws(() => h.withTransport('wrap'), (error) => error instanceof CORE.InvalidArgumentError);
  assert.throws(() => h.withTransport(() => ({})), (error) => error instanceof CORE.InvalidArgumentError);
  const through = [];
  const view = h.withTransport((transport) => ({ ...Object.fromEntries(VERBS.filter((verb) => typeof transport[verb] === 'function').map((verb) => [verb, (url, ...rest) => { through.push(url); return transport[verb](url, ...rest); }])) }));
  assert.equal(view.dispose, undefined);
  await view.dataverse().get('/viewed');
  await h.dataverse().get('/rooted');
  await requestClientOf(view.holder).get('/viewedPort');
  await requestClientOf(h.holder).get('/rootedPort');
  assert.deepEqual(through, [`${API}/viewed`, `${API}/viewedPort`]);
  assert.deepEqual(sentOf(sent), [`get ${API}/viewed`, `get ${API}/rooted`, `get ${API}/viewedPort`, `get ${API}/rootedPort`]);
  // The view's authoring session sends through the wrapper too: a push made through the view goes through it, one made through
  // the session it came from does not.
  through.length = 0;
  const viewForm = await view.member('session', 'createArtifact')('form', NEW_FORM);
  await view.member('session', 'pushArtifact')('form', viewForm.id).catch(() => undefined);
  const pushedThrough = through.length;
  assert.ok(pushedThrough > 0, 'the view\'s push went through its wrapper');
  const rootForm = await h.member('session', 'createArtifact')('form', { ...NEW_FORM, name: 'Account main 2' });
  await h.member('session', 'pushArtifact')('form', rootForm.id).catch(() => undefined);
  assert.equal(through.length, pushedThrough);
  // A wrapper may send through a client of its own rather than the transport it is handed: the lifetime still ends its sends.
  const own = hostClient();
  const unwrapping = h.withTransport(() => own.client);
  h.dispose();
  await assert.rejects(view.dataverse().get('/late'), (error) => error.code === 'SESSION_DISPOSED');
  await assert.rejects(unwrapping.dataverse().get('/late'), (error) => error.code === 'SESSION_DISPOSED');
  assert.deepEqual(own.sent, []);
  assert.throws(() => h.withTransport((transport) => transport), (error) => error.code === 'SESSION_DISPOSED');
});

eachHome('each service client (Power Platform API, Power Apps, connector runtime) serves its own audience, wrapped on its own in a view', async (open) => {
  const dataverse = hostClient();
  const platformSent = [];
  const platform = { get: async (url) => { platformSent.push(url); return { status: 200, headers: {}, body: { value: [] } }; } };
  const appsSent = [];
  const apps = { get: async (url) => { appsSent.push(url); return { status: 200, headers: {}, body: { value: [] } }; } };
  const runtimeSent = [];
  const runtime = { get: async (url) => { runtimeSent.push(url); return { status: 200, headers: {}, body: { value: [] } }; } };
  const handed = [];
  const recording = { ...CORE, createConnectivityApi: (over, clients) => { handed.push(clients); return CORE.createConnectivityApi(over, clients); } };
  const h = open({ httpClient: dataverse.client, powerPlatformApiClient: platform, powerAppsServiceClient: apps, connectorRuntimeClient: runtime }, recording);
  await h.member('connectivity', 'listConnections')();
  assert.equal(platformSent.length, 1);
  assert.ok(platformSent[0].startsWith(`${PPAPI}/connectivity/connections`), platformSent[0]);
  assert.deepEqual(appsSent, []);
  // Each audience's client is handed to the SDK as that audience's: a connector-runtime request reaches the runtime client only.
  await handed[0].connectorRuntimeClient.get('https://runtime.example.org/apim/x');
  await handed[0].powerAppsServiceClient.get('https://apps.example.org/x');
  assert.deepEqual(runtimeSent, ['https://runtime.example.org/apim/x']);
  assert.deepEqual(appsSent, ['https://apps.example.org/x']);
  appsSent.length = 0;
  runtimeSent.length = 0;

  // Every transport of the view is wrapped, each on its own: the platform request goes through a wrapper and still reaches the
  // platform client, never the Dataverse one or the Power Apps one.
  const through = [];
  const view = h.withTransport((transport) => Object.fromEntries(VERBS.filter((verb) => typeof transport[verb] === 'function')
    .map((verb) => [verb, (url, ...rest) => { through.push(url); return transport[verb](url, ...rest); }])));
  await view.member('connectivity', 'listConnections')();
  assert.equal(platformSent.length, 2);
  assert.deepEqual(through.filter((url) => url.startsWith(PPAPI)), [platformSent[1]]);
  assert.deepEqual(appsSent, []);
  assert.ok(dataverse.sent.every((s) => s.url.startsWith(ORG)));
});

eachHome('planPromotion hands the SDK the source\'s own connection, not the target\'s; anything else is refused and nothing is sent', async (open) => {
  const source = hostClient();
  const target = hostClient();
  const given = [];
  const recording = {
    ...CORE,
    createPromotionApi: (over, options) => {
      const api = CORE.createPromotionApi(over, options);
      return { planPromotion: (from, input) => { given.push(from); return api.planPromotion(from, input); } };
    },
  };
  const from = open({ httpClient: source.client }, recording);
  const to = open({ httpClient: target.client }, recording);
  await assert.rejects(to.member('promotion', 'planPromotion')(from.promotionSource(), {}), (error) => error.code === 'PROMOTION_CODEC_REQUIRED');
  // The SDK is handed the source's own connection, not the target's.
  assert.equal(given[0], from.holder[CONNECTION]);
  assert.notEqual(given[0], to.holder[CONNECTION]);
  await assert.rejects(to.member('promotion', 'planPromotion')({}, {}), (error) => error.code === 'INVALID_ARGUMENT' && /not a connection created by this SDK/.test(error.message));
  assert.deepEqual(source.sent, []);
  assert.deepEqual(target.sent, []);
});

eachHome('the request client sends a $batch change set and a binary body through the raw client\'s calls, as given, and every other request through the SDK\'s request call', async (open) => {
  const { client, sent } = hostClient();
  const asked = [];
  const recording = { ...CORE, sendRequest: (target, request) => { asked.push(request); return CORE.sendRequest(target, request); } };
  const port = requestClientOf(open({ httpClient: client, solutionUniqueName: 'ContosoCore' }, recording).holder);
  const batch = '--b\r\n\r\n--b--';
  await port.postBatch(batch, 'b', { headers: { Prefer: 'odata.continue-on-error' } });
  const bytes = new Uint8Array([9, 8]);
  await port.patchRaw('/webresourceset(1)/content', bytes);
  assert.deepEqual(sent.map((s) => [s.verb, s.url, s.headers]), [
    ['postRaw', `${API}/$batch`, { Prefer: 'odata.continue-on-error', 'Content-Type': 'multipart/mixed;boundary=b' }],
    ['patchRaw', `${API}/webresourceset(1)/content`, { 'MSCRM.SolutionUniqueName': 'ContosoCore' }],
  ]);
  assert.equal(sent[0].body, batch);
  assert.equal(sent[1].body, bytes);
  // Those two are the raw client's; every other request of the request client is the SDK's request call.
  assert.deepEqual(asked, []);
  await port.get('/accounts');
  assert.deepEqual(asked.map((request) => `${request.method} ${request.path}`), ['GET /accounts']);
});

// The typed refusal of a missing required verb, as each caller meets it.
const verbRefused = (verb) => (error) => {
  assert.ok(error instanceof CORE.SdkError, String(error && error.stack));
  assert.equal(error.code, 'CLIENT_VERB_MISSING');
  assert.equal(error.outcome, 'nothing');
  assert.match(error.message, new RegExp(`the ${verb} was not sent\\.$`));
  return true;
};
const NEW_FORM = { name: 'Account main', entityLogicalName: 'account', formType: 'main', status: 'draft' };
// A push the SDK answered `unknown`, as the push adapter hands it on: PUSH_OUTCOME_UNKNOWN, final, never sent again, with the error the
// SDK received as its cause and the SDK's facts of the push. The adapter does not read the cause to say more: a CLIENT_VERB_MISSING
// says that the ENGINE sent nothing for that one request, but a transport view above the engine may have sent on its own, and nothing
// the SDK answers ties the refusal to the push's own dispatch (an app push makes two).
const pushOutcomeUnknown = (error, cause) => {
  assert.equal(error && error.code, 'PUSH_OUTCOME_UNKNOWN', String(error && error.stack));
  assert.equal(Object.getOwnPropertyDescriptor(error, 'cause').value, cause);
  assert.equal(error.transient, false);
  assert.equal(error.outcome, undefined);
  assert.equal(error.pushFacts.outcome, 'unknown');
  assert.equal(error.pushFacts.resend, 'never');
  return true;
};
// The SDK's own answer to each push, as it answered it, before the push adapter reads it.
function answersRecorded(answers) {
  return {
    ...CORE,
    createAuthoringSession: (connection, options) => {
      const session = CORE.createAuthoringSession(connection, options);
      return { ...session, pushArtifact: async (...args) => { const answer = await session.pushArtifact(...args); answers.push(answer); return answer; } };
    },
  };
}

eachHome('a form push whose client has no post is a push whose outcome is not known, the engine\'s refusal its cause and its push facts kept; nothing is sent', async (open) => {
  const answers = [];
  const { client, sent } = hostClient({ without: ['post'] });
  const h = open({ httpClient: client }, answersRecorded(answers));
  const form = await h.member('session', 'createArtifact')('form', NEW_FORM);
  const error = await h.member('session', 'pushArtifact')('form', form.id).then(() => assert.fail('no rejection'), (e) => e);
  assert.equal(answers.length, 1);
  assert.equal(answers[0].outcome, 'unknown');
  // The cause is the request-level refusal itself, typed: the engine sent nothing for that request.
  assert.ok(pushOutcomeUnknown(error, answers[0].error));
  assert.ok(verbRefused('POST')(answers[0].error));
  assert.equal(error.pushFacts.type, 'form');
  assert.equal(error.pushFacts.id, form.id);
  assert.deepEqual(error.pushFacts.knownEffects, []);
  assert.deepEqual(sent, []);
});
eachHome('a batch push whose client has no post answers its row as a push whose outcome is not known, the engine\'s refusal its cause; no write is sent', async (open) => {
  const { client, sent } = hostClient({ without: ['post'] });
  const h = open({ httpClient: client });
  const form = await h.member('session', 'createArtifact')('form', NEW_FORM);
  const rows = await h.member('session', 'pushAll')();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, form.id);
  assert.equal(rows[0].saved, false);
  assert.equal(rows[0].error.code, 'PUSH_OUTCOME_UNKNOWN', String(rows[0].error.stack));
  const cause = Object.getOwnPropertyDescriptor(rows[0].error, 'cause').value;
  assert.ok(verbRefused('POST')(cause));
  assert.ok(pushOutcomeUnknown(rows[0].error, cause));
  // The batch reads the table's metadata before it pushes, as it did before the session existed; only the POST is not sent.
  assert.ok(sent.length > 0);
  assert.deepEqual(sent.filter((request) => request.verb !== 'get'), []);
});
// The counterexample: a push the SDK answers `failed`, not `unknown`, keeps the engine's refusal. A view push reads before it writes,
// so with no `get` nothing leaves, and the caller is told so.
eachHome('a view push whose client has no get sends nothing and is the engine\'s refusal, outcome nothing', async (open) => {
  const answers = [];
  const { client, sent } = hostClient({ without: ['get'] });
  const h = open({ httpClient: client }, answersRecorded(answers));
  const view = await h.member('session', 'createArtifact')('view', { name: 'Probe view', entityLogicalName: 'account', columns: [{ name: 'name' }] });
  const error = await h.member('session', 'pushArtifact')('view', view.id).then(() => assert.fail('no rejection'), (e) => e);
  assert.equal(answers.length, 1);
  assert.equal(answers[0].outcome, 'failed');
  assert.ok(verbRefused('GET')(error));
  assert.deepEqual(sent, []);
});

// The trace of one PATCH, in order: every read of the client's `patch` and every request it sends (with whether it was called on the
// client itself), the call entry's open, send, close and refusal, and every read of the caller's options' headers. Each expected trace
// below is the one the facade made before the session existed — its raw members called `httpClient.patch(url, body, options)`, its
// gated members `door.send(() => httpClient[verb](...args))`, its worded transport checked `typeof httpClient[verb]` and then called
// it — so a missing required verb changes WHAT the failure is, never WHEN anything runs.
function tracedPatchClient(kind, events) {
  let client;
  const sendPatch = function (url) {
    events.push(`sent patch ${url.slice(ORG.length)}${this === client ? '' : ' to another receiver'}`);
    return Promise.resolve({ status: 204, headers: {}, body: undefined });
  };
  const base = hostClient({ without: ['patch'] }).client;
  if (kind === 'absent') client = base;
  if (kind === 'accessor 42') client = Object.defineProperty(base, 'patch', { get() { events.push('read patch'); return 42; } });
  if (kind === 'Proxy, first read only') {
    let reads = 0;
    client = new Proxy(base, { get(target, key, receiver) {
      if (key !== 'patch') return Reflect.get(target, key, receiver);
      reads += 1;
      events.push(`read patch #${reads}`);
      return reads === 1 ? sendPatch : undefined;
    } });
  }
  if (kind === 'Proxy over patch: 42') {
    client = new Proxy({ ...base, patch: 42 }, { get(target, key, receiver) {
      if (key !== 'patch') return Reflect.get(target, key, receiver);
      events.push('read patch');
      return sendPatch;
    } });
  }
  return client;
}
const TRACED_GATES = {
  none: () => undefined,
  open: (events) => ({ open: (verb) => { events.push(`open ${verb}`); return { send: (go) => { events.push('door send'); return go(); }, close: () => events.push('close') }; } }),
  // A gate run's refusal that names two earlier writes of its scope.
  closed: (events) => ({ open: (verb) => {
    events.push(`open ${verb}`);
    return { refuse: () => { events.push('refuse'); return Promise.reject(Object.assign(new Error('the gate scope is closed'), { [GATE_REFUSAL]: { sentBefore: 2 } })); } };
  } }),
};
const TRACED_PATHS = {
  raw: (h, options) => h.dataverse().patch('/accounts(1)', { a: 1 }, options),
  'request call': (h, options) => requestClientOf(h.holder).patch('/accounts(1)', { a: 1 }, options),
  'handed back': (h, options) => requestClientOf(h.holder).patch('/accounts/../other', { a: 1 }, options),
};
async function patchTrace(open, kind, gate, path, headers = 'read') {
  const events = [];
  const entry = TRACED_GATES[gate](events);
  const h = open({ httpClient: tracedPatchClient(kind, events), solutionUniqueName: 'ContosoCore', ...(entry ? { callEntryOf: () => entry } : {}) });
  events.length = 0;
  const options = headers === 'read'
    ? { get headers() { events.push('options read'); return {}; } }
    : { get headers() { events.push('headers throw'); throw new Error('headers unreadable'); } };
  let answer;
  try {
    answer = TRACED_PATHS[path](h, options);
    events.push('returned');
  } catch (thrown) {
    return { events, thrown };
  }
  return answer.then((value) => ({ events, value }), (error) => ({ events, error }));
}
const OPENED = ['open patch', 'options read', 'options read', 'door send'];
const READ = ['options read', 'options read'];
const RAW_URL = 'sent patch /api/data/v9.0/accounts(1)';
const OTHER_URL = 'sent patch /api/data/v9.0/accounts/../other';
const HEADERS_LOST = (r) => {
  assert.ok(r.error instanceof CORE.ConnectionError, String(r.error));
  assert.equal(r.error.message, `Transport failure reaching ${API}/accounts(1): headers unreadable`);
  return true;
};
const PATCH_OUTCOMES = {
  refused: (r) => verbRefused('PATCH')(r.error),
  sent: (r) => { assert.equal(r.error, undefined, String(r.error && r.error.stack)); assert.equal(r.thrown, undefined); return true; },
  'gate refused': (r) => {
    assert.equal(r.error && r.error.code, 'GATE_SCOPE_REFUSED', String(r.error && r.error.stack));
    assert.deepEqual(r.error[GATE_REFUSAL], { sentBefore: 2 });
    return true;
  },
  'headers lost': HEADERS_LOST,
  'headers thrown': (r) => { assert.equal(r.thrown && r.thrown.message, 'headers unreadable'); return true; },
};
const PATCH_TRACES = [
  ['absent', 'none', 'raw', 'read', [...READ, 'returned'], 'refused'],
  ['absent', 'open', 'raw', 'read', [...OPENED, 'close', 'returned'], 'refused'],
  ['absent', 'closed', 'raw', 'read', ['open patch', 'refuse', 'returned'], 'gate refused'],
  ['absent', 'none', 'request call', 'read', [...READ, 'returned'], 'refused'],
  ['absent', 'open', 'request call', 'read', [...READ, 'returned'], 'refused'],
  ['absent', 'none', 'handed back', 'read', [...READ, ...READ, 'returned'], 'refused'],
  ['absent', 'open', 'handed back', 'read', [...READ, ...OPENED, 'close', 'returned'], 'refused'],
  ['absent', 'closed', 'handed back', 'read', [...READ, 'open patch', 'refuse', 'returned'], 'gate refused'],
  ['absent', 'open', 'raw', 'throw', ['open patch', 'headers throw', 'close', 'returned'], 'headers lost'],
  ['absent', 'open', 'request call', 'throw', ['headers throw'], 'headers thrown'],
  ['absent', 'open', 'handed back', 'throw', ['headers throw'], 'headers thrown'],
  ['accessor 42', 'none', 'raw', 'read', ['read patch', ...READ, 'returned'], 'refused'],
  ['accessor 42', 'open', 'raw', 'read', [...OPENED, 'read patch', 'close', 'returned'], 'refused'],
  ['accessor 42', 'closed', 'raw', 'read', ['open patch', 'refuse', 'returned'], 'gate refused'],
  ['accessor 42', 'open', 'request call', 'read', [...READ, 'read patch', 'returned'], 'refused'],
  ['accessor 42', 'open', 'handed back', 'read', [...READ, ...OPENED, 'read patch', 'close', 'returned'], 'refused'],
  ['Proxy, first read only', 'open', 'raw', 'read', [...OPENED, 'read patch #1', RAW_URL, 'close', 'returned'], 'sent'],
  ['Proxy, first read only', 'open', 'handed back', 'read', [...READ, ...OPENED, 'read patch #1', OTHER_URL, 'close', 'returned'], 'sent'],
  ['Proxy, first read only', 'closed', 'raw', 'read', ['open patch', 'refuse', 'returned'], 'gate refused'],
  // The worded transport reads the verb to check it, then again to call it: the second read is the one that is not a function.
  ['Proxy, first read only', 'open', 'request call', 'read', [...READ, 'read patch #1', 'read patch #2', 'returned'], 'refused'],
  ['Proxy over patch: 42', 'open', 'raw', 'read', [...OPENED, 'read patch', RAW_URL, 'close', 'returned'], 'sent'],
  ['Proxy over patch: 42', 'closed', 'raw', 'read', ['open patch', 'refuse', 'returned'], 'gate refused'],
  ['Proxy over patch: 42', 'open', 'request call', 'read', [...READ, 'read patch', 'read patch', 'open patch', 'door send', 'read patch', RAW_URL, 'close', 'returned'], 'sent'],
  ['Proxy over patch: 42', 'closed', 'request call', 'read', [...READ, 'read patch', 'read patch', 'open patch', 'refuse', 'returned'], 'gate refused'],
  ['Proxy over patch: 42', 'open', 'handed back', 'read', [...READ, ...OPENED, 'read patch', OTHER_URL, 'close', 'returned'], 'sent'],
];

eachHome('a client\'s own post that sends and then rejects with an SdkError coded CLIENT_VERB_MISSING is a sent write whose outcome is not known', async (open) => {
  // The code is public: any client can answer it. Only the refusal the engine makes itself, which sends nothing, is handed on as it.
  const spoof = new CORE.SdkError('CLIENT_VERB_MISSING', 'the client says it has no post');
  const { client, sent } = hostClient({ answer: (request) => { if (request.verb === 'post') throw spoof; return answerOk(request); } });
  const h = open({ httpClient: client });
  const form = await h.member('session', 'createArtifact')('form', NEW_FORM);
  const error = await h.member('session', 'pushArtifact')('form', form.id).then(() => assert.fail('no rejection'), (e) => e);
  assert.equal(error.code, 'PUSH_OUTCOME_UNKNOWN', String(error && error.stack));
  assert.equal(Object.getOwnPropertyDescriptor(error, 'cause').value, spoof);
  assert.equal(error.transient, false);
  assert.equal(sent.filter((request) => request.verb === 'post').length, 1);
});
eachHome('a missing or non-function required verb is refused with CLIENT_VERB_MISSING where the call reads it: every read, call and refusal before and after it is where it was', async (open) => {
  for (const [kind, gate, path, headers, trace, outcome] of PATCH_TRACES) {
    const at = `${kind}, gate ${gate}, ${path}, headers ${headers}`;
    const r = await patchTrace(open, kind, gate, path, headers);
    assert.deepEqual(r.events, trace, at);
    assert.ok(PATCH_OUTCOMES[outcome](r), at);
  }
});
eachHome('a required verb whose getter throws fails as it did, with the getter\'s error as the cause, on the raw and the gated client', async (open) => {
  const lost = new Error('the client could not be read');
  const { client, sent } = hostClient({ without: ['patch'] });
  let reads = 0;
  Object.defineProperty(client, 'patch', { get() { reads += 1; throw lost; }, enumerable: true });
  const caused = (error) => {
    assert.ok(error instanceof CORE.ConnectionError);
    assert.equal(error.message, `Transport failure reaching ${API}/accounts(1): ${lost.message}`);
    assert.equal(Object.getOwnPropertyDescriptor(error, 'cause').value, lost);
    return true;
  };
  await assert.rejects(open({ httpClient: client }).dataverse().patch('/accounts(1)', { a: 1 }), caused);
  assert.equal(reads, 1);

  const events = [];
  const entry = { open: (verb) => { events.push(`open ${verb}`); return { send: (go) => { events.push('send'); return go(); }, close: () => events.push('close') }; } };
  const options = { get headers() { events.push('options read'); return {}; } };
  await assert.rejects(open({ httpClient: client, callEntryOf: () => entry, solutionUniqueName: 'ContosoCore' }).dataverse().patch('/accounts(1)', { a: 1 }, options), caused);
  // As at the parent: the call is opened, the caller's options are read (once for the solution header, once for the request's scope)
  // and the verb is read inside the door's send.
  assert.deepEqual(events, ['open patch', 'options read', 'options read', 'send', 'close']);
  assert.equal(reads, 2);

  // A gate run's marked refusal from the getter is the gate's refusal, typed, as any other it makes.
  const marker = { sentBefore: 0 };
  const refusing = hostClient({ without: ['patch'] });
  Object.defineProperty(refusing.client, 'patch', { get() { throw Object.assign(new Error('the gate scope is closed'), { [GATE_REFUSAL]: marker }); } });
  await assert.rejects(open({ httpClient: refusing.client }).dataverse().patch('/accounts(1)', { a: 1 }), (error) => error.code === 'GATE_SCOPE_REFUSED' && error[GATE_REFUSAL] === marker);
  assert.deepEqual(sent, []);
  assert.deepEqual(refusing.sent, []);
});

// THE VERB DISAPPEARING AT EACH READ OF ITS DISPATCH, ON EVERY PATH A REQUEST TAKES TO THE HOST CLIENT. Each path reads the host
// client's verb a fixed number of times for each request it sends, as it always did: the raw client once (inside the door's send when
// the client has a call entry); the request call twice (its worded transport checks the verb, then calls it), and a third time inside
// the door's send when the client has a call entry; the session's own connection three times (twice by its worded transport through
// the send-once transport, which reads it again to call it). Here the verb is gone from the read named on: whichever read that is, the
// request is refused with CLIENT_VERB_MISSING there, nothing is sent for it, and every read, send, open, door send and close before
// and after it is where it was. Reads are counted once the home is open.
function losingClient(verb, lostAt, events, { throws = false } = {}) {
  let reads = 0;
  let counting = false;
  const client = {};
  const sender = (name) => function (url) {
    if (counting) events.push(`sent ${name} ${url.slice(API.length)}${this === client ? '' : ' to another receiver'}`);
    return Promise.resolve(answerOk({ verb: name, url }));
  };
  for (const name of VERBS) if (name !== verb) client[name] = sender(name);
  const callable = throws ? () => { events.push(`called ${verb}`); throw new TypeError('the client\'s own TypeError'); } : sender(verb);
  Object.defineProperty(client, verb, { enumerable: true, get() {
    if (!counting) return callable;
    reads += 1;
    events.push(`read ${verb} #${reads}`);
    return reads < lostAt ? callable : undefined;
  } });
  return { client, count: () => { counting = true; }, lose: () => { lostAt = 0; } };
}
const reading = (verb, from, to, lostAt) => Array.from({ length: Math.min(to, lostAt) - from + 1 }, (_, i) => `read ${verb} #${from + i}`);
const doorAround = (verb, inside) => [`open ${verb}`, 'door send', ...inside, 'close'];
// One dispatch of `verb` whose reads are numbered `from`..`to`: its reads up to the one the verb is lost at, then its send if none was.
const dispatchOf = (verb, from, to, lostAt, url) => [...reading(verb, from, to, lostAt), ...(lostAt > to ? [`sent ${verb} ${url}`] : [])];
const REQUEST_OF = { get: ['/accounts'], patch: ['/accounts(1)', { a: 1 }] };
const HANDED_BACK_OF = { get: ['/accounts/../other'], patch: ['/accounts/../other', { a: 1 }] };
// Each path: how it is opened (with a call entry or not), the request it makes and, for a verb and the read it is lost at, the trace
// it leaves and whether that request is refused.
const LOSING_PATHS = {
  'raw client': {
    reads: 1, run: (h, verb) => h.dataverse()[verb](...REQUEST_OF[verb]),
    trace: (verb, k) => [...dispatchOf(verb, 1, 1, k, REQUEST_OF[verb][0]), 'returned'],
  },
  'raw client with a call entry': {
    reads: 1, entry: true, run: (h, verb) => h.dataverse()[verb](...REQUEST_OF[verb]),
    trace: (verb, k) => [...doorAround(verb, dispatchOf(verb, 1, 1, k, REQUEST_OF[verb][0])), 'returned'],
  },
  'request call': {
    reads: 2, run: (h, verb) => requestClientOf(h.holder)[verb](...REQUEST_OF[verb]),
    trace: (verb, k) => [...dispatchOf(verb, 1, 2, k, REQUEST_OF[verb][0]), 'returned'],
  },
  'request call with a call entry': {
    reads: 3, entry: true, run: (h, verb) => requestClientOf(h.holder)[verb](...REQUEST_OF[verb]),
    trace: (verb, k) => [...reading(verb, 1, 2, k), ...(k > 2 ? doorAround(verb, dispatchOf(verb, 3, 3, k, REQUEST_OF[verb][0])) : []), 'returned'],
  },
  'request handed back to the raw client': {
    reads: 1, run: (h, verb) => requestClientOf(h.holder)[verb](...HANDED_BACK_OF[verb]),
    trace: (verb, k) => [...dispatchOf(verb, 1, 1, k, HANDED_BACK_OF[verb][0]), 'returned'],
  },
  'request handed back to the raw client with a call entry': {
    reads: 1, entry: true, run: (h, verb) => requestClientOf(h.holder)[verb](...HANDED_BACK_OF[verb]),
    trace: (verb, k) => [...doorAround(verb, dispatchOf(verb, 1, 1, k, HANDED_BACK_OF[verb][0])), 'returned'],
  },
  // A records member: its table's collection name is read first (a GET of its own), then its request is sent.
  'session connection': {
    reads: 3,
    run: (h, verb) => (verb === 'get' ? h.member('records', 'getRecord')('account', ID) : h.member('records', 'updateRecord')('account', ID, { name: 'a' })),
    trace: (verb, k) => {
      const lookup = "/EntityDefinitions(LogicalName='account')?$select=EntitySetName";
      if (verb === 'patch') return [`sent get ${lookup}`, 'returned', ...dispatchOf('patch', 1, 3, k, `/accounts(${ID})`)];
      return k <= 3 ? [...reading('get', 1, 3, k), 'returned'] : [...dispatchOf('get', 1, 3, k, lookup), 'returned', ...dispatchOf('get', 4, 6, k, `/accounts(${ID})`)];
    },
    lastRead: (verb) => (verb === 'get' ? 6 : 3),
  },
};
async function losingTrace(open, pathName, verb, lostAt, { throws = false, doorLoses = false } = {}) {
  const events = [];
  const { client, count, lose } = losingClient(verb, lostAt, events, { throws });
  const entry = LOSING_PATHS[pathName].entry
    ? { open: (v) => { events.push(`open ${v}`); return { send: (go) => { events.push('door send'); if (doorLoses) lose(); return go(); }, close: () => events.push('close') }; } }
    : undefined;
  const h = open({ httpClient: client, ...(entry ? { callEntryOf: () => entry } : {}) });
  count();
  const answer = LOSING_PATHS[pathName].run(h, verb);
  events.push('returned');
  return answer.then((value) => ({ events, value }), (error) => ({ events, error }));
}
for (const pathName of Object.keys(LOSING_PATHS)) {
  eachHome(`a required verb lost at any read of its dispatch is refused at that read with CLIENT_VERB_MISSING, every read, send and close where it was: ${pathName}`, async (open) => {
    const spec = LOSING_PATHS[pathName];
    for (const verb of ['get', 'patch']) {
      const last = spec.lastRead ? spec.lastRead(verb) : spec.reads;
      for (const lostAt of [...Array.from({ length: last }, (_, i) => i + 1), Infinity]) {
        const at = `${verb}, lost at read ${lostAt}`;
        const r = await losingTrace(open, pathName, verb, lostAt);
        assert.deepEqual(r.events, spec.trace(verb, lostAt), at);
        if (lostAt === Infinity) assert.equal(r.error, undefined, `${at}: ${r.error && r.error.stack}`);
        else assert.ok(verbRefused(verb.toUpperCase())(r.error), at);
      }
    }
  });
}
eachHome('a call entry whose door removes the verb just before it runs the call: the request is refused with CLIENT_VERB_MISSING inside the door, which still closes', async (open) => {
  for (const pathName of ['raw client with a call entry', 'request call with a call entry', 'request handed back to the raw client with a call entry']) {
    for (const verb of ['get', 'patch']) {
      const r = await losingTrace(open, pathName, verb, Infinity, { doorLoses: true });
      const reads = LOSING_PATHS[pathName].reads;
      assert.deepEqual(r.events, LOSING_PATHS[pathName].trace(verb, reads), `${pathName}, ${verb}`);
      assert.ok(verbRefused(verb.toUpperCase())(r.error), `${pathName}, ${verb}`);
    }
  }
});
eachHome('a callable verb that throws a TypeError itself is a transport failure with that TypeError as its cause, on every path, as it always was', async (open) => {
  for (const pathName of Object.keys(LOSING_PATHS)) {
    for (const verb of ['get', 'patch']) {
      const r = await losingTrace(open, pathName, verb, Infinity, { throws: true });
      const at = `${pathName}, ${verb}`;
      assert.ok(r.error instanceof CORE.ConnectionError, `${at}: ${r.error && r.error.stack}`);
      const cause = Object.getOwnPropertyDescriptor(r.error, 'cause').value;
      assert.ok(cause instanceof TypeError, at);
      assert.equal(cause.message, 'the client\'s own TypeError', at);
      assert.ok(r.events.includes(`called ${verb}`), at);
    }
  }
});
eachHome('a form push whose client loses post at any read of its dispatch: the engine refuses it at that read and sends nothing, and the push\'s outcome is not known, that refusal its cause', async (open) => {
  for (const lostAt of [1, 2, 3, Infinity]) {
    const events = [];
    const answers = [];
    const { client, count } = losingClient('post', lostAt, events);
    const h = open({ httpClient: client }, answersRecorded(answers));
    const form = await h.member('session', 'createArtifact')('form', NEW_FORM);
    count();
    const outcome = await h.member('session', 'pushArtifact')('form', form.id).then((value) => ({ value }), (error) => ({ error }));
    assert.deepEqual(events, dispatchOf('post', 1, 3, lostAt, '/systemforms?$select=formid'), `lost at read ${lostAt}`);
    if (lostAt === Infinity) assert.equal(outcome.error, undefined, String(outcome.error && outcome.error.stack));
    else {
      assert.ok(pushOutcomeUnknown(outcome.error, answers[0].error), `lost at read ${lostAt}`);
      assert.ok(verbRefused('POST')(answers[0].error), `lost at read ${lostAt}`);
      assert.deepEqual(outcome.error.pushFacts.knownEffects, []);
    }
  }
});
test('the send-once transport reads a write\'s verb before it marks the options: options that cannot be marked still fail first', { skip }, async () => {
  const events = [];
  const { client, count } = losingClient('patch', 3, events);
  const worded = wordedClient(CORE, sendsWritesOnce(client, true));
  count();
  const error = await worded.patch(`${API}/accounts(1)`, { a: 1 }, Object.freeze({})).then(() => assert.fail('no rejection'), (e) => e);
  assert.deepEqual(events, ['read patch #1', 'read patch #2', 'read patch #3']);
  assert.ok(error instanceof CORE.ConnectionError, String(error && error.stack));
  assert.match(Object.getOwnPropertyDescriptor(error, 'cause').value.message, /cannot carry the send-once mark/);
});

// A PUSH IS NEVER TOLD THAT NOTHING WAS SENT BY THE ERROR IT ENDS IN. The engine's refusal says that the engine sent nothing for ONE
// request; whether the push sent anything is another question, which nothing the SDK answers can settle: a transport view above the
// engine can send on its own and re-throw the refusal, a client's post can send and reject with a copy of one or with the very object
// the engine refused another request (or another session) with, and an app push makes two POSTs. So when the SDK reports `unknown`
// with CLIENT_VERB_MISSING as its error, the push adapter returns PUSH_OUTCOME_UNKNOWN with that refusal as its cause: a write may
// have been sent. A push the SDK answers `failed` with it sent nothing and keeps the refusal (the view push below).
async function refusalOfAnotherRequest(open) {
  const { client } = hostClient({ without: ['post'] });
  const h = open({ httpClient: client });
  const genuine = await h.dataverse().post('/accounts', { a: 1 }).then(() => assert.fail('no rejection'), (e) => e);
  assert.ok(verbRefused('POST')(genuine));
  return { client, h, genuine };
}
async function pushAnswered(h, client, rejection) {
  let dispatched = 0;
  client.post = () => { dispatched += 1; return Promise.reject(rejection); };
  const form = await h.member('session', 'createArtifact')('form', NEW_FORM);
  const error = await h.member('session', 'pushArtifact')('form', form.id).then(() => assert.fail('no rejection'), (e) => e);
  return { error, dispatched };
}
eachHome('a client\'s post that sends and rejects with a copy of the engine\'s refusal (every own property, string and symbol keys) is a sent write whose outcome is not known', async (open) => {
  const { client, h, genuine } = await refusalOfAnotherRequest(open);
  const copy = Object.defineProperties(Object.create(Object.getPrototypeOf(genuine)), Object.getOwnPropertyDescriptors(genuine));
  assert.ok(Reflect.ownKeys(genuine).every((key) => Reflect.ownKeys(copy).includes(key)));
  const { error, dispatched } = await pushAnswered(h, client, copy);
  assert.equal(error.code, 'PUSH_OUTCOME_UNKNOWN', String(error && error.stack));
  assert.equal(Object.getOwnPropertyDescriptor(error, 'cause').value, copy);
  assert.equal(error.transient, false);
  assert.equal(dispatched, 1);
});
eachHome('a client\'s post that sends and rejects with the very refusal the engine made of another request is a sent write whose outcome is not known', async (open) => {
  const { client, h, genuine } = await refusalOfAnotherRequest(open);
  const { error, dispatched } = await pushAnswered(h, client, genuine);
  assert.equal(error.code, 'PUSH_OUTCOME_UNKNOWN', String(error && error.stack));
  assert.equal(Object.getOwnPropertyDescriptor(error, 'cause').value, genuine);
  assert.equal(error.transient, false);
  assert.equal(dispatched, 1);
});
// A transport the view hands the SDK: every verb of `transport` forwarded as it is, but for `overrides`.
const forwarding = (transport, overrides) => ({
  ...Object.fromEntries(VERBS.filter((verb) => typeof transport[verb] === 'function').map((verb) => [verb, (...args) => transport[verb](...args)])),
  ...overrides,
});
eachHome('a view whose post sends and then rejects with an earlier genuine refusal of the engine: the push\'s outcome is not known, the replayed refusal its cause', async (open) => {
  const { client, h, genuine } = await refusalOfAnotherRequest(open);
  let posts = 0;
  client.post = (url) => { posts += 1; return Promise.resolve(answerOk({ verb: 'post', url })); };
  const view = h.withTransport((transport) => forwarding(transport, {
    post: async (...args) => { await transport.post(...args); throw genuine; },
  }));
  const form = await view.member('session', 'createArtifact')('form', NEW_FORM);
  const error = await view.member('session', 'pushArtifact')('form', form.id).then(() => assert.fail('no rejection'), (e) => e);
  assert.ok(pushOutcomeUnknown(error, genuine));
  assert.equal(posts, 1);
});
for (const sendsItself of [true, false]) {
  eachHome(`a view that catches the engine's refusal of its post${sendsItself ? ', sends that POST through a sender of its own' : ''} and re-throws it: the push's outcome is not known, the refusal its cause`, async (open) => {
    const { client, sent } = hostClient({ without: ['post'] });
    const own = hostClient();
    const observed = [];
    const h = open({ httpClient: client });
    const view = h.withTransport((transport) => forwarding(transport, {
      post: async (url, ...rest) => {
        try {
          return await transport.post(url, ...rest);
        } catch (refusal) {
          observed.push(refusal);
          if (sendsItself) await own.client.post(url, ...rest);
          throw refusal;
        }
      },
    }));
    const form = await view.member('session', 'createArtifact')('form', NEW_FORM);
    const error = await view.member('session', 'pushArtifact')('form', form.id).then(() => assert.fail('no rejection'), (e) => e);
    // The view saw the engine decline its one POST: the engine sent nothing. The view's own sender is what tells the two apart.
    assert.equal(observed.length, 1);
    assert.ok(verbRefused('POST')(observed[0]));
    assert.ok(pushOutcomeUnknown(error, observed[0]));
    assert.deepEqual(sent, []);
    assert.deepEqual(own.sent.map((request) => `${request.verb} ${request.url}`), sendsItself ? [`post ${API}/systemforms?$select=formid`] : []);
  });
}
eachHome('one session\'s genuine refusal is read the same, single or as a batch row, before and after another session\'s post replays it', async (open) => {
  const answers = [];
  const a = open({ httpClient: hostClient({ without: ['post'] }).client }, answersRecorded(answers));
  const formA = await a.member('session', 'createArtifact')('form', NEW_FORM);
  const errorA = await a.member('session', 'pushArtifact')('form', formA.id).then(() => assert.fail('no rejection'), (e) => e);
  const refusal = answers[0].error;
  assert.ok(verbRefused('POST')(refusal));
  assert.ok(pushOutcomeUnknown(errorA, refusal));
  // The same answer read again, as a single push and as a row of a batch, by an adapter of its own: the facade shares one adapter
  // between its sessions, and a batch, an enrichment or a partial receipt maps a result again after the push settled.
  const adapter = createPushResultAdapter(CORE);
  const readAgain = () => {
    const single = (() => { try { adapter.single(answers[0]); } catch (error) { return error; } return assert.fail('no throw'); })();
    assert.ok(pushOutcomeUnknown(single, refusal));
    const row = adapter.item(answers[0]);
    assert.equal(row.saved, false);
    assert.ok(pushOutcomeUnknown(row.error, refusal));
  };
  readAgain();
  const b = hostClient();
  let dispatched = 0;
  b.client.post = () => { dispatched += 1; return Promise.reject(refusal); };
  const hb = open({ httpClient: b.client });
  const formB = await hb.member('session', 'createArtifact')('form', NEW_FORM);
  const errorB = await hb.member('session', 'pushArtifact')('form', formB.id).then(() => assert.fail('no rejection'), (e) => e);
  assert.ok(pushOutcomeUnknown(errorB, refusal));
  assert.equal(dispatched, 1);
  readAgain();
});
eachHome('an app push whose client loses post after its first acknowledged POST: the push\'s outcome is not known, the engine\'s refusal of the second POST its cause, and that first POST\'s effect is kept', async (open) => {
  const answers = [];
  const { client, sent } = hostClient({
    answer: (request) => {
      if (request.verb !== 'post') return answerOk(request);
      delete client.post;
      return { status: 204, headers: { 'odata-entityid': `${ORG}/api/data/v9.2/appmodules(${sent[sent.length - 1].body.appmoduleid})` }, body: undefined };
    },
  });
  const h = open({ httpClient: client }, answersRecorded(answers));
  const app = await h.member('session', 'createArtifact')('app', { name: 'Contoso', uniqueName: 'contoso_app', iconWebResourceId: '00000000-0000-0000-0000-0000000000b2' });
  const error = await h.member('session', 'pushArtifact')('app', app.id).then(() => assert.fail('no rejection'), (e) => e);
  const cause = answers[0].error;
  assert.ok(pushOutcomeUnknown(error, cause));
  // The SDK's own words on what the create left follow the refusal's.
  assert.equal(cause.code, 'CLIENT_VERB_MISSING', String(cause && cause.stack));
  assert.equal(cause.outcome, 'nothing');
  assert.match(cause.message, /^The HTTP client has no 'post' method, so the POST was not sent\. /);
  assert.deepEqual(error.pushFacts.knownEffects, [{ phase: 'content', operation: 'create', targetId: app.id }]);
  assert.deepEqual(sent.filter((request) => request.verb === 'post').map((request) => request.url), [`${API}/appmodules`]);
});

// THE DIRECT ENTRY READS WHAT IT IS GIVEN ONCE: the URL parser before it checks it (and the session uses the parser it checked), the
// push result reader only once that check has passed. The facade reads the caller's parser once and never a reader of the caller's.
test('opening a session directly reads its URL parser once and uses the parser it checked (session)', { skip }, async () => {
  let reads = 0;
  const deps = { get parseUrl() { reads += 1; return reads === 1 ? parseUrl : undefined; } };
  const { client, sent } = hostClient();
  const s = openSdkSession(CORE, deps, optionsOf({ httpClient: client }));
  try {
    await s.dataverse.getAbsolute(`${API}/accounts?$skiptoken=1`);
    assert.deepEqual(sentOf(sent), [`get ${API}/accounts?$skiptoken=1`]);
    assert.equal(reads, 1);
  } finally {
    s.dispose();
  }
});
test('opening a session directly reads its push result reader once, after the check, and uses it (session)', { skip }, async () => {
  const thrown = () => { throw new Error('the reader was read'); };
  assert.throws(() => openSdkSession({}, { parseUrl, get pushResults() { return thrown(); } }, optionsOf({ httpClient: hostClient().client })),
    (error) => error instanceof TypeError && /needs the SDK bundle/.test(error.message));
  assert.throws(() => openSdkSession(CORE, { parseUrl: 'no', get pushResults() { return thrown(); } }, optionsOf({ httpClient: hostClient().client })),
    (error) => error instanceof TypeError && /needs the host parseUrl/.test(error.message));
  const real = createPushResultAdapter(CORE);
  const used = [];
  let reads = 0;
  const adapter = { ...real, single: (...args) => { used.push(args[1]); return real.single(...args); } };
  const s = openSdkSession(CORE, { parseUrl, get pushResults() { reads += 1; return adapter; } }, optionsOf({ httpClient: hostClient().client }));
  try {
    const form = await s.members.createArtifact('form', NEW_FORM);
    await s.members.pushArtifact('form', form.id);
    assert.deepEqual(used, ['pushArtifact']);
    assert.equal(reads, 1);
  } finally {
    s.dispose();
  }
});
test('the facade reads the caller\'s URL parser once and never a push result reader of the caller\'s (facade)', { skip }, async () => {
  const events = [];
  const deps = { get parseUrl() { events.push('parseUrl'); return parseUrl; }, get pushResults() { events.push('pushResults'); throw new Error('read'); } };
  const sdk = createMakerSdkFactory(CORE, deps)(optionsOf({ httpClient: hostClient().client }));
  try {
    const form = await sdk.createArtifact('form', NEW_FORM);
    await sdk.pushArtifact('form', form.id);
    await sdk.dataverse.getAbsolute(`${API}/accounts?$skiptoken=1`);
    assert.deepEqual(events, ['parseUrl']);
  } finally {
    sdk.dispose();
  }
});
test('an optional verb, or a service client\'s verb, the client no longer has fails as a transport failure with the TypeError as its cause (the session\'s worded transport)', { skip }, async () => {
  for (const [fillRequired, verb] of [[true, 'put'], [true, 'postRaw'], [true, 'patchRaw'], [false, 'get'], [false, 'post']]) {
    const { client } = hostClient();
    const saved = wordedClient(CORE, client, { fillRequired })[verb];
    delete client[verb];
    const error = await saved(`${API}/x`, {}).then(() => assert.fail('no rejection'), (e) => e);
    assert.ok(error instanceof CORE.ConnectionError, `${verb}: ${error && error.code}`);
    const cause = Object.getOwnPropertyDescriptor(error, 'cause').value;
    assert.ok(cause instanceof TypeError);
    assert.equal(cause.message, `httpClient.${verb} is not a function`);
  }
  // A required Dataverse verb is the typed refusal; a partial client is still taken.
  const { client } = hostClient({ without: ['delete'] });
  const worded = wordedClient(CORE, client);
  await assert.rejects(worded.delete(`${API}/accounts(1)`), verbRefused('DELETE'));
});

eachHome('the settings a caller is handed are its own: changing them does not change a view made afterwards', async (open) => {
  const h = open({ httpClient: hostClient().client });
  h.setSetting('readConcurrency', 17);
  const view = h.withTransport((transport) => transport);
  assert.equal(view.settings().readConcurrency, 1);
  assert.equal(view.dataverse().readConcurrency, 1);
  assert.equal(requestClientOf(view.holder).readConcurrency, 1);
});

test('a session has one lifetime owner: its raw families are not handed out, and after dispose its raw client is refused (session)', { skip }, async () => {
  const { client, sent } = hostClient();
  const s = openSdkSession(CORE, { parseUrl }, optionsOf({ httpClient: client }));
  assert.equal('families' in s, false);
  assert.equal('live' in s, false);
  assert.equal('call' in s, false);
  await s.dispose();
  await assert.rejects(s.dataverse.get('/accounts'), (error) => error.code === 'SESSION_DISPOSED');
  await assert.rejects(s.members.createRecord('account', { name: 'a' }), (error) => error.code === 'SESSION_DISPOSED');
  assert.deepEqual(sent, []);
});

eachHome('a member reads its family\'s member once when the home is made and once per call', async (open) => {
  let reads = 0;
  const counting = { ...CORE, createRecordsApi: () => ({ get createRecord() { reads += 1; return async () => 'created'; } }) };
  const h = open({ httpClient: hostClient().client }, counting);
  assert.equal(reads, 1);
  assert.equal(await h.member('records', 'createRecord')('account', {}), 'created');
  assert.equal(reads, 2);
});

eachHome('a typed push answer is read back into the shape its callers know; a synchronous throw arrives as a rejection', async (open) => {
  const answers = [];
  const pushing = {
    ...CORE,
    // The session's members are its own closures, so a copy of them with one replaced behaves as the session for every other.
    createAuthoringSession: (connection, options) => ({ ...CORE.createAuthoringSession(connection, options), pushArtifact: () => answers.shift()() }),
  };
  const push = open({ httpClient: hostClient().client }, pushing).member('session', 'pushArtifact');
  answers.push(() => Promise.resolve({ unreadable: true }));
  await assert.rejects(push('view', ID), (error) => error.code === 'COMPAT_UNKNOWN_PUSH_RESULT');
  answers.push(() => { throw new CORE.InvalidArgumentError('refused in the caller\'s turn'); });
  const answer = push('view', ID);
  assert.ok(answer instanceof Promise);
  await assert.rejects(answer, (error) => error instanceof CORE.InvalidArgumentError);
});

test('the session\'s own members: the synchronous one throws in the caller\'s turn, every other answers a promise (session)', { skip }, async () => {
  const s = openSdkSession(CORE, { parseUrl }, optionsOf({ httpClient: hostClient().client }));
  try {
    assert.throws(() => s.members.setHeaderAndNavigationRefresh(), (error) => /enabled must be a boolean/.test(error.message));
    let answer;
    assert.doesNotThrow(() => { answer = s.members.createTable(); });
    await assert.rejects(answer);
  } finally {
    s.dispose();
  }
});

test('opening a session validates what the factory validates, synchronously, with the factory\'s words (facade, session)', { skip }, () => {
  const parser = (error) => error instanceof TypeError && error.message === 'createMakerSdkFactory needs the host parseUrl(text)';
  const bundle = (error) => error instanceof TypeError && error.message === 'createMakerSdkFactory needs the SDK bundle (createDataverseConnection, createAuthoringSession)';
  const options = optionsOf({ httpClient: hostClient().client });
  assert.throws(() => createMakerSdkFactory(CORE, {}), parser);
  assert.throws(() => createMakerSdkFactory({}, { parseUrl }), bundle);
  assert.throws(() => openSdkSession(CORE, {}, options), parser);
  assert.throws(() => openSdkSession(CORE, undefined, options), parser);
  assert.throws(() => openSdkSession({}, { parseUrl }, options), bundle);
});

test('the facade validates the SDK bundle once, when the factory is made, and opens each session with what it validated (facade)', { skip }, () => {
  // A bundle whose constructors are getters, read in order: the factory checks both, then each session reads them as it opens, after
  // the caller's options. A second check on opening would read them again, before the options.
  const events = [];
  const counted = { ...CORE };
  for (const name of ['createDataverseConnection', 'createAuthoringSession']) {
    let reads = 0;
    Object.defineProperty(counted, name, { get() { reads += 1; events.push(`${name} #${reads}`); if (reads > 2) throw new Error(`${name} read a third time`); return CORE[name]; } });
  }
  const factory = createMakerSdkFactory(counted, { parseUrl });
  events.push('factory made');
  const options = { ...optionsOf({ httpClient: hostClient().client }), get instanceUrl() { events.push('options read'); return ORG; } };
  const sdk = factory(options);
  sdk.dispose();
  assert.deepEqual(events, [
    'createDataverseConnection #1', 'createAuthoringSession #1', 'factory made',
    'options read', 'createDataverseConnection #2', 'createAuthoringSession #2',
  ]);
});
// The entry's operations whose label language is filled stay a plain data export, as they always were: a caller that assigns the name
// back (as the strict-mode module code below does) is not refused.
test('the entry exports the labelled operations as a writable data property', () => {
  const entry = require('../../../../../plugins/model-apps/engine/transport/sdk-facade.js');
  const own = Object.getOwnPropertyDescriptor(entry, 'LABELLED_OPERATIONS');
  assert.ok('value' in own, 'a data property, not an accessor');
  assert.deepEqual([own.writable, own.enumerable, own.configurable], [true, true, true]);
  const was = entry.LABELLED_OPERATIONS;
  assert.doesNotThrow(() => { entry.LABELLED_OPERATIONS = was; });
  assert.equal(entry.LABELLED_OPERATIONS, was);
});
