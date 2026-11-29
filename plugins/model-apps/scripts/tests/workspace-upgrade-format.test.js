'use strict';
// The app folder's workspace in the format an earlier version of the plugin wrote (format 1), met by this version
// (host/node/workspace-upgrade.js). The folder is always one an earlier SDK really wrote: the kitchen-sink app built by TODAY's vendored
// bundle — which writes format 1 — through the lifecycle harness, copied for each test. What is pinned:
//   - a dry run leaves the folder byte for byte as it was, on either bundle;
//   - a build with --apply upgrades it once, says so once, and is otherwise the build it was; on a bundle that writes format 1 nothing
//     is said and nothing changes;
//   - an upgrade stopped part way is finished by the next build, and the earlier bundle then refuses the folder, writing nothing;
//   - the build refuses to upgrade a folder that holds work in progress that is not its own, and changes nothing;
//   - a record the SDK will not upgrade, and a folder in a newer format, are halts that say so and change nothing;
//   - a read-only command's store keeps the SDK's upgrade in memory.
// The cases that need the newer bundle run in the trial lane (helpers/trial-bundle-preload.js) and are skipped without it.
require('./helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { loadCli } = require('./helpers/cli-harness.js');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { pastTransientRefusal } = require('./helpers/transient-fs.js');
const { today, trial, skipWithoutTrial } = require('./helpers/push-result-bundles.js');
const { createLifecycleOrg } = require('./helpers/fake-lifecycle-org.js');
const { kitchenSinkSpec, createLifecycleHarness, seedForeignWork, appUniqueName } = require('./helpers/lifecycle-harness.js');
const { withVendoredCompiler } = require('../lib/maker-sdk.js');
const { buildLockName } = require('../lib/app-operation-lease.js');
const { readOnlyWorkspaceStorage, WORKSPACE_PROBE_READ_ONLY } = require('../lib/workspace-binding.js');
const { overlayStorage } = require('../host/node/workspace-upgrade.js');

const scriptsDir = path.join(__dirname, '..');
const inLane = !skipWithoutTrial();
const lane = { skip: skipWithoutTrial() };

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

// The kitchen-sink app built once by today's bundle, then a copy of its app folder per test, with the spec beside it as app-spec.json.
let built;
async function formatOneFolder() {
  if (!built) {
    built = (async () => {
      const org = createLifecycleOrg();
      await seedForeignWork(org);
      const root = makeTempDir('ws-format1-');
      const make = withVendoredCompiler(today().createMakerSdk);
      const harness = createLifecycleHarness(org, root, { createMakerSdk: (o) => make({ ...o, workspaceStorage: today().node.createNodeWorkspaceStorage(o.workspaceStorage.getRoot()) }) });
      await harness.build(kitchenSinkSpec());
      fs.writeFileSync(path.join(root, 'app', 'app-spec.json'), JSON.stringify(kitchenSinkSpec(), null, 2));
      return { appDir: path.join(root, 'app'), origin: org.origin };
    })();
  }
  const { appDir, origin } = await built;
  const dir = makeTempDir('ws-upgrade-');
  fs.cpSync(appDir, dir, { recursive: true });
  return { dir, origin, spec: path.join(dir, 'app-spec.json'), workspace: path.join(dir, '.maker-workspace') };
}

// The bundles an entry run can be made with: the one the process loads (the trial one in the lane) or today's, side by side.
const BUNDLES = {
  loaded: () => require('../lib/maker-sdk.js'),
  today: () => ({ ...require('../lib/maker-sdk.js'), createMakerSdk: withVendoredCompiler(today().createMakerSdk), createNodeWorkspaceStorage: today().node.createNodeWorkspaceStorage }),
};

// build-model-app.js on the ambient route with the real emitter and an inert client (as workspace-binding.test.js loadBuild): a build
// the folder lets through stops at its first read of the environment. Resolves with what it threw and every line written to stderr —
// the CLI's own and the host's, which writes to the process's.
async function runBuild(app, args, { bundle = 'loaded' } = {}) {
  const authCli = loadCli(path.join(scriptsDir, 'lib', 'dataverse-auth.js'));
  const cli = loadCli(path.join(scriptsDir, 'build-model-app.js'), {
    argv: ['--env', app.origin, '--spec', `@${app.spec}`, ...args],
    env: { PATH: path.dirname(process.execPath), POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
    requires: {
      ...require('./helpers/ambient-build-route.js').ambientBuildRequires(),
      './lib/dataverse-auth.js': { ...authCli.exports, preflightAuth: async () => ({ ok: true }) },
      './lib/entity-provision.js': { resolveAuthoringLanguage: async () => 1033 },
      './lib/sdk-http-client.js': { createAzHttpClient: () => inertClient(), SQL_DEADLOCK_VICTIM: /Sql Number: 1205/ },
      './lib/maker-sdk.js': BUNDLES[bundle](),
    },
  });
  const host = [];
  const write = process.stderr.write;
  process.stderr.write = (text) => { host.push(String(text)); return true; };
  let error;
  try {
    await cli.main();
  } catch (err) {
    error = err;
  } finally {
    process.stderr.write = write;
  }
  const stderr = `${host.join('')}${cli.stderr.join('')}${authCli.stderrText()}`;
  return { error, stderr, output: `${authCli.stdoutText()}${stderr}` };
}
const NOTICE = /workspace is in an older format, and this build is upgrading it/;
// A build the folder let through: it stopped at the safety check's read of the environment, which the inert client refuses.
function openedTheFolder(run) {
  assert.ok(run.error && run.error.exitCode === 1, `${run.error && run.error.stack}\n${run.output}`);
  assert.match(run.output, /preflight safety check could not run/);
}

test('the fixture is a format-1 folder written by today\u2019s bundle', async () => {
  const app = await formatOneFolder();
  const manifest = manifestOf(app);
  assert.strictEqual(manifest.schemaVersion, 1);
  assert.strictEqual(manifest.baselineMigration, undefined);
  assert.ok(manifest.artifacts.length > 10, 'the kitchen sink\u2019s copies are listed');
  assert.ok(!Object.keys(treeOf(app.workspace)).some((f) => f.endsWith('.baseline.json')), 'no record has a file of its own yet');
});

test('a dry run leaves a format-1 folder byte for byte as it was', async () => {
  const app = await formatOneFolder();
  const before = treeOf(app.workspace);
  const run = await runBuild(app, ['--no-live-plan']);
  assert.strictEqual(run.error && run.error.exitCode, 0, run.output);
  assert.doesNotMatch(run.output, NOTICE);
  assert.deepStrictEqual(treeOf(app.workspace), before);
});

test('a build with --apply on today\u2019s bundle opens a format-1 folder as before: nothing is said, and it stays format 1', async () => {
  const app = await formatOneFolder();
  const run = await runBuild(app, ['--apply'], { bundle: 'today' });
  openedTheFolder(run);
  assert.doesNotMatch(run.output, NOTICE);
  assert.strictEqual(manifestOf(app).schemaVersion, 1);
});

test('a build with --apply upgrades a format-1 folder once and says so once; today\u2019s bundle then refuses it and writes nothing', lane, async () => {
  const app = await formatOneFolder();
  const first = await runBuild(app, ['--apply']);
  openedTheFolder(first);
  assert.strictEqual(first.output.match(new RegExp(NOTICE.source, 'g')).length, 1, first.output);
  assert.ok(first.output.includes(app.workspace), 'the notice names the folder');
  assert.match(first.output, /one way/);
  assert.deepStrictEqual([manifestOf(app).schemaVersion, manifestOf(app).baselineMigration], [2, 'complete']);
  assert.ok(Object.keys(treeOf(app.workspace)).some((f) => f.endsWith('.baseline.json')), 'each record now has a file of its own');

  const again = await runBuild(app, ['--apply']);
  openedTheFolder(again);
  assert.doesNotMatch(again.output, NOTICE, 'an upgraded folder is not announced again');

  const before = treeOf(app.workspace);
  const old = await runBuild(app, ['--apply'], { bundle: 'today' });
  assert.strictEqual(old.error && old.error.code, 'INCOMPATIBLE_WORKSPACE', old.output);
  assert.match(old.error.message, /newer version of the model-apps plugin has upgraded/);
  assert.match(old.error.message, /Nothing in the folder was changed/);
  assert.deepStrictEqual(treeOf(app.workspace), before, 'the earlier bundle writes nothing');
});

test('an upgrade stopped part way is finished by the next build, which says nothing more', lane, async () => {
  const app = await formatOneFolder();
  const raw = trial().node.createNodeWorkspaceStorage(app.workspace);
  const killing = Object.create(raw);
  let records = 0;
  killing.writeTextAtomic = (key, text) => (key[0] === '.metadata' && ++records === 3 ? Promise.reject(Object.assign(new Error('killed'), { code: 'EIO' })) : raw.writeTextAtomic(key, text));
  const sdk = trial().createMakerSdk({ workspaceStorage: killing, instanceUrl: app.origin, httpClient: inertClient() });
  let stopped = null;
  try { await sdk.initWorkspace(); } catch (err) { stopped = err; }
  assert.match(String(stopped && stopped.message), /killed/, 'the planted failure stopped the upgrade');
  if (typeof sdk.dispose === 'function') sdk.dispose();
  assert.strictEqual(manifestOf(app).baselineMigration, 'pending', 'the run stopped after the stamp');

  const resumed = await runBuild(app, ['--apply']);
  openedTheFolder(resumed);
  assert.doesNotMatch(resumed.output, NOTICE);
  assert.deepStrictEqual([manifestOf(app).schemaVersion, manifestOf(app).baselineMigration], [2, 'complete']);
});

// Work in progress that is not this build's, each as the folder would hold it.
const FOREIGN = 'contoso_otherapp';
const busy = {
  'another app\u2019s build lock': (ws) => fs.writeFileSync(path.join(ws, buildLockName(FOREIGN)), '{}'),
  'another app\u2019s page create that is not proved': (ws) => fs.writeFileSync(path.join(ws, `page-ownership.pending.${'a'.repeat(64)}.json`), JSON.stringify({ schemaVersion: 2, kind: 'pending', appUniqueName: FOREIGN })),
  'a baseline that cannot be read': (ws) => fs.writeFileSync(path.join(ws, 'last-applied.json'), '{"spec":'),
};
for (const [what, plant] of Object.entries(busy)) {
  test(`a build with --apply refuses to upgrade a folder that holds ${what}, and changes nothing`, lane, async () => {
    const app = await formatOneFolder();
    plant(app.workspace);
    const before = treeOf(app.workspace);
    const run = await runBuild(app, ['--apply']);
    assert.strictEqual(run.error && run.error.code, 'WORKSPACE_UPGRADE_BLOCKED', run.output);
    assert.match(run.error.message, /Nothing was changed/);
    assert.doesNotMatch(run.output, NOTICE);
    assert.deepStrictEqual(treeOf(app.workspace), before);
  });
}

test('this app\u2019s own lock and page create do not stop the upgrade', lane, async () => {
  const app = await formatOneFolder();
  const own = appUniqueName(kitchenSinkSpec());
  fs.writeFileSync(path.join(app.workspace, `page-ownership.pending.${'b'.repeat(64)}.json`), JSON.stringify({ schemaVersion: 2, kind: 'pending', appUniqueName: own.toLowerCase() }));
  const run = await runBuild(app, ['--apply']);
  openedTheFolder(run);
  assert.match(run.output, NOTICE);
  assert.strictEqual(manifestOf(app).baselineMigration, 'complete');
});

test('a record the SDK will not upgrade is a halt that says so and changes nothing', lane, async () => {
  const app = await formatOneFolder();
  const metaDir = path.join(app.workspace, '.metadata', 'views');
  const meta = path.join(metaDir, fs.readdirSync(metaDir).find((f) => f.endsWith('.meta.json')));
  fs.writeFileSync(meta, fs.readFileSync(meta, 'utf8').slice(0, 40));
  const before = treeOf(app.workspace);
  const run = await runBuild(app, ['--apply']);
  assert.strictEqual(run.error && run.error.code, 'WORKSPACE_BASELINE_CORRUPT', run.output);
  assert.match(run.error.message, /missing or corrupt/);
  assert.match(run.error.message, /Nothing in the folder was changed/);
  assert.ok(run.error.message.includes(app.workspace));
  assert.doesNotMatch(run.output, NOTICE);
  assert.deepStrictEqual(treeOf(app.workspace), before);
});

for (const bundle of ['loaded', 'today']) {
  test(`a folder in a newer format is a halt on the ${bundle} bundle that changes nothing`, async () => {
    const app = await formatOneFolder();
    fs.writeFileSync(path.join(app.workspace, 'manifest.json'), JSON.stringify({ ...manifestOf(app), schemaVersion: 99 }, null, 2));
    const before = treeOf(app.workspace);
    const run = await runBuild(app, ['--apply'], { bundle });
    assert.strictEqual(run.error && run.error.code, 'INCOMPATIBLE_WORKSPACE', run.output);
    assert.match(run.error.message, /format 99/);
    assert.deepStrictEqual(treeOf(app.workspace), before);
  });
}

test('the engine route\u2019s bases upgrade the folder, say so once, and refuse a busy folder the same way', lane, async () => {
  const { makeBuildBases } = require('../host/build-root-bases.js');
  const write = process.stderr.write;
  const said = [];
  process.stderr.write = (text) => { said.push(String(text)); return true; };
  try {
    const app = await formatOneFolder();
    const input = { env: app.origin, spec: kitchenSinkSpec(), workspaceDir: app.workspace, persistent: true };
    (await makeBuildBases(input, inertClient())).release();
    assert.strictEqual(said.filter((t) => NOTICE.test(t)).length, 1);
    assert.strictEqual(manifestOf(app).baselineMigration, 'complete');

    const busyApp = await formatOneFolder();
    busy['another app\u2019s build lock'](busyApp.workspace);
    const before = treeOf(busyApp.workspace);
    await assert.rejects(makeBuildBases({ ...input, workspaceDir: busyApp.workspace }, inertClient()), { code: 'WORKSPACE_UPGRADE_BLOCKED' });
    assert.deepStrictEqual(treeOf(busyApp.workspace), before);
  } finally {
    process.stderr.write = write;
  }
});

// --- the read-only store ------------------------------------------------------------------------------

const refuseLikeTheProbe = (calls) => (member, key) => { calls.push(`${member} ${[].concat(key).join('/')}`); return Promise.reject(Object.assign(new Error('read only'), { code: WORKSPACE_PROBE_READ_ONLY })); };

test('a read-only store keeps the SDK\u2019s upgrade in memory: the folder reads as upgraded, the disk is unchanged', lane, async () => {
  const app = await formatOneFolder();
  const before = treeOf(app.workspace);
  const make = (store) => trial().createMakerSdk({ workspaceStorage: store, instanceUrl: app.origin, httpClient: inertClient() });
  const raw = () => trial().node.createNodeWorkspaceStorage(app.workspace);
  const refusing = make(readOnlyWorkspaceStorage(raw()));
  await assert.rejects(refusing.listArtifacts(), { code: WORKSPACE_PROBE_READ_ONLY }, 'without the overlay a read-only command cannot read a format-1 folder');
  const calls = [];
  const sdk = make(overlayStorage(raw(), { refuse: refuseLikeTheProbe(calls) }));
  const listed = await sdk.listArtifacts();
  assert.ok(listed.length > 10);
  assert.deepStrictEqual(calls, []);
  assert.deepStrictEqual(treeOf(app.workspace), before);
});

test('a read-only store over a folder it would not upgrade refuses as the caller\u2019s store did, and changes nothing', async () => {
  const empty = makeTempDir('ws-overlay-empty-');
  const calls = [];
  const sdk = require('../lib/maker-sdk.js').createMakerSdk({ workspaceStorage: overlayStorage(require('../lib/maker-sdk.js').createNodeWorkspaceStorage(empty), { refuse: refuseLikeTheProbe(calls) }), instanceUrl: 'https://contoso.crm.dynamics.com', httpClient: inertClient() });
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

  await overlay.writeTextAtomic(['manifest.json'], '{"schemaVersion":2,"baselineMigration":"pending"}');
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
  assert.strictEqual(calls.length, 3, 'nothing more was refused');
  assert.strictEqual(disk.get('manifest.json'), '{"schemaVersion":1}');
});

test('the read-only store finishes an upgrade the disk holds as begun, in memory', async () => {
  const store = {
    readText: async (key) => (key.join('/') === 'manifest.json' ? '{"schemaVersion":2,"baselineMigration":"pending"}' : null),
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

test('in the lane the fixture really is older than the loaded bundle', lane, async () => {
  assert.ok(inLane);
  const app = await formatOneFolder();
  const sdk = trial().createMakerSdk({ workspaceStorage: overlayStorage(trial().node.createNodeWorkspaceStorage(app.workspace), { refuse: refuseLikeTheProbe([]) }), instanceUrl: app.origin, httpClient: inertClient() });
  const manifest = await sdk.getManifest();
  assert.strictEqual(manifest.schemaVersion, 2);
  assert.strictEqual(manifestOf(app).schemaVersion, 1);
});
