'use strict'; // @test area=support layer=unit kind=behaviour
// The CONTRACT of the stateful fake the lifecycle tests run on (helpers/fake-lifecycle-org.js, fake-lifecycle-metadata.js): a read it
// does not model must FAIL LOUD — 501 and an entry in `org.unexpected`, which every lifecycle test asserts is empty — and never answer
// an empty success that the code under test could take for "nothing there". Each refusal is pinned twice, over a collection that holds
// rows and over one that holds none (the check runs before any row is looked at), beside a control that the same shape with a known
// name is answered. A read it DOES accept must answer what it asks for — every option applied, pinned on the values and the row counts
// it returns; a function's arguments and a record's key are checked before anything is resolved. And the content proof the lifecycle
// tests rely on (org.contents + diffContents) is pinned to see an overwrite the identity inventory cannot.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { seedForeignWork, diffContents, FOREIGN } = require('../helpers/lifecycle-harness.js');

const BASIC_USER = '11111111-0000-4000-8000-000000000007';

async function send(org, method, where, body, headers = {}) {
  const from = org.unexpected.length;
  const res = await org.request({ url: `${org.API}${where}`, method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : null, unexpected: org.unexpected.slice(from) };
}
// A fresh environment with another maker's work in it (populated), and one with nothing but what a new environment has (empty).
async function populated() {
  const org = createLifecycleOrg();
  await seedForeignWork(org);
  return org;
}
const empty = async () => createLifecycleOrg();

// A refusal: 501, the platform's error envelope, and one `unexpected` entry that names what was not modelled.
function refused(res, names) {
  assert.equal(res.status, 501, JSON.stringify(res.body));
  assert.equal(res.unexpected.length, 1);
  assert.match(res.unexpected[0], names);
  assert.match(res.body.error.message, /does not model/);
}
// Measured on a live environment in December 2026, with a role made and changed by plain Web API requests in the root business unit: what
// it held after its create, after a replacement with the app read alone, after a Note read was added, and after the same replacement again.
test('a role holds what the platform puts there by itself: nine privileges after its create, four of them after every replacement', async () => {
  const org = createLifecycleOrg();
  const role = 'aaaaaaaa-0000-4000-8000-0000000000aa';
  const held = async () => {
    const rows = (await send(org, 'GET', `/roleprivilegescollection?$select=privilegeid,privilegedepthmask&$filter=roleid eq ${role}`)).body.value;
    const names = new Map((await send(org, 'GET', '/privileges?$select=privilegeid,name')).body.value.map((p) => [p.privilegeid, p.name]));
    return rows.map((r) => `${names.get(r.privilegeid)} ${r.privilegedepthmask}`).sort();
  };
  const grant = (table, Depth) => ({ Privileges: [{ PrivilegeId: org.metadata.tables.get(table).Privileges.find((p) => p.PrivilegeType === 'Read').PrivilegeId, Depth }] });
  const act = (action, body) => send(org, 'POST', `/roles(${role})/Microsoft.Dynamics.CRM.${action}`, body);
  const KEPT = ['prvCreateSharePointData 8', 'prvReadSharePointData 8', 'prvReadSharePointDocument 8', 'prvWriteSharePointData 8'];
  assert.equal((await send(org, 'POST', '/roles', { roleid: role, name: 'Plain', 'businessunitid@odata.bind': '/businessunits(11111111-0000-4000-8000-000000000002)' })).status, 204);
  assert.deepEqual(await held(), [...KEPT, 'prvReadPluginAssembly 8', 'prvReadPluginType 8', 'prvReadSdkMessage 8', 'prvReadSdkMessageProcessingStep 8', 'prvReadSdkMessageProcessingStepImage 8'].sort());
  await act('ReplacePrivilegesRole', grant('appmodule', 'Global'));
  const replaced = [...KEPT, 'prvReadappmodule 8'].sort();
  assert.deepEqual(await held(), replaced);
  await act('AddPrivilegesRole', grant('team', 'Basic'));
  assert.deepEqual(await held(), [...replaced, 'prvReadteam 1'].sort());
  await act('ReplacePrivilegesRole', grant('appmodule', 'Global'));
  assert.deepEqual(await held(), replaced);
});

const answered = (res) => { assert.equal(res.status, 200, JSON.stringify(res.body)); assert.deepEqual(res.unexpected, []); return res.body; };

test('draft visibility: plain collection reads find a new type-0 dashboard and a new Main form, whose create publishes its identity', async () => {
  const org = await empty();
  const name = 'Status board';
  const dashboardId = '33333333-0000-4000-8000-000000000002';
  const mainFormId = '33333333-0000-4000-8000-000000000003';
  for (const [formid, type, objecttypecode] of [[dashboardId, 0, 'none'], [mainFormId, 2, 'account']]) {
    const created = await send(org, 'POST', '/systemforms?$select=formid', { formid, name, type, objecttypecode, formxml: '<form><tabs /></form>' });
    assert.equal(created.status, 204, JSON.stringify(created.body));
  }
  const query = (type) => `?$select=formid,name&$filter=name eq '${name}' and type eq ${type}`;
  const read = async (where) => answered(await send(org, 'GET', where));
  const saved = '/systemforms/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()';
  assert.deepEqual((await read(saved + query(0))).value.map((row) => row.formid), [dashboardId]);
  assert.deepEqual((await read(saved + query(2))).value.map((row) => row.formid), [mainFormId]);
  const byId = `/systemforms(${dashboardId})`;
  const select = '?$select=formid,name,type';
  for (const path of [byId, `${byId}/Microsoft.Dynamics.CRM.RetrieveUnpublished()`]) {
    const row = await read(path + select);
    assert.deepEqual([row.formid, row.name, row.type], [dashboardId, name, 0]);
  }
  assert.deepEqual((await read('/systemforms' + query(2))).value.map((row) => row.formid), [mainFormId]);
  assert.deepEqual((await read('/systemforms' + query(0))).value.map((row) => [row.formid, row.name]), [[dashboardId, name]]);
});

test('form reads distinguish Main and Quick Create and return the saved presentation', async () => {
  const org = await empty();
  const ids = ['33333333-0000-4000-8000-000000000008', '33333333-0000-4000-8000-000000000009'];
  for (const [index, type, presentation] of [[0, 2, 0], [1, 7, 1]]) {
    const formid = ids[index];
    const created = await send(org, 'POST', '/systemforms', { formid, name: `Form ${type}`, type, objecttypecode: 'account', formxml: '<form/>',
      ...(type === 7 ? { formpresentation: presentation } : {}) });
    assert.equal(created.status, 204, JSON.stringify(created.body));
    for (const suffix of ['', '/Microsoft.Dynamics.CRM.RetrieveUnpublished()']) {
      const row = answered(await send(org, 'GET', `/systemforms(${formid})${suffix}?$select=type,formpresentation`));
      assert.deepEqual([row.type, row.formpresentation], [type, presentation]);
    }
  }
});

// The four live-verified rules of a type-0 dashboard's two layers (see the header of helpers/fake-lifecycle-org.js), each beside a Main
// form that the same requests reach and that keeps the rules of a form of a table (pinned on their own below). A carries no caption
// text, so the create publishes it whole on both service versions measured; B's saved edit renames the tab and adds a caption.
test('an app never published is in the saved layer alone, and its unique name is taken: another app may share only its display name', async () => {
  const org = createLifecycleOrg();
  const app = (uniquename) => ({ name: 'Contoso Sales', uniquename, clienttype: 4 });
  assert.equal((await send(org, 'POST', '/appmodules', app('contoso_sales'))).status, 204);
  const found = async (layer) => (await send(org, 'GET', `/appmodules${layer}?$select=appmoduleid&$filter=uniquename eq 'contoso_sales'`)).body.value.length;
  assert.deepEqual([await found(''), await found('/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()')], [0, 1]);
  const second = await send(org, 'POST', '/appmodules', app('contoso_sales'));
  assert.deepEqual([second.status, second.body.error.code, second.body.error.message], [400, '0x80050135', '-2147155681']);
  assert.equal((await send(org, 'POST', '/appmodules', app('contoso_sales_2'))).status, 204);
});

test('a site map is in the plain reads as soon as it is created, and RetrieveUnpublished of one is refused', async () => {
  const org = createLifecycleOrg();
  const id = '66666666-0000-4000-8000-000000000006';
  assert.ok((await send(org, 'POST', '/sitemaps', { sitemapid: id, sitemapname: 'Sales', sitemapnameunique: 'contoso_sales', sitemapxml: '<SiteMap />' })).status < 300);
  const byId = await send(org, 'GET', `/sitemaps(${id})?$select=sitemapid,componentstate`);
  assert.deepEqual([byId.status, byId.body.componentstate], [200, 0]);
  assert.deepEqual((await send(org, 'GET', "/sitemaps?$select=sitemapid&$filter=sitemapnameunique eq 'contoso_sales'")).body.value.map((row) => row.sitemapid), [id]);
  assert.equal((await send(org, 'GET', `/sitemaps(${id})/Microsoft.Dynamics.CRM.RetrieveUnpublished()`)).status, 400);
});

test('a form has no time it was made: a read that names the column is refused as the service refuses it', async () => {
  const org = createLifecycleOrg();
  for (const set of ['systemforms', 'systemforms/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()']) {
    const read = await send(org, 'GET', `/${set}?$select=formid,createdon&$filter=objecttypecode eq 'contact'`);
    assert.deepEqual([read.status, read.body.error.code], [400, '0x80060888'], JSON.stringify(read.body));
  }
  assert.deepEqual(org.unexpected, []);
});

test('a site map keeps the token its create answered when its app is first published, so a release that takes the app back can delete both with it', async () => {
  const org = createLifecycleOrg({ siteMapKeepsToken: true });
  const [APP, MAP] = ['abcdef00-0000-4000-8000-000000000001', 'abcdef00-0000-4000-8000-000000000002'];
  const send = (method, where, body, headers = {}) => org.request({ method, url: `${org.origin}/api/data/v9.0${where}`, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
  await send('POST', '/appmodules', { appmoduleid: APP, name: 'Work', uniquename: 'contoso_work', clienttype: 4 });
  const made = await send('POST', '/sitemaps?$select=sitemapid', { sitemapid: MAP, sitemapname: 'Work', sitemapnameunique: 'contoso_work', sitemapxml: '<SiteMap />' }, { Prefer: 'return=representation' });
  const token = JSON.parse(made.body)['@odata.etag'];
  await send('POST', '/AddAppComponents', { AppId: APP, Components: [{ '@odata.type': 'Microsoft.Dynamics.CRM.sitemap', sitemapid: MAP }] });
  assert.equal((await send('POST', '/PublishXml', { ParameterXml: `<importexportxml><appmodules><appmodule>${APP}</appmodule></appmodules></importexportxml>` })).statusCode, 204);
  assert.equal((await send('DELETE', `/sitemaps(${MAP})`, undefined, { 'If-Match': token })).statusCode, 204);
});

test('dashboard layers: a create publishes; a saved-only edit leaves the plain reads old; an app publish copies the saved non-label content under one token, not the caption text; a dashboard publish copies — a Main form keeps its rules', async () => {
  const org = await empty();
  const app = '33333333-0000-4000-8000-000000000010';
  const dash = '33333333-0000-4000-8000-000000000011';
  const main = '33333333-0000-4000-8000-000000000012';
  const [A, B, UNCAPTIONED_B] = ['<form><tabs><tab name="a" /></tabs></form>', '<form><tabs><tab name="b"><labels><label description="B" languagecode="1033" /></labels></tab></tabs></form>', '<form><tabs><tab name="b"><labels><label description="" languagecode="1033" /></labels></tab></tabs></form>'];
  const ok = async (method, where, body) => { const res = await send(org, method, where, body); assert.ok(res.status < 300, `${method} ${where}: ${JSON.stringify(res.body)}`); };
  await ok('POST', '/appmodules', { appmoduleid: app, name: 'Layers', uniquename: 'contoso_layers', clienttype: 4 });
  for (const [formid, type, objecttypecode] of [[dash, 0, 'none'], [main, 2, 'account']]) await ok('POST', '/systemforms', { formid, name: `Layers ${type}`, type, objecttypecode, formxml: A });
  const read = async (where) => answered(await send(org, 'GET', where));
  // What a plain read by id, a plain collection read and RetrieveUnpublished answer for one form: [formxml, token] each, and the saved state.
  const layers = async (id) => {
    const byId = await read(`/systemforms(${id})?$select=formid,formxml`);
    const [listed] = (await read(`/systemforms?$select=formid,formxml&$filter=formid eq ${id}`)).value;
    const saved = await read(`/systemforms(${id})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid,formxml,componentstate`);
    return { byId: [byId.formxml, byId['@odata.etag']], listed: listed ? listed.formxml : null, listedToken: listed ? listed['@odata.etag'] : null, saved: [saved.formxml, saved['@odata.etag']], state: saved.componentstate };
  };
  // A dashboard's plain collection read answers the same layer as its plain read by id: its content and its token.
  const sameAsById = (l) => assert.deepEqual([l.listed, l.listedToken], l.byId, 'the plain collection read answers the published layer and its token');
  const publish = (inner) => ok('POST', '/PublishXml', { ParameterXml: `<importexportxml>${inner}</importexportxml>` });

  // A1: the create publishes the dashboard, and the Main form's identity and (caption-less) content; its table's publish keeps it.
  const created = await layers(dash);
  assert.deepEqual(created, { byId: [A, created.saved[1]], listed: A, listedToken: created.saved[1], saved: [A, created.saved[1]], state: 0 });
  assert.equal((await layers(main)).listed, A);
  await publish('<entities><entity>account</entity></entities>');
  assert.equal((await layers(main)).listed, A);

  // A2: a saved-only edit — the dashboard's plain reads keep the old content and the unmoved token; the saved read moves.
  for (const id of [dash, main]) await ok('PATCH', `/systemforms(${id})`, { formxml: B });
  const edited = await layers(dash);
  assert.deepEqual(edited.byId, created.byId);
  sameAsById(edited);
  assert.equal(edited.saved[0], B);
  assert.notEqual(edited.saved[1], created.saved[1]);
  assert.equal(edited.state, 1);
  const mainEdited = await layers(main);
  assert.deepEqual([mainEdited.byId[0], mainEdited.listed, mainEdited.saved[0], mainEdited.state], [A, A, B, 1], 'a Main form\'s plain reads, by id and listed, answer its published layer');
  assert.equal(mainEdited.listedToken, mainEdited.byId[1], 'under one published token');
  assert.notEqual(mainEdited.byId[1], mainEdited.saved[1], 'and the published token, not the saved one');

  // A4 (B5 in the header): an app that holds both is published — the dashboard's saved tab name is copied but not its caption text,
  // its two tokens become one; the Main form's tokens become one too, and none of its content goes live.
  await ok('POST', '/AddAppComponents', { AppId: app, Components: [dash, main].map((formid) => ({ '@odata.type': 'Microsoft.Dynamics.CRM.systemform', formid })) });
  await publish(`<appmodules><appmodule>${app}</appmodule></appmodules>`);
  const appPublished = await layers(dash);
  assert.deepEqual([appPublished.byId[0], appPublished.listed, appPublished.saved[0], appPublished.state], [UNCAPTIONED_B, UNCAPTIONED_B, B, 0], 'the tab name is copied; the caption text is not');
  assert.equal(appPublished.byId[1], appPublished.saved[1], 'the two reads answer one token while their content differs');
  assert.ok(![edited.byId[1], edited.saved[1]].includes(appPublished.byId[1]), 'the common token is a new one');
  sameAsById(appPublished);
  assert.ok(org.unpublished().includes('systemforms Layers 0'), 'org.unpublished() lists a dashboard whose caption text an app publish left behind');
  const mainAppPublished = await layers(main);
  assert.deepEqual([mainAppPublished.byId[0], mainAppPublished.listed, mainAppPublished.saved[0], mainAppPublished.state], [A, A, B, 0], 'the Main form\'s content is not published');
  assert.deepEqual([mainAppPublished.byId[1], mainAppPublished.listedToken], [mainAppPublished.saved[1], mainAppPublished.saved[1]], 'its layers answer one token while their content differs');
  assert.ok(![mainEdited.byId[1], mainEdited.saved[1]].includes(mainAppPublished.saved[1]), 'a new one');
  assert.ok(org.unpublished().includes('systemforms Layers 2'), 'org.unpublished() lists a form whose content an app publish left behind');

  // A3: the dashboard's own publish copies its saved layer: both reads new, one token. The Main form still waits for its table.
  await publish(`<dashboards><dashboard>${dash}</dashboard></dashboards>`);
  const own = await layers(dash);
  assert.deepEqual([own.byId[0], own.listed, own.saved[0], own.state], [B, B, B, 0]);
  assert.equal(own.byId[1], own.saved[1]);
  sameAsById(own);
  assert.ok(!org.unpublished().includes('systemforms Layers 0'));
  assert.deepEqual(await layers(main), mainAppPublished);
});

// The dashboard pins below, over one environment: `ok` asserts a success and answers the parsed body; `layers` is a dashboard's
// plain and saved reads by id, [formxml, token] each; `status` the status of a read that may fail.
async function dashboardOrg(options) {
  const org = createLifecycleOrg(options);
  const ok = async (method, where, body) => { const res = await send(org, method, where, body); assert.ok(res.status < 300, `${method} ${where}: ${JSON.stringify(res.body)}`); assert.deepEqual(res.unexpected, []); return res.body; };
  const status = async (where) => (await send(org, 'GET', where)).status;
  const layers = async (id) => {
    const plain = await ok('GET', `/systemforms(${id})?$select=formid,formxml`);
    const saved = await ok('GET', `/systemforms(${id})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid,formxml`);
    return { plain: [plain.formxml, plain['@odata.etag']], saved: [saved.formxml, saved['@odata.etag']] };
  };
  const publish = (inner) => ok('POST', '/PublishXml', { ParameterXml: `<importexportxml>${inner}</importexportxml>` });
  const dashboard = (formid, name, formxml) => ok('POST', '/systemforms', { formid, name, type: 0, objecttypecode: 'none', formxml });
  // An app with a site map (a live app publish without one was refused with 400), holding the dashboards named.
  const app = async (appmoduleid, dashboards) => {
    const sitemapid = appmoduleid.replace(/.$/, 'f');
    await ok('POST', '/appmodules', { appmoduleid, name: 'Boards', uniquename: 'contoso_boards', clienttype: 4 });
    await ok('POST', '/sitemaps', { sitemapid, sitemapname: 'Boards', sitemapnameunique: 'contoso_boards', sitemapxml: '<SiteMap />' });
    await ok('POST', '/AddAppComponents', { AppId: appmoduleid, Components: [{ '@odata.type': 'Microsoft.Dynamics.CRM.sitemap', sitemapid }, ...dashboards.map((formid) => ({ '@odata.type': 'Microsoft.Dynamics.CRM.systemform', formid }))] });
  };
  return { org, ok, status, layers, publish, dashboard, app };
}
const [BOARD_A, BOARD_B, BOARD_APP, NO_BOARD] = ['33333333-0000-4000-8000-0000000000a1', '33333333-0000-4000-8000-0000000000b1', '33333333-0000-4000-8000-0000000000c1', '33333333-0000-4000-8000-0000000000d1'];
// One tab whose caption alone differs from one content to the next: an app publish copies none of these differences (B5 below).
const captioned = (text, tab = 't') => `<form><tabs><tab name="${tab}"><labels><label description="${text}" languagecode="1033" /></labels></tab></tabs></form>`;
const [OLD, NEW, NEWER] = [captioned('old'), captioned('new'), captioned('newer')];

test('dashboard layers: an app publish rotates only the held dashboard\'s version; a dashboard publish copies only the one it names', async () => {
  const d = await dashboardOrg();
  for (const id of [BOARD_A, BOARD_B]) { await d.dashboard(id, `Board ${id}`, OLD); await d.ok('PATCH', `/systemforms(${id})`, { formxml: NEW }); }
  await d.app(BOARD_APP, [BOARD_A]);
  const [heldBefore, otherBefore] = [await d.layers(BOARD_A), await d.layers(BOARD_B)];

  await d.publish(`<appmodules><appmodule>${BOARD_APP}</appmodule></appmodules>`);
  const held = await d.layers(BOARD_A);
  assert.deepEqual([held.plain[0], held.saved[0]], [OLD, NEW], 'the app publish copies no caption text');
  assert.equal(held.plain[1], held.saved[1]);
  assert.ok(![heldBefore.plain[1], heldBefore.saved[1]].includes(held.plain[1]), 'the common token is a new one');
  assert.deepEqual(await d.layers(BOARD_B), otherBefore, 'a dashboard the app does not hold is untouched');

  await d.publish(`<dashboards><dashboard>${NO_BOARD}</dashboard></dashboards>`);
  assert.deepEqual([await d.layers(BOARD_A), await d.layers(BOARD_B)], [held, otherBefore], 'an id that names no row changes nothing');
  await d.publish(`<dashboards><dashboard>${BOARD_A}</dashboard></dashboards>`);
  const own = await d.layers(BOARD_A);
  assert.deepEqual([own.plain[0], own.saved[0], own.plain[1]], [NEW, NEW, own.saved[1]]);
  assert.deepEqual(await d.layers(BOARD_B), otherBefore, 'the dashboard publish names one row');

  // B5 (live-verified on 9.2.26115.1): a pending save that also renames the tab — the app publish copies the new name under a new
  // common token, and still not the caption text.
  await d.ok('PATCH', `/systemforms(${BOARD_A})`, { formxml: captioned('renamed', 'r') });
  await d.publish(`<appmodules><appmodule>${BOARD_APP}</appmodule></appmodules>`);
  const structural = await d.layers(BOARD_A);
  assert.deepEqual([structural.plain[0], structural.saved[0]], [captioned('new', 'r'), captioned('renamed', 'r')]);
  assert.equal(structural.plain[1], structural.saved[1]);
  assert.notEqual(structural.plain[1], own.plain[1]);
});

// B3 (live-verified on 9.2.26115.1): with no save pending, an app publish changes nothing of a dashboard it holds, its token included
// — right after the create (the window, the default model, stays open) and after the dashboard's own publish.
test('dashboard layers: an app publish with no save pending changes nothing of a held dashboard, not even its token', async () => {
  const d = await dashboardOrg();
  await d.dashboard(BOARD_A, 'Board A', OLD);
  await d.app(BOARD_APP, [BOARD_A]);
  const created = await d.layers(BOARD_A);
  assert.deepEqual(created.plain, [captioned(''), created.saved[1]], 'the window after the create: blank captions under the one token');
  await d.publish(`<appmodules><appmodule>${BOARD_APP}</appmodule></appmodules>`);
  assert.deepEqual(await d.layers(BOARD_A), created, 'before the first save');
  await d.publish(`<dashboards><dashboard>${BOARD_A}</dashboard></dashboards>`);
  const own = await d.layers(BOARD_A);
  assert.deepEqual(own.plain, [OLD, own.saved[1]]);
  await d.publish(`<appmodules><appmodule>${BOARD_APP}</appmodule></appmodules>`);
  assert.deepEqual(await d.layers(BOARD_A), own, 'after its own publish');
});

// `publishedon` is a clock value the create sets and only a publish with a saved edit to publish moves, on both layers. Live-verified
// on 9.2.26115.1: unchanged by an app publish with no save pending, and by the window after a create closing by itself.
test('dashboard layers: publishedon is set by the create and moves only when a pending save is published', async () => {
  const d = await dashboardOrg({ dashboardCaptionWindowReads: 1 });
  await d.dashboard(BOARD_A, 'Board A', OLD);
  await d.app(BOARD_APP, [BOARD_A]);
  const at = async () => {
    const plain = await d.ok('GET', `/systemforms(${BOARD_A})?$select=formid,publishedon`);
    const saved = await d.ok('GET', `/systemforms(${BOARD_A})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid,publishedon`);
    assert.equal(plain.publishedon, saved.publishedon, 'both layers answer one publishedon');
    return plain.publishedon;
  };
  const created = await at();
  assert.match(String(created), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  assert.equal(await at(), created, 'the window closing by itself');
  await d.publish(`<appmodules><appmodule>${BOARD_APP}</appmodule></appmodules>`);
  assert.equal(await at(), created, 'an app publish with no save pending');
  await d.ok('PATCH', `/systemforms(${BOARD_A})`, { formxml: captioned('new', 'r') });
  assert.equal(await at(), created, 'a saved-only edit');
  await d.publish(`<appmodules><appmodule>${BOARD_APP}</appmodule></appmodules>`);
  const byApp = await at();
  assert.ok(byApp > created, 'an app publish with a save pending');
  await d.ok('PATCH', `/systemforms(${BOARD_A})`, { formxml: NEWER });
  await d.publish(`<dashboards><dashboard>${BOARD_A}</dashboard></dashboards>`);
  const own = await at();
  assert.ok(own > byApp, 'its own publish of a pending save');
  await d.publish(`<dashboards><dashboard>${BOARD_A}</dashboard></dashboards>`);
  assert.equal(await at(), own, 'its own publish with nothing pending');
});
// The window after a create, closing by itself (`dashboardCaptionWindowReads`, modelled — what ends it live is not known): the first
// n plain reads by id answer the captions blank, the next ones the created captions, under the same token and with nothing published.
test('dashboard layers: a create\'s caption window that closes by itself fills the plain read under the same token', async () => {
  const d = await dashboardOrg({ dashboardCaptionWindowReads: 2 });
  await d.dashboard(BOARD_A, 'Board A', OLD);
  const reads = [await d.layers(BOARD_A), await d.layers(BOARD_A), await d.layers(BOARD_A)];
  assert.deepEqual(reads.map((r) => r.plain[0]), [captioned(''), captioned(''), OLD]);
  assert.equal(new Set(reads.flatMap((r) => [r.plain[1], r.saved[1]])).size, 1, 'one token throughout');
});

// A dashboard with caption text under the default model of the window after a create. Live-verified on 9.2.26115.1: right after the
// create the plain read has its identity and token but every caption blank, for a period; a PATCH's If-Match is checked against the
// published token. Modelled: the window lasts until the dashboard's own publish or its next save (live, it was seen to close by
// itself, at no known time), and that first save reveals the created content under the same token. On 9.2.26102.148 the create
// published the captions too (the `createPublishesDashboardCaptions` variant, next test).
test('dashboard layers, window model: a create leaves the captions blank on the plain read until the first saved-only edit; If-Match is the published token', async () => {
  const d = await dashboardOrg();
  const patch = async (id, formxml, headers) => (await send(d.org, 'PATCH', `/systemforms(${id})`, { formxml }, headers)).status;
  await d.dashboard(BOARD_A, 'Captioned', captioned('Created'));
  const created = await d.layers(BOARD_A);
  assert.deepEqual(created.plain, [captioned(''), created.saved[1]], 'one token; the plain read answers blank captions');
  assert.equal(created.saved[0], captioned('Created'));
  const [listed] = (await d.ok('GET', `/systemforms?$select=formid,formxml&$filter=formid eq ${BOARD_A}`)).value;
  assert.deepEqual([listed.formxml, listed['@odata.etag']], created.plain, 'the plain collection read answers the same');
  assert.ok(d.org.unpublished().includes('systemforms Captioned'));
  const P = created.plain[1];

  assert.equal(await patch(BOARD_A, captioned('Edited'), { 'If-Match': P }), 204, 'the published token is the precondition');
  const edited = await d.layers(BOARD_A);
  assert.deepEqual(edited.plain, [captioned('Created'), P], 'the first saved-only edit closes the window on the created content, its token unmoved');
  assert.equal(edited.saved[0], captioned('Edited'));
  const S = edited.saved[1];
  assert.notEqual(S, P);
  assert.equal(await patch(BOARD_A, captioned('Edited again'), { 'If-Match': P }), 204, 'the published token still holds across saved edits');
  const again = await d.layers(BOARD_A);
  assert.deepEqual(again.plain, [captioned('Created'), P], 'a later saved edit changes no published read');
  for (const [headers, status] of [[{ 'If-Match': again.saved[1] }, 412], [{ 'If-Match': S }, 412], [{ 'If-None-Match': '*' }, 400]]) {
    assert.equal(await patch(BOARD_A, captioned('Refused'), headers), status, JSON.stringify(headers));
  }
  assert.deepEqual(await d.layers(BOARD_A), again, 'a refused PATCH changes nothing');
  for (const path of [`/systemforms(${BOARD_A})?$select=formid`, `/systemforms(${BOARD_A})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid`]) {
    for (const token of [P, S]) assert.equal((await send(d.org, 'GET', path, undefined, { 'If-None-Match': token })).status, 200, `no GET answers 304: ${path} ${token}`);
  }

  await d.publish(`<dashboards><dashboard>${BOARD_A}</dashboard></dashboards>`);
  const own = await d.layers(BOARD_A);
  assert.deepEqual([own.plain[0], own.saved[0], own.plain[1]], [captioned('Edited again'), captioned('Edited again'), own.saved[1]]);
  assert.ok(![P, again.saved[1]].includes(own.plain[1]), 'its own publish moves the token');
  assert.equal(await patch(BOARD_A, captioned('Stale'), { 'If-Match': P }), 412, 'the old published token is stale');
  assert.ok(!d.org.unpublished().includes('systemforms Captioned'));

  // A Main form keeps its rule: its If-Match is its saved token.
  await d.ok('POST', '/systemforms', { formid: BOARD_B, name: 'Main', type: 2, objecttypecode: 'account', formxml: captioned('Main') });
  const mainSaved = (await d.ok('GET', `/systemforms(${BOARD_B})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid`))['@odata.etag'];
  assert.equal(await patch(BOARD_B, captioned('Main edited'), { 'If-Match': mainSaved }), 204);
});

test('dashboard layers with no window (as measured on 9.2.26102.148): a create publishes the captions too', async () => {
  const d = await dashboardOrg({ createPublishesDashboardCaptions: true });
  await d.dashboard(BOARD_A, 'Captioned', captioned('Created'));
  const created = await d.layers(BOARD_A);
  assert.deepEqual(created.plain, created.saved);
  assert.equal(created.plain[0], captioned('Created'));
  assert.ok(!d.org.unpublished().includes('systemforms Captioned'));
});

test('dashboard layers: dashboard collection reads expose their own layer\'s content and token', async () => {
  const d = await dashboardOrg();
  await d.dashboard(BOARD_A, 'Board A', OLD);
  await d.dashboard(BOARD_B, 'Board B', OLD);
  await d.ok('PATCH', `/systemforms(${BOARD_B})`, { formxml: NEW });
  const multiple = '/systemforms/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()';
  const reads = async () => ({
    // verify's plain read (scripts/verify-model-app.js) and the build's name lookup with its content selected: the published layer
    plain: (await d.ok('GET', `/systemforms?$select=formid,formxml&$filter=formid eq ${BOARD_B}&$top=1`)).value,
    named: (await d.ok('GET', "/systemforms?$select=formid,name,formxml&$filter=name eq 'Board B' and type eq 0")).value,
    // the saved layer by id
    saved: (await d.ok('GET', `${multiple}?$select=formid,formxml&$filter=formid eq ${BOARD_B}`)).value,
  });
  const pick = (rows, ...fields) => rows.map((r) => fields.map((f) => r[f]));
  const byId = await d.layers(BOARD_B);
  const edited = await reads();
  assert.deepEqual(pick(edited.plain, 'formid', 'formxml', '@odata.etag'), [[BOARD_B, OLD, byId.plain[1]]]);
  assert.deepEqual(pick(edited.named, 'formid', 'name', 'formxml', '@odata.etag'), [[BOARD_B, 'Board B', OLD, byId.plain[1]]]);
  assert.deepEqual(pick(edited.saved, 'formid', 'formxml', '@odata.etag'), [[BOARD_B, NEW, byId.saved[1]]]);
  assert.notEqual(byId.plain[1], byId.saved[1]);

  // Both layers read by table (engine/managed/form-caption-sharing.js's shape): the dashboard row carries its own layer's content and token.
  const byTable = async (path) => pick((await d.ok('GET', `${path}?$select=formid,formxml&$filter=objecttypecode eq 'none'`)).value.filter((r) => r.formid === BOARD_B), 'formxml', '@odata.etag');
  assert.deepEqual(await byTable('/systemforms'), [[OLD, byId.plain[1]]]);
  assert.deepEqual(await byTable(multiple), [[NEW, byId.saved[1]]]);

  // The inventory's saved reads: two OR'd ids, and the unfiltered scan, each row with its own saved token.
  const tokenA = (await d.layers(BOARD_A)).saved[1];
  const both = (await d.ok('GET', `${multiple}?$select=formid,objecttypecode&$filter=formid eq ${BOARD_A} or formid eq ${BOARD_B}`)).value;
  assert.deepEqual(pick(both, 'formid', 'objecttypecode', '@odata.etag', 'formxml'), [[BOARD_A, 'none', tokenA, undefined], [BOARD_B, 'none', byId.saved[1], undefined]]);
  const scan = (await d.ok('GET', `${multiple}?$select=formid,objecttypecode,name,type,formxml`)).value.filter((r) => [BOARD_A, BOARD_B].includes(r.formid));
  assert.deepEqual(pick(scan, 'formid', 'formxml', '@odata.etag'), [[BOARD_A, OLD, tokenA], [BOARD_B, NEW, byId.saved[1]]]);

  // After an app publish: one token on both layers, the content still split.
  await d.app(BOARD_APP, [BOARD_B]);
  await d.publish(`<appmodules><appmodule>${BOARD_APP}</appmodule></appmodules>`);
  const aligned = await reads();
  assert.deepEqual([aligned.plain[0].formxml, aligned.named[0].formxml, aligned.saved[0].formxml], [OLD, OLD, NEW]);
  assert.ok(aligned.plain[0]['@odata.etag']);
  assert.deepEqual([aligned.named[0]['@odata.etag'], aligned.saved[0]['@odata.etag']], [aligned.plain[0]['@odata.etag'], aligned.plain[0]['@odata.etag']]);
  assert.notEqual(aligned.plain[0]['@odata.etag'], byId.saved[1]);

  // A rename saved and not published: the plain read finds the old name with the published token, the saved read the new name.
  await d.ok('PATCH', `/systemforms(${BOARD_B})`, { name: 'Board B renamed' });
  const renamed = await d.layers(BOARD_B);
  const named = async (path, name) => pick((await d.ok('GET', `${path}?$select=formid,name&$filter=name eq '${name}' and type eq 0`)).value, 'formid', 'name', '@odata.etag');
  assert.deepEqual(await named('/systemforms', 'Board B'), [[BOARD_B, 'Board B', renamed.plain[1]]]);
  assert.deepEqual(await named('/systemforms', 'Board B renamed'), []);
  assert.deepEqual(await named(multiple, 'Board B renamed'), [[BOARD_B, 'Board B renamed', renamed.saved[1]]]);
  assert.deepEqual(await named(multiple, 'Board B'), []);
});

test('dashboard layers: global publish and delete settle both dashboard layers', async () => {
  const d = await dashboardOrg();
  for (const id of [BOARD_A, BOARD_B]) { await d.dashboard(id, `Board ${id}`, OLD); await d.ok('PATCH', `/systemforms(${id})`, { formxml: NEW }); }
  await d.ok('POST', '/PublishAllXml', {});
  for (const id of [BOARD_A, BOARD_B]) {
    const all = await d.layers(id);
    assert.deepEqual([all.plain[0], all.saved[0], all.plain[1]], [NEW, NEW, all.saved[1]], `${id} published by PublishAllXml`);
  }
  const survivor = await d.layers(BOARD_B);

  await d.app(BOARD_APP, [BOARD_A]);
  await d.ok('PATCH', `/systemforms(${BOARD_A})`, { formxml: NEWER });
  await d.ok('DELETE', `/systemforms(${BOARD_A})`);
  assert.deepEqual([await d.status(`/systemforms(${BOARD_A})?$select=formid,formxml`), await d.status(`/systemforms(${BOARD_A})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid`)], [404, 404]);
  assert.deepEqual((await d.ok('GET', `/systemforms?$select=formid,name&$filter=name eq 'Board ${BOARD_A}' and type eq 0`)).value, []);
  assert.deepEqual((await d.ok('GET', `/systemforms/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=formid&$filter=formid eq ${BOARD_A}`)).value, [], 'the saved collection holds it no more');
  assert.deepEqual(await d.layers(BOARD_B), survivor);
});

// A form of a table's two layers (the header of helpers/fake-lifecycle-org.js; live-verified for a Main form, type 2, and modelled
// alike for the other types). Its published layer is what both plain reads, by id and listed, answer; RetrieveUnpublished its saved row.
// The FormXML carries a tab, a section and a cell caption, as the live probe's did: only the tab's and the section's go blank.
const formXml = (tab, section) => `<form><tabs><tab name="t" id="{t}"><labels><label description="${tab}" languagecode="1033" /></labels><columns><column width="100%"><sections><section name="s" id="{s}"><labels><label description="${section}" languagecode="1033" /></labels><rows><row><cell id="{c}"><labels><label description="Name" languagecode="1033" /></labels></cell></row></rows></section></sections></column></columns></tab></tabs></form>`;
const FORM_APP = '33333333-0000-4000-8000-000000000040';
const FORM_ID = '33333333-0000-4000-8000-000000000041';
async function formOrg(options) {
  const org = createLifecycleOrg(options);
  const ok = async (method, where, body) => { const res = await send(org, method, where, body); assert.ok(res.status < 300, `${method} ${where}: ${JSON.stringify(res.body)}`); assert.deepEqual(res.unexpected, []); return res.body; };
  const layers = async (id = FORM_ID) => {
    const [listed] = (await ok('GET', `/systemforms?$select=formid,formxml,publishedon&$filter=formid eq ${id}`)).value;
    const saved = await ok('GET', `/systemforms(${id})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid,formxml,publishedon,componentstate`);
    const byId = await send(org, 'GET', `/systemforms(${id})?$select=formid,formxml,publishedon`);
    assert.deepEqual(byId.unexpected, []);
    // The plain read by id answers what the plain collection read answers (both are the published read), or 404 with no published layer.
    // The older model (formCreateUnpublished) answers the saved row by id, as it did.
    const legacy = !!(options && options.formCreateUnpublished);
    if (legacy) { /* not compared */ } else if (listed) assert.deepEqual([byId.status, byId.body.formxml, byId.body['@odata.etag'], byId.body.publishedon], [200, listed.formxml, listed['@odata.etag'], listed.publishedon], 'the plain read by id answers the published layer');
    else assert.equal(byId.status, 404);
    return { listed: listed ? { formxml: listed.formxml, token: listed['@odata.etag'], publishedon: listed.publishedon } : null, saved: { formxml: saved.formxml, token: saved['@odata.etag'], publishedon: saved.publishedon, state: saved.componentstate } };
  };
  const publish = (inner) => ok('POST', '/PublishXml', { ParameterXml: `<importexportxml>${inner}</importexportxml>` });
  const form = (type = 2, formxml = formXml('General', 'Section A')) => ok('POST', '/systemforms', { formid: FORM_ID, name: 'Layered form', type, objecttypecode: 'account', formxml });
  const app = async () => {
    await ok('POST', '/appmodules', { appmoduleid: FORM_APP, name: 'Form layers', uniquename: 'contoso_formlayers', clienttype: 4 });
    await ok('POST', '/AddAppComponents', { AppId: FORM_APP, Components: [{ '@odata.type': 'Microsoft.Dynamics.CRM.systemform', formid: FORM_ID }] });
  };
  return { org, ok, layers, publish, form, app };
}
const BLANK = formXml('', '');

for (const type of [2, 6, 7, 11]) {
  test(`form layers (type ${type}): a create publishes the identity, the token and publishedon with blank tab and section captions, until its table's publish`, async () => {
    const f = await formOrg();
    await f.form(type);
    const created = await f.layers();
    assert.deepEqual(created.listed, { formxml: BLANK, token: created.saved.token, publishedon: created.saved.publishedon }, 'found at once, one token, its captions blank');
    assert.equal(created.saved.formxml, formXml('General', 'Section A'));
    assert.equal(created.saved.state, 0);
    assert.ok(created.saved.publishedon, 'publishedon is set by the create');
    assert.ok(created.listed.formxml.includes('description="Name"'), 'a cell keeps its caption');
    assert.ok(f.org.unpublished().includes('systemforms Layered form'), 'org.unpublished() lists a form whose captions are not live');
    await f.publish('<entities><entity>contact</entity></entities>');
    assert.equal((await f.layers()).listed.formxml, BLANK, 'another table\'s publish leaves it blank');
    await f.publish('<entities><entity>account</entity></entities>');
    const live = await f.layers();
    assert.deepEqual([live.listed.formxml, live.listed.token], [live.saved.formxml, live.saved.token]);
    assert.equal(live.listed.formxml, formXml('General', 'Section A'));
    assert.ok(!f.org.unpublished().includes('systemforms Layered form'));
  });
}

test('form layers: a saved-only edit, inside the create\'s window or after a publish, leaves the published layer and its token', async () => {
  const f = await formOrg();
  await f.form();
  const created = await f.layers();
  await f.ok('PATCH', `/systemforms(${FORM_ID})`, { formxml: formXml('General', 'Section B') });
  const inWindow = await f.layers();
  assert.deepEqual(inWindow.listed, created.listed, 'the blank layer stays blank (modelled)');
  assert.notEqual(inWindow.saved.token, created.saved.token);
  assert.equal(inWindow.saved.state, 1);
  await f.publish('<entities><entity>account</entity></entities>');
  const live = await f.layers();
  await f.ok('PATCH', `/systemforms(${FORM_ID})`, { formxml: formXml('General', 'Section C') });
  const edited = await f.layers();
  assert.deepEqual(edited.listed, live.listed, 'the plain read answers the OLD content at its unmoved token');
  assert.notEqual(edited.saved.token, edited.listed.token, 'the saved read answers a token of its own');
  assert.deepEqual([edited.saved.formxml, edited.saved.state], [formXml('General', 'Section C'), 1]);
  await f.publish('<entities><entity>account</entity></entities>');
  const republished = await f.layers();
  assert.equal(republished.listed.publishedon, republished.saved.publishedon);
  assert.notEqual(republished.saved.publishedon, edited.saved.publishedon, 'its table\'s publish of the saved edit moves publishedon');
});

test('form layers: an app publish over a pending save moves both tokens to one new value and publishedon, and publishes no content', async () => {
  const f = await formOrg();
  await f.form();
  await f.publish('<entities><entity>account</entity></entities>');
  const live = await f.layers();
  await f.ok('PATCH', `/systemforms(${FORM_ID})`, { formxml: formXml('General', 'Section B') });
  const edited = await f.layers();
  await f.app();
  await f.publish(`<appmodules><appmodule>${FORM_APP}</appmodule></appmodules>`);
  const after = await f.layers();
  assert.equal(after.listed.formxml, live.listed.formxml, 'the plain read still answers the OLD content');
  assert.equal(after.saved.formxml, formXml('General', 'Section B'));
  assert.equal(after.listed.token, after.saved.token, 'one token on both layers…');
  assert.ok(![live.listed.token, edited.saved.token].includes(after.saved.token), '…and a new one');
  assert.equal(after.saved.state, 0, 'componentstate 0 although nothing was published');
  assert.equal(after.listed.publishedon, after.saved.publishedon);
  assert.notEqual(after.saved.publishedon, edited.saved.publishedon, 'publishedon moves');
  assert.ok(f.org.unpublished().includes('systemforms Layered form'), 'org.unpublished() still lists it');
  await f.publish(`<appmodules><appmodule>${FORM_APP}</appmodule></appmodules>`);
  assert.deepEqual(await f.layers(), after, 'a second app publish, the tokens already one, changes nothing');
  await f.publish('<entities><entity>account</entity></entities>');
  const published = await f.layers();
  assert.deepEqual([published.listed.formxml, published.listed.token], [formXml('General', 'Section B'), published.saved.token], 'only its table\'s publish puts the edit live');
});

test('form layers: an app publish with no save pending changes nothing of a held form, not even inside the create\'s window', async () => {
  const f = await formOrg();
  await f.form();
  await f.app();
  const created = await f.layers();
  await f.publish(`<appmodules><appmodule>${FORM_APP}</appmodule></appmodules>`);
  assert.deepEqual(await f.layers(), created, 'its captions stay blank, its token and publishedon unmoved');
  await f.publish('<entities><entity>account</entity></entities>');
  const live = await f.layers();
  await f.publish(`<appmodules><appmodule>${FORM_APP}</appmodule></appmodules>`);
  assert.deepEqual(await f.layers(), live);
});

test('form layers: PublishAllXml publishes a form inside the create\'s window and over a pending save', async () => {
  const f = await formOrg();
  await f.form();
  await f.ok('POST', '/PublishAllXml', {});
  const all = await f.layers();
  assert.deepEqual([all.listed.formxml, all.listed.token], [formXml('General', 'Section A'), all.saved.token]);
  await f.ok('PATCH', `/systemforms(${FORM_ID})`, { formxml: formXml('General', 'Section B') });
  await f.ok('POST', '/PublishAllXml', {});
  const again = await f.layers();
  assert.deepEqual([again.listed.formxml, again.listed.token, again.saved.state], [formXml('General', 'Section B'), again.saved.token, 0]);
  assert.notEqual(again.saved.publishedon, all.saved.publishedon, 'publishing the saved edit moves publishedon');
});

// Not measured: the conservative direction for a test, so no production path can pass by relying on a dashboard envelope
// publishing a form of a table.
test('form layers: a dashboard PublishXml envelope that names a form of a table leaves it alone', async () => {
  const f = await formOrg();
  await f.form();
  await f.publish('<entities><entity>account</entity></entities>');
  await f.ok('PATCH', `/systemforms(${FORM_ID})`, { formxml: formXml('General', 'Section B') });
  const edited = await f.layers();
  await f.publish(`<dashboards><dashboard>${FORM_ID}</dashboard></dashboards>`);
  assert.deepEqual(await f.layers(), edited);
});

// The production publication reader (engine/managed/systemform-published.js) compares RetrieveUnpublished with the plain
// read by id. Fed this organisation it must see a Main form's content as the platform does: unpublished after its create (blank
// captions), live after its table's publish, unpublished again after a saved edit — and still so after an app's publish made the
// two tokens one. A double whose read by id answered the saved row would report `equal` at every step.
test('form layers: the publication reader, fed this organisation, sees a Main form\'s content unpublished until its table\'s publish', async () => {
  const { readSystemFormPublication } = require('../../../../../../plugins/model-apps/engine/managed/systemform-published.js');
  const f = await formOrg();
  // The reader's client answers { status, body } for a path under the Web API root, as the SDK's dataverse client does.
  const client = { get: async (path) => { const res = await f.org.request({ url: `${f.org.API}${path}`, method: 'GET', headers: {} }); return { status: res.statusCode, body: res.body }; } };
  const state = async () => (await readSystemFormPublication(client, FORM_ID)).state;
  await f.form();
  assert.equal(await state(), 'differs', 'the create published its captions blank');
  await f.publish('<entities><entity>account</entity></entities>');
  assert.equal(await state(), 'equal');
  await f.ok('PATCH', `/systemforms(${FORM_ID})`, { formxml: formXml('General', 'Section B') });
  assert.equal(await state(), 'differs', 'a saved edit is not live');
  await f.app();
  await f.publish(`<appmodules><appmodule>${FORM_APP}</appmodule></appmodules>`);
  const layers = await f.layers();
  assert.equal(layers.listed.token, layers.saved.token, 'the app publish made the tokens one…');
  assert.equal(await state(), 'differs', '…and the reader still sees the content unpublished');
  await f.publish('<entities><entity>account</entity></entities>');
  assert.equal(await state(), 'equal');
});

// A form of a table's PATCH precondition is its PLAIN read's token (live-verified): the published one, which a saved edit does not
// move. With it the write is accepted and lands in the saved layer; with the saved token once the layers have split, or a stale one,
// it is refused 412 and neither layer changes. Before the first saved edit the two tokens are one.
test('form layers: a PATCH\'s If-Match is the plain read\'s token; the saved token once the layers split, or a stale one, is refused', async () => {
  const f = await formOrg();
  const patch = async (formxml, headers) => send(f.org, 'PATCH', `/systemforms(${FORM_ID})?$select=formid`, { formxml }, headers);
  await f.form();
  const created = await f.layers();
  assert.equal(created.listed.token, created.saved.token, 'before the first saved edit the two tokens are one');
  assert.equal((await patch(formXml('General', 'Section B'), { 'If-Match': created.saved.token })).status, 204, 'either spelling of the one token is accepted');
  const split = await f.layers();
  const P = split.listed.token;
  const U = split.saved.token;
  assert.equal(P, created.listed.token, 'a saved edit does not move the plain read\'s token');
  assert.notEqual(U, P, 'the layers have split');
  for (const tag of [U, 'W/"1"']) {
    const refused = await patch(formXml('General', 'Refused'), { 'If-Match': tag });
    assert.deepEqual([refused.status, refused.body.error.code, refused.body.error.message], [412, '0x80060882', "The version of the existing record doesn't match the RowVersion property provided."], tag);
    assert.deepEqual(await f.layers(), split, `a refused PATCH changes neither layer: ${tag}`);
  }
  const accepted = await patch(formXml('General', 'Section C'), { 'If-Match': P, Prefer: 'return=representation' });
  assert.deepEqual([accepted.status, accepted.body['@odata.etag']], [200, P], 'the representation answers the plain read\'s token');
  const moved = await f.layers();
  assert.equal(moved.saved.formxml, formXml('General', 'Section C'), 'the write lands in the saved layer');
  assert.notEqual(moved.saved.token, U, 'the saved token moves');
  assert.deepEqual(moved.listed, split.listed, 'the plain read and its token do not move');
  assert.equal((await patch(formXml('General', 'Section D'))).status, 204, 'no If-Match writes as before');
  assert.equal((await f.layers()).saved.formxml, formXml('General', 'Section D'));
});

// The plain read's token of a form of a table moves only when a publish takes a pending saved edit live (live-verified for a Main
// form): its table's publish, or the publish of an app that holds it. Both reads then answer one NEW token and every earlier plain
// token is refused. The first publish after the create (the creation alone pending), a publish with nothing pending and a saved edit
// leave it where it was. PublishAllXml is modelled as its table's publish.
test('form layers: the plain read\'s token moves only when a publish takes a pending saved edit live', async () => {
  const f = await formOrg();
  const patch = async (formxml, headers) => send(f.org, 'PATCH', `/systemforms(${FORM_ID})?$select=formid`, { formxml }, headers);
  await f.form();
  const P0 = (await f.layers()).listed.token;
  await f.publish('<entities><entity>account</entity></entities>');
  const live = await f.layers();
  assert.deepEqual([live.listed.formxml, live.listed.token, live.saved.token], [formXml('General', 'Section A'), P0, P0], 'the first publish after the create puts the captions live and moves no token');
  await f.publish('<entities><entity>account</entity></entities>');
  await f.ok('POST', '/PublishAllXml', {});
  await f.app();
  await f.publish(`<appmodules><appmodule>${FORM_APP}</appmodule></appmodules>`);
  assert.deepEqual(await f.layers(), live, 'a publish with nothing pending, of its table, of everything or of an app holding it, moves nothing');
  await f.ok('PATCH', `/systemforms(${FORM_ID})`, { formxml: formXml('General', 'Section B') });
  const U1 = (await f.layers()).saved.token;
  await f.publish('<entities><entity>account</entity></entities>');
  const P1 = (await f.layers()).listed.token;
  assert.equal((await f.layers()).saved.token, P1, 'the publish of the edit makes the two tokens one…');
  assert.ok(![P0, U1].includes(P1), '…a new one');
  assert.equal((await patch(formXml('General', 'Stale'), { 'If-Match': P0 })).status, 412, 'the plain token read before that publish is refused');
  assert.equal((await patch(formXml('General', 'Section C'), { 'If-Match': P1 })).status, 204);
  await f.publish(`<appmodules><appmodule>${FORM_APP}</appmodule></appmodules>`);
  const P2 = (await f.layers()).listed.token;
  assert.ok(![P0, P1].includes(P2), 'an app publish over a pending edit moves it too');
  assert.equal((await patch(formXml('General', 'Stale'), { 'If-Match': P1 })).status, 412, 'and the earlier plain token is refused');
});

// A DELETE that carries `If-Match` is conditional, as a PATCH is: a token the row no longer holds is refused 412 and nothing is
// deleted; a current token or `*` deletes. A form of a table holds two tokens once its layers split; which one a DELETE is checked
// against was not measured, so either is taken as current — only a token neither layer holds is stale.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/perform-conditional-operations-using-web-api#apply-optimistic-concurrency
test('a DELETE\'s If-Match: a stale token is refused 412 and deletes nothing; a current token (of either layer of a form) or * deletes', async () => {
  const STALE = [412, '0x80060882', "The version of the existing record doesn't match the RowVersion property provided."];
  const f = await formOrg();
  await f.form();
  await f.ok('PATCH', `/systemforms(${FORM_ID})`, { formxml: formXml('General', 'Section B') });
  const split = await f.layers();
  assert.notEqual(split.listed.token, split.saved.token, 'the layers have split');
  const refused = await send(f.org, 'DELETE', `/systemforms(${FORM_ID})`, undefined, { 'If-Match': 'W/"1"' });
  assert.deepEqual([refused.status, refused.body.error.code, refused.body.error.message, refused.unexpected], [...STALE, []]);
  assert.deepEqual(await f.layers(), split, 'a refused DELETE leaves the form as it was');
  for (const token of [split.listed.token, split.saved.token]) {
    const other = await formOrg();
    await other.form();
    await other.ok('PATCH', `/systemforms(${FORM_ID})`, { formxml: formXml('General', 'Section B') });
    assert.equal((await send(other.org, 'DELETE', `/systemforms(${FORM_ID})`, undefined, { 'If-Match': token })).status, 204, token);
    assert.equal((await send(other.org, 'GET', `/systemforms(${FORM_ID})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid`)).status, 404);
  }

  const org = await empty();
  const role = `/roles(${BASIC_USER})`;
  const before = answered(await send(org, 'GET', `${role}?$select=roleid,name`))['@odata.etag'];
  assert.equal((await send(org, 'PATCH', role, { name: 'Basic User (renamed)' })).status, 204);
  const after = answered(await send(org, 'GET', `${role}?$select=roleid,name`))['@odata.etag'];
  const stale = await send(org, 'DELETE', role, undefined, { 'If-Match': before });
  assert.deepEqual([stale.status, stale.body.error.code, stale.body.error.message], STALE, 'the token read before the edit is stale');
  assert.equal(answered(await send(org, 'GET', `${role}?$select=roleid,name`)).name, 'Basic User (renamed)', 'and nothing was deleted');
  assert.equal((await send(org, 'DELETE', role, undefined, { 'If-Match': after })).status, 204);
  assert.equal((await send(org, 'GET', `${role}?$select=roleid`)).status, 404);
  const star = await empty();
  assert.equal((await send(star, 'DELETE', role, undefined, { 'If-Match': '*' })).status, 204, '* matches any row');
  assert.equal((await send(star, 'DELETE', role, undefined, { 'If-Match': '*' })).status, 404, 'and none once it is gone');
});

// A command bar is deleted in one change set, each part carrying the token of its row (`If-Match: W/"<n>"`). One stale part refuses the
// whole change set: the answer names only that part, 412, and every row is still there.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/execute-batch-operations-using-web-api#change-sets
test('a change set of guarded DELETEs: one stale part answers 412 alone and rolls every delete back; current tokens delete them all', async () => {
  const org = await empty();
  const ids = ['33333333-0000-4000-8000-000000000051', '33333333-0000-4000-8000-000000000052'];
  const tokens = {};
  for (const [i, appactionid] of ids.entries()) {
    const created = await send(org, 'POST', '/appactions', { appactionid, name: `Command ${i}`, uniquename: `contoso_command${i}`, context: 0, contextvalue: 'account', location: 0, type: 0 });
    assert.equal(created.status, 204, JSON.stringify(created.body));
    tokens[appactionid] = answered(await send(org, 'GET', `/appactions(${appactionid})?$select=appactionid`))['@odata.etag'];
  }
  const changeSet = (tokenOf) => [
    '--batch_del', 'Content-Type: multipart/mixed;boundary=changeset_del', '',
    ...ids.flatMap((id, i) => ['--changeset_del', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', `Content-ID: ${i + 1}`, '',
      `DELETE ${org.API}/appactions(${id}) HTTP/1.1`, `If-Match: ${tokenOf(id)}`, '', '']),
    '--changeset_del--', '--batch_del--', '',
  ].join('\r\n');
  const post = async (text) => {
    const res = await org.request({ url: `${org.API}/$batch`, method: 'POST', headers: { 'Content-Type': 'multipart/mixed;boundary=batch_del' }, body: text });
    assert.deepEqual(org.unexpected, []);
    return [...String(res.body).matchAll(/Content-ID: (\d+)\r\n\r\nHTTP\/1\.1 (\d{3})/g)].map((m) => [m[1], Number(m[2])]);
  };
  assert.deepEqual(await post(changeSet((id) => (id === ids[1] ? 'W/"1"' : tokens[id]))), [['2', 412]], 'the stale part alone, refused');
  for (const id of ids) assert.equal((await send(org, 'GET', `/appactions(${id})?$select=appactionid`)).status, 200, `${id} rolled back`);
  assert.deepEqual(await post(changeSet((id) => tokens[id])), [['1', 204], ['2', 204]], 'one status per part, Content-ID echoed');
  for (const id of ids) assert.equal((await send(org, 'GET', `/appactions(${id})?$select=appactionid`)).status, 404, `${id} deleted`);
});

// A page's delete is guarded the same way: the token of its draft, or of its published copy (a draft edit after a publish splits
// them), deletes it; a token it no longer holds is refused 412 and the page is still there. A fresh token answering 204 is the live
// answer; the stale refusal is the platform's documented rule, not measured on this table.
test('a page DELETE\'s If-Match: a stale token is refused 412 and deletes nothing; the draft\'s or the published copy\'s token deletes', async () => {
  const PAGE = '33333333-0000-4000-8000-000000000061';
  const draft = { 'MSCRM.IncludeUnpublished': 'true' };
  const tokenOf = async (org, headers) => answered(await send(org, 'GET', `/uxagentprojects(${PAGE})?$select=uxagentprojectid,name`, undefined, headers))['@odata.etag'];
  const made = async () => {
    const org = await empty();
    assert.equal((await send(org, 'POST', '/uxagentprojects', { uxagentprojectid: PAGE, name: 'Overview' })).status, 204);
    const first = await tokenOf(org, draft);
    assert.equal((await send(org, 'POST', '/PublishXml', { ParameterXml: `<importexportxml><uxagentprojects><uxagentproject>${PAGE}</uxagentproject></uxagentprojects></importexportxml>` })).status, 204);
    const published = await tokenOf(org);
    assert.equal((await send(org, 'PATCH', `/uxagentprojects(${PAGE})`, { name: 'Overview (edited)' }, { 'If-Match': '*' })).status, 204);
    const edited = await tokenOf(org, draft);
    assert.notEqual(edited, published, 'the draft edit split the tokens');
    return { org, first, published, edited };
  };
  const { org, first } = await made();
  const stale = await send(org, 'DELETE', `/uxagentprojects(${PAGE})`, undefined, { 'If-Match': first });
  assert.equal(stale.status, 412, JSON.stringify(stale.body));
  assert.equal(answered(await send(org, 'GET', `/uxagentprojects(${PAGE})?$select=uxagentprojectid,name`, undefined, draft)).name, 'Overview (edited)', 'nothing was deleted');
  for (const which of ['published', 'edited']) {
    const page = await made();
    assert.equal((await send(page.org, 'DELETE', `/uxagentprojects(${PAGE})`, undefined, { 'If-Match': page[which] })).status, 204, which);
    assert.equal((await send(page.org, 'GET', `/uxagentprojects(${PAGE})?$select=uxagentprojectid`, undefined, draft)).status, 404);
  }
});

// HTTP header names are case-insensitive (RFC 9110 §5.1), and Node hands a server every name lower-cased: the page tables read
// `if-match` and `mscrm.includeunpublished` as they read `If-Match` and `MSCRM.IncludeUnpublished`.
// See: https://www.rfc-editor.org/rfc/rfc9110#section-5.1
test('the page tables read request headers whatever their case: a lower-case if-match is checked, a lower-case include-unpublished shows the draft', async () => {
  const PAGE = '33333333-0000-4000-8000-000000000062';
  const org = await empty();
  assert.equal((await send(org, 'POST', '/uxagentprojects', { uxagentprojectid: PAGE, name: 'Overview' })).status, 204);
  const first = answered(await send(org, 'GET', `/uxagentprojects(${PAGE})?$select=uxagentprojectid,name`, undefined, { 'mscrm.includeunpublished': 'true' }))['@odata.etag'];
  assert.equal((await send(org, 'PATCH', `/uxagentprojects(${PAGE})`, { name: 'Overview (edited)' }, { 'if-match': '*' })).status, 204, 'a lower-case if-match: * updates');
  const stale = await send(org, 'DELETE', `/uxagentprojects(${PAGE})`, undefined, { 'if-match': first });
  assert.equal(stale.status, 412, JSON.stringify(stale.body));
  const current = answered(await send(org, 'GET', `/uxagentprojects(${PAGE})?$select=uxagentprojectid,name`, undefined, { 'MSCRM.IncludeUnpublished': 'true' }));
  assert.equal(current.name, 'Overview (edited)', 'nothing was deleted');
  assert.equal((await send(org, 'DELETE', `/uxagentprojects(${PAGE})`, undefined, { 'if-match': current['@odata.etag'] })).status, 204);
});

// A function without parameters is called as `/WhoAmI()` and answered alike as `/WhoAmI` (the plugin's own reads send the bare name,
// the SDK the call): each test organisation answers both spellings with the same answer.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/use-web-api-functions
test('function routes: each test organisation answers a parameterless function with and without its parentheses alike', async () => {
  const org = await empty();
  for (const name of ['WhoAmI', 'RetrieveProvisionedLanguages', 'RetrieveAvailableLanguages']) {
    assert.deepEqual(answered(await send(org, 'GET', `/${name}`)), answered(await send(org, 'GET', `/${name}()`)), name);
  }

  const { answeredHere } = require('../helpers/route-oracle-org.js');
  for (const spelling of ['/RetrieveProvisionedLanguages', '/RetrieveProvisionedLanguages()']) {
    const here = answeredHere({ method: 'GET', path: spelling }, { provisionedLanguages: [1033, 3082] });
    assert.deepEqual(here && JSON.parse(here.body).RetrieveProvisionedLanguages, [1033, 3082], `the route oracle's ${spelling}`);
  }
  const { answers } = require('../helpers/dashboard-lost-create.js');
  for (const spelling of ['RetrieveProvisionedLanguages', 'RetrieveProvisionedLanguages()']) {
    const answer = await answers(null)({ method: 'GET', url: `https://contoso.crm.dynamics.com/api/data/v9.0/${spelling}` }, '', 'engine');
    assert.ok(answer, `the lost-create run's ${spelling}`);
  }

  const { createDataFixOrg, ORIGIN } = require('../helpers/data-fix-org.js');
  const fix = createDataFixOrg();
  const who = await Promise.all(['WhoAmI', 'WhoAmI()'].map((name) => fix.request({ url: `${ORIGIN}/api/data/v9.2/${name}`, method: 'GET' })));
  assert.deepEqual(who.map((res) => res.statusCode), [200, 200], 'the data-fix organisation');
  assert.equal(who[0].body, who[1].body);

  const { createConfigOrg } = require('../helpers/fake-config-org.js');
  const config = createConfigOrg({ languages: [1033, 1036] });
  for (const name of ['WhoAmI', 'RetrieveProvisionedLanguages']) {
    const res = await Promise.all([name, `${name}()`].map((spelling) => config.request({ url: `https://contoso.crm.dynamics.com/api/data/v9.2/${spelling}`, method: 'GET', headers: {} })));
    assert.deepEqual(res.map((r) => r.statusCode), [200, 200], `the configuration organisation's ${name}`);
  }

  const { FakeGenPageServer, API } = require('../helpers/fake-genpage-server.js');
  const pages = new FakeGenPageServer();
  pages.languages = { base: 1033, provisioned: [1033, 1025], available: [1033, 1025] };
  for (const name of ['RetrieveProvisionedLanguages', 'RetrieveAvailableLanguages']) {
    const res = await Promise.all([name, `${name}()`].map((spelling) => pages.http().get(`${API}/${spelling}`)));
    assert.deepEqual(res.map((r) => r.status), [200, 200], `the page tables' ${name}`);
    assert.deepEqual(res[0].body, res[1].body);
  }

  // The list-languages preload replaces the client's factory for the process it loads in; it is put back once read.
  const client = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
  const factory = client.createAzHttpClient;
  const previous = process.env.FAKE_ORG_LANGUAGES;
  process.env.FAKE_ORG_LANGUAGES = JSON.stringify({ base: 1033, provisioned: [1033, 1025], available: [1033, 1025] });
  try {
    require('../helpers/fake-org-languages-preload.js');
    const fake = client.createAzHttpClient();
    for (const name of ['RetrieveProvisionedLanguages', 'RetrieveAvailableLanguages']) {
      const res = await Promise.all([name, `${name}()`].map((spelling) => fake.get(`https://contoso.crm.dynamics.com/api/data/v9.2/${spelling}`)));
      assert.deepEqual(res[0], res[1], `the list-languages preload's ${name}`);
    }
  } finally {
    client.createAzHttpClient = factory;
    if (previous === undefined) delete process.env.FAKE_ORG_LANGUAGES; else process.env.FAKE_ORG_LANGUAGES = previous;
  }
});

// A change set is all or nothing: a page DELETE before a part that fails is rolled back with the rest — the published copy a plain
// read is served included — and the failing part's answer carries the service's error, as a part's answer does.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/execute-batch-operations-using-web-api#change-sets
test('a page change set that fails rolls back a page DELETE, its published copy too, and the failed part carries its error', async () => {
  const { FakeGenPageServer, API } = require('../helpers/fake-genpage-server.js');
  const PAGE = '33333333-0000-4000-8000-000000000063';
  const server = new FakeGenPageServer();
  server.seedPage(PAGE, { name: 'Overview' });
  assert.equal((await server.http().post(`${API}/PublishXml`, { ParameterXml: `<uxagentproject>${PAGE}</uxagentproject>` })).status, 204);
  const missing = '33333333-0000-4000-8000-0000000000ff';
  const body = [
    '--batch_del', 'Content-Type: multipart/mixed;boundary=changeset_del', '',
    '--changeset_del', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', 'Content-ID: 1', '',
    `DELETE ${API}/uxagentprojects(${PAGE}) HTTP/1.1`, 'If-Match: *', '', '',
    '--changeset_del', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', 'Content-ID: 2', '',
    `PATCH ${API}/uxagentprojectfiles(${missing}) HTTP/1.1`, 'Content-Type: application/json', 'If-Match: *', '', '{"filename":"x"}', '',
    '--changeset_del--', '--batch_del--', '',
  ].join('\r\n');
  const res = await server.http().postRaw(`${API}/$batch`, body);
  assert.match(String(res.body), /Content-ID: 2\r\n\r\nHTTP\/1\.1 404 [^\r]*\r\n[\s\S]*Does Not Exist/, 'the failed part, with its error');
  assert.equal((await server.http().get(`${API}/uxagentprojects(${PAGE})?$select=uxagentprojectid,name`)).status, 200, 'the published copy is still served');
  assert.equal((await server.http().get(`${API}/uxagentprojects(${PAGE})?$select=uxagentprojectid,name`, { headers: { 'MSCRM.IncludeUnpublished': 'true' } })).status, 200, 'and the draft');
});

// The other test organisations that serve a DELETE apply the same rule: a token the row no longer holds is refused 412 and nothing is
// deleted; the current token, `*`, or no header deletes.
test('a DELETE\'s If-Match on the managed wire, the workflow wire and the apps organisation: a stale token is refused 412 and deletes nothing', async () => {
  const STALE = 412;
  const { createManagedWire, ORIGIN: MANAGED } = require('../helpers/managed-wire.js');
  const FORM = '33333333-0000-4000-8000-000000000071';
  const managed = async () => {
    const wire = createManagedWire();
    const call = (method, where, headers = {}, body) => wire.request({ url: `${MANAGED}/api/data/v9.2/${where}`, method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    assert.equal((await call('POST', 'systemforms', {}, { formid: FORM, name: 'Main', type: 2, objecttypecode: 'account', formxml: '<form/>' })).statusCode, 204);
    const first = (await call('GET', `systemforms(${FORM})/Microsoft.Dynamics.CRM.RetrieveUnpublished()`)).headers.etag;
    assert.equal((await call('PATCH', `systemforms(${FORM})`, { 'If-Match': first }, { formxml: '<form><tabs/></form>' })).statusCode, 204);
    // The publish of the pending edit moves both layers to one new token, so the create's is held by neither.
    assert.equal((await call('POST', 'PublishXml', {}, { ParameterXml: '<importexportxml><entities><entity>account</entity></entities></importexportxml>' })).statusCode, 204);
    const saved = (await call('GET', `systemforms(${FORM})/Microsoft.Dynamics.CRM.RetrieveUnpublished()`)).headers.etag;
    assert.notEqual(saved, first);
    return { wire, call, first, saved };
  };
  const m = await managed();
  assert.equal((await m.call('DELETE', `systemforms(${FORM})`, { 'if-match': m.first })).statusCode, STALE, 'the managed wire refuses a stale token');
  assert.ok(m.wire.saved.has(FORM), 'and keeps the form');
  assert.equal((await m.call('DELETE', `systemforms(${FORM})`, { 'If-Match': m.saved })).statusCode, 204);
  assert.ok(!m.wire.saved.has(FORM));

  const { createWorkflowWire, ORIGIN: FLOWS } = require('../helpers/workflow-wire.js');
  const FLOW = '33333333-0000-4000-8000-000000000072';
  const flows = createWorkflowWire();
  const flow = (method, where, headers = {}, body) => flows.request({ url: `${FLOWS}/api/data/v9.2/${where}`, method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  assert.equal((await flow('POST', 'workflows', {}, { workflowid: FLOW, name: 'Flow', category: 4 })).statusCode, 201);
  assert.equal((await flow('PATCH', `workflows(${FLOW})`, { 'If-Match': 'W/"1"' }, { name: 'Flow (renamed)' })).statusCode, 204);
  assert.equal((await flow('DELETE', `workflows(${FLOW})`, { 'if-match': 'W/"1"' })).statusCode, STALE, 'the workflow wire refuses a stale token');
  assert.equal((await flow('GET', `workflows(${FLOW})`)).statusCode, 200, 'and keeps the row');
  assert.equal((await flow('DELETE', `workflows(${FLOW})`, { 'If-Match': 'W/"2"' })).statusCode, 204);

  const { createFakeAppsOrg } = require('../helpers/fake-apps-org.js');
  const APP = '33333333-0000-4000-8000-000000000073';
  const SITEMAP = '33333333-0000-4000-8000-000000000074';
  const appsOrg = () => {
    const apps = createFakeAppsOrg();
    const call = (method, where, headers = {}, body) => apps.request({ url: `${apps.origin}/api/data/v9.0${where}`, method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { apps, call };
  };
  const a = appsOrg();
  assert.equal((await a.call('POST', '/appmodules', {}, { appmoduleid: APP, name: 'Sales', uniquename: 'contoso_sales' })).statusCode, 204);
  assert.equal((await a.call('POST', '/sitemaps', {}, { sitemapid: SITEMAP, sitemapnameunique: 'contoso_sales', sitemapname: 'Sales', sitemapxml: '<SiteMap/>' })).statusCode, 201);
  assert.equal((await a.call('DELETE', `/appmodules(${APP})`, { 'if-match': 'W/"1"' })).statusCode, STALE, 'the apps organisation refuses a stale token');
  assert.equal(a.apps.state.apps.length, 1, 'and keeps the app');
  const changeSet = (sitemapToken) => [
    '--batch_del', 'Content-Type: multipart/mixed;boundary=changeset_del', '',
    '--changeset_del', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', 'Content-ID: 1', '',
    `DELETE ${a.apps.origin}/api/data/v9.0/appmodules(${APP}) HTTP/1.1`, 'If-Match: *', '', '',
    '--changeset_del', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', 'Content-ID: 2', '',
    `DELETE ${a.apps.origin}/api/data/v9.0/sitemaps(${SITEMAP}) HTTP/1.1`, `If-Match: ${sitemapToken}`, '', '',
    '--changeset_del--', '--batch_del--', '',
  ].join('\r\n');
  const batch = (text) => a.apps.request({ url: `${a.apps.origin}/api/data/v9.0/$batch`, method: 'POST', headers: { 'Content-Type': 'multipart/mixed;boundary=batch_del' }, body: text });
  const refused = await batch(changeSet('W/"1"'));
  assert.match(String(refused.body), /Content-ID: 2\r\n\r\nHTTP\/1\.1 412/, 'a change set with a stale part answers that part 412');
  assert.deepEqual([a.apps.state.apps.length, a.apps.state.sitemaps.length], [1, 1], 'and deletes nothing');
  const sitemapToken = (await a.call('GET', `/sitemaps(${SITEMAP})`)).headers.etag;
  await batch(changeSet(sitemapToken));
  assert.deepEqual([a.apps.state.apps.length, a.apps.state.sitemaps.length], [0, 0], 'current tokens delete both');
  assert.deepEqual(a.apps.unexpected, []);
});

test('form layers, older model (formCreateUnpublished): a create publishes nothing and an app publish leaves a held form alone', async () => {
  const f = await formOrg({ formCreateUnpublished: true });
  await f.form();
  const created = await f.layers();
  assert.equal(created.listed, null, 'the plain collection read does not find it');
  await f.publish('<entities><entity>account</entity></entities>');
  await f.ok('PATCH', `/systemforms(${FORM_ID})`, { formxml: formXml('General', 'Section B') });
  const edited = await f.layers();
  await f.app();
  await f.publish(`<appmodules><appmodule>${FORM_APP}</appmodule></appmodules>`);
  assert.deepEqual(await f.layers(), edited, 'its tokens stay apart');
});

// The record reads. `workflows` holds no row in either environment, `solutions` and `roles` hold several.
const RECORD_CASES = [
  { what: 'an unknown column in $filter', populated: "/solutions?$filter=unmodelledfield eq 'FabrikamCore'", empty: "/workflows?$filter=unmodelledfield eq 'x'", names: /no column unmodelledfield/, control: "/solutions?$filter=uniquename eq 'FabrikamCore'&$select=solutionid" },
  { what: 'an unknown filter function', populated: '/solutions?$filter=mystery(uniquename)', empty: '/workflows?$filter=mystery(name)', names: /function mystery is not modelled/, control: "/solutions?$filter=contains(uniquename,'fabrikam')&$select=solutionid" },
  { what: 'an unknown column in $select', populated: '/roles?$select=roleid,unmodelledfield', empty: '/workflows?$select=workflowid,unmodelledfield', names: /no column unmodelledfield \(\$select/, control: '/roles?$select=roleid,name,description' },
  { what: 'an unknown column in $orderby', populated: '/publishers?$orderby=unmodelledfield desc', empty: '/workflows?$orderby=unmodelledfield', names: /no column unmodelledfield \(\$orderby/, control: '/publishers?$select=publisherid&$orderby=uniquename desc' },
  { what: 'an unknown query option', populated: '/roles?$apply=groupby((name))', empty: '/workflows?$skip=1', names: /query option \$(apply|skip) is not modelled/, control: '/roles?$select=roleid&$top=1' },
  { what: 'an unknown navigation in a lambda', populated: `/roles?$filter=unknown_association/any(x:x/roleid eq ${FOREIGN.app})`, empty: `/workflows?$filter=unknown_association/any(x:x/workflowid eq ${FOREIGN.app})`, names: /has no navigation unknown_association/, control: `/appmodules?$select=appmoduleid&$filter=appmoduleroles_association/any(x:x/roleid eq ${BASIC_USER})` },
  { what: 'an unknown column of the rows a lambda reads', populated: `/appmodules?$filter=appmoduleroles_association/any(x:x/nothere eq ${BASIC_USER})`, empty: `/appmodules?$filter=appmoduleroles_association/any(x:x/nothere eq ${BASIC_USER})`, names: /role has no column nothere/, control: `/appmodules?$select=appmoduleid&$filter=appmoduleroles_association/any(x:x/name eq 'Basic User')` },
  { what: 'a navigation path to a column that is not the key', populated: "/roles?$filter=parentrootroleid/name eq 'Basic User'", empty: "/workflows?$filter=parentworkflowid/workflowid eq null", names: /navigation path/, control: `/roles?$select=roleid&$filter=parentrootroleid/roleid eq ${BASIC_USER}` },
  { what: 'an unknown $expand', populated: '/solutions?$expand=unknownnav($select=x)', empty: '/workflows?$expand=publisherid($select=publisherid)', names: /\$expand=(unknownnav|publisherid) on/, control: '/solutions?$select=solutionid&$expand=publisherid($select=publisherid,uniquename)' },
  { what: 'an unknown column of an expanded row', populated: '/solutions?$expand=publisherid($select=nothere)', empty: '/solutions?$expand=publisherid($select=nothere)', names: /publisher has no column nothere/, control: '/solutions?$select=solutionid&$expand=publisherid($select=customizationprefix)' },
];

for (const c of RECORD_CASES) {
  test(`fake contract: ${c.what} is refused, over a collection with rows and one without`, async () => {
    refused(await send(await populated(), 'GET', c.populated), c.names);
    refused(await send(await empty(), 'GET', c.empty), c.names);
    answered(await send(await populated(), 'GET', c.control));
  });
}

test('fake contract: an unknown single-row navigation, a function and a path suffix are refused; the declared one is answered', async () => {
  const org = await populated();
  refused(await send(org, 'GET', `/roles(${BASIC_USER})/unknown_association`), /has no navigation unknown_association/);
  refused(await send(org, 'GET', `/roles(${BASIC_USER})/Microsoft.Dynamics.CRM.Mystery()`), /has no navigation|GET \/roles/);
  refused(await send(org, 'GET', `/roles(${BASIC_USER})/appmoduleroles_association/extra`), /GET \/roles/);
  refused(await send(org, 'GET', `/roles(${BASIC_USER})/appmoduleroles_association?$select=nothere`), /appmodule has no column nothere/);
  refused(await send(org, 'GET', '/notamodelledset'), /no table has the entity set notamodelledset/);
  assert.deepEqual(answered(await send(org, 'GET', `/roles(${BASIC_USER})/appmoduleroles_association?$select=appmoduleid`)).value, []);
});

test('fake contract: the page tables refuse an unknown column before the page fake sees the read', async () => {
  for (const org of [await populated(), await empty()]) {
    refused(await send(org, 'GET', '/uxagentprojects?$select=uxagentprojectid,nothere'), /uxagentproject has no column nothere/);
    refused(await send(org, 'GET', "/uxagentprojectfiles?$filter=nothere eq 'x'"), /uxagentprojectfile has no column nothere/);
    refused(await send(org, 'GET', '/uxagentprojects/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$filter=mystery(name)'), /function mystery/);
    answered(await send(org, 'GET', '/uxagentprojects?$select=uxagentprojectid,name'));
  }
});

test('fake contract: a column the platform lets be empty reads null; one it always fills, missing from a row, is refused', async () => {
  const org = await populated();
  const solutions = answered(await send(org, 'GET', "/solutions?$select=uniquename,description&$filter=uniquename eq 'Default'")).value;
  assert.deepEqual(solutions.map((s) => [s.uniquename, s.description]), [['Default', null]]);
  // A row the fake made without a column every row of its table has: the read names the gap instead of answering null.
  const publisher = [...org.rowsOf('publishers').values()].find((row) => row.data.uniquename === 'fabrikam');
  delete publisher.data.friendlyname;
  refused(await send(org, 'GET', '/publishers?$select=uniquename,friendlyname'), /holds no friendlyname, which the platform always fills/);
});

// The metadata reads. A fresh environment has no relationship and no global option set; the seeded one has both.
const METADATA_CASES = [
  { what: 'an unknown attribute cast', populated: "/EntityDefinitions(LogicalName='fabrikam_widget')/Attributes/Microsoft.Dynamics.CRM.UnknownAttributeMetadata", empty: "/EntityDefinitions(LogicalName='account')/Attributes/Microsoft.Dynamics.CRM.UnknownAttributeMetadata", names: /cast UnknownAttributeMetadata/, control: "/EntityDefinitions(LogicalName='fabrikam_widget')/Attributes/Microsoft.Dynamics.CRM.StringAttributeMetadata?$select=LogicalName,MaxLength" },
  { what: 'an unknown *Relationships navigation', populated: "/EntityDefinitions(LogicalName='fabrikam_widget')/UnknownRelationships", empty: "/EntityDefinitions(LogicalName='account')/UnknownRelationships", names: /UnknownRelationships is not modelled/, control: "/EntityDefinitions(LogicalName='account')/OneToManyRelationships?$select=SchemaName" },
  { what: 'an unknown GlobalOptionSetDefinitions navigation', populated: '/GlobalOptionSetDefinitions/UnknownNavigation?$select=Name', empty: '/GlobalOptionSetDefinitions/UnknownNavigation?$select=Name', names: /GlobalOptionSetDefinitions\/UnknownNavigation is not modelled/, control: '/GlobalOptionSetDefinitions?$select=Name' },
  { what: 'an unknown property in $filter', populated: "/EntityDefinitions?$select=LogicalName&$filter=UnknownProperty eq 'fabrikam_widget'", empty: "/RelationshipDefinitions?$select=SchemaName&$filter=UnknownProperty eq 'x'", names: /has no property UnknownProperty \(\$filter/, control: "/EntityDefinitions?$select=LogicalName&$filter=LogicalName eq 'fabrikam_widget'" },
  { what: 'an unknown property in $select', populated: '/GlobalOptionSetDefinitions?$select=Name,UnknownProperty', empty: '/GlobalOptionSetDefinitions?$select=Name,UnknownProperty', names: /has no property UnknownProperty \(\$select/, control: '/GlobalOptionSetDefinitions?$select=Name,IsManaged,Description' },
  { what: "a derived type's property on the base collection", populated: "/EntityDefinitions(LogicalName='fabrikam_widget')/Attributes?$select=LogicalName,MaxLength", empty: "/EntityDefinitions(LogicalName='account')/Attributes?$select=LogicalName,MaxLength", names: /AttributeMetadata has no property MaxLength/, control: "/EntityDefinitions(LogicalName='account')/Attributes?$select=LogicalName,AttributeType" },
  { what: 'an unknown $expand of a table', populated: "/EntityDefinitions(LogicalName='fabrikam_widget')?$expand=UnknownNavigation", empty: "/EntityDefinitions(LogicalName='account')?$expand=Attributes($select=MaxLength)", names: /has no (navigation UnknownNavigation|property MaxLength)/, control: "/EntityDefinitions(LogicalName='account')?$select=LogicalName&$expand=Attributes($select=LogicalName)" },
  { what: 'an unknown relationship cast', populated: '/RelationshipDefinitions/Microsoft.Dynamics.CRM.UnknownRelationshipMetadata', empty: '/RelationshipDefinitions/Microsoft.Dynamics.CRM.UnknownRelationshipMetadata', names: /cast UnknownRelationshipMetadata/, control: '/RelationshipDefinitions/Microsoft.Dynamics.CRM.OneToManyRelationshipMetadata?$select=SchemaName,ReferencedEntity' },
  { what: 'a key a collection is not keyed by', populated: "/EntityDefinitions(SchemaName='fabrikam_widget')", empty: "/EntityDefinitions(SchemaName='account')", names: /not keyed by SchemaName/, control: "/EntityDefinitions(LogicalName='account')?$select=LogicalName" },
];

for (const c of METADATA_CASES) {
  test(`fake contract: metadata — ${c.what} is refused, with definitions and without`, async () => {
    refused(await send(await populated(), 'GET', c.populated), c.names);
    refused(await send(await empty(), 'GET', c.empty), c.names);
    answered(await send(await populated(), 'GET', c.control));
  });
}

test("fake contract: a Money column's base-currency twin has the live-measured flags, and goes with the column", async () => {
  const org = await populated();
  const label = (text) => ({ LocalizedLabels: [{ Label: text, LanguageCode: 1033 }] });
  const created = await send(org, 'POST', "/EntityDefinitions(LogicalName='fabrikam_widget')/Attributes", { '@odata.type': 'Microsoft.Dynamics.CRM.MoneyAttributeMetadata', SchemaName: 'fabrikam_price', DisplayName: label('Price'), RequiredLevel: { Value: 'None' }, PrecisionSource: 2 });
  assert.equal(created.status, 204);
  const read = answered(await send(org, 'GET', "/EntityDefinitions(LogicalName='fabrikam_widget')/Attributes?$select=LogicalName,AttributeType,AttributeOf,IsLogical,IsCustomAttribute,IsValidForCreate&$filter=startswith(LogicalName,'fabrikam_price')")).value;
  const money = answered(await send(org, 'GET', "/EntityDefinitions(LogicalName='fabrikam_widget')/Attributes/Microsoft.Dynamics.CRM.MoneyAttributeMetadata?$select=LogicalName,IsBaseCurrency")).value;
  // As measured on stock opportunity.estimatedvalue / estimatedvalue_base (download-model-app.test.js pins the same shape): the twin
  // is a physical, custom, non-logical column with NO AttributeOf — only IsBaseCurrency tells it from the column it converts.
  assert.deepEqual(read.map((a) => [a.LogicalName, a.AttributeType, a.AttributeOf, a.IsLogical, a.IsCustomAttribute, a.IsValidForCreate]).sort(), [
    ['fabrikam_price', 'Money', null, false, true, true],
    ['fabrikam_price_base', 'Money', null, false, true, false],
  ]);
  assert.deepEqual(money.map((a) => [a.LogicalName, a.IsBaseCurrency]).sort(), [['fabrikam_price', false], ['fabrikam_price_base', true]]);
  assert.equal((await send(org, 'DELETE', "/EntityDefinitions(LogicalName='fabrikam_widget')/Attributes(LogicalName='fabrikam_price')")).status, 204);
  assert.deepEqual([...org.metadata.tables.get('fabrikam_widget').Attributes.keys()].filter((name) => name.startsWith('fabrikam_price')), []);
});

// MEASURED on a live environment, from a table's ManyToOneRelationships: a File column comes with a CUSTOM relationship to the stock
// table fileattachment, and an Image column with one, not custom, to imagedescriptor through its `<name>id` — each named for its table and
// column. A download reads them back (download-model-app.js mediaRelationshipKeys); each goes with its column and with its table.
test("fake contract: a File and an Image column come with the platform's relationship of each, as measured, which goes with the column and the table", async () => {
  const org = await populated();
  const label = (text) => ({ LocalizedLabels: [{ Label: text, LanguageCode: 1033 }] });
  const where = "/EntityDefinitions(LogicalName='fabrikam_widget')/Attributes";
  assert.equal((await send(org, 'POST', where, { '@odata.type': 'Microsoft.Dynamics.CRM.FileAttributeMetadata', SchemaName: 'fabrikam_manual', DisplayName: label('Manual'), RequiredLevel: { Value: 'None' }, MaxSizeInKB: 1024 })).status, 204);
  assert.equal((await send(org, 'POST', where, { '@odata.type': 'Microsoft.Dynamics.CRM.ImageAttributeMetadata', SchemaName: 'fabrikam_photo', DisplayName: label('Photo'), RequiredLevel: { Value: 'None' }, MaxSizeInKB: 10240 })).status, 204);
  const rows = async () => answered(await send(org, 'GET', "/EntityDefinitions(LogicalName='fabrikam_widget')/ManyToOneRelationships?$select=SchemaName,ReferencedEntity,ReferencingEntity,ReferencingAttribute,IsCustomRelationship")).value
    .filter((r) => /^(FileAttachment|ImageDescriptor)_/.test(r.SchemaName))
    .map((r) => [r.SchemaName, r.ReferencedEntity, r.ReferencingEntity, r.ReferencingAttribute, r.IsCustomRelationship]).sort();
  assert.deepEqual(await rows(), [
    ['FileAttachment_fabrikam_widget_fabrikam_manual', 'fileattachment', 'fabrikam_widget', 'fabrikam_manual', true],
    ['ImageDescriptor_fabrikam_widget_fabrikam_photo', 'imagedescriptor', 'fabrikam_widget', 'fabrikam_photoid', false],
  ]);
  // The parent of each is a stock table, as the platform reports fileattachment.
  assert.equal(answered(await send(org, 'GET', "/EntityDefinitions(LogicalName='fileattachment')?$select=IsCustomEntity")).IsCustomEntity, false);
  assert.equal(answered(await send(org, 'GET', "/EntityDefinitions(LogicalName='imagedescriptor')?$select=IsCustomEntity")).IsCustomEntity, false);
  assert.equal((await send(org, 'DELETE', `${where}(LogicalName='fabrikam_manual')`)).status, 204);
  assert.deepEqual((await rows()).map((r) => r[0]), ['ImageDescriptor_fabrikam_widget_fabrikam_photo'], 'the File column took its own with it');
  assert.equal((await send(org, 'DELETE', "/EntityDefinitions(LogicalName='fabrikam_widget')")).status, 204);
  assert.deepEqual([...org.metadata.relationships.keys()].filter((name) => /^(fileattachment|imagedescriptor)_/.test(name)), [], 'and the table took the rest');
});

test("fake contract: the content proof sees another maker's work overwritten, which the identity inventory does not", async () => {
  const overwrites = [
    ['the foreign view\'s FetchXML', async (org) => { const v = org.find('savedqueries', (r) => r.name === 'Open Projects')[0]; return send(org, 'PATCH', `/savedqueries(${v.savedqueryid})`, { fetchxml: '<fetch><entity name="wrong_table"/></fetch>' }); }, /changed: savedqueries .* "Open Projects" \(saved\.fetchxml, saved\.modifiedon, saved\.versionnumber\)/],
    ['the foreign web resource\'s content', async (org) => { const w = org.find('webresourceset', (r) => r.name === 'fabrikam_widget.js')[0]; return send(org, 'PATCH', `/webresourceset(${w.webresourceid})`, { content: Buffer.from('destroyed').toString('base64') }); }, /changed: webresourceset .* "fabrikam_widget\.js" \(saved\.content/],
    ['the foreign column\'s maximum length', async (org) => send(org, 'PUT', "/EntityDefinitions(LogicalName='fabrikam_widget')/Attributes(LogicalName='fabrikam_name')", { MaxLength: 1 }), /changed: table fabrikam_widget \(Attributes\.fabrikam_name\)/],
    ['the foreign global choice\'s options', async (org) => send(org, 'PUT', "/GlobalOptionSetDefinitions(Name='fabrikam_size')", { Options: [] }), /changed: global option set fabrikam_size \(.*\bOptions\)/],
  ];
  for (const [what, overwrite, reported] of overwrites) {
    const org = await populated();
    const inventory = org.inventory();
    const before = org.contents();
    const res = await overwrite(org);
    assert.equal(res.status, 204, what);
    assert.deepEqual(org.inventory(), inventory, `${what}: the identity inventory does not see it`);
    const changes = diffContents(before, org.contents());
    assert.equal(changes.length, 1, `${what}: ${JSON.stringify(changes)}`);
    assert.match(changes[0], reported, what);
  }
});

// ====================================================================================================================================
// What an ACCEPTED read answers: every option the checker admits is applied — the values and the row counts below, not only the status.

// A second page that only has a draft, next to the published one the seed made: the two layers a page read can see.
const DRAFT_PAGE = '33333333-0000-4000-8000-000000000001';
async function withDraftPage() {
  const org = await populated();
  org.pageServer.seedPage(DRAFT_PAGE, { name: 'AAA Page' });
  return org;
}
const keysOf = (row) => Object.keys(row).sort();

test('fake contract: a page read applies its $filter, $select, $orderby and $top, over the layer it sees', async () => {
  const org = await withDraftPage();
  const values = async (where, headers) => answered(await send(org, 'GET', where, undefined, headers)).value;
  // The plain read is the published layer: the draft page is not in it, and a filter on any column narrows it.
  assert.deepEqual(await values("/uxagentprojects?$select=uxagentprojectid&$filter=name eq 'No Such Page'"), []);
  const widget = await values("/uxagentprojects?$select=uxagentprojectid&$filter=name eq 'Widget Board'");
  assert.deepEqual(widget.map((row) => [row.uxagentprojectid, keysOf(row)]), [[FOREIGN.page, ['@odata.etag', 'uxagentprojectid']]]);
  assert.deepEqual((await values('/uxagentprojects?$select=name')).map((row) => row.name), ['Widget Board']);
  // With MSCRM.IncludeUnpublished the saved rows are seen, drafts included, in the order asked for, cut at $top.
  const unpublished = { 'MSCRM.IncludeUnpublished': 'true' };
  assert.deepEqual((await values('/uxagentprojects?$select=name&$orderby=name asc', unpublished)).map((row) => row.name), ['AAA Page', 'Widget Board']);
  assert.deepEqual((await values('/uxagentprojects?$select=name&$orderby=name desc&$top=1', unpublished)).map((row) => row.name), ['Widget Board']);
  // RetrieveUnpublishedMultiple() is the saved layer with componentstate.
  const many = '/uxagentprojects/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()';
  assert.deepEqual(await values(`${many}?$select=uxagentprojectid&$top=0`), []);
  const first = await values(`${many}?$select=uxagentprojectid&$orderby=name asc&$top=1`);
  assert.deepEqual(first.map((row) => [row.uxagentprojectid, keysOf(row)]), [[DRAFT_PAGE, ['@odata.etag', 'uxagentprojectid']]]);
  assert.deepEqual((await values(`${many}?$select=name,componentstate&$filter=componentstate eq 1`)).map((row) => [row.name, row.componentstate]), [['AAA Page', 1]]);
  assert.deepEqual((await values(`${many}?$select=name&$filter=startswith(name,'Widget')`)).map((row) => row.name), ['Widget Board']);
  // By id: the selected columns, the draft only with the header.
  const byId = answered(await send(org, 'GET', `/uxagentprojects(${FOREIGN.page})?$select=name`));
  assert.deepEqual([byId.name, keysOf(byId)], ['Widget Board', ['@odata.etag', 'name', 'uxagentprojectid']]);
  assert.equal((await send(org, 'GET', `/uxagentprojects(${DRAFT_PAGE})?$select=name`)).status, 404);
  assert.equal(answered(await send(org, 'GET', `/uxagentprojects(${DRAFT_PAGE})?$select=name`, undefined, unpublished)).name, 'AAA Page');
});

test("fake contract: a page's files and conversation are read with their own filter, order, cut and columns", async () => {
  const org = await withDraftPage();
  const values = async (where) => answered(await send(org, 'GET', where)).value;
  // The published page's four files; the draft page's are not in the published layer.
  const files = await values(`/uxagentprojectfiles?$select=filename&$filter=_uxagentprojectid_value eq ${FOREIGN.page}&$orderby=filename desc&$top=2`);
  assert.deepEqual(files.map((row) => [row.filename, keysOf(row)]), [
    ['src/pages/page.tsx', ['@odata.etag', 'filename', 'uxagentprojectfileid']],
    ['src/pages/page.compiled', ['@odata.etag', 'filename', 'uxagentprojectfileid']],
  ]);
  assert.deepEqual((await values('/uxagentprojectfiles?$select=filename&$filter=filetype eq 200000001')).map((row) => row.filename), ['src/pages/page.compiled']);
  assert.deepEqual(await values(`/uxagentprojectfiles?$select=filename&$filter=_uxagentprojectid_value eq ${DRAFT_PAGE}`), []);
  // The conversation, in the order it was had; a filter on the sender, a cut, and only the columns asked for.
  const turns = await values(`/agentconversationmessages?$select=message&$filter=_regardingobjectid_value eq ${FOREIGN.page}&$orderby=createdon asc,versionnumber asc`);
  assert.deepEqual(turns.map((row) => [row.message, keysOf(row)]), [['Seeded', ['agentconversationmessageid', 'message']], ['Done', ['agentconversationmessageid', 'message']]]);
  assert.deepEqual((await values(`/agentconversationmessages?$select=message&$filter=_regardingobjectid_value eq ${FOREIGN.page} and messagesender eq 200000001`)).map((row) => row.message), ['Done']);
  assert.deepEqual((await values(`/agentconversationmessages?$select=message&$filter=_regardingobjectid_value eq ${DRAFT_PAGE}&$orderby=versionnumber desc&$top=1`)).map((row) => row.message), ['Done']);
});

// Source: measured live on 2026-12-27 by creating one of each directly over the Web API and sending no publish: the plain read by id and the
// plain filtered list answered the row at once and 30 s later, with `componentstate` 0, and so did RetrieveUnpublished (not read for a
// site map); a view and a chart also on a table that was itself never published. An app module is the exception (helpers/fake-apps-org.js).
test('fake contract: a view, chart, form, dashboard and site map are found by id and by name right after their create, with no publish; an app module is not', async () => {
  const org = createLifecycleOrg();
  const read = async (where) => { const res = await send(org, 'GET', where); return [res.status, res.body]; };
  const key = '0c0c0c0c-0000-4000-8000-000000000001';
  const FORM = '<form><tabs><tab><labels><label description="General" languagecode="1033" /></labels><columns><column width="100%"><sections /></column></columns></tab></tabs></form>';
  for (const [what, set, id, name, fields] of [
    ['view', 'savedqueries', 'savedqueryid', 'name', { returnedtypecode: 'account', querytype: 0, fetchxml: '<fetch />', layoutxml: '<grid />' }],
    ['chart', 'savedqueryvisualizations', 'savedqueryvisualizationid', 'name', { primaryentitytypecode: 'account', datadescription: '<datadefinition />', presentationdescription: '<Chart />' }],
    ['form', 'systemforms', 'formid', 'name', { objecttypecode: 'account', type: 2, formxml: FORM }],
    ['dashboard', 'systemforms', 'formid', 'name', { objecttypecode: 'none', type: 0, formxml: FORM }],
    ['site map', 'sitemaps', 'sitemapid', 'sitemapname', { sitemapnameunique: 'contoso_draft', sitemapxml: '<SiteMap />' }],
  ]) {
    const rowId = what === 'dashboard' ? key.replace(/1$/, '2') : key;
    const made = await send(org, 'POST', `/${set}`, { [id]: rowId, [name]: `Draft ${what}`, ...fields });
    assert.equal(made.status, 204, `${what}: ${JSON.stringify(made)}`);
    const [status, row] = await read(`/${set}(${rowId})?$select=${id},componentstate`);
    assert.deepEqual([status, row[id], row.componentstate], [200, rowId, 0], what);
    const [listed, list] = await read(`/${set}?$select=${id},componentstate&$filter=${name} eq 'Draft ${what}'`);
    assert.deepEqual([listed, list.value.map((r) => [r[id], r.componentstate])], [200, [[rowId, 0]]], what);
    if (what === 'site map') continue;
    const [saved, unpublished] = await read(`/${set}(${rowId})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=${id},componentstate`);
    assert.deepEqual([saved, unpublished.componentstate], [200, 0], what);
  }
  const app = await send(org, 'POST', '/appmodules', { appmoduleid: key, name: 'Draft app', uniquename: 'contoso_draftapp', clienttype: 4 });
  assert.equal(app.status, 204, JSON.stringify(app));
  assert.deepEqual([(await read(`/appmodules(${key})?$select=appmoduleid`))[0], (await read("/appmodules?$select=appmoduleid&$filter=name eq 'Draft app'"))[1].value], [404, []]);
});

test('fake contract: a record read applies its options — $expand by id, values, counts — and a write answers its $select', async () => {
  const org = await populated();
  const single = answered(await send(org, 'GET', `/solutions(${FOREIGN.solution})?$select=solutionid&$expand=publisherid($select=customizationprefix)`));
  assert.deepEqual([keysOf(single), single.publisherid.customizationprefix, keysOf(single.publisherid)], [['@odata.etag', 'publisherid', 'solutionid'], 'fabrikam', ['@odata.etag', 'customizationprefix', 'publisherid']]);
  const values = async (where) => answered(await send(org, 'GET', where)).value;
  assert.deepEqual((await values('/roles?$select=name&$filter=ismanaged eq true&$orderby=name desc&$top=1')).map((row) => row.name), ['System Administrator']);
  assert.deepEqual(await values('/roles?$select=name&$top=0'), []);
  assert.deepEqual((await values("/roles?$select=name&$filter=ismanaged eq false and startswith(name,'Fabrikam')")).map((row) => row.name), ['Fabrikam Reader']);
  // Prefer: return=representation answers the created row narrowed by the write's own $select.
  const created = await send(org, 'POST', '/publishers?$select=uniquename', { uniquename: 'adatum', friendlyname: 'Adatum', customizationprefix: 'adatum', customizationoptionvalueprefix: 30000 }, { Prefer: 'return=representation' });
  assert.equal(created.status, 201);
  assert.deepEqual([keysOf(created.body), created.body.uniquename], [['@odata.etag', 'publisherid', 'uniquename'], 'adatum']);
});

// What a function's arguments and a record's key may be: anything else is refused before any row is resolved — never a 200 that
// ignored an argument, never a 404 that "proved" an absence.
test('fake contract: an unknown or missing function argument, and a key that is not a record id, are refused', async () => {
  const org = await populated();
  refused(await send(org, 'GET', "/RetrieveSetting(SettingName='NewLookAlwaysOn',Unknown='x')"), /the parameter Unknown of RetrieveSetting is not modelled/);
  refused(await send(org, 'GET', "/RetrieveSetting(Unknown='NewLookAlwaysOn')"), /the parameter Unknown of RetrieveSetting is not modelled/);
  refused(await send(org, 'GET', "/RetrieveSetting(AppUniqueName='fabrikam_widgets')"), /RetrieveSetting without its SettingName/);
  refused(await send(org, 'GET', '/RetrieveSetting(SettingName=@p)?@p=1'), /not modelled/);
  refused(await send(org, 'GET', "/solutions(Unknown='FabrikamCore')"), /the key \(Unknown='FabrikamCore'\) on GET \/solutions/);
  refused(await send(org, 'PATCH', "/solutions(Unknown='FabrikamCore')", { description: 'x' }), /the key \(Unknown='FabrikamCore'\)/);
  refused(await send(org, 'GET', '/roles(basic-user)/appmoduleroles_association?$select=appmoduleid'), /the key \(basic-user\)/);
  refused(await send(org, 'GET', "/uxagentprojects(name='Widget Board')"), /the key \(name='Widget Board'\)/);
  refused(await send(org, 'GET', "/systemforms(formid='x')/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=name"), /the key \(formid='x'\)/);
  refused(await send(org, 'POST', '/roles', { name: 'Adatum Reader', 'businessunitid@odata.bind': "/businessunits(name='contoso')" }), /the key \(name='contoso'\) on the bind/);
  refused(await send(org, 'GET', "/systemforms/Microsoft.Dynamics.CRM.RetrieveFilteredForms(EntityLogicalName=@e,FormType=@t,User=@u)?@e='fabrikam_widget'&@t=2&@u={'@odata.id':'systemusers(44444444-0000-4000-8000-000000000001)'}"), /only the maker is/);
  // The same reads, well formed, are answered.
  assert.equal(answered(await send(org, 'GET', "/RetrieveSetting(SettingName='NewLookAlwaysOn')")).SettingDetail.Value, 'false');
  assert.equal(answered(await send(org, 'GET', "/RetrieveSetting(SettingName='NewLookAlwaysOn',AppUniqueName='fabrikam_widgets')")).SettingDetail.Value, 'false');
  assert.equal(answered(await send(org, 'GET', `/solutions(${FOREIGN.solution})?$select=uniquename`)).uniquename, 'FabrikamCore');
  assert.equal((await send(org, 'GET', '/solutions(44444444-0000-4000-8000-000000000001)?$select=uniquename')).status, 404, 'a well-formed id that names no row is the platform\'s 404');
  assert.deepEqual(answered(await send(org, 'GET', "/systemforms/Microsoft.Dynamics.CRM.RetrieveFilteredForms(EntityLogicalName=@e,FormType=@t,User=@u)?@e='fabrikam_widget'&@t=2&@u={'@odata.id':'systemusers(11111111-0000-4000-8000-000000000003)'}")).value.length, 1);
});

// The opt-in serviceRepresentation answers a create sent with Prefer: return=representation as the Web API does: 201, the
// Preference-Applied echo, a body with @odata.context, its etag and the selected primary key, and NO OData-EntityId
// (https://learn.microsoft.com/power-apps/developer/data-platform/webapi/create-entity-web-api#create-with-data-returned).
// The real judge (host/managed-create-transport.js answerOf) must acknowledge that answer from its body alone, and must not
// fall back to acknowledging a 201 whose body has lost the key: that is unknown, as a created row with no identity is.
test('a represented create answers 201 with its body as identity, and the judge acknowledges it from the body alone', async () => {
  const { answerOf } = require('../../../../../../plugins/model-apps/scripts/host/managed-create-transport.js');
  const id = '0f1e2d3c-4b5a-4968-8776-655443322110';
  const row = { customapiid: id, uniquename: 'contoso_Probe', name: 'contoso_Probe', displayname: 'Probe', description: 'Probe', bindingtype: 0, isfunction: false, allowedcustomprocessingsteptype: 0 };
  const create = async (options) => {
    const org = createLifecycleOrg({ configuration: true, ...options });
    const res = await org.request({ url: `${org.API}/customapis?$select=customapiid`, method: 'POST', headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' }, body: JSON.stringify(row) });
    assert.deepEqual(org.unexpected, []);
    return { org, res };
  };
  const { org, res } = await create({ serviceRepresentation: true });
  assert.equal(res.statusCode, 201);
  assert.equal(res.headers['preference-applied'], 'return=representation');
  assert.equal(Object.keys(res.headers).some((h) => /^(odata-entityid|location)$/i.test(h)), false, 'no identity header');
  const body = JSON.parse(res.body);
  assert.deepEqual(Object.keys(body), ['@odata.context', '@odata.etag', 'customapiid']);
  assert.equal(body['@odata.context'], `${org.API}/$metadata#customapis(customapiid)/$entity`);
  const expect = { id, table: 'customapis', key: 'customapiid' };
  assert.deepEqual(answerOf(res, expect), { outcome: 'acknowledged', status: 201, answeredId: id });
  const { customapiid, ...keyless } = body;
  assert.equal(customapiid, id);
  assert.equal(answerOf({ ...res, body: JSON.stringify(keyless) }, expect).outcome, 'unknown', 'no fallback without the key');
  assert.equal(answerOf({ ...res, body: JSON.stringify({ ...body, customapiid: '1f1e2d3c-4b5a-4968-8776-655443322110' }) }, expect).outcome, 'conflict');
  // Off (the default every committed recording was made with), the create keeps its identity header and no preference echo.
  const plain = await create({});
  assert.equal(plain.res.headers['odata-entityid'], `${plain.org.API}/customapis(${id})`);
  assert.equal(plain.res.headers['preference-applied'], undefined);
});
