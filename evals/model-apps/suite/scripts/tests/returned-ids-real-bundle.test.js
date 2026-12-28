'use strict'; // @test area=build layer=root kind=behaviour
// The ids a create is answered with are checked before anything uses them. A create that ran and names no usable id for what it made is not a
// failed send, so the build neither sends it again nor goes on with what it was told: it stops before a child row is bound, before a dependent
// write, and before it says that anything was created. Every case runs the phase over the REAL vendored SDK, and gives the bad answer where the
// service gives it, so what is checked is the answer as it came and not what the SDK made of it.
const test = require('node:test');
const assert = require('node:assert/strict');

const { makeTempDir } = require('./helpers/temp-dirs.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { makeRunner, provisionSampleData } = require('../../../../../plugins/model-apps/scripts/host/entity-provision.js');
const { sampleInsertStep } = require('../../../../../plugins/model-apps/engine/transport/insert-outcome.js');

const ORIGIN = 'https://contoso.crm.dynamics.com';
const NIL = '00000000-0000-0000-0000-000000000000';
const ID = (n) => `abcdef00-0000-4000-8000-${String(n).padStart(12, '0')}`;

// ---- Sample rows ------------------------------------------------------------------------------------------------------------------------------------------
// Tickets, which may name a parent ticket (so they are inserted in waves), and notes, each bound to a ticket.
const table = (schemaName, displayName) => ({ schemaName, displayName, pluralName: `${displayName}s`, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] });
const under = (referenced, referencing, lookup) => ({ type: 'OneToMany', referenced, referencing, lookup: { schemaName: lookup, displayName: 'Ticket' } });
const row = (name, parent) => ({ contoso_name: name, ...(parent ? { $parent: { entity: 'contoso_ticket', match: { contoso_name: parent } } } : {}) });
const SAMPLE_MODEL = { entities: { contoso_ticket: { logicalName: 'contoso_ticket', entitySetName: 'contoso_tickets' }, contoso_note: { logicalName: 'contoso_note', entitySetName: 'contoso_notes' } }, statusReasonValues: {} };

// A client over an environment that holds `stored` tickets (`[name, id]`), whose CreateMultiple answers `ids(set, count, n)` for the n-th insert.
function sampleClient({ stored = [], ids }) {
  const inserts = [];
  const refuse = async () => { throw new Error('the seeding phase sends no such request'); };
  const client = {
    get: async (url) => {
      const at = decodeURIComponent(url);
      const named = /EntityDefinitions\(LogicalName='([^']+)'\)/.exec(at);
      if (named) return { status: 200, headers: {}, body: { EntitySetName: `${named[1]}s`, PrimaryIdAttribute: `${named[1]}id` } };
      return { status: 200, headers: {}, body: { value: /\/contoso_tickets\?/.test(at) ? stored.map(([contoso_name, contoso_ticketid]) => ({ contoso_name, contoso_ticketid })) : [] } };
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

test('two rows the lookup found under one id, or one under the empty id, stop the build although nothing was inserted', async () => {
  assertRowsNotProved(await seed({ tickets: [row('Alpha'), row('Beta')], notes: [row('N1', 'Alpha')], stored: [['Alpha', ID(1)], ['Beta', ID(1)]], ids: () => [] }), [], 'one id for two');
  assertRowsNotProved(await seed({ tickets: [row('Alpha')], notes: [row('N1', 'Alpha')], stored: [['Alpha', NIL]], ids: () => [] }), [], 'the empty id');
});

test('an SDK that shows nothing of its requests is held to the ids it returns: text that is no id stops the build', async () => {
  const answering = (ids) => ({ withTransport() { return this; }, seedRecordGraph: async (groups) => ({ createdIds: { [groups[0].entityLogical]: ids } }) });
  assertRowsNotProved(await seed({ tickets: [row('Alpha')], sdk: answering(['row-1']) }), [], 'text');
  assert.deepEqual((await seed({ tickets: [row('Alpha')], sdk: answering([ID(1)]) })).records, { contoso_ticket: [ID(1)] });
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

test('rows with no key each need an id of their own', async () => {
  const { sdk } = await sampleSdk({ ids: () => [ID(1), ID(1)] });
  const step = sampleInsertStep(sdk, { table: 'contoso_ticket', rowNames: ['Alpha', 'Beta'] });
  const records = ['Alpha', 'Beta'].map((contoso_name) => ({ body: { contoso_name }, binds: [] }));
  await assert.rejects(step.insert({ entityLogical: 'contoso_ticket', records }, { createdIds: {} }, [0, 1]), (e) => e.code === 'SAMPLE_DATA_OUTCOME_UNKNOWN');
});
