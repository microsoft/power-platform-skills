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
    // The views of a table that is not there are an error, not an empty list (live-verified).
    const viewsOf = sent.method === 'GET' && url.includes('/savedqueries') && [...url.matchAll(/returnedtypecode eq '(\w+)'/g)].map((m) => m[1]).find((name) => !org.metadata.tables.has(name));
    if (viewsOf) return { status: 400, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80041102', message: `The entity with a name = '${viewsOf}' was not found in the MetadataCache.` } }) };
    if (sent.method === 'POST' && url.endsWith('/EntityDefinitions')) {
      const body = JSON.parse(String(sent.body));
      return request({ ...sent, body: JSON.stringify({ EntitySetName: collectionNameOf(body.SchemaName), ...body }) });
    }
    return request(sent);
  };
  const harness = createLifecycleHarness(org, makeTempDir('collection-names-'));
  const build = async (spec, options = {}) => {
    Object.assign(seen, { lists: [], writes: [] });
    const { result, warnings } = await harness.build(spec, { verify: false, sampleData: false, ...options }).catch((error) => ({ result: { ok: false, code: error.code, error: error.message }, warnings: error.warningsOfBuild ?? [] }));
    assert.ok(result.ok || result.code === 'collection-name-taken', result.error);
    assert.deepEqual(result.ok ? [] : warnings, [], 'a stop before the first write has nothing that waits for a publish, and says no more than why it stopped');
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
  assert.match(stopped.error, /table 'contoso_Visit' has the collection name.*creation times are missing or equal, so it can not be told which.*Build without sample rows/);
  assert.match(plain.warnings[0], /creation times are missing or equal/);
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
  assert.deepEqual([older.ok, older.writes, older.warnings, rows()], [false, [], [], [['Apollo', true]]], 'nothing says that the build goes on');
  assert.match(older.error, /table 'contoso_Box' has the collection name.*That is 'contoso_Visit' here\..*Build without sample rows/);
});

// The tables the app 'Desk' holds, by name.
const layerOfDesk = (org) => [...org.rowsOf('appmodules').values()].find((r) => r.data.name === 'Desk')?.data.appmoduleidunique;
const tablesOfDesk = (org) => [...org.rowsOf('appmodulecomponents').values()].filter((r) => r.data.componenttype === 1 && r.data._appmoduleidunique_value === layerOfDesk(org))
  .map((r) => [...org.metadata.tables.values()].find((t) => t.MetadataId.toLowerCase() === r.data.objectid.toLowerCase())?.LogicalName).sort();
test('an app is given the older table of a name by its own type, a new app and one that is there: never the other table', async () => {
  const { org, build, setOf } = organization();
  const earlier = specOf(['contoso_Visit', 'contoso_Box', 'contoso_Crate']);
  earlier.app.name = 'Stock';
  await build(earlier);
  Object.assign(setOf('contoso_visit'), { CreatedOn: '2026-12-30T00:00:00Z' });
  Object.assign(setOf('contoso_crate'), { CreatedOn: '2026-12-30T00:00:00Z' });
  Object.assign(setOf('contoso_box'), { EntitySetName: 'contoso_visits', CreatedOn: '2027-01-01T00:00:00Z' });
  assert.deepEqual(tablesOfDesk(org), []);
  for (const [app, expected] of [[{}, ['contoso_visit']], [{ tables: ['contoso_crate'] }, ['contoso_crate', 'contoso_visit']]]) {
    const spec = specOf(['contoso_Visit', 'contoso_Crate']);
    Object.assign(spec.app, app);
    const built = await build(spec);
    assert.deepEqual([built.ok, built.warnings.length, tablesOfDesk(org)], [true, 1, expected], built.error);
  }
  // The app is there, and its hidden table and one of its navigation get a newer table of their name.
  setOf('contoso_box').EntitySetName = 'contoso_crates';
  const spec = specOf(['contoso_Visit', 'contoso_Crate']);
  spec.appShell.areas[0].groups[0].subAreas.push({ entity: 'contoso_crate', title: 'Second' });
  for (const row of [...org.rowsOf('appmodulecomponents').values()]) if (row.data.objectid.toLowerCase() === setOf('contoso_crate').MetadataId.toLowerCase()) org.rowsOf('appmodulecomponents').delete(row.id);
  const again = await build(spec);
  assert.deepEqual([again.ok, tablesOfDesk(org)], [true, ['contoso_crate', 'contoso_visit']], again.error);
});

test('a table of the app the spec does not declare is asked about too; its own type that can not be read stops the run', async () => {
  const two = [['contoso_box', 'contoso_boxes', '2026-01-01T00:00:00Z'], ['contoso_case', 'contoso_boxes', '2026-01-02T00:00:00Z']];
  const spec = specOf(['contoso_Crate']);
  spec.app.tables = ['contoso_box', 'account'];
  const asked = [];
  const run = (definition) => {
    const slot = { rewrite: 'of an attempt before' };
    const provision = { [Symbol.for('power-platform-skills.model-apps.refused-writes')]: slot, dataverse: { get: async (url) => { asked.push(decodeURIComponent(url)); return url.includes('(LogicalName=') ? definition : { status: 200, body: { value: two.map(([LogicalName, EntitySetName, CreatedOn]) => ({ LogicalName, EntitySetName, CreatedOn })) } }; } } };
    return checkCollectionNames({ spec, makesTables: true, addsRows: false, writesApp: true, provision, sessions: [provision] }).then(() => slot.rewrite, (error) => ({ error, left: slot.rewrite }));
  };
  const id = 'AAAAAAAA-0000-4000-8000-000000000001';
  const rewrite = await run({ status: 200, body: { MetadataId: id, PrimaryIdAttribute: 'contoso_boxid' } });
  assert.match(asked[0], /LogicalName eq 'contoso_box' .*EntitySetName eq 'contoso_boxes'/);
  assert.doesNotMatch(asked[0], /account/);
  const byName = { '@odata.id': `contoso_boxes(${id.toLowerCase()})` };
  const byType = { '@odata.type': 'Microsoft.Dynamics.CRM.contoso_box', contoso_boxid: id };
  const form = { '@odata.type': 'Microsoft.Dynamics.CRM.systemform', formid: id };
  assert.deepEqual(rewrite('post', ['https://contoso.crm.dynamics.com/api/data/v9.0/AddAppComponents', { AppId: 'a', Components: [byName, form] }, { headers: {} }])[1].Components, [byType, form]);
  const part = (component) => `POST https://contoso.crm.dynamics.com/api/data/v9.0/AddAppComponents HTTP/1.1\r\n\r\n${JSON.stringify({ AppId: 'a', Components: [component, form] })}\r\n`;
  assert.equal(rewrite('postRaw', ['https://contoso.crm.dynamics.com/api/data/v9.0/$batch', part(byName)])[1], part(byType));
  const other = ['https://contoso.crm.dynamics.com/api/data/v9.0/contoso_boxes', byName];
  assert.equal(rewrite('post', other), other, 'another request stays as it is');
  const unread = await run({ status: 503 });
  assert.match(unread.error.message, /'contoso_box' shares its collection name with 'contoso_case'.*HTTP 503.*Nothing was written/s);
  assert.equal(unread.left, null);
});

// The words alone, over a list of tables as Dataverse answers it: [logical name, collection name, when it was made].
const checked = async (rows, run) => {
  const warnings = [];
  const provision = { dataverse: { get: async () => ({ status: 200, body: { value: rows.map(([LogicalName, EntitySetName, CreatedOn]) => ({ LogicalName, EntitySetName, CreatedOn })) } }) } };
  const error = await checkCollectionNames({ makesTables: true, addsRows: true, provision, warn: (text) => warnings.push(text), ...run }).then(() => null, (thrown) => thrown.message);
  return { error, warnings };
};
test('of three tables with one name the newest is named; a table without a collection name shares none', async () => {
  const three = [['contoso_box', 'contoso_boxes', '2026-01-01T00:00:00Z'], ['contoso_case', 'contoso_boxes', '2026-01-02T00:00:00Z'], ['contoso_crate', 'contoso_boxes', '2026-01-03T00:00:00Z']];
  assert.match((await checked(three, { spec: specOf(['contoso_Box'], ROWS('contoso_Box')) })).error, /and so has table 'contoso_crate'/);
  assert.match((await checked(three, { spec: specOf(['contoso_Boxe']) })).error, /'contoso_boxes', which table 'contoso_crate' has/);
  const nameless = [['contoso_box', '', '2026-01-01T00:00:00Z'], ['contoso_case', '', '2026-01-02T00:00:00Z'], ['contoso_crate', null, '2026-01-03T00:00:00Z']];
  assert.deepEqual(await checked(nameless, { spec: specOf(['contoso_Box', 'contoso_Case'], ROWS('contoso_Box')) }), { error: null, warnings: [] });
});

test('adding rows alone speaks of nothing else, and a table that should be there is not given another name', async () => {
  const two = [['contoso_box', 'contoso_boxes', '2026-01-01T00:00:00Z'], ['contoso_case', 'contoso_boxes', '2026-01-02T00:00:00Z']];
  const alone = { makesTables: false, alone: true };
  const older = await checked(two, { spec: specOf(['contoso_Box'], ROWS('contoso_Box')), ...alone });
  const newest = await checked(two, { spec: specOf(['contoso_Case'], ROWS('contoso_Case')), ...alone });
  assert.match(older.error, /Take the rows of 'contoso_Box' out of sampleData and add the others again\./);
  assert.deepEqual([newest.error, newest.warnings.length], [null, 1]);
  for (const text of [older.error, newest.warnings[0]]) assert.doesNotMatch(text, /--sample-data|[Bb]uild/);
  const absent = specOf(['contoso_Boxe']);
  absent.entities[0].existing = true;
  const { error } = await checked(two, { spec: absent });
  assert.match(error, /marks 'contoso_Boxe' as existing, but it is not in this environment/);
  assert.doesNotMatch(error, /another schemaName/);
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
