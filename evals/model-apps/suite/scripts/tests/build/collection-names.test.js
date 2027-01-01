'use strict'; // @test area=build layer=unit kind=behaviour
// Two tables with one collection name: Dataverse makes the second without an error, and the address of the rows then leads to the newest one
// (live-verified). A build looks before its first write, stops where it would bring that about or add rows by such an address, and its advice works.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { migrateAppSpec, validateAppSpec } = require('../../../../../../plugins/model-apps/engine/contract/app-spec.js');
const { collectionNameOf, isVerified } = require('../../../../../../plugins/model-apps/engine/contract/collection-name.js');
const { checkCollectionNames } = require('../../../../../../plugins/model-apps/engine/features/tables/collection-names.js');
const { entitiesProvisionRun } = require('../../../../../../plugins/model-apps/engine/features/tables/entities-provision.js');
const { entitiesProvisionPorts } = require('../../../../../../plugins/model-apps/scripts/host/entities-provision-node.js');
const { addSampleDataOnEngine } = require('../../../../../../plugins/model-apps/scripts/host/sample-data-run.js');

const table = (schemaName) => ({ schemaName, displayName: schemaName.slice(8), pluralName: `${schemaName.slice(8)} list`, primaryAttribute: { schemaName: 'contoso_Name', displayName: 'Name' }, columns: [] });
const specOf = (names, sampleData = {}) => migrateAppSpec({
  schemaVersion: 1, languageCode: 1033, solution: { uniqueName: 'ContosoDesk', displayName: 'Contoso Desk', publisherPrefix: 'contoso' }, app: { name: 'Desk' },
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: names[0].toLowerCase(), title: 'First' }] }] }] }, entities: names.map(table), sampleData,
});
const ROWS = (name) => ({ [name]: [{ contoso_name: 'Apollo' }] });
const API = '/api/data/v9.0';

// The offline organization with the names Dataverse gives. `lists` are the reads of collection names, `writes` what was sent.
function organization() {
  const org = createLifecycleOrg({});
  const request = org.request.bind(org);
  const seen = { lists: [], writes: [], answer: null };
  org.request = async (sent) => {
    const url = decodeURIComponent(sent.url);
    if (sent.method !== 'GET') seen.writes.push(`${sent.method} ${url.split(API)[1]}`);
    if (sent.method === 'GET' && url.includes('/EntityDefinitions?$select=LogicalName,EntitySetName,CreatedOn&')) {
      seen.lists.push(url.split('$filter=')[1]);
      if (seen.answer) return seen.answer(() => request(sent));
    }
    if (sent.method === 'POST' && url.endsWith('/EntityDefinitions')) {
      const body = JSON.parse(String(sent.body));
      return request({ ...sent, body: JSON.stringify({ EntitySetName: collectionNameOf(body.SchemaName), ...body }) });
    }
    return request(sent);
  };
  const harness = createLifecycleHarness(org, makeTempDir('collection-names-'));
  const build = async (spec, options = {}) => {
    Object.assign(seen, { lists: [], writes: [] });
    const { result, warnings } = await harness.build(spec, { verify: false, sampleData: false, ...options }).catch((error) => ({ result: { ok: false, code: error.code, error: error.message }, warnings: [] }));
    assert.ok(result.ok || result.code === 'collection-name-taken', result.error);
    return { ok: result.ok, error: String(result.error ?? ''), warnings: warnings.filter((w) => /collection name/.test(w)), lists: seen.lists, writes: seen.writes };
  };
  const setOf = (name) => org.metadata.tables.get(name);
  return { org, seen, build, setOf };
}

test('the name a new table gets, as it was measured; for a word nobody measured nothing is known', () => {
  for (const [name, set] of [['zb4_thing', 'zb4_things'], ['zb4_Category', 'zb4_categories'], ['zb4_day', 'zb4_daies'], ['zb4_box', 'zb4_boxes'], ['zb4_status', 'zb4_statuses'], ['zb4_class', 'zb4_classes'], ['zb4_branch', 'zb4_branchs'], ['zb4_quiz', 'zb4_quizs'], ['zb4_MixedCase', 'zb4_mixedcases'], ['zb4_plan2', 'zb4_plan2s'], ['zb4_hero', 'zb4_heros'], ['zb4_analysis', 'zb4_analysises'], ['zb4_movie', 'zb4_movies'], ['zb4_grandchild', 'zb4_grandchildren']]) {
    assert.deepEqual([collectionNameOf(name), isVerified(name)], [set, true], name);
  }
  assert.deepEqual(['contoso_mouse', 'contoso_ox'].map(isVerified), [false, false]);
});

test('two tables of a spec with one name are a warning of every check of the spec but a teardown\'s', () => {
  const warned = (names, profile) => { const said = validateAppSpec(specOf(names), { profile }); assert.deepEqual(said.errors, []); return said.warnings.filter((w) => /collection name/.test(w)); };
  assert.match(warned(['contoso_Box', 'contoso_Boxe'], 'deploy')[0], /^entities contoso_Box and contoso_Boxe: .*'contoso_boxes'/);
  assert.equal(warned(['contoso_Category', 'contoso_Box', 'contoso_Categorie'], 'plan').length, 1);
  assert.deepEqual([warned(['contoso_Box', 'contoso_Boxe'], 'structural'), warned(['contoso_Box', 'contoso_Visit'], 'deploy')], [[], []]);
});

test('one read before the first write, and it asks only for the tables of the spec; a build that makes no table and adds no row asks nothing', async () => {
  const { build } = organization();
  const first = await build(specOf(['contoso_Box', 'contoso_Visit']), { sampleData: true });
  assert.deepEqual([first.ok, first.warnings, first.lists], [true, [], ["LogicalName eq 'contoso_box' or LogicalName eq 'contoso_visit' or EntitySetName eq 'contoso_boxes' or EntitySetName eq 'contoso_visits'"]]);
  for (const run of [{ makesTables: false, addsRows: false }, { makesTables: false, addsRows: true }]) {
    await checkCollectionNames({ spec: specOf(['contoso_Box']), ...run, provision: { dataverse: { get: () => assert.fail('nothing is asked') } } });
  }
});

test('a table that would take the address of another one stops the build before it writes, and the build works when its advice is followed', async () => {
  const { build, setOf } = organization();
  // The app exists, and a table is added to it.
  assert.equal((await build(specOf(['contoso_Box']), { sampleData: true })).ok, true);
  const stopped = await build(specOf(['contoso_Box', 'contoso_Boxe']));
  assert.deepEqual([stopped.ok, stopped.writes], [false, []]);
  assert.match(stopped.error, /table 'contoso_Boxe' is not made yet.*'contoso_boxes', which table 'contoso_Box' has\. .*Give 'contoso_Boxe' another schemaName/);
  assert.equal(setOf('contoso_boxe'), undefined);
  const renamed = await build(specOf(['contoso_Box', 'contoso_Crate']), { sampleData: true });
  assert.deepEqual([renamed.ok, renamed.warnings, setOf('contoso_crate').EntitySetName], [true, [], 'contoso_crates']);
});

test('two new tables of one spec stop it in the same way', async () => {
  const { build } = organization();
  const stopped = await build(specOf(['contoso_Box', 'contoso_Boxe']));
  assert.deepEqual([stopped.ok, stopped.writes], [false, []]);
  assert.match(stopped.error, /'contoso_boxes', which table 'contoso_Box' of this spec would get too\./);
});

test('two tables that are there with one name, and nothing says which is newer: a build goes on with one warning, and one with rows for either stops before it looks for a row', async () => {
  const { build, setOf } = organization();
  assert.equal((await build(specOf(['contoso_Box', 'contoso_Visit']))).ok, true);
  setOf('contoso_visit').EntitySetName = 'contoso_boxes';
  const plain = await build(specOf(['contoso_Box', 'contoso_Visit']));
  assert.deepEqual([plain.ok, plain.warnings.length], [true, 1]);
  assert.match(plain.warnings[0], /table 'contoso_Box' has the collection name 'contoso_boxes', and so has table 'contoso_Visit'.*The build goes on/);
  const spec = specOf(['contoso_Box', 'contoso_Visit'], ROWS('contoso_Visit'));
  const stopped = await build(spec, { sampleData: true });
  assert.deepEqual([stopped.ok, stopped.writes], [false, []]);
  assert.match(stopped.error, /table 'contoso_Visit' has the collection name.*Build without sample rows/);
  assert.equal((await build(spec)).ok, true, 'without the rows, as it says');
  setOf('contoso_visit').CreatedOn = '2027-01-01T00:00:00Z';
  setOf('contoso_box').CreatedOn = null;
  assert.equal((await build(spec, { sampleData: true })).ok, false, 'one of them does not say when it was made');
});

test('the newer of two tables with one name takes its sample rows as before, also those that are there already, and the older one stops the build', async () => {
  const { org, build, setOf } = organization();
  // The offline organization leads an address to the first table it finds, so the newer one is made first here.
  const both = ['contoso_Visit', 'contoso_Box'];
  await build(specOf(both));
  Object.assign(setOf('contoso_box'), { CreatedOn: '2026-12-31T23:59:59Z' });
  Object.assign(setOf('contoso_visit'), { EntitySetName: 'contoso_boxes', CreatedOn: '2027-01-01T00:00:00Z' });
  const rows = () => [...org.rowsOf('contoso_boxes').values()].map((r) => [r.data.contoso_name, 'contoso_visitid' in r.data]);
  for (const added of [1, 0]) {
    const built = await build(specOf(both, ROWS('contoso_Visit')), { sampleData: true });
    assert.deepEqual([built.ok, built.warnings.length, built.writes.filter((w) => w.includes('/contoso_boxes')).length, rows()], [true, 1, added, [['Apollo', true]]]);
    assert.match(built.warnings[0], /The build goes on\. The newest is 'contoso_Visit', so sample rows can be added to that table and to no other/);
  }
  const older = await build(specOf(both, ROWS('contoso_Box')), { sampleData: true });
  assert.deepEqual([older.ok, older.writes, rows()], [false, [], [['Apollo', true]]]);
  assert.match(older.error, /table 'contoso_Box' has the collection name.*Build without sample rows/);
});

test('a name somebody chose: it is asked for by one read more', async () => {
  const { build, setOf } = organization();
  await build(specOf(['contoso_Box', 'contoso_Visit', 'contoso_Crate']));
  setOf('contoso_visit').EntitySetName = 'contoso_ours';
  setOf('contoso_crate').EntitySetName = 'contoso_ours';
  const again = await build(specOf(['contoso_Box', 'contoso_Visit']));
  assert.deepEqual([again.ok, again.lists.length, again.lists[1]], [true, 2, "EntitySetName eq 'contoso_ours'"]);
  assert.match(again.warnings[0], /'contoso_Visit'.*'contoso_ours'.*'contoso_crate'/);
});

test('a table whose name can only be guessed is never refused', async () => {
  const { org, build } = organization();
  await build(specOf(['contoso_Visit']));
  org.metadata.tables.get('contoso_visit').EntitySetName = 'contoso_mouses';
  assert.equal((await build(specOf(['contoso_Visit', 'contoso_Mouse']))).ok, true);
});

test('what can not be read, or is no whole list, is a warning, and the build goes on', async () => {
  for (const answer of [
    () => ({ statusCode: 500, headers: {}, body: { error: { code: '0x80040216', message: 'x' } } }), () => ({ statusCode: 200, headers: {}, body: {} }),
    () => ({ statusCode: 200, headers: {}, body: { value: [], '@odata.nextLink': 'https://contoso.crm.dynamics.com/next' } }), () => ({ statusCode: 200, headers: {}, body: { value: [{ LogicalName: 7, EntitySetName: 'x' }] } }),
    () => { throw new Error('socket hang up'); },
  ]) {
    const { seen, build } = organization();
    seen.answer = answer;
    const built = await build(specOf(['contoso_Box']));
    assert.deepEqual([built.ok, built.warnings.length], [true, 1]);
    assert.match(built.warnings[0], /^could not check whether another table/);
  }
  const cancelled = Object.assign(new Error('stopped'), { code: 'ABORT_ERR' });
  await assert.rejects(checkCollectionNames({ spec: specOf(['contoso_Box']), makesTables: true, addsRows: false, provision: { dataverse: { get: async () => { throw cancelled; } } } }), cancelled);
});

test('many tables are asked for forty conditions at a time', async () => {
  const asked = [];
  const names = Array.from({ length: 21 }, (_, i) => `contoso_T${i}e`);
  await checkCollectionNames({ spec: specOf(names), makesTables: true, addsRows: false, provision: { dataverse: { get: async (url) => { asked.push(decodeURIComponent(url).split(' or ').length); return { status: 200, body: { value: [] } }; } } } });
  assert.deepEqual(asked, [40, 2]);
});

test('provisioning a document and adding rows alone stop before the first write too', async () => {
  const taken = { dataverse: { get: async (url) => ({ status: 200, body: /EntityDefinitions\?/.test(url) ? { value: [{ LogicalName: 'contoso_box', EntitySetName: 'contoso_boxes' }, { LogicalName: 'contoso_case', EntitySetName: 'contoso_boxes' }] } : {} }) } };
  const calls = [];
  const core = Object.fromEntries(['provisionSolution', 'provisionDataModel', 'provisionSampleData'].map((name) => [name, async () => { calls.push(name); return { entities: {}, columns: {}, relationships: [], records: {} }; }]));
  const environment = entitiesProvisionPorts({ sdk: {}, provision: taken, warn: () => {} }, { ...core, checkLocalizedLabelLanguages: async () => {} });
  const document = { solution: { uniqueName: 'ContosoDesk', publisherPrefix: 'contoso' }, entities: [table('contoso_Boxe')] };
  await assert.rejects(entitiesProvisionRun({ environment }).provision({ document, sampleData: false }), { code: 'collection-name-taken' });
  assert.deepEqual(calls, []);
  const sdk = new Proxy({}, { get: (_, name) => (typeof name === 'string' ? () => assert.fail(`${name} is called`) : undefined) });
  await assert.rejects(addSampleDataOnEngine(specOf(['contoso_Box'], ROWS('contoso_Box')), { origin: 'https://contoso.crm.dynamics.com', sdk, provision: taken, dataModel: { entities: {} }, records: {}, emit: () => {}, line: () => {} }), { code: 'collection-name-taken' });
});
