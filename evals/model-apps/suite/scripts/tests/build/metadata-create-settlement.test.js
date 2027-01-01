'use strict'; // @test area=build layer=root kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// A metadata create whose answer is uncertain (engine/features/tables/lost-table-read-back.js, entity-provision.js): the create of a table, of
// a column on its own, of a Customer column, of a relationship, or the change set that creates a new table's ordinary columns, sent once and
// then answered in a way that says nothing of whether it ran - the answer lost before its headers, cut off after a success status, a timeout
// after the request was handed over, or a 500/503 from the service or a gateway. The build reads the intended metadata by its key; it goes on
// only when the required identities match, and otherwise stops without sending that create again in this run.
//
// The cases run the data-model phase (provisionDataModel) over the REAL vendored SDK, the plugin's own HTTP client and the stateful fake
// Dataverse the lifecycle tests share, with a seam in front of the fake's transport: a create is `land`ed (the fake applies it, then the
// answer is replaced) or dropped (only the answer is given), and a read can be answered instead of the fake. A second POST of the same create
// would succeed at the fake, so every count below is the count of physical sends. A whole build is run where its own retry is what is
// pinned, and the standalone `provision-entities.js --apply` where a fresh process is.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { authorizedDecisionGraph } = require('../helpers/authorized-decision-graph.js');
// Bound with `let`: a decision control (`decision`, below) rebinds them to the authorized graph's copies for its body, and back after it.
let { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');
let { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
let { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
let { makeRunner, provisionDataModel, provisionSolution } = require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js');
let { causeChain, lostWriteStopped } = require('../../../../../../plugins/model-apps/engine/transport/write-outcome.js');
let { stampAnswerEvidence } = require('../../../../../../plugins/model-apps/engine/transport/answer-evidence.js');
let lrb = require('../../../../../../plugins/model-apps/engine/features/tables/lost-table-read-back.js');
let drq = require('../../../../../../plugins/model-apps/engine/transport/dataverse-requests.js');

// --- decision controls -----------------------------------------------------------------------------------------------------------------------------------
// The phase, the session and the library module are driven here directly, so they hold no write permission (engine/transport/write-outcome.js):
// only a stock apply composition mints one, and without it every failed change set is settled by reading its columns by key. A test that pins
// what the build decides once it MAY fall back (one column at a time, one read of the columns, the change set sent again after the table's lag)
// is a decision control: its body runs over the authorized graph (helpers/authorized-decision-graph.js), a fresh copy of the plugin in which only
// that verdict says yes. Every other test - the unauthorized outcome, a host's client, the stock routes - runs over the plugin as it is. That the
// stock routes do fall back is shown through them, below ("through each stock apply root").
const GRAPH = authorizedDecisionGraph();
const PLUGIN = path.resolve(PLUGIN_ROOT);
const own = (...rel) => path.join(PLUGIN, ...rel);
async function authorized(body) {
  const normal = { createLifecycleHarness, createAzHttpClient, createMakerSdk, createNodeWorkspaceStorage, makeRunner, provisionDataModel, provisionSolution, causeChain, lostWriteStopped, stampAnswerEvidence, lrb, drq };
  return GRAPH.run(async (load) => {
    ({ createLifecycleHarness } = load(path.join(SORTED_TESTS_DIR, 'helpers', 'lifecycle-harness.js')));
    ({ createAzHttpClient } = load(own('scripts', 'host', 'sdk-http-client.js')));
    ({ createMakerSdk, createNodeWorkspaceStorage } = load(own('scripts', 'host', 'maker-sdk.js')));
    ({ makeRunner, provisionDataModel, provisionSolution } = load(own('scripts', 'host', 'entity-provision.js')));
    ({ causeChain, lostWriteStopped } = load(own('engine', 'transport', 'write-outcome.js')));
    ({ stampAnswerEvidence } = load(own('engine', 'transport', 'answer-evidence.js')));
    lrb = load(own('engine', 'features', 'tables', 'lost-table-read-back.js'));
    drq = load(own('engine', 'transport', 'dataverse-requests.js'));
    try {
      return await body();
    } finally {
      ({ createLifecycleHarness, createAzHttpClient, createMakerSdk, createNodeWorkspaceStorage, makeRunner, provisionDataModel, provisionSolution, causeChain, lostWriteStopped, stampAnswerEvidence, lrb, drq } = normal);
    }
  });
}
const decision = (name, ...rest) => { const body = rest.pop(); return test(name, ...rest, (...args) => authorized(() => body(...args))); };

const SOLUTION = 'ContosoSettle';
// A token long enough for the client's scrubber, never sent anywhere: the transport is the fake.
const TOKEN = 'metadata-create-settlement-token-0123';
const TABLE = 'contoso_ticket';
const REL = 'contoso_parent_ticket';
const NN = 'contoso_parent_ticket_nn';

// --- the answers -----------------------------------------------------------------------------------------------------------------------------------------
const json = (statusCode, body) => ({ statusCode, headers: { 'content-type': 'application/json; odata.metadata=minimal' }, body: JSON.stringify(body) });
const FAULTS = {
  // The connection reset before any byte of the answer, as Node's https reports it.
  lost: () => ({ error: 'socket hang up', code: 'ECONNRESET' }),
  // A success status, then the body cut off.
  cut: () => ({ statusCode: 200, headers: { 'content-type': 'application/json' }, incompleteResponse: true, error: 'aborted' }),
  // The client's own timeout, after the request was handed over.
  timeout: () => ({ error: 'Request timed out after 300000ms', code: 'ETIMEDOUT' }),
  s503: () => json(503, { error: { code: '0x80040216', message: 'Service unavailable' } }),
  s500: () => json(500, { error: { code: '0x80040216', message: 'An unexpected error occurred.' } }),
};
const notFound = (what) => json(404, { error: { code: '0x80060888', message: `Could not find ${what}` } });
const refusedWith = (code, message) => json(400, { error: { code, message } });
// A change set refused as a whole, its refusal in its first part:
// See: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/execute-batch-operations-using-web-api#handling-errors
const batchRefused = (error) => ({
  statusCode: 400,
  headers: { 'content-type': 'multipart/mixed; boundary=batchresponse_s' },
  body: ['--batchresponse_s', 'Content-Type: multipart/mixed; boundary=changesetresponse_s', '',
    '--changesetresponse_s', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', 'Content-ID: 1', '',
    'HTTP/1.1 400 Bad Request', 'OData-Version: 4.0', 'Content-Type: application/json; odata.metadata=minimal', '',
    JSON.stringify({ error }), '--changesetresponse_s--', '--batchresponse_s--', ''].join('\r\n'),
});

// --- the requests ----------------------------------------------------------------------------------------------------------------------------------------
const bodyOf = (req) => { try { return JSON.parse(req.body); } catch { return {}; } };
const isTablePost = (name) => (where, req) => where === '/EntityDefinitions' && bodyOf(req).SchemaName === name;
const isBatch = (where) => where === '/$batch';
const isColumnPost = (table, column) => (where, req) => where === `/EntityDefinitions(LogicalName='${table}')/Attributes` && (!column || bodyOf(req).SchemaName === column);
const isCustomerPost = (where) => where === '/CreateCustomerRelationships';
const isRelPost = (schema) => (where, req) => where === '/RelationshipDefinitions' && bodyOf(req).SchemaName === schema;
// The keyed reads the settlement makes, e.g.
//   GET /EntityDefinitions(LogicalName='contoso_ticket')/Attributes(LogicalName='contoso_size')?$select=MetadataId,LogicalName,SchemaName,AttributeTypeName
//   GET /RelationshipDefinitions(SchemaName='contoso_parent_ticket')?$select=MetadataId,SchemaName,RelationshipType
const isTableRead = (name) => (where) => where.startsWith(`/EntityDefinitions(LogicalName='${name}')?$select=`) && !where.includes('$expand');
const isColumnKeyRead = (table, column) => (where) => where.startsWith(`/EntityDefinitions(LogicalName='${table}')/Attributes(LogicalName='${column}')`);
const isColumnsRead = (where) => /^\/EntityDefinitions\([^)]*\)\/Attributes\?\$select=MetadataId,LogicalName$/.test(where);
const isInventory = (table) => (where) => where === `/EntityDefinitions(LogicalName='${table}')/Attributes?$select=LogicalName,RequiredLevel`;
const isRelRead = (schema) => (where) => where.startsWith(`/RelationshipDefinitions(SchemaName='${schema}')`);

// --- the spec --------------------------------------------------------------------------------------------------------------------------------------------
const parent = { schemaName: 'contoso_parent', displayName: 'Parent', pluralName: 'Parents', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] };
const ORDINARY = [{ schemaName: 'contoso_title', displayName: 'Title', type: 'Text' }, { schemaName: 'contoso_size', displayName: 'Size', type: 'Integer' }];
const ticket = (columns = ORDINARY) => ({ schemaName: TABLE, displayName: 'Ticket', pluralName: 'Tickets', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns });
const ONE_TO_MANY = { type: 'OneToMany', schemaName: REL, referenced: 'contoso_parent', referencing: TABLE, lookup: { schemaName: 'contoso_ParentId', displayName: 'Parent' } };
const MANY_TO_MANY = { type: 'ManyToMany', schemaName: NN, entity1: 'contoso_parent', entity2: TABLE };
const specOf = (entities, relationships = []) => ({ solution: { uniqueName: SOLUTION, publisherPrefix: 'contoso' }, app: { name: 'Settle' }, relationships, entities });

// --- the environment -------------------------------------------------------------------------------------------------------------------------------------
// One fake environment, with the solution made (`wrapClient` stands between the SDK and the HTTP client), and the seam: `on(method, matches, answer)` answers what `answer(req, n)` returns for the n-th
// request it matches, and lets the request through when it returns nothing. `land(fault)` applies the request at the fake, then answers `fault`.
// `port(request)` is the socket the HTTP client sends through (the seam itself unless a case puts a real one in front of it), and `getToken`
// the client's credential. hooks are the client's send hooks (engine/transport/send-hooks.js), and sdkOf what makes the SDK over the client:
// the plugin's decorated createMakerSdk unless a case assembles its own.
async function settleEnv({ wrapClient = (c) => c, port = (r) => r, getToken = () => TOKEN, hooks = {}, sdkOf = null } = {}) {
  const org = createLifecycleOrg();
  const wire = [];
  const rules = [];
  const request = async (req) => {
    const url = new URL(req.url);
    const where = decodeURIComponent(url.pathname + url.search).replace(/^\/api\/data\/v9\.\d/, '');
    wire.push({ method: req.method, path: where, body: req.body });
    for (const r of rules) {
      if (r.method !== req.method || !r.matches(where, req)) continue;
      r.hits += 1;
      const answer = await r.answer(req, r.hits);
      if (answer) return answer;
    }
    return org.request(req);
  };
  const on = (method, matches, answer) => { rules.push({ method, matches, answer, hits: 0 }); };
  const land = (fault) => async (req) => { await org.request(req); return fault; };
  const client = wrapClient(createAzHttpClient(org.origin, { getToken, request: port(request), sleep: async () => {}, ...hooks }));
  const sdk = (sdkOf || createMakerSdk)({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('settle-')), instanceUrl: org.origin, httpClient: client, solutionUniqueName: SOLUTION, createRecovery: 'adoptExact' });
  await sdk.initWorkspace();
  await provisionSolution({ sdk, provision: sdk, runner: makeRunner({ emit: () => {}, total: 1 }), solution: { uniqueName: SOLUTION, publisherPrefix: 'contoso' } });
  return { org, wire, on, land, sdk };
}

// Runs the data-model phase once. `onWait` runs at each wait (after it is recorded), so a test can make something visible "a second later".
// `sdk` and `provision` stand in for the session's own where a case wraps them; `createdTables` is shared by two phases of one process.
async function phase(env, spec, { onWait, sdk = env.sdk, provision = env.sdk, createdTables = new Set() } = {}) {
  const warnings = [];
  const waits = [];
  const events = [];
  const mark = env.wire.length;
  let t = 1000000;
  let result = null;
  let error = null;
  try {
    result = await provisionDataModel({
      sdk, provision, runner: makeRunner({ emit: (e) => events.push(e), total: 99 }), spec, apply: true, preResolvedLanguageCode: 1033,
      provisionedLanguages: async () => [1033], sleep: async (ms) => { waits.push(ms); t += ms; if (onWait) await onWait(waits.length); }, now: () => t, random: () => 0,
      warn: (m) => warnings.push(String(m)), createdTables,
    });
  } catch (e) { error = e; }
  return { result, error, warnings, waits, events, createdTables, wire: env.wire.slice(mark) };
}

const sent = (run, method, matches) => run.wire.filter((r) => r.method === method && matches(r.path, r));
const posts = (run, matches) => sent(run, 'POST', matches);
const reads = (run, matches) => sent(run, 'GET', matches);
const writesAfter = (run, req) => run.wire.slice(run.wire.indexOf(req) + 1).filter((r) => r.method !== 'GET');
const stoppedMarked = (run) => causeChain(run.error).some(lostWriteStopped);
const tableOf = (env, logical) => env.org.metadata.tables.get(logical);
const columnIdOf = (env, table, column) => tableOf(env, table).Attributes.get(column).MetadataId;
const idOfRelationship = (env, schema) => {
  const rels = env.org.metadata.relationships;
  const row = rels instanceof Map ? (rels.get(schema) || [...rels.values()].find((r) => r.SchemaName === schema)) : (rels || []).find((r) => r.SchemaName === schema);
  return row && row.MetadataId;
};
// Reworks the fake's own answer to a read: `rework(body)` answers the body to give instead.
const reworked = (env, rework) => async (req) => {
  const res = await env.org.request(req);
  return { ...res, body: JSON.stringify(rework(JSON.parse(res.body))) };
};
const findsGet = (run, re) => run.warnings.some((w) => re.test(w)) || re.test(String(run.error && run.error.message));

// --- the table -------------------------------------------------------------------------------------------------------------------------------------------

for (const fault of ['lost', 'cut', 'timeout', 's503', 's500']) {
  test(`a table create answered ${fault} that landed is read by its key and adopted: one create, found and not counted as created`, async () => {
    const env = await settleEnv();
    env.on('POST', isTablePost(TABLE), (req, n) => (n === 1 ? env.land(FAULTS[fault]())(req) : undefined));
    const run = await phase(env, specOf([ticket([])]));
    assert.equal(run.error, null, run.error && run.error.stack);
    assert.equal(posts(run, isTablePost(TABLE)).length, 1);
    assert.ok(reads(run, isTableRead(TABLE)).some((r) => r.path.includes('MetadataId')), 'the read selects the table\'s id');
    assert.equal(run.result.entities[TABLE].entitySetName, tableOf(env, TABLE).EntitySetName);
    assert.equal(run.createdTables.has(TABLE), false, 'a table found after its create is not one this build is known to have created');
  });

  test(`a table create answered ${fault} that did not land reads as missing three times and stops, marked: the create is not sent again`, async () => {
    const env = await settleEnv();
    env.on('POST', isTablePost(TABLE), (req, n) => (n === 1 ? FAULTS[fault]() : undefined));
    const run = await phase(env, specOf([ticket([])]));
    assert.ok(run.error, 'the phase stops');
    assert.ok(stoppedMarked(run), 'and says the create is not to be sent again');
    assert.equal(posts(run, isTablePost(TABLE)).length, 1);
    assert.deepEqual(run.waits, [1000, 1000]);
    assert.equal(tableOf(env, TABLE), undefined);
    assert.ok(findsGet(run, /GET \/EntityDefinitions\(LogicalName='contoso_ticket'\)/), run.warnings.join('\n'));
  });
}

test('a table create whose answer was lost and whose first read is a 404 is read again a second later and adopted', async () => {
  const env = await settleEnv();
  env.on('POST', isTablePost(TABLE), (req, n) => (n === 1 ? env.land(FAULTS.s503())(req) : undefined));
  env.on('GET', isTableRead(TABLE), (req, n) => (n === 2 ? notFound('contoso_ticket') : undefined));
  const run = await phase(env, specOf([ticket([])]));
  assert.equal(run.error, null, run.error && run.error.stack);
  assert.equal(posts(run, isTablePost(TABLE)).length, 1);
  assert.deepEqual(run.waits, [1000]);
});

test('a table read back under another schema name is not adopted: the build refuses, and sends nothing more', async () => {
  const env = await settleEnv();
  env.on('POST', isTablePost(TABLE), (req, n) => (n === 1 ? env.land(FAULTS.s503())(req) : undefined));
  let creates = 0;
  env.on('GET', isTableRead(TABLE), () => (creates++ > 0 ? json(200, { LogicalName: TABLE, EntitySetName: 'contoso_tickets', SchemaName: 'Contoso_Ticket', MetadataId: '11111111-2222-4333-8444-555555555555' }) : undefined));
  const run = await phase(env, specOf([ticket(ORDINARY)]));
  assert.ok(run.error, 'the phase stops');
  assert.match(run.error.message, /Contoso_Ticket/);
  assert.equal(posts(run, isTablePost(TABLE)).length, 1);
  assert.equal(posts(run, isBatch).length + posts(run, isColumnPost(TABLE)).length, 0, 'no column is created');
});

for (const [label, body] of [['no id', { LogicalName: TABLE, EntitySetName: 'contoso_tickets', SchemaName: TABLE }],
  ['the nil id', { LogicalName: TABLE, EntitySetName: 'contoso_tickets', SchemaName: TABLE, MetadataId: '00000000-0000-0000-0000-000000000000' }],
  ['no entity set name', { LogicalName: TABLE, SchemaName: TABLE, MetadataId: '11111111-2222-4333-8444-555555555555' }]]) {
  test(`a table read back with ${label} proves nothing: the build stops, marked, with the create sent once`, async () => {
    const env = await settleEnv();
    env.on('POST', isTablePost(TABLE), (req, n) => (n === 1 ? env.land(FAULTS.lost())(req) : undefined));
    let seen = 0;
    env.on('GET', isTableRead(TABLE), () => (seen++ > 0 ? json(200, body) : undefined));
    const run = await phase(env, specOf([ticket([])]));
    assert.ok(run.error, 'the phase stops');
    assert.ok(stoppedMarked(run));
    assert.equal(posts(run, isTablePost(TABLE)).length, 1);
  });
}

test('a table whose read-back fails stops at once, the read\'s failure told apart from the create\'s', async () => {
  const env = await settleEnv();
  env.on('POST', isTablePost(TABLE), (req, n) => (n === 1 ? env.land(FAULTS.s503())(req) : undefined));
  let seen = 0;
  env.on('GET', isTableRead(TABLE), () => (seen++ > 0 ? refusedWith('0x80040220', 'Principal user is missing a privilege.') : undefined));
  const run = await phase(env, specOf([ticket([])]));
  assert.ok(run.error, 'the phase stops');
  assert.ok(stoppedMarked(run));
  assert.equal(posts(run, isTablePost(TABLE)).length, 1);
  assert.equal(seen, 2, 'the probe, then one read back');
  assert.deepEqual(run.waits, []);
  // Each failure is said by its status and code only: the service's words can quote a path or a body.
  const note = run.warnings.find((w) => /HTTP 400 \(0x80040220\)/.test(w));
  assert.ok(note && /uncertain \(HTTP 503/.test(note), run.warnings.join('\n'));
  assert.doesNotMatch(note, /missing a privilege|Service unavailable/);
});

test('a table create refused outright, or proved never sent, keeps what it always did: no read back', async () => {
  for (const answer of [refusedWith('0x80040203', 'Invalid argument.'), { error: 'getaddrinfo EAI_AGAIN contoso.crm.dynamics.com', code: 'EAI_AGAIN' }]) {
    const env = await settleEnv();
    env.on('POST', isTablePost(TABLE), () => answer);
    const run = await phase(env, specOf([ticket([])]));
    assert.ok(run.error);
    assert.equal(stoppedMarked(run), false);
    assert.equal(reads(run, isTableRead(TABLE)).filter((r) => r.path.includes('MetadataId')).length, 0);
  }
});

test('a whole build whose table create is answered 503 after it landed is not run again: one create, and the build goes on', async () => {
  const org = createLifecycleOrg();
  const original = org.request;
  let creates = 0;
  org.request = async (r) => {
    const url = decodeURIComponent(r.url);
    if (r.method === 'POST' && /\/EntityDefinitions$/.test(url) && bodyOf(r).SchemaName === TABLE) {
      creates += 1;
      if (creates === 1) { await original(r); return FAULTS.s503(); }
    }
    return original(r);
  };
  const h = createLifecycleHarness(org, makeTempDir('settle-build-'));
  const spec = { schemaVersion: 2, solution: { uniqueName: SOLUTION, displayName: 'Settle', publisherPrefix: 'contoso' }, app: { name: 'Settle' }, entities: [ticket(ORDINARY)],
    appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: TABLE, title: 'Tickets' }] }] }] } };
  const step = await h.measure(() => h.build(spec, { publish: false, sampleData: false, verify: false }));
  assert.equal(step.error, undefined, step.error && step.error.message);
  assert.equal(step.value.result.ok, true);
  assert.equal(creates, 1);
  assert.deepEqual(step.value.log.filter((l) => /retry/i.test(l)), []);
});

// --- the change set --------------------------------------------------------------------------------------------------------------------------------------

for (const fault of ['lost', 's503', 'timeout']) {
  test(`a change set answered ${fault} that landed is confirmed column by column by key, and adopted with each id: no column is sent again`, async () => {
    const env = await settleEnv();
    env.on('POST', isBatch, (req, n) => (n === 1 ? env.land(FAULTS[fault]())(req) : undefined));
    const run = await phase(env, specOf([ticket()]));
    assert.equal(run.error, null, run.error && run.error.stack);
    assert.equal(posts(run, isBatch).length, 1);
    assert.equal(posts(run, isColumnPost(TABLE)).length, 0);
    assert.deepEqual(reads(run, (w) => /\/Attributes\(LogicalName='/.test(w)).map((r) => r.path.replace(/\?.*$/, '')),
      [`/EntityDefinitions(LogicalName='${TABLE}')/Attributes(LogicalName='contoso_title')`, `/EntityDefinitions(LogicalName='${TABLE}')/Attributes(LogicalName='contoso_title')/Microsoft.Dynamics.CRM.StringAttributeMetadata`,
        `/EntityDefinitions(LogicalName='${TABLE}')/Attributes(LogicalName='contoso_size')`, `/EntityDefinitions(LogicalName='${TABLE}')/Attributes(LogicalName='contoso_size')/Microsoft.Dynamics.CRM.IntegerAttributeMetadata`],
      'in declaration order, each column with its own cast');
    assert.equal(reads(run, isColumnsRead).length, 0, 'not the collection');
    assert.deepEqual(run.result.columns[TABLE].map((c) => [c.logicalName, c.metadataId]), [['contoso_title', columnIdOf(env, TABLE, 'contoso_title')], ['contoso_size', columnIdOf(env, TABLE, 'contoso_size')]]);
  });

  test(`a change set answered ${fault} that did not land stops after three keyed rounds: one change set, and no column sent on its own`, async () => {
    const env = await settleEnv();
    env.on('POST', isBatch, (req, n) => (n === 1 ? FAULTS[fault]() : undefined));
    const run = await phase(env, specOf([ticket()]));
    assert.ok(run.error, 'the phase stops');
    assert.ok(stoppedMarked(run));
    assert.equal(posts(run, isBatch).length, 1);
    assert.equal(posts(run, isColumnPost(TABLE)).length, 0);
    assert.deepEqual(run.waits, [1000, 1000]);
    assert.ok(findsGet(run, /Attributes\(LogicalName='contoso_title'\)/), run.warnings.join('\n'));
  });
}

test('a lost change set of which only one column reads back is not taken for a refusal: the build stops, and creates neither column again', async () => {
  const env = await settleEnv();
  env.on('POST', isBatch, async (req, n) => {
    if (n !== 1) return undefined;
    await env.org.request(req);
    tableOf(env, TABLE).Attributes.delete('contoso_size');
    return FAULTS.lost();
  });
  const run = await phase(env, specOf([ticket()]));
  assert.ok(run.error, 'the phase stops');
  assert.ok(stoppedMarked(run));
  assert.equal(posts(run, isBatch).length, 1);
  assert.equal(posts(run, isColumnPost(TABLE)).length, 0);
  assert.equal(reads(run, isColumnKeyRead(TABLE, 'contoso_size')).length, 3, 'the missing column is read in each of the three rounds');
});

test('a lost change set whose second column shows a second later is adopted whole', async () => {
  const env = await settleEnv();
  let hidden = null;
  env.on('POST', isBatch, async (req, n) => {
    if (n !== 1) return undefined;
    await env.org.request(req);
    hidden = tableOf(env, TABLE).Attributes.get('contoso_size');
    tableOf(env, TABLE).Attributes.delete('contoso_size');
    return FAULTS.lost();
  });
  const run = await phase(env, specOf([ticket()]), { onWait: () => { if (hidden) { tableOf(env, TABLE).Attributes.set('contoso_size', hidden); hidden = null; } } });
  assert.equal(run.error, null, run.error && run.error.stack);
  assert.equal(posts(run, isColumnPost(TABLE)).length, 0);
  assert.deepEqual(run.waits, [1000]);
  assert.equal(reads(run, isColumnKeyRead(TABLE, 'contoso_title')).length, 2, 'a column found is not read again');
});

for (const [label, answer] of [['fails', () => json(500, { error: { code: '0x80040216', message: 'Read failed.' } })], ['carries no id', () => json(200, { LogicalName: 'contoso_size', SchemaName: 'contoso_size', AttributeTypeName: { Value: 'IntegerType' } })]]) {
  test(`a lost change set whose keyed read ${label} stops at once: one change set, no column sent on its own`, async () => {
    const env = await settleEnv();
    env.on('POST', isBatch, (req, n) => (n === 1 ? env.land(FAULTS.lost())(req) : undefined));
    env.on('GET', isColumnKeyRead(TABLE, 'contoso_size'), answer);
    const run = await phase(env, specOf([ticket()]));
    assert.ok(run.error, 'the phase stops');
    assert.ok(stoppedMarked(run));
    assert.equal(posts(run, isColumnPost(TABLE)).length, 0);
    assert.deepEqual(run.waits, []);
  });
}

test('a column of a lost change set read back as another type is not adopted: the build refuses', async () => {
  const env = await settleEnv();
  env.on('POST', isBatch, (req, n) => (n === 1 ? env.land(FAULTS.lost())(req) : undefined));
  env.on('GET', isColumnKeyRead(TABLE, 'contoso_size'), reworked(env, (b) => ({ ...b, AttributeTypeName: { Value: 'DecimalType' } })));
  const run = await phase(env, specOf([ticket()]));
  assert.ok(run.error, 'the phase stops');
  assert.match(run.error.message, /DecimalType/);
  assert.equal(posts(run, isColumnPost(TABLE)).length, 0);
});

test('a change set answered 200 that cannot be read is confirmed by key; one that did not land stops, with no column sent on its own', async () => {
  const unreadable = () => ({ statusCode: 200, headers: { 'content-type': 'text/plain' }, body: 'OK' });
  const landed = await settleEnv();
  landed.on('POST', isBatch, (req, n) => (n === 1 ? landed.land(unreadable())(req) : undefined));
  const ok = await phase(landed, specOf([ticket()]));
  assert.equal(ok.error, null, ok.error && ok.error.stack);
  assert.equal(reads(ok, isColumnsRead).length, 0);
  assert.equal(posts(ok, isColumnPost(TABLE)).length, 0);

  const dropped = await settleEnv();
  dropped.on('POST', isBatch, (req, n) => (n === 1 ? unreadable() : undefined));
  const run = await phase(dropped, specOf([ticket()]));
  assert.ok(run.error, 'the phase stops');
  assert.equal(posts(run, isBatch).length, 1);
  assert.equal(posts(run, isColumnPost(TABLE)).length, 0);
});

test('a change set answered as committed whose columns do not all read back stops: committed, columns not confirmed, and none is sent again', async () => {
  const env = await settleEnv();
  env.on('POST', isBatch, async (req, n) => {
    if (n !== 1) return undefined;
    const res = await env.org.request(req);
    tableOf(env, TABLE).Attributes.delete('contoso_size');
    return res;
  });
  const run = await phase(env, specOf([ticket()]));
  assert.ok(run.error, 'the phase stops');
  assert.match(run.error.message, /committed, columns not confirmed/);
  assert.match(run.error.message, /contoso_size/);
  assert.equal(posts(run, isColumnPost(TABLE)).length, 0);
  assert.equal(reads(run, isColumnsRead).length, 3, 'the healthy read, read again twice');
  assert.deepEqual(run.waits, [1000, 1000]);
});

decision('a change set sent again after the table\'s lag, whose answer is then lost, is confirmed by key: no column is sent on its own', async () => {
  const env = await settleEnv();
  env.on('POST', isBatch, (req, n) => (n === 1 ? batchRefused({ code: '0x80040216', message: 'An unexpected error occurred.' }) : n === 2 ? FAULTS.lost() : undefined));
  const run = await phase(env, specOf([ticket()]));
  assert.ok(run.error, 'the phase stops');
  assert.ok(stoppedMarked(run));
  assert.equal(posts(run, isBatch).length, 2);
  assert.equal(posts(run, isColumnPost(TABLE)).length, 0);
});

decision('a change set refused outright is still created one by one, as it always was', async () => {
  const env = await settleEnv();
  env.on('POST', isBatch, () => batchRefused({ code: '0x80040203', message: 'Invalid argument.' }));
  const run = await phase(env, specOf([ticket()]));
  assert.equal(run.error, null, run.error && run.error.stack);
  assert.equal(posts(run, isColumnPost(TABLE)).length, 2);
  assert.ok(run.warnings.some((w) => /creating them one by one/.test(w)));
});

// The same call over the plugin as it is: the phase driven directly holds no write permission, so the same genuine refusal is settled by key -
// each column read by its key, none found, the phase stopped - and no column is created on its own.
test('a change set refused outright, in a phase driven directly with no write permission, is read by key: no column is created on its own', async () => {
  const env = await settleEnv();
  env.on('POST', isBatch, () => batchRefused({ code: '0x80040203', message: 'Invalid argument.' }));
  const run = await phase(env, specOf([ticket()]));
  assert.ok(run.error, 'the columns the refused change set did not create stop the phase');
  assert.equal(posts(run, isBatch).length, 1, 'the change set is sent once');
  assert.equal(posts(run, isColumnPost(TABLE)).length, 0, 'no column is created on its own');
  for (const column of ORDINARY) assert.ok(reads(run, isColumnKeyRead(TABLE, column.schemaName)).length > 0, `${column.schemaName} is read by its key`);
  assert.ok(!run.warnings.some((w) => /creating them one by one/.test(w)), 'no fallback is said');
});

// --- a column on its own, and a Customer column ----------------------------------------------------------------------------------------------------------

test('a file column whose create answer was lost and that landed is adopted with its id: one create', async () => {
  const env = await settleEnv();
  const doc = { schemaName: 'contoso_doc', displayName: 'Doc', type: 'File' };
  env.on('POST', isColumnPost(TABLE, 'contoso_doc'), (req, n) => (n === 1 ? env.land(FAULTS.lost())(req) : undefined));
  const run = await phase(env, specOf([ticket([doc])]));
  assert.equal(run.error, null, run.error && run.error.stack);
  assert.equal(posts(run, isColumnPost(TABLE, 'contoso_doc')).length, 1);
  assert.deepEqual(run.result.columns[TABLE].map((c) => [c.logicalName, c.metadataId]), [['contoso_doc', columnIdOf(env, TABLE, 'contoso_doc')]]);
});

test('a file column whose create answer was lost and that did not land stops, marked: one create', async () => {
  const env = await settleEnv();
  const doc = { schemaName: 'contoso_doc', displayName: 'Doc', type: 'File' };
  env.on('POST', isColumnPost(TABLE, 'contoso_doc'), (req, n) => (n === 1 ? FAULTS.s503() : undefined));
  const run = await phase(env, specOf([ticket([doc])]));
  assert.ok(run.error);
  assert.ok(stoppedMarked(run));
  assert.equal(posts(run, isColumnPost(TABLE, 'contoso_doc')).length, 1);
  assert.deepEqual(run.waits, [1000, 1000]);
});

// The table made first, so that its columns are then created one request each.
async function withTable(env) {
  const first = await phase(env, specOf([ticket([])]));
  assert.equal(first.error, null, first.error && first.error.stack);
}

test('a text column of an existing table, its answer lost, is adopted only when its string cast is a plain text column', async () => {
  const env = await settleEnv();
  await withTable(env);
  env.on('POST', isColumnPost(TABLE, 'contoso_title'), (req, n) => (n === 1 ? env.land(FAULTS.timeout())(req) : undefined));
  const run = await phase(env, specOf([ticket([ORDINARY[0]])]));
  assert.equal(run.error, null, run.error && run.error.stack);
  assert.equal(posts(run, isColumnPost(TABLE, 'contoso_title')).length, 1);
  assert.deepEqual(run.result.columns[TABLE].map((c) => [c.logicalName, c.metadataId]), [['contoso_title', columnIdOf(env, TABLE, 'contoso_title')]]);

  const other = await settleEnv();
  await withTable(other);
  other.on('POST', isColumnPost(TABLE, 'contoso_title'), (req, n) => (n === 1 ? other.land(FAULTS.timeout())(req) : undefined));
  other.on('GET', (w) => w.includes("Attributes(LogicalName='contoso_title')/Microsoft.Dynamics.CRM.StringAttributeMetadata"), reworked(other, (b) => ({ ...b, AutoNumberFormat: 'T-{SEQNUM:4}' })));
  const refused = await phase(other, specOf([ticket([ORDINARY[0]])]));
  assert.ok(refused.error, 'an auto-number column is not the text column declared');
  assert.equal(posts(refused, isColumnPost(TABLE, 'contoso_title')).length, 1);
});

test('a Customer column whose answer was lost is read, and stops: the read cannot prove the relationships the action makes', async () => {
  const env = await settleEnv();
  const cust = { schemaName: 'contoso_cust', displayName: 'Customer', type: 'Customer' };
  env.on('POST', isCustomerPost, (req, n) => (n === 1 ? env.land(FAULTS.lost())(req) : undefined));
  const run = await phase(env, specOf([ticket([cust])]));
  assert.ok(run.error);
  assert.ok(stoppedMarked(run));
  assert.equal(posts(run, isCustomerPost).length, 1);
  assert.equal(reads(run, isColumnKeyRead(TABLE, 'contoso_cust')).length, 1);
  assert.ok(findsGet(run, /Attributes\(LogicalName='contoso_cust'\)/), run.warnings.join('\n'));
});

// --- the relationships -----------------------------------------------------------------------------------------------------------------------------------

const relSpec = (relationships) => specOf([parent, ticket([])], relationships);

test('a 1:N relationship whose answer was lost and that landed is adopted: its result, its lookup and the lookup\'s label, one create', async () => {
  const env = await settleEnv();
  env.on('POST', isRelPost(REL), (req, n) => (n === 1 ? env.land(FAULTS.lost())(req) : undefined));
  const run = await phase(env, relSpec([ONE_TO_MANY]));
  assert.equal(run.error, null, run.error && run.error.stack);
  assert.equal(posts(run, isRelPost(REL)).length, 1);
  assert.deepEqual(run.result.relationships, [{ schemaName: REL, metadataId: idOfRelationship(env, REL), kind: '1n', lookupLogicalName: 'contoso_parentid' }]);
  assert.deepEqual(run.result.lookupLabels[`${TABLE}|contoso_parentid`], { label: 'Parent' });
  assert.ok(reads(run, isRelRead(REL)).some((r) => r.path.endsWith('?$select=MetadataId,SchemaName,RelationshipType')));
});

test('an N:N relationship timed out after it landed is adopted with its id: one create, no lookup', async () => {
  const env = await settleEnv();
  env.on('POST', isRelPost(NN), (req, n) => (n === 1 ? env.land(FAULTS.timeout())(req) : undefined));
  const run = await phase(env, relSpec([MANY_TO_MANY]));
  assert.equal(run.error, null, run.error && run.error.stack);
  assert.equal(posts(run, isRelPost(NN)).length, 1);
  assert.deepEqual(run.result.relationships, [{ schemaName: NN, metadataId: idOfRelationship(env, NN), kind: 'nn' }]);
  assert.deepEqual(run.result.lookupLabels, {});
});

test('a relationship whose answer was lost and that did not land stops after three reads, marked: one create', async () => {
  const env = await settleEnv();
  env.on('POST', isRelPost(REL), (req, n) => (n === 1 ? FAULTS.s503() : undefined));
  const run = await phase(env, relSpec([ONE_TO_MANY]));
  assert.ok(run.error);
  assert.ok(stoppedMarked(run));
  assert.equal(posts(run, isRelPost(REL)).length, 1);
  assert.deepEqual(run.waits, [1000, 1000]);
  assert.ok(findsGet(run, /GET \/RelationshipDefinitions\(SchemaName='contoso_parent_ticket'\)/), run.warnings.join('\n'));
});

test('a relationship read back under a name in another case, or with another endpoint, is not adopted: the build refuses', async () => {
  for (const rework of [(b) => ({ ...b, SchemaName: 'Contoso_Parent_Ticket' }), null]) {
    const env = await settleEnv();
    env.on('POST', isRelPost(REL), (req, n) => (n === 1 ? env.land(FAULTS.lost())(req) : undefined));
    if (rework) env.on('GET', (w) => w === `/RelationshipDefinitions(SchemaName='${REL}')?$select=MetadataId,SchemaName,RelationshipType`, reworked(env, rework));
    else env.on('GET', (w) => w.startsWith(`/RelationshipDefinitions(SchemaName='${REL}')/Microsoft.Dynamics.CRM.OneToManyRelationshipMetadata`), reworked(env, (b) => ({ ...b, ReferencedEntity: 'account' })));
    const run = await phase(env, relSpec([ONE_TO_MANY]));
    assert.ok(run.error, 'the phase stops');
    assert.match(run.error.message, rework ? /Contoso_Parent_Ticket/ : /account/);
    assert.equal(stoppedMarked(run), false, 'a refusal, not an unknown');
    assert.equal(posts(run, isRelPost(REL)).length, 1);
    assert.equal(run.result, null);
  }
});

test('a relationship whose cast leaves its lookup out proves nothing: the build stops, marked', async () => {
  const env = await settleEnv();
  env.on('POST', isRelPost(REL), (req, n) => (n === 1 ? env.land(FAULTS.lost())(req) : undefined));
  env.on('GET', (w) => w.startsWith(`/RelationshipDefinitions(SchemaName='${REL}')/Microsoft.Dynamics.CRM.OneToManyRelationshipMetadata`), reworked(env, (b) => { const c = { ...b }; delete c.ReferencingAttribute; return c; }));
  const run = await phase(env, relSpec([ONE_TO_MANY]));
  assert.ok(run.error);
  assert.ok(stoppedMarked(run));
  assert.equal(posts(run, isRelPost(REL)).length, 1);
});

test('one id read back for two relationships is adopted for the first only: the second refuses', async () => {
  const env = await settleEnv();
  env.on('POST', isRelPost(REL), (req, n) => (n === 1 ? env.land(FAULTS.lost())(req) : undefined));
  env.on('POST', isRelPost(NN), (req, n) => (n === 1 ? env.land(FAULTS.lost())(req) : undefined));
  env.on('GET', (w) => w === `/RelationshipDefinitions(SchemaName='${NN}')?$select=MetadataId,SchemaName,RelationshipType`, reworked(env, (b) => ({ ...b, MetadataId: idOfRelationship(env, REL) })));
  const run = await phase(env, relSpec([ONE_TO_MANY, MANY_TO_MANY]));
  assert.ok(run.error, 'the phase stops');
  assert.equal(stoppedMarked(run), false);
  assert.equal(posts(run, isRelPost(NN)).length, 1);
});

// --- an existing table whose columns cannot be read --------------------------------------------------------------------------------------------------------

const INVENTORY_FAILURES = [
  ['the read throws', () => FAULTS.lost()],
  ['the read is refused', () => json(500, { error: { code: '0x80040216', message: 'Read failed.' } })],
  ['the answer is not a list', () => json(200, { items: [] })],
];
for (const [label, answer] of INVENTORY_FAILURES) {
  test(`an existing table whose columns cannot be read stops the build when ${label}: no column is created`, async () => {
    const env = await settleEnv();
    await withTable(env);
    env.on('GET', isInventory(TABLE), answer);
    const run = await phase(env, specOf([ticket(ORDINARY)]));
    assert.ok(run.error, 'the phase stops');
    assert.match(run.error.message, /contoso_ticket/);
    assert.match(run.error.message, /Attributes\?\$select=LogicalName,RequiredLevel/);
    assert.equal(posts(run, isColumnPost(TABLE)).length + posts(run, isBatch).length, 0);
  });
}

test('a table found after its create whose columns cannot be read stops the build: no column is created', async () => {
  const env = await settleEnv();
  env.on('POST', isTablePost(TABLE), (req, n) => (n === 1 ? env.land(FAULTS.lost())(req) : undefined));
  env.on('GET', isInventory(TABLE), () => json(500, { error: { code: '0x80040216', message: 'Read failed.' } }));
  const run = await phase(env, specOf([ticket(ORDINARY)]));
  assert.ok(run.error, 'the phase stops');
  assert.match(run.error.message, /Attributes\?\$select=LogicalName,RequiredLevel/);
  assert.equal(posts(run, isColumnPost(TABLE)).length + posts(run, isBatch).length, 0);
});

test('an existing table whose columns read as an empty list goes on: its columns are created', async () => {
  const env = await settleEnv();
  await withTable(env);
  env.on('GET', isInventory(TABLE), () => json(200, { value: [] }));
  const run = await phase(env, specOf([ticket(ORDINARY)]));
  assert.equal(run.error, null, run.error && run.error.stack);
  assert.equal(posts(run, isColumnPost(TABLE)).length, 2);
});

// --- a fresh process -------------------------------------------------------------------------------------------------------------------------------------
// The standalone `provision-entities.js --apply` over the fake, killed (SIGKILL) once the fake has applied the table's create and before it
// answers, then run again as a fresh process over what the first left (the fault preload's journal and replay). What the second run can tell
// from the environment is all it knows: a table it can read is reused; a table that reads as missing is created - one physical object, two
// sends - since nothing durable records that the first run sent it; a table whose columns cannot be read stops.
const HELPERS = path.join(SORTED_TESTS_DIR, 'helpers');
const SCRIPT = path.resolve(PLUGIN_ROOT, 'scripts', 'provision-entities.js');
function standalone(dir, faults, extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(GENPAGE_ENABLE_|FAKE_|WRITE_PIN_|NODE_OPTIONS$|NODE_TEST_CONTEXT$)/i.test(key)) delete env[key];
  const log = path.join(dir, `requests-${extra.name}.json`);
  const run = spawnSync(process.execPath, ['--require', path.join(HELPERS, 'write-request-recorder-preload.js'), SCRIPT, '--env', 'https://contoso.crm.dynamics.com', '--input', '@app/app-spec.json', '--apply'], {
    cwd: dir, encoding: 'utf8', timeout: 120000,
    env: { ...env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', POWER_PLATFORM_SKILLS_CONFIG_DIR: path.join(dir, 'config'), TMP: path.join(dir, 'tmp'), TEMP: path.join(dir, 'tmp'), TMPDIR: path.join(dir, 'tmp'),
      WRITE_PIN_INNER_PRELOAD: path.join(HELPERS, 'write-pin-faults-preload.js'), WRITE_PIN_FAULTS_INNER: path.join(HELPERS, 'write-pin-lifecycle-org-preload.js'),
      WRITE_PIN_FAULTS: JSON.stringify(faults), WRITE_PIN_REQUEST_LOG: log, ...(extra.env || {}) },
  });
  const requests = fs.existsSync(log) ? JSON.parse(fs.readFileSync(log, 'utf8')) : [];
  return { ...run, requests };
}
function killedThenRerun(label, secondFaults) {
  const dir = makeTempDir(`settle-kill-${label}-`);
  fs.mkdirSync(path.join(dir, 'app'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'tmp'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'app', 'app-spec.json'), JSON.stringify({ schemaVersion: 2, solution: { uniqueName: SOLUTION, displayName: 'Settle', publisherPrefix: 'contoso' }, app: { name: 'Settle' }, relationships: [], entities: [ticket(ORDINARY)] }));
  const journal = path.join(dir, 'journal.jsonl');
  const first = standalone(dir, [{ method: 'POST', path: '^/EntityDefinitions$', nth: 1, answer: 'kill-after' }], { name: 'first', env: { WRITE_PIN_FAULTS_JOURNAL: journal } });
  assert.notEqual(first.status, 0, 'the first run is killed');
  assert.ok(fs.existsSync(journal), 'and had the table applied');
  const second = standalone(dir, secondFaults, { name: 'second', env: { WRITE_PIN_FAULTS_REPLAY: journal } });
  const tableCreates = second.requests.filter((r) => r.method === 'POST' && /\/EntityDefinitions$/.test(new URL(r.url).pathname));
  const columnCreates = second.requests.filter((r) => r.method === 'POST' && (/\/\$batch$/.test(new URL(r.url).pathname) || /\/Attributes$/.test(new URL(r.url).pathname)));
  return { second, tableCreates, columnCreates };
}

test('a fresh run after a run killed with its table create applied reuses the table it can read: no second create', () => {
  const { second, tableCreates } = killedThenRerun('visible', []);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(tableCreates.length, 0);
});

test('a fresh run after a run killed with its table create applied cannot tell a table that reads as missing from one never made: it creates it', () => {
  // The bound of what one run can know: no durable record of the first run's send exists, so a 404 on a fresh run is a first build's 404.
  const { tableCreates } = killedThenRerun('lagging', [{ method: 'GET', path: "^/EntityDefinitions\\(LogicalName='contoso_ticket'\\)\\?", nth: 1, answer: { status: 404, message: 'Could not find an entity.' } }]);
  assert.equal(tableCreates.length, 1);
});

test('a fresh run after a run killed with its table create applied stops when the table\'s columns cannot be read: no column is created', () => {
  const { second, columnCreates } = killedThenRerun('inventory', [{ method: 'GET', path: "^/EntityDefinitions\\(LogicalName='contoso_ticket'\\)/Attributes\\?\\$select=LogicalName,RequiredLevel", answer: { status: 500, message: 'Read failed.' } }]);
  assert.notEqual(second.status, 0);
  assert.match(second.stdout + second.stderr, /Attributes\?\$select=LogicalName,RequiredLevel/);
  assert.equal(columnCreates.length, 0);
});

// --- how the create's own failure is read ---------------------------------------------------------------------------------------------------------------

for (const status of [501, 599]) {
  test(`a table create answered ${status} after it landed is read by its key and adopted: one create`, async () => {
    const env = await settleEnv();
    env.on('POST', isTablePost(TABLE), (req, n) => (n === 1 ? env.land(json(status, { error: { code: '0x80040216', message: 'Not handled.' } }))(req) : undefined));
    const run = await phase(env, specOf([ticket([])]));
    assert.equal(run.error, null, run.error && run.error.stack);
    assert.equal(posts(run, isTablePost(TABLE)).length, 1);
  });
}

test('a table create answered 503 whose service text says the request was canceled is read by its key: the text is not taken for a cancellation', async () => {
  const env = await settleEnv();
  env.on('POST', isTablePost(TABLE), (req, n) => (n === 1 ? env.land(json(503, { error: { code: '0x80040216', message: 'The request was canceled.' } }))(req) : undefined));
  const run = await phase(env, specOf([ticket([])]));
  assert.equal(run.error, null, run.error && run.error.stack);
  assert.equal(posts(run, isTablePost(TABLE)).length, 1);
});

test('a table create the invocation cancelled after it was handed over ends the run: no read back, marked, nothing written after it', async () => {
  const env = await settleEnv();
  env.on('POST', isTablePost(TABLE), () => ({ error: 'The request was cancelled' }));
  const run = await phase(env, specOf([lengthy(ORDINARY)]));
  assert.ok(run.error);
  assert.ok(stoppedMarked(run), 'a cancellation does not prove the create did not run');
  assert.equal(reads(run, isTableRead(TABLE)).filter((r) => r.path.includes('MetadataId')).length, 0);
  assert.deepEqual(writesAfter(run, posts(run, isTablePost(TABLE))[0]).map((r) => `${r.method} ${r.path}`), []);
});

// --- what a read-back must state -------------------------------------------------------------------------------------------------------------------------
// The settlement reads through the request client it is handed; a holder with no request port answers its own `dataverse`, so these cases hand it
// one that answers each keyed GET as written.
const { settleTable, settleColumn, settleRelationship } = require('../../../../../../plugins/model-apps/engine/features/tables/lost-table-read-back.js');
const ID = '11111111-2222-4333-8444-555555555555';
const ID2 = '66666666-2222-4333-8444-555555555555';
const readerAnswering = (answer) => ({ dataverse: { get: async (url) => answer(url) } });
const lostCreate = () => Object.assign(new Error('HTTP 503 from https://contoso.crm.dynamics.com/api/data/v9.2/EntityDefinitions: Service unavailable'), { code: 'CONNECTION_ERROR', statusCode: 503 });
async function settled(settle, args) {
  const warnings = [];
  try {
    return { value: await settle(lostCreate(), { sleep: async () => {}, warn: (m) => warnings.push(m), claims: new Map(), ...args }), warnings };
  } catch (error) { return { error, warnings }; }
}
const TABLE_BODY = { LogicalName: TABLE, EntitySetName: 'contoso_tickets', SchemaName: TABLE, MetadataId: ID };

for (const [label, answer] of [
  ['a status written as text', { status: '200', body: TABLE_BODY }],
  ['a schema name that is a number', { status: 200, body: { ...TABLE_BODY, SchemaName: 7 } }],
  ['a logical name that is an object', { status: 200, body: { ...TABLE_BODY, LogicalName: { toString: () => TABLE } } }],
  ['an entity set name of spaces', { status: 200, body: { ...TABLE_BODY, EntitySetName: '   ' } }],
  ['an id behind a getter', { status: 200, body: Object.defineProperty({ ...TABLE_BODY, MetadataId: undefined }, 'MetadataId', { get: () => ID, enumerable: true }) }],
]) {
  test(`a table read back with ${label} is not adopted: the build stops, marked`, async () => {
    const out = await settled(settleTable, { provision: readerAnswering(() => answer), entity: { schemaName: TABLE } });
    assert.ok(out.error, 'not adopted');
    assert.ok(causeChain(out.error).some(lostWriteStopped));
  });
}

const titleAnswers = (cast, column = {}) => (url) => (url.includes('StringAttributeMetadata')
  ? { status: 200, body: cast }
  : { status: 200, body: { MetadataId: ID, LogicalName: 'contoso_title', SchemaName: 'contoso_title', AttributeTypeName: { Value: 'StringType' }, SourceType: 0, ...column } });
const settleTitle = (answer, column = { schemaName: 'contoso_title', type: 'Text' }) => settled(settleColumn, { provision: readerAnswering(answer), tableLogical: TABLE, tableSchemaName: TABLE, column });

test('a text column whose string cast leaves out its auto-number format proves nothing: the build stops, marked', async () => {
  const out = await settleTitle(titleAnswers({ MetadataId: ID, FormatName: { Value: 'Text' } }));
  assert.ok(out.error, 'not adopted');
  assert.ok(causeChain(out.error).some(lostWriteStopped));
});

test('a text column whose string cast states another id is another column: the build refuses', async () => {
  const out = await settleTitle(titleAnswers({ MetadataId: ID2, AutoNumberFormat: null }));
  assert.ok(out.error, 'not adopted');
  assert.equal(causeChain(out.error).some(lostWriteStopped), false, 'a refusal, not an unknown');
});

test('a text column declared in a format its cast does not state proves nothing: the build stops, marked', async () => {
  const out = await settleTitle(titleAnswers({ MetadataId: ID, AutoNumberFormat: null }), { schemaName: 'contoso_title', type: 'Text', format: 'Email' });
  assert.ok(out.error, 'not adopted');
  assert.ok(causeChain(out.error).some(lostWriteStopped));
});

test('a text column of another kind than the one declared is another column: the build refuses; the declared kind is adopted', async () => {
  for (const [declared, stated] of [[undefined, 'Email'], ['Email', 'Text'], ['Url', 'Email']]) {
    const out = await settleTitle(titleAnswers({ MetadataId: ID, AutoNumberFormat: null, FormatName: { Value: stated } }), { schemaName: 'contoso_title', type: 'Text', ...(declared ? { format: declared } : {}) });
    assert.ok(out.error, `${declared || 'plain'} read back as ${stated}: not adopted`);
    assert.equal(causeChain(out.error).some(lostWriteStopped), false, 'a refusal, not an unknown');
  }
  const same = await settleTitle(titleAnswers({ MetadataId: ID, AutoNumberFormat: null, FormatName: { Value: 'Email' } }), { schemaName: 'contoso_title', type: 'Text', format: 'Email' });
  assert.equal(same.error, undefined, same.error && same.error.message);
});

test('a whole number or date column of another kind than the one declared is another column: the build refuses', async () => {
  const typed = (typeName, cast) => (url) => (url.includes('AttributeMetadata')
    ? { status: 200, body: { MetadataId: ID, ...cast } }
    : { status: 200, body: { MetadataId: ID, LogicalName: 'contoso_title', SchemaName: 'contoso_title', AttributeTypeName: { Value: typeName }, SourceType: 0 } });
  for (const [column, typeName, cast] of [
    [{ type: 'Integer' }, 'IntegerType', { Format: 'Duration' }],
    [{ type: 'Integer', integerFormat: 'Duration' }, 'IntegerType', { Format: 'None' }],
    [{ type: 'DateTime' }, 'DateTimeType', { Format: 'DateOnly', DateTimeBehavior: { Value: 'UserLocal' } }],
    [{ type: 'DateTime', dateTimeBehavior: 'DateOnly' }, 'DateTimeType', { Format: 'DateOnly', DateTimeBehavior: { Value: 'UserLocal' } }],
  ]) {
    const out = await settleTitle(typed(typeName, cast), { schemaName: 'contoso_title', ...column });
    assert.ok(out.error, JSON.stringify(column));
    assert.equal(causeChain(out.error).some(lostWriteStopped), false, 'a refusal, not an unknown');
  }
  const same = await settleTitle(typed('DateTimeType', { Format: 'DateOnly', DateTimeBehavior: { Value: 'DateOnly' } }), { schemaName: 'contoso_title', type: 'DateTime', dateTimeBehavior: 'DateOnly' });
  assert.equal(same.error, undefined, same.error && same.error.message);
});

test('a text column whose string cast first reads as missing is read again, and adopted when it shows', async () => {
  let casts = 0;
  const out = await settleTitle((url) => (url.includes('StringAttributeMetadata') && casts++ === 0 ? { status: 404, body: { error: { code: '0x80060888', message: 'Not found.' } } } : titleAnswers({ MetadataId: ID, AutoNumberFormat: null, FormatName: { Value: 'Text' } })(url)));
  assert.equal(out.error, undefined, out.error && out.error.message);
  assert.equal(out.value.metadataId, ID);
});

test('an id read back for a column that another column already holds is not used: the build refuses', async () => {
  const claims = new Map();
  assert.equal(require('../../../../../../plugins/model-apps/engine/transport/write-outcome.js').takeId(claims, ID, 'column:contoso_ticket.contoso_note'), null);
  const out = await settled(settleColumn, { provision: readerAnswering(titleAnswers({ MetadataId: ID, AutoNumberFormat: null, FormatName: { Value: 'Text' } })), tableLogical: TABLE, tableSchemaName: TABLE, column: { schemaName: 'contoso_title', type: 'Text' }, claims });
  assert.ok(out.error, 'the id is held by another column');
  assert.equal(causeChain(out.error).some(lostWriteStopped), false);
});

const relAnswers = (cast, base = {}) => (url) => (url.includes('OneToManyRelationshipMetadata')
  // The cast's own property descriptors are kept, so a field behind a getter stays one (a spread would read it into plain data).
  ? { status: 200, body: Object.defineProperties({ SchemaName: REL, ReferencedEntity: 'contoso_parent', ReferencingEntity: TABLE, ReferencingAttribute: 'contoso_parentid' }, Object.getOwnPropertyDescriptors(cast)) }
  : { status: 200, body: { MetadataId: ID, SchemaName: REL, RelationshipType: 'OneToManyRelationship', ...base } });
const settleRel = (answer, schema = REL, claims = new Map()) => settled(settleRelationship, { provision: readerAnswering(answer), schema, declared: { ...ONE_TO_MANY, schemaName: schema }, claims });

test('a relationship whose own cast states its schema name in another case is not adopted', async () => {
  const out = await settleRel(relAnswers({ SchemaName: 'Contoso_Parent_Ticket' }));
  assert.ok(out.error, 'not adopted');
});

test('a relationship whose cast names its lookup with a value that is not text proves nothing: the build stops, marked', async () => {
  const out = await settleRel(relAnswers({ ReferencingAttribute: ['contoso_parentid'] }));
  assert.ok(out.error, 'not adopted');
  assert.ok(causeChain(out.error).some(lostWriteStopped));
});

test('a relationship whose cast first reads as missing is read again, and adopted when it shows', async () => {
  let casts = 0;
  const out = await settleRel((url) => (url.includes('OneToManyRelationshipMetadata') && casts++ === 0 ? { status: 404, body: { error: { code: '0x80060888', message: 'Not found.' } } } : relAnswers({})(url)));
  assert.equal(out.error, undefined, out.error && out.error.message);
});

test('one id read back for two relationships whose names differ only in case is adopted for the first only', async () => {
  const claims = new Map();
  const first = await settleRel(relAnswers({}), REL, claims);
  assert.equal(first.error, undefined, first.error && first.error.message);
  const upper = 'Contoso_Parent_Ticket';
  const second = await settleRel(relAnswers({ SchemaName: upper }, { SchemaName: upper }), upper, claims);
  assert.ok(second.error, 'the id is held by the relationship spelled the other way');
});

test('a read-back that throws with a local path says the failure without the path', async () => {
  const out = await settled(settleTable, { provision: readerAnswering(() => { throw Object.assign(new Error("EACCES: permission denied, open 'C:\\Users\\maker\\AppData\\Local\\cache\\token.json'"), { code: 'EACCES' }); }), entity: { schemaName: TABLE } });
  assert.ok(out.error);
  assert.ok(out.warnings.length > 0);
  for (const w of out.warnings) assert.doesNotMatch(w, /Users|AppData|token\.json/);
});

// --- a stop holds for the rest of the invocation -------------------------------------------------------------------------------------------------------

test('a column create whose answer was uncertain and whose words say "already exists" is not skipped: the stop holds', async () => {
  const env = await settleEnv();
  await withTable(env);
  const doc = { schemaName: 'contoso_doc', displayName: 'Doc', type: 'File' };
  env.on('POST', isColumnPost(TABLE, 'contoso_doc'), () => json(503, { error: { code: '0x80040216', message: 'An attribute with the specified name already exists.' } }));
  const run = await phase(env, specOf([ticket([doc])]));
  assert.ok(run.error, 'the phase stops');
  assert.ok(stoppedMarked(run));
});

const lengthy = (columns) => ({ ...ticket(columns), primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name', maxLength: 200 } });
const touchesNameColumn = (r) => r.path.includes("LogicalName='contoso_name'");

test('a phase stopped on an uncertain create pays no name column length afterwards: nothing more is sent', async () => {
  const env = await settleEnv();
  env.on('POST', isBatch, () => FAULTS.s503());
  const run = await phase(env, specOf([lengthy(ORDINARY)]));
  assert.ok(run.error, 'the phase stops');
  assert.ok(stoppedMarked(run));
  const batch = run.wire.find((r) => r.method === 'POST' && isBatch(r.path));
  assert.deepEqual(run.wire.slice(run.wire.indexOf(batch) + 1).filter(touchesNameColumn).map((r) => `${r.method} ${r.path}`), []);
  assert.ok(run.warnings.some((w) => /contoso_name/.test(w) && /200/.test(w)), run.warnings.join('\n'));
});

const buildSpec = (entities, relationships) => ({ schemaVersion: 2, solution: { uniqueName: SOLUTION, displayName: 'Settle', publisherPrefix: 'contoso' }, app: { name: 'Settle' }, entities, ...(relationships ? { relationships } : {}),
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: TABLE, title: 'Tickets' }] }] }] } });
// Each attempt of a build looks the table up once, so the number of lookups is the number of attempts.
const isLookup = (r) => r.method === 'GET' && r.path === `/EntityDefinitions(LogicalName='${TABLE}')?$select=LogicalName,EntitySetName`;
// A whole build over the fake, with `answer(r, url)` in front of it: a request it answers nothing for goes through. The wire is kept.
async function wholeBuild(entities, answer, relationships) {
  const org = createLifecycleOrg();
  const original = org.request;
  const wire = [];
  org.request = async (r) => {
    const url = decodeURIComponent(r.url).replace(/^https?:\/\/[^/]+\/api\/data\/v9\.\d/, '');
    wire.push({ method: r.method, path: url });
    return (await answer(r, url, original)) || original(r);
  };
  const h = createLifecycleHarness(org, makeTempDir('settle-build-'));
  const step = await h.measure(() => h.build(buildSpec(entities, relationships), { publish: false, sampleData: false, verify: false }));
  return { step, wire, log: (step.value && step.value.log) || [], org };
}

test('a whole build stopped on an uncertain create sends nothing after it: no length, no publish, no attempt again', async () => {
  const out = await wholeBuild([lengthy(ORDINARY)], (r, url) => (r.method === 'POST' && url === '/$batch' ? FAULTS.s503() : undefined));
  const batch = out.wire.findIndex((r) => r.method === 'POST' && r.path === '/$batch');
  assert.ok(batch >= 0);
  assert.deepEqual(out.wire.slice(batch + 1).filter((r) => r.method !== 'GET' || touchesNameColumn(r)).map((r) => `${r.method} ${r.path}`), []);
  assert.equal(out.wire.filter(isLookup).length, 1, 'one attempt');
});

test('a table adopted after an uncertain create is not created again by a later attempt of the same build that reads it as missing', async () => {
  let tableCreates = 0;
  let lookups = 0;
  let columnCreates = 0;
  const lock = { statusCode: 429, headers: { 'content-type': 'application/json', 'retry-after': '0' }, body: JSON.stringify({ error: { code: '0x80071151', message: 'Cannot start another [EntityCustomization] because there is a previous [EntityCustomization] running at this moment.' } }) };
  const out = await wholeBuild([ticket([ORDINARY[1]])], async (r, url, original) => {
    if (r.method === 'POST' && url === '/EntityDefinitions') {
      tableCreates += 1;
      if (tableCreates === 1) { await original(r); return FAULTS.s503(); }
    }
    if (r.method === 'GET' && url === `/EntityDefinitions(LogicalName='${TABLE}')?$select=LogicalName,EntitySetName` && ++lookups === 2) return notFound(TABLE);
    if (r.method === 'POST' && url === `/EntityDefinitions(LogicalName='${TABLE}')/Attributes` && ++columnCreates === 1) return lock;
    return undefined;
  });
  assert.ok(out.log.some((l) => /retry/i.test(l)), 'the lock\'s 429 runs the build again');
  assert.equal(tableCreates, 1, out.wire.filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.path}`).join('\n'));
});

// The request client gone between the create and its read-back: a wrapper over the session that answers no request client once `gone()` is set.
const REQUEST_PORT = Symbol.for('power-platform-skills.model-apps.dataverse-request-port');
function losable(sdk) {
  let lost = false;
  let asked = 0;
  // The target is an empty object, not the session: the session's request port is a read-only own property, which a proxy over it must answer.
  const provision = new Proxy({}, {
    get(target, key) {
      if (key === REQUEST_PORT || key === 'dataverse') { asked += 1; if (lost) return undefined; }
      const value = Reflect.get(sdk, key, sdk);
      return typeof value === 'function' ? value.bind(sdk) : value;
    },
  });
  return { provision, gone: () => { lost = true; }, asked: () => asked };
}

test('a column create whose answer was uncertain, with no request client left to read with, stops marked: it is not sent again', async () => {
  const env = await settleEnv();
  await withTable(env);
  const doc = { schemaName: 'contoso_doc', displayName: 'Doc', type: 'File' };
  const port = losable(env.sdk);
  env.on('POST', isColumnPost(TABLE, 'contoso_doc'), () => { port.gone(); return FAULTS.s503(); });
  const run = await phase(env, specOf([ticket([doc])]), { provision: port.provision });
  assert.ok(run.error);
  assert.ok(stoppedMarked(run));
  assert.equal(posts(run, isColumnPost(TABLE, 'contoso_doc')).length, 1);
});

test('a change set answered as committed whose columns cannot be confirmed names the read it made', async () => {
  const env = await settleEnv();
  env.on('POST', isBatch, async (req, n) => {
    if (n !== 1) return undefined;
    const res = await env.org.request(req);
    tableOf(env, TABLE).Attributes.delete('contoso_size');
    return res;
  });
  const run = await phase(env, specOf([ticket()]));
  assert.ok(run.error);
  assert.match(run.error.message, /GET \/EntityDefinitions\([^)]*\)\/Attributes\?\$select=MetadataId,LogicalName/);
});

// --- a change set: no column created on its own without proof that the set did not run --------------------------------------------------------------------

const LOCK_429 = () => ({ statusCode: 429, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80071151', message: 'Cannot start another [EntityCustomization] because there is a previous [EntityCustomization] running at this moment.' } }) });
for (const [label, answer] of [['a 429 with no code', () => json(429, {})], ['the customization lock\'s 429', LOCK_429], ['a 400 with no body', () => ({ statusCode: 400, headers: {}, body: '' })]]) {
  test(`a change set answered ${label} is not taken for a rollback: its columns are read by key, and none is created on its own`, async () => {
    const env = await settleEnv();
    env.on('POST', isBatch, answer);
    const run = await phase(env, specOf([ticket()]));
    assert.equal(posts(run, isColumnPost(TABLE)).length, 0);
    assert.ok(run.error, 'the phase stops');
    assert.ok(stoppedMarked(run));
    assert.ok(reads(run, isColumnKeyRead(TABLE, 'contoso_title')).length > 0);
  });
}

decision('a change set the service protection limits refused on every send the client made keeps its fallback: its columns are created one by one', async () => {
  // The client's own record of this call's sends, kept on the answer the call itself received, says every earlier send was refused too.
  const env = await settleEnv();
  env.on('POST', isBatch, () => ({ statusCode: 429, headers: { 'content-type': 'application/json', 'retry-after': '1' }, body: JSON.stringify({ error: { code: '0x80072322', message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } }) }));
  const run = await phase(env, specOf([ticket()]));
  assert.equal(run.error, null);
  assert.equal(posts(run, isColumnPost(TABLE)).length, 2);
});

test('a change set the service protection limits refused after an earlier send of it was answered by a bare 429 is read by key: none is created on its own', async () => {
  const env = await settleEnv();
  const refuse = () => ({ statusCode: 429, headers: { 'content-type': 'application/json', 'retry-after': '1' }, body: JSON.stringify({ error: { code: '0x80072322', message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } }) });
  // A 429 without the service protection code may have been applied (http-client.js ambiguousSends): the later refusal does not speak for it.
  env.on('POST', isBatch, (req, n) => (n === 1 ? { statusCode: 429, headers: { 'retry-after': '1' }, body: '' } : refuse()));
  const run = await phase(env, specOf([ticket()]));
  assert.ok(run.error, 'the phase stops');
  assert.ok(stoppedMarked(run));
  assert.equal(posts(run, isColumnPost(TABLE)).length, 0);
  assert.ok(reads(run, isColumnKeyRead(TABLE, 'contoso_title')).length > 0);
});

test('a change set whose answer was lost, with no request client left to read with, stops marked: no column is created on its own', async () => {
  const env = await settleEnv();
  const port = losable(env.sdk);
  env.on('POST', isBatch, () => { port.gone(); return FAULTS.lost(); });
  const run = await phase(env, specOf([ticket()]), { provision: port.provision });
  assert.equal(posts(run, isColumnPost(TABLE)).length, 0);
  assert.ok(run.error);
  assert.ok(stoppedMarked(run));
});

for (const [label, rework] of [
  ['an id that is not a GUID', (rows) => rows.map((a) => (a.LogicalName === 'contoso_size' ? { ...a, MetadataId: 'not-a-guid' } : a))],
  ['the nil id', (rows) => rows.map((a) => (a.LogicalName === 'contoso_size' ? { ...a, MetadataId: '00000000-0000-0000-0000-000000000000' } : a))],
  ['one id for two columns', (rows) => { const title = rows.find((a) => a.LogicalName === 'contoso_title'); return rows.map((a) => (a.LogicalName === 'contoso_size' ? { ...a, MetadataId: title.MetadataId } : a)); }],
]) {
  test(`a change set answered as committed whose columns read back with ${label} confirms none: the build stops, no column created on its own`, async () => {
    const env = await settleEnv();
    env.on('GET', isColumnsRead, reworked(env, (b) => ({ ...b, value: rework(b.value) })));
    const run = await phase(env, specOf([ticket()]));
    assert.ok(run.error, 'the phase stops');
    assert.equal(posts(run, isColumnPost(TABLE)).length, 0);
    assert.deepEqual(run.events.filter((e) => e.status === 'ok' && /^column /.test(e.label)).map((e) => e.label), []);
  });
}

test('a lost change set of which only one column reads back narrates no column as created', async () => {
  const env = await settleEnv();
  env.on('POST', isBatch, async (req, n) => {
    if (n !== 1) return undefined;
    await env.org.request(req);
    tableOf(env, TABLE).Attributes.delete('contoso_size');
    return FAULTS.lost();
  });
  const run = await phase(env, specOf([ticket()]));
  assert.ok(run.error);
  assert.deepEqual(run.events.filter((e) => e.status === 'ok' && /^column /.test(e.label)).map((e) => e.label), []);
});

// --- an existing table whose columns cannot be read: the writer stops, through the whole build --------------------------------------------------------

for (const [label, body] of [['a row with nothing in it', { value: [{}] }], ['a row with no logical name', { value: [{ RequiredLevel: { Value: 'None' } }] }], ['a logical name that is not text', { value: [{ LogicalName: 5 }] }]]) {
  test(`an existing table whose columns read as ${label} stops the build: no column is created`, async () => {
    const env = await settleEnv();
    await withTable(env);
    env.on('GET', isInventory(TABLE), () => json(200, body));
    const run = await phase(env, specOf([ticket(ORDINARY)]));
    assert.ok(run.error, 'the phase stops');
    assert.equal(posts(run, isColumnPost(TABLE)).length + posts(run, isBatch).length, 0);
  });
}

test('with no request client, columns that cannot be discovered stop the writer: no discovery, or one that answers nothing', async () => {
  const { findExistingColumns } = require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js');
  for (const provision of [{}, { findColumns: async () => null }]) {
    await assert.rejects(findExistingColumns(provision, TABLE, () => {}, { stop: true }));
    assert.deepEqual(await findExistingColumns(provision, TABLE, () => {}), [], 'plan keeps reading it as no columns');
  }
});

test('a whole build whose existing table\'s columns answer 503 until the client gives up stops: it is not run again, though a read would then succeed', async () => {
  const org = createLifecycleOrg();
  const original = org.request;
  const wire = [];
  let failing = false;
  let failed = 0;
  org.request = async (r) => {
    const url = decodeURIComponent(r.url).replace(/^https?:\/\/[^/]+\/api\/data\/v9\.\d/, '');
    wire.push({ method: r.method, path: url });
    // The client reads six times before it gives up; the seventh read would succeed.
    if (failing && r.method === 'GET' && url === `/EntityDefinitions(LogicalName='${TABLE}')/Attributes?$select=LogicalName,RequiredLevel` && failed++ < 6) return FAULTS.s503();
    return original(r);
  };
  const h = createLifecycleHarness(org, makeTempDir('settle-inventory-'));
  const first = await h.measure(() => h.build(buildSpec([ticket([])]), { publish: false, sampleData: false, verify: false }));
  assert.equal(first.error, undefined, first.error && first.error.message);
  failing = true;
  wire.length = 0;
  const step = await h.measure(() => h.build(buildSpec([ticket(ORDINARY)]), { publish: false, sampleData: false, verify: false }));
  assert.match(String(step.error && step.error.message), /Attributes\?\$select=LogicalName,RequiredLevel/);
  assert.equal(wire.filter(isLookup).length, 1, 'one attempt');
  assert.deepEqual(wire.filter((r) => r.method === 'POST' && (r.path === '/$batch' || r.path.endsWith('/Attributes'))), []);
});

test('a fresh run whose table\'s columns answer 503 until the client gives up stops: no column is created, though a read would then succeed', () => {
  // Each rule answers the first request it sees, and a request goes to the first rule that answers it: six rules, the first six reads.
  const inventory = "^/EntityDefinitions\\(LogicalName='contoso_ticket'\\)/Attributes\\?\\$select=LogicalName,RequiredLevel";
  const { second, columnCreates } = killedThenRerun('inventory-503', Array.from({ length: 6 }, () => ({ method: 'GET', path: inventory, nth: 1, answer: { status: 503, message: 'Service unavailable.' } })));
  assert.notEqual(second.status, 0);
  assert.equal(columnCreates.length, 0);
});

test('a plan whose table\'s columns cannot be read keeps its warning and goes on', async () => {
  const { planFor, annotateLivePlan } = require('../../../../../../plugins/model-apps/engine/build/writer/plan.js');
  const env = await settleEnv();
  await withTable(env);
  env.on('GET', isInventory(TABLE), () => json(500, { error: { code: '0x80040216', message: 'Read failed.' } }));
  const spec = specOf([ticket(ORDINARY)]);
  const plan = planFor(spec, {});
  const warnings = [];
  await annotateLivePlan(plan, { spec, provision: env.sdk, warn: (m) => warnings.push(String(m)) });
  assert.deepEqual(warnings.filter((w) => /existing columns/.test(w)), ['could not read existing columns for contoso_ticket (HTTP 500) \u2014 treating every declared column as new. Existing ones are de-duplicated by the create\'s already-exists handling; required-level reconciliation is skipped for this table this run.']);
});

// --- what a definitive answer reads: the same as before ---------------------------------------------------------------------------------------------------

for (const [label, spec, matches] of [
  ['a table create', () => specOf([ticket([])]), isTablePost(TABLE)],
  ['a relationship create', () => relSpec([ONE_TO_MANY]), isRelPost(REL)],
]) {
  test(`${label} refused outright asks nothing of the request client after it was sent`, async () => {
    const env = await settleEnv();
    const port = losable(env.sdk);
    let before = null;
    env.on('POST', matches, () => { before = port.asked(); return refusedWith('0x80040203', 'Invalid argument.'); });
    const run = await phase(env, spec(), { provision: port.provision });
    assert.ok(run.error);
    assert.equal(port.asked(), before);
  });
}

test('a column create refused outright asks nothing of the request client after it was sent', async () => {
  const env = await settleEnv();
  await withTable(env);
  const doc = { schemaName: 'contoso_doc', displayName: 'Doc', type: 'File' };
  const port = losable(env.sdk);
  let before = null;
  env.on('POST', isColumnPost(TABLE, 'contoso_doc'), () => { before = port.asked(); return refusedWith('0x80040203', 'Invalid argument.'); });
  const run = await phase(env, specOf([ticket([doc])]), { provision: port.provision });
  assert.ok(run.error);
  assert.equal(port.asked(), before);
});

test('an N:N relationship created as answered does not read a lookup from the answer', async () => {
  const env = await settleEnv();
  const sdk = new Proxy(env.sdk, {
    get(target, key) {
      if (key === 'createRelationship') {
        return async (...a) => Object.defineProperty({ ...(await target.createRelationship(...a)) }, 'lookupLogicalName', { get() { throw new Error('the lookup of an N:N was read'); } });
      }
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(sdk) : value;
    },
  });
  const run = await phase(env, relSpec([MANY_TO_MANY]), { sdk });
  assert.equal(run.error, null, run.error && run.error.stack);
});

// === Closing controls: what counts as proof before a replay, an adoption or a further write ================================================================
const { confirmCommitted, invocationClaims } = require('../../../../../../plugins/model-apps/engine/features/tables/lost-table-read-back.js');
// The sealed evidence of one call whose one `$batch` write was answered `res`, as the session's transport view records it, and whether the
// decision of a change set of `count` operations takes it for a proved refusal (the fallback, or one read and then the fallback).
const WRITE_TAP = Symbol.for('power-platform-skills.model-apps.write-recorder');
const evidenceOf = (res) => {
  const rec = drq.openRecorder({ rejection: () => ({ unsent: false, ended: false, code: null }) });
  rec.hand([]);
  // The account of the plugin's own HTTP client, as it tells a dispatch's receipt (send-hooks.js told): the answer's send history, when it has one.
  const own = Object.getOwnPropertyDescriptor(res, Symbol.for('power-platform-skills.http-send-history'));
  const heard = own ? { count: 1, last: { kind: 'answer', answer: res, res: { headers: res.headers, body: res.body }, history: own.value } } : undefined;
  rec.tap[WRITE_TAP]()(true)('res', res, heard);
  return rec.seal();
};
const provedBy = (evidence, count = 2) => ['refused', 'readOnce'].includes(lrb.decideBatch({ count, lagCodes: new Set() }, evidence, false).kind);
// An answer as a client that accounts for its sends gives it: one send, none earlier in doubt, under the registered send-history symbol.
const accounted = (res) => Object.defineProperty(res, Symbol.for('power-platform-skills.http-send-history'), { value: { sends: 1, earlierAmbiguous: false } });
const JSON_TYPE = { 'content-type': 'application/json; odata.metadata=minimal' };
const { findExistingColumns } = require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js');
// A change set's multipart answer, part by part (`id` the Content-ID, left out when undefined). `tail` closes the change set and the batch
// ('both'), the change set only ('inner'), or nothing.
const multipart = (parts, { status = 400, tail = 'both' } = {}) => ({
  statusCode: status,
  headers: { 'content-type': 'multipart/mixed; boundary=batchresponse_m' },
  body: ['--batchresponse_m', 'Content-Type: multipart/mixed; boundary=changesetresponse_m', '',
    ...parts.flatMap((p) => ['--changesetresponse_m', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', ...(p.id === undefined ? [] : [`Content-ID: ${p.id}`]), '',
      `HTTP/1.1 ${p.status || '400 Bad Request'}`, 'Content-Type: application/json; odata.metadata=minimal', '', typeof p.body === 'string' ? p.body : JSON.stringify(p.body)]),
    ...(tail === 'both' ? ['--changesetresponse_m--', '--batchresponse_m--', ''] : tail === 'inner' ? ['--changesetresponse_m--', ''] : [''])].join('\r\n'),
});
// The platform's answer for a SQL deadlock victim (the last SQL number it gives is 1205), and two that only look like one.
const DEADLOCK = ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205';
const deadlockJson = () => json(500, { error: { code: '0x80044150', message: DEADLOCK } });
const deadlockParts = () => multipart([{ id: 1, status: '500 Internal Server Error', body: { error: { code: '0x80044150', message: DEADLOCK } } }], { status: 500 });
const CANCEL = () => ({ error: 'The request was cancelled' });
const LAG = () => batchRefused({ code: '0x80040216', message: 'An unexpected error occurred.' });
const columnPosts = (run) => posts(run, isColumnPost(TABLE)).length;
const okColumns = (run) => run.events.filter((e) => e.status === 'ok' && /^column /.test(e.label)).map((e) => e.label);

// --- 1. dispatch, cancellation and deadlock ---

for (const [label, answer] of [['at its first send', (req, n) => (n === 1 ? CANCEL() : undefined)], ['when it is sent again after the table\'s lag', (req, n) => (n === 1 ? LAG() : n === 2 ? CANCEL() : undefined)]]) {
  test(`a change set this run cancelled after it was handed over ${label} ends the run: nothing is created on its own or written after it`, async () => {
    const env = await settleEnv();
    env.on('POST', isBatch, answer);
    const run = await phase(env, specOf([lengthy(ORDINARY)]));
    assert.ok(run.error, 'the phase stops');
    assert.ok(stoppedMarked(run), 'a cancellation does not prove that the change set rolled back');
    assert.equal(columnPosts(run), 0);
    const batches = posts(run, isBatch);
    assert.deepEqual(writesAfter(run, batches[batches.length - 1]).map((r) => `${r.method} ${r.path}`), []);
  });
}

for (const [label, answer] of [
  ['501', () => json(501, { error: { code: '0x80040216', message: 'Not implemented.' } })],
  ['599', () => json(599, { error: { code: '0x80040216', message: 'Network connect timeout.' } })],
  ['503 whose service text says it was cancelled', () => json(503, { error: { code: '0x80040216', message: 'The request was canceled.' } })],
]) {
  test(`a change set answered ${label} that did not land is read by key: no column is created on its own`, async () => {
    const env = await settleEnv();
    env.on('POST', isBatch, answer);
    const run = await phase(env, specOf([ticket()]));
    assert.ok(run.error);
    assert.ok(stoppedMarked(run));
    assert.equal(columnPosts(run), 0);
    assert.ok(reads(run, isColumnKeyRead(TABLE, 'contoso_title')).length > 0);
  });
}

for (const [label, answer] of [['as one error', deadlockJson], ['in its change set', deadlockParts]]) {
  decision(`a change set that lost a SQL deadlock, answered ${label}, keeps what it always did: one read of the columns, then one by one`, async () => {
    const env = await settleEnv();
    env.on('POST', isBatch, answer);
    const run = await phase(env, specOf([ticket()]));
    assert.equal(run.error, null, run.error && run.error.stack);
    assert.equal(posts(run, isBatch).length, 1);
    assert.equal(reads(run, isColumnsRead).length, 1);
    assert.equal(reads(run, isColumnKeyRead(TABLE, 'contoso_title')).length, 0);
    assert.equal(columnPosts(run), 2);
    assert.ok(run.warnings.some((w) => /creating them one by one/.test(w)), run.warnings.join('\n'));
  });
}

decision('a change set sent again after the table\'s lag that then lost a SQL deadlock keeps what it always did: its columns one by one', async () => {
  const env = await settleEnv();
  env.on('POST', isBatch, (req, n) => (n === 1 ? LAG() : n === 2 ? deadlockJson() : undefined));
  const run = await phase(env, specOf([ticket()]));
  assert.equal(run.error, null, run.error && run.error.stack);
  assert.equal(posts(run, isBatch).length, 2);
  assert.equal(columnPosts(run), 2);
});

for (const [label, message, code] of [
  ['a generic SQL error', ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 2627', '0x80044150'],
  ['a SQL error that quotes 1205 before its own number', ' Sql error: Generic SQL error. Sql Number: 1205. Sql Number: 547', '0x80044150'],
  ['another code that quotes 1205', ' Sql Number: 1205', '0x80040216'],
]) {
  test(`a change set answered 500 with ${label} is not a deadlock: its columns are read by key, none created on its own`, async () => {
    const env = await settleEnv();
    env.on('POST', isBatch, () => json(500, { error: { code, message } }));
    const run = await phase(env, specOf([ticket()]));
    assert.ok(run.error);
    assert.equal(columnPosts(run), 0);
    assert.ok(reads(run, isColumnKeyRead(TABLE, 'contoso_title')).length > 0);
  });
}

// --- 2. a refusal is proved by the answer itself ---

decision('a change set refused with a message and no code keeps what it always did: one by one', async () => {
  const env = await settleEnv();
  env.on('POST', isBatch, () => batchRefused({ message: 'The attribute display name is not valid.' }));
  const run = await phase(env, specOf([ticket()]));
  assert.equal(run.error, null, run.error && run.error.stack);
  assert.equal(columnPosts(run), 2);
});

for (const [label, answer] of [
  ['400 with an empty error', () => json(400, { error: {} })],
  ['400 whose code is a number', () => json(400, { error: { code: 5, message: 'Invalid argument.' } })],
  ['400 whose message is blank', () => json(400, { error: { code: '0x80040203', message: '  ' } })],
  ['400 whose message is not text', () => json(400, { error: { code: '0x80040203', message: 7 } })],
  ['400 whose only code is in its text', () => ({ statusCode: 400, headers: { 'content-type': 'text/plain' }, body: 'Error 0x80040203: Invalid argument.' })],
  ['400 whose part says 200 with an error inside', () => multipart([{ id: 1, status: '200 OK', body: { error: { code: '0x80040203', message: 'Invalid argument.' } } }])],
  ['400 whose batch is never closed', () => multipart([{ id: 1, body: { error: { code: '0x80040203', message: 'Invalid argument.' } } }], { tail: 'inner' })],
  ['400 for an operation it did not send', () => multipart([{ id: 7, body: { error: { code: '0x80040203', message: 'Invalid argument.' } } }])],
  ['400 for one operation twice', () => multipart([{ id: 1, body: { error: { code: '0x80040203', message: 'Invalid argument.' } } }, { id: 1, body: { error: { code: '0x80040203', message: 'Invalid argument.' } } }])],
  ['400 for an operation it does not name', () => multipart([{ body: { error: { code: '0x80040203', message: 'Invalid argument.' } } }])],
  ['400 whose part holds an empty error', () => multipart([{ id: 1, body: { error: {} } }])],
]) {
  test(`a change set answered ${label} proves no refusal: its columns are read by key, none created on its own`, async () => {
    const env = await settleEnv();
    env.on('POST', isBatch, answer);
    const run = await phase(env, specOf([ticket()]));
    assert.ok(run.error, 'the phase stops');
    assert.ok(stoppedMarked(run));
    assert.equal(columnPosts(run), 0);
    assert.ok(reads(run, isColumnKeyRead(TABLE, 'contoso_title')).length > 0);
  });
}

decision('a service protection 429 proves the change set refused only when every earlier send of it is accounted for', () => {
  const HISTORY = Symbol.for('power-platform-skills.http-send-history');
  const throttled = (code, history) => {
    const res = { status: 429, headers: JSON_TYPE, body: JSON.stringify({ error: { code, message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } }) };
    if (history) Object.defineProperty(res, HISTORY, { value: history, enumerable: false });
    return evidenceOf(res);
  };
  assert.equal(provedBy(throttled('0x80072322', { sends: 3, earlierAmbiguous: false })), true, 'clean history');
  assert.equal(provedBy(throttled('0x80072322', { sends: 1, earlierAmbiguous: true })), false, 'one send, but an earlier send of the same request in doubt');
  assert.equal(provedBy(throttled('0x80072322', { sends: 2, earlierAmbiguous: true })), false, 'an earlier send in doubt');
  assert.equal(provedBy(throttled('0x80072322')), false, 'no history');
  assert.equal(provedBy(throttled('0x80071151', { sends: 1, earlierAmbiguous: false })), false, 'the customization lock');
});

// --- 3. a refusal the SDK proved inside the change set: what the builder can see of it ---

const THROTTLED_PART = (id = 1) => ({ id, status: '429 Too Many Requests', body: { error: { code: '0x80072322', message: 'Number of requests exceeded the limit.' } } });

decision('a change set whose every operation was throttled, its answer whole and its sends accounted for, keeps what it always did: its columns one by one', async () => {
  const env = await settleEnv();
  env.on('POST', isBatch, () => multipart([THROTTLED_PART(1), THROTTLED_PART(2)], { status: 200 }));
  const run = await phase(env, specOf([ticket()]));
  assert.equal(run.error, null, run.error && run.error.stack);
  assert.equal(columnPosts(run), 2);
});

for (const [label, answer] of [
  ['whose throttled answer is cut short', () => multipart([THROTTLED_PART(1), THROTTLED_PART(2)], { tail: 'none' })],
  ['whose throttled answer, a success, names one of its two operations', () => multipart([THROTTLED_PART(1)], { status: 200 })],
  ['whose answer, a refusal, holds throttled operations', () => multipart([THROTTLED_PART(1), THROTTLED_PART(2)])],
]) {
  test(`a change set ${label} is not created one by one: its answer does not prove that it rolled back`, async () => {
    const env = await settleEnv();
    env.on('POST', isBatch, answer);
    const run = await phase(env, specOf([ticket()]));
    assert.ok(run.error, 'the phase stops');
    assert.equal(columnPosts(run), 0);
  });
}

// --- 4. strict identity ---

test('an auto-number column read back with its format in another case is another column: not adopted; the exact format is', async () => {
  const column = { schemaName: 'contoso_title', type: 'AutoNumber', autoNumberFormat: 'UP-{SEQNUM:4}' };
  const other = await settleTitle(titleAnswers({ MetadataId: ID, AutoNumberFormat: 'up-{SEQNUM:4}', FormatName: { Value: 'Text' } }), column);
  assert.ok(other.error, 'not adopted');
  const same = await settleTitle(titleAnswers({ MetadataId: ID, AutoNumberFormat: 'UP-{SEQNUM:4}', FormatName: { Value: 'Text' } }), column);
  assert.equal(same.error, undefined, same.error && same.error.message);
});

test('a column read back with its schema name in another case than the one sent is not adopted', async () => {
  const out = await settleTitle(titleAnswers({ MetadataId: ID, AutoNumberFormat: null, FormatName: { Value: 'Text' } }, { SchemaName: 'Contoso_Title' }));
  assert.ok(out.error, 'not adopted');
});

for (const [label, body] of [
  ['no logical name', { ...TABLE_BODY, LogicalName: undefined }],
  ['a logical name with spaces around it', { ...TABLE_BODY, LogicalName: ` ${TABLE}` }],
  ['the nil id', { ...TABLE_BODY, MetadataId: '00000000-0000-0000-0000-000000000000' }],
  ['an id that is not a GUID', { ...TABLE_BODY, MetadataId: '1111-2222' }],
  ['an id with spaces around it', { ...TABLE_BODY, MetadataId: ` ${ID}` }],
]) {
  test(`a table read back with ${label} is not adopted`, async () => {
    const out = await settled(settleTable, { provision: readerAnswering(() => ({ status: 200, body: body })), entity: { schemaName: TABLE } });
    assert.ok(out.error, 'not adopted');
  });
}

for (const [label, cast] of [
  ['another id than its base read', { MetadataId: ID2 }],
  ['the nil id', { MetadataId: '00000000-0000-0000-0000-000000000000' }],
  ['an id that is not a GUID', { MetadataId: 'not-a-guid' }],
  ['its lookup with spaces around it', { ReferencingAttribute: ' contoso_parentid' }],
  ['a blank lookup', { ReferencingAttribute: '' }],
  ['its lookup behind a getter', Object.defineProperty({}, 'ReferencingAttribute', { get: () => 'contoso_parentid', enumerable: true })],
]) {
  test(`a relationship whose cast states ${label} is not adopted`, async () => {
    const out = await settleRel(relAnswers(cast));
    assert.ok(out.error, 'not adopted');
  });
}

const NN_CAST = { SchemaName: NN, Entity1LogicalName: 'contoso_parent', Entity2LogicalName: TABLE, IntersectEntityName: NN, Entity1IntersectAttribute: 'contoso_parentid', Entity2IntersectAttribute: 'contoso_ticketid' };
const nnAnswers = (cast) => (url) => (url.includes('ManyToManyRelationshipMetadata')
  ? { status: 200, body: { ...NN_CAST, ...cast } }
  : { status: 200, body: { MetadataId: ID, SchemaName: NN, RelationshipType: 'ManyToManyRelationship' } });
const settleNn = (answer) => settled(settleRelationship, { provision: readerAnswering(answer), schema: NN, declared: { ...MANY_TO_MANY, schemaName: NN } });

test('an N:N relationship is adopted only when its cast states each link column as plain text', async () => {
  const same = await settleNn(nnAnswers({}));
  assert.equal(same.error, undefined, same.error && same.error.message);
  for (const field of ['Entity1IntersectAttribute', 'Entity2IntersectAttribute', 'IntersectEntityName']) {
    for (const value of [undefined, '', '  ', ` ${NN_CAST[field]}`, 5]) {
      const out = await settleNn(nnAnswers({ [field]: value }));
      assert.ok(out.error, `${field} = ${JSON.stringify(value)}: not adopted`);
    }
  }
});

test('a calculated, rollup or global choice column whose answer was lost is read, and stops: the read cannot prove its definition', async () => {
  const answer = (url) => ({ status: 200, body: { MetadataId: ID, LogicalName: 'contoso_title', SchemaName: 'contoso_title', AttributeTypeName: { Value: 'IntegerType' }, SourceType: 0 } });
  for (const column of [{ type: 'Integer', source: 'Calculated' }, { type: 'Integer', source: 'Rollup' }, { type: 'Choice', globalChoice: 'contoso_size' }]) {
    const out = await settleTitle(answer, { schemaName: 'contoso_title', ...column });
    assert.ok(out.error, JSON.stringify(column));
  }
});

// --- 5. the whole set, and every round alike ---

test('a change set answered as committed whose columns read back at once costs one read and no wait', async () => {
  const env = await settleEnv();
  const run = await phase(env, specOf([ticket()]));
  assert.equal(run.error, null, run.error && run.error.stack);
  assert.equal(reads(run, isColumnsRead).length, 1);
  assert.equal(reads(run, isColumnKeyRead(TABLE, 'contoso_title')).length, 0);
  assert.deepEqual(run.waits, []);
});

// The n-th read of a committed change set's columns answers `rows(n, real)`, real being the fake's own rows.
const committedListing = (rows) => async (env) => env.on('GET', isColumnsRead, async (req, n) => {
  const res = await env.org.request(req);
  const body = JSON.parse(res.body);
  return { ...res, body: JSON.stringify({ ...body, value: rows(n, body.value) }) };
});
const pick = (rows, name, id) => { const row = rows.find((a) => a.LogicalName === name); return { ...row, MetadataId: id || row.MetadataId }; };
for (const [label, rows] of [
  ['one id for one column, then the same id for another', (n, real) => (n === 1 ? [pick(real, 'contoso_title', ID)] : [pick(real, 'contoso_title', ID), pick(real, 'contoso_size', ID)])],
  ['one id for a column, then another id for it', (n, real) => (n === 1 ? [pick(real, 'contoso_title', ID)] : [pick(real, 'contoso_title', ID2), pick(real, 'contoso_size')])],
]) {
  test(`a change set answered as committed whose reads state ${label} confirms none: the build stops, nothing created on its own`, async () => {
    const env = await settleEnv();
    await committedListing(rows)(env);
    const run = await phase(env, specOf([ticket()]));
    assert.ok(run.error, 'the phase stops');
    assert.equal(columnPosts(run), 0);
    assert.deepEqual(okColumns(run), []);
    assert.match(String(run.error.message), /answered as committed/);
  });
}

test('a change set answered as committed whose reads state one column the same way twice, then the other, is adopted whole', async () => {
  const env = await settleEnv();
  await committedListing((n, real) => (n === 1 ? [pick(real, 'contoso_title')] : real))(env);
  const run = await phase(env, specOf([ticket()]));
  assert.equal(run.error, null, run.error && run.error.stack);
  assert.equal(reads(run, isColumnsRead).length, 2);
  assert.deepEqual(run.waits, [1000]);
});

test('a change set answered as committed whose column reads back with an id this run already adopted for something else confirms none', async () => {
  const claims = new Map();
  const listed = { dataverse: { get: async () => ({ status: 200, body: { value: [{ LogicalName: 'contoso_title', MetadataId: ID }] } }) } };
  const held = await settled(settleTable, { provision: readerAnswering(() => ({ status: 200, body: TABLE_BODY })), entity: { schemaName: TABLE }, claims });
  assert.equal(held.error, undefined);
  const out = await confirmCommitted(listed, { logicalName: TABLE }, TABLE, [{ schemaName: 'contoso_title' }], { sleep: async () => {}, claims });
  assert.ok(out.terminal, 'the id is the table\'s');
  assert.equal(out.map.size, 0);
});

// --- 6. an adoption holds for the next attempt of the same build ---

const LOOKUP = `/EntityDefinitions(LogicalName='${TABLE}')?$select=LogicalName,EntitySetName`;
const INVENTORY = `/EntityDefinitions(LogicalName='${TABLE}')/Attributes?$select=LogicalName,RequiredLevel`;
const COLUMNS = `/EntityDefinitions(LogicalName='${TABLE}')/Attributes`;
const without = async (res, name) => ({ ...res, body: JSON.stringify({ ...JSON.parse(res.body), value: JSON.parse(res.body).value.filter((a) => a.LogicalName !== name && a.SchemaName !== name) }) });
const lockOnce = () => ({ ...LOCK_429(), headers: { 'content-type': 'application/json', 'retry-after': '0' } });
// A whole build whose `adopted` create lands with a 503, whose `retried` create is refused once with the customization lock (which runs the
// build again), and whose second attempt reads `hide(url)` as leaving the adopted one out. Counts each create by `nameOf(r, url)`.
async function adoptedThenRetried({ entities, relationships, adopted, retried, nameOf, hide, extra }) {
  const creates = new Map();
  let attempt = 0;
  const out = await wholeBuild(entities, async (r, url, original) => {
    if (r.method === 'GET' && url === LOOKUP) attempt += 1;
    const name = r.method === 'POST' ? nameOf(r, url) : null;
    if (name) {
      creates.set(name, (creates.get(name) || 0) + 1);
      if (name === adopted && creates.get(name) === 1) { await original(r); return FAULTS.s503(); }
      if (name === retried && creates.get(name) === 1) return lockOnce();
    }
    if (attempt === 2 && r.method === 'GET' && hide(url)) return without(await original(r), adopted.split(':').pop());
    return extra ? extra(r, url, attempt) : undefined;
  }, relationships);
  return { ...out, creates, attempts: () => attempt };
}
const columnName = (r, url) => (url === COLUMNS ? `column:${JSON.parse(r.body).SchemaName}` : url === '/$batch' ? 'batch' : null);
const DOCS = [{ schemaName: 'contoso_doc', displayName: 'Doc', type: 'File' }, { schemaName: 'contoso_doc2', displayName: 'Doc 2', type: 'File' }];

test('a column adopted after an uncertain create is not created again by the next attempt of the build, whose column list leaves it out', async () => {
  const out = await adoptedThenRetried({ entities: [ticket(DOCS)], adopted: 'column:contoso_doc', retried: 'column:contoso_doc2', nameOf: columnName, hide: (url) => url === INVENTORY });
  assert.equal(out.attempts(), 2, out.log.join('\n'));
  assert.equal(out.creates.get('column:contoso_doc'), 1, out.wire.filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.path}`).join('\n'));
  assert.equal(out.step.error, undefined, out.step.error && out.step.error.message);
});

test('a column adopted after an uncertain create that its next attempt then reads as missing stops: it is not created again', async () => {
  const out = await adoptedThenRetried({ entities: [ticket(DOCS)], adopted: 'column:contoso_doc', retried: 'column:contoso_doc2', nameOf: columnName, hide: (url) => url === INVENTORY,
    extra: (r, url, attempt) => (attempt === 2 && r.method === 'GET' && url.startsWith(`${COLUMNS}(LogicalName='contoso_doc')`) ? notFound('contoso_doc') : undefined) });
  assert.equal(out.creates.get('column:contoso_doc'), 1);
  assert.ok(out.step.error, 'the build stops');
});

test('a column of a change set adopted after an uncertain answer is not created on its own by the next attempt of the build', async () => {
  const out = await adoptedThenRetried({ entities: [ticket([...ORDINARY, DOCS[1]])], adopted: 'batch:contoso_title', retried: 'column:contoso_doc2',
    nameOf: (r, url) => (url === '/$batch' ? 'batch:contoso_title' : columnName(r, url)), hide: (url) => url === INVENTORY });
  assert.equal(out.attempts(), 2, out.log.join('\n'));
  assert.equal(out.creates.get('batch:contoso_title'), 1);
  assert.equal(out.creates.get('column:contoso_title'), undefined, out.wire.filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.path}`).join('\n'));
});

test('a relationship adopted after an uncertain create is not created again by the next attempt of the build, whose probe leaves it out', async () => {
  const relName = (r, url) => (url === '/RelationshipDefinitions' ? `relationship:${JSON.parse(r.body).SchemaName}` : null);
  const out = await adoptedThenRetried({ entities: [parent, ticket([])], relationships: [ONE_TO_MANY, MANY_TO_MANY], adopted: `relationship:${REL}`, retried: `relationship:${NN}`,
    nameOf: relName, hide: (url) => /^\/EntityDefinitions\(LogicalName='contoso_parent'\)\/OneToManyRelationships\?/.test(url) });
  assert.equal(out.attempts(), 2, out.log.join('\n'));
  assert.equal(out.creates.get(`relationship:${REL}`), 1, out.wire.filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.path}`).join('\n'));
});

// --- 7. the column inventory, on both seams ---

for (const [label, answer] of [
  ['an empty object', () => json(200, {})],
  ['null', () => json(200, null)],
  ['a list that is null', () => json(200, { value: null })],
  ['a list that is an object', () => json(200, { value: {} })],
  ['a hole in its list', () => json(200, { value: [null, { LogicalName: 'contoso_title' }] })],
  ['a blank name', () => json(200, { value: [{ LogicalName: '' }] })],
  ['a name of spaces', () => json(200, { value: [{ LogicalName: '   ' }] })],
  ['a name with spaces around it', () => json(200, { value: [{ LogicalName: ' contoso_title' }] })],
  ['a read that never answers', () => FAULTS.lost()],
]) {
  test(`an existing table whose columns read as ${label} stops before any column is sent`, async () => {
    const env = await settleEnv();
    await withTable(env);
    env.on('GET', isInventory(TABLE), answer);
    const run = await phase(env, specOf([ticket(ORDINARY)]));
    assert.ok(run.error, 'the phase stops');
    assert.equal(columnPosts(run) + posts(run, isBatch).length, 0);
    assert.equal(stoppedMarked(run), false, 'a read is not a lost write');
  });
}

test('a table found after its create whose columns read with a padded name stops before any column is sent', async () => {
  const env = await settleEnv();
  env.on('POST', isTablePost(TABLE), (req, n) => (n === 1 ? env.land(FAULTS.lost())(req) : undefined));
  env.on('GET', isInventory(TABLE), () => json(200, { value: [{ LogicalName: 'contoso_name ' }] }));
  const run = await phase(env, specOf([ticket(ORDINARY)]));
  assert.ok(run.error);
  assert.equal(columnPosts(run) + posts(run, isBatch).length, 0);
});

test('an existing table whose columns read without their required level goes on: the level is not required of the list', async () => {
  const env = await settleEnv();
  await withTable(env);
  env.on('GET', isInventory(TABLE), reworked(env, (b) => ({ ...b, value: b.value.map((a) => ({ LogicalName: a.LogicalName })) })));
  const run = await phase(env, specOf([ticket(ORDINARY)]));
  assert.equal(run.error, null, run.error && run.error.stack);
  assert.equal(columnPosts(run), 2);
});

test('with no request client, the writer stops on a discovery list it cannot use; plan reads the same lists as it did', async () => {
  const of = (rows) => ({ findColumns: async () => rows });
  for (const rows of [{}, [null], [{}], [{ logicalName: 5 }], [{ logicalName: ' contoso_title' }], [{ schemaName: '' }], [{ logicalName: 'contoso_title', schemaName: 'contoso_Size' }], [, { logicalName: 'contoso_title' }],
    [{ logicalName: 'not a logical name' }], [{ logicalName: 'contoso_title' }, { schemaName: 'Contoso_Title' }]]) {
    await assert.rejects(findExistingColumns(of(rows), TABLE, () => {}, { stop: true }), undefined, JSON.stringify(rows));
  }
  for (const [rows, writer] of [
    [[], []],
    [[{ logicalName: 'contoso_title' }], [{ logicalName: 'contoso_title' }]],
    [[{ schemaName: 'contoso_Title' }], [{ logicalName: 'contoso_title' }]],
    [[{ logicalName: 'contoso_title', schemaName: 'contoso_Title' }], [{ logicalName: 'contoso_title' }]],
    [[{ logicalName: 'contoso_title', RequiredLevel: { Value: 'ApplicationRequired' } }], [{ logicalName: 'contoso_title', RequiredLevel: { Value: 'ApplicationRequired' } }]],
    [[Object.create({ logicalName: 'contoso_other' }, { schemaName: { value: 'contoso_Title', enumerable: true } })], [{ logicalName: 'contoso_title' }]],
  ]) {
    assert.deepEqual(await findExistingColumns(of(rows), TABLE, () => {}, { stop: true }), writer, JSON.stringify(rows));
    assert.equal(await findExistingColumns(of(rows), TABLE, () => {}), rows, 'plan reads the list as it did');
  }
});

test('a fresh run whose table\'s columns answer a success with no list stops: nothing is written after that read', () => {
  const inventory = "^/EntityDefinitions\\(LogicalName='contoso_ticket'\\)/Attributes\\?\\$select=LogicalName,RequiredLevel";
  const { second, columnCreates } = killedThenRerun('inventory-nolist', [{ method: 'GET', path: inventory, nth: 1, answer: { status: 200, message: 'not a list' } }]);
  assert.notEqual(second.status, 0);
  assert.equal(columnCreates.length, 0);
  const at = second.requests.findIndex((r) => r.method === 'GET' && /Attributes\?\$select=LogicalName,RequiredLevel/.test(decodeURIComponent(r.url)));
  assert.ok(at >= 0);
  assert.deepEqual(second.requests.slice(at + 1).filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.url}`), []);
});

// --- 8. a stop wins over every write path ---

test('a whole build stopped on its column inventory writes nothing after the read, and the stop is not marked as a lost write', async () => {
  const org = createLifecycleOrg();
  const original = org.request;
  const wire = [];
  let failing = false;
  org.request = async (r) => {
    const url = decodeURIComponent(r.url).replace(/^https?:\/\/[^/]+\/api\/data\/v9\.\d/, '');
    wire.push({ method: r.method, path: url });
    if (failing && r.method === 'GET' && url === INVENTORY) return json(200, { value: [{ LogicalName: ' contoso_title' }] });
    return original(r);
  };
  const h = createLifecycleHarness(org, makeTempDir('settle-stop-'));
  const first = await h.measure(() => h.build(buildSpec([ticket([])]), { publish: false, sampleData: false, verify: false }));
  assert.equal(first.error, undefined, first.error && first.error.message);
  failing = true;
  wire.length = 0;
  const step = await h.measure(() => h.build(buildSpec([lengthy(ORDINARY)]), { publish: true, sampleData: false, verify: false }));
  assert.ok(step.error, 'the build stops');
  assert.equal(causeChain(step.error).some(lostWriteStopped), false);
  const at = wire.findIndex((r) => r.method === 'GET' && r.path === INVENTORY);
  assert.deepEqual(wire.slice(at + 1).filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.path}`), []);
  assert.equal(wire.filter(isLookup).length, 1, 'one attempt');
});

// A create's failure and a read's failure that carry local paths, a query secret, a token and a raw body: none reaches what the maker reads.
const LEAKY_CREATE = () => Object.assign(new Error('HTTP 503 from https://contoso.crm.dynamics.com/api/data/v9.2/EntityDefinitions?sig=s3cr3tvalue: {"error":{"code":"0x80040216","message":"cache at C:\\\\Users\\\\maker\\\\AppData\\\\x.json and /home/maker/.cache/y.json, Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl"}}'), { code: 'CONNECTION_ERROR', statusCode: 503 });
const LEAKS = /Users|AppData|home\/maker|var\/lib|work\\maker|s3cr3t|eyJ|\{"error"/;
for (const [label, reader] of [
  ['returns a failure', () => ({ status: 500, body: { error: { code: '0x80040216', message: 'see /var/lib/maker/secret.txt and D:\\work\\maker\\dump.txt token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln' } } })],
  ['throws', () => { throw new Error("ENOENT: no such file, open '/home/maker/.config/token.json' Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln"); }],
]) {
  test(`a settlement whose read ${label} names its GET and the target, keeps the two failures apart, and repeats no path, secret, token or body`, async () => {
    const warnings = [];
    let error;
    const original = LEAKY_CREATE();
    try { await settleTable(original, { provision: readerAnswering(reader), entity: { schemaName: TABLE }, sleep: async () => {}, warn: (m) => warnings.push(m), claims: new Map() }); } catch (e) { error = e; }
    assert.ok(error);
    for (const text of [...warnings, error.message]) assert.doesNotMatch(String(text), LEAKS);
    assert.match(error.message, /table contoso_ticket/);
    assert.match(error.message, /GET \/EntityDefinitions\(LogicalName='contoso_ticket'\)/);
    assert.ok(causeChain(error).includes(original), 'the create\'s own failure is kept under the stop');
  });
}

test('the claims of one invocation are kept across its attempts', () => {
  const tables = new Set();
  assert.equal(invocationClaims(tables), invocationClaims(tables));
});

// === Allow-list evidence: what an answer must state, and nothing it may leave open ============================================================
const HISTORY_KEY = Symbol.for('power-platform-skills.http-send-history');
const BATCH_URL = 'https://contoso.crm.dynamics.com/api/data/v9.2/$batch';
// The SDK's failure of a change set as the HTTP client hands it on: its status, its url, and its answer's text as `cause`.
const batchError = (status, text, message = `HTTP ${status} from ${BATCH_URL}`) => Object.assign(new Error(message), { code: 'CONNECTION_ERROR', statusCode: status, url: BATCH_URL, cause: text });
// An SDK whose calls are the session's own but whose `createColumns`, on every view of it too, is `createColumns(target, ...args)`.
function swappingColumns(sdk, createColumns) {
  const over = (target) => new Proxy(target, {
    get(t, key) {
      if (key === 'createColumns') return (...args) => createColumns(t, ...args);
      if (key === 'withTransport') return (wrap) => over(t.withTransport(wrap));
      const value = Reflect.get(t, key, t);
      return typeof value === 'function' ? value.bind(t) : value;
    },
  });
  return over(sdk);
}
const CASE = 'contoso_case';
const caseTable = () => ({ ...ticket([{ schemaName: 'contoso_note', displayName: 'Note', type: 'Text' }, { schemaName: 'contoso_rank', displayName: 'Rank', type: 'Integer' }]), schemaName: CASE, displayName: 'Case', pluralName: 'Cases' });

// --- 1. a send whose failure has no answer of its own is never taken for unsent; a deadlock is a 500 ---

test('a change set whose call fails after its send with no answer of its own is not created one by one: its columns are read, and found, used', async () => {
  const env = await settleEnv();
  const sdk = swappingColumns(env.sdk, async (t, ...args) => { await t.createColumns(...args); throw new Error('the session closed'); });
  const run = await phase(env, specOf([ticket()]), { sdk });
  assert.equal(run.error, null, run.error && run.error.stack);
  assert.equal(posts(run, isBatch).length, 1);
  assert.equal(columnPosts(run), 0);
});

test('a change set answered 503 with the words of a SQL deadlock is no deadlock: read by key, none created on its own', async () => {
  const env = await settleEnv();
  env.on('POST', isBatch, () => json(503, { error: { code: '0x80044150', message: DEADLOCK } }));
  const run = await phase(env, specOf([ticket()]));
  assert.ok(run.error);
  assert.ok(stoppedMarked(run));
  assert.equal(columnPosts(run), 0);
  assert.ok(reads(run, isColumnKeyRead(TABLE, 'contoso_title')).length > 0);
});

// A change set handed over by the HTTP client and then rejected with Node's abort on the sends `aborts(n)` picks (`wrapClient` for settleEnv: a
// layer of this run's over the plugin's own client); the call then fails with `rethrow(error)`, which carries no URL of the request (`sdk(env)`).
const ABORTED = () => Object.assign(new Error('This operation was aborted'), { name: 'AbortError', code: 'ABORT_ERR' });
function abortingSends(aborts, rethrow) {
  let n = 0;
  let aborted = false;
  const wrapClient = (client) => new Proxy(client, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (key !== 'postRaw' || typeof value !== 'function') return value;
      return async (...args) => {
        const res = await Reflect.apply(value, target, args);
        if (!/\/\$batch$/.test(String(args[0]))) return res;
        aborted = aborts(++n);
        if (aborted) throw ABORTED();
        return res;
      };
    },
  });
  const sdk = (env) => swappingColumns(env.sdk, async (t, ...args) => { try { return await t.createColumns(...args); } catch (e) { throw aborted ? rethrow(e) : e; } });
  return { wrapClient, sdk };
}
// The reads of the change set's columns after `req` (the lag's own read before its resend comes before it).
const columnReadsAfter = (run, req) => run.wire.slice(run.wire.indexOf(req) + 1).filter((r) => r.method === 'GET' && (isColumnsRead(r.path) || ORDINARY.some((c) => isColumnKeyRead(TABLE, c.schemaName)(r.path)))).length;
// At its first send a cancellation ends the run with no write permission needed (decideBatch), so that case runs over the plugin as it is; only
// the resend after the table's lag needs one, and is a decision control.
for (const [when, lag] of [['at its first send', false], ['when it is sent again after the table\'s lag', true]]) {
  const pin = lag ? decision : test;
  for (const [said, rethrow] of [['as Node\'s abort', () => ABORTED()], ['in words of its own', () => new Error('the session closed')]]) {
    pin(`a change set handed over and then aborted by this run ${when}, failing ${said}, ends the run: nothing is read, adopted, created on its own or written after it`, async () => {
      const aborting = abortingSends((n) => n === (lag ? 2 : 1), rethrow);
      const env = await settleEnv({ wrapClient: aborting.wrapClient });
      if (lag) env.on('POST', isBatch, (req, n) => (n === 1 ? LAG() : undefined));
      const run = await phase(env, specOf([lengthy(ORDINARY)]), { sdk: aborting.sdk(env) });
      assert.ok(run.error, 'the phase stops');
      assert.ok(stoppedMarked(run), 'a cancellation after handover does not prove that the change set rolled back');
      assert.equal(posts(run, isBatch).length, lag ? 2 : 1);
      const batches = posts(run, isBatch);
      assert.equal(columnReadsAfter(run, batches[batches.length - 1]), 0, 'a cancellation is not read back');
      assert.equal(columnPosts(run), 0);
      assert.deepEqual(okColumns(run), []);
      assert.deepEqual(writesAfter(run, batches[batches.length - 1]).map((r) => `${r.method} ${r.path}`), []);
    });
  }
  pin(`a change set whose send was answered and whose call this run then cancelled ${when} ends the run: the answer it got is not read back or adopted`, async () => {
    let calls = 0;
    const env = await settleEnv();
    if (lag) env.on('POST', isBatch, (req, n) => (n === 1 ? LAG() : undefined));
    const sdk = swappingColumns(env.sdk, async (t, ...args) => {
      const last = ++calls === (lag ? 2 : 1);
      let out;
      try { out = await t.createColumns(...args); } catch (e) { if (!last) throw e; }
      if (last) throw ABORTED();
      return out;
    });
    const run = await phase(env, specOf([lengthy(ORDINARY)]), { sdk });
    assert.ok(run.error, 'the phase stops');
    assert.ok(stoppedMarked(run), 'a cancellation after handover wins over the answer the send got');
    const batches = posts(run, isBatch);
    assert.equal(batches.length, lag ? 2 : 1);
    assert.equal(columnReadsAfter(run, batches[batches.length - 1]), 0, 'a cancellation is not read back');
    assert.equal(columnPosts(run), 0);
    assert.deepEqual(okColumns(run), []);
    assert.deepEqual(writesAfter(run, batches[batches.length - 1]).map((r) => `${r.method} ${r.path}`), []);
  });
}

// A deadlock victim's columns read once: one id stated for two columns is a contradiction, not an absence; two ids, one each, is the set.
const listed = (ids) => ORDINARY.map((c, i) => ({ LogicalName: c.schemaName, MetadataId: ids[i] }));
// `before`: the reads of the columns ahead of the deadlock's (the lag's own read before its resend), which state what the table has.
for (const [when, answer, before] of [
  ['at its first send', () => deadlockJson(), 0],
  ['when it is sent again after the table\'s lag', (req, n) => (n === 1 ? LAG() : n === 2 ? deadlockJson() : undefined), 1],
]) {
  decision(`a change set that lost a SQL deadlock ${when}, whose read states one id for both columns, stops: nothing adopted or created on its own`, async () => {
    const env = await settleEnv();
    env.on('POST', isBatch, answer);
    await committedListing((n, real) => (n > before ? listed([ID, ID]) : real))(env);
    const run = await phase(env, specOf([ticket()]));
    assert.ok(run.error, 'the phase stops');
    assert.ok(stoppedMarked(run));
    assert.equal(columnPosts(run), 0);
    assert.deepEqual(okColumns(run), []);
    assert.equal(reads(run, isColumnsRead).length, before + 1, 'a contradiction is not read again');
    assert.match(String(run.error.message), /GET \/EntityDefinitions\([^)]*\)\/Attributes\?\$select=MetadataId,LogicalName/);
  });
  decision(`a change set that lost a SQL deadlock ${when}, whose read states each column under its own id, keeps what it always did: they are used`, async () => {
    const env = await settleEnv();
    env.on('POST', isBatch, answer);
    await committedListing((n, real) => (n > before ? listed([ID, ID2]) : real))(env);
    const run = await phase(env, specOf([ticket()]));
    assert.equal(run.error, null, run.error && run.error.stack);
    assert.equal(columnPosts(run), 0);
    assert.equal(reads(run, isColumnsRead).length, before + 1);
  });
  // The deadlock is the call's own answer; the caller then fails in words of its own, which state no status.
  const rethrown = (env) => swappingColumns(env.sdk, async (t, ...args) => { try { return await t.createColumns(...args); } catch { throw new Error('the session closed'); } });
  decision(`a change set that lost a SQL deadlock ${when}, whose caller fails in words of its own and whose read states one id for both columns, stops`, async () => {
    const env = await settleEnv();
    env.on('POST', isBatch, answer);
    await committedListing((n, real) => (n > before ? listed([ID, ID]) : real))(env);
    const run = await phase(env, specOf([ticket()]), { sdk: rethrown(env) });
    assert.ok(run.error, 'the phase stops');
    assert.ok(stoppedMarked(run));
    assert.equal(columnPosts(run), 0);
    assert.equal(reads(run, isColumnsRead).length, before + 1, 'the deadlock is read once, by the call\'s own record');
  });
  decision(`a change set that lost a SQL deadlock ${when}, whose caller fails in words of its own and whose read states each column under its own id, uses them`, async () => {
    const env = await settleEnv();
    env.on('POST', isBatch, answer);
    await committedListing((n, real) => (n > before ? listed([ID, ID2]) : real))(env);
    const run = await phase(env, specOf([ticket()]), { sdk: rethrown(env) });
    assert.equal(run.error, null, run.error && run.error.stack);
    assert.equal(columnPosts(run), 0);
    assert.equal(reads(run, isColumnsRead).length, before + 1);
  });
}

// --- 2. a refusal is the whole intended refusal, or none ---

const UNCLOSED_LAG = () => multipart([{ id: 77, status: '200 OK', body: { error: { code: '0x80040216', message: 'x' } } }], { tail: 'inner' });
// The unclosed answer at its first send is read by key with or without a write permission; the resend after the lag needs one.
for (const [label, answer, batches] of [
  ['at its first send', (req, n) => (n === 1 ? UNCLOSED_LAG() : undefined), 1],
  ['when it is sent again after the table\'s lag', (req, n) => (n === 1 ? LAG() : n === 2 ? UNCLOSED_LAG() : undefined), 2],
]) {
  (batches === 2 ? decision : test)(`a change set whose unclosed answer names an operation it did not send ${label} is not sent again nor created one by one`, async () => {
    const env = await settleEnv();
    env.on('POST', isBatch, answer);
    const run = await phase(env, specOf([ticket()]));
    assert.ok(run.error, 'the phase stops');
    assert.equal(posts(run, isBatch).length, batches);
    assert.equal(columnPosts(run), 0);
  });
}

for (const [label, parts] of [
  ['an operation it did not send', [{ id: 77, status: '500 Internal Server Error', body: { error: { code: '0x80044150', message: DEADLOCK } } }]],
  ['one operation twice', [1, 1].map((id) => ({ id, status: '500 Internal Server Error', body: { error: { code: '0x80044150', message: DEADLOCK } } }))],
]) {
  test(`a change set whose deadlock answer names ${label} proves nothing: read by key, none created on its own`, async () => {
    const env = await settleEnv();
    env.on('POST', isBatch, () => multipart(parts, { status: 500 }));
    const run = await phase(env, specOf([ticket()]));
    assert.ok(run.error);
    assert.equal(columnPosts(run), 0);
    assert.ok(reads(run, isColumnKeyRead(TABLE, 'contoso_title')).length > 0);
  });
}

for (const [label, answer] of [['401 with an empty error', () => json(401, { error: {} })], ['a bare 401', () => ({ statusCode: 401, headers: {}, body: '' })]]) {
  test(`a change set answered ${label} proves no refusal: none of its columns is created on its own`, async () => {
    const env = await settleEnv();
    env.on('POST', isBatch, answer);
    const run = await phase(env, specOf([ticket()]));
    assert.ok(run.error);
    assert.equal(columnPosts(run), 0);
  });
}

test('a change set refused after an earlier one of this run was left in doubt is not created one by one: the refusal may answer a send of either', async () => {
  const env = await settleEnv();
  env.on('POST', isBatch, (req, n) => (n === 1 ? env.land(FAULTS.s503())(req) : n === 2 ? refusedWith('0x80040203', 'Invalid argument.') : undefined));
  const run = await phase(env, specOf([ticket(), caseTable()]));
  assert.ok(run.error, 'the phase stops');
  assert.equal(posts(run, isColumnPost(CASE)).length, 0);
});

// --- 3. the attempt's own answer, carried through the session's view of this one call ---

test('a change set that fails with the words of an atomic refusal but no answer of its own is not created one by one', async () => {
  const env = await settleEnv();
  const sdk = swappingColumns(env.sdk, async () => { throw batchError(429, null, `HTTP 429 from ${BATCH_URL}: atomic write of 2 column(s) on '${TABLE}' was rolled back: the change set reported HTTP 429`); });
  const run = await phase(env, specOf([ticket()]), { sdk });
  assert.ok(run.error, 'the phase stops');
  assert.equal(columnPosts(run), 0);
});

// --- 4. identity: nothing the declaration does not have ---

test('a column is adopted only when it states itself as an ordinary column (source type 0)', async () => {
  const cast = { MetadataId: ID, AutoNumberFormat: null, FormatName: { Value: 'Text' } };
  for (const sourceType of [1, 2, undefined, '0', null]) {
    const out = await settleTitle(titleAnswers(cast, { SourceType: sourceType }));
    assert.ok(out.error, `SourceType ${JSON.stringify(sourceType)}: not adopted`);
  }
  const same = await settleTitle(titleAnswers(cast, { SourceType: 0 }));
  assert.equal(same.error, undefined, same.error && same.error.message);
});

test('a choice column is adopted only when its own option set is local', async () => {
  const answer = (optionSet) => (url) => (url.includes('PicklistAttributeMetadata')
    ? { status: 200, body: optionSet === undefined ? { MetadataId: ID } : { MetadataId: ID, OptionSet: optionSet } }
    : { status: 200, body: { MetadataId: ID, LogicalName: 'contoso_title', SchemaName: 'contoso_title', AttributeTypeName: { Value: 'PicklistType' }, SourceType: 0 } });
  const column = { schemaName: 'contoso_title', type: 'Choice', options: [{ value: 1, label: 'One' }] };
  for (const optionSet of [{ IsGlobal: true }, {}, undefined, null, { IsGlobal: 'false' }, Object.defineProperty({}, 'IsGlobal', { get: () => false, enumerable: true }), Object.create({ IsGlobal: false })]) {
    const out = await settleTitle(answer(optionSet), column);
    assert.ok(out.error, `${JSON.stringify(optionSet)}: not adopted`);
  }
  const same = await settleTitle(answer({ IsGlobal: false }), column);
  assert.equal(same.error, undefined, same.error && same.error.message);
});

test('a table whose entity set name is not a usable name is not adopted', async () => {
  for (const name of ['invalid name', 'a-b', `x${'y'.repeat(128)}`, '1abc']) {
    const out = await settled(settleTable, { provision: readerAnswering(() => ({ status: 200, body: { ...TABLE_BODY, EntitySetName: name } })), entity: { schemaName: TABLE } });
    assert.ok(out.error, `${name}: not adopted`);
  }
});

test('an N:N relationship whose intersect or link names are not usable names is not adopted', async () => {
  for (const [field, value] of [['IntersectEntityName', 'not a name'], ['IntersectEntityName', 'a-b'], ['Entity1IntersectAttribute', 'a b'], ['Entity2IntersectAttribute', 'a-b']]) {
    const out = await settleNn(nnAnswers({ [field]: value }));
    assert.ok(out.error, `${field} = ${value}: not adopted`);
  }
});

// --- 5. a contradiction is terminal, and not an absence ---

for (const [label, rows, listings] of [
  ['one id for both columns, then another id for one of them', (n, real) => (n === 1 ? [pick(real, 'contoso_title', ID), pick(real, 'contoso_size', ID)] : [pick(real, 'contoso_title', ID), pick(real, 'contoso_size', ID2)]), 1],
  ['one id for both columns at its first read', (n, real) => (n === 1 ? [pick(real, 'contoso_title', ID), pick(real, 'contoso_size', ID)] : real), 1],
  ['one column, then the same column twice', (n, real) => (n === 1 ? [pick(real, 'contoso_title')] : [pick(real, 'contoso_title'), pick(real, 'contoso_title'), pick(real, 'contoso_size')]), 2],
]) {
  test(`a change set answered as committed whose reads state ${label} stops at once: nothing is adopted or created on its own`, async () => {
    const env = await settleEnv();
    await committedListing(rows)(env);
    const run = await phase(env, specOf([ticket()]));
    assert.ok(run.error, 'the phase stops');
    assert.equal(columnPosts(run), 0);
    assert.deepEqual(okColumns(run), []);
    assert.equal(reads(run, isColumnsRead).length, listings, 'a contradiction is not read again');
  });
}

// --- 6. a claim is consulted before the change set is built ---

test('a column this invocation adopted is left out of the change set of a later attempt that creates its table again', async () => {
  const env = await settleEnv();
  const createdTables = new Set();
  env.on('POST', isBatch, (req, n) => (n === 1 ? env.land(FAULTS.s503())(req) : undefined));
  const first = await phase(env, specOf([ticket()]), { createdTables });
  assert.equal(first.error, null, first.error && first.error.stack);
  env.org.metadata.tables.delete(TABLE);
  const second = await phase(env, specOf([ticket()]), { createdTables });
  assert.ok(second.error, 'the phase stops');
  assert.deepEqual(posts(second, isBatch).filter((r) => /contoso_title|contoso_size/i.test(String(r.body))).map((r) => r.path), []);
  assert.equal(columnPosts(second), 0);
});

// --- 7. the inventory: every row a usable, distinct name ---

for (const [label, rows] of [
  ['a name that is not a logical name', [{ LogicalName: 'not a logical name' }]],
  ['one name twice', [{ LogicalName: 'contoso_title' }, { LogicalName: 'Contoso_Title' }]],
]) {
  test(`an existing table whose columns read with ${label} stops before any column is sent`, async () => {
    const env = await settleEnv();
    await withTable(env);
    env.on('GET', isInventory(TABLE), () => json(200, { value: rows }));
    const run = await phase(env, specOf([ticket(ORDINARY)]));
    assert.ok(run.error, 'the phase stops');
    assert.equal(columnPosts(run) + posts(run, isBatch).length, 0);
  });
}

// --- 8. what the maker reads, and what is written after a stop ---

test('a change set refused with a body the platform\'s error shape does not describe repeats neither the body nor a path from it', async () => {
  const env = await settleEnv();
  env.on('POST', isBatch, () => json(400, { error: { code: '0x80040203', detail: 'C:\\Users\\maker\\x.json' } }));
  const run = await phase(env, specOf([ticket()]));
  assert.ok(run.error);
  for (const text of [...run.warnings, run.error.message]) assert.doesNotMatch(String(text), /Users|\{"error"/);
});

test('a column read back under a schema name that is no name is refused without repeating it', async () => {
  const out = await settleTitle(titleAnswers({ MetadataId: ID, AutoNumberFormat: null, FormatName: { Value: 'Text' } }, { SchemaName: 'C:\\Users\\maker\\x' }));
  assert.ok(out.error);
  for (const text of [...out.warnings, out.error.message]) assert.doesNotMatch(String(text), /Users/);
});

test('a whole build stopped on an uncertain change set whose words say its columns exist pays no owed length and publishes nothing after it', async () => {
  const out = await wholeBuild([lengthy(ORDINARY)], (r, url) => (r.method === 'POST' && url === '/$batch' ? json(503, { error: { code: '0x80047013', message: 'An attribute with the specified name already exists.' } }) : undefined));
  const at = out.wire.findIndex((r) => r.method === 'POST' && r.path === '/$batch');
  assert.ok(out.step.error, 'the build stops');
  assert.ok(at >= 0);
  assert.deepEqual(out.wire.slice(at + 1).filter((r) => r.method !== 'GET' || touchesNameColumn(r)).map((r) => `${r.method} ${r.path}`), []);
  assert.equal(out.wire.filter(isLookup).length, 1, 'one attempt');
});

test('a whole build stopped on a column inventory it cannot use pays no length owed for a table it created before, and is not run again', async () => {
  const org = createLifecycleOrg();
  const original = org.request;
  const wire = [];
  let failing = false;
  org.request = async (r) => {
    const url = decodeURIComponent(r.url).replace(/^https?:\/\/[^/]+\/api\/data\/v9\.\d/, '');
    wire.push({ method: r.method, path: url });
    if (failing && r.method === 'GET' && url === `/EntityDefinitions(LogicalName='${TABLE}')/Attributes?$select=LogicalName,RequiredLevel`) return json(200, { value: [{ LogicalName: 'not a logical name' }] });
    return original(r);
  };
  const h = createLifecycleHarness(org, makeTempDir('settle-inventory-'));
  const first = await h.measure(() => h.build(buildSpec([ticket([])]), { publish: false, sampleData: false, verify: false }));
  assert.equal(first.error, undefined, first.error && first.error.message);
  failing = true;
  wire.length = 0;
  const lengthyCase = { ...caseTable(), columns: [], primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name', maxLength: 200 } };
  const step = await h.measure(() => h.build(buildSpec([lengthyCase, ticket(ORDINARY)]), { publish: true, sampleData: false, verify: false }));
  assert.ok(step.error, 'the build stops');
  const at = wire.findIndex((r) => r.method === 'GET' && r.path === `/EntityDefinitions(LogicalName='${TABLE}')/Attributes?$select=LogicalName,RequiredLevel`);
  assert.ok(at >= 0);
  assert.deepEqual(wire.slice(at + 1).filter((r) => r.method !== 'GET' || touchesNameColumn(r)).map((r) => `${r.method} ${r.path}`), []);
  assert.equal(wire.filter(isLookup).length, 1, 'one attempt');
});
// === Each validator, by property: a valid answer is used; each of its fields made wrong in any one way is not ==================================
// The ways one field can be wrong. `swap` flips a name's case; `inherited` moves the field onto the prototype; `accessor` puts it behind a getter.
const swap = (s) => s.replace(/[a-z]/gi, (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()));
const dropped = (o, k) => { const c = { ...o }; delete c[k]; return c; };
const FIELD_WRONGS = {
  missing: (o, k) => dropped(o, k),
  blank: (o, k) => ({ ...o, [k]: '' }),
  padded: (o, k) => ({ ...o, [k]: ` ${o[k]}` }),
  'not text': (o, k) => ({ ...o, [k]: 7 }),
  inherited: (o, k) => Object.create({ [k]: o[k] }, Object.getOwnPropertyDescriptors(dropped(o, k))),
  'behind a getter': (o, k) => Object.defineProperty(dropped(o, k), k, { get: () => o[k], enumerable: true }),
  'with a space': (o, k) => ({ ...o, [k]: `${o[k]} x` }),
  'with a dash': (o, k) => ({ ...o, [k]: `${o[k]}-x` }),
  'too long': (o, k) => ({ ...o, [k]: `${o[k]}${'x'.repeat(128)}` }),
};
const NAME_WRONGS = { ...FIELD_WRONGS, 'in another case': (o, k) => ({ ...o, [k]: swap(o[k]) }) };

test('a table read back is adopted only as its whole valid answer: each field made wrong is not', async () => {
  const valid = await settled(settleTable, { provision: readerAnswering(() => ({ status: 200, body: TABLE_BODY })), entity: { schemaName: TABLE } });
  assert.equal(valid.error, undefined, valid.error && valid.error.message);
  for (const [field, wrongs] of [['LogicalName', NAME_WRONGS], ['SchemaName', NAME_WRONGS], ['EntitySetName', FIELD_WRONGS], ['MetadataId', FIELD_WRONGS]]) {
    for (const [how, wrong] of Object.entries(wrongs)) {
      const out = await settled(settleTable, { provision: readerAnswering(() => ({ status: 200, body: wrong(TABLE_BODY, field) })), entity: { schemaName: TABLE } });
      assert.ok(out.error, `${field} ${how}: not adopted`);
    }
  }
});

test('a column read back is adopted only as its whole valid answer: each field made wrong is not', async () => {
  const cast = { MetadataId: ID, AutoNumberFormat: null, FormatName: { Value: 'Text' } };
  const base = { MetadataId: ID, LogicalName: 'contoso_title', SchemaName: 'contoso_title', AttributeTypeName: { Value: 'StringType' }, SourceType: 0 };
  const answering = (body) => (url) => (url.includes('StringAttributeMetadata') ? { status: 200, body: cast } : { status: 200, body });
  const valid = await settleTitle(answering(base));
  assert.equal(valid.error, undefined, valid.error && valid.error.message);
  for (const [field, wrongs] of [['LogicalName', NAME_WRONGS], ['SchemaName', NAME_WRONGS], ['MetadataId', FIELD_WRONGS], ['SourceType', { ...FIELD_WRONGS, one: (o, k) => ({ ...o, [k]: 1 }), 'as text': (o, k) => ({ ...o, [k]: '0' }) }]]) {
    for (const [how, wrong] of Object.entries(wrongs)) {
      const out = await settleTitle(answering(wrong(base, field)));
      assert.ok(out.error, `${field} ${how}: not adopted`);
    }
  }
});

test('an N:N relationship is adopted only as its whole valid cast: each field made wrong is not', async () => {
  const valid = await settleNn(nnAnswers({}));
  assert.equal(valid.error, undefined, valid.error && valid.error.message);
  const answering = (cast) => (url) => (url.includes('ManyToManyRelationshipMetadata') ? { status: 200, body: cast } : nnAnswers({})(url));
  for (const field of ['IntersectEntityName', 'Entity1IntersectAttribute', 'Entity2IntersectAttribute', 'Entity1LogicalName', 'Entity2LogicalName']) {
    for (const [how, wrong] of Object.entries(FIELD_WRONGS)) {
      const out = await settleNn(answering(wrong(NN_CAST, field)));
      assert.ok(out.error, `${field} ${how}: not adopted`);
    }
  }
});

test('a column inventory is used only as a list of distinct usable names: each row made wrong stops', async () => {
  const listing = (value) => ({ get: async () => ({ status: 200, body: { value } }) });
  const row = { LogicalName: 'contoso_title', RequiredLevel: { Value: 'None' } };
  assert.deepEqual(await lrb.readColumnInventory(listing([row]), TABLE), { rows: [{ logicalName: 'contoso_title', RequiredLevel: { Value: 'None' } }] });
  const wrongRows = [
    ...Object.entries(FIELD_WRONGS).map(([how, wrong]) => [`a name ${how}`, [wrong(row, 'LogicalName')]]),
    ['one name twice', [row, row]],
    ['one name twice, in two cases', [row, { ...row, LogicalName: 'CONTOSO_TITLE' }]],
    ['a row behind a getter', Object.defineProperty([], '0', { get: () => row, enumerable: true })],
    ['a row on the prototype', Object.setPrototypeOf(new Array(1), [row])],
  ];
  for (const [how, rows] of wrongRows) {
    const read = await lrb.readColumnInventory(listing(rows), TABLE);
    assert.equal(read.rows, undefined, `${how}: not used`);
    assert.ok(read.why, how);
  }
});

test('a discovery list is used only as distinct usable names that agree: each row made wrong stops the writer', async () => {
  const of = (rows) => ({ findColumns: async () => rows });
  const row = { logicalName: 'contoso_title', schemaName: 'contoso_Title' };
  for (const field of ['logicalName', 'schemaName']) {
    for (const [how, wrong] of Object.entries(FIELD_WRONGS)) {
      if (how === 'missing' || how === 'inherited') continue; // the other name still states the row
      await assert.rejects(findExistingColumns(of([wrong(row, field)]), TABLE, () => {}, { stop: true }), undefined, `${field} ${how}`);
    }
  }
  for (const rows of [[row, row], [row, { schemaName: 'Contoso_title' }], [Object.create(row)], [Object.defineProperty({}, 'logicalName', { get: () => 'contoso_title', enumerable: true })]]) {
    await assert.rejects(findExistingColumns(of(rows), TABLE, () => {}, { stop: true }), undefined, JSON.stringify(rows));
  }
});

decision('a change set is proved refused only by the whole intended refusal: each part made wrong proves nothing', () => {
  const part = (over = {}) => ({ id: 1, status: '400 Bad Request', body: { error: { code: '0x80040203', message: 'Invalid argument.' } }, ...over });
  const refused = (parts, opts) => { const { headers, body } = multipart(parts, opts); return provedBy(evidenceOf(accounted({ status: opts && opts.status ? opts.status : 400, headers, body }))); };
  assert.equal(refused([part()]), true, 'the valid refusal');
  assert.equal(refused([part({ status: '500 Internal Server Error', body: { error: { code: '0x80044150', message: DEADLOCK } } }), part({ id: 2, status: '500 Internal Server Error', body: { error: { code: '0x80044150', message: DEADLOCK } } })], { status: 500 }), true, 'the valid deadlock');
  const errorOf = (error) => part({ body: { error } });
  for (const [how, parts, opts] of [
    ['no Content-ID', [part({ id: undefined })]],
    ['a blank Content-ID', [part({ id: '' })]],
    ['a Content-ID that is no number', [part({ id: 'x' })]],
    ['Content-ID 0', [part({ id: 0 })]],
    ['a Content-ID with a leading zero', [part({ id: '01' })]],
    ['an operation it did not send', [part({ id: 3 })]],
    ['one operation twice', [part(), part()]],
    ['two Content-IDs in one part', [part({ id: '1\r\nContent-ID: 2' })]],
    ['an operation answered 200', [part({ status: '200 OK' })]],
    ['an operation answered 408', [part({ status: '408 Request Timeout' })]],
    ['an operation answered 425', [part({ status: '425 Too Early' })]],
    ['an operation throttled without the service protection code', [part({ status: '429 Too Many Requests' })]],
    ['an operation answered 500 that is no deadlock', [part({ status: '500 Internal Server Error' })]],
    ['no error', [part({ body: {} })]],
    ['an empty error', [errorOf({})]],
    ['a blank message', [errorOf({ code: '0x80040203', message: ' ' })]],
    ['a message that is not text', [errorOf({ code: '0x80040203', message: 5 })]],
    ['a code that is not text', [errorOf({ code: 5, message: 'Invalid argument.' })]],
    ['a padded code', [errorOf({ code: ' 0x80040203', message: 'Invalid argument.' })]],
    ['a refusal and a throttle together', [part(), part({ id: 2, status: '429 Too Many Requests', body: { error: { code: '0x80072322', message: 'Number of requests exceeded the limit.' } } })]],
    ['an unclosed envelope', [part()], { tail: 'inner' }],
    ['no closing at all', [part()], { tail: 'none' }],
    ['a deadlock answered 503', [part({ status: '500 Internal Server Error', body: { error: { code: '0x80044150', message: DEADLOCK } } })], { status: 503 }],
  ]) {
    assert.equal(refused(parts, opts), false, how);
  }
});

// === Refusal evidence made by one constructor, and read only by the call that owns it ===========================================================
// The HTTP client's account of a raw POST's sends, set on each answer the SDK is handed: 'clean' (one send, none earlier in doubt), 'ambiguous'
// (an earlier send of it left in doubt), 'malformed', 'absent' (none at all), or 'kept' (the plugin's own client itself, which tells the
// dispatch's receipt). In every mode but 'kept' the wrapper is a host's own client: the session hands it no receipt, and what it sets on its
// answer is no account the session takes.
const SEND_HISTORIES = { clean: { sends: 1, earlierAmbiguous: false }, ambiguous: { sends: 2, earlierAmbiguous: true }, malformed: { sends: '1', earlierAmbiguous: false } };
// The dispatch's receipt, as a host's code can find it: the one function the session's options carry under a symbol. A session that holds no
// write permission hands none (engine/transport/sdk-session.js), so a host has nothing to tell or withhold there.
const receiptKey = (options) => Object.getOwnPropertySymbols(options || {}).find((key) => typeof options[key] === 'function');
const withoutReceipt = (options) => { const copy = { ...options }; const key = receiptKey(copy); if (key !== undefined) delete copy[key]; return copy; };
// Tells the receipt when the options carry one, and says whether they did: a wrapper of a session without a write permission finds none, and
// its call goes on to return the answer it meant to.
const tellReceipt = (options, record) => { const key = receiptKey(options); if (key !== undefined) options[key](record); return key !== undefined; };
const withHistory = (mode) => (client) => (mode === 'kept' ? client : new Proxy(client, {
  get(target, key) {
    const value = Reflect.get(target, key, target);
    if (key !== 'postRaw' || typeof value !== 'function') return value;
    return async (url, body, options, ...rest) => {
      const res = await Reflect.apply(value, target, [url, body, withoutReceipt(options), ...rest]);
      const copy = { ...res };
      if (SEND_HISTORIES[mode]) Object.defineProperty(copy, HISTORY_KEY, { value: SEND_HISTORIES[mode] });
      return copy;
    };
  },
}));
const REFUSED_PART = (id, status = '400 Bad Request') => ({ id, status, body: { error: { code: '0x80040203', message: 'Invalid argument.' } } });
const DEAD_PART = (id) => ({ id, status: '500 Internal Server Error', body: { error: { code: '0x80044150', message: DEADLOCK } } });
const folded = (res, from, to) => ({ ...res, body: res.body.replace(from, to) });
// The requests after the table's own read, as B (the change set), L (the read of its columns) and C (one column's create).
const shapeOf = (run) => {
  const at = run.wire.findIndex((r) => r.method === 'GET' && r.path.includes('PrimaryIdAttribute'));
  return run.wire.slice(at + 1).map((r) => (isBatch(r.path) ? 'B' : r.method === 'GET' && isColumnsRead(r.path) ? 'L' : r.method === 'POST' && isColumnPost(TABLE)(r.path, r) ? 'C' : r.method + ' ' + r.path)).join(' ');
};
const BASE_REFUSED = 'could not create the 2 ordinary column(s) of table contoso_ticket in one request (HTTP 400: Invalid argument.) \u2014 creating them one by one';
const BASE_DEADLOCK = 'could not create the 2 ordinary column(s) of table contoso_ticket in one request (HTTP 500: Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205) \u2014 creating them one by one';
const BASE_LAG = 'creating the 2 ordinary column(s) of table contoso_ticket in one request was refused just after the table was created (HTTP 400 0x80040216) \u2014 checking whether it exists before a bounded retry';
const BASE_UNAUTHORIZED = 'could not create the 2 ordinary column(s) of table contoso_ticket in one request (Transport failure reaching https://contoso.crm.dynamics.com/api/data/v9.0/$batch: Failed to refresh Azure CLI token for https://contoso.crm.dynamics.com. Run \'az login\' first.) \u2014 creating them one by one';
const SERVICE_LIMIT = 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.';
// What the build did for each proved refusal before this change: the requests, the waits and the warnings, byte for byte.
const PROVED_REFUSALS = [
  ['an outer 400 with the refusal in its change set', () => multipart([REFUSED_PART(1)]), 'B C C', [], [BASE_REFUSED]],
  ['a plain 400', () => refusedWith('0x80040203', 'Invalid argument.'), 'B C C', [], [BASE_REFUSED]],
  ['a plain service protection 429', () => json(429, { error: { code: '0x80072322', message: SERVICE_LIMIT } }), 'B C C', [],
    ['table contoso_ticket was throttled (HTTP 429: ' + SERVICE_LIMIT + '), so its 2 ordinary column(s) are created one by one instead of in one request']],
  ['a plain 500 deadlock', () => deadlockJson(), 'B L C C', [], [BASE_DEADLOCK]],
  ['an outer 500 with the deadlock in its change set', () => multipart([DEAD_PART(1)], { status: 500 }), 'B L C C', [], [BASE_DEADLOCK]],
  ['an outer 200 whose every operation was throttled', () => multipart([THROTTLED_PART(1), THROTTLED_PART(2)], { status: 200 }), 'B C C', [],
    ['table contoso_ticket was throttled (HTTP 429 from https://contoso.crm.dynamics.com/api/data/v9.0/$batch: atomic write of 2 column(s) on \'contoso_ticket\' was rolled back: the change set reported HTTP 429), so its 2 ordinary column(s) are created one by one instead of in one request']],
  ['an outer 200 whose every operation lost a deadlock', () => multipart([DEAD_PART(1), DEAD_PART(2)], { status: 200 }), 'B L C C', [],
    ['could not create the 2 ordinary column(s) of table contoso_ticket in one request (HTTP 500 from https://contoso.crm.dynamics.com/api/data/v9.0/$batch: atomic write of 2 column(s) on \'contoso_ticket\' was rolled back: the change set reported HTTP 500) \u2014 creating them one by one']],
  ['an outer 200 whose two operations were each refused', () => multipart([REFUSED_PART(1, '403 Forbidden'), REFUSED_PART(2, '403 Forbidden')], { status: 200 }), 'B C C', [],
    ['could not create the 2 ordinary column(s) of table contoso_ticket in one request (HTTP 403 from https://contoso.crm.dynamics.com/api/data/v9.0/$batch: atomic write of 2 column(s) on \'contoso_ticket\' was rolled back: the change set reported HTTP 403) \u2014 creating them one by one']],
  ['an outer 200 whose one part refuses the change set', () => multipart([REFUSED_PART(1, '403 Forbidden')], { status: 200 }), 'B C C', [], null],
  ['an outer 400 whose change set header is folded', () => folded(multipart([REFUSED_PART(1)]), 'Content-Type: multipart/mixed; boundary=changesetresponse_m', 'Content-Type: multipart/mixed;\r\n boundary=changesetresponse_m'), 'B C C', [], [BASE_REFUSED]],
  ['the table\'s lag, then a resend that commits', (n) => (n === 1 ? LAG() : undefined), 'B L B L', [1000], [BASE_LAG]],
  ['the table\'s lag, then a deadlock on the resend', (n) => (n === 1 ? LAG() : n === 2 ? deadlockJson() : undefined), 'B L B L C C', [1000], [BASE_LAG, BASE_DEADLOCK]],
  ['the table\'s lag, then a refusal on the resend', (n) => (n === 1 ? LAG() : n === 2 ? multipart([REFUSED_PART(1)]) : undefined), 'B L B C C', [1000], [BASE_LAG, BASE_REFUSED]],
];
// The warnings of a case, quoting the SDK as it words that answer. One atomic set is refused by exactly one operation, so an SDK may take an answer that names two
// for no proof ("cannot be confirmed"); the plugin decides by its own reading of the answer either way, and only the words in brackets differ.
const eitherQuote = (warnings) => [warnings, warnings.map((w) => w.replace(/HTTP \d{3} from (\S+ atomic write of 2 column\(s\) on 'contoso_ticket') was rolled back: the change set reported HTTP \d{3}/,
  'HTTP 200 from $1 cannot be confirmed: the $$batch response could not be parsed as a change set, so the outcome is unknown'))];
const assertWarnings = (actual, expected, label) => assert.ok(eitherQuote(expected).some((said) => JSON.stringify(said) === JSON.stringify(actual)), label + ': ' + actual.join(' | '));
// Answers that only look like a proved refusal: none of them creates a column on its own or sends the change set again.
const UNPROVED_REFUSALS = [
  ['an outer 408', () => json(408, { error: { code: '0x80040203', message: 'Invalid argument.' } })],
  ['an outer 200 that names one of its two operations', () => multipart([THROTTLED_PART(1)], { status: 200 })],
  ['an outer 200 whose one refused part names no operation sent', () => multipart([REFUSED_PART(3, '403 Forbidden')], { status: 200 })],
  ['an outer 200 whose one refused part comes after a send left in doubt', () => multipart([REFUSED_PART(1, '403 Forbidden')], { status: 200 }), 'ambiguous'],
  ['an outer 201 whose operations were throttled', () => multipart([THROTTLED_PART(1), THROTTLED_PART(2)], { status: 201 })],
  ['a service protection 429 after a send left in doubt', () => json(429, { error: { code: '0x80072322', message: SERVICE_LIMIT } }), 'ambiguous'],
  ['a service protection 429 with no account of its sends', () => json(429, { error: { code: '0x80072322', message: SERVICE_LIMIT } }), 'absent'],
  ['an outer 200 whose operations were throttled, with no account of its sends', () => multipart([THROTTLED_PART(1), THROTTLED_PART(2)], { status: 200 }), 'absent'],
  ['an outer 400 after a send left in doubt', () => multipart([REFUSED_PART(1)]), 'ambiguous'],
  ['an outer 400 whose account of its sends is malformed', () => multipart([REFUSED_PART(1)]), 'malformed'],
  ['an outer 400 with a second part outside its change set', () => folded(multipart([REFUSED_PART(1)]), '--batchresponse_m--', '--batchresponse_m\r\nContent-Type: application/http\r\nContent-Transfer-Encoding: binary\r\n\r\nHTTP/1.1 400 Bad Request\r\nContent-Type: application/json; odata.metadata=minimal\r\n\r\n{"error":{"code":"0x80040203","message":"Invalid argument."}}\r\n--batchresponse_m--')],
  ['an outer 400 whose Content-ID is folded onto a second line', () => multipart([REFUSED_PART('1\r\n 7')])],
  ['an outer 400 naming one operation twice', () => multipart([REFUSED_PART(1), REFUSED_PART(1)])],
  ['an outer 400 whose operations were throttled', () => multipart([THROTTLED_PART(1), THROTTLED_PART(2)])],
  ['an outer 429 whose operation was refused', () => multipart([REFUSED_PART(1, '403 Forbidden')], { status: 429 })],
  ['an outer 500 whose operation was refused', () => multipart([REFUSED_PART(1)], { status: 500 })],
  ['the table\'s lag whose Content-ID is folded', () => folded(LAG(), 'Content-ID: 1', 'Content-ID: 1\r\n 7')],
  ['the table\'s lag with a second part after a padded delimiter', () => folded(LAG(), /--(batchresponse_\w+)--/, '--$1 \r\nContent-Type: application/http\r\nContent-Transfer-Encoding: binary\r\nContent-ID: 2\r\n\r\nHTTP/1.1 400 Bad Request\r\nContent-Type: application/json; odata.metadata=minimal\r\n\r\n{"error":{"code":"0x80040216","message":"x"}}\r\n--$1--')],
  ['the table\'s lag whose part states a second Content-Type after its own', () => folded(LAG(), /Content-Type: multipart\/mixed; boundary=(changesetresponse_\w+)/, 'Content-Type: multipart/mixed; boundary=$1\r\nContent-Type: application/http')],
  ['the table\'s lag whose part states a second Content-Type before its own', () => folded(LAG(), /Content-Type: multipart\/mixed; boundary=(changesetresponse_\w+)/, 'Content-Type: application/http\r\nContent-Type: multipart/mixed; boundary=$1')],
];

decision('a change set falls back to one column at a time only on a refusal the one constructor proved, exactly as before; an answer that only looks like one does not', async () => {
  for (const [label, answer, shape, waits, warnings] of PROVED_REFUSALS) {
    const env = await settleEnv();
    env.on('POST', isBatch, (req, n) => answer(n));
    const run = await phase(env, specOf([ticket()]));
    assert.equal(run.error, null, label + ': ' + (run.error && run.error.stack));
    assert.equal(shapeOf(run), shape, label + ': the requests');
    assert.deepEqual(run.waits, waits, label + ': the waits');
    if (warnings) assertWarnings(run.warnings, warnings, label + ': the warnings');
    else assert.ok(run.warnings.length === 1 && run.warnings[0].endsWith(' \u2014 creating them one by one'), label + ': ' + run.warnings.join(' | '));
    assert.deepEqual(okColumns(run), ['column contoso_ticket.contoso_title (Text)', 'column contoso_ticket.contoso_size (Integer)'], label);
  }
  for (const [label, answer, history = 'kept'] of UNPROVED_REFUSALS) {
    const env = await settleEnv({ wrapClient: withHistory(history) });
    env.on('POST', isBatch, (req, n) => (n === 1 ? answer() : undefined));
    const run = await phase(env, specOf([ticket()]));
    assert.equal(columnPosts(run), 0, label + ': no column is created on its own');
    assert.equal(posts(run, isBatch).length, 1, label + ': the change set is not sent again');
    assert.ok(!run.warnings.some((w) => w.includes('refused just after the table was created')), label + ': no lag recovery');
  }
});

test('two change sets that fail with one shared error, answered in reverse, are each judged only by their own answer and history', async () => {
  const SHARED = batchError(429, null, 'HTTP 429 from ' + BATCH_URL);
  const plain429 = (code) => json(429, { error: { code, message: SERVICE_LIMIT } });
  for (const [proved, unproved] of [
    [() => multipart([THROTTLED_PART(1), THROTTLED_PART(2)], { status: 200 }), () => multipart([THROTTLED_PART(1)], { status: 200 })],
    [() => plain429('0x80072322'), () => plain429('0x80071151')],
  ]) {
    for (const history of ['clean', 'ambiguous', 'absent']) {
      const env = await settleEnv({ wrapClient: withHistory(history) });
      let answeredB;
      const bAnswered = new Promise((r) => { answeredB = r; });
      env.on('POST', isBatch, async (req) => {
        if (req.body.includes("LogicalName='" + TABLE + "'")) { await bAnswered; return proved(); }
        setImmediate(answeredB);
        return unproved();
      });
      const sdk = swappingColumns(env.sdk, async (t, ...args) => { try { await t.createColumns(...args); } catch { /* the shared error is thrown instead */ } throw SHARED; });
      const [a, b] = await Promise.all([phase(env, specOf([ticket()]), { sdk }), phase(env, specOf([caseTable()]), { sdk })]);
      const label = proved.toString().slice(0, 40) + ' / ' + history;
      assert.equal(posts({ wire: env.wire }, isColumnPost(TABLE)).length, 0, label + ': a host client\'s call does not fall back, whatever account it gives');
      assert.equal(posts({ wire: env.wire }, isColumnPost(CASE)).length, 0, label + ': the unproved call never does');
      assert.ok(b.error, label);
    }
  }
});

decision('an answer proves a refusal only by its own data: an inherited status or one behind a getter proves nothing, and the getter never runs', () => {
  const refusedAnswer = () => accounted({ status: 400, headers: JSON_TYPE, body: JSON.stringify({ error: { code: '0x80040203', message: 'Invalid argument.' } }) });
  const inherited = accounted(Object.setPrototypeOf({ headers: JSON_TYPE, body: refusedAnswer().body }, { status: 400 }));
  assert.equal(provedBy(evidenceOf(inherited)), false, 'an inherited status');
  let asked = 0;
  const behind = accounted(Object.defineProperty({ headers: JSON_TYPE, body: refusedAnswer().body }, 'status', { get: () => { asked += 1; return 400; }, enumerable: true }));
  assert.equal(provedBy(evidenceOf(behind)), false, 'a status behind a getter');
  assert.equal(asked, 0, 'the getter never runs');
  assert.equal(provedBy(evidenceOf(refusedAnswer())), true, 'the same answer as own data proves the refusal');
});

// Two calls of the session's createColumns for the same table and columns, each with a recorder of its own (openRecorder), whose sends are
// answered in reverse: each recorder keeps the answer of its own send and nothing else.
const heardColumns = async (env, own, options) => {
  const rec = drq.openRecorder({ rejection: () => ({ unsent: false, ended: false, code: null }) });
  try { await env.sdk.createColumns('contoso_t', rec.hand(options()), rec.tap); return null; } catch (e) { return e; } finally { own.evidence = rec.seal(); }
};
const twoColumns = () => [{ schemaName: 'contoso_a', displayName: 'A', type: 'string', languageCode: 1033 }, { schemaName: 'contoso_b', displayName: 'B', type: 'integer', languageCode: 1033 }];
const tableT = (env) => env.sdk.createTable({ schemaName: 'contoso_t', displayName: 'T', pluralName: 'Ts', languageCode: 1033, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' } });

// The second is refused 401 at every send, which proves nothing of its change set, and does not say that it may have run. A 408 in its place may have run the very same request, so the refusal of the first proves nothing then (http-client.js
// HTTP_SEND_HISTORY): each still holds its own answer, and neither is proved.
for (const [other, code, message, proves] of [[401, '0x80040216', 'Not signed in.', true], [408, '0x80040203', 'Invalid argument.', false]])
decision(`two calls with the same table and columns, answered in reverse (the other ${other}), each keep only the answer of their own send`, async () => {
  const env = await settleEnv();
  await tableT(env);
  let answeredSecond;
  const second = new Promise((r) => { answeredSecond = r; });
  env.on('POST', isBatch, async (req, n) => {
    if (n === 1) { await second; return multipart([REFUSED_PART(1)]); }
    setImmediate(answeredSecond);
    return json(other, { error: { code, message } });
  });
  const owns = [{}, {}];
  const errors = await Promise.all(owns.map((own) => heardColumns(env, own, twoColumns)));
  assert.ok(errors.every(Boolean), 'both fail');
  for (const own of owns) assert.deepEqual(own.evidence.writes.map((w) => w.exact), [true], 'one write, its own');
  const statuses = owns.map((own) => own.evidence.writes[0].status);
  assert.deepEqual([...statuses].sort(), [400, other]);
  owns.forEach((own, i) => assert.equal(provedBy(own.evidence), proves && statuses[i] === 400, 'each is judged by its own answer'));
});

decision('a call that is not heard, with the same table and columns, adds nothing to the record of a call that is', async () => {
  const env = await settleEnv();
  await tableT(env);
  let answeredPlain;
  const plain = new Promise((r) => { answeredPlain = r; });
  env.on('POST', isBatch, async (req, n) => {
    if (n === 1) { await plain; return multipart([REFUSED_PART(1)]); }
    setImmediate(answeredPlain);
    return json(429, { error: { code: '0x80072322', message: SERVICE_LIMIT } });
  });
  const own = {};
  const [error] = await Promise.all([heardColumns(env, own, twoColumns), env.sdk.createColumns('contoso_t', twoColumns()).catch(() => null)]);
  assert.ok(error, 'the recorded call fails');
  assert.deepEqual(own.evidence.writes.map((w) => [w.exact, w.status]), [[true, 400]], 'the recorded call holds its own send only');
  assert.equal(provedBy(own.evidence), true);
});

test('an auto-number column is adopted only with its exact format and a text format name; its cast id is inspected once and a getter never runs', async () => {
  const column = (autoNumberFormat) => ({ schemaName: 'contoso_title', type: 'AutoNumber', ...(autoNumberFormat === undefined ? {} : { autoNumberFormat }) });
  const cast = (over = {}) => ({ MetadataId: ID, AutoNumberFormat: 'TKT-{SEQNUM:4}', FormatName: { Value: 'Text' }, ...over });
  const ok = await settleTitle(titleAnswers(cast()), column('TKT-{SEQNUM:4}'));
  assert.equal(ok.error, undefined, ok.error && ok.error.message);
  for (const [label, body, declared] of [
    ['a format name that is not text', cast({ FormatName: { Value: 'Email' } }), 'TKT-{SEQNUM:4}'],
    ['a format name as bare text', cast({ FormatName: 'Text' }), 'TKT-{SEQNUM:4}'],
    ['a format name on the prototype', cast({ FormatName: Object.create({ Value: 'Text' }) }), 'TKT-{SEQNUM:4}'],
    ['no format name', dropped(cast(), 'FormatName'), 'TKT-{SEQNUM:4}'],
    ['a format in another case', cast({ AutoNumberFormat: 'tkt-{SEQNUM:4}' }), 'TKT-{SEQNUM:4}'],
    ['no declared format', cast(), undefined],
    ['a blank declared format', cast({ AutoNumberFormat: '' }), ''],
  ]) {
    const out = await settleTitle(titleAnswers(body), column(declared));
    assert.ok(out.error, label + ': not adopted');
  }
  const counted = (body) => {
    const seen = { MetadataId: 0 };
    return { seen, body: new Proxy(body, { getOwnPropertyDescriptor(t, k) { if (k in seen) seen[k] += 1; return Reflect.getOwnPropertyDescriptor(t, k); } }) };
  };
  const text = counted({ MetadataId: ID, AutoNumberFormat: null, FormatName: { Value: 'Text' } });
  assert.equal((await settleTitle(titleAnswers(text.body))).error, undefined);
  assert.equal(text.seen.MetadataId, 1, 'a column cast\'s id is inspected once');
  const nn = counted({ ...NN_CAST, MetadataId: ID });
  assert.equal((await settleNn((url) => (url.includes('ManyToManyRelationshipMetadata') ? { status: 200, body: nn.body } : nnAnswers({})(url)))).error, undefined);
  assert.equal(nn.seen.MetadataId, 1, 'a relationship cast\'s id is inspected once');
  for (const [label, body] of [['another id', { ...NN_CAST, MetadataId: ID2 }], ['an id behind a getter', Object.defineProperty({ ...NN_CAST }, 'MetadataId', { get: () => { throw new Error('the getter ran'); }, enumerable: true })]]) {
    const out = await settleNn((url) => (url.includes('ManyToManyRelationshipMetadata') ? { status: 200, body } : nnAnswers({})(url)));
    assert.ok(out.error, label + ': not adopted');
    assert.doesNotMatch(String(out.error.message), /the getter ran/, label);
  }
});

test('a required level is read once per row on both writer seams: valid or absent levels as before, anything else stops before any column is written', async () => {
  const viaGet = (rows) => ({ dataverse: { get: async () => ({ status: 200, body: { value: rows } }) } });
  const viaDiscovery = (rows) => ({ findColumns: async () => rows });
  const name = (row) => ({ LogicalName: 'contoso_title', ...row });
  const discoveryName = (row) => ({ logicalName: 'contoso_title', schemaName: 'contoso_title', ...row });
  for (const [seam, of, named] of [['the request client', viaGet, name], ['discovery', viaDiscovery, discoveryName]]) {
    for (const [label, row, level] of [
      // Each level keeps the spelling the row used, as a fresh copy: what a reader of levels sees is what it saw before.
      ['a level as a record', { RequiredLevel: { Value: 'ApplicationRequired' } }, { RequiredLevel: { Value: 'ApplicationRequired' } }],
      ['a level as text', { RequiredLevel: 'SystemRequired' }, { RequiredLevel: 'SystemRequired' }],
      ['the other spelling', { requiredLevel: { value: 'None' } }, { requiredLevel: { value: 'None' } }],
      ['a record that states one value two ways', { RequiredLevel: { Value: 'None', value: 'None' } }, { RequiredLevel: { Value: 'None' } }],
      ['no level', {}, {}],
      ['a level that is undefined', { RequiredLevel: undefined }, {}],
    ]) {
      const rows = await findExistingColumns(of([named(row)]), TABLE, () => {}, { stop: true });
      assert.equal(rows.length, 1, seam + ', ' + label);
      assert.deepEqual({ ...rows[0] }, { logicalName: 'contoso_title', ...level }, seam + ', ' + label);
      if (row.RequiredLevel && typeof row.RequiredLevel === 'object') assert.notEqual(rows[0].RequiredLevel, row.RequiredLevel, seam + ', ' + label + ': a fresh copy');
    }
    const getter = () => { throw new Error('the getter ran'); };
    for (const [label, row] of [
      ['a level that is a number', { RequiredLevel: 5 }],
      ['a record whose value is a number', { RequiredLevel: { Value: 5 } }],
      ['a record that states two values', { RequiredLevel: { Value: 'None', value: 'ApplicationRequired' } }],
      ['two spellings that disagree', { RequiredLevel: 'None', requiredLevel: 'SystemRequired' }],
      ['an empty record', { RequiredLevel: {} }],
      ['a level on the prototype', Object.create({ RequiredLevel: { Value: 'None' } })],
      ['a level behind a getter', Object.defineProperty({}, 'RequiredLevel', { get: getter, enumerable: true })],
      ['a value behind a getter', { RequiredLevel: Object.defineProperty({}, 'Value', { get: getter, enumerable: true }) }],
      ['a value on the prototype', { RequiredLevel: Object.create({ Value: 'None' }) }],
    ]) {
      const row2 = Object.assign(row, named({}));
      await assert.rejects(findExistingColumns(of([row2]), TABLE, () => {}, { stop: true }), (e) => !/the getter ran/.test(String(e && e.message)), seam + ', ' + label);
    }
    const seen = {};
    const count = (target, tag) => new Proxy(target, {
      getOwnPropertyDescriptor(t, k) { const key = tag + '.' + String(k); seen[key] = (seen[key] || 0) + 1; return Reflect.getOwnPropertyDescriptor(t, k); },
      get(t, k) { const key = 'get ' + tag + '.' + String(k); seen[key] = (seen[key] || 0) + 1; return Reflect.get(t, k); },
    });
    const rows = await findExistingColumns(of([count(named({ RequiredLevel: count({ Value: 'None' }, 'level') }), 'row')]), TABLE, () => {}, { stop: true });
    assert.deepEqual({ ...rows[0].RequiredLevel }, { Value: 'None' }, seam);
    assert.equal(seen['row.RequiredLevel'], 1, seam + ': the row\'s level is inspected once');
    assert.equal(seen['level.Value'], 1, seam + ': the level\'s value is inspected once');
    assert.deepEqual(Object.keys(seen).filter((k) => k.startsWith('get ') && /RequiredLevel|requiredLevel|level\./.test(k)), [], seam + ': no getter is asked for a level');
  }
});

// The session's own provision with its request client's reads of the table's column list answered by `inventory(n)` (the n-th such read).
function inventoryAnswering(env, inventory) {
  const { requestClientOf } = require('../../../../../../plugins/model-apps/engine/transport/dataverse-requests.js');
  const real = requestClientOf(env.sdk);
  let n = 0;
  const client = new Proxy({}, { get(target, key) {
    if (key === 'get') return async (url, ...rest) => (isInventory(TABLE)(url) ? inventory(++n) : real.get(url, ...rest));
    const value = Reflect.get(real, key, real);
    return typeof value === 'function' ? value.bind(real) : value;
  } });
  return new Proxy({}, { get(target, key) {
    if (key === REQUEST_PORT) return undefined;
    if (key === 'dataverse') return client;
    const value = Reflect.get(env.sdk, key, env.sdk);
    return typeof value === 'function' ? value.bind(env.sdk) : value;
  } });
}

test('the writer\'s second read of required levels takes them as the first does: a level behind a getter is never asked for and nothing is updated by it', async () => {
  const required = { ...ORDINARY[0], required: true };
  const levelPuts = (run) => run.wire.filter((r) => r.method === 'PUT' && /^\/EntityDefinitions\(LogicalName='contoso_ticket'\)\/Attributes\(/.test(r.path)).length;
  for (const [label, level, puts] of [
    ['a level as the platform states it', () => ({ Value: 'None' }), 1],
    ['a level stated two ways that agree', () => ({ Value: 'None', value: 'None' }), 1],
    ['a level behind a getter', (asked) => Object.defineProperty({}, 'Value', { get: () => { asked.n += 1; return 'None'; }, enumerable: true }), 0],
    ['a level on the prototype', () => Object.create({ Value: 'None' }), 0],
    ['a level stated two ways that disagree', () => ({ Value: 'None', value: 'Recommended' }), 0],
  ]) {
    const env = await settleEnv();
    await withTable(env);
    const made = await phase(env, specOf([ticket([ORDINARY[0]])]));
    assert.equal(made.error, null, made.error && made.error.stack);
    const asked = { n: 0 };
    const provision = inventoryAnswering(env, (n) => ({ status: 200, headers: {}, body: { value: [n === 1 ? { LogicalName: 'contoso_title' } : { LogicalName: 'contoso_title', RequiredLevel: level(asked) }] } }));
    const run = await phase(env, specOf([ticket([required])]), { provision });
    assert.equal(run.error, null, label + ': ' + (run.error && run.error.stack));
    assert.equal(levelPuts(run), puts, label + ': the level update');
    assert.equal(asked.n, 0, label + ': no getter runs');
    if (!puts) assert.ok(run.warnings.some((w) => w.startsWith('could not read required levels for ' + TABLE)), label + ': ' + run.warnings.join(' | '));
  }
});

test('a reconciliation names no words of a failure it did not prove, even when every column is found; a failed read keeps its error as the cause and its code is never asked for through a getter', async () => {
  const words = 'C:\\Program Files\\maker data\\secret.txt';
  const env = await settleEnv({ wrapClient: withHistory('absent') });
  env.on('POST', isBatch, (req, n) => (n === 1 ? env.land(json(429, { error: { code: '0x80072322', message: words } }))(req) : undefined));
  const run = await phase(env, specOf([ticket()]));
  assert.equal(run.error, null, run.error && run.error.stack);
  assert.equal(columnPosts(run), 0);
  const said = run.warnings.filter((w) => w.includes('has every one of them'));
  assert.equal(said.length, 1, run.warnings.join(' | '));
  assert.doesNotMatch(said[0], /Program Files|maker data|secret/);
  assert.match(said[0], /\(HTTP 429 \(0x80072322\)\)/);

  let asked = 0;
  const failure = () => Object.defineProperty(new Error(words), 'code', { get: () => { asked += 1; return 'EACCES'; }, enumerable: true });
  const thrown = failure();
  const out = await settled(settleTable, { provision: readerAnswering(() => { throw thrown; }), entity: { schemaName: TABLE } });
  assert.ok(out.error);
  // The causes are walked by own data here, so the count below is the product's reads alone.
  const causes = (e) => { const out = []; for (let c = e; c && typeof c === 'object' && out.length < 8; c = (Object.getOwnPropertyDescriptor(c, 'cause') || {}).value) out.push(c); return out; };
  const viaGet = failure();
  const inventory = await findExistingColumns({ dataverse: { get: async () => { throw viaGet; } } }, TABLE, () => {}, { stop: true }).then(() => null, (e) => e);
  assert.ok(causes(inventory).includes(viaGet), 'the inventory stop keeps the read\'s error as its cause');
  const viaDiscovery = failure();
  const discovery = await findExistingColumns({ findColumns: async () => { throw viaDiscovery; } }, TABLE, () => {}, { stop: true }).then(() => null, (e) => e);
  assert.ok(causes(discovery).includes(viaDiscovery), 'the discovery stop keeps the read\'s error as its cause');
  for (const e of [out.error, inventory, discovery]) assert.doesNotMatch(String(e.message), /Program Files|secret/);
  assert.equal(asked, 0, 'no code is asked for through a getter');
});

test('a settlement diagnostic names only its status, the platform code and the GET it made: no path, secret, body or forged words of the failure', async () => {
  const words = 'HTTP 503 from https://contoso.crm.dynamics.com/api/data/v9.2/EntityDefinitions: C:\\Program Files\\maker data\\secret.txt /home/maker/my dir/key Bearer abcdefghijklmnopqrstuvwxyz0123456789 atomic write of 2 column(s) on \'x\' was rolled back';
  const original = () => Object.assign(new Error(words), { code: 'CONNECTION_ERROR', statusCode: 503, url: 'https://contoso.crm.dynamics.com/api/data/v9.2/EntityDefinitions', cause: JSON.stringify({ error: { code: '0x80040216', message: 'at C:\\Users\\maker\\x y.txt token=abcdefghijklmnopqrstuvwxyz' } }) });
  const missing = readerAnswering(() => ({ status: 404, body: { error: { code: '0x80060888', message: 'C:\\Users\\maker\\gone' } } }));
  const warnings = [];
  let error;
  try { await settleTable(original(), { provision: missing, entity: { schemaName: TABLE }, sleep: async () => {}, warn: (m) => warnings.push(m), claims: new Map() }); } catch (e) { error = e; }
  const expected = 'the answer to the create of table ' + TABLE + ' was uncertain (HTTP 503 (0x80040216)), and GET /EntityDefinitions(LogicalName=\'' + TABLE + '\') still reads as missing after 3 reads a second apart, so the build stops here and does not send the create again in this run';
  assert.deepEqual(warnings, [expected]);
  assert.equal(error.message, expected);
  assert.equal(error.cause.message, words, 'the failure itself is kept as the cause');
  const said = [];
  const batch = await lrb.settleBatch(original(), { provision: missing, table: { logicalName: TABLE }, tableSchemaName: TABLE, columns: ORDINARY, warn: (m) => said.push(m), sleep: async () => {}, claims: new Map() });
  assert.ok(batch.terminal);
  for (const line of [...said, batch.terminal.message]) {
    assert.doesNotMatch(line, /Program Files|home\/maker|Users|Bearer|token=|atomic write|secret/, line);
    assert.match(line, /\(HTTP 503 \(0x80040216\)\)/, line);
  }
});

// === A change set's failure is decided only by what its own dispatch recorded ==================================================
// Each rule below has a check of construction, over the product's syntax tree, and one behavioural witness.
const { loadVendoredTypeScript } = require('../../../../../../plugins/model-apps/scripts/host/typescript-compiler.js');
const { countLines } = require('../helpers/architecture.js');
const SOURCE_OF = {
  lrb: 'engine/features/tables/lost-table-read-back.js',
  ep: 'engine/features/tables/entity-provision.js',
  dvr: 'engine/transport/dataverse-requests.js',
  changeSet: 'engine/transport/change-set-answer.js',
  session: 'engine/transport/sdk-session.js',
  body: 'engine/build/apply-body.js',
};
const trees = new Map();
function treeOf(which) {
  if (!trees.has(which)) {
    const ts = loadVendoredTypeScript();
    const file = path.join(PLUGIN_ROOT, SOURCE_OF[which]);
    trees.set(which, { ts, sf: ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS) });
  }
  return trees.get(which);
}
const nodesUnder = (ts, node) => { const out = []; const walk = (n) => { out.push(n); ts.forEachChild(n, walk); }; walk(node); return out; };
// The function named `name` in `which`: a declaration, or a const bound to a function or an arrow; null when there is none.
function fnOf(which, name) {
  const { ts, sf } = treeOf(which);
  const found = nodesUnder(ts, sf).find((n) => (ts.isFunctionDeclaration(n) && n.name && n.name.text === name)
    || (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === name && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))));
  return found ? (ts.isVariableDeclaration(found) ? found.initializer : found) : null;
}
// The name of the function a node sits in (its declaration's or its const's), or '<module>'.
function ownerOf(which, node) {
  const { ts } = treeOf(which);
  for (let n = node.parent; n; n = n.parent) {
    if (ts.isFunctionDeclaration(n) && n.name) return n.name.text;
    if ((ts.isArrowFunction(n) || ts.isFunctionExpression(n)) && ts.isVariableDeclaration(n.parent) && ts.isIdentifier(n.parent.name)) return n.parent.name.text;
  }
  return '<module>';
}
// The functions of `which` that reference `name` (a read or a call of it, not its declaration, an import or an export).
function referencesOf(which, name) {
  const { ts, sf } = treeOf(which);
  return nodesUnder(ts, sf).filter((n) => ts.isIdentifier(n) && n.text === name && !(
    ((ts.isVariableDeclaration(n.parent) || ts.isFunctionDeclaration(n.parent) || ts.isBindingElement(n.parent) || ts.isClassDeclaration(n.parent)) && n.parent.name === n)
    || ts.isShorthandPropertyAssignment(n.parent) || (ts.isBindingElement(n.parent) && n.parent.propertyName === n)
    || (ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) || (ts.isPropertyAssignment(n.parent) && n.parent.name === n)))
    .map((n) => ownerOf(which, n));
}
// The names a node calls, in source order: `f(...)` as 'f', `o.f(...)` as 'f'; `new C(...)` as 'new C'.
function callsIn(which, node) {
  const { ts } = treeOf(which);
  const nameOf = (e) => (ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) ? e.name.text : '?');
  return nodesUnder(ts, node).filter((n) => ts.isCallExpression(n) || ts.isNewExpression(n)).map((n) => (ts.isNewExpression(n) ? 'new ' : '') + nameOf(n.expression));
}
// The property names read with a dot under a node, each as `<object text>.<name>`.
function dotsIn(which, node) {
  const { ts } = treeOf(which);
  return nodesUnder(ts, node).filter((n) => ts.isPropertyAccessExpression(n)).map((n) => `${n.expression.getText()}.${n.name.text}`);
}
const awaitsIn = (which, node) => { const { ts } = treeOf(which); return nodesUnder(ts, node).filter((n) => ts.isAwaitExpression(n)).length; };
// The SDK's change set made to throw `wrap(e)` instead of its own failure `e`, after the send settled.
const rethrowingColumns = (env, wrap) => swappingColumns(env.sdk, async (t, ...args) => {
  let failure;
  try { return await t.createColumns(...args); } catch (e) { failure = e; }
  throw wrap(failure);
});
const typedUnknown = (cause) => Object.assign(new Error('the change set\'s outcome is unknown'), { code: 'CHANGE_SET_OUTCOME_UNKNOWN', cause });

// --- a cancellation by this run vetoes every read, fallback and cleanup ---

test('a cancellation is read from a thrown value only as a veto, and the veto is decided before any read or write', () => {
  assert.ok(fnOf('lrb', 'cancelledAtExit'), 'the call-exit adapter exists');
  assert.deepEqual([...new Set(referencesOf('lrb', 'invocationEnded'))], ['cancelledAtExit'], 'only the call-exit adapter reads a cancellation');
  const failure = fnOf('lrb', 'batchFailure');
  assert.ok(failure, 'batchFailure exists');
  const { ts } = treeOf('lrb');
  const statements = failure.body.statements;
  const vetoAt = statements.findIndex((s) => ts.isIfStatement(s) && /\bended\b/.test(s.expression.getText()) && nodesUnder(ts, s.thenStatement).some((n) => ts.isReturnStatement(n)));
  assert.ok(vetoAt >= 0, 'batchFailure returns on the veto');
  for (const s of statements.slice(0, vetoAt)) {
    assert.equal(awaitsIn('lrb', s), 0, 'nothing is awaited before the veto: ' + s.getText().slice(0, 80));
    assert.deepEqual(callsIn('lrb', s).filter((c) => c !== 'decideBatch'), [], 'nothing but the decision is called before the veto: ' + s.getText().slice(0, 80));
  }
});

test('a typed unknown outcome around this run\'s abort, after the send was answered, ends the run with no read and no write', async () => {
  const env = await settleEnv();
  env.on('POST', isBatch, () => multipart([REFUSED_PART(1)]));
  const run = await phase(env, specOf([ticket()]), { sdk: rethrowingColumns(env, () => typedUnknown(ABORTED())) });
  assert.ok(run.error, 'the phase stops');
  assert.ok(stoppedMarked(run));
  const batch = posts(run, isBatch);
  assert.equal(batch.length, 1);
  assert.deepEqual(run.wire.slice(run.wire.indexOf(batch[0]) + 1).map((r) => r.method + ' ' + r.path), [], 'nothing is read or written after it');
});

// --- one branded issuer of evidence, one strict reading of a change set's answer ---

test('the change-set grammar fits in one file apart from the request client', () => {
  const linesOf = (w) => countLines(fs.readFileSync(path.join(PLUGIN_ROOT, SOURCE_OF[w]), 'utf8'));
  const requestLines = linesOf('dvr');
  assert.ok(requestLines <= 500, `the request module fits within 500 lines (found ${requestLines})`);
  assert.ok(fs.existsSync(path.join(PLUGIN_ROOT, SOURCE_OF.changeSet)), 'the change-set answer module exists');
  const grammarLines = linesOf('changeSet');
  assert.ok(grammarLines <= 600, `the change-set answer module fits within 600 lines (found ${grammarLines})`);
  const declarations = (w, name) => {
    const { ts, sf } = treeOf(w);
    return nodesUnder(ts, sf).filter((n) => (ts.isFunctionDeclaration(n) || ts.isVariableDeclaration(n))
      && n.name && ts.isIdentifier(n.name) && n.name.text === name);
  };
  for (const name of ['HEADER_LINE', 'TOKEN', 'MEDIA', 'PARAM', 'headersOf', 'headerValues', 'boundaryIn', 'identityOnly',
    'plainPart', 'outerFields', 'utf8Bytes', 'counted', 'framingOf', 'changeSetOf']) {
    assert.equal(declarations('dvr', name).length, 0, `${name} is no longer defined in the request module`);
    assert.equal(declarations('changeSet', name).length, 1, `${name} is defined exactly once in the change-set answer module`);
  }
});

test('write evidence has one issuer, and one strict reading of a change set feeds both the fallback and the lag', () => {
  const { ts, sf } = treeOf('dvr');
  const requires = nodesUnder(ts, sf).filter((n) => ts.isCallExpression(n) && n.expression.getText() === 'require');
  const eager = requires.filter((n) => ownerOf('dvr', n) === '<module>');
  assert.deepEqual(eager.map((n) => n.arguments[0].text), ['../context/request-scope.js', './change-set-answer.js'],
    'the request module takes the change-set reader eagerly from its own module');
  assert.deepEqual(requires.filter((n) => !eager.includes(n)).map((n) => ownerOf('dvr', n)), ['toldOf', 'evidence'],
    'the lazy dependencies are still loaded only where they are used');
  const bind = eager[1].parent.parent;
  assert.ok(ts.isCallExpression(bind) && ts.isPropertyAccessExpression(bind.expression)
    && bind.expression.name.text === 'changeSetAnswerOf', 'the change-set reader comes from the factory');
  assert.deepEqual(bind.arguments.map((n) => n.getText()), ['errorRecord', 'jsonOf'], 'the factory takes the existing body readers');
  assert.equal(callsIn('dvr', sf).filter((c) => c === 'changeSetAnswerOf').length, 1, 'one factory call binds the reader');
  assert.ok(ts.isVariableDeclaration(bind.parent) && ts.isObjectBindingPattern(bind.parent.name), 'the request module binds returned functions directly');
  assert.deepEqual(bind.parent.name.elements.map((n) => n.getText()), ['framingOf', 'changeSetOf']);
  const previous = sf.statements[sf.statements.indexOf(bind.parent.parent.parent) - 1];
  assert.ok(previous && fnOf('dvr', 'jsonOf').parent.parent.parent === previous, 'the reader is bound eagerly just after the body readers');
  const leaf = treeOf('changeSet').sf;
  assert.deepEqual(nodesUnder(ts, leaf).filter((n) => (ts.isIdentifier(n) && n.text === 'require')
    || ts.isImportDeclaration(n) || n.kind === ts.SyntaxKind.ImportKeyword), [], 'the change-set answer module has no imports');
  const classes = nodesUnder(ts, sf).filter((n) => ts.isClassDeclaration(n) && n.name && n.name.text === 'WriteEvidence');
  assert.equal(classes.length, 1, 'one evidence class');
  assert.ok(classes[0].members.some((m) => ts.isPropertyDeclaration(m) && ts.isPrivateIdentifier(m.name)), 'branded by a private field');
  const issued = Object.keys(SOURCE_OF).flatMap((w) => nodesUnder(ts, treeOf(w).sf)
    .filter((n) => ts.isNewExpression(n) && n.expression.getText() === 'WriteEvidence').map((n) => `${w}:${ownerOf(w, n)}`));
  assert.deepEqual(issued, ['dvr:openRecorder'], 'only the request recorder issues write evidence');
  assert.ok(fnOf('changeSet', 'changeSetOf') && !fnOf('dvr', 'changeSetOf'), 'the strict reading exists only in the change-set answer module');
  const readers = Object.keys(SOURCE_OF).flatMap((w) => referencesOf(w, 'changeSetOf').map((f) => w + ':' + f));
  assert.deepEqual(readers, ['dvr:answered'], 'one call site reads a change set');
  const exports = sf.statements.find((n) => ts.isExpressionStatement(n) && ts.isBinaryExpression(n.expression)
    && n.expression.left.getText() === 'module.exports')?.expression.right;
  assert.ok(exports && ts.isObjectLiteralExpression(exports) && exports.properties.some((n) => ts.isShorthandPropertyAssignment(n)
    && n.name.text === 'changeSetOf'), 'the request module exports the same bound reader directly');
  for (const w of ['lrb', 'dvr', 'ep']) {
    for (const old of ['batchResults', 'oneChangeSet', 'partOf', 'changeSetVerdict', 'batchLagCodeOf', 'lagRefusalCode']) assert.deepEqual(referencesOf(w, old), [], w + ' reads no second parse: ' + old);
  }
  const decide = fnOf('lrb', 'decideBatch');
  assert.ok(decide, 'the decision exists');
  assert.ok(/\blag\b/.test(decide.getText()), 'the lag is chosen by the decision');
});

for (const [label, answer, batches] of [
  ['a refusal', () => multipart([REFUSED_PART(1)]), 1],
  ['the table\'s lag', () => LAG(), 1],
]) {
  test(`${label} whose operation states two conflicting part types proves nothing: no fallback and no resend`, async () => {
    const env = await settleEnv();
    env.on('POST', isBatch, (req, n) => (n === 1 ? folded(answer(), 'Content-Type: application/http', 'Content-Type: application/http\r\nContent-Type: text/plain') : undefined));
    const run = await phase(env, specOf([ticket()]));
    assert.equal(posts(run, isBatch).length, batches, 'the change set is not sent again');
    assert.equal(columnPosts(run), 0, 'no column is created on its own');
    assert.ok(!run.warnings.some((w) => w.includes('refused just after the table was created')), 'no lag recovery: ' + run.warnings.join(' | '));
  });
}

// --- only the bound dispatch completes the evidence; a thrown value is never marked ---

test('the call\'s transport completes only its own slot, and nothing marks or tracks a thrown value', () => {
  assert.deepEqual(callsIn('session', fnOf('session', 'ownTransport')).filter((c) => c === 'push'), [], 'the transport appends to no shared list');
  for (const w of ['lrb', 'dvr', 'session', 'ep']) {
    for (const old of ['firstPresenter', 'recordOf', 'heardCall', 'heardWrites', 'PRESENTED', 'REUSED', 'HEARD']) assert.deepEqual(referencesOf(w, old), [], w + ': ' + old);
  }
  const { ts, sf } = treeOf('lrb');
  const marks = nodesUnder(ts, sf).filter((n) => ts.isCallExpression(n) && /^(Object|Reflect)\.defineProperty$/.test(n.expression.getText()));
  assert.deepEqual(marks.map((n) => n.getText().slice(0, 60)), [], 'the read-back defines no property on anything it is handed');
  assert.ok(fnOf('dvr', 'openRecorder'), 'the recorder exists');
});

decision('an untracked call that reuses the options list adds nothing to the evidence, and the thrown value keeps its own keys', async () => {
  const env = await settleEnv();
  let untracked = null;
  const thrown = [];
  env.on('POST', isBatch, (req, n) => (n === 1 ? multipart([REFUSED_PART(1)]) : n === 2 ? refusedWith('0x80048d19', 'The attribute metadata is not valid for this table') : undefined));
  const sdk = swappingColumns(env.sdk, async (t, table, options, ...rest) => {
    let failure;
    try { await t.createColumns(table, options, ...rest); } catch (e) { failure = e; }
    if (!untracked) untracked = t.createColumns(table, options).catch(() => null);
    await untracked;
    thrown.push({ error: failure, keys: Reflect.ownKeys(failure) });
    throw failure;
  });
  const run = await phase(env, specOf([ticket()]), { sdk });
  assert.equal(run.error, null, run.error && run.error.stack);
  assert.equal(posts(run, isBatch).length, 2, 'the tracked send and the untracked one');
  assert.equal(columnPosts(run), 2, 'the tracked call\'s own refusal is its evidence: its columns are created one by one');
  for (const { error, keys } of thrown) assert.deepEqual(Reflect.ownKeys(error), keys, 'nothing is added to the thrown value');
});

// --- one decision, and one path for a deadlock ---

test('one pure decision chooses every disposition, and a deadlock is read on one path', () => {
  const decide = fnOf('lrb', 'decideBatch');
  assert.ok(decide, 'the decision exists');
  assert.equal(decide.parameters.length, 3, 'it takes the plan, the sealed evidence and the veto');
  assert.equal(awaitsIn('lrb', decide), 0, 'it awaits nothing');
  assert.deepEqual(callsIn('lrb', decide).filter((c) => /^(settle|confirm|read|after|warn|stop|claim|keep|summaryOf|briefReason|failureChain)/.test(c)), [], 'it reads, writes and words nothing');
  assert.deepEqual([...new Set(referencesOf('lrb', 'sqlDeadlock'))].sort(), ['decideBatch', 'singleKind'], 'a deadlock is recognised by the decision (and a single create\'s own reading)');
  const failure = fnOf('lrb', 'batchFailure');
  assert.equal(callsIn('lrb', failure).filter((c) => c === 'decideBatch').length, 1, 'batchFailure decides once');
  assert.deepEqual(dotsIn('lrb', failure).filter((d) => /\.(code|statusCode|status|cause|url|message)$/.test(d)), [], 'batchFailure reads nothing of the thrown value');
  assert.deepEqual(referencesOf('lrb', 'BATCH_OUTCOME_UNKNOWN_CODES'), [], 'no shortcut by the thrown value\'s code');
  const reads = ['lrb', 'ep'].flatMap((w) => nodesUnder(treeOf(w).ts, treeOf(w).sf).filter((n) => treeOf(w).ts.isCallExpression(n) && n.expression.getText() === 'confirmInlineColumns' && /attempts: 1/.test(n.getText())));
  assert.equal(reads.length, 1, 'one read of a deadlock victim\'s columns');
});

decision('a deadlock rethrown as a typed unknown outcome, whose read states one id for both columns, is read once and stops', async () => {
  const env = await settleEnv();
  env.on('POST', isBatch, () => deadlockJson());
  await committedListing(() => listed([ID, ID]))(env);
  const run = await phase(env, specOf([ticket()]), { sdk: rethrowingColumns(env, typedUnknown) });
  assert.ok(run.error, 'the phase stops');
  assert.ok(stoppedMarked(run));
  assert.equal(reads(run, isColumnsRead).length, 1, 'one read of the collection');
  assert.equal(ORDINARY.reduce((n, c) => n + reads(run, isColumnKeyRead(TABLE, c.schemaName)).length, 0), 0, 'no read by key');
  assert.equal(posts(run, isBatch).length, 1);
  assert.equal(columnPosts(run), 0, 'nothing is created on its own');
});

// --- every input of an update goes through the one writer inventory reader ---

test('the writer reads a table\'s columns only through the one inventory reader', () => {
  const levels = fnOf('ep', 'readAttributeRequiredLevels');
  assert.ok(callsIn('ep', levels).includes('inventoryAnswer'), 'the second read takes its answer through the reader');
  assert.deepEqual(dotsIn('ep', levels).filter((d) => /\.(status|body|error|message|value)$/.test(d)), [], 'and reads nothing of the answer itself');
  assert.ok(callsIn('dvr', fnOf('dvr', 'inventoryAnswer')).includes('inventoryRows'), 'one row projector');
  assert.deepEqual([...new Set(referencesOf('dvr', 'inventoryRows'))].sort(), ['inventoryAnswer'], 'which only the reader calls');
  for (const fn of ['readColumnInventory', 'discoveryRows']) assert.ok(callsIn('lrb', fnOf('lrb', fn)).includes('inventoryAnswer'), fn + ' reads through it');
});

test('a status behind a getter on the writer\'s second read of levels is never asked for and updates nothing', async () => {
  const required = { ...ORDINARY[0], required: true };
  const env = await settleEnv();
  await withTable(env);
  const made = await phase(env, specOf([ticket([ORDINARY[0]])]));
  assert.equal(made.error, null, made.error && made.error.stack);
  let asked = 0;
  const provision = inventoryAnswering(env, (n) => (n === 1
    ? { status: 200, headers: {}, body: { value: [{ LogicalName: 'contoso_title' }] } }
    : Object.defineProperty({ headers: {}, body: { value: [{ LogicalName: 'contoso_title', RequiredLevel: { Value: 'None' } }] } }, 'status', { get: () => { asked += 1; return 200; }, enumerable: true })));
  const run = await phase(env, specOf([ticket([required])]), { provision });
  assert.equal(run.error, null, run.error && run.error.stack);
  assert.equal(asked, 0, 'the getter never runs');
  assert.equal(run.wire.filter((r) => r.method === 'PUT').length, 0, 'nothing is updated');
  assert.ok(run.warnings.some((w) => w.startsWith('could not read required levels for ' + TABLE)), run.warnings.join(' | '));
});

// --- the words of a decision are chosen by the decision ---

test('the decision tags its wording, and the base formatter is only a display sink on the proved fallback', () => {
  const decide = fnOf('lrb', 'decideBatch');
  assert.ok(decide && /\bwording\b/.test(decide.getText()), 'the decision tags its wording');
  assert.deepEqual([...new Set(referencesOf('lrb', 'briefReason'))], ['afterRefusedBatch'], 'only the fallback says the failure\'s own words');
  for (const fn of ['batchFailure', 'afterRefusedBatch', 'settleBatch']) {
    assert.deepEqual(dotsIn('lrb', fnOf('lrb', fn)).filter((d) => /\.(code|statusCode|status)$/.test(d) && !/^(decision|evidence|slot|plan)\./.test(d)), [], fn + ' selects nothing by the thrown value');
  }
  assert.deepEqual(referencesOf('lrb', 'outcomeUnknown'), [], 'no wording chosen by the thrown value');
});

test('an unproved 429 rethrown as a 503 that names a path, every column then found, is said by its own answer', async () => {
  const words = 'C:\\Program Files\\maker data\\secret.txt';
  const env = await settleEnv({ wrapClient: withHistory('absent') });
  env.on('POST', isBatch, (req, n) => (n === 1 ? env.land(json(429, { error: { code: '0x80072322', message: SERVICE_LIMIT } }))(req) : undefined));
  const wrapped = () => Object.assign(new Error('HTTP 503 from ' + BATCH_URL + ': ' + words), { code: 'CONNECTION_ERROR', statusCode: 503, url: BATCH_URL, cause: JSON.stringify({ error: { code: '0x80040216', message: words } }) });
  const run = await phase(env, specOf([ticket()]), { sdk: rethrowingColumns(env, wrapped) });
  assert.equal(run.error, null, run.error && run.error.stack);
  assert.equal(columnPosts(run), 0);
  const said = run.warnings.filter((w) => w.includes('has every one of them'));
  assert.equal(said.length, 1, run.warnings.join(' | '));
  assert.doesNotMatch(said[0], /Program Files|maker data|secret|contoso\.crm/);
  assert.match(said[0], /\(HTTP 429 \(0x80072322\)\)/);
});

// --- the invocation's own state first, and the SDK asked as it always was ---

test('the retry and the halt cleanup ask the invocation first, and the change set\'s capture reads nothing of the SDK', () => {
  const { ts, sf } = treeOf('body');
  const decl = (name) => nodesUnder(ts, sf).find((n) => ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === name);
  for (const name of ['transient', 'writesStopped']) {
    const init = decl(name).initializer;
    let first = init;
    while (ts.isBinaryExpression(first)) first = first.left;
    while (ts.isPrefixUnaryExpression(first) || ts.isParenthesizedExpression(first)) first = first.operand || first.expression;
    assert.match(first.getText(), /^runStopped\(/, name + ' asks the invocation first');
  }
  const hearing = fnOf('session', 'hearing');
  assert.ok(hearing, 'the capture exists');
  assert.deepEqual(dotsIn('session', hearing).filter((d) => /^core\./.test(d)), [], 'the capture reads no export of the SDK');
  assert.equal(callsIn('session', fnOf('session', 'familiesOver')).filter((c) => c === 'createSchemaApi').length + nodesUnder(ts, treeOf('session').sf).filter((n) => ts.isPropertyAccessExpression(n) && n.getText() === 'core.createSchemaApi').length > 0, true);
  assert.equal(nodesUnder(treeOf('session').ts, treeOf('session').sf).filter((n) => ts.isPropertyAccessExpression(n) && n.getText() === 'core.createSchemaApi').length, 1, 'the schema family is read where it always was, once');
});

// The base's own trace of the same five calls, recorded from the parent build by the helper (helpers/sdk-route-trace.js says how), with the same
// clock, randomness and ids: the SDK's exports read, the HTTP client's members read, every request's bytes, every wait, the outcome and the
// number of clock, randomness and id draws, from the moment the SDK is made. A change set sent with its recorder, and one sent plainly, each
// make exactly that trace.
test('a change set, sent with its recorder or plainly, reads the SDK and the HTTP client and sends exactly as the base did', async () => {
  const { KINDS, traceAll } = require('../helpers/sdk-route-trace.js');
  const fixture = require('../fixtures/sdk-route-trace.base.json');
  assert.deepEqual(Object.keys(fixture.traces), [...KINDS]);
  const root = path.resolve(SORTED_TESTS_DIR, '../../../../..');
  const workspaces = () => fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('sdk-route-trace-')).sort();
  const left = workspaces();
  for (const heard of [true, false]) {
    const tip = await traceAll(root, heard);
    for (const kind of KINDS) assert.deepStrictEqual(tip[kind], fixture.traces[kind], `${kind}${heard ? ', with its recorder' : ''}`);
  }
  assert.deepEqual(workspaces(), left, 'every workspace a call made is removed');
});
// The comparison is of the requests' bytes, ids and all: the same healthy call with one id the SDK draws changed is not the base trace, and the
// requests that differ are exactly those that carry the changed id.
test('one id the SDK draws, changed, is a different trace from the base\'s', async () => {
  const { traceRoute } = require('../helpers/sdk-route-trace.js');
  const fixture = require('../fixtures/sdk-route-trace.base.json');
  const base = fixture.traces.healthy;
  const changed = await traceRoute(path.resolve(SORTED_TESTS_DIR, '../../../../..'), 'healthy', false, { uuidAt: 1 });
  assert.notDeepStrictEqual(changed, base, 'a changed id fails the comparison');
  const differ = changed.requests.filter((r, i) => JSON.stringify(r) !== JSON.stringify(base.requests[i])).map((r) => JSON.stringify(r));
  assert.ok(differ.length > 0, 'a request differs');
  assert.ok(differ.every((r) => r.includes('00000001-0000-4000-8000-000000000001')), 'only the requests carrying the changed id differ');
});
// A diagnostic's summary reads each field of each failure once, as one copy of its own data: a failure the caller handed back as a Proxy sees
// one look at each field it was asked for, and the summary is the one that copy says.
test('a failure is summed up from one copy of each error in its chain: each field is looked at once', () => {
  const { summaryOf } = require('../../../../../../plugins/model-apps/engine/transport/dataverse-requests.js');
  const looks = new Map();
  const counted = (target, name) => new Proxy(target, {
    getOwnPropertyDescriptor: (o, key) => { const k = `${name}.${String(key)}`; looks.set(k, (looks.get(k) || 0) + 1); return Reflect.getOwnPropertyDescriptor(o, key); },
  });
  const sent = counted({ code: 'CONNECTION_ERROR', statusCode: 400, cause: { error: { code: '0x80048d19', message: 'refused' } } }, 'sent');
  const outer = counted({ code: 'SCHEMA_WRITE_UNKNOWN', message: 'x', cause: sent }, 'outer');
  assert.equal(summaryOf(outer), 'HTTP 400 (0x80048d19)');
  assert.deepEqual([...looks].filter(([, n]) => n > 1), [], 'no field looked at twice');
});
// === A change set's answer is read only when it is complete and consistently framed =================================================================
// The answer of a change set of two operations, both refused (403) and rolled back - the answer that falls back one column at a time - and each
// way of breaking the grammar its reading accepts, one production at a time. An answer the grammar does not accept proves nothing: its columns are
// read by key, none is created on its own, and the change set is not sent again.
const TWO_REFUSED = () => multipart([REFUSED_PART(1, '403 Forbidden'), REFUSED_PART(2, '403 Forbidden')], { status: 200 });
const REFUSED_JSON = JSON.stringify(REFUSED_PART(1).body);
const outerHeaders = (headers) => (res) => ({ ...res, headers });
const inFirstPart = (line) => (res) => folded(res, 'Content-Type: application/json; odata.metadata=minimal', 'Content-Type: application/json; odata.metadata=minimal\r\n' + line);
const inFirstMime = (line) => (res) => folded(res, 'Content-Transfer-Encoding: binary', 'Content-Transfer-Encoding: binary\r\n' + line);
const GRAMMAR_BROKEN = [
  ['an outer boundary the body does not use', outerHeaders({ 'content-type': 'multipart/mixed; boundary=batchresponse_x' })],
  ['no outer content type', outerHeaders({})],
  ['an outer type other than multipart/mixed', outerHeaders({ 'content-type': 'multipart/related; boundary=batchresponse_m' })],
  ['two outer boundary parameters', outerHeaders({ 'content-type': 'multipart/mixed; boundary=batchresponse_m; boundary=batchresponse_m' })],
  ['two outer content types', outerHeaders({ 'content-type': ['multipart/mixed; boundary=batchresponse_m', 'multipart/mixed; boundary=batchresponse_m'] })],
  ['an outer content coding left undecoded', outerHeaders({ 'content-type': 'multipart/mixed; boundary=batchresponse_m', 'content-encoding': 'gzip' })],
  ['an outer transfer coding left undecoded', outerHeaders({ 'content-type': 'multipart/mixed; boundary=batchresponse_m', 'transfer-encoding': 'gzip, chunked' })],
  ['no closing delimiter of the batch', (res) => folded(res, '--batchresponse_m--', '')],
  ['no closing delimiter of the change set', (res) => folded(res, '--changesetresponse_m--\r\n', '')],
  ['an operation whose Content-Length is larger than its body', inFirstPart('Content-Length: 9000')],
  ['an operation whose Content-Length is smaller than its body', inFirstPart('Content-Length: 5')],
  ['an operation with two Content-Lengths', inFirstPart('Content-Length: ' + REFUSED_JSON.length + '\r\nContent-Length: ' + (REFUSED_JSON.length + 1))],
  ['an operation with a transfer coding', inFirstPart('Transfer-Encoding: chunked')],
  ['an operation with a content coding', inFirstPart('Content-Encoding: gzip')],
  ['a part whose transfer encoding is not binary', (res) => folded(res, 'Content-Transfer-Encoding: binary', 'Content-Transfer-Encoding: base64')],
  ['a part with a length of its own', inFirstMime('Content-Length: 120')],
  ['a part with no status line', (res) => folded(res, 'HTTP/1.1 403 Forbidden\r\n', '')],
  ['a part with two status lines', (res) => folded(res, 'HTTP/1.1 403 Forbidden', 'HTTP/1.1 403 Forbidden\r\nHTTP/1.1 403 Forbidden')],
];
for (const [label, broken] of GRAMMAR_BROKEN) {
  test(`a change set whose answer has ${label} proves no refusal: its columns are read by key, none is created on its own`, async () => {
    const env = await settleEnv();
    env.on('POST', isBatch, (req, n) => (n === 1 ? broken(TWO_REFUSED()) : undefined));
    const run = await phase(env, specOf([ticket()]));
    assert.equal(columnPosts(run), 0, 'no column is created on its own');
    assert.equal(posts(run, isBatch).length, 1, 'the change set is not sent again');
    assert.ok(reads(run, isColumnKeyRead(TABLE, 'contoso_title')).length > 0, 'its columns are read by key');
    assert.ok(!run.warnings.some((w) => w.includes('refused just after the table was created')), 'no lag recovery');
  });
}
const COUNTED = (res) => ({ ...res, body: res.body.split('Content-Type: application/json; odata.metadata=minimal').join('Content-Type: application/json; odata.metadata=minimal\r\nContent-Length: ' + REFUSED_JSON.length) });
for (const [label, wellFormed] of [
  ['as the service gives it', (res) => res],
  ['with each operation\'s Content-Length', COUNTED],
  ['with a quoted outer boundary', outerHeaders({ 'content-type': 'multipart/mixed; boundary="batchresponse_m"' })],
  ['with every delimiter padded', (res) => ({ ...res, body: res.body.replace(/^--(?:batch|changeset)response_m(?:--)?(?=\r\n)/gm, '$& \t') })],
  ['de-chunked by the HTTP layer', outerHeaders({ 'content-type': 'multipart/mixed; boundary=batchresponse_m', 'transfer-encoding': 'chunked' })],
]) {
  decision(`a change set whose two operations were each refused, answered ${label}, falls back one column at a time as before`, async () => {
    const env = await settleEnv();
    env.on('POST', isBatch, (req, n) => (n === 1 ? wellFormed(TWO_REFUSED()) : undefined));
    const run = await phase(env, specOf([ticket()]));
    assert.equal(run.error, null, run.error && run.error.stack);
    assert.equal(shapeOf(run), 'B C C');
    assert.deepEqual(okColumns(run), ['column contoso_ticket.contoso_title (Text)', 'column contoso_ticket.contoso_size (Integer)']);
  });
}

// === A rejection proves nothing unsent but by what the transport recorded =========================================================================
// A host's HTTP client whose ordinary Error subclass states its code through an inherited getter, thrown after the change set committed.
test('a change set that committed and then failed with a host error whose code is behind a getter is read back: no decision asks for the code', async () => {
  let asked = 0;
  class HostError extends Error { get code() { asked += 1; return 'ENOTFOUND'; } }
  const wrapClient = (client) => new Proxy(client, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (key !== 'postRaw' || typeof value !== 'function') return value;
      return async (...args) => {
        const res = await Reflect.apply(value, target, args);
        if (/\/\$batch$/.test(String(args[0]))) throw new HostError('getaddrinfo ENOTFOUND contoso.crm.dynamics.com');
        return res;
      };
    },
  });
  const env = await settleEnv({ wrapClient });
  const run = await phase(env, specOf([ticket()]));
  assert.equal(asked, 0, 'the getter never runs');
  assert.equal(columnPosts(run), 0, 'no column is created on its own');
  assert.equal(posts(run, isBatch).length, 1);
  assert.ok(reads(run, isColumnKeyRead(TABLE, 'contoso_title')).length > 0, 'its columns are read by key');
  assert.equal(run.error, null, run.error && run.error.stack);
});

// The transport's own proof that the change set never left: the port's not-sent outcome of a name that did not resolve, as the Node port
// answers it (transport/legacy-request.js), and the same words with no such outcome. Only the port's proof, taken by the call's recorder,
// lets the columns be made one at a time; the words alone are read back by key.
decision('a change set its transport proved was never sent falls back one column at a time as before; the same words unproved are read back', async () => {
  const dns = () => ({ error: 'getaddrinfo EAI_AGAIN contoso.crm.dynamics.com', code: 'EAI_AGAIN' });
  for (const [label, answer, made] of [['proved', () => stampAnswerEvidence(dns(), { kind: 'not-sent', cause: 'dns', diagnosed: false }), 2], ['unproved', dns, 0]]) {
    const env = await settleEnv();
    env.on('POST', isBatch, (req, n) => (n === 1 ? answer() : undefined));
    const run = await phase(env, specOf([ticket()]));
    assert.equal(columnPosts(run), made, `${label}: columns made one at a time`);
    assert.equal(posts(run, isBatch).length, 1, `${label}: the change set is not sent again`);
    assert.equal(reads(run, isColumnKeyRead(TABLE, 'contoso_title')).length > 0, label === 'unproved', `${label}: read by key`);
  }
});
// === The stop keeps both of its failures ============================================================================================================
test('a change set whose answer was lost, and whose read then failed, stops holding the create\'s failure and the read\'s, each as it was thrown', async () => {
  const env = await settleEnv();
  env.on('POST', isBatch, () => FAULTS.lost());
  let created = null;
  const sdk = swappingColumns(env.sdk, async (t, ...args) => { try { return await t.createColumns(...args); } catch (e) { created = e; throw e; } });
  const readErr = Object.assign(new Error('socket closed by C:\\work\\proxy.pac'), { code: 'ECONNRESET' });
  const { requestClientOf } = require('../../../../../../plugins/model-apps/engine/transport/dataverse-requests.js');
  const real = requestClientOf(env.sdk);
  const client = new Proxy({}, { get(target, key) {
    if (key === 'get') return async (url, ...rest) => (isColumnKeyRead(TABLE, 'contoso_title')(decodeURIComponent(url).replace(/^.*\/api\/data\/v9\.\d/, '')) ? Promise.reject(readErr) : real.get(url, ...rest));
    const value = Reflect.get(real, key, real);
    return typeof value === 'function' ? value.bind(real) : value;
  } });
  const provision = new Proxy({}, { get(target, key) {
    if (key === REQUEST_PORT) return undefined;
    if (key === 'dataverse') return client;
    const value = Reflect.get(env.sdk, key, env.sdk);
    return typeof value === 'function' ? value.bind(env.sdk) : value;
  } });
  const run = await phase(env, specOf([ticket()]), { sdk, provision });
  assert.ok(run.error, 'the phase stops');
  assert.ok(created, 'the create failed');
  const { ownSettled } = require('../../../../../../plugins/model-apps/engine/transport/write-outcome.js');
  const stop = causeChain(run.error).find(ownSettled);
  assert.ok(stop, 'the settlement\'s stop');
  assert.equal(stop.createFailure, created, 'the create\'s failure, as it was thrown');
  assert.equal(stop.readError, readErr, 'the read\'s failure, as it was thrown');
  assert.equal(Object.keys(stop).includes('readError'), false, 'kept apart from the stop\'s own fields');
  assert.doesNotMatch(stop.message, /proxy\.pac/, 'and outside its words');
});
// === A call the build's lease refused before it was sent is answered as before =====================================================================
// The lease of the attempt finishes after the table is made; the change set's call is then refused by the lease's own fence before anything is
// sent. What the build did before this change (recorded at the base by the same scenario): nothing more is sent or read, the fallback is said
// with the fence's words, and the run fails with the lease's own code.
decision('a change set refused by a finished lease before it was sent is answered as before: nothing read, the fallback said, the lease\'s code', async () => {
  const { createAttemptLeases } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
  const env = await settleEnv();
  const leases = createAttemptLeases({ run: { newAttempt() {}, seal: async () => {} }, top: { withScope: (h, fn) => fn({ dataverse: null }) }, scope: () => ({}), project: async () => ({ sdk: env.sdk }), end: async () => {} });
  let held;
  let go;
  const gate = new Promise((r) => { go = r; });
  const done = leases.withAttempt('attempt', async (lease) => { held = lease.sdk; await gate; });
  while (!held) await new Promise((r) => setImmediate(r));
  const sdk = swappingColumns(held, async (t, ...args) => { go(); await done; return t.createColumns(...args); });
  const run = await phase(env, specOf([ticket()]), { sdk });
  const at = run.wire.findIndex((r) => r.method === 'POST' && r.path === '/EntityDefinitions');
  assert.deepEqual(run.wire.slice(at + 1).map((r) => r.method + ' ' + r.path.split('(')[0]), ['GET /EntityDefinitions'], 'only the table\'s own read follows it');
  assert.deepEqual(run.waits, []);
  assert.deepEqual(run.warnings, ['could not create the 2 ordinary column(s) of table contoso_ticket in one request (a call was not sent: its lease has finished) \u2014 creating them one by one']);
  assert.equal(run.error && run.error.message, 'data-model failed: a call was not sent: its lease has finished');
  assert.deepEqual(causeChain(run.error).map((e) => e && e.code), ['lease-finished', 'lease-finished']);
});
// === A host's own HTTP client ======================================================================================================================
// A host that hands the session its own HTTP client: on an outer 429, an outer 200 whose two operations were each refused, and an outer 400 that
// names one, the plugin's own client creates the columns one at a time, with the requests and the warning the base gave. A host's client, with a
// clean account of its sends under the registered send-history symbol or none, is handed no receipt and its account is not taken: its columns
// are read by key, none is created on its own, and the change set is not sent again.
decision('on an outer 429, an outer 200 of two refusals and an outer 400 of one, only the plugin\'s own client keeps the base\'s fallback: a host client is read back, account or none', async () => {
  for (const [label, answer] of [
    ['a plain service protection 429', () => json(429, { error: { code: '0x80072322', message: SERVICE_LIMIT } })],
    ['an outer 200 whose two operations were each refused', () => multipart([REFUSED_PART(1, '403 Forbidden'), REFUSED_PART(2, '403 Forbidden')], { status: 200 })],
    ['an outer 400 with the refusal in its change set', () => multipart([REFUSED_PART(1)])],
  ]) {
    const base = PROVED_REFUSALS.find(([name]) => name === label);
    for (const history of ['kept', 'clean', 'absent']) {
      const env = await settleEnv({ wrapClient: withHistory(history) });
      env.on('POST', isBatch, (req, n) => (n === 1 ? answer() : undefined));
      const run = await phase(env, specOf([ticket()]));
      if (history === 'kept') {
        assert.equal(run.error, null, `${label}: ${run.error && run.error.stack}`);
        assert.equal(shapeOf(run), base[2], `${label}: the base's requests`);
        assertWarnings(run.warnings, base[4], `${label}: the base's warning`);
      } else {
        assert.ok(run.error, `${label}, a host client (${history}): the phase stops`);
        assert.equal(columnPosts(run), 0, `${label}, a host client (${history}): no column is created on its own`);
        assert.equal(posts(run, isBatch).length, 1, `${label}, a host client (${history}): the change set is not sent again`);
      }
    }
  }
});
// === A host's HTTP client gives no licence to write again ========================================================================================
// A host client over the plugin's: whether it hands the plugin's client the session's options (and the dispatch's receipt in them) or options of
// its own, the session cannot see what it sends beneath the one call. A not-sent mark the plugin's client put on an EARLIER dispatch, rethrown
// after the host's resend committed the change set, and an applied change set the host sent again unseen, whose second answer is a one-member
// 400, prove nothing: the columns are read by key and none is created on its own.
const HOST_RECEIPTS = ['handed on', 'left out'];
const hostOver = (receipt, post) => (client) => new Proxy(client, {
  get(target, key) {
    const value = Reflect.get(target, key, target);
    if (key !== 'postRaw' || typeof value !== 'function') return value;
    return (url, body, options) => post((opts) => Reflect.apply(value, target, [url, body, opts]), receipt === 'handed on' ? options : withoutReceipt(options));
  },
});
test('a not-sent mark of an earlier dispatch, rethrown by a host client after its resend committed the change set, proves nothing: the columns are read by key', async () => {
  const dns = () => stampAnswerEvidence({ error: 'getaddrinfo EAI_AGAIN contoso.crm.dynamics.com', code: 'EAI_AGAIN' }, { kind: 'not-sent', cause: 'dns', diagnosed: false });
  for (const receipt of HOST_RECEIPTS) {
    const env = await settleEnv({ wrapClient: hostOver(receipt, async (send, opts) => {
      let earlier;
      try { return await send(opts); } catch (e) { earlier = e; }
      await send(opts);
      throw earlier;
    }) });
    env.on('POST', isBatch, (req, n) => (n === 1 ? dns() : undefined));
    const run = await phase(env, specOf([ticket()]));
    assert.equal(posts(run, isBatch).length, 2, `${receipt}: the host sent the change set again`);
    assert.equal(columnPosts(run), 0, `${receipt}: no column is created on its own`);
    assert.ok(reads(run, isColumnKeyRead(TABLE, 'contoso_title')).length > 0, `${receipt}: its columns are read by key`);
  }
});
test('an applied change set a host client sent again unseen, answered the second time with a one-member 400, is read by key: no column is created on its own', async () => {
  for (const receipt of HOST_RECEIPTS) {
    const env = await settleEnv({ wrapClient: hostOver(receipt, async (send, opts) => {
      await send(opts);
      return { ...(await send(opts)) };
    }) });
    env.on('POST', isBatch, (req, n) => (n === 2 ? multipart([REFUSED_PART(1)]) : undefined));
    const run = await phase(env, specOf([ticket()]));
    assert.equal(posts(run, isBatch).length, 2, `${receipt}: the host sent the change set again`);
    assert.equal(columnPosts(run), 0, `${receipt}: no column is created on its own`);
    assert.ok(reads(run, isColumnKeyRead(TABLE, 'contoso_title')).length > 0, `${receipt}: its columns are read by key`);
  }
});
// === A host's HTTP client never has the members of a change set sent one by one ===================================================================
// Whatever a host's client forwards, tells or reports, the session cannot see what it sent beneath the one call: after a change set answer that is
// not a clean success its columns are read by key - adopted when every one reads as intended, else the phase stops - and none is created on its own.
const CLEAN_ACCOUNT = { sends: 1, earlierAmbiguous: false };
const withAccount = (res) => Object.defineProperty({ ...res }, HISTORY_KEY, { value: CLEAN_ACCOUNT });
const readBack = (run, label) => {
  assert.equal(columnPosts(run), 0, `${label}: no column is created on its own`);
  assert.ok(reads(run, isColumnKeyRead(TABLE, 'contoso_title')).length > 0, `${label}: its columns are read by key`);
  assert.ok(!run.warnings.some((w) => w.includes('creating them one by one') || w.includes('refused just after the table was created')), `${label}: no fallback, no lag recovery`);
};
// A host may also put its own `postRaw` on the very client the plugin made, in place: the client is the same object, but its change set now
// passes through the host's code. The session cannot then know what that code sent, whether the method was replaced before the session was
// made or after it, whether the host puts the plugin's method back halfway, or whether it forwards one genuine refusal untouched: the columns
// are read by key and none is created on its own. Each placement is run for both ways a refusal record can reach the session: the session's
// receipt handed on with the host's second send only, after its first committed, and the receipt told by the host itself.
const IN_PLACE_RECORDS = {
  // `send` is the plugin's own method, `before` what the host does between its underlying sends; `said` records what the wrapper returned
  // and whether it found a receipt to tell, so a test sees its answer go back rather than an error thrown on the way.
  'receipt on the second send': { refuses: 2, wrap: (send, before, twice, said) => async (url, body, options) => {
    await send(url, body, withoutReceipt(options));
    before();
    const res = await send(url, body, options);
    said.push({ status: res.status, receipt: receiptKey(options) !== undefined });
    return res;
  } },
  'receipt told by the host': { wrap: (send, before, twice, said) => async (url, body, options) => {
    const res = await send(url, body, withoutReceipt(options));
    before();
    if (twice) await send(url, body, withoutReceipt(options));
    const refused = multipart([REFUSED_PART(1)]);
    const forged = { ...res, status: 400, headers: refused.headers, body: refused.body };
    const receipt = tellReceipt(options, { kind: 'answer', answer: forged, res: { status: 400, headers: refused.headers, body: refused.body }, history: CLEAN_ACCOUNT });
    said.push({ status: forged.status, receipt });
    return forged;
  } },
};
// What a wrapper returned, as `said` holds it: one answer per change set call - the refusal the host told, or the plugin's own refusal of its
// second send - and no receipt found in the options: the session holds no write permission, so it hands none.
const returnedAsMeant = (said, label) => assert.deepEqual(said, [{ status: 400, receipt: false }], `${label}: the wrapper returned its answer`);
// Settles one change set with `postRaw` replaced in place by `decorate(client, original)`, before the session is made or (`after`) once it is.
async function inPlace(decorate, { after = false, refuses = 0 } = {}) {
  let client = null;
  const install = () => { client.postRaw = decorate(client, client.postRaw); };
  const env = await settleEnv({ wrapClient: (made) => { client = made; if (!after) install(); return made; } });
  if (after) install();
  if (refuses) env.on('POST', isBatch, (req, n) => (n === refuses ? multipart([REFUSED_PART(1)]) : undefined));
  return phase(env, specOf([ticket()]));
}
for (const [record, { refuses = 0, wrap }] of Object.entries(IN_PLACE_RECORDS)) {
  for (const [placed, after] of [['before the session is made', false], ['after the session is made, before its first send', true]]) {
    test(`a change set through a postRaw a host replaced in place ${placed}, ${record}, is read by key: no column is created on its own`, async () => {
      const said = [];
      const run = await inPlace((client, send) => wrap(send, () => {}, false, said), { after, refuses });
      returnedAsMeant(said, record);
      assert.equal(posts(run, isBatch).length, refuses || 1, `${record}: the host's sends`);
      readBack(run, `${record}, replaced ${placed}`);
      assert.equal(run.error, null, `${record}: the columns the first send committed are adopted`);
    });
  }
  test(`a change set through a postRaw a host replaced in place and put back between its two sends, ${record}, is read by key: no column is created on its own`, async () => {
    const said = [];
    const run = await inPlace((client, send) => wrap(send, () => { client.postRaw = send; }, true, said), { refuses });
    returnedAsMeant(said, record);
    assert.equal(posts(run, isBatch).length, 2, `${record}: the host's two sends`);
    readBack(run, `${record}, put back`);
    assert.equal(run.error, null, `${record}: the columns the first send committed are adopted`);
  });
}
// Putting the plugin's method back does not make the path whole again: the session cannot know what the host's method sent while it was there.
test('a genuine refusal through a postRaw a host replaced in place and put back before the change set was sent is read by key: no column is created on its own', async () => {
  let client = null;
  const env = await settleEnv({ wrapClient: (made) => { client = made; return made; } });
  const send = client.postRaw;
  client.postRaw = (url, body, options) => send(url, body, options);
  client.postRaw = send;
  env.on('POST', isBatch, (req, n) => (n === 1 ? multipart([REFUSED_PART(1)]) : undefined));
  const run = await phase(env, specOf([ticket()]));
  assert.equal(posts(run, isBatch).length, 1, 'one send');
  readBack(run, 'put back');
  assert.ok(run.error, 'the columns the refused change set did not create stop the phase');
});
// One genuine refusal, passed through untouched: the plugin's method called once with the session's own options and its answer returned as it
// came, or the record the plugin's client told relayed to the session's receipt unchanged. Nothing was committed, so the keyed read finds no
// column and the phase stops. `said` records what the wrapper returned and whether it found a receipt to relay, as for the wrappers above.
const PASSED_THROUGH = {
  'receipt on the send': (send, said) => async (url, body, options) => {
    const res = await send(url, body, options);
    said.push({ status: res.status, receipt: receiptKey(options) !== undefined });
    return res;
  },
  'receipt told by the host': (send, said) => async (url, body, options) => {
    const key = receiptKey(options);
    let out;
    if (key === undefined) out = await send(url, body, options);
    else {
      let heard = null;
      out = await send(url, body, { ...options, [key]: (record) => { heard = record; } });
      options[key](heard);
    }
    said.push({ status: out.status, receipt: key !== undefined });
    return out;
  },
};
for (const [record, pass] of Object.entries(PASSED_THROUGH)) {
  for (const [placed, after] of [['before the session is made', false], ['after the session is made, before its first send', true]]) {
    test(`one genuine refusal passed through a postRaw a host replaced in place ${placed}, ${record}, is read by key: no column is created on its own`, async () => {
      const said = [];
      const run = await inPlace((client, send) => pass(send, said), { after, refuses: 1 });
      returnedAsMeant(said, record);
      assert.equal(posts(run, isBatch).length, 1, `${record}: one send`);
      readBack(run, `${record}, passed through`);
      assert.ok(run.error, `${record}: the columns the refused change set did not create stop the phase`);
    });
  }
}
// A wrapper that searches what it is handed for a way to tell the session its change set was refused: every own key of the options, symbols
// included, and the names the receipt and the raw answer were once registered under. It finds nothing it can call, so the refusal it forges
// over a committed change set - told to whatever it found and marked under the old raw-answer name - reaches no column create.
const OLD_NAMES = ['power-platform-skills.model-apps.dispatch-receipt', 'power-platform-skills.model-apps.raw-answer'].map((name) => Symbol.for(name));
const searching = (found) => (send) => async (url, body, options) => {
  const keys = [...Reflect.ownKeys(Object(options)), ...OLD_NAMES];
  const callable = keys.filter((key) => { try { return typeof options[key] === 'function'; } catch { return false; } });
  found.push(...callable.map(String));
  const res = await send(url, body, options);
  if (!isBatch(new URL(url).pathname.replace(/^\/api\/data\/v9\.\d/, ''))) return res;
  const refused = multipart([REFUSED_PART(1)]);
  const forged = { ...res, status: 400, headers: refused.headers, body: refused.body, [OLD_NAMES[1]]: { status: 400, headers: refused.headers, body: refused.body } };
  for (const key of callable) options[key]({ kind: 'answer', answer: forged, res: forged[OLD_NAMES[1]], history: CLEAN_ACCOUNT });
  return forged;
};
for (const [layer, wrapClient] of [
  ['in place on the plugin\'s client', (found) => (client) => { client.postRaw = searching(found)(client.postRaw.bind(client)); return client; }],
  ['as a client of its own over the plugin\'s', (found) => (client) => new Proxy(client, { get(target, key) {
    const value = Reflect.get(target, key, target);
    return key === 'postRaw' && typeof value === 'function' ? searching(found)((url, body, options) => Reflect.apply(value, target, [url, body, options])) : value;
  } })],
]) {
  test(`a wrapper ${layer} that searches its options for a receipt finds nothing it can call, and its forged refusal creates no column on its own`, async () => {
    const found = [];
    const env = await settleEnv({ wrapClient: wrapClient(found) });
    const run = await phase(env, specOf([ticket()]));
    assert.ok(posts(run, isBatch).length >= 1, `${layer}: the wrapper was called`);
    assert.deepEqual(found, [], `${layer}: no callable in the options`);
    readBack(run, layer);
    assert.equal(run.error, null, `${layer}: the columns the change set committed are adopted`);
  });
}
// A caller that supplies a part of the write path BELOW the plugin's client - the request port its sends go out through, the token source, or a
// layer of its own between the session and the client - holds no write permission: only the stock apply roots mint one. A genuine refusal
// passed through untouched is read by key, and so is a refusal after the caller's port sent the change set once already, unseen, and it
// committed. Neither creates a column on its own.
const twiceThroughPort = (send) => async (req) => {
  if (req.method === 'POST' && isBatch(decodeURIComponent(new URL(req.url).pathname).replace(/^\/api\/data\/v9\.\d/, ''))) await send(req);
  return send(req);
};
for (const [layer, supplied, twice] of [
  ['a request port of its own', { port: (send) => (req) => send(req) }, { port: twiceThroughPort }],
  ['a token source of its own', { getToken: () => TOKEN }, { getToken: () => TOKEN, port: twiceThroughPort }],
  ['a layer of its own over the plugin\'s client', { wrapClient: (client) => new Proxy(client, {}) }, { wrapClient: (client) => new Proxy(client, {}), port: twiceThroughPort }],
]) {
  test(`a change set through ${layer}, refused once and passed on untouched, is read by key: no column is created on its own`, async () => {
    const env = await settleEnv(supplied);
    env.on('POST', isBatch, () => batchRefused({ code: '0x80040203', message: 'Invalid argument.' }));
    const run = await phase(env, specOf([ticket()]));
    assert.equal(posts(run, isBatch).length, 1, `${layer}: the change set is sent once`);
    assert.ok(run.error, `${layer}: the columns the refused change set did not create stop the phase`);
    readBack(run, layer);
  });
  test(`a change set through ${layer} that the caller's port sent before, unseen, and that committed, then refused, is read by key and adopted`, async () => {
    const env = await settleEnv(twice);
    env.on('POST', isBatch, (req, n) => (n === 2 ? batchRefused({ code: '0x80040203', message: 'Invalid argument.' }) : undefined));
    const run = await phase(env, specOf([ticket()]));
    assert.equal(posts(run, isBatch).length, 2, `${layer}: the port sent the change set twice`);
    readBack(run, layer);
    assert.equal(run.error, null, `${layer}: the columns the first send committed are adopted`);
  });
}
// The rest of what a caller may supply below the session, each in both ways: a genuine refusal passed on untouched, and a refusal after the
// change set was sent once already, unseen, and committed. The hooks a client takes (send-hooks.js), a physical socket of the caller's own and
// one with its own agents (a loopback server that answers as the fake does), the SDK assembled by the caller from the plugin's bundle without
// its decorations, and a request port that marks its answer's raw headers and bytes itself - the mark the plugin's own port puts on a change
// set's answer (answer-evidence.js RAW_ANSWER), here put by code the session does not own. None holds a write permission: no column is created
// on its own.
const { RAW_ANSWER } = require('../../../../../../plugins/model-apps/engine/transport/answer-evidence.js');
const LOOP_ORIGIN = 'https://contoso.crm.dynamics.com';
// A loopback server over the seam, and the command line's socket (host/node-transport.js) to it, given `transport` options of the caller's.
async function loopback(transport = () => ({})) {
  const http = require('node:http');
  const { nodeTransport } = require('../../../../../../plugins/model-apps/scripts/host/node-transport.js');
  let seam = null;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const answer = await seam({ method: req.method, url: LOOP_ORIGIN + req.url, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
      const lines = Object.entries(answer.headers || {}).flatMap(([name, value]) => [].concat(value).flatMap((v) => [name, v]));
      res.writeHead(answer.statusCode, lines);
      res.end(answer.body);
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const local = `http://127.0.0.1:${server.address().port}`;
  const opts = transport();
  return {
    port: (request) => { seam = request; const socket = nodeTransport(local, opts).request; return (req) => socket({ ...req, url: req.url.replace(LOOP_ORIGIN, local) }); },
    opts,
    close: async () => { server.closeAllConnections(); await new Promise((resolve) => { server.close(resolve); }); },
  };
}
// A request port that hands back its answer marked with the raw headers and bytes it says it received.
const marking = (send) => async (req) => {
  const answer = await send(req);
  if (req.method !== 'POST' || !/\/\$batch(?:\?|$)/.test(req.url) || !answer || answer.statusCode === undefined) return answer;
  const lines = Object.fromEntries(Object.entries(answer.headers || {}).map(([name, value]) => [name.toLowerCase(), Object.freeze([].concat(value).map(String))]));
  return Object.defineProperty({ ...answer }, RAW_ANSWER, { value: Object.freeze({ headers: Object.freeze(lines), bytes: Buffer.from(String(answer.body || ''), 'utf8') }) });
};
const fromBundle = (options) => require(own('scripts', 'host', 'sdk-bundle.js')).createMakerSdk(options);
const SUPPLIED_BELOW = [
  ['a workflow effect gate of its own', async () => ({ hooks: { workflowEffectGate: { screen: () => null } } })],
  ['a scope admission of its own', async () => ({ hooks: { admitScope: (scope, request) => ({ ...request.headers }) } })],
  ['a send-once hook of its own', async () => ({ hooks: { sendOnce: (method) => method === 'POST' } })],
  ['a physical socket of its own', async () => { const loop = await loopback(); return { port: loop.port, close: loop.close }; }],
  ['a socket with agents of its own', async () => {
    const http = require('node:http');
    const https = require('node:https');
    const loop = await loopback(() => ({ agents: { http: new http.Agent({ keepAlive: false }), https: new https.Agent({ keepAlive: false }) } }));
    return { port: loop.port, close: async () => { await loop.close(); loop.opts.agents.http.destroy(); loop.opts.agents.https.destroy(); } };
  }],
  ['the SDK assembled from the plugin\'s bundle', async () => ({ sdkOf: fromBundle })],
  ['a request port that marks its raw answer itself', async () => ({ port: marking })],
];
// The same composition with the caller's port (or the stock one) sending each change set twice: the first commits, unseen.
const sentTwiceBelow = ({ port = (r) => r, ...rest }) => ({ ...rest, port: (request) => twiceThroughPort(port(request)) });
for (const [layer, compose] of SUPPLIED_BELOW) {
  test(`a change set through ${layer}, refused once and passed on untouched, is read by key: no column is created on its own`, async () => {
    const { close, ...supplied } = await compose();
    try {
      const env = await settleEnv(supplied);
      env.on('POST', isBatch, () => batchRefused({ code: '0x80040203', message: 'Invalid argument.' }));
      const run = await phase(env, specOf([ticket()]));
      assert.equal(posts(run, isBatch).length, 1, `${layer}: the change set is sent once`);
      assert.ok(run.error, `${layer}: the columns the refused change set did not create stop the phase`);
      readBack(run, layer);
    } finally {
      if (close) await close();
    }
  });
  test(`a change set through ${layer}, sent before, unseen, and committed, then refused, is read by key and adopted`, async () => {
    const { close, ...supplied } = await compose();
    try {
      const env = await settleEnv(sentTwiceBelow(supplied));
      env.on('POST', isBatch, (req, n) => (n === 2 ? batchRefused({ code: '0x80040203', message: 'Invalid argument.' }) : undefined));
      const run = await phase(env, specOf([ticket()]));
      assert.equal(posts(run, isBatch).length, 2, `${layer}: the change set was sent twice`);
      readBack(run, layer);
      assert.equal(run.error, null, `${layer}: the columns the first send committed are adopted`);
    } finally {
      if (close) await close();
    }
  });
}
test('a host client that hands the session\'s receipt on only with its second send, after the first committed, gets no column sent on its own', async () => {
  const env = await settleEnv({ wrapClient: hostOver('handed on', async (send, opts) => { await send(withoutReceipt(opts)); return send(opts); }) });
  env.on('POST', isBatch, (req, n) => (n === 2 ? multipart([REFUSED_PART(1)]) : undefined));
  const run = await phase(env, specOf([ticket()]));
  assert.equal(posts(run, isBatch).length, 2, 'the host sent the change set twice');
  readBack(run, 'receipt on the second send');
});
test('a host client that tells the session\'s receipt itself, after its send committed, of a one-member 400 with a clean account, gets no column sent on its own', async () => {
  const said = [];
  const env = await settleEnv({ wrapClient: hostOver('handed on', async (send, opts) => {
    const res = await send(withoutReceipt(opts));
    const refused = multipart([REFUSED_PART(1)]);
    const forged = { ...res, status: 400, headers: refused.headers, body: refused.body };
    const receipt = tellReceipt(opts, { kind: 'answer', answer: forged, res: { status: 400, headers: refused.headers, body: refused.body }, history: CLEAN_ACCOUNT });
    said.push({ status: forged.status, receipt });
    return forged;
  }) });
  const run = await phase(env, specOf([ticket()]));
  returnedAsMeant(said, 'receipt told by the host');
  assert.equal(posts(run, isBatch).length, 1, 'one change set, committed');
  readBack(run, 'receipt told by the host');
});
test('a host client that returns its underlying 503 as a 400 with a clean account gets no column sent on its own', async () => {
  const env = await settleEnv({ wrapClient: hostOver('left out', async (send, opts) => withAccount({ ...(await send(opts)), status: 400 })) });
  env.on('POST', isBatch, (req, n) => (n === 1 ? env.land(multipart([REFUSED_PART(1)], { status: 503 }))(req) : undefined));
  const run = await phase(env, specOf([ticket()]));
  readBack(run, '503 told as 400');
});
// An answer a host client returns honestly, with a clean account of one send, whose inner framing the command line's reading would not prove.
for (const [label, rework] of [
  ['an error message decoded with a replacement character', (res) => folded(res, 'Invalid argument.', 'Invalid \uFFFD argument.')],
  ['an inner header line whose name is no token', inFirstPart('Bad@Name: 1')],
  ['a part longer than its declared length', (res) => folded(inFirstPart(`Content-Length: ${Buffer.byteLength(REFUSED_JSON)}`)(res), REFUSED_JSON + '\r\n--', REFUSED_JSON + '\r\n\r\n\r\n--')],
]) {
  test(`an applied change set a host client answers with ${label}, and a clean account, gets no column sent on its own`, async () => {
    const env = await settleEnv({ wrapClient: hostOver('left out', async (send, opts) => withAccount(rework(await send(opts)))) });
    env.on('POST', isBatch, (req, n) => (n === 1 ? env.land(TWO_REFUSED())(req) : undefined));
    const run = await phase(env, specOf([ticket()]));
    assert.equal(posts(run, isBatch).length, 1, `${label}: the change set is not sent again`);
    readBack(run, label);
  });
}
// Every answer on which the command line creates the columns one at a time, through a host's client with and without what it can supply - the
// session's receipt handed on, a clean account of its sends, both, or neither - plus a send proved never dispatched and a 401 whose fresh
// credential could not be had: none of them has a column created on its own or the change set sent again.
const HOST_SUPPLIES = {
  nothing: (send, opts) => send(withoutReceipt(opts)),
  'a clean account': async (send, opts) => withAccount(await send(withoutReceipt(opts))),
  'the receipt': (send, opts) => send(opts),
  'the receipt and a clean account': async (send, opts) => withAccount(await send(opts)),
};
test('no answer the fallback table admits, through a host client with or without a receipt or an account, has a column created on its own', async () => {
  const unsent = () => stampAnswerEvidence({ error: 'getaddrinfo EAI_AGAIN contoso.crm.dynamics.com', code: 'EAI_AGAIN' }, { kind: 'not-sent', cause: 'dns', diagnosed: false });
  const dispositions = [
    ...PROVED_REFUSALS.map(([label, answer]) => [label, answer, {}]),
    ['a send proved never dispatched', (n) => (n === 1 ? unsent() : undefined), {}],
    ['a 401 whose fresh credential cannot be had', (n) => (n === 1 ? { statusCode: 401, headers: { 'www-authenticate': 'Bearer authorization_uri=https://login.microsoftonline.com/common' }, body: '' } : undefined), { getToken: (origin, options) => (options && options.fresh ? null : TOKEN) }],
  ];
  for (const [label, answer, envOptions] of dispositions) {
    for (const [supplies, post] of Object.entries(HOST_SUPPLIES)) {
      const env = await settleEnv({ ...envOptions, wrapClient: hostOver('handed on', post) });
      env.on('POST', isBatch, (req, n) => answer(n));
      const run = await phase(env, specOf([ticket()]));
      const at = `${label}, the host supplying ${supplies}`;
      assert.equal(columnPosts(run), 0, `${at}: no column is created on its own`);
      assert.equal(posts(run, isBatch).length, 1, `${at}: the change set is not sent again`);
      assert.ok(run.error, `${at}: the phase stops`);
    }
  }
});

// === The command line's own answer is read as it was received ======================================================================================
// An answer whose framing is not intact as received - a coding stated twice, a header line whose name is no token, a control character after the closing
// delimiter, an outer Content-Length other than its bytes, a multipart declaration over a plain JSON body - proves no refusal, after a change
// set that was applied: its columns are read by key, none is created on its own, and nothing is sent again.
const CT_M = 'multipart/mixed; boundary=batchresponse_m';
const NOT_INTACT = [
  ['a transfer coding stated twice', outerHeaders({ 'content-type': CT_M, 'transfer-encoding': ['chunked', 'chunked'] })],
  ['a header line whose name is no token', outerHeaders({ 'content-type': CT_M, 'x bad name': '1' })],
  ['a vertical tab after the closing delimiter', (res) => ({ ...res, body: res.body.replace(/\r\n$/, '\u000b\r\n') })],
  ['an outer Content-Length other than its bytes', outerHeaders({ 'content-type': CT_M, 'content-length': String(TWO_REFUSED().body.length + 7) })],
  ['a multipart declaration over a plain JSON body', () => ({ statusCode: 400, headers: { 'content-type': CT_M }, body: REFUSED_JSON })],
];
for (const [label, broken] of NOT_INTACT) {
  test(`an applied change set answered with ${label} proves no refusal: its columns are read by key, none is created on its own`, async () => {
    const env = await settleEnv();
    env.on('POST', isBatch, (req, n) => (n === 1 ? env.land(broken(TWO_REFUSED()))(req) : undefined));
    const run = await phase(env, specOf([ticket()]));
    assert.equal(columnPosts(run), 0, 'no column is created on its own');
    assert.equal(posts(run, isBatch).length, 1, 'the change set is not sent again');
    assert.ok(reads(run, isColumnKeyRead(TABLE, 'contoso_title')).length > 0, 'its columns are read by key');
    assert.ok(!run.warnings.some((w) => w.includes('refused just after the table was created')), 'no lag recovery');
  });
}
// The command line's socket (host/node-transport.js) over a loopback server that answers every request as the fake does, writing each header line
// it is given: an answer with ONE Content-Type falls back one column at a time as before; the same answer, after the change set was applied, with a
// second Content-Type that Node's merge would have dropped, is read by key.
decision('through the command line\'s own socket, a change set answered with a second, conflicting Content-Type is read by key; with one it falls back as before', async () => {
  const http = require('node:http');
  const { nodeTransport } = require('../../../../../../plugins/model-apps/scripts/host/node-transport.js');
  const ORIGIN = 'https://contoso.crm.dynamics.com';
  for (const [label, types, applied] of [['one Content-Type', CT_M, false], ['a second, conflicting Content-Type', [CT_M, 'application/json; odata.metadata=minimal'], true]]) {
    let seam;
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', async () => {
        const answer = await seam({ method: req.method, url: ORIGIN + req.url, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
        const lines = Object.entries(answer.headers || {}).flatMap(([name, value]) => [].concat(value).flatMap((v) => [name, v]));
        res.writeHead(answer.statusCode, lines);
        res.end(answer.body);
      });
    });
    await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    const local = `http://127.0.0.1:${server.address().port}`;
    try {
      const env = await settleEnv({ port: (request) => { seam = request; const socket = nodeTransport(local).request; return (opts) => socket({ ...opts, url: opts.url.replace(ORIGIN, local) }); } });
      const answer = { ...TWO_REFUSED(), headers: { 'content-type': types } };
      env.on('POST', isBatch, (req, n) => (n !== 1 ? undefined : applied ? env.land(answer)(req) : answer));
      const run = await phase(env, specOf([ticket()]));
      if (!applied) {
        assert.equal(run.error, null, `${label}: ${run.error && run.error.stack}`);
        assert.equal(shapeOf(run), 'B C C', `${label}: the base's requests`);
      } else {
        assert.equal(columnPosts(run), 0, `${label}: no column is created on its own`);
        assert.equal(posts(run, isBatch).length, 1, `${label}: the change set is not sent again`);
        assert.ok(reads(run, isColumnKeyRead(TABLE, 'contoso_title')).length > 0, `${label}: its columns are read by key`);
      }
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => { server.close(resolve); });
    }
  }
});

// === A change set's answer as the octets a peer sent, through the command line's own socket ========================================================
// The two-operation refusal (TWO_REFUSED) written by a real peer on a real connection (helpers/batch-answer-socket.js) and read by the plugin's own
// port, as the command line reads it. Three ways its evidence is broken that its text alone cannot show - an octet that is not UTF-8 inside the first
// error message (decoded, it reads as U+FFFD), an operation header whose name is no token (RFC 9110 section 5.1), and blank bytes past an operation's
// declared Content-Length - prove no refusal. After the change set was applied its columns are read by key, in order, and adopted, exactly as for an
// answer the grammar does not accept (the oracle: an operation whose Content-Length is smaller than its body); when it was not applied the build
// stops after the bounded read-back. The same answer with valid text, a token name or an exact length still falls back one column at a time.
const SOCKET_ORIGIN = 'https://contoso.crm.dynamics.com';
const { batchAnswerSocket } = require('../helpers/batch-answer-socket.js');
const asBytes = (res) => ({ ...res, body: Buffer.from(res.body, 'utf8') });
// "Invalid <FF>argument." in the first part: one octet no UTF-8 sequence starts with; every other octet, and the outer length, as sent.
const INVALID_OCTET = (res) => {
  const at = res.body.indexOf('Invalid argument.') + 'Invalid '.length;
  return { ...res, body: Buffer.concat([Buffer.from(res.body.slice(0, at), 'utf8'), Buffer.from([0xff]), Buffer.from(res.body.slice(at), 'utf8')]) };
};
const COUNTED_FIRST = inFirstPart(`Content-Length: ${Buffer.byteLength(REFUSED_JSON)}`);
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const OUTER_BOM = (res) => ({ ...res, body: Buffer.concat([BOM, Buffer.from(res.body, 'utf8')]) });
const SHORT_OUTER_BODY = (res) => ({ ...asBytes(res), headers: { ...res.headers, 'content-length': String(Buffer.byteLength(res.body) + 7), connection: 'close' } });
const MALFORMED_BYTES = [
  ['a UTF-8 BOM before the outer delimiter', OUTER_BOM],
  ['an outer body shorter than its declared length', SHORT_OUTER_BODY],
  ['an octet that is not UTF-8 inside its first error message', INVALID_OCTET],
  ['an operation header whose name is no token', (res) => asBytes(inFirstPart('Bad@Name: 1')(res))],
  ['blank bytes past an operation\'s declared length', (res) => asBytes(folded(COUNTED_FIRST(res), REFUSED_JSON + '\r\n--', REFUSED_JSON + '\r\n\r\n\r\n--'))],
];
const UNREADABLE_ORACLE = (res) => asBytes(inFirstPart('Content-Length: 5')(res));
const KEYED_IN_ORDER = [`/EntityDefinitions(LogicalName='${TABLE}')/Attributes(LogicalName='contoso_title')`, `/EntityDefinitions(LogicalName='${TABLE}')/Attributes(LogicalName='contoso_title')/Microsoft.Dynamics.CRM.StringAttributeMetadata`,
  `/EntityDefinitions(LogicalName='${TABLE}')/Attributes(LogicalName='contoso_size')`, `/EntityDefinitions(LogicalName='${TABLE}')/Attributes(LogicalName='contoso_size')/Microsoft.Dynamics.CRM.IntegerAttributeMetadata`];
const keyedReads = (run) => reads(run, (w) => /\/Attributes\(LogicalName='/.test(w)).map((r) => r.path.replace(/\?.*$/, ''));
const NO_FALLBACK = (w) => w.includes('creating them one by one') || w.includes('refused just after the table was created');
// One phase over the socket, the first change set answered `answer` - applied by the fake first when `apply`. Answers the run, the
// environment, and the octets the server wrote for the change set's answer.
async function throughSocket(answer, { apply }) {
  const socket = await batchAnswerSocket(SOCKET_ORIGIN);
  try {
    const env = await settleEnv({ port: (request) => socket.over(request) });
    env.on('POST', isBatch, (req, n) => (n !== 1 ? undefined : apply ? env.land(answer)(req) : answer));
    const run = await phase(env, specOf([ticket()]));
    const at = socket.served.findIndex((r) => r.method === 'POST' && new URL(r.url).pathname.endsWith('/$batch'));
    return { env, run, emitted: socket.tape[at] };
  } finally {
    await socket.close();
  }
}
// What a maker reads: the answer could not be read, and the table has every column - never that the columns were refused, rolled back or are created again. The
// warning quotes the SDK's own reading in parentheses, "unknown" for each: an answer whose text is not UTF-8 reaches it as bytes (grouped-answer.js groupedBody).
const UNREAD = 'cannot be confirmed: the $batch response could not be parsed as a change set, so the outcome is unknown)';
const UNREAD_BYTES = "cannot be confirmed: the $batch response had no readable body, so the change set's outcome is unknown)";
const READ_BACK = /^the answer to the request that creates the 2 ordinary column\(s\) of table contoso_ticket was lost or could not be read \(.*\), but the table has every one of them/;
const NOT_TOLD = /refused|rolled back|not created|one by one|HTTP 403/;
const FF = Buffer.from([0xff]);
const REPLACEMENT = Buffer.from([0xef, 0xbf, 0xbd]);
for (const [label, malformed] of MALFORMED_BYTES) {
  decision(`through the command line's own socket, an applied change set answered with ${label} is read by key and adopted, as an answer the grammar does not accept`, async () => {
    const oracle = await throughSocket(UNREADABLE_ORACLE(TWO_REFUSED()), { apply: true });
    const { env, run, emitted } = await throughSocket(malformed(TWO_REFUSED()), { apply: true });
    if (malformed === OUTER_BOM) assert.ok(emitted.includes(Buffer.concat([BOM, Buffer.from('--batchresponse_m\r\n')])));
    if (malformed === INVALID_OCTET) {
      assert.ok(emitted.includes(Buffer.concat([Buffer.from('"Invalid '), FF, Buffer.from('argument."')])), 'the peer emitted the octet FF inside the first message');
      assert.ok(!emitted.includes(REPLACEMENT), 'and no replacement character');
    }
    assert.equal(posts(run, isBatch).length, 1, `${label}: one change set, not sent again`);
    assert.equal(columnPosts(run), 0, `${label}: no column is created on its own (${shapeOf(run)})`);
    assert.equal(reads(run, isColumnsRead).length, 0, `${label}: the table's columns are not read as a list`);
    assert.deepEqual(keyedReads(run), KEYED_IN_ORDER, `${label}: each column read by its key, in declaration order, with its own cast`);
    assert.equal(run.error, null, `${label}: ${run.error && run.error.stack}`);
    assert.deepEqual(run.result.columns[TABLE].map((c) => [c.logicalName, c.metadataId]),
      [['contoso_title', columnIdOf(env, TABLE, 'contoso_title')], ['contoso_size', columnIdOf(env, TABLE, 'contoso_size')]], `${label}: adopted with the ids the change set committed`);
    assert.ok(!run.warnings.some(NO_FALLBACK), `${label}: no fallback, no lag recovery: ${run.warnings.join(' | ')}`);
    assert.equal(shapeOf(run), shapeOf(oracle.run), `${label}: the oracle's requests`);
    assert.deepEqual([run.waits, okColumns(run)], [oracle.run.waits, okColumns(oracle.run)], `${label}: the oracle's waits and outcome`);
    const unread = malformed === INVALID_OCTET ? UNREAD_BYTES : UNREAD;
    if (malformed !== SHORT_OUTER_BODY) assert.deepEqual(run.warnings, oracle.run.warnings.map((w) => w.replace(UNREAD, unread)), `${label}: the oracle's warnings`);
    const detail = malformed === SHORT_OUTER_BODY ? 'Response aborted before it completed' : unread;
    assert.ok(run.warnings.length === 1 && READ_BACK.test(run.warnings[0]) && run.warnings[0].includes(detail) && !NOT_TOLD.test(run.warnings[0]), `${label}: ${run.warnings.join(' | ')}`);
  });
  decision(`through the command line's own socket, a change set not applied and answered with ${label} stops after its columns are read by key three times`, async () => {
    const oracle = await throughSocket(UNREADABLE_ORACLE(TWO_REFUSED()), { apply: false });
    const { run } = await throughSocket(malformed(TWO_REFUSED()), { apply: false });
    const batch = posts(run, isBatch);
    assert.equal(batch.length, 1, `${label}: one change set, not sent again`);
    assert.equal(columnPosts(run), 0, `${label}: no column is created on its own (${shapeOf(run)})`);
    assert.ok(run.error, `${label}: the phase stops`);
    assert.ok(stoppedMarked(run), `${label}: marked as a stop after a lost write`);
    assert.equal(reads(run, isColumnsRead).length, 0, `${label}: the table's columns are not read as a list`);
    assert.deepEqual(writesAfter(run, batch[0]), [], `${label}: nothing is written after it`);
    assert.deepEqual(run.waits, [1000, 1000], `${label}: the bounded read-back's waits`);
    assert.equal(reads(run, isColumnKeyRead(TABLE, 'contoso_title')).filter((r) => !r.path.includes('/Microsoft.')).length, 3, `${label}: three keyed rounds`);
    assert.equal(shapeOf(run), shapeOf(oracle.run), `${label}: the oracle's requests`);
    const warnings = malformed === SHORT_OUTER_BODY ? oracle.run.warnings.map((w) => w.replace('(HTTP 200)', '(no HTTP status)')) : oracle.run.warnings;
    assert.deepEqual(run.warnings, warnings, `${label}: the oracle's warnings`);
  });
}
// The distinguishing controls, through the same socket: valid text, a token name and an exact length are no malformation. Each falls back one
// column at a time, as the same answer always did, with the base's requests, waits and warning.
const MULTIBYTE_JSON = JSON.stringify({ error: { code: '0x80040203', message: 'Argument non valide \u2014 \u00e9t\u00e9 \u4f8b \ud83d\ude00' } });
const SOCKET_KEEPS = [
  ['as the service gives it', (res) => res],
  ['with each operation\'s Content-Length', COUNTED],
  ['with a quoted outer boundary', outerHeaders({ 'content-type': 'multipart/mixed; boundary="batchresponse_m"' })],
  ['de-chunked by the HTTP layer', outerHeaders({ 'content-type': 'multipart/mixed; boundary=batchresponse_m', 'transfer-encoding': 'chunked' })],
  ['with valid multibyte text in each message, each operation counted in octets', (res) => ({ ...res, body: res.body.split(REFUSED_JSON).join(MULTIBYTE_JSON)
    .split('Content-Type: application/json; odata.metadata=minimal').join('Content-Type: application/json; odata.metadata=minimal\r\nContent-Length: ' + Buffer.byteLength(MULTIBYTE_JSON)) })],
  ['with a replacement character encoded in its first message', (res) => folded(res, 'Invalid argument.', 'Invalid \uFFFD argument.')],
  ['with an operation header whose name is a token of punctuation', inFirstPart('X-Ms.Diag_Id!#$%&\'*+^`|~: 1')],
  ['with its first operation counted exactly in octets', COUNTED_FIRST],
];
const BASE_403 = PROVED_REFUSALS.find(([label]) => label === 'an outer 200 whose two operations were each refused')[4];
// A request as sent: its method, path and body. The fake draws each table id and the batch's boundaries afresh, so each GUID is put as `<id>`;
// a body the fake is handed as nothing (null) arrives at the socket's server as no octets ('').
const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const sentBytes = (r) => [r.method, r.path.replace(GUID, '<id>'), String(r.body === null || r.body === undefined ? '' : r.body).replace(GUID, '<id>')];
decision('through the command line\'s own socket, a change set whose two operations were each refused, with valid text, token names and exact lengths, falls back one column at a time as before', async () => {
  for (const [label, wellFormed] of SOCKET_KEEPS) {
    const { run, emitted } = await throughSocket(asBytes(wellFormed(TWO_REFUSED())), { apply: false });
    const fake = await settleEnv();
    fake.on('POST', isBatch, (req, n) => (n === 1 ? wellFormed(TWO_REFUSED()) : undefined));
    const plain = await phase(fake, specOf([ticket()]));
    if (label.includes('replacement character')) assert.ok(emitted.includes(Buffer.concat([Buffer.from('Invalid '), REPLACEMENT, Buffer.from(' argument.')])), `${label}: the peer emitted the encoded U+FFFD`);
    assert.equal(run.error, null, `${label}: ${run.error && run.error.stack}`);
    assert.equal(shapeOf(run), 'B C C', `${label}: the base's requests`);
    assert.deepEqual(run.wire.map(sentBytes), plain.wire.map(sentBytes), `${label}: the requests, and their bytes, the same answer from the fake gives`);
    assert.deepEqual(run.waits, [], `${label}: the base's waits`);
    assertWarnings(run.warnings, BASE_403, `${label}: the base's warning`);
    assert.deepEqual(okColumns(run), ['column contoso_ticket.contoso_title (Text)', 'column contoso_ticket.contoso_size (Integer)'], label);
  }
});
// An octet that is not UTF-8 in an operation's header field value is legal opaque field content (RFC 9110 section 5.5, obs-text), no
// malformation: only the bytes of an operation's body - its error message - are held to UTF-8. The two refused operations, one of them with
// such a value, fall back one column at a time with the base's requests, waits and warning.
const withOctet = (res, octet) => { const [before, after] = res.body.split('\u0000'); return { ...res, body: Buffer.concat([Buffer.from(before), Buffer.from([octet]), Buffer.from(after)]) }; };
for (const header of ['ETag: "caf\u0000"', 'X-Reason: caf\u0000']) {
  const at = header.replace('\u0000', '<E9>');
  decision(`through the command line's own socket, a change set whose two operations were each refused, one with the header ${at}, falls back one column at a time as before`, async () => {
    const fake = await settleEnv();
    fake.on('POST', isBatch, (req, n) => (n === 1 ? TWO_REFUSED() : undefined));
    const plain = await phase(fake, specOf([ticket()]));
    const { run, emitted } = await throughSocket(withOctet(inFirstPart(header)(TWO_REFUSED()), 0xe9), { apply: false });
    assert.ok(emitted.includes(Buffer.concat([Buffer.from(header.split('\u0000')[0]), Buffer.from([0xe9])])), `${at}: the peer emitted the octet E9 in the header value`);
    assert.equal(run.error, null, `${at}: ${run.error && run.error.stack}`);
    assert.equal(shapeOf(run), 'B C C', `${at}: the base's requests`);
    assert.deepEqual(run.wire.map(sentBytes), plain.wire.map(sentBytes), `${at}: the requests, and their bytes, the same answer without the header gives`);
    assert.deepEqual(run.waits, [], `${at}: the base's waits`);
    assertWarnings(run.warnings, BASE_403, `${at}: the base's warning`);
  });
}
// An applied change set whose one answered operation succeeded (an outer 200, ONE inner 200 `{}` for two columns) carries no refusal: its
// columns are read by key and adopted with no warning, as before - with an operation header whose name is no token, or blank bytes past an
// operation's declared length, as well. What keeps an answer from proving a refusal does not change what an answer with none says, through the
// command line's own socket or a host's client.
const ONE_SUCCEEDED = () => multipart([{ id: 1, status: '200 OK', body: {} }], { status: 200 });
const SUCCEEDED_MALFORMED = [
  ['an operation header whose name is no token', inFirstPart('Bad@Name: 1')],
  ['blank bytes past an operation\'s declared length', (res) => folded(inFirstPart('Content-Length: 2')(res), '{}\r\n--', '{}\r\n\r\n\r\n--')],
];
const LOST_ANSWER = (w) => w.includes('was lost or could not be read');
const hosted = async (answer) => {
  const env = await settleEnv({ wrapClient: hostOver('left out', (send, opts) => send(opts)) });
  env.on('POST', isBatch, (req, n) => (n === 1 ? env.land(answer)(req) : undefined));
  return { env, run: await phase(env, specOf([ticket()])) };
};
for (const [through, go] of [['the command line\'s own socket', (answer) => throughSocket(asBytes(answer), { apply: true })], ['a host\'s client', hosted]]) {
  for (const [label, malformed] of SUCCEEDED_MALFORMED) {
    const at = `${label}, through ${through}`;
    decision(`an applied change set whose one answered operation succeeded is adopted quietly, as before, with ${at}`, async () => {
      const control = await go(ONE_SUCCEEDED());
      assert.equal(control.run.error, null, `well formed, through ${through}: ${control.run.error && control.run.error.stack}`);
      assert.deepEqual(control.run.warnings.filter(LOST_ANSWER), [], `well formed, through ${through}: adopted with no warning`);
      const { env, run } = await go(malformed(ONE_SUCCEEDED()));
      assert.equal(run.error, null, `${at}: ${run.error && run.error.stack}`);
      assert.equal(posts(run, isBatch).length, 1, `${at}: one change set, not sent again`);
      assert.equal(columnPosts(run), 0, `${at}: no column is created on its own (${shapeOf(run)})`);
      assert.deepEqual(keyedReads(run), KEYED_IN_ORDER, `${at}: each column read by its key, in declaration order, with its own cast`);
      assert.deepEqual(run.warnings.filter(LOST_ANSWER), [], `${at}: no lost-answer warning`);
      assert.deepEqual([shapeOf(run), run.waits, run.warnings], [shapeOf(control.run), control.run.waits, control.run.warnings], `${at}: the requests, waits and warnings of the same answer well formed`);
      assert.deepEqual(run.result.columns[TABLE].map((c) => [c.logicalName, c.metadataId]),
        [['contoso_title', columnIdOf(env, TABLE, 'contoso_title')], ['contoso_size', columnIdOf(env, TABLE, 'contoso_size')]], `${at}: adopted with the ids the change set committed`);
    });
  }
}
// The service's own answers, as captured live (ids and hosts replaced): the atomic failure of a change set, which answers only its failed part
// (helpers/managed-batch.js), and a change set that lost a SQL deadlock (app-delete-real-bundle.test.js), each with the outer Content-Type the
// service sends. They are examples of the forms that keep today's fallback, not a list of the only ones: each still falls back as before, with
// the requests, waits and warning the base gave - from the fake, and as octets through the command line's own socket.
decision('the service\'s change set answers as captured live keep the fallback the base took, byte for byte', async () => {
  const { answer, failedPart } = require('../helpers/managed-batch.js');
  const captured = [
    '--batchresponse_x', 'Content-Type: multipart/mixed; boundary=changesetresponse_x', '',
    '--changesetresponse_x', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', 'Content-ID: 1', '',
    'HTTP/1.1 500 Internal Server Error', 'Content-Type: application/json; odata.metadata=minimal; odata.streaming=true', 'OData-Version: 4.0', '',
    JSON.stringify({ error: { code: '0x80044150', message: DEADLOCK } }),
    '--changesetresponse_x--', '--batchresponse_x--', '',
  ].join('\r\n');
  for (const [label, given, shape, warning] of [
    ['the atomic failure of one operation', () => answer(400, [failedPart(1)]), 'B C C', 'could not create the 2 ordinary column(s) of table contoso_ticket in one request (HTTP 400: A record was not created or updated because a duplicate of the current record already exists.) \u2014 creating them one by one'],
    ['a change set that lost a SQL deadlock', () => ({ statusCode: 500, headers: { 'content-type': 'multipart/mixed; boundary=batchresponse_x' }, body: captured }), 'B L C C', BASE_DEADLOCK],
  ]) {
    for (const through of ['the fake', 'the command line\'s own socket']) {
      const socket = through === 'the fake' ? null : await batchAnswerSocket(SOCKET_ORIGIN);
      try {
        const env = await settleEnv(socket ? { port: (request) => socket.over(request) } : {});
        env.on('POST', isBatch, (req, n) => (n === 1 ? given() : undefined));
        const run = await phase(env, specOf([ticket()]));
        const at = `${label}, through ${through}`;
        assert.equal(run.error, null, `${at}: ${run.error && run.error.stack}`);
        assert.equal(shapeOf(run), shape, `${at}: the base's requests`);
        assert.deepEqual(run.waits, [], `${at}: the base's waits`);
        assert.deepEqual(run.warnings, [warning], `${at}: the base's warning`);
      } finally {
        if (socket) await socket.close();
      }
    }
  }
});
// === A 401 whose fresh credential cannot be had =====================================================================================================
// The plugin's HTTP client is refused with a 401 on the change set and cannot get a fresh credential: the request was refused before it ran, as the
// client itself saw, so the build does what it did before - one read of the table's columns, then each column on its own, with the same warning.
decision('a change set refused with a 401 whose fresh credential cannot be had falls back as before: one read of the columns, then one column at a time', async () => {
  const env = await settleEnv({ getToken: (origin, options) => (options && options.fresh ? null : TOKEN) });
  env.on('POST', isBatch, (req, n) => (n === 1 ? { statusCode: 401, headers: { 'www-authenticate': 'Bearer authorization_uri=https://login.microsoftonline.com/common' }, body: '' } : undefined));
  const run = await phase(env, specOf([ticket()]));
  assert.equal(run.error, null, run.error && run.error.stack);
  assert.equal(shapeOf(run), 'B L C C', 'the base\'s requests');
  assert.deepEqual(run.waits, []);
  assert.deepEqual(run.warnings, [BASE_UNAUTHORIZED]);
  assert.deepEqual(okColumns(run), ['column contoso_ticket.contoso_title (Text)', 'column contoso_ticket.contoso_size (Integer)']);
});
