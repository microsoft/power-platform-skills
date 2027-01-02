'use strict'; // @test area=build layer=root kind=behaviour

// PAIRED IN-PROCESS TESTS — NOT command-line recordings. Each pins, against the real producer it names, a leg no command
// reaches today. These complement the command-line evidence in route-oracle-build.test.js:
// - Theme write refused after the read policy counted it but before transport handoff: the real theme producer and SDK
//   run against the theme fake (helpers/app-theme-server.js).
// - Reply arriving from an old write after the build retries: the real attempt loop (buildModelApp) enters through
//   deps.runBuild with the real HTTP client over a socket that holds one reply.
// - Legacy workflow PATCH over a persisted, unproved effect: the real gate and binding store use the recorded binding
//   file, then exercise the gate across a change of state between invocations.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const kit = require('../helpers/route-oracle-kit.js');
const { recordingsSkip } = require('../helpers/recordings-dir.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { planAppTheme, applyAppTheme, createAppThemeRun } = require('../../../../../../plugins/model-apps/engine/features/app/app-theme.js');
const { ambientThemeReads } = require('../../../../../../plugins/model-apps/scripts/host/app-theme-reads.js');
const { createAppPublication } = require('../../../../../../plugins/model-apps/engine/features/app/app-publication-policy.js');
const { createPassthroughCreates } = require('../../../../../../plugins/model-apps/scripts/host/creates-passthrough.js');
const { APP } = require('../helpers/app-membership-sdk.js');
const { appThemeServer, SOLUTION } = require('../helpers/app-theme-server.js');
const { buildModelApp } = require('../helpers/build-host-for-test.js');
const { ConnectionError } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { openManagedBindings } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { createWorkflowEffectGate } = require('../../../../../../plugins/model-apps/scripts/host/workflow-effect-context.js');

const ORIGIN = 'https://contoso.crm.dynamics.com';
const API = `${ORIGIN}/api/data/v9.2`;
const TOKEN = 'test-token-0123456789abcdef';
const header = (headers, name) => Object.entries(headers || {}).find(([k]) => k.toLowerCase() === name)?.[1];

// Theme refusal before transport handoff.

const THEME = { basePaletteColor: '#0F6CBD', appHeader: { background: '#112233', foreground: '#FFFFFF' } };
const VERSION_WRITE = 'POST /webresourceset';

// One build's theme run, as app-theme-real-bundle.test.js makes it (the build's create port as it is today, recording what it
// is handed; one theme run per build; the publication port).
async function themeBuild(t) {
  const server = appThemeServer(t);
  await server.sdk.initWorkspace();
  await server.sdk.fetchArtifact('app', APP);
  const publication = createAppPublication({ appWrite: { publish: (id) => server.sdk.publishArtifact('app', id) }, client: server.sdk.dataverse });
  const inner = createPassthroughCreates();
  const creates = { runs: [], run: (request, execute) => { creates.runs.push(request); return inner.run(request, execute); } };
  const ctx = { sdk: server.sdk, themeRun: createAppThemeRun(ambientThemeReads), appId: APP, publication, creates, publisherPrefix: 'contoso', solution: SOLUTION };
  const run = async (theme) => applyAppTheme(await planAppTheme({ app: { theme } }, ctx), ctx);
  return { ...server, ctx, publication, creates, run };
}

test('a theme write refused after it was counted leaves the theme unknown, with no transport handoff', async (t) => {
  const server = await themeBuild(t);
  const handedOff = server.theme.requests.length;
  const before = server.writes();
  // The set's first write (its version web resource) is refused by the client below the read policy, the way a call entry that
  // opens no call refuses (engine/transport/sdk-facade.js, `gate-scope-refused`).
  server.refuseBeforeHandoff(VERSION_WRITE);
  const result = await server.run(THEME);
  assert.deepEqual(server.theme.refusedBeforeHandoff.map((line) => line.replace(/\?.*$/, '')), [VERSION_WRITE], 'the injected refusal is the one met');
  // app-theme.js: the write was counted (scope.writes > before), so the code is not a refusal but unknown after a write. The
  // vendored SDK reports any request its client rejects as CONNECTION_ERROR, so the client's own code does not reach here.
  assert.deepEqual(result, { saved: [], unchanged: [], pendingPublish: [], refused: [], unknown: [{ key: 'app.theme', code: 'CONNECTION_ERROR', afterWrite: true }], managedBindings: [] });
  assert.deepEqual(server.theme.requests.slice(handedOff).filter((line) => !line.startsWith('GET ')), [], 'zero theme handoffs');
  assert.deepEqual(server.writes(), before, 'the organisation saw no write');
  assert.equal(server.creates.runs.length, 1, 'the port was handed the property once');
  assert.deepEqual(server.publication.owed(), [], 'nothing is owed a publish');
  // Sticky for the rest of the build: the app's theme is unknown, so a later set reads and writes nothing.
  const mark = server.theme.requests.length;
  assert.deepEqual((await server.run({ basePaletteColor: '#5C2D91' })).unknown, [{ key: 'app.theme', code: 'create-outcome-unknown' }]);
  assert.deepEqual(server.theme.requests.slice(mark), []);
});

test('a theme write handed to the organisation and answered 412 saves nothing', async (t) => {
  const server = await themeBuild(t);
  const handedOff = server.theme.requests.length;
  server.failNext(VERSION_WRITE, 412);
  const result = await server.run(THEME);
  assert.deepEqual(server.theme.refusedBeforeHandoff, []);
  const sent = server.theme.requests.slice(handedOff).filter((line) => !line.startsWith('GET '));
  assert.equal(sent.length, 1, sent.join('\n'));
  assert.match(sent[0], /^POST \/webresourceset /, 'handed off once');
  // Both legs count the write and end unknown after it; what tells them apart is the handoff, and the code the SDK reports.
  assert.deepEqual(result, { saved: [], unchanged: [], pendingPublish: [], refused: [], unknown: [{ key: 'app.theme', code: 'VERSION_CONFLICT', afterWrite: true }], managedBindings: [] });
});

// Late settlement across build attempts.

const ORDERS = `${API}/contoso_orders`;
const ID = { first: '0a0a0a0a-0000-4000-8000-000000000001', second: '0a0a0a0a-0000-4000-8000-000000000002', third: '0a0a0a0a-0000-4000-8000-000000000003' };
const spec = () => ({
  schemaVersion: 2,
  solution: { uniqueName: 'contoso', publisherPrefix: 'contoso' },
  app: { name: 'Paired Retry' },
  entities: [{ schemaName: 'contoso_order', primaryAttribute: { schemaName: 'contoso_name' }, columns: [] }],
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'Main', subAreas: [] }] }] },
});
const settle = async (until) => { for (let i = 0; i < 200 && !until(); i++) await new Promise((resolve) => setImmediate(resolve)); assert.ok(until()); };

test('a reply from an old build attempt settles only its own write, without a resend or applying to the new attempt', async () => {
  // The socket: every request is answered at once with its own row id, except the first attempt's write, whose reply is held.
  const wire = [];
  const held = [];
  const request = async ({ method, url, body }) => {
    const name = JSON.parse(body || '{}').contoso_name;
    wire.push(`${method} ${new URL(url).pathname} ${name}`);
    const reply = { statusCode: 204, headers: { 'OData-EntityId': `${ORDERS}(${ID[name]})` }, body: '' };
    if (name === 'first') return new Promise((resolve) => held.push({ release: () => resolve(reply) }));
    return reply;
  };
  const client = createAzHttpClient(ORIGIN, { getToken: () => TOKEN, request, sleep: async () => {} });
  const runs = [];
  const edges = [];
  const logged = [];
  const journaled = [];
  let old;
  let oldSettled = false;
  const runBuild = async (_spec, options) => {
    runs.push(options);
    if (runs.length === 1) {
      old = client.post(ORDERS, { contoso_name: 'first' });
      old.then(() => { oldSettled = true; }, () => { oldSettled = true; });
      await settle(() => held.length === 1);
      // Another request of the same attempt fails transiently while that write is open: the attempt halts.
      throw Object.assign(new ConnectionError(`${API}/solutions`, 503, 'Service Unavailable'), { phase: 'data-model' });
    }
    const second = await client.post(ORDERS, { contoso_name: 'second' });
    // The old attempt's reply arrives now, late, while the new attempt runs.
    held[0].release();
    const late = await old;
    const third = await client.post(ORDERS, { contoso_name: 'third' });
    return { ok: true, dryRun: false, created: { orders: [second, third].map((r) => header(r.headers, 'odata-entityid')) }, late };
  };
  const workspaceDir = makeTempDir('paired-retry-');
  const result = await buildModelApp(spec(), { apply: true, workspaceDir, retryDelayMs: 0 }, {
    runBuild,
    // The retry edge: what is still open when the loop waits before its next attempt.
    sleep: async (ms) => { edges.push({ ms, oldWriteOpen: !oldSettled }); },
    log: (line) => logged.push(line),
    journal: { record: (entry) => journaled.push(entry), close: () => {} },
  });

  assert.equal(runs.length, 2, 'the loop ran a second attempt');
  // OBSERVED before-image, not behaviour a later loop must keep: the loop neither waits for nor abandons the open write.
  assert.deepEqual(edges, [{ ms: 0, oldWriteOpen: true }], 'the retry edge found the old attempt\'s write still open');
  // Each write left the client once: the late reply is not replayed, and the old write is not sent again by the new attempt.
  assert.deepEqual(wire, ['POST /api/data/v9.2/contoso_orders first', 'POST /api/data/v9.2/contoso_orders second', 'POST /api/data/v9.2/contoso_orders third']);
  // The late reply settled the old attempt's promise only, with its own row; the new attempt's answers are its own.
  assert.equal(result.late.status, 204);
  assert.equal(header(result.late.headers, 'odata-entityid'), `${ORDERS}(${ID.first})`);
  assert.deepEqual(result.created.orders, [`${ORDERS}(${ID.second})`, `${ORDERS}(${ID.third})`]);
  assert.ok(!JSON.stringify(result.created).includes(ID.first), 'nothing of the late reply is in what the loop reports as created');
  assert.equal(result.ok, true);
  // What the loop reports: one ⟳ line and one journalled retry, for the transient halt of the first attempt.
  assert.deepEqual(logged.filter((line) => line.includes('⟳')).map((line) => line.trim()), ['⟳ transient error in data-model — retrying (attempt 1/3) after 0ms…']);
  assert.deepEqual(journaled.filter((entry) => entry.status === 'retry').map((entry) => [entry.phase, entry.label]), [['data-model', 'transient error (attempt 1/3) — retrying in 0ms']]);
  // What the second attempt is handed again (the same objects) and what it is handed anew.
  const shared = Object.keys(runs[0]).filter((key) => runs[0][key] !== null && typeof runs[0][key] === 'object' && runs[0][key] === runs[1][key]).sort();
  const remade = Object.keys(runs[0]).filter((key) => runs[0][key] !== null && typeof runs[0][key] === 'object' && runs[0][key] !== runs[1][key]).sort();
  assert.deepEqual({ shared, remade }, SHARED_ACROSS_ATTEMPTS);
});
// Filled from the loop as it is (build-model-app.js ~:1011–1170): the per-run state every attempt borrows. `seededSamples` is the keyless
// sample inserts this invocation proved it ran: shared so a retried attempt does not insert those rows again (engine/transport/insert-outcome.js). `specWarnings` is what the check of the App Spec found
// and the build has printed: the writer reads it, so that it does not say the same of sample rows without a key once more.
const SHARED_ACROSS_ATTEMPTS = { shared: ['buildLease', 'createdTables', 'creates', 'owedLengths', 'publicationBarrier', 'sampleKeyTypes', 'seededSamples', 'specWarnings', 'throttle'], remade: [] };

// Legacy PATCH with an unproved workflow effect.

const skip = recordingsSkip('route-oracle');
const RULE_ROW = '93353558-8c29-5b40-8d93-4ef9ed410c68';
const OTHER_ROW = '33333333-3333-4333-8333-333333333333';
const STATE = { statecode: 1, statuscode: 2 };
const REFUSAL = (row) => `a PATCH of a workflow was not sent: an earlier change of workflow ${row} may have been sent and is not yet confirmed`;

// One run of the command line's client with its workflow gate bound to the store opened over `workspaceDir`, outside any
// declared context (the legacy business-rules path). Answers what the PATCH came to, and what reached the socket.
async function legacyPatch(open, row, wire) {
  const client = createAzHttpClient(ORIGIN, {
    getToken: () => TOKEN, sleep: async () => {}, workflowEffectGate: createWorkflowEffectGate({ store: open() }),
    request: async ({ method, url }) => { wire.push(`${method} ${new URL(url).pathname}`); return { statusCode: 204, headers: {}, body: '' }; },
  });
  return client.patch(`${API}/workflows(${row})`, STATE, { headers: { 'If-Match': 'W/"1"' } }).then((r) => `answered ${r.status}`, (e) => `refused ${e.code}: ${e.message}`);
}

test('with an unproved rule in the recorded binding file, the gate refuses its legacy PATCH before the socket but passes an unrelated PATCH', { skip }, async () => {
  const lines = kit.linesOf(path.join(kit.ORACLE, 'build'), 'workflow-rule-undeclared-pending');
  const file = lines[0].inputs.files.find((f) => /\/managed-bindings\.[0-9a-f]{64}\.json$/.test(f.path));
  const persisted = JSON.parse(file.text);
  const workspaceDir = makeTempDir('paired-gate-recorded-');
  fs.writeFileSync(path.join(workspaceDir, path.basename(file.path)), file.text);
  const open = () => openManagedBindings({ workspaceDir, environment: ORIGIN, appUniqueName: persisted.appUniqueName, solutionUniqueName: persisted.solutionUniqueName });
  assert.deepEqual(open().snapshot().envelope.workflowEffects.map((e) => [e.effect, e.state, e.rowId]), [['create', 'confirmed', RULE_ROW], ['state', 'unconfirmed', RULE_ROW]], 'the store opens the recorded file');
  const wire = [];
  assert.equal(await legacyPatch(open, RULE_ROW, wire), `refused managed-workflow-effect-mismatch: ${REFUSAL(RULE_ROW)}`);
  assert.deepEqual(wire, [], 'refused before the socket');
  assert.equal(await legacyPatch(open, OTHER_ROW, wire), 'answered 204', 'control: a row with no uncertain effect passes');
  assert.deepEqual(wire, [`PATCH /api/data/v9.2/workflows(${OTHER_ROW})`]);
});

test('a legacy PATCH passes while the rule effect is unsent, but the next gate refuses it after dispatch loses the answer', async () => {
  const workspaceDir = makeTempDir('paired-gate-conflict-');
  const open = () => openManagedBindings({ workspaceDir, environment: ORIGIN, appUniqueName: 'contoso_app', solutionUniqueName: 'contoso_solution' });
  const key = 'contoso_project/Hide notes when closed';
  const H = (c) => c.repeat(64);
  const store = open();
  const attempt = store.prepareAttempt({ family: 'rule', key, baseGeneration: null, root: { kind: 'business-rule', key, id: RULE_ROW }, knownScopes: [], declarationSha256: H('e') });
  store.markSending(attempt, { proofVersion: 1, proofSchema: 'rule-v1', rootId: RULE_ROW, baseProofSha256: null, sentProjectionSha256: H('b'), preservationSha256: H('c'), baseObservation: null, children: [] });
  const effect = store.recordWorkflowEffect({ attemptToken: attempt, baseGeneration: null, family: 'rule', key, rowId: RULE_ROW, effect: 'state', request: { method: 'PATCH', shape: 'workflow-patch' }, desiredState: 'Active', expectedVersion: 'W/"1"' });
  const wire = [];
  // Screen 1: the effect is recorded and definitely unsent, so the row is not uncertain and the legacy PATCH is sent.
  assert.equal(open().snapshot().envelope.workflowEffects.find((e) => e.token === effect.token).state, 'definitely-unsent');
  assert.equal(await legacyPatch(open, RULE_ROW, wire), 'answered 204');
  assert.equal(wire.length, 1);
  // Between the screens, another run (its own handle on the same file) dispatches the effect and loses the answer.
  const other = open();
  other.markEffectDispatching(effect.token, 'dispatch-other-run');
  other.noteEffectOutcome(effect.token, 'unconfirmed');
  assert.equal(open().snapshot().envelope.workflowEffects.find((e) => e.token === effect.token).state, 'unconfirmed');
  // Screen 2: the next run's gate, over the store as it now is on disk, refuses the same PATCH before the socket.
  assert.equal(await legacyPatch(open, RULE_ROW, wire), `refused managed-workflow-effect-mismatch: ${REFUSAL(RULE_ROW)}`);
  assert.equal(wire.length, 1, 'nothing more reached the socket');
  assert.equal(await legacyPatch(open, OTHER_ROW, wire), 'answered 204', 'control: another row passes');
});
