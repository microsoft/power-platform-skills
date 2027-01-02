'use strict'; // @test area=engine-core layer=unit kind=behaviour
// entities.provision (folded from scripts/provision-entities.js) runs in a bare V8 realm with no Node (helpers/write-realm.js).
// The proof is AT THE PORT: in the realm, over in-memory port methods that answer the same texts, the operation calls the same methods with the same arguments in the same order and answers the
// same envelope as on Node under the `local` profile (full diagnostics); the `hosting` profile refuses it the same way on both sides
// (it is OFF there); and the run leaves nothing behind in the realm. What the command line sends for the same runs is pinned by
// scripts/tests/write-faults-*.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const { sameInRealmAsOnNode } = require('./helpers/write-realm.js');

// --- entities.provision ----------------------------------------------------------------------------------------------------
// The environment port of scripts/host/entities-provision-node.js, in memory: the language check, the solution, a data model that
// captured the one table and column, and the sample rows. The runner the run hands each phase is the engine's own (its functions do
// not cross as JSON, so the calls are compared by what else they carry).
const PROVISION_DOCUMENT = {
  solution: { uniqueName: 'ContosoSolution', publisherPrefix: 'cto' },
  entities: [{ schemaName: 'cto_ticket', displayName: 'Ticket', pluralName: 'Tickets', primaryAttribute: { schemaName: 'cto_name' }, columns: [{ schemaName: 'cto_code', type: 'Text' }] }],
  relationships: [],
  sampleData: { cto_ticket: [{ cto_name: 'One' }] },
};
// `rowCheck` is the port method only a run with sample rows without a key needs: a host that has none of it does every other run.
const provisionCase = (input, rowCheck = []) => ({
  op: 'entities.provision',
  input,
  methods: { environment: ['emit', 'checkLocalizedLabelLanguages', 'checkCollectionNames', ...rowCheck, 'provisionSolution', 'provisionDataModel', 'provisionSampleData'] },
  async: ['environment.checkLocalizedLabelLanguages', 'environment.checkCollectionNames', ...rowCheck.map((name) => `environment.${name}`), 'environment.provisionSolution', 'environment.provisionDataModel', 'environment.provisionSampleData'],
  answer: (port, name) => ({
    provisionDataModel: {
      entities: { cto_ticket: { logicalName: 'cto_ticket', entitySetName: 'cto_tickets', metadataId: '00000000-0000-4000-8000-000000000002' } },
      columns: { cto_ticket: [{ schemaName: 'cto_code', logicalName: 'cto_code', metadataId: '00000000-0000-4000-8000-000000000003' }] },
      relationships: [],
    },
    provisionSampleData: { records: { cto_ticket: ['00000000-0000-4000-8000-000000000005'] } },
  })[name],
});

test('entities.provision checks, then provisions the solution, the data model and the sample rows in the realm as on Node, in order', async () => {
  const { answer, calls } = await sameInRealmAsOnNode(provisionCase({ document: PROVISION_DOCUMENT, apply: true, sampleData: true, languageCode: 1033 }));
  assert.deepEqual(answer.result, {
    ok: true,
    solution: 'ContosoSolution',
    entities: [{ schemaName: 'cto_ticket', logicalName: 'cto_ticket', entitySetName: 'cto_tickets', metadataId: '00000000-0000-4000-8000-000000000002' }],
    columns: [{ table: 'cto_ticket', schemaName: 'cto_code', logicalName: 'cto_code', metadataId: '00000000-0000-4000-8000-000000000003' }],
    relationships: [],
    records: { cto_ticket: ['00000000-0000-4000-8000-000000000005'] },
  });
  assert.deepEqual(calls.map(([port, name]) => `${port}.${name}`), [
    'environment.checkLocalizedLabelLanguages', 'environment.checkCollectionNames', 'environment.provisionSolution', 'environment.provisionDataModel', 'environment.provisionSampleData',
  ]);
  assert.deepEqual(calls[1][3], { sampleData: true });
  assert.equal(calls[3][2].apply, true);
  assert.equal(calls[3][2].languageCode, 1033);
  assert.equal(calls[3][2].localizedLabelsChecked, true);
});

test('sample rows without a key ask the host which of them to add, before the solution; a host that cannot say is refused by the name of the method, with nothing called', async () => {
  const input = { document: { ...PROVISION_DOCUMENT, sampleData: { cto_ticket: [{ cto_code: 'T-1' }] } }, apply: true, sampleData: true };
  const asked = await sameInRealmAsOnNode(provisionCase(input, ['checkSampleRows']));
  assert.equal(asked.answer.ok, true, JSON.stringify(asked.answer.error));
  assert.deepEqual(asked.calls.slice(0, 4).map(([, name]) => name), ['checkLocalizedLabelLanguages', 'checkCollectionNames', 'checkSampleRows', 'provisionSolution']);
  const lacking = await sameInRealmAsOnNode(provisionCase(input));
  assert.equal(lacking.answer.error.code, 'CAPABILITY_UNAVAILABLE');
  assert.match(lacking.answer.error.message, /checkSampleRows/);
  assert.deepEqual(lacking.calls, []);
  // Without the sample data nothing is asked of it, whatever the rows are.
  assert.equal((await sameInRealmAsOnNode(provisionCase({ ...input, sampleData: false }))).answer.ok, true);
});

test('entities.provision plans a dry run, and refuses a document it cannot use, in the realm as on Node, calling no port', async () => {
  const dry = await sameInRealmAsOnNode(provisionCase({ document: PROVISION_DOCUMENT, apply: false, sampleData: true }));
  assert.deepEqual(dry.answer.result, { ok: true, dryRun: true, plan: ['solution ContosoSolution', 'table cto_ticket', 'column cto_ticket.cto_code (Text)', '1 record(s) -> cto_ticket'] });
  assert.deepEqual(dry.calls, []);
  const refused = await sameInRealmAsOnNode(provisionCase({ document: { entities: [] }, apply: true }));
  assert.equal(refused.answer.ok, false);
  assert.equal(refused.answer.error.code, 'INVALID_INPUT');
  assert.ok(refused.answer.error.details.errors.includes('solution is required and must be an object'));
  assert.deepEqual(refused.calls, []);
});
