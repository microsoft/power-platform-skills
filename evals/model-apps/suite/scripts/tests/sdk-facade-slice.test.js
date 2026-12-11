'use strict'; // @test area=hosts layer=recorded kind=golden
// WIRE PARITY OF THE SDK FACADE WITH THE RETIRED SDK (engine/transport/sdk-facade.js).
//
// One vertical slice — a publisher and a solution, a table with two columns (one of them naming no label language), a declared view
// created and pushed, then its column set changed and pushed again, one publish, and the teardown of the view, the table and the
// solution — is driven through the plugin's own guarded factory (host/maker-sdk.js withVendoredCompiler) over a stateful fake Dataverse
// (helpers/fake-lifecycle-org.js) on the facade over the SDK bundle (scripts/vendor/cds-maker-sdk.v2.core.cjs, with the Node
// adapters beside it). Its request trail is compared with the ORACLE: the trail the retired v1 bundle's createMakerSdk sent for the
// same slice over the same fake, recorded with trailOf while that bundle was still vendored (fixtures/sdk-v1-slice-trail.json) —
// request by request: method, path with query, the headers that change what Dataverse does,
// and the WHOLE body (GUIDs numbered in order of first appearance, timestamps masked). Every difference the facade does not
// remove is listed in KNOWN_DIFFERENCES with the SDK change that explains it; anything else fails.
const { PLUGIN_ROOT } = require('./helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { createLifecycleOrg } = require('./helpers/fake-lifecycle-org.js');
const { createAzHttpClient } = require('../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { withVendoredCompiler } = require('../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { compileViewIntent, viewCreateArtifact } = require('../../../../../plugins/model-apps/engine/managed/view-reconcile.js');
const { createMakerSdkFactory } = require('../../../../../plugins/model-apps/engine/transport/sdk-facade.js');

const SDK_NODE_PATH = path.join(PLUGIN_ROOT, 'scripts', 'vendor', 'cds-maker-sdk.node.cjs');
// Node adapters first: they install the headless `window` the hosted core needs at load, then require the core.
const SDK_NODE = fs.existsSync(SDK_NODE_PATH) ? require(SDK_NODE_PATH) : null;
const SDK_CORE = SDK_NODE ? require(path.join(PLUGIN_ROOT, 'scripts', 'vendor', 'cds-maker-sdk.v2.core.cjs')) : null;
const skip = SDK_CORE ? false : 'the SDK bundle is not vendored (build it with _vendor-build/build.js)';

// The headers that change what Dataverse does with a request. Transport bookkeeping (authorization, user agent, request ids, accept,
// content-length) is the host's and identical by construction.
const MEANINGFUL_HEADERS = ['mscrm.solutionuniquename', 'if-match', 'if-none-match', 'consistency', 'prefer', 'mscrm.suppressduplicatedetection', 'mscrm.mergelabels', 'content-type'];

// Run the slice through `createMakerSdk` (the retired SDK's call shape) and answer the org's requests.
// `names`, `httpClient` and `workspaceDir` let a live run reuse this exact slice against a real org with run-unique names.
async function runSlice(createMakerSdk, org, { log = () => {}, names = {}, httpClient: liveClient, workspaceDir } = {}) {
  const { prefix: PREFIX = 'mapoc', solution: SOLUTION = 'MapocSlice', viewId: VIEW_ID = '33333333-0000-4000-8000-000000000001' } = names;
  const TABLE = `${PREFIX}_item`;
  const dir = workspaceDir || makeTempDir('sdk-facade-slice-');
  const httpClient = liveClient || createAzHttpClient(org.origin, { getToken: async () => 'token', request: org.request, sleep: async () => {} });
  const made = [];
  const make = (extra = {}) => {
    const sdk = createMakerSdk({ workspaceStorage: SDK_NODE.createNodeWorkspaceStorage(path.join(dir, extra.solutionUniqueName || 'none')), instanceUrl: org.origin, httpClient, ...extra });
    made.push(sdk);
    return sdk;
  };
  try {
    const provision = make();
    log('createPublisher');
    const publisher = await provision.createPublisher({ uniqueName: `${PREFIX}publisher`, friendlyName: `${PREFIX} publisher`, prefix: PREFIX });
    log('createSolution');
    const solution = await provision.createSolution({ uniqueName: SOLUTION, friendlyName: 'Mapoc slice', publisherId: publisher.id });
    // The SDK is told the organization's language, as a caller that resolved it does. The retired SDK used it for artifact labels only and
    // wrote a schema label that names no language in 1033 regardless; the compat entry fills that label from it, so the trail is
    // the same. (An SDK told no language makes the compat entry refuse such a label rather than guess: see the test below.)
    const sdk = make({ solutionUniqueName: SOLUTION, languageCode: 1033 });
    await sdk.initWorkspace();
    log('createTable');
    await sdk.createTable({ schemaName: `${PREFIX}_Item`, displayName: 'Item', pluralName: 'Items', primaryColumnSchemaName: `${PREFIX}_Name`, primaryColumnDisplayName: 'Name', hasNotes: false, languageCode: 1033, primaryColumnMaxLength: 100 });
    log('createColumns');
    // The second column names no language: the retired SDK wrote it in 1033; the facade writes it in the SDK's language.
    await sdk.createColumns(TABLE, [
      { schemaName: `${PREFIX}_Code`, displayName: 'Code', type: 'string', maxLength: 50, required: 'None', languageCode: 1033 },
      { schemaName: `${PREFIX}_Qty`, displayName: 'Quantity', type: 'integer', required: 'None' },
    ]);
    const { intent, errors } = compileViewIntent({ entity: TABLE, name: 'Mapoc items', columns: [`${PREFIX}_name`, `${PREFIX}_code`] });
    assert.deepEqual(errors, []);
    log('createArtifact view');
    await sdk.createArtifact('view', { ...viewCreateArtifact(intent), id: VIEW_ID });
    log('pushArtifact view (create)');
    await sdk.pushArtifact('view', VIEW_ID);
    log('fetchArtifact view');
    await sdk.fetchArtifact('view', VIEW_ID);
    const current = await sdk.getArtifact('view', VIEW_ID);
    log('updateElement /columns');
    await sdk.updateElement('view', VIEW_ID, '/columns', [...current.columns, { name: `${PREFIX}_qty`, width: 100 }].map((c, i) => ({ ...c, order: i })));
    log('pushArtifact view (update)');
    await sdk.pushArtifact('view', VIEW_ID);
    log('publishArtifacts');
    const published = await sdk.publishArtifacts([{ type: 'view', id: VIEW_ID }]);
    log('deleteRemoteArtifact view');
    await sdk.deleteRemoteArtifact('view', VIEW_ID);
    log('deleteTable');
    await sdk.deleteTable(TABLE);
    log('deleteSolution');
    await provision.deleteSolution(solution.id);
    return { publisherId: publisher.id, solutionId: solution.id, tableLogicalName: TABLE, viewId: VIEW_ID, published: published.map((p) => p.status || p.outcome) };
  } finally {
    for (const sdk of made) if (typeof sdk.dispose === 'function') sdk.dispose();
    if (!workspaceDir) fs.rmSync(dir, { recursive: true, force: true });
  }
}

// The trail, one line per request: `METHOD path {headers} body`. GUIDs are numbered in order of first appearance across the WHOLE
// trail (so the same id in two requests reads the same, and an id sent in a different place is a difference), timestamps masked.
function trailOf(requests) {
  const ids = new Map();
  const mask = (text) => String(text)
    .replace(/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/g, (g) => {
      const k = g.toLowerCase();
      if (!ids.has(k)) ids.set(k, `#${ids.size + 1}`);
      return ids.get(k);
    })
    .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z?/g, '<time>');
  const headersOf = (headers) => {
    const kept = Object.entries(headers || {}).map(([k, v]) => [k.toLowerCase(), v]).filter(([k]) => MEANINGFUL_HEADERS.includes(k)).sort(([a], [b]) => a.localeCompare(b));
    return kept.length ? ` ${mask(JSON.stringify(Object.fromEntries(kept)))}` : '';
  };
  const bodyOf = (body) => (body === undefined ? '' : ` ${mask(Buffer.isBuffer(body) ? `<${body.length} bytes>` : JSON.stringify(body))}`);
  return requests.map((r) => {
    const head = `${r.method} ${mask(r.path)}${headersOf(r.headers)}${r.operations ? '' : bodyOf(r.body)} -> ${r.status}`;
    return [head, ...(r.operations || []).map((op) => `    > ${op.method} ${mask(op.path)}${headersOf(op.headers)}${bodyOf(op.body)}`)].join('\n');
  });
}

// What differs between two trails: a line-level LCS diff, so a request added or removed reads as one line, not a cascade.
function diffTrails(a, b) {
  const n = a.length;
  const m = b.length;
  const lcs = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) for (let j = m - 1; j >= 0; j -= 1) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const out = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { i += 1; j += 1; } else if (j < m && (i >= n || lcs[i][j + 1] >= lcs[i + 1][j])) { out.push(`+ [${j}] ${b[j]}`); j += 1; } else { out.push(`- [${i}] ${a[i]}`); i += 1; }
  }
  return out;
}

const facadeFactory = () => withVendoredCompiler(createMakerSdkFactory(SDK_CORE, { sleep: async () => {}, parseUrl: (text) => new URL(text) }));

// Differences between the v1 oracle and the facade over the SDK that are explained by an SDK change and do not change what
// Dataverse stores. Each entry is a diff line pattern (`-` a request only the retired SDK sends, `+` one only the SDK sends) and the number of
// times it must appear: three reads in all, and one write that differs by its If-Match only. Every entry must be seen exactly as
// often as `count`, so a difference that disappears or multiplies fails too; the test below also asserts every write is
// identical, in order, once that one header is taken off.
const KNOWN_DIFFERENCES = [
  {
    // Two reads the SDK no longer sends, before the publish of the view the slice edits (savedqueries #4). The retired SDK's publishArtifacts
    // bracketed the PublishXml with reads of that view — its id (`$select=savedqueryid`) and its unpublished body
    // (`RetrieveUnpublished`) — to take a before-image and then adopt the post-publish version as its concurrency token.
    // The SDK adopts no token at publish (its publishArtifacts sends the PublishXml alone); its guarded view delete (the DELETE
    // below) reads a clean copy first instead — the same two reads, in the same order, so the line diff pairs them with the retired SDK's
    // post-publish pair and only the two before the PublishXml are left over. Reads only: nothing Dataverse stores changes.
    pattern: /^- \[\d+\] GET \/savedqueries\(#4\)(\?\$select=savedqueryid|\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublished\(\)\?.*) -> 200$/,
    count: 2,
  },
  {
    // One read the SDK adds: deleteTable first checks that the table has no business rules left (`workflows` of category 2 whose
    // primary entity is the table), and refuses the delete if it has. A read only; the DELETE that follows is byte-identical.
    pattern: /^\+ \[\d+\] GET \/workflows\?\$select=workflowid,name,type,statecode&\$filter=primaryentity eq 'mapoc_item' and category eq 2 and \(type eq 1 or type eq 2\) -> 200$/,
    count: 1,
  },
  {
    // The view's remote delete is guarded in the SDK, so a delete never removes an edit it has not seen: it is sent with the
    // version it has just fetched as `If-Match`, so a view someone else changed since that fetch is refused (412) rather than
    // deleted. The retired SDK sent it unconditionally. The
    // same DELETE otherwise — same path, same solution header, no body — so the pair reads as one line out and one line in.
    pattern: /^- \[\d+\] DELETE \/savedqueries\(#4\) \{"mscrm\.solutionuniquename":"MapocSlice"\} -> 204$/,
    count: 1,
  },
  {
    pattern: /^\+ \[\d+\] DELETE \/savedqueries\(#4\) \{"if-match":"W\/\\"\d+\\"","mscrm\.solutionuniquename":"MapocSlice"\} -> 204$/,
    count: 1,
  },
];
// The If-Match a guarded view delete carries (see KNOWN_DIFFERENCES), taken off so the write can be compared with the retired SDK's.
const unguarded = (line) => line.replace(/^(DELETE \/savedqueries\(#4\) \{)"if-match":"W\/\\"\d+\\"",/, '$1');

// The v1 oracle's trail as recorded (see the header). The recording is history: it is never re-recorded, because the bundle that
// sent it is no longer vendored.
const V1_ORACLE_TRAIL = require('./fixtures/sdk-v1-slice-trail.json').trail;

// The recording's sha256 when it was committed (line ends read as LF, so a checkout that writes CRLF hashes the same): an edit to the
// history fails here, not only when a trail line it changes happens to be compared.
test('the recorded v1 oracle trail is the recording as committed', () => {
  const text = fs.readFileSync(path.join(__dirname, 'fixtures', 'sdk-v1-slice-trail.json'), 'utf8').replace(/\r\n/g, '\n');
  assert.equal(require('node:crypto').createHash('sha256').update(text, 'utf8').digest('hex'), '5fe07bbaee5ece0f69d43df94d5d60704c08c903e9cb613f5cb3cfda907647a6');
});

test('the recorded v1 oracle trail is the whole slice: its writes run from the publisher to the solution delete', () => {
  const writes = V1_ORACLE_TRAIL.filter((line) => !line.startsWith('GET '));
  assert.ok(V1_ORACLE_TRAIL.length > 10);
  assert.match(writes[0], /^POST \/publishers /);
  assert.match(writes[writes.length - 1], /^DELETE \/solutions\(#\d+\) /);
});

test('the facade over the SDK bundle sends the retired SDK\'s request trail for the slice', { skip }, async () => {
  const compatOrg = createLifecycleOrg();
  const result = await runSlice(facadeFactory(), compatOrg);
  assert.deepEqual(compatOrg.unexpected, []);
  assert.ok(result.solutionId);
  const oracle = V1_ORACLE_TRAIL;
  const compat = trailOf(compatOrg.requests);
  if (process.env.SDK_SLICE_TRAIL_DIR) {
    fs.writeFileSync(path.join(process.env.SDK_SLICE_TRAIL_DIR, 'trail.oracle.txt'), oracle.join('\n') + '\n');
    fs.writeFileSync(path.join(process.env.SDK_SLICE_TRAIL_DIR, 'trail.facade.txt'), compat.join('\n') + '\n');
  }
  const diff = diffTrails(oracle, compat);
  const unexplained = diff.filter((line) => !KNOWN_DIFFERENCES.some((known) => known.pattern.test(line)));
  assert.deepEqual(unexplained, [], `the facade's trail differs from the v1 oracle:\n${unexplained.join('\n')}`);
  assert.deepEqual(KNOWN_DIFFERENCES.map((known) => diff.filter((line) => known.pattern.test(line)).length), KNOWN_DIFFERENCES.map((known) => known.count));
  // Every write (anything not a GET) is identical, in the same order, with the same headers and body — but for the If-Match
  // of the guarded view delete, which is the one write that carries one.
  const writes = (trail) => trail.filter((line) => !line.startsWith('GET '));
  assert.deepEqual(writes(compat).filter((line) => line !== unguarded(line)).length, 1);
  assert.deepEqual(writes(compat).map(unguarded), writes(oracle));
});

test('the SDK refuses a label with no language before sending anything; the facade fills only the language the SDK was given', { skip }, async () => {
  const org = createLifecycleOrg();
  const httpClient = createAzHttpClient(org.origin, { getToken: async () => 'token', request: org.request, sleep: async () => {} });
  const schema = SDK_CORE.createSchemaApi(SDK_CORE.createDataverseConnection({ instanceUrl: org.origin, httpClient }));
  // The SDK refuses it as a rejected promise (since SDK commit 4e3a1001250e a schema write decides its outcome asynchronously, a
  // refusal before any send included), never a synchronous throw — and sends nothing (asserted below for the compat entry).
  await assert.rejects(schema.createColumn('account', { schemaName: 'new_X', displayName: 'X', type: 'string' }), /needs a languageCode/);
  // No hard-coded 1033: an SDK made with no language passes the call on as it is, and the SDK refuses it — as a REJECTION, because
  // every retired facade method was async and a caller may chain `.catch` on it.
  const dir = makeTempDir('sdk-facade-language-');
  try {
    const make = createMakerSdkFactory(SDK_CORE, { sleep: async () => {}, parseUrl: (text) => new URL(text) });
    const sdk = make({ workspaceStorage: SDK_NODE.createNodeWorkspaceStorage(dir), instanceUrl: org.origin, httpClient });
    const pending = sdk.createColumn('account', { schemaName: 'new_X', displayName: 'X', type: 'string' });
    assert.equal(typeof pending.then, 'function', 'a refused argument arrives as a rejected promise, as on v1');
    await assert.rejects(pending, /needs a languageCode/);
    sdk.dispose();
    assert.equal(org.requests.length, 0);
    // With the language the caller resolved (the organization's base language), the label is written in that language.
    const sent = [];
    const spy = { ...httpClient, post: async (url, body, headers) => { sent.push(body); return httpClient.post(url, body, headers); } };
    const french = make({ workspaceStorage: SDK_NODE.createNodeWorkspaceStorage(makeTempDir('sdk-facade-language-fr-')), instanceUrl: org.origin, httpClient: spy, languageCode: 1036 });
    await french.createColumn('account', { schemaName: 'new_X', displayName: 'X', type: 'string' }).catch(() => {});
    french.dispose();
    const labels = JSON.stringify(sent).match(/"LanguageCode":\d+/g) || [];
    assert.ok(labels.length > 0 && labels.every((label) => label === '"LanguageCode":1036'), `labels: ${labels.join(', ')}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the retired SDK\'s private members the plugin reached into are not on the facade; the public prepared push is', { skip }, async () => {
  const dir = makeTempDir('sdk-facade-unsupported-');
  try {
    const sdk = createMakerSdkFactory(SDK_CORE, { sleep: async () => {}, parseUrl: (text) => new URL(text) })({ workspaceStorage: SDK_NODE.createNodeWorkspaceStorage(dir), instanceUrl: 'https://contoso.crm.dynamics.com', httpClient: { get() {}, post() {}, patch() {}, delete() {} } });
    for (const member of ['executePrepared', 'prepareArtifactUnlocked', 'withArtifactLock', 'schemaWrite']) assert.equal(sdk[member], undefined, member);
    for (const member of ['preparePush', 'pushPrepared']) assert.equal(typeof sdk[member], 'function', member);
    sdk.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A guard of the shared factory (collection-answers.js, app-header-writes.js) refuses a request by throwing the bundle's SdkError from
// inside the transport; the SDK passes an SdkError through and wraps anything else as a transport failure. An error built from any other
// bundle's class (the retired v1 bundle's SdkError was one: a class of the same name and shape, foreign to the SDK) is NOT the SDK's SdkError,
// so the refusal's code is lost behind CONNECTION_ERROR. The factory has to construct guard errors from the bundle it wraps.
class ForeignSdkError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SdkError';
    this.code = code;
  }
}
test('a guard refusal built from another bundle\'s SdkError is masked as a transport failure by the SDK', { skip }, async () => {
  const refuse = async () => { throw new ForeignSdkError('GUARD_REFUSED', 'refused by a plugin guard'); };
  const httpClient = { get: refuse, post: refuse, patch: refuse, delete: refuse, put: refuse };
  const records = SDK_CORE.createRecordsApi(SDK_CORE.createDataverseConnection({ instanceUrl: 'https://contoso.crm.dynamics.com', httpClient }));
  await assert.rejects(records.getRecord('account', '00000000-0000-4000-8000-000000000001'), (err) => err.code === 'CONNECTION_ERROR');
  const own = async () => { throw new SDK_CORE.SdkError('GUARD_REFUSED', 'refused by a plugin guard'); };
  const records2 = SDK_CORE.createRecordsApi(SDK_CORE.createDataverseConnection({ instanceUrl: 'https://contoso.crm.dynamics.com', httpClient: { get: own, post: own, patch: own, delete: own, put: own } }));
  await assert.rejects(records2.getRecord('account', '00000000-0000-4000-8000-000000000001'), (err) => err.code === 'GUARD_REFUSED');
});

module.exports = { runSlice, trailOf, diffTrails };

// The order the `dataverse` client's members read a client with no call entry (every client the command line makes): each names
// the client's method BEFORE it reads the caller's options (`httpClient.post(url, body, withSolutionHeader(options))`), and a
// member with an optional verb checks it first. A client whose methods are getters (or a Proxy) sees that order. This is a
// PINNED trace, not a differential: it runs today's module only, the expected logs are literals (written down once from the
// module before any gate entry existed), and the log is cleared after the SDK is made, so it says nothing of construction. The
// differential below compares the old module itself, construction included.
test('the compat dataverse client reads an ungated client in the order it always did: the method, then the options (all eight members)', { skip }, async () => {
  const dir = makeTempDir('sdk-facade-order-');
  try {
    const log = [];
    const client = {};
    for (const verb of ['get', 'post', 'patch', 'delete', 'put', 'postRaw', 'patchRaw']) {
      Object.defineProperty(client, verb, { enumerable: true, get() { log.push(`method ${verb}`); return async () => { log.push(`call ${verb}`); return { status: 204, headers: {}, body: undefined }; }; } });
    }
    const options = () => ({ get headers() { log.push('headers'); return { Prefer: 'x' }; } });
    const sdk = createMakerSdkFactory(SDK_CORE, { parseUrl: (t) => { log.push('parse'); return new URL(t); } })({
      workspaceStorage: SDK_NODE.createNodeWorkspaceStorage(path.join(dir, 'ws')), instanceUrl: 'https://contoso.crm.dynamics.com', httpClient: client, solutionUniqueName: 'contoso',
    });
    const d = sdk.dataverse;
    const calls = {
      get: () => d.get('/EntityDefinitions', options()),
      getAbsolute: () => d.getAbsolute('https://contoso.crm.dynamics.com/api/data/v9.2/EntityDefinitions', options()),
      post: () => d.post('/accounts', {}, options()),
      patch: () => d.patch('/accounts(1)', {}, options()),
      patchRaw: () => d.patchRaw('/accounts(1)/doc', new Uint8Array([1]), options()),
      put: () => d.put('/accounts(1)/x', {}, options()),
      delete: () => d.delete('/accounts(1)', options()),
      postBatch: () => d.postBatch('--b--', 'b', options()),
    };
    const seen = {};
    for (const [name, call] of Object.entries(calls)) {
      log.length = 0;
      await call();
      seen[name] = log.join(' | ');
    }
    sdk.dispose();
    assert.deepEqual(seen, {
      get: 'headers | headers | method get | call get',
      getAbsolute: 'parse | parse | headers | headers | method get | call get',
      post: 'method post | headers | headers | call post',
      patch: 'method patch | headers | headers | call patch',
      patchRaw: 'method patchRaw | method patchRaw | headers | headers | call patchRaw',
      put: 'method put | method put | headers | headers | call put',
      delete: 'method delete | headers | headers | call delete',
      postBatch: 'method postRaw | headers | headers | method postRaw | call postRaw',
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Old versus new, on an UNGATED transport: what the module touches while the SDK is made, while each of the eight `dataverse`
// members sends, and while a view is made with `withTransport` and sends — every lookup and call a logging Proxy sees, in order —
// and whether a Proxy that serves only the seven verbs (throwing on any other lookup) can be used at all. The old module is the
// one before a gate run's call entry existed (helpers/ungated-sdk-trace.js BASE_COMMIT): compared live when git can show it here
// (written into this test's own temporary folder and loaded from there), and through fixtures/ungated-sdk-trace.json — recorded
// from that same old module by record-ungated-sdk-trace.js, which reads it from git — on every run, a shallow clone's included.
test('an ungated transport is touched exactly as before the gate entry existed: construction, the eight members and a view (old module vs new; fixture recorded from the old module)', { skip }, async () => {
  const { ungatedTraces, loadBaseCompat } = require('./helpers/ungated-sdk-trace.js');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'sdk-facade-ungated-'));
  try {
    const now = await ungatedTraces(createMakerSdkFactory, { SDK_CORE, SDK_NODE, dir: path.join(dir, 'now') });
    const recorded = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'ungated-sdk-trace.json'), 'utf8'));
    assert.deepEqual(now, recorded.traces);
    const base = loadBaseCompat(dir);
    if (base) assert.deepEqual(now, await ungatedTraces(base.createCompatMakerSdkFactory, { SDK_CORE, SDK_NODE, dir: path.join(dir, 'base') }));
    // Not vacuous: the named-only transport is made and used by every step.
    assert.deepEqual(Object.values(now.namedOnly).map((s) => s.out), Array(11).fill('ok'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A gated call the client's call entry refuses (its scope closed, its attempt over, no claim to give) reads nothing of the
// client's: the optional verb a member needs (postBatch's postRaw, patchRaw, put) is looked up only once the entry has opened the
// call, so a refused call runs no getter of the client's at all. Both refusals an entry can answer: a door that refuses, and no
// door. The control: an entry that opens the call reads the optional verb and sends.
test('a gated call its entry refuses looks up no optional verb: postBatch, patchRaw and put run no getter of the client (control: an opened call does)', { skip }, async () => {
  const dir = makeTempDir('sdk-facade-refused-');
  try {
    const log = [];
    const client = {};
    for (const verb of ['get', 'post', 'patch', 'delete', 'put', 'postRaw', 'patchRaw']) {
      Object.defineProperty(client, verb, { enumerable: true, get() { log.push(`method ${verb}`); return async () => { log.push(`call ${verb}`); return { status: 204, headers: {}, body: undefined }; }; } });
    }
    const refusal = () => Object.assign(new Error('refused at the entry'), { code: 'gate-scope-refused' });
    const entries = {
      refusingDoor: { open: (verb) => ({ refuse: () => { log.push(`refused ${verb}`); return Promise.reject(refusal()); } }) },
      noDoor: { open: (verb) => { log.push(`no door ${verb}`); return null; } },
      opened: { open: (verb) => { log.push(`open ${verb}`); return { send: (fn) => fn(), close: () => {} }; } },
    };
    const seen = {};
    for (const [name, entry] of Object.entries(entries)) {
      const sdk = createMakerSdkFactory(SDK_CORE, { parseUrl: (t) => new URL(t) })({
        workspaceStorage: SDK_NODE.createNodeWorkspaceStorage(path.join(dir, name)), instanceUrl: 'https://contoso.crm.dynamics.com', httpClient: client, callEntryOf: () => entry,
      });
      const d = sdk.dataverse;
      for (const [member, call] of [
        ['postBatch', () => d.postBatch('--b--', 'b')],
        ['patchRaw', () => d.patchRaw('/accounts(1)/doc', new Uint8Array([1]))],
        ['put', () => d.put('/accounts(1)/x', {})],
      ]) {
        log.length = 0;
        await call().catch(() => {});
        seen[`${name} ${member}`] = log.join(' | ');
      }
      sdk.dispose();
    }
    assert.deepEqual(seen, {
      'refusingDoor postBatch': 'refused postRaw', 'refusingDoor patchRaw': 'refused patchRaw', 'refusingDoor put': 'refused put',
      'noDoor postBatch': 'no door postRaw', 'noDoor patchRaw': 'no door patchRaw', 'noDoor put': 'no door put',
      'opened postBatch': 'open postRaw | method postRaw | method postRaw | call postRaw',
      'opened patchRaw': 'open patchRaw | method patchRaw | method patchRaw | call patchRaw',
      'opened put': 'open put | method put | method put | call put',
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// THE TABLE'S COLLECTION NAME IS ASKED FOR ONCE PER SDK. Every family call of the SDK bundle makes a fresh client that does not
// share the connection's caches, so each `queryRecords('appmodule')` asked Dataverse for `appmodules` again: a scan of the other
// apps' navigation asked once per app. The compat entry remembers each answer for the SDK's own lifetime — shared by its views,
// never by another SDK — and answers it without sending, above any view's wrap, so a view's wrap never sees a lookup it then does
// not send. A failed, refused or malformed answer is not remembered: the next caller asks again.
const SET_NAMES = { appmodule: 'appmodules', appmodulecomponent: 'appmodulecomponents', sitemap: 'sitemaps' };
const SET_NAME_LOOKUP = /\/EntityDefinitions\(LogicalName='(\w+)'\)\?\$select=EntitySetName$/;
function appsOrg({ lookup = (entity) => ({ status: 200, headers: {}, body: { EntitySetName: SET_NAMES[entity] } }) } = {}) {
  const apps = ['self', 'one', 'two', 'three'].map((name, i) => ({
    uniquename: `co_${name}`, appmoduleid: `0000000${i}-0000-4000-8000-000000000001`, appmoduleidunique: `0000000${i}-0000-4000-8000-000000000002`, sitemapid: `0000000${i}-0000-4000-8000-000000000003`,
  }));
  const xml = '<SiteMap><Area Id="a"><Group Id="g"><SubArea Id="s" Url="/main.aspx" /></Group></Area></SiteMap>';
  const ok = (value) => ({ status: 200, headers: {}, body: { value } });
  const lookups = {};
  const answer = (url) => {
    const u = decodeURIComponent(url);
    let m = u.match(SET_NAME_LOOKUP);
    if (m) {
      lookups[m[1]] = (lookups[m[1]] || 0) + 1;
      return lookup(m[1], lookups[m[1]]);
    }
    if (/appmodules\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple/.test(u)) return ok(apps.map((a) => ({ ...a, componentstate: 0 })));
    if (/sitemaps\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple/.test(u)) return ok(apps.map((a) => ({ sitemapid: a.sitemapid, sitemapxml: xml, componentstate: 0, sitemapnameunique: a.uniquename })));
    if ((m = u.match(/appmodules\?.*uniquename eq '(\w+)'/))) return ok(apps.filter((a) => a.uniquename === m[1]));
    if (/appmodules\?/.test(u)) return ok(apps);
    if ((m = u.match(/appmodulecomponents\?.*_appmoduleidunique_value eq ([0-9a-f-]+)/))) return ok(apps.filter((a) => a.appmoduleidunique === m[1]).map((a) => ({ objectid: a.sitemapid, componenttype: 62 })));
    if (/sitemaps\?.*sitemapid eq /.test(u)) return ok([{ sitemapxml: xml }]);
    return { status: 404, headers: {}, body: { error: { message: `no ${u}` } } };
  };
  const refuse = async () => { throw new Error('this org answers reads only'); };
  return { lookups, httpClient: { get: async (url) => answer(url), post: refuse, patch: refuse, delete: refuse } };
}
const compatSdk = (org, dir, instanceUrl = 'https://contoso.crm.dynamics.com', make = createMakerSdkFactory(SDK_CORE, { parseUrl: (t) => new URL(t) })) => make({
  workspaceStorage: SDK_NODE.createNodeWorkspaceStorage(dir), instanceUrl, httpClient: org.httpClient,
});

test('a scan of three other apps asks for each collection name once, through the SDK and its views alike; a view\'s wrap never sees a remembered lookup', { skip }, async () => {
  const { fetchAppsForPages } = require('../../../../../plugins/model-apps/engine/features/app/sitemap-pages.js');
  const dir = makeTempDir('sdk-facade-set-names-');
  try {
    const org = appsOrg();
    const sdk = compatSdk(org, path.join(dir, 'ws'));
    const page = ['aaaaaaaa-0000-4000-8000-000000000009'];
    const first = await fetchAppsForPages(sdk, page, { excludeAppUnique: 'co_self' });
    assert.equal(first.ok, true);
    assert.deepEqual(first.unreadable, []);
    assert.deepEqual(org.lookups, { appmodule: 1, appmodulecomponent: 1, sitemap: 1 });
    const seen = [];
    const view = sdk.withTransport((t) => ({ ...['get', 'post', 'patch', 'delete'].reduce((o, verb) => ({ ...o, [verb]: (url, ...rest) => (seen.push(url), t[verb](url, ...rest)) }), {}) }));
    assert.equal((await fetchAppsForPages(view, page, { excludeAppUnique: 'co_self' })).ok, true);
    assert.deepEqual(org.lookups, { appmodule: 1, appmodulecomponent: 1, sitemap: 1 });
    assert.ok(seen.length > 0 && !seen.some((url) => SET_NAME_LOOKUP.test(decodeURIComponent(url))), seen.join('\n'));
    sdk.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a lookup that failed, was lost or answered no usable name is not remembered: the next caller asks again (control: a good answer is)', { skip }, async () => {
  const dir = makeTempDir('sdk-facade-set-names-failed-');
  try {
    const answers = [
      // A failure whose body still names the table: only the status tells it from an answer.
      { status: 503, headers: {}, body: { EntitySetName: 'appmodules', error: { message: 'busy' } } },
      // Below 500 and not 503: a refusal is never an answer either, whatever its body names.
      { status: 404, headers: {}, body: { EntitySetName: 'appmodules', error: { message: 'not found' } } },
      { status: 429, headers: { 'retry-after': '0' }, body: { EntitySetName: 'appmodules', error: { message: 'throttled' } } },
      { status: 403, headers: {}, body: { EntitySetName: 'appmodules', error: { message: 'forbidden' } } },
      'lost',
      { status: 200, headers: {}, body: { EntitySetName: 'app modules' } },
      { status: 200, headers: {}, body: {} },
    ];
    const org = appsOrg({ lookup: (entity, n) => {
      const planted = answers[n - 1];
      if (planted === 'lost') throw new Error('socket hang up');
      return planted || { status: 200, headers: {}, body: { EntitySetName: SET_NAMES[entity] } };
    } });
    const sdk = compatSdk(org, path.join(dir, 'ws'));
    const read = () => sdk.queryRecords('appmodule', { select: ['appmoduleid'], top: 1 });
    for (let n = 1; n <= answers.length; n += 1) {
      await assert.rejects(read());
      assert.equal(org.lookups.appmodule, n, `after planted answer ${n}`);
    }
    await read();
    await read();
    assert.equal(org.lookups.appmodule, answers.length + 1);
    sdk.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a lookup still in flight is shared on one connection: two callers that ask together send it once (the SDK\'s per-connection cache)', { skip }, async () => {
  // The compat memo below keeps only a settled answer, but since SDK commit 4e3a1001250e the SDK beneath it keeps each table's
  // collection name per connection and shares a lookup in flight, so two callers of one SDK send one. A scoped view is its own
  // connection and reads for itself (gate-pairs.test.js, "two live scopes reading one table's metadata").
  const dir = makeTempDir('sdk-facade-set-names-inflight-');
  try {
    const held = [];
    const org = appsOrg({ lookup: (entity) => new Promise((resolve) => held.push(() => resolve({ status: 200, headers: {}, body: { EntitySetName: SET_NAMES[entity] } }))) });
    const sdk = compatSdk(org, path.join(dir, 'ws'));
    const read = () => sdk.queryRecords('appmodule', { select: ['appmoduleid'], top: 1 });
    const both = Promise.all([read(), read()]);
    // Wait (bounded) for a second lookup to be sent; a shared lookup never sends it.
    for (let tick = 0; tick < 500 && held.length < 2; tick += 1) await new Promise(setImmediate);
    const sent = held.length;
    while (held.length) held.shift()();
    await both;
    assert.equal(sent, 1, 'one lookup was on the wire for both callers');
    assert.equal(org.lookups.appmodule, 1);
    // Settled, the name is remembered: a third caller sends none.
    await read();
    assert.equal(org.lookups.appmodule, 1);
    sdk.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('only the bare EntitySetName lookup is remembered: the SDK\'s EntitySetName,PrimaryIdAttribute read is sent each time and never answered from the memo', { skip }, async () => {
  const dir = makeTempDir('sdk-facade-set-names-wider-');
  try {
    const sent = [];
    const httpClient = {
      get: async (url) => {
        const u = decodeURIComponent(url);
        sent.push(u);
        const meta = /EntityDefinitions\(LogicalName='([^']+)'\)/.exec(u);
        if (meta) return { status: 200, headers: {}, body: { EntitySetName: `${meta[1]}s`, LogicalName: meta[1], PrimaryIdAttribute: `${meta[1]}id` } };
        return { status: 200, headers: {}, body: { value: [] } };
      },
      post: async (url, body) => ({ status: 200, headers: {}, body: { Ids: ((body && body.Targets) || []).map((_, i) => `0000000${i}-0000-4000-8000-0000000000aa`) } }),
      patch: async () => ({ status: 204, headers: {}, body: {} }),
      delete: async () => ({ status: 204, headers: {}, body: {} }),
    };
    const sdk = compatSdk({ httpClient }, path.join(dir, 'ws'));
    const seed = () => sdk.seedRecordGraph([{ entityLogical: 'new_widget', matchOn: 'new_name', records: [{ body: { new_name: 'A' }, binds: [] }] }], { createdIds: {} });
    await seed();
    await seed();
    const wider = sent.filter((u) => /EntityDefinitions\(LogicalName='new_widget'\)\?\$select=EntitySetName,PrimaryIdAttribute$/.test(u));
    assert.equal(wider.length, 2, sent.join('\n'));
    sdk.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('two SDKs share no collection name, not even from one factory over the same client: each environment, and each run, is asked on its own', { skip }, async () => {
  const dir = makeTempDir('sdk-facade-set-names-two-');
  try {
    const org = appsOrg();
    const make = createMakerSdkFactory(SDK_CORE, { parseUrl: (t) => new URL(t) });
    const one = compatSdk(org, path.join(dir, 'one'), undefined, make);
    const two = compatSdk(org, path.join(dir, 'two'), 'https://fabrikam.crm.dynamics.com', make);
    await one.queryRecords('appmodule', { select: ['appmoduleid'], top: 1 });
    await two.queryRecords('appmodule', { select: ['appmoduleid'], top: 1 });
    await one.queryRecords('appmodule', { select: ['appmoduleid'], top: 1 });
    await two.queryRecords('appmodule', { select: ['appmoduleid'], top: 1 });
    assert.equal(org.lookups.appmodule, 2);
    // A later run in the same environment asks again: the names last no longer than the SDK that asked.
    one.dispose();
    const again = compatSdk(org, path.join(dir, 'again'), undefined, make);
    await again.queryRecords('appmodule', { select: ['appmoduleid'], top: 1 });
    assert.equal(org.lookups.appmodule, 3);
    again.dispose();
    two.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
