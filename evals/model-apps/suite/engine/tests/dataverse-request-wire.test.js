'use strict'; // @test area=engine-core layer=recorded kind=golden
// THE WIRE OF THE ENGINE'S DATAVERSE REQUESTS, PINNED: every kind of call the engine makes on the build SDK's raw Dataverse client
// (`sdk.dataverse`: get, getAbsolute, post, patch, put, delete, withoutSolution, apiUrl), driven through the compat facade over the
// real SDK bundle and a recording transport. Each transport call is recorded as the request leaves the SDK — verb, URL, every header in
// order, the body, the request-scope facet it carries, and the call entry it was opened under — and so is every error (code, status,
// URL, message). The trail is compared with the one recorded from the code before the engine moved to the SDK's own request call, so
// a request that changes in any of those fails here, before it reaches a recorder of whole command lines.
const { PLUGIN_ROOT } = require('../../scripts/tests/helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createMakerSdkFactory } = require('../../../../../plugins/model-apps/engine/transport/sdk-facade.js');
const { withRequestScope, facetOf } = require('../../../../../plugins/model-apps/engine/context/request-scope.js');
const { memoryStorage } = require('./helpers/strict-sdk-realms.js');

const VENDOR = path.join(PLUGIN_ROOT, 'scripts', 'vendor');
const SDK_NODE_PATH = path.join(VENDOR, 'cds-maker-sdk.node.cjs');
// Node adapters first: they install what the hosted core needs at load, then the core.
const SDK_CORE = fs.existsSync(SDK_NODE_PATH) ? (require(SDK_NODE_PATH), require(path.join(VENDOR, 'cds-maker-sdk.core.cjs'))) : null;
const skip = SDK_CORE ? false : 'the SDK bundle is not vendored';

const ORG = 'https://contoso.crm.dynamics.com';
const FACET = 'wirePin';

// A transport that records each call as it is made and answers 200 (with `answers(url)`'s body when it has one), or fails a URL
// the case names.
function recordingTransport(trail, { failing = () => false, answers = () => undefined } = {}) {
  const record = (verb, url, body, options) => {
    const headers = options && options.headers ? Object.entries(options.headers) : null;
    const bodyText = body === undefined ? null : body instanceof Uint8Array ? `bytes:${Buffer.from(body).toString('hex')}` : JSON.stringify(body);
    trail.push({ verb, url, optionKeys: options ? Object.keys(options) : null, headers, body: bodyText === null ? null : crypto.createHash('sha256').update(bodyText).digest('hex').slice(0, 16), facet: facetOf(options, FACET) ?? null });
  };
  const answer = (url) => (failing(url) ? Promise.reject(new Error(`socket closed at ${url}`)) : Promise.resolve({ status: 200, headers: {}, body: answers(url) ?? { value: [] } }));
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
  const createMakerSdk = createMakerSdkFactory(SDK_CORE, { parseUrl: (text) => new URL(text) });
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
  // An options object without headers: the raw client handed it to the transport as it was (`{}`), where the SDK's request call
  // hands the transport no options at all. A read-only session's reader hands its own copy of the caller's options this way.
  ['get, an empty options object', (c) => c.get('/accounts', {})],
  ['get metadata, an empty options object', (c) => c.get('/EntityDefinitions', {})],
  ['post, an empty options object', (c) => c.post('/accounts', { a: 1 }, {})],
  ['post, an empty options object, solution-less', (c) => c.withoutSolution().post('/accounts', { a: 1 }, {})],
  ['patch, headers undefined, solution-less', (c) => c.withoutSolution().patch('/accounts(1)', { a: 1 }, { headers: undefined })],
  ['delete, an empty options object, solution-less, gated', (c) => c.withoutSolution().delete('/accounts(1)', {}), { gated: true }],
];

// The URL builder, on what a caller could hand it: '/' is how the command-state listing (scripts/list-command-states.js) asks
// for the API root, and the app list's bound-function path is what its error names (managed/app-components.js collectionRows).
const APPS_PATH = '/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appmoduleid,name,uniquename,description,componentstate';
const API_URLS = ['accounts', '/accounts', '', '//accounts', '/accounts#x', 'accounts\n', '/', APPS_PATH];

// RAW SHAPES: the command-line callers that read through the SDK's client, each call written out here as a literal input of the
// shape the caller makes (one argument, no options) — not driven through the caller itself: the app list (scripts/apps.js: the
// saved layer through a bound function, the published layer, a continuation of either, one app by name) over a solution-less
// SDK, and the configuration verify's read shapes (an exact-id row, a namesake query with its literal percent-encoded, a member
// table's component type). Eight answer 200; three meet a failing transport (the saved layer, a continuation, the exact row).
// What the protected verify's producer actually sends is pinned by PRODUCERS below.
const failingTransport = (trail) => recordingTransport(trail, { failing: () => true });
const APPS_NEXT = `${ORG}/api/data/v9.0/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appmoduleid,name&$skiptoken=%3Ccookie%20page%3D%222%22%2F%3E`;
const ROW_READ = '/customapis(00000000-0000-0000-0000-000000000003)?$select=customapiid,uniquename,name,displayname';
const CALLERS = [
  ['app list: the saved layer (a bound function)', (c) => c.get(APPS_PATH), { solution: null }],
  ['app list: the saved layer of one app', (c) => c.get(`${APPS_PATH}&$filter=uniquename eq 'contoso_sales''s app'`), { solution: null }],
  ['app list: the published layer', (c) => c.get('/appmodules?$select=appmoduleid'), { solution: null }],
  ['app list: a next page of the bound function', (c) => c.getAbsolute(APPS_NEXT), { solution: null }],
  ['app list: the saved layer, the transport fails', (c) => c.get(APPS_PATH), { solution: null, transport: failingTransport }],
  ['app list: a next page, the transport fails', (c) => c.getAbsolute(APPS_NEXT), { solution: null, transport: failingTransport }],
  ['configuration verify: an exact-id row', (c) => c.get(ROW_READ)],
  ['configuration verify: an exact-id row, solution-less', (c) => c.get(ROW_READ), { solution: null }],
  ['configuration verify: a namesake query', (c) => c.get(`/customapis?$select=customapiid,uniquename&$filter=uniquename eq '${encodeURIComponent("contoso_Do It's")}'`)],
  ['configuration verify: a component type', (c) => c.get("/EntityDefinitions(LogicalName='customapi')?$select=ObjectTypeCode")],
  ['configuration verify: an exact-id row, the transport fails', (c) => c.get(ROW_READ), { transport: failingTransport }],
];

// PRODUCER CALLS: the protected verify's own producer, driven as scripts/host/verify-node.js drives it — protectedVerifyPort
// (engine/features/configuration/configuration-protected.js, made as host/configuration-protected.js makes it) over
// `client(sdk)` for a spec under configurationIdentity "stable-v1" and a binding store
// that holds each item at the ids its declaration derives — so every URL is the one the producer builds: the member tables'
// component types, readConfigurationRow's full projection of the root, each bound child's exact read (a Custom API's request
// parameter and response property), and for a duplicate rule its judged child graph (the filtered collection of its
// conditions). A small answering transport hands back the bound rows, so the producer reads to its end; a changed projection or
// a read added, dropped or reordered is red here, and so is a changed answer.
const PRODUCER_SPEC = Object.freeze({
  configurationIdentity: 'stable-v1',
  customApis: [{ uniqueName: 'contoso_Calc', isFunction: true, requestParameters: [{ uniqueName: 'A', type: 'integer' }], responseProperties: [{ uniqueName: 'R', type: 'string' }] }],
  duplicateDetectionRules: [{ key: 'email', name: 'Same email', entity: 'contact', conditions: [{ key: 'e', column: 'emailaddress1', match: 'exact' }] }],
});
// The ids planOf derives from that declaration (the binding store holds them; the answering rows carry them).
const CALC = '7a5aa7ef-4693-5b3f-b296-a2519dd9ee1d';
const CALC_A = '10c9e798-5791-512b-8829-8050875b36cd';
const CALC_R = 'a5d7e0d8-3fab-529a-a6df-d50baef1a517';
const EMAIL = 'e18f2a99-fe78-5a19-b0af-6b15e781304d';
const EMAIL_E = 'c604f0b8-24c5-5e0e-b833-c6b3fea33d1c';
// The bound rows as Dataverse answers them, each equal to what the declaration expects.
const BOUND_ROWS = Object.freeze({
  [CALC]: { customapiid: CALC, uniquename: 'contoso_Calc', name: 'contoso_Calc', displayname: 'contoso_Calc', description: 'contoso_Calc', bindingtype: 0, boundentitylogicalname: null, isfunction: true, isprivate: false, allowedcustomprocessingsteptype: 0, workflowsdkstepenabled: false, executeprivilegename: null, _plugintypeid_value: null },
  [CALC_A]: { customapirequestparameterid: CALC_A, uniquename: 'A', name: 'contoso_Calc.A', displayname: 'A', description: 'A', type: 7, logicalentityname: null, isoptional: false, _customapiid_value: CALC },
  [CALC_R]: { customapiresponsepropertyid: CALC_R, uniquename: 'R', name: 'contoso_Calc.R', displayname: 'R', description: 'R', type: 10, logicalentityname: null, _customapiid_value: CALC },
  [EMAIL]: { duplicateruleid: EMAIL, name: 'Same email', description: null, baseentityname: 'contact', matchingentityname: 'contact', iscasesensitive: false, excludeinactiverecords: false, statecode: 1, statuscode: 2 },
  [EMAIL_E]: { duplicateruleconditionid: EMAIL_E, baseattributename: 'emailaddress1', matchingattributename: 'emailaddress1', operatorcode: 0, operatorparam: null, ignoreblankvalues: false, _regardingobjectid_value: EMAIL },
});
const PRODUCER_STORE = Object.freeze({
  groups: [
    { family: 'customApi', key: 'contoso_calc', generation: 1, records: [{ kind: 'customApi', key: 'contoso_calc', id: CALC }, { kind: 'customApiRequestParameter', key: '["contoso_calc","request:a"]', id: CALC_A }, { kind: 'customApiResponseProperty', key: '["contoso_calc","response:r"]', id: CALC_R }] },
    { family: 'duplicateRule', key: 'email', generation: 1, records: [{ kind: 'duplicateRule', key: 'email', id: EMAIL }, { kind: 'duplicateRuleCondition', key: '["email","e"]', id: EMAIL_E }] },
  ],
  pending: [],
  invalid: [],
});
// Answers, by the URL the producer sent:
//   .../customapis(<id>)?$select=...                          -> that bound row, with a row version
//   .../EntityDefinitions(LogicalName='customapi')?$select=... -> { ObjectTypeCode }
//   ...?$select=...&$filter=_regardingobjectid_value eq <id>  -> { value: [the bound rows under that parent] }
function boundAnswers(url) {
  const u = new URL(url);
  const exact = /\/[a-z]+\(([0-9a-f-]{36})\)$/.exec(u.pathname);
  if (exact && BOUND_ROWS[exact[1]]) return { '@odata.etag': 'W/"1"', ...BOUND_ROWS[exact[1]] };
  const table = /EntityDefinitions\(LogicalName='([a-z]+)'\)/.exec(decodeURIComponent(u.pathname));
  if (table) return { ObjectTypeCode: 10000 + table[1].length };
  const under = /^(_[a-z]+_value) eq ([0-9a-f-]{36})$/.exec(u.searchParams.get('$filter') || '');
  if (under) return { value: Object.values(BOUND_ROWS).filter((row) => row[under[1]] === under[2]) };
  return undefined;
}
const PRODUCERS = [
  ['protected verify: a Custom API with a request parameter and a response property', 'customApi', 'contoso_Calc', {}],
  ['protected verify: a duplicate rule with one condition', 'duplicateRule', 'email', {}],
  ['protected verify: a Custom API, its row read fails', 'customApi', 'contoso_Calc', { failing: (url) => url.includes('/customapis(') }],
];
// The engine's producer made over the parts scripts/host/configuration-protected.js hands it, each taken as that module takes
// it, except the two the verify port never reaches (the Node wait, the copy memory): an engine test may not load a Node host
// adapter, and the host module's wait is one. A part the verify did reach would throw here, not wait.
function protectedVerifyPortOf() {
  const { createConfigurationProtected } = require('../../../../../plugins/model-apps/engine/features/configuration/configuration-protected.js');
  const host = (file) => require(`../../../../../plugins/model-apps/scripts/host/${file}`);
  const sets = host('configuration-protected-sets.js');
  const unreached = (name) => () => { throw new Error(`the protected verify reached ${name}`); };
  return createConfigurationProtected({
    bindings: host('configuration-create-bindings.js'),
    entrance: host('configuration-value-entrance.js'),
    artifacts: host('configuration-artifacts.js'),
    defaultApprovalToken: (...args) => host('managed-create-context.js').defaultApprovalToken(...args),
    attemptProvenUnsent: (...args) => host('managed-bindings.js').attemptProvenUnsent(...args),
    withConfigurationWriteView: (...args) => host('configuration-transport.js').withConfigurationWriteView(...args),
    pendingCode: host('managed-bindings.js').CODES.pending,
    setThroughPort: (...args) => sets.setThroughPort(...args),
    portSetRefusal: (...args) => sets.portSetRefusal(...args),
    sealOperationSeam: (...args) => sets.sealOperationSeam(...args),
    leaseBindingsOf: (...args) => sets.leaseBindingsOf(...args),
    sealLeasePorts: (...args) => sets.sealLeasePorts(...args),
    portValuePair: (...args) => sets.portValuePair(...args),
    portCheckedAnswer: (...args) => sets.portCheckedAnswer(...args),
    wait: unreached('the wait'),
    copyMemory: unreached('the copy memory'),
  }).protectedVerifyPort;
}
async function producersOf(client) {
  const protectedVerifyPort = protectedVerifyPortOf();
  const out = {};
  for (const [name, kind, key, options] of PRODUCERS) {
    const trail = [];
    const sdk = makeSdk(recordingTransport(trail, { answers: boundAnswers, ...options }), { solutionUniqueName: 'ContosoCore' });
    const port = protectedVerifyPort({ spec: PRODUCER_SPEC, manifest: PRODUCER_STORE, dataverse: client(sdk), solution: 'ContosoCore' });
    const answer = await port.resolve({ kind, key }).then((found) => ({ found }), (e) => ({ error: { code: e.code ?? null, message: e.message } }));
    await sdk.dispose();
    out[name] = { trail, answer };
  }
  return out;
}

async function moreOf(client) {
  const sdk = makeSdk(recordingTransport([]), { solutionUniqueName: 'ContosoCore' });
  const apiUrl = API_URLS.map((text) => client(sdk).apiUrl(text));
  await sdk.dispose();
  const plain = makeSdk(recordingTransport([]));
  const apiUrlSolutionless = ['/', APPS_PATH].map((text) => client(plain).apiUrl(text));
  await plain.dispose();
  return { continuations: await rowsOf(client, CONTINUATIONS), refused: await rowsOf(client, REFUSED), extras: await rowsOf(client, EXTRAS), apiUrl, apiUrlSolutionless, callers: await rowsOf(client, CALLERS), producers: await producersOf(client) };
}

const raw = (sdk) => sdk.dataverse;

// The pinned trails, recorded from the raw client before the engine moved to the SDK's request call. Written only when
// MODEL_APPS_RECORD_WIRE_PIN=1 is set (never by a test run); a test compares the current trail with it.
const FIXTURE = path.join(__dirname, 'fixtures', 'dataverse-request-wire.json');
const { withoutLeadQuery } = require('../../scripts/tests/helpers/lead-query.js');
const pinned = () => withoutLeadQuery(JSON.parse(fs.readFileSync(FIXTURE, 'utf8')));

async function trailsOf(client) {
  return {
    solution: await trailOf(client, { solution: 'ContosoCore' }),
    none: await trailOf(client, {}),
    viewed: await trailOf(client, { solution: 'ContosoCore', viewed: true }),
    failures: await failuresOf(client),
    gated: await gatedOf(client),
    // Added later, recorded from the raw client of the code before the move as the rows above were: continuations, the requests
    // the SDK's request call refuses before sending, the members the first rows left out, and the protected verify's producer.
    ...await moreOf(client),
  };
}

test('every call kind of the raw client reaches the transport as pinned', { skip }, async () => {
  const got = await trailsOf(raw);
  if (process.env.MODEL_APPS_RECORD_WIRE_PIN === '1') fs.writeFileSync(FIXTURE, `${JSON.stringify(got, null, 1)}\n`);
  assert.deepEqual(got, pinned());
});

test('the SDK\'s request call, through the engine\'s request seam, sends every call kind as the raw client did', { skip }, async () => {
  const { requestClientOf } = require('../../../../../plugins/model-apps/engine/transport/dataverse-requests.js');
  assert.deepEqual(await trailsOf(requestClientOf), pinned());
});

test('a holder without a request port answers its own raw client', () => {
  const { requestClientOf } = require('../../../../../plugins/model-apps/engine/transport/dataverse-requests.js');
  const dataverse = { get: () => {} };
  assert.equal(requestClientOf({ dataverse }), dataverse);
  assert.equal(requestClientOf(undefined), undefined);
  if (!skip) { const sdk = makeSdk(recordingTransport([])); assert.notEqual(requestClientOf(sdk), sdk.dataverse); assert.equal(typeof requestClientOf(sdk).get, 'function'); }
});

// A reader that keys what it proved on its client finds it again: one request client per SDK, as there was one raw client.
test('an SDK answers one request client, and one plain client below it', { skip }, () => {
  const { requestClientOf } = require('../../../../../plugins/model-apps/engine/transport/dataverse-requests.js');
  const sdk = makeSdk(recordingTransport([]), { solutionUniqueName: 'S' });
  assert.equal(requestClientOf(sdk), requestClientOf(sdk));
  assert.equal(requestClientOf(sdk).withoutSolution(), requestClientOf(sdk).withoutSolution());
  assert.notEqual(requestClientOf(sdk).withoutSolution(), requestClientOf(sdk));
  assert.notEqual(requestClientOf(makeSdk(recordingTransport([]), { solutionUniqueName: 'S' })), requestClientOf(sdk));
});

// An empty solution name sends no solution header on either client, and the raw client's `withoutSolution()` still answers a
// client whose name is `undefined`, not the same client with ''.
test('an empty solution name: withoutSolution answers a client without a name, as the raw client did', { skip }, () => {
  const { requestClientOf } = require('../../../../../plugins/model-apps/engine/transport/dataverse-requests.js');
  const sdk = makeSdk(recordingTransport([]), { solutionUniqueName: '' });
  const facts = (client) => ({ name: client.solutionName, unique: client.solutionUniqueName, same: client.withoutSolution() === client });
  assert.deepEqual(facts(requestClientOf(sdk).withoutSolution()), facts(raw(sdk).withoutSolution()));
  assert.deepEqual(facts(requestClientOf(sdk)), facts(raw(sdk)));
  assert.notEqual(requestClientOf(sdk).withoutSolution(), requestClientOf(sdk));
});

// A READ-ONLY SESSION'S READER (transport/read-only-session.js readOnlyFacade): the narrowed client a read-only run is handed —
// `get`, `getAbsolute`, `apiUrl` and `chain()` — bound from the SDK it is made over and, with logical calls, from each call's own
// view. Its rows were recorded from the code before the reader moved to the SDK's request call, as the rows above were: what the
// transport saw, the doors and logical calls each read was opened and ended in, the answer the reader handed back, and each refusal.
const PAGE_TWO = `${ORG}/api/data/v9.0/accounts?$select=name&$skiptoken=%3Ccookie%20page%3D%222%22%2F%3E`;
// A transport that answers a first page with a link to a second, and the second with none.
const pagingTransport = (trail) => {
  const t = recordingTransport(trail);
  return { ...t, get: (url, options) => t.get(url, options).then(() => ({ status: 200, headers: { 'content-type': 'application/json' }, body: url.includes('skiptoken') ? { value: [{ name: 'b' }] } : { value: [{ name: 'a' }], '@odata.nextLink': PAGE_TWO } })) };
};
const READER_ROWS = [
  ['get, plain', (r) => r.get('/accounts?$select=name&$filter=name%20eq%20%27a%27')],
  ['get, metadata', (r) => r.get("/EntityDefinitions(LogicalName='account')/Attributes?$select=LogicalName")],
  ['get with Prefer', (r) => r.get('/RelationshipDefinitions?$select=SchemaName', { headers: { Prefer: 'odata.include-annotations="*"' } })],
  ['get, page size', (r) => r.get('/savedqueries?$select=name', { headers: { Prefer: 'odata.maxpagesize=50' } })],
  ['get, scoped', (r) => r.get('/workflows?$select=name', withRequestScope({}, { [FACET]: 'read' }))],
  ['get, a "#" in the path', (r) => r.get(`${LOOKUP}#east.js%27`)],
  ['get, the caller\'s Consistency', (r) => r.get('/accounts', { headers: { Consistency: 'Eventual' } })],
  ['getAbsolute, next page', (r) => r.getAbsolute(PAGE_TWO)],
  ['getAbsolute, an explicit default port', (r) => r.getAbsolute(`${ORG}:443${NEXT}`)],
  ['getAbsolute, another origin (refused)', (r) => r.getAbsolute(`https://fabrikam.example.org${NEXT}`)],
  ['getAbsolute, malformed (refused)', (r) => r.getAbsolute('not a url')],
  ['apiUrl', (r) => r.apiUrl('accounts')],
  ['a write is no member', (r) => typeof r.post],
  ['chain: two pages', async (r) => { const c = r.chain(); const one = await c.get('/accounts?$select=name'); const two = await c.getAbsolute(one.body['@odata.nextLink']); return [one, two, c.apiUrl('/accounts')]; }, { transport: pagingTransport }],
  ['two pages, not chained', async (r) => { const one = await r.get('/accounts?$select=name'); return [one, await r.getAbsolute(one.body['@odata.nextLink'])]; }, { transport: pagingTransport }],
];
const readerError = (code, message) => Object.assign(new Error(message), { code });

// One reader row on a fresh SDK: without logical calls (`calls` null: every read through the SDK itself), or with them (each read
// opened as a logical call whose SDK is a view of its own, as the session root's are), on a gated SDK or not.
async function readerRowOf(call, { transport = recordingTransport, calls = false, gated = false } = {}) {
  const { readOnlyFacade } = require('../../../../../plugins/model-apps/engine/transport/read-only-session.js');
  const trail = [];
  const events = [];
  const entry = {
    open(verb) {
      events.push(`open ${verb}`);
      return { send: (fn) => { events.push('send'); return fn(); }, close: () => events.push('close') };
    },
  };
  const sdk = makeSdk(transport(trail), { solutionUniqueName: 'ContosoCore', ...(gated ? { callEntryOf: () => entry } : {}) });
  const viewOf = () => sdk.withTransport((t) => ({ ...t, get: (...a) => { events.push('view get'); return t.get(...a); } }));
  let n = 0;
  const logical = calls ? { open: () => { const id = n += 1; events.push(`call ${id}`); return { sdk: viewOf(), end: (verdict) => events.push(`end ${id} ${verdict}`) }; } } : null;
  const { facade, settled } = readOnlyFacade(calls ? viewOf() : sdk, { makeError: readerError, calls: logical });
  let thrown = null;
  let answer;
  try { answer = call(facade.dataverse); } catch (e) { thrown = e; }
  let value = null;
  const error = thrown || await Promise.resolve(answer).then((v) => { value = v; return null; }, (e) => e);
  await settled();
  await sdk.dispose();
  return { trail, events, answer: value === undefined ? null : JSON.parse(JSON.stringify(value)), error: errorOf(error), synchronous: thrown !== null };
}

async function readerTrails() {
  const out = {};
  for (const [mode, options] of [['plain', {}], ['logical calls', { calls: true }], ['logical calls, gated', { calls: true, gated: true }]]) {
    out[mode] = {};
    for (const [name, call, extra] of READER_ROWS) out[mode][name] = await readerRowOf(call, { ...options, ...extra });
  }
  return out;
}

const READER_FIXTURE = path.join(__dirname, 'fixtures', 'dataverse-request-wire-read-only.json');

test('a read-only session\'s reader reaches the transport as pinned', { skip }, async () => {
  const got = await readerTrails();
  if (process.env.MODEL_APPS_RECORD_WIRE_PIN === '1') fs.writeFileSync(READER_FIXTURE, `${JSON.stringify(got, null, 1)}\n`);
  assert.deepEqual(got, JSON.parse(fs.readFileSync(READER_FIXTURE, 'utf8')));
});

module.exports = { trailsOf, pinned };
