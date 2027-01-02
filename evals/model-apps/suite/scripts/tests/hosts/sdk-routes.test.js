'use strict'; // @test area=hosts layer=recorded kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// THE ROUTE ORACLE: WHAT REACHES DATAVERSE FOR ONE SLICE OF WORK, ON EVERY ROUTE A CALLER TAKES TO THE SDK, AGAINST A RECORDING THAT
// NEVER CHANGES.
//
// One vertical slice — a publisher and a solution, a table with two columns (one of them naming no label language), a declared view
// created and pushed, then its column set changed and pushed again, one publish, and the teardown of the view, the table and the
// solution — is sent over a stateful fake Dataverse (helpers/fake-lifecycle-org.js) through the SDK bundle
// (scripts/vendor/cds-maker-sdk.core.cjs, with the Node adapters beside it), each SDK made the way the command line makes it (the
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
//             session places it (sdk-families.js PLACEMENT), with the label language the session was opened with filled in.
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
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { trailOf } = require('../helpers/sdk-trail.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { withVendoredCompiler } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { compileViewIntent, viewCreateArtifact } = require('../../../../../../plugins/model-apps/engine/managed/view-reconcile.js');
const { createMakerSdkFactory } = require('../../../../../../plugins/model-apps/engine/transport/sdk-facade.js');
const { openSdkSession, CONNECTION } = require('../../../../../../plugins/model-apps/engine/transport/sdk-session.js');
const { FAMILIES, FAMILY_NAMES, familiesOf: placedFamilies } = require('../../../../../../plugins/model-apps/engine/support/sdk-families.js');

const SDK_NODE_PATH = path.join(PLUGIN_ROOT, 'scripts', 'vendor', 'cds-maker-sdk.node.cjs');
// Node adapters first, in the order host/sdk-bundle.js loads them, then the core.
const SDK_NODE = fs.existsSync(SDK_NODE_PATH) ? require(SDK_NODE_PATH) : null;
const SDK_CORE = SDK_NODE ? require(path.join(PLUGIN_ROOT, 'scripts', 'vendor', 'cds-maker-sdk.core.cjs')) : null;
const skip = SDK_CORE ? false : 'the SDK bundle is not vendored (build it with _vendor-build/build.js)';
const parseUrl = (text) => new URL(text);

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
const RECORDING = path.join(SORTED_TESTS_DIR, 'fixtures', 'sdk-route-trail.recorded.json');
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
// the raw client, `holder` the one object a reader is handed (its families and its request port, engine/support/sdk-families.js and
// dataverse-requests.js), `withTransport(wrap)` another handle on a view of the same session. A home's maker is called once and answers the
// function that opens one SDK on it: the facade's factory is made once (a caller makes one per process), the session has none.
const sessionHandle = (view) => ({
  members: view.members,
  holder: view,
  dataverse: view.dataverse,
  withTransport: (wrap) => sessionHandle(view.withTransport(wrap)),
  dispose: () => view.dispose(),
});
const facadeHandle = (sdk) => ({
  members: sdk,
  holder: sdk,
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
// release's this one replaces (helpers/ungated-sdk-trace.js): compared live where that release is available, CI included, and through
// fixtures/ungated-sdk-trace.json, recorded from that release by record-ungated-sdk-trace.js, on every run.
// The helper drives the retired call shape's factory (`(core, deps) => (options) => sdk`), so the session is handed to it as one.
const UNGATED_FACTORIES = {
  session: (core, deps) => (options) => openSdkSession(core, deps, options),
  facade: createMakerSdkFactory,
};
for (const [home, factory] of Object.entries(UNGATED_FACTORIES)) {
  test(`an ungated transport is touched exactly as before the gate entry existed: construction, the eight members and a view (old module vs new; fixture recorded from the old module) (${home})`, { skip }, async () => {
    const { ungatedTraces, baseFactory } = require('../helpers/ungated-sdk-trace.js');
    const dir = makeTempDir('sdk-routes-ungated-');
    const now = await ungatedTraces(factory, { SDK_CORE, SDK_NODE, dir: path.join(dir, 'now') });
    const recorded = JSON.parse(fs.readFileSync(path.join(SORTED_TESTS_DIR, 'fixtures', 'ungated-sdk-trace.json'), 'utf8'));
    assert.deepEqual(now, recorded.traces);
    const base = baseFactory();
    if (base) assert.deepEqual(now, await ungatedTraces(base, { SDK_CORE, SDK_NODE, dir: path.join(dir, 'base') }));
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
// refused or malformed answer is not remembered: the next caller asks again. A platform table's name is known and never asked for
// (engine/transport/dataverse-shim.js KNOWN_SET_NAMES), so these cases read a custom table, whose name only the environment can say.
const SET_NAMES = { contoso_ticket: 'contoso_tickets' };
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
    if (/contoso_tickets\?/.test(u)) return ok([]);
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

// The scan (sitemap-pages.js fetchAppsForPages) is a read call site that takes ONE object for both what it reads: the SDK's records
// family (sdk-families.js familiesOf) and the request client (dataverse-requests.js requestClientOf). The session's view carries both, as
// the facade over it does, so the scan is handed either home's holder as it is - the same org, the same scan from the root and then from
// a transport view, the same lookup counts, and a view's wrap that sees no remembered lookup. Until the scan's reader left the facade
// this case ran on the facade alone; the remembered names are the session's, and the cases below pin them on both homes too, but they
// do NOT stand in for this case (a change to the families or the request port can break the scan alone).
eachHome('a scan of three other apps asks for no collection name, through the SDK and its views alike: the platform\'s tables are known', async (makerOf) => {
  const { fetchAppsForPages } = require('../../../../../../plugins/model-apps/engine/features/app/sitemap-pages.js');
  const org = appsOrg();
  const sdk = openOver(makerOf(), org, path.join(makeTempDir('sdk-routes-set-names-'), 'ws'));
  const page = ['aaaaaaaa-0000-4000-8000-000000000009'];
  const first = await fetchAppsForPages(sdk.holder, page, { excludeAppUnique: 'co_self' });
  assert.equal(first.ok, true);
  assert.deepEqual(first.unreadable, []);
  assert.deepEqual(org.lookups, {});
  const seen = [];
  const view = sdk.withTransport((t) => ({ ...['get', 'post', 'patch', 'delete'].reduce((o, verb) => ({ ...o, [verb]: (url, ...rest) => (seen.push(url), t[verb](url, ...rest)) }), {}) }));
  assert.equal((await fetchAppsForPages(view.holder, page, { excludeAppUnique: 'co_self' })).ok, true);
  assert.deepEqual(org.lookups, {});
  assert.ok(seen.length > 0 && !seen.some((url) => SET_NAME_LOOKUP.test(decodeURIComponent(url))), seen.join('\n'));
  sdk.dispose();
});

eachHome('a lookup that failed, was lost or answered no usable name is not remembered: the next caller asks again (control: a good answer is)', async (makerOf) => {
  const answers = [
    // A failure whose body still names the table: only the status tells it from an answer.
    { status: 503, headers: {}, body: { EntitySetName: 'contoso_tickets', error: { message: 'busy' } } },
    // Below 500 and not 503: a refusal is never an answer either, whatever its body names.
    { status: 404, headers: {}, body: { EntitySetName: 'contoso_tickets', error: { message: 'not found' } } },
    { status: 429, headers: { 'retry-after': '0' }, body: { EntitySetName: 'contoso_tickets', error: { message: 'throttled' } } },
    { status: 403, headers: {}, body: { EntitySetName: 'contoso_tickets', error: { message: 'forbidden' } } },
    'lost',
    { status: 200, headers: {}, body: { EntitySetName: 'contoso tickets' } },
    { status: 200, headers: {}, body: {} },
  ];
  const org = appsOrg({ lookup: (entity, n) => {
    const planted = answers[n - 1];
    if (planted === 'lost') throw new Error('socket hang up');
    return planted || { status: 200, headers: {}, body: { EntitySetName: SET_NAMES[entity] } };
  } });
  const sdk = openOver(makerOf(), org, path.join(makeTempDir('sdk-routes-set-names-failed-'), 'ws'));
  const read = () => sdk.members.queryRecords('contoso_ticket', { select: ['contoso_name'], top: 1 });
  for (let n = 1; n <= answers.length; n += 1) {
    await assert.rejects(read());
    assert.equal(org.lookups.contoso_ticket, n, `after planted answer ${n}`);
  }
  await read();
  await read();
  assert.equal(org.lookups.contoso_ticket, answers.length + 1);
  sdk.dispose();
});

eachHome('a lookup still in flight is shared on one connection: two callers that ask together send it once (the SDK\'s per-connection cache)', async (makerOf) => {
  // The session's memo keeps only a settled answer, but since SDK commit 4e3a1001250e the SDK beneath it keeps each table's
  // collection name per connection and shares a lookup in flight, so two callers of one session send one. A scoped view is its own
  // connection and reads for itself (gate-pairs.test.js, "two live scopes reading one table's metadata").
  const held = [];
  const org = appsOrg({ lookup: (entity) => new Promise((resolve) => held.push(() => resolve({ status: 200, headers: {}, body: { EntitySetName: SET_NAMES[entity] } }))) });
  const sdk = openOver(makerOf(), org, path.join(makeTempDir('sdk-routes-set-names-inflight-'), 'ws'));
  const read = () => sdk.members.queryRecords('contoso_ticket', { select: ['contoso_name'], top: 1 });
  const both = Promise.all([read(), read()]);
  // Wait (bounded) for a second lookup to be sent; a shared lookup never sends it.
  for (let tick = 0; tick < 500 && held.length < 2; tick += 1) await new Promise(setImmediate);
  const sent = held.length;
  while (held.length) held.shift()();
  await both;
  assert.equal(sent, 1, 'one lookup was on the wire for both callers');
  assert.equal(org.lookups.contoso_ticket, 1);
  // Settled, the name is remembered: a third caller sends none.
  await read();
  assert.equal(org.lookups.contoso_ticket, 1);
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
  await one.members.queryRecords('contoso_ticket', { select: ['contoso_name'], top: 1 });
  await two.members.queryRecords('contoso_ticket', { select: ['contoso_name'], top: 1 });
  await one.members.queryRecords('contoso_ticket', { select: ['contoso_name'], top: 1 });
  await two.members.queryRecords('contoso_ticket', { select: ['contoso_name'], top: 1 });
  assert.equal(org.lookups.contoso_ticket, 2);
  // A later run in the same environment asks again: the names last no longer than the SDK that asked.
  one.dispose();
  const again = openOver(open, org, path.join(dir, 'again'));
  await again.members.queryRecords('contoso_ticket', { select: ['contoso_name'], top: 1 });
  assert.equal(org.lookups.contoso_ticket, 3);
  again.dispose();
  two.dispose();
});

// ---------------------------------------------------------------------------------------------------------------------------------
// THE READ TRAIL: every member the plugin reads through, called once over a fake organization that holds a solution, a table and a
// pushed view (helpers/sdk-read-slice.js), with the requests each read sent and what its caller saw - a fingerprint of the result, or
// the error's name, code and message. The recording (fixtures/sdk-read-trail.recorded.json) is what the facade's own members did,
// recorded by record-sdk-read-trail.js from the revision before any reader left the facade; a reader on any home must do exactly that:
// the same requests in the same order with the same headers and bodies, the same answer, the same refusal. Never re-recorded.
const { runReadSlice } = require('../helpers/sdk-read-slice.js');
const { withoutKnownLookups } = require('../helpers/known-lookups.js');
const READ_RECORDING = path.join(SORTED_TESTS_DIR, 'fixtures', 'sdk-read-trail.recorded.json');
const RECORDED_READS = require(READ_RECORDING);

// The recording is held in two parts (line ends read as LF, so a checkout that writes CRLF hashes the same). Its observations - every
// line after the description - are the bytes recorded, pinned by their sha256: they are the same bytes they were when the whole file
// was committed (whole-file sha256 8032b17717234e4c92f71d642642be8865a714ba46e41487bc903d79cfd8a6a8). Its description names the build it
// was recorded on by that build's core sha256 alone - it once also named the core's file, a name the SDK no longer ships - and is pinned
// by its own sha256, so neither part can be edited to agree with a new trail.
const READ_RECORDING_OBSERVATIONS_SHA256 = '70fe3718f09567eb812a3d63679037b5861dcd460637eebdac0c4e456716167a';
const READ_RECORDING_DESCRIPTION_SHA256 = '076132f83c29bd883356b4280930cc1a2453c940ba8d11d15663854d59ed9094';

test('the recorded read trail is the recording as committed: its observations byte for byte, its description by hash only', () => {
  const sha = (text) => require('node:crypto').createHash('sha256').update(text, 'utf8').digest('hex');
  const [open, description, ...observations] = fs.readFileSync(READ_RECORDING, 'utf8').replace(/\r\n/g, '\n').split('\n');
  assert.equal(open, '{');
  assert.equal(description, `  "description": ${JSON.stringify(RECORDED_READS.description)},`);
  assert.equal(sha(observations.join('\n')), READ_RECORDING_OBSERVATIONS_SHA256);
  assert.match(RECORDED_READS.description, /SDK core bundle SHA-256 ffb551beb36d153c137d141fad90e2043f1f220c961adedd3a54c9f9f941e413\./);
  assert.equal(sha(description), READ_RECORDING_DESCRIPTION_SHA256);
});

// The members the plugin reads through, by the family the SDK places each in. Every one is in the recording, so a reader moved to any
// of them is held to what it did on the facade.
const READ_MEMBERS = {
  session: [
    'diffArtifact', 'fetchArtifact', 'fetchArtifactList', 'fetchEntityMetadata', 'fetchSolution', 'findElements', 'generateGenPageRuntimeTypes',
    'getArtifact', 'getDirtyArtifacts', 'getEntityMetadata', 'getFieldMetadata', 'getFormSecurityRoles', 'getManifest', 'listArtifacts',
    'previewPush', 'previewPushAll', 'queryTree',
  ],
  schema: ['getColumnVisualization'],
  records: ['getRecord', 'planDataFix', 'queryRecords'],
  security: ['getEntityPrivileges'],
  webResources: ['getWebResource'],
  appSettings: ['getAiReadiness', 'getAppSettings', 'getAppTheme', 'retrieveSetting'],
  solutions: ['exportSolution', 'getDeploymentSettingsTemplate', 'getSolution'],
  discovery: ['findArtifact', 'findColumns', 'findTables', 'getEnvironmentLanguages', 'getSearchSettings', 'resolveArtifact'],
  connectivity: ['getConnectorOperationSchema', 'getConnectorTableSchema', 'listConnections', 'listConnectorOperations', 'listConnectorTables'],
  inspection: ['inspectArtifact'],
  promotion: ['planPromotion'],
};
test('the recorded read trail reads every member the plugin reads through, each in the family the SDK places it in, and sends requests', () => {
  const { PLACEMENT } = require('../../../../../../plugins/model-apps/engine/transport/dataverse-shim.js');
  const recorded = new Set(RECORDED_READS.reads.map((r) => r.read.replace(/ \(.*\)$/, '')));
  for (const [family, members] of Object.entries(READ_MEMBERS)) {
    for (const member of members) {
      assert.ok(PLACEMENT[family].includes(member), `${member} is placed in ${family}`);
      assert.ok(recorded.has(`${family}.${member}`), `${family}.${member} is in the recording`);
    }
  }
  assert.ok(RECORDED_READS.reads.filter((r) => r.sent.length > 0).length > 30, 'most reads reach the organization');
  assert.ok(RECORDED_READS.reads.some((r) => r.outcome.error) && RECORDED_READS.reads.some((r) => r.outcome.ok), 'answers and refusals both');
});

// Each way a reader reaches a member: `open` makes the SDK, `write` runs the slice's setup writes, `read` calls one read.
// `facade` is how every reader read before any left the facade; `session-families` and `facade-families` are how a reader that has left
// it reads (engine/support/sdk-families.js familiesOf): the member where the SDK places it, from the session's own view or from the
// facade over one. A planted change to what a family hands out - the SDK's own unbound member, a member of another family, a call
// with no promotion source - is a different request, answer or refusal here.
const READ_HOMES = {
  facade: {
    open: () => withVendoredCompiler(createMakerSdkFactory(SDK_CORE, { parseUrl })),
    write: (sdk, member, args) => sdk[member](...args),
    read: (sdk, family, member, args) => sdk[member](...args),
  },
  'session-families': {
    open: () => withVendoredCompiler((options) => openSdkSession(SDK_CORE, { parseUrl }, options)),
    write: (view, member, args) => view.members[member](...args),
    read: (view, family, member, args) => placedFamilies(view)[family][member](...args),
  },
  'facade-families': {
    open: () => withVendoredCompiler(createMakerSdkFactory(SDK_CORE, { parseUrl })),
    write: (sdk, member, args) => sdk[member](...args),
    read: (sdk, family, member, args) => placedFamilies(sdk)[family][member](...args),
  },
};
for (const [name, home] of Object.entries(READ_HOMES)) {
  test(`a reader on the ${name} home sends, answers and refuses each read exactly as the recording`, { skip }, async () => {
    const { reads, unexpected } = await runReadSlice(home);
    // The one difference the recording is read through: the lookups of platform tables' collection names, which are no longer sent.
    const recorded = withoutKnownLookups(RECORDED_READS);
    assert.deepEqual(reads.map((r) => r.read), RECORDED_READS.reads.map((r) => r.read), 'the same reads');
    const { withoutLeadQuery } = require('../helpers/lead-query.js');
    reads.forEach((read, i) => assert.deepEqual(read, withoutLeadQuery(recorded.reads[i]), `${read.read} (read ${i})`));
    assert.deepEqual(unexpected, recorded.unexpected);
  });
}

// ---------------------------------------------------------------------------------------------------------------------------------
// THE FAMILIES a reader reads through (engine/support/sdk-families.js): each home's holder carries, by the family the SDK places each
// member in (sdk-families.js PLACEMENT), the very functions its members are - so a read through a family is refused once the session is
// disposed, answered asynchronously, filled in and routed exactly as the same member by its retired name. A transport view carries its
// own, which go through its wrap; a member the bundle lacks is absent from its family as it is from the members; a copy of a holder does
// not carry them, and a holder without them answers itself as every family.
test('the families are the SDK\'s placements, by the same names', () => {
  const { PLACEMENT } = require('../../../../../../plugins/model-apps/engine/transport/dataverse-shim.js');
  assert.deepEqual([...FAMILY_NAMES], Object.keys(PLACEMENT));
});

const placedMembers = (holder, members) => {
  const families = placedFamilies(holder);
  assert.notEqual(families, undefined);
  assert.deepEqual(Object.keys(families), [...FAMILY_NAMES]);
  const { PLACEMENT } = require('../../../../../../plugins/model-apps/engine/transport/dataverse-shim.js');
  for (const [family, placed] of Object.entries(PLACEMENT)) {
    assert.deepEqual(Object.keys(families[family]), placed.filter((member) => typeof members[member] === 'function'), family);
    for (const member of Object.keys(families[family])) assert.equal(families[family][member], members[member], `${family}.${member} is the member itself`);
  }
  // Not listed, not copied: a caller that lists or spreads the holder sees what it always saw, and the copy answers itself.
  assert.equal(Object.keys(holder).includes(FAMILIES), false);
  assert.equal(Object.prototype.propertyIsEnumerable.call(holder, FAMILIES), false);
  const copy = { ...holder };
  assert.equal(placedFamilies(copy).records, copy);
};

eachHome('each holder, and each transport view of it, carries the families: the very members it holds, placed as the SDK places them', async (makerOf) => {
  const org = appsOrg();
  const sdk = openOver(makerOf(), org, path.join(makeTempDir('sdk-routes-families-'), 'ws'));
  placedMembers(sdk.holder, sdk.members);
  const seen = [];
  const view = sdk.withTransport((t) => ({ ...['get', 'post', 'patch', 'delete'].reduce((o, verb) => ({ ...o, [verb]: (url, ...rest) => (seen.push(url), t[verb](url, ...rest)) }), {}) }));
  placedMembers(view.holder, view.members);
  assert.notEqual(placedFamilies(view.holder).records.queryRecords, placedFamilies(sdk.holder).records.queryRecords, 'a view\'s own');
  // A read through the view's family goes through the view's wrap; one through the root's does not.
  await placedFamilies(sdk.holder).records.queryRecords('contoso_ticket', { select: ['contoso_name'], top: 1 });
  assert.deepEqual(seen, []);
  await placedFamilies(view.holder).records.queryRecords('contoso_ticket', { select: ['contoso_name'], top: 1 });
  assert.ok(seen.some((url) => /contoso_tickets\?/.test(decodeURIComponent(url))), seen.join('\n'));
  // Disposed, a family read is refused as a rejection and sends nothing.
  sdk.dispose();
  const before = org.lookups.contoso_ticket;
  const refused = placedFamilies(sdk.holder).discovery.findTables('');
  assert.equal(typeof refused.then, 'function');
  await assert.rejects(refused);
  await assert.rejects(placedFamilies(view.holder).records.queryRecords('contoso_ticket', { top: 1 }));
  assert.equal(org.lookups.contoso_ticket, before);
});

eachHome('a member the bundle\'s family lacks is absent from the family, as it is from the members', async (makerOf, home) => {
  const core = { ...SDK_CORE, createDiscoveryApi: (connection) => ({ ...SDK_CORE.createDiscoveryApi(connection), findTables: undefined }) };
  const open = home === 'session' ? (options) => sessionHandle(openSdkSession(core, { parseUrl }, options)) : ((make) => (options) => facadeHandle(make(options)))(createMakerSdkFactory(core, { parseUrl }));
  const sdk = openOver(open, appsOrg(), path.join(makeTempDir('sdk-routes-families-lacking-'), 'ws'));
  assert.equal(sdk.members.findTables, undefined);
  assert.equal('findTables' in placedFamilies(sdk.holder).discovery, false);
  assert.equal(typeof placedFamilies(sdk.holder).discovery.findColumns, 'function', 'the rest of the family is there');
  sdk.dispose();
});

test('a holder without families answers itself as every family, and a missing holder fails as reading its member did', () => {
  const stand = { queryRecords: async () => [] };
  for (const family of FAMILY_NAMES) assert.equal(placedFamilies(stand)[family], stand);
  const retired = (() => { try { return undefined.findTables(''); } catch (e) { return e.message; } })();
  assert.throws(() => placedFamilies(undefined).discovery.findTables(''), { name: 'TypeError', message: retired });
  // A double that answers every key with a function (a catch-all Proxy) has no families either: its answer under the families' key
  // is not an object of families, so it is read by name as before, not called as one.
  const read = async () => ['by name'];
  const catchAll = new Proxy({}, { get: () => read });
  for (const family of FAMILY_NAMES) assert.equal(placedFamilies(catchAll)[family], catchAll);
  assert.equal(placedFamilies(catchAll).records.queryRecords, read);
  for (const answer of [null, 7, 'families']) {
    const odd = { [FAMILIES]: answer, queryRecords: read };
    assert.equal(placedFamilies(odd).records, odd, `families answered as ${String(answer)} are none`);
  }
});
// ---------------------------------------------------------------------------------------------------------------------------------
// WHO OWNS THE FAMILIES (engine/support/sdk-families.js familiesOf). Only the holder's OWN DATA marker claims the family route: no getter
// is asked, nothing inherited is read, and a marker that is not an object of families (null, a primitive, a function) leaves the holder
// flat - every family is the holder itself, the flat call shape app.read's read-only facade is. A claimed map is the only route: a family
// it does not hold as own plain data supplies no members, and the holder's members by name are never a fallback.
test('only the holder\'s own data marker claims the families: an inherited map, a getter or a function marker leaves the holder flat', () => {
  const read = async () => ['by name'];
  const inherited = { [FAMILIES]: { records: { queryRecords: async () => ['the prototype\'s'] } } };
  const derived = Object.create(inherited, { queryRecords: { value: read, enumerable: true } });
  for (const family of FAMILY_NAMES) assert.equal(placedFamilies(derived)[family], derived, `an inherited map: ${family} is the holder`);
  assert.equal(placedFamilies(derived).records.queryRecords, read, 'the derived holder\'s own override answers');
  let asked = 0;
  const behindGetter = Object.defineProperty({ queryRecords: read }, FAMILIES, { get: () => { asked += 1; return { records: {} }; } });
  assert.equal(placedFamilies(behindGetter).records, behindGetter);
  assert.equal(asked, 0, 'the getter is never asked');
  const fnMarker = { [FAMILIES]: Object.assign(() => {}, { records: { queryRecords: async () => ['a function\'s'] } }), queryRecords: read };
  assert.equal(placedFamilies(fnMarker).records, fnMarker, 'a function is not a map of families');
  // An unmarked array or primitive holder is flat; null and undefined are themselves under every family, so reading a member fails as before.
  const list = [];
  assert.equal(placedFamilies(list).records, list);
  assert.equal(placedFamilies(7).records, 7);
  assert.equal(placedFamilies(null).records, null);
});

test('an own map claims the family route and never falls back to members by name; an entry that is not own plain data supplies no members', () => {
  const read = async () => ['by name'];
  const records = { queryRecords: async () => ['the records family\'s'] };
  const incomplete = { [FAMILIES]: { records }, queryRecords: read, findTables: read };
  assert.equal(placedFamilies(incomplete).records, records, 'its valid family works');
  assert.equal(placedFamilies(incomplete).discovery.findTables, undefined, 'a family the map lacks holds nothing: the member by name is not read');
  assert.throws(() => placedFamilies(incomplete).discovery.findTables(''), TypeError, 'and an ordinary call fails as a missing member does');
  const arrayMap = { [FAMILIES]: Object.assign([], { records }), queryRecords: read };
  for (const family of FAMILY_NAMES) assert.equal(placedFamilies(arrayMap)[family].queryRecords, undefined, `an array map: ${family} holds nothing`);
  let asked = 0;
  const entries = {
    'a getter': Object.defineProperty({}, 'records', { get: () => { asked += 1; return records; }, enumerable: true }),
    'an inherited entry': Object.create({ records }),
    null: { records: null },
    'an array': { records: Object.assign([], { queryRecords: records.queryRecords }) },
    'a function': { records: Object.assign(function records() {}, { queryRecords: records.queryRecords }) },
    'a string': { records: 'records' },
  };
  for (const [what, map] of Object.entries(entries)) {
    const holder = { [FAMILIES]: map, queryRecords: read };
    const family = placedFamilies(holder).records;
    assert.equal(family !== null && typeof family === 'object', true, `${what}: the family is an object with no members`);
    assert.equal(family.queryRecords, undefined, `${what}: no member, and none by name`);
  }
  assert.equal(asked, 0, 'a getter entry is never asked');
});

eachHome('each holder\'s families are its own data, and the map and each family table the engine makes are frozen', async (makerOf) => {
  const sdk = openOver(makerOf(), appsOrg(), path.join(makeTempDir('sdk-routes-families-frozen-'), 'ws'));
  const view = sdk.withTransport((t) => ({ get: (...a) => t.get(...a), post: (...a) => t.post(...a), patch: (...a) => t.patch(...a), delete: (...a) => t.delete(...a) }));
  for (const [what, holder] of [['the root', sdk.holder], ['a transport view', view.holder]]) {
    const own = Object.getOwnPropertyDescriptor(holder, FAMILIES);
    assert.ok(own && 'value' in own, `${what}: own data`);
    assert.ok(Object.isFrozen(own.value), `${what}: the map is frozen`);
    for (const family of FAMILY_NAMES) assert.ok(Object.isFrozen(own.value[family]), `${what}: ${family} is frozen`);
  }
  sdk.dispose();
});

// VERIFY'S SINGLE-FLIGHT (engine/verify/single-flight-reads.js) belongs to one verify reader's record read, not to an SDK it wraps: the
// reader takes its SDK's records owner and that owner's `queryRecords` ONCE, by an ordinary lookup, and every record query the reader
// makes on its own SDK - its public `queryRecords`, its own reads, and the sitemap, app-id, component, main-form and app-role helpers it
// hands the query to - goes through one scheduler, called on that owner. Only the first successful query of a table holds back the
// others; each still sends its own query. Everything else (the host's ports, the raw client, every other member, an isolated reader)
// reads the SDK the reader was given, unchanged.
const { createVerifyReader, singleFlightFirstReads } = require('../../../../../../plugins/model-apps/engine/verify/verify-reader.js');
const { READER_HOST_MEMBERS } = require('../../../../../../plugins/model-apps/engine/contract/app-verify-ports.js');
const APP_ROW = { appmoduleid: '33333333-3333-3333-3333-333333333333', appmoduleidunique: '55555555-5555-5555-5555-555555555555' };
// A record read whose every query is held until the test lets it go; `sent` is each query and the receiver it was called on.
function heldRecordReads() {
  const sent = [];
  const held = [];
  const answer = (set) => (set === 'appmodule' ? [APP_ROW] : []);
  const queryRecords = function queryRecords(set) { sent.push([set, this]); return new Promise((resolve) => held.push(() => resolve(answer(set)))); };
  const release = async (until) => {
    for (let turn = 0; turn < 2000 && !until(); turn += 1) { if (held.length) held.shift()(); await new Promise(setImmediate); }
  };
  return { sent, held, queryRecords, release };
}
// The raw client: a page with no rows, a table that does not exist.
const emptyClient = () => ({ get: async (p) => (p.startsWith('/EntityDefinitions') ? { status: 404, body: {} } : { status: 200, body: { value: [] } }) });
function readerOver(sdk, seen = []) {
  const host = Object.fromEntries(READER_HOST_MEMBERS.map((member) => [member, () => async () => []]));
  host.configurationCheck = (given) => { seen.push(given); return async () => []; };
  return createVerifyReader(sdk, 'contoso_app', { isolatedReader: async () => { throw new Error('no isolated reader here'); } }, host);
}
const turns = async (n) => { for (let turn = 0; turn < n; turn += 1) await new Promise(setImmediate); };
const failure = (p) => Promise.resolve(p).then(() => null, (e) => e);
const settled = (p) => Promise.resolve(p).then(() => 'settled', () => 'settled');

// Two different ways into one reader: the first query of `appmodule` holds back the other entry's, which waits and then sends its own.
const ENTRIES = {
  'the public record read': (read) => read.queryRecords('appmodule', { top: 1 }),
  'the app\'s roles': (read) => read.appRoleIds(),
  'the sitemap': (read) => read.sitemapXml(),
  'the app\'s table components': (read) => read.appEntityComponents(['account']),
  'the app\'s main forms': (read) => read.appMainForms(undefined, {}),
  'the app theme\'s app id': (read) => read.appTheme({}),
};
const PAIRS = [
  ['the public record read', 'the app\'s roles'], ['the public record read', 'the sitemap'], ['the public record read', 'the app\'s table components'],
  ['the public record read', 'the app\'s main forms'], ['the public record read', 'the app theme\'s app id'], ['the app\'s roles', 'the app\'s table components'],
];
for (const [first, second] of PAIRS) {
  test(`verify's single-flight holds ${second} back behind ${first}: one table's first query goes alone, across two ways in`, async () => {
    const reads = heldRecordReads();
    const sdk = { queryRecords: reads.queryRecords, dataverse: emptyClient() };
    const read = readerOver(sdk);
    const one = settled(ENTRIES[first](read));
    const two = settled(ENTRIES[second](read));
    await turns(50);
    assert.deepEqual(reads.sent.map(([set]) => set), ['appmodule'], 'the second way in waits for the first query of the table');
    let done = 0;
    one.then(() => { done += 1; });
    two.then(() => { done += 1; });
    await reads.release(() => done === 2);
    assert.equal(done, 2);
    assert.deepEqual(reads.sent.slice(0, 2).map(([set, self]) => [set, self === sdk]), [['appmodule', true], ['appmodule', true]], 'each sends its own query, on the SDK');
  });
}

// A helper's LATER read - one past the app lookup - is scheduled too: it waits behind a query of its table already in flight.
const LATER_READS = {
  'the sitemap\'s own read of its table': ['sitemap', (read) => read.sitemapXml()],
  'the table components\' read of the app\'s component list': ['appmodulecomponent', (read) => read.appEntityComponents(['account'])],
};
for (const [name, [table, entry]] of Object.entries(LATER_READS)) {
  test(`verify's single-flight holds ${name} behind a query of that table already in flight`, async () => {
    const SITEMAP_ID = '66666666-6666-6666-6666-666666666666';
    const sent = [];
    const held = [];
    const answer = (set) => (set === 'appmodule' ? [APP_ROW] : set === 'sitemap' ? [{ sitemapxml: '<SiteMap />' }] : [{ objectid: SITEMAP_ID, componenttype: 62 }]);
    const queryRecords = (set) => { sent.push(set); return new Promise((resolve) => held.push([set, () => resolve(answer(set))])); };
    const read = readerOver({ queryRecords, dataverse: emptyClient() });
    const first = read.queryRecords(table, { top: 1 });
    const second = settled(entry(read));
    // Every query but the first of `table` is answered, so the helper reaches its own read of that table.
    for (let turn = 0; turn < 200; turn += 1) {
      const at = held.findIndex(([set], index) => index > 0 || set !== table);
      if (at >= 0) held.splice(at, 1)[0][1]();
      await new Promise(setImmediate);
    }
    assert.ok(sent.length >= 2, `the app was read first (${sent.join(', ')})`);
    assert.deepEqual(sent.filter((set) => set === table), [table], 'the helper\'s read of the table waits for the first');
    held.shift()[1]();
    await first;
    for (let turn = 0; turn < 50 && held.length === 0; turn += 1) await new Promise(setImmediate);
    while (held.length) held.shift()[1]();
    await second;
    assert.deepEqual(sent.filter((set) => set === table), [table, table], 'and then sends its own');
  });
}

test('verify\'s single-flight looks the record read up once, when the reader is made, however many queries the reader sends', async () => {
  const reads = heldRecordReads();
  let lookups = 0;
  const sdk = Object.defineProperty({ dataverse: emptyClient() }, 'queryRecords', { get: () => { lookups += 1; return reads.queryRecords; } });
  const read = readerOver(sdk);
  assert.equal(lookups, 1, 'one lookup when made');
  const all = Promise.all([read.queryRecords('account', {}), read.queryRecords('account', {}), read.queryRecords('contact', {}), settled(read.appRoleIds()), settled(read.sitemapXml())]);
  let done = false;
  all.then(() => { done = true; });
  await reads.release(() => done);
  assert.ok(reads.sent.length >= 5, `the queries were sent (${reads.sent.length})`);
  assert.equal(lookups, 1, 'and never again');
});

test('verify\'s single-flight leaves the reader\'s SDK as it is: the host is handed that very SDK, and each query runs on its records owner', async () => {
  const holders = {
    'a plain SDK': (q) => ({ queryRecords: q, dataverse: emptyClient() }),
    'a callable SDK': (q) => Object.assign(function sdk() {}, { queryRecords: q, dataverse: emptyClient() }),
    'a frozen SDK': (q) => Object.freeze({ queryRecords: q, dataverse: emptyClient() }),
    'a record read that is not enumerable': (q) => Object.defineProperty({ dataverse: emptyClient() }, 'queryRecords', { value: q }),
    'an inherited record read': (q) => Object.assign(Object.create({ queryRecords: q }), { dataverse: emptyClient() }),
    'a record read a Proxy answers': (q) => new Proxy({ dataverse: emptyClient() }, { get: (t, key, r) => (key === 'queryRecords' ? q : Reflect.get(t, key, r)) }),
    'a claimed records family': (q) => Object.defineProperty({ dataverse: emptyClient() }, FAMILIES, { value: Object.freeze({ records: Object.freeze({ queryRecords: q }) }) }),
  };
  for (const [what, make] of Object.entries(holders)) {
    const reads = heldRecordReads();
    const sdk = make(reads.queryRecords);
    const seen = [];
    const read = readerOver(sdk, seen);
    assert.equal(seen.length, 1, `${what}: the host's configuration check`);
    assert.equal(seen[0], sdk, `${what}: is handed the reader's own SDK`);
    const owner = placedFamilies(sdk).records;
    const both = Promise.all([read.queryRecords('account', {}), settled(read.appRoleIds())]);
    let done = false;
    both.then(() => { done = true; });
    await reads.release(() => done);
    assert.ok(reads.sent.length >= 2, `${what}: sent`);
    for (const [set, self] of reads.sent) assert.equal(self, owner, `${what}: ${set} on the records owner`);
  }
});

test('verify\'s single-flight keeps the record read it took: a method or family map changed after the reader is made does not retarget it', async () => {
  for (const change of ['the method replaced', 'a family map added']) {
    const reads = heldRecordReads();
    const sdk = { queryRecords: reads.queryRecords, dataverse: emptyClient() };
    const read = readerOver(sdk);
    const later = async () => { throw new Error('the later record read'); };
    if (change === 'the method replaced') sdk.queryRecords = later;
    else Object.defineProperty(sdk, FAMILIES, { value: { records: { queryRecords: later } } });
    const both = Promise.all([read.queryRecords('appmodule', {}), read.appRoleIds()]);
    let done = false;
    both.then(() => { done = true; });
    await reads.release(() => done);
    const [rows, roles] = await both;
    assert.deepEqual(rows, [APP_ROW], `${change}: the public read`);
    assert.deepEqual(roles, { ok: true, roleIds: [] }, `${change}: the app's roles`);
    assert.deepEqual(reads.sent.map(([set]) => set), ['appmodule', 'appmodule'], `${change}: both through the record read the reader took`);
  }
});

test('verify\'s single-flight shares no failure: a failed first query leaves the table to the next, which sends its own', async () => {
  const sent = [];
  const held = [];
  const sdk = { queryRecords(set) { sent.push(set); return new Promise((resolve, reject) => held.push({ resolve, reject })); }, dataverse: emptyClient() };
  const read = readerOver(sdk);
  const first = failure(read.queryRecords('account', {}));
  const second = read.queryRecords('account', {});
  await turns(20);
  assert.deepEqual(sent, ['account'], 'the second waits');
  held.shift().reject(new Error('the first read failed'));
  assert.equal((await first).message, 'the first read failed', 'the first reports its own failure');
  await turns(20);
  assert.deepEqual(sent, ['account', 'account'], 'the waiter became the first, and sent');
  held.shift().resolve([{ n: 2 }]);
  assert.deepEqual(await second, [{ n: 2 }], 'with its own answer');
  const third = read.queryRecords('account', {});
  await turns(5);
  assert.deepEqual(sent, ['account', 'account', 'account'], 'a read of a table already answered goes at once');
  held.shift().resolve([]);
  await third;
});

test('an SDK with no record read gets no scheduler, and its reader fails each query as the read by its family does', async () => {
  const sdk = { dataverse: emptyClient() };
  assert.equal(singleFlightFirstReads(sdk), undefined, 'no scheduler');
  assert.equal(singleFlightFirstReads(undefined), undefined);
  const read = readerOver(sdk);
  const missing = /familiesOf\(\.\.\.\)\.records\.queryRecords is not a function/;
  // Thrown as the call is made, not rejected: the reader's query is the read's own call, as at the base (`(set, o) => sdk.queryRecords(set, o)`).
  assert.throws(() => read.queryRecords('account', {}), { name: 'TypeError', message: missing });
  const roles = await read.appRoleIds();
  assert.equal(roles.ok, false);
  assert.match(roles.reason, missing);
});

test('the app\'s component rows are read through the query a caller hands, and without one as before', async () => {
  const { appComponentRows } = require('../../../../../../plugins/model-apps/engine/managed/app-components.js');
  const row = { objectid: '44444444-0000-4000-8000-000000000012', componenttype: 1 };
  const gets = [];
  const client = { get: async (p) => { gets.push(p); return { status: 200, body: { value: [row] } }; } };
  const asked = [];
  const query = async (set, options) => { asked.push([set, options.top]); return [row]; };
  assert.deepEqual(await appComponentRows(client, APP_ROW.appmoduleidunique, 1, { top: 1, query }), [row]);
  assert.deepEqual(asked, [['appmodulecomponent', 1]], 'the query handed');
  assert.deepEqual(gets, [], 'not the raw client');
  assert.deepEqual(await appComponentRows(client, APP_ROW.appmoduleidunique, 1), [row]);
  assert.equal(gets.length, 1, 'a reader without a record read: its raw client, as before');
});

// A HELPER HANDED THE SDK ITSELF (the build's solution membership, managed/membership.js, and its app-scope AI proof,
// features/app/ai-app-settings.js) reads the SDK's records family, as every other reader does; a reader that declares no families (the
// verifier's) is still read as itself. A holder whose families claim the route and that holds no record read by name shows which.
test('a helper handed the SDK reads its records family, and a reader without families as itself', async () => {
  const { readSolutionMembers } = require('../../../../../../plugins/model-apps/engine/managed/membership.js');
  const { resolveAppModuleId, proveAppOverride, effectiveSettingValue } = require('../../../../../../plugins/model-apps/engine/features/app/ai-app-settings.js');
  const solution = '11111111-1111-1111-1111-111111111111';
  const reader = (sent) => ({
    async queryRecords(set, query) {
      sent.push(set);
      if (set === 'solution') return [{ solutionid: solution }];
      if (set === 'solutioncomponent') return [{ objectid: '22222222-2222-2222-2222-222222222222', componenttype: 26, rootcomponentbehavior: null }];
      if (set === 'appmodule') return [{ appmoduleid: '33333333-3333-3333-3333-333333333333' }];
      if (set === 'settingdefinition') return [{ settingdefinitionid: '44444444-4444-4444-4444-444444444444', defaultvalue: '0' }];
      return query && query.top === 1 ? [{ value: '1' }] : [];
    },
  });
  const run = async (read) => [
    await readSolutionMembers(read, 'contoso_app', [26]),
    await resolveAppModuleId(read, 'contoso_app'),
    await proveAppOverride(read, '33333333-3333-3333-3333-333333333333', 'Setting', {}, async () => {}),
    await effectiveSettingValue(read, '33333333-3333-3333-3333-333333333333', 'Setting'),
  ];
  const bySet = ['solution', 'solutioncomponent', 'appmodule', 'settingdefinition', 'appsetting', 'settingdefinition', 'appsetting'];
  const flatSent = [];
  const flat = await run(reader(flatSent));
  const familySent = [];
  const claimed = Object.defineProperty({ queryRecords: async () => { throw new Error('read by name'); } }, FAMILIES, { value: { records: reader(familySent) } });
  const routed = await run(claimed);
  assert.deepEqual(flatSent, bySet, 'a reader without families is read as itself');
  assert.deepEqual(familySent, bySet, 'the SDK is read through its records family, never by name');
  assert.deepEqual(routed, flat, 'and answers what the reader answers');
  assert.equal(flat[0].members.size, 1);
  assert.deepEqual(flat[1], { appModuleId: '33333333-3333-3333-3333-333333333333' });
});

// The app-scope AI reads keep the words a reader with no record read has always failed in: V8 names the expression it called, and the
// expression was `read.queryRecords` - the helper calls the records family under that name (ai-app-settings.js recordQuery).
test('the app-scope AI reads, handed a reader with no record read, fail in the words they always did', async () => {
  const { resolveAppModuleId, proveAppOverride, effectiveSettingValue } = require('../../../../../../plugins/model-apps/engine/features/app/ai-app-settings.js');
  const app = '33333333-3333-3333-3333-333333333333';
  const missing = 'read.queryRecords is not a function';
  // A reader whose record read is there for its first `present` lookups and gone after: each later read fails as a missing member.
  const readerFor = (present) => {
    let lookups = 0;
    return Object.defineProperty({}, 'queryRecords', { get: () => { lookups += 1; return lookups <= present ? async (set) => (set === 'settingdefinition' ? [{ settingdefinitionid: '44444444-4444-4444-4444-444444444444', defaultvalue: '0' }] : []) : 7; } });
  };
  for (const none of [{}, { queryRecords: 7 }]) {
    assert.deepEqual(await resolveAppModuleId(none, 'contoso_app'), { error: `the app module could not be read: ${missing}` });
    assert.deepEqual(await proveAppOverride(none, app, 'Setting', {}, async () => {}), { error: `the setting definition could not be read: ${missing}` });
    assert.deepEqual(await effectiveSettingValue(none, app, 'Setting'), { error: `the setting definition could not be read: ${missing}` });
  }
  assert.deepEqual(await proveAppOverride(readerFor(1), app, 'Setting', {}, async () => {}), { error: `the app-scope override row could not be read: ${missing}` });
  assert.deepEqual(await effectiveSettingValue(readerFor(1), app, 'Setting'), { error: `the app-scope override row could not be read: ${missing}` });
  assert.deepEqual(await effectiveSettingValue(readerFor(2), app, 'Setting'), { error: `the environment-scope value could not be read: ${missing}` });
});

// ---------------------------------------------------------------------------------------------------------------------------------
// THE GUARD (helpers/sdk-read-guard.js): a finite access grammar. A read of the SDK is taken in one of the allowed forms - a direct
// `familiesOf(x).family.member` chain, a simple local `const f = familiesOf(x).family` used only as `f.member`, a direct call to a
// LISTED private helper with the family at its listed position, or `memberAt(x, 'read')` - with familiesOf and memberAt resolved by
// lexical binding to support/sdk-families.js, never by spelling. Every other use of a selector, a families object or a family is a
// finding at its source, and every statically named read outside those forms is a finding by name, whatever its receiver, unless it is
// one scoped exception (helpers/sdk-read-guard-exceptions.js: file, enclosing binding, expression, exact count).
const guard = require('../helpers/sdk-read-guard.js');
const { PLACEMENT: PLACED } = require('../../../../../../plugins/model-apps/engine/support/sdk-families.js');
const PLANT = '\'use strict\';\nconst { familiesOf, memberAt } = require(\'./support/sdk-families.js\');\n';
const findingsOf = (text, options, file = 'engine/planted.js') => guard.scanSource(text, file, options).findings.map((f) => f.what);
let pluginScan;
const scanned = () => pluginScan || (pluginScan = guard.scanPlugin());
// The routed read sites, pinned exactly; an independent token count below finds the same sites.
// 353 with the lookup of a chart by name that also asks for its published description (engine/build/writer/charts.js).
// 354 with the read of an app's published row by `add-to-app --views-only` (engine/features/app/unpublished-views.js).
// 361 with the check for an unconfirmed create (engine/support/unsynced-edits.js, two) and the read of a form's description (run-form-reconcile.js).
// 362 with the draft flow's row version read before activation (business-process-flows.js activateOwn).
// 363 with the local page read after a write, for the marks carried by its answer (genpage-backend.js withHeld).
// 372 with the saves that met a change made meanwhile: the unsaved copy, its differences and the server's (engine/features/app/save-conflict.js, five), and the
// same of a default view saved again (default-view-enrich-step.js, three).
// 374 with the same of a view or a form of the spec: the read before an unsaved description is taken back (run-save-conflicts.js), and the one after a stopped edit
// is taken out of the copy (save-conflict.js).
// 375 with the form's copy after the last save of the run, for what was dropped of an earlier edit (save-conflict.js end).
// 377 with the two of a held default view: the fetch of its copy (default-view-release.js), and the copy its next save is held to (save-conflict.js hold).
// 378 with the copy of a declared dashboard whose edit was never answered (dashboard-lost-edit.js).
// 390 with the copies an older build that stopped left edited (default-view-enrich-step.js, two), the one read after such a copy was given up, and the one of a held view (default-view-release.js).
const ROUTED_SITES = 390;

test('the plugin reads the SDK only through the family each read is placed in: no finding and no stale exception', () => {
  const { findings, stale, routed, files } = scanned();
  assert.deepEqual(findings, []);
  assert.deepEqual(stale, [], 'every exception and every listed helper matches exactly');
  assert.equal(guard.READS.length, 43, 'the 42 classified reads and the local generateGenPageRuntimeTypes');
  assert.ok(files > 900, `the scan read the plugin (${files} files)`);
  assert.equal(routed.length, ROUTED_SITES);
  assert.equal(guard.EXCEPTIONS.length, 54, 'the scoped exceptions');
  assert.equal(guard.EXCEPTIONS.reduce((n, e) => n + e.count, 0), 80, 'the occurrences they excuse');
  for (const e of guard.EXCEPTIONS) {
    assert.ok(typeof e.file === 'string' && typeof e.binding === 'string' && typeof e.text === 'string' && e.text, JSON.stringify(e));
    assert.ok(Number.isInteger(e.count) && e.count >= 1 && typeof e.why === 'string' && e.why, JSON.stringify(e));
  }
});

test('the listed private helpers and the explicit SDK boundaries are exactly these', () => {
  assert.deepEqual(guard.LISTED_HELPERS.map(({ file, helper, index, family }) => [file, helper, index, family]), [
    ['engine/features/app/ai-app-settings.js', 'recordQuery', 0, 'records'],
    ['engine/features/app/sitemap-pages.js', 'listApps', 0, 'records'],
  ]);
  assert.deepEqual(guard.BOUNDARIES.map(({ file, name }) => [file, name]), [['engine/build/dashboard-facet.js', 'ws']]);
  for (const entry of [...guard.LISTED_HELPERS, ...guard.BOUNDARIES]) assert.ok(typeof entry.why === 'string' && entry.why, JSON.stringify(entry));
});

test('the routed read sites are exactly those an independent token count finds', () => {
  const acornTokens = require('../vendor/acorn.cjs');
  const placedIn = new Map(Object.entries(PLACED).flatMap(([family, members]) => members.map((member) => [member, family])));
  const reads = new Set(guard.READS);
  // The reads through a listed helper's parameter: sitemap-pages.js listApps(sdk) and ai-app-settings.js recordQuery(read, ...), each
  // handed only familiesOf(...).records.
  const PARAMETER_SITES = [['engine/features/app/sitemap-pages.js', 'sdk', 'queryRecords', 1], ['engine/features/app/ai-app-settings.js', 'read', 'queryRecords', 1]];
  const found = [];
  for (const file of guard.productionSources()) {
    const name = path.relative(PLUGIN_ROOT, file).split(path.sep).join('/');
    const text = fs.readFileSync(file, 'utf8');
    let tokens;
    try { tokens = [...acornTokens.tokenizer(text, { ecmaVersion: 'latest', allowHashBang: true, locations: true })]; } catch { tokens = [...acornTokens.tokenizer(text, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true, locations: true })]; }
    const parameter = PARAMETER_SITES.filter(([f]) => f === name);
    let parameterHits = 0;
    for (let i = 2; i < tokens.length; i += 1) {
      const [object, dot, member] = [tokens[i - 2], tokens[i - 1], tokens[i]];
      if (object.type.label !== 'name' || !['.', '?.'].includes(dot.type.label) || member.type.label !== 'name' || !reads.has(member.value)) continue;
      const viaFamily = FAMILY_NAMES.includes(object.value) && placedIn.get(member.value) === object.value;
      const viaParameter = parameter.some(([, receiver, read]) => receiver === object.value && read === member.value);
      if (viaParameter) parameterHits += 1;
      if (viaFamily || viaParameter) found.push(`${name}:${member.loc.start.line}:${member.value}`);
    }
    // The lookup form: `memberAt(<name>, '<read>')`, the read named by a string literal (read/natural-key.js queryPort).
    for (let i = 0; i + 5 < tokens.length; i += 1) {
      const [callee, open, holder, comma, read, close] = tokens.slice(i, i + 6);
      if (callee.type.label !== 'name' || callee.value !== 'memberAt' || open.type.label !== '(' || holder.type.label !== 'name') continue;
      if (comma.type.label !== ',' || read.type.label !== 'string' || !reads.has(read.value) || close.type.label !== ')') continue;
      found.push(`${name}:${callee.loc.start.line}:${read.value}`);
    }
    for (const [, , , count] of parameter) assert.equal(parameterHits, count, `${name}: the parameter site`);
  }
  const routed = scanned().routed.map((r) => `${r.file}:${r.line}:${r.member}`);
  assert.equal(found.length, ROUTED_SITES);
  assert.deepEqual([...routed].sort(), [...found].sort());
});

test('each routed read site, its family replaced at each place it is supplied, is the specific flat-read finding', () => {
  const texts = new Map();
  const textOf = (file) => {
    if (!texts.has(file)) texts.set(file, fs.readFileSync(path.join(PLUGIN_ROOT, file), 'utf8'));
    return texts.get(file);
  };
  const sites = scanned().routed;
  const bySupply = new Map();
  for (const site of sites) {
    // A lookup by memberAt takes no family to replace: its flat equivalent, `[holder.read, holder]`, is the flat-read finding instead.
    if (site.how === 'memberAt') {
      const text = textOf(site.file);
      const start = text.split('\n').slice(0, site.line - 1).reduce((n, l) => n + l.length + 1, 0) + site.column;
      const call = /^memberAt\(\s*([A-Za-z_$][\w$]*)\s*,\s*'([A-Za-z]+)'\s*\)/.exec(text.slice(start));
      assert.ok(call && call[2] === site.member, `${site.file}:${site.line}: the memberAt lookup`);
      const { findings } = guard.scanSource(`${text.slice(0, start)}[${call[1]}.${call[2]}, ${call[1]}]${text.slice(start + call[0].length)}`, site.file);
      assert.deepEqual(findings.map((f) => [f.line, f.what]), [[site.line, `the read ${site.member} not through its family`]], `${site.file}:${call[0]}`);
      continue;
    }
    assert.ok(Array.isArray(site.supplies) && site.supplies.length >= 1, `${site.file}:${site.line}: the family it is taken from`);
    for (const [start, end] of site.supplies) {
      const key = `${site.file}|${start}|${end}`;
      if (!bySupply.has(key)) bySupply.set(key, { file: site.file, start, end, want: [] });
      bySupply.get(key).want.push([site.line, `the read ${site.member} not through its family`]);
    }
    // A listed helper's call argument flattened leaves the helper's parameter unproven, so each OTHER call's family handoff is an
    // unproven handoff at its argument (the parameter's own use, supplies[0], leaves the proof standing).
    if (site.how !== 'listed helper') continue;
    const text = textOf(site.file);
    const args = site.supplies.slice(1);
    for (const [start, end] of args) {
      const entry = bySupply.get(`${site.file}|${start}|${end}`);
      for (const [otherStart] of args) {
        if (otherStart === start) continue;
        const helper = /([A-Za-z_$][\w$]*)\s*\(\s*$/.exec(text.slice(0, otherStart))[1];
        const finding = [text.slice(0, otherStart).split('\n').length, `an unproven handoff of the ${site.family} family to ${helper}`];
        if (!entry.want.some((w) => w[0] === finding[0] && w[1] === finding[1])) entry.want.push(finding);
      }
    }
  }
  assert.ok(bySupply.size >= sites.filter((s) => s.how !== 'memberAt').length, 'every site is mutated at least once');
  for (const { file, start, end, want } of bySupply.values()) {
    const text = textOf(file);
    const { findings } = guard.scanSource(`${text.slice(0, start)}__flat${text.slice(end)}`, file);
    const sortPairs = (pairs) => [...pairs].sort((a, b) => a[0] - b[0] || a[1].localeCompare(b[1]));
    assert.deepEqual(sortPairs(findings.map((f) => [f.line, f.what])), sortPairs(want), `${file}:${text.slice(start, end)}`);
  }
});

// Four sites a guard that inferred SDK receivers by spelling let revert to a read by name, each named here.
const REVERSIONS = [
  ['engine/features/dashboards/dashboard-reconcile.js', 1886, 'familiesOf(via).session.fetchArtifact', 'via.fetchArtifact', 'fetchArtifact'],
  ['engine/features/pages/page-binding-targets.js', 183, 'familiesOf(reader).records.queryRecords', 'reader.queryRecords', 'queryRecords'],
  ['engine/operations/app-read.js', 148, 'familiesOf(facade).records.queryRecords', 'facade.queryRecords', 'queryRecords'],
  ['scripts/list-languages.js', 55, 'familiesOf(make()).discovery.getEnvironmentLanguages', 'make().getEnvironmentLanguages', 'getEnvironmentLanguages'],
];
for (const [file, line, routedText, flatText, member] of REVERSIONS) {
  test(`the guard refuses ${flatText} at ${file}:${line}, read by name`, () => {
    const lines = fs.readFileSync(path.join(PLUGIN_ROOT, file), 'utf8').split('\n');
    assert.equal(lines[line - 1].split(routedText).length, 2, 'the site as it is');
    lines[line - 1] = lines[line - 1].replace(routedText, flatText);
    const { findings } = guard.scanSource(lines.join('\n'), file);
    assert.deepEqual(findings.map((f) => [f.line, f.what]), [[line, `the read ${member} not through its family`]]);
  });
}

test('a listed helper\'s parameter is a family only while every call hands it the declared one: the app list handed the SDK is a flat read', () => {
  const file = 'engine/features/app/sitemap-pages.js';
  const text = fs.readFileSync(path.join(PLUGIN_ROOT, file), 'utf8');
  assert.equal(text.split('listApps(familiesOf(sdk).records)').length, 2);
  const line = text.slice(0, text.indexOf('sdk.queryRecords(')).split('\n').length;
  assert.ok(scanned().routed.some((r) => r.file === file && r.line === line && r.how === 'listed helper'), 'routed through the parameter');
  const { findings } = guard.scanSource(text.replace('listApps(familiesOf(sdk).records)', 'listApps(sdk)'), file);
  assert.deepEqual(findings.map((f) => [f.line, f.what]), [[line, 'the read queryRecords not through its family']]);
  const session = guard.scanSource(text.replace('listApps(familiesOf(sdk).records)', 'listApps(familiesOf(sdk).session)'), file);
  assert.deepEqual(session.findings.map((f) => f.what).sort(), ['an unlisted use of the session family', 'the read queryRecords not through its family']);
});

test('the guard refuses each escaped shape on its own, and passes the same read routed through its family', () => {
  const make = { helpers: [{ helper: 'make', index: 0, family: 'schema' }, { helper: 'list', index: 0, family: 'records' }] };
  const shapes = {
    'a write through an imported helper alias': [
      '\'use strict\';\nconst { familiesOf: fo } = require(\'./support/sdk-families.js\');\nasync function make(sdk) { return fo(sdk).schema.createTable({}); }\n',
      ['the write createTable reached through the schema family'],
      '\'use strict\';\nconst { familiesOf: fo } = require(\'./support/sdk-families.js\');\nasync function list(sdk) { return fo(sdk).discovery.findTables(\'\'); }\n',
    ],
    'a flat read on a destructured SDK parameter': [
      `${PLANT}async function list({ sdk: maker }) { return maker.queryRecords('appmodule', { top: 1 }); }\n`,
      ['the read queryRecords not through its family'],
      `${PLANT}async function list({ sdk: maker }) { return familiesOf(maker).records.queryRecords('appmodule', { top: 1 }); }\n`,
    ],
    'a write through a listed helper\'s family parameter': [
      `${PLANT}function make(schema) { return schema.createTable({}); }\nasync function run(sdk) { return make(familiesOf(sdk).schema); }\n`,
      ['the write createTable reached through the schema family'],
      `${PLANT}function list(records) { return records.queryRecords('appmodule', {}); }\nasync function run(sdk) { return list(familiesOf(sdk).records); }\n`,
      make,
    ],
    'a family handed to a helper that is not listed': [
      `${PLANT}function make(schema) { return schema.createTable({}); }\nasync function run(sdk) { return make(familiesOf(sdk).schema); }\n`,
      ['an unlisted use of the schema family'],
      `${PLANT}function list(sdk) { return familiesOf(sdk).records.queryRecords('appmodule', {}); }\nasync function run(sdk) { return list(sdk); }\n`,
    ],
    'an exported listed helper': [
      `${PLANT}function list(records) { return records.queryRecords('appmodule', {}); }\nasync function run(sdk) { return list(familiesOf(sdk).records); }\nmodule.exports = { list };\n`,
      ['the listed helper list is not a private helper called directly', 'the read queryRecords not through its family', 'an unlisted use of the records family'],
      `${PLANT}function list(records) { return records.queryRecords('appmodule', {}); }\nasync function run(sdk) { return list(familiesOf(sdk).records); }\nmodule.exports = { run };\n`,
      make,
    ],
    'an ESM-exported listed helper': [
      'import { familiesOf } from \'./support/sdk-families.js\';\nexport function list(records) { return records.queryRecords(\'appmodule\', {}); }\nexport async function run(sdk) { return list(familiesOf(sdk).records); }\n',
      ['the listed helper list is not a private helper called directly', 'the read queryRecords not through its family', 'an unlisted use of the records family'],
      'import { familiesOf } from \'./support/sdk-families.js\';\nfunction list(records) { return records.queryRecords(\'appmodule\', {}); }\nexport async function run(sdk) { return list(familiesOf(sdk).records); }\n',
      make,
    ],
    'a family reassigned': [
      `${PLANT}let r;\nr = familiesOf(sdk).records;\nr.createRecord('a', {});\n`,
      ['an unlisted use of the records family'],
      `${PLANT}const r = familiesOf(sdk).records;\nr.getRecord('a', '1');\n`,
    ],
    'a rest-destructured family': [
      `${PLANT}const { ...r } = familiesOf(sdk).records;\nr.createRecord('a', {});\n`,
      ['an unlisted use of the records family'],
      `${PLANT}const r = familiesOf(sdk).records;\nr.queryRecords('a', {});\n`,
    ],
    'dynamic dispatch through an SDK alias': [
      `${PLANT}function f(sdk, name) { familiesOf(sdk).records.getRecord('a', '1'); const s = sdk; return s[name](); }\n`,
      ['an alias of the SDK sdk'],
      `${PLANT}function f(sdk) { familiesOf(sdk).records.getRecord('a', '1'); return familiesOf(sdk).records.queryRecords('a', {}); }\n`,
    ],
    'a run-time capability test on a family': [
      `${PLANT}function f(sdk, name) { return name in familiesOf(sdk).records; }\n`,
      ['an unlisted use of the records family'],
      `${PLANT}function f(sdk) { return typeof familiesOf(sdk).records.getRecord === 'function'; }\n`,
    ],
    'a write through an ESM renamed import': [
      'import { familiesOf as fo } from \'./support/sdk-families.js\';\nexport async function make(sdk) { return fo(sdk).schema.createTable({}); }\n',
      ['the write createTable reached through the schema family'],
      'import { familiesOf as fo } from \'./support/sdk-families.js\';\nexport async function list(sdk) { return fo(sdk).discovery.findTables(\'\'); }\n',
    ],
    'a write through an ESM namespace import': [
      'import * as F from \'./support/sdk-families.js\';\nexport async function make(sdk) { return F.familiesOf(sdk).records.createRecord(\'a\', {}); }\n',
      ['the write createRecord reached through the records family'],
      'import * as F from \'./support/sdk-families.js\';\nexport async function list(sdk) { return F.familiesOf(sdk).records.queryRecords(\'a\', {}); }\n',
    ],
    'a write through a namespace require': [
      '\'use strict\';\nconst F = require(\'./support/sdk-families.js\');\nasync function make(sdk) { return F.familiesOf(sdk).schema.createTable({}); }\n',
      ['the write createTable reached through the schema family'],
      '\'use strict\';\nconst F = require(\'./support/sdk-families.js\');\nasync function list(sdk) { return F.familiesOf(sdk).discovery.findTables(\'\'); }\n',
    ],
    'a read named to Reflect.get': [
      `${PLANT}function f(h) { return Reflect.get(h, 'queryRecords'); }\n`,
      ['the read queryRecords named to a call'],
      `${PLANT}function f(h) { return familiesOf(h).records.queryRecords; }\n`,
    ],
  };
  for (const [what, [escaped, finding, routedText, options]] of Object.entries(shapes)) {
    assert.deepEqual(findingsOf(escaped, options).sort(), [...finding].sort(), what);
    const passed = guard.scanSource(routedText, 'engine/planted.js', options);
    assert.deepEqual(passed.findings, [], `${what}: routed`);
    assert.ok(passed.routed.length >= 1, `${what}: routed`);
  }
});

// The four grammar rules the guard once left open (an exported family binding; a listed helper's all-calls proof; reflection on a known SDK
// by a run-time name; the extensionless selector import), as seven shapes, each its own test so each fails on its own: [escaped, its
// findings, the same work routed as the grammar allows (no finding, at least one routed site), options].
const GRAMMAR_GAPS = {
  'an exported family binding': [
    'import { familiesOf } from \'./support/sdk-families.js\';\nexport const records = familiesOf(sdk).records;\n',
    ['an unlisted use of the records family'],
    'import { familiesOf } from \'./support/sdk-families.js\';\nconst records = familiesOf(sdk).records;\nexport function f() { return records.getRecord(\'a\', \'1\'); }\n',
  ],
  'a listed helper called once with its family and once without': [
    `${PLANT}function list(r) { return r.createRecord('a', {}); }\nasync function run(sdk, other) { await list(familiesOf(sdk).records); return list(other); }\n`,
    ['an unproven handoff of the records family to list'],
    `${PLANT}function list(r) { return r.queryRecords('a', {}); }\nasync function run(sdk, other) { await list(familiesOf(sdk).records); return list(familiesOf(other).records); }\n`,
    { helpers: [{ helper: 'list', index: 0, family: 'records' }] },
  ],
  'Reflect.get on a known SDK by a name given at run time': [
    `${PLANT}function f(h, key) { familiesOf(h).records.getRecord('a', '1'); return Reflect.get(h, key); }\n`,
    ['a member of the SDK looked up by reflection with a name given at run time'],
    `${PLANT}function f(h, other, key) { Reflect.get(other, key); Reflect.get(h, 'dataverse'); return familiesOf(h).records.getRecord('a', '1'); }\n`,
  ],
  'Reflect.has on a known SDK by a name given at run time': [
    `${PLANT}function f(h, key) { familiesOf(h).records.getRecord('a', '1'); return Reflect.has(h, key); }\n`,
    ['a member of the SDK looked up by reflection with a name given at run time'],
    `${PLANT}function f(h, other, key) { Reflect.has(other, key); Reflect.has(h, 'dataverse'); return familiesOf(h).records.getRecord('a', '1'); }\n`,
  ],
  'Object.getOwnPropertyDescriptor on a known SDK by a name given at run time': [
    `${PLANT}function f(h, key) { familiesOf(h).records.getRecord('a', '1'); return Object.getOwnPropertyDescriptor(h, key); }\n`,
    ['a member of the SDK looked up by reflection with a name given at run time'],
    `${PLANT}function f(h, other, key) { Object.getOwnPropertyDescriptor(other, key); Object.getOwnPropertyDescriptor(h, 'dataverse'); return familiesOf(h).records.getRecord('a', '1'); }\n`,
  ],
  'the selector required by its extensionless name': [
    '\'use strict\';\nconst { familiesOf: f } = require(\'./support/sdk-families\');\nfunction g(h) { return f(h).schema.createTable({}); }\n',
    ['the write createTable reached through the schema family'],
    '\'use strict\';\nconst { familiesOf: f } = require(\'./support/sdk-families\');\nfunction g(h) { return f(h).discovery.findTables(\'\'); }\n',
  ],
  'the selector imported by its extensionless name': [
    'import { familiesOf as f } from \'./support/sdk-families\';\nexport function g(h) { return f(h).schema.createTable({}); }\n',
    ['the write createTable reached through the schema family'],
    'import { familiesOf as f } from \'./support/sdk-families\';\nexport function g(h) { return f(h).discovery.findTables(\'\'); }\n',
  ],
};
for (const [what, [escaped, finding, routedText, options]] of Object.entries(GRAMMAR_GAPS)) {
  test(`the guard refuses ${what}, and passes the same work routed through the grammar`, () => {
    assert.deepEqual(findingsOf(escaped, options).sort(), [...finding].sort(), 'escaped');
    const passed = guard.scanSource(routedText, 'engine/planted.js', options);
    assert.deepEqual(passed.findings, [], 'routed');
    assert.ok(passed.routed.length >= 1, 'routed');
  });
}

test('the guard sees each form a read\'s name takes, and each use of a family outside the grammar, by binding and not by spelling', () => {
  const flagged = {
    'a call': ['sdk.queryRecords(\'a\', {});', ['the read queryRecords not through its family']],
    'a read by name on any receiver': ['ports.findTables(\'\');', ['the read findTables not through its family']],
    'a capability check': ['if (typeof sdk.getRecord === \'function\') {}', ['the read getRecord not through its family']],
    'a literal capability test': ['if (\'getRecord\' in sdk) {}', ['the read getRecord not through its family']],
    'an optional chain': ['sdk?.findTables?.(\'\');', ['the read findTables not through its family']],
    'a literal key': ['sdk[\'fetchArtifact\'](\'x\');', ['the read fetchArtifact not through its family']],
    'a template key': ['sdk[`getSolution`](\'x\');', ['the read getSolution not through its family']],
    'destructuring': ['const { getSolution } = sdk;', ['the read getSolution not through its family']],
    'a property receiver': ['ctx.sdk.queryRecords(\'a\', {});', ['the read queryRecords not through its family']],
    'an awaited receiver': ['async function f() { return (await getSdk()).queryRecords(\'a\', {}); }', ['the read queryRecords not through its family']],
    'a receiver the file reads families of': ['familiesOf(reader).records.getRecord(\'a\', \'1\'); reader.queryRecords(\'a\', {});', ['the read queryRecords not through its family']],
    'run-time dispatch on a known SDK': ['function f(sdk) { familiesOf(sdk).records.getRecord(\'a\', \'1\'); return sdk[name](\'a\'); }', ['a member of the SDK named at run time']],
    'a run-time capability test on a known SDK': ['function f(sdk) { familiesOf(sdk).records.getRecord(\'a\', \'1\'); return name in sdk; }', ['a member of the SDK tested by a name given at run time']],
    'an SDK alias through a choice': ['function f(sdk, other) { familiesOf(sdk).records.getRecord(\'a\', \'1\'); const s = ready ? sdk : other; return s; }', ['an alias of the SDK sdk']],
    'an SDK reassigned to a name': ['function f(sdk) { let s; familiesOf(sdk).records.getRecord(\'a\', \'1\'); s = sdk; return s; }', ['an alias of the SDK sdk']],
    'an SDK rest-destructured': ['function f(sdk) { familiesOf(sdk).records.getRecord(\'a\', \'1\'); const { ...rest } = sdk; return rest; }', ['an alias of the SDK sdk']],
    'memberAt named at run time': ['memberAt(sdk, name);', ['a member looked up by memberAt named at run time']],
    'memberAt of a write': ['memberAt(sdk, \'createRecord\');', ['memberAt of createRecord, which is no classified read']],
    'a write through its family': ['familiesOf(sdk).schema.createTable({});', ['the write createTable reached through the schema family']],
    'a read through another family': ['familiesOf(sdk).session.queryRecords(\'a\', {});', ['the read queryRecords reached through session, not records']],
    'a member no family holds': ['familiesOf(sdk).records.frobnicate();', ['no member \'frobnicate\' in any family']],
    'a family that does not exist': ['familiesOf(sdk).ledger.queryRecords(\'a\', {});', ['no family \'ledger\'']],
    'a family named at run time': ['familiesOf(sdk)[name].queryRecords(\'a\', {});', ['a family named at run time']],
    'a family alias': ['const { records } = familiesOf(sdk); records.createRecord(\'a\', {});', ['an unlisted use of an SDK\'s families']],
    'a families alias': ['const f = familiesOf(sdk); f.records.deleteRecord(\'a\', \'1\');', ['an unlisted use of an SDK\'s families']],
    'nested destructuring': ['const { records: { createRecord } } = familiesOf(sdk);', ['an unlisted use of an SDK\'s families']],
    'the families enumerated': ['Object.keys(familiesOf(sdk));', ['an unlisted use of an SDK\'s families']],
    'a family bound by name': ['const records = familiesOf(sdk).records; records.updateRecord(\'a\', \'1\', {});', ['the write updateRecord reached through the records family']],
    'a family bound by let': ['let records = familiesOf(sdk).records; records.getRecord(\'a\', \'1\');', ['an unlisted use of the records family', 'the read getRecord not through its family']],
    'a bound family re-aliased': ['const records = familiesOf(sdk).records; const again = records; again.getRecord(\'a\', \'1\');', ['an unlisted use of the records family', 'the read getRecord not through its family']],
    'a bound family handed on': ['const records = familiesOf(sdk).records; use(records);', ['an unlisted use of the records family']],
    'destructuring a family': ['const { upsertRecord } = familiesOf(sdk).records;', ['an unlisted use of the records family']],
    'a member named at run time': ['familiesOf(sdk).records[name]();', ['a member of records named at run time']],
    'a bound family\'s member named at run time': ['const records = familiesOf(sdk).records; records[name]();', ['a member of records named at run time']],
    'an optional family chain': ['familiesOf(sdk)?.records?.createRecord?.(\'a\', {});', ['the write createRecord reached through the records family']],
    'an awaited family receiver': ['async function f() { return familiesOf(await getSdk()).schema.createTable({}); }', ['the write createTable reached through the schema family']],
    'a family handed to a call': ['list(familiesOf(sdk).records);', ['an unlisted use of the records family']],
    'a family returned': ['function f(sdk) { return familiesOf(sdk).records; }', ['an unlisted use of the records family']],
    'a family put in an object': ['const o = { r: familiesOf(sdk).records };', ['an unlisted use of the records family']],
    'a family spread': ['const o = { ...familiesOf(sdk).records };', ['an unlisted use of the records family']],
    'a family exported': ['module.exports.records = familiesOf(sdk).records;', ['an unlisted use of the records family']],
    'a family to reflection': ['Reflect.get(familiesOf(sdk).records, key);', ['an unlisted use of the records family']],
    'a helper that escapes': ['function list(records) { return records.queryRecords(\'a\', {}); }\nmodule.exports = { list };\nlist(familiesOf(sdk).records);', ['the read queryRecords not through its family', 'an unlisted use of the records family']],
    'a helper handed two families': ['function list(f) { return f.queryRecords(\'a\', {}); }\nlist(familiesOf(sdk).records); list(familiesOf(sdk).session);', ['the read queryRecords not through its family', 'an unlisted use of the records family', 'an unlisted use of the session family']],
    'a selector alias': ['const fo = familiesOf; fo(sdk).schema.createTable({});', ['an unlisted use of familiesOf']],
    'a selector handed on': ['use(memberAt);', ['an unlisted use of memberAt']],
    'a selector stored': ['const o = { familiesOf };', ['an unlisted use of familiesOf']],
    'a producer of families': ['const { FAMILIES, mapFamilies } = require(\'./support/sdk-families.js\'); mapFamilies(sdk, (m) => m); sdk[FAMILIES];', ['an unlisted use of FAMILIES', 'an unlisted use of mapFamilies']],
    'a read named to a call': ['Reflect.get(h, \'queryRecords\'); has(\'getRecord\');', ['the read queryRecords named to a call', 'the read getRecord named to a call']],
    'a write through the lazy adapter': ['const { lazyFunctions } = require(\'./support/lazy-functions.js\');\nconst lazy = lazyFunctions(() => require(\'./support/sdk-families.js\'));\nlazy.familiesOf(sdk).schema.createTable({});', ['the write createTable reached through the schema family']],
    // Only the adapter's own PREPARE (by binding) may be destructured off it as a computed key; any other computed key is a use outside the grammar.
    'a run-time key off the lazy adapter': ['const { lazyFunctions } = require(\'./support/lazy-functions.js\');\nconst { familiesOf: fo, [key]: other } = lazyFunctions(() => require(\'./support/sdk-families.js\'));', ['an unlisted use of sdk-families.js']],
    'a local PREPARE off the lazy adapter': ['const { lazyFunctions } = require(\'./support/lazy-functions.js\');\nconst PREPARE = Symbol(\'p\');\nconst { familiesOf: fo, [PREPARE]: load } = lazyFunctions(() => require(\'./support/sdk-families.js\'));', ['an unlisted use of sdk-families.js']],
    'the PREPARE key bound to a pattern': ['const { lazyFunctions, PREPARE } = require(\'./support/lazy-functions.js\');\nconst { familiesOf: fo, [PREPARE]: { load } } = lazyFunctions(() => require(\'./support/sdk-families.js\'));', ['an unlisted use of sdk-families.js']],
  };
  for (const [what, [text, want]] of Object.entries(flagged)) assert.deepEqual(findingsOf(`${PLANT}${text}`).sort(), [...want].sort(), `${what}: ${text}`);
  // Spelling is not proof: a local familiesOf that is not sdk-families.js's leaves the read a read by name.
  assert.deepEqual(findingsOf('function familiesOf(x) { return x; }\nfamiliesOf(sdk).records.queryRecords(\'a\', {});'), ['the read queryRecords not through its family']);
  // An explicit boundary is a known SDK although the file hands it to no selector.
  assert.deepEqual(findingsOf('function f(ws, name) { return ws[name](); }', undefined, 'engine/build/dashboard-facet.js'), ['a member of the SDK named at run time']);
  assert.deepEqual(findingsOf('function f(ws, name) { return ws[name](); }'), []);
  const passed = [
    'sdk.createTable({}); sdk.pushArtifact(\'x\');',
    'familiesOf(sdk).records.queryRecords(\'a\', {});',
    'familiesOf(sdk).discovery.findTables(\'\');',
    'const records = familiesOf(sdk).records; records.getRecord(\'a\', \'1\'); records.queryRecords(\'a\', {});',
    'if (typeof familiesOf(sdk).records.queryRecords !== \'function\') {}',
    'memberAt(sdk, \'getRecord\');',
    'const { lazyFunctions } = require(\'./support/lazy-functions.js\');\nconst lazy = lazyFunctions(() => require(\'./support/sdk-families.js\'));\nlazy.familiesOf(sdk).records.queryRecords(\'a\', {});',
    // The lazy adapter's prepare, taken beside the selector: a read acquired ahead loads the selector before its first call.
    'const { lazyFunctions, PREPARE } = require(\'./support/lazy-functions.js\');\nconst { familiesOf: fo, [PREPARE]: loadFamilies } = lazyFunctions(() => require(\'./support/sdk-families.js\'));\nloadFamilies(); fo(sdk).records.queryRecords(\'a\', {});',
    'port.queryRecords = async () => [];',
    'const port = { queryRecords: async () => [], getRecord() { return null; } };',
    'const names = [\'queryRecords\', \'getRecord\'];',
    'function f(sdk) { familiesOf(sdk).records.getRecord(\'a\', \'1\'); const { dataverse } = sdk; return open(sdk, dataverse); }',
    // A global whose name the reflective table inherits (toString, constructor) is not one of its lookups.
    'function f(sdk, value) { familiesOf(sdk).records.getRecord(\'a\', \'1\'); return toString.call(value) + constructor.call(sdk, value); }',
  ];
  for (const text of passed) assert.deepEqual(findingsOf(`${PLANT}${text}`), [], text);
});

test('an exception excuses its exact count: one more is a finding, one fewer is stale', () => {
  const file = 'engine/verify/ai-checks.js';
  const own = fs.readFileSync(path.join(PLUGIN_ROOT, file), 'utf8');
  const excused = guard.EXCEPTIONS.find((e) => e.file === file && e.text === 'read.queryRecords');
  assert.deepEqual(guard.scanSource(own, file).findings, [], 'the file as it is');
  const more = guard.scanSource(`${own}\nfunction ${excused.binding}(read) { return read.queryRecords('appmodule', {}); }\n`, file);
  assert.deepEqual(more.findings.map((f) => f.what), [`the read queryRecords not through its family (beyond its exception's ${excused.count})`]);
  const fewer = guard.scanSource(own.replace('read.queryRecords(', 'read.other('), file);
  assert.deepEqual(fewer.findings, []);
  assert.deepEqual(fewer.stale.map((e) => [e.text, e.count, e.matched]), [['read.queryRecords', excused.count, excused.count - 1]]);
});

test('the read-only session looks up by run-time name only the classified reads its surfaces list', () => {
  const surfaces = require('../../../../../../plugins/model-apps/engine/transport/read-only-session.js');
  const lists = [];
  for (const value of Object.values(surfaces)) {
    if (value && Array.isArray(value.members)) lists.push(value.members);
    else if (value && typeof value === 'object') for (const inner of Object.values(value)) if (inner && Array.isArray(inner.members)) lists.push(inner.members);
  }
  assert.ok(lists.length >= 4, `the surfaces (${lists.length})`);
  for (const members of lists) for (const name of members) assert.ok(guard.READS.includes(name), `${name} is a classified read`);
});
