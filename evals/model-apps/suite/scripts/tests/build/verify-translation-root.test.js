'use strict'; // @test area=build layer=root kind=behaviour
// The inline verify's translation reads on the engine route, over a production-composed build root (the witness host) and its real
// post lease: the captions are read only through the run's own translation export reader. A root that reserved none leaves them
// unverified and exports nothing through the lease's provision SDK; and a verify that reads no translation asks for no credential,
// whichever reservations the root made. Today's route is pinned beside them, as what the engine route's captions must equal: its inline
// verify posts the one export through its provision SDK and reads the captions from it.

const test = require('node:test');
const assert = require('node:assert/strict');
const { witness, SPEC, noDryCreate, noRootReads } = require('../helpers/build-root-witness.js');
const { engineBuildDeps } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-deps.js');
const { inlineVerifyReader } = require('../../../../../../plugins/model-apps/scripts/build-model-app.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { isolatedReaderFor } = require('../../../../../../plugins/model-apps/scripts/verify-model-app.js');
const { workbookXml, exportZip, exportAnswer } = require('../helpers/translation-export.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { makeBuildBases } = require('../../../../../../plugins/model-apps/scripts/host/build-root-bases.js');
const { requestClientOf } = require('../../../../../../plugins/model-apps/engine/transport/dataverse-requests.js');
const REQUEST_PORT = Symbol.for('power-platform-skills.model-apps.dataverse-request-port');

const ORIGIN = 'https://contoso.crm.dynamics.com';

const TOKEN = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.verify-translation-root';
const EXPORT = /ExportTranslation/;

// Which connection a request left through. The loopback server sees every role's request on one evidenced port, and the evidence
// names no role, so it is noted where the root reaches the two SDK bases: each lease scope's `sdk` and `provisionSdk` are views the
// root derives with `withTransport` (build-root-leases.js derive), and every request either view sends passes the transport the
// wrapper is handed. `noting` hands each verb on as it is (looked up at call time) and notes it first, the way
// host/entity-provision.js countingWrites does: a plain object over the transport, so the SDK's own guard can wrap it.
const VERBS = ['get', 'post', 'patch', 'delete', 'put', 'postRaw', 'patchRaw'];
const noting = (who, into) => (transport) => {
  const view = Object.create(transport);
  for (const v of VERBS) {
    Object.defineProperty(view, v, { enumerable: true, configurable: true,
      get: () => (typeof transport[v] === 'function' ? (...args) => { into.push({ who, method: v, path: String(args[0]) }); return transport[v](...args); } : transport[v]) });
  }
  return view;
};
// The production bases (host/build-root-bases.js), each seen through a view whose `withTransport` notes what its derived SDKs send.
// `apiUrl(answer, path)`, when given, answers the provision SDK's request client's `apiUrl` in each derived view in place of its own, so a test
// can tell a url the root composed through that SDK's API root from one it spelled itself.
function notedBases(into, apiUrl) {
  const asking = (sdk) => {
    // The engine asks the SDK's request client for its API root (engine/transport/dataverse-requests.js): the view holds a copy of
    // that client with `apiUrl` answered here, and no request port of its own, so the copy is the client the engine is handed.
    const requests = requestClientOf(sdk);
    const view = Object.create(sdk);
    Object.defineProperty(view, REQUEST_PORT, { value: undefined });
    view.dataverse = { ...requests, apiUrl: (p) => apiUrl(requests.apiUrl(p), p) };
    return view;
  };
  const over = (base, who) => {
    const view = Object.create(base);
    view.withTransport = (wrap) => {
      const derived = base.withTransport((t) => noting(who, into)(wrap(t)));
      return apiUrl && who === 'provision' ? asking(derived) : derived;
    };
    return view;
  };
  return async (input, client) => {
    const made = await makeBuildBases(input, client);
    return Object.freeze({ ...made, provisionSdk: over(made.provisionSdk, 'provision'), sdk: over(made.sdk, 'solution') });
  };
}

// One inline verify over a root made with the given reservation; `read` is what the verify reads through the command's own reader.
// Each credential the root's sources hand out is counted, from the root's make to its end.
// `serverAnswer` answers the loopback Dataverse in place of the witness's empty one; `after(readers)` runs once the verify's lease has
// ended, before the root settles; every send through the lease's provision SDK's Dataverse client is kept as `viaProvision`, every
// send through a view the root derives of either SDK base as `viaBases`, and every post through the export client the verify is
// handed as `viaRole`. `apiUrl` is handed to notedBases.
async function verifyOnRoot({ translationExport, read, serverAnswer, after, apiUrl }) {
  const asked = [];
  const sources = Object.freeze({ dataverse: Object.freeze({ audience: 'dataverse', getToken: () => { asked.push('dataverse'); return TOKEN; } }) });
  // The lease's readers are the root's reader part; its isolated reader's opener and the page backend are stand-ins that read nothing,
  // so every send is the verify's. Each opened session is the root's to adopt and release, as on the production part.
  const readers = {
    isolatedReader: () => async () => Object.freeze({ sdk: Object.freeze({}), dispose: async () => {} }),
    genpage: async () => Object.freeze({ dispose: async () => ({ removed: true }) }),
    dryCreate: noDryCreate, ...noRootReads,
  };
  const viaBases = [];
  const viaRole = [];
  const w = await witness({ roles: { translationExport }, readers, bases: notedBases(viaBases, apiUrl), ...(serverAnswer ? { serverAnswer } : {}), writeRootExtra: { sources, barrier: createPublicationBarrier() } });
  assert.equal(w.error, null);
  try {
    let readers;
    const viaProvision = [];
    const deps = engineBuildDeps(w.built, async () => assert.fail('the verify must not run a build'), {
      opts: { checkCollisions: false }, disposed: () => {},
      verifyOver: async (s, lease, genpage, _verifyOpts, handed) => {
        readers = handed;
        const { dataverse } = lease.provisionSdk;
        const watched = new Proxy(dataverse, { get: (target, key) => (typeof target[key] === 'function'
          ? (...args) => { viaProvision.push({ method: key, path: args[0] }); return Reflect.apply(target[key], target, args); } : target[key]) });
        const provisionSdk = new Proxy(lease.provisionSdk, { get: (target, key) => (key === 'dataverse' ? watched : target[key]) });
        const role = handed.translationExportClient;
        const roleNoted = role ? { translationExportClient: Object.freeze({ post: (...args) => { viaRole.push(args[0]); return role.post(...args); } }) } : {};
        return read(inlineVerifyReader({ ...lease, provisionSdk }, s, { genpage, workspaceDir: w.workspaceDir, ...handed, ...roleNoted }), lease);
      },
    });
    const result = await deps.verify(SPEC, { strict: true });
    const late = after ? await after(readers) : undefined;
    const exports = w.server.seen.filter((s) => EXPORT.test(s.path));
    return { result, readers, late, viaProvision, viaBases, viaRole, origin: w.server.origin, posts: exports.map(asSent), asked: asked.length, exports: exports.length, sent: w.server.seen.length };
  } finally {
    await w.built.settle({ r: { ok: true }, thrown: null });
    await w.server.close();
  }
}

// The export the organisation answers (helpers/translation-export.js: a synthesized one, every id and caption invented): one tab's
// caption in the base language and in Spanish, keyed by the id the tab has in its form's FormXML.
const TAB = '6a1f0c2e-0000-4000-8000-0000000000d1';
const ARCHIVE = exportZip(workbookXml({ languages: [1033, 3082], captions: [{ entity: 'contoso_project', id: TAB, texts: { 1033: 'Summary', 3082: 'Resumen' } }] }));
// What a verify concludes from the captions it read: whether the export was read, its languages, and the tab's caption in each.
const verdictOf = (labels) => (labels.ok ? { ok: true, languages: labels.languages, tab: labels.lookup('contoso_project', TAB) } : { ok: false, reason: labels.reason });
const TODAYS_VERDICT = Object.freeze({ ok: true, languages: [1033, 3082], tab: { found: true, ambiguous: false, texts: new Map([[1033, 'Summary'], [3082, 'Resumen']]) } });

// The one export request as today's route sends it: the action under the SDK's API root, v9.0 (host/translation-labels.js posts the
// action's path through the SDK's Dataverse client, which puts it under that root), with these headers and this body, to the caller's
// origin. Header names are compared lower-cased and without host, connection and content-length: Node's http client adds those as it
// writes the request, after today's transport here has seen it and before the loopback server sees the engine route's.
const EXPORT_PATH = '/api/data/v9.0/solutions/Microsoft.Dynamics.CRM.ExportTranslation';
const TODAYS_HEADERS = Object.freeze({ authorization: `Bearer ${TOKEN}`, accept: 'application/json', 'odata-maxversion': '4.0', 'odata-version': '4.0', 'content-type': 'application/json; charset=utf-8' });
const exportAt = (origin) => ({ method: 'POST', url: `${origin}${EXPORT_PATH}`, headers: TODAYS_HEADERS, body: { SolutionName: 'contoso' } });
const FRAMING = new Set(['host', 'connection', 'content-length']);
const headersOf = (headers) => Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]).filter(([k]) => !FRAMING.has(k)));
// A request the loopback server kept (helpers/write-root-probe.js serve), with the url it was sent to, from its Host and request target.
const asSent = (s) => ({ method: s.method, url: `http://${s.headers.host}${s.url}`, headers: headersOf(s.headers), body: JSON.parse(String(s.body)) });

// Today's inline verify reads the captions (build-model-app.js inlineVerifyReader over the ambient host's make): its reader is
// handed no export client, so the one export is posted through the provision SDK (verify-model-app.js translationLabels). The
// provision SDK and the isolated reader each send through a transport of their own here, so the test sees which one posted.
async function todaysCaptions() {
  const sent = [];
  const transport = (who) => async ({ url, method, headers, body }) => {
    sent.push({ who, method, url, headers: headersOf(headers), body: body === undefined ? undefined : JSON.parse(String(body)) });
    return EXPORT.test(url) && method === 'POST' && who === 'provision'
      ? { statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(exportAnswer(ARCHIVE).body) }
      : { statusCode: 500, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040216', message: 'not part of this test' } }) };
  };
  const clientOf = (who) => createAzHttpClient(ORIGIN, { getToken: () => TOKEN, request: transport(who), sleep: async () => {} });
  const provisionSdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('ma-verify-translation-root-')), instanceUrl: ORIGIN, httpClient: clientOf('provision') });
  const made = { provisionSdk, isolatedReader: isolatedReaderFor(ORIGIN, { httpClient: clientOf('isolated') }) };
  const labels = await inlineVerifyReader(made, SPEC, { workspaceDir: makeTempDir('ma-verify-translation-root-ws-') }).translationLabels('contoso');
  return { verdict: verdictOf(labels), sent };
}

test('today\'s inline verify posts one translation export, through the provision SDK, and reads the captions from it', async () => {
  const { verdict, sent } = await todaysCaptions();
  assert.deepEqual(sent, [{ who: 'provision', ...exportAt(ORIGIN) }]);
  assert.deepEqual(verdict, TODAYS_VERDICT);
});

test('a root that did not reserve the translation export reader leaves the captions unverified and exports nothing through the provision SDK', async () => {
  const { result, readers, exports } = await verifyOnRoot({ translationExport: false, read: (reader) => reader.translationLabels('contoso') });
  assert.equal(readers.translationExportClient, undefined, 'a root with no export reader hands the verify none');
  assert.equal(result.ok, false, 'the captions stay unverified');
  assert.match(result.reason, /no Dataverse client that can post a translation export/);
  assert.equal(exports, 0, 'no translation export went out through the lease\'s provision SDK or any other client');
});

// A root that reserved the role hands the verify the run's own translation export reader: the captions are checked as on today's route,
// from the one export posted through the run's translation export connection, never through the lease's provision SDK. That export is
// today's request: the same origin, API path (v9.0, never another version), headers and body, and its answer's archive is what the
// verify reads. The connection sends it once: a 5xx is not sent again, and the captions stay unverified. The reader is the lease's:
// kept past it, it refuses and sends nothing.
const answering = (status) => (s) => (EXPORT.test(s.path) && s.method === 'POST'
  ? (status === 200 ? exportAnswer(ARCHIVE) : { status, body: { error: { code: '0x80040216', message: 'unavailable' } } })
  : { status: 500, body: { error: { code: '0x80040216', message: 'not part of this test' } } });
test('a root that reserved the translation export reader hands the verify that reader, and the captions are checked through it as on today\'s route', async () => {
  const kept = await verifyOnRoot({ translationExport: true, serverAnswer: answering(200), read: (reader) => reader.translationLabels('contoso'),
    after: (readers) => readers.translationExportClient.post('/solutions/Microsoft.Dynamics.CRM.ExportTranslation', { SolutionName: 'contoso' }).then(() => 'answered', (e) => e.code) });
  assert.deepEqual(verdictOf(kept.result), TODAYS_VERDICT);
  assert.deepEqual(kept.posts, [exportAt(kept.origin)], 'exactly today\'s one export, and none after the lease ended');
  assert.deepEqual(kept.viaProvision, [], 'nothing is sent through the lease\'s provision SDK');
  assert.equal(kept.late, 'lease-finished', 'the reader kept past its lease refuses');
  const failed = await verifyOnRoot({ translationExport: true, serverAnswer: answering(503), read: (reader) => reader.translationLabels('contoso') });
  assert.equal(failed.result.ok, false);
  assert.match(failed.result.reason, /HTTP 503/);
  assert.deepEqual([failed.posts, failed.viaProvision], [[exportAt(failed.origin)], []], 'a 5xx export is not sent again');
  // An answer that never arrives (the connection is dropped once the export is received) is not sent again either.
  const lost = await verifyOnRoot({ translationExport: true, read: (reader) => reader.translationLabels('contoso'),
    serverAnswer: (s, n, drop) => (EXPORT.test(s.path) ? (drop(), new Promise(() => {})) : answering(200)(s)) });
  assert.equal(lost.result.ok, false);
  assert.match(lost.result.reason, /^the request failed: /);
  assert.deepEqual([lost.posts, lost.viaProvision], [[exportAt(lost.origin)], []], 'an export whose answer was lost is not sent again');
  // The archive the lease's reader answers is the one the organisation sent, byte for byte.
  const archive = await verifyOnRoot({ translationExport: true, serverAnswer: answering(200), read: (_reader, lease) => lease.translationExport('contoso') });
  assert.deepEqual([Buffer.compare(archive.result, ARCHIVE), archive.posts], [0, [exportAt(archive.origin)]]);
  // A reader kept past its lease sends nothing, though nothing was exported while the lease was live.
  const late = await verifyOnRoot({ translationExport: true, serverAnswer: answering(200), read: async () => 'read nothing',
    after: (readers) => readers.translationExportClient.post('/solutions/Microsoft.Dynamics.CRM.ExportTranslation', { SolutionName: 'contoso' }).then(() => 'answered', (e) => e.code) });
  assert.deepEqual([late.late, late.exports], ['lease-finished', 0], 'a reader kept past its lease refuses unsent');
});

// Which connection the one export physically leaves through, and where its url comes from. The provision SDK answers its API root
// here at v9.2 instead of its own v9.0 (both are versions the export connection admits), so a url the root spelled itself, or
// composed through another SDK, differs from the one it was answered.
const EXPORT_ACTION = '/solutions/Microsoft.Dynamics.CRM.ExportTranslation';
test('the one export leaves through the run\'s translation export connection alone, never either SDK base, at the url the provision SDK\'s API root composes', async () => {
  const answered = [];
  const apiUrl = (url, p) => { const v92 = url.replace('/api/data/v9.0/', '/api/data/v9.2/'); answered.push({ p, url: v92 }); return v92; };
  const run = await verifyOnRoot({ translationExport: true, serverAnswer: answering(200), read: (reader) => reader.translationLabels('contoso'), apiUrl });
  assert.deepEqual(verdictOf(run.result), TODAYS_VERDICT);
  assert.deepEqual(answered.filter((a) => a.p === EXPORT_ACTION).length, 1, 'the export\'s url is asked of the provision SDK once');
  const asked = answered.find((a) => a.p === EXPORT_ACTION).url;
  assert.equal(asked, `${run.origin}/api/data/v9.2${EXPORT_ACTION}`);
  assert.deepEqual(run.posts.map((p) => p.url), [asked], 'one physical export, sent to exactly the url the provision SDK composed');
  assert.equal(run.viaRole.length, 1, 'posted once through the export client the verify was handed');
  assert.deepEqual(run.viaBases.filter((s) => s.method !== 'get'), [], 'nothing is sent through a view of the provision or the solution SDK base');
  assert.deepEqual(run.viaBases.filter((s) => EXPORT.test(s.path)), []);
  assert.deepEqual(run.viaProvision, []);
});

test('a verify that reads no translation asks for no credential, whether or not the root reserved the export reader', async () => {
  const none = await verifyOnRoot({ translationExport: false, read: async () => 'read nothing' });
  const reserved = await verifyOnRoot({ translationExport: true, read: async () => 'read nothing' });
  assert.equal(none.result, 'read nothing');
  assert.deepEqual([none.asked, none.sent, none.exports], [0, 0, 0], 'a verify that sends nothing asks for no token');
  assert.deepEqual([reserved.asked, reserved.sent, reserved.exports], [none.asked, none.sent, 0], 'the reservation alone asks for no token and sends nothing');
  // The count is live: one read through the lease's provision SDK asks for the token it sends with.
  const read = await verifyOnRoot({ translationExport: true, read: (_reader, lease) => lease.provisionSdk.queryRecords('solution', { select: ['solutionid'], top: 1 }) });
  assert.ok(read.asked >= 1 && read.sent >= 1, `a verify that reads asks for its token (asked ${read.asked}, sent ${read.sent})`);
  assert.equal(read.exports, 0);
  // So is the base noting the export test relies on: that read is noted as the provision base's.
  assert.ok(read.viaBases.some((s) => s.who === 'provision' && s.method === 'get'), JSON.stringify(read.viaBases));
});
