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

module.exports = { trailsOf, pinned };
