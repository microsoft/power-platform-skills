'use strict';
// The scripted service answers and local faults both real SDK bundles are driven over (helpers/push-result-bundles.js): the
// scenarios of push-result-differential.test.js, shared with the tests that run a push's CONSUMERS over the same answers
// (push-consumers-differential.test.js), so each consumer is proven on what each bundle really answers, not on a hand-built row.
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./push-result-bundles.js');

const A = '00000000-0000-0000-0000-0000000000aa';
const B = '00000000-0000-0000-0000-0000000000bb';
const RULE = '44444444-4444-4444-4444-444444444444';
const NO_CONTENT = Object.freeze({ statusCode: 204, headers: { etag: 'W/"2"' }, body: '' });
const idIn = (sent) => (/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/.exec(sent.path) || [])[1];

// Each scenario on the vendored bundle. Until 2.30.0 each also ran on a newer SDK's bundle beside it; that bundle is the vendored
// one now, so its answers are the ones pinned, and a name that says "today …; newer …" records the change it made.
function both(name, run) {
  test(name, () => run(H.today()));
}

// The table's generated pair of default views (Active/Inactive, one statecode condition each, created together), so
// enrichDefaultViews finds both.
const view = (id, name, state) => ({
  '@odata.etag': 'W/"1"', savedqueryid: id, name, description: '', returnedtypecode: 'new_task', querytype: 0, isdefault: state === 0,
  statecode: 0, canbedeleted: { Value: false }, createdon: '2024-01-01T00:00:00Z',
  fetchxml: `<fetch version="1.0" mapping="logical"><entity name="new_task"><attribute name="new_name"/><attribute name="createdon"/><order attribute="new_name" descending="false"/><filter type="and"><condition attribute="statecode" operator="eq" value="${state}"/></filter></entity></fetch>`,
  layoutxml: '<grid name="resultset" object="1" jump="new_name" select="1" icon="1" preview="1"><row name="result" id="new_taskid"><cell name="new_name" width="300"/><cell name="createdon" width="100"/></row></grid>',
});
const VIEWS = { [A]: view(A, 'Active Tasks', 0), [B]: view(B, 'Inactive Tasks', 1) };
// A Dataverse holding the two views, answering a PATCH of each by `patchA` / `patchB` ({ answer, onSend? }).
const viewOrg = (patchA, patchB = { answer: NO_CONTENT }) => H.scriptedOrg([
  { method: 'GET', path: /savedqueries\([0-9a-f-]+\)/, answer: (sent) => H.json(200, VIEWS[idIn(sent)]) },
  { method: 'GET', path: /savedqueries\?/, answer: H.json(200, { value: [VIEWS[A], VIEWS[B]] }) },
  { method: 'PATCH', path: new RegExp(`savedqueries\\(${A}`), ...patchA },
  { method: 'PATCH', path: new RegExp(`savedqueries\\(${B}`), ...patchB },
]);
const patchesOf = (org, id) => org.sends('PATCH', new RegExp(`savedqueries\\(${id}`));
async function editViews(sdk, ids) {
  for (const id of ids) {
    await sdk.fetchArtifact('view', id);
    await sdk.updateElement('view', id, '/name', `Renamed ${id.slice(-2)}`);
  }
}

const CONDITION = {
  id: 'c1', displayName: 'If name is x', logic: 'AND',
  clauses: [{ id: 'cl1', field: 'name', fieldDisplayName: 'Name', operator: 'Equals', valueType: 'Value', value: 'x' }],
  trueBranch: [{ id: 'a1', kind: 'action', type: 'SetVisibility', displayName: 'Hide Fax', field: 'fax', value: 'false' }], falseBranch: [],
};
// A Draft rule is created and pushed, then pushed again as Active: the update is the bound UpdateProcessWithWfomJson action, then
// a state PATCH. `state` is the row's activation as the service reports it; `update` answers the action; `patches` each PATCH.
// `push(sdk, id)` sends the second push (a consumer's own push call); it answers the settled outcome.
async function pushRuleUpdate(bundle, { state = { statecode: 0, statuscode: 1 }, update = { statusCode: 204, headers: {}, body: '' }, patches, push }) {
  const org = H.scriptedOrg([
    // The row read answers the row asked for, as Dataverse does: since SDK commit 4e3a1001250e a read whose `workflowid` is
    // another row's is no evidence of the rule's version (its row-identity check), and the SDK refuses the update.
    { method: 'GET', path: /workflows\(/, answer: (sent) => H.json(200, { workflowid: idIn(sent), ...state }, { etag: 'W/"10"' }) },
    { method: 'POST', path: /CreateProcessWithWfomJson/, answer: H.json(200, { ProcessId: RULE }) },
    { method: 'POST', path: /UpdateProcessWithWfomJson/, answer: update },
    { method: 'PATCH', path: /workflows\(/, answer: patches },
  ]);
  const { sdk } = await H.sdkOver(bundle, org);
  const rule = await sdk.createArtifact('businessRule', { name: 'Rule', entityLogicalName: 'account', scope: 'Entity', status: 'Draft' });
  await sdk.updateElement('businessRule', rule.id, '/rootCondition', CONDITION);
  assert.equal((await sdk.pushArtifact('businessRule', rule.id)).saved, true, 'the create is saved');
  await sdk.updateElement('businessRule', rule.id, '/status', 'Active');
  const outcome = await (push ? push(sdk, rule.id) : H.settled(sdk.pushArtifact('businessRule', rule.id)));
  return { outcome, org };
}

// A form create whose first answer is lost: the row stands. The bundled SDK stops that push with the id it sent
// (ARTIFACT_CREATE_OUTCOME_UNKNOWN), reading and re-sending nothing; a later DELIBERATE push of the same draft (afterLostCreate, then
// the consumer's own push) meets the row — a genuine 412 "already exists" — and an SDK created with `createRecovery: 'adoptExact'`
// reads it back and adopts it. `extra` adds fields the server holds beyond what was sent.
function adoptionOrg(extra = {}) {
  const rows = new Map();
  let lost = false;
  return H.scriptedOrg([
    { method: 'POST', path: /\/systemforms(\?|$)/, answer: (sent) => {
      if (rows.has(sent.body.formid)) return H.dataverseError(412, '0x80040237', 'A record with matching key values already exists.');
      rows.set(sent.body.formid, { formid: sent.body.formid, name: sent.body.name, ...extra, objecttypecode: sent.body.objecttypecode, type: sent.body.type, formxml: sent.body.formxml, formpresentation: 0, formactivationstate: 1 });
      if (!lost) { lost = true; return H.LOST; }
      return { statusCode: 204, headers: {}, body: '' };
    } },
    { method: 'GET', path: /systemforms\(.*RetrieveUnpublished/, answer: (sent) => H.json(200, { ...rows.get(idIn(sent)), '@odata.etag': 'W/"1001"' }, { etag: 'W/"1001"' }) },
  ]);
}

const ENTITY = { method: 'GET', path: /EntityDefinitions/, answer: H.json(200, { MetadataId: 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', LogicalName: 'account', EntitySetName: 'accounts', value: [{ MetadataId: 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', LogicalName: 'account' }] }) };

// The push of `id` over adoptionOrg whose answer is lost: it stops (today's bundle with the typed outcome-unknown error, which a
// build never runs again by itself), and only a later push of the same draft can meet the row it may have made.
async function afterLostCreate(sdk, id) {
  const lost = await H.settled(sdk.pushArtifact('form', id));
  assert.ok(lost.error, 'the push whose answer was lost stops');
  return lost.error;
}

// A recorded empty bar, updated with two buttons: the first POST is acknowledged, the second answered `second`. `push(sdk, id)`
// sends the update (a consumer's own push call), as in pushRuleUpdate.
async function pushTwoButtons(bundle, second, { metaTimesOut, push }) {
  let posts = 0;
  const org = H.scriptedOrg([ENTITY, { method: 'POST', path: /appactions/, answer: () => {
    posts += 1;
    return posts === 1 ? { statusCode: 204, headers: { 'odata-entityid': `${H.ORIGIN}/api/data/v9.2/appactions(51111111-5555-5555-5555-555555555555)` }, body: '' } : second;
  } }]);
  const { sdk, fault } = await H.sdkOver(bundle, org);
  const bar = await sdk.createArtifact('command', { entityLogicalName: 'account', commandBars: [] });
  assert.equal((await sdk.pushArtifact('command', bar.id)).saved, true, 'the empty bar is recorded first');
  const button = (label) => ({ id: '', type: 'Button', label });
  await sdk.updateElement('command', bar.id, '/commandBars', [{ location: 'MainTab', groups: [{ id: '', title: '', controls: [button('One'), button('Two')] }] }]);
  if (metaTimesOut) Object.assign(fault, { armed: true, code: 'ETIMEDOUT', only: /\.meta\.json$/ });
  const outcome = await (push ? push(sdk, bar.id) : H.settled(sdk.pushArtifact('command', bar.id)));
  assert.equal(org.sends('POST', /appactions/), 2, 'each button POSTed once: nothing is sent again');
  return { outcome, fault };
}

async function pushPublishedApp(bundle, publishAnswer) {
  let app = null;
  let sitemap = null;
  const org = H.scriptedOrg([
    ENTITY,
    { method: 'GET', path: /^\/appmodules/, answer: () => (app ? H.json(200, { value: [app], ...app }, { etag: 'W/"1"' }) : H.json(200, { value: [] })) },
    { method: 'GET', path: /^\/appmodulecomponents/, answer: (sent) => H.json(200, { value: /componenttype eq 62/.test(sent.path) && sitemap ? [{ objectid: sitemap, componenttype: 62 }] : [{ objectid: 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', componenttype: 1 }] }) },
    { method: 'POST', path: /PublishXml/, answer: publishAnswer },
    { method: 'POST', path: /^\/appmodules(\?|$)/, answer: (sent) => {
      app = { appmoduleid: sent.body.appmoduleid, appmoduleidunique: '77777777-7777-4777-8777-777777777777', name: sent.body.name, uniquename: sent.body.uniquename, componentstate: 0, description: '' };
      return { statusCode: 204, headers: { 'odata-entityid': `${H.ORIGIN}/api/data/v9.2/appmodules(${sent.body.appmoduleid})` }, body: '' };
    } },
    { method: 'POST', path: /^\/sitemaps(\?|$)/, answer: (sent) => {
      sitemap = sent.body.sitemapid;
      return { statusCode: 204, headers: { 'odata-entityid': `${H.ORIGIN}/api/data/v9.2/sitemaps(${sitemap})` }, body: '' };
    } },
    { method: 'POST', path: /./, answer: { statusCode: 204, headers: {}, body: '' } },
  ]);
  const { sdk } = await H.sdkOver(bundle, org);
  const created = await sdk.createArtifact('app', {
    name: 'Probe', uniqueName: 'contoso_probe', description: '', published: true, iconWebResourceId: '66666666-6666-6666-6666-666666666666',
    siteMap: { areas: [{ id: 'A', title: 'Main', groups: [{ id: 'G', title: 'Records', subAreas: [{ id: 'S', type: 'Entity', entity: 'account', title: 'Accounts' }] }] }] },
  });
  const outcome = await H.settled(sdk.pushArtifact('app', created.id));
  assert.equal(org.sends('POST', /PublishXml/), 1, 'the publish is sent once');
  assert.equal(org.sends('POST', /^\/appmodules(\?|$)/), 1, 'the app is created once');
  return outcome;
}

// The preparation-conflict exception's real path: view A fetched clean and published in this session, whose server version then
// moves (and a PATCH would be refused with a 412). The caller pushes it with no edit: the vendored SDK sends the write and returns
// the 412 by value, the newer SDK refuses before sending and returns the refusal by value.
async function publishedThenMoved(bundle) {
  let published = false;
  const at = (etag, name) => H.json(200, { ...VIEWS[A], '@odata.etag': etag, name }, { etag });
  const org = H.scriptedOrg([
    { method: 'GET', path: /savedqueries\(/, answer: () => (published ? at('W/"2"', 'Renamed elsewhere') : at('W/"1"', 'Active Tasks')) },
    { method: 'POST', path: /PublishXml/, answer: () => { published = true; return { statusCode: 204, headers: {}, body: '' }; } },
    { method: 'PATCH', path: /savedqueries\(/, answer: H.dataverseError(412, '0x80060882', 'The version of the existing record does not match.') },
  ]);
  const { sdk } = await H.sdkOver(bundle, org);
  await sdk.fetchArtifact('view', A);
  assert.equal((await sdk.publishArtifact('view', A)).publish.kind, 'submitted');
  return { sdk, org };
}

// The plugin's page backend (host/genpage-sdk.js) on `bundle`, over the stateful fake page server (helpers/fake-genpage-server.js).
// `server` takes the faults: `afterCommit` runs once a change set has committed (throw from it and the answer is lost),
// `strandBatch(n)` keeps the n-th change set from arriving (it fails as a timed-out connect), `failBatch(n)` answers it with a
// status. `fault()` is the SDK's workspace store fault (push-result-bundles.js faultyStore), armed by a scenario after a commit to
// keep the SDK from recording what the server saved.
const PAGE_SOURCE = "import * as React from 'react';\nexport default function Page() { return <div>Hello</div>; }\n";
function pageBackend(bundle) {
  const { FakeGenPageServer, ACCOUNT_TABLE } = require('./fake-genpage-server.js');
  const { makeGenpageSdk } = require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js');
  const server = new FakeGenPageServer();
  server.serveTable(ACCOUNT_TABLE);
  let fault = null;
  const genpage = makeGenpageSdk(H.ORIGIN, {
    createSdk: async () => {
      const made = await H.sdkOver(bundle, null, { httpClient: server.http(), pageCompiler: true });
      fault = made.fault;
      return made.sdk;
    },
  });
  const sends = () => server.batches.length;
  const publishes = () => server.requests.filter((r) => /PublishXml/.test(r.path)).length;
  return { server, genpage, fault: () => fault, sends, publishes };
}

const COLUMNS = [{ name: 'new_name', width: 300 }];
const enrich = (sdk) => H.settled(sdk.enrichDefaultViews('new_task', COLUMNS, { publish: false }));

module.exports = {
  A, B, RULE, NO_CONTENT, idIn, both, VIEWS, viewOrg, patchesOf, editViews, CONDITION, pushRuleUpdate, adoptionOrg, afterLostCreate, ENTITY,
  pushTwoButtons, pushPublishedApp, publishedThenMoved, COLUMNS, enrich, PAGE_SOURCE, pageBackend,
};
