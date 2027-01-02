'use strict'; // @test area=build layer=root kind=behaviour
// The ids a create is answered with are checked before anything uses them. A create that ran and names no usable id for what it made is not a
// failed send, so the build neither sends it again nor goes on with what it was told: it stops before a child row is bound, before a dependent
// write, and before it says that anything was created. Every case runs the phase over the REAL vendored SDK, and gives the bad answer where the
// service gives it, so what is checked is the answer as it came and not what the SDK made of it.
const test = require('node:test');
const assert = require('node:assert/strict');
// One seeded source of ids for this file, in place before the fake environment and the plugin take theirs: two runs of one build then get the same
// ids, so their requests are compared as they were sent (the last section). `reseed()` starts it again.
const nodeCrypto = require('node:crypto');
let drawn = 0;
const reseed = () => { drawn = 0; };
nodeCrypto.randomUUID = () => `5eed0000-0000-4000-8000-${String(drawn += 1).padStart(12, '0')}`;

const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { makeRunner, provisionDataModel, provisionSampleData, provisionSolution } = require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js');
const { sampleInsertStep, acknowledgedCreate } = require('../../../../../../plugins/model-apps/engine/transport/insert-outcome.js');
const { foldedKeyAnswers, keyFoldOf } = require('../../../../../../plugins/model-apps/engine/features/tables/sample-key-answers.js');
const { runStopped } = require('../../../../../../plugins/model-apps/engine/transport/write-outcome.js');

const ORIGIN = 'https://contoso.crm.dynamics.com';
const NIL = '00000000-0000-0000-0000-000000000000';
const ID = (n) => `abcdef00-0000-4000-8000-${String(n).padStart(12, '0')}`;
const REQUEST_PORT = Symbol.for('power-platform-skills.model-apps.dataverse-request-port');

// ---- Sample rows ------------------------------------------------------------------------------------------------------------------------------------------
// Tickets, which may name a parent ticket (so they are inserted in waves), and notes, each bound to a ticket.
const table = (schemaName, displayName) => ({ schemaName, displayName, pluralName: `${displayName}s`, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] });
const under = (referenced, referencing, lookup) => ({ type: 'OneToMany', referenced, referencing, lookup: { schemaName: lookup, displayName: 'Ticket' } });
const row = (name, parent) => ({ contoso_name: name, ...(parent ? { $parent: { entity: 'contoso_ticket', match: { contoso_name: parent } } } : {}) });
const SAMPLE_MODEL = { entities: { contoso_ticket: { logicalName: 'contoso_ticket', entitySetName: 'contoso_tickets' }, contoso_note: { logicalName: 'contoso_note', entitySetName: 'contoso_notes' } }, statusReasonValues: {} };

// A client over an environment that holds `stored` tickets (`[name, id]`, or the row as it is answered), whose CreateMultiple answers `ids(set, count, n)` for the n-th insert.
function sampleClient({ stored = [], ids }) {
  const inserts = [];
  const refuse = async () => { throw new Error('the seeding phase sends no such request'); };
  const client = {
    get: async (url) => {
      const at = decodeURIComponent(url);
      const named = /EntityDefinitions\(LogicalName='([^']+)'\)/.exec(at);
      if (named) return { status: 200, headers: {}, body: { EntitySetName: `${named[1]}s`, PrimaryIdAttribute: `${named[1]}id` } };
      return { status: 200, headers: {}, body: { value: /\/contoso_tickets\?/.test(at) ? stored.map((r) => (Array.isArray(r) ? { contoso_name: r[0], contoso_ticketid: r[1] } : r)) : [] } };
    },
    post: async (url, body) => {
      const set = /\/(\w+)\/Microsoft\.Dynamics\.CRM\.CreateMultiple$/.exec(url)[1];
      inserts.push({ set, body: typeof body === 'string' ? body : JSON.stringify(body) });
      return { status: 200, headers: {}, body: { Ids: ids(set, JSON.parse(inserts[inserts.length - 1].body).Targets.length, inserts.length) } };
    },
    patch: refuse, put: refuse, delete: refuse,
  };
  return { client, inserts };
}
async function sampleSdk(options) {
  const { client, inserts } = sampleClient(options);
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('returned-ids-')), instanceUrl: ORIGIN, httpClient: client });
  await sdk.initWorkspace();
  return { sdk, inserts };
}
async function seed({ tickets, notes = [], sdk: own, ...options }) {
  const made = own ? { sdk: own, inserts: [] } : await sampleSdk(options);
  const events = [];
  const spec = {
    solution: { uniqueName: 'ContosoIds', publisherPrefix: 'contoso' },
    entities: [table('contoso_ticket', 'Ticket'), table('contoso_note', 'Note')],
    relationships: [under('contoso_ticket', 'contoso_ticket', 'contoso_ParentId'), under('contoso_ticket', 'contoso_note', 'contoso_TicketId')],
    sampleData: { contoso_ticket: tickets, contoso_note: notes },
  };
  const run = { inserts: made.inserts, events, error: null, records: null };
  try {
    run.records = (await provisionSampleData({ sdk: made.sdk, provision: {}, runner: makeRunner({ emit: (e) => events.push(e), total: 9 }), spec, dataModel: SAMPLE_MODEL, writeStderr: () => {} })).records;
  } catch (error) { run.error = error; }
  return run;
}
const setsOf = (run) => run.inserts.map((i) => i.set);
function assertRowsNotProved(run, sent, what) {
  assert.ok(run.error, `${what}: the build stops`);
  assert.equal(run.error.code, 'SAMPLE_DATA_OUTCOME_UNKNOWN', `${what}: ${run.error.message}`);
  assert.match(run.error.message, /the answer did not carry a valid id for every row/, what);
  assert.deepEqual(setsOf(run), sent, `${what}: nothing is inserted again, and no child row is sent`);
  assert.deepEqual(run.events.filter((e) => e.status === 'ok' || e.status === 'skip'), [], `${what}: nothing is said to be done`);
}

for (const [what, ids] of [
  ['one id for two rows', () => [ID(1), ID(1)]],
  ['one id for two rows, in two cases', () => [ID(1), ID(1).toUpperCase()]],
  ['the empty id for a row', () => [ID(1), NIL]],
  ['an id that is not one', () => [ID(1), 'abcdef00-0000-4000-8000-00000000000g']],
  ['an id in braces', () => [ID(1), `{${ID(2)}}`]],
]) {
  test(`an insert of keyed rows answered with ${what} stops the build: one insert, and no row bound to it`, async () => {
    assertRowsNotProved(await seed({ tickets: [row('Alpha'), row('Beta')], notes: [row('N1', 'Alpha')], ids }), ['contoso_tickets'], what);
  });
}

for (const [what, ids] of [['fewer ids than rows', () => [ID(1)]], ['no id for a row', () => [ID(1), null]]]) {
  test(`an insert of keyed rows answered with ${what} stops the build with the same code, and nothing is sent again`, async () => {
    const run = await seed({ tickets: [row('Alpha'), row('Beta')], notes: [row('N1', 'Alpha')], ids });
    assert.equal(run.error && run.error.code, 'SAMPLE_DATA_OUTCOME_UNKNOWN', run.error && run.error.message);
    assert.deepEqual(setsOf(run), ['contoso_tickets']);
  });
}

test('a later wave answered with the id of a row of an earlier one stops the build: the earlier wave is said to be there, its insert is not sent again', async () => {
  const run = await seed({ tickets: [row('Alpha'), row('Beta', 'Alpha'), row('Gamma', 'Beta')], notes: [row('N1', 'Alpha')], ids: () => [ID(1)] });
  assertRowsNotProved(run, ['contoso_tickets', 'contoso_tickets'], 'the second wave');
  assert.match(run.error.message, /an earlier part of this insert found or wrote 1 row\(s\) of it, which are there/);
});

test('two rows the lookup found under one id, or one under an id that is not one, stop the build, which says that nothing was inserted', async () => {
  const stored = { 'one id for two': [['Alpha', ID(1)], ['Beta', ID(1)]], 'one id for two, one in braces': [['Alpha', ID(1)], ['Beta', `{${ID(1)}}`]], 'the empty id': [['Alpha', NIL], ['Beta', ID(2)]] };
  for (const [what, rows] of Object.entries(stored)) {
    const run = await seed({ tickets: [row('Alpha'), row('Beta')], notes: [row('N1', 'Alpha')], stored: rows, ids: () => [] });
    assert.equal(run.error && run.error.code, 'SAMPLE_DATA_OUTCOME_UNKNOWN', what);
    assert.match(run.error.message, /Nothing was inserted for 2 sample row\(s\) of contoso_ticket: they were looked up by contoso_name.*check its rows 'Alpha', 'Beta'\./, what);
    assert.doesNotMatch(run.error.message, /may already be in|got no answer|was not sent again/, what);
    assert.deepEqual([setsOf(run), run.events.filter((e) => e.status === 'ok' || e.status === 'skip')], [[], []], what);
  }
});

test('a row the lookup found under an id in braces is that row, and its child is bound to it, as before', async () => {
  const run = await seed({ tickets: [row('Alpha'), row('Beta')], notes: [row('N1', 'Alpha')], stored: [['Alpha', `{${ID(1)}}`]], ids: (set) => [set === 'contoso_tickets' ? ID(2) : ID(3)] });
  assert.equal(run.error, null, run.error && run.error.stack);
  assert.deepEqual(run.records, { contoso_ticket: [ID(1), ID(2)], contoso_note: [ID(3)] });
  assert.equal(JSON.parse(run.inserts[1].body).Targets[0]['contoso_TicketId@odata.bind'], `/contoso_tickets(${ID(1)})`);
});

test('an SDK that shows nothing of its requests is held to the ids it returns: text that is no id stops the build', async () => {
  const answering = (ids) => ({ withTransport() { return this; }, seedRecordGraph: async (groups) => ({ createdIds: { [groups[0].entityLogical]: ids } }) });
  assertRowsNotProved(await seed({ tickets: [row('Alpha')], sdk: answering(['row-1']) }), [], 'text');
  assert.deepEqual((await seed({ tickets: [row('Alpha')], sdk: answering([ID(1)]) })).records, { contoso_ticket: [ID(1)] });
});

test('ids handed on in another order than the service answered them stop the build: each row keeps the id at its own place', async () => {
  const { sdk, inserts } = await sampleSdk({ ids: () => [ID(1), ID(2)] });
  // An SDK whose requests are heard, and which hands on the ids of the two new rows the other way round.
  const turned = { withTransport: (wrap) => { const view = sdk.withTransport(wrap); return { seedRecordGraph: async (...args) => ({ createdIds: { contoso_ticket: (await view.seedRecordGraph(...args)).createdIds.contoso_ticket.reverse() } }) }; } };
  assertRowsNotProved(await seed({ tickets: [row('Alpha'), row('Beta')], notes: [row('N1', 'Alpha')], sdk: turned }), [], 'turned round');
  assert.deepEqual(inserts.map((i) => i.set), ['contoso_tickets'], 'one insert');
});
test('found and inserted rows keep their own ids, and each child row is bound to its parent by the parent\'s place in the spec', async () => {
  const run = await seed({
    tickets: [row('Alpha'), row('Beta'), row('Gamma'), row('Delta')], notes: [row('N1', 'Delta'), row('N2', 'Alpha'), row('N3', 'Beta')],
    // The lookup answers in its own order, and in the service's own case.
    stored: [['Gamma', ID(3)], ['Alpha', ID(1)]], ids: (set, count, n) => (set === 'contoso_tickets' ? [ID(12).toUpperCase(), ID(14)] : Array.from({ length: count }, (_, i) => ID(n * 100 + i))),
  });
  assert.equal(run.error, null, run.error && run.error.stack);
  assert.deepEqual(run.records, { contoso_ticket: [ID(1), ID(12).toUpperCase(), ID(3), ID(14)], contoso_note: [ID(200), ID(201), ID(202)] }, 'as they were answered');
  const note = (name, id) => ({ '@odata.type': 'Microsoft.Dynamics.CRM.contoso_note', contoso_name: name, 'contoso_TicketId@odata.bind': `/contoso_tickets(${id})` });
  assert.deepEqual(run.inserts.map((i) => i.body), [
    JSON.stringify({ Targets: ['Beta', 'Delta'].map((contoso_name) => ({ '@odata.type': 'Microsoft.Dynamics.CRM.contoso_ticket', contoso_name })) }),
    JSON.stringify({ Targets: [note('N1', ID(14)), note('N2', ID(1)), note('N3', ID(12))] }),
  ]);
});

// Rows that share a key value are refused before a build gets here (contract/sample-row-key.js), so the step is driven below that.
test('two rows with one key value are one row to the SDK: it is inserted once and both have its id', async () => {
  const { sdk, inserts } = await sampleSdk({ ids: () => [ID(1)] });
  const step = sampleInsertStep(sdk, { table: 'contoso_ticket', matchOn: 'contoso_name', rowNames: ['Alpha', 'alpha'], keyOf: () => 'alpha' });
  const records = [{ body: { contoso_name: 'Alpha' }, binds: [] }, { body: { contoso_name: 'alpha' }, binds: [] }];
  const out = await step.insert({ entityLogical: 'contoso_ticket', matchOn: 'contoso_name', records }, { createdIds: {} }, [0, 1]);
  assert.deepEqual(out.createdIds.contoso_ticket, [ID(1), ID(1)]);
  assert.equal(JSON.parse(inserts[0].body).Targets.length, 1);
});

test('a number and the same digits as text are one key value to the SDK, so the two rows may share the id it sends them under', async () => {
  const { sdk, inserts } = await sampleSdk({ ids: () => [ID(1)] });
  const group = { entityLogical: 'contoso_ticket', matchOn: 'contoso_name', records: [1, '1'].map((contoso_name) => ({ body: { contoso_name }, binds: [] })) };
  const { keys } = keyFoldOf(group, 'contoso_ticket');
  const step = sampleInsertStep(sdk, { table: 'contoso_ticket', matchOn: 'contoso_name', rowNames: ['1', '1'], keyOf: (i) => keys[i] });
  assert.deepEqual((await step.insert(group, { createdIds: {} }, [0, 1])).createdIds.contoso_ticket, [ID(1), ID(1)]);
  assert.equal(JSON.parse(inserts[0].body).Targets.length, 1);
});

test('two new rows with one key value may each have an id: a later insert whose lookup does not show the first yet, or an SDK that sends both', async () => {
  const { sdk, inserts } = await sampleSdk({ ids: (set, count, n) => [ID(n)] });
  const waves = sampleInsertStep(sdk, { table: 'contoso_ticket', matchOn: 'contoso_name', rowNames: ['Alpha', 'Alpha'], keyOf: () => 'alpha' });
  const wave = () => ({ entityLogical: 'contoso_ticket', matchOn: 'contoso_name', records: [{ body: { contoso_name: 'Alpha' }, binds: [] }] });
  assert.deepEqual((await waves.insert(wave(), { createdIds: {} }, [0])).createdIds.contoso_ticket, [ID(1)]);
  assert.deepEqual((await waves.insert(wave(), { createdIds: {} }, [1])).createdIds.contoso_ticket, [ID(2)]);
  assert.equal(inserts.length, 2);
  let sends = 0;
  const both = { seedRecordGraph: async () => { sends += 1; return { createdIds: { contoso_ticket: [ID(1), ID(2)] } }; } };
  const once = sampleInsertStep(both, { table: 'contoso_ticket', matchOn: 'contoso_name', rowNames: ['Alpha', 'Alpha'], keyOf: () => 'alpha', bulkSends: () => sends, heard: () => ({ ids: [ID(1), ID(2)], found: new Map() }) });
  assert.deepEqual((await once.insert({}, {}, [0, 1])).createdIds.contoso_ticket, [ID(1), ID(2)]);
});

test('a lookup row that states more than was asked for, or its id in another case, is the row it is', async () => {
  const run = await seed({
    tickets: [row('Alpha'), row('beta')], notes: [row('N1', 'Alpha'), row('N2', 'beta')], ids: (set, count, n) => Array.from({ length: count }, (_, i) => ID(n * 100 + i)),
    stored: [
      { '@odata.etag': 'W/"1"', _ownerid_value: ID(50), contoso_name: 'Alpha', 'contoso_name@OData.Community.Display.V1.FormattedValue': 'Alpha', contoso_ticketid: ID(1).toUpperCase(), versionnumber: 12 },
      { '@odata.etag': 'W/"2"', _ownerid_value: ID(50), contoso_name: 'BETA', contoso_ticketid: ID(2), statecode: 0 },
    ],
  });
  assert.equal(run.error, null, run.error && run.error.stack);
  assert.deepEqual(setsOf(run), ['contoso_notes'], 'both were found');
  assert.deepEqual(run.records.contoso_ticket, [ID(1), ID(2)]);
  // A group matched by the table's own id has no other column to state it.
  const fold = keyFoldOf({ matchOn: 'contoso_ticketid', records: [{ body: { contoso_ticketid: ID(7) } }] }, 'contoso_ticket');
  await foldedKeyAnswers(() => fold)({ get: async () => ({ status: 200, headers: {}, body: { value: [{ contoso_ticketid: ID(7).toUpperCase() }] } }) }).get(`contoso_tickets?$filter=contoso_ticketid eq '${ID(7)}'`);
  let sends = 0;
  const step = sampleInsertStep({ seedRecordGraph: async () => ({ createdIds: { contoso_ticket: [ID(7)] } }) }, { table: 'contoso_ticket', matchOn: 'contoso_ticketid', rowNames: ['Alpha'], keyOf: (i) => fold.keys[i], bulkSends: () => sends, heard: () => ({ ids: null, found: fold.found }) });
  assert.deepEqual((await step.insert({}, {}, [0])).createdIds.contoso_ticket, [ID(7)]);
});

test('rows with no key each need an id of their own', async () => {
  const { sdk } = await sampleSdk({ ids: () => [ID(1), ID(1)] });
  const step = sampleInsertStep(sdk, { table: 'contoso_ticket', rowNames: ['Alpha', 'Beta'] });
  const records = ['Alpha', 'Beta'].map((contoso_name) => ({ body: { contoso_name }, binds: [] }));
  await assert.rejects(step.insert({ entityLogical: 'contoso_ticket', records }, { createdIds: {} }, [0, 1]), (e) => e.code === 'SAMPLE_DATA_OUTCOME_UNKNOWN');
});

// ---- Metadata creates -----------------------------------------------------------------------------------------------------------------------------------------
const SOLUTION = 'ContosoIds';
const TICKET = 'contoso_ticket';
const RATING = { schemaName: 'contoso_rating', displayName: 'Rating', type: 'Integer', visualization: 'StarRating' };
const CUSTOMER = { schemaName: 'contoso_client', displayName: 'Client', type: 'Customer' };
const PARENTED = { type: 'OneToMany', schemaName: 'contoso_parent_ticket', referenced: 'contoso_parent', referencing: TICKET, lookup: { schemaName: 'contoso_ParentId', displayName: 'Parent' } };
const modelSpec = (columns, { required, relationships = [] } = {}) => ({
  solution: { uniqueName: SOLUTION, publisherPrefix: 'contoso' }, app: { name: 'Ids' }, relationships,
  entities: [table('contoso_parent', 'Parent'), { ...table(TICKET, 'Ticket'), columns, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name', ...(required ? { required: true } : {}) } }],
});
const bodyOf = (req) => { try { return JSON.parse(req.body); } catch { return {}; } };

// A fake environment with a seam in front of it: `on(method, matches, answer)` answers what `answer(req)` returns, or lets the request through.
// The column renderer rows are not the fake's, so the seam answers for them: none yet, and one made.
async function modelEnv({ wrapClient = (c) => c } = {}) {
  const org = createLifecycleOrg();
  const wire = [];
  const rules = [];
  const request = async (req) => {
    const url = new URL(req.url);
    const where = decodeURIComponent(url.pathname + url.search).replace(/^\/api\/data\/v9\.\d/, '');
    wire.push({ method: req.method, path: where, headers: req.headers, body: req.body });
    for (const r of rules) {
      const answer = r.method === req.method && r.matches(where, req) ? await r.answer(req) : undefined;
      if (answer) return answer;
    }
    return org.request(req);
  };
  const on = (method, matches, answer) => { rules.push({ method, matches, answer }); };
  on('GET', (where) => where.startsWith('/controlconfigurations'), () => ({ statusCode: 200, headers: { 'content-type': 'application/json' }, body: '{"value":[]}' }));
  on('POST', (where) => where === '/controlconfigurations', () => ({ statusCode: 204, headers: { 'odata-entityid': `${ORIGIN}/api/data/v9.0/controlconfigurations(${ID(77)})` }, body: '' }));
  const client = wrapClient(createAzHttpClient(org.origin, { getToken: () => 'returned-ids-token-0123456789', request, sleep: async () => {} }));
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('returned-ids-')), instanceUrl: org.origin, httpClient: client, solutionUniqueName: SOLUTION, createRecovery: 'adoptExact' });
  await sdk.initWorkspace();
  await provisionSolution({ sdk, provision: sdk, runner: makeRunner({ emit: () => {}, total: 1 }), solution: { uniqueName: SOLUTION, publisherPrefix: 'contoso' } });
  return { org, wire, on, sdk };
}
async function phase(env, spec, { sdk = env.sdk, inlineColumns = false, createdTables = new Set() } = {}) {
  const [warnings, events, waits, from] = [[], [], [], env.wire.length];
  let [result, error] = [null, null];
  try {
    result = await provisionDataModel({
      sdk, provision: env.sdk, runner: makeRunner({ emit: (e) => events.push(e), total: 99 }), spec, apply: true, preResolvedLanguageCode: 1033, inlineColumns,
      provisionedLanguages: async () => [1033], sleep: async (ms) => { waits.push(ms); }, now: () => 1000000, random: () => 0, warn: (m) => warnings.push(String(m)), createdTables,
    });
  } catch (e) { error = e; }
  return { result, error, warnings, events, waits, createdTables, wire: env.wire.slice(from) };
}

// Each kind of create: its request, what the phase is asked for, and what follows it on a sound answer - the write that must not be sent on a bad one.
const KINDS = {
  table: {
    is: (where, req) => where === '/EntityDefinitions' && bodyOf(req).SchemaName === TICKET, spec: () => modelSpec([], { required: true }), step: `table ${TICKET}`, target: `table ${TICKET}`,
    id: (env) => env.org.metadata.tables.get(TICKET).MetadataId, follows: (r) => r.method === 'PUT' && /\/Attributes\(/.test(r.path),
  },
  column: {
    is: (where) => where === `/EntityDefinitions(LogicalName='${TICKET}')/Attributes`, spec: () => modelSpec([RATING]), step: `column ${TICKET}.contoso_rating (Integer)`, target: `column ${TICKET}.contoso_rating`,
    id: (env) => env.org.metadata.tables.get(TICKET).Attributes.get('contoso_rating').MetadataId, follows: (r) => r.method === 'POST' && r.path === '/controlconfigurations',
  },
  relationship: {
    is: (where) => where === '/RelationshipDefinitions', spec: () => modelSpec([], { relationships: [PARENTED] }), step: 'relationship 1:N contoso_parent->contoso_ticket', target: 'relationship contoso_parent_ticket',
    id: (env) => env.org.metadata.relationships.get('contoso_parent_ticket').MetadataId, follows: null,
  },
};
// The environment creates, then its answer is changed: `change(res, ids)` of the answer it gave.
async function answering(kind, change) {
  const env = await modelEnv();
  // The table's create does not keep its name column's level, as on a real environment, so the SDK sets it with an update after the create.
  let read = 0;
  env.on('GET', (where) => /\/Attributes\(LogicalName='contoso_name'\)\?\$select=RequiredLevel$/.test(where), () => (read++ ? undefined : { statusCode: 200, headers: { 'content-type': 'application/json' }, body: '{"RequiredLevel":{"Value":"None"}}' }));
  env.on('POST', kind.is, async (req) => {
    const res = await env.org.request(req);
    return change ? change(res, { own: kind.id(env), parent: env.org.metadata.tables.get('contoso_parent').MetadataId }) : res;
  });
  return { env, run: await phase(env, kind.spec()) };
}
const header = (res, value) => ({ ...res, headers: { ...res.headers, 'odata-entityid': value } });
const inBody = (res, body, keep = false) => {
  const { 'odata-entityid': at, ...headers } = res.headers;
  return { statusCode: 200, headers: { ...headers, 'content-type': 'application/json', ...(keep ? { 'odata-entityid': at } : {}) }, body: JSON.stringify(body) };
};
const swapped = (res, own, id) => header(res, res.headers['odata-entityid'].replace(own, id));

const BAD = [
  ['no id anywhere', (res) => inBody(res, {}), /it states no id/],
  ['a header of hex digits and dashes that is no id', (res, { own }) => swapped(res, own, 'abcdef0000004-000-8000-0000000000010'), /it states an id that is not one/],
  ['an id with one brace', (res, { own }) => inBody(res, { MetadataId: `{${own}` }), /it states an id that is not one/],
  ['the empty id', (res, { own }) => swapped(res, own, NIL), /it states an id that is not one/],
  ['one id in the header and another in the body', (res) => inBody(res, { MetadataId: ID(9) }, true), /it states two different ids/],
  ['the path of another kind of thing', (res, { own }) => header(res, `${ORIGIN}/api/data/v9.0/GlobalOptionSetDefinitions(${own})`), /it states an id that is not one/],
  ['the id of a table this run already made', (res, { own, parent }) => swapped(res, own, parent), /it states the id of another thing this run made or found \(contoso_parent\)/],
];
function assertStopped(run, kind, what, why) {
  assert.ok(run.error, `${what}: the phase stops`);
  assert.match(run.error.message, new RegExp(`the create of ${kind.target.replace(/\./g, '\\.')} was answered as done, but the answer does not name what it made`), what);
  assert.match(run.error.message, why, what);
  const at = run.wire.findIndex((r) => r.method === 'POST' && kind.is(r.path, r));
  assert.deepEqual(run.wire.slice(at + 1).map((r) => `${r.method} ${r.path}`), [], `${what}: nothing is sent after it`);
  assert.equal(run.wire.filter((r) => r.method === 'POST' && kind.is(r.path, r)).length, 1, `${what}: one create`);
  assert.deepEqual(run.events.filter((e) => e.label === kind.step && e.status !== 'start').map((e) => e.status), ['error'], `${what}: the step is not said to be done`);
  assert.equal(runStopped(run.createdTables), true, `${what}: no later attempt or clean-up of this run writes`);
  assert.deepEqual(run.warnings, [], what);
}
for (const [name, kind] of Object.entries(KINDS)) {
  for (const [what, change, why] of BAD) {
    test(`a ${name} create answered with ${what} stops the build: nothing is sent after it`, async () => {
      const { run } = await answering(kind, change);
      assertStopped(run, kind, what, why);
      if (name === 'table') assert.equal(run.createdTables.has(TICKET), false, 'and the table is not one this run is known to have made');
    });
  }

  test(`a ${name} create answered with its id goes on as it did, wherever a sound answer states it`, async () => {
    for (const change of [null, (res, { own }) => inBody(res, { MetadataId: own.toUpperCase() }), (res, { own }) => inBody(res, { MetadataId: own }, true),
      (res, { own }) => inBody(res, { MetadataId: `{${own}}` }), (res, { own }) => inBody(res, { MetadataId: `{${own}}` }, true)]) {
      const { env, run } = await answering(kind, change);
      assert.equal(run.error, null, run.error && run.error.stack);
      const got = name === 'table' ? run.result.entities[TICKET] : name === 'column' ? run.result.columns[TICKET][0] : run.result.relationships[0];
      // The SDK reads the first id of a header, which for a column's (`EntityDefinitions(<table id>)/Attributes(<column id>)`) is its table's, so it
      // is handed the checked one: what the build reports is the column's own id.
      assert.equal(got.metadataId, kind.id(env));
      if (kind.follows) assert.equal(run.wire.filter(kind.follows).length, 1, 'the write that follows it is sent');
      if (name === 'relationship') assert.deepEqual(Object.values(run.result.lookupLabels), [{ label: 'Parent' }]);
    }
  });
}

const customerOf = (change) => {
  const kind = { ...KINDS.column, is: (where) => where === '/CreateCustomerRelationships', spec: () => modelSpec([CUSTOMER]), step: `column ${TICKET}.contoso_client (Customer)`, target: `column ${TICKET}.contoso_client`, id: (env) => env.org.metadata.tables.get(TICKET).Attributes.get('contoso_client').MetadataId };
  return answering(kind, change && ((res, ids) => change(res, JSON.parse(res.body), ids))).then(({ run }) => ({ run, kind }));
};
for (const [what, change, why] of [
  ['no column id', (res, body) => inBody(res, { RelationshipIds: body.RelationshipIds }), /it states no id/],
  ['a column id that is not one', (res, body) => inBody(res, { ...body, AttributeId: 'the new column' }), /it states an id that is not one/],
  ['a column id with one brace', (res, body) => inBody(res, { ...body, AttributeId: `${body.AttributeId}}` }), /it states an id that is not one/],
  ['a relationship\'s id in braces for the column', (res, body) => inBody(res, { AttributeId: body.RelationshipIds[1], RelationshipIds: body.RelationshipIds.map((id) => `{${id}}`) }), /the id of one of its relationships/],
  ['the empty id for the column', (res, body) => inBody(res, { ...body, AttributeId: NIL }), /it states an id that is not one/],
  ['a relationship\'s id for the column', (res, body) => inBody(res, { ...body, AttributeId: body.RelationshipIds[1] }), /the id of one of its relationships/],
  ['another id in a header', (res, body) => header(inBody(res, body), `${ORIGIN}/api/data/v9.0/EntityDefinitions(${ID(1)})/Attributes(${ID(2)})`), /it states two different ids/],
  ['the id of a table this run already made', (res, body, { parent }) => inBody(res, { ...body, AttributeId: parent }), /another thing this run made or found \(contoso_parent\)/],
]) {
  test(`a Customer column create answered with ${what} stops the build: nothing is sent after it`, async () => {
    const { run, kind } = await customerOf(change);
    assertStopped(run, kind, what, why);
  });
}
test('a Customer column create answered with its id is reported as it always was: the SDK hands on no id, and none is added', async () => {
  for (const change of [null, (res, body) => inBody(res, { ...body, AttributeId: `{${body.AttributeId}}` })]) {
    const { run } = await customerOf(change);
    assert.equal(run.error, null, run.error && run.error.stack);
    assert.deepEqual(run.result.columns[TICKET], [{ schemaName: 'contoso_client', logicalName: 'contoso_client', metadataId: '' }]);
  }
});

// The action is documented to answer with a body alone. Should a header come with it, it may name one of the two relationships the action also makes.
test('a Customer column create whose header names one of its relationships is not refused here: what the SDK makes of the answer stands', async () => {
  const id = ID(1);
  const relationship = ID(2);
  const answer = { status: 200, headers: { 'odata-entityid': `${ORIGIN}/api/data/v9.0/RelationshipDefinitions(${relationship})` }, body: { AttributeId: id, RelationshipIds: [relationship, ID(3)] } };
  const claims = new Map();
  const made = { logicalName: 'contoso_client', metadataId: '' };
  // A session that hands its tap the answer, and an SDK that takes it.
  const session = { [REQUEST_PORT]: {} };
  const WRITE_TAP = Symbol.for('power-platform-skills.model-apps.write-recorder');
  const send = async (tap) => { tap[WRITE_TAP]()(false)('res', answer); return made; };
  assert.equal(await acknowledgedCreate(session, { family: 'customer', target: 'column', intent: 'column:contoso_ticket.contoso_client', claims }, send), made);
  // The vendored SDK itself does not take such an answer, checked here or not; its own failure is what stops the build, as it did before.
  const withHeader = (res, body) => header(inBody(res, body), `${ORIGIN}/api/data/v9.0/RelationshipDefinitions(${body.RelationshipIds[0]})`);
  const { run } = await customerOf(withHeader);
  assert.match(String(run.error && run.error.message), /was not proven/);
  assert.doesNotMatch(run.error.message, /does not name what it made/);
});

test('a later attempt of the run that makes or finds the same column under the same id goes on with it', async () => {
  const isInventory = (where) => where === `/EntityDefinitions(LogicalName='${TICKET}')/Attributes?$select=LogicalName,RequiredLevel`;
  for (const lost of [false, true]) {
    const env = await modelEnv();
    const first = await phase(env, modelSpec([RATING]));
    assert.equal(first.error, null, first.error && first.error.stack);
    const at = `${ORIGIN}/api/data/v9.0/EntityDefinitions(LogicalName='${TICKET}')/Attributes(${KINDS.column.id(env)})`;
    // The column list lags, so the column is sent again; the environment answers with the column it has, or with nothing that says so.
    env.on('GET', isInventory, async (req) => { const res = await env.org.request(req); const body = JSON.parse(res.body); return { ...res, body: JSON.stringify({ ...body, value: body.value.filter((r) => r.LogicalName !== 'contoso_rating') }) }; });
    env.on('POST', KINDS.column.is, () => (lost ? { statusCode: 503, headers: { 'content-type': 'application/json' }, body: '{"error":{"code":"0x80040216","message":"Service unavailable"}}' } : { statusCode: 204, headers: { 'odata-entityid': at }, body: '' }));
    const again = await phase(env, modelSpec([RATING]), { createdTables: first.createdTables });
    assert.equal(again.error, null, again.error && again.error.stack);
    assert.equal(again.wire.filter((r) => r.method === 'POST' && KINDS.column.is(r.path)).length, 1);
    assert.equal(again.result.columns[TICKET][0].metadataId, KINDS.column.id(env));
  }
});

test('an id stays taken for the attempts of one run, and only for them', async () => {
  const other = { schemaName: 'contoso_weight', displayName: 'Weight', type: 'Integer' };
  for (const sameRun of [true, false]) {
    const env = await modelEnv();
    const first = await phase(env, modelSpec([RATING]));
    assert.equal(first.error, null, first.error && first.error.stack);
    env.on('POST', KINDS.column.is, async (req) => swapped(await env.org.request(req), env.org.metadata.tables.get(TICKET).Attributes.get('contoso_weight').MetadataId, KINDS.column.id(env)));
    // What a run finds by its name it also knows by its id, when the read states it: here it does not.
    listed(env, (rows) => rows.map(({ MetadataId: _, ...r }) => r));
    const next = await phase(env, modelSpec([RATING, other]), sameRun ? { createdTables: first.createdTables } : {});
    if (sameRun) assert.match(String(next.error && next.error.message), /it states the id of another thing this run made or found \(contoso_ticket\.contoso_rating\)/);
    else assert.equal(next.error, null, next.error && next.error.stack);
  }
});

const isColumnList = (where) => /\/Attributes\?\$select=LogicalName,RequiredLevel$/.test(where);
const listed = (env, change) => env.on('GET', isColumnList, async (req) => { const res = await env.org.request(req); const body = JSON.parse(res.body); return { ...res, body: JSON.stringify({ ...body, value: change(body.value) }) }; });
const refusedJson = (statusCode, code) => ({ statusCode, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code, message: 'An unexpected error occurred.' } }) });

test('a column has one id in one run: another one, answered or read back on a later attempt, stops the build', async () => {
  for (const how of ['answered', 'read back']) {
    for (const sameRun of [true, false]) {
      const env = await modelEnv();
      const first = await phase(env, modelSpec([RATING]));
      assert.equal(first.error, null, first.error && first.error.stack);
      listed(env, (rows) => rows.filter((r) => r.LogicalName !== 'contoso_rating'));
      env.on('POST', KINDS.column.is, () => (how === 'answered' ? { statusCode: 204, headers: { 'odata-entityid': `${ORIGIN}/api/data/v9.0/EntityDefinitions(LogicalName='${TICKET}')/Attributes(${ID(9)})` }, body: '' } : refusedJson(503, '0x80040216')));
      if (how === 'read back') env.on('GET', (where) => where.startsWith(`/EntityDefinitions(LogicalName='${TICKET}')/Attributes(LogicalName='contoso_rating')`), async (req) => { const res = await env.org.request(req); return { ...res, body: JSON.stringify({ ...JSON.parse(res.body), MetadataId: ID(9) }) }; });
      const again = await phase(env, modelSpec([RATING]), sameRun ? { createdTables: first.createdTables } : {});
      if (sameRun) {
        assert.match(String(again.error && again.error.message), new RegExp(`is not the one already found for it \\(${KINDS.column.id(env)}\\)|it states another id than the one this run already has for it \\(${KINDS.column.id(env)}\\)`), how);
        assert.equal(runStopped(again.createdTables), true, how);
        assert.equal(again.wire.filter((r) => r.method === 'POST' && KINDS.column.is(r.path)).length, 1, how);
      } else assert.equal(again.error, null, again.error && again.error.stack);
    }
  }
});

test('a global choice answered or found without an id of its own is not bound to: no table or column is sent', async () => {
  const LEVEL = { name: 'contoso_level', displayName: 'Level', options: [{ label: 'Low', value: 100000000 }, { label: 'High', value: 100000001 }] };
  const spec = (choices = [LEVEL]) => ({ ...modelSpec([{ schemaName: 'contoso_level', displayName: 'Level', type: 'Choice', globalChoice: LEVEL.name }]), globalChoices: choices });
  const isRead = (where) => where.startsWith(`/GlobalOptionSetDefinitions(Name='${LEVEL.name}')`);
  const stops = async (rules, { exists = false, choices, why } = {}) => {
    const env = await modelEnv();
    if (exists) assert.equal((await phase(env, { ...spec(), entities: [] })).error, null);
    rules(env);
    const run = await phase(env, spec(choices));
    assert.match(String(run.error && run.error.message), why);
    assert.deepEqual(run.wire.filter((r) => r.method === 'POST' && r.path !== '/GlobalOptionSetDefinitions').map((r) => r.path), []);
    assert.equal(runStopped(run.createdTables), true);
  };
  const none = /global choice contoso_level was created or found by its name, but the answer states no usable id for it, so no column is bound to it/;
  const nil = (res) => header(res, `${ORIGIN}/api/data/v9.0/GlobalOptionSetDefinitions(${NIL})`);
  await stops((env) => env.on('POST', (where) => where === '/GlobalOptionSetDefinitions', async (req) => nil(await env.org.request(req))), { why: none });
  await stops((env) => env.on('GET', isRead, async (req) => { const res = await env.org.request(req); return { ...res, body: JSON.stringify({ ...JSON.parse(res.body), MetadataId: NIL }) }; }), { exists: true, why: none });
  await stops((env) => env.on('POST', (where) => where === '/GlobalOptionSetDefinitions', async (req) => { await env.org.request(req); return { statusCode: 204, headers: { 'odata-entityid': `${ORIGIN}/api/data/v9.0/GlobalOptionSetDefinitions(${ID(3)})` }, body: '' }; }),
    { choices: [LEVEL, { ...LEVEL, name: 'contoso_other' }], why: /global choice contoso_other was .* the id of another thing this run made or found \(contoso_level\)/ });

  // One made, and then the same one found on a later attempt of the run: the column is bound to its id.
  const env = await modelEnv();
  const createdTables = new Set();
  assert.equal((await phase(env, { ...spec(), entities: [] }, { createdTables })).error, null);
  const run = await phase(env, spec(), { createdTables });
  assert.equal(run.error, null, run.error && run.error.stack);
  const bound = run.wire.filter((r) => r.method === 'POST' && KINDS.column.is(r.path)).map((r) => bodyOf(r)['GlobalOptionSet@odata.bind']);
  assert.deepEqual(bound, [`/GlobalOptionSetDefinitions(${run.result.globalChoiceIds.contoso_level})`]);
});

// The answer is judged when it arrives, so it is judged before the SDK can go on, whatever kind of promise the caller's client hands back.
test('a bad id is seen before the SDK\'s next request, also when the client answers with a promise of another realm or a plain thenable', async () => {
  const Foreign = require('node:vm').runInNewContext('Promise');
  const kinds = {
    'a promise of another realm': (sent) => new Foreign((resolve, reject) => { sent.then(resolve, reject); }),
    'a plain thenable': (sent) => ({ then: (resolve, reject) => { sent.then(resolve, reject); } }),
  };
  for (const [what, handed] of Object.entries(kinds)) {
    const verbs = ['get', 'post', 'put', 'patch', 'delete', 'postRaw', 'patchRaw'];
    const wrap = (client) => Object.fromEntries(verbs.filter((verb) => typeof client[verb] === 'function').map((verb) => [verb, (...args) => handed(client[verb](...args))]));
    for (const where of ['client', 'view']) {
      const env = await modelEnv(where === 'client' ? { wrapClient: wrap } : {});
      const at = [];
      env.on('GET', (path) => { at.push(path); return false; }, () => undefined);
      env.on('POST', KINDS.table.is, async (req) => { const res = await env.org.request(req); at.length = 0; return swapped(res, KINDS.table.id(env), NIL); });
      const run = await phase(env, modelSpec([], { required: true }), { sdk: where === 'client' ? env.sdk : env.sdk.withTransport(wrap) });
      assertStopped(run, KINDS.table, `${what}, from the ${where}`, /it states an id that is not one/);
      assert.deepEqual(at, [], `${what}, from the ${where}: not even a read by the bad id`);
    }
  }
});

test('a column created with its renderer in one call: a bad id keeps the renderer from being sent', async () => {
  const env = await modelEnv();
  assert.equal((await phase(env, modelSpec([]))).error, null);
  env.on('POST', KINDS.column.is, async (req) => swapped(await env.org.request(req), KINDS.column.id(env), NIL));
  const from = env.wire.length;
  await assert.rejects(acknowledgedCreate(env.sdk, { family: 'column', target: 'column contoso_ticket.contoso_rating', intent: 'column:contoso_ticket.contoso_rating', claims: new Map() },
    (...tap) => env.sdk.createColumn(TICKET, { schemaName: 'contoso_rating', displayName: 'Rating', type: 'integer', languageCode: 1033, visualization: 'StarRating' }, ...tap)), /it states an id that is not one/);
  assert.deepEqual(env.wire.slice(from).map((r) => r.method), ['POST'], 'the create alone');
});

test('a column created with its renderer in one call has the renderer bound to the column, not to the table its header names first', async () => {
  const answers = [
    (res, { own, table: id }) => header(res, `${ORIGIN}/api/data/v9.0/EntityDefinitions(${id})/Attributes(${own})`),
    (res, { own, table: id }) => { const { 'odata-entityid': _, ...headers } = res.headers; return { ...res, headers: { ...headers, 'OData-EntityId': `${ORIGIN}/api/data/v9.0/EntityDefinitions(${id})/Attributes(${own.toUpperCase()})` } }; },
    (res, { own }) => { const { 'odata-entityid': _, ...headers } = res.headers; return { ...res, headers: { ...headers, location: `${ORIGIN}/api/data/v9.0/EntityDefinitions(LogicalName='${TICKET}')/Attributes(${own})` } }; },
    (res, { own }) => inBody(res, { MetadataId: own }),
  ];
  for (const change of answers) {
    const env = await modelEnv();
    assert.equal((await phase(env, modelSpec([]))).error, null);
    env.on('POST', KINDS.column.is, async (req) => change(await env.org.request(req), { own: KINDS.column.id(env), table: env.org.metadata.tables.get(TICKET).MetadataId }));
    const from = env.wire.length;
    const made = await acknowledgedCreate(env.sdk, { family: 'column', target: 'column contoso_ticket.contoso_rating', intent: 'column:contoso_ticket.contoso_rating', claims: new Map() },
      (...tap) => env.sdk.createColumn(TICKET, { schemaName: 'contoso_rating', displayName: 'Rating', type: 'integer', languageCode: 1033, visualization: 'StarRating' }, ...tap));
    const bound = env.wire.slice(from).filter((r) => r.method === 'POST' && r.path === '/controlconfigurations').map((r) => Object.entries(bodyOf(r)).filter(([k]) => /attribute@odata\.bind$/i.test(k)).map(([, v]) => v));
    assert.deepEqual(bound, [[`/attributes(${KINDS.column.id(env)})`]]);
    assert.equal(made.metadataId, KINDS.column.id(env));
  }
});

test('columns created together, answered and then read back under the id of the table they belong to, are not used', async () => {
  const env = await modelEnv();
  const columns = ['contoso_size', 'contoso_weight'].map((schemaName) => ({ schemaName, displayName: schemaName, type: 'Integer' }));
  env.on('POST', (where) => where === '/$batch', async (req) => {
    const res = await env.org.request(req);
    const held = env.org.metadata.tables.get(TICKET);
    return { ...res, body: res.body.replaceAll(held.Attributes.get('contoso_size').MetadataId, held.MetadataId) };
  });
  env.on('GET', (where) => /\/Attributes\?\$select=MetadataId,LogicalName$/.test(where), async (req) => {
    const res = await env.org.request(req);
    const body = JSON.parse(res.body);
    return { ...res, body: JSON.stringify({ ...body, value: body.value.map((r) => (r.LogicalName === 'contoso_size' ? { ...r, MetadataId: env.org.metadata.tables.get(TICKET).MetadataId } : r)) }) };
  });
  const run = await phase(env, modelSpec(columns), { inlineColumns: true });
  assert.match(String(run.error && run.error.message), /is the one already found for contoso_ticket, so it is not used/);
  assert.equal(run.wire.filter((r) => r.path === '/$batch').length, 1);
  assert.equal(run.wire.filter((r) => r.method === 'POST' && KINDS.column.is(r.path)).length, 0, 'and none is created on its own');
});

// Two columns made in one request, each named by its own part of the answer:
//   Content-ID: 2 ... HTTP/1.1 204 No Content / OData-EntityId: https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions(<table id>)/Attributes(<column id>)
test('columns created together are used unless a part of the answer contradicts the read of the table that follows', async () => {
  const columns = ['contoso_size', 'contoso_weight'].map((schemaName) => ({ schemaName, displayName: schemaName, type: 'Integer' }));
  const at = /^(OData-EntityId|Location): .*$\r?\n/gim;
  const answered = async (change) => {
    const env = await modelEnv();
    const own = (name) => env.org.metadata.tables.get(TICKET).Attributes.get(name).MetadataId;
    env.on('POST', (where) => where === '/$batch', async (req) => { const res = await env.org.request(req); return { ...res, body: change(res.body, own('contoso_size'), own('contoso_weight')) }; });
    return { run: await phase(env, modelSpec(columns), { inlineColumns: true }), own };
  };
  const inTurn = (body, one, other) => body.replaceAll(one, 'ONE').replaceAll(other, one).replaceAll('ONE', other);
  const listRead = (r) => r.method === 'GET' && r.path.endsWith('/Attributes?$select=MetadataId,LogicalName');
  for (const [what, change, why, reads] of [
    ['the empty id in a part', (body, one, other) => body.replaceAll(other, NIL), /the answer does not name column contoso_weight \(it states an id that is not one\)/, 0],
    ['each part with the other\'s id', inTurn, /the answer states id [0-9a-f-]{36} for column contoso_size and GET .* read it under/, 1],
    ['no id in one part and another\'s in the other', (body, one, other) => body.replace(at, (line) => (line.includes(other) ? '' : line.replace(one, other))), /the answer states id [0-9a-f-]{36} for column contoso_size and GET .* read it under/, 1],
    ['an id the table does not have', (body, one) => body.replaceAll(one, ID(9)), new RegExp(`the answer states id ${ID(9)} for column contoso_size and GET .* read it under`), 1],
  ]) {
    const { run } = await answered(change);
    assert.match(String(run.error && run.error.message), why, what);
    assert.equal(run.wire.filter((r) => r.path === '/$batch').length, 1, what);
    assert.equal(run.wire.filter((r) => r.method === 'POST' && KINDS.column.is(r.path)).length, 0, `${what}: none is created on its own`);
    assert.equal(run.wire.filter(listRead).length, reads, what);
    assert.deepEqual(run.events.filter((e) => /^column /.test(e.label) && e.status === 'ok'), [], `${what}: none is said to be created`);
    assert.equal(runStopped(run.createdTables), true, what);
  }
  // A sound answer, wherever in the part and however the id is written: the same one read of the table's columns as before, and no other request.
  const parts = {
    'as it came': (body) => body, 'in capitals': (body, one, other) => body.replaceAll(one, one.toUpperCase()).replaceAll(other, other.toUpperCase()),
    'in the other header': (body) => body.replace(/^OData-EntityId:/gim, 'Location:'),
    'the parts in the other order': (body, one, other) => inTurn(body.replace(/Content-ID: ([12])/g, (_, n) => `Content-ID: ${3 - n}`), one, other),
  };
  // No id in a part, or in any: the read names the column, and the build goes on with the very requests it sends otherwise.
  Object.assign(parts, { 'no id in the second part': (body, one, other) => body.replace(at, (line) => (line.includes(other) ? '' : line)), 'no id in any part': (body) => body.replace(at, '') });
  const paths = (run) => run.wire.map((r) => `${r.method} ${r.path.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<id>')}`);
  let sound = null;
  for (const [what, change] of Object.entries(parts)) {
    const { run, own } = await answered(change);
    sound = sound || { wire: paths(run), waits: run.waits, warnings: run.warnings, steps: run.events.map((e) => [e.label, e.status]) };
    assert.deepEqual({ wire: paths(run), waits: run.waits, warnings: run.warnings, steps: run.events.map((e) => [e.label, e.status]) }, sound, what);
    assert.equal(run.error, null, `${what}: ${run.error && run.error.message}`);
    assert.deepEqual(run.result.columns[TICKET].map((c) => c.metadataId), columns.map((c) => own(c.schemaName)), what);
    const batch = run.wire.findIndex((r) => r.path === '/$batch');
    assert.deepEqual(run.wire.slice(batch + 1).map((r) => listRead(r)), [true], what);
  }
});

test('columns created together with no id in the answer are not used when the read does not show one, or shows it under an id that is taken', async () => {
  const columns = ['contoso_size', 'contoso_weight'].map((schemaName) => ({ schemaName, displayName: schemaName, type: 'Integer' }));
  for (const [what, change, why] of [
    ['not shown', (rows) => rows.filter((r) => r.LogicalName !== 'contoso_weight'), /columns not confirmed: contoso_weight/],
    ['shown under the empty id', (rows) => rows.map((r) => (r.LogicalName === 'contoso_weight' ? { ...r, MetadataId: NIL } : r)), /columns not confirmed: contoso_size, contoso_weight/],
    ['shown under the id of the table', (rows, table) => rows.map((r) => (r.LogicalName === 'contoso_weight' ? { ...r, MetadataId: table } : r)), /is the one already found for contoso_ticket, so it is not used/],
  ]) {
    const env = await modelEnv();
    env.on('POST', (where) => where === '/$batch', async (req) => { const res = await env.org.request(req); return { ...res, body: res.body.replace(/^(OData-EntityId|Location): .*$\r?\n/gim, '') }; });
    env.on('GET', (where) => /\/Attributes\?\$select=MetadataId,LogicalName$/.test(where), async (req) => { const res = await env.org.request(req); const body = JSON.parse(res.body); return { ...res, body: JSON.stringify({ ...body, value: change(body.value, env.org.metadata.tables.get(TICKET).MetadataId) }) }; });
    const run = await phase(env, modelSpec(columns), { inlineColumns: true });
    assert.match(String(run.error && run.error.message), why, what);
    assert.equal(run.wire.filter((r) => r.method === 'POST' && (r.path === '/$batch' || KINDS.column.is(r.path))).length, 1, what);
  }
});

// Every spelling of the address of one column, `EntityDefinitions(<table>)/Attributes(<column>)`: cast to its type, relative, encoded, with the key's name.
const CASTED = '/Microsoft.Dynamics.CRM.IntegerAttributeMetadata';
const API = `${ORIGIN}/api/data/v9.0`;
const SPELLINGS = {
  'cast to its type': (table, id) => `${API}/EntityDefinitions(${table})/Attributes(${id})${CASTED}`,
  'cast before its key': (table, id) => `${API}/EntityDefinitions(LogicalName='${TICKET}')/Attributes${CASTED}(${id})`,
  'relative to the service': (table, id) => `EntityDefinitions(${table})/Attributes(${id})`,
  'relative, the column alone': (table, id) => `Attributes(${id})`,
  'with the name of the key': (table, id) => `${API}/EntityDefinitions(MetadataId=${table})/Attributes(MetadataId=${id})${CASTED}`,
  'percent-encoded': (table, id) => `${API}/EntityDefinitions%28LogicalName%3D%27${TICKET}%27%29/Attributes%28%7B${id}%7D%29`,
  'in another case, with a slash at the end': (table, id) => `${API}/entitydefinitions(${table})/attributes(${id.toUpperCase()})/`,
};
test('a column\'s address names it in every spelling, in the parts of one request and on its own; one that names another thing stops the build', async () => {
  const columns = ['contoso_size', 'contoso_weight'].map((schemaName) => ({ schemaName, displayName: schemaName, type: 'Integer' }));
  const inBatch = async (spell) => {
    const env = await modelEnv();
    const at = () => env.org.metadata.tables.get(TICKET);
    env.on('POST', (where) => where === '/$batch', async (req) => {
      const res = await env.org.request(req);
      const id = (name) => at().Attributes.get(name).MetadataId;
      return { ...res, body: res.body.replace(/^(OData-EntityId|Location): (.*)\r?$/gim, (_, name, value) => `${name}: ${spell(at().MetadataId, value.includes(id('contoso_size')) ? id('contoso_size') : id('contoso_weight'), value.includes(id('contoso_size')) ? 'contoso_size' : 'contoso_weight')}`) };
    });
    return { run: await phase(env, modelSpec(columns), { inlineColumns: true }), ids: columns.map((c) => at().Attributes.get(c.schemaName).MetadataId) };
  };
  const byName = (name) => `${API}/EntityDefinitions(LogicalName='${TICKET}')/Attributes(LogicalName='${name}')`;
  for (const [what, spell] of Object.entries({ ...SPELLINGS, 'by its name': (table, id, name) => byName(name) })) {
    const { run, ids } = await inBatch(spell);
    assert.equal(run.error, null, `together, ${what}: ${run.error && run.error.message}`);
    assert.deepEqual(run.result.columns[TICKET].map((c) => c.metadataId), ids, what);
  }
  for (const [what, spell, why] of [
    ['another column\'s name', () => byName('contoso_size'), /does not name column contoso_weight \(it states the name of another thing \(contoso_size\)\)/],
    ['another id, cast', (table) => `${API}/EntityDefinitions(${table})/Attributes(${ID(9)})${CASTED}`, new RegExp(`the answer states id ${ID(9)} for column contoso_size`)],
    ['the table alone', (table) => `${API}/EntityDefinitions(${table})`, /it states an id that is not one/],
  ]) assert.match(String((await inBatch(spell)).run.error), why, what);

  const sdkRefuses = [];
  for (const [what, spell] of Object.entries(SPELLINGS)) {
    const { env, run } = await answering(KINDS.column, (res, { own }) => header(res, spell(ID(5), own)));
    // The SDK itself takes some spellings of a create's header for no proof of it, as before.
    if (run.error) { sdkRefuses.push(what); assert.match(run.error.message, /was not proven/, what); continue; }
    assert.equal(run.result.columns[TICKET][0].metadataId, KINDS.column.id(env), what);
  }
  assert.deepEqual(sdkRefuses, ['cast before its key', 'relative, the column alone']);
  const both = await answering(KINDS.column, (res) => ({ ...res, headers: { ...res.headers, Location: byName('contoso_rating') } }));
  assert.match(String(both.run.error), /was not proven/, 'the SDK refuses it, as before; the check here does not');
  const other = await answering(KINDS.column, (res) => ({ ...res, headers: { ...res.headers, Location: byName('contoso_size') } }));
  assertStopped(other.run, KINDS.column, 'another column\'s name', /it states the name of another thing \(contoso_size\)/);
});

test('a part of the answer whose body states an id that is no text stops the build; one whose body states none is named by the read', async () => {
  const columns = ['contoso_size', 'contoso_weight'].map((schemaName) => ({ schemaName, displayName: schemaName, type: 'Integer' }));
  for (const [body, why] of [[{ MetadataId: 42 }, /does not name column contoso_size \(it states an id that is not one\)/], [{ MetadataId: null }, /it states an id that is not one/], [{ LogicalName: 'contoso_size' }, null]]) {
    const env = await modelEnv();
    env.on('POST', (where) => where === '/$batch', async (req) => {
      const res = await env.org.request(req);
      return { ...res, body: res.body.replace(/HTTP\/1\.1 204 No Content[\s\S]*?(?=\r\n--changesetresponse)/, `HTTP/1.1 201 Created\r\nContent-Type: application/json; odata.metadata=minimal\r\nOData-Version: 4.0\r\n\r\n${JSON.stringify(body)}`) };
    });
    const run = await phase(env, modelSpec(columns), { inlineColumns: true });
    if (why) assert.match(String(run.error), why); else assert.equal(run.error, null, run.error && run.error.message);
  }
});

test('columns read after their one request with their ids in braces are the columns, as before', async () => {
  const columns = ['contoso_size', 'contoso_weight'].map((schemaName) => ({ schemaName, displayName: schemaName, type: 'Integer' }));
  const env = await modelEnv();
  env.on('GET', (where) => /\/Attributes\?\$select=MetadataId,LogicalName$/.test(where), async (req) => { const res = await env.org.request(req); const body = JSON.parse(res.body); return { ...res, body: JSON.stringify({ ...body, value: body.value.map((r) => ({ ...r, MetadataId: `{${r.MetadataId}}` })) }) }; });
  const run = await phase(env, modelSpec(columns), { inlineColumns: true });
  assert.equal(run.error, null, run.error && run.error.message);
  assert.deepEqual(run.result.columns[TICKET].map((c) => c.metadataId), columns.map((c) => env.org.metadata.tables.get(TICKET).Attributes.get(c.schemaName).MetadataId));
});

// An ordinary retry finds what the first attempt made by its name, and the same read states its id: no request is made for it.
test('a later attempt of the run stops when a table, a column or a relationship it finds by name has another id than it was made with', async () => {
  const spec = () => modelSpec([RATING], { relationships: [PARENTED] });
  const reads = {
    [`table ${TICKET}`]: [(where) => where.startsWith(`/EntityDefinitions(LogicalName='${TICKET}')?`), (body, id) => ({ ...body, MetadataId: id })],
    [`column ${TICKET}.contoso_rating`]: [isColumnList, (body, id) => ({ ...body, value: body.value.map((r) => (r.LogicalName === 'contoso_rating' ? { ...r, MetadataId: id } : r)) })],
    'relationship contoso_parent_ticket': [(where) => where.startsWith('/EntityDefinitions(LogicalName=\'contoso_parent\')/OneToManyRelationships?'), (body, id) => ({ ...body, value: body.value.map((r) => (r.SchemaName === 'contoso_parent_ticket' ? { ...r, MetadataId: id } : r)) })],
  };
  for (const [what, [matches, change]] of Object.entries(reads)) {
    for (const [id, sameRun, stops] of [[ID(9), true, true], [NIL, true, true], [undefined, true, false], [null, false, false], [ID(9), false, false]]) {
      const env = await modelEnv();
      const first = await phase(env, spec());
      assert.equal(first.error, null, first.error && first.error.stack);
      env.on('GET', matches, async (req) => { const res = await env.org.request(req); return { ...res, body: JSON.stringify(change(JSON.parse(res.body), id)) }; });
      const again = await phase(env, spec(), sameRun ? { createdTables: first.createdTables } : {});
      if (!stops) { assert.equal(again.error, null, `${what} ${id}: ${again.error && again.error.message}`); continue; }
      assert.match(String(again.error && again.error.message), new RegExp(`${what.replace(/\./g, '\\.')} was found by its name, and the id it reads back with \\(${id}\\) is not the one already found for it`), what);
      assert.equal(runStopped(again.createdTables), true, what);
      assert.deepEqual(again.wire.filter((r) => r.method !== 'GET').map((r) => r.path).filter((p) => p !== '/controlconfigurations'), [], `${what}: nothing is made`);
    }
  }
});

test('a stop names what was created, and a name that reads as "it is there already" does not turn it into a reuse', async () => {
  const nameless = (res) => header(res, res.headers['odata-entityid'].replace(/\([^()]*\)$/, `(${NIL})`));
  const stops = async (is, spec, target) => {
    const env = await modelEnv();
    env.on('POST', is, async (req) => nameless(await env.org.request(req)));
    const run = await phase(env, spec);
    assert.match(String(run.error && run.error.message), new RegExp(`the create of ${target} was answered as done, but the answer does not name what it made`));
    assert.equal(run.events.filter((e) => e.status === 'skip').length, 0, 'nothing is reused');
  };
  await stops((where) => where === '/EntityDefinitions', { ...modelSpec([]), entities: [table('contoso_duplicate', 'Duplicate')] }, 'table contoso_duplicate');
  await stops(KINDS.column.is, modelSpec([{ schemaName: 'contoso_duplicate_size', displayName: 'Size', type: 'Integer' }]), 'column contoso_ticket.contoso_duplicate_size');
  await stops(KINDS.relationship.is, modelSpec([], { relationships: [{ ...PARENTED, schemaName: 'contoso_duplicate_link' }] }), 'relationship contoso_duplicate_link');
});

test('the stop of a table names the name column\'s length as what a re-run leaves, and a re-run does leave it', async () => {
  for (const length of [212, undefined]) {
    const env = await modelEnv();
    const spec = modelSpec([], { required: true });
    if (length) spec.entities[1].primaryAttribute.maxLength = length;
    let bad = true;
    env.on('POST', KINDS.table.is, async (req) => { const res = await env.org.request(req); return bad ? header(res, `${ORIGIN}/api/data/v9.0/EntityDefinitions(${NIL})`) : res; });
    const { error } = await phase(env, spec);
    assert.match(String(error && error.message), /Run the build again: it looks for it by name before it creates anything/);
    if (!length) { assert.doesNotMatch(error.message, /length/); continue; }
    assert.match(error.message, /It does not finish the name column: the spec asks for a length of 212, which may not have been applied .*so check the maximum length of contoso_name in Maker and set it to 212 there/);
    bad = false;
    const again = await phase(env, spec);
    assert.equal(again.error, null, again.error && again.error.stack);
    assert.deepEqual(again.wire.filter((r) => r.method === 'PUT').map((r) => bodyOf(r).MaxLength).filter((n) => n === 212), [], 'the length is not set by the re-run');
    assert.ok(again.events.some((e) => e.status === 'skip' && /^primary column length contoso_ticket\.contoso_name/.test(e.label)), 'which says that it keeps it');
  }
});

test('a session of the engine\'s that does not show the create\'s answer is not trusted without it', async () => {
  const env = await modelEnv();
  // A wrapper that hands on the SDK's own arguments only.
  const sdk = new Proxy({}, { get: (_, key) => (key === 'createTable' ? (options) => env.sdk.createTable(options) : env.sdk[key]) });
  const run = await phase(env, modelSpec([]), { sdk });
  assert.match(String(run.error && run.error.message), /the create of table contoso_parent was answered as done, but the answer does not name what it made \(it was not seen\)/);
});

test('a whole build whose table create names no usable id is not run again: one create', async () => {
  const org = createLifecycleOrg();
  const original = org.request;
  let creates = 0;
  org.request = async (req) => {
    const res = await original(req);
    if (req.method !== 'POST' || !/\/EntityDefinitions$/.test(req.url)) return res;
    creates += 1;
    return header(res, res.headers['odata-entityid'].replace(/\([^()]*\)$/, `(${NIL})`));
  };
  const harness = createLifecycleHarness(org, makeTempDir('returned-ids-build-'));
  const spec = { schemaVersion: 2, solution: { uniqueName: SOLUTION, displayName: 'Ids', publisherPrefix: 'contoso' }, app: { name: 'Ids' }, entities: [table(TICKET, 'Ticket')],
    appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: TICKET, title: 'Tickets' }] }] }] } };
  const step = await harness.measure(() => harness.build(spec, { publish: false, sampleData: false, verify: false }));
  const said = step.error ? step.error.message : JSON.stringify(step.value.result);
  assert.match(said, /does not name what it made/);
  assert.equal(creates, 1);
});

// ---- A sound build is unchanged -------------------------------------------------------------------------------------------------------------------------------
// One build of every kind of create, made with its answers heard and made as it was before they were (a facade that shows no request port has nothing
// to hear): every request with its headers and body, every member the SDK reads of the client, every wait, warning, step and result, as they came. The
// ids are seeded, so nothing is cleaned before it is compared.
async function trail({ heard, alter = (sdk) => sdk, columns = [RATING, CUSTOMER] }) {
  reseed();
  const reads = [];
  const env = await modelEnv({ wrapClient: (client) => new Proxy(client, { get(target, key) { reads.push(String(key)); return Reflect.get(target, key, target); } }) });
  const plain = new Proxy({}, { get: (_, key) => (key === REQUEST_PORT ? undefined : env.sdk[key]) });
  const from = reads.length;
  const { createdTables, error, ...run } = await phase(env, modelSpec(columns, { required: true, relationships: [PARENTED] }), { sdk: alter(heard ? env.sdk : plain, env) });
  assert.equal(error, null, error && error.stack);
  return { ...run, created: [...createdTables], reads: reads.slice(from) };
}
const difference = (a, b) => { try { assert.deepEqual(a, b); return null; } catch (e) { return e; } };

test('a sound build sends, reads, waits for, says and answers exactly what it did before its answers were checked', async () => {
  const base = await trail({ heard: false });
  const candidate = await trail({ heard: true });
  // The one difference is the id a column is reported with: the SDK alone takes the first id of the answer's header, the table's.
  const column = base.result.columns[TICKET].find((c) => c.schemaName === 'contoso_rating');
  assert.equal(column.metadataId, base.result.entities[TICKET].metadataId);
  column.metadataId = candidate.result.columns[TICKET].find((c) => c.schemaName === 'contoso_rating').metadataId;
  assert.notEqual(column.metadataId, base.result.entities[TICKET].metadataId);
  assert.deepEqual(candidate, base);
  assert.ok(base.wire.length > 10 && base.reads.length > base.wire.length, 'the comparison holds the whole build');
  // The comparison sees one request more, and one id changed.
  const extra = await trail({ heard: true, alter: (sdk, env) => new Proxy({}, { get: (_, key) => (key === 'createRelationship' ? async (...args) => { await env.sdk.dataverse.get('/WhoAmI'); return sdk.createRelationship(...args); } : sdk[key]) }) });
  assert.ok(difference(extra, base), 'one more GET is a difference');
  const altered = await trail({ heard: true, alter: (sdk) => new Proxy({}, { get: (_, key) => (key === 'createColumn' ? async (...args) => ({ ...(await sdk.createColumn(...args)), metadataId: ID(5) }) : sdk[key]) }) });
  assert.ok(difference(altered, base), 'another id is a difference');
});

test('what a create was answered with adds no read to a later attempt of the same run', async () => {
  reseed();
  const env = await modelEnv();
  const spec = modelSpec([RATING, CUSTOMER], { relationships: [PARENTED] });
  const first = await phase(env, spec);
  assert.equal(first.error, null, first.error && first.error.stack);
  const again = await phase(env, spec, { createdTables: first.createdTables });
  const fresh = await phase(env, spec);
  assert.equal(again.error, null, again.error && again.error.stack);
  assert.deepEqual(again.wire.map((r) => `${r.method} ${r.path}`), fresh.wire.map((r) => `${r.method} ${r.path}`));
});
