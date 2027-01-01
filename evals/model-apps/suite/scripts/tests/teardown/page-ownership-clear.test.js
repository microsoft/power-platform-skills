'use strict'; // @test area=teardown layer=unit kind=behaviour
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { withPreflightAnswers } = require('../helpers/teardown-preflight-answers.js');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ownership = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');
const snapshots = require('../../../../../../plugins/model-apps/scripts/host/apply-snapshot-store.js');
const { loadCli } = require('../helpers/cli-harness.js');
const { fakeGenpage } = require('../helpers/fake-genpage.js');
const { withPageType } = require('../helpers/page-component-type.js');
const { isFormScan, noFormRows } = require('../helpers/form-scan.js');
const { withAppBuildLease, buildLockName } = require('../../../../../../plugins/model-apps/scripts/host/app-operation-lease.js');
const { appUniqueName } = require('../../../../../../plugins/model-apps/engine/contract/app-unique-name.js');

const ENV = 'https://contoso.crm.dynamics.com';
const OTHER_ENV = 'https://fabrikam.crm.dynamics.com';
const APP = 'contoso_pages';
// The app these cases tear down: the smallest spec the real contract accepts (an app with no tables names one navigation entry),
// as the apply route validates it — at the command line and again in the operation — before any step runs. Its remote steps are a
// stand-in that completes, so the clear after a completed teardown is what each case measures.
const SPEC = Object.freeze({
  app: { name: 'Contoso Pages', uniqueName: APP },
  solution: { uniqueName: 'ContosoPages', publisherPrefix: 'contoso' },
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'Help', subAreas: [{ url: 'https://contoso.example/help', title: 'Help' }] }] }] },
});
const ID = '11111111-1111-4111-8111-111111111111';
// A record of a view create as host/ordinary-view-continuation.js writes one, at the path its scope hashes to.
const VIEW_ID = '22222222-2222-4222-8222-222222222222';
function viewRecord({ phase = 'sent', app = APP, env = ENV, name = 'Open Projects', ...over } = {}) {
  const { sha256 } = require('../../../../../../plugins/model-apps/engine/support/hash.js');
  const scope = { environmentFingerprint: ownership.environmentFingerprint(env), appUniqueName: app, solutionUniqueName: 'contosopages', table: 'contoso_project', queryType: 0, nameKey: name.toLowerCase() };
  const record = { schemaVersion: 1, ...scope, viewId: VIEW_ID, definitionSha256: 'a'.repeat(64), draftSha256: 'b'.repeat(64), phase, revision: 'r1', ...over };
  return { file: `ordinary-view-create.${sha256(JSON.stringify(Object.values(scope)))}.json`, text: JSON.stringify(record) };
}
function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'contoso-receipt-clear-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, '.maker-workspace');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ instanceUrl: ENV, artifacts: [] }));
  return dir;
}

// The teardown root's owner (engine/gates/teardown-root.js own), as it answers a run whose end is clean: the work's value, or what
// it threw, with an outcome of no failed clean-up.
async function settledOwner(work) {
  const outcome = { status: 'ok', cleanup: [] };
  const settle = async () => outcome;
  try {
    return { failed: false, value: await work({ client: {}, settle }), outcome };
  } catch (error) {
    return { failed: true, error, outcome };
  }
}

async function runClear(dir, { sdk, spec = SPEC, realEngine = false, store } = {}) {
  const emissions = [];
  const cli = loadCli(path.resolve(PLUGIN_ROOT, 'scripts', 'teardown-model-app.js'), {
    argv: ['--env', ENV, '--spec', '@contoso-app-spec.json', '--workspace', dir, '--apply', '--allow-destructive', '--clear-workspace'],
    env: { POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
    requires: {
      ...(!realEngine ? {
        './host/sdk-teardown.js': { runTeardown: async () => ({ ok: true, dryRun: false, deleted: {} }) },
      } : {}),
      ...(store ? { './host/apply-snapshot-store.js': store } : {}),
      './host/dataverse-auth.js': {
        ...require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js'),
        readJsonArg: () => spec,
        emitResult: (ok, result) => { emissions.push({ ok, result }); },
      },
      // The teardown root (host/teardown-apply.js) with no Dataverse role behind it: the owner is run as the root runs it, and its end
      // is clean. The SDK below is the run's whole service, so the clear step is what these cases measure.
      './host/teardown-apply.js': { openTeardownApply: () => ({ own: settledOwner }) },
      './host/maker-sdk.js': {
        createNodeWorkspaceStorage: () => ({}),
        createMakerSdk: () => sdk || ({ initWorkspace: async () => {} }),
      },
    },
  });
  await cli.exports.main();
  assert.equal(emissions.length, 1);
  assert.equal(emissions[0].ok, true, `refusing cache cleanup does not rerun or fail a completed remote teardown: ${JSON.stringify(emissions[0].result)}\n${cli.stderrText()}`);
  return cli.stderrText();
}

for (const [name, app, env] of [
  ['another app', 'contoso_other', ENV],
  ['another environment', APP, OTHER_ENV],
]) {
  test(`clear-workspace keeps an unconsumed receipt for ${name}`, async (t) => {
    const dir = workspace(t);
    ownership.recordPageCreation(dir, app, 'overview', ID, 'Overview', env);
    const file = fs.readdirSync(dir).find((f) => f.startsWith('page-ownership.'));
    const bytes = fs.readFileSync(path.join(dir, file));
    const log = await runClear(dir);
    assert.ok(fs.existsSync(dir));
    assert.deepEqual(fs.readFileSync(path.join(dir, file)), bytes);
    assert.match(log, /skipped --clear-workspace/);
    assert.match(log, new RegExp(app));
    assert.match(log, new RegExp(ID));
    assert.match(log, /original.*environment|resume|reconcile/i);
    // The CLI names the record by its canonical path; a temp folder reached through an alias (macOS
    // /var -> /private/var, a Windows 8.3 name or junction) spells the same file differently.
    assert.ok(log.includes(path.join(dir, file)) || log.includes(path.join(fs.realpathSync.native(dir), file)), 'each remaining record file must be named');
    assert.match(log, /teardown consumes.*deletes.*confirms.*absence/i);
    assert.match(log, /confirmed.*gone.*deleted by hand/i);
  });
}

test('clear-workspace still clears a genuine disposable workspace without ownership records', async (t) => {
  const dir = workspace(t);
  const log = await runClear(dir);
  assert.equal(fs.existsSync(dir), false);
  assert.match(log, /cleared workspace/);
});

// A dashboard record of any app (a create that may still take effect, a kept or given-up id), or another app's build lock (that build may be
// writing one now), keeps the workspace whole (host/dashboard-create-journal.js assertDashboardRecordsClear).
for (const [name, plant, said] of [
  ['a dashboard record of another app', (dir) => fs.writeFileSync(path.join(dir, `dashboard-publication.${'b'.repeat(64)}.json`), '{}'), /dashboard records \(dashboard-publication\.b+\.json\).*may still take effect/],
  ["another app's build lock", (dir) => fs.writeFileSync(path.join(dir, buildLockName('contoso_other')), '{}'), /a build of another app holds its lock in the workspace/],
  // A view create stopped with its outcome unknown (host/ordinary-view-continuation.js): removing its record makes the next build create a second
  // view. A file of that name the build cannot read is kept on its own account, never cleared as if it were a finished record.
  ['an unreadable view create record', (dir) => fs.writeFileSync(path.join(dir, `ordinary-view-create.${'c'.repeat(64)}.json`), '{}'), /view create record this build cannot read \(ordinary-view-create\.c+\.json/],
  ['a view create record held at its name by a link', (dir) => { const real = path.join(dir, '..', 'elsewhere.json'); fs.writeFileSync(real, viewRecord({ phase: 'proved' }).text); fs.linkSync(real, path.join(dir, viewRecord().file)); }, /view create record this build cannot read/],
  ['a view create record under another scope\'s name', (dir) => fs.writeFileSync(path.join(dir, `ordinary-view-create.${'e'.repeat(64)}.json`), viewRecord({ phase: 'proved' }).text), /view create record this build cannot read/],
  ['a view create record of an unknown version', (dir) => { const r = viewRecord({ phase: 'proved', schemaVersion: 2 }); fs.writeFileSync(path.join(dir, r.file), r.text); }, /view create record this build cannot read/],
  ['the lock of a view create record', (dir) => fs.writeFileSync(path.join(dir, `${viewRecord().file}.lock`), '{}'), /a build may be writing a view create record \(ordinary-view-create\.[0-9a-f]+\.json\.lock\)/],
  ['a view create still owed', (dir) => { const r = viewRecord({ phase: 'sent' }); fs.writeFileSync(path.join(dir, r.file), r.text); }, new RegExp(`view create still owed at ${VIEW_ID}.*run the build again to finish that view at that ID, then clear`)],
  ['a view create still owed beside a proved one', (dir) => { for (const r of [viewRecord({ phase: 'proved' }), viewRecord({ phase: 'sent', name: 'Closed Projects' })]) fs.writeFileSync(path.join(dir, r.file), r.text); }, new RegExp(`view create still owed at ${VIEW_ID}`)],
]) {
  test(`clear-workspace keeps the workspace that holds ${name}`, async (t) => {
    const dir = workspace(t);
    plant(dir);
    const log = await runClear(dir);
    assert.ok(fs.existsSync(dir));
    assert.match(log, /skipped --clear-workspace/);
    assert.match(log, said);
  });
}

// The record of a stopped view create written while the clear runs — after its first check, before the folder is moved aside — is found by the
// check of the moved folder, which is kept rather than deleted.
test('clear-workspace keeps a workspace that a stopped view create recorded itself in while it was being cleared', async (t) => {
  const dir = workspace(t);
  const record = viewRecord({ phase: 'sent' });
  let aside = null;
  const store = {
    ...snapshots,
    clearWorkspace: (target, deps) => snapshots.clearWorkspace(target, {
      ...deps,
      beforeRename: () => { deps.beforeRename(); fs.writeFileSync(path.join(target, record.file), record.text); },
      beforeRemove: (moved) => { aside = moved; deps.beforeRemove(moved); },
    }),
  };
  const log = await runClear(dir, { store });
  assert.ok(aside, 'the folder was moved aside and checked again');
  assert.ok([dir, aside].some((d) => fs.existsSync(path.join(d, record.file))), `the record is kept: ${log}`);
  assert.match(log, new RegExp(`view create still owed at ${VIEW_ID}`));
  assert.doesNotMatch(log, /cleared workspace/);
});

// A proved view create — of this app or another, in this environment or another — needs nothing more from the workspace: a later build
// that misses its name reads the id itself. So it is cleared with the rest, saying nothing of it.
test('clear-workspace clears a workspace whose view create records are all proved, saying nothing of them', async (t) => {
  const dir = workspace(t);
  for (const r of [viewRecord({ phase: 'proved' }), viewRecord({ phase: 'proved', app: 'contoso_other', env: OTHER_ENV })]) fs.writeFileSync(path.join(dir, r.file), r.text);
  const log = await runClear(dir);
  assert.equal(fs.existsSync(dir), false, log);
  assert.match(log, /cleared workspace/);
  assert.doesNotMatch(log, /view create|ordinary-view/);
});

// #807: the clear runs while the teardown still holds the app's build lease (the real lease and the real store here), so a build of the app
// that starts between the deletes and the clear is refused instead of having its workspace, lock and all, moved and deleted under it.
test('clear-workspace runs under the app build lease: a build of the app started at the clear is refused', async (t) => {
  const dir = workspace(t);
  const spec = SPEC;
  const lockPath = path.join(dir, buildLockName(appUniqueName(spec)));
  let atClear = null;
  const store = {
    ...snapshots,
    clearWorkspace: (target, deps) => {
      // The lock is looked for first: the concurrent build's lease, tried synchronously next, would make one of its own if it were free.
      const lockHeld = fs.existsSync(lockPath);
      const build = withAppBuildLease({ workspaceDir: dir, appUniqueName: appUniqueName(spec), warn: () => {} }, async () => 'a build ran');
      build.catch(() => {});
      atClear = { lockHeld, build };
      return snapshots.clearWorkspace(target, deps);
    },
  };
  const log = await runClear(dir, { spec, store });
  assert.match(log, /cleared workspace/);
  assert.equal(fs.existsSync(dir), false);
  assert.ok(atClear, 'the clear ran');
  assert.equal(atClear.lockHeld, true, 'the teardown still holds the build lock when the clear starts');
  await assert.rejects(atClear.build, (e) => e.code === 'build-locked');
});

// A build of ANOTHER app holds no lock the teardown holds. It takes the workspace's lease before its own lock (host/app-operation-lease.js), and the
// clear holds that lease from its checks through the move of the folder, so a build of another app cannot start in a folder about to move — and one
// already running is seen by the clear's look at the build locks, made under that lease, before anything moves. Each point of the clear is reached
// through its own hooks (`beforeRename`, `beforeRemove`), never by timing; the build's wait between two tries is counted, and nothing waits for real.
const OTHER = 'contoso_other';
function otherBuild(dir) {
  const ran = [];
  const waits = [];
  const build = withAppBuildLease({ workspaceDir: dir, appUniqueName: OTHER, warn: () => {}, sleep: async () => { waits.push(1); } }, async () => {
    ran.push(fs.existsSync(dir));
    fs.writeFileSync(path.join(dir, 'other-build.txt'), 'written by the build');
    return 'ran';
  });
  build.catch(() => {});
  return { build, ran, waits, lockThere: () => fs.existsSync(path.join(dir, buildLockName(OTHER))) };
}
const atPoints = ({ beforeRename = (check) => check(), beforeRemove = (aside, check) => check(aside) }) => ({
  ...snapshots,
  clearWorkspace: (target, deps) => snapshots.clearWorkspace(target, {
    ...deps,
    beforeRename: () => beforeRename(deps.beforeRename),
    beforeRemove: (aside) => beforeRemove(aside, deps.beforeRemove),
  }),
});
const clearingRefusal = (dir) => {
  const lease = path.join(dir, snapshots.LEASE_FILE);
  return `a --clear-workspace of this workspace is in progress — refusing to start an apply of '${OTHER}' in a folder that is being removed. Re-run the same command once that teardown has finished; if no teardown of this workspace is running, inspect ${lease} and ${lease}.reclaim and remove them only if they are abandoned.`;
};
const sideFolders = (dir) => fs.readdirSync(path.dirname(dir)).filter((n) => n.includes('.cleared-'));

for (const [point, order] of [['before its checks', 'build-first'], ['after its checks', 'checks-first']]) {
  test(`a build of another app started while the clear holds the workspace (${point}, before the move) is refused, writes nothing, and the clear completes`, async (t) => {
    const dir = workspace(t);
    let other = null;
    let lockAtStart = null;
    const start = () => { other = otherBuild(dir); lockAtStart = other.lockThere(); };
    const store = atPoints({ beforeRename: (check) => { if (order === 'build-first') start(); check(); if (order === 'checks-first') start(); } });
    const log = await runClear(dir, { store });
    assert.match(log, /cleared workspace/);
    assert.equal(fs.existsSync(dir), false);
    assert.deepEqual(sideFolders(dir), []);
    await assert.rejects(other.build, (e) => e.code === 'workspace-busy' && e.message === clearingRefusal(dir));
    assert.deepEqual(other.ran, [], 'the refused build ran nothing');
    assert.equal(lockAtStart, false, 'the refused build took no lock');
    assert.deepEqual(other.waits, [], 'refused at once, without waiting');
  });
}

test('a build of another app started once the clear has moved the folder runs in a fresh one, and the clear removes only what it moved', async (t) => {
  const dir = workspace(t);
  let other = null;
  let moved = null;
  const store = atPoints({ beforeRemove: (aside, check) => { moved = aside; other = otherBuild(dir); check(aside); } });
  const log = await runClear(dir, { store });
  assert.match(log, /cleared workspace/);
  assert.equal(await other.build, 'ran');
  assert.deepEqual(other.ran, [true]);
  assert.equal(fs.existsSync(moved), false, 'the folder the clear moved is removed');
  assert.deepEqual(fs.readdirSync(dir), ['other-build.txt'], 'the build\'s fresh folder holds only what it wrote');
  assert.deepEqual(other.waits, []);
});

test('a build of another app already running when the clear starts keeps the workspace: the clear refuses before it moves anything', async (t) => {
  const dir = workspace(t);
  let release;
  const holding = new Promise((resolve) => { release = resolve; });
  let inside;
  const started = new Promise((resolve) => { inside = resolve; });
  const running = withAppBuildLease({ workspaceDir: dir, appUniqueName: OTHER, warn: () => {} }, async () => { inside(); await holding; return 'ran'; });
  await started;
  let renameReached = false;
  const store = atPoints({ beforeRename: (check) => { check(); renameReached = true; } });
  const log = await runClear(dir, { store });
  assert.match(log, /skipped --clear-workspace/);
  assert.match(log, /a build of another app holds its lock in the workspace/);
  assert.equal(renameReached, false, 'refused by its checks, before the move');
  assert.ok(fs.existsSync(path.join(dir, buildLockName(OTHER))), 'the running build\'s lock is where it was');
  assert.deepEqual(sideFolders(dir), []);
  release();
  assert.equal(await running, 'ran');
});

// A teardown from a folder that never had a workspace makes one for its lease and removes it again once the lease is let go; the clear
// then finds nothing to clear, as before the clear moved under the lease.
test('clear-workspace from a folder that never had a workspace leaves none behind', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'contoso-receipt-clear-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'app', '.maker-workspace');
  const log = await runClear(dir);
  assert.deepEqual(fs.readdirSync(root), [], 'the folders the teardown made are gone');
  assert.match(log, /skipped --clear-workspace: nothing to clear/);
});

for (const outcome of ['deleted', 'confirmed absent']) {
  test(`build creates, teardown retires ${outcome} page records, and clear-workspace succeeds`, async (t) => {
    const dir = workspace(t);
    const appDir = path.dirname(dir);
    fs.writeFileSync(path.join(appDir, 'overview.tsx'), 'export default () => null;');
    const spec = {
      schemaVersion: 2,
      solution: { uniqueName: 'ContosoPages', publisherPrefix: 'contoso' },
      app: { name: 'Contoso Pages', uniqueName: APP },
      entities: [{ schemaName: 'contoso_item', displayName: 'Item', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' } }],
      pages: [{ key: 'overview', name: 'Overview', source: { kind: 'tsx', codeFile: 'overview.tsx' } }],
      appShell: { areas: [{ label: 'Main', groups: [{ label: 'Pages', subAreas: [{ page: 'overview' }] }] }] },
    };
    const appId = '22222222-2222-4222-8222-222222222222';
    const layerId = '33333333-3333-4333-8333-333333333333';
    const sitemapId = '44444444-4444-4444-8444-444444444444';
    const state = { app: true, page: false, manifest: null, solution: true, creates: 0, deletes: 0 };
    const sdk = {
      initWorkspace: async () => {},
      queryRecords: async (entity) => {
        if (entity === 'appmodule') return state.app ? [{ appmoduleid: appId, appmoduleidunique: layerId, uniquename: APP }] : [];
        if (entity === 'appmodulecomponent') return [{ objectid: sitemapId, componenttype: 62 }];
        if (entity === 'sitemap') return state.app ? [{ sitemapxml: '<SiteMap />' }] : [];
        if (entity === 'webresource') return state.manifest ? [{ webresourceid: 'manifest-id', content: state.manifest }] : [];
        return [];
      },
      // The pages in their saved layer, which is where teardown looks for them; the navigation's saved layer is not modelled here, so reading it fails as it does without a client.
      // The page table's component type is answered in front: the build's pages join the spec's solution (engine/features/pages/solution.js).
      dataverse: {
        get: withPageType(async (url) => {
          if (isFormScan(url)) return noFormRows();
          if (!url.startsWith('/uxagentprojects/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()')) throw new Error(`not modelled: ${url}`);
          return { status: 200, body: { value: state.page ? [{ uxagentprojectid: ID, name: 'Overview', componentstate: 0 }] : [] } };
        }),
      },
      createWebResource: async (o) => { state.manifest = Buffer.from(o.content, 'utf8').toString('base64'); return { id: 'manifest-id' }; },
      updateWebResource: async (id, o) => { state.manifest = Buffer.from(o.content, 'utf8').toString('base64'); },
      addSolutionComponent: async () => {},
      resolveArtifact: async (kind, identity) => {
        if (kind === 'app') return state.app ? [{ id: appId, name: spec.app.name, appModuleIdUnique: layerId }] : [];
        if (kind === 'webResource') return state.manifest && identity.name === `${APP}_pagemanifest` ? [{ id: 'manifest-id', name: identity.name }] : [];
        if (kind === 'solution') return state.solution ? [{ id: 'solution-id', name: spec.solution.uniqueName }] : [];
        return [];
      },
      deleteAppCascade: async () => { state.app = false; return { success: true, deleted: [], failures: [] }; },
      deleteRemoteArtifact: async (kind, id) => {
        assert.equal(kind, 'genPage');
        assert.equal(id, ID);
        state.page = false;
        state.deletes++;
      },
      deleteWebResource: async () => { state.manifest = null; },
      deleteSolution: async () => { state.solution = false; },
      deleteTable: async (logical) => { assert.equal(logical, 'contoso_item'); },
    };
    const genpage = fakeGenpage({
      newId: () => ID,
      onCreate: () => {
        state.page = true;
        state.creates++;
      },
    });
    await require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js').runSdkBuild(spec, {
      sdk, apply: true, env: ENV, appDir, workspaceDir: dir, phases: ['pages'],
      changedOnly: { resolvedAppId: appId, skipSitemapFinalize: true },
      genpage,
    });
    assert.equal(state.creates, 1);
    assert.equal(genpage.of('update').length, 0, 'this is an acknowledged CREATE, not a reused id');
    assert.equal(ownership.readPageOwnership(dir, APP, ENV).created.length, 1);
    assert.equal(ownership.checkPageOwnershipClearable(dir).ok, false);
    if (outcome === 'confirmed absent') state.page = false;
    const log = await runClear(dir, { sdk: withPreflightAnswers(sdk), spec, realEngine: true });
    assert.equal(state.deletes, outcome === 'deleted' ? 1 : 0);
    assert.equal(state.page, false);
    assert.equal(state.manifest, null);
    assert.equal(state.solution, false);
    assert.equal(fs.existsSync(dir), false, 'all page records were retired before the cache was cleared');
    assert.match(log, /cleared workspace/);
    assert.doesNotMatch(log, /skipped --clear-workspace/);
  });
}

test('a receipt arriving during atomic workspace isolation is retained before recursive deletion', (t) => {
  const dir = workspace(t);
  let isolated;
  const result = snapshots.clearWorkspace(dir, {
    beforeRename: () => ownership.recordPageCreation(dir, 'contoso_other', 'overview', ID, 'Overview', ENV),
    beforeRemove: (aside) => {
      isolated = aside;
      if (fs.readdirSync(aside).some((f) => f.startsWith('page-ownership.'))) throw new Error('unconsumed ownership record arrived during clear');
    },
  });
  assert.equal(result.ok, false);
  assert.ok(isolated && fs.existsSync(isolated));
  assert.equal(ownership.readPageOwnership(isolated, 'contoso_other', ENV).created.length, 1);
  assert.match(result.reason, /kept|retained/);
  const lease = snapshots.acquireLease(isolated);
  assert.equal(lease.ok, true, 'a retained workspace must be resumable in the same process');
  snapshots.releaseLease(lease);
});
