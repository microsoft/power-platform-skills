'use strict'; // @test area=build layer=unit kind=behaviour
// Two tables with one collection name: Dataverse makes the second without an error, and the address of the rows then leads to the one or to the other
// (live-verified). A build looks before its first write, stops where it would bring that about or write by such an address, and its advice works.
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
  // `cut`: a run is killed right after the answer to this request, and nothing of it is sent any more.
  const seen = { lists: [], writes: [], answer: null, cut: null, isCut: false, refused: null };
  org.request = async (sent) => {
    if (seen.isCut) throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    if (seen.cut && sent.method !== 'GET' && seen.cut.test(decodeURIComponent(sent.url))) { const last = await request(sent); seen.isCut = true; return last; }
    const url = decodeURIComponent(sent.url);
    if (seen.refused && seen.refused.test(url)) return { statusCode: 403, headers: {}, body: '' };
    if (sent.method !== 'GET') seen.writes.push(`${sent.method} ${url.split(API)[1]}`);
    if (sent.method === 'GET' && url.includes('/EntityDefinitions?$select=LogicalName,EntitySetName,CreatedOn&')) {
      seen.lists.push(url.split('$filter=')[1]);
      if (seen.answer) return seen.answer(() => request(sent));
    }
    // The views of a table that is not there are an error, not an empty list (live-verified).
    const viewsOf = sent.method === 'GET' && url.includes('/savedqueries') && [...url.matchAll(/returnedtypecode eq '(\w+)'/g)].map((m) => m[1]).find((name) => !org.metadata.tables.has(name));
    if (viewsOf) return { status: 400, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80041102', message: `The entity with a name = '${viewsOf}' was not found in the MetadataCache.` } }) };
    // A site map keeps its unique name when its app is deleted (live-verified).
    const mapName = sent.method === 'POST' && url.endsWith('/sitemaps') && JSON.parse(String(sent.body)).sitemapnameunique;
    if (mapName && [...org.rowsOf('sitemaps').values()].some((row) => row.data.sitemapnameunique === mapName)) return { statusCode: 400, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: 'not recorded', message: `The name ${mapName} is already in use by an existing site map. Please delete the site map and try again.` } }) };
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
  const killedAfter = async (spec, cut) => {
    Object.assign(seen, { cut });
    await harness.build(spec, { verify: false, sampleData: false }).then(() => assert.fail('it was to be killed'), () => null);
    assert.ok(seen.isCut);
    Object.assign(seen, { cut: null, isCut: false });
  };
  const setOf = (name) => org.metadata.tables.get(name);
  return { org, seen, build, setOf, killedAfter };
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

test('two tables that are there with one name: a build of an app that holds its table goes on with one warning, and one with rows for either stops before it looks for a row', async () => {
  const { org, build, setOf } = organization();
  const both = ['contoso_Visit', 'contoso_Box'];
  assert.equal((await build(specOf(both))).ok, true);
  Object.assign(setOf('contoso_box'), { CreatedOn: '2026-12-31T23:59:59Z' });
  Object.assign(setOf('contoso_visit'), { EntitySetName: 'contoso_boxes', CreatedOn: '2027-01-01T00:00:00Z' });
  const plain = await build(specOf(both));
  assert.deepEqual([plain.ok, plain.warnings.length], [true, 1]);
  assert.match(plain.warnings[0], /table 'contoso_Visit' \(made 2027-01-01\) has the collection name 'contoso_boxes', and so has table 'contoso_Box' \(made 2026-12-31\)\..*The build goes on\. But rows that people add/);
  for (const filled of both) { // whichever was made last: each server answers with one of them, and not with the newer one alone
    const spec = specOf(both, ROWS(filled));
    const stopped = await build(spec, { sampleData: true });
    assert.deepEqual([stopped.ok, stopped.writes, stopped.warnings], [false, [], []]);
    assert.match(stopped.error, new RegExp(`table '${filled}' .*The sample rows of '${filled}' could be .*Build without sample rows`));
    assert.equal((await build(spec)).ok, true, 'without the rows, as it says');
  }
  assert.equal(org.rowsOf('contoso_boxes').size, 0);
});

// The tables the app 'Desk' holds, by name.
const layerOfDesk = (org) => [...org.rowsOf('appmodules').values()].find((r) => r.data.name === 'Desk')?.data.appmoduleidunique;
const tablesOfDesk = (org) => [...org.rowsOf('appmodulecomponents').values()].filter((r) => r.data.componenttype === 1 && r.data._appmoduleidunique_value === layerOfDesk(org))
  .map((r) => [...org.metadata.tables.values()].find((t) => t.MetadataId.toLowerCase() === r.data.objectid.toLowerCase())?.LogicalName).sort();
test('a table of a shared name is never put into an app: one the app holds is left out of the request, one it does not hold stops the build, and the way out ends green', async () => {
  const { org, build, setOf } = organization();
  const names = ['contoso_Visit', 'contoso_Box', 'contoso_Crate'];
  const earlier = specOf(names);
  earlier.app.name = 'Stock';
  await build(earlier);
  assert.equal((await build(specOf(['contoso_Visit', 'contoso_Crate']))).ok, true);
  assert.deepEqual(tablesOfDesk(org), ['contoso_visit']);
  Object.assign(setOf('contoso_visit'), { CreatedOn: '2026-12-30T00:00:00Z' });
  Object.assign(setOf('contoso_box'), { EntitySetName: 'contoso_visits', CreatedOn: '2027-01-01T00:00:00Z' });
  const again = await build(specOf(['contoso_Visit', 'contoso_Crate']));
  assert.deepEqual([again.ok, again.warnings.length, tablesOfDesk(org)], [true, 1, ['contoso_visit']], again.error);
  // A new app, and a table the app does not hold yet: hidden, and in the navigation.
  const fresh = specOf(['contoso_Visit']);
  fresh.app.name = 'Depot';
  const hidden = specOf(['contoso_Visit', 'contoso_Crate']);
  setOf('contoso_box').EntitySetName = 'contoso_crates';
  hidden.app.tables = ['contoso_crate'];
  const shown = specOf(['contoso_Visit', 'contoso_Crate']);
  shown.appShell.areas[0].groups[0].subAreas.push({ entity: 'contoso_crate', title: 'Second' });
  for (const spec of [hidden, shown]) {
    const stopped = await build(spec);
    assert.deepEqual([stopped.ok, stopped.writes], [false, []]);
    assert.match(stopped.error, /The app does not hold 'contoso_Crate' yet, .*Give 'contoso_Crate' another schemaName .*a new table is made, .*Or take it out of the navigation and of app\.tables\./);
  }
  // Each way, followed.
  const without = specOf(['contoso_Visit', 'contoso_Crate']);
  assert.equal((await build(without)).ok, true, 'taken out');
  for (const spec of [hidden, shown]) {
    const other = JSON.parse(JSON.stringify(spec).replaceAll('contoso_Crate', 'contoso_Case').replaceAll('contoso_crate', 'contoso_case'));
    assert.equal((await build(other)).ok, true, 'another schemaName');
  }
  assert.deepEqual(tablesOfDesk(org), ['contoso_case', 'contoso_visit']);
  setOf('contoso_box').EntitySetName = 'contoso_visits';
  const stopped = await build(fresh);
  assert.deepEqual([stopped.ok, stopped.writes], [false, []]);
  assert.doesNotMatch(stopped.error, /take it out/, 'an app without an entry can not be made');
  const renamed = specOf(['contoso_Trip']);
  renamed.app.name = 'Depot';
  assert.equal((await build(renamed)).ok, true, 'another schemaName, as it says');
});

test('what the app holds is asked only where a name is shared, a table the spec does not declare is looked at too, and what can not be read stops the run', async () => {
  const [id, layer] = ['aaaaaaaa-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000001'];
  const spec = specOf(['contoso_Crate']);
  spec.app.tables = ['contoso_box', 'account'];
  const run = async ({ shared = true, held = [id], parts = 200, layers = [0] } = {}) => {
    const asked = [];
    const slot = { rewrite: 'of an attempt before' };
    const rows = [['contoso_box', 'contoso_boxes'], ...(shared ? [['contoso_case', 'contoso_boxes']] : [])].map(([LogicalName, EntitySetName]) => ({ LogicalName, EntitySetName }));
    const answers = [[/\/EntityDefinitions\?/, { value: rows }], [/\/EntityDefinitions\(/, { MetadataId: id, EntitySetName: 'contoso_boxes' }], [/\/appmodules\//, { value: layers.map((componentstate) => ({ appmoduleid: id, appmoduleidunique: layer, componentstate })) }], [/\/appmodulecomponents\?/, { value: held.map((objectid) => ({ objectid, componenttype: 1 })) }, parts]];
    const get = async (url) => { asked.push(decodeURIComponent(url)); const [, body, status = 200] = answers.find(([address]) => address.test(url)); return { status, body }; };
    const provision = { [Symbol.for('power-platform-skills.model-apps.refused-writes')]: slot, dataverse: { get }};
    const error = await checkCollectionNames({ spec, makesTables: true, addsRows: false, writesApp: true, provision, sessions: [provision] }).then(() => null, (thrown) => thrown.message);
    return { asked, error, rewrite: slot.rewrite };
  };
  const alone = await run({ shared: false });
  assert.deepEqual([alone.asked.length, alone.error, alone.rewrite], [1, null, null], 'one read, and every request stays as it is');
  assert.match(alone.asked[0], /LogicalName eq 'contoso_box' .*EntitySetName eq 'contoso_boxes'/);
  assert.doesNotMatch(alone.asked[0], /account/);
  const { rewrite, error } = await run();
  assert.equal(error, null);
  const [ours, form] = [{ '@odata.id': `contoso_boxes(${id})` }, { '@odata.type': 'Microsoft.Dynamics.CRM.systemform', formid: id }];
  const other = { '@odata.id': 'contoso_crates(aaaaaaaa-0000-4000-8000-000000000002)' };
  const action = 'https://contoso.crm.dynamics.com/api/data/v9.0/AddAppComponents';
  const part = (Components) => `POST ${action} HTTP/1.1\r\n\r\n${JSON.stringify({ AppId: 'a', Components })}\r\n`;
  for (const [given, left] of [[[ours, other, form], [other, form]], [[other, ours], [other]], [[form, ours, other], [form, other]]]) {
    assert.deepEqual(rewrite('post', [action, { AppId: 'a', Components: given }, { headers: {} }])[1], { AppId: 'a', Components: left });
    assert.equal(rewrite('postRaw', ['https://contoso.crm.dynamics.com/api/data/v9.0/$batch', part(given)])[1], part(left));
  }
  assert.throws(() => rewrite('post', [action, { AppId: 'a', Components: [ours] }]), /was not sent/);
  const elsewhere = ['https://contoso.crm.dynamics.com/api/data/v9.0/contoso_boxes', ours];
  assert.equal(rewrite('post', elsewhere), elsewhere, 'another request stays as it is');
  for (const [stopped, says] of [[await run({ held: [] }), /The app does not hold 'contoso_box' yet, .*\. Take it out of the navigation and of app\.tables, and build again\.\nNothing was written/], [await run({ parts: 503 }), /could not be read .*503.*it is not known whether it holds 'contoso_box'.*Build again\.\nNothing was written/], [await run({ layers: [0, 0] }), /could not be read .*could not be told from others.*Build again\./]]) {
    assert.match(stopped.error, says);
    assert.equal(stopped.rewrite, null);
  }
});

// An app 'Desk' of one table that a run began and was killed at `cut`; the collection name of its table is shared since. `unique`: the unique name the spec states, if it does.
async function begun(cut, unique) {
  const world = organization();
  const { org, build, setOf, killedAfter } = world;
  const desk = (name, { table: of = 'contoso_Visit', uniqueName = unique } = {}) => { const spec = specOf([of]); Object.assign(spec.app, { name }, uniqueName ? { uniqueName } : {}); return spec; };
  const earlier = specOf(['contoso_Visit', 'contoso_Box']);
  earlier.app.name = 'Stock';
  await build(earlier);
  await killedAfter(desk('Desk'), cut);
  setOf('contoso_box').EntitySetName = 'contoso_visits';
  const app = [...org.rowsOf('appmodules').values()].find((row) => row.data.name === 'Desk');
  assert.equal(app.data.uniquename, unique ?? 'contoso_desk');
  return { ...world, desk, app, maps: [...org.rowsOf('sitemaps').values()].filter((row) => row.data.sitemapname === 'Desk') };
}
const UNIQUE = [undefined, 'contoso_workplace'];
const stops = async (build, spec, says, options) => {
  const { ok, writes, error } = await build(spec, options);
  assert.deepEqual([ok, writes], [false, []]);
  assert.match(error, says);
  return error;
};
// 'Leave it as it is', followed: another name of the kind the stop asks for, then what the next one says of the table.
async function besideIt({ org, build, desk, app, error, unique }) {
  assert.match(error, unique ? /give the app in the spec another app\.uniqueName, with the same prefix, and another app\.name to tell the two apart \(another app\.name alone changes nothing\)/ : /give the app in the spec another app\.name, one with other letters or digits/);
  await stops(build, desk(unique ? 'Desk two' : 'Desk!'), /An earlier run began the app/); // what it says would not do
  const other = unique ? ['Desk two', { uniqueName: `${unique}2` }] : ['Desk two', {}];
  await stops(build, desk(...other), /The app does not hold 'contoso_Visit' yet.*Give 'contoso_Visit' another schemaName/);
  assert.equal((await build(desk(other[0], { ...other[1], table: 'contoso_Trip' }))).ok, true);
  assert.ok(org.rowsOf('appmodules').has(app.id));
}

test('an app an earlier run began that got its table goes on', async () => {
  const { org, build, desk } = await begun(/\/AddAppComponents$/);
  const next = await build(desk('Desk'));
  assert.deepEqual([next.ok, next.warnings.length, tablesOfDesk(org)], [true, 1, ['contoso_visit']], next.error);
});

test('an app an earlier run began that did not get its table: it is to be looked at before it is deleted, and each way ends green, with a stated unique name and without', async () => {
  for (const unique of UNIQUE) {
    for (const [cut, count] of [[/\/sitemaps(?:\?.*)?$/, 1], [/\/appmodules(?:\?.*)?$/, 0]]) {
      for (const isDeleted of [true, false]) {
        const world = await begun(cut, unique);
        const { org, build, desk, app, maps } = world;
        assert.equal(maps.length, count);
        const error = await stops(build, desk('Desk'), new RegExp(`began the app \\(app id ${app.id}\\) and did not finish it\\..* First look at the app and its navigation in Power Apps\\. If anybody has worked on them, leave the app as it is .* Only if nobody has, delete the app, .*Delete\\)${count ? `, and its site map, .* the one with the Name '${maps[0].data.sitemapnameunique}' > Delete from this environment\\)` : ''}\\. Then build again, and follow what it says of 'contoso_Visit' next`));
        if (!isDeleted) { await besideIt({ ...world, error, unique }); continue; }
        // Another table in the spec alone is no way: the build would finish that app with what it was begun with.
        const renamed = desk('Desk', { table: 'contoso_Trip' });
        await stops(build, renamed, /Only if nobody has, delete the app, .* Then build again: the app is made as the spec has it now/);
        org.rowsOf('appmodules').delete(app.id);
        for (const map of maps) org.rowsOf('sitemaps').delete(map.id);
        await stops(build, desk('Desk'), /Give 'contoso_Visit' another schemaName/);
        assert.deepEqual([(await build(renamed)).ok, tablesOfDesk(org)], [true, ['contoso_trip']]);
      }
    }
  }
});

test('an unfinished app somebody has changed since is not said to be deleted, and the way that leaves it as it is ends green', async () => {
  for (const change of [(row) => { row.data.description = 'the version of a colleague'; }, (row) => Object.assign(row.data, { _createdby_value: '11111111-0000-4000-8000-00000000000a', _modifiedby_value: '11111111-0000-4000-8000-00000000000b' }), (_, seen) => { seen.refused = /_modifiedby_value/; }]) {
    for (const unique of UNIQUE) {
      const world = await begun(/\/sitemaps(?:\?.*)?$/, unique);
      change(world.app, world.seen);
      const error = await stops(world.build, world.desk('Desk'), /(?:It was changed since: (?:its description was changed|somebody else has saved it \(last saved by user 11111111-0000-4000-8000-00000000000b)|Whether somebody has changed it since could not be read \(.*HTTP 403).*look at the app and its navigation in Power Apps, and ask whoever works on them\. To go on, leave the app as it is/, { allowDestructive: true });
      assert.doesNotMatch(error, /delete the app/i);
      await besideIt({ ...world, build: (spec) => world.build(spec, { allowDestructive: true }), error, unique });
    }
  }
});

test('the other ways out end well too: another table in the place of one the spec does not make, and rows taken out with those that name them', async () => {
  const { build, setOf } = organization();
  const earlier = specOf(['contoso_Visit', 'contoso_Box', 'contoso_Crate']);
  earlier.app.name = 'Stock';
  await build(earlier);
  setOf('contoso_box').EntitySetName = 'contoso_visits';
  const spec = specOf(['contoso_Visit', 'contoso_Crate']);
  spec.entities[0].existing = true;
  const stopped = await build(spec);
  assert.match(stopped.error, /The app does not hold 'contoso_Visit' yet, .* Put another table in its place in the navigation, and build again\./);
  assert.doesNotMatch(stopped.error, /another schemaName/, 'a table the spec does not make');
  spec.appShell.areas[0].groups[0].subAreas[0].entity = 'contoso_crate';
  assert.equal((await build(spec)).ok, true);

  const tables = [['contoso_box', 'contoso_boxes'], ['contoso_case', 'contoso_boxes'], ['contoso_visit', 'contoso_visits']];
  const alone = { makesTables: false, alone: true };
  const rows = { contoso_Box: [{ contoso_name: 'Apollo' }], contoso_Visit: [{ contoso_name: 'First' }, { contoso_name: 'Second', $parent: { entity: 'contoso_Box', match: { contoso_name: 'Apollo' } } }, { contoso_name: 'Third', 'contoso_BoxId@odata.bind': '/contoso_boxes(11111111-0000-4000-8000-000000000001)' }] };
  const all = (sampleData) => checked(tables, { spec: specOf(['contoso_Box', 'contoso_Visit'], sampleData), ...alone });
  rows.contoso_Visit.push({ contoso_name: 'Fourth', 'contoso_BoxId@odata.bind': "/contoso_boxes(contoso_code='A(B)/C')", 'contoso_Other@odata.bind': '/contoso_boxes(contoso_code=\'D\')' });
  const { error } = await all(rows);
  assert.match(error, /Take the rows of 'contoso_Box' out of sampleData, and those that name one of them as their \$parent/);
  assert.match(error, /2 sample rows, 3 of 'contoso_Visit', 4 of 'contoso_Visit', name a row by .* Take all 2 of them out of sampleData, and those that name one of them as their \$parent/);
  const bound = { contoso_Visit: rows.contoso_Visit.filter((row) => !row.$parent) };
  assert.match((await all({ contoso_Visit: bound.contoso_Visit.slice(0, 2) })).error, /sample row 2 of 'contoso_Visit' names .* Take that row out of sampleData, and those that name it as their \$parent/);
  const many = { contoso_Visit: Array.from({ length: 13 }, (_, n) => ({ ...rows.contoso_Visit[2], contoso_name: `N${n}` })) };
  assert.match((await all(many)).error, /13 sample rows, 1 of 'contoso_Visit', .*10 of 'contoso_Visit' and 3 more, name .*Take all 13 of them out/);
  assert.deepEqual(await all({ contoso_Visit: rows.contoso_Visit.slice(0, 1) }), { error: null, warnings: [] });
});

test('what one read proved counts, though the next one can not be read', async () => {
  const two = [['contoso_box', 'contoso_boxes', '2026-01-01T00:00:00Z'], ['contoso_case', 'contoso_boxes', '2026-01-02T00:00:00Z'], ['contoso_visit', 'contoso_trips', '2026-01-02T00:00:00Z']];
  const run = async (spec, addsRows = true) => {
    const warnings = [];
    let asked = 0;
    const provision = { dataverse: { get: async () => { asked += 1; return asked > 1 ? { status: 403, body: {} } : { status: 200, body: { value: two.map(([LogicalName, EntitySetName, CreatedOn]) => ({ LogicalName, EntitySetName, CreatedOn })) } }; } } };
    const error = await checkCollectionNames({ spec, makesTables: true, addsRows, provision, warn: (text) => warnings.push(text) }).then(() => null, (thrown) => thrown.message);
    assert.equal(asked, 2);
    return { error, warnings };
  };
  const stopped = await run(specOf(['contoso_Box', 'contoso_Visit'], ROWS('contoso_Box')));
  assert.match(stopped.error, /The sample rows of 'contoso_Box' could be .*\nThere may be more: the build could not check .* every table of this app \(HTTP 403\)\.\nNothing was written/);
  const taken = await run(specOf(['contoso_Boxe', 'contoso_Visit']));
  assert.match(taken.error, /table 'contoso_Boxe' is not made yet/);
  const { error, warnings } = await run(specOf(['contoso_Box', 'contoso_Visit']), false);
  assert.equal(error, null);
  assert.deepEqual([warnings.length, /every table of this app \(HTTP 403\)\. The build goes on without the rest of this check/.test(warnings[0]), /table 'contoso_Box'.* has the collection name/.test(warnings[1])], [2, true, true]);
});

test('a sample row of another table that names a row by a shared address stops the build, and without the rows it goes on', async () => {
  const { build, setOf } = organization();
  const names = ['contoso_Visit', 'contoso_Box', 'contoso_Crate'];
  assert.equal((await build(specOf(names))).ok, true);
  setOf('contoso_crate').EntitySetName = 'contoso_boxes';
  for (const address of ['/contoso_boxes(11111111-0000-4000-8000-000000000001)', 'contoso_boxes(11111111-0000-4000-8000-000000000001)', 'https://contoso.crm.dynamics.com/api/data/v9.0/contoso_boxes(11111111-0000-4000-8000-000000000001)', "/contoso_boxes(contoso_code='A(B)')", "https://contoso.crm.dynamics.com/api/data/v9.0/contoso_boxes(contoso_code='a/b_c(d)')"]) {
    const spec = specOf(['contoso_Visit'], { contoso_Visit: [{ contoso_name: 'Apollo' }, { contoso_name: 'Gemini', 'contoso_BoxId@odata.bind': address }] });
    const error = await checkCollectionNames({ spec, makesTables: false, addsRows: true, provision: { dataverse: { get: async () => ({ status: 200, body: { value: [{ LogicalName: 'contoso_visit', EntitySetName: 'contoso_visits' }, { LogicalName: 'contoso_box', EntitySetName: 'contoso_boxes' }, { LogicalName: 'contoso_crate', EntitySetName: 'contoso_boxes' }] } }) } } }).then(() => null, (thrown) => thrown.message);
    assert.match(error, /sample row 2 of 'contoso_Visit' names a row by '\/contoso_boxes\(\.\.\.\)', and the tables 'contoso_box' and 'contoso_crate' all have .*Build without sample rows/);
  }
  const spec = specOf(['contoso_Visit'], { contoso_Visit: [{ contoso_name: 'Apollo', 'contoso_BoxId@odata.bind': '/contoso_boxes(11111111-0000-4000-8000-000000000001)' }] });
  const { lists } = await build(spec);
  assert.doesNotMatch(lists[0], /contoso_boxes/, 'a run that adds no row does not ask for it');
  setOf('contoso_crate').EntitySetName = 'contoso_crates';
  const read = [];
  await checkCollectionNames({ spec, makesTables: false, addsRows: true, provision: { dataverse: { get: async (url) => { read.push(url); return { status: 200, body: { value: [{ LogicalName: 'contoso_box', EntitySetName: 'contoso_boxes' }] } }; } } } });
  assert.equal(read.length, 1, 'one holder: nothing stops, and nothing more is read');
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
  for (const name of ['contoso_Box', 'contoso_Case']) {
    const { error, warnings } = await checked(two, { spec: specOf([name], ROWS(name)), ...alone });
    assert.match(error, new RegExp(`Take the rows of '${name}' out of sampleData, and those that name one of them as their \\$parent, and add the others again\\.`));
    assert.doesNotMatch(error, /--sample-data|[Bb]uild/);
    assert.deepEqual(warnings, []);
  }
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
