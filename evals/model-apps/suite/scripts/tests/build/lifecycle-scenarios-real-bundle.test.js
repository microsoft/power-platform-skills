'use strict'; // @test area=build layer=root kind=pin
// FOCUSED PINS around the lifecycle matrix (lifecycle-matrix-real-bundle.test.js): the paths a maker takes besides build -> rebuild ->
// download -> verify -> teardown, each over the same kitchen-sink spec, the REAL vendored SDK and the stateful fake Dataverse
// (helpers/fake-lifecycle-org.js, helpers/lifecycle-harness.js). Each pins a property whose silent loss would hurt a maker:
//
//   a preview never writes        a dry run of the build — on an empty environment and on a built one — and a teardown without
//                                 --apply send no write at all, and the teardown preview lists what --apply would delete
//   the download is stable        two downloads of an unchanged app write the same spec, byte for byte
//   --publish means what it says  a rebuild without it sends none of the bulk publishes it gates, and leaves the rest unpublished
//   the edit flow is safe         the downloaded spec rebuilds in the same environment without creating or deleting anything, and both
//                                 it and the authored spec verify
//   verify reads what is declared a table's status reasons and alternate keys cost verify one read each, made only for a table that
//                                 declares them
// (lifecycle-recovery-real-bundle.test.js pins the rest: drift, a failed build or teardown run again, a teardown of a downloaded spec.)
//
// One environment is built once and the tests use it in order — the ones that only read first, then the rebuilds.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { kitchenSinkSpec, createLifecycleHarness, seedForeignWork, publishesOf, diffContents, appUniqueName } = require('../helpers/lifecycle-harness.js');
const { specs: { appSpec: representativeAppSpec } } = require('../fixtures/route-oracle/build/scenarios.js');

const spec = kitchenSinkSpec();
const APP = appUniqueName(spec);

// The environment the scenarios share: built once, with another maker's work in it.
let builtP;
const built = () => builtP || (builtP = (async () => {
  const org = createLifecycleOrg();
  await seedForeignWork(org);
  const seedContents = org.contents();
  const root = makeTempDir('lifecycle-scenarios-');
  const harness = createLifecycleHarness(org, root);
  const build = await harness.measure(() => harness.build(spec));
  if (build.error) throw build.error;
  assert.equal(build.value.result.ok, true, JSON.stringify(build.value.result.errors));
  return { org, root, harness, seedContents };
})());

// Every request a measured step sent was one the fake models, and the step did not throw.
const clean = (step, label) => {
  if (step.error) throw step.error;
  assert.deepEqual(step.unexpected, [], `every request ${label} sent is one the fake models`);
  return step;
};

// ====================================================================================================================================
// THE PINNED VALUES — one per scenario. A value that moves on purpose is a one-line change here.

// What teardown --apply would delete for the kitchen sink, in the order it would: the plan a maker approves (a page id is <id>).
const TEARDOWN_PLAN = [
  'app module "Kitchen Sink"',
  'generative pages proven for this app: <id> "Kitchen Page" (would delete)',
  'dashboard "Kitchen Overview"',
  // Before the dry run named a command bar's scope, this line was the step's label alone: 'command bar for contoso_project'.
  "command bar for contoso_project (would delete — the command bar of contoso_project, a table this spec creates: first the command rows a listing finds bound to it (contextvalue eq 'contoso_project', at most 200, children first; a listing that fails deletes none of them), then the bar; buttons on other tables are not touched)",
    'form "Project" (contoso_project)',
  'form "Task Quick Create" (contoso_task)',
  'form "Task" (contoso_task)',
  'form "Project Card" (contoso_project)',
  'security role "Kitchen Planner"',
  'chart "Projects by Priority" (contoso_project)',
  'view "Open Projects" (contoso_project)',
  'view "Open Tasks" (contoso_task)',
  'view "My Open Tasks" (contoso_task)',
  'reset default views for contoso_project (drop parent lookups)',
  'reset default views for contoso_task (drop parent lookups)',
  'relationship contoso_project_contoso_task',
  'relationship contoso_tag_contoso_task',
  'table contoso_tag',
  'table contoso_task',
  'table contoso_project',
  'relationship contoso_project_contoso_project', // a self-referencing relationship goes with its table; this step finds it gone
  'web resource contoso_project.js',
  'web resource contoso_projecticon.svg',
  'web resource contoso_kitchensink_icon (generated app icon)',
  'global choice contoso_stage',
  'solution ContosoKitchen',
  // The newer SDK guards the deletes of views, charts, forms, dashboards, pages, command bars and roles, and once any kind is guarded
  // the page manifest — the evidence a re-run finds the pages by — is planned after the last step (engine/teardown/run-guard.js).
  'web resource contoso_kitchensink_pagemanifest (page manifest)',
];

// A rebuild of the unchanged spec WITHOUT --publish. The bulk publishes are what --publish gates (skills/app-builder/SKILL.md: the
// tables published together once before the app, and the publish phase); without it each step publishes what it re-pushed, table by
// table — measured, not derived: 11 publishes where the --publish rebuild of the matrix sends 4, each a PublishXml that takes seconds
// on a real environment. The two tables' views and forms are pushed concurrently, so the publishes are counted, not ordered.
const UNPUBLISHED_REBUILD_PUBLISHES = {
  contoso_project: 5, // the table-icon assignment and the view "Open Projects" publish,
  //                     as do default-view enrichment and the unchanged forms "Project" and "Project Card"
  contoso_task: 5, // the views "Open Tasks" and "My Open Tasks"; the default-view enrichment; the forms "Task Quick Create" and "Task"
  app: 1, // the app after the sitemap finalize, the last publish
};
// ...and what it leaves saved but not published, for the maker's own publish: the Main form whose default flag and security roles
// were written again, and the new look setting saved after the app's publish. The other Main form so written, Task, is the app's: the
// app's publish clears its pending save (live-verified: its tokens become one and its unpublished read answers componentstate 0) and
// copies none of its content, which is no loss here, since the values written again are the ones it already published.
const UNPUBLISHED_AFTER = ['appsettings <id>', 'systemforms Project'];

// The rebuild of the downloaded spec. Its tables are existing and it carries no form, view, chart or command, so nothing of the data
// model or the record UI is rewritten, except its declared icon assignment/publish pair; the app writes remain its own.
const DOWNLOADED_REBUILD_WRITES = {
  'PUT EntityDefinitions': 1, // table-icon assignment: saved-name equality is not publication proof
  'PATCH webresourceset': 1, // the page manifest: the downloaded page's source is pages/<pageId>/page.tsx, where the authored one was KitchenPage.tsx
  'PATCH sitemaps': 1, // the sitemap of an existing app is rewritten by the pages finalize, byte for byte (as in the matrix's rebuild)
  'POST AddAppComponents': 1, // ...and the push re-adds the app's components
  'POST SaveSettingValue': 1, // the new look setting is saved again
  'POST PublishXml': 6, // the icon table, tables before the app, page, manifest, app after finalize, and publish phase
};

// What verify reads for the kitchen sink with its status reasons and alternate key taken out of the spec — what it read before it checked
// either — and what declaring them adds: one read of the table's status column and one of its keys, for the one table that declares them.
// (The status column read is the same request the view filter's label read of that table makes among its four; it is not shared, because
// that read is made only for a table a view filters by a label, and sharing it would cost every other table three reads more.)
// 76: the two web resources the spec declares are read once each, with their content, for the web-resource check; and each table's
// EntitySetName is asked once for the SDK's lifetime (102 when each SDK call that read records asked it again, 26 such reads).
// 78 with the newer SDK: its fetch of the declared dashboard reads the dashboard's id alone before and after its content
// (`systemforms(<id>)?$select=formid`), two reads the run makes whether the spec declares status reasons and keys or not.
// 67: the collection names of the 11 platform tables it reads are known (engine/transport/dataverse-shim.js KNOWN_SET_NAMES).
const VERIFY_READS_WITHOUT = 67;
const VERIFY_READS_ADDED = [
  "GET /EntityDefinitions(LogicalName='contoso_project')/Attributes/Microsoft.Dynamics.CRM.StatusAttributeMetadata?$select=LogicalName&$expand=OptionSet($select=Options)",
  "GET /EntityDefinitions(LogicalName='contoso_project')/Keys?$select=LogicalName,SchemaName,KeyAttributes,EntityKeyIndexStatus",
];

// ====================================================================================================================================

// A type-0 dashboard's create publishes its identity and token (live-verified on 9.2.26102.148 and 9.2.26115.1), and with no window after
// it (as on 9.2.26102.148) its captions too, asked for here explicitly, so there one outside navigation needs no publish of its own. With
// the window (9.2.26115.1, the doubles' default model) the build publishes it: the last dashboard test below.
test('dashboard outside navigation: its create publishes it, a rebuild reuses it, and teardown deletes it once', async () => {
  const app = representativeAppSpec();
  const group = app.appShell.areas[0].groups[0];
  group.subAreas = group.subAreas.filter((area) => !area.dashboard);
  const [{ name }] = app.dashboards;
  const org = createLifecycleOrg({ createPublishesDashboardCaptions: true });
  const harness = createLifecycleHarness(org, makeTempDir('dash-no-nav-'));
  const creates = (mark) => org.since(mark).filter((r) => r.method === 'POST' && /^\/systemforms(?:\?|$)/.test(r.path) && Number(r.body.type) === 0);

  const first = clean(await harness.measure(() => harness.build(app)), 'the first build');
  assert.equal(first.value.result.ok, true, JSON.stringify(first.value.result.errors));
  const id = first.value.result.created.dashboards[name];
  assert.deepEqual(creates(first.mark).map((r) => r.body.formid), [id]);
  assert.ok(!first.unpublished.includes(`systemforms ${name}`), 'the create published the dashboard');

  const again = clean(await harness.measure(() => harness.build(app)), 'the rebuild');
  assert.equal(again.value.result.ok, true, JSON.stringify(again.value.result.errors));
  assert.deepEqual(creates(again.mark).map((r) => r.body.formid), [], 'the rebuild sends no dashboard create');
  assert.equal(again.value.result.created.dashboards[name], id);
  assert.ok(again.value.log.some((line) => line.includes(`dashboard "${name}" (exists — reuse;`)), 'the rebuild reports reuse');
  assert.ok(!again.unpublished.includes(`systemforms ${name}`), 'the dashboard is still published before teardown');

  const teardown = clean(await harness.measure(() => harness.teardown(app)), 'teardown');
  assert.equal(teardown.value.result.ok, true, JSON.stringify(teardown.value.result.errors));
  assert.deepEqual(org.since(teardown.mark).filter((r) => r.method === 'DELETE' && r.path === `/systemforms(${id})`).map((r) => r.status), [204]);
  assert.deepEqual(org.find('systemforms', (row) => row.type === 0), [], 'no dashboard row survives teardown');
});

// An app's publish makes a dashboard's two tokens one without copying its saved layer (live-verified; helpers/fake-lifecycle-org.js). The
// fake's published read carries every stored language, as the read of a user whose own language is the organization's second one does
// (helpers/dashboard-two-language-reads.js), so verify meets the same token on two contents that differ in a base-language caption.
test('dashboard publication in verify: a base caption saved but not published is not passed after an app publish makes the two tokens one', async () => {
  const app = representativeAppSpec();
  const [{ name }] = app.dashboards;
  const org = createLifecycleOrg();
  const harness = createLifecycleHarness(org, makeTempDir('dash-app-publish-'));
  const built = clean(await harness.measure(() => harness.build(app)), 'the build');
  assert.equal(built.value.result.ok, true, JSON.stringify(built.value.result.errors));
  const id = built.value.result.created.dashboards[name];
  const [{ appmoduleid }] = org.find('appmodules', () => true);
  const send = async (method, where, body) => {
    const res = await org.request({ url: `${org.API}${where}`, method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.ok(res.statusCode < 300, `${method} ${where}: ${res.body}`);
  };
  const publish = (inner) => send('POST', '/PublishXml', { ParameterXml: `<importexportxml>${inner}</importexportxml>` });
  const verdict = async (label) => {
    const run = clean(await harness.measure(() => harness.verify(app)), label);
    return run.value.checks.find((c) => c.kind === 'dashboard' && c.name === name);
  };
  // The tokens verify meets: its two reads of the dashboard (scripts/verify-model-app.js publishedDashboard), sent here in the same
  // shapes, and the proof that verify sent exactly these.
  const plainRead = `/systemforms?$select=formid,formxml&$filter=formid eq ${id}&$top=1`;
  const savedRead = `/systemforms(${id})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formxml`;
  const tokens = async () => {
    const get = async (where) => JSON.parse((await org.request({ url: `${org.API}${where}`, method: 'GET', headers: {} })).body);
    const [plain] = (await get(plainRead)).value;
    return [plain['@odata.etag'], (await get(savedRead))['@odata.etag']];
  };

  // A maker translates every caption and publishes the dashboard: two languages in every label group of both layers.
  const [{ formxml }] = org.find('systemforms', (row) => row.formid === id);
  const translated = formxml.replace(/<label description="([^"]*)" languagecode="1033" \/>/g, (tag, text) => `${tag}<label description="${text} (es)" languagecode="3082" />`);
  assert.notEqual(translated, formxml);
  await send('PATCH', `/systemforms(${id})`, { formxml: translated });
  await publish(`<dashboards><dashboard>${id}</dashboard></dashboards>`);
  assert.equal((await verdict('verify of the published dashboard')).present, true);
  // Then renames a base-language caption and saves it without publishing: verify says so.
  const renamed = translated.replace(/(<label description=")([^"]*)(" languagecode="1033" \/>)/, '$1Renamed$3');
  assert.notEqual(renamed, translated);
  await send('PATCH', `/systemforms(${id})`, { formxml: renamed });
  assert.match((await verdict('verify of the saved edit')).detail, /has changes that are not published/);
  const [plainBefore, savedBefore] = await tokens();
  assert.notEqual(plainBefore, savedBefore, 'before the app publish verify meets two tokens');
  // An app publish copies no caption text to the dashboard's published layer (the saved edit changed only a caption); it makes its two
  // tokens one. Verify still says so.
  await publish(`<appmodules><appmodule>${appmoduleid}</appmodule></appmodules>`);
  const [plainAfter, savedAfter] = await tokens();
  assert.ok(plainAfter, 'the plain read carries a token');
  assert.equal(plainAfter, savedAfter, 'after the app publish verify meets one token');
  const plain = await org.request({ url: `${org.API}/systemforms(${id})?$select=formxml`, method: 'GET', headers: {} });
  assert.ok(!JSON.parse(plain.body).formxml.includes('description="Renamed"'), 'the published layer still holds the old caption');
  const mark = org.since(0).length;
  const after = await verdict('verify after the app publish');
  const sent = org.since(mark).map((r) => decodeURIComponent(r.path));
  for (const shape of [plainRead, savedRead]) assert.ok(sent.includes(shape), `verify reads ${shape}: ${sent.filter((p) => p.includes(id)).join(' | ')}`);
  assert.equal(after.present, false, 'the published dashboard still shows the old caption');
  assert.match(after.detail, /has changes that are not published/);
});

// On 9.2.26115.1 a type-0 dashboard's create publishes its identity and token, and its captions were seen blank on the published read for a
// period after it (live-verified; the doubles' default models that window at its worst, helpers/platform-labels.js): until its own publish
// lands, its published read shows every caption blank, at the saved read's token.
// A declared dashboard in an organization with two languages is written with captions in both, so that published read carries both and verify's
// equal-token reading decides — on the organization's base language (engine/managed/formxml-layers.js).
test('dashboard publication in verify: a created dashboard whose publish never landed fails verify — equal tokens, blank published captions', async () => {
  const app = { ...representativeAppSpec(), minimumPluginVersion: '2.21.0', createIdentity: 'stable-v1' };
  app.dashboards = [{ ...app.dashboards[0], reconcile: 'declared', tiles: app.dashboards[0].tiles.map((t) => ({ key: 'status', ...t })) }];
  const [{ name }] = app.dashboards;
  const org = createLifecycleOrg({ provisionedLanguages: [1033, 3082] });
  // The dashboard's own publish is lost on the way: it never reaches the organization.
  let lost = 0;
  const transport = (request) => async (req) => {
    if (/\/PublishXml$/.test(new URL(req.url).pathname) && String(req.body).includes('<dashboards>')) { lost += 1; throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }); }
    return request(req);
  };
  const harness = createLifecycleHarness(org, makeTempDir('dash-blank-'), { observer: { transport } });
  const built = await harness.measure(() => harness.build(app, { gated: true }));
  assert.ok(lost > 0, 'the build sent its dashboard publish');
  const [{ formid: id }] = org.find('systemforms', (row) => row.type === 0 && row.name === name);
  const get = async (where) => JSON.parse((await org.request({ url: `${org.API}${where}`, method: 'GET', headers: {} })).body);
  const [plain] = (await get(`/systemforms?$select=formid,formxml&$filter=formid eq ${id}&$top=1`)).value;
  const saved = await get(`/systemforms(${id})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formxml`);
  assert.equal(plain['@odata.etag'], saved['@odata.etag'], 'verify meets one token');
  assert.ok(!/description="[^"]/.test(plain.formxml), 'the published read shows every caption blank');
  assert.match(saved.formxml, /description="Status"/, 'the saved read holds the captions');
  assert.deepEqual([...new Set([...plain.formxml.matchAll(/languagecode="(\d+)"/g)].map((m) => m[1]))].sort(), ['1033'], 'the build sends its captions in its own language alone, with a second one installed');
  const run = clean(await harness.measure(() => harness.verify(app)), 'verify');
  const check = run.value.checks.find((c) => c.kind === 'dashboard' && c.name === name);
  assert.equal(check.present, false, `the published dashboard shows blank captions (the build: ${JSON.stringify(built.value && built.value.result.errors)})`);
  assert.match(check.detail, /has changes that are not published/);
});

// The plain dashboard path of the build (scripts/host/sdk-build.js, a dashboard the spec does not declare under `reconcile: "declared"`).
// After a create, its published captions may still read blank when verify runs (9.2.26115.1, at no known time), and an app publish does not
// publish them (live-verified). So the build settles the publication of the dashboard it created (host/dashboard-plain-publication.js):
// under the doubles' default, the window still open, it publishes that one dashboard, and its own verify passes.
test('dashboard outside the declared path: the build publishes the dashboard it creates, whose published captions may still read blank when verify runs', async () => {
  const app = representativeAppSpec();
  const [{ name }] = app.dashboards;
  const org = createLifecycleOrg();
  const harness = createLifecycleHarness(org, makeTempDir('dash-newer-'));
  const first = clean(await harness.measure(() => harness.build(app)), 'the build');
  assert.equal(first.value.result.ok, true, JSON.stringify(first.value.result.errors));
  const id = first.value.result.created.dashboards[name];
  assert.deepEqual(publishesOf(org, first).filter((p) => p === 'dashboard').length, 1, 'one publish of the dashboard');
  assert.ok(org.since(first.mark).some((r) => r.path === '/PublishXml' && String(r.body.ParameterXml).includes(`<dashboard>${id}</dashboard>`)), 'it names the created id');
  assert.ok(first.unpublished.includes(`systemforms ${name}`) === false, 'the dashboard the build created is published');
  assert.deepEqual([first.value.result.verify.ok, first.value.result.verify.missing], [true, []], 'its own verify passes');
});

test('lifecycle scenarios: a dry run of the build writes nothing, against an empty environment and against the built one', async () => {
  // An empty environment: everything would be created, nothing may be.
  const emptyOrg = createLifecycleOrg();
  const empty = createLifecycleHarness(emptyOrg, makeTempDir('lifecycle-scenarios-empty-'));
  const before = emptyOrg.contents();
  const fresh = clean(await empty.measure(() => empty.build(spec, { apply: false })), 'the dry run on an empty environment');
  assert.equal(fresh.value.result.ok, true, JSON.stringify(fresh.value.result.errors));
  assert.equal(fresh.value.result.dryRun, true);
  assert.deepEqual(fresh.writes, {}, 'a preview sends no write');
  assert.deepEqual(diffContents(before, emptyOrg.contents()), [], 'and the environment is as it was, artifact by artifact');
  // The built environment: everything would be reused, and nothing may be written either.
  const { org, harness } = await built();
  const held = org.contents();
  const again = clean(await harness.measure(() => harness.build(spec, { apply: false })), 'the dry run on the built environment');
  assert.equal(again.value.result.ok, true, JSON.stringify(again.value.result.errors));
  assert.deepEqual(again.writes, {});
  assert.deepEqual(diffContents(held, org.contents()), []);
  // The live plan tells the two apart: on the empty environment nothing is reused, on the built one the tables and the app are.
  const stateOf = (r, label) => (r.value.result.planItems.find((p) => p.label === label) || {}).state;
  assert.equal(stateOf(fresh, 'app module "Kitchen Sink" + sitemap'), 'create');
  assert.equal(stateOf(again, 'app module "Kitchen Sink" + sitemap'), 'reuse');
});

test('lifecycle scenarios: a teardown without --apply writes nothing and lists every artifact the build made', async () => {
  const { org, harness } = await built();
  const held = org.contents();
  const plan = clean(await harness.measure(() => harness.teardown(spec, { apply: false })), 'the teardown preview');
  assert.equal(plan.value.result.dryRun, true);
  assert.deepEqual(plan.writes, {}, 'a teardown preview sends no write');
  assert.deepEqual(diffContents(held, org.contents()), [], 'and changes nothing');
  assert.deepEqual(plan.value.result.plan.map((line) => line.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<id>')), TEARDOWN_PLAN);
});

test('lifecycle scenarios: two downloads of an unchanged app write the same spec', async () => {
  const { org, harness, root } = await built();
  const held = org.contents();
  const first = clean(await harness.measure(() => harness.download(APP, path.join(root, 'download-a'))), 'the first download');
  const second = clean(await harness.measure(() => harness.download(APP, path.join(root, 'download-b'))), 'the second download');
  assert.equal(first.value.emitted.ok, true, JSON.stringify(first.value.emitted));
  assert.equal(second.value.text, first.value.text, 'the spec is the same, byte for byte');
  // And downloading again into the folder that holds the first spec rewrites it unchanged (the page keys it gave are kept).
  const third = clean(await harness.measure(() => harness.download(APP, path.join(root, 'download-a'))), 'the download over the first');
  assert.equal(third.value.text, first.value.text);
  assert.deepEqual(diffContents(held, org.contents()), [], 'three downloads change nothing in the environment');
});

test('lifecycle scenarios: verify reads a table\'s status reasons and alternate keys only when the spec declares them — one read each', async () => {
  const { org, harness } = await built();
  const held = org.contents();
  const plain = kitchenSinkSpec();
  delete plain.entities[0].statusReasons;
  delete plain.entities[0].alternateKeys;
  const without = clean(await harness.measure(() => harness.verify(plain)), 'verify of the spec without them');
  const declared = clean(await harness.measure(() => harness.verify(spec)), 'verify of the spec');
  for (const [step, checked] of [[without, []], [declared, ['alternate-key contoso_project.contoso_emailkey', 'status-reason contoso_project.In Review']]]) {
    assert.deepEqual({ ok: step.value.ok, missing: step.value.missing }, { ok: true, missing: [] });
    assert.deepEqual(step.value.checks.filter((c) => /^(status-reason|alternate-key)$/.test(c.kind)).map((c) => `${c.kind} ${c.name}`).sort(), checked);
  }
  const sent = (step) => org.requests.slice(step.mark, step.end).map((r) => `${r.method} ${r.path}`);
  assert.equal(sent(without).length, VERIFY_READS_WITHOUT);
  assert.ok(!sent(without).some((r) => /\/Keys\b/.test(r)), 'a spec that declares no alternate key reads no key');
  // The difference of the two runs, request by request: exactly the two reads, and nothing else read once more or once less.
  const rest = [...sent(declared)];
  for (const r of sent(without)) {
    const at = rest.indexOf(r);
    assert.ok(at >= 0, `the run that declares them still sends ${r}`);
    rest.splice(at, 1);
  }
  assert.deepEqual(rest.sort(), VERIFY_READS_ADDED);
  assert.deepEqual(diffContents(held, org.contents()), [], 'and neither run changes anything');
});

test('lifecycle scenarios: a rebuild without --publish skips the bulk publishes, and leaves the rest unpublished', async () => {
  const { org, harness, seedContents } = await built();
  const held = org.inventory();
  const rebuild = clean(await harness.measure(() => harness.build(spec, { publish: false })), 'the rebuild without --publish');
  assert.equal(rebuild.value.result.ok, true, JSON.stringify(rebuild.value.result.errors));
  assert.deepEqual(org.inventory(), held);
  assert.deepEqual(diffContents(seedContents, org.contents(), { added: false }), [], 'nothing the environment had before the build was touched, or published');
  const publishes = publishesOf(org, rebuild);
  assert.deepEqual(publishes.reduce((counts, name) => ({ ...counts, [name]: (counts[name] || 0) + 1 }), {}), UNPUBLISHED_REBUILD_PUBLISHES);
  assert.equal(publishes[publishes.length - 1], 'app');
  assert.deepEqual(rebuild.unpublished.map((row) => row.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<id>')).sort(), UNPUBLISHED_AFTER);
});

test('lifecycle scenarios: the downloaded spec rebuilds in the same environment without creating or deleting anything, and verifies', async () => {
  const { org, harness, root, seedContents } = await built();
  const dir = path.join(root, 'download-a');
  const downloaded = (await harness.download(APP, dir)).spec;
  const held = org.inventory();
  const rebuild = clean(await harness.measure(() => harness.build(downloaded, { appFolder: dir, workspace: path.join(dir, '.maker-workspace') })), 'the rebuild of the downloaded spec');
  assert.equal(rebuild.value.result.ok, true, JSON.stringify(rebuild.value.result.errors));
  assert.deepEqual(org.inventory(), held, 'nothing is created or deleted: the app keeps every form, view, chart, command and page the download did not carry');
  assert.deepEqual(diffContents(seedContents, org.contents(), { added: false }), [], 'nothing the environment had before the build was touched');
  assert.deepEqual(rebuild.writes, DOWNLOADED_REBUILD_WRITES);
  const verified = clean(await harness.measure(() => harness.verify(downloaded, { workspace: path.join(dir, '.maker-workspace') })), 'verify of the downloaded spec');
  assert.deepEqual({ ok: verified.value.ok, missing: verified.value.missing }, { ok: true, missing: [] });
  // The authored spec still verifies too: the rebuild of the downloaded one took nothing away.
  const original = clean(await harness.measure(() => harness.verify(spec)), 'verify of the authored spec');
  assert.deepEqual({ ok: original.value.ok, missing: original.value.missing }, { ok: true, missing: [] });
});
