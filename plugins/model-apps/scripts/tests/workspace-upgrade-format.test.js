'use strict'; // @test area=build layer=root kind=transition
// The app folder's workspace in the format an earlier version of the plugin wrote (format 1), met by this version
// (host/node/workspace-upgrade.js). The folder is always one an earlier SDK really wrote: the kitchen-sink app built by TODAY's vendored
// bundle — which writes format 1 — through the lifecycle harness, copied for each test. What is pinned:
//   - the commands that only read the folder leave it byte for byte as it was, on either bundle: a dry run and --preview-push (the plan
//     host), verify-model-app.js, a teardown preview and a download into the app folder;
//   - a build with --apply (the engine host, host/build-root-bases.js) upgrades it once, says so once, and is otherwise the build it was;
//     on a bundle that writes format 1 nothing is said and nothing changes;
//   - an upgrade stopped part way is finished by the next build, and the earlier bundle then refuses the folder, writing nothing;
//   - the build refuses to upgrade a folder that holds anything it cannot show to be this app's, and changes nothing;
//   - a record the SDK will not upgrade, and a folder in a newer format, are halts that say so and change nothing;
//   - a read-only command's store keeps the SDK's upgrade in memory.
// The cases that need an SDK that upgrades run wherever the loaded bundle writes format 2 — the trial lane (helpers/trial-bundle-preload.js)
// today — and say why they are skipped anywhere else. That is asked of the bundle, never of an environment variable, so once the vendored
// bundle itself writes format 2 they run on every run, and fail at the fixture until it is a folder an earlier bundle wrote.
require('./helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
// Loaded first: the engine route's organisation (helpers/route-oracle-org.js) refuses its module if another file loaded it before.
const { makeOrg, ENVIRONMENT } = require('./helpers/route-oracle-org.js');
const { engineEntryOver } = require('./helpers/engine-entry-route.js');
const { basesOver } = require('./helpers/engine-host-fixture.js');
const capture = require('./helpers/build-command-capture.js');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { pastTransientRefusal } = require('./helpers/transient-fs.js');
const { today, skipWithoutTrial } = require('./helpers/push-result-bundles.js');
const { kitchenSinkSpec, createLifecycleHarness, seedForeignWork, appUniqueName } = require('./helpers/lifecycle-harness.js');
const loadedSdk = require('../lib/maker-sdk.js');
const { buildLockName } = require('../lib/app-operation-lease.js');
const { pluginVersion } = require('../lib/app-spec.js');
const { readOnlyWorkspaceStorage, WORKSPACE_PROBE_READ_ONLY } = require('../lib/workspace-binding.js');
const { overlayStorage, announcingStorage, FIRST_FORMAT_2_PLUGIN_VERSION } = require('../host/node/workspace-upgrade.js');

const OWN = appUniqueName(kitchenSinkSpec());

function inertClient(requests = []) {
  const refuse = (verb) => async (url) => { requests.push(`${verb} ${url}`); throw new Error(`unexpected ${verb} ${url}`); };
  return { get: refuse('GET'), post: refuse('POST'), patch: refuse('PATCH'), delete: refuse('DELETE'), put: refuse('PUT'), postRaw: refuse('POST') };
}

// Every file under `dir` with the hash of its bytes.
function treeOf(dir) {
  const out = {};
  const walk = (current) => {
    for (const entry of pastTransientRefusal(() => fs.readdirSync(current, { withFileTypes: true }))) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) { out[`${path.relative(dir, full)}/`] = 'dir'; walk(full); } else out[path.relative(dir, full)] = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
    }
  };
  walk(dir);
  return out;
}
const manifestOf = (app) => JSON.parse(fs.readFileSync(path.join(app.workspace, 'manifest.json'), 'utf8'));

// The bundles a run can be made with: the one the process loads (the trial one in the lane) or today's, side by side.
const BUNDLES = {
  loaded: () => loadedSdk,
  today: () => ({ ...loadedSdk, createMakerSdk: loadedSdk.withVendoredCompiler(today().createMakerSdk), createNodeWorkspaceStorage: today().node.createNodeWorkspaceStorage }),
};

// Which format `bundle` writes: the manifest it makes for a folder that holds no workspace yet. Neither SDK says so any other way.
const formats = new Map();
function formatWritten(bundle) {
  if (!formats.has(bundle)) {
    formats.set(bundle, (async () => {
      const { createMakerSdk, createNodeWorkspaceStorage } = BUNDLES[bundle]();
      const dir = makeTempDir('ws-format-');
      const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(dir), instanceUrl: ENVIRONMENT, httpClient: inertClient() });
      try {
        await sdk.initWorkspace();
      } finally {
        if (typeof sdk.dispose === 'function') sdk.dispose();
      }
      return JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')).schemaVersion;
    })());
  }
  return formats.get(bundle);
}
// Whether this case can run: the loaded bundle upgrades a format-1 folder. Skipped, saying why, only where it writes format 1.
async function upgrades(t) {
  if (await formatWritten('loaded') >= 2) return true;
  t.skip('the loaded bundle writes format 1, so nothing upgrades: this case runs where it writes format 2 (the trial lane)');
  return false;
}

// The kitchen-sink app built once by today's bundle, then a copy of its app folder per test, with the spec beside it as app-spec.json.
// The organisation it was built in stays, for the commands that read it (verify, the teardown preview, the download).
let built;
async function formatOneFolder() {
  if (!built) {
    built = (async () => {
      const org = makeOrg();
      await seedForeignWork(org);
      const root = makeTempDir('ws-format1-');
      const make = loadedSdk.withVendoredCompiler(today().createMakerSdk);
      const harness = createLifecycleHarness(org, root, { createMakerSdk: (o) => make({ ...o, workspaceStorage: today().node.createNodeWorkspaceStorage(o.workspaceStorage.getRoot()) }) });
      await harness.build(kitchenSinkSpec());
      fs.writeFileSync(path.join(root, 'app', 'app-spec.json'), JSON.stringify(kitchenSinkSpec(), null, 2));
      return { appDir: path.join(root, 'app'), org, harness };
    })();
  }
  const { appDir, org, harness } = await built;
  const dir = makeTempDir('ws-upgrade-');
  fs.cpSync(appDir, dir, { recursive: true });
  const app = { dir, org, harness, origin: org.origin, spec: path.join(dir, 'app-spec.json'), workspace: path.join(dir, '.maker-workspace') };
  // Once today's bundle writes format 2 this folder is no longer format 1 and no case here would prove anything: each fails here instead.
  assert.strictEqual(manifestOf(app).schemaVersion, 1, 'the fixture is not a format-1 folder: today\u2019s bundle writes format 2, so keep a folder an earlier bundle wrote beside this test and copy that');
  return app;
}

// What a command wrote to this process's stderr (the host's notice is written there) while `fn` ran, beside what `fn` answered.
async function hearing(fn) {
  const said = [];
  const write = process.stderr.write;
  process.stderr.write = (text) => { said.push(String(text)); return true; };
  try {
    return { value: await fn(), said: said.join('') };
  } catch (error) {
    return { error, said: said.join('') };
  } finally {
    process.stderr.write = write;
  }
}

// build-model-app.js from its real entry, main(), on the route the product selects for the invocation (host/build-host-select.js): an
// --apply on the engine host, which opens the app folder's workspace through host/build-root-bases.js; a dry run or --preview-push on
// the plan host. The environment answers every request 503, so a build the folder lets through stops at its first read of it.
// Resolves with what the run ended with (`error`: the halt it threw, or { exitCode }) and every line it wrote to stderr.
const REFUSED = Object.freeze({ statusCode: 503, headers: {}, body: 'the environment does not answer in this test' });
async function runBuild(t, app, argv) {
  const apply = argv.includes('--apply');
  const route = engineEntryOver(t, { answer: async () => REFUSED });
  const folder = { appDir: app.dir, specPath: app.spec, workspaceDir: app.workspace, lock: path.join(app.workspace, buildLockName(OWN)) };
  const heard = await hearing(async () => {
    const started = route.main(kitchenSinkSpec(), { apply, argv: [...argv.filter((a) => a !== '--apply'), ...(apply ? ['--non-interactive'] : [])], folder });
    return { settled: await started.result, cli: started.run.cli.stderr.join('') };
  });
  if (heard.error) throw heard.error;
  const { settled, cli } = heard.value;
  const error = settled.thrown || (settled.exitCode === undefined ? undefined : { exitCode: settled.exitCode });
  return { error, output: `${heard.said}${cli}` };
}
const NOTICE = /workspace is in an older format, and this build is upgrading it/;
// A build the folder let through: it stopped at the safety check's read of the environment, which does not answer.
function openedTheFolder(run) {
  assert.ok(run.error && run.error.exitCode === 1, `${run.error && run.error.stack}\n${run.output}`);
  assert.match(run.output, /preflight safety check could not run/);
}

// host/build-root-bases.js makeBuildBases — the engine host's writer of the app folder — over `bundle`, opening `app`'s folder for `spec`.
// `made` counts the SDKs and workspace stores the pinned bundle made, so a test can see the folder was opened with that bundle and not
// another the bases part reached on its own.
function basesOn(bundle, made) {
  if (bundle === 'loaded') return require('../host/build-root-bases.js').makeBuildBases;
  const pinned = BUNDLES.today();
  const counted = {
    ...pinned,
    createMakerSdk: (...args) => { made.sdks += 1; return pinned.createMakerSdk(...args); },
    createNodeWorkspaceStorage: (...args) => { made.stores += 1; return pinned.createNodeWorkspaceStorage(...args); },
  };
  return basesOver(counted);
}
async function openWith(app, { bundle = 'loaded', spec = kitchenSinkSpec() } = {}) {
  const made = { sdks: 0, stores: 0 };
  const heard = await hearing(async () => {
    (await basesOn(bundle, made)({ env: app.origin, spec, workspaceDir: app.workspace, persistent: true }, inertClient())).release();
  });
  if (bundle !== 'loaded') assert.ok(made.sdks >= 1 && made.stores >= 1, `the folder was opened with the pinned bundle's SDK: ${JSON.stringify(made)}`);
  return heard;
}

test('the fixture is a format-1 folder written by today\u2019s bundle', async () => {
  const app = await formatOneFolder();
  const manifest = manifestOf(app);
  assert.strictEqual(manifest.baselineMigration, undefined);
  assert.ok(manifest.artifacts.length > 10, 'the kitchen sink\u2019s copies are listed');
  assert.ok(!Object.keys(treeOf(app.workspace)).some((f) => f.endsWith('.baseline.json')), 'no record has a file of its own yet');
});

// --- the commands that only read the folder -----------------------------------------------------------

for (const [what, argv] of [['a dry run', ['--no-live-plan']], ['a --preview-push', ['--preview-push']]]) {
  test(`${what} (the plan host) leaves a format-1 folder byte for byte as it was`, async (t) => {
    const app = await formatOneFolder();
    const before = treeOf(app.workspace);
    const run = await runBuild(t, app, argv);
    assert.strictEqual(run.error && run.error.exitCode, 0, run.output);
    assert.doesNotMatch(run.output, NOTICE);
    assert.deepStrictEqual(treeOf(app.workspace), before);
  });
}

test('verify-model-app.js leaves a format-1 folder byte for byte as it was', async () => {
  const app = await formatOneFolder();
  const before = treeOf(app.workspace);
  const out = await capture.command('verify-model-app.js', { org: app.org, argv: ['--env', app.origin, '--spec', `@${app.spec}`, '--workspace', app.workspace], trace: [] }).run();
  assert.strictEqual(out.exit, 0, out.stderr);
  assert.strictEqual(out.payload.ok, true);
  assert.deepStrictEqual(treeOf(app.workspace), before);
});

test('a teardown preview leaves a format-1 folder byte for byte as it was', async () => {
  const app = await formatOneFolder();
  const before = treeOf(app.workspace);
  const { result } = await app.harness.teardown(kitchenSinkSpec(), { apply: false, workspace: app.workspace });
  assert.strictEqual(result.dryRun, true);
  assert.ok(result.plan.length > 0);
  assert.deepStrictEqual(treeOf(app.workspace), before);
});

// A download writes one file there by design, the baseline of the spec it wrote (last-applied.json); every other byte stays.
test('a download into the app folder leaves its format-1 workspace byte for byte as it was, but for its own baseline', async () => {
  const app = await formatOneFolder();
  const before = treeOf(app.workspace);
  const { emitted } = await app.harness.download(OWN, app.dir);
  assert.strictEqual(emitted.ok, true);
  const after = treeOf(app.workspace);
  assert.ok(after['last-applied.json'] && !before['last-applied.json'], 'the download\u2019s baseline is written as before');
  delete after['last-applied.json'];
  assert.deepStrictEqual(after, before);
});

// --- the writer -----------------------------------------------------------------------------------------

test('the writer on today\u2019s bundle opens a format-1 folder as before: nothing is said, and it stays format 1', async (t) => {
  const app = await formatOneFolder();
  const opened = await openWith(app, { bundle: 'today' });
  assert.ifError(opened.error);
  assert.doesNotMatch(opened.said, NOTICE);
  assert.strictEqual(manifestOf(app).schemaVersion, 1);
  // Where the loaded bundle is today's, the same through the command line.
  if (await formatWritten('loaded') >= 2) return;
  const run = await runBuild(t, await formatOneFolder(), ['--apply']);
  openedTheFolder(run);
  assert.doesNotMatch(run.output, NOTICE);
});

test('a build with --apply upgrades a format-1 folder once and says so once; today\u2019s bundle then refuses it and writes nothing', async (t) => {
  if (!(await upgrades(t))) return;
  const app = await formatOneFolder();
  const first = await runBuild(t, app, ['--apply']);
  openedTheFolder(first);
  assert.strictEqual(first.output.match(new RegExp(NOTICE.source, 'g')).length, 1, first.output);
  assert.ok(first.output.includes(app.workspace), 'the notice names the folder');
  assert.match(first.output, /one way/);
  assert.deepStrictEqual([manifestOf(app).schemaVersion, manifestOf(app).baselineMigration], [2, 'complete']);
  assert.ok(Object.keys(treeOf(app.workspace)).some((f) => f.endsWith('.baseline.json')), 'each record now has a file of its own');

  const again = await runBuild(t, app, ['--apply']);
  openedTheFolder(again);
  assert.doesNotMatch(again.output, NOTICE, 'an upgraded folder is not announced again');

  const before = treeOf(app.workspace);
  const old = await openWith(app, { bundle: 'today' });
  assert.strictEqual(old.error && old.error.code, 'INCOMPATIBLE_WORKSPACE', old.error && old.error.stack);
  assert.match(old.error.message, /newer version of the model-apps plugin has upgraded/);
  assert.match(old.error.message, /Nothing in the folder was changed/);
  assert.deepStrictEqual(treeOf(app.workspace), before, 'the earlier bundle writes nothing');
});

test('an upgrade stopped part way is finished by the next build, which says nothing more', async (t) => {
  if (!(await upgrades(t))) return;
  const app = await formatOneFolder();
  const raw = loadedSdk.createNodeWorkspaceStorage(app.workspace);
  const killing = Object.create(raw);
  let records = 0;
  killing.writeTextAtomic = (key, text) => (key[0] === '.metadata' && ++records === 3 ? Promise.reject(Object.assign(new Error('killed'), { code: 'EIO' })) : raw.writeTextAtomic(key, text));
  const sdk = loadedSdk.createMakerSdk({ workspaceStorage: killing, instanceUrl: app.origin, httpClient: inertClient() });
  let stopped = null;
  try { await sdk.initWorkspace(); } catch (err) { stopped = err; }
  assert.match(String(stopped && stopped.message), /killed/, 'the planted failure stopped the upgrade');
  if (typeof sdk.dispose === 'function') sdk.dispose();
  assert.strictEqual(manifestOf(app).baselineMigration, 'pending', 'the run stopped after the stamp');

  const resumed = await runBuild(t, app, ['--apply']);
  openedTheFolder(resumed);
  assert.doesNotMatch(resumed.output, NOTICE);
  assert.deepStrictEqual([manifestOf(app).schemaVersion, manifestOf(app).baselineMigration], [2, 'complete']);
});

// What the folder may hold beside the SDK's files, each as the plugin writes it. `name` is a file at the top of the workspace.
const FOREIGN = 'contoso_otherapp';
const put = (ws, name, value) => fs.writeFileSync(path.join(ws, name), typeof value === 'string' ? value : JSON.stringify(value));
const pageCreate = (app) => ({ schemaVersion: 2, kind: 'pending', ...(app === undefined ? {} : { appUniqueName: app }) });
const journal = (app, entries) => ({ schemaVersion: 2, environmentFingerprint: 'f'.repeat(64), appUniqueName: app, solutionUniqueName: 'contososolution', entries });
const legacyDashboards = (app, dashboards) => ({ schemaVersion: 1, environmentFingerprint: 'f'.repeat(64), appUniqueName: app, solutionUniqueName: 'contososolution', dashboards });
const CREATED = { ops: { name: 'Ops', id: '11111111-1111-4111-8111-111111111111', state: 'created' } };
const HEX = (c) => c.repeat(64);

// Work in progress the build cannot show to be its own, through the command line.
const busyBuilds = {
  'another app\u2019s build lock': (ws) => put(ws, buildLockName(FOREIGN), '{}'),
  'another app\u2019s page create that is not proved': (ws) => put(ws, `page-ownership.pending.${HEX('a')}.json`, pageCreate(FOREIGN)),
  'a baseline that cannot be read': (ws) => put(ws, 'last-applied.json', '{"spec":'),
};
for (const [what, plant] of Object.entries(busyBuilds)) {
  test(`a build with --apply refuses to upgrade a folder that holds ${what}, and changes nothing`, async (t) => {
    if (!(await upgrades(t))) return;
    const app = await formatOneFolder();
    plant(app.workspace);
    const before = treeOf(app.workspace);
    const run = await runBuild(t, app, ['--apply']);
    assert.strictEqual(run.error && run.error.code, 'WORKSPACE_UPGRADE_BLOCKED', run.output);
    assert.match(run.error.message, /Nothing was changed/);
    assert.doesNotMatch(run.output, NOTICE);
    assert.deepStrictEqual(treeOf(app.workspace), before);
  });
}

// The same refusal from the writer itself, for what it cannot attribute to this app: a record of no app, a record that is not one, a
// takeover of a lock, the dashboard records of the earlier releases, and a build that names no app at all.
const busyFolders = {
  'a page create that names no app': { plant: (ws) => put(ws, `page-ownership.pending.${HEX('c')}.json`, pageCreate(undefined)) },
  'a page create that is not an object': { plant: (ws) => put(ws, `page-ownership.pending.${HEX('d')}.json`, [pageCreate(OWN)]) },
  'another app\u2019s dashboard journal with creates in it': { plant: (ws) => put(ws, `dashboard-publication.${HEX('e')}.json`, journal(FOREIGN, CREATED)) },
  'another app\u2019s dashboard journal whose entries are a list': { plant: (ws) => put(ws, `dashboard-publication.${HEX('f')}.json`, journal(FOREIGN, [])) },
  'a dashboard journal that names no app': { plant: (ws) => put(ws, `dashboard-publication.${HEX('1')}.json`, journal(undefined, CREATED)) },
  'a takeover of a lock (*.lock.reclaim)': { plant: (ws) => put(ws, `${buildLockName(OWN)}.reclaim`, '{}') },
  'another app\u2019s dashboard record of an earlier release': { plant: (ws) => put(ws, `dashboard-creation.${HEX('2')}.json`, legacyDashboards(FOREIGN, { Ops: { id: '11111111-1111-4111-8111-111111111111' } })) },
  'a dashboard record of an earlier release that cannot be read': { plant: (ws) => put(ws, `dashboard-creation.${HEX('3')}.json`, '{') },
  'a baseline that is not an object': { plant: (ws) => put(ws, 'last-applied.json', 'null') },
  'nothing of its own, for a build that names no app': { plant: () => {}, spec: {} },
};
for (const [what, { plant, spec }] of Object.entries(busyFolders)) {
  test(`the writer refuses to upgrade a folder that holds ${what}, and changes nothing`, async (t) => {
    if (!(await upgrades(t))) return;
    const app = await formatOneFolder();
    plant(app.workspace);
    const before = treeOf(app.workspace);
    const opened = await openWith(app, spec ? { spec } : {});
    assert.strictEqual(opened.error && opened.error.code, 'WORKSPACE_UPGRADE_BLOCKED', opened.error ? opened.error.stack : 'the folder was upgraded');
    assert.doesNotMatch(opened.said, NOTICE);
    assert.deepStrictEqual(treeOf(app.workspace), before);
  });
}

test('this app\u2019s own lock, page create, dashboard journal and earlier dashboard record, and another app\u2019s settled ones, do not stop the upgrade', async (t) => {
  if (!(await upgrades(t))) return;
  const app = await formatOneFolder();
  put(app.workspace, `page-ownership.pending.${HEX('b')}.json`, pageCreate(OWN.toLowerCase()));
  put(app.workspace, `dashboard-publication.${HEX('4')}.json`, journal(OWN, CREATED));
  put(app.workspace, `dashboard-publication.${HEX('5')}.json`, journal(FOREIGN, {}));
  put(app.workspace, `dashboard-creation.${HEX('6')}.json`, legacyDashboards(OWN, { Ops: { id: '11111111-1111-4111-8111-111111111111' } }));
  put(app.workspace, `dashboard-creation.${HEX('7')}.json`, legacyDashboards(FOREIGN, {}));
  const run = await runBuild(t, app, ['--apply']);
  openedTheFolder(run);
  assert.match(run.output, NOTICE);
  assert.strictEqual(manifestOf(app).baselineMigration, 'complete');
});

test('a record the SDK will not upgrade is a halt that says so and changes nothing', async (t) => {
  if (!(await upgrades(t))) return;
  const corrupt = async () => {
    const app = await formatOneFolder();
    const metaDir = path.join(app.workspace, '.metadata', 'views');
    const meta = path.join(metaDir, fs.readdirSync(metaDir).find((f) => f.endsWith('.meta.json')));
    fs.writeFileSync(meta, fs.readFileSync(meta, 'utf8').slice(0, 40));
    return app;
  };
  const app = await corrupt();
  const before = treeOf(app.workspace);
  const run = await runBuild(t, app, ['--apply']);
  assert.strictEqual(run.error && run.error.code, 'WORKSPACE_BASELINE_CORRUPT', run.output);
  assert.match(run.error.message, /missing or corrupt/);
  assert.match(run.error.message, /Nothing in the folder was changed/);
  assert.ok(run.error.message.includes(app.workspace));
  assert.doesNotMatch(run.output, NOTICE);
  assert.deepStrictEqual(treeOf(app.workspace), before);

  const opened = await openWith(await corrupt());
  assert.strictEqual(opened.error && opened.error.code, 'WORKSPACE_BASELINE_CORRUPT');
  assert.match(opened.error.message, /missing or corrupt/, 'the writer\u2019s halt, not the SDK\u2019s own words');
});

for (const bundle of ['loaded', 'today']) {
  test(`a folder in a newer format is a halt on the ${bundle} bundle that changes nothing`, async (t) => {
    const app = await formatOneFolder();
    fs.writeFileSync(path.join(app.workspace, 'manifest.json'), JSON.stringify({ ...manifestOf(app), schemaVersion: 99 }, null, 2));
    const before = treeOf(app.workspace);
    const opened = await openWith(app, { bundle });
    assert.strictEqual(opened.error && opened.error.code, 'INCOMPATIBLE_WORKSPACE', opened.error && opened.error.stack);
    assert.match(opened.error.message, /format 99/);
    assert.match(opened.error.message, /Update the model-apps plugin/, 'the writer\u2019s halt, not the SDK\u2019s own words');
    if (bundle === 'loaded') {
      const run = await runBuild(t, app, ['--apply']);
      assert.strictEqual(run.error && run.error.code, 'INCOMPATIBLE_WORKSPACE', run.output);
      assert.match(run.error.message, /format 99/);
    }
    assert.deepStrictEqual(treeOf(app.workspace), before);
  });
}

// --- the writer's store, on its own -----------------------------------------------------------------------

const PENDING = '{"schemaVersion":2,"baselineMigration":"pending"}';
function diskStore() {
  const writes = [];
  return { writes, store: { readText: async () => null, writeTextAtomic: async (key, text) => { writes.push([key.join('/'), text]); }, deleteFile: async () => {}, deleteByPrefix: async () => {} } };
}

test('a refused upgrade stays refused: the writer\u2019s store asks again on the next stamp and writes nothing', async () => {
  const ws = makeTempDir('ws-busy-');
  put(ws, buildLockName(FOREIGN), '{}');
  const { writes, store } = diskStore();
  const said = [];
  const writer = announcingStorage(store, { workspaceDir: ws, spec: kitchenSinkSpec(), warn: (m) => said.push(m) });
  await assert.rejects(writer.writeTextAtomic(['manifest.json'], PENDING), { code: 'WORKSPACE_UPGRADE_BLOCKED' });
  await assert.rejects(writer.writeTextAtomic(['manifest.json'], PENDING), { code: 'WORKSPACE_UPGRADE_BLOCKED' });
  assert.deepStrictEqual([writes, said], [[], []]);
});

test('the notice names the first plugin version that reads format 2, and no version at all until that version is set', async () => {
  const ws = makeTempDir('ws-healthy-');
  const { writes, store } = diskStore();
  const said = [];
  const writer = announcingStorage(store, { workspaceDir: ws, spec: kitchenSinkSpec(), warn: (m) => said.push(m) });
  await writer.writeTextAtomic(['manifest.json'], PENDING);
  await writer.writeTextAtomic(['manifest.json'], PENDING);
  assert.strictEqual(said.length, 1, 'said once');
  assert.strictEqual(writes.length, 2);
  if (FIRST_FORMAT_2_PLUGIN_VERSION) {
    assert.ok(said[0].includes(`before ${FIRST_FORMAT_2_PLUGIN_VERSION} cannot open`), said[0]);
  } else {
    assert.doesNotMatch(said[0], /before \d/, 'the running version is not the first one that reads format 2');
    assert.match(said[0], /an earlier version of the model-apps plugin, which reads only the older format, cannot open the folder/);
  }
});

// The first plugin version that reads format 2 is set by the change that vendors a bundle writing it. This fails from that change on
// until it is set, and whenever it names a version later than the plugin's own (the notice would then send the maker to a release that
// does not exist yet).
test('once the vendored bundle writes format 2, the notice\u2019s first version is set and is no later than this plugin\u2019s', async () => {
  if (await formatWritten('today') < 2) return;
  assert.match(String(FIRST_FORMAT_2_PLUGIN_VERSION), /^\d+\.\d+\.\d+$/, 'set FIRST_FORMAT_2_PLUGIN_VERSION (host/node/workspace-upgrade.js) to the release that ships this bundle');
  const parts = (v) => v.split('.').map(Number);
  const [first, own] = [parts(FIRST_FORMAT_2_PLUGIN_VERSION), parts(pluginVersion())];
  const order = first.map((n, i) => n - own[i]).find((d) => d !== 0) || 0;
  assert.ok(order <= 0, `FIRST_FORMAT_2_PLUGIN_VERSION ${FIRST_FORMAT_2_PLUGIN_VERSION} is later than the plugin\u2019s ${pluginVersion()}`);
});

// --- the read-only store ------------------------------------------------------------------------------

const refuseLikeTheProbe = (calls) => (member, key) => { calls.push(`${member} ${[].concat(key).join('/')}`); return Promise.reject(Object.assign(new Error('read only'), { code: WORKSPACE_PROBE_READ_ONLY })); };

test('a read-only store keeps the SDK\u2019s upgrade in memory: the folder reads as upgraded, the disk is unchanged', async (t) => {
  if (!(await upgrades(t))) return;
  const app = await formatOneFolder();
  const before = treeOf(app.workspace);
  const make = (store) => loadedSdk.createMakerSdk({ workspaceStorage: store, instanceUrl: app.origin, httpClient: inertClient() });
  const raw = () => loadedSdk.createNodeWorkspaceStorage(app.workspace);
  const refusing = make(readOnlyWorkspaceStorage(raw()));
  await assert.rejects(refusing.listArtifacts(), { code: WORKSPACE_PROBE_READ_ONLY }, 'without the overlay a read-only command cannot read a format-1 folder');
  const calls = [];
  const sdk = make(overlayStorage(raw(), { refuse: refuseLikeTheProbe(calls) }));
  const listed = await sdk.listArtifacts();
  assert.ok(listed.length > 10);
  assert.deepStrictEqual(calls, []);
  assert.strictEqual((await sdk.getManifest()).schemaVersion, 2, 'read as upgraded');
  assert.deepStrictEqual(treeOf(app.workspace), before);
});

test('a read-only store over a folder it would not upgrade refuses as the caller\u2019s store did, and changes nothing', async () => {
  const empty = makeTempDir('ws-overlay-empty-');
  const calls = [];
  const sdk = loadedSdk.createMakerSdk({ workspaceStorage: overlayStorage(loadedSdk.createNodeWorkspaceStorage(empty), { refuse: refuseLikeTheProbe(calls) }), instanceUrl: ENVIRONMENT, httpClient: inertClient() });
  await assert.rejects(sdk.getManifest(), { code: WORKSPACE_PROBE_READ_ONLY });
  assert.ok(calls.length >= 1);
  assert.deepStrictEqual(fs.readdirSync(empty), []);
});

test('the read-only store hands back the store\u2019s own read, and keeps writes, deletes and folders in memory only once an upgrade has begun', async () => {
  const disk = new Map([['manifest.json', '{"schemaVersion":1}'], ['.metadata/views/a.meta.json', 'A'], ['.metadata/views/b.meta.json', 'B']]);
  const reads = new Map();
  const store = {
    readText: (key) => { const p = Promise.resolve(disk.has(key.join('/')) ? disk.get(key.join('/')) : null); reads.set(key.join('/'), p); return p; },
    writeTextAtomic: () => { throw new Error('the disk is written'); },
    deleteFile: () => { throw new Error('the disk is written'); },
    deleteByPrefix: () => { throw new Error('the disk is written'); },
    ensureContainer: () => { throw new Error('the disk is written'); },
    exists: async (key) => disk.has(key.join('/')),
  };
  const calls = [];
  const overlay = overlayStorage(store, { refuse: refuseLikeTheProbe(calls) });
  const read = overlay.readText(['manifest.json']);
  assert.strictEqual(read, reads.get('manifest.json'), 'the same promise, not a wrapper of it');
  await assert.rejects(overlay.writeTextAtomic(['.metadata', 'views', 'a.baseline.json'], 'x'), { code: WORKSPACE_PROBE_READ_ONLY });
  await assert.rejects(overlay.writeTextAtomic(['manifest.json'], '{"schemaVersion":2,"baselineMigration":"complete"}'), { code: WORKSPACE_PROBE_READ_ONLY });
  await assert.rejects(overlay.ensureContainer(['views']), { code: WORKSPACE_PROBE_READ_ONLY });
  assert.strictEqual(calls.length, 3);

  await overlay.writeTextAtomic(['manifest.json'], PENDING);
  await overlay.writeTextAtomic(['.metadata', 'views', 'a.baseline.json'], 'base');
  await overlay.ensureContainer(['views']);
  assert.strictEqual(await overlay.readText(['.metadata', 'views', 'a.baseline.json']), 'base');
  assert.strictEqual(JSON.parse(await overlay.readText(['manifest.json'])).baselineMigration, 'pending');
  assert.strictEqual(await overlay.exists(['.metadata', 'views']), true);
  await overlay.deleteFile(['.metadata', 'views', 'a.meta.json']);
  assert.strictEqual(await overlay.readText(['.metadata', 'views', 'a.meta.json']), null);
  assert.strictEqual(await overlay.exists(['.metadata', 'views', 'a.meta.json']), false);
  await overlay.deleteByPrefix(['.metadata', 'views']);
  assert.strictEqual(await overlay.readText(['.metadata', 'views', 'b.meta.json']), null);
  assert.strictEqual(await overlay.readText(['.metadata', 'views', 'a.baseline.json']), null);
  assert.strictEqual(await overlay.exists(['.metadata', 'views']), false, 'a cleared folder is gone');
  await overlay.writeTextAtomic(['.metadata', 'views', 'c.baseline.json'], 'new');
  assert.strictEqual(await overlay.exists(['.metadata', 'views']), true, 'a folder cleared and then written to holds what was written');
  assert.strictEqual(await overlay.readText(['.metadata', 'views', 'c.baseline.json']), 'new');
  assert.strictEqual(calls.length, 3, 'nothing more was refused');
  assert.strictEqual(disk.get('manifest.json'), '{"schemaVersion":1}');
});

test('the read-only store finishes an upgrade the disk holds as begun, in memory', async () => {
  const store = {
    readText: async (key) => (key.join('/') === 'manifest.json' ? PENDING : null),
    writeTextAtomic: () => { throw new Error('the disk is written'); },
    deleteFile: () => { throw new Error('the disk is written'); },
    deleteByPrefix: () => { throw new Error('the disk is written'); },
  };
  const calls = [];
  const overlay = overlayStorage(store, { refuse: refuseLikeTheProbe(calls) });
  await overlay.readText(['manifest.json']);
  await overlay.writeTextAtomic(['.metadata', 'views', 'a.baseline.json'], 'base');
  assert.strictEqual(await overlay.readText(['.metadata', 'views', 'a.baseline.json']), 'base');
  assert.deepStrictEqual(calls, []);
  assert.strictEqual(overlay.exists, undefined, 'a member the store does not have is not made up');
});

// The lane is where the upgrade cases run today: one whose preload did not take would skip every one of them, saying only why.
test('the trial lane loads a bundle that writes format 2', { skip: skipWithoutTrial() }, async () => {
  assert.strictEqual(await formatWritten('loaded'), 2);
  assert.strictEqual(await formatWritten('today'), 1, 'today\u2019s bundle still writes format 1 beside it');
});
