'use strict'; // @test area=hosts layer=recorded kind=golden
// THE ROUTE ORACLE: WHAT REACHES DATAVERSE FOR ONE SLICE OF WORK, ON EVERY ROUTE A CALLER TAKES TO THE SDK, AGAINST A RECORDING THAT
// NEVER CHANGES.
//
// One vertical slice — a publisher and a solution, a table with two columns (one of them naming no label language), a declared view
// created and pushed, then its column set changed and pushed again, one publish, and the teardown of the view, the table and the
// solution — is sent over a stateful fake Dataverse (helpers/fake-lifecycle-org.js) through the SDK bundle
// (scripts/vendor/cds-maker-sdk.v2.core.cjs, with the Node adapters beside it), each SDK made the way the command line makes it (the
// host's decorations: host/maker-sdk.js withVendoredCompiler). Its request trail is compared with the RECORDING
// (fixtures/sdk-route-trail.recorded.json): the trail the retired SDK bundle sent for the same slice over the same fake, recorded with
// trailOf while that bundle was still vendored — request by request: method, path with query, the headers that change what Dataverse
// does, and the WHOLE body (GUIDs numbered in order of first appearance, timestamps masked), compared position by position. Every
// difference that remains is listed in KNOWN_DIFFERENCES at its exact place in the recording, with the SDK change that explains it;
// anything else, a request sent one place out included, fails. The recording is history: it is never re-recorded (the
// bundle that sent it is no longer vendored), and its sha256 is pinned below, so it cannot be edited to agree with a new trail.
//
// The slice runs along each ROUTE (ROUTES) a caller can take to the SDK today:
//   session   the SDK session's bound members (engine/transport/sdk-session.js openSdkSession, its `members`): each member where the
//             session places it (dataverse-shim.js PLACEMENT), with the label language the session was opened with filled in.
//   families  the SDK's own API families, made over the session's connection (the view's CONNECTION): the call shape a call site takes
//             when it leaves the facade. Each call names its family, and the caller names a label's language itself. The authoring
//             session's members (the workspace, artifacts, push and publish) have no family of their own on the session's view, so this
//             route reaches them through the view's `members`.
//   facade    the retired SDK's one object (engine/transport/sdk-facade.js), which the call sites still use. This route goes when the
//             facade is deleted; the recording stays.
// A call site that moves from one route to another therefore cannot change what reaches Dataverse without failing here first.
//
// The cases after the slice pin what else a caller reaches through the session — the raw `dataverse` client, a transport view, the
// remembered collection names, the members it lacks — on each HOME (HOMES) that hands it out: the session's own view and the facade over it.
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
const { openSdkSession, CONNECTION } = require('../../../../../plugins/model-apps/engine/transport/sdk-session.js');

const SDK_NODE_PATH = path.join(PLUGIN_ROOT, 'scripts', 'vendor', 'cds-maker-sdk.node.cjs');
// Node adapters first: they install the headless `window` the hosted core needs at load, then require the core.
const SDK_NODE = fs.existsSync(SDK_NODE_PATH) ? require(SDK_NODE_PATH) : null;
const SDK_CORE = SDK_NODE ? require(path.join(PLUGIN_ROOT, 'scripts', 'vendor', 'cds-maker-sdk.v2.core.cjs')) : null;
const skip = SDK_CORE ? false : 'the SDK bundle is not vendored (build it with _vendor-build/build.js)';
const parseUrl = (text) => new URL(text);

// The headers that change what Dataverse does with a request. Transport bookkeeping (authorization, user agent, request ids, accept,
// content-length) is the host's and identical by construction.
const MEANINGFUL_HEADERS = ['mscrm.solutionuniquename', 'if-match', 'if-none-match', 'consistency', 'prefer', 'mscrm.suppressduplicatedetection', 'mscrm.mergelabels', 'content-type'];

// A family of the SDK made over a session's connection, once per session view (as the session makes each of its own once), by the name
// the session places its members under: `schema` is the bundle's createSchemaApi, `solutions` its createSolutionsApi.
const familiesOf = new WeakMap();
function familyOf(view, family) {
  if (!familiesOf.has(view)) familiesOf.set(view, new Map());
  const made = familiesOf.get(view);
  if (!made.has(family)) made.set(family, SDK_CORE[`create${family[0].toUpperCase()}${family.slice(1)}Api`](view[CONNECTION]));
  return made.get(family);
}

// Each route: `open()` answers the function that makes one SDK from the retired call shape's options, decorated as the command line
// decorates it; `call(sdk, family, member, args)` calls one member the way a caller on that route does; `namesLanguage` says whether a
// caller on the route names a label's language itself (a family is never given one to fill in).
const ROUTES = {
  session: {
    open: () => withVendoredCompiler((options) => openSdkSession(SDK_CORE, { parseUrl }, options)),
    call: (sdk, family, member, args) => sdk.members[member](...args),
    namesLanguage: false,
  },
  families: {
    open: () => withVendoredCompiler((options) => openSdkSession(SDK_CORE, { parseUrl }, options)),
    call: (sdk, family, member, args) => (family === 'session' ? sdk.members[member](...args) : familyOf(sdk, family)[member](...args)),
    namesLanguage: true,
  },
  facade: {
    open: () => withVendoredCompiler(createMakerSdkFactory(SDK_CORE, { parseUrl })),
    call: (sdk, family, member, args) => sdk[member](...args),
    namesLanguage: false,
  },
};

// Run the slice along `route` and answer the org's requests. Each step names the SDK family that owns its member (the authoring session's
// own members are `session`), so the families route calls it there; a step that names the wrong family fails on that route.
// `names`, `httpClient` and `workspaceDir` let a live run reuse this exact slice against a real org with run-unique names.
async function runSlice(route, org, { log = () => {}, names = {}, httpClient: liveClient, workspaceDir } = {}) {
  const { prefix: PREFIX = 'mapoc', solution: SOLUTION = 'MapocSlice', viewId: VIEW_ID = '33333333-0000-4000-8000-000000000001' } = names;
  const TABLE = `${PREFIX}_item`;
  const dir = workspaceDir || makeTempDir('sdk-routes-');
  const httpClient = liveClient || createAzHttpClient(org.origin, { getToken: async () => 'token', request: org.request, sleep: async () => {} });
  const create = route.open();
  const made = [];
  const make = (extra = {}) => {
    const sdk = create({ workspaceStorage: SDK_NODE.createNodeWorkspaceStorage(path.join(dir, extra.solutionUniqueName || 'none')), instanceUrl: org.origin, httpClient, ...extra });
    made.push(sdk);
    return sdk;
  };
  const call = (sdk, family, member, ...args) => route.call(sdk, family, member, args);
  try {
    const provision = make();
    log('createPublisher');
    const publisher = await call(provision, 'solutions', 'createPublisher', { uniqueName: `${PREFIX}publisher`, friendlyName: `${PREFIX} publisher`, prefix: PREFIX });
    log('createSolution');
    const solution = await call(provision, 'solutions', 'createSolution', { uniqueName: SOLUTION, friendlyName: 'Mapoc slice', publisherId: publisher.id });
    // The SDK is told the organization's language, as a caller that resolved it does. The retired SDK used it for artifact labels only and
    // wrote a schema label that names no language in 1033 regardless; the session fills that label from it, so the trail is the same.
    // (A session told no language passes such a label on as it is, and the SDK refuses it: see the case below.)
    const sdk = make({ solutionUniqueName: SOLUTION, languageCode: 1033 });
    await call(sdk, 'session', 'initWorkspace');
    log('createTable');
    await call(sdk, 'schema', 'createTable', { schemaName: `${PREFIX}_Item`, displayName: 'Item', pluralName: 'Items', primaryColumnSchemaName: `${PREFIX}_Name`, primaryColumnDisplayName: 'Name', hasNotes: false, languageCode: 1033, primaryColumnMaxLength: 100 });
    log('createColumns');
    // The second column names no language: the retired SDK wrote it in 1033; the session writes it in its own language; a caller of the
    // family names that language, as it names it for the first column.
    const quantity = { schemaName: `${PREFIX}_Qty`, displayName: 'Quantity', type: 'integer', required: 'None' };
    await call(sdk, 'schema', 'createColumns', TABLE, [
      { schemaName: `${PREFIX}_Code`, displayName: 'Code', type: 'string', maxLength: 50, required: 'None', languageCode: 1033 },
      route.namesLanguage ? { ...quantity, languageCode: 1033 } : quantity,
    ]);
    const { intent, errors } = compileViewIntent({ entity: TABLE, name: 'Mapoc items', columns: [`${PREFIX}_name`, `${PREFIX}_code`] });
    assert.deepEqual(errors, []);
    log('createArtifact view');
    await call(sdk, 'session', 'createArtifact', 'view', { ...viewCreateArtifact(intent), id: VIEW_ID });
    log('pushArtifact view (create)');
    await call(sdk, 'session', 'pushArtifact', 'view', VIEW_ID);
    log('fetchArtifact view');
    await call(sdk, 'session', 'fetchArtifact', 'view', VIEW_ID);
    const current = await call(sdk, 'session', 'getArtifact', 'view', VIEW_ID);
    log('updateElement /columns');
    await call(sdk, 'session', 'updateElement', 'view', VIEW_ID, '/columns', [...current.columns, { name: `${PREFIX}_qty`, width: 100 }].map((c, i) => ({ ...c, order: i })));
    log('pushArtifact view (update)');
    await call(sdk, 'session', 'pushArtifact', 'view', VIEW_ID);
    log('publishArtifacts');
    const published = await call(sdk, 'session', 'publishArtifacts', [{ type: 'view', id: VIEW_ID }]);
    log('deleteRemoteArtifact view');
    await call(sdk, 'session', 'deleteRemoteArtifact', 'view', VIEW_ID);
    log('deleteTable');
    await call(sdk, 'schema', 'deleteTable', TABLE);
    log('deleteSolution');
    await call(provision, 'solutions', 'deleteSolution', solution.id);
    return { publisherId: publisher.id, solutionId: solution.id, tableLogicalName: TABLE, viewId: VIEW_ID, published: published.map((p) => p.status || p.outcome) };
  } finally {
    for (const sdk of made) if (typeof sdk.dispose === 'function') sdk.dispose();
    if (!workspaceDir) fs.rmSync(dir, { recursive: true, force: true });
  }
}

// The trail, one line per request: `METHOD path {headers} body`. GUIDs are numbered in order of first appearance across the WHOLE
// trail (so the same id in two requests reads the same, and an id sent in a different place is a difference), timestamps masked.
// A `$batch` is one line for the envelope and one `    > ` line for each operation in it, e.g.
//   POST /$batch {"content-type":"multipart/mixed;boundary=batch_#3"} -> 200
//       > POST /EntityDefinitions(LogicalName='mapoc_item')/Attributes {"content-type":"application/json;type=entry",…} {…}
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

// What differs between two trails: a line-level LCS diff, so a request added or removed reads as one line, not a cascade. A reading aid only,
// printed with a failure: the oracle itself compares position by position (trailFindings).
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

// The requests the known differences and the regression cases below name, as lines of a trail (see trailOf).
const VIEW_ID_READ = /^GET \/savedqueries\(#4\)\?\$select=savedqueryid -> 200$/;
const VIEW_BODY_READ = /^GET \/savedqueries\(#4\)\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublished\(\)\?\$select=savedqueryid,name,description,fetchxml,layoutxml,querytype,returnedtypecode,isdefault -> 200$/;
const VIEW_PATCH = /^PATCH \/savedqueries\(#4\)\?/;
const UNGUARDED_VIEW_DELETE = /^DELETE \/savedqueries\(#4\) \{"mscrm\.solutionuniquename":"MapocSlice"\} -> 204$/;
const GUARDED_VIEW_DELETE = /^DELETE \/savedqueries\(#4\) \{"if-match":"W\/\\"\d+\\"","mscrm\.solutionuniquename":"MapocSlice"\} -> 204$/;
const BUSINESS_RULE_READ = /^GET \/workflows\?\$select=workflowid,name,type,statecode&\$filter=primaryentity eq 'mapoc_item' and category eq 2 and \(type eq 1 or type eq 2\) -> 200$/;
const TABLE_DELETE = /^DELETE \/EntityDefinitions\(LogicalName='mapoc_item'\) \{"mscrm\.solutionuniquename":"MapocSlice"\} -> 204$/;

// Differences between the recording and the SDK that are explained by an SDK change and do not change what Dataverse stores. Each is one
// exact place in the recording: `at`, a position in RECORDED_TRAIL (one entry per request; a `$batch` and its operations are one entry), and
// what the SDK sends there instead (`kind`):
//   omitted   the recording's request at `at` is not sent;
//   replaced  the recording's request at `at` is sent as the one line `sent` matches;
//   added     one request `sent` matches is sent right before the recording's request at `at`.
// `recorded` matches the recording's request at `at`, so an entry names the request it is about as well as its place (a case below holds each
// entry to it). The trail every route must send is the recording with these applied (EXPECTED_TRAIL), and a route's trail is compared
// with it POSITION BY POSITION (trailFindings): the same length, and at each position the recorded request itself or the one its entry
// allows. So a difference is accepted only at the place it is listed, and any request sent one place earlier or later than the
// recording has it fails, with no ordering rule to write for it (the sweep below swaps every pair of neighbours to show it). The
// differences are the SDK's, not a route's: every route must show exactly these.
const KNOWN_DIFFERENCES = [
  // The retired SDK's publishArtifacts bracketed the PublishXml with reads of the view the slice edits (savedqueries #4): before it, the
  // view's unpublished body and then its id (recording [10] and [11], right after the view's PATCH at [9]), to take a before-image; after
  // it, the id and the body again ([13] and [14]), to adopt the post-publish version as its concurrency token. The SDK adopts no token at
  // publish (its publishArtifacts sends the PublishXml alone), so it sends neither read before the PublishXml. The two after it are still
  // sent, as the recording has them: the SDK's guarded view delete (below) reads a clean copy of the view first. Reads only: nothing
  // Dataverse stores changes.
  { at: 10, kind: 'omitted', recorded: VIEW_BODY_READ },
  { at: 11, kind: 'omitted', recorded: VIEW_ID_READ },
  // The view's remote delete is guarded in the SDK, so a delete never removes an edit it has not seen: it is sent with the version it
  // has just fetched (the reads at [13] and [14]) as `If-Match`, so a view someone else changed since that fetch is refused (412) rather
  // than deleted. The retired SDK sent it unconditionally. The same DELETE otherwise: same path, same solution header, no body.
  { at: 15, kind: 'replaced', recorded: UNGUARDED_VIEW_DELETE, sent: GUARDED_VIEW_DELETE },
  // deleteTable first checks that the table has no business rules left (`workflows` of category 2 whose primary entity is the table), and
  // refuses the delete if it has; so the read is sent right before the table's DELETE ([16]), which is the recording's, byte for byte.
  { at: 16, kind: 'added', recorded: TABLE_DELETE, sent: BUSINESS_RULE_READ },
];
// The positions in `trail` of the lines any of `patterns` matches.
const indicesOf = (trail, ...patterns) => trail.map((line, at) => (patterns.some((p) => p.test(line)) ? at : -1)).filter((at) => at >= 0);

// The recording (see the header). It is history: never re-recorded, because the bundle that sent it is no longer vendored. Its
// description still names the test and the bundle it was recorded with, by their names at the time.
const RECORDING = path.join(__dirname, 'fixtures', 'sdk-route-trail.recorded.json');
const RECORDED_TRAIL = require(RECORDING).trail;

// The recording's sha256 when it was committed (line ends read as LF, so a checkout that writes CRLF hashes the same): an edit to the
// history fails here, not only when a trail line it changes happens to be compared.
test('the recorded route trail is the recording as committed', () => {
  const text = fs.readFileSync(RECORDING, 'utf8').replace(/\r\n/g, '\n');
  assert.equal(require('node:crypto').createHash('sha256').update(text, 'utf8').digest('hex'), '5fe07bbaee5ece0f69d43df94d5d60704c08c903e9cb613f5cb3cfda907647a6');
});

test('the recorded route trail is the whole slice: its writes run from the publisher to the solution delete', () => {
  const writes = RECORDED_TRAIL.filter((line) => !line.startsWith('GET '));
  assert.ok(RECORDED_TRAIL.length > 10);
  assert.match(writes[0], /^POST \/publishers /);
  assert.match(writes[writes.length - 1], /^DELETE \/solutions\(#\d+\) /);
});

test('each known difference is one exact place in the recording, and names the recorded request at that place', () => {
  const kinds = { omitted: false, replaced: true, added: true };
  const replacedAt = new Set();
  for (const known of KNOWN_DIFFERENCES) {
    assert.ok(known.kind in kinds, `a known difference's kind: ${known.kind}`);
    assert.ok(Number.isInteger(known.at) && known.at >= 0 && known.at < RECORDED_TRAIL.length, `${known.kind} at [${known.at}] is a place in the recording`);
    assert.match(RECORDED_TRAIL[known.at], known.recorded, `${known.kind} at [${known.at}] names the recorded request there`);
    assert.equal(known.sent instanceof RegExp, kinds[known.kind], `${known.kind} at [${known.at}] names a sent request only when it sends one`);
    if (known.kind !== 'added') {
      assert.ok(!replacedAt.has(known.at), `one recorded request at [${known.at}] is omitted or replaced once`);
      replacedAt.add(known.at);
    }
  }
});

// The trail every route must send: the recording with KNOWN_DIFFERENCES applied, in order. Each entry is either the recorded request
// itself (`line`) or the one request an entry allows there (`sent`), with the recording position it stands for (`at`).
const EXPECTED_TRAIL = RECORDED_TRAIL.flatMap((line, at) => {
  const here = KNOWN_DIFFERENCES.filter((known) => known.at === at);
  const added = here.filter((known) => known.kind === 'added').map((known) => ({ at, sent: known.sent, kind: 'added' }));
  const instead = here.find((known) => known.kind !== 'added');
  if (!instead) return [...added, { at, line }];
  return instead.kind === 'omitted' ? added : [...added, { at, sent: instead.sent, kind: 'replaced' }];
});
const expectedText = (expected) => (expected.line !== undefined ? `recording [${expected.at}] ${expected.line}` : `${expected.kind} at recording [${expected.at}] ${expected.sent}`);

// Everything that keeps `sent` from being EXPECTED_TRAIL, one sentence per position that differs; empty when it is that trail. Positional
// by construction: a request at another position than the recording gives it is a finding, whatever the request is.
function trailFindings(sent) {
  const findings = [];
  for (let k = 0; k < Math.max(sent.length, EXPECTED_TRAIL.length); k += 1) {
    const expected = EXPECTED_TRAIL[k];
    if (!expected) findings.push(`[${k}] sent past the end of the expected trail: ${sent[k]}`);
    else if (k >= sent.length) findings.push(`[${k}] not sent: ${expectedText(expected)}`);
    else if (expected.line !== undefined ? sent[k] !== expected.line : !expected.sent.test(sent[k])) findings.push(`[${k}] sent ${sent[k]}; expected ${expectedText(expected)}`);
  }
  return findings;
}

// Each route's slice is run once per file run; the route's case and the cases that change its trail read the same run.
const trailsOf = new Map();
const trailOnce = (name) => {
  if (!trailsOf.has(name)) {
    trailsOf.set(name, (async () => {
      const org = createLifecycleOrg();
      const result = await runSlice(ROUTES[name], org);
      return { result, unexpected: org.unexpected, sent: trailOf(org.requests) };
    })());
  }
  return trailsOf.get(name);
};

for (const name of Object.keys(ROUTES)) {
  test(`the ${name} route sends the recorded trail for the slice, but for the known differences`, { skip }, async () => {
    const { result, unexpected, sent } = await trailOnce(name);
    assert.deepEqual(unexpected, []);
    assert.ok(result.solutionId);
    // SDK_ROUTE_TRAIL_DIR=<folder> writes the recording and each route's trail there, to read a failure side by side.
    if (process.env.SDK_ROUTE_TRAIL_DIR) {
      fs.writeFileSync(path.join(process.env.SDK_ROUTE_TRAIL_DIR, 'trail.recorded.txt'), RECORDED_TRAIL.join('\n') + '\n');
      fs.writeFileSync(path.join(process.env.SDK_ROUTE_TRAIL_DIR, `trail.${name}.txt`), sent.join('\n') + '\n');
    }
    assert.deepEqual(trailFindings(sent), [], `the ${name} route's trail differs from the recording; the line diff, to read it by:\n${diffTrails(RECORDED_TRAIL, sent).join('\n')}`);
  });
}

// Regression cases: each takes the trail the session route sends and moves one of the SDK's reads past the write it is read for, as a change
// to the SDK would — the moves a count of known differences, which allowed them anywhere, once accepted. The sweep below covers them and
// every other move of one place; these name them.
// `trail` with the lines at `indices` taken out, in their order, and put back right after the one line `anchor` matches.
function movedAfter(trail, indices, anchor) {
  assert.ok(indices.length && indices.every((index) => index >= 0), 'each line to move is in the trail');
  const rest = trail.filter((_, index) => !indices.includes(index));
  const at = rest.findIndex((line) => anchor.test(line));
  assert.ok(at >= 0, 'the anchor is in the trail');
  return [...rest.slice(0, at + 1), ...indices.map((index) => trail[index]), ...rest.slice(at + 1)];
}
const MOVED_READS = [
  ['the table delete\'s business-rule read, sent after that delete', (trail) => movedAfter(trail, indicesOf(trail, BUSINESS_RULE_READ), TABLE_DELETE)],
  // The view's reads after its publish are the guarded delete's: the LAST two, not the pair the view's edit read before its PATCH.
  ['the guarded view delete\'s two reads, sent after that delete', (trail) => movedAfter(trail, indicesOf(trail, VIEW_ID_READ, VIEW_BODY_READ).slice(-2), GUARDED_VIEW_DELETE)],
  // The view's edit reads the unpublished body right before its PATCH (the FIRST such read); sent after the PATCH, it reads the edit back.
  ['the view edit\'s unpublished-body read, sent after its PATCH', (trail) => movedAfter(trail, indicesOf(trail, VIEW_BODY_READ).slice(0, 1), VIEW_PATCH)],
];
for (const [what, move] of MOVED_READS) {
  test(`a trail with ${what} is refused`, { skip }, async () => {
    const { sent } = await trailOnce('session');
    assert.deepEqual(trailFindings(sent), [], 'the trail as sent is accepted (control)');
    const moved = move(sent);
    assert.notDeepEqual(moved, sent);
    assert.notDeepEqual(trailFindings(moved), [], `the moved trail was accepted:\n${moved.join('\n')}`);
  });
}

// The cases above move the reads a change was once seen to move; this sweep moves EVERY request one place, on every route. Each trail it
// makes swaps two neighbours: two requests, or two operations of one `$batch`. Any of them changes what Dataverse receives, in what
// order, so each must be refused. Two neighbours that are the same request (the same line) swap to the same trail: such a swap is
// invisible to Dataverse as well, so it is not tried, and the case names each one it skipped.
function neighbourSwaps(trail) {
  const swaps = [];
  for (let at = 0; at + 1 < trail.length; at += 1) {
    const swapped = [...trail];
    [swapped[at], swapped[at + 1]] = [trail[at + 1], trail[at]];
    swaps.push({ what: `requests [${at}] and [${at + 1}]`, trail: swapped, same: trail[at] === trail[at + 1] });
  }
  trail.forEach((entry, at) => {
    // A `$batch` entry is its envelope line and then one `    > ` line per operation (see trailOf).
    const [envelope, ...operations] = entry.split('\n');
    for (let k = 0; k + 1 < operations.length; k += 1) {
      const reordered = [...operations];
      [reordered[k], reordered[k + 1]] = [operations[k + 1], operations[k]];
      const swapped = [...trail];
      swapped[at] = [envelope, ...reordered].join('\n');
      swaps.push({ what: `operations ${k} and ${k + 1} of the batch at [${at}]`, trail: swapped, same: operations[k] === operations[k + 1] });
    }
  });
  return swaps;
}
for (const name of Object.keys(ROUTES)) {
  test(`every swap of two neighbouring requests on the ${name} route is refused`, { skip }, async (t) => {
    const { sent } = await trailOnce(name);
    assert.deepEqual(trailFindings(sent), [], 'the trail as sent is accepted (control)');
    const swaps = neighbourSwaps(sent);
    const operations = sent.reduce((n, entry) => n + Math.max(0, entry.split('\n').length - 2), 0);
    assert.equal(swaps.length, sent.length - 1 + operations, 'one swap for each pair of neighbouring requests and batch operations');
    const invisible = swaps.filter((swap) => swap.same).map((swap) => swap.what);
    const accepted = swaps.filter((swap) => !swap.same && trailFindings(swap.trail).length === 0).map((swap) => swap.what);
    t.diagnostic(`${name}: ${swaps.length} swaps (${sent.length - 1} of requests, ${operations} of batch operations); ${invisible.length} of identical neighbours not tried${invisible.length ? ` (${invisible.join(', ')})` : ''}; ${accepted.length} accepted`);
    assert.deepEqual(accepted, [], `swaps the ${name} route's trail accepts`);
  });
}

// ---------------------------------------------------------------------------------------------------------------------------------
// THE HOMES: the objects a caller is handed the session's pieces on. `members` is where a caller finds each placed member, `dataverse`
// the raw client, `withTransport(wrap)` another handle on a view of the same session. A home's maker is called once and answers the
// function that opens one SDK on it: the facade's factory is made once (a caller makes one per process), the session has none.
const sessionHandle = (view) => ({
  members: view.members,
  dataverse: view.dataverse,
  withTransport: (wrap) => sessionHandle(view.withTransport(wrap)),
  dispose: () => view.dispose(),
});
const facadeHandle = (sdk) => ({
  members: sdk,
  dataverse: sdk.dataverse,
  withTransport: (wrap) => facadeHandle(sdk.withTransport(wrap)),
  dispose: () => sdk.dispose(),
});
const HOMES = {
  session: (deps = { parseUrl }) => (options) => sessionHandle(openSdkSession(SDK_CORE, deps, options)),
  facade: (deps = { parseUrl }) => {
    const make = createMakerSdkFactory(SDK_CORE, deps);
    return (options) => facadeHandle(make(options));
  },
};
// One test per home for the case `name`.
function eachHome(name, body) {
  for (const [home, makerOf] of Object.entries(HOMES)) test(`${name} (${home})`, { skip }, () => body(makerOf, home));
}

test('the SDK refuses a label with no language before sending anything', { skip }, async () => {
  const org = createLifecycleOrg();
  const httpClient = createAzHttpClient(org.origin, { getToken: async () => 'token', request: org.request, sleep: async () => {} });
  const schema = SDK_CORE.createSchemaApi(SDK_CORE.createDataverseConnection({ instanceUrl: org.origin, httpClient }));
  // The SDK refuses it as a rejected promise (since SDK commit 4e3a1001250e a schema write decides its outcome asynchronously, a
  // refusal before any send included), never a synchronous throw — and sends nothing.
  await assert.rejects(schema.createColumn('account', { schemaName: 'new_X', displayName: 'X', type: 'string' }), /needs a languageCode/);
  assert.equal(org.requests.length, 0);
});

eachHome('a member fills only the language the session was given: none given, the SDK\'s refusal arrives as a rejection and nothing is sent', async (makerOf) => {
  const org = createLifecycleOrg();
  const httpClient = createAzHttpClient(org.origin, { getToken: async () => 'token', request: org.request, sleep: async () => {} });
  const open = makerOf();
  // No hard-coded 1033: a session opened with no language passes the call on as it is, and the SDK refuses it — as a REJECTION, because
  // every retired facade method was async and a caller may chain `.catch` on it.
  const sdk = open({ workspaceStorage: SDK_NODE.createNodeWorkspaceStorage(makeTempDir('sdk-routes-language-')), instanceUrl: org.origin, httpClient });
  const pending = sdk.members.createColumn('account', { schemaName: 'new_X', displayName: 'X', type: 'string' });
  assert.equal(typeof pending.then, 'function', 'a refused argument arrives as a rejected promise, as the retired SDK answered it');
  await assert.rejects(pending, /needs a languageCode/);
  sdk.dispose();
  assert.equal(org.requests.length, 0);
  // With the language the caller resolved (the organization's base language), the label is written in that language.
  const sent = [];
  const spy = { ...httpClient, post: async (url, body, headers) => { sent.push(body); return httpClient.post(url, body, headers); } };
  const french = open({ workspaceStorage: SDK_NODE.createNodeWorkspaceStorage(makeTempDir('sdk-routes-language-fr-')), instanceUrl: org.origin, httpClient: spy, languageCode: 1036 });
  await french.members.createColumn('account', { schemaName: 'new_X', displayName: 'X', type: 'string' }).catch(() => {});
  french.dispose();
  const labels = JSON.stringify(sent).match(/"LanguageCode":\d+/g) || [];
  assert.ok(labels.length > 0 && labels.every((label) => label === '"LanguageCode":1036'), `labels: ${labels.join(', ')}`);
});

eachHome('the retired SDK\'s private members the plugin reached into are not members; the public prepared push is', async (makerOf) => {
  const sdk = makerOf()({ workspaceStorage: SDK_NODE.createNodeWorkspaceStorage(makeTempDir('sdk-routes-unsupported-')), instanceUrl: 'https://contoso.crm.dynamics.com', httpClient: { get() {}, post() {}, patch() {}, delete() {} } });
  for (const member of ['executePrepared', 'prepareArtifactUnlocked', 'withArtifactLock', 'schemaWrite']) assert.equal(sdk.members[member], undefined, member);
  for (const member of ['preparePush', 'pushPrepared']) assert.equal(typeof sdk.members[member], 'function', member);
  sdk.dispose();
});

// A guard of the shared factory (collection-answers.js, app-header-writes.js) refuses a request by throwing the bundle's SdkError from
// inside the transport; the SDK passes an SdkError through and wraps anything else as a transport failure. An error built from any other
// bundle's class (the retired bundle's SdkError was one: a class of the same name and shape, foreign to the SDK) is NOT the SDK's SdkError,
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

module.exports = { runSlice, trailOf, diffTrails, ROUTES };

// The order the `dataverse` client's members read a client with no call entry (every client the command line makes): each names
// the client's method BEFORE it reads the caller's options (`httpClient.post(url, body, withSolutionHeader(options))`), and a
// member with an optional verb checks it first. A client whose methods are getters (or a Proxy) sees that order. This is a
// PINNED trace, not a differential: the expected logs are literals (written down once from the module before any gate entry
// existed), and the log is cleared after the SDK is made, so it says nothing of construction. The differential below compares the
// old module itself, construction included.
eachHome('the dataverse client reads an ungated client in the order it always did: the method, then the options (all eight members)', async (makerOf) => {
  const log = [];
  const client = {};
  for (const verb of ['get', 'post', 'patch', 'delete', 'put', 'postRaw', 'patchRaw']) {
    Object.defineProperty(client, verb, { enumerable: true, get() { log.push(`method ${verb}`); return async () => { log.push(`call ${verb}`); return { status: 204, headers: {}, body: undefined }; }; } });
  }
  const options = () => ({ get headers() { log.push('headers'); return { Prefer: 'x' }; } });
  const sdk = makerOf({ parseUrl: (t) => { log.push('parse'); return new URL(t); } })({
    workspaceStorage: SDK_NODE.createNodeWorkspaceStorage(path.join(makeTempDir('sdk-routes-order-'), 'ws')), instanceUrl: 'https://contoso.crm.dynamics.com', httpClient: client, solutionUniqueName: 'contoso',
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
});

// Old versus new, on an UNGATED transport: what the module touches while the SDK is made, while each of the eight `dataverse`
// members sends, and while a view is made with `withTransport` and sends — every lookup and call a logging Proxy sees, in order —
// and whether a Proxy that serves only the seven verbs (throwing on any other lookup) can be used at all. The old module is the
// one before a gate run's call entry existed (helpers/ungated-sdk-trace.js BASE_COMMIT): compared live when git can show it here
// (written into this test's own temporary folder and loaded from there), and through fixtures/ungated-sdk-trace.json — recorded
// from that same old module by record-ungated-sdk-trace.js, which reads it from git — on every run, a shallow clone's included.
// The helper drives the retired call shape's factory (`(core, deps) => (options) => sdk`), so the session is handed to it as one.
const UNGATED_FACTORIES = {
  session: (core, deps) => (options) => openSdkSession(core, deps, options),
  facade: createMakerSdkFactory,
};
for (const [home, factory] of Object.entries(UNGATED_FACTORIES)) {
  test(`an ungated transport is touched exactly as before the gate entry existed: construction, the eight members and a view (old module vs new; fixture recorded from the old module) (${home})`, { skip }, async () => {
    const { ungatedTraces, loadBaseCompat } = require('./helpers/ungated-sdk-trace.js');
    const dir = makeTempDir('sdk-routes-ungated-');
    const now = await ungatedTraces(factory, { SDK_CORE, SDK_NODE, dir: path.join(dir, 'now') });
    const recorded = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'ungated-sdk-trace.json'), 'utf8'));
    assert.deepEqual(now, recorded.traces);
    const base = loadBaseCompat(dir);
    if (base) assert.deepEqual(now, await ungatedTraces(base.createCompatMakerSdkFactory, { SDK_CORE, SDK_NODE, dir: path.join(dir, 'base') }));
    // Not vacuous: the named-only transport is made and used by every step.
    assert.deepEqual(Object.values(now.namedOnly).map((s) => s.out), Array(11).fill('ok'));
  });
}

// A gated call the client's call entry refuses (its scope closed, its attempt over, no claim to give) reads nothing of the
// client's: the optional verb a member needs (postBatch's postRaw, patchRaw, put) is looked up only once the entry has opened the
// call, so a refused call runs no getter of the client's at all. Both refusals an entry can answer: a door that refuses, and no
// door. The control: an entry that opens the call reads the optional verb and sends.
eachHome('a gated call its entry refuses looks up no optional verb: postBatch, patchRaw and put run no getter of the client (control: an opened call does)', async (makerOf) => {
  const dir = makeTempDir('sdk-routes-refused-');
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
  const open = makerOf();
  const seen = {};
  for (const [name, entry] of Object.entries(entries)) {
    const sdk = open({ workspaceStorage: SDK_NODE.createNodeWorkspaceStorage(path.join(dir, name)), instanceUrl: 'https://contoso.crm.dynamics.com', httpClient: client, callEntryOf: () => entry });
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
});

// THE TABLE'S COLLECTION NAME IS ASKED FOR ONCE PER SESSION. Every family call of the SDK bundle makes a fresh client that does not
// share the connection's caches, so each `queryRecords('appmodule')` asked Dataverse for `appmodules` again: a scan of the other
// apps' navigation asked once per app. The session remembers each answer for its own lifetime — shared by its views, never by another
// session — and answers it without sending, above any view's wrap, so a view's wrap never sees a lookup it then does not send. A failed,
// refused or malformed answer is not remembered: the next caller asks again.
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
const openOver = (open, org, dir, instanceUrl = 'https://contoso.crm.dynamics.com') => open({
  workspaceStorage: SDK_NODE.createNodeWorkspaceStorage(dir), instanceUrl, httpClient: org.httpClient,
});

// FACADE ONLY, until the scan's call site moves. The scan (sitemap-pages.js fetchAppsForPages) is a read call site that takes ONE object
// for both what it reads: the members by name (`queryRecords`) and the request client (dataverse-requests.js requestClientOf, the request
// port on the object itself). Only the facade lays the two out on one object: the session's view keeps its members under `members` and
// its request port on the view, so the scan cannot be handed the session as it is. The remembered names themselves are the session's,
// and the cases below pin them on both homes; they do NOT stand in for this case (a change to the request port can break the scan alone).
// WHEN THE SCAN'S READER MOVES TO THE SESSION, AND BEFORE THE FACADE IS REMOVED: port this exact scenario to the session — the same
// org, the same scan from the root and then from a transport view, the same lookup counts and the same check that the view's wrap sees
// no remembered lookup — and make it a case of both homes (eachHome) for as long as the facade remains.
test('a scan of three other apps asks for each collection name once, through the SDK and its views alike; a view\'s wrap never sees a remembered lookup (facade)', { skip }, async () => {
  const { fetchAppsForPages } = require('../../../../../plugins/model-apps/engine/features/app/sitemap-pages.js');
  const org = appsOrg();
  const sdk = openOver(HOMES.facade(), org, path.join(makeTempDir('sdk-routes-set-names-'), 'ws'));
  const page = ['aaaaaaaa-0000-4000-8000-000000000009'];
  const first = await fetchAppsForPages(sdk.members, page, { excludeAppUnique: 'co_self' });
  assert.equal(first.ok, true);
  assert.deepEqual(first.unreadable, []);
  assert.deepEqual(org.lookups, { appmodule: 1, appmodulecomponent: 1, sitemap: 1 });
  const seen = [];
  const view = sdk.withTransport((t) => ({ ...['get', 'post', 'patch', 'delete'].reduce((o, verb) => ({ ...o, [verb]: (url, ...rest) => (seen.push(url), t[verb](url, ...rest)) }), {}) }));
  assert.equal((await fetchAppsForPages(view.members, page, { excludeAppUnique: 'co_self' })).ok, true);
  assert.deepEqual(org.lookups, { appmodule: 1, appmodulecomponent: 1, sitemap: 1 });
  assert.ok(seen.length > 0 && !seen.some((url) => SET_NAME_LOOKUP.test(decodeURIComponent(url))), seen.join('\n'));
  sdk.dispose();
});

eachHome('a lookup that failed, was lost or answered no usable name is not remembered: the next caller asks again (control: a good answer is)', async (makerOf) => {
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
  const sdk = openOver(makerOf(), org, path.join(makeTempDir('sdk-routes-set-names-failed-'), 'ws'));
  const read = () => sdk.members.queryRecords('appmodule', { select: ['appmoduleid'], top: 1 });
  for (let n = 1; n <= answers.length; n += 1) {
    await assert.rejects(read());
    assert.equal(org.lookups.appmodule, n, `after planted answer ${n}`);
  }
  await read();
  await read();
  assert.equal(org.lookups.appmodule, answers.length + 1);
  sdk.dispose();
});

eachHome('a lookup still in flight is shared on one connection: two callers that ask together send it once (the SDK\'s per-connection cache)', async (makerOf) => {
  // The session's memo keeps only a settled answer, but since SDK commit 4e3a1001250e the SDK beneath it keeps each table's
  // collection name per connection and shares a lookup in flight, so two callers of one session send one. A scoped view is its own
  // connection and reads for itself (gate-pairs.test.js, "two live scopes reading one table's metadata").
  const held = [];
  const org = appsOrg({ lookup: (entity) => new Promise((resolve) => held.push(() => resolve({ status: 200, headers: {}, body: { EntitySetName: SET_NAMES[entity] } }))) });
  const sdk = openOver(makerOf(), org, path.join(makeTempDir('sdk-routes-set-names-inflight-'), 'ws'));
  const read = () => sdk.members.queryRecords('appmodule', { select: ['appmoduleid'], top: 1 });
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
});

eachHome('only the bare EntitySetName lookup is remembered: the SDK\'s EntitySetName,PrimaryIdAttribute read is sent each time and never answered from the memo', async (makerOf) => {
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
  const sdk = openOver(makerOf(), { httpClient }, path.join(makeTempDir('sdk-routes-set-names-wider-'), 'ws'));
  const seed = () => sdk.members.seedRecordGraph([{ entityLogical: 'new_widget', matchOn: 'new_name', records: [{ body: { new_name: 'A' }, binds: [] }] }], { createdIds: {} });
  await seed();
  await seed();
  const wider = sent.filter((u) => /EntityDefinitions\(LogicalName='new_widget'\)\?\$select=EntitySetName,PrimaryIdAttribute$/.test(u));
  assert.equal(wider.length, 2, sent.join('\n'));
  sdk.dispose();
});

eachHome('two SDKs share no collection name, not even from one maker over the same client: each environment, and each run, is asked on its own', async (makerOf) => {
  const dir = makeTempDir('sdk-routes-set-names-two-');
  const org = appsOrg();
  const open = makerOf();
  const one = openOver(open, org, path.join(dir, 'one'));
  const two = openOver(open, org, path.join(dir, 'two'), 'https://fabrikam.crm.dynamics.com');
  await one.members.queryRecords('appmodule', { select: ['appmoduleid'], top: 1 });
  await two.members.queryRecords('appmodule', { select: ['appmoduleid'], top: 1 });
  await one.members.queryRecords('appmodule', { select: ['appmoduleid'], top: 1 });
  await two.members.queryRecords('appmodule', { select: ['appmoduleid'], top: 1 });
  assert.equal(org.lookups.appmodule, 2);
  // A later run in the same environment asks again: the names last no longer than the SDK that asked.
  one.dispose();
  const again = openOver(open, org, path.join(dir, 'again'));
  await again.members.queryRecords('appmodule', { select: ['appmoduleid'], top: 1 });
  assert.equal(org.lookups.appmodule, 3);
  again.dispose();
  two.dispose();
});
