'use strict'; // @test area=teardown layer=root kind=behaviour
// The teardown command line with managed publication debt in its workspace, through the real entry (teardown-model-app.js main,
// and its own failure handler) on the engine route over the stateful fake organisation, reached through an in-memory socket
// (helpers/teardown-engine-route.js). The entry opens the standalone managed fence (host/managed-standalone-fence.js), and the
// publication barrier it hands back (host/publication-barrier.js) is the one the engine's write root screens each publication with
// (host/teardown-apply.js, engine/gates/write-root.js). Debt the store holds for a table — an attempt not yet proved, or a publish
// sent and never confirmed (helpers/managed-debt.js) — withholds the publish of that table; a store that cannot be read binds a
// barrier that withholds every table (host/publication-barrier.js createWithholdAllBarrier), so every reset publish is withheld.
//
// What the barrier decides, and where, depends on the SDK:
//   - With the bundled SDK the engine defers the default-view resets' publish and asks the barrier, table by table, before it
//     builds the one publish it sends (host/sdk-teardown.js settleDeferredResetPublishes, barrier.allow). The publish that reaches
//     the transport already names only permitted tables, so the write root's screen has nothing left to cut: those
//     cases prove LOOKUP WIRING — the barrier the entry opened over the store is the one the engine asks — and a dispatch screen
//     that passed every publish through would not change one of them.
//   - With an SDK that has no batched publish (no publishArtifacts/publishArtifact), the engine publishes each
//     reset as it saves it (resetDefaultViews.del, enrichDefaultViews without `publish: false`) and asks nothing first: the
//     publish arrives at the dispatch screen, and the screen's decision is the only thing that stops it. Those cases are the
//     dispatch-level evidence. The SDK is the real bundle with those two methods hidden; nothing else of the entry is replaced.
//
// Each case asserts every write that reached the fake in order — method, path with its query, headers, body, a $batch as its
// parts — with each id named by the row it was seeded as (no first-seen renumbering), the exit code, stdout and stderr whole, the
// store file, and the environment afterwards by content (the fake's contents() before the build equals its contents after the
// teardown). An in-process probe of the ambient stores (helpers/reach-store-probe.js) shows the engine route touches none of them:
// it screens publications in its write root, not by wrapping the transport in the permit store's gate.

const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { installStoreProbe, touched, describeStores } = require('../helpers/reach-store-probe.js');

const probe = installStoreProbe();
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');
const { seedManagedDebt } = require('../helpers/managed-debt.js');
const { runEntry, TOKEN } = require('../helpers/reach-cli.js');
const { engineRoute, removeAz } = require('../helpers/teardown-engine-route.js');
const { seededNames, named } = require('../helpers/reach-ids.js');
const { onRoute } = require('../helpers/guarded-route.js');
const bundledSdk = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');

after(() => probe.restore());
after(() => removeAz());

const SOLUTION = 'ContosoReach';
const APP = 'contoso_reach';
// Three tables, two of them children of the first: tearing the relationships down first resets the children's default views
// (their lookup columns go), and those resets are published before the relationships are deleted.
const SPEC = {
  schemaVersion: 2,
  minimumPluginVersion: '2.13.0',
  solution: { uniqueName: SOLUTION, displayName: 'Contoso Reach', publisherPrefix: 'contoso' },
  app: { name: 'Reach', uniqueName: APP },
  entities: [
    { schemaName: 'contoso_project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] },
    { schemaName: 'contoso_task', displayName: 'Task Item', pluralName: 'Task Items', primaryAttribute: { schemaName: 'contoso_title', displayName: 'Title' }, columns: [] },
    { schemaName: 'contoso_note', displayName: 'Note Item', pluralName: 'Note Items', primaryAttribute: { schemaName: 'contoso_text', displayName: 'Text' }, columns: [] },
  ],
  relationships: [
    { type: 'OneToMany', referenced: 'contoso_project', referencing: 'contoso_task', lookup: { schemaName: 'contoso_ProjectId', displayName: 'Project' } },
    { type: 'OneToMany', referenced: 'contoso_project', referencing: 'contoso_note', lookup: { schemaName: 'contoso_NoteProjectId', displayName: 'Project' } },
  ],
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [
    { entity: 'contoso_project', title: 'Projects' }, { entity: 'contoso_task', title: 'Tasks' }, { entity: 'contoso_note', title: 'Notes' },
  ] }] }] },
};

// ---- The expected wire -------------------------------------------------------------------------------------------------------
// Every write carries the client's base headers (the token is reach-cli.js's fake one); a write with a body adds its Content-Type,
// a conditional one its If-Match, a reset asks for the row back. A $batch boundary is random, so it is named <boundary>.
// https://learn.microsoft.com/power-apps/developer/data-platform/webapi/perform-conditional-operations-using-web-api
// https://learn.microsoft.com/power-apps/developer/data-platform/webapi/execute-batch-operations-using-web-api
const BASE = { Authorization: `Bearer ${TOKEN}`, Accept: 'application/json', 'OData-MaxVersion': '4.0', 'OData-Version': '4.0' };
const JSON_BODY = { ...BASE, 'Content-Type': 'application/json; charset=utf-8' };
const del = (target) => ({ method: 'DELETE', path: target, headers: BASE });
const batch = { method: 'POST', path: '/$batch', headers: { ...BASE, 'Content-Type': 'multipart/mixed;boundary=<boundary>' }, body: [
  { contentId: '1', method: 'DELETE', path: '/appmodules(<appmodules "Reach">)', headers: { 'If-Match': 'W/"5308"' } },
  { contentId: '2', method: 'DELETE', path: '/sitemaps(<sitemaps "Reach">)', headers: { 'If-Match': 'W/"5309"' } },
] };
// A default-view reset: the view keeps its primary column and drops every lookup, conditional on the ETag it read.
function reset(view, etag, { table, primary, otc, state }) {
  return {
    method: 'PATCH',
    path: `/savedqueries(<savedqueries "${view}">)?$select=savedqueryid`,
    headers: { ...JSON_BODY, 'If-Match': `W/"${etag}"`, Prefer: 'return=representation' },
    body: {
      name: view,
      description: '',
      fetchxml: `<fetch version="1.0" mapping="logical"><entity name="${table}"><attribute name="${primary}" /><order attribute="${primary}" descending="false" /><filter type="and"><condition attribute="statecode" operator="eq" value="${state}" /></filter><attribute name="${table}id" /></entity></fetch>`,
      layoutxml: `<grid name="resultset" object="${otc}" jump="${primary}" select="1" icon="1" preview="1"><row name="result" id="${table}id"><cell name="${primary}" width="300" /></row></grid>`,
      returnedtypecode: table,
    },
  };
}
const TASK = { table: 'contoso_task', primary: 'contoso_title', otc: 10301 };
const NOTE = { table: 'contoso_note', primary: 'contoso_text', otc: 10302 };
const RESETS = {
  taskActive: reset('Active Task Items', 5294, { ...TASK, state: 0 }),
  taskInactive: reset('Inactive Task Items', 5295, { ...TASK, state: 1 }),
  noteActive: reset('Active Note Items', 5300, { ...NOTE, state: 0 }),
  noteInactive: reset('Inactive Note Items', 5301, { ...NOTE, state: 1 }),
};
const publish = (...tables) => ({ method: 'POST', path: '/PublishXml', headers: JSON_BODY, body: { ParameterXml: `<importexportxml><entities>${tables.map((t) => `<entity>${t}</entity>`).join('')}</entities></importexportxml>` } });
const AFTER_RESETS = [
  del('/RelationshipDefinitions(<relationship contoso_project_contoso_task>)'),
  del('/RelationshipDefinitions(<relationship contoso_project_contoso_note>)'),
  del("/EntityDefinitions(LogicalName='contoso_note')"),
  del("/EntityDefinitions(LogicalName='contoso_task')"),
  del("/EntityDefinitions(LogicalName='contoso_project')"),
  del('/webresourceset(<webresourceset "contoso_reach_icon">)'),
  del('/solutions(<solutions "ContosoReach">)'),
];
// The bundled SDK: the app and its site map in one $batch, the four resets, ONE publish of the permitted children (or none), then
// the relationships, tables, icon and solution.
const bundledWrites = (...published) => [batch, RESETS.taskActive, RESETS.taskInactive, RESETS.noteActive, RESETS.noteInactive,
  ...(published.length ? [publish(...published)] : []), ...AFTER_RESETS];
// An SDK without the batched publish: each table's resets are published as they are saved, and the screen at dispatch decides.
const perTableWrites = (...published) => [batch, RESETS.taskActive, RESETS.taskInactive, ...(published.includes('contoso_task') ? [publish('contoso_task')] : []),
  RESETS.noteActive, RESETS.noteInactive, ...(published.includes('contoso_note') ? [publish('contoso_note')] : []), ...AFTER_RESETS];

// ---- The expected outcome ------------------------------------------------------------------------------------------------------
const HELD = 'a managed change of this table, made by a build, is not yet proved or may have been sent and is not confirmed';
// The store's own message quotes the JSON parser's, whose wording is the runtime's (it varies across Node versions).
const UNREADABLE = `the app's managed binding store could not be read (the managed binding store is not valid JSON (${parseError('{not json')}))`;
function parseError(text) {
  try { JSON.parse(text); } catch (error) { return error.message; }
  throw new Error(`${text} parsed`);
}
const withheld = (table, why) => `default-view reset for ${table} is saved and was not published: ${why} — the next relationship delete may still report the lookup as still referenced; build the app again to settle the managed change, then rerun the teardown`;
function payloadOf(warnings) {
  return {
    ok: true,
    dryRun: false,
    deleted: {
      app: ['<appmodules "Reach">'],
      resetDefaultViews: ['contoso_task', 'contoso_note'],
      relationship: ['contoso_project_contoso_task', 'contoso_project_contoso_note'],
      table: ['contoso_note', 'contoso_task', 'contoso_project'],
      webResource: ['<webresourceset "contoso_reach_icon">'],
      solution: ['<solutions "ContosoReach">'],
    },
    skipped: ['generative pages proven for this app', 'web resource contoso_reach_pagemanifest (page manifest)'],
    errors: [],
    ...(warnings.length ? { warnings } : {}),
  };
}
// The progress log, whole; a withheld reset publish is warned where the publish would have been, after the resets.
// As recorded on today's route; on the guarded one the page manifest's step is the last (helpers/guarded-route.js).
function stderrOf(warnings) {
  return onRoute.text([
    '', '▶ app', '  [1/12] ✓ app module "Reach" (1 deleted)',
    '', '▶ pages', '  [2/12] ⊘ generative pages proven for this app (not found)',
    '', '▶ views', '  [3/12] ✓ reset default views for contoso_task (drop parent lookups) (1 deleted)', '  [4/12] ✓ reset default views for contoso_note (drop parent lookups) (1 deleted)',
    ...warnings.map((w) => `⚠ teardown warning: ${w}`),
    '', '▶ relationships', '  [5/12] ✓ relationship contoso_project_contoso_task (1 deleted)', '  [6/12] ✓ relationship contoso_project_contoso_note (1 deleted)',
    '', '▶ tables', '  [7/12] ✓ table contoso_note (1 deleted)', '  [8/12] ✓ table contoso_task (1 deleted)', '  [9/12] ✓ table contoso_project (1 deleted)',
    '', '▶ web-resources', '  [10/12] ✓ web resource contoso_reach_icon (generated app icon) (1 deleted)', '  [11/12] ⊘ web resource contoso_reach_pagemanifest (page manifest) (not found)',
    '', '▶ solution', '  [12/12] ✓ solution ContosoReach (1 deleted)',
    '', '✓ teardown complete — 10 deleted, 2 not found, 0 failed (12 steps)',
    "▸ the publisher with prefix 'contoso' is kept: teardown never deletes a publisher, which other solutions may share — delete it in Power Apps (Solutions → Publishers) once nothing uses it",
    '',
  ].join('\n'));
}

// ---- The environment -------------------------------------------------------------------------------------------------------------
const roots = [];
after(() => { for (const root of roots) fs.rmSync(root, { recursive: true, force: true }); });

// Every id the environment holds after the build is named by the row it belongs to (helpers/reach-ids.js): an id in a write that
// is not one of them reads `<unseeded id>`, so a write that targets anything the build did not make fails the comparison instead
// of being renumbered into agreement.

// One environment with SPEC built in it, its workspace, the spec file the teardown is pointed at, and what it held before.
async function built() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reach-teardown-'));
  roots.push(root);
  const org = createLifecycleOrg();
  const pristine = org.contents();
  const harness = createLifecycleHarness(org, root);
  const build = await harness.build(SPEC, { verify: false });
  assert.equal(build.result.ok, true, `the build failed: ${build.stderr}`);
  assert.deepEqual(org.unexpected, []);
  const specPath = path.join(harness.appDir, 'app-spec.json');
  fs.writeFileSync(specPath, JSON.stringify(SPEC));
  const debt = (table, options = {}) => seedManagedDebt(
    { workspaceDir: harness.workspaceDir, environment: org.origin, appUniqueName: APP, solutionUniqueName: SOLUTION },
    { table, key: `${table}/held`, ...options },
  );
  return { root, org, pristine, names: seededNames(org), harness, specPath, debt };
}

// The managed binding store file of the workspace, if any (host/managed-bindings.js names it managed-bindings.<sha256>.json).
function storeFile(harness) {
  const name = fs.readdirSync(harness.workspaceDir).find((file) => /^managed-bindings\.[0-9a-f]{64}\.json$/.test(file));
  return name ? path.join(harness.workspaceDir, name) : null;
}

// The real SDK bundle with its batched publish hidden: what an SDK without publishArtifacts/publishArtifact looks like to the
// engine (host/sdk-teardown.js canBatchResetDefaultViewPublishes answers false), every other method the bundle's own.
const HIDDEN = new Set(['publishArtifacts', 'publishArtifact']);
const sdkWithoutBatchedPublish = {
  ...bundledSdk,
  createMakerSdk: (...args) => new Proxy(bundledSdk.createMakerSdk(...args), { get: (sdk, key, receiver) => (HIDDEN.has(key) ? undefined : Reflect.get(sdk, key, receiver)) }),
};

// The entry's managed fence with `then()` run once, right after the entry's own first read of the store and before the teardown takes
// the app's build lease: what a build of this app that records a hold and lets its lease go in that window leaves behind.
function afterFirstFenceRead(then) {
  const real = require('../../../../../../plugins/model-apps/scripts/host/managed-standalone-fence.js');
  let first = true;
  return { './host/managed-standalone-fence.js': { ...real, openStandaloneManagedFence: (...args) => {
    const fence = real.openStandaloneManagedFence(...args);
    if (first) { first = false; then(); }
    return fence;
  } } };
}

// Runs the teardown command line and measures it: what it printed, every request and write it sent, and the stores it touched.
async function teardown(env, { sdk, requires = {} } = {}) {
  const from = env.org.requests.length;
  let sent = 0;
  const request = (req) => { sent += 1; return env.org.request(req); };
  // The engine route reaches the fake through the Node adapter over an in-memory socket (helpers/teardown-engine-route.js), with
  // the entry's Node transport denied by call.
  const engine = engineRoute(request);
  let measured;
  try {
    measured = await probe.measure(() => runEntry('teardown-model-app.js', {
      argv: ['--env', env.org.origin, '--spec', `@${env.specPath}`, '--apply', '--allow-destructive'],
      request,
      requires: { ...(sdk ? { './host/maker-sdk.js': sdk } : {}), ...requires, ...engine.requires },
      enter: engine.enter,
    }));
  } finally {
    engine.close();
  }
  assert.deepEqual(engine.denied, [], 'the engine route called the entry\'s Node transport');
  const { result, stores } = measured;
  const requests = env.org.requests.slice(from);
  const writes = requests.filter((req) => req.method !== 'GET');
  const wire = named(env.names, writes.map((req) => {
    const headers = { ...req.headers };
    if (headers['Content-Type']) headers['Content-Type'] = headers['Content-Type'].replace(/boundary=batch_[0-9a-f-]+/i, 'boundary=<boundary>');
    return { method: req.method, path: req.path, headers, ...(req.operations ? { body: req.operations } : req.body !== undefined ? { body: req.body } : {}) };
  }));
  return { ...result, stores, sent, requests, writes, wire };
}

// The command line completed: exit 0, the JSON document on stdout and nothing else, the progress log whole on stderr, nothing
// left to the failure handler; every write answered 2xx.
function assertCompleted(env, run, warnings) {
  assert.equal(run.thrown, null, run.thrown && run.thrown.stack);
  assert.equal(run.exitCode, 0, run.stderr);
  assert.equal(run.stdout, `${JSON.stringify(run.payload)}\n`);
  assert.deepEqual(named(env.names, run.payload), payloadOf(warnings));
  assert.equal(run.stderr, stderrOf(warnings));
  for (const req of run.writes) assert.ok(req.status >= 200 && req.status < 300, `${req.method} ${req.path} answered ${req.status}`);
}

// The engine route screens each publication where the write root admits it (engine/gates/write-root.js, the barrier
// host/teardown-apply.js passes in), not by wrapping the transport, and it keeps no ambient store: it must touch none of them. That
// its screen was in the path is shown by the cases whose debt withholds or trims a publish.
function assertGated(run) {
  assert.ok(run.sent > 0);
  assert.deepEqual(touched(run.stores), [], describeStores(run.stores));
}

// Everything the build made is gone but its publisher, and nothing else moved: the environment holds, by content, exactly what it
// held before the build (every row of every set, every definition, relationship, option set, link and page) plus the one
// publisher row the build created, which teardown keeps by design (other solutions may share it). The fake met no request it
// does not model.
function assertTornDown(env, run) {
  assert.deepEqual(env.org.unexpected, []);
  assert.equal(run.requests.length, run.sent);
  const now = env.org.contents();
  const added = Object.keys(now).filter((key) => !(key in env.pristine));
  assert.deepEqual(added.map((key) => named(env.names, now[key].label)), ['publishers <publishers "contosopublisher"> "contosopublisher"']);
  const [publisher] = added;
  assert.equal(now[publisher].content.saved.customizationprefix, 'contoso');
  delete now[publisher];
  assert.deepEqual(now, env.pristine);
}

describe('teardown command line over managed publication debt (engine route)', () => {
  let control;
  before(async () => {
    const env = await built();
    assert.equal(storeFile(env.harness), null, 'a build of SPEC leaves no managed binding store');
    control = { env, run: await teardown(env) };
  });

  test('no debt (control): the reset publish names both children and passes the gate', () => {
    const { env, run } = control;
    assertCompleted(env, run, []);
    assert.deepEqual(run.wire, bundledWrites('contoso_task', 'contoso_note'));
    assertGated(run);
    assertTornDown(env, run);
    assert.equal(storeFile(env.harness), null);
  });

  test('lookup wiring — debt on a table the publish does not name: the publish is permitted and sent whole', async () => {
    const env = await built();
    env.debt('contoso_project', { id: '11111111-2222-4333-8444-000000000003' });
    const file = storeFile(env.harness);
    const held = fs.readFileSync(file);
    const run = await teardown(env);
    assertCompleted(env, run, []);
    assert.deepEqual(run.wire, bundledWrites('contoso_task', 'contoso_note'));
    assertGated(run);
    assertTornDown(env, run);
    // Teardown settles no debt: the store is left exactly as the build left it, for the next build to settle.
    assert.deepEqual(fs.readFileSync(file), held);
  });

  test('lookup wiring — debt on one child: the publish is trimmed to the permitted table and the held one is reported', async () => {
    const env = await built();
    env.debt('contoso_task', { id: '11111111-2222-4333-8444-000000000001' });
    const file = storeFile(env.harness);
    const held = fs.readFileSync(file);
    const run = await teardown(env);
    assertCompleted(env, run, [withheld('contoso_task', HELD)]);
    assert.deepEqual(run.wire, bundledWrites('contoso_note'));
    assertGated(run);
    assertTornDown(env, run);
    assert.deepEqual(fs.readFileSync(file), held);
  });

  test('lookup wiring — debt on both children (one held, one unconfirmed): the publish is wholly withheld', async () => {
    const env = await built();
    env.debt('contoso_task', { id: '11111111-2222-4333-8444-000000000001' });
    env.debt('contoso_note', { id: '11111111-2222-4333-8444-000000000002', uncertain: true });
    const file = storeFile(env.harness);
    const held = fs.readFileSync(file);
    const run = await teardown(env);
    assertCompleted(env, run, [withheld('contoso_task', HELD), withheld('contoso_note', HELD)]);
    assert.deepEqual(run.wire, bundledWrites());
    assertGated(run);
    assertTornDown(env, run);
    assert.deepEqual(fs.readFileSync(file), held);
  });

  test('an unreadable store: every reset publish is withheld', async () => {
    const env = await built();
    env.debt('contoso_task', { id: '11111111-2222-4333-8444-000000000001' });
    const file = storeFile(env.harness);
    fs.writeFileSync(file, '{not json');
    const run = await teardown(env);
    assertCompleted(env, run, [withheld('contoso_task', UNREADABLE), withheld('contoso_note', UNREADABLE)]);
    assert.deepEqual(run.wire, bundledWrites());
    assert.ok(run.sent > 0);
    assert.deepEqual(touched(run.stores), []);
    assertTornDown(env, run);
    assert.equal(fs.readFileSync(file, 'utf8'), '{not json');
  });

  test('a hold a build records after the entry read the store, before the teardown takes the lease: its table\'s publish is withheld', async () => {
    const env = await built();
    const run = await teardown(env, { requires: afterFirstFenceRead(() => env.debt('contoso_task', { id: '11111111-2222-4333-8444-000000000001' })) });
    assertCompleted(env, run, [withheld('contoso_task', HELD)]);
    assert.deepEqual(run.wire, bundledWrites('contoso_note'));
    assertGated(run);
    assertTornDown(env, run);
  });

  test('a store that becomes unreadable after the entry read it: every reset publish is withheld under the lease', async () => {
    const env = await built();
    const run = await teardown(env, { requires: afterFirstFenceRead(() => {
      env.debt('contoso_task', { id: '11111111-2222-4333-8444-000000000001' });
      fs.writeFileSync(storeFile(env.harness), '{not json');
    }) });
    assertCompleted(env, run, [withheld('contoso_task', UNREADABLE), withheld('contoso_note', UNREADABLE)]);
    assert.deepEqual(run.wire, bundledWrites());
    assertTornDown(env, run);
  });

  test('under debt, the conditional resets and the $batch pass the gate exactly as without it', async () => {
    const env = await built();
    env.debt('contoso_task', { id: '11111111-2222-4333-8444-000000000001' });
    const run = await teardown(env);
    assertCompleted(env, run, [withheld('contoso_task', HELD)]);
    // Each conditional write — the batch's two If-Match deletes and the four If-Match resets — arrives whole (method, target,
    // headers, body) as it does with no debt, and is answered as it is: each reset 200 with the row it wrote ($select asks for
    // the id back), the batch 200 around its parts.
    const conditional = (wire) => wire.filter((w) => w.path === '/$batch' || w.headers['If-Match']);
    assert.deepEqual(conditional(run.wire), [batch, RESETS.taskActive, RESETS.taskInactive, RESETS.noteActive, RESETS.noteInactive]);
    assert.deepEqual(conditional(run.wire), conditional(control.run.wire));
    assert.deepEqual(run.writes.filter((r) => r.method === 'PATCH').map((r) => r.status), [200, 200, 200, 200]);
    assert.deepEqual(run.writes.filter((r) => r.operations).map((r) => r.status), [200]);
    assertGated(run);
    assertTornDown(env, run);
  });
});

describe('teardown command line with an SDK that has no batched publish: the write root\'s screen decides (engine route)', () => {
  // DECLARED: a store that cannot be read left the retired older route with no barrier, so the publish each reset sends inline
  // (host/sdk-teardown.js resetDefaultViews.del without deferPublish) went out with no gate at all. The engine route binds a barrier that withholds every table when the holds cannot be read (host/teardown-apply.js teardownBarrier,
  // host/publication-barrier.js createWithholdAllBarrier): both publishes reach its screen, are answered there, and are not sent — and, as with
  // a held table's publish above, the SDK's reset treats the answer as done, so the document and log are those of no debt.
  test('DECLARED: an unreadable store — the engine route withholds each child\'s inline publish', async () => {
    const env = await built();
    env.debt('contoso_task', { id: '11111111-2222-4333-8444-000000000001' });
    const file = storeFile(env.harness);
    fs.writeFileSync(file, '{not json');
    const run = await teardown(env, { sdk: sdkWithoutBatchedPublish });
    assertCompleted(env, run, []);
    assert.deepEqual(run.wire, perTableWrites());
    assert.deepEqual(touched(run.stores), []);
    assertTornDown(env, run);
    assert.equal(fs.readFileSync(file, 'utf8'), '{not json');
  });

  test('a store that becomes unreadable after the entry read it: the bound barrier widens, and each child\'s inline publish is withheld', async () => {
    const env = await built();
    const run = await teardown(env, { sdk: sdkWithoutBatchedPublish, requires: afterFirstFenceRead(() => {
      env.debt('contoso_task', { id: '11111111-2222-4333-8444-000000000001' });
      fs.writeFileSync(storeFile(env.harness), '{not json');
    }) });
    assertCompleted(env, run, []);
    assert.deepEqual(run.wire, perTableWrites());
    assertTornDown(env, run);
  });

  test('no debt (control): each child\'s publish is sent as its resets are saved', async () => {
    const env = await built();
    const run = await teardown(env, { sdk: sdkWithoutBatchedPublish });
    assertCompleted(env, run, []);
    assert.deepEqual(run.wire, perTableWrites('contoso_task', 'contoso_note'));
    assertGated(run);
    assertTornDown(env, run);
  });

  test('debt on one child: its publish reaches the dispatch screen and is not sent; the other child\'s is', async () => {
    const env = await built();
    env.debt('contoso_task', { id: '11111111-2222-4333-8444-000000000001' });
    const file = storeFile(env.harness);
    const held = fs.readFileSync(file);
    const run = await teardown(env, { sdk: sdkWithoutBatchedPublish });
    // Characterized: the screen answers the withheld publish itself (host/publication-barrier.js withheldAnswer), the SDK's reset
    // treats it as done, and the teardown reports nothing about it — no warning, the same
    // document and log as with no debt. The withheld publish shows only as the PublishXml that never arrived.
    assertCompleted(env, run, []);
    assert.deepEqual(run.wire, perTableWrites('contoso_note'));
    assertGated(run);
    assertTornDown(env, run);
    assert.deepEqual(fs.readFileSync(file), held);
  });
});
