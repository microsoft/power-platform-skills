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
const { resolveSubgridView } = require('../../../../../../plugins/model-apps/engine/verify/subgrid-checks.js');
const oracle = require('../helpers/route-oracle-org.js');

const GERMAN = 1031;
const ENGLISH = 1033;
// The command's own verify and language resolver, which the harness stands in for.
const REAL = Object.fromEntries(['entity-provision', 'verify-spec'].map((name) => [`./host/${name}.js`, require(`../../../../../../plugins/model-apps/scripts/host/${name}.js`)]));
const TABLE = { schemaName: 'contoso_project', displayName: 'Projekt', pluralName: 'Projekte', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [{ schemaName: 'contoso_notes', displayName: 'Notizen', type: 'Memo' }] };
const VIEW = 'Offene Projekte';
const FORM = 'Projekt';

async function built(t, { user = ENGLISH, base = GERMAN, tabs } = {}) {
  const spec = oracle.spec({ entities: [TABLE], views: [{ entity: 'contoso_project', name: VIEW, description: 'Was offen ist', columns: ['contoso_name'] }], forms: [{ entity: 'contoso_project', name: FORM, description: 'Das Projekt', ...(tabs ? { tabs } : {}) }] });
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
  return { spec, folder, org, build, teardown, namesakes, view, form, first };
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
  const byName = { queryRecords: async () => [], recordedRow: async (what, found, recorded) => recorded };
  const shown = { views: [{ entity: 'contoso_child', name: VIEW }] };
  assert.deepEqual(await resolveSubgridView(shown, { view: VIEW }, 'contoso_child', byName, null, () => view), { id: view });
  const spec = { schemaVersion: 2, app: { name: 'A' }, entities: [], pages: [{ key: 'kurz', name: 'Kurz', placement: 'form', source: { kind: 'tsx', codeFile: 'a.tsx' } }], forms: [{ entity: 'contoso_project', name: FORM, genPages: [{ key: 'kurz', page: 'kurz', tab: 'a', section: 'b' }] }], appShell: { areas: [] } };
  const read = { ...byName, sitemapXml: async () => '<SiteMap/>', sitemapPageIds: async () => [], existenceIds: async () => [page], manifest: async () => ({ pages: [{ key: 'kurz', pageId: page }] }), formXml: async (entity, id) => `<form id="${id}"/>` };
  const report = await REAL['./host/verify-spec.js'].verifySpec(spec, read, { baselineSpec: { __deployedIds: { forms: { [`contoso_project|Main|${FORM}`]: form } } } });
  const embed = report.checks.filter((c) => /Kurz|kurz/.test(c.name) && c.detail).map((c) => c.detail).join(' | ');
  assert.match(embed, /form 'Projekt' does not show it as declared/);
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

// The layout of the form sent once more is refused: somebody saved the form.
const savedMeanwhile = (form) => (req, text) => (req.method === 'PATCH' && req.url.includes(`/systemforms(${form})`) && /^\{"formxml":/.test(text || '') && !/"name"/.test(text)
  ? { statusCode: 412, headers: {}, body: '{"error":{"code":"0x80060882","message":"The version of the existing record does not match."}}' } : null);
test('a form\'s description that was written while somebody saved the form is not published over that save: it is said, and the next build publishes it', async (t) => {
  const d = await built(t);
  d.org.maker('systemforms', d.form, 'description', { [ENGLISH]: 'The project' });
  d.spec.forms[0].description = 'Ein Projekt';
  const busy = await d.build({ answer: savedMeanwhile(d.form) });
  assert.match(busy.said, /form Projekt: its description is saved, and somebody saved the form at the same moment, so it may not be live yet\. Run the build again/);
  assert.deepEqual([d.org.texts('systemforms', d.form, 'description').saved[GERMAN], d.org.texts('systemforms', d.form, 'description').live[GERMAN]], ['Ein Projekt', 'Das Projekt']);
  const again = await d.build();
  ok(again.run);
  assert.deepEqual(again.texts.filter((r) => r.name === 'SetLocLabels'), []);
  assert.deepEqual(d.org.texts('systemforms', d.form, 'description').live, both('Ein Projekt', 'The project'));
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

test('where the languages cannot be read, a description is still written in the language of the build alone', async (t) => {
  const d = await built(t);
  d.org.maker('savedqueries', d.view, 'description', { [ENGLISH]: 'What is open' });
  d.spec.views[0].description = 'Alles, was offen ist';
  ok((await d.build({ languages: () => { throw new Error('not now'); } })).run);
  assert.deepEqual(d.org.texts('savedqueries', d.view, 'description').live, both('Alles, was offen ist', 'What is open'));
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
  assert.match((await d.build({ as: ENGLISH, answer: savedMeanwhile(d.form) })).said, /its description is saved, and somebody saved the form/);
  const english = () => { const { saved, live } = d.org.texts('systemforms', d.form, 'description'); return [saved[ENGLISH], live[ENGLISH]]; };
  assert.deepEqual(english(), ['Ein Projekt', 'Das Projekt']);
  ok((await d.build({ as: ENGLISH })).run);
  assert.deepEqual(english(), ['Ein Projekt', 'Ein Projekt']);
});
