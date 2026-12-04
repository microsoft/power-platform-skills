'use strict'; // @test area=engine-core layer=recorded kind=transition
// THE WIRE OF THE ENGINE'S DATAVERSE REQUESTS, PINNED: every kind of call the engine makes on the build SDK's raw Dataverse client
// (`sdk.dataverse`: get, getAbsolute, post, patch, put, delete, withoutSolution, apiUrl), driven through the compat facade over the
// real v2 bundle and a recording transport. Each transport call is recorded as the request leaves the SDK — verb, URL, every header in
// order, the body, the request-scope facet it carries, and the call entry it was opened under — and so is every error (code, status,
// URL, message). The trail is compared with the one recorded from the code before the engine moved to the SDK's own request call, so
// a request that changes in any of those fails here, before it reaches a recorder of whole command lines.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createCompatMakerSdkFactory } = require('../compat/sdk-v1-over-v2.js');
const { withRequestScope, facetOf } = require('../context/request-scope.js');
const { memoryStorage } = require('./helpers/strict-sdk-realms.js');

const VENDOR = path.join(__dirname, '..', '..', 'scripts', 'vendor');
const V2_NODE_PATH = path.join(VENDOR, 'cds-maker-sdk.v2.node.cjs');
// Node adapters first: they install what the hosted core needs at load, then the core.
const V2 = fs.existsSync(V2_NODE_PATH) ? (require(V2_NODE_PATH), require(path.join(VENDOR, 'cds-maker-sdk.v2.core.cjs'))) : null;
const skip = V2 ? false : 'the v2 bundle is not vendored';

const ORG = 'https://contoso.crm.dynamics.com';
const FACET = 'wirePin';

// A transport that records each call as it is made and answers 200, or fails a URL the case names.
function recordingTransport(trail, { failing = () => false } = {}) {
  const record = (verb, url, body, options) => {
    const headers = options && options.headers ? Object.entries(options.headers) : null;
    const bodyText = body === undefined ? null : body instanceof Uint8Array ? `bytes:${Buffer.from(body).toString('hex')}` : JSON.stringify(body);
    trail.push({ verb, url, optionKeys: options ? Object.keys(options) : null, headers, body: bodyText === null ? null : crypto.createHash('sha256').update(bodyText).digest('hex').slice(0, 16), facet: facetOf(options, FACET) ?? null });
  };
  const answer = (url) => (failing(url) ? Promise.reject(new Error(`socket closed at ${url}`)) : Promise.resolve({ status: 200, headers: {}, body: { value: [] } }));
  return {
    get: (url, options) => { record('get', url, undefined, options); return answer(url); },
    post: (url, body, options) => { record('post', url, body, options); return answer(url); },
    patch: (url, body, options) => { record('patch', url, body, options); return answer(url); },
    put: (url, body, options) => { record('put', url, body, options); return answer(url); },
    delete: (url, options) => { record('delete', url, undefined, options); return answer(url); },
    postRaw: (url, body, options) => { record('postRaw', url, body, options); return answer(url); },
    patchRaw: (url, body, options) => { record('patchRaw', url, body, options); return answer(url); },
  };
}

function makeSdk(httpClient, extra = {}) {
  const createMakerSdk = createCompatMakerSdkFactory(V2, { parseUrl: (text) => new URL(text) });
  return createMakerSdk({ instanceUrl: ORG, httpClient, workspaceStorage: memoryStorage([]), languageCode: 1033, ...extra });
}

const errorFacts = (error) => (error ? { name: error.constructor && error.constructor.name, code: error.code ?? null, statusCode: error.statusCode ?? null, url: error.url ?? null, message: error.message } : null);

// Each call kind, as the engine makes it. `client` is the raw client; `trail` is what the transport saw.
const CASES = [
  ['get, plain', (c) => c.get('/accounts?$select=name&$filter=name%20eq%20%27a%27')],
  ['get, no leading slash', (c) => c.get("solutions?$select=solutionid&$filter=uniquename eq 'S'")],
  ['get, metadata (Consistency added)', (c) => c.get("/EntityDefinitions(LogicalName='account')?$select=EntitySetName")],
  ['get, metadata with the caller\'s headers', (c) => c.get('/RelationshipDefinitions?$select=SchemaName', { headers: { Prefer: 'odata.include-annotations="*"' } })],
  ['getAbsolute, next page', (c) => c.getAbsolute(`${ORG}/api/data/v9.0/GlobalOptionSetDefinitions?$skiptoken=%3Ccookie%20page%3D%222%22%2F%3E`)],
  ['getAbsolute, other version', (c) => c.getAbsolute(`${ORG}/api/data/v9.2/accounts?$skiptoken=x`)],
  ['post with Prefer', (c) => c.post('/savedqueries?$select=savedqueryid', { name: 'V', fetchxml: '<fetch/>' }, { headers: { Prefer: 'return=representation' } })],
  ['post, publish', (c) => c.post('/PublishXml', { ParameterXml: '<importexportxml><entities><entity>account</entity></entities></importexportxml>' })],
  ['post, no body', (c) => c.post('/WhoAmI')],
  ['patch with If-Match', (c) => c.patch('/systemforms(00000000-0000-0000-0000-000000000001)', { formxml: '<form/>' }, { headers: { 'If-Match': 'W/"123"' } })],
  ['put with MergeLabels', (c) => c.put("/EntityDefinitions(LogicalName='account')/Attributes(LogicalName='name')", { MaxLength: 200 }, { headers: { 'MSCRM.MergeLabels': 'true' } })],
  ['delete', (c) => c.delete('/savedqueries(00000000-0000-0000-0000-000000000002)', { headers: { 'If-Match': '*' } })],
  ['withoutSolution post', (c) => c.withoutSolution().post('/environmentvariablevalues?$select=environmentvariablevalueid', { value: 'x' }, { headers: { Prefer: 'return=representation' } })],
  ['scoped post', (c) => c.post('/workflows', { name: 'w' }, withRequestScope({ headers: { Prefer: 'return=representation' } }, { [FACET]: 'outer' }))],
  ['scoped get', (c) => c.get('/workflows?$select=name', withRequestScope({}, { [FACET]: 'read' }))],
  ['get with a transport option', (c) => c.get('/accounts', { resendSafeReads: true, headers: { Prefer: 'odata.maxpagesize=50' } })],
  ['scoped metadata get', (c) => c.get("/EntityDefinitions(LogicalName='account')/Attributes", withRequestScope({}, { [FACET]: 'meta' }))],
  ['scoped withoutSolution patch', (c) => c.withoutSolution().patch('/workflows(1)', { statecode: 1 }, withRequestScope({ headers: { 'If-Match': '*' } }, { [FACET]: 'state' }))],
  ['three in one turn', (c) => Promise.all([c.get('/a1'), c.post('/a2', { n: 2 }), c.get("/EntityDefinitions?$filter=LogicalName eq 'b'")])],
];

// The pinned trail of each case through `client(sdk)`, for an SDK with and without a solution.
async function trailOf(client, { solution, viewed = false } = {}) {
  const out = {};
  for (const [name, call] of CASES) {
    const trail = [];
    const base = makeSdk(recordingTransport(trail), solution ? { solutionUniqueName: solution } : {});
    // A view (withTransport) sends through the wrapped transport, as every gate run's SDK does.
    const sdk = viewed ? base.withTransport((t) => ({ ...t, get: (...a) => t.get(...a), post: (...a) => t.post(...a), patch: (...a) => t.patch(...a), put: (...a) => t.put(...a), delete: (...a) => t.delete(...a) })) : base;
    try {
      await call(client(sdk));
      out[name] = trail;
    } finally {
      await base.dispose();
    }
  }
  return out;
}

async function failuresOf(client) {
  const out = {};
  const cases = [
    ['transport failure on a read', (c) => c.get('/accounts')],
    ['transport failure on a write', (c) => c.post('/accounts', { name: 'a' })],
    ['cross-origin next page', (c) => c.getAbsolute('https://fabrikam.example.org/api/data/v9.0/accounts?$skiptoken=1')],
    ['malformed next page', (c) => c.getAbsolute('not a url')],
    ['transport failure on a delete', (c) => c.delete('/accounts(1)')],
    ['disposed', null],
  ];
  for (const [name, call] of cases) {
    const trail = [];
    const sdk = makeSdk(recordingTransport(trail, { failing: () => true }), { solutionUniqueName: 'S' });
    const c = client(sdk);
    if (!call) await sdk.dispose();
    // Whether a refusal is thrown in the caller's turn or answered as a rejected promise is part of the contract: a caller that
    // collects promises fails outside its handler on the one, inside it on the other.
    let thrown = null;
    let answer;
    try { answer = call ? call(c) : c.get('/accounts'); } catch (e) { thrown = e; }
    const error = thrown || await answer.then(() => null, (e) => e);
    if (call) await sdk.dispose();
    out[name] = { error: errorFacts(error), synchronous: thrown !== null, causeMessage: error && error.cause ? error.cause.message : null, sent: trail.length };
  }
  return out;
}

// A gate run's SDK: its client carries a call entry; each request is opened at the entry, sent inside the door, and closed.
async function gatedOf(client) {
  const events = [];
  const trail = [];
  const transport = recordingTransport(trail);
  let refuseNext = false;
  const entry = {
    open(verb) {
      events.push(`open ${verb}`);
      if (refuseNext) { refuseNext = false; return { refuse: (target) => { events.push(`refuse ${target}`); return Promise.reject(Object.assign(new Error('scope closed'), { code: 'gate-scope-refused', [Symbol.for('power-platform-skills.gate-refusal')]: { sentBefore: 1 } })); } }; }
      return { send: (fn) => { events.push('send'); return fn(); }, close: () => events.push('close') };
    },
  };
  const sdk = makeSdk(transport, { solutionUniqueName: 'S', callEntryOf: () => entry });
  const c = client(sdk);
  await c.get('/accounts');
  await c.patch('/accounts(1)', { a: 1 }, { headers: { 'If-Match': '*' } });
  refuseNext = true;
  const refused = await c.post('/accounts', { a: 2 }).then(() => null, (e) => e);
  await sdk.dispose();
  return { events, trail, refused: errorFacts(refused) };
}

// ONE call on a fresh SDK: what the transport saw (with each send's scope), the call entry's events on a gated SDK, the error, and
// whether it was thrown in the caller's turn. The error is held by code, status, URL and text — not by its class name, which the
// minified bundle does not keep stable.
const errorOf = (error) => (error ? { code: error.code ?? null, statusCode: error.statusCode ?? null, url: error.url ?? null, message: error.message } : null);
async function rowOf(client, call, { solution = 'ContosoCore', gated = false, transport = recordingTransport } = {}) {
  const trail = [];
  const events = [];
  const entry = {
    open(verb) {
      events.push(`open ${verb}`);
      return { send: (fn) => { events.push('send'); return fn(); }, close: () => events.push('close') };
    },
  };
  const sdk = makeSdk(transport(trail), { ...(solution ? { solutionUniqueName: solution } : {}), ...(gated ? { callEntryOf: () => entry } : {}) });
  let thrown = null;
  let answer;
  try { answer = call(client(sdk)); } catch (e) { thrown = e; }
  const error = thrown || await Promise.resolve(answer).then(() => null, (e) => e);
  await sdk.dispose();
  return { trail, events: gated ? events : null, error: errorOf(error), synchronous: thrown !== null };
}
async function rowsOf(client, rows) {
  const out = {};
  for (const [name, call, options] of rows) out[name] = await rowOf(client, call, options);
  return out;
}

// Next-page links as the service hands them back. The raw client follows any link its own origin check accepts (the scheme and
// host of the instance, a default port written out included) and sends it as written: a fragment, a trailing space or a path
// outside the Web API root reach the transport unchanged, and Node's URL parser decides what goes on the wire. The SDK's request
// call checks a link more strictly, so a continuation is sent by the raw client itself.
const NEXT = '/api/data/v9.0/webresourceset?$select=name&$filter=name%20eq%20%27contoso_project.js%27&rv2=2';
const CONTINUATIONS = [
  ['an explicit default port', (c) => c.getAbsolute(`${ORG}:443${NEXT}`)],
  ['a fragment', (c) => c.getAbsolute(`${ORG}${NEXT}#bookmark`)],
  ['a trailing space', (c) => c.getAbsolute(`${ORG}${NEXT} `)],
  ['outside the Web API root', (c) => c.getAbsolute(`${ORG}/continuations/modelapps-review`)],
  ['an upper-case scheme and host', (c) => c.getAbsolute(`${ORG.toUpperCase()}${NEXT}`)],
  ['a user name before the host', (c) => c.getAbsolute(ORG.replace('://', '://maker@').concat(NEXT))],
  ['a line break in the query', (c) => c.getAbsolute(`${ORG}${NEXT}%0A\nx`)],
  ['a metadata page outside the root', (c) => c.getAbsolute(`${ORG}/EntityDefinitions?$skiptoken=1`)],
  ['an explicit default port, solution-less', (c) => c.withoutSolution().getAbsolute(`${ORG}:443${NEXT}`), { solution: null }],
  ['an explicit default port, in a request scope', (c) => c.getAbsolute(`${ORG}:443${NEXT}`, withRequestScope({}, { [FACET]: 'next' }))],
  ['outside the Web API root, gated', (c) => c.getAbsolute(`${ORG}/continuations/modelapps-review`), { gated: true }],
  ['a fragment, gated', (c) => c.getAbsolute(`${ORG}${NEXT}#bookmark`), { gated: true }],
  ['another port (refused)', (c) => c.getAbsolute(`${ORG}:8443${NEXT}`)],
  ['another origin, gated (refused)', (c) => c.getAbsolute(`https://fabrikam.example.org${NEXT}`), { gated: true }],
];

// Requests the SDK's request call refuses before anything reaches the transport (its own validation), which the raw client sent:
// each is sent as the raw client sent it. A web resource's name from a spec reaches a lookup's path this way (`#`, a line break).
const LOOKUP = "/webresourceset?$select=webresourceid&$filter=name%20eq%20%27contoso_sales";
const REFUSED = [
  ['get, a "#" in the path', (c) => c.get(`${LOOKUP}#east.js%27`)],
  ['get, a line break in the path', (c) => c.get(`${LOOKUP}\neast.js%27`)],
  ['get, a "//" path', (c) => c.get('//accounts')],
  ['get, a ".." segment', (c) => c.get('/accounts/../solutions')],
  ['get, a "." segment', (c) => c.get('/accounts/./x')],
  ['get, an encoded "/" outside a literal', (c) => c.get('/accounts%2Fx')],
  ['get, the caller\'s Consistency', (c) => c.get('/accounts', { headers: { Consistency: 'Eventual' } })],
  ['get, headers null', (c) => c.get('/accounts', { headers: null })],
  ['get metadata, headers null', (c) => c.get('/EntityDefinitions', { headers: null })],
  ['get, a line break in a header value', (c) => c.get('/accounts', { headers: { Prefer: 'a\r\nb' } })],
  ['post, $batch as a path', (c) => c.post('/$batch', { a: 1 })],
  ['post, the caller\'s Content-Type', (c) => c.post('/accounts', { a: 1 }, { headers: { 'Content-Type': 'application/json' } })],
  ['post, the caller\'s solution header', (c) => c.post('/accounts', { a: 1 }, { headers: { 'MSCRM.SolutionUniqueName': 'Other' } })],
  ['post, headers null', (c) => c.post('/accounts', { a: 1 }, { headers: null })],
  ['post, a bytes body', (c) => c.post('/accounts', new Uint8Array([1, 2, 3]))],
  ['post, a Map body', (c) => c.post('/accounts', new Map([['a', 1]]))],
  ['post, a Date body', (c) => c.post('/accounts', new Date(0))],
  ['post, a "#" in the path', (c) => c.post('/webresourceset#x', { name: 'a' })],
  ['patch, a number header value', (c) => c.patch('/accounts(1)', { a: 1 }, { headers: { 'If-Match': 1 } })],
  ['patch, a line break in the path', (c) => c.patch('/accounts(1)\n', { a: 1 })],
  ['put, a ".." segment', (c) => c.put('/EntityDefinitions/../x', { a: 1 })],
  ['delete, a "#" in the path', (c) => c.delete('/accounts(1)#x')],
  ['delete, headers null', (c) => c.delete('/accounts(1)', { headers: null })],
  ['get, a "#" in the path, solution-less', (c) => c.withoutSolution().get(`${LOOKUP}#east.js%27`), { solution: null }],
  ['post, a "#" in the path, solution-less', (c) => c.withoutSolution().post('/webresourceset#x', { name: 'a' })],
  ['get, a "#" in the path, in a request scope', (c) => c.get(`${LOOKUP}#east.js%27`, withRequestScope({}, { [FACET]: 'lookup' }))],
  ['post, headers null, in a request scope', (c) => c.post('/accounts', { a: 1 }, withRequestScope({ headers: null }, { [FACET]: 'write' }))],
  ['get, a "#" in the path, gated', (c) => c.get(`${LOOKUP}#east.js%27`), { gated: true }],
  ['post, a bytes body, gated', (c) => c.post('/accounts', new Uint8Array([1])), { gated: true }],
];

// A transport without `put`, and one that throws in the caller's turn (a request that reached it is never sent again).
const withoutPut = (trail) => { const t = recordingTransport(trail); delete t.put; return t; };
const throwingPost = (trail) => ({ ...recordingTransport(trail), post: (url) => { trail.push({ verb: 'post', url, threw: true }); throw new Error(`refused at ${url}`); } });
const EXTRAS = [
  ['put on a transport without put', (c) => c.put('/EntityDefinitions(1)', { a: 1 }), { transport: withoutPut }],
  ['put on a transport without put, gated', (c) => c.put('/EntityDefinitions(1)', { a: 1 }), { transport: withoutPut, gated: true }],
  ['put, no options', (c) => c.put('/EntityDefinitions(1)/Attributes(2)', { MaxLength: 10 })],
  ['postBatch', (c) => c.postBatch('--b\r\n\r\n--b--', 'b', { headers: { Prefer: 'odata.continue-on-error' } })],
  ['postBatch, solution-less', (c) => c.withoutSolution().postBatch('--b\r\n\r\n--b--', 'b')],
  ['patchRaw', (c) => c.patchRaw('/webresourceset(1)/content', new Uint8Array([9, 8]), { headers: { 'Content-Type': 'application/octet-stream' } })],
  ['patchRaw, solution-less', (c) => c.withoutSolution().patchRaw('/webresourceset(1)/content', new Uint8Array([7]))],
  ['a non-ASCII body', (c) => c.post('/accounts', { name: 'Ünïcødé — 名前' })],
  ['an empty object body', (c) => c.patch('/accounts(1)', {})],
  ['withoutSolution twice', (c) => c.withoutSolution().withoutSolution().post('/accounts', { a: 1 })],
  ['delete, options with an unknown key', (c) => c.delete('/accounts(1)', { a: 1, headers: { 'If-Match': '*' } })],
  ['patch, headers with lower-case names', (c) => c.patch('/accounts(1)', { a: 1 }, { headers: { 'if-match': '*', prefer: 'return=representation' } })],
  ['a write whose transport throws in the caller\'s turn', (c) => c.post('/accounts', { a: 1 }), { transport: throwingPost }],
];

// The URL builder, on what a caller could hand it.
const API_URLS = ['accounts', '/accounts', '', '//accounts', '/accounts#x', 'accounts\n'];

async function moreOf(client) {
  const sdk = makeSdk(recordingTransport([]), { solutionUniqueName: 'ContosoCore' });
  const apiUrl = API_URLS.map((text) => client(sdk).apiUrl(text));
  await sdk.dispose();
  return { continuations: await rowsOf(client, CONTINUATIONS), refused: await rowsOf(client, REFUSED), extras: await rowsOf(client, EXTRAS), apiUrl };
}

const raw = (sdk) => sdk.dataverse;

// The pinned trails, recorded from the raw client before the engine moved to the SDK's request call. Written only when
// MODEL_APPS_RECORD_WIRE_PIN=1 is set (never by a test run); a test compares the current trail with it.
const FIXTURE = path.join(__dirname, 'fixtures', 'dataverse-request-wire.json');
const pinned = () => JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));

async function trailsOf(client) {
  return {
    solution: await trailOf(client, { solution: 'ContosoCore' }),
    none: await trailOf(client, {}),
    viewed: await trailOf(client, { solution: 'ContosoCore', viewed: true }),
    failures: await failuresOf(client),
    gated: await gatedOf(client),
    // Added later, recorded from the raw client of the code before the move as the rows above were: continuations, the requests
    // the SDK's request call refuses before sending, and the members the first rows left out.
    ...await moreOf(client),
  };
}

test('every call kind of the raw client reaches the transport as pinned', { skip }, async () => {
  const got = await trailsOf(raw);
  if (process.env.MODEL_APPS_RECORD_WIRE_PIN === '1') fs.writeFileSync(FIXTURE, `${JSON.stringify(got, null, 1)}\n`);
  assert.deepEqual(got, pinned());
});

test('the SDK\'s request call, through the engine\'s request seam, sends every call kind as the raw client did', { skip }, async () => {
  const { requestClientOf } = require('../transport/dataverse-requests.js');
  assert.deepEqual(await trailsOf(requestClientOf), pinned());
});

test('a holder without a request port answers its own raw client', () => {
  const { requestClientOf } = require('../transport/dataverse-requests.js');
  const dataverse = { get: () => {} };
  assert.equal(requestClientOf({ dataverse }), dataverse);
  assert.equal(requestClientOf(undefined), undefined);
  if (!skip) { const sdk = makeSdk(recordingTransport([])); assert.notEqual(requestClientOf(sdk), sdk.dataverse); assert.equal(typeof requestClientOf(sdk).get, 'function'); }
});

// A reader that keys what it proved on its client finds it again: one request client per SDK, as there was one raw client.
test('an SDK answers one request client, and one plain client below it', { skip }, () => {
  const { requestClientOf } = require('../transport/dataverse-requests.js');
  const sdk = makeSdk(recordingTransport([]), { solutionUniqueName: 'S' });
  assert.equal(requestClientOf(sdk), requestClientOf(sdk));
  assert.equal(requestClientOf(sdk).withoutSolution(), requestClientOf(sdk).withoutSolution());
  assert.notEqual(requestClientOf(sdk).withoutSolution(), requestClientOf(sdk));
  assert.notEqual(requestClientOf(makeSdk(recordingTransport([]), { solutionUniqueName: 'S' })), requestClientOf(sdk));
});

// An empty solution name sends no solution header on either client, and the raw client's `withoutSolution()` still answers a
// client whose name is `undefined`, not the same client with ''.
test('an empty solution name: withoutSolution answers a client without a name, as the raw client did', { skip }, () => {
  const { requestClientOf } = require('../transport/dataverse-requests.js');
  const sdk = makeSdk(recordingTransport([]), { solutionUniqueName: '' });
  const facts = (client) => ({ name: client.solutionName, unique: client.solutionUniqueName, same: client.withoutSolution() === client });
  assert.deepEqual(facts(requestClientOf(sdk).withoutSolution()), facts(raw(sdk).withoutSolution()));
  assert.deepEqual(facts(requestClientOf(sdk)), facts(raw(sdk)));
  assert.notEqual(requestClientOf(sdk).withoutSolution(), requestClientOf(sdk));
});

module.exports = { trailsOf, pinned };
