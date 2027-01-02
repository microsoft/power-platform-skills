'use strict'; // @test area=teardown layer=root kind=behaviour
// REAL-BUNDLE contract tests for app deletion (teardown's primary destructive step).
//
// An app is TWO rows: an `appmodule` and a `sitemaps` row, with no server-side cascade. Its CURRENT
// appmoduleidunique layer links type-62 appmodulecomponents to the sitemap; only an absent component
// permits a safe same-name fallback. A component-linked sitemap may legitimately have another name.
// Deleting just the appmodule strands the sitemap forever AND, because `sitemapnameunique` is
// unique-constrained, permanently BURNS that unique name: a later build of an app with the same
// name fails with "The name <x> is already in use by an existing site map", which the user cannot
// act on. `teardown-model-app.js` drives this entirely through the vendored SDK's
// `deleteAppCascade`, and every other teardown test uses a hand-written mock — so a re-vendored
// SDK that regressed this would leave those tests green while teardown silently burned names.
//
// The SDK now deletes both rows in ONE atomic OData `$batch` change set, so it requires an
// `HttpClient.postRaw` and refuses (APP_DELETE_NOT_ATOMIC) without one. It also fails closed on
// every read it cannot trust: the app must carry an ETag and the sitemap's by-id read must return its
// ROW token (so each DELETE can be conditional on the row actually inspected). Shared or changed links
// are refused; a name-fallback candidate must still carry the app's name.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

const BUNDLE = path.resolve(PLUGIN_ROOT, 'scripts', 'host', 'sdk-bundle.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { appSitemapLinkRows } = require('../helpers/app-sitemap-link-rows.js');

const APP_ID = '11111111-1111-1111-1111-111111111111';
const APP_UNIQUE_ID = '22222222-2222-2222-2222-222222222222';
const SITEMAP_ID = '33333333-3333-3333-3333-333333333333';
const APP_UNIQUE = 'co_supportdesk';

const tempDirs = [];
test.after(() => { for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true }); });

/**
 * Build the multipart/mixed response Dataverse returns for a `$batch` change set.
 *
 * Correlation is by `Content-ID`, which Dataverse echoes; the change-set BOUNDARY is not echoed —
 * the server mints its own and announces it in the nested `Content-Type` header — so this mints a
 * fresh one too rather than reusing the request's. `statusFor` lets a test fail one operation.
 *
 *   --batchresponse_x
 *   Content-Type: multipart/mixed; boundary=changesetresponse_x
 *
 *   --changesetresponse_x
 *   Content-Type: application/http
 *   Content-ID: 1
 *
 *   HTTP/1.1 204 No Content
 *   ...
 *   --changesetresponse_x--
 *   --batchresponse_x--
 */
function batchResponseFor(requestBody, statusFor = () => 204) {
  const ids = [...String(requestBody).matchAll(/^Content-ID:\s*(\S+)/gim)].map((m) => m[1]);
  const lines = ['--batchresponse_x', 'Content-Type: multipart/mixed; boundary=changesetresponse_x', ''];
  for (const id of ids) {
    const status = statusFor(id);
    lines.push(
      '--changesetresponse_x',
      'Content-Type: application/http',
      'Content-Transfer-Encoding: binary',
      `Content-ID: ${id}`,
      '',
      `HTTP/1.1 ${status} ${status === 204 ? 'No Content' : 'Error'}`,
      ''
    );
  }
  lines.push('--changesetresponse_x--', '--batchresponse_x--', '');
  return lines.join('\r\n');
}

/** The rows a fake Dataverse hands back, shared by the injected-client and real-transport fakes. */
function appRow(opts = {}) {
  const row = { appmoduleid: APP_ID, appmoduleidunique: APP_UNIQUE_ID, componentstate: 0, uniquename: APP_UNIQUE, name: 'Support Desk' };
  if (!opts.noAppEtag) row['@odata.etag'] = 'W/"1001"';
  return row;
}
// A sitemap has TWO concurrency tokens, and only one of them is valid on a write. The unpublished-
// aware collection read carries a CONTENT token for the authored layer, which runs ahead of the row
// version while an edit is unpublished; Dataverse validates `If-Match` against the ROW version, which
// a plain by-id GET returns. Sending the content token made every delete of an app with a pending
// sitemap edit answer 412. Clean, the two are equal — so they differ here by default, and a delete
// carrying the wrong one is visible.
const SITEMAP_ROW_ETAG = 'W/"2002"';
const SITEMAP_CONTENT_ETAG = 'W/"2003"';
function sitemapRow(opts = {}) {
  return {
    '@odata.etag': SITEMAP_CONTENT_ETAG,
    sitemapid: SITEMAP_ID,
    sitemapnameunique: opts.foreignSitemap ? 'co_someotherapp' : APP_UNIQUE,
    sitemapxml: '<SiteMap></SiteMap>',
  };
}
// A by-id GET answers with the single ROW, not a collection, and carries its token twice — as the
// `ETag` response header and as `@odata.etag` in the body:
//   GET /sitemaps(<id>)?$select=sitemapid
//   200  ETag: W/"2002"   { "@odata.etag": "W/\"2002\"", "sitemapid": "<id>" }
// Node delivers header names lower-cased, so the fake does too.
function sitemapByIdResponse(opts = {}) {
  if (opts.noSitemapRowEtag) return { headers: {}, body: { sitemapid: SITEMAP_ID } };
  return { headers: { etag: SITEMAP_ROW_ETAG }, body: { '@odata.etag': SITEMAP_ROW_ETAG, sitemapid: SITEMAP_ID } };
}
const SITEMAP_BY_ID = /\/sitemaps\([^)]+\)/;

function linkRows(url, opts = {}) {
  return appSitemapLinkRows(url, {
    apps: [appRow(opts)],
    components: opts.noSitemap || opts.foreignSitemap ? [] : [{
      _appmoduleidunique_value: APP_UNIQUE_ID, objectid: SITEMAP_ID, componenttype: 62,
    }],
  });
}

/**
 * A real SDK over a fake Dataverse that models the two-row app. `opts`:
 *   appReadStatus       - HTTP status for GET /appmodules(<id>)  (models a transient read failure)
 *   sitemapLookupStatus - HTTP status for the sitemaps lookup
 *   noSitemap           - the app owns no sitemap row
 *   noAppEtag           - the app read returns no ETag (delete cannot be made conditional)
 *   noSitemapRowEtag    - the sitemap's by-id read returns no ETag
 *   foreignSitemap      - the sitemap no longer carries this app's unique name
 *   omitPostRaw         - the injected HttpClient does not support atomic $batch
 *   batchStatusFor      - per-Content-ID status override for the batch response
 *   batchBody           - replace the batch response body entirely (models an unparseable answer)
 */
async function freshSdk(opts = {}) {
  const { createMakerSdk, createNodeWorkspaceStorage } = require(BUNDLE);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appdel-'));
  tempDirs.push(dir);
  const calls = [];
  const httpClient = {
    get: async (url) => {
      calls.push({ method: 'GET', url });
      // Entity-set name resolution: `queryRecords` resolves a LOGICAL name to its entity set via
      // metadata before querying, so this must answer or every cascade lookup fails as an invalid
      // argument. e.g. /EntityDefinitions(LogicalName='appmodulecomponent')?$select=EntitySetName
      const meta = /EntityDefinitions\(LogicalName='([^']+)'\)/.exec(url);
      if (meta) return { status: 200, headers: {}, body: { LogicalName: meta[1], EntitySetName: `${meta[1]}s` } };
      const linked = linkRows(url, opts);
      if (linked !== undefined) return { status: 200, headers: {}, body: { value: linked } };
      // By-id app retrieve supplies the name-fallback identity and the conditional delete's ETag.
      if (/\/appmodules\([^)]+\)/.test(url)) {
        const status = opts.appReadStatus || 200;
        if (status !== 200) return { status, headers: {}, body: null };
        return { status, headers: {}, body: appRow(opts) };
      }
      // By-id sitemap read — the source of the ROW token the conditional delete is issued against.
      // Must precede the collection branch below, which would otherwise answer it in the wrong shape.
      if (SITEMAP_BY_ID.test(url)) {
        const status = opts.sitemapLookupStatus || 200;
        if (status !== 200) return { status, headers: {}, body: null };
        return { status, ...sitemapByIdResponse(opts) };
      }
      // Sitemaps are read UNPUBLISHED (RetrieveUnpublishedMultiple) so a newly authored sitemap is
      // visible before its app is published.
      if (url.includes('/sitemaps')) {
        const status = opts.sitemapLookupStatus || 200;
        if (status !== 200) return { status, headers: {}, body: null };
        return { status, headers: {}, body: { value: opts.noSitemap ? [] : [sitemapRow(opts)] } };
      }
      // Cascade component / generative-page lookups: nothing extra to clean up here.
      return { status: 200, headers: {}, body: { value: [] } };
    },
    post: async (url, body) => { calls.push({ method: 'POST', url, body }); return { status: 204, headers: {}, body: {} }; },
    patch: async () => ({ status: 204, headers: {}, body: {} }),
    delete: async (url) => { calls.push({ method: 'DELETE', url }); return { status: 204, headers: {}, body: {} }; },
    put: async () => ({ status: 204, headers: {}, body: {} }),
  };
  if (!opts.omitPostRaw) {
    httpClient.postRaw = async (url, body) => {
      calls.push({ method: 'POST_RAW', url, body });
      const respBody = opts.batchBody !== undefined ? opts.batchBody : batchResponseFor(body, opts.batchStatusFor);
      return { status: 200, headers: {}, body: respBody };
    };
  }
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(dir), instanceUrl: 'https://example.crm.dynamics.com', httpClient });
  await sdk.initWorkspace();
  return { sdk, calls };
}

const deletes = (calls) => calls.filter((c) => c.method === 'DELETE').map((c) => c.url);
const batches = (calls) => calls.filter((c) => c.method === 'POST_RAW');
/** Every row the delete actually targeted, whether via a $batch change set or a bare DELETE. */
function deletedPaths(calls) {
  const urls = deletes(calls);
  for (const b of batches(calls)) {
    for (const m of String(b.body).matchAll(/^DELETE\s+(\S+)/gim)) urls.push(m[1]);
  }
  return urls;
}

test('REAL BUNDLE: deleting an app also deletes its sitemap row (the unique name is not burned)', async () => {
  const { sdk, calls } = await freshSdk();
  const r = await sdk.deleteAppCascade(APP_ID, APP_UNIQUE_ID);
  const urls = deletedPaths(calls);
  assert.ok(urls.some((u) => u.includes(`/appmodules(${APP_ID})`)), `app not deleted: ${JSON.stringify(urls)}`);
  assert.ok(urls.some((u) => u.includes(SITEMAP_ID)), `sitemap not deleted: ${JSON.stringify(urls)}`);
  assert.ok(r.success, `cascade reported failure: ${JSON.stringify(r.failures)}`);
});

test('REAL BUNDLE: both rows are deleted in ONE atomic $batch change set, never as two calls', async () => {
  // The whole point of the atomic path: two sequential DELETEs can strand the sitemap if the
  // process dies (or the second call fails) between them, which burns the unique name forever.
  const { sdk, calls } = await freshSdk();
  await sdk.deleteAppCascade(APP_ID, APP_UNIQUE_ID);
  const b = batches(calls);
  assert.strictEqual(b.length, 1, `expected exactly one $batch, got ${b.length}`);
  assert.match(b[0].url, /\/\$batch$/, 'the atomic write must go to the OData $batch endpoint');
  const targets = [...String(b[0].body).matchAll(/^DELETE\s+(\S+)/gim)].map((m) => m[1]);
  assert.strictEqual(targets.length, 2, `both rows must be in the SAME change set: ${JSON.stringify(targets)}`);
  assert.ok(targets.some((u) => u.includes(`/appmodules(${APP_ID})`)));
  assert.ok(targets.some((u) => u.includes(SITEMAP_ID)));
  assert.ok(
    !deletes(calls).some((u) => u.includes('/appmodules(') || u.includes(SITEMAP_ID)),
    'neither row may ALSO be deleted by a bare, non-atomic DELETE'
  );
});

test('REAL BUNDLE: the sitemap is resolved BEFORE the app delete, never after', async () => {
  // Afterwards the app's layer/component link is unrecoverable: read first, then destroy.
  const { sdk, calls } = await freshSdk();
  await sdk.deleteAppCascade(APP_ID, APP_UNIQUE_ID);
  const sitemapLookup = calls.findIndex((c) => c.method === 'GET' && c.url.includes('/sitemaps'));
  const appDelete = calls.findIndex(
    (c) => (c.method === 'POST_RAW' && /\/appmodules\(/.test(String(c.body))) || (c.method === 'DELETE' && c.url.includes('/appmodules('))
  );
  assert.ok(sitemapLookup > -1, 'the sitemap must be looked up');
  assert.ok(appDelete > -1, 'the app must be deleted');
  assert.ok(sitemapLookup < appDelete, 'the sitemap lookup must precede the app delete');
});

test('REAL BUNDLE: an INCONCLUSIVE sitemap lookup refuses to delete the app (fails CLOSED)', async () => {
  // The dangerous case: the lookup fails transiently. Deleting anyway strands the sitemap and burns
  // the name permanently, so the delete must not run on a guess. Teardown surfaces the rejection.
  for (const opts of [{ appReadStatus: 503 }, { sitemapLookupStatus: 503 }]) {
    const { sdk, calls } = await freshSdk(opts);
    await assert.rejects(() => sdk.deleteAppCascade(APP_ID, APP_UNIQUE_ID), `expected a rejection for ${JSON.stringify(opts)}`);
    assert.ok(
      !deletedPaths(calls).some((u) => u.includes('/appmodules(')),
      `the app must NOT be deleted when the sitemap is unresolved: ${JSON.stringify(opts)}`
    );
  }
});

test("REAL BUNDLE: a NAME-FALLBACK candidate renamed after lookup is NOT deleted", async () => {
  // No component links this fixture, so the fallback name must survive the subsequent by-id read.
  // A valid type-62 link with a different name is a separate, supported identity.
  const { sdk, calls } = await freshSdk({ foreignSitemap: true });
  await assert.rejects(() => sdk.deleteAppCascade(APP_ID, APP_UNIQUE_ID), /no longer this app|APP_SITEMAP_UNRESOLVED/);
  assert.strictEqual(deletedPaths(calls).length, 0, 'nothing may be deleted when ownership cannot be proven');
});

test('REAL BUNDLE: an app read with no ETag refuses to delete (the DELETE cannot be made conditional)', async () => {
  // Without an If-Match the delete is unconditional, so a row renamed or re-pointed between the
  // read and the delete would be destroyed anyway. Refuse instead.
  const { sdk, calls } = await freshSdk({ noAppEtag: true, noSitemap: true });
  await assert.rejects(() => sdk.deleteAppCascade(APP_ID, APP_UNIQUE_ID), /ETag|APP_SITEMAP_UNRESOLVED/);
  assert.strictEqual(deletedPaths(calls).length, 0, 'nothing may be deleted without a concurrency token');
});

/** The `If-Match` each DELETE in a $batch change set carries, keyed by the path it targets. */
function batchIfMatch(body) {
  const out = {};
  for (const part of String(body).split(/^--changeset_\S*/m)) {
    const target = /^DELETE\s+(\S+)/im.exec(part);
    if (target) out[target[1]] = (/^If-Match:\s*(.+?)\s*$/im.exec(part) || [])[1] || null;
  }
  return out;
}

test("REAL BUNDLE: the sitemap delete is conditioned on its ROW token, never the unpublished read's content token", async () => {
  // Teardown of an app whose sitemap carries an unpublished edit — a build that halted between its
  // sitemap push and the publish leaves exactly that — answered 412 on every attempt while the
  // delete carried the content token, so the app could not be torn down at all.
  const { sdk, calls } = await freshSdk();
  await sdk.deleteAppCascade(APP_ID, APP_UNIQUE_ID);
  const [batch] = batches(calls);
  assert.ok(batch, 'the atomic delete must be issued');
  const ifMatch = batchIfMatch(batch.body);
  const sitemapTarget = Object.keys(ifMatch).find((u) => u.includes(SITEMAP_ID));
  assert.ok(sitemapTarget, `the sitemap must be in the change set: ${JSON.stringify(ifMatch)}`);
  assert.strictEqual(ifMatch[sitemapTarget], SITEMAP_ROW_ETAG, `the sitemap DELETE must carry the ROW token; got ${JSON.stringify(ifMatch)}`);
  const appTarget = Object.keys(ifMatch).find((u) => u.includes(`/appmodules(${APP_ID})`));
  assert.strictEqual(ifMatch[appTarget], 'W/"1001"', 'the app DELETE stays conditional on the app row it read');
});

test('REAL BUNDLE: a sitemap by-id read with no ETag refuses to delete (fails CLOSED)', async () => {
  const { sdk, calls } = await freshSdk({ noSitemapRowEtag: true });
  await assert.rejects(() => sdk.deleteAppCascade(APP_ID, APP_UNIQUE_ID), /ETag|APP_SITEMAP_UNRESOLVED/);
  assert.strictEqual(deletedPaths(calls).length, 0, 'an unconditional delete of either row must never be issued');
});

test('REAL BUNDLE: an HttpClient without postRaw REFUSES the delete rather than doing it non-atomically', async () => {
  // This is why host/sdk-http-client.js must implement postRaw: the SDK does NOT silently degrade
  // to two sequential deletes. A plugin transport missing postRaw breaks teardown outright.
  const { sdk, calls } = await freshSdk({ omitPostRaw: true });
  await assert.rejects(() => sdk.deleteAppCascade(APP_ID, APP_UNIQUE_ID), /APP_DELETE_NOT_ATOMIC|atomic/);
  assert.strictEqual(deletedPaths(calls).length, 0, 'a non-atomic fallback delete must never happen');
});

test('REAL BUNDLE: a failed operation INSIDE the change set is not reported as a successful delete', async () => {
  // The batch envelope can return 200 while an embedded operation failed; reading only the outer
  // status would report a delete that never happened.
  const { sdk } = await freshSdk({ batchStatusFor: (id) => (id === '2' ? 400 : 204) });
  await assert.rejects(() => sdk.deleteAppCascade(APP_ID, APP_UNIQUE_ID));
});

test('REAL BUNDLE: an unparseable batch response is treated as UNKNOWN, not as success', async () => {
  // A 200 with a body that is not a multipart envelope proves nothing about what the server did.
  const { sdk } = await freshSdk({ batchBody: 'OK' });
  await assert.rejects(() => sdk.deleteAppCascade(APP_ID, APP_UNIQUE_ID));
});

test('REAL BUNDLE: an app that owns no sitemap still deletes cleanly', async () => {
  const { sdk, calls } = await freshSdk({ noSitemap: true });
  const r = await sdk.deleteAppCascade(APP_ID, APP_UNIQUE_ID);
  assert.ok(deletedPaths(calls).some((u) => u.includes(`/appmodules(${APP_ID})`)), 'the app is still deleted');
  assert.ok(r.success, `cascade reported failure: ${JSON.stringify(r.failures)}`);
  assert.ok(!(r.deleted || []).some((d) => d.type === 'sitemap'), 'no phantom sitemap is reported');
});

// --- the PLUGIN's own transport, end to end -------------------------------------------------
// The tests above inject a hand-written postRaw. This one drives the REAL createAzHttpClient the
// plugin ships, so a transport bug (re-serializing the payload, JSON-parsing the response, or
// dropping the boundary Content-Type) fails HERE instead of live during a teardown.
test('REAL BUNDLE + REAL TRANSPORT: the plugin HttpClient satisfies the SDK atomic-delete contract', async () => {
  const { createMakerSdk, createNodeWorkspaceStorage } = require(BUNDLE);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appdel-'));
  tempDirs.push(dir);
  const wire = [];
  // Speaks HTTP at the wire level: the SDK's URLs in, raw response strings out.
  const request = async ({ url, method, body, headers }) => {
    wire.push({ url, method, body, headers });
    const meta = /EntityDefinitions\(LogicalName='([^']+)'\)/.exec(url);
    if (meta) return { statusCode: 200, headers: {}, body: JSON.stringify({ LogicalName: meta[1], EntitySetName: `${meta[1]}s` }) };
    const linked = linkRows(url);
    if (linked !== undefined) return { statusCode: 200, headers: {}, body: JSON.stringify({ value: linked }) };
    if (/\/\$batch$/.test(url)) return { statusCode: 200, headers: {}, body: batchResponseFor(body) };
    if (/\/appmodules\([^)]+\)/.test(url)) return { statusCode: 200, headers: {}, body: JSON.stringify(appRow()) };
    // The row token travels ONLY in the response header here (real Dataverse also puts it in the
    // body), so a transport that dropped or mangled response headers fails this test instead of
    // teardown refusing every app with APP_SITEMAP_UNRESOLVED.
    if (SITEMAP_BY_ID.test(url)) return { statusCode: 200, headers: { etag: SITEMAP_ROW_ETAG }, body: JSON.stringify({ sitemapid: SITEMAP_ID }) };
    if (url.includes('/sitemaps')) return { statusCode: 200, headers: {}, body: JSON.stringify({ value: [sitemapRow()] }) };
    return { statusCode: 200, headers: {}, body: JSON.stringify({ value: [] }) };
  };
  const httpClient = createAzHttpClient('https://example.crm.dynamics.com', { getToken: () => 'TOK', request });
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(dir), instanceUrl: 'https://example.crm.dynamics.com', httpClient });
  await sdk.initWorkspace();

  const r = await sdk.deleteAppCascade(APP_ID, APP_UNIQUE_ID);
  assert.ok(r.success, `cascade reported failure: ${JSON.stringify(r.failures)}`);
  const batch = wire.find((w) => /\/\$batch$/.test(w.url));
  assert.ok(batch, 'the atomic delete must reach the $batch endpoint through the real transport');
  assert.match(batch.headers['Content-Type'], /^multipart\/mixed;\s*boundary=/, 'the boundary Content-Type must survive the transport');
  assert.ok(batch.body.startsWith('--batch_'), 'the multipart payload must be sent verbatim, not JSON-serialized');
  assert.strictEqual([...String(batch.body).matchAll(/^DELETE\s+/gim)].length, 2, 'both rows travel in one change set');
  const sitemapIfMatch = Object.entries(batchIfMatch(batch.body)).find(([u]) => u.includes(SITEMAP_ID));
  assert.strictEqual(sitemapIfMatch && sitemapIfMatch[1], SITEMAP_ROW_ETAG,
    'the header-borne row token must reach the SDK through the real transport');
});

// Measured live: a teardown's app delete — this change set — lost a SQL deadlock, and the whole teardown
// stopped with nothing removed. The answer below is the captured one: HTTP 500 for the batch, and only the
// failing operation answered inside it. After 35 such answers the app was whole each time and the same delete, sent again, removed it
// (engine/transport/http-client.js, MEASURED): so the client sends it again, up to three times, although the typed SDK marks each of its
// writes to be sent once (engine/transport/answer-evidence.js writesOnce). One that never clears is reported as it came.
for (const [deadlocks, waits] of [[1, [3000]], [3, [3000, 6000, 12000]], [Infinity, [3000, 6000, 12000]]]) test(`REAL BUNDLE + REAL TRANSPORT: an app delete whose change set loses ${deadlocks === Infinity ? 'every' : deadlocks} SQL deadlock(s) is sent again, four times at most`, async () => {
  const { createMakerSdk, createNodeWorkspaceStorage } = require(BUNDLE);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appdel-'));
  tempDirs.push(dir);
  const batches = [];
  const slept = [];
  const deadlocked = [
    '--batchresponse_x', 'Content-Type: multipart/mixed; boundary=changesetresponse_x', '',
    '--changesetresponse_x', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', 'Content-ID: 1', '',
    'HTTP/1.1 500 Internal Server Error', 'Content-Type: application/json; odata.metadata=minimal; odata.streaming=true', 'OData-Version: 4.0', '',
    JSON.stringify({ error: { code: '0x80044150', message: ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205' } }),
    '--changesetresponse_x--', '--batchresponse_x--', '',
  ].join('\r\n');
  const request = async ({ url, body }) => {
    const meta = /EntityDefinitions\(LogicalName='([^']+)'\)/.exec(url);
    if (meta) return { statusCode: 200, headers: {}, body: JSON.stringify({ LogicalName: meta[1], EntitySetName: `${meta[1]}s` }) };
    const linked = linkRows(url);
    if (linked !== undefined) return { statusCode: 200, headers: {}, body: JSON.stringify({ value: linked }) };
    if (/\/\$batch$/.test(url)) {
      batches.push(body);
      return batches.length <= deadlocks ? { statusCode: 500, headers: { 'content-type': 'multipart/mixed; boundary=batchresponse_x' }, body: deadlocked } : { statusCode: 200, headers: {}, body: batchResponseFor(body) };
    }
    if (/\/appmodules\([^)]+\)/.test(url)) return { statusCode: 200, headers: {}, body: JSON.stringify(appRow()) };
    if (SITEMAP_BY_ID.test(url)) return { statusCode: 200, headers: { etag: SITEMAP_ROW_ETAG }, body: JSON.stringify({ sitemapid: SITEMAP_ID }) };
    if (url.includes('/sitemaps')) return { statusCode: 200, headers: {}, body: JSON.stringify({ value: [sitemapRow()] }) };
    return { statusCode: 200, headers: {}, body: JSON.stringify({ value: [] }) };
  };
  const httpClient = createAzHttpClient('https://example.crm.dynamics.com', { getToken: () => 'TOK', request, sleep: async (ms) => { slept.push(ms); } });
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(dir), instanceUrl: 'https://example.crm.dynamics.com', httpClient });
  await sdk.initWorkspace();

  let error = null;
  const r = await sdk.deleteAppCascade(APP_ID, APP_UNIQUE_ID).catch((e) => { error = e; });
  if (deadlocks === Infinity) {
    assert.ok(error, 'the deadlock is reported, not swallowed');
    assert.strictEqual(error.statusCode, 500);
    assert.match(String(error.message), /Sql Number: 1205/);
  } else assert.ok(r && r.success, error && error.stack);
  assert.strictEqual(batches.length, waits.length + 1);
  assert.strictEqual(new Set(batches).size, 1, 'the same change set, byte for byte');
  assert.deepStrictEqual(slept, waits);
});

// Two 429 shapes. The whole batch refused by the service protection limits with a `Retry-After` is the one
// documented answer to a request the service did not start, so it is sent again after that wait. A change set
// whose one answered operation is the customization lock's 429 (the lock the platform holds right after a
// table delete) proves no such thing — measured live, a lock 429 does not show the request did not run — so
// the SDK's one write is not sent again (engine/transport/answer-evidence.js writesOnce) and the delete fails.
for (const [shape, resent, refusal] of [
  ['the whole request refused (service protection)', true, { statusCode: 429, headers: { 'retry-after': '3' }, body: JSON.stringify({ error: { code: '0x80072322', message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } }) }],
  ['its change set refused (customization lock)', false, { statusCode: 429, headers: {}, body: [
    '--batchresponse_y', 'Content-Type: multipart/mixed; boundary=changesetresponse_y', '',
    '--changesetresponse_y', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', 'Content-ID: 1', '',
    'HTTP/1.1 429 Too Many Requests', 'Content-Type: application/json; odata.metadata=minimal', 'OData-Version: 4.0', '',
    JSON.stringify({ error: { code: '0x80071151', message: 'Cannot start the requested operation [Delete] because there is another [EntityCustomization] running at this moment.' } }),
    '--changesetresponse_y--', '--batchresponse_y--', '',
  ].join('\r\n') }],
]) {
  test(`REAL BUNDLE + REAL TRANSPORT: an app delete refused with 429 — ${shape} — ${resent ? 'is re-sent and succeeds' : 'is sent once and reported as failed'}`, async () => {
    const { createMakerSdk, createNodeWorkspaceStorage } = require(BUNDLE);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'appdel-'));
    tempDirs.push(dir);
    const batches = [];
    const slept = [];
    const request = async ({ url, body }) => {
      const meta = /EntityDefinitions\(LogicalName='([^']+)'\)/.exec(url);
      if (meta) return { statusCode: 200, headers: {}, body: JSON.stringify({ LogicalName: meta[1], EntitySetName: `${meta[1]}s` }) };
      const linked = linkRows(url);
      if (linked !== undefined) return { statusCode: 200, headers: {}, body: JSON.stringify({ value: linked }) };
      if (/\/\$batch$/.test(url)) {
        batches.push(body);
        return batches.length === 1 ? refusal : { statusCode: 200, headers: {}, body: batchResponseFor(body) };
      }
      if (/\/appmodules\([^)]+\)/.test(url)) return { statusCode: 200, headers: {}, body: JSON.stringify(appRow()) };
      if (SITEMAP_BY_ID.test(url)) return { statusCode: 200, headers: { etag: SITEMAP_ROW_ETAG }, body: JSON.stringify({ sitemapid: SITEMAP_ID }) };
      if (url.includes('/sitemaps')) return { statusCode: 200, headers: {}, body: JSON.stringify({ value: [sitemapRow()] }) };
      return { statusCode: 200, headers: {}, body: JSON.stringify({ value: [] }) };
    };
    const httpClient = createAzHttpClient('https://example.crm.dynamics.com', { getToken: () => 'TOK', request, random: () => 0, sleep: async (ms) => { slept.push(ms); } });
    const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(dir), instanceUrl: 'https://example.crm.dynamics.com', httpClient });
    await sdk.initWorkspace();

    if (!resent) {
      let error = null;
      try { await sdk.deleteAppCascade(APP_ID, APP_UNIQUE_ID); } catch (e) { error = e; }
      assert.ok(error, 'the lock is reported, not swallowed');
      assert.strictEqual(error.statusCode, 429);
      assert.strictEqual(batches.length, 1, 'the refused change set is not sent again');
      assert.deepStrictEqual(slept, []);
      return;
    }
    const r = await sdk.deleteAppCascade(APP_ID, APP_UNIQUE_ID);
    assert.ok(r.success, `cascade reported failure: ${JSON.stringify(r.failures)}`);
    assert.strictEqual(batches.length, 2, 'the refused change set was sent once more');
    assert.strictEqual(batches[1], batches[0], 'the same change set, byte for byte');
    assert.deepStrictEqual(slept, [3000], 'the wait Retry-After asks for');
  });
}

// Measured live, in two teardowns: the solution delete that ends a teardown was refused with
// `[Uninstall] … another [EntityCustomization] running … Please try again later`, and both finished with the
// solution left behind. The same answer, through the real SDK's deleteSolution and the plugin transport. The SDK's
// delete is one write it sends once (engine/transport/answer-evidence.js writesOnce): the lock's 429 asks no wait and
// does not prove the delete did not run, so it is reported after one send; only the service protection limits' 429
// with a `Retry-After` is waited out and sent again.
test('REAL BUNDLE + REAL TRANSPORT: a solution delete refused by the customization lock is reported after one send; one throttled by service protection is re-sent', async () => {
  const { createMakerSdk, createNodeWorkspaceStorage } = require(BUNDLE);
  const SOLUTION_ID = '44444444-4444-4444-4444-444444444444';
  const refused = { statusCode: 429, headers: {}, body: JSON.stringify({ error: { code: '0x80071151', message: 'Cannot start the requested operation [Uninstall] because there is another [EntityCustomization] running at this moment. Use Solution History for more details. -- The solution installation or removal failed due to the installation or removal of another solution at the same time. Please try again later.' } }) };
  const run = async (answers) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'soldel-'));
    tempDirs.push(dir);
    const deletes = [];
    const request = async ({ url, method }) => {
      if (method === 'DELETE') { deletes.push(url); return answers(deletes.length); }
      return { statusCode: 200, headers: {}, body: JSON.stringify({ value: [] }) };
    };
    const httpClient = createAzHttpClient('https://example.crm.dynamics.com', { getToken: () => 'TOK', request, sleep: async () => {} });
    const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(dir), instanceUrl: 'https://example.crm.dynamics.com', httpClient });
    await sdk.initWorkspace();
    let error = null;
    try { await sdk.deleteSolution(SOLUTION_ID); } catch (e) { error = e; }
    return { deletes, error };
  };

  const throttled = { statusCode: 429, headers: { 'retry-after': '1' }, body: JSON.stringify({ error: { code: '0x80072322', message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } }) };
  const recovered = await run((n) => (n <= 2 ? throttled : { statusCode: 204, headers: {}, body: '' }));
  assert.strictEqual(recovered.error, null, recovered.error && recovered.error.message);
  assert.strictEqual(recovered.deletes.length, 3, 'two refusals, then the delete that ran');
  assert.ok(recovered.deletes.every((u) => u.includes(`solutions(${SOLUTION_ID})`)));

  const locked = await run(() => refused);
  assert.ok(locked.error, 'the lock is reported, not swallowed');
  assert.match(String(locked.error.message), /429|EntityCustomization/);
  assert.strictEqual(locked.deletes.length, 1, 'the lock refusal is not sent again');
});
