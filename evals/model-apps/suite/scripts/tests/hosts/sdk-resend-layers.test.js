'use strict'; // @test area=hosts layer=unit kind=behaviour
// Two layers could re-send a request that failed for a reason the platform says is transient: the plugin's HTTP client
// (host/sdk-http-client.js) and the vendored SDK itself. They sit one above the other, so with both on, what a request cost was the
// product of their attempts. The plugin makes its SDK connection with `deadlockResend: false` (engine/transport/sdk-facade.js), so
// the CLIENT is the one layer that re-sends a SQL deadlock victim, and these tests count the sends to prove it: one deadlock costs one
// re-send, and one that never clears costs the client's own bound — never a product. Each is driven through the plugin's real client
// and the real bundle over a fake transport, with the requests counted.
//
// What the client re-sends: any request answered 429/5xx that is neither a record delete, a $batch nor a publish (six attempts); a
// record delete, a conditional-delete $batch or a publish that lost a deadlock (three re-sends, 1 s / 2 s / 4 s); and a record delete or
// a conditional-delete $batch the platform throttled. What the SDK still re-sends: an app DELETE that raced the platform's search-index
// insert (SQL 547 on the AppModule_DVTableSearch_M365AppModuleId constraint) — an answer the client never re-sends, so they add.
// Both layers judge a deadlock by the LAST SQL number an answer gives, so a SQL text that quotes 1205 is not one to either.
//
// A bundle that answers typed outcomes changes the client's half for its WRITES (engine/transport/typed-write-once.js): the SDK reports
// what a write did, so the client sends each once, a deadlock included, and only the documented service-protection 429 is re-sent.
// Those cases are pinned per bundle below (`TYPED`); reads and the SDK's own search-index re-send are the same on both.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { deleteStep, runTeardown, teardownHandlers } = require('../../../../../../plugins/model-apps/scripts/host/sdk-teardown.js');
const { appSitemapLinkRows } = require('../helpers/app-sitemap-link-rows.js');
const { placeInFamilies } = require('../helpers/sdk-views.js');
const { answersTypedOutcomes } = require('../../../../../../plugins/model-apps/engine/transport/push-result.js');

const BUNDLE = path.resolve(PLUGIN_ROOT, 'scripts', 'host', 'sdk-bundle.js');
const TYPED = answersTypedOutcomes(require(BUNDLE));
const ENV = 'https://contoso.crm.dynamics.com';
const APP_ID = '11111111-1111-1111-1111-111111111111';
const APP_UNIQUE_ID = '22222222-2222-2222-2222-222222222222';
const SITEMAP_ID = '33333333-3333-3333-3333-333333333333';
const APP_UNIQUE = 'co_supportdesk';
const FORM_ID = '44444444-4444-4444-4444-444444444444';
const SKILL_ID = '55555555-5555-5555-5555-555555555555';
const MODEL_ID = '66666666-6666-6666-6666-666666666666';
const TEMPLATE_ID = '77777777-7777-7777-7777-777777777777';
// The caller the org answers WhoAmI with; the SDK deletes a row-summary model only when the caller created it.
const CALLER_ID = '99999999-9999-4999-8999-999999999999';

const tempDirs = [];
test.after(() => { for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true }); });

// The change-set answers the platform gives to the app delete's `$batch` (the SDK sends the appmodule and its
// sitemap as one atomic change set; only a FAILED operation is answered when it rolls back):
//   --batchresponse_x
//   Content-Type: multipart/mixed; boundary=changesetresponse_x
//
//   --changesetresponse_x
//   Content-Type: application/http
//   Content-Transfer-Encoding: binary
//   Content-ID: 1
//
//   HTTP/1.1 400 Bad Request
//   Content-Type: application/json; odata.metadata=minimal
//
//   {"error":{"code":"0x80048d21","message":"… REFERENCE constraint \"AppModule_DVTableSearch_M365AppModuleId\" … Sql Number: 547"}}
//   --changesetresponse_x--
//   --batchresponse_x--
const REASONS = { 204: 'No Content', 400: 'Bad Request', 500: 'Internal Server Error' };
function changeSet(parts) {
  const lines = ['--batchresponse_x', 'Content-Type: multipart/mixed; boundary=changesetresponse_x', ''];
  for (const part of parts) {
    lines.push('--changesetresponse_x', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', `Content-ID: ${part.id}`, '', `HTTP/1.1 ${part.status} ${REASONS[part.status]}`);
    if (part.error) lines.push('Content-Type: application/json; odata.metadata=minimal', '', JSON.stringify({ error: part.error }));
    else lines.push('');
  }
  lines.push('--changesetresponse_x--', '--batchresponse_x--', '');
  return lines.join('\r\n');
}
const SEARCH_INDEX_RACE = { code: '0x80048d21', message: 'The DELETE statement conflicted with the REFERENCE constraint "AppModule_DVTableSearch_M365AppModuleId". The conflict occurred in database "org", table "dbo.DVTableSearchBase", column \'M365AppModuleId\'. Sql Number: 547' };
const DEADLOCK = { code: '0x80044150', message: ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205' };
const raced = () => ({ statusCode: 400, headers: {}, body: changeSet([{ id: 1, status: 400, error: SEARCH_INDEX_RACE }]) });
const deadlocked = () => ({ statusCode: 500, headers: {}, body: changeSet([{ id: 1, status: 500, error: DEADLOCK }]) });
const deleted = () => ({ statusCode: 200, headers: {}, body: changeSet([{ id: 1, status: 204 }, { id: 2, status: 204 }]) });

const json = (statusCode, body, headers = {}) => ({ statusCode, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

// A transport that models the two-row app for deleteAppCascade, and answers each `$batch` from `script` in turn
// (the last entry repeats). `sleeps` records the client's own back-off waits.
function appOrg(script) {
  const requests = [];
  let batches = 0;
  async function request({ url, method }) {
    const u = new URL(url);
    const where = decodeURIComponent(u.pathname + u.search);
    requests.push({ method, path: where });
    if (method === 'POST' && /\/\$batch$/.test(u.pathname)) {
      const answer = script[Math.min(batches, script.length - 1)];
      batches += 1;
      return typeof answer === 'function' ? answer() : answer;
    }
    const meta = /EntityDefinitions\(LogicalName='([^']+)'\)/.exec(where);
    if (meta) return json(200, { LogicalName: meta[1], EntitySetName: `${meta[1]}s` });
    const linked = appSitemapLinkRows(url, {
      apps: [{ appmoduleid: APP_ID, appmoduleidunique: APP_UNIQUE_ID, componentstate: 0 }],
      components: [{ _appmoduleidunique_value: APP_UNIQUE_ID, objectid: SITEMAP_ID, componenttype: 62 }],
    });
    if (linked !== undefined) return json(200, { value: linked });
    if (/\/appmodules\([^)]+\)/.test(where)) return json(200, { appmoduleid: APP_ID, appmoduleidunique: APP_UNIQUE_ID, uniquename: APP_UNIQUE, name: 'Support Desk', '@odata.etag': 'W/"1001"' }, { etag: 'W/"1001"' });
    if (/\/sitemaps\([^)]+\)/.test(where)) return json(200, { '@odata.etag': 'W/"2002"', sitemapid: SITEMAP_ID }, { etag: 'W/"2002"' });
    if (where.includes('/sitemaps')) return json(200, { value: [{ '@odata.etag': 'W/"2003"', sitemapid: SITEMAP_ID, sitemapnameunique: APP_UNIQUE, sitemapxml: '<SiteMap></SiteMap>' }] });
    return json(200, { value: [] });
  }
  return { request, requests, batchPosts: () => requests.filter((r) => r.method === 'POST' && /\$batch/.test(r.path)).length };
}

async function sdkOver(request, sleeps = []) {
  const { createMakerSdk, createNodeWorkspaceStorage } = require(BUNDLE);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resend-'));
  tempDirs.push(dir);
  const client = createAzHttpClient(ENV, { getToken: () => 'token', request, sleep: async (ms) => { sleeps.push(ms); } });
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(dir), instanceUrl: ENV, httpClient: client });
  await sdk.initWorkspace();
  return sdk;
}

// The bundle waits between its own re-sends with setTimeout (1 s, 2 s, 4 s). Mocked, so a persistent failure
// costs the test no real seconds; the plugin's client waits through the `sleep` it was handed. The loop is bounded
// by wall time, not by turns of the event loop: the local file writes that follow a request take real time, and a
// fixed number of `setImmediate` turns can pass before they finish.
async function settle(t, promise) {
  let state = 'pending';
  let value;
  let error;
  promise.then((v) => { state = 'resolved'; value = v; }, (e) => { state = 'rejected'; error = e; });
  const deadline = Date.now() + 20000;
  while (state === 'pending' && Date.now() < deadline) {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(10000);
  }
  if (state === 'pending') throw new Error('the call never settled');
  if (state === 'rejected') throw error;
  return value;
}
const outcomeOf = (t, promise) => settle(t, promise).then((value) => ({ value }), (error) => ({ error }));
// A typed bundle's write that lost one deadlock: sent once, with no back-off, and not reported as done.
function sentOnce(outcome, sends, sleeps, done) {
  assert.strictEqual(sends, 1, 'a typed SDK\u2019s write is sent once');
  assert.deepStrictEqual(sleeps, []);
  assert.ok(outcome.error || !done(outcome.value), 'the write is not reported as done');
}

// --- an app delete -----------------------------------------------------------------------------------

test('an app delete that races the search-index insert is re-sent by the SDK once, and the client adds nothing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sleeps = [];
  const org = appOrg([raced, deleted]);
  const sdk = await sdkOver(org.request, sleeps);
  const result = await settle(t, sdk.deleteAppCascade(APP_ID, APP_UNIQUE_ID));
  assert.ok(result.success, JSON.stringify(result.failures));
  assert.strictEqual(org.batchPosts(), 2, 'the refused change set and its one re-send');
  assert.deepStrictEqual(sleeps, [], 'the client re-sends neither the race (a 400) nor anything else here');
});

test('a persistent search-index race costs four change sets in all — the SDK\u2019s three re-sends, never four times four', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sleeps = [];
  const org = appOrg([raced]);
  const sdk = await sdkOver(org.request, sleeps);
  await assert.rejects(settle(t, sdk.deleteAppCascade(APP_ID, APP_UNIQUE_ID)));
  assert.strictEqual(org.batchPosts(), 4);
  assert.deepStrictEqual(sleeps, []);
});

test('a deadlock on the same change set is the client\u2019s to re-send: the SDK never sees it, and it is re-sent once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sleeps = [];
  const org = appOrg([deadlocked, deleted]);
  const sdk = await sdkOver(org.request, sleeps);
  const outcome = await outcomeOf(t, sdk.deleteAppCascade(APP_ID, APP_UNIQUE_ID));
  if (TYPED) return sentOnce(outcome, org.batchPosts(), sleeps, (v) => v.success);
  const result = outcome.value;
  assert.ok(result && result.success, outcome.error && outcome.error.stack);
  assert.strictEqual(org.batchPosts(), 2);
  assert.deepStrictEqual(sleeps, [1000], 'the client\u2019s own first back-off, and no SDK wait on top of it');
});

test('a persistent deadlock costs four change sets: the client\u2019s three re-sends, and the SDK adds none', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sleeps = [];
  const org = appOrg([deadlocked]);
  const sdk = await sdkOver(org.request, sleeps);
  await assert.rejects(settle(t, sdk.deleteAppCascade(APP_ID, APP_UNIQUE_ID)));
  assert.strictEqual(org.batchPosts(), TYPED ? 1 : 4);
  assert.deepStrictEqual(sleeps, TYPED ? [] : [1000, 2000, 4000]);
});

test('the two triggers add: a race, then a deadlock, then success is three change sets', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const org = appOrg([raced, deadlocked, deleted]);
  const sdk = await sdkOver(org.request);
  const outcome = await outcomeOf(t, sdk.deleteAppCascade(APP_ID, APP_UNIQUE_ID));
  // On a typed bundle the SDK's race re-send still happens; the deadlock that follows it is the client's to send once.
  assert.strictEqual(org.batchPosts(), TYPED ? 2 : 3);
  if (TYPED) return assert.ok(outcome.error || !outcome.value.success);
  assert.ok(outcome.value && outcome.value.success);
});

// --- a read -----------------------------------------------------------------------------------------

// A read the SDK makes (a record query: the table's EntitySetName, then the rows) and one the plugin makes through `sdk.dataverse`,
// both answered with a deadlock every time: the client's six attempts each, and no layer above it adds one.
function readOrg() {
  const requests = [];
  async function request({ url, method }) {
    const u = new URL(url);
    const where = decodeURIComponent(u.pathname + u.search);
    requests.push({ method, path: where });
    if (/EntityDefinitions\(LogicalName='account'\)/.test(where)) return json(200, { LogicalName: 'account', EntitySetName: 'accounts', PrimaryIdAttribute: 'accountid', PrimaryNameAttribute: 'name' });
    if (/\/accounts/.test(u.pathname)) return json(500, { error: DEADLOCK });
    return json(200, { value: [] });
  }
  return { request, rowReads: () => requests.filter((r) => r.method === 'GET' && /\/accounts/.test(r.path)).length };
}

test('a read that deadlocks every time is sent six times — the client\u2019s bound — whether the SDK or the plugin makes it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const [who, read] of [
    ['the SDK', (sdk) => sdk.queryRecords('account', { select: ['name'] })],
    ['the plugin', (sdk) => sdk.dataverse.get('/accounts?$select=name')],
  ]) {
    const sleeps = [];
    const org = readOrg();
    const sdk = await sdkOver(org.request, sleeps);
    await settle(t, Promise.resolve(read(sdk))).catch(() => undefined);
    assert.strictEqual(org.rowReads(), 6, who);
    assert.strictEqual(sleeps.length, 5, `${who}: the client\u2019s five back-offs, and no other wait`);
  }
});

// --- a create ----------------------------------------------------------------------------------------

// A form create is POSTed to /systemforms. The client re-sends any 5xx on it; the SDK, whose own deadlock re-send is off,
// sends it once per call.
function formOrg(answers) {
  const requests = [];
  let posts = 0;
  async function request({ url, method, body }) {
    const u = new URL(url);
    requests.push({ method, path: u.pathname });
    if (method === 'POST' && /\/systemforms$/.test(u.pathname)) {
      const answer = answers[Math.min(posts, answers.length - 1)];
      posts += 1;
      if (answer === 'deadlock') return json(500, { error: DEADLOCK });
      return { statusCode: 204, headers: { 'odata-entityid': `${ENV}/api/data/v9.0/systemforms(${JSON.parse(body).formid})` }, body: '' };
    }
    return json(200, { value: [] });
  }
  return { request, posts: () => requests.filter((r) => r.method === 'POST').length };
}

const mainForm = { name: 'Account form', entityLogicalName: 'account', formType: 'Main', status: 'Active' };

test('one deadlock on a form create costs one re-send in all: the client\u2019s, not the SDK\u2019s', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sleeps = [];
  const org = formOrg(['deadlock', 'ok']);
  const sdk = await sdkOver(org.request, sleeps);
  const art = await sdk.createArtifact('form', mainForm);
  const outcome = await outcomeOf(t, sdk.pushArtifact('form', art.id));
  if (TYPED) return sentOnce(outcome, org.posts(), sleeps, (v) => v.saved);
  const pushed = outcome.value;
  assert.strictEqual(pushed && pushed.saved, true);
  assert.strictEqual(org.posts(), 2);
  assert.strictEqual(sleeps.length, 1, 'one client back-off; the SDK\u2019s 1 s wait never happened');
});

test('a form create that deadlocks every time is sent six times — the client\u2019s bound — and the SDK adds none', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sleeps = [];
  const org = formOrg(['deadlock']);
  const sdk = await sdkOver(org.request, sleeps);
  const art = await sdk.createArtifact('form', mainForm);
  await settle(t, sdk.pushArtifact('form', art.id)).catch(() => undefined);
  assert.strictEqual(org.posts(), TYPED ? 1 : 6);
  assert.strictEqual(sleeps.length, TYPED ? 0 : 5, 'the client\u2019s five back-offs, and no SDK wait between them');
});

// A view create is POSTed to /savedqueries, after one read of the table's ObjectTypeCode (the grid `object`
// attribute a from-scratch layout lacks). The client re-sends every 5xx on it, as it does a form create; the SDK,
// whose own deadlock re-send is off, sends it once per call.
function viewOrg(answers) {
  const requests = [];
  let posts = 0;
  async function request({ url, method, body }) {
    const u = new URL(url);
    requests.push({ method, path: u.pathname });
    if (method === 'POST' && /\/savedqueries$/.test(u.pathname)) {
      const answer = answers[Math.min(posts, answers.length - 1)];
      posts += 1;
      if (answer === 'deadlock') return json(500, { error: DEADLOCK });
      return { statusCode: 204, headers: { 'odata-entityid': `${ENV}/api/data/v9.0/savedqueries(${JSON.parse(body).savedqueryid})` }, body: '' };
    }
    if (method === 'GET' && /EntityDefinitions\(LogicalName='account'\)/.test(decodeURIComponent(u.pathname))) return json(200, { ObjectTypeCode: 1 });
    return json(200, { value: [] });
  }
  return { request, posts: () => requests.filter((r) => r.method === 'POST').length };
}

// The shape the build's viewDef gives a view.
const activeAccounts = {
  name: 'Active accounts', description: '', entityLogicalName: 'account', queryType: 0, isDefault: false,
  columns: [{ name: 'name', width: 100, order: 0 }],
  filters: { type: 'and', conditions: [{ attribute: 'statecode', operator: 'eq', value: '0' }], groups: [] },
  sort: [],
};

test('one deadlock on a view create costs one re-send in all: the client\u2019s, not the SDK\u2019s', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sleeps = [];
  const org = viewOrg(['deadlock', 'ok']);
  const sdk = await sdkOver(org.request, sleeps);
  const art = await sdk.createArtifact('view', activeAccounts);
  const outcome = await outcomeOf(t, sdk.pushArtifact('view', art.id));
  if (TYPED) return sentOnce(outcome, org.posts(), sleeps, (v) => v.saved);
  const pushed = outcome.value;
  assert.strictEqual(pushed && pushed.saved, true);
  assert.strictEqual(org.posts(), 2);
  assert.strictEqual(sleeps.length, 1, 'one client back-off; the SDK\u2019s 1 s wait never happened');
});

test('a view create that deadlocks every time is sent six times — the client\u2019s bound — and the SDK adds none', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sleeps = [];
  const org = viewOrg(['deadlock']);
  const sdk = await sdkOver(org.request, sleeps);
  const art = await sdk.createArtifact('view', activeAccounts);
  await settle(t, sdk.pushArtifact('view', art.id)).catch(() => undefined);
  assert.strictEqual(org.posts(), TYPED ? 1 : 6);
  assert.strictEqual(sleeps.length, TYPED ? 0 : 5, 'the client\u2019s five back-offs, and no SDK wait between them');
});

// --- a publish ----------------------------------------------------------------------------------------------------
//
// A publish is sent ONCE by the client (host/sdk-http-client.js, `publishOnce`) for every failure but a deadlock victim, which the client
// re-sends 1 s, 2 s and 4 s apart — and no layer above it does: not the SDK's publishXml (its deadlock re-send is off) for a publish the
// SDK makes, nor engine/codec/publish-xml.js (postPublishXml) for one the plugin sends itself. So a deadlock that clears costs one re-send, and one
// that never clears four sends. A publish the customization lock refuses is sent once by every layer.
const WEB_RESOURCE_ID = '88888888-8888-4888-8888-888888888888';
const LOCK = { code: '0x80071151', message: 'Cannot start the requested operation [Publish] because there is another [WorkflowSetState] running at this moment.' };
// A web resource the SDK creates, publishes and reads back: the POST writes the saved content, an accepted PublishXml copies it to the
// published layer, and the plain read by id answers the published one. Each PublishXml is answered from `answers` in turn (the last repeats).
function publishOrg(answers) {
  const requests = [];
  let publishes = 0;
  const row = { saved: undefined, published: undefined };
  async function request({ url, method, body }) {
    const u = new URL(url);
    requests.push({ method, path: decodeURIComponent(u.pathname + u.search) });
    if (method === 'POST' && /\/PublishXml$/.test(u.pathname)) {
      const answer = answers[Math.min(publishes, answers.length - 1)];
      publishes += 1;
      if (answer === 'deadlock') return json(500, { error: DEADLOCK });
      if (answer === 'lock') return json(429, { error: LOCK });
      row.published = row.saved;
      return { statusCode: 204, headers: {}, body: '' };
    }
    if (method === 'POST' && /\/webresourceset$/.test(u.pathname)) {
      row.saved = JSON.parse(body).content;
      return { statusCode: 204, headers: { 'odata-entityid': `${ENV}/api/data/v9.0/webresourceset(${WEB_RESOURCE_ID})` }, body: '' };
    }
    if (method === 'GET' && /\/webresourceset\(/.test(u.pathname)) return row.published === undefined ? json(404, { error: { message: 'Does Not Exist' } }) : json(200, { content: row.published });
    return json(200, { value: [] });
  }
  return { request, publishes: () => publishes };
}
const webResource = { name: 'co_/scripts/form.js', type: 'js', content: 'var Form = {};' };

test('a publish the SDK makes that loses one deadlock is re-sent by the client alone: one re-send in all', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sleeps = [];
  const org = publishOrg(['deadlock', 'ok']);
  const sdk = await sdkOver(org.request, sleeps);
  const outcome = await outcomeOf(t, sdk.createWebResource(webResource));
  if (TYPED) return sentOnce(outcome, org.publishes(), sleeps, () => true);
  const created = outcome.value;
  assert.strictEqual(created && created.id, WEB_RESOURCE_ID);
  assert.strictEqual(org.publishes(), 2, 'the first send and the client\u2019s one re-send');
  assert.deepStrictEqual(sleeps, [1000], 'the client\u2019s first back-off');
});

test('a publish the SDK makes that deadlocks every time is sent four times — the client\u2019s bound — and the SDK adds none', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sleeps = [];
  const org = publishOrg(['deadlock']);
  const sdk = await sdkOver(org.request, sleeps);
  const error = await settle(t, sdk.createWebResource(webResource)).then(() => assert.fail('the publish never landed'), (e) => e);
  assert.strictEqual(error.code, 'WEB_RESOURCE_UNVERIFIED', 'the row exists and its publication is unconfirmed');
  assert.strictEqual(org.publishes(), TYPED ? 1 : 4);
  assert.deepStrictEqual(sleeps, TYPED ? [] : [1000, 2000, 4000]);
});

test('a publish the lock refuses is sent ONCE by the SDK and the client alike, and its refusal is the cause of what the SDK throws', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sleeps = [];
  const org = publishOrg(['lock', 'ok']);
  const sdk = await sdkOver(org.request, sleeps);
  const error = await settle(t, sdk.createWebResource(webResource)).then(() => assert.fail('a refused publish is not success'), (e) => e);
  assert.strictEqual(error.code, 'WEB_RESOURCE_UNVERIFIED');
  assert.strictEqual(error.id, WEB_RESOURCE_ID, 'naming the row that exists');
  assert.deepStrictEqual([error.cause && error.cause.code, error.cause && error.cause.statusCode], ['CONNECTION_ERROR', 429]);
  assert.strictEqual(org.publishes(), 1);
  assert.deepStrictEqual(sleeps, []);
});

test('a publish the plugin sends itself (publishTablesXml, publishAppComponents) is re-sent for a deadlock by the client alone — 1 s, 2 s, 4 s, four sends at most — and sent once when the lock refuses it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { publishTablesXml } = require('../../../../../../plugins/model-apps/engine/managed/table-publish.js');
  const { publishAppComponents } = require('../../../../../../plugins/model-apps/engine/managed/app-components.js');
  for (const [what, answers, sends, waits, ok] of [
    ['one deadlock', ['deadlock', 'ok'], 2, [1000], true],
    ['a deadlock that never clears', ['deadlock'], 4, [1000, 2000, 4000], false],
    ['the lock', ['lock', 'ok'], 1, [], false],
  ]) {
    const clientSleeps = [];
    const org = publishOrg(answers);
    const sdk = await sdkOver(org.request, clientSleeps);
    const outcome = await settle(t, publishTablesXml(sdk.dataverse, ['co_ticket']));
    assert.strictEqual(outcome.ok, ok, `${what}: ${JSON.stringify(outcome)}`);
    assert.strictEqual(org.publishes(), sends, `${what}: the table publish`);
    assert.deepStrictEqual(clientSleeps, waits, `${what}: the client's waits, and no other layer's`);
    if (!ok) assert.match(outcome.reason, answers[0] === 'lock' ? /^PublishXml answered HTTP 429: Cannot start the requested operation \[Publish\]/ : /^PublishXml answered HTTP 500: /, what);
    const app = publishOrg(answers);
    const appSdk = await sdkOver(app.request);
    const published = settle(t, publishAppComponents(appSdk.dataverse, APP_ID));
    if (ok) await published;
    else await assert.rejects(published, (e) => e.code === 'APP_TABLES_NOT_PUBLISHED' && e.statusCode === (answers[0] === 'lock' ? 429 : 500), what);
    assert.strictEqual(app.publishes(), sends, `${what}: the app publish`);
  }
});

// --- the SDK's kind check on a form or dashboard delete ----------------------------------------------

// The SDK deletes a form or dashboard only on the version its session fetched (an unfetched one is refused with
// ARTIFACT_DELETE_NO_ETAG, nothing sent), so the teardown fetches each row first (engine/teardown/guarded.js holdThenDelete).
// That fetch reads the row with its type, and the SDK refuses a row of another kind there, before any delete:
//   GET /systemforms(<id>)/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=…,type,…
// `typeOrg` answers every by-id read of the row with `type` and a version token, and counts the DELETEs.
function typeOrg(type) {
  const requests = [];
  const row = { formid: FORM_ID, type, name: 'Mobile', objecttypecode: 'account', formxml: '<form><tabs/></form>', formjson: null, description: null, '@odata.etag': 'W/"7"' };
  async function request({ url, method, headers }) {
    const u = new URL(url);
    const where = decodeURIComponent(u.pathname + u.search);
    requests.push({ method, path: where, headers: headers || {} });
    if (method === 'GET' && where.includes(`/systemforms(${FORM_ID})`)) return json(200, row, { etag: 'W/"7"' });
    if (method === 'DELETE') return { statusCode: 204, headers: {}, body: '' };
    return json(200, { value: [] });
  }
  return { request, requests, deletes: () => requests.filter((r) => r.method === 'DELETE') };
}

test('a form delete is fetched first — the fetch reads the row\u2019s kind — and then deleted once, on the version it fetched', async () => {
  const org = typeOrg(2);
  const sdk = await sdkOver(org.request);
  const out = await deleteStep(sdk, teardownHandlers(sdk).form, [{ id: FORM_ID, entity: 'account' }]);
  assert.deepStrictEqual([out.deletedIds, out.skipped], [[FORM_ID], []]);
  assert.deepStrictEqual(org.deletes().map((r) => r.headers['If-Match']), ['W/"7"'], 'one DELETE, conditioned on the fetched version');
  const before = org.requests.slice(0, org.requests.indexOf(org.deletes()[0]));
  assert.ok(before.length > 0 && before.every((r) => r.method === 'GET'), 'only reads before it');
  assert.ok(before.some((r) => /RetrieveUnpublished\(\)\?\$select=[^&]*\btype\b/.test(r.path)), 'the row\u2019s kind is read before the delete');
  // The whole exchange, in order: the fetch (an id check, then the row with its kind and version), the delete's own two id
  // checks and its kind read, and the one DELETE on the fetched version. Nothing after it, and nothing sent twice.
  const ROW = `/api/data/v9.0/systemforms(${FORM_ID})`;
  const ID_CHECK = ['GET', `${ROW}?$select=formid`, null];
  assert.deepStrictEqual(org.requests.map((r) => [r.method, r.path, r.headers['If-Match'] || null]), [
    ID_CHECK,
    ['GET', `${ROW}/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid,formxml,name,type,objecttypecode,formpresentation,formactivationstate,uniquename,description,versionnumber`, null],
    ID_CHECK,
    ID_CHECK,
    ['GET', `${ROW}/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=formid,type`, null],
    ['DELETE', ROW, 'W/"7"'],
  ]);
});

test('teardown reports a refused kind with the SDK\u2019s own words, stops at that step, and deletes nothing', async () => {
  // The plugin resolves a form by (table, name, TYPE) and a pinned dashboard by type, so a wrong kind should
  // not reach the SDK; this is the second line, for an id that changed kind or was pinned wrongly. The step
  // must not read it as already gone, and the operator must see which id to correct.
  const org = typeOrg(5);
  const sdk = await sdkOver(org.request);
  // The real SDK (its guarded-delete mark inherited), with the run's own lookups answered without a request.
  const hybrid = Object.assign(Object.create(sdk), {
    resolveArtifact: async () => [],
    queryRecords: async (set) => (set === 'systemform' ? [{ formid: FORM_ID }] : []),
    deleteSolution: async () => {},
  });
  placeInFamilies(hybrid, ['resolveArtifact', 'queryRecords']);
  const spec = {
    solution: { uniqueName: 'Contoso', publisherPrefix: 'co' },
    app: { name: 'Support Desk' },
    entities: [{ schemaName: 'account', primaryAttribute: { schemaName: 'name' }, columns: [], existing: true }],
    forms: [{ entity: 'account', name: 'Mobile', formType: 'Main' }],
  };
  const events = [];
  const result = await runTeardown(spec, { apply: true }, { sdk: hybrid, emit: (e) => events.push(e) });

  assert.strictEqual(result.ok, false);
  const failure = result.errors.find((e) => /^form /.test(e.step));
  assert.ok(failure, JSON.stringify(result.errors));
  assert.match(failure.message, /unresolved: .*Refusing to fetch systemform '4{8}-4{4}-4{4}-4{4}-4{12}' as a form: it is a mobile express form \(type 5\)\. Nothing was read into the workspace\..*the teardown stops here/);
  // The step prints where the operator reads the run. A kept row is now a step that ends "unresolved" (the SDK refuses at the
  // fetch, before any delete, so the step is not a failed delete); the SDK's own words are in the run's errors above, which the
  // command prints. Exactly the form step's start and its unresolved end, and every later step not attempted.
  const formSteps = events.filter((e) => /^form /.test(e.label));
  assert.deepStrictEqual(formSteps.map((e) => [e.status, e.skip || null]), [['start', null], ['skip', 'unresolved']]);
  assert.match(formSteps[1].label, /^form "Mobile" \(account\) \(0 deleted, 1 kept — unresolved: /);
  const later = events.slice(events.indexOf(formSteps[1]) + 1);
  assert.ok(later.length > 0 && later.every((e) => e.status === 'skip' && e.skip === 'not-attempted'), JSON.stringify(later));
  assert.deepStrictEqual(org.deletes(), [], 'no DELETE was sent for the row');
  assert.ok(!(result.deleted.form || []).length);
});

test('a refused kind is never read as "already gone" for dashboards either: no delete, the row kept unresolved in the SDK\u2019s words', async () => {
  const org = typeOrg(2); // a Main form's id, pinned as a dashboard
  const sdk = await sdkOver(org.request);
  const out = await deleteStep(sdk, teardownHandlers(sdk).dashboard, [{ id: FORM_ID, name: 'Operations' }]).then((v) => ({ value: v }), (error) => ({ error }));
  assert.deepStrictEqual([out.value.absentIds, out.value.deletedIds], [[], []], 'not counted gone');
  assert.deepStrictEqual(out.value.skipped.map((s) => [s.reason, s.cause]), [['unresolved', 'check-failed']]);
  assert.match(out.value.skipped[0].detail, /Refusing to fetch systemform '4{8}-4{4}-4{4}-4{4}-4{12}' as a dashboard: it is a Main form \(type 2\)/);
  assert.deepStrictEqual(org.deletes(), []);
});
// --- a row-summary removal ---------------------------------------------------------------------------

// The teardown's aiSummary step calls `removeRowSummary` for each table and treats a failure as best-effort. The
// bundle reads the skill row, then the model it points at and the template that model must be built from, before it
// deletes anything:
//   GET /aiskillconfigs?$select=aiskillconfigid,_aimodel_value&$filter=uniquename eq 'ais_RowSummary_account'&$top=1
//   GET /msdyn_aimodels(<model>)?$select=msdyn_name,_msdyn_templateid_value
//   GET /msdyn_aitemplates?$select=msdyn_aitemplateid&$filter=msdyn_uniquename eq 'GptPowerPrompt'&$top=1
// and then DELETEs the skill row, and the model when it is the one the bundle created. `skill` and `model` script the
// answers to those two DELETEs in turn (the last repeats).
const IN_USE = { code: '0x8004f01f', message: 'Cannot delete the AI model because another component still uses it.' };
// A plugin's wrapping of SQL's own message: HTTP 400, no `Sql Number`.
const WRAPPED_DEADLOCK = { code: '0x80040265', message: 'Exception output:: System.Data.SqlClient.SqlException (0x80131904): Transaction (Process ID 61) was deadlocked on lock resources with another process and has been chosen as the deadlock victim. Rerun the transaction.' };
const ANSWERS = {
  deleted: () => ({ statusCode: 204, headers: {}, body: '' }),
  inUse: () => json(400, { error: IN_USE }),
  wrappedDeadlock: () => json(400, { error: WRAPPED_DEADLOCK }),
  deadlock: () => json(500, { error: DEADLOCK }),
  refused: () => json(400, { error: { code: '0x80040265', message: 'The operation was refused.' } }),
  // A unique-key violation whose SQL text quotes a deadlock's number: the LAST number is 2627, so it is not a deadlock to either layer.
  quotedDeadlock: () => json(400, { error: { code: '0x80040237', message: 'Sql error: Violation of UNIQUE KEY constraint \'ndx_name\'. Cannot insert duplicate key. The duplicate key value is (Sql Number: 1205). CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 2627' } }),
};

function summaryOrg({ skill = ['deleted'], model = ['deleted'] } = {}) {
  const requests = [];
  const sent = { skill: 0, model: 0 };
  const next = (script, key) => {
    const answer = script[Math.min(sent[key], script.length - 1)];
    sent[key] += 1;
    return ANSWERS[answer]();
  };
  async function request({ url, method }) {
    const u = new URL(url);
    const where = decodeURIComponent(u.pathname + u.search);
    requests.push({ method, path: where });
    if (method === 'DELETE' && /\/aiskillconfigs\(/.test(where)) return next(skill, 'skill');
    if (method === 'DELETE' && /\/msdyn_aimodels\(/.test(where)) return next(model, 'model');
    if (method === 'GET' && /\/aiskillconfigs\?/.test(where)) return json(200, { value: [{ aiskillconfigid: SKILL_ID, _aimodel_value: MODEL_ID }] });
    if (method === 'GET' && /\/msdyn_aimodels\(/.test(where)) return json(200, { msdyn_name: 'account row summary', _msdyn_templateid_value: TEMPLATE_ID, _createdby_value: CALLER_ID });
    if (method === 'GET' && /\/WhoAmI/.test(where)) return json(200, { UserId: CALLER_ID });
    if (method === 'GET' && /\/msdyn_aitemplates\?/.test(where)) return json(200, { value: [{ msdyn_aitemplateid: TEMPLATE_ID }] });
    // The read-back after a delete that failed: the row is still there.
    if (method === 'GET' && /\/aiskillconfigs\(/.test(where)) return json(200, { aiskillconfigid: SKILL_ID });
    return json(200, { value: [] });
  }
  const deletes = (kind) => requests.filter((r) => r.method === 'DELETE' && r.path.includes(kind));
  return { request, requests, deletes, skillDeletes: () => deletes('/aiskillconfigs(').length };
}

const removeAccountSummary = (sdk) => sdk.removeRowSummary({ entityLogicalName: 'account' });

test('a row summary is removed skill row first, then its model, each once', async () => {
  const org = summaryOrg();
  const sdk = await sdkOver(org.request);
  await removeAccountSummary(sdk);
  assert.deepStrictEqual(org.requests.filter((r) => r.method === 'DELETE').map((r) => r.path.replace(/^\/api\/data\/v9\.\d\//, '').replace(/\([^)]+\)/, '(id)')),
    ['aiskillconfigs(id)', 'msdyn_aimodels(id)']);
});

test('a model another component still uses is kept, and the removal still succeeds', async () => {
  // The platform refuses to delete a model a component references (HTTP 400, 0x8004f01f). Deleting the skill row first
  // is what lets the table be deleted; the model is shared, so it stays — a removal that threw here would fail the
  // teardown step of every table whose model another component had adopted.
  const org = summaryOrg({ model: ['inUse'] });
  const sdk = await sdkOver(org.request);
  await removeAccountSummary(sdk);
  assert.strictEqual(org.deletes('/aiskillconfigs(').length, 1);
  assert.strictEqual(org.deletes('/msdyn_aimodels(').length, 1, 'the model delete was tried once and its refusal accepted');
  assert.strictEqual(org.requests[org.requests.length - 1].method, 'DELETE', 'nothing is read back: the refusal is the answer');
});

test('a refused skill-row delete is reported, and the model is left alone', async () => {
  const org = summaryOrg({ skill: ['refused'] });
  const sdk = await sdkOver(org.request);
  await assert.rejects(() => removeAccountSummary(sdk), /refused|400/i);
  assert.strictEqual(org.skillDeletes(), 1, 'not a deadlock: neither layer re-sends it');
  assert.deepStrictEqual(org.deletes('/msdyn_aimodels('), [], 'the model is removed only once the skill row is');
});

test('a skill-row delete that loses a deadlock as a 400 is re-sent by the client once, and the SDK adds nothing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sleeps = [];
  const org = summaryOrg({ skill: ['wrappedDeadlock', 'deleted'] });
  const sdk = await sdkOver(org.request, sleeps);
  const outcome = await outcomeOf(t, removeAccountSummary(sdk));
  if (TYPED) return sentOnce(outcome, org.skillDeletes(), sleeps, () => true);
  if (outcome.error) throw outcome.error;
  assert.strictEqual(org.skillDeletes(), 2);
  assert.deepStrictEqual(sleeps, [1000], 'the client\u2019s own first back-off');
});

test('a skill-row delete refused for a unique key whose text quotes 1205 is sent once by both layers: the last SQL number decides', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sleeps = [];
  const org = summaryOrg({ skill: ['quotedDeadlock', 'deleted'] });
  const sdk = await sdkOver(org.request, sleeps);
  await assert.rejects(settle(t, removeAccountSummary(sdk)));
  assert.strictEqual(org.skillDeletes(), 1);
  assert.deepStrictEqual(sleeps, []);
});

test('a skill-row delete that loses a deadlock as a 500 is the client\u2019s to re-send, and it is re-sent once in all', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sleeps = [];
  const org = summaryOrg({ skill: ['deadlock', 'deleted'] });
  const sdk = await sdkOver(org.request, sleeps);
  const outcome = await outcomeOf(t, removeAccountSummary(sdk));
  if (TYPED) return sentOnce(outcome, org.skillDeletes(), sleeps, () => true);
  if (outcome.error) throw outcome.error;
  assert.strictEqual(org.skillDeletes(), 2);
  assert.deepStrictEqual(sleeps, [1000], 'the client\u2019s own first back-off, and no SDK wait on top of it');
});

test('a skill-row delete that deadlocks every time is sent four times — the client\u2019s bound — and the SDK adds none', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sleeps = [];
  const org = summaryOrg({ skill: ['deadlock'] });
  const sdk = await sdkOver(org.request, sleeps);
  await assert.rejects(settle(t, removeAccountSummary(sdk)));
  assert.strictEqual(org.skillDeletes(), TYPED ? 1 : 4);
  assert.deepStrictEqual(sleeps, TYPED ? [] : [1000, 2000, 4000]);
  assert.deepStrictEqual(org.deletes('/msdyn_aimodels('), [], 'the model is never touched while the skill row stands');
});
