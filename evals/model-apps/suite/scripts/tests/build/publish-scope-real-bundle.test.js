'use strict'; // @test area=build layer=root kind=behaviour
// Which tables the build publishes before it publishes the app, over the REAL vendored SDK and a stateful fake Dataverse that also holds
// the app, its sitemap and its components (helpers/fake-app-build-org.js), so what is asserted is what reached the wire and what the
// platform is left holding unpublished.
//
// Dataverse leaves a saved form's label changes out of the published form when a PublishXml that names only the app runs before the
// table's own publish (measured; see publishReconciledTables in sdk-build.js). The one request before the app names the tables whose
// existing views and forms the build reconciled, the tables of the charts it wrote, the tables whose Main forms the build's own write of
// the app adds (the SDK adds the active Main forms of the navigation's tables), and the tables whose forms or charts the app is PROVEN to
// hold: its saved component list says so, whether or not the spec names the table. A table that is only a lookup column's target, that
// only a page reads, or that only `app.tables` pins is not published by it: a table's publish ships everything saved on that table, whoever
// saved it, so naming one would release a maker's unfinished work there.
//
// The request is made before the FIRST write of the app, whichever writer that is (the last section): a changed-only re-upload of a page that has to pin a
// default view the app lost writes and publishes the app without the app step, and is protected the same way. What a push adds forms of is the navigation IT sends
// (the section on the navigation a writer pushes): the placement of a default view pushes the app as the server holds it, so it is the server's, not the spec's.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');
const { runSdkBuild } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { writerSource } = require('../helpers/fresh-writer.js');
const { buildModelApp } = require('../helpers/build-host-for-test.js');
const { validateAppSpec } = require('../../../../../../plugins/model-apps/scripts/host/app-spec.js');
const { makeGenpageSdk } = require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js');
const { annotateContentHashes } = require('../../../../../../plugins/model-apps/scripts/host/content-hash.js');
const { classifyChanges } = require('../../../../../../plugins/model-apps/engine/build/changed-only/classify.js');
const { createFakeBuildOrg } = require('../helpers/fake-app-build-org.js');
const { FakeGenPageServer, ACCOUNT_TABLE } = require('../helpers/fake-genpage-server.js');

const dirs = [];
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

const ENTITIES = {
  contoso_item: { attributes: { contoso_name: 'String', contoso_code: 'String', contoso_lookupid: 'Lookup' } },
  contoso_stats: { attributes: { contoso_name: 'String', contoso_kind: 'Picklist' } },
  contoso_lookup: { attributes: { contoso_name: 'String' } },
  contoso_nav: { attributes: { contoso_name: 'String' } },
  contoso_retained: { attributes: { contoso_name: 'String' } },
  contoso_page_only: { attributes: { contoso_name: 'String' } },
  contoso_hidden: { attributes: { contoso_name: 'String' } },
};
const PHASES = ['views', 'charts', 'forms', 'app-shell', 'pages', 'publish'];
const NO_PAGES = PHASES.filter((phase) => phase !== 'pages');

const table = (schemaName, columns = []) => ({
  schemaName, displayName: schemaName, existing: true, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
  columns: columns.map((name) => ({ schemaName: name, displayName: name, ...(name === 'contoso_kind' ? { type: 'Choice', options: ['First', 'Second'] } : { type: 'Text' }) })),
});

// Item has a view and a form and is in the navigation; Stats has a chart; Nav is only in the navigation; Lookup is only the target of a lookup
// column on Item. All four tables exist already (`existing`), as in an environment the app is built over.
function makeSpec(extra = {}) {
  return {
    solution: { uniqueName: 'ContosoReview', displayName: 'Contoso Review', publisherPrefix: 'contoso' },
    app: { name: 'Publish Review', uniqueName: 'contoso_publishreview' },
    entities: [table('contoso_item', ['contoso_code']), table('contoso_stats', ['contoso_kind']), table('contoso_lookup'), table('contoso_nav')],
    relationships: [{ type: 'OneToMany', referenced: 'contoso_lookup', referencing: 'contoso_item', lookup: { schemaName: 'contoso_LookupId', displayName: 'Reference' } }],
    views: [{ entity: 'contoso_item', name: 'Items', columns: ['contoso_name', 'contoso_code'] }],
    charts: [{ entity: 'contoso_stats', name: 'Stats By Kind', chartType: 'Pie', groupBy: 'contoso_kind', measure: 'count', description: 'v1' }],
    forms: [{ entity: 'contoso_item', name: 'Item', layout: 'auto' }],
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_item', title: 'Items' }, { entity: 'contoso_nav', title: 'Navigation only' }] }] }] },
    ...extra,
  };
}

// An app whose only content is the navigation to one table: nothing authored (no view, form, chart or lookup), so nothing else the build does publishes a
// table before the app, and the one request is all that stands between a saved edit on that table and the app's publish.
function navOnlySpec() {
  const spec = makeSpec();
  spec.entities = [table('contoso_nav')];
  spec.relationships = [];
  spec.views = [];
  spec.forms = [];
  spec.charts = [];
  spec.appShell = { areas: [{ label: 'Main', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_nav', title: 'Navigation' }] }] }] };
  return spec;
}

// An app that authors no view, form or chart of its own: its navigation is a link, and the one table the spec names is a reference table.
// What such an app holds on the server is whatever a maker added to it.
function bareSpec() {
  const spec = makeSpec();
  spec.entities = [table('contoso_lookup')];
  spec.relationships = [];
  spec.views = [];
  spec.forms = [];
  spec.charts = [];
  spec.appShell = { areas: [{ label: 'Main', groups: [{ label: 'Links', subAreas: [{ url: 'https://contoso.example/', title: 'Documentation' }] }] }] };
  return spec;
}

// A page reads a table the spec names nowhere else: validation only lints a data source that `entities` does not declare.
function pageSpec() {
  const spec = makeSpec();
  spec.schemaVersion = 2;
  spec.pages = [{ key: 'overview', name: 'Overview', dataSources: ['contoso_page_only'], source: { kind: 'tsx', codeFile: 'Overview.tsx' } }];
  spec.appShell.areas[0].groups[0].subAreas.push({ page: 'overview', title: 'Overview' });
  return spec;
}

function scenario() {
  const org = createFakeBuildOrg({ entities: ENTITIES, solution: { uniqueName: 'ContosoReview' }, heldTables: { contoso_item: 0, contoso_stats: 0 } });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-scope-'));
  dirs.push(dir);
  const warnings = [];
  // Each build gets a fresh SDK over the same workspace folder, as every CLI run does.
  const makeSdk = async () => {
    const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(dir), instanceUrl: org.origin, httpClient: org.httpClient });
    await sdk.initWorkspace();
    return sdk;
  };
  const noPageBackend = { enumerateEnv: async () => ({ ok: true, pages: [], ids: [] }) };
  async function build(spec, { publish = true, phases = PHASES, genpage = noPageBackend, extra = {} } = {}) {
    const sdk = await makeSdk();
    const mark = org.calls.length;
    const warned = warnings.length;
    const outcome = await runSdkBuild(spec, {
      sdk, apply: true, publish, phases, workspaceDir: dir, appDir: dir, env: org.origin,
      genpage,
      warn: (w) => warnings.push(String(w)),
      ...extra,
    });
    return { outcome, mark, warnings: warnings.slice(warned) };
  }
  // A form a maker saved and never published: the platform lists it as a saved record of that table, in the saved layer only. `inApp`: the maker also
  // added it to the app in the designer, so the app's saved component list names a form that no published read finds.
  async function makerSavesForm(table, name, { inApp = false } = {}) {
    const formid = randomUUID();
    const response = await org.httpClient.post(`${org.origin}/api/data/v9.0/systemforms`, { formid, name, objecttypecode: table, type: 2, formxml: '<form><tabs/></form>' });
    assert.ok(response.status < 300, `the fake accepted the form: ${response.status}`);
    if (inApp) org.addToApp('systemforms', formid);
    return formid;
  }
  // A maker edits a form that is live and saves the edit without publishing it: the platform holds the old form and the saved one. It goes through
  // the fake directly, so none of it is among the requests the build is asserted to send.
  async function makerEditsForm(table, name, { inApp = false } = {}) {
    const formid = randomUUID();
    const base = `${org.origin}/api/data/v9.0`;
    const created = await org.fake.httpClient.post(`${base}/systemforms`, { formid, name: `Original ${name}`, objecttypecode: table, type: 2, formxml: '<form><tabs/></form>' });
    assert.ok(created.status < 300, `the fake accepted the form: ${created.status}`);
    const published = await org.fake.httpClient.post(`${base}/PublishXml`, { ParameterXml: `<importexportxml><entities><entity>${table}</entity></entities></importexportxml>` });
    assert.ok(published.status < 300, `the fake published it: ${published.status}`);
    const edited = await org.fake.httpClient.patch(`${base}/systemforms(${formid})`, { name });
    assert.ok(edited.status < 300, `the fake accepted the edit: ${edited.status}`);
    if (inApp) org.addToApp('systemforms', formid);
    return formid;
  }
  // What the pages phase does for a table a page reads: it pins that table's default public view into the app, and nothing else of the table.
  function appPinsDefaultViewOf(logical) {
    org.fake.seedDefaultViews(logical, 'Page Data');
    const view = org.fake.rows('savedqueries').find((row) => row.data.returnedtypecode === logical && row.data.isdefault);
    org.addToApp('savedqueries', view.data.savedqueryid);
  }
  const unfinished = () => org.fake.unpublished().map((r) => r.name);
  return { org, dir, makeSdk, noPageBackend, build, makerSavesForm, makerEditsForm, appPinsDefaultViewOf, unfinished, warnings };
}

const indexOfFirst = (calls, test) => calls.findIndex(test);
const isTablePublish = (table) => (c) => c.method === 'POST' && c.path === '/PublishXml' && c.body.ParameterXml.includes(`<entity>${table}</entity>`);
const isAppPublish = (c) => c.method === 'POST' && c.path === '/PublishXml' && /<appmodule>/.test(c.body.ParameterXml);
const isTablesPublish = (c) => c.method === 'POST' && c.path === '/PublishXml' && /<entity>/.test(c.body.ParameterXml);
const isAppCreate = (c) => c.method === 'POST' && /^\/appmodules(\?|$)/.test(c.path);
const pinsForm = (formid) => (c) => c.method === 'POST' && c.path === '/AddAppComponents' && JSON.stringify(c.body).includes(formid);
const readsComponentsOfType = (type) => (c) => c.method === 'GET' && /^\/appmodulecomponents/.test(c.path) && new RegExp(`componenttype eq ${type}\\b`).test(c.path);
// The lookup of the tables of the forms the app holds, in the SAVED layer, by id:
//   GET /systemforms/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=formid,objecttypecode&$filter=formid eq <id> or formid eq <id>
const isFormTableLookup = (c) => c.method === 'GET' && /^\/systemforms\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\)\?\$select=formid,objecttypecode&\$filter=formid eq /.test(c.path);
const refuses = (status, message) => () => ({ status, headers: {}, body: { error: { message } } });
const rowsOf = (value, extra = {}) => ({ status: 200, headers: {}, body: { value, ...extra } });
// Matches the first request `match` accepts and no later one, so a read the build makes again afterwards (the SDK fetches the app too) is left alone.
const onlyFirst = (match) => { let used = false; return (c) => !used && match(c) && (used = true); };

test('the spec these cases build is valid, so none of them rests on a spec the CLI would refuse', () => {
  for (const spec of [makeSpec(), bareSpec(), pageSpec(), navOnlySpec()]) {
    const validated = validateAppSpec(spec);
    assert.deepStrictEqual({ ok: validated.ok, errors: validated.errors }, { ok: true, errors: [] });
  }
});

// --- What is published, and when ---------------------------------------------------------------------------------------------

test('a first build publishes, in one request before the app is created, the tables of the charts it wrote and the navigation\u2019s tables, whose Main forms the creation adds', async () => {
  const s = scenario();
  await s.build(makeSpec());
  assert.deepStrictEqual(s.org.publishLog(), [
    'tables contoso_item, contoso_nav, contoso_stats', // Stats: the chart this build created. Item and Nav: the navigation\u2019s tables, whose active Main forms the SDK adds when it creates the app. Lookup is a lookup target
    'app', // the create\u2019s own publish
    'tables contoso_item, contoso_stats + app', // phase 8
  ]);
  const before = indexOfFirst(s.org.calls, isTablePublish('contoso_stats'));
  assert.ok(before > 0 && before < indexOfFirst(s.org.calls, isAppCreate), 'before the app is created');
});

test('an unchanged rebuild still sends three publishes, in the same order: the tables the build changed and the app holds or is about to hold forms or charts of, the app, then everything', async () => {
  const s = scenario();
  await s.build(makeSpec());
  const { mark, warnings } = await s.build(makeSpec());
  assert.deepStrictEqual(s.org.publishLog(mark), [
    'tables contoso_item, contoso_nav, contoso_stats', // Item: reconciled. Stats: its chart is in the app. Nav: the navigation\u2019s, whose Main forms the write adds. Lookup: no form or chart of it is in the app
    'app', // the sitemap finalize
    'tables contoso_item + app',
  ]);
  assert.deepStrictEqual(warnings.filter((w) => /could not (publish|tell|read)/.test(w)), [], 'the app\u2019s components were read, so there is nothing to say');
});

test('a form a maker saved and never published on a table the app does not hold is still unpublished after the build', async () => {
  const s = scenario();
  await s.build(makeSpec());
  await s.makerSavesForm('contoso_lookup', 'Unrelated unfinished form');
  assert.deepStrictEqual(s.unfinished(), ['Unrelated unfinished form']);
  await s.build(makeSpec());
  assert.deepStrictEqual(s.unfinished(), ['Unrelated unfinished form'], 'the lookup target is not the app\u2019s: the build does not release what a maker left there');
  assert.ok(!s.org.calls.some(isTablePublish('contoso_lookup')), 'no request names it');
});

// --- A form the build\u2019s own write adds to the app ---------------------------------------------------------------------------------
//
// The SDK writes a navigation table\u2019s active Main forms into the app as components whenever it writes the app, immediately before it publishes it. A
// form that is live with a label saved and not published, and that this very write pins, would be published with the app before its table was: the
// strand the order of the publishes causes. The app\u2019s saved component list cannot name it before the write, so the navigation names the table.

test('a form already live with a saved, unpublished edit on a navigation table, that this very build pins into the app, is published before the app is written', async () => {
  const s = scenario();
  await s.build(makeSpec());
  const nav = s.org.fake.entityId('contoso_nav');
  const formsOfNav = () => s.org.fake.rows('systemforms').filter((r) => r.data.objecttypecode === 'contoso_nav').map((r) => r.data.formid);
  assert.ok(s.org.components.some((c) => c.componenttype === 1 && c.objectid === nav), 'the app holds the table, as a navigation entry');
  assert.deepStrictEqual(formsOfNav(), [], 'and no form of it: a table component alone proves nothing about a form');
  const formid = await s.makerEditsForm('contoso_nav', 'Saved form on a navigation table');
  assert.ok(!s.org.components.some((c) => c.objectid === formid), 'the app does not hold it yet, so its component list cannot prove it');
  assert.deepStrictEqual(s.unfinished(), ['Saved form on a navigation table']);
  const second = await s.build(makeSpec());
  assert.ok(s.org.components.some((c) => c.componenttype === 60 && c.objectid === formid), 'this build pinned it: the SDK adds the active Main forms of a navigation table');
  assert.deepStrictEqual(s.org.publishLog(second.mark), ['tables contoso_item, contoso_nav, contoso_stats', 'app', 'tables contoso_item + app'], 'the same three publishes, the first naming the table');
  const calls = s.org.calls.slice(second.mark);
  const published = indexOfFirst(calls, isTablePublish('contoso_nav'));
  assert.ok(published >= 0 && published < indexOfFirst(calls, pinsForm(formid)), 'its table was published before the form was written into the app');
  assert.ok(published < indexOfFirst(calls, isAppPublish), 'and before the app\u2019s publish');
  assert.deepStrictEqual(s.unfinished(), [], 'so the edit is live after this build, not after the next one');
});

test('a form already live with a saved, unpublished edit on a navigation table the app is created with is published before the app is created: the first build protects it too', async () => {
  const s = scenario();
  const formid = await s.makerEditsForm('contoso_nav', 'Edited before the app existed');
  assert.deepStrictEqual(s.unfinished(), ['Edited before the app existed']);
  const first = await s.build(makeSpec());
  const calls = s.org.calls.slice(first.mark);
  const published = indexOfFirst(calls, isTablePublish('contoso_nav'));
  assert.ok(published >= 0 && published < indexOfFirst(calls, isAppCreate), 'before the app is created');
  assert.ok(published < indexOfFirst(calls, isAppPublish), 'and before any publish of the app');
  assert.ok(s.org.components.some((c) => c.componenttype === 60 && c.objectid === formid), 'the app holds the form the creation added');
  assert.deepStrictEqual(s.unfinished(), []);
});

for (const afterCreate of [false, true]) {
  test(`with nothing else for the build to publish, ${afterCreate ? 'the build that pins a new form into an existing app' : 'the first build'} publishes the navigation table first: tables, app, app`, async () => {
    const s = scenario();
    const spec = navOnlySpec();
    if (afterCreate) await s.build(spec);
    const formid = await s.makerEditsForm('contoso_nav', 'Label saved on the only table');
    assert.ok(!s.org.components.some((c) => c.objectid === formid), 'the app does not hold it before this build');
    const { mark } = await s.build(spec);
    assert.deepStrictEqual(s.org.publishLog(mark), ['tables contoso_nav', 'app', 'app'], 'the table is published before the app, with nothing else to publish it');
    assert.ok(s.org.components.some((c) => c.componenttype === 60 && c.objectid === formid), 'the app holds the form after this build');
    assert.deepStrictEqual(s.unfinished(), [], 'and the edit is live: not after the next build');
    const next = await s.build(spec);
    assert.deepStrictEqual(s.org.publishLog(next.mark), ['tables contoso_nav', 'app', 'app'], 'an unchanged build after it sends the same');
  });
}

test('a table pinned only in app.tables gets no form from the SDK, so it is not named: its saved edit stays unpublished', async () => {
  const s = scenario();
  const spec = makeSpec();
  spec.minimumPluginVersion = '2.13.0';
  spec.app.tables = ['contoso_hidden'];
  assert.strictEqual(validateAppSpec(spec).ok, true);
  const formid = await s.makerEditsForm('contoso_hidden', 'Saved form on a pinned-only table');
  for (let run = 0; run < 2; run += 1) await s.build(spec);
  assert.ok(s.org.components.some((c) => c.componenttype === 1 && c.objectid === s.org.fake.entityId('contoso_hidden')), 'the table is pinned, as a table component');
  assert.ok(!s.org.components.some((c) => c.objectid === formid), 'and the SDK added none of its forms: it expands the tables of the navigation\u2019s entity entries, and only those');
  assert.ok(!s.org.publishLog().some((line) => line.includes('contoso_hidden')), 'so no request names it');
  assert.deepStrictEqual(s.unfinished(), ['Saved form on a pinned-only table']);
});

test('a table pinned only in app.tables and also in the navigation is the navigation\u2019s: its forms are added and its table is named', async () => {
  const s = scenario();
  const spec = makeSpec();
  spec.minimumPluginVersion = '2.13.0';
  spec.app.tables = ['contoso_nav'];
  const formid = await s.makerEditsForm('contoso_nav', 'Saved form on a table that is both');
  const { mark } = await s.build(spec);
  assert.ok(s.org.components.some((c) => c.componenttype === 60 && c.objectid === formid));
  assert.strictEqual(s.org.publishLog(mark)[0], 'tables contoso_item, contoso_nav, contoso_stats');
  assert.deepStrictEqual(s.unfinished(), []);
});

test('a table the spec only declares is published once the app holds a form of it: components already on the server count', async () => {
  const s = scenario();
  await s.build(makeSpec());
  await s.makerEditsForm('contoso_lookup', 'Form a maker added to the app', { inApp: true });
  assert.deepStrictEqual(s.unfinished(), ['Form a maker added to the app']);
  const { mark } = await s.build(makeSpec());
  assert.deepStrictEqual(s.org.publishLog(mark)[0], 'tables contoso_item, contoso_lookup, contoso_nav, contoso_stats', 'the first publish names it');
  assert.deepStrictEqual(s.unfinished(), []);
});

// --- The app holds a form the spec never names -------------------------------------------------------------------------------

test('a form the app holds on a table the spec does not name is published before the app: what the server says the app holds counts, whatever the spec names', async () => {
  const s = scenario();
  await s.build(makeSpec());
  await s.makerEditsForm('contoso_retained', 'Form held only on the server', { inApp: true });
  const { mark, warnings } = await s.build(makeSpec());
  assert.deepStrictEqual(s.org.publishLog(mark), ['tables contoso_item, contoso_nav, contoso_retained, contoso_stats', 'app', 'tables contoso_item + app']);
  assert.deepStrictEqual(s.unfinished(), [], 'the label the maker saved is live');
  assert.deepStrictEqual(warnings.filter((w) => /could not (publish|tell|read)/.test(w)), []);
});

test('the same with nothing else for the build to publish: the held form\u2019s table is the only one in the request, and a spec with nothing held adds no request at all', async () => {
  const s = scenario();
  const spec = bareSpec();
  const first = await s.build(spec);
  assert.deepStrictEqual(s.org.publishLog(first.mark), ['app', 'app'], 'a first build that changes no table has nothing to name: the request is not sent empty');
  const idle = await s.build(spec);
  assert.deepStrictEqual(s.org.publishLog(idle.mark), ['app', 'app'], 'nothing to protect: the same two publishes as before');
  await s.makerEditsForm('contoso_retained', 'Form held only on the server', { inApp: true });
  assert.deepStrictEqual(s.unfinished(), ['Form held only on the server']);
  const { mark } = await s.build(spec);
  assert.deepStrictEqual(s.org.publishLog(mark), ['tables contoso_retained', 'app', 'app'], 'a table that no part of the spec names, held through one form');
  assert.deepStrictEqual(s.unfinished(), []);
});

// --- A form the app holds that was never published ---------------------------------------------------------------------------
//
// The component list is the SAVED layer\u2019s, and so is the lookup of each component\u2019s table. A plain read answers the published layer only and would not
// find a form a maker added to the app in the designer and never published; the saved layer does.

test('a form the app holds that was never published is identified in the saved layer, so the forms the app holds elsewhere are protected in the same build', async () => {
  const s = scenario();
  await s.build(makeSpec());
  const live = await s.makerEditsForm('contoso_retained', 'Held form with a saved label', { inApp: true });
  const draft = await s.makerSavesForm('contoso_lookup', 'Held form never published', { inApp: true });
  assert.deepStrictEqual(s.unfinished().sort(), ['Held form never published', 'Held form with a saved label']);
  const { mark, warnings } = await s.build(makeSpec());
  const calls = s.org.calls.slice(mark);
  const lookups = calls.filter(isFormTableLookup);
  assert.ok(lookups.some((c) => c.path.includes(draft)) && lookups.some((c) => c.path.includes(live)), 'both components are looked up in the saved layer');
  assert.ok(!calls.some((c) => c.method === 'GET' && /^\/systemforms\?/.test(c.path) && /\$filter=formid eq /.test(c.path)), 'and never with a plain read, which answers the published layer only');
  assert.deepStrictEqual(s.org.publishLog(mark), ['tables contoso_item, contoso_lookup, contoso_nav, contoso_retained, contoso_stats', 'app', 'tables contoso_item + app'], 'the table of the form never published is named: the app holds a form of it');
  assert.deepStrictEqual(s.unfinished(), [], 'the held form with a saved label is live before the app is published');
  assert.deepStrictEqual(warnings.filter((w) => /could not (publish|tell|read)/.test(w)), [], 'nothing was left unproven, so nothing is said');
  const second = await s.build(makeSpec());
  assert.deepStrictEqual(s.org.publishLog(second.mark).length, 3, 'and a build after it sends the same three publishes');
});

// --- A table only a page reads -----------------------------------------------------------------------------------------------

for (const pinned of [false, true]) {
  test(`a table only a page reads is not published ahead of the app, ${pinned ? 'though its default view is one of the app\u2019s components' : 'and it has no default view to pin'}`, async () => {
    const s = scenario();
    const spec = pageSpec();
    assert.strictEqual(validateAppSpec(spec).ok, true);
    const first = await s.build(spec, { phases: NO_PAGES });
    assert.strictEqual(s.org.publishLog(first.mark)[0], 'tables contoso_item, contoso_nav, contoso_stats', 'the first build creates the app: the navigation\u2019s tables, and the chart\u2019s');
    await s.makerEditsForm('contoso_page_only', 'Unrelated draft on a data-only table');
    if (pinned) s.appPinsDefaultViewOf('contoso_page_only');
    const { mark } = await s.build(spec, { phases: NO_PAGES });
    assert.deepStrictEqual(s.unfinished(), ['Unrelated draft on a data-only table'], 'what a maker left on that table is not released');
    assert.deepStrictEqual(s.org.publishLog(first.mark).filter((line) => line.includes('contoso_page_only')), [], 'no request of the first build or of the rebuild names it');
    assert.strictEqual(s.org.publishLog(mark)[0], 'tables contoso_item, contoso_stats', 'the rebuild writes no sitemap (the page entry waits for the pages phase), so the SDK adds no form: what the build changed and what the app holds, and not the navigation\u2019s Nav');
  });
}

// --- Charts ------------------------------------------------------------------------------------------------------------------

test('a chart the build creates on a table the app does not hold is published with that table before the app', async () => {
  const s = scenario();
  await s.build(makeSpec());
  const grown = makeSpec();
  grown.charts.push({ entity: 'contoso_lookup', name: 'Lookup By Name', chartType: 'Pie', groupBy: 'contoso_name', measure: 'count' });
  const { mark } = await s.build(grown);
  const calls = s.org.calls.slice(mark);
  const created = indexOfFirst(calls, (c) => c.method === 'POST' && c.path.startsWith('/savedqueryvisualizations'));
  const published = indexOfFirst(calls, isTablePublish('contoso_lookup'));
  assert.ok(created >= 0 && published > created && published < indexOfFirst(calls, isAppPublish), 'created, then published, before the app');
  assert.deepStrictEqual(s.unfinished(), []);
});

test('a changed chart description is published with its table before the app\u2019s first publish, not after it', async () => {
  const s = scenario();
  await s.build(makeSpec());
  const changed = makeSpec();
  changed.charts[0].description = 'v2';
  const { mark } = await s.build(changed);
  const calls = s.org.calls.slice(mark);
  const saved = indexOfFirst(calls, (c) => c.method === 'PATCH' && c.path.startsWith('/savedqueryvisualizations('));
  const published = indexOfFirst(calls, isTablePublish('contoso_stats'));
  assert.ok(saved >= 0, 'the description is written');
  assert.ok(published > saved && published < indexOfFirst(calls, isAppPublish), 'published after it is written and before the app');
  assert.deepStrictEqual(s.unfinished(), []);
  assert.strictEqual(s.org.publishLog(mark).length, 3, 'still three publishes');
});

// --- A request that is refused ------------------------------------------------------------------------------------------------

test('when the request before the app is refused the build says plainly that the protection did not apply, names the chart description it wrote, and goes on', async () => {
  const s = scenario();
  await s.build(makeSpec());
  const changed = makeSpec();
  changed.charts[0].description = 'v2';
  s.org.refuseNextTablePublish(400);
  const { outcome, mark, warnings } = await s.build(changed);
  assert.strictEqual(outcome.ok, true, 'the build goes on');
  assert.deepStrictEqual(s.org.publishLog(mark), [
    'tables contoso_item, contoso_nav, contoso_stats', // refused
    'tables contoso_item', // what the build reconciled is published through the SDK, as before
    'app',
    'tables contoso_item, contoso_stats + app',
  ]);
  const line = warnings.find((w) => /could not publish/.test(w));
  assert.ok(line, warnings.join('\n'));
  assert.match(line, /could not publish tables contoso_nav, contoso_stats before the app/);
  assert.match(line, /the description of chart Stats By Kind/, 'what this build wrote is named');
  assert.match(line, /HTTP 400/, 'with the platform\u2019s refusal');
  assert.match(line, /did not apply/, 'the protection is said to have failed');
  assert.match(line, /not been measured/, 'what the order does to a chart description is not claimed');
  assert.match(line, /The app holds, or this build's write of it adds, forms of contoso_nav: a label someone saved/, 'the navigation\u2019s table is one whose forms the write adds');
  assert.ok(!/forms of [^:]*contoso_stats/.test(line), 'the app holds a chart of Stats and no form: no label risk is claimed for it');
});

test('a table that carries this build\u2019s chart description AND a form a maker saved gets both warnings when the request before the app is refused', async () => {
  const s = scenario();
  const spec = makeSpec();
  spec.views = [];
  spec.forms = [];
  spec.appShell.areas[0].groups[0].subAreas = [{ entity: 'contoso_stats', title: 'Stats' }];
  await s.build(spec);
  await s.makerEditsForm('contoso_stats', 'Maker label on the chart table', { inApp: true });
  spec.charts[0].description = 'v2';
  s.org.refuseNextTablePublish(400);
  const { outcome, mark, warnings } = await s.build(spec);
  assert.strictEqual(outcome.ok, true, 'the build goes on');
  assert.deepStrictEqual(s.org.publishLog(mark), ['tables contoso_stats', 'app', 'tables contoso_stats + app'], 'nothing else is published before the app: no fallback hides the risk');
  const line = warnings.find((w) => /could not publish/.test(w));
  assert.ok(line, warnings.join('\n'));
  assert.match(line, /This build saved the description of chart Stats By Kind on contoso_stats/);
  assert.match(line, /Whether the app's publish holds back a chart's description saved before it has not been measured/);
  assert.match(line, /The app holds forms of contoso_stats: a label someone saved on a form there and did not publish may stay unpublished once the app is published/, 'the form risk is not dropped because the table also carries a chart');
  assert.match(line, /may have to be saved again and then published with its table before the app\./);
});

// --- What the app holds cannot be proven ---------------------------------------------------------------------------------------
//
// The request then names what the build changed and what its own write of the app adds (which needs no read), and the build says which proof failed.

test('when the app\u2019s form components cannot be read the build publishes only what it changed and what its write adds, says which read failed, advises no publish of a table it could not prove, and covers the held form on the run that can read it', async () => {
  const s = scenario();
  await s.build(makeSpec());
  await s.makerEditsForm('contoso_retained', 'Form a maker added to the app', { inApp: true });
  await s.makerEditsForm('contoso_lookup', 'Unrelated unfinished form');
  const release = s.org.intercept(readsComponentsOfType(60), refuses(500, 'simulated read refusal'));
  const blind = await s.build(makeSpec());
  assert.strictEqual(blind.outcome.ok, true);
  assert.deepStrictEqual(s.org.publishLog(blind.mark), ['tables contoso_item, contoso_nav', 'app', 'tables contoso_item + app'], 'exactly what it published before it read anything: the reconciled table and the navigation\u2019s, and nothing it cannot prove');
  assert.deepStrictEqual(s.unfinished().sort(), ['Form a maker added to the app', 'Unrelated unfinished form']);
  const said = blind.warnings.filter((w) => /could not tell which tables/.test(w));
  assert.strictEqual(said.length, 1, blind.warnings.join('\n'));
  assert.match(said[0], /could not tell which tables the forms and charts the app already holds belong to \(app component type 60 could not be read \(.*500.*\)\)/, 'which proof failed');
  assert.match(said[0], /so before the app's own publish it published only the tables this build changed and the navigation's tables, whose Main forms its own write of the app adds/);
  assert.match(said[0], /Run the build again once the cause is cleared: it then publishes the tables whose forms or charts the app holds before the app's own publish/);
  assert.ok(!/contoso_retained|contoso_lookup/.test(said[0]), 'no table it could not prove is named');
  assert.ok(!/Publish (that|those|the)[^.]*in Power Apps/i.test(said[0]), 'and none is recommended for publishing');
  release();
  const sighted = await s.build(makeSpec());
  assert.deepStrictEqual(s.org.publishLog(sighted.mark)[0], 'tables contoso_item, contoso_nav, contoso_retained, contoso_stats', 'the run that can read what the app holds publishes the held form\u2019s table');
  assert.deepStrictEqual(s.unfinished(), ['Unrelated unfinished form'], 'and still not the one it cannot prove is the app\u2019s');
  assert.deepStrictEqual(sighted.warnings.filter((w) => /could not (publish|tell|read)/.test(w)), []);
});

test('a form component no layer answers a row for makes the read incomplete: the build does not claim a complete inventory, and publishes only what it changed and what its write adds', async () => {
  const s = scenario();
  await s.build(makeSpec());
  const formid = await s.makerEditsForm('contoso_lookup', 'Unresolved app-held form', { inApp: true });
  // The component list names the form, and the lookup of its table, in the saved layer, answers 200 with no row: a stale component, a record the caller may not read.
  s.org.intercept((c) => isFormTableLookup(c) && c.path.includes(formid), () => rowsOf([]));
  const { mark, warnings } = await s.build(makeSpec());
  assert.deepStrictEqual(s.org.publishLog(mark), ['tables contoso_item, contoso_nav', 'app', 'tables contoso_item + app']);
  assert.deepStrictEqual(s.unfinished(), ['Unresolved app-held form'], 'a table that cannot be proven is left alone');
  const said = warnings.filter((w) => /could not tell which tables/.test(w));
  assert.strictEqual(said.length, 1, warnings.join('\n'));
  assert.ok(said[0].includes(formid), 'the component it could not identify is named');
  assert.ok(!/contoso_lookup/.test(said[0]));
});

// The answer to the lookup of the forms\u2019 tables is read strictly: a row counts for a form the app holds, and for no other, and what it says of the table has
// to be a table. The rows below are answered for the two forms the app holds that the build can name, Item\u2019s (created by the build) and the held form\u2019s.
const heldFormScenario = async () => {
  const s = scenario();
  await s.build(makeSpec());
  const held = await s.makerEditsForm('contoso_retained', 'Held form', { inApp: true });
  const unrelated = await s.makerSavesForm('contoso_lookup', 'Unrelated lookup draft');
  const item = s.org.fake.rows('systemforms').find((r) => r.data.objecttypecode === 'contoso_item').data.formid;
  return { s, held, unrelated, item };
};
const COMPLETE = 'tables contoso_item, contoso_nav, contoso_retained, contoso_stats';
const WHAT_THE_BUILD_CHANGED = 'tables contoso_item, contoso_nav';

for (const [name, answer, complete] of [
  ['a row for a form the app does not hold, and a row that names no form at all, both on the lookup table', ({ item, held, unrelated }) => [{ formid: item, objecttypecode: 'contoso_item' }, { formid: held, objecttypecode: 'contoso_retained' }, { formid: unrelated, objecttypecode: 'contoso_lookup' }, { objecttypecode: 'contoso_lookup' }], true],
  ['the same form answered in both layers', ({ item, held }) => [{ formid: item, objecttypecode: 'contoso_item' }, { formid: held, objecttypecode: 'contoso_retained' }, { formid: held.toUpperCase(), objecttypecode: 'contoso_retained' }], true],
  ['one form answered with two different tables', ({ item, held }) => [{ formid: item, objecttypecode: 'contoso_item' }, { formid: held, objecttypecode: 'contoso_retained' }, { formid: held, objecttypecode: 'contoso_lookup' }], false],
  ['a table that is only whitespace', ({ item, held }) => [{ formid: item, objecttypecode: 'contoso_item' }, { formid: held, objecttypecode: '   ' }], false],
  ['a table that is a number', ({ item, held }) => [{ formid: item, objecttypecode: 'contoso_item' }, { formid: held, objecttypecode: 12345 }], false],
]) {
  test(`strict resolution: ${name} ${complete ? 'adds no table, and the read stays complete' : 'keeps the read from being complete, so only what the build changed and its write adds is published'}`, async () => {
    const { s, held, unrelated, item } = await heldFormScenario();
    s.org.intercept(isFormTableLookup, () => rowsOf(answer({ item, held, unrelated })));
    const { mark, warnings } = await s.build(makeSpec());
    const said = warnings.filter((w) => /could not tell which tables/.test(w));
    if (complete) {
      assert.deepStrictEqual(s.org.publishLog(mark)[0], COMPLETE, 'the tables the app proves it holds forms and charts of, and never the lookup table');
      assert.deepStrictEqual(said, [], 'the answer proves every component: nothing is left unproven');
      assert.deepStrictEqual(s.unfinished(), ['Unrelated lookup draft'], 'what a maker left on a table the app does not hold is not released');
    } else {
      assert.deepStrictEqual(s.org.publishLog(mark)[0], WHAT_THE_BUILD_CHANGED, 'no table the answer names is taken for one the app holds');
      assert.strictEqual(said.length, 1, warnings.join('\n'));
      assert.match(said[0], /could not be fully identified/);
      assert.deepStrictEqual(s.unfinished().sort(), ['Held form', 'Unrelated lookup draft'], 'and neither draft is released');
    }
    assert.strictEqual(s.org.publishLog(mark).length, 3, 'the same three publishes');
  });
}

// Each read the proof rests on, refused, malformed or lost, ends in the same fallback and the same one warning: the build goes on, publishes what it changed
// and what its write adds, and names no table it could not prove. The denial is of the new read alone: the SDK reads the app again later in the build.
// (Every read in every one of those ways is pinned in table-publish.test.js; these run the real SDK through one way of each, and a description the build wrote.)
const isLayerRead = (c) => c.method === 'GET' && /^\/appmodules\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple/.test(c.path);
for (const [what, how, match, answer, withChartWrite] of [
  ['the app\u2019s layer', 'refused', isLayerRead, refuses(403, 'injected denial'), false],
  ['the chart components', 'malformed', readsComponentsOfType(59), () => rowsOf({}), false],
  ['the form components', 'lost to the network', readsComponentsOfType(60), () => { throw new Error('injected transport loss'); }, false],
  ['the lookup of the forms\u2019 tables', 'refused', isFormTableLookup, refuses(500, 'injected refusal'), false],
  ['the lookup of the forms\u2019 tables', 'malformed', isFormTableLookup, () => rowsOf({}), true],
]) {
  test(`${what} ${how}${withChartWrite ? ', with a chart description written in the same build' : ''}: the build goes on and publishes what it changed and what its write adds, with one warning`, async () => {
    const s = scenario();
    const spec = makeSpec();
    await s.build(spec);
    await s.makerEditsForm('contoso_retained', 'Held form outside the spec', { inApp: true });
    await s.makerEditsForm('contoso_lookup', 'Unrelated lookup draft');
    if (withChartWrite) spec.charts[0].description = 'v2 during an unreadable inventory';
    s.org.intercept(onlyFirst(match), answer);
    const { outcome, mark, warnings } = await s.build(spec);
    assert.strictEqual(outcome.ok, true);
    assert.deepStrictEqual(s.org.publishLog(mark), withChartWrite
      ? ['tables contoso_item, contoso_nav, contoso_stats', 'app', 'tables contoso_item, contoso_stats + app']
      : [WHAT_THE_BUILD_CHANGED, 'app', 'tables contoso_item + app']);
    assert.strictEqual(warnings.filter((w) => /could not tell which tables/.test(w)).length, 1, warnings.join('\n'));
    assert.ok(!warnings.some((w) => /contoso_lookup|contoso_retained|Publish (that|those|these) tables? in Power Apps/.test(w)), 'no table it could not prove is named or recommended');
    assert.deepStrictEqual(s.unfinished().sort(), ['Held form outside the spec', 'Unrelated lookup draft']);
  });
}

test('a large membership is looked up twenty forms to a request, with every answer counted and no table metadata read', async () => {
  const s = scenario();
  await s.build(makeSpec());
  for (let i = 0; i < 45; i += 1) await s.makerEditsForm('contoso_retained', `Held form ${i}`, { inApp: true });
  const { mark } = await s.build(makeSpec());
  const calls = s.org.calls.slice(mark);
  const before = calls.slice(0, indexOfFirst(calls, isTablesPublish));
  assert.deepStrictEqual(before.filter(isFormTableLookup).map((c) => (c.path.match(/formid eq /g) || []).length), [20, 20, 6], 'the 45 held forms and Item\u2019s own');
  assert.deepStrictEqual(before.filter((c) => /^\/EntityDefinitions\([0-9a-f-]{36}\)/i.test(c.path)), []);
  assert.deepStrictEqual(s.org.publishLog(mark), [COMPLETE, 'app', 'tables contoso_item + app']);
});

// The component list is read page by page: a continuation the platform sends is an absolute link, and a page that fails is a list that cannot be trusted to be
// whole. (A malformed page, a repeated link and one that is no link are pinned in app-components.test.js, where the pages are read.)
for (const kind of ['good', 'refused']) {
  test(`a component list that continues on a second page: ${kind === 'good' ? 'the second page\u2019s form counts' : 'a refused continuation keeps the read from being complete'}`, async () => {
    const s = scenario();
    await s.build(makeSpec());
    await s.makerEditsForm('contoso_retained', 'First-page held form', { inApp: true });
    const second = await s.makerEditsForm('contoso_lookup', 'Second-page held form', { inApp: true });
    const forms = s.org.components.filter((c) => c.componenttype === 60);
    const next = `${s.org.origin}/api/data/v9.0/appmodulecomponents?$skiptoken=next-page`;
    let followed = 0;
    s.org.intercept(onlyFirst(readsComponentsOfType(60)), () => rowsOf(forms.filter((c) => c.objectid !== second), { '@odata.nextLink': next }));
    s.org.intercept((c) => c.method === 'GET' && c.path.includes('$skiptoken=next-page'), () => {
      followed += 1;
      return kind === 'refused' ? refuses(500, 'injected continuation refusal')() : rowsOf(forms.filter((c) => c.objectid === second));
    });
    const { outcome, mark, warnings } = await s.build(makeSpec());
    assert.strictEqual(outcome.ok, true);
    assert.strictEqual(followed, 1, 'the link is followed once');
    if (kind === 'good') {
      assert.strictEqual(s.org.publishLog(mark)[0], 'tables contoso_item, contoso_lookup, contoso_nav, contoso_retained, contoso_stats');
      assert.deepStrictEqual(warnings.filter((w) => /could not tell which tables/.test(w)), []);
    } else {
      assert.strictEqual(s.org.publishLog(mark)[0], WHAT_THE_BUILD_CHANGED);
      assert.strictEqual(warnings.filter((w) => /could not tell which tables/.test(w)).length, 1, warnings.join('\n'));
    }
  });
}

// --- Cost, and the restricted app --------------------------------------------------------------------------------------------

test('the read of what the app holds is only its form and chart components: no table metadata and no view is read before the tables are published', async () => {
  const s = scenario();
  await s.build(makeSpec());
  for (let i = 0; i < 50; i += 1) s.org.components.push({ componenttype: 1, objectid: s.org.fake.entityId(`contoso_large${i}`) });
  const { mark } = await s.build(makeSpec());
  const calls = s.org.calls.slice(mark);
  const before = calls.slice(0, indexOfFirst(calls, isTablesPublish));
  assert.deepStrictEqual(before.filter((c) => /^\/EntityDefinitions\([0-9a-f-]{36}\)/i.test(c.path)), [], 'a table component\u2019s metadata is never read: fifty of them cost nothing');
  assert.deepStrictEqual(before.filter((c) => /^\/appmodulecomponents/.test(c.path)).map((c) => Number((/componenttype eq (\d+)/.exec(c.path) || [])[1])), [59, 60], 'one read per kind of component that counts');
  assert.deepStrictEqual(before.filter((c) => /^\/savedqueries\?/.test(c.path) && /savedqueryid eq/.test(c.path)), [], 'and the views are not looked up');
  assert.strictEqual(s.org.publishLog(mark).length, 3);
});

test('a restricted app (a Main-form list and a table pinned only in app.tables) sends three publishes on a rebuild: a listed table counts for the forms the list keeps, and the pinned table is not named', async () => {
  const s = scenario();
  const spec = makeSpec();
  spec.minimumPluginVersion = '2.13.0';
  spec.app.tables = ['contoso_hidden'];
  spec.app.mainForms = { contoso_item: ['Item'] };
  spec.forms.push({ entity: 'contoso_item', name: 'Excluded Item', layout: 'auto' });
  assert.strictEqual(validateAppSpec(spec).ok, true);
  const first = await s.build(spec);
  const heldForms = new Set(s.org.components.filter((c) => c.componenttype === 60).map((c) => c.objectid));
  const heldNames = s.org.fake.rows('systemforms').filter((r) => heldForms.has(r.data.formid)).map((r) => r.data.name);
  assert.deepStrictEqual(heldNames, ['Item'], 'the list keeps the second Main form out of the app');
  assert.ok(s.org.components.some((c) => c.componenttype === 1 && c.objectid === s.org.fake.entityId('contoso_hidden')), 'the table is pinned');
  assert.deepStrictEqual(s.org.publishLog(first.mark), ['tables contoso_item, contoso_nav, contoso_stats', 'app', 'app', 'tables contoso_item, contoso_stats + app'], 'Item is listed with a form the app will hold; the second app publish is the pin\u2019s');
  const rebuild = await s.build(spec);
  assert.deepStrictEqual(s.org.publishLog(rebuild.mark), ['tables contoso_item, contoso_nav, contoso_stats', 'app', 'tables contoso_item + app']);
  assert.ok(!s.org.publishLog().some((line) => line.includes('contoso_hidden')), 'a table that is only pinned is not named by any request');
});

test('a Main-form list is honoured: the form it leaves out is not one the build\u2019s write adds, and the table is named because the forms it keeps are', async () => {
  const s = scenario();
  const spec = makeSpec();
  spec.minimumPluginVersion = '2.13.0';
  spec.app.mainForms = { contoso_item: ['Item'] };
  spec.forms.push({ entity: 'contoso_item', name: 'Excluded Item', layout: 'auto' });
  await s.build(spec);
  // A later edit of the form the list leaves out, and of a form a maker adds to Nav, which the list does not mention.
  const excluded = s.org.fake.rows('systemforms').find((r) => r.data.name === 'Excluded Item').data.formid;
  const navForm = await s.makerEditsForm('contoso_nav', 'Nav form edited after the app was created');
  const { mark } = await s.build(spec);
  assert.ok(!s.org.components.some((c) => c.objectid === excluded), 'the app never holds the form the list leaves out');
  assert.ok(s.org.components.some((c) => c.componenttype === 60 && c.objectid === navForm), 'while the table the list does not mention gets all its active Main forms');
  assert.strictEqual(s.org.publishLog(mark)[0], 'tables contoso_item, contoso_nav, contoso_stats');
  assert.deepStrictEqual(s.unfinished(), []);
});

test('without --publish nothing is published ahead of the app but what the reconciles publish themselves', async () => {
  const s = scenario();
  await s.build(makeSpec(), { publish: false });
  const { mark } = await s.build(makeSpec(), { publish: false });
  assert.deepStrictEqual(s.org.publishLog(mark), ['tables contoso_item', 'tables contoso_item', 'app']);
  assert.ok(!s.org.calls.slice(mark).some((c) => /^\/appmodulecomponents/.test(c.path) && /componenttype eq (59|60)\b/.test(c.path)), 'and the app\u2019s components are not read for it');
});

// --- A build that stops before its publish phase -----------------------------------------------------------------------------
//
// With every publish of tables refused, the build stops before the app is written (the request before the app, and then the SDK\u2019s publish of what it
// reconciled, are refused). The CLI settles what the build owed and then says what the spec\u2019s tables still hold saved and not published: a read of every
// table the spec names, the navigation\u2019s, the lookup\u2019s and a page\u2019s included, which publishes none of the ones the app does not hold.
for (const settleSucceeds of [true, false]) {
  test(`a build stopped by a refused table publish, ${settleSucceeds ? 'with the settle allowed' : 'with the settle refused too'}: the app is not published, and the diagnostic reads every table the spec names`, async () => {
    const s = scenario();
    const spec = pageSpec();
    await s.build(spec, { phases: NO_PAGES });
    await s.makerSavesForm('contoso_nav', 'Draft on nav-only table');
    await s.makerSavesForm('contoso_lookup', 'Draft on lookup-only table');
    await s.makerSavesForm('contoso_page_only', 'Draft on page-only table');
    fs.writeFileSync(path.join(s.dir, 'Overview.tsx'), 'export default function Overview() { return null; }\n');
    spec.charts[0].description = 'v2';
    spec.views[0].columns = ['contoso_name', 'contoso_code', 'contoso_lookupid'];
    spec.views[0].description = 'View edit saved before the halted publish';
    const sdk = await s.makeSdk();
    const mark = s.org.calls.length;
    const warnings = [];
    let halted;
    let stage = 'build';
    s.org.intercept((c) => isTablesPublish(c) && (stage === 'build' || !settleSucceeds), refuses(400, 'injected refusal until the engine halts'));
    await assert.rejects(buildModelApp(spec, { apply: true, publish: true, maxRetries: 0, appDir: s.dir, workspaceDir: s.dir }, {
      sdk,
      warn: (w) => warnings.push(String(w)),
      runBuild: async (runSpec, options) => {
        try {
          return await runSdkBuild(runSpec, { ...options, phases: PHASES, env: s.org.origin, genpage: s.noPageBackend });
        } catch (e) {
          halted = e;
          stage = 'settle';
          throw e;
        }
      },
    }), (e) => e === halted && e.code === 'reconciled-publish-failed');
    const requests = s.org.calls.slice(mark);
    assert.ok(!requests.some(isAppPublish), 'the refusal stops the app from being published');
    assert.ok(!requests.some(isAppCreate) && !requests.some((c) => c.method === 'POST' && c.path === '/AddAppComponents'), 'and from being written');
    const diagnostic = requests.filter((c) => /^\/(savedqueries|systemforms|savedqueryvisualizations)\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\)\?.*\$filter=[a-z]+ eq '/.test(c.path));
    assert.strictEqual(diagnostic.length, 3, 'one read of the saved layer per collection');
    for (const read of diagnostic) {
      for (const name of ['contoso_nav', 'contoso_lookup', 'contoso_page_only']) assert.ok(read.path.includes(`'${name}'`), `${name} is read: the diagnostic is as wide as the spec`);
    }
    assert.match(warnings.at(-1), /Draft on page-only table/, 'what a maker left on a table only a page reads is said, not published');
    const drafts = s.unfinished().filter((name) => /^Draft on /.test(name)).sort();
    assert.deepStrictEqual(drafts, ['Draft on lookup-only table', 'Draft on nav-only table', 'Draft on page-only table'], 'and none of the drafts was released by the settle');
    assert.strictEqual(s.unfinished().includes('Items'), !settleSucceeds, 'the view the build saved is live when the settle was allowed, and not when it was refused');
  });
}

// --- Every way the build writes the app --------------------------------------------------------------------------------------
//
// The request before the app is made before the FIRST write of the app, whichever writer that is. Besides the app step (the create and the push of an existing
// app) the build writes the app in the pages finalizer, in the placement of the default views the pages need (which pushes and publishes the app by itself,
// inside the page backend), in the publish phase and in the re-issue of the AI features. A changed-only re-upload of a page, which the CLI allows on --apply,
// runs the pages phase alone: with no app step and no finalizer, so the placement is the only writer it has, and it repairs a default view a maker took out of the app.
//
// The pages in these runs go through the REAL page backend over a stateful fake of the page service, and the placement of default views is the real one over the
// app's own fake. Nothing of the page is stubbed but the environment they run in.
const PAGE_CODE = "import * as React from 'react';\nexport default function Overview() { return <div>Overview</div>; }\n";

// The scenario above plus one generative page, which reads `contoso_page_only`. `t` removes the two page backends' throwaway workspaces.
function pageScenario(t) {
  const s = scenario();
  const server = new FakeGenPageServer();
  server.serveTable({ ...ACCOUNT_TABLE, logicalName: 'contoso_page_only', schemaName: 'contoso_PageOnly', entitySetName: 'contoso_page_onlys' });
  s.org.fake.seedDefaultViews('contoso_page_only', 'Page Data');
  const pages = makeGenpageSdk(s.org.origin, { httpClient: server.http() });
  // The placement's transport is the plugin's own client in a run (host/sdk-http-client.js), which can send a change set (`postRaw`), so the bundle's pin may take its guarded
  // form (host/app-component-scope.js, THE SDK'S GUARDED PIN). The page backend does not send that change set for an app it is editing; one that reaches the app's fake was sent.
  const placement = makeGenpageSdk(s.org.origin, {
    httpClient: { ...s.org.httpClient, postRaw: async (url) => assert.fail(`the placement sent a change set the page backend does not send: POST ${url}`) },
  });
  t.after(async () => { await pages.dispose(); await placement.dispose(); });
  const updates = [];
  const backend = {
    enumerateEnv: (...args) => pages.enumerateEnv(...args),
    fileVersions: (...args) => pages.fileVersions(...args),
    // The two reads the build makes before it records a page as published, and again before it trusts that record (host/sdk-build.js `provedVersions`, `publishesStillStanding`):
    // the version of the page's own row beside its files', and its published copy read back. A backend without them certifies nothing, so every rebuild would publish the page
    // again — and the fast route below would publish it ahead of the app.
    projectVersions: (...args) => pages.projectVersions(...args),
    publishedDiffers: (...args) => pages.publishedDiffers(...args),
    create: async (options) => {
      const result = await pages.create(options);
      s.org.pages.set(result.pageId, { uxagentprojectid: result.pageId, name: options.name, componentstate: 0 });
      return result;
    },
    update: async (id, options) => {
      const result = await pages.update(id, options);
      updates.push({ id, sent: options.source, result });
      return result;
    },
    placeInApp: (appId, options) => placement.placeInApp(appId, options),
  };
  const file = path.join(s.dir, 'Overview.tsx');
  fs.writeFileSync(file, PAGE_CODE);
  return { ...s, backend, updates, file, spec: pageSpec(), build: (spec, options = {}) => s.build(spec, { genpage: backend, ...options }) };
}

// What a maker leaves between two builds: the default view the first build pinned is out of the app's components, a Main form was added to the navigation's table and
// is not an app component yet, a form the app holds has a label saved and not published, and a table only the page reads has a draft. Every edit goes through the fake
// itself, so none of it is among the requests a build is asserted to send.
async function afterTheMaker(p, { removeView = true } = {}) {
  const view = p.org.fake.rows('savedqueries').find((r) => r.data.returnedtypecode === 'contoso_page_only' && r.data.isdefault).data.savedqueryid;
  const at = p.org.components.findIndex((c) => c.objectid === view);
  assert.ok(at >= 0, 'the first build pinned the default view of the page\u2019s table');
  if (removeView) p.org.components.splice(at, 1);
  const added = await p.makerEditsForm('contoso_nav', 'Main form added to the navigation table');
  const held = await p.makerEditsForm('contoso_retained', 'Form the app holds, label saved and not published', { inApp: true });
  await p.makerSavesForm('contoso_page_only', 'Draft on the page-only table');
  assert.ok(!p.org.components.some((c) => c.objectid === added), 'the app does not hold the new form yet: its component list cannot prove it');
  return { view, added, held };
}

// A page file that differs from the last build's only by a byte order mark: the build reads the text without it, so the page holds exactly what it is sent, and the
// change classifier (the real one, over the real content hashes, which hash the file's bytes) calls it a pages-only change.
function editByBomOnly(p) {
  const read = (relative) => fs.readFileSync(path.join(p.dir, relative));
  const prior = annotateContentHashes(p.spec, read);
  fs.writeFileSync(p.file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(PAGE_CODE)]));
  return { prior, classification: classifyChanges(annotateContentHashes(p.spec, read), prior) };
}

// What the CLI runs for that change (host/changed-only-flow.js): the pages phase alone, with the app's id, and without the sitemap finalizer.
const fastRun = (p, prior, { publish = true, ...extra } = {}) => p.build(p.spec, {
  publish,
  phases: ['pages'],
  extra: { changedOnly: { fastApply: true, resolvedAppId: p.org.appId(), skipSitemapFinalize: true, selectedKeys: ['overview'] }, baselineSpec: prior, ...extra },
});
const firstWriteOf = (requests) => requests.findIndex((c) => c.method !== 'GET');
const HELD_AND_ADDED = 'tables contoso_item, contoso_nav, contoso_retained, contoso_stats'; // Item and Stats: the forms and the chart the app holds; Retained: a form a maker added; Nav: its Main forms are what the push adds
// The placement's push goes through the page backend's own transport, which limits its AddAppComponents to the view it pins (host/app-component-scope.js): it adds no Main form, so the request
// before it names only the tables of the forms and charts the app holds — not Nav, whose Main form a maker added after the first build and the app does not hold.
const HELD = 'tables contoso_item, contoso_retained, contoso_stats';

test('the supported fast route — a page edited only by a BOM, which has to pin a default view the app lost — publishes the tables the app holds forms of before the placement writes the app, whose push adds the view and no form', async (t) => {
  const p = pageScenario(t);
  assert.strictEqual((await p.build(p.spec)).outcome.ok, true, 'the first build');
  const maker = await afterTheMaker(p);
  const { prior, classification } = editByBomOnly(p);
  assert.deepStrictEqual([classification.verdict, classification.changedPhases], ['fast', ['pages']], 'the real classifier sends this change down the fast route');
  const run = await fastRun(p, prior);
  assert.strictEqual(run.outcome.ok, true);
  assert.deepStrictEqual([p.updates.at(-1).sent === PAGE_CODE, p.updates.at(-1).result.publish.kind], [true, 'skipped'], 'the page holds what it is sent: its publish is skipped, so no publish of the page stands between the maker\u2019s save and the app\u2019s');
  const requests = p.org.calls.slice(run.mark);
  assert.deepStrictEqual(p.org.publishLog(run.mark), [HELD, 'app'], 'two publishes: the one request for the tables, then the placement\u2019s publish of the app (the route used to send the second alone)');
  assert.strictEqual(firstWriteOf(requests), requests.findIndex(isTablesPublish), 'the request is the first write of the run: nothing writes or publishes the app before it');
  assert.strictEqual(requests.findIndex(pinsForm(maker.added)), -1, 'the push pins no form: the page backend limits it to the view it came to pin');
  assert.ok(!p.org.components.some((c) => c.componenttype === 60 && c.objectid === maker.added), 'so the Main form a maker added to the navigation\u2019s table is not put in the app');
  assert.ok(p.org.components.some((c) => c.objectid === maker.view), 'and the default view it came to repair is pinned');
  assert.deepStrictEqual(p.unfinished().sort(), ['Draft on the page-only table', 'Main form added to the navigation table'], 'the form the app holds is live; the push adds no form, so what a maker left on Nav and on the table only the page reads is not released');
  assert.ok(!p.org.publishLog().some((line) => line.includes('contoso_page_only')), 'no request names that table: the placement pins a view of it, which is no form or chart');
  assert.deepStrictEqual(run.warnings.filter((w) => /could not (publish|tell|read)/.test(w)), []);
});

test('the same fast route with nothing to repair writes and publishes nothing, as before: no request names a table, and what the app holds is not even read', async (t) => {
  const p = pageScenario(t);
  await p.build(p.spec);
  await afterTheMaker(p, { removeView: false });
  const { prior } = editByBomOnly(p);
  const run = await fastRun(p, prior);
  assert.strictEqual(run.outcome.ok, true);
  const requests = p.org.calls.slice(run.mark);
  assert.deepStrictEqual(requests.filter((c) => c.method !== 'GET'), [], 'not one write: every default view is pinned, so the placement has nothing to do');
  assert.deepStrictEqual(p.org.publishLog(run.mark), []);
  assert.ok(!requests.some(readsComponentsOfType(60)) && !requests.some(readsComponentsOfType(59)), 'and the request before the app is not prepared for a write that is not made');
  assert.ok(p.unfinished().includes('Form the app holds, label saved and not published'), 'what a maker saved is left as it was: this run publishes nothing');
});

test('the fast route without --publish repairs the view as it always did, and publishes no table ahead of the app', async (t) => {
  const p = pageScenario(t);
  await p.build(p.spec);
  await afterTheMaker(p);
  const { prior } = editByBomOnly(p);
  const run = await fastRun(p, prior, { publish: false });
  assert.strictEqual(run.outcome.ok, true);
  assert.deepStrictEqual(p.org.publishLog(run.mark), ['app'], 'the placement\u2019s own publish: the --publish gate is the flag');
  assert.ok(!p.org.calls.slice(run.mark).some(readsComponentsOfType(60)), 'and the app\u2019s components are not read');
});

test('the fast route\u2019s request refused: the app is still written, once, and the build says its protection did not apply', async (t) => {
  const p = pageScenario(t);
  await p.build(p.spec);
  await afterTheMaker(p);
  const { prior } = editByBomOnly(p);
  p.org.refuseNextTablePublish(400);
  const run = await fastRun(p, prior);
  assert.strictEqual(run.outcome.ok, true, 'a refusal does not stop the build');
  assert.deepStrictEqual(p.org.publishLog(run.mark), [HELD, 'app'], 'the request was sent once, before the app, and not again by the placement');
  const said = run.warnings.filter((w) => /could not publish tables/.test(w));
  assert.strictEqual(said.length, 1, run.warnings.join('\n'));
  assert.match(said[0], /could not publish tables contoso_item, contoso_retained, contoso_stats before the app \(PublishXml answered HTTP 400/);
  assert.match(said[0], /The app holds forms of contoso_item, contoso_retained:/, 'the push adds no form, so no table is worded as one the write adds');
});

test('the fast route when the app\u2019s form components cannot be read publishes no table ahead of the app — its push adds no form, and no held table can be proven — and says which read failed', async (t) => {
  const p = pageScenario(t);
  await p.build(p.spec);
  await afterTheMaker(p);
  const { prior } = editByBomOnly(p);
  p.org.intercept(readsComponentsOfType(60), refuses(500, 'simulated read refusal'));
  const run = await fastRun(p, prior);
  assert.strictEqual(run.outcome.ok, true);
  assert.deepStrictEqual(p.org.publishLog(run.mark), ['app'], 'nothing it cannot prove: the placement\u2019s push adds no form, and which tables the app holds forms of cannot be read');
  const said = run.warnings.filter((w) => /could not tell which tables/.test(w));
  assert.strictEqual(said.length, 1, run.warnings.join('\n'));
  assert.match(said[0], /so before the app's own publish it published only the tables this build changed\. /);
  assert.ok(p.unfinished().includes('Form the app holds, label saved and not published'), 'a table that cannot be proven is left alone');
});

// --- The navigation a writer pushes is the one it sends, not the spec's -------------------------------------------------------
//
// The placement of a default view does not push the spec's navigation: it fetches the app as the server holds it, adds the view it came to pin and pushes THAT, so
// the Main forms its push adds are those of the tables the SERVER's navigation names, and the Main-form list it carries is the fetched app's (none). A maker may have
// changed that navigation since the last build, and a changed-only re-upload of a page rewrites none (`skipSitemapFinalize`). The request names the tables of the
// navigation the push sends, and never the spec's; and it asks nothing of the spec's Main-form list, which this push does not apply.

// A maker saves a change to the app's navigation in the designer: `edit` turns the sitemap XML the server holds into the XML it holds from then on.
async function makerEditsNavigation(p, edit) {
  const base = `${p.org.origin}/api/data/v9.0`;
  const sitemapId = p.org.calls.find((c) => c.method === 'POST' && /^\/sitemaps(\?|$)/.test(c.path)).body.sitemapid;
  const held = await p.org.httpClient.get(`${base}/sitemaps(${sitemapId})`);
  const next = edit(held.body.sitemapxml);
  assert.notStrictEqual(next, held.body.sitemapxml, 'the edit changed the navigation');
  const saved = await p.org.httpClient.patch(`${base}/sitemaps(${sitemapId})`, { sitemapxml: next });
  assert.ok(saved.status < 300, `the fake accepted the navigation: ${saved.status}`);
}
// The navigation the SDK writes: <SubArea Id="sub_0_0_0" Entity="contoso_item" …><Titles>…</Titles></SubArea>
const withoutEntry = (table) => (xml) => xml.replace(new RegExp(`<SubArea\\b(?=[^>]*\\bEntity="${table}")[^>]*>[\\s\\S]*?</SubArea>`), '');
const retargeted = (from, to) => (xml) => xml.replace(`Entity="${from}"`, `Entity="${to}"`);
const withEntry = (table) => (xml) => xml.replace('</Group>', `<SubArea Id="maker_${table}" Entity="${table}"><Titles><Title LCID="1033" Title="${table}" /></Titles></SubArea></Group>`);
// A maker who takes a table out of the app takes its forms out of the app's components too.
function formsOutOfTheApp(p, table) {
  const forms = new Set(p.org.fake.rows('systemforms').filter((r) => r.data.objecttypecode === table).map((r) => r.data.formid));
  for (let i = p.org.components.length - 1; i >= 0; i -= 1) {
    if (p.org.components[i].componenttype === 60 && forms.has(p.org.components[i].objectid)) p.org.components.splice(i, 1);
  }
  assert.ok(![...forms].some((id) => p.org.components.some((c) => c.objectid === id)), `the app holds no form of ${table}`);
}
// The read of the Main forms of one table that resolves the spec's `app.mainForms` names:
//   GET /systemforms?$select=formid,name,formactivationstate,objecttypecode&$filter=objecttypecode eq 'contoso_item' and type eq 2
const readsMainFormCatalog = (c) => c.method === 'GET' && /^\/systemforms\?\$select=formid,name,formactivationstate,objecttypecode&\$filter=objecttypecode eq '[a-z_]+' and type eq 2$/.test(c.path);

test('the fast route over a navigation a maker took a table out of does not publish that table: its push adds no form of it, and the app holds none', async (t) => {
  const p = pageScenario(t);
  assert.strictEqual((await p.build(p.spec)).outcome.ok, true, 'the first build');
  const maker = await afterTheMaker(p);
  // Item is out of the app: no navigation entry and no form of it, and a form of it is saved and not published. The spec still names Item in its navigation, and a rebuild would put it back.
  await makerEditsNavigation(p, withoutEntry('contoso_item'));
  formsOutOfTheApp(p, 'contoso_item');
  await p.makerEditsForm('contoso_item', 'Unfinished form on the table the navigation no longer names');
  const { prior, classification } = editByBomOnly(p);
  assert.deepStrictEqual([classification.verdict, classification.changedPhases], ['fast', ['pages']]);
  const run = await fastRun(p, prior);
  assert.strictEqual(run.outcome.ok, true);
  assert.deepStrictEqual(p.org.publishLog(run.mark), ['tables contoso_retained, contoso_stats', 'app'], 'what the app holds forms and charts of (Retained, Stats): not Item, which the spec names and the app no longer holds, nor Nav, whose new Main form the push does not add');
  const requests = p.org.calls.slice(run.mark);
  assert.strictEqual(firstWriteOf(requests), requests.findIndex(isTablesPublish), 'the request is still the first write of the run');
  assert.ok(p.org.components.some((c) => c.objectid === maker.view), 'the default view the run came to repair is back in the app');
  assert.ok(!p.org.components.some((c) => c.componenttype === 60 && c.objectid === maker.added), 'the push adds no form, not even of the table the navigation still names: the page backend limits it to the view it pins');
  assert.deepStrictEqual(p.unfinished().sort(), ['Draft on the page-only table', 'Main form added to the navigation table', 'Unfinished form on the table the navigation no longer names'], 'the table the navigation no longer names keeps what a maker left on it, as Nav and a table only a page reads do');
  assert.deepStrictEqual(run.warnings.filter((w) => /could not (publish|tell|read)|default views/.test(w)), []);
});

test('the same fast route without --publish is what it was: the placement\u2019s own publish of the app, whatever the navigation holds', async (t) => {
  const p = pageScenario(t);
  await p.build(p.spec);
  await afterTheMaker(p);
  await makerEditsNavigation(p, withoutEntry('contoso_item'));
  formsOutOfTheApp(p, 'contoso_item');
  const { prior } = editByBomOnly(p);
  const run = await fastRun(p, prior, { publish: false });
  assert.strictEqual(run.outcome.ok, true);
  assert.deepStrictEqual(p.org.publishLog(run.mark), ['app']);
});

test('the fast route over a navigation a maker pointed at another table does not publish the table the entry now names: its push adds no form of it, and the app holds none', async (t) => {
  const p = pageScenario(t);
  assert.strictEqual((await p.build(p.spec)).outcome.ok, true, 'the first build');
  const maker = await afterTheMaker(p);
  // The server's navigation names Lookup where the spec names Item, and Lookup has an active Main form with a label saved and not published that the app does not hold yet.
  await makerEditsNavigation(p, retargeted('contoso_item', 'contoso_lookup'));
  const added = await p.makerEditsForm('contoso_lookup', 'Main form of the table the navigation now names');
  assert.ok(!p.org.components.some((c) => c.objectid === added), 'the app does not hold it yet: no component list can prove it');
  const { prior } = editByBomOnly(p);
  const run = await fastRun(p, prior);
  assert.strictEqual(run.outcome.ok, true);
  const requests = p.org.calls.slice(run.mark);
  assert.deepStrictEqual(p.org.publishLog(run.mark), ['tables contoso_item, contoso_retained, contoso_stats', 'app'], 'Item: the app still holds its form; Retained and Stats: held; Lookup and Nav: the push adds no form of either');
  assert.strictEqual(firstWriteOf(requests), requests.findIndex(isTablesPublish), 'the request is the first write of the run');
  assert.strictEqual(requests.findIndex(pinsForm(added)), -1, 'the push pins no form of the table the entry now names');
  assert.ok(!p.org.components.some((c) => c.objectid === added), 'and the app does not hold it');
  assert.ok(p.org.components.some((c) => c.objectid === maker.view), 'the default view is back in the app');
  assert.deepStrictEqual(p.unfinished().sort(), ['Draft on the page-only table', 'Main form added to the navigation table', 'Main form of the table the navigation now names'], 'the form the app holds is live; Lookup, Nav and the page-only table keep what a maker left on them');
});

// An app whose spec lists the Main forms it offers. The list is applied where the build writes the app from the spec (the create, the app step's push, the pages finalizer);
// the placement of a default view pushes the app as the server holds it and applies none, so what a form is called now is nothing it needs to know.
for (const publish of [true, false]) {
  test(`the fast route ${publish ? '' : 'without --publish '}repairs the default view although a Main form the spec lists was renamed on the server: the placement does not apply that list, so it does not look the name up`, async (t) => {
    const p = pageScenario(t);
    p.spec.minimumPluginVersion = '2.13.0';
    p.spec.app.mainForms = { contoso_item: ['Item'] };
    assert.strictEqual(validateAppSpec(p.spec).ok, true);
    assert.strictEqual((await p.build(p.spec)).outcome.ok, true, 'the first build resolves the list: Item is there');
    const maker = await afterTheMaker(p);
    const base = `${p.org.origin}/api/data/v9.0`;
    const item = p.org.fake.rows('systemforms').find((r) => r.data.objecttypecode === 'contoso_item' && r.data.name === 'Item').data.formid;
    assert.ok((await p.org.fake.httpClient.patch(`${base}/systemforms(${item})`, { name: 'Renamed Item' })).status < 300);
    assert.ok((await p.org.fake.httpClient.post(`${base}/PublishXml`, { ParameterXml: '<importexportxml><entities><entity>contoso_item</entity></entities></importexportxml>' })).status < 300, 'the rename is live');
    assert.ok(p.org.components.some((c) => c.objectid === item), 'the form is still a component of the app: nothing is missing, only its name differs');
    const { prior, classification } = editByBomOnly(p);
    assert.deepStrictEqual([classification.verdict, classification.changedPhases], ['fast', ['pages']]);
    const run = await fastRun(p, prior, { publish });
    assert.strictEqual(run.outcome.ok, true);
    assert.deepStrictEqual(run.warnings.filter((w) => /default views|could not (publish|tell|read)/.test(w)), [], 'the placement is not refused over a name it does not use');
    assert.ok(p.org.components.some((c) => c.objectid === maker.view), 'the default view is back in the app');
    assert.deepStrictEqual(p.org.calls.slice(run.mark).filter(readsMainFormCatalog), [], 'no Main-form catalog is read for it, with or without --publish');
    assert.deepStrictEqual(p.org.publishLog(run.mark), publish ? [HELD, 'app'] : ['app']);
  });
}

test('the app step, which applies the spec\u2019s Main-form list, still looks the names up and stops before it writes or publishes anything when one is stale, with or without --publish', async (t) => {
  const p = pageScenario(t);
  p.spec.minimumPluginVersion = '2.13.0';
  p.spec.app.mainForms = { contoso_item: ['Item'] };
  assert.strictEqual((await p.build(p.spec)).outcome.ok, true);
  const item = p.org.fake.rows('systemforms').find((r) => r.data.objecttypecode === 'contoso_item' && r.data.name === 'Item').data.formid;
  await p.org.fake.httpClient.patch(`${p.org.origin}/api/data/v9.0/systemforms(${item})`, { name: 'Renamed Item' });
  for (const publish of [true, false]) {
    const mark = p.org.calls.length;
    await assert.rejects(p.build(p.spec, { phases: ['app-shell'], publish }), /Main form 'Item' of contoso_item not found/, `publish: ${publish}`);
    const requests = p.org.calls.slice(mark);
    assert.ok(requests.some(readsMainFormCatalog), 'the list is applied to the app, so its names are looked up');
    assert.deepStrictEqual(requests.filter((c) => c.method !== 'GET'), [], 'and nothing is written or published once one does not resolve');
  }
});

test('the publish phase, in a run with no app step, does not look the spec\u2019s Main-form list up: it applies none, so a form renamed on the server does not stop it', async (t) => {
  const p = pageScenario(t);
  p.spec.minimumPluginVersion = '2.13.0';
  p.spec.app.mainForms = { contoso_item: ['Item'] };
  assert.strictEqual((await p.build(p.spec)).outcome.ok, true);
  await afterTheMaker(p, { removeView: false });
  const item = p.org.fake.rows('systemforms').find((r) => r.data.objecttypecode === 'contoso_item' && r.data.name === 'Item').data.formid;
  await p.org.fake.httpClient.patch(`${p.org.origin}/api/data/v9.0/systemforms(${item})`, { name: 'Renamed Item' });
  const run = await p.build(p.spec, { phases: ['publish'], extra: { changedOnly: { resolvedAppId: p.org.appId() } } });
  assert.strictEqual(run.outcome.ok, true);
  assert.deepStrictEqual(p.org.publishLog(run.mark), ['tables contoso_item, contoso_retained, contoso_stats', 'app'], 'the request a publish alone sends: the tables the app holds forms and charts of');
  assert.deepStrictEqual(p.org.calls.slice(run.mark).filter(readsMainFormCatalog), []);
});

// The writers that DO write the spec's navigation are unchanged: a full rebuild pushes the spec's navigation over the server's, whatever a maker added to it, so it names the spec's tables.
test('a full rebuild over a navigation a maker added a table to sends the spec\u2019s navigation: it names the spec\u2019s tables, and not the table its push takes out of the navigation', async (t) => {
  const p = pageScenario(t);
  assert.strictEqual((await p.build(p.spec)).outcome.ok, true, 'the first build');
  const maker = await afterTheMaker(p, { removeView: false });
  await makerEditsNavigation(p, withEntry('contoso_lookup'));
  const lookupForm = await p.makerEditsForm('contoso_lookup', 'Form on the table a maker added to the navigation');
  const run = await p.build(p.spec);
  assert.strictEqual(run.outcome.ok, true);
  assert.deepStrictEqual(p.org.publishLog(run.mark), [HELD_AND_ADDED, 'app', 'tables contoso_item + app'], 'three publishes, as an unchanged rebuild always sent: the spec\u2019s navigation is what the finalizer pushes');
  assert.ok(p.org.components.some((c) => c.componenttype === 60 && c.objectid === maker.added), 'the push added the Main form of a table the spec names');
  assert.ok(!p.org.components.some((c) => c.objectid === lookupForm), 'and none of the table it took out of the navigation');
  assert.deepStrictEqual(p.unfinished(), ['Draft on the page-only table', 'Form on the table a maker added to the navigation']);
});

// The push that only carries the routing description re-sends the workspace copy's navigation, which is the server's (the app step does not write the spec's navigation there).
for (const [direction, spec2, edit, named] of [
  ['a table a maker took out of it is not named, though the spec names it', true, withoutEntry('contoso_lookup'), 'tables contoso_nav'],
  ['a table a maker added to it is named, though the spec does not', false, withEntry('contoso_lookup'), 'tables contoso_lookup, contoso_nav'],
]) {
  test(`the push that only carries the routing description re-sends the server\u2019s navigation, so the tables it adds forms of are that navigation\u2019s: ${direction}`, async () => {
    const s = scenario();
    const twoTables = (spec) => {
      if (spec2) {
        spec.entities = [table('contoso_nav'), table('contoso_lookup')];
        spec.appShell.areas[0].groups[0].subAreas.splice(0, 0, { entity: 'contoso_lookup', title: 'Lookup' });
      }
      return spec;
    };
    const first = twoTables(navOnlySpec());
    const routed = twoTables(pageSpec());
    routed.entities = first.entities;
    routed.views = [];
    routed.forms = [];
    routed.charts = [];
    routed.relationships = [];
    routed.appShell = { areas: [{ label: 'Main', groups: [{ label: 'Records', subAreas: [...first.appShell.areas[0].groups[0].subAreas, { page: 'overview', title: 'Overview' }] }] }] };
    routed.app.aiDescription = 'Route navigation questions to this application.';
    assert.strictEqual(validateAppSpec(routed).ok, true, JSON.stringify(validateAppSpec(routed).errors));
    await s.build(first);
    // The maker changes the navigation, saves a form on Lookup that the app does not hold, and keeps a label saved and not published on a form it holds.
    await makerEditsNavigation(s, edit);
    const lookupForm = await s.makerEditsForm('contoso_lookup', 'Form on the table the server\u2019s navigation may or may not name');
    await s.makerEditsForm('contoso_retained', 'Form the app holds, label saved and not published', { inApp: true });
    const pushed = await s.build(routed, { phases: NO_PAGES });
    assert.strictEqual(pushed.outcome.ok, true, pushed.warnings.join('\n'));
    assert.deepStrictEqual(s.org.publishLog(pushed.mark), ['tables contoso_retained', named, 'app', 'app'], 'the app step names what the app holds; the push asks for the tables of the navigation it sends');
    assert.strictEqual(s.org.components.some((c) => c.componenttype === 60 && c.objectid === lookupForm), !spec2, 'the push added the form of a table its navigation names, and no other');
    assert.strictEqual(s.unfinished().includes('Form on the table the server\u2019s navigation may or may not name'), spec2, 'and what a maker left on a table the navigation does not name is not released');
  });
}

test('the pages finalizer, in a run with no app step, sends the request before it pushes and publishes the app', async (t) => {
  const p = pageScenario(t);
  await p.build(p.spec);
  const maker = await afterTheMaker(p, { removeView: false });
  const run = await p.build(p.spec, { phases: ['pages'], extra: { changedOnly: { resolvedAppId: p.org.appId(), selectedKeys: ['overview'] } } });
  assert.strictEqual(run.outcome.ok, true);
  const requests = p.org.calls.slice(run.mark);
  assert.deepStrictEqual(p.org.publishLog(run.mark), [HELD_AND_ADDED, 'app'], 'the finalizer\u2019s push publishes the app once; nothing in this run is left to pin');
  assert.strictEqual(firstWriteOf(requests), requests.findIndex(isTablesPublish), 'the first write of the run is the request');
  assert.ok(p.org.components.some((c) => c.componenttype === 60 && c.objectid === maker.added), 'the finalizer\u2019s push added the form');
  assert.deepStrictEqual(p.unfinished(), ['Draft on the page-only table']);
});

test('the push that only carries the routing description, in a run with no pages phase, asks for the tables whose forms it adds just before it is made — and names none when the description is unchanged and no push is made', async () => {
  const s = scenario();
  const spec = navOnlySpec();
  const routed = pageSpec();
  routed.entities = spec.entities;
  routed.views = [];
  routed.forms = [];
  routed.charts = [];
  routed.relationships = [];
  routed.appShell = { areas: [{ label: 'Main', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_nav', title: 'Navigation' }, { page: 'overview', title: 'Overview' }] }] }] };
  routed.app.aiDescription = 'Route navigation questions to this application.';
  assert.strictEqual(validateAppSpec(routed).ok, true);
  const patchesDescription = (c) => c.method === 'PATCH' && /^\/appmodules\(/.test(c.path) && c.body.aiappdescription === routed.app.aiDescription;

  // The description changes: the app step pushes it, though it writes no navigation (a page entry waits for the pages phase), and the SDK adds the Main forms of Nav on that push.
  await s.build(spec);
  const formid = await s.makerEditsForm('contoso_nav', 'Form added to the navigation table');
  assert.ok(!s.org.components.some((c) => c.objectid === formid), 'the app does not hold it yet');
  const held = await s.makerEditsForm('contoso_retained', 'Form the app holds, label saved and not published', { inApp: true });
  const pushed = await s.build(routed, { phases: NO_PAGES });
  assert.strictEqual(pushed.outcome.ok, true);
  const requests = s.org.calls.slice(pushed.mark);
  const push = requests.findIndex(patchesDescription);
  assert.ok(push >= 0, 'the routing description is pushed');
  assert.deepStrictEqual(s.org.publishLog(pushed.mark), ['tables contoso_retained', 'tables contoso_nav', 'app', 'app'], 'the app step names what the app holds; the push asks for the tables whose forms it adds, when it is made; the second publish of the app is the publish phase\u2019s');
  assert.strictEqual(firstWriteOf(requests), requests.findIndex(isTablesPublish), 'the first write of the run is a request');
  assert.ok(requests.findIndex(isTablePublish('contoso_nav')) < push, 'and the one for Nav comes before the push');
  assert.ok(s.org.components.some((c) => c.componenttype === 60 && c.objectid === formid), 'the push added the form');
  assert.ok(held && s.unfinished().length === 0, `nothing a maker saved is left unpublished: ${s.unfinished().join(', ')}`);

  // The description is already the app's: nothing is pushed, so no table is named for a push that is not made.
  const again = scenario();
  await again.build(routed, { phases: NO_PAGES });
  const late = await again.makerEditsForm('contoso_nav', 'Form added to the navigation table after the build');
  const idle = await again.build(routed, { phases: NO_PAGES });
  assert.strictEqual(idle.outcome.ok, true);
  assert.ok(!again.org.calls.slice(idle.mark).some(patchesDescription), 'the description is as it was: no push');
  assert.deepStrictEqual(again.org.publishLog(idle.mark), ['app'], 'nothing for the app to hold, and no push to add forms: the only publish is the publish phase\u2019s');
  assert.ok(!again.org.components.some((c) => c.objectid === late), 'the form was not added');
  assert.deepStrictEqual(again.unfinished(), ['Form added to the navigation table after the build'], 'and what a maker left on Nav is not released');
});

test('the publish phase, in a run with no app step, publishes the tables the app holds forms of before it publishes the app, and not the ones only a push would add forms of', async (t) => {
  const p = pageScenario(t);
  await p.build(p.spec);
  await afterTheMaker(p, { removeView: false });
  const run = await p.build(p.spec, { phases: ['publish'], extra: { changedOnly: { resolvedAppId: p.org.appId() } } });
  assert.strictEqual(run.outcome.ok, true);
  assert.deepStrictEqual(p.org.publishLog(run.mark), ['tables contoso_item, contoso_retained, contoso_stats', 'app'], 'a publish alone adds no form, so the navigation\u2019s Nav is not named');
  assert.strictEqual(firstWriteOf(p.org.calls.slice(run.mark)), p.org.calls.slice(run.mark).findIndex(isTablesPublish));
});

// --- A malformed row in the component list -----------------------------------------------------------------------------------
//
// The app's component list is read for the tables it proves the app holds forms and charts of. A row of it that cannot be placed must not read as "the app holds no
// such component": the answer is unreadable, and the request names only what the build changed and what its write adds, with the warning every unreadable read gets.
for (const [what, damaged] of [
  ['a null row', () => null],
  ['an objectid that is only braces', () => ({ componenttype: 60, objectid: '{}' })],
  ['a component type that is no number', (held) => ({ componenttype: 'bad', objectid: held })],
  ['a row with no objectid', () => ({ componenttype: 60 })],
]) {
  test(`the form component list holds ${what}: the read is unreadable, the held form is not taken for absent, and the build says so`, async () => {
    const s = scenario();
    await s.build(makeSpec());
    const held = await s.makerEditsForm('contoso_retained', 'Held form with a saved label', { inApp: true });
    const others = s.org.components.filter((c) => c.componenttype === 60 && c.objectid !== held);
    s.org.intercept(readsComponentsOfType(60), () => rowsOf([...others, damaged(held)]));
    const { outcome, mark, warnings } = await s.build(makeSpec());
    assert.strictEqual(outcome.ok, true);
    assert.deepStrictEqual(s.org.publishLog(mark), [WHAT_THE_BUILD_CHANGED, 'app', 'tables contoso_item + app'], 'only what the build changed and what its write adds: the list is not trusted');
    const said = warnings.filter((w) => /could not tell which tables/.test(w));
    assert.strictEqual(said.length, 1, warnings.join('\n'));
    assert.match(said[0], /could not tell which tables the forms and charts the app already holds belong to \(/);
    assert.ok(!/contoso_retained/.test(said[0]), 'no table is named: it cannot say which the app holds');
    assert.deepStrictEqual(s.unfinished(), ['Held form with a saved label'], 'the held form\u2019s label is not released by a build that could not prove the form is the app\u2019s');
  });
}

// --- One function writes the app ---------------------------------------------------------------------------------------------
//
// The build reaches the app through the SDK in a handful of places. Each goes through `appWriters`, whose members await the request before the app first, so a later
// edit that calls the SDK for the app directly — a new path, say — cannot skip it. This reads the engine's source, because that is where a new path would be written.
// (The request is made once for what it names, so a run in which the app step has made it cannot show that a LATER writer forgot to ask: this is what shows it.)
test('sdk-build.js reaches the SDK for the app only through appWriters, and each writer sends the request before its first write of the app', () => {
  // The engine is the build writer: the facade and every part it was cut into (lib/build-writer/), with LF line endings (a checkout may
  // give CRLF; every pattern below is written for LF). "Anywhere else in the engine" is then any part, a new one included.
  const source = writerSource().text;
  // Code only: a comment may name what it explains.
  const code = source.split('\n').map((line) => line.replace(/^\s*\/\/.*$/, '').replace(/\s\/\/\s.*$/, '')).join('\n');
  const begin = code.indexOf('const appWriters = {');
  assert.ok(begin > 0, 'one block holds the writers');
  const end = code.indexOf('\n  };', begin);
  const writers = code.slice(begin, end);
  const definition = /async function pushAppHeader\([\s\S]*?\n}\n/.exec(code);
  assert.ok(definition, 'pushAppHeader is the one helper that pushes an app, and only a writer calls it');
  const newPush = /^[ \t]*const pushNew = [^\n]+\.pushArtifact\('app', id\)[^\n]+;$/m.exec(code);
  assert.ok(newPush, 'one helper checks the SDK publish answer for a new or unfinished app');
  const outside = code.replace(writers, '').replace(definition[0], '').replace(newPush[0], '');
  // Each writer, the call of the SDK it makes for the app, and whether it asks first (by awaiting the request) or hands the request to the placement to send.
  const methodOf = (name) => {
    const found = new RegExp(`\\n    (?:async )?${name}\\([^)]*\\) \\{([\\s\\S]*?)\\n    \\},`).exec(writers);
    assert.ok(found, `writer ${name}`);
    return found[1];
  };
  for (const [name, call, ordered] of [
    ['create', /\.createArtifact\(\s*'app'/, true],
    ['push', /\bpushAppHeader\(/, true],
    ['publish', /\.publishArtifact\(\s*'app'/, true],
    ['publishPinned', /\bpublishAppComponents\(/, true],
    ['placeViews', /\.placeInApp\(/, false],
  ]) {
    const method = methodOf(name);
    assert.ok(call.test(method), `${name} makes the call of the SDK it is for`);
    assert.ok(!call.test(outside), `${name}'s call is not made anywhere else in the engine`);
    if (ordered) {
      const asks = method.indexOf('await publishTablesBeforeApp(');
      assert.ok(asks >= 0 && asks < method.search(call), `${name} awaits the request before its first write of the app`);
    } else {
      assert.ok(/beforeAppWrite: async \(\w*\) => publishTablesBeforeApp\(/.test(method), `${name} hands the backend the request to send right before it writes: a placement that writes nothing asks for nothing`);
    }
  }
  // Both a create and its continuation must ask before pushing; no other writer may use their helper.
  const pushCall = /\bpushNew\(/;
  const create = methodOf('create');
  const asks = create.indexOf('await publishTablesBeforeApp(');
  assert.ok(asks >= 0 && pushCall.test(create) && asks < create.search(pushCall), 'create asks before pushing the app');
  // The continuation hands the request, the push and the publish to finishUnfinishedApp, which sends them in that order (below).
  const finish = methodOf('finishUnfinished');
  for (const [what, handed] of [
    ['the request, with the tables the write adds', /\n\s*tablesFirst: \(\) => publishTablesBeforeApp\(undefined, \{ addedTables: async \(\) => appWriteTables\(spec, await run\.resolvedMainForms\(\)\) \}\),\n/],
    ['the push', /\n\s*push: async \(view, appId\) => requireSuccessfulPush\(await pushNew\(view, appId, def\.name\), [^\n]*\),\n/],
    ['the publish', /\n\s*publish: \(appId\) => tablePublication\.app\([^\n]*\(tap\) => provision\.publishArtifact\('app', appId, undefined, tap\)\),\n/],
  ]) assert.ok(handed.test(finish), `finishUnfinished hands over ${what}`);
  assert.equal(writers.match(/\bpushNew\(/g).length, 2);
  assert.equal(finish.match(/\.publishArtifact\(/g).length, 1, 'finishUnfinished publishes the app only by what it hands over');
  assert.equal(writers.match(/\.publishArtifact\(\s*'app'/g).length, 2, 'and the writers publish it there and in publish');
  const taken = fs.readFileSync(require.resolve('../../../../../../plugins/model-apps/engine/features/app/unfinished-app.js'), 'utf8').replace(/\r\n/g, '\n').split('\n').map((line) => line.replace(/^\s*(?:\/\/|\/?\*).*$/, '').replace(/\s\/\/\s.*$/, '')).join('\n');
  const body = /\nasync function finishUnfinishedApp\([^\n]*\n([\s\S]*?)\n}\n/.exec(taken);
  assert.ok(body, 'finishUnfinishedApp is one function');
  const writes = taken.split('\n').filter((line) => /\.(?:push|publish)Artifact\(/.test(line));
  assert.ok(writes.length === 1 && /patch: refused, delete: refused, postRaw: refused \}\)\)\.pushArtifact\(/.test(writes[0]) && !body[1].includes(writes[0]), 'it writes the app only by the push and the publish it was handed: the one push of its own, which works out what a create sends, can write nothing');
  const steps = [...body[1].matchAll(/(?<![\w$.])(await )?(tablesFirst|push|publish)\(/g)];
  assert.deepEqual(steps.map((step) => step[2]).filter((name) => name !== 'tablesFirst').sort(), ['publish', 'push'], 'one publish and one push');
  steps.forEach((step, at) => {
    assert.ok(step[1], `${step[2]} is awaited`);
    if (step[2] === 'tablesFirst') return;
    const before = steps[at - 1];
    assert.ok(before && before[2] === 'tablesFirst', `finishUnfinishedApp awaits the request right before its ${step[2]} of the app`);
    // Not in a block that is over by then, or the request would be made on some runs only.
    let depth = 0;
    for (const char of body[1].slice(before.index, step.index)) { if (char === '{') depth += 1; else if (char === '}') depth -= 1; assert.ok(depth >= 0, `the request is made on every way to the ${step[2]}`); }
  });
  assert.ok(!pushCall.test(outside) && !/\.pushArtifact\(\s*'app'/.test(outside), 'the SDK\u2019s push of an app is made nowhere else');
  // The publish phase publishes the app in the envelope of the tables the build has artifacts of, and asks for the request too: a run can reach it without the app step. It adds no form, and applies no Main-form list.
  // A publish of the app the barrier refuses (an app that holds or adds a form of a withheld table) is reported and the tables are published without it.
  assert.ok(/let appWithheld = false;\s*if \(appTarget\) \{\s*try \{\s*await publishTablesBeforeApp\(result\.created\.app, coalesced \? \{ publishPhaseAsk: coalesced \} : undefined\); if \(coalesced\) managedOut = coalesced\.out;\s*\} catch \(err\) \{\s*if \(!\(err && err\.code === 'publication-withheld'\) \|\| \(coalesced && coalesced\.taken && !coalesced\.out\)\) throw err;[\s\S]*?\}\s*\}\s*(?:\/\/[^\n]*\n\s*)*const withholdApp = async \(earlier\) => \{\s*if \(earlier\) await appPublication\.noteAppPublication\(result\.created\.app, earlier\);\s*return appPublication\.withheldByDrift\(result\.created\.app\);\s*\};\s*(?:\/\/[^\n]*\n\s*)*const publishedTargets = await tablePublication\.sdk\(perEntity, appWithheld \? null : appTarget, \{[^\n]*withholdApp \}\)/.test(code), 'the publish phase sends the request before it publishes the app, and hands on the check of an exact app\'s saved Main forms');
  // Only the writers that APPLY the spec's Main-form list — the create and the push, which write the spec's app — look its names up. The others (a publish, the placement, the publish phase) apply none, so a name that
  // went stale on the server is no reason for them to fail, and the placement sends the Main forms of the navigation it pushes, which it reads from the app it fetched.
  for (const name of ['publish', 'publishPinned', 'placeViews']) assert.ok(!/resolvedMainForms/.test(methodOf(name)), `${name} resolves no Main-form list`);
  assert.ok(!/publishTablesBeforeApp\(result\.created\.app[^;]*resolvedMainForms/.test(code), 'and neither does the publish phase');
  // The request is gated by --publish before it prepares anything: what the write adds is asked for only once the request is going to be made.
  const request = /const publishTablesBeforeApp = [\s\S]*?\n  };\n/.exec(code);
  assert.ok(request, 'the request is one function');
  // Before the flag, what the write adds and what the app holds are read only while a table's publication is withheld (the app check): a run with nothing withheld checks the flag first.
  const beforeFlag = request[0].slice(0, request[0].indexOf('if (!publish'));
  assert.ok(request[0].indexOf('if (!publish') >= 0, 'the request checks the flag');
  assert.deepEqual(beforeFlag.match(/readHoldings\(\);/g), ['readHoldings();'], 'the tables the write adds are worked out once before the flag');
  assert.ok(/if \(owed\.barrier\.active\) \{\s*await readHoldings\(\);/.test(beforeFlag), 'and only while a table is withheld: otherwise the flag is checked before the tables the write adds are worked out');
});

// The two places where a build used to send the same managed table publish twice with nothing saved between, and now sends it once. Each is safe only because nothing can run
// between the ask that is dropped (or handed on) and the request that makes it: no write, no callback, no other request. That is a property of the code's shape, which no loopback
// run can break (there is no hook between the two), so these read the source and fail the moment anything is scheduled into either gap.
const engineCode = () => writerSource().text
  .split('\n').map((line) => line.replace(/^\s*\/\/.*$/, '').replace(/\s\/\/\s.*$/, '')).join('\n');
// The end of the block whose '{' is at 'open': braces balance in this code (strings and templates included).
const blockEnd = (code, open) => {
  let depth = 0;
  for (let i = open; i < code.length; i += 1) {
    if (code[i] === '{') depth += 1;
    else if (code[i] === '}' && (depth -= 1) === 0) return i + 1;
  }
  return -1;
};
// Every call a stretch of the source makes, awaited or not, by its callee: `a.b.c(`, or `….m(` for a method called on a result
// (`x().then(`, `[...y].sort(`). A keyword's parentheses are not calls. A function defined in the stretch is called when the stretch
// runs only if it is called there, so a caller strips definitions first (withoutDefinitions).
const NOT_CALLS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'typeof', 'async', 'await', 'function']);
const callsIn = (text) => [...text.matchAll(/((?:[A-Za-z_$][\w$]*|[)\]])(?:\s*\??\.\s*[A-Za-z_$][\w$]*)*)\s*\(/g)]
  .map((m) => m[1].replace(/\s+/g, '').replace(/^[)\]]/, '\u2026')).filter((callee) => !NOT_CALLS.has(callee));
// The end of the statement that starts at `from`: its first ';' outside any bracket.
const statementEnd = (code, from) => {
  let depth = 0;
  for (let i = from; i < code.length; i += 1) {
    if ('([{'.includes(code[i])) depth += 1;
    else if (')]}'.includes(code[i])) depth -= 1;
    else if (code[i] === ';' && depth === 0) return i + 1;
  }
  return -1;
};
// A stretch with every arrow function it defines (`const name = async (…) => …;`) taken out: defining one runs none of it.
const withoutDefinitions = (text) => {
  let out = text;
  for (let m; (m = /const [\w$]+ = (?:async )?\([^)]*\) =>/.exec(out));) out = out.slice(0, m.index) + out.slice(statementEnd(out, m.index));
  return out;
};

test('a new app the app step creates is published ahead of by one request, its create\u2019s: the step makes none of its own, and nothing runs between the app\u2019s lookup and that request', () => {
  const code = engineCode();
  const begin = code.indexOf("result.created.app = await runner.run('app-shell',");
  assert.ok(begin > 0, 'the app step');
  const step = code.slice(begin, code.indexOf("{ skipIf: (err) => err === createdAfterItsPages", begin));
  // The step makes the request itself only for an app it does not create here: an existing app (its writes follow in this step) or one created after its pages (the pages phase writes first).
  const ask = /\n\s*if \(existingId \|\| pagesFirst\) await publishTablesBeforeApp\(existingId, /.exec(step);
  assert.ok(ask, 'the step\u2019s own request is made only for an existing app or one created after its pages');
  assert.equal(step.split('publishTablesBeforeApp(').length - 1, 1, 'and the step makes it once');
  assert.ok(!/await /.test(step.slice(step.indexOf('provision.findArtifact('), ask.index)), 'nothing is awaited between the app\u2019s lookup and the request');
  // After it, a new app's path is only the two branches it skips and the create: no line of it is awaited before the create's own request.
  let rest = step.slice(ask.index + ask[0].length);
  rest = rest.slice(rest.indexOf('\n'));
  for (const head of ['if (existingId) {', 'if (pagesFirst) {']) {
    const at = rest.indexOf(head);
    assert.ok(at >= 0 && !rest.slice(0, at).trim(), head + ' comes next');
    rest = rest.slice(blockEnd(rest, at + head.length - 1));
  }
  assert.ok(/^\s*return createApp\(def, true\);\s*\}\s*,\s*$/.test(rest), 'then the create, and nothing else, told its request carries the step\u2019s ask: ' + JSON.stringify(rest.slice(0, 160)));
  // Only that create carries it: the one made after its pages (the pages phase) follows the step's own request, and is not told so.
  assert.deepEqual(code.match(/\bcreateApp\([^)]*?(?:\)|, true\))/g), ['createApp(appDef(spec, result.created, { iconWebResourceId, mainFormsByTable })', 'createApp(def, true)'], 'the create after its pages carries no ask of the step');
  // The create's first await is the writer, and the writer's first await is the request, with the tables its write adds; then the app's create.
  const createApp = /const createApp = async \(createDef, carriesStepAsk\) => \{\s*([^;]*);/.exec(code);
  // Its first statement calls the writer inside the two that read its answer, and nothing else: so the writer runs first.
  const firstCalls = createApp ? callsIn(createApp[1]) : [];
  assert.ok(firstCalls.length === 3 && ['requireSuccessfulPush', 'explainAppPushWarnings', 'appWriters.create'].every((c) => firstCalls.includes(c))
    && createApp[1].slice(createApp[1].indexOf('explainAppPushWarnings(')).includes('appWriters.create(createDef, carriesStepAsk)'), 'the create starts with the writer: nothing else it calls runs before it');
  const writerAt = code.search(/\n\s*async create\(def, carriesStepAsk\) \{/);
  const writer = code.slice(code.indexOf('{', writerAt), blockEnd(code, code.indexOf('{', writerAt)));
  const created = writer.indexOf('provision.createArtifact(');
  assert.ok(created > 0 && /^\{\s*await publishTablesBeforeApp\(undefined, \{[^;]*, carriesStepAsk \}\);/.test(writer), 'the writer starts with the request, and hands it the step\u2019s ask');
  // resolvedMainForms and chartsToPublish (below) were the build function's own variables; the split moved them onto its one `run` object, so
  // the same callee is spelled `run.<name>`.
  assert.deepEqual([...new Set(callsIn(writer.slice(0, created)))].sort(), ['appWriteTables', 'publishTablesBeforeApp', 'run.resolvedMainForms'], 'and nothing but the request (and the tables it asks the app\u2019s write for) runs before the app\u2019s create');
});

test('the publish phase\u2019s managed table publish, with an app to publish, is sent once, inside the request before the app and after its saves: nothing runs between the ask and that request, and a hold it makes still withholds the app', () => {
  const code = engineCode();
  const begin = code.indexOf("await runner.run('publish', 'publish customizations', async () => {");
  assert.ok(begin > 0, 'the publish step');
  const step = code.slice(begin, blockEnd(code, code.indexOf('{', code.indexOf('async () =>', begin))));
  // The ask is handed on only when there is an app (and so a request before it); without one it is sent where it is made.
  const handOn = /if \(result\.created\.app\) coalesced = \{ tables: ask, taken: false, out: null \}; else managedOut = await tablePublication\.managed\(ask, /.exec(step);
  assert.ok(handOn, 'the ask is handed on to the request only when there is an app');
  const request = step.search(/await publishTablesBeforeApp\(result\.created\.app, [^;\n]*\{ publishPhaseAsk: coalesced \}/);
  assert.ok(request > handOn.index, 'and the request takes it');
  const gap = step.slice(step.indexOf('\n', handOn.index), request);
  // Nothing between is a write, a callback or another request, awaited or not: every call there is one of the step's own pure helpers (a
  // table's target, the sets and maps it fills), so nothing can land after the ask and before its publish. Nor can anything there reassign
  // the app the request is made for.
  const PURE_STEP = new Set(['forTable', 'formIdentityKey', 'Map', 'Set', 'owed.tables.get', 'savedOnTable.get', 'tableOfTarget.set', 'seen.has', 'seen.add', 'perEntity.push', 'f.entity.toLowerCase', 'v.entity.toLowerCase', '\u2026.sort']);
  assert.deepEqual(callsIn(gap).filter((callee) => !PURE_STEP.has(callee)), [], 'nothing but the step\u2019s pure helpers runs between the ask and the request');
  assert.ok(!/\bawait\b|result\.created\.app =/.test(gap), 'nothing is awaited there, and the app is not reassigned');
  assert.ok(/const appTarget = result\.created\.app \?/.test(gap), 'and an ask handed on always meets the request: there is an app target whenever there is an app');
  // Inside the request, the handed-on ask is sent by the managed publisher's one flush on the raw-client branch, after the app check and before the plain request and the app.
  const fn = /const publishTablesBeforeApp = [\s\S]*?\n  };\n/.exec(code)[0];
  // Between the app check and the raw-client branch's flush, nothing runs but the holdings read and the barrier's list of the tables published
  // before the app, and pure code: the definitions there run only when called, and the no-raw-client branch returns before the flush.
  const checked = fn.indexOf('await checkApp();');
  const holdings = fn.indexOf('await readHoldings();', checked);
  const rawFlushLine = /\n\s*if \(managedTables\) \{ const out = [^\n]*/.exec(fn.slice(holdings));
  assert.ok(checked >= 0 && holdings > checked && rawFlushLine, 'the app is checked before the raw-client branch\u2019s flush');
  const rawFlush = holdings + rawFlushLine.index;
  const fallback = /\n\s*if \(!publish \|\| !client \|\| typeof client\.post !== 'function'\) \{/.exec(fn.slice(checked));
  assert.ok(fallback, 'the no-raw-client branch');
  const ifAt = checked + fallback.index;
  const fallbackOpen = ifAt + fallback[0].length - 1;
  const fallbackBody = fn.slice(fallbackOpen, blockEnd(fn, fallbackOpen));
  assert.ok(/return undefined;\s*\}$/.test(fallbackBody), 'which returns');
  const requestGap = withoutDefinitions(fn.slice(checked + 'await checkApp();'.length, ifAt) + fn.slice(fallbackOpen + fallbackBody.length, rawFlush));
  const PURE_REQUEST = new Set(['readHoldings', 'owed.barrier.allowTables', 'appAdded.add', 'preAppTables', 'run.chartsToPublish.keys', 'commandStateObserver.declaredTables', 'Set', '\u2026.sort']);
  assert.deepEqual(callsIn(requestGap).filter((callee) => !PURE_REQUEST.has(callee)), [], 'nothing but the holdings read, the barrier\u2019s list and pure code runs between the app check and the flush');
  assert.deepEqual(requestGap.match(/\bawait\s+[\w$.]+/g), ['await readHoldings'], 'and the holdings read is the only thing awaited there');
  // The ask's sender marks it taken, keeps its answer, and a table it withholds checks the app again: a hold the first check could not see.
  const sender = /const ([\w$]+) = async \(([\w$]+)\) => ([^\n]*publishPhaseAsk\.taken = true[^\n]*);\n/.exec(fn);
  assert.ok(sender, 'one sender sends the handed-on ask');
  assert.ok(sender[3].includes(`publishPhaseAsk.out = await tablePublication.managed(${sender[2]}, `) && /\)\)\.withheld\.length && checkApp\(\)$/.test(sender[3]), 'it sends what it is given through the managed publisher, and re-checks the app on a hold');
  const callsSender = (args) => new RegExp(`\\b${sender[1]}\\(${args.replace(/[.[\]()]/g, (c) => `\\${c}`)}\\)`);
  // With a raw client: ONE flush, the ask and this request's routed tables together, before the plain request.
  assert.ok(callsSender('[...publishPhaseAsk.tables, ...owed.barrier.routedWanted()]').test(rawFlushLine[0]), 'the raw-client branch sends the ask with the request\u2019s routed tables, in one flush');
  assert.ok(rawFlush < fn.indexOf('tablePublication.plain('), 'and the flush comes before the plain request');
  // Without one, the SDK's publish of the reconciled tables comes before that flush, so the ask is sent by itself, before it, and the flush after it carries no part of it.
  const alone = fallbackBody.search(callsSender('publishPhaseAsk.tables'));
  const sdkPublish = fallbackBody.indexOf('await publishReconciledTables();');
  assert.ok(alone >= 0 && sdkPublish > alone, 'the no-raw-client branch sends the ask by itself, before the SDK publishes');
  assert.ok(!/publishPhaseAsk/.test(fallbackBody.slice(sdkPublish)) && !new RegExp(`\\b${sender[1]}\\(`).test(fallbackBody.slice(sdkPublish)), 'and its flush after the SDK\u2019s publish carries none of it');
  // Only a discharged ask removes the other: the one re-ask of what the coalesced flush withheld before dispatch. It takes only a table that
  // flush withheld and the request still wants (never one it published, nor one only the phase asked for), checks the app before and after,
  // sends once through the request's own path, and neither loops nor calls itself; it merges the answers per table into the ask's.
  const askAt = fn.indexOf('const askOnce = async (out) => {');
  assert.ok(askAt > 0, 'one re-ask');
  const askOnce = fn.slice(askAt, blockEnd(fn, fn.indexOf('{', askAt)) + 1);
  const order = ['const again = out.withheld.filter((t) => owed.barrier.routedWanted().includes(t));', 'if (!again.length) return;', 'await checkApp();', 'const more = await flushManaged(again);', 'publishPhaseAsk.out = { published: [...out.published, ...more.published], withheld: out.withheld.filter((t) => !more.published.includes(t)) };', 'await checkApp();'];
  assert.deepEqual(order.map((s, i) => askOnce.indexOf(s, i ? askOnce.indexOf(order[i - 1]) + 1 : 0) > 0), order.map(() => true), 'still-wanted withheld tables only, between two checks of the app, merged per table');
  assert.equal(askOnce.split('flushManaged(').length - 1, 1, 'it sends once');
  assert.ok(!/\b(for|while)\b|askOnce\(/.test(askOnce.slice(1)), 'it neither loops nor calls itself');
  // It runs only after a flush that carries another writer's ask: the coalesced one, or a new app's create's (which the step no longer sends).
  assert.deepEqual(fn.match(/[^\n;{]*\baskOnce\(out\)/g).map((s) => s.trim()), ['if (carriesStepAsk) await askOnce(out)', 'if (publishPhaseAsk || carriesStepAsk) await askOnce(out)'], 'only after a coalesced flush: the new app\u2019s create\u2019s on either branch, the publish phase\u2019s only on the raw-client branch');
  // The handed-on ask is read nowhere else in the request: its parameter, its sender, the re-ask, the two branches above.
  const rest = fn.replace(/^[^\n]*\n/, '').replace(sender[0], '').replace(askOnce, '').replace(fallbackBody, '').replace(rawFlushLine[0], '');
  assert.ok(!/publishPhaseAsk/.test(rest), 'the handed-on ask is read nowhere else in the request');
  // A request stopped before the ask was handed on (the app check) leaves the ask to be sent on its own, once; one that took it and failed is the build\u2019s failure.
  assert.ok(/if \(!\(err && err\.code === 'publication-withheld'\) \|\| \(coalesced && coalesced\.taken && !coalesced\.out\)\) throw err;/.test(step), 'a failure after the ask was taken is not taken for a withheld app');
  assert.ok(/if \(coalesced\) managedOut = coalesced\.out \|\| await tablePublication\.managed\(coalesced\.tables, /.test(step), 'a withheld app\u2019s ask is sent once, by itself if the request did not send it');
  assert.equal(step.split('coalesced = {').length - 1, 1, 'and the ask is made once per run of the step: no ask crosses a step or an attempt');
});

// --- A held table among the tables published before the app -------------------------------------------------------------------
//
// The request that publishes several tables ahead of the app is the one place a build names many tables at once. A table whose
// publish is withheld must not be in it: on the engine's write route a PublishXml naming a held table beside others is refused
// whole, unsent, so the other tables would lose their publish too. The build asks the barrier for the list first. Here the
// fake org is the SDK's own client, with no barrier between them, so each request is seen as the build composed it.

test('a held table is left out of the tables published before the app, and of the publish phase\u2019s request: the other tables are still published together, nothing is cut when sent, and the build says what it did not publish', async () => {
  const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
  // Lookup gets a chart: it is published before the app for that alone, and the app holds no form of it, so the app is written.
  const spec = makeSpec({ charts: [...makeSpec().charts, { entity: 'contoso_lookup', name: 'Lookups By Name', chartType: 'Pie', groupBy: 'contoso_name', measure: 'count' }] });
  const free = scenario();
  const unheld = await free.build(spec);
  assert.deepStrictEqual(free.org.publishLog(unheld.mark)[0], 'tables contoso_item, contoso_lookup, contoso_nav, contoso_stats', 'control: with nothing held the first request names all four');
  const s = scenario();
  const barrier = createPublicationBarrier();
  barrier.hold('pending-lookup', [{ type: 'table', table: 'contoso_lookup' }], [], 'a change to contoso_lookup that is not yet proved');
  const mark = s.org.calls.length;
  const error = await s.build(spec, { extra: { publicationBarrier: barrier } }).then(() => null, (e) => e);
  assert.deepStrictEqual(s.org.publishLog(mark), ['tables contoso_item, contoso_nav, contoso_stats', 'app', 'tables contoso_item, contoso_stats + app'], 'every request names the other tables and never the held one');
  const [held, ...others] = barrier.withheld();
  assert.deepStrictEqual([held.table, others.length], ['contoso_lookup', 0]);
  assert.ok(held.skipped.includes('tables published before the app'), `left out where the build asked: ${JSON.stringify(held.skipped)}`);
  assert.ok(!held.skipped.includes('publish request (checked when sent)'), `nothing was cut when sent: ${JSON.stringify(held.skipped)}`);
  assert.strictEqual(error && error.code, 'publication-withheld', String(error && error.stack));
  assert.match(error.message, /table contoso_lookup was not published/);
});
