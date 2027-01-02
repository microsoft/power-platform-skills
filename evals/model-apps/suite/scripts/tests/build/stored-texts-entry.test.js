'use strict'; // @test area=build layer=entry kind=behaviour
// Views, forms and the app in an organization of several languages, built, verified and torn down from main() on the production root: each has its name and its description
// once per language, and the account of a build need not read the language it writes (helpers/localized-org.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mainRun, ok, RESUME_ARGV } = require('../helpers/engine-entry-route.js');
const { appFolder } = require('../helpers/build-command-harness.js');
const { localizedOrg } = require('../helpers/localized-org.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { teardownModelApp } = require('../../../../../../plugins/model-apps/scripts/teardown-model-app.js');
const { readerFor } = require('../../../../../../plugins/model-apps/scripts/verify-model-app.js');
const { readBaseline } = require('../../../../../../plugins/model-apps/scripts/host/deployed-baseline.js');
const { unknownNavigationDashboards } = require('../../../../../../plugins/model-apps/engine/features/dashboards/dashboard-lookup.js');
const { recordedRows } = require('../../../../../../plugins/model-apps/engine/features/stored-texts.js');
const { resolveSubgridView } = require('../../../../../../plugins/model-apps/engine/verify/subgrid-checks.js');
const oracle = require('../helpers/route-oracle-org.js');

const GERMAN = 1031;
const ENGLISH = 1033;
// The command's own verify and language resolver, which the harness stands in for.
const REAL = Object.fromEntries(['entity-provision', 'verify-spec'].map((name) => [`./host/${name}.js`, require(`../../../../../../plugins/model-apps/scripts/host/${name}.js`)]));
const TABLE = { schemaName: 'contoso_project', displayName: 'Projekt', pluralName: 'Projekte', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [{ schemaName: 'contoso_notes', displayName: 'Notizen', type: 'Memo' }] };
const VIEW = 'Offene Projekte';
const FORM = 'Projekt';

async function built(t, { user = ENGLISH, base = GERMAN, tabs, more = {} } = {}) {
  const spec = oracle.spec({ entities: [TABLE], views: [{ entity: 'contoso_project', name: VIEW, description: 'Was offen ist', columns: ['contoso_name'] }], forms: [{ entity: 'contoso_project', name: FORM, description: 'Das Projekt', ...(tabs ? { tabs } : {}) }], ...more });
  const folder = appFolder(spec);
  const org = localizedOrg(oracle.makeOrg({ org: { baseLanguage: base, provisionedLanguages: [GERMAN, ENGLISH] } }), { base, user });
  const build = async ({ as = GERMAN, answer = null, languages = [GERMAN, ENGLISH], argv = RESUME_ARGV } = {}) => {
    fs.writeFileSync(path.join(folder.appDir, 'app-spec.json'), JSON.stringify(spec));
    const at = org.localized.length;
    const run = await mainRun(t, spec, { folder, orgOf: org, answer, languages, argv: [...argv, '--verify', ...(as ? ['--language-code', String(as)] : [])], modules: as ? REAL : { './host/verify-spec.js': REAL['./host/verify-spec.js'] } });
    const writes = run.route.wire.filter((w) => w.method !== 'GET').map((w) => `${w.method} ${decodeURIComponent(new URL(w.url).pathname).replace(/^\/api\/data\/v[\d.]+\//, '').replace(/\(.*/, '')}`);
    return { run, said: run.run.cli.stderrText(), writes, made: writes.filter((w) => /^POST (savedqueries|systemforms)$/.test(w)), texts: org.localized.slice(at) };
  };
  const first = await build();
  ok(first.run);
  const only = (set, name) => { const found = org.find(set, (r) => r.name === name && (set !== 'systemforms' || r.type === 2)); assert.equal(found.length, 1, `${set} ${name}`); return found[0]; };
  const view = only('savedqueries', VIEW).savedqueryid;
  const form = only('systemforms', FORM).formid;
  // teardown-model-app.js main(): a workspace of its own for the SDK, the build's for the records.
  const teardown = async () => {
    const client = createAzHttpClient(org.origin, { getToken: () => 'x'.repeat(40), request: org.request, sleep: async () => {} });
    const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('stored-texts-')), instanceUrl: org.origin, httpClient: client });
    await sdk.initWorkspace();
    return teardownModelApp(spec, { apply: true, allowDestructive: true, workspaceDir: folder.workspaceDir, env: org.origin }, { sdk, log: () => {} });
  };
  // Another view and another form on the table, by the names the spec has.
  const like = (set, id, key, name) => org.seedRow(set, { ...org.rowsOf(set).get(id).data, [key]: undefined, name, description: 'Somebody else\'s' }, { published: true })[key];
  const namesakes = () => ({ view: like('savedqueries', view, 'savedqueryid', VIEW), form: like('systemforms', form, 'formid', FORM) });
  // verify-model-app.js: what the folder recorded, and a reader over a workspace of its own.
  const app = org.find('appmodules', () => true)[0].uniquename;
  const recorded = () => readBaseline(folder.workspaceDir, { environment: org.origin, appUniqueName: app });
  const reader = () => {
    const client = createAzHttpClient(org.origin, { getToken: () => 'x'.repeat(40), request: org.request, sleep: async () => {} });
    return readerFor(createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('stored-texts-')), instanceUrl: org.origin, httpClient: client }), app, { workspaceDir: folder.workspaceDir });
  };
  return { spec, folder, org, build, teardown, namesakes, view, form, first, recorded, reader };
}

test('a view and a form renamed in the language the account reads stay the ones the build made: nothing is made again, and verify passes', async (t) => {
  const d = await built(t);
  d.org.maker('savedqueries', d.view, 'name', { [ENGLISH]: 'Open projects' });
  d.org.maker('systemforms', d.form, 'name', { [ENGLISH]: 'Project' });
  for (const which of ['the first', 'the next']) {
    const again = await d.build();
    ok(again.run);
    assert.deepEqual(again.made, [], which);
    const { verify } = again.run.run.printed.payload;
    assert.deepEqual([verify.ok, verify.missing, verify.total > 3], [true, [], true], which);
  }
  assert.deepEqual(d.org.texts('savedqueries', d.view, 'name').live, { [GERMAN]: VIEW, [ENGLISH]: 'Open projects' });
  assert.deepEqual(d.org.texts('systemforms', d.form, 'name').live, { [GERMAN]: FORM, [ENGLISH]: 'Project' });
});

test('a view or form somebody named like the spec in the account\'s language is left alone, and the recorded one stays the spec\'s', async (t) => {
  const d = await built(t);
  d.org.maker('savedqueries', d.view, 'name', { [ENGLISH]: 'Open projects' });
  d.org.maker('systemforms', d.form, 'name', { [ENGLISH]: 'Project' });
  const namesakes = d.namesakes();
  d.spec.views[0].columns.push('contoso_notes');
  const again = await d.build();
  ok(again.run);
  assert.deepEqual(again.made, []);
  assert.match(d.org.rowsOf('savedqueries').get(d.view).data.layoutxml, /contoso_notes/);
  assert.doesNotMatch(d.org.rowsOf('savedqueries').get(namesakes.view).data.layoutxml, /contoso_notes/);
});

test('a teardown by an account that reads another name for the view and the form deletes them, and no namesake', async (t) => {
  const d = await built(t);
  d.org.maker('savedqueries', d.view, 'name', { [ENGLISH]: 'Open projects' });
  d.org.maker('systemforms', d.form, 'name', { [ENGLISH]: 'Project' });
  const namesakes = d.namesakes();
  // The table is not the app's own, so nothing goes with it.
  d.spec.entities[0].existing = true;
  const gone = await d.teardown();
  const there = [d.view, namesakes.view].map((id) => d.org.rowsOf('savedqueries').has(id)).concat([d.form, namesakes.form].map((id) => d.org.rowsOf('systemforms').has(id)));
  assert.deepEqual([gone.ok, there], [true, [false, true, false, true]], JSON.stringify(gone.errors));
});

// Another entry of the spec has the very name a maker gave the first one in the language this account reads.
test('a view and a form another entry of the spec is recorded for are never taken by the name they have in the account\'s language: each entry has its own', async (t) => {
  const d = await built(t);
  d.org.maker('savedqueries', d.view, 'name', { [ENGLISH]: 'Open projects' });
  d.org.maker('systemforms', d.form, 'name', { [ENGLISH]: 'Project' });
  d.spec.views.push({ entity: 'contoso_project', name: 'Open projects', columns: ['contoso_name', 'contoso_notes'] });
  d.spec.forms.push({ entity: 'contoso_project', name: 'Project' });
  const live = async () => (await REAL['./host/verify-spec.js'].verifySpec(d.spec, d.reader(), { languageCode: GERMAN, baselineSpec: d.recorded() })).missing.map((m) => `${m.kind}:${m.name}`);
  // Before they are built, verify does not take one row for both.
  assert.deepEqual((await live()).filter((m) => /^(view|form):/.test(m)), ['view:contoso_project.Open projects', 'form:Project']);
  const more = await d.build();
  ok(more.run);
  assert.deepEqual([...more.made].sort(), ['POST savedqueries', 'POST systemforms']);
  assert.doesNotMatch(d.org.rowsOf('savedqueries').get(d.view).data.layoutxml, /contoso_notes/);
  const again = await d.build();
  ok(again.run);
  assert.deepEqual([again.made, again.run.run.printed.payload.verify.missing], [[], []]);
  const ids = d.recorded().__deployedIds;
  assert.equal(new Set(Object.values(ids.views)).size + new Set(Object.values(ids.forms)).size, 4);
  // One of them alone is torn down by its own step.
  d.spec.views.pop(); d.spec.entities[0].existing = true;
  const gone = await d.teardown();
  assert.deepEqual([gone.ok, d.org.rowsOf('savedqueries').has(d.view), d.org.find('savedqueries', (r) => r.name === 'Open projects').length], [true, false, 1], JSON.stringify(gone.errors));
});

test('a view that was renamed in every language is taken by the entry that has the new name, as it was before', async (t) => {
  const d = await built(t);
  d.org.maker('savedqueries', d.view, 'name', both('Neu', 'Neu'));
  d.spec.views.push({ entity: 'contoso_project', name: 'Neu', columns: ['contoso_name', 'contoso_notes'] });
  const again = await d.build();
  ok(again.run);
  assert.deepEqual(again.made, ['POST savedqueries']);
  assert.match(d.org.rowsOf('savedqueries').get(d.view).data.layoutxml, /contoso_notes/);
});

test('verify takes a view or form by a name that is live, never by one that is only saved', async (t) => {
  const d = await built(t);
  const verify = async () => (await REAL['./host/verify-spec.js'].verifySpec(d.spec, d.reader(), { languageCode: GERMAN, baselineSpec: d.recorded() })).missing.map((m) => `${m.kind}:${m.name}`).filter((m) => /^(view|form):/.test(m));
  for (const [set, id] of [['savedqueries', d.view], ['systemforms', d.form]]) d.org.maker(set, id, 'name', both('Anders', 'Other'));
  const both_ = ['view:contoso_project.Offene Projekte', 'form:Projekt'];
  assert.deepEqual(await verify(), both_);
  d.org.saves('savedqueries', d.view, 'name', { [GERMAN]: VIEW });
  d.org.saves('systemforms', d.form, 'name', { [GERMAN]: FORM });
  assert.deepEqual(await verify(), both_);
  d.org.maker('savedqueries', d.view, 'name', { [GERMAN]: VIEW });
  d.org.maker('systemforms', d.form, 'name', { [GERMAN]: FORM });
  assert.deepEqual(await verify(), []);
});

test('the braces of an id are no part of a name', async () => {
  const [mine, others] = ['11111111-1111-4111-8111-111111111111', []];
  const client = { get: async (where) => (where.startsWith('/RetrieveLocLabels') ? { status: 200, body: { Label: { LocalizedLabels: [{ Label: 'Due', LanguageCode: 1033 }] } } } : { status: 200, body: { savedqueryid: mine, returnedtypecode: 'contoso_project', querytype: 0 } }) };
  const rows = (name) => recordedRows({ dataverse: client }, { kind: 'view', table: 'contoso_project', name, type: 0 }, [], { id: `{${mine.toUpperCase()}}`, others });
  assert.deepEqual([(await rows('Due')).length, await rows('{Due}')], [1, []]);
});

test('a recorded view that cannot be read stops the build, and no second one is made; one that is gone is made again', async (t) => {
  const d = await built(t);
  d.org.maker('savedqueries', d.view, 'name', { [ENGLISH]: 'Open projects' });
  const refused = await d.build({ answer: (req) => (req.method === 'GET' && new RegExp(`/savedqueries\\(${d.view}\\)\\?`).test(req.url) ? { statusCode: 403, headers: {}, body: '{"error":{"code":"0x80040220","message":"Not now."}}' } : null) });
  assert.ok(refused.run.settled.thrown || refused.run.settled.exitCode);
  assert.match(refused.said, /the view the last build made for "Offene Projekte" could not be read/);
  assert.deepEqual(refused.made, []);
  d.org.rowsOf('savedqueries').delete(d.view);
  const again = await d.build();
  ok(again.run);
  assert.deepEqual(again.made, ['POST savedqueries']);
});

test('a field taken out of the layout of a form is asked about before the build also where the account reads another name for the form', async (t) => {
  const tabs = (fields) => [{ label: 'Allgemein', sections: [{ label: 'Angaben', fields }] }];
  const d = await built(t, { tabs: tabs(['contoso_name', 'contoso_notes']) });
  d.org.maker('systemforms', d.form, 'name', { [ENGLISH]: 'Project' });
  // Verify holds the layout of the recorded form: it checks what it did before the form had another name.
  const same = await d.build();
  ok(same.run);
  assert.equal(same.run.run.printed.payload.verify.total, d.first.run.run.printed.payload.verify.total);
  d.spec.forms[0].tabs = tabs(['contoso_name']);
  const asked = await d.build({ argv: ['--publish'] });
  assert.match(asked.said, /contoso_notes/);
  assert.deepEqual([asked.writes, /contoso_notes/.test(d.org.rowsOf('systemforms').get(d.form).data.formxml)], [[], true]);
});

test('verify looks at the recorded view for the sub-grid of a form, and at the recorded form for the page it embeds', async () => {
  const [view, form, page] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'];
  // By the names of the spec nothing is found in the account's language.
  const byName = { queryRecords: async () => [], recordedRows: async (what, found, recorded) => [recorded.id] };
  const shown = { views: [{ entity: 'contoso_child', name: VIEW }] };
  assert.deepEqual(await resolveSubgridView(shown, { view: VIEW }, 'contoso_child', byName, null, () => ({ id: view, others: [] })), { id: view });
  const spec = { schemaVersion: 2, app: { name: 'A' }, entities: [], pages: [{ key: 'kurz', name: 'Kurz', placement: 'form', source: { kind: 'tsx', codeFile: 'a.tsx' } }], forms: [{ entity: 'contoso_project', name: FORM, genPages: [{ key: 'kurz', page: 'kurz', tab: 'a', section: 'b' }] }], appShell: { areas: [] } };
  const read = { ...byName, sitemapXml: async () => '<SiteMap/>', sitemapPageIds: async () => [], existenceIds: async () => [page], manifest: async () => ({ pages: [{ key: 'kurz', pageId: page }] }), formXml: async (entity, id) => `<form id="${id}"/>` };
  const report = await REAL['./host/verify-spec.js'].verifySpec(spec, read, { baselineSpec: { __deployedIds: { forms: { [`contoso_project|Main|${FORM}`]: form } } } });
  const embed = report.checks.filter((c) => /Kurz|kurz/.test(c.name) && c.detail).map((c) => c.detail).join(' | ');
  assert.match(embed, /form 'Projekt' does not show it as declared/);
});

// --- dashboards ------------------------------------------------------------------------------------------------------------------------------------------------

const BOARD = 'Übersicht';
const WITH_BOARD = { entities: [{ ...TABLE, columns: [...TABLE.columns, { schemaName: 'contoso_kind', displayName: 'Art', type: 'Choice', options: ['Neu', 'Alt'] }] }],
  charts: [{ entity: 'contoso_project', name: 'Nach Art', chartType: 'Column', groupBy: 'contoso_kind', aggregate: 'count' }],
  dashboards: [{ name: BOARD, tiles: [{ type: 'chart', view: VIEW, chart: 'Nach Art' }] }],
  appShell: { areas: [{ label: 'Arbeit', groups: [{ label: 'Plan', subAreas: [{ entity: 'contoso_project' }, { dashboard: BOARD }] }] }] } };
// The app with a dashboard in its navigation, which somebody then named in English, the language this account reads.
async function withBoard(t, { named = { [ENGLISH]: 'Overview' } } = {}) {
  const d = await built(t, { more: structuredClone(WITH_BOARD) });
  const boards = () => d.org.find('systemforms', (r) => r.type === 0).map((r) => r.formid);
  const [board] = boards();
  d.org.maker('systemforms', board, 'name', named);
  const opens = () => [...d.org.find('sitemaps', () => true)[0].sitemapxml.matchAll(/DefaultDashboard="\{?([0-9a-f-]+)/gi)].map((m) => m[1].toLowerCase());
  const forget = () => fs.rmSync(path.join(d.folder.workspaceDir, 'last-applied.json'));
  return { ...d, board, boards, opens, forget };
}

test('a dashboard renamed in the language the account reads stays the one of the app: no second one is made, the navigation stays, and verify passes', async (t) => {
  const d = await withBoard(t);
  for (const which of ['the first', 'the next']) {
    const again = await d.build();
    ok(again.run);
    const { verify } = again.run.run.printed.payload;
    assert.deepEqual([d.boards(), d.opens(), verify.ok, verify.missing], [[d.board], [d.board], true, []], which);
  }
  assert.deepEqual(d.org.texts('systemforms', d.board, 'name').live, both(BOARD, 'Overview'));
});

test('a dashboard of somebody else with the name the spec has is not taken for the one the build made', async (t) => {
  const d = await withBoard(t);
  d.org.seedRow('systemforms', { ...d.org.rowsOf('systemforms').get(d.board).data, formid: undefined, name: BOARD }, { published: true });
  const again = await d.build();
  ok(again.run);
  assert.deepEqual([d.boards().length, d.opens(), again.run.run.printed.payload.verify.missing], [2, [d.board], []]);
});

test('without a record of it, a dashboard the account reads another name for stops the build, which says how it goes on', async (t) => {
  const d = await withBoard(t);
  d.forget();
  for (const languages of [[GERMAN, ENGLISH], null]) {
    const stopped = await d.build({ languages });
    assert.ok(stopped.run.settled.thrown || stopped.run.settled.exitCode);
    assert.match(stopped.said, new RegExp(`dashboard "${BOARD}": no dashboard has this name.*'Overview' \\(${d.board}\\).*none was made.*"dashboardId"`));
    assert.deepEqual([d.boards(), d.opens()], [[d.board], [d.board]]);
  }
  d.spec.dashboards[0].dashboardId = d.board;
  const again = await d.build();
  ok(again.run);
  assert.deepEqual([d.boards(), d.opens(), again.run.run.printed.payload.verify.missing], [[d.board], [d.board], []]);
});

test('another entry that has the name somebody gave the first dashboard gets a dashboard of its own', async (t) => {
  const d = await withBoard(t);
  d.spec.dashboards.unshift({ name: 'Overview', tiles: WITH_BOARD.dashboards[0].tiles });
  d.spec.appShell.areas[0].groups[0].subAreas.push({ dashboard: 'Overview' });
  for (const which of ['the first', 'the next']) {
    const again = await d.build();
    ok(again.run);
    assert.deepEqual([d.boards().length, new Set(d.opens()).size, d.opens()[0], again.run.run.printed.payload.verify.missing], [2, 2, d.board, []], which);
  }
});

test('a dashboard that is declared from now on is not made a second time where the account reads another name for it', async (t) => {
  const d = await withBoard(t);
  d.spec.minimumPluginVersion = '2.21.0';
  Object.assign(d.spec.dashboards[0], { key: 'board', reconcile: 'declared' });
  d.spec.dashboards[0].tiles[0].key = 'kind';
  const adopts = await d.build();
  // It is the one that is there: its tile asks for the id it is adopted by, as where the name finds it.
  assert.match(adopts.said, /dashboard-tile-match-unpinned/);
  d.forget();
  const unknown = await d.build();
  assert.match(unknown.said, new RegExp(`dashboard "${BOARD}": no dashboard has this name.*'Overview' \\(${d.board}\\)`));
  assert.deepEqual([d.boards(), d.opens()], [[d.board], [d.board]]);
});

test('before a dashboard is made, a navigation that cannot be read stops the build; with one language the navigation is not looked at', async (t) => {
  const d = await withBoard(t);
  d.forget();
  let asked = 0;
  const unread = (req) => (req.method === 'GET' && /\/sitemaps\?\$select=sitemapxml&/.test(req.url) && (asked += 1) === 1 ? { statusCode: 403, headers: {}, body: '{"error":{"code":"0x80040220","message":"Not now."}}' } : null);
  const stopped = await d.build({ answer: unread });
  assert.match(stopped.said, /the navigation of the app 'contoso_oraclebuild' could not be read \(.*Not now.*\), so which dashboards it opens is not known/);
  assert.deepEqual([d.boards(), d.opens()], [[d.board], [d.board]]);
  // As it always was there: a name nobody finds is a dashboard that is not there.
  const one = await d.build({ languages: [GERMAN] });
  ok(one.run);
  assert.equal(d.boards().length, 2);
});

test('an app that is not there, or has no navigation yet, opens no dashboard', async () => {
  const ask = (rows) => unknownNavigationDashboards({ queryRecords: async (set) => rows[set] || [] }, { app: 'contoso_oraclebuild', known: new Set(), names: [] });
  const app = [{ appmoduleid: '11111111-1111-4111-8111-111111111111', appmoduleidunique: '22222222-2222-4222-8222-222222222222' }];
  assert.deepEqual([await ask({}), await ask({ appmodule: app })], [[], []]);
  await assert.rejects(ask({ appmodule: app, appmodulecomponent: [{ objectid: '33333333-3333-4333-8333-333333333333' }] }), /could not be read/);
});

test('a dashboard the spec gains is made, with and without a record of the one that is there', async (t) => {
  const d = await withBoard(t, { named: {} });
  const add = (name) => { d.spec.dashboards.unshift({ name, tiles: WITH_BOARD.dashboards[0].tiles }); d.spec.appShell.areas[0].groups[0].subAreas.push({ dashboard: name }); };
  add('Zweite');
  ok((await d.build()).run);
  assert.deepEqual([d.boards().length, d.opens().length, d.opens()[0]], [2, 2, d.board]);
  d.forget();
  add('Dritte');
  ok((await d.build()).run);
  assert.deepEqual([d.boards().length, d.opens().length, d.opens()[0]], [3, 3, d.board]);
});

test('a dashboard the spec renames is made under the new name and takes the place of the old one, as before', async (t) => {
  const d = await withBoard(t, { named: {} });
  d.spec.dashboards = [{ ...d.spec.dashboards[0], name: 'Lage' }];
  d.spec.appShell.areas[0].groups[0].subAreas[1] = { dashboard: 'Lage' };
  ok((await d.build()).run);
  assert.deepEqual([d.boards().length, d.opens().length, d.opens()[0] === d.board], [2, 1, false]);
});

test('a dashboard whose record is gone from the environment is made again', async (t) => {
  const d = await withBoard(t);
  d.org.rowsOf('systemforms').delete(d.board);
  ok((await d.build()).run);
  assert.deepEqual([d.boards().length, d.boards()[0] === d.board, d.opens()], [1, false, d.boards()]);
});

test('a teardown by an account that reads another name for the dashboard deletes it, and the chart it shows', async (t) => {
  const d = await withBoard(t);
  const other = d.org.seedRow('systemforms', { ...d.org.rowsOf('systemforms').get(d.board).data, formid: undefined, name: BOARD }, { published: true }).formid;
  const gone = await d.teardown();
  assert.deepEqual([gone.ok, d.boards(), d.org.find('savedqueryvisualizations', (r) => r.name === 'Nach Art').length], [true, [other], 0], JSON.stringify(gone.errors));
});

// --- which row an entry is, kind by kind -----------------------------------------------------------------------------------------------------------------------

const KINDS = {
  view: { list: 'views', ids: 'views', set: 'savedqueries', id: 'savedqueryid', type: 0, key: (name) => `contoso_project|${name}`, names: [VIEW, 'Open projects'] },
  form: { list: 'forms', ids: 'forms', set: 'systemforms', id: 'formid', type: 2, key: (name) => `contoso_project|Main|${name}`, names: [FORM, 'Project'] },
  dashboard: { list: 'dashboards', ids: 'dashboards', set: 'systemforms', id: 'formid', type: 0, key: (name) => name, names: [BOARD, 'Overview'] },
};
const FIELDS = (fields) => [{ label: 'Allgemein', sections: [{ label: 'Angaben', fields }] }];
// An app with a view, a form and a dashboard in the navigation, in German, for an account that reads English. `second`: and with a second one of each.
async function withEach(t, { second = false } = {}) {
  const more = structuredClone(WITH_BOARD);
  const d = await built(t, { more, tabs: FIELDS(['contoso_name', 'contoso_notes']) });
  const [nav] = d.spec.appShell.areas[0].groups;
  const add = () => {
    d.spec.views.push({ entity: 'contoso_project', name: KINDS.view.names[1], columns: ['contoso_name'] });
    d.spec.forms.push({ entity: 'contoso_project', name: KINDS.form.names[1], tabs: FIELDS(['contoso_name', 'contoso_notes']) });
    d.spec.dashboards.push({ name: KINDS.dashboard.names[1], tiles: more.dashboards[0].tiles });
    nav.subAreas.push({ dashboard: KINDS.dashboard.names[1] });
  };
  if (second) { add(); ok((await d.build()).run); }
  const file = path.join(d.folder.workspaceDir, 'last-applied.json');
  const ids = (kind) => d.recorded().__deployedIds[KINDS[kind].ids];
  const translate = (kind, id, texts) => d.org.maker(KINDS[kind].set, id, 'name', texts);
  const stranger = (kind, id) => d.org.seedRow(KINDS[kind].set, { ...d.org.rowsOf(KINDS[kind].set).get(id).data, [KINDS[kind].id]: undefined, name: KINDS[kind].names[0], description: 'Somebody else\'s' }, { published: true })[KINDS[kind].id];
  const there = (kind, id) => d.org.rowsOf(KINDS[kind].set).has(id);
  const verify = async () => (await REAL['./host/verify-spec.js'].verifySpec(d.spec, d.reader(), { languageCode: GERMAN, baselineSpec: d.recorded() })).missing.filter((m) => Object.hasOwn(KINDS, m.kind)).map((m) => `${m.kind}:${m.name.replace('contoso_project.', '')}`);
  // A field taken out of a form's layout, by a build nobody approved it for.
  const gate = async (form) => {
    form.tabs = FIELDS(['contoso_name']);
    const asked = await d.build({ argv: ['--publish'] });
    form.tabs = FIELDS(['contoso_name', 'contoso_notes']);
    return [asked.writes, /contoso_notes/.test(asked.said)];
  };
  const opens = () => [...d.org.find('sitemaps', () => true)[0].sitemapxml.matchAll(/DefaultDashboard="\{?([0-9a-f-]+)/gi)].map((m) => m[1].toLowerCase());
  const teardown = () => { d.spec.entities[0].existing = true; return d.teardown(); };
  return { ...d, nav, add, file, ids, translate, stranger, there, verify, gate, opens, teardown };
}
const first = (d) => Object.fromEntries(Object.entries(KINDS).map(([kind, k]) => [kind, d.ids(kind)[k.key(k.names[0])]]));
const secondOf = (d) => Object.fromEntries(Object.entries(KINDS).map(([kind, k]) => [kind, d.ids(kind)[k.key(k.names[1])]]));

// What is arranged, and what each of the four then holds to. `mine`: the rows the spec's entries are. `left`: what a teardown must leave.
const CASES = {
  'the recorded one has another name here, and two others have the spec\'s': async (t) => {
    const d = await withEach(t);
    const mine = first(d);
    const left = Object.keys(KINDS).flatMap((kind) => [[kind, d.stranger(kind, mine[kind])], [kind, d.stranger(kind, mine[kind])]]);
    for (const kind of Object.keys(KINDS)) d.translate(kind, mine[kind], { [ENGLISH]: 'Something else' });
    return { d, mine, left };
  },
  'the recorded one and another one have the spec\'s name': async (t) => {
    const d = await withEach(t);
    const mine = first(d);
    const left = Object.keys(KINDS).map((kind) => [kind, d.stranger(kind, mine[kind])]);
    // A member of the app's solution too, as the copy is that an earlier build made: what the solution holds does not tell the two apart.
    const member = d.org.find('solutioncomponents', (c) => String(c.objectid).toLowerCase() === mine.dashboard)[0];
    d.org.seedRow('solutioncomponents', { ...member, solutioncomponentid: undefined, objectid: left.find(([kind]) => kind === 'dashboard')[1] });
    return { d, mine, left };
  },
  'another one recorded has the name here, and the spec has dropped it since': async (t) => {
    const d = await withEach(t, { second: true });
    const [gone, mine] = [first(d), secondOf(d)];
    for (const [kind, k] of Object.entries(KINDS)) { d.translate(kind, gone[kind], { [ENGLISH]: k.names[1] }); d.spec[k.list].shift(); }
    d.spec.dashboards[0].tiles = [{ type: 'list', entity: 'contoso_project', view: KINDS.view.names[1] }];
    d.nav.subAreas.splice(1, 1);
    return { d, mine, left: Object.entries(gone) };
  },
};
for (const [name, arrange] of Object.entries(CASES)) {
  test(`${name}: build, removal gate, verify and teardown take the recorded view, form and dashboard`, async (t) => {
    const { d, mine, left } = await arrange(t);
    assert.deepEqual(await d.verify(), []);
    assert.deepEqual(await d.gate(d.spec.forms[0]), [[], true], 'the removal gate');
    d.spec.views[0].columns = ['contoso_name', 'contoso_notes'];
    const again = await d.build();
    const { ok: built_, verify } = again.run.run.printed.payload;
    // A form the spec has dropped is still on the table, and can open first: that is said whatever this is about.
    assert.deepEqual([built_, again.made, verify.missing.filter((m) => !m.startsWith('form-order-served:'))], [true, [], []]);
    assert.deepEqual(Object.fromEntries(Object.entries(KINDS).map(([kind, k]) => [kind, d.ids(kind)[k.key(d.spec[k.list][0].name)]])), mine);
    assert.deepEqual([d.opens(), /contoso_notes/.test(d.org.rowsOf('savedqueries').get(mine.view).data.layoutxml)], [[mine.dashboard], true]);
    const gone = await d.teardown();
    assert.deepEqual(Object.keys(KINDS).filter((kind) => d.there(kind, mine[kind])), [], JSON.stringify([gone.errors, gone.skipped]));
    assert.deepEqual(left.filter(([kind, id]) => !d.there(kind, id)), []);
  });
}

test('a teardown before the next build leaves what the record gives to an entry the spec has dropped', async (t) => {
  const { d, mine, left } = await CASES['another one recorded has the name here, and the spec has dropped it since'](t);
  const gone = await d.teardown();
  assert.deepEqual([gone.ok, Object.keys(KINDS).filter((kind) => d.there(kind, mine[kind])), left.filter(([kind, id]) => !d.there(kind, id))], [true, [], []], JSON.stringify(gone.errors));
});

// The spec has other entries now, which have the very names the recorded ones have in the account's language.
async function replaced(t) {
  const d = await withEach(t);
  const old = first(d);
  for (const [kind, k] of Object.entries(KINDS)) { d.translate(kind, old[kind], { [ENGLISH]: k.names[1] }); d.spec[k.list] = []; }
  d.nav.subAreas.pop();
  d.add();
  d.spec.dashboards[0].tiles = [{ type: 'list', entity: 'contoso_project', view: KINDS.view.names[1] }];
  return { d, old };
}

test('a view, form and dashboard recorded under a name the spec no longer has are not taken for entries that have no record yet: the build makes those, and verify misses them before', async (t) => {
  const { d, old } = await replaced(t);
  assert.deepEqual((await d.verify()).sort(), Object.entries(KINDS).map(([kind, k]) => `${kind}:${k.names[1]}`).sort());
  const again = await d.build();
  assert.deepEqual([again.run.run.printed.payload.ok, [...again.made].sort()], [true, ['POST savedqueries', 'POST systemforms', 'POST systemforms']]);
  for (const kind of Object.keys(KINDS)) assert.ok(d.there(kind, old[kind]) && secondOf(d)[kind] !== old[kind], kind);
});

test('a teardown deletes no view, form or dashboard that is recorded under a name the spec no longer has, also where it was renamed in every language', async (t) => {
  const { d, old } = await replaced(t);
  for (const [kind, k] of Object.entries(KINDS)) d.translate(kind, old[kind], { [GERMAN]: k.names[1] });
  const gone = await d.teardown();
  assert.deepEqual([gone.ok, Object.keys(KINDS).filter((kind) => !d.there(kind, old[kind]))], [true, []], JSON.stringify(gone.errors));
});

// As an earlier build could leave it: the row of the first entry had the second one's name in the account's language, and was recorded for both.
async function recordedTwice(t) {
  const d = await withEach(t);
  const mine = first(d);
  d.add();
  const record = JSON.parse(fs.readFileSync(d.file, 'utf8'));
  for (const [kind, k] of Object.entries(KINDS)) { d.translate(kind, mine[kind], { [ENGLISH]: k.names[1] }); record.__deployedIds[k.ids][k.key(k.names[1])] = mine[kind]; }
  fs.writeFileSync(d.file, JSON.stringify(record));
  return { d, mine };
}

test('one row recorded for two entries is none of them by the record: verify passes it once, and the build goes by name until each has its own', async (t) => {
  const { d, mine } = await recordedTwice(t);
  assert.deepEqual((await d.verify()).sort(), Object.entries(KINDS).map(([kind, k]) => `${kind}:${k.names[0]}`).sort());
  assert.deepEqual(await d.gate(d.spec.forms[1]), [[], true], 'the removal gate');
  for (const which of ['the first', 'the next']) {
    const again = await d.build();
    ok(again.run);
    assert.deepEqual(again.run.run.printed.payload.verify.missing, [], which);
    assert.deepEqual(secondOf(d), mine, which);
    for (const kind of Object.keys(KINDS)) assert.equal(new Set(Object.values(d.ids(kind))).size, 2, `${which}, ${kind}`);
  }
});

test('one row recorded for two entries is deleted by neither, and the teardown names both', async (t) => {
  const { d, mine } = await recordedTwice(t);
  const gone = await d.teardown();
  assert.deepEqual(Object.keys(KINDS).filter((kind) => !d.there(kind, mine[kind])), []);
  for (const [kind, k] of Object.entries(KINDS)) assert.equal(gone.skipped.filter((line) => line.includes(`the last build recorded one ${kind} for '`) && k.names.every((name) => line.includes(`'${name}'`))).length, 2, kind);
});

test('a name the spec only spells otherwise is still the recorded one\'s, also with English alone', async (t) => {
  const d = await withEach(t);
  const mine = first(d);
  d.spec.views[0].name = VIEW.toUpperCase();
  d.spec.forms[0].name = FORM.toUpperCase();
  d.spec.dashboards[0].name = BOARD.toUpperCase();
  d.spec.dashboards[0].tiles[0].view = d.spec.views[0].name;
  d.nav.subAreas[1].dashboard = d.spec.dashboards[0].name;
  const again = await d.build({ languages: [GERMAN] });
  ok(again.run);
  assert.deepEqual([again.made, d.opens(), d.ids('view')[KINDS.view.key(VIEW.toUpperCase())]], [[], [mine.dashboard], mine.view]);
});

test('a row stays its entry\'s where it was renamed, the spec spells the entry otherwise, and another entry has the new name: each has a row of its own', async (t) => {
  const d = await withEach(t);
  const mine = first(d);
  // In German an accent is the difference, in which the service compares no name; in English each has the very name of the second entry.
  for (const [kind, k] of Object.entries(KINDS)) { d.translate(kind, mine[kind], { [GERMAN]: kind === 'dashboard' ? k.names[1] : k.names[0].replace('o', 'ó'), [ENGLISH]: k.names[1] }); d.spec[k.list][0].name = k.names[0].toUpperCase(); }
  d.spec.dashboards[0].tiles[0].view = d.spec.views[0].name;
  d.nav.subAreas[1].dashboard = d.spec.dashboards[0].name;
  d.add();
  d.spec.dashboards[1].tiles = [{ type: 'list', entity: 'contoso_project', view: KINDS.view.names[1] }];
  assert.deepEqual((await d.verify()).sort(), Object.entries(KINDS).map(([kind, k]) => `${kind}:${k.names[1]}`).sort());
  const again = await d.build();
  assert.deepEqual([again.run.run.printed.payload.ok, again.run.run.printed.payload.verify.missing], [true, []]);
  for (const [kind, k] of Object.entries(KINDS)) {
    const ids = d.ids(kind);
    assert.deepEqual([ids[k.key(k.names[0].toUpperCase())], ids[k.key(k.names[1])] === mine[kind]], [mine[kind], false], kind);
  }
});

test('an id the spec states decides only where its row is there: without it, one row recorded for two entries is still deleted by neither, and is no dashboard of either', async (t) => {
  // Stated for the one the name does not find, for the one it does, and for the first with its row there.
  for (const [at, there] of [[0, false], [1, false], [0, true]]) {
    const { d, mine } = await recordedTwice(t);
    const stated = there ? d.stranger('dashboard', mine.dashboard) : '12345678-1234-4234-8234-123456789012';
    if (there) { const [member] = d.org.find('solutioncomponents', (c) => String(c.objectid).toLowerCase() === mine.dashboard); d.org.seedRow('solutioncomponents', { ...member, solutioncomponentid: undefined, objectid: stated }); }
    d.spec.dashboards[at].dashboardId = stated;
    assert.deepEqual((await d.verify()).filter((m) => m.startsWith('dashboard:')), there ? [] : [`dashboard:${BOARD}`]);
    const gone = await d.teardown();
    assert.deepEqual([d.there('dashboard', mine.dashboard), d.there('dashboard', stated)], [true, false], `${there} ${at}`);
    assert.equal(gone.skipped.filter((line) => line.includes('the last build recorded one dashboard for')).length, there ? 1 : 2);
  }
});

test('a dashboard renamed in every language stays the one of its entry, and an entry with the new name gets its own', async (t) => {
  const d = await withBoard(t, { named: both('Lage', 'Lage') });
  d.spec.dashboards.unshift({ name: 'Lage', tiles: WITH_BOARD.dashboards[0].tiles });
  d.spec.appShell.areas[0].groups[0].subAreas.push({ dashboard: 'Lage' });
  const again = await d.build();
  ok(again.run);
  assert.deepEqual([d.boards().length, new Set(d.opens()).size, d.opens()[0], again.run.run.printed.payload.verify.missing], [2, 2, d.board, []]);
});

test('a dashboard whose new name the spec follows stays the one of the app, also with English alone', async (t) => {
  const d = await withEach(t);
  const mine = first(d);
  d.translate('dashboard', mine.dashboard, { [GERMAN]: 'Lage', [ENGLISH]: 'Lage' });
  d.spec.dashboards[0].name = 'Lage';
  d.nav.subAreas[1].dashboard = 'Lage';
  const again = await d.build({ languages: [GERMAN] });
  ok(again.run);
  assert.deepEqual([again.made, d.opens(), again.run.run.printed.payload.verify.missing], [[], [mine.dashboard], []]);
});

// --- descriptions ----------------------------------------------------------------------------------------------------------------------------------------------

const both = (german, english) => ({ [GERMAN]: german, [ENGLISH]: english });
test('a description that changed in the spec is written in the language of the build alone, goes live, and every other language keeps its text', async (t) => {
  const d = await built(t);
  d.org.maker('savedqueries', d.view, 'description', { [ENGLISH]: 'What is open' });
  d.org.maker('systemforms', d.form, 'description', { [ENGLISH]: 'The project' });
  // Nothing of it is changed by a build whose spec says what is there already in German.
  const same = await d.build();
  ok(same.run);
  assert.deepEqual(same.texts.filter((r) => r.name === 'SetLocLabels'), []);
  d.spec.views[0].description = 'Alles, was offen ist';
  d.spec.forms[0].description = 'Ein Projekt';
  const changed = await d.build();
  ok(changed.run);
  assert.deepEqual(changed.texts.filter((r) => r.name === 'SetLocLabels').map((r) => [r.set, r.attribute, r.labels]), [
    ['savedqueries', 'description', [{ Label: 'Alles, was offen ist', LanguageCode: GERMAN }, { Label: 'What is open', LanguageCode: ENGLISH }]],
    ['systemforms', 'description', [{ Label: 'Ein Projekt', LanguageCode: GERMAN }, { Label: 'The project', LanguageCode: ENGLISH }]],
  ]);
  // Without this header a text of another language can be missing from the answer, and would be lost with the set that is written back.
  assert.ok(changed.texts.filter((r) => r.name === 'RetrieveLocLabels').every((r) => Object.entries(r.headers).some(([k, v]) => k.toLowerCase() === 'consistency' && v === 'Strong')));
  const live = () => [d.org.texts('savedqueries', d.view, 'description').live, d.org.texts('systemforms', d.form, 'description').live];
  assert.deepEqual(live(), [both('Alles, was offen ist', 'What is open'), both('Ein Projekt', 'The project')]);
  const next = await d.build();
  ok(next.run);
  assert.deepEqual(next.texts.filter((r) => r.name === 'SetLocLabels'), []);
  assert.deepEqual(live(), [both('Alles, was offen ist', 'What is open'), both('Ein Projekt', 'The project')]);
});

test('a German description that is behind is put right although the English one is the spec\'s text already', async (t) => {
  const d = await built(t);
  d.org.maker('savedqueries', d.view, 'description', both('Alt', 'Was offen ist'));
  ok((await d.build()).run);
  assert.deepEqual(d.org.texts('savedqueries', d.view, 'description').live, both('Was offen ist', 'Was offen ist'));
});

test('a form\'s German description a maker changed is kept and said, whatever the English one is', async (t) => {
  const d = await built(t);
  d.org.maker('systemforms', d.form, 'description', both('Vom Team', 'Das Projekt'));
  const again = await d.build();
  ok(again.run);
  assert.match(again.said, /form Projekt: its description in the environment is neither the spec's nor the one last built/);
  assert.deepEqual(d.org.texts('systemforms', d.form, 'description').live, both('Vom Team', 'Das Projekt'));
});

// The write of the form's row that has its text published, refused.
const notCarried = (form) => (req, text) => (req.method === 'PATCH' && req.url.includes(`/systemforms(${form})`) && text === '{"formpresentation":0}' ? { statusCode: 403, headers: {}, body: '{"error":{"code":"0x80040220","message":"Not now."}}' } : null);
test('a form\'s description that was saved and not made ready to publish is published by the next build', async (t) => {
  const d = await built(t);
  d.org.maker('systemforms', d.form, 'description', { [ENGLISH]: 'The project' });
  d.spec.forms[0].description = 'Ein Projekt';
  const stopped = await d.build({ answer: notCarried(d.form) });
  assert.ok(stopped.run.settled.thrown || stopped.run.settled.exitCode);
  assert.match(stopped.said, /could not be written, to have its description published/);
  assert.deepEqual([d.org.texts('systemforms', d.form, 'description').saved[GERMAN], d.org.texts('systemforms', d.form, 'description').live[GERMAN]], ['Ein Projekt', 'Das Projekt']);
  const again = await d.build();
  ok(again.run);
  assert.deepEqual(again.texts.filter((r) => r.name === 'SetLocLabels'), []);
  assert.deepEqual(d.org.texts('systemforms', d.form, 'description').live, both('Ein Projekt', 'The project'));
});

test('a layout somebody saves while a form\'s description is written is not overwritten', async (t) => {
  const d = await built(t);
  d.spec.forms[0].description = 'Ein Projekt';
  const saved = () => d.org.rowsOf('systemforms').get(d.form).data;
  let colleague;
  const run = await d.build({ answer: (req) => {
    if (/SetLocLabels$/.test(req.url) && !colleague) { colleague = saved().formxml.replace('<form', '<form headerdensity="Compact"'); saved().formxml = colleague; }
    return null;
  } });
  ok(run.run);
  assert.equal(saved().formxml, colleague);
  assert.equal(d.org.texts('systemforms', d.form, 'description').live[GERMAN], 'Ein Projekt');
});

test('a form that does not say what to write keeps its description saved, and it is said when that goes live', async (t) => {
  const d = await built(t);
  d.spec.forms[0].description = 'Ein Projekt';
  const run = await d.build({ answer: (req) => (req.method === 'GET' && /\$select=formpresentation$/.test(decodeURIComponent(req.url)) ? { statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ formid: d.form, formpresentation: null }) } : null) });
  ok(run.run);
  assert.match(run.said, /form Projekt: its description is saved and is not live yet\. It goes live when the form is next saved and published in Power Apps/);
});

test('a language that reads otherwise after the description was written is named', async (t) => {
  const d = await built(t);
  d.org.maker('savedqueries', d.view, 'description', { [ENGLISH]: 'What is open' });
  d.spec.views[0].description = 'Alles, was offen ist';
  let wrote = false;
  const run = await d.build({ answer: (req) => {
    if (wrote && /RetrieveLocLabels/.test(req.url)) { wrote = false; d.org.maker('savedqueries', d.view, 'description', { [ENGLISH]: 'Changed at the same moment' }); }
    if (/SetLocLabels$/.test(req.url)) wrote = true;
    return null;
  } });
  ok(run.run);
  assert.match(run.said, /view Offene Projekte: after its description was written in language 1031, it does not read as it was before in language 1033/);
});

test('where the languages are not known, a description is still written in the language of the build alone', async (t) => {
  const d = await built(t);
  d.org.maker('savedqueries', d.view, 'description', { [ENGLISH]: 'What is open' });
  // The command's own read answers null for a request that failed.
  const answers = { thrown: () => { throw new Error('not now'); }, 'not read': () => null, 'none named': () => [] };
  for (const [what, languages] of Object.entries(answers)) {
    d.spec.views[0].description = `Alles, was offen ist (${what})`;
    ok((await d.build({ languages })).run);
    assert.deepEqual(d.org.texts('savedqueries', d.view, 'description').live, both(`Alles, was offen ist (${what})`, 'What is open'), what);
  }
});

// --- the app -------------------------------------------------------------------------------------------------------------------------------------------------

const appOf = (d) => { const [app] = d.org.find('appmodules', () => true); return { id: app.appmoduleid, texts: (attribute) => d.org.texts('appmodules', app.appmoduleid, attribute) }; };
const written = (run) => run.texts.filter((r) => r.name === 'SetLocLabels' && r.set === 'appmodules').map((r) => [r.attribute, Object.fromEntries(r.labels.map((l) => [l.LanguageCode, l.Label]))]);

test('the name and description of an app are written in the language of the build alone, go live, and every other language keeps its text', async (t) => {
  const d = await built(t);
  const app = appOf(d);
  const name = d.spec.app.name;
  d.org.maker('appmodules', app.id, 'name', { [ENGLISH]: 'Projects' });
  d.org.maker('appmodules', app.id, 'description', both('Alt', 'All projects'));
  d.spec.app.description = 'Alle Projekte';
  const changed = await d.build();
  ok(changed.run);
  // The name says what the spec says in German, and is left as it is.
  assert.deepEqual(written(changed), [['description', both('Alle Projekte', 'All projects')]]);
  d.spec.app.uniqueName = d.org.rowsOf('appmodules').get(app.id).data.uniquename;
  d.spec.app.name = 'Vorhaben';
  const renamed = await d.build();
  ok(renamed.run);
  assert.deepEqual(written(renamed), [['name', both('Vorhaben', 'Projects')]]);
  const next = await d.build();
  ok(next.run);
  assert.deepEqual(written(next), []);
  assert.deepEqual([app.texts('name'), app.texts('description')].map((x) => [x.saved, x.live]), [both('Vorhaben', 'Projects'), both('Alle Projekte', 'All projects')].map((x) => [x, x]), name);
});

test('a German app description that is behind is put right although the English one is the spec\'s text already', async (t) => {
  const d = await built(t, { user: GERMAN });
  const app = appOf(d);
  d.org.maker('appmodules', app.id, 'description', both('Alt', 'Alle Projekte'));
  d.spec.app.description = 'Alle Projekte';
  ok((await d.build()).run);
  assert.deepEqual(app.texts('description').live, both('Alle Projekte', 'Alle Projekte'));
  // The workspace holds the app as it is saved now: a later push of a copy with the older text would write that one back.
  const copy = JSON.parse(fs.readFileSync(path.join(d.folder.workspaceDir, 'apps', `${app.id}.json`), 'utf8'));
  assert.equal(copy.description, 'Alle Projekte');
});

test('with one language installed the app\'s text goes with its push, as it did, and no text is asked for by language', async (t) => {
  const d = await built(t, { user: GERMAN });
  const app = appOf(d);
  d.spec.app.description = 'Alle Projekte';
  const run = await d.build({ languages: [GERMAN] });
  ok(run.run);
  assert.deepEqual([run.texts, app.texts('description').live], [[], { [GERMAN]: 'Alle Projekte' }]);
  assert.ok(run.writes.includes('PATCH appmodules'));
});

test('an English build whose account reads the spec\'s texts asks nothing more for them; it asks which languages are installed for one that changed', async (t) => {
  const d = await built(t, { user: ENGLISH, base: ENGLISH });
  d.spec.app.description = 'Alle Projekte';
  // No language is named on the command line or in the spec, which alone asks for the installed ones: it is the base language, English (the harness's resolver).
  ok((await d.build({ as: null })).run);
  let asked = 0;
  const languages = () => { asked += 1; return [GERMAN, ENGLISH]; };
  const same = await d.build({ as: null, languages });
  ok(same.run);
  assert.deepEqual([asked, same.texts], [0, []]);
  for (const change of [() => { d.spec.app.description = 'Projekte'; }, () => { d.spec.views[0].description = 'Offenes'; }, () => { d.spec.forms[0].description = 'Ein Projekt'; }]) {
    asked = 0;
    change();
    const changed = await d.build({ as: null, languages });
    ok(changed.run);
    assert.deepEqual([asked, changed.texts.filter((r) => r.name === 'SetLocLabels').length], [1, 1]);
  }
});

test('an English build publishes a form\'s description the last one only saved, although its account reads the spec\'s text already', async (t) => {
  const d = await built(t);
  d.spec.forms[0].description = 'Ein Projekt';
  assert.match((await d.build({ as: ENGLISH, answer: notCarried(d.form) })).said, /could not be written, to have its description published/);
  const english = () => { const { saved, live } = d.org.texts('systemforms', d.form, 'description'); return [saved[ENGLISH], live[ENGLISH]]; };
  assert.deepEqual(english(), ['Ein Projekt', 'Das Projekt']);
  ok((await d.build({ as: ENGLISH })).run);
  assert.deepEqual(english(), ['Ein Projekt', 'Ein Projekt']);
});
