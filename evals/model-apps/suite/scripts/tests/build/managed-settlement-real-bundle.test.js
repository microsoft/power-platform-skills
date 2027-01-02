'use strict'; // @test area=build layer=root kind=behaviour
// The managed settlement through the REAL vendored SDK and the plugin's REAL HTTP client (host/sdk-http-client.js), over
// an in-memory transport: the wrapper (host/managed-feature-contract.js runManagedFeature) with the build's never-retry
// halt, the binding store it persists to, the publication barrier's transport gate, and the workflow-effect gate
// (host/workflow-effect-context.js) that sends a managed business rule's or process flow's one workflow write once and
// refuses every other write inside its context — while a request with no context is sent exactly as before.
//
// Nothing in the shipped build calls these yet; these tests are what a declared form, dashboard, rule or flow will
// stand on, and they prove the client is unchanged when no gate is given.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createManagedWire, sdkOver, clientOver, ORIGIN, UnsupportedByDouble } = require('../helpers/managed-wire.js');
const { openManagedContext, openManagedBindings, CODES } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { runManagedFeature, withWorkflowEffect, publishManagedScope } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const { createWorkflowEffectGate, requestBodySha256, MISMATCH } = require('../../../../../../plugins/model-apps/scripts/host/workflow-effect-context.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { readSystemFormPublication, systemFormLayerSha256 } = require('../../../../../../plugins/model-apps/engine/managed/systemform-published.js');
const { BuildHalt } = require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js');
const { RETRY, retryPolicyFor } = require('../../../../../../plugins/model-apps/scripts/host/retry-policy.js');
const { environmentFingerprint } = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');

const APP = 'contoso_app';
const SOL = 'contoso_solution';
const FP = environmentFingerprint(ORIGIN);
const H = (c) => c.repeat(64);
const API = `${ORIGIN}/api/data/v9.0`;
const ZERO = '00000000-0000-0000-0000-000000000000';
const MAIN = '11111111-1111-4111-8111-111111111111';
const RULE_A = '33333333-3333-4333-8333-33333333333a';
const RULE_B = '33333333-3333-4333-8333-33333333333b';
const LEGACY = '33333333-3333-4333-8333-33333333333c';
const FLOW = '44444444-4444-4444-8444-444444444444';
const ACCOUNT = { type: 'table', table: 'account' };
const rec = (kind, key, id) => ({ formatVersion: 1, appUniqueName: APP, environmentFingerprint: FP, kind, key, id, intentSha256: H('a'), origin: 'created' });
const expected = (rootId, schema = 'form-v1') => ({ proofVersion: 1, proofSchema: schema, rootId, baseProofSha256: null, sentProjectionSha256: H('b'), preservationSha256: H('c'), baseObservation: null, children: [] });
const PROOF = { savedSha256: H('1'), semanticSha256: H('2'), preservationSha256: H('3'), expectedChildrenSha256: null };
const errOf = async (p) => { try { await p; } catch (e) { return e; } return null; };
const context = (dir, barrier) => openManagedContext({ workspaceDir: dir, environment: ORIGIN, appUniqueName: APP, solutionUniqueName: SOL, barrier });

test('managed wire: a type-0 dashboard is visible by name and ID before its first publish; a Main form is when its create published it', async () => {
  const wire = createManagedWire();
  const dashboard = '22222222-2222-4222-8222-222222222222';
  const seededMain = '11111111-1111-4111-8111-111111111112';
  const name = 'Status board';
  const send = (method, path, body) => wire.request({ method, url: `${API}${path}`, body: JSON.stringify(body) });
  // A create publishes a type-0 dashboard's identity and token on both service versions measured (rule A1 below), so the
  // never-published row is seeded saved-only: a path other
  // than this plugin's create (an import, another client) can still leave one. A Main form's create publishes it too (its tab and
  // section captions blank): a never-published one is seeded the same way, and stays invisible to the plain reads.
  wire.putForm({ formid: dashboard, type: 0, name, objecttypecode: 'none', formxml: '<form />' });
  wire.putForm({ formid: seededMain, type: 2, name, objecttypecode: 'account', formxml: '<form />' });
  const create = await send('POST', '/systemforms', { formid: MAIN, type: 2, name, objecttypecode: 'account', formxml: '<form />' });
  assert.equal(create.statusCode, 204);
  const select = '?$select=formid,name,type';
  assert.equal((await send('GET', `/systemforms(${seededMain})${select}`)).statusCode, 404);
  const main = await send('GET', `/systemforms(${MAIN})${select}`);
  assert.equal(main.statusCode, 200, 'the created Main form is found by id');
  const formList = await send('GET', "/systemforms?$select=formid,name&$filter=objecttypecode eq 'account'");
  const listed = JSON.parse(formList.body).value;
  assert.deepEqual(listed.map(({ formid, name: n }) => ({ formid, name: n })), [{ formid: MAIN, name }], 'the created one only');
  assert.equal(listed[0]['@odata.etag'], JSON.parse(main.body)['@odata.etag'], 'at the token its read by id answers');
  const savedMain = await send('GET', `/systemforms(${seededMain})/Microsoft.Dynamics.CRM.RetrieveUnpublished()${select}`);
  assert.equal(JSON.parse(savedMain.body).formid, seededMain, 'the invisible Main form was saved');

  const dashboardList = () => send('GET', `/systemforms?$select=formid,name&$filter=name eq '${name}' and type eq 0`);
  const byName = await dashboardList();
  assert.equal(byName.statusCode, 200);
  assert.deepEqual(JSON.parse(byName.body).value, [{ formid: dashboard, name }]);
  const byId = await send('GET', `/systemforms(${dashboard})${select}`);
  assert.equal(byId.statusCode, 200);
  assert.deepEqual(JSON.parse(byId.body), { formid: dashboard, name, type: 0 });

  const publish = await send('POST', '/PublishXml', { ParameterXml: `<importexportxml><dashboards><dashboard>${dashboard}</dashboard></dashboards></importexportxml>` });
  assert.equal(publish.statusCode, 204);
  assert.deepEqual(JSON.parse((await dashboardList()).body).value.map((r) => ({ formid: r.formid, name: r.name })), [{ formid: dashboard, name }]);

  // A dashboard this plugin creates is published by the create: its identity reads find it the same way (identity fields
  // only — the wire's published GET answers the whole row rather than the selected fields).
  const created = '22222222-2222-4222-8222-222222222225';
  const createdName = 'Created board';
  assert.equal((await send('POST', '/systemforms', { formid: created, type: 0, name: createdName, objecttypecode: 'none', formxml: '<form />' })).statusCode, 204);
  const identity = (r) => ({ formid: r.formid, name: r.name, type: r.type });
  const createdById = await send('GET', `/systemforms(${created})${select}`);
  assert.equal(createdById.statusCode, 200);
  assert.deepEqual(identity(JSON.parse(createdById.body)), { formid: created, name: createdName, type: 0 });
  const createdByName = await send('GET', `/systemforms?$select=formid,name&$filter=name eq '${createdName}' and type eq 0`);
  assert.deepEqual(JSON.parse(createdByName.body).value.map((r) => ({ formid: r.formid, name: r.name })), [{ formid: created, name: createdName }]);
});

// The four live-verified rules of a type-0 dashboard's two layers (helpers/managed-wire.js header), beside a Main form the same requests reach.
// A carries no caption text, so the create publishes it whole on both service versions measured; B's saved edit renames the tab and adds a caption.
// The Main form keeps the rules of a form of a table (pinned on their own below): its create publishes A too, and an app's publish
// moves its token but publishes none of its content.
test('managed wire: a dashboard create publishes; a saved-only edit leaves the plain read old; an app publish copies the saved non-label content under one token, not the caption text; a dashboard publish copies — a Main form keeps its rules', async () => {
  const wire = createManagedWire();
  const dashboard = '22222222-2222-4222-8222-222222222223';
  const app = '22222222-2222-4222-8222-222222222224';
  const [A, B, UNCAPTIONED_B] = ['<form><tabs><tab name="a" /></tabs></form>', '<form><tabs><tab name="b"><labels><label description="B" languagecode="1033" /></labels></tab></tabs></form>', '<form><tabs><tab name="b"><labels><label description="" languagecode="1033" /></labels></tab></tabs></form>'];
  const send = async (method, path, body) => {
    const res = await wire.request({ method, url: `${API}${path}`, body: body === undefined ? undefined : JSON.stringify(body) });
    assert.ok(res.statusCode < 300, `${method} ${path}: ${res.statusCode} ${res.body}`);
    return res.body ? JSON.parse(res.body) : null;
  };
  const layers = async (id) => {
    const plain = await send('GET', `/systemforms(${id})?$select=formid,formxml`);
    const saved = await send('GET', `/systemforms(${id})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid,formxml`);
    return { plain: [plain.formxml, plain['@odata.etag']], saved: [saved.formxml, saved['@odata.etag']] };
  };
  const publish = (inner) => send('POST', '/PublishXml', { ParameterXml: `<importexportxml>${inner}</importexportxml>` });
  await send('POST', '/appmodules', { appmoduleid: app, name: 'Layers', uniquename: 'contoso_layers' });
  for (const [formid, type, objecttypecode] of [[dashboard, 0, 'none'], [MAIN, 2, 'account']]) await send('POST', '/systemforms', { formid, type, name: 'Layers', objecttypecode, formxml: A });

  // A1: the create publishes the dashboard (both reads A, one token), and the Main form's identity and caption-less content.
  const created = await layers(dashboard);
  assert.deepEqual(created.plain, created.saved);
  assert.equal(created.plain[0], A);
  assert.equal((await layers(MAIN)).plain[0], A);
  await publish('<entities><entity>account</entity></entities>');

  // A2: a saved-only edit — the dashboard's plain read keeps the old content and its unmoved token; the saved read moves.
  for (const id of [dashboard, MAIN]) await send('PATCH', `/systemforms(${id})`, { formxml: B });
  const edited = await layers(dashboard);
  assert.deepEqual(edited.plain, created.plain);
  assert.equal(edited.saved[0], B);
  assert.notEqual(edited.saved[1], created.saved[1]);
  const mainEdited = await layers(MAIN);
  assert.equal(mainEdited.plain[0], A);

  // A4 (B5 in the header): the app's publish copies the dashboard's saved tab name but not its caption text, and makes its two tokens
  // one; the Main form's content stays as it was on both layers, under a new token.
  await send('POST', '/AddAppComponents', { AppId: app, Components: [dashboard, MAIN].map((formid) => ({ '@odata.type': 'Microsoft.Dynamics.CRM.systemform', formid })) });
  await publish(`<appmodules><appmodule>${app}</appmodule></appmodules>`);
  const appPublished = await layers(dashboard);
  assert.deepEqual([appPublished.plain[0], appPublished.saved[0]], [UNCAPTIONED_B, B], 'the tab name is copied; the caption text is not');
  assert.equal(appPublished.plain[1], appPublished.saved[1]);
  assert.ok(![edited.plain[1], edited.saved[1]].includes(appPublished.plain[1]), 'the common token is a new one');
  const mainAppPublished = await layers(MAIN);
  assert.deepEqual([mainAppPublished.plain[0], mainAppPublished.saved[0]], [A, B], 'none of the Main form\'s content is published');
  assert.equal(mainAppPublished.plain[1], mainAppPublished.saved[1]);
  assert.notEqual(mainAppPublished.saved[1], mainEdited.saved[1], 'its token moved');

  // A3: the dashboard's own publish copies its saved layer — both reads B, one token; the Main form still waits for its table.
  await publish(`<dashboards><dashboard>${dashboard}</dashboard></dashboards>`);
  const own = await layers(dashboard);
  assert.deepEqual(own.plain, own.saved);
  assert.equal(own.plain[0], B);
  assert.deepEqual(await layers(MAIN), mainAppPublished);
});

// A wire and the requests the dashboard pins below send: `send` asserts a success and answers the parsed body; `layers` is a
// dashboard's plain and saved reads by id, [formxml, token] each; `status` answers the status of a read that may fail.
function dashboardWire(options) {
  const wire = createManagedWire(options);
  const send = async (method, path, body) => {
    const res = await wire.request({ method, url: `${API}${path}`, body: body === undefined ? undefined : JSON.stringify(body) });
    assert.ok(res.statusCode < 300, `${method} ${path}: ${res.statusCode} ${res.body}`);
    return res.body ? JSON.parse(res.body) : null;
  };
  const status = async (path) => (await wire.request({ method: 'GET', url: `${API}${path}` })).statusCode;
  const layers = async (id) => {
    const plain = await send('GET', `/systemforms(${id})?$select=formid,formxml`);
    const saved = await send('GET', `/systemforms(${id})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid,formxml`);
    return { plain: [plain.formxml, plain['@odata.etag']], saved: [saved.formxml, saved['@odata.etag']] };
  };
  const publish = (inner) => send('POST', '/PublishXml', { ParameterXml: `<importexportxml>${inner}</importexportxml>` });
  const dashboard = (formid, name, formxml) => send('POST', '/systemforms', { formid, type: 0, name, objecttypecode: 'none', formxml });
  // An app with a site map (a live app publish without one was refused with 400), holding the dashboards named.
  const app = async (appmoduleid, dashboards) => {
    const sitemapid = appmoduleid.replace(/.$/, 'f');
    await send('POST', '/appmodules', { appmoduleid, name: 'Boards', uniquename: 'contoso_boards' });
    await send('POST', '/sitemaps', { sitemapid, sitemapnameunique: 'contoso_boards', sitemapxml: '<SiteMap />' });
    await send('POST', '/AddAppComponents', { AppId: appmoduleid, Components: [{ '@odata.type': 'Microsoft.Dynamics.CRM.sitemap', sitemapid }, ...dashboards.map((formid) => ({ '@odata.type': 'Microsoft.Dynamics.CRM.systemform', formid }))] });
  };
  return { wire, send, status, layers, publish, dashboard, app };
}
const [BOARD_A, BOARD_B, BOARD_APP, NO_BOARD] = ['22222222-2222-4222-8222-2222222222a1', '22222222-2222-4222-8222-2222222222b1', '22222222-2222-4222-8222-2222222222c1', '22222222-2222-4222-8222-2222222222d1'];
// One tab whose caption alone differs from one content to the next: an app publish copies none of these differences (B5 below).
const captioned = (text, tab = 't') => `<form><tabs><tab name="${tab}"><labels><label description="${text}" languagecode="1033" /></labels></tab></tabs></form>`;
const [OLD, NEW, NEWER] = [captioned('old'), captioned('new'), captioned('newer')];

test('managed wire: an app publish rotates only the held dashboard\'s version; a dashboard publish copies only the one it names', async () => {
  const w = dashboardWire();
  for (const id of [BOARD_A, BOARD_B]) { await w.dashboard(id, `Board ${id}`, OLD); await w.send('PATCH', `/systemforms(${id})`, { formxml: NEW }); }
  await w.app(BOARD_APP, [BOARD_A]);
  const [heldBefore, otherBefore] = [await w.layers(BOARD_A), await w.layers(BOARD_B)];

  await w.publish(`<appmodules><appmodule>${BOARD_APP}</appmodule></appmodules>`);
  const held = await w.layers(BOARD_A);
  assert.deepEqual([held.plain[0], held.saved[0]], [OLD, NEW], 'the app publish copies no caption text');
  assert.equal(held.plain[1], held.saved[1]);
  assert.ok(![heldBefore.plain[1], heldBefore.saved[1]].includes(held.plain[1]), 'the common token is a new one');
  assert.deepEqual(await w.layers(BOARD_B), otherBefore, 'a dashboard the app does not hold is untouched');

  await w.publish(`<dashboards><dashboard>${NO_BOARD}</dashboard></dashboards>`);
  assert.deepEqual([await w.layers(BOARD_A), await w.layers(BOARD_B)], [held, otherBefore], 'an id that names no row changes nothing');
  await w.publish(`<dashboards><dashboard>${BOARD_A}</dashboard></dashboards>`);
  const own = await w.layers(BOARD_A);
  assert.deepEqual([own.plain[0], own.saved[0], own.plain[1]], [NEW, NEW, own.saved[1]]);
  assert.deepEqual(await w.layers(BOARD_B), otherBefore, 'the dashboard publish names one row');

  // B5 (live-verified on 9.2.26115.1): a pending save that also renames the tab — the app publish copies the new name under a new
  // common token, and still not the caption text.
  await w.send('PATCH', `/systemforms(${BOARD_A})`, { formxml: captioned('renamed', 'r') });
  await w.publish(`<appmodules><appmodule>${BOARD_APP}</appmodule></appmodules>`);
  const structural = await w.layers(BOARD_A);
  assert.deepEqual([structural.plain[0], structural.saved[0]], [captioned('new', 'r'), captioned('renamed', 'r')]);
  assert.equal(structural.plain[1], structural.saved[1]);
  assert.notEqual(structural.plain[1], own.plain[1]);
});

// B3 (live-verified on 9.2.26115.1): with no save pending, an app publish changes nothing of a dashboard it holds, its token included
// — right after the create (the window, the default model, stays open) and after the dashboard's own publish.
test('managed wire: an app publish with no save pending changes nothing of a held dashboard, not even its token', async () => {
  const w = dashboardWire();
  await w.dashboard(BOARD_A, 'Board A', OLD);
  await w.app(BOARD_APP, [BOARD_A]);
  const created = await w.layers(BOARD_A);
  assert.deepEqual(created.plain, [captioned(''), created.saved[1]], 'the window after the create: blank captions under the one token');
  await w.publish(`<appmodules><appmodule>${BOARD_APP}</appmodule></appmodules>`);
  assert.deepEqual(await w.layers(BOARD_A), created, 'before the first save');
  await w.publish(`<dashboards><dashboard>${BOARD_A}</dashboard></dashboards>`);
  const own = await w.layers(BOARD_A);
  assert.deepEqual(own.plain, [OLD, own.saved[1]]);
  await w.publish(`<appmodules><appmodule>${BOARD_APP}</appmodule></appmodules>`);
  assert.deepEqual(await w.layers(BOARD_A), own, 'after its own publish');
});

// `publishedon` is a clock value the create sets and only a publish with a saved edit to publish moves, on both layers. Live-verified
// on 9.2.26115.1: unchanged by an app publish with no save pending, and by the window after a create closing by itself.
test('managed wire: publishedon is set by the create and moves only when a pending save is published', async () => {
  const d = dashboardWire({ platform: { dashboardCaptionWindowReads: 1 } });
  await d.dashboard(BOARD_A, 'Board A', OLD);
  await d.app(BOARD_APP, [BOARD_A]);
  const at = async () => {
    const plain = await d.send('GET', `/systemforms(${BOARD_A})?$select=formid,publishedon`);
    const saved = await d.send('GET', `/systemforms(${BOARD_A})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid,publishedon`);
    assert.equal(plain.publishedon, saved.publishedon, 'both layers answer one publishedon');
    return plain.publishedon;
  };
  const created = await at();
  assert.match(String(created), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  assert.equal(await at(), created, 'the window closing by itself');
  await d.publish(`<appmodules><appmodule>${BOARD_APP}</appmodule></appmodules>`);
  assert.equal(await at(), created, 'an app publish with no save pending');
  await d.send('PATCH', `/systemforms(${BOARD_A})`, { formxml: captioned('new', 'r') });
  assert.equal(await at(), created, 'a saved-only edit');
  await d.publish(`<appmodules><appmodule>${BOARD_APP}</appmodule></appmodules>`);
  const byApp = await at();
  assert.ok(byApp > created, 'an app publish with a save pending');
  await d.send('PATCH', `/systemforms(${BOARD_A})`, { formxml: NEWER });
  await d.publish(`<dashboards><dashboard>${BOARD_A}</dashboard></dashboards>`);
  const own = await at();
  assert.ok(own > byApp, 'its own publish of a pending save');
  await d.publish(`<dashboards><dashboard>${BOARD_A}</dashboard></dashboards>`);
  assert.equal(await at(), own, 'its own publish with nothing pending');
});
// The window after a create, closing by itself (`dashboardCaptionWindowReads`, modelled — what ends it live is not known): the first
// n plain reads by id answer the captions blank, the next ones the created captions, under the same token and with nothing published.
test('managed wire: a create\'s caption window that closes by itself fills the plain read under the same token', async () => {
  const w = dashboardWire({ platform: { dashboardCaptionWindowReads: 2 } });
  await w.dashboard(BOARD_A, 'Board A', OLD);
  const reads = [await w.layers(BOARD_A), await w.layers(BOARD_A), await w.layers(BOARD_A)];
  assert.deepEqual(reads.map((r) => r.plain[0]), [captioned(''), captioned(''), OLD]);
  assert.equal(new Set(reads.flatMap((r) => [r.plain[1], r.saved[1]])).size, 1, 'one token throughout');
});

// A dashboard with caption text under the default model of the window after a create (helpers/managed-wire.js header). Live-verified on
// 9.2.26115.1: blank captions on the plain read right after the create, for a period, token unchanged; If-Match is the published token.
// Modelled: the window lasts until the dashboard's own publish or its next save. On 9.2.26102.148 the create published the captions too.
test('managed wire, window model: a create leaves the captions blank on the plain read until the first saved-only edit; If-Match is the published token', async () => {
  const w = dashboardWire();
  const patch = async (id, formxml, headers) => (await w.wire.request({ method: 'PATCH', url: `${API}/systemforms(${id})`, headers, body: JSON.stringify({ formxml }) })).statusCode;
  await w.dashboard(BOARD_A, 'Captioned', captioned('Created'));
  const created = await w.layers(BOARD_A);
  assert.deepEqual(created.plain, [captioned(''), created.saved[1]], 'one token; the plain read answers blank captions');
  assert.equal(created.saved[0], captioned('Created'));
  const [listed] = (await w.send('GET', `/systemforms?$select=formid,formxml&$filter=formid eq ${BOARD_A}`)).value;
  assert.deepEqual([listed.formxml, listed['@odata.etag']], created.plain, 'the plain collection read answers the same');
  const P = created.plain[1];

  assert.equal(await patch(BOARD_A, captioned('Edited'), { 'If-Match': P }), 204, 'the published token is the precondition');
  const edited = await w.layers(BOARD_A);
  assert.deepEqual(edited.plain, [captioned('Created'), P], 'the first saved-only edit closes the window on the created content, its token unmoved');
  assert.equal(edited.saved[0], captioned('Edited'));
  const S = edited.saved[1];
  assert.notEqual(S, P);
  assert.equal(await patch(BOARD_A, captioned('Edited again'), { 'If-Match': P }), 204, 'the published token still holds across saved edits');
  const again = await w.layers(BOARD_A);
  assert.deepEqual(again.plain, [captioned('Created'), P], 'a later saved edit changes no published read');
  for (const [headers, status] of [[{ 'If-Match': again.saved[1] }, 412], [{ 'If-Match': S }, 412], [{ 'If-None-Match': '*' }, 400]]) {
    assert.equal(await patch(BOARD_A, captioned('Refused'), headers), status, JSON.stringify(headers));
  }
  assert.deepEqual(await w.layers(BOARD_A), again, 'a refused PATCH changes nothing');
  for (const path of [`/systemforms(${BOARD_A})?$select=formid`, `/systemforms(${BOARD_A})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid`]) {
    for (const token of [P, S]) assert.equal((await w.wire.request({ method: 'GET', url: `${API}${path}`, headers: { 'If-None-Match': token } })).statusCode, 200, `no GET answers 304: ${path} ${token}`);
  }

  await w.publish(`<dashboards><dashboard>${BOARD_A}</dashboard></dashboards>`);
  const own = await w.layers(BOARD_A);
  assert.deepEqual([own.plain[0], own.saved[0], own.plain[1]], [captioned('Edited again'), captioned('Edited again'), own.saved[1]]);
  assert.ok(![P, again.saved[1]].includes(own.plain[1]), 'its own publish moves the token');
  assert.equal(await patch(BOARD_A, captioned('Stale'), { 'If-Match': P }), 412, 'the old published token is stale');

  // A Main form keeps its own rule: its If-Match is its plain read's token, and a stale one answers 412 (see the table-form pins below).
  await w.send('POST', '/systemforms', { formid: MAIN, type: 2, name: 'Main', objecttypecode: 'account', formxml: captioned('Main') });
  assert.equal(await patch(MAIN, captioned('Main edited'), { 'If-Match': 'W/"0"' }), 412);
  const mainPlain = (await w.send('GET', `/systemforms(${MAIN})?$select=formid`))['@odata.etag'];
  assert.equal(await patch(MAIN, captioned('Main edited'), { 'If-Match': mainPlain }), 204);
});

test('managed wire with no window (as measured on 9.2.26102.148): a create publishes the captions too', async () => {
  const w = dashboardWire({ platform: { createPublishesDashboardCaptions: true } });
  await w.dashboard(BOARD_A, 'Captioned', captioned('Created'));
  const created = await w.layers(BOARD_A);
  assert.deepEqual(created.plain, created.saved);
  assert.equal(created.plain[0], captioned('Created'));
});

test('managed wire: dashboard collection reads expose their own layer\'s content and token', async () => {
  const w = dashboardWire();
  await w.dashboard(BOARD_A, 'Board A', OLD);
  await w.dashboard(BOARD_B, 'Board B', OLD);
  await w.send('PATCH', `/systemforms(${BOARD_B})`, { formxml: NEW });
  const multiple = '/systemforms/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()';
  const reads = async () => ({
    // verify's plain read (scripts/verify-model-app.js) and the build's name lookup with its content selected: the published layer
    plain: (await w.send('GET', `/systemforms?$select=formid,formxml&$filter=formid eq ${BOARD_B}&$top=1`)).value,
    named: (await w.send('GET', "/systemforms?$select=formid,name,formxml&$filter=name eq 'Board B' and type eq 0")).value,
    // the saved layer by id
    saved: (await w.send('GET', `${multiple}?$select=formid,formxml&$filter=formid eq ${BOARD_B}`)).value,
  });
  const byId = await w.layers(BOARD_B);
  const edited = await reads();
  assert.deepEqual(edited.plain, [{ formid: BOARD_B, formxml: OLD, '@odata.etag': byId.plain[1] }]);
  assert.deepEqual(edited.named, [{ formid: BOARD_B, name: 'Board B', formxml: OLD, '@odata.etag': byId.plain[1] }]);
  assert.deepEqual(edited.saved, [{ formid: BOARD_B, formxml: NEW, '@odata.etag': byId.saved[1] }]);
  assert.notEqual(byId.plain[1], byId.saved[1]);
  const pick = (rows, ...fields) => rows.map((r) => fields.map((f) => r[f]));

  // Both layers read by table (engine/managed/form-caption-sharing.js's shape): the dashboard row carries its own layer's content and token.
  const byTable = async (path) => pick((await w.send('GET', `${path}?$select=formid,formxml&$filter=objecttypecode eq 'none'`)).value.filter((r) => r.formid === BOARD_B), 'formxml', '@odata.etag');
  assert.deepEqual(await byTable('/systemforms'), [[OLD, byId.plain[1]]]);
  assert.deepEqual(await byTable(multiple), [[NEW, byId.saved[1]]]);

  // The inventory's saved reads: two OR'd ids, and the unfiltered scan, each row with its own saved token and only what was selected.
  const tokenA = (await w.layers(BOARD_A)).saved[1];
  const both = (await w.send('GET', `${multiple}?$select=formid,objecttypecode&$filter=formid eq ${BOARD_A} or formid eq ${BOARD_B}`)).value;
  assert.deepEqual(both, [{ formid: BOARD_A, objecttypecode: 'none', '@odata.etag': tokenA }, { formid: BOARD_B, objecttypecode: 'none', '@odata.etag': byId.saved[1] }]);
  const scan = (await w.send('GET', `${multiple}?$select=formid,objecttypecode,name,type,formxml`)).value;
  assert.deepEqual(scan.map((r) => [r.formid, r.formxml, r['@odata.etag']]), [[BOARD_A, OLD, tokenA], [BOARD_B, NEW, byId.saved[1]]]);

  // After an app publish: one token on both layers, the content still split.
  await w.app(BOARD_APP, [BOARD_B]);
  await w.publish(`<appmodules><appmodule>${BOARD_APP}</appmodule></appmodules>`);
  const aligned = await reads();
  assert.deepEqual([aligned.plain[0].formxml, aligned.named[0].formxml, aligned.saved[0].formxml], [OLD, OLD, NEW]);
  assert.ok(aligned.plain[0]['@odata.etag']);
  assert.deepEqual([aligned.named[0]['@odata.etag'], aligned.saved[0]['@odata.etag']], [aligned.plain[0]['@odata.etag'], aligned.plain[0]['@odata.etag']]);
  assert.notEqual(aligned.plain[0]['@odata.etag'], byId.saved[1]);

  // A rename saved and not published: the plain read finds the old name with the published token, the saved read the new name.
  await w.send('PATCH', `/systemforms(${BOARD_B})`, { name: 'Board B renamed' });
  const renamed = await w.layers(BOARD_B);
  const named = async (path, name) => pick((await w.send('GET', `${path}?$select=formid,name&$filter=name eq '${name}' and type eq 0`)).value, 'formid', 'name', '@odata.etag');
  assert.deepEqual(await named('/systemforms', 'Board B'), [[BOARD_B, 'Board B', renamed.plain[1]]]);
  assert.deepEqual(await named('/systemforms', 'Board B renamed'), []);
  assert.deepEqual(await named(multiple, 'Board B renamed'), [[BOARD_B, 'Board B renamed', renamed.saved[1]]]);
  assert.deepEqual(await named(multiple, 'Board B'), []);
});

test('managed wire: global publish and delete settle both dashboard layers', async () => {
  const w = dashboardWire();
  for (const id of [BOARD_A, BOARD_B]) { await w.dashboard(id, `Board ${id}`, OLD); await w.send('PATCH', `/systemforms(${id})`, { formxml: NEW }); }
  await w.send('POST', '/PublishAllXml', {});
  for (const id of [BOARD_A, BOARD_B]) {
    const all = await w.layers(id);
    assert.deepEqual([all.plain[0], all.saved[0], all.plain[1]], [NEW, NEW, all.saved[1]], `${id} published by PublishAllXml`);
  }
  const survivor = await w.layers(BOARD_B);

  await w.app(BOARD_APP, [BOARD_A]);
  await w.send('PATCH', `/systemforms(${BOARD_A})`, { formxml: NEWER });
  await w.send('DELETE', `/systemforms(${BOARD_A})`);
  assert.deepEqual([await w.status(`/systemforms(${BOARD_A})?$select=formid,formxml`), await w.status(`/systemforms(${BOARD_A})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid`)], [404, 404]);
  assert.deepEqual((await w.send('GET', `/systemforms?$select=formid,name&$filter=name eq 'Board ${BOARD_A}' and type eq 0`)).value, []);
  assert.deepEqual((await w.send('GET', `/systemforms/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=formid&$filter=formid eq ${BOARD_A}`)).value, [], 'the saved collection holds it no more');
  assert.deepEqual(await w.layers(BOARD_B), survivor);
  // The app's link went with the row: a row created again under that id is not the app's, so the app's publish leaves its token.
  await w.dashboard(BOARD_A, 'Again', OLD);
  await w.send('PATCH', `/systemforms(${BOARD_A})`, { formxml: NEW });
  const again = await w.layers(BOARD_A);
  await w.publish(`<appmodules><appmodule>${BOARD_APP}</appmodule></appmodules>`);
  assert.deepEqual(await w.layers(BOARD_A), again);
});

// A form of a table's two layers (helpers/managed-wire.js header; live-verified for a Main form on 9.2.26115.1, the other
// table form types stored alike). The tab and section carry captions, and so does the cell, which the create's publish keeps.
const tableForm = (tab, section) => `<form><tabs><tab name="t"><labels><label description="${tab}" languagecode="1033" /></labels><columns><column><sections><section name="s"><labels><label description="${section}" languagecode="1033" /></labels><rows><row><cell><labels><label description="Name" languagecode="1033" /></labels></cell></row></rows></section></sections></column></columns></tab></tabs></form>`;
const [FORM_V1, FORM_V1_BLANK, FORM_V2] = [tableForm('General', 'Section A'), tableForm('', ''), tableForm('Details', 'Section B')];
const TABLE_FORM = '11111111-1111-4111-8111-1111111111f1';
const FORM_APP = '22222222-2222-4222-8222-2222222222f1';
function tableFormWire(options) {
  const w = dashboardWire(options);
  const form = (type = 2) => w.send('POST', '/systemforms', { formid: TABLE_FORM, type, name: 'Layers', objecttypecode: 'account', formxml: FORM_V1 });
  const publishedon = async () => [(await w.send('GET', `/systemforms(${TABLE_FORM})?$select=formid,publishedon`)).publishedon,
    (await w.send('GET', `/systemforms(${TABLE_FORM})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid,publishedon`)).publishedon];
  const app = async () => {
    await w.send('POST', '/appmodules', { appmoduleid: FORM_APP, name: 'Forms', uniquename: 'contoso_forms' });
    await w.send('POST', '/AddAppComponents', { AppId: FORM_APP, Components: [{ '@odata.type': 'Microsoft.Dynamics.CRM.systemform', formid: TABLE_FORM }] });
  };
  return { ...w, form, publishedon, app, table: (name) => w.publish(`<entities><entity>${name}</entity></entities>`), appPublish: () => w.publish(`<appmodules><appmodule>${FORM_APP}</appmodule></appmodules>`) };
}

test('managed wire: a table form\'s create publishes its identity, token and publishedon with the tab and section captions blank until its table is published', async () => {
  for (const type of [2, 6, 7, 11]) {
    const w = tableFormWire();
    await w.form(type);
    const created = await w.layers(TABLE_FORM);
    assert.deepEqual([created.plain[0], created.saved[0]], [FORM_V1_BLANK, FORM_V1], `type ${type}: the cell keeps its caption, the tab and section do not`);
    assert.ok(created.plain[1], `type ${type}: the published read carries a token`);
    assert.ok((await w.publishedon())[0], `type ${type}: and publishedon`);
    await w.table('contact');
    assert.deepEqual(await w.layers(TABLE_FORM), created, `type ${type}: another table's publish leaves it`);
    await w.table('account');
    const live = await w.layers(TABLE_FORM);
    assert.deepEqual(live.plain, live.saved, `type ${type}: its table's publish puts the captions live`);
  }
});

test('managed wire: a saved-only edit of a table form leaves its published layer, in the create\'s window and after a publish', async () => {
  const w = tableFormWire();
  await w.form();
  const created = await w.layers(TABLE_FORM);
  await w.send('PATCH', `/systemforms(${TABLE_FORM})`, { formxml: FORM_V2 });
  const inWindow = await w.layers(TABLE_FORM);
  assert.equal(inWindow.plain[0], created.plain[0]);
  assert.equal(inWindow.saved[0], FORM_V2);
  await w.table('account');
  const live = await w.layers(TABLE_FORM);
  const liveStamp = await w.publishedon();
  await w.send('PATCH', `/systemforms(${TABLE_FORM})`, { formxml: FORM_V1 });
  const edited = await w.layers(TABLE_FORM);
  assert.deepEqual([edited.plain[0], edited.saved[0]], [FORM_V2, FORM_V1]);
  assert.equal(edited.plain[1], live.plain[1], 'the plain read answers the published token, unmoved by the saved edit…');
  assert.notEqual(edited.saved[1], edited.plain[1], '…and the saved read a token of its own');
  assert.deepEqual(await w.publishedon(), liveStamp, 'publishedon stays');
  await w.table('account');
  const republished = await w.publishedon();
  assert.equal(republished[0], republished[1]);
  assert.notEqual(republished[0], liveStamp[0], 'its table\'s publish of the saved edit moves publishedon');
});

test('managed wire: an app publish over a table form\'s pending save makes its tokens one new value and moves publishedon, and publishes none of its content', async () => {
  const w = tableFormWire();
  await w.form();
  await w.table('account');
  await w.app();
  await w.send('PATCH', `/systemforms(${TABLE_FORM})`, { formxml: FORM_V2 });
  const edited = await w.layers(TABLE_FORM);
  const before = await w.publishedon();
  await w.appPublish();
  const after = await w.layers(TABLE_FORM);
  assert.deepEqual([after.plain[0], after.saved[0]], [FORM_V1, FORM_V2], 'no content is published');
  assert.equal(after.plain[1], after.saved[1]);
  assert.ok(![edited.plain[1], edited.saved[1]].includes(after.plain[1]), 'the common token is a new one');
  const moved = await w.publishedon();
  assert.equal(moved[0], moved[1]);
  assert.notEqual(moved[0], before[0], 'publishedon moved');
  await w.appPublish();
  assert.deepEqual([await w.layers(TABLE_FORM), await w.publishedon()], [after, moved], 'a second app publish, the tokens already one, changes nothing');
  await w.table('account');
  const live = await w.layers(TABLE_FORM);
  assert.deepEqual([live.plain[0], live.saved[0]], [FORM_V2, FORM_V2], 'its table\'s publish then puts it live');
});

test('managed wire: an app publish with no table-form save pending changes nothing, in the create\'s window and after a publish', async () => {
  const w = tableFormWire();
  await w.form();
  await w.app();
  const created = await w.layers(TABLE_FORM);
  const createdStamp = await w.publishedon();
  await w.appPublish();
  assert.deepEqual(await w.layers(TABLE_FORM), created, 'the captions stay blank and the token stays');
  assert.deepEqual(await w.publishedon(), createdStamp, 'and the create\'s publishedon stays');
  await w.table('account');
  const live = await w.layers(TABLE_FORM);
  const stamp = await w.publishedon();
  await w.appPublish();
  assert.deepEqual([await w.layers(TABLE_FORM), await w.publishedon()], [live, stamp]);
});

test('managed wire: PublishAllXml publishes a table form, in the create\'s window and over a pending save', async () => {
  const w = tableFormWire();
  await w.form();
  await w.send('POST', '/PublishAllXml', {});
  const live = await w.layers(TABLE_FORM);
  assert.deepEqual(live.plain, live.saved);
  assert.equal(live.plain[0], FORM_V1);
  await w.send('PATCH', `/systemforms(${TABLE_FORM})`, { formxml: FORM_V2 });
  const stamp = await w.publishedon();
  await w.send('POST', '/PublishAllXml', {});
  const again = await w.layers(TABLE_FORM);
  assert.deepEqual(again.plain, again.saved);
  assert.equal(again.plain[0], FORM_V2);
  assert.notEqual((await w.publishedon())[0], stamp[0], 'publishing the saved edit moves publishedon');
});

test('managed wire: a table form\'s collection reads by id and by table answer each layer as its read by id does, with its token and saved state', async () => {
  const w = tableFormWire();
  await w.form();
  await w.table('account');
  await w.send('PATCH', `/systemforms(${TABLE_FORM})`, { formxml: FORM_V2 });
  const byId = await w.layers(TABLE_FORM);
  assert.notEqual(byId.plain[1], byId.saved[1], 'a saved edit is pending');
  const row = (value) => { assert.equal(value.length, 1); return [value[0].formxml, value[0]['@odata.etag']]; };
  const filtered = (filter) => `?$select=formid,formxml,componentstate&$filter=${filter}`;
  for (const filter of [`formid eq ${TABLE_FORM}`, "objecttypecode eq 'account'"]) {
    assert.deepEqual(row((await w.send('GET', `/systemforms${filtered(filter)}`)).value), byId.plain, `${filter}: the plain read`);
    const saved = (await w.send('GET', `/systemforms/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()${filtered(filter)}`)).value;
    assert.deepEqual(row(saved), byId.saved, `${filter}: the saved read`);
  }
  const state = async () => (await w.send('GET', `/systemforms/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()${filtered("objecttypecode eq 'account'")}`)).value[0].componentstate;
  assert.equal(await state(), 1, 'componentstate 1 while a saved edit is pending');
  assert.equal((await w.send('GET', `/systemforms(${TABLE_FORM})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid,componentstate`)).componentstate, 1);
  await w.table('account');
  assert.equal(await state(), 0);
});

test('managed wire: a systemforms collection read it does not model is refused with UnsupportedByDouble, never answered empty', async () => {
  const w = tableFormWire();
  await w.form();
  const path = `/systemforms?$select=formid&$filter=objecttypecode eq 'account' and type eq 2`;
  await assert.rejects(w.wire.request({ method: 'GET', url: `${API}${path}` }), (e) => e instanceof UnsupportedByDouble && /unsupported by this double/.test(e.message));
  assert.equal(w.wire.unsupported.length, 1, 'and listed, in case a caller swallows it');
});

test('managed wire: a delete of a table form with a saved edit pending removes both layers and its collection row', async () => {
  const w = tableFormWire();
  await w.form();
  await w.table('account');
  await w.app();
  await w.send('PATCH', `/systemforms(${TABLE_FORM})`, { formxml: FORM_V2 });
  await w.send('DELETE', `/systemforms(${TABLE_FORM})`);
  assert.equal(await w.status(`/systemforms(${TABLE_FORM})?$select=formid`), 404);
  assert.equal(await w.status(`/systemforms(${TABLE_FORM})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid`), 404);
  for (const layer of ['', '/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()']) {
    assert.deepEqual((await w.send('GET', `/systemforms${layer}?$select=formid&$filter=objecttypecode eq 'account'`)).value, [], `no row in the ${layer ? 'saved' : 'plain'} listing`);
  }
  await w.appPublish();
  assert.equal(await w.status(`/systemforms(${TABLE_FORM})?$select=formid`), 404, 'the app no longer reaches it');
  await w.form();
  assert.equal((await w.layers(TABLE_FORM)).saved[0], FORM_V1, 'its id can be created again');
});

// A table form's PATCH precondition is its plain read's token (live-verified; helpers/managed-wire.js header).
test('managed wire: a table form\'s If-Match is the plain read\'s token; the saved token once the layers split, or a stale one, is refused', async () => {
  const w = tableFormWire();
  const patch = async (formxml, headers = {}) => {
    const res = await w.wire.request({ method: 'PATCH', url: `${API}/systemforms(${TABLE_FORM})?$select=formid`, headers, body: JSON.stringify({ formxml }) });
    return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null };
  };
  await w.form();
  const created = await w.layers(TABLE_FORM);
  assert.equal(created.plain[1], created.saved[1], 'before the first saved edit the two tokens are one');
  assert.equal((await patch(FORM_V2, { 'If-Match': created.saved[1] })).status, 204, 'either spelling of the one token is accepted');
  const split = await w.layers(TABLE_FORM);
  const [P, U] = [split.plain[1], split.saved[1]];
  assert.equal(P, created.plain[1], 'a saved edit does not move the plain read\'s token');
  assert.notEqual(U, P, 'the layers have split');
  for (const tag of [U, 'W/"0"']) {
    const refused = await patch(FORM_V1, { 'If-Match': tag });
    assert.deepEqual([refused.status, refused.body.error.code], [412, '0x80060882'], tag);
    assert.deepEqual(await w.layers(TABLE_FORM), split, `a refused PATCH changes neither layer: ${tag}`);
  }
  const accepted = await patch(FORM_V1, { 'If-Match': P, Prefer: 'return=representation' });
  assert.deepEqual([accepted.status, accepted.body['@odata.etag'], accepted.body.formid], [200, P, TABLE_FORM], 'the representation answers the plain read\'s token');
  const moved = await w.layers(TABLE_FORM);
  assert.equal(moved.saved[0], FORM_V1, 'the write lands in the saved layer');
  assert.notEqual(moved.saved[1], U, 'the saved token moves');
  assert.deepEqual(moved.plain, split.plain, 'the plain read and its token do not move');
  assert.equal((await patch(FORM_V2)).status, 204, 'no If-Match writes as before');
  assert.equal((await w.layers(TABLE_FORM)).saved[0], FORM_V2);
});

// A table form's plain read's token moves only when a publish takes a pending saved edit live (live-verified for a Main form): its
// table's publish or the publish of an app that holds it, to one NEW token on both reads, every earlier plain token then refused.
// The first publish after the create, a publish with nothing pending and a saved edit leave it where it was.
test('managed wire: a table form\'s plain read\'s token moves only when a publish takes a pending saved edit live', async () => {
  const w = tableFormWire();
  const patch = async (formxml, tag) => (await w.wire.request({ method: 'PATCH', url: `${API}/systemforms(${TABLE_FORM})`, headers: { 'If-Match': tag }, body: JSON.stringify({ formxml }) })).statusCode;
  await w.form();
  const P0 = (await w.layers(TABLE_FORM)).plain[1];
  await w.table('account');
  const live = await w.layers(TABLE_FORM);
  assert.deepEqual([live.plain[0], live.plain[1], live.saved[1]], [FORM_V1, P0, P0], 'the first publish after the create puts the captions live and moves no token');
  await w.table('account');
  await w.send('POST', '/PublishAllXml', {});
  await w.app();
  await w.appPublish();
  assert.deepEqual(await w.layers(TABLE_FORM), live, 'a publish with nothing pending, of its table, of everything or of an app holding it, moves nothing');
  await w.send('PATCH', `/systemforms(${TABLE_FORM})`, { formxml: FORM_V2 });
  const U1 = (await w.layers(TABLE_FORM)).saved[1];
  await w.table('account');
  const published = await w.layers(TABLE_FORM);
  const P1 = published.plain[1];
  assert.equal(published.saved[1], P1, 'the publish of the edit makes the two tokens one…');
  assert.ok(![P0, U1].includes(P1), '…a new one');
  assert.equal(await patch(FORM_V1, P0), 412, 'the plain token read before that publish is refused');
  assert.equal(await patch(FORM_V1, P1), 204);
  await w.appPublish();
  const P2 = (await w.layers(TABLE_FORM)).plain[1];
  assert.ok(![P0, P1].includes(P2), 'an app publish over a pending edit moves it too');
  assert.equal(await patch(FORM_V2, P1), 412, 'and the earlier plain token is refused');
});

// Not measured: the conservative direction for a test, so no production path can pass by relying on a dashboard envelope
// publishing a form of a table.
test('managed wire: a dashboard PublishXml envelope that names a table form leaves it alone', async () => {
  const w = tableFormWire();
  await w.form();
  await w.table('account');
  await w.send('PATCH', `/systemforms(${TABLE_FORM})`, { formxml: FORM_V2 });
  const edited = await w.layers(TABLE_FORM);
  const stamp = await w.publishedon();
  await w.publish(`<dashboards><dashboard>${TABLE_FORM}</dashboard></dashboards>`);
  assert.deepEqual([await w.layers(TABLE_FORM), await w.publishedon()], [edited, stamp]);
});

test('managed wire with formCreateUnpublished (the older model): a table form\'s create publishes nothing and an app publish leaves it', async () => {
  const w = tableFormWire({ platform: { formCreateUnpublished: true } });
  await w.form();
  assert.equal(await w.status(`/systemforms(${TABLE_FORM})?$select=formid,formxml`), 404);
  await w.table('account');
  await w.app();
  await w.send('PATCH', `/systemforms(${TABLE_FORM})`, { formxml: FORM_V2 });
  const edited = await w.layers(TABLE_FORM);
  await w.appPublish();
  assert.deepEqual(await w.layers(TABLE_FORM), edited);
});

// The form publication reader decides on content, never on tokens: after a saved edit and an app-only publish the two tokens
// of a Main form are one, yet none of its content is live, and the reader answers `differs` — a publish is still owed.
test('readSystemFormPublication answers differs for a Main form whose tokens an app publish made one but whose content it did not publish', async () => {
  const w = tableFormWire();
  const { sdk } = await sdkOver(w.wire, { barrier: createPublicationBarrier() });
  await w.form();
  assert.equal((await readSystemFormPublication(sdk.dataverse, TABLE_FORM)).state, 'differs', 'the create left the captions blank');
  await w.table('account');
  assert.equal((await readSystemFormPublication(sdk.dataverse, TABLE_FORM)).state, 'equal');
  await w.app();
  await w.send('PATCH', `/systemforms(${TABLE_FORM})`, { formxml: FORM_V2 });
  await w.appPublish();
  const layers = await w.layers(TABLE_FORM);
  assert.equal(layers.plain[1], layers.saved[1], 'one token on both layers');
  assert.equal((await readSystemFormPublication(sdk.dataverse, TABLE_FORM)).state, 'differs');
});

// The build's managedStop, as host/sdk-build.js makes it: it answers a never-retry halt and does not throw it.
const managedStop = (phase, label, stopCode, { cause } = {}) => new BuildHalt(`${label}: ${stopCode} — this declared artifact did not settle`, { phase, code: stopCode, recoverable: false, retry: RETRY.NEVER, cause });

function formPorts(wire, sdk, { formxml, calls = [] } = {}) {
  const note = (name, fn) => async (...a) => { calls.push(name); return fn(...a); };
  return {
    phase: 'forms', family: 'form', key: 'account/main', knownScopes: [ACCOUNT], knownIds: [MAIN], halt: managedStop,
    preflight: note('preflight', async () => undefined),
    resolve: note('resolve', async () => ({})),
    plan: note('plan', async () => (wire.saved.get(MAIN) && wire.saved.get(MAIN).formxml === formxml
      ? { noop: true }
      : { root: { kind: 'form', key: 'account/main', id: MAIN }, expected: expected(MAIN), declarationSha256: H('e'), publication: { scope: ACCOUNT, state: 'owed' } })),
    apply: note('apply', async () => {
      if (!wire.saved.has(MAIN)) wire.putForm({ formid: MAIN, name: 'Main', objecttypecode: 'account', type: 2, formxml });
      else await sdk.dataverse.patch(`/systemforms(${MAIN})`, { formxml });
    }),
    prove: note('prove', async ({ recovering } = {}) => {
      const read = await readSystemFormPublication(sdk.dataverse, MAIN);
      if (read.saved.formxml !== formxml) throw Object.assign(new Error('the saved form is not the declared one'), { code: 'create-completion-required' });
      return { savedProof: { savedSha256: H('1') }, acknowledgedRoot: !recovering, records: [{ ...rec('form', 'account/main', MAIN), origin: recovering ? 'adopted' : 'created' }], proof: PROOF, consumerState: { declaration: {}, children: {}, proofSchema: 'form-v1' }, publication: { scope: ACCOUNT, state: 'owed', desiredSha256: systemFormLayerSha256(read.saved), dispatchToken: null } };
    }),
    ensureMembership: note('membership', async () => undefined),
  };
}

test('a required failure rejects with the build\'s never-retry halt and runs no downstream step; nothing is prepared before the plan', async () => {
  for (const failing of ['preflight', 'resolve', 'plan', 'prove', 'membership']) {
    const wire = createManagedWire();
    const barrier = createPublicationBarrier();
    const { sdk } = await sdkOver(wire, { barrier });
    const dir = makeTempDir('msr-halt-');
    const { store } = context(dir, barrier);
    const before = store.snapshot().revision;
    const calls = [];
    const p = formPorts(wire, sdk, { formxml: `<form f="${failing}"/>`, calls });
    const real = p[failing === 'membership' ? 'ensureMembership' : failing];
    p[failing === 'membership' ? 'ensureMembership' : failing] = async (...a) => { await real(...a); throw Object.assign(new Error(`${failing} failed`), { code: `${failing}-failed` }); };
    const e = await errOf(runManagedFeature({ ...p, store, barrier }));
    assert.ok(e instanceof BuildHalt, failing);
    assert.equal(e.code, `${failing}-failed`);
    assert.equal(retryPolicyFor(e), RETRY.NEVER);
    assert.equal(calls[calls.length - 1], failing, `nothing ran after ${failing}`);
    assert.equal(barrier.allowScope(ACCOUNT, 'check'), false, 'and the table is quarantined');
    assert.equal(wire.publishes().length, 0);
    if (failing === 'preflight' || failing === 'resolve' || failing === 'plan') assert.equal(store.snapshot().revision, before, 'nothing was prepared');
  }
});

test('the wrapper catches a throw of every step and converts it with the halt factory; a hold outlives a send or commit failure', async () => {
  for (const step of ['resolve', 'plan', 'apply', 'prove', 'membership', 'commit']) {
    const wire = createManagedWire();
    const barrier = createPublicationBarrier();
    const { sdk } = await sdkOver(wire, { barrier });
    const dir = makeTempDir('msr-steps-');
    const opened = context(dir, barrier).store;
    const store = step === 'commit'
      ? openManagedBindings({ workspaceDir: dir, environment: ORIGIN, appUniqueName: APP, solutionUniqueName: SOL, barrier })
      : opened;
    const p = formPorts(wire, sdk, { formxml: '<form v="1"/>' });
    const key = step === 'membership' ? 'ensureMembership' : step;
    if (step === 'commit') {
      const commit = store.commitGroup;
      store.commitGroup = () => { throw Object.assign(new Error('disk full'), { code: CODES.writeFailed }); };
      assert.ok(commit);
    } else {
      p[key] = async () => { throw new TypeError(`${step} broke`); };
    }
    const e = await errOf(runManagedFeature({ ...p, store, barrier }));
    assert.ok(e instanceof BuildHalt, `${step}: ${e && e.message}`);
    assert.equal(e.phase, 'forms');
    assert.ok(e.cause, `${step} keeps its cause`);
    // A change that may have reached the service is held (apply, commit) or quarantined (a required step): either way withheld.
    assert.equal(barrier.allowScope(ACCOUNT, 'check'), false, step);
  }
});

test('the halt factory is required and its answer is what is thrown; a factory that answers no error fails closed', async () => {
  const wire = createManagedWire();
  const barrier = createPublicationBarrier();
  const { sdk } = await sdkOver(wire, { barrier });
  const dir = makeTempDir('msr-factory-');
  const { store } = context(dir, barrier);
  const p = formPorts(wire, sdk, { formxml: '<form v="1"/>' });
  const missing = await errOf(runManagedFeature({ ...p, halt: undefined, store, barrier }));
  assert.equal(missing.code, CODES.notSettled);
  assert.equal(barrier.active, false);
  assert.deepEqual(wire.log, [], 'nothing was read or sent before the refusal');
  assert.equal(store.snapshot().revision, 0);

  p.prove = async () => { throw new Error('no proof'); };
  const silent = await errOf(runManagedFeature({ ...p, halt: () => 'not an error', store, barrier }));
  assert.equal(silent.code, CODES.notSettled);
  assert.ok(!(silent instanceof BuildHalt));
});

test('discovery, then recovery of a pending attempt, then commit, then exactly one scoped publish through the real client and gate', async () => {
  const wire = createManagedWire();
  const dir = makeTempDir('msr-recover-');
  // Process one: the change is accepted by the service, and the process ends before the proof.
  {
    const barrier = createPublicationBarrier();
    const { sdk } = await sdkOver(wire, { barrier });
    const { store } = context(dir, barrier);
    const p = formPorts(wire, sdk, { formxml: '<form v="1"/>' });
    p.prove = async () => { throw Object.assign(new Error('the process ended'), { code: 'crash' }); };
    assert.equal((await errOf(runManagedFeature({ ...p, store, barrier }))).code, 'crash');
    await sdk.fetchArtifact('form', MAIN);
    await sdk.publishArtifact('form', MAIN);
    assert.equal(wire.publishes('account').length, 0, 'the unproved change is not published by anyone in its run');
  }
  // Process two: discovery holds the table for the pending attempt; recovery proves, commits and releases it.
  const barrier = createPublicationBarrier();
  const { sdk } = await sdkOver(wire, { barrier });
  const ctx = context(dir, barrier);
  assert.deepEqual(ctx.debt.map((d) => d.kind), ['hold']);
  const calls = [];
  // The create's answer was never noted before the process ended: binding its root is an adoption, approved here.
  const r = await runManagedFeature({ ...formPorts(wire, sdk, { formxml: '<form v="1"/>', calls }), adoptionApproved: true, store: ctx.store, barrier });
  assert.deepEqual(r.result, { committed: true, recovered: true });
  assert.deepEqual(calls, ['preflight', 'prove', 'membership'], 'recovery sends nothing again');
  const out = await publishManagedScope({
    store: ctx.store, barrier, scope: ACCOUNT, groups: [{ family: 'form', key: 'account/main' }],
    client: sdk.dataverse,
    publish: async (_facet, view) => { await view(sdk).fetchArtifact('form', MAIN); await view(sdk).publishArtifact('form', MAIN); },
  });
  assert.equal(out.sent, true);
  assert.equal(wire.publishes('account').length, 1);
  assert.equal(wire.publishes().length, 1);
  const reopened = openManagedBindings({ workspaceDir: dir, environment: ORIGIN, appUniqueName: APP, solutionUniqueName: SOL });
  assert.equal(reopened.lookup('form', 'account/main').id, MAIN, 'the production caller persisted the group');
  assert.equal(reopened.readGroup('form', 'account/main').committed.publication.state, 'confirmed');
});

// A rule whose attempt is prepared and sending, so its workflow effects can be recorded.
function ruleAttempt(store, key, id) {
  const token = store.prepareAttempt({ family: 'rule', key, baseGeneration: null, root: { kind: 'business-rule', key, id }, knownScopes: [], declarationSha256: H('e') });
  store.markSending(token, expected(id, 'rule-v1'));
  return token;
}
const ruleBody = (id, name) => ({ Entity: { workflowid: id, name, category: 2 } });
const actionUrl = (verb) => `${API}/workflows(${ZERO})/Microsoft.Dynamics.CRM.${verb}ProcessWithWfomJson`;
const sends = (wire, pred) => wire.log.filter(pred).length;

async function gated(wire) {
  const dir = makeTempDir('msr-wf-');
  const store = openManagedBindings({ workspaceDir: dir, environment: ORIGIN, appUniqueName: APP, solutionUniqueName: SOL });
  const gate = createWorkflowEffectGate({ store });
  const { sdk, httpClient } = await sdkOver(wire, { workflowEffectGate: gate });
  return { store, gate, sdk, client: httpClient };
}

test('inside an effect context, reads pass and spend nothing; the one matching state write is sent once, and its 503 is recorded unconfirmed', async () => {
  const wire = createManagedWire();
  wire.workflows.set(FLOW, { workflowid: FLOW, statecode: 0, statuscode: 1 });
  const { store, sdk } = await gated(wire);
  const token = store.prepareAttempt({ family: 'bpf', key: 'account-flow', baseGeneration: null, root: { kind: 'bpf', key: 'account-flow', id: FLOW }, knownScopes: [], declarationSha256: H('e') });
  store.markSending(token, expected(FLOW, 'bpf-v1'));
  const effect = { attemptToken: token, baseGeneration: null, family: 'bpf', key: 'account-flow', rowId: FLOW, effect: 'state', request: { method: 'PATCH', shape: 'workflow-patch' }, desiredState: 'Active' };
  wire.script((e) => e.method === 'PATCH', { statusCode: 503, body: { error: { code: '0x80040216', message: 'unavailable' } } });
  const recorded = await withWorkflowEffect({ store, effect }, async (r, _c, view) => {
    assert.equal(store.readGroup('bpf', 'account-flow').effects[0].token, r.token, 'the write runs under the persisted record');
    for (let i = 0; i < 3; i += 1) assert.equal((await view(sdk).dataverse.get(`/workflows(${FLOW})?$select=statecode,statuscode`)).status, 200);
    assert.equal(store.readGroup('bpf', 'account-flow').effects[0].state, 'definitely-unsent', 'reads do not consume the effect');
    await errOf(view(sdk).updateRecord('workflow', FLOW, { statecode: 1, statuscode: 2 }));
    return r;
  });
  assert.equal(sends(wire, (e) => e.method === 'PATCH'), 1, 'sent once, not retried');
  const persisted = store.readGroup('bpf', 'account-flow').effects.find((e) => e.token === recorded.token);
  assert.equal(persisted.state, 'unconfirmed');
  assert.ok(persisted.dispatchToken);
  assert.equal(wire.workflows.get(FLOW).statecode, 1, 'the service applied it: only a fresh read may now settle it');

  // A client with no gate sends it once too: the newer SDK hands a 503 back after one send, since the write may have run behind it
  // (only a service protection 429 that asks for a wait is sent again). Six answers are scripted so a re-send would find one.
  const legacyWire = createManagedWire();
  legacyWire.workflows.set(FLOW, { workflowid: FLOW, statecode: 0, statuscode: 1 });
  for (let i = 0; i < 6; i += 1) legacyWire.script((e) => e.method === 'PATCH', { statusCode: 503, body: { error: { code: '0x80040216' } }, unapplied: true });
  const plain = await sdkOver(legacyWire);
  await errOf(plain.sdk.updateRecord('workflow', FLOW, { statecode: 1, statuscode: 2 }));
  assert.equal(sends(legacyWire, (e) => e.method === 'PATCH'), 1);
});

test('a row with an uncertain effect is readable and not writable outside a context; a later matching proof settles it without a send', async () => {
  const wire = createManagedWire();
  const { store, client } = await gated(wire);
  const token = ruleAttempt(store, 'account/hide', RULE_A);
  const body = ruleBody(RULE_A, 'Hide');
  const effect = { attemptToken: token, baseGeneration: null, family: 'rule', key: 'account/hide', rowId: RULE_A, effect: 'create', request: { method: 'POST', shape: 'rule-create' }, desiredSha256: requestBodySha256(body) };
  wire.script((e) => /CreateProcess/.test(e.path), { error: 'socket hang up', code: 'ECONNRESET' });
  const rec0 = await withWorkflowEffect({ store, effect }, async (r, _c, view) => { await errOf(view(client).post(actionUrl('Create'), body)); return r; });
  assert.equal(store.readGroup('rule', 'account/hide').effects[0].state, 'unconfirmed');
  const before = wire.log.length;
  assert.equal((await client.get(`${API}/workflows(${RULE_A})?$select=name`)).status, 200, 'observation is allowed');
  const refused = await errOf(client.patch(`${API}/workflows(${RULE_A})`, { statecode: 1, statuscode: 2 }));
  assert.equal(refused.code, MISMATCH);
  const batch = `--batch_1\r\nContent-Type: application/http\r\n\r\nPATCH ${API}/workflows(${RULE_A}) HTTP/1.1\r\nContent-Type: application/json\r\n\r\n{"statecode":1,"statuscode":2}\r\n--batch_1--\r\n`;
  assert.equal((await errOf(client.post(`${API}/$batch`, batch, { headers: { 'Content-Type': 'multipart/mixed; boundary=batch_1' } }))).code, MISMATCH, 'a $batch part is classified as well');
  assert.equal(wire.log.length, before + 1, 'only the read reached the wire');
  store.confirmEffect(rec0.token, { observedSha256: requestBodySha256(body) });
  assert.equal(store.readGroup('rule', 'account/hide').effects[0].state, 'confirmed');
  assert.equal(sends(wire, (e) => /CreateProcess/.test(e.path)), 1);
});

test('inside a context a write to another row, by another method or version, or a second write, is refused before it is sent', async () => {
  const wire = createManagedWire();
  wire.workflows.set(RULE_A, { workflowid: RULE_A, statecode: 0, statuscode: 1 });
  const { store, client } = await gated(wire);
  const token = ruleAttempt(store, 'account/hide', RULE_A);
  const body = ruleBody(RULE_A, 'Hide v2');
  const effect = { attemptToken: token, baseGeneration: null, family: 'rule', key: 'account/hide', rowId: RULE_A, effect: 'body', request: { method: 'POST', shape: 'rule-update' }, desiredSha256: requestBodySha256(body), expectedVersion: 'W/"7"' };
  const before = wire.log.length;
  await withWorkflowEffect({ store, effect }, async (_r, _c, view) => {
    const c = view(client);
    const refusals = [
      c.post(actionUrl('Update'), ruleBody(RULE_B, 'Hide v2'), { headers: { 'If-Match': 'W/"7"' } }),
      c.post(actionUrl('Update'), body, { headers: { 'If-Match': 'W/"6"' } }),
      c.post(actionUrl('Update'), body),
      c.post(actionUrl('Create'), body, { headers: { 'If-Match': 'W/"7"' } }),
      c.patch(`${API}/workflows(${RULE_A})`, { name: 'Hide v2' }, { headers: { 'If-Match': 'W/"7"' } }),
      c.post(`${API}/AddSolutionComponent`, { ComponentId: RULE_A }),
    ];
    for (const r of refusals) assert.equal((await errOf(r)).code, MISMATCH);
    assert.equal(wire.log.length, before, 'nothing was sent');
    assert.equal(store.readGroup('rule', 'account/hide').effects[0].state, 'definitely-unsent');
    assert.equal((await c.post(actionUrl('Update'), body, { headers: { 'If-Match': 'W/"7"' } })).status, 200);
    assert.equal((await errOf(c.post(actionUrl('Update'), body, { headers: { 'If-Match': 'W/"7"' } }))).code, MISMATCH, 'the effect is sent once');
  });
  assert.equal(sends(wire, (e) => /UpdateProcess/.test(e.path)), 1);
  assert.equal(store.readGroup('rule', 'account/hide').effects[0].state, 'dispatching', 'a 2xx is not a proof: a fresh read confirms it');
});

test('a conditional write refused 412 did not start: its effect may be sent again in a new context', async () => {
  const wire = createManagedWire();
  wire.workflows.set(RULE_A, { workflowid: RULE_A, statecode: 0, statuscode: 1 });
  const { store, client } = await gated(wire);
  const token = ruleAttempt(store, 'account/hide', RULE_A);
  const body = ruleBody(RULE_A, 'Hide v2');
  const effect = { attemptToken: token, baseGeneration: null, family: 'rule', key: 'account/hide', rowId: RULE_A, effect: 'body', request: { method: 'POST', shape: 'rule-update' }, desiredSha256: requestBodySha256(body), expectedVersion: 'W/"7"' };
  wire.script((e) => /UpdateProcess/.test(e.path), { statusCode: 412, body: { error: { code: '0x80060882', message: 'The version of the existing record does not match' } }, unapplied: true });
  const rec0 = await withWorkflowEffect({ store, effect }, async (r, _c, view) => { await view(client).post(actionUrl('Update'), body, { headers: { 'If-Match': 'W/"7"' } }); return r; });
  assert.equal(store.readGroup('rule', 'account/hide').effects[0].state, 'definitely-unsent');
  const { withWorkflowEffectView } = require('../../../../../../plugins/model-apps/scripts/host/workflow-effect-context.js');
  await withWorkflowEffectView(rec0, (view) => view(client).post(actionUrl('Update'), body, { headers: { 'If-Match': 'W/"7"' } }));
  assert.equal(sends(wire, (e) => /UpdateProcess/.test(e.path)), 2);
});

test('two managed rules and a legacy rule on one action URL: no cross-row send, no resend of the uncertain one, the legacy retry unchanged', async () => {
  const run = async (withGate) => {
    const wire = createManagedWire();
    const { store, client: gatedClient } = await gated(wire);
    const client = withGate ? gatedClient : clientOver(wire);
    if (withGate) {
      const ta = ruleAttempt(store, 'account/hide', RULE_A);
      const tb = ruleAttempt(store, 'contact/lock', RULE_B);
      const a = ruleBody(RULE_A, 'Hide');
      const b = ruleBody(RULE_B, 'Lock');
      const effA = { attemptToken: ta, baseGeneration: null, family: 'rule', key: 'account/hide', rowId: RULE_A, effect: 'create', request: { method: 'POST', shape: 'rule-create' }, desiredSha256: requestBodySha256(a) };
      const effB = { attemptToken: tb, baseGeneration: null, family: 'rule', key: 'contact/lock', rowId: RULE_B, effect: 'create', request: { method: 'POST', shape: 'rule-create' }, desiredSha256: requestBodySha256(b) };
      wire.script((e) => /CreateProcess/.test(e.path) && e.body.Entity.workflowid === RULE_A, { statusCode: 503, body: { error: { code: '0x80040216' } } });
      await withWorkflowEffect({ store, effect: effA }, async (_r, _c, view) => {
        const c = view(client);
        assert.equal((await errOf(c.post(actionUrl('Create'), b))).code, MISMATCH, 'B\'s body under A\'s effect');
        await c.post(actionUrl('Create'), a);
      });
      await withWorkflowEffect({ store, effect: effB }, (_r, _c, view) => view(client).post(actionUrl('Create'), b));
      assert.equal(sends(wire, (e) => /CreateProcess/.test(e.path) && e.body.Entity.workflowid === RULE_A), 1, 'the uncertain create is not re-sent');
      assert.equal(sends(wire, (e) => /CreateProcess/.test(e.path) && e.body.Entity.workflowid === RULE_B), 1);
      const states = Object.fromEntries(store.snapshot().envelope.workflowEffects.map((e) => [e.rowId, e.state]));
      assert.deepEqual(states, { [RULE_A]: 'unconfirmed', [RULE_B]: 'dispatching' }, 'one row\'s outcome never settles another');
      assert.equal((await errOf(client.post(actionUrl('Create'), a))).code, MISMATCH, 'a legacy write of the uncertain row is refused');
    }
    // The legacy rule: no context, the same action URL, a 503 then success.
    wire.script((e) => /CreateProcess/.test(e.path) && e.body.Entity.workflowid === LEGACY, { statusCode: 503, body: { error: { code: '0x80040216' } }, unapplied: true });
    const answer = await client.post(actionUrl('Create'), ruleBody(LEGACY, 'Legacy'));
    return { status: answer.status, legacySends: sends(wire, (e) => /CreateProcess/.test(e.path) && e.body.Entity.workflowid === LEGACY) };
  };
  const withGate = await run(true);
  const without = await run(false);
  assert.deepEqual(withGate, without);
  assert.deepEqual(without, { status: 200, legacySends: 2 }, 'the legacy create keeps its retry');
});

test('a $batch inside a context is one write when it holds exactly one matching part; a second or an unclassified part refuses it', async () => {
  const wire = createManagedWire();
  wire.workflows.set(FLOW, { workflowid: FLOW, statecode: 0, statuscode: 1 });
  const { store, client } = await gated(wire);
  const token = store.prepareAttempt({ family: 'bpf', key: 'account-flow', baseGeneration: null, root: { kind: 'bpf', key: 'account-flow', id: FLOW }, knownScopes: [], declarationSha256: H('e') });
  store.markSending(token, expected(FLOW, 'bpf-v1'));
  const part = (method, url, body, ifMatch) => `--batch_1\r\nContent-Type: application/http\r\nContent-Transfer-Encoding: binary\r\n\r\n${method} ${url} HTTP/1.1\r\nContent-Type: application/json\r\n${ifMatch ? `If-Match: ${ifMatch}\r\n` : ''}\r\n${body ? JSON.stringify(body) : ''}\r\n`;
  const batch = (...parts) => `${parts.join('')}--batch_1--\r\n`;
  const opts = { headers: { 'Content-Type': 'multipart/mixed; boundary=batch_1' } };
  const state = { statecode: 1, statuscode: 2 };
  const effect = { attemptToken: token, baseGeneration: null, family: 'bpf', key: 'account-flow', rowId: FLOW, effect: 'state', request: { method: 'PATCH', shape: 'workflow-patch' }, desiredState: 'Active', expectedVersion: 'W/"3"' };
  const before = wire.log.length;
  await withWorkflowEffect({ store, effect }, async (_r, _c, view) => {
    const c = view(client);
    assert.equal((await errOf(c.post(`${API}/$batch`, batch(part('PATCH', `${API}/workflows(${FLOW})`, state, 'W/"3"'), part('PATCH', `${API}/workflows(${RULE_A})`, state, 'W/"3"')), opts))).code, MISMATCH);
    assert.equal((await errOf(c.post(`${API}/$batch`, batch(part('PATCH', `${API}/workflows(${FLOW})`, state, 'W/"3"'), part('POST', `${API}/AddSolutionComponent`, { ComponentId: FLOW })), opts))).code, MISMATCH);
    assert.equal(wire.log.length, before);
    assert.equal((await c.post(`${API}/$batch`, batch(part('GET', `${API}/workflows(${FLOW})`), part('PATCH', `${API}/workflows(${FLOW})`, state, 'W/"3"')), opts)).status, 204);
  });
  assert.equal(wire.log.length, before + 1);
  assert.equal(store.readGroup('bpf', 'account-flow').effects[0].state, 'dispatching');
});

test('a context that is not the persisted effect sends nothing; the stored effect still sends once, and a 412 re-entry cannot change it', async () => {
  const wire = createManagedWire();
  wire.workflows.set(RULE_A, { workflowid: RULE_A, statecode: 0, statuscode: 1 });
  const { store, client } = await gated(wire);
  const { withWorkflowEffectView } = require('../../../../../../plugins/model-apps/scripts/host/workflow-effect-context.js');
  const token = ruleAttempt(store, 'account/hide', RULE_A);
  const stored = store.recordWorkflowEffect({ attemptToken: token, baseGeneration: null, family: 'rule', key: 'account/hide', rowId: RULE_A, effect: 'state', request: { method: 'PATCH', shape: 'workflow-patch' }, desiredState: 'Draft' });
  const before = wire.log.length;
  const active = { statecode: 1, statuscode: 2 };
  // The stored record asks for Draft; a copy that asks for Active is not that record.
  assert.equal((await errOf(withWorkflowEffectView({ ...stored, desiredState: 'Active' }, (view) => view(client).patch(`${API}/workflows(${RULE_A})`, active)))).code, MISMATCH);
  assert.equal((await errOf(withWorkflowEffectView({ ...stored, rowId: RULE_B }, (view) => view(client).patch(`${API}/workflows(${RULE_B})`, active)))).code, MISMATCH, 'another row');
  assert.equal((await errOf(withWorkflowEffectView({ ...stored, token: 'not-persisted' }, (view) => view(client).patch(`${API}/workflows(${RULE_A})`, { statecode: 0, statuscode: 1 })))).code, MISMATCH, 'no record');
  assert.equal(wire.log.length, before, 'nothing was sent');
  assert.equal(wire.workflows.get(RULE_A).statecode, 0);
  assert.deepEqual(store.readGroup('rule', 'account/hide').effects[0], stored, 'the record is unchanged');

  // A 412 sends the record back to definitely-unsent; a re-entry may send it again only as it was recorded.
  wire.script((e) => e.method === 'PATCH', { statusCode: 412, body: { error: { code: '0x80060882' } }, unapplied: true });
  const versioned = ruleAttempt(store, 'contact/lock', RULE_B);
  wire.workflows.set(RULE_B, { workflowid: RULE_B, statecode: 0, statuscode: 1 });
  const v = store.recordWorkflowEffect({ attemptToken: versioned, baseGeneration: null, family: 'rule', key: 'contact/lock', rowId: RULE_B, effect: 'state', request: { method: 'PATCH', shape: 'workflow-patch' }, desiredState: 'Active', expectedVersion: 'W/"3"' });
  await errOf(withWorkflowEffectView(v, (view) => view(client).patch(`${API}/workflows(${RULE_B})`, active, { headers: { 'If-Match': 'W/"3"' } })));
  assert.equal(store.readGroup('rule', 'contact/lock').effects[0].state, 'definitely-unsent');
  const sent = wire.log.length;
  assert.equal((await errOf(withWorkflowEffectView({ ...v, expectedVersion: 'W/"4"' }, (view) => view(client).patch(`${API}/workflows(${RULE_B})`, active, { headers: { 'If-Match': 'W/"4"' } })))).code, MISMATCH, 'a re-entry at another version');
  assert.equal(wire.log.length, sent);

  // The stored Draft record, entered as it was persisted, is sent once.
  await withWorkflowEffectView(stored, (view) => view(client).patch(`${API}/workflows(${RULE_A})`, { statecode: 0, statuscode: 1 }));
  assert.equal(sends(wire, (e) => e.method === 'PATCH' && e.path === `workflows(${RULE_A})`), 1);
  assert.equal(store.readGroup('rule', 'account/hide').effects[0].state, 'dispatching');
});

test('a $batch the gate cannot read whole is refused unsent inside a context; a whole batch of reads still passes', async () => {
  const wire = createManagedWire();
  wire.workflows.set(FLOW, { workflowid: FLOW, statecode: 0, statuscode: 1 });
  const { store, client } = await gated(wire);
  const token = store.prepareAttempt({ family: 'bpf', key: 'account-flow', baseGeneration: null, root: { kind: 'bpf', key: 'account-flow', id: FLOW }, knownScopes: [], declarationSha256: H('e') });
  store.markSending(token, expected(FLOW, 'bpf-v1'));
  const effect = { attemptToken: token, baseGeneration: null, family: 'bpf', key: 'account-flow', rowId: FLOW, effect: 'state', request: { method: 'PATCH', shape: 'workflow-patch' }, desiredState: 'Active' };
  const opts = { headers: { 'Content-Type': 'multipart/mixed; boundary=batch_1' } };
  const get = `--batch_1\r\nContent-Type: application/http\r\nContent-Transfer-Encoding: binary\r\n\r\nGET ${API}/workflows(${FLOW})?$select=statecode HTTP/1.1\r\nAccept: application/json\r\n\r\n`;
  const patch = `--batch_1\r\nContent-Type: application/http\r\n\r\nPATCH ${API}/workflows(${FLOW}) HTTP/1.1\r\nContent-Type: application/json\r\n\r\n{"statecode":1,"statuscode":2}\r\n`;
  const envelopes = {
    empty: '',
    'not a batch': 'not a parseable OData batch',
    'no part': '--batch_1--\r\n',
    'no close delimiter': get,
    'an unsupported request line': `--batch_1\r\nContent-Type: application/http\r\n\r\nMERGE ${API}/workflows(${FLOW}) HTTP/1.1\r\n\r\n{"statecode":1,"statuscode":2}\r\n--batch_1--\r\n`,
    'a read beside an untyped part': `${get}--batch_1\r\n\r\nPATCH ${API}/workflows(${FLOW}) HTTP/1.1\r\n\r\n{"statecode":1,"statuscode":2}\r\n--batch_1--\r\n`,
    'a read beside a part with no request': `${get}--batch_1\r\nContent-Type: application/http\r\n\r\n{"statecode":1,"statuscode":2}\r\n--batch_1--\r\n`,
    'a preamble before the first boundary': `PATCH ${API}/workflows(${FLOW}) HTTP/1.1\r\n${get}--batch_1--\r\n`,
    'another boundary than the content type names': get.replace(/batch_1/g, 'batch_2') + '--batch_2--\r\n',
    'a change set with trailing content': `--batch_1\r\nContent-Type: multipart/mixed; boundary=cs_1\r\n\r\n--cs_1\r\nContent-Type: application/http\r\n\r\nGET ${API}/workflows(${FLOW}) HTTP/1.1\r\n\r\n--cs_1--\r\n${patch.slice('--batch_1\r\n'.length)}--batch_1--\r\n`,
  };
  const before = wire.log.length;
  await withWorkflowEffect({ store, effect }, async (_r, _c, view) => {
    const c = view(client);
    for (const [name, body] of Object.entries(envelopes)) assert.equal((await errOf(c.post(`${API}/$batch`, body, opts))).code, MISMATCH, name);
    assert.equal(wire.log.length, before, 'nothing was sent');
    assert.equal(store.readGroup('bpf', 'account-flow').effects[0].state, 'definitely-unsent');
    assert.equal((await c.post(`${API}/$batch`, `${get}${get}--batch_1--\r\n`, opts)).status, 204, 'a whole batch of reads');
  });
  assert.equal(wire.log.length, before + 1);
  assert.equal(store.readGroup('bpf', 'account-flow').effects[0].state, 'definitely-unsent', 'reads spend nothing');
  // Outside a context, with no uncertain row, the legacy client sends what it always sent.
  assert.equal((await client.post(`${API}/$batch`, 'not a parseable OData batch', opts)).status, 204);
});