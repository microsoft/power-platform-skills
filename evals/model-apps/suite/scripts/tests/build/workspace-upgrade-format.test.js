'use strict'; // @test area=build layer=root kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The app folder's workspace in the format an earlier version of the plugin wrote (format 1), met by this version
// (host/node/workspace-upgrade.js). The folder is one an earlier release really wrote: the kitchen-sink app as plugin 2.28.0 built it
// on the SDK bundle that wrote format 1, kept byte for byte in fixtures/ws1 (its provenance.json says how it was made),
// with every write that build sent, replayed here into a fresh organisation so the commands that read the environment meet the app the
// folder describes. A copy is made for each test. What is pinned:
//   - the commands that only read the folder leave it byte for byte as it was: a dry run and --preview-push (the plan host),
//     verify-model-app.js, a teardown preview and a download into the app folder;
//   - a build with --apply (the engine host, host/build-root-bases.js) upgrades it once, says so once, and is otherwise the build it was;
//   - with the environment answering, that build and the one after it update the app in place and create nothing;
//   - the baseline 2.30.0 wrote still keeps a maker's designer change to the navigation;
//   - an upgrade stopped part way is finished by the next build, which says nothing more;
//   - the build refuses to upgrade a folder that holds anything it cannot show to be this app's, and changes nothing;
//   - a record the SDK will not upgrade, and a folder in a newer format, are halts that say so and change nothing;
//   - a read-only command's store keeps the SDK's upgrade in memory.
// What 2.28.0 does with the upgraded folder is that release's own; this version's halt for a folder newer than it reads is pinned below,
// with format 99.
// First, before a module can take the real timers: the build's retries of a read the environment answers 503 are skipped, not waited out (helpers/virtual-clock.js).
require('../helpers/virtual-clock.js').installVirtualClock({ maxSkippedMs: 150000 }); // the file waits 101 s in all
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
// Loaded first: the engine route's organisation (helpers/route-oracle-org.js) refuses its module if another file loaded it before.
const { makeOrg, ENVIRONMENT } = require('../helpers/route-oracle-org.js');
const { engineEntryOver } = require('../helpers/engine-entry-route.js');
const capture = require('../helpers/build-command-capture.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { storedName, copyFixture } = require('../helpers/digest-fixture-names.js');
const { pastTransientRefusal } = require('../helpers/transient-fs.js');
const { kitchenSinkSpec, KITCHEN_SINK_GRANT_KEYS, createLifecycleHarness, seedForeignWork, appUniqueName } = require('../helpers/lifecycle-harness.js');
const { setRoleAccess } = require('../helpers/role-access.js');
const { RELEASES, requireRelease, skipWithoutRelease } = require('../helpers/downgrade-release.js');
const loadedSdk = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { buildLockName } = require('../../../../../../plugins/model-apps/scripts/host/app-operation-lease.js');
const { pluginVersion } = require('../../../../../../plugins/model-apps/scripts/host/app-spec.js');
const { readOnlyWorkspaceStorage, WORKSPACE_PROBE_READ_ONLY } = require('../../../../../../plugins/model-apps/scripts/host/workspace-binding.js');
const { overlayStorage, announcingStorage, FIRST_FORMAT_2_PLUGIN_VERSION } = require('../../../../../../plugins/model-apps/scripts/host/node/workspace-upgrade.js');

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

// Which format the loaded bundle writes: the manifest it makes for a folder that holds no workspace yet. The SDK says so no other way.
let formatLoaded;
function formatWritten() {
  formatLoaded ??= (async () => {
    const dir = makeTempDir('ws-format-');
    const sdk = loadedSdk.createMakerSdk({ workspaceStorage: loadedSdk.createNodeWorkspaceStorage(dir), instanceUrl: ENVIRONMENT, httpClient: inertClient() });
    try {
      await sdk.initWorkspace();
    } finally {
      if (typeof sdk.dispose === 'function') sdk.dispose();
    }
    return JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')).schemaVersion;
  })();
  return formatLoaded;
}

// The committed folder an earlier release wrote, its bytes checked against its provenance before anything reads it: a fixture
// edited by hand, or rewritten by a checkout's line endings, would no longer be what that release wrote. Two of its files are kept
// under shorter names than the release gave them, and every copy gives them back the names the provenance lists
// (helpers/digest-fixture-names.js says why).
const FIXTURE = path.join(SORTED_TESTS_DIR, 'fixtures', 'ws1');
const PROVENANCE = JSON.parse(fs.readFileSync(path.join(FIXTURE, 'provenance.json'), 'utf8'));
const APP_FILES = Object.keys(PROVENANCE.files).filter((name) => name.startsWith('app/')).map((name) => name.slice('app/'.length));
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

// The organisation the folder describes: the earlier build's writes, replayed in order, each answered as it was then. The ids an
// organisation mints are numbered per load of its modules (helpers/route-oracle-org.js), so the replay needs one from modules nothing has
// made an organisation of yet, and a write answered otherwise than it was is a replay that went astray.
async function organisationOf(make) {
  const org = make();
  await seedForeignWork(org);
  const writes = JSON.parse(fs.readFileSync(path.join(FIXTURE, 'org-writes.json'), 'utf8'));
  for (const [i, w] of writes.entries()) {
    const body = w.body && typeof w.body === 'object' ? Buffer.from(w.body.base64, 'base64') : w.body;
    const answer = await org.request({ method: w.method, url: w.url, headers: w.headers, body });
    assert.strictEqual(answer && answer.statusCode, w.got, `write ${i} (${w.method} ${w.url}) was answered ${answer && answer.statusCode}, not ${w.got}: ${answer && answer.body}`);
  }
  assert.deepStrictEqual(org.unexpected, [], 'the organisation models every write the earlier build sent');
  // The teardown preview and the download run on this plugin's own SDK, over the organisation the replay made.
  return { org, harness: createLifecycleHarness(org, makeTempDir('ws-format1-')) };
}
// An organisation from modules loaded for it alone: its ids start where the shared one's did, and nothing a test writes to it is seen
// by another. The modules loaded before are put back.
const ORG_MODULES = ['route-oracle-org.js', 'fake-lifecycle-org.js', 'fake-lifecycle-metadata.js'].map((name) => require.resolve(`../helpers/${name}`));
function makeOwnOrg() {
  const held = ORG_MODULES.map((id) => [id, require.cache[id]]);
  for (const id of ORG_MODULES) delete require.cache[id];
  try {
    return require('../helpers/route-oracle-org.js').makeOrg();
  } finally {
    for (const [id, module] of held) if (module) require.cache[id] = module; else delete require.cache[id];
  }
}
// The tests that only read the organisation share one; a test whose build writes to it takes its own (`own`).
let shared;
async function formatOneFolder({ own = false } = {}) {
  const { org, harness } = await (own ? organisationOf(makeOwnOrg) : (shared ??= organisationOf(makeOrg)));
  const appDir = path.join(FIXTURE, 'app');
  const dir = makeTempDir('ws-upgrade-');
  copyFixture(appDir, dir, APP_FILES);
  const app = { dir, org, harness, origin: org.origin, spec: path.join(dir, 'app-spec.json'), workspace: path.join(dir, '.maker-workspace') };
  assert.strictEqual(manifestOf(app).schemaVersion, 1, 'the fixture is a format-1 folder');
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

// build-model-app.js from its real entry, main(), on the route the product selects for the invocation (engine/build/host-select.js): an
// --apply on the engine host, which opens the app folder's workspace through host/build-root-bases.js; a dry run or --preview-push on
// the plan host. The environment answers every request 503, so a build the folder lets through stops at its first read of it — but for
// the read-only grant admission's reads, which an apply whose spec grants makes before it opens the workspace
// (engine/build/grant-admission.js): the organisation the folder describes answers those, and the kitchen-sink spec's approval keys are
// passed, so the admission lets the build through to the folder as the earlier release's build was let through.
// `keys: false` passes none, as a maker who has not approved the grants yet runs it. With `answers: true` the organisation answers
// everything, so the build runs to its end.
// Resolves with what the run ended with (`error`: the halt it threw, or { exitCode }), every line it wrote to stderr, and every request
// the root's socket was handed (`wire`).
const REFUSED = Object.freeze({ statusCode: 503, headers: {}, body: 'the environment does not answer in this test' });
const ADMISSION_READ = /\/api\/data\/v[\d.]+\/(?:WhoAmI$|businessunits\?|roles[?(]|roleprivilegescollection\?|EntityDefinitions\?(?:%24|\$)select=LogicalName%2CPrivileges$|EntityDefinitions\?\$select=LogicalName%2CMetadataId%2CPrivileges&\$filter=LogicalName%20eq%20|EntityDefinitions\(LogicalName='[^']+'\)\?(?:%24|\$)select=LogicalName%2CMetadataId%2CPrivileges$|EntityDefinitions\(LogicalName='[^']+'\)\?\$select=LogicalName,MetadataId,Privileges$)/;
async function runBuild(t, app, argv, { keys = true, answers = false } = {}) {
  const apply = argv.includes('--apply');
  const route = engineEntryOver(t, { org: app.org, answer: async (req) => (answers || (req.method === 'GET' && ADMISSION_READ.test(req.url)) ? null : REFUSED) });
  if (apply && keys) argv = [...argv, ...KITCHEN_SINK_GRANT_KEYS.flatMap((key) => ['--authorize', key])];
  const folder = { appDir: app.dir, specPath: app.spec, workspaceDir: app.workspace, lock: path.join(app.workspace, buildLockName(OWN)) };
  const heard = await hearing(async () => {
    const started = route.main(kitchenSinkSpec(), { apply, argv: [...argv.filter((a) => a !== '--apply'), ...(apply ? ['--non-interactive'] : [])], folder });
    return { settled: await started.result, cli: started.run.cli.stderr.join(''), printed: started.run.printed };
  });
  if (heard.error) throw heard.error;
  const { settled, cli, printed } = heard.value;
  const error = settled.thrown || (settled.exitCode === undefined ? undefined : { exitCode: settled.exitCode });
  return { error, output: `${heard.said}${cli}`, printed, wire: route.wire };
}
const NOTICE = /workspace is in an older format, and this build is upgrading it/;
// A build the folder let through: it stopped at the safety check's read of the environment, which does not answer.
function openedTheFolder(run) {
  assert.ok(run.error && run.error.exitCode === 1, `${run.error && run.error.stack}\n${run.output}`);
  assert.match(run.output, /preflight safety check could not run/);
}

// host/build-root-bases.js makeBuildBases — the engine host's writer of the app folder — opening `app`'s folder for `spec`.
async function openWith(app, { spec = kitchenSinkSpec() } = {}) {
  const { makeBuildBases } = require('../../../../../../plugins/model-apps/scripts/host/build-root-bases.js');
  return hearing(async () => {
    (await makeBuildBases({ env: app.origin, spec, workspaceDir: app.workspace, persistent: true }, inertClient())).release();
  });
}

test('the fixture is the format-1 folder its provenance names, byte for byte, and the loaded bundle writes format 2', async () => {
  const realOf = new Map(Object.keys(PROVENANCE.files).map((name) => [storedName(name), name]));
  const listed = {};
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else {
        const stored = path.relative(FIXTURE, full).split(path.sep).join('/');
        listed[realOf.get(stored) ?? stored] = sha256(full);
      }
    }
  };
  walk(path.join(FIXTURE, 'app'));
  listed['org-writes.json'] = sha256(path.join(FIXTURE, 'org-writes.json'));
  assert.deepStrictEqual(listed, PROVENANCE.files);
  assert.strictEqual(PROVENANCE.writer.workspaceFormat, 1);
  assert.strictEqual(await formatWritten(), 2, 'the vendored bundle writes format 2, so a format-1 folder is one only an earlier release wrote');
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

test('a build with --apply upgrades a format-1 folder once and says so once', async (t) => {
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
});

// --- a rebuild that runs to its end ------------------------------------------------------------------------
// Each over an organisation of its own: these builds write to it.

const REBUILD = ['--apply', '--allow-destructive', '--publish', '--sample-data', '--verify'];
const writesOf = (run) => run.wire.filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.url.replace(/^.*\/v[\d.]+/, '')}`);
// What the kitchen sink's artifacts are rows of, and each set's id column.
const ARTIFACT_IDS = { appmodules: 'appmoduleid', appactions: 'appactionid', roles: 'roleid', savedqueries: 'savedqueryid', savedqueryvisualizations: 'savedqueryvisualizationid', sitemaps: 'sitemapid', systemforms: 'formid', webresourceset: 'webresourceid' };
const ARTIFACT_SETS = Object.keys(ARTIFACT_IDS);
const idsOf = (org) => Object.fromEntries(ARTIFACT_SETS.map((set) => [set, org.find(set, () => true).map((r) => r[ARTIFACT_IDS[set]]).sort()]));

test('a rebuild of the app folder an older release left finishes: it updates that app in place and creates nothing, and the rebuild after it sends the same', async (t) => {
  const app = await formatOneFolder({ own: true });
  const before = idsOf(app.org);
  assert.ok(ARTIFACT_SETS.every((set) => before[set].length && before[set].every(Boolean)), 'the organisation holds the app the older release built');
  const views = () => app.org.find('savedqueries', () => true).map((v) => [v.name, v.layoutxml]).sort();
  const held = views();
  for (const name of ['Active Projects', 'Inactive Projects']) assert.deepStrictEqual([...held.find(([view]) => view === name)[1].matchAll(/<cell name="([^"]+)"/g)].map((m) => m[1]), ['contoso_name', 'contoso_email', 'contoso_priority', 'contoso_stage', 'contoso_labels', 'contoso_billable', 'contoso_parentprojectid'], `${name} shows what the spec has for it`);
  const first = await runBuild(t, app, REBUILD, { answers: true });
  assert.strictEqual(first.error && first.error.exitCode, 0, first.output);
  assert.match(first.output, NOTICE);
  assert.deepStrictEqual(idsOf(app.org), before, 'the same artifacts, none added and none lost');
  const sent = writesOf(first);
  // The default views hold all the spec has for them, so nothing is added and they are not written (default-view-additions.js); nor is any other view.
  assert.deepStrictEqual(views(), held);
  assert.deepStrictEqual(sent.filter((w) => w.startsWith('PATCH /savedqueries(')), []);
  for (const set of ['systemforms', 'sitemaps']) assert.ok(sent.some((w) => w.startsWith(`PATCH /${set}(`)), `${set} are updated:\n${sent.join('\n')}`);
  assert.deepStrictEqual(sent.filter((w) => new RegExp(`^POST /(?:${ARTIFACT_SETS.join('|')})(?:$|\\?)`).test(w)), [], 'no artifact is created');
  // The folder is now one this release wrote, so the second rebuild is the control: an artifact the first took for new, or for
  // changed, only because an older release had written its copy shows as a difference between the two.
  const second = await runBuild(t, app, REBUILD, { answers: true });
  assert.strictEqual(second.error && second.error.exitCode, 0, second.output);
  assert.deepStrictEqual(writesOf(second), sent);
});

// last-applied.json is what tells a designer's change from the spec's own: a title that differs from the environment's while the
// baseline equals the spec is the maker's. One an older release wrote lacks the keys added since, and must still be read.
const WROTE_BASELINE = RELEASES.find((release) => release.version === '2.30.0');
test('a rebuild over the baseline 2.30.0 wrote keeps the navigation title a maker changed in the designer', { skip: skipWithoutRelease(WROTE_BASELINE) }, async (t) => {
  const app = await formatOneFolder({ own: true });
  requireRelease(WROTE_BASELINE, 'deployed-baseline.js').writeBaseline(app.workspace, JSON.parse(fs.readFileSync(app.spec, 'utf8')), { appDir: app.dir, environment: app.origin, appUniqueName: OWN });
  const navigation = () => app.org.find('sitemaps', (r) => r.sitemapnameunique === OWN)[0];
  const { sitemapid, sitemapxml } = navigation();
  const edited = sitemapxml.replace('Title="Tasks"', 'Title="My to-dos"');
  assert.notStrictEqual(edited, sitemapxml);
  const saved = await app.org.request({ method: 'PATCH', url: `${app.origin}/api/data/v9.2/sitemaps(${sitemapid})`, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sitemapxml: edited }) });
  assert.strictEqual(saved.statusCode, 204, saved.body);
  const run = await runBuild(t, app, REBUILD, { answers: true });
  assert.strictEqual(run.error && run.error.exitCode, 0, run.output);
  assert.match(navigation().sitemapxml, /Entity="contoso_task"[^>]*><Titles><Title LCID="1033" Title="My to-dos" \/>/);
});

// --- a build that is refused, or stopped part way ---------------------------------------------------------

// A grant on a table this run did not create needs its approval key, and the apply that lacks one is refused before it opens the folder
// (engine/build/apply-run.js): a format-1 folder holding an apply snapshot and this app's own page create still to settle is left byte for
// byte as it was — not upgraded, the snapshot not invalidated, the create not settled — and only reads were sent, on the command's own
// requests and on the root's socket alike.
test('a build with --apply that lacks the approval keys its grants need leaves a format-1 folder, its snapshot and its unsettled page create as they were, and sends only reads', async (t) => {
  const app = await formatOneFolder({ own: true });
  put(app.workspace, 'apply-snapshot.json', { schemaVersion: 1, kept: true });
  put(app.workspace, `page-ownership.pending.${'e'.repeat(64)}.json`, { schemaVersion: 2, kind: 'pending', appUniqueName: OWN });
  const before = treeOf(app.workspace);
  // The roles have since lost what the earlier build gave them, so this build would grant it anew.
  await setRoleAccess(app.org, 'Kitchen Planner');
  await setRoleAccess(app.org, 'Basic User');
  const mark = app.org.mark();
  const run = await runBuild(t, app, ['--apply'], { keys: false });
  // The no-write oracle first — folder bytes, the environment's writes, the root's socket — so a run that wrote anything fails on what it
  // wrote, whatever it then printed.
  assert.deepStrictEqual(treeOf(app.workspace), before, 'the folder, its snapshot and its page create are byte for byte as they were');
  assert.deepStrictEqual(app.org.since(mark).filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.path}`), [], 'no write reached the environment');
  assert.deepStrictEqual(run.wire.filter((r) => r.method !== 'GET').map((r) => `${r.method} ${r.url}`), [], 'no write was handed to the root\u2019s socket');
  assert.ok(run.error && run.error.exitCode === 1, `${run.error && run.error.stack}\n${run.output}`);
  const printed = JSON.stringify(run.printed.payload);
  for (const key of KITCHEN_SINK_GRANT_KEYS) assert.ok(printed.includes(`--authorize ${key}`), `the refusal names ${key}:\n${printed}\n${run.output}`);
  assert.match(printed, /No Dataverse changes were sent; trusted workspace state was not changed\./);
  assert.doesNotMatch(run.output, NOTICE);
  assert.doesNotMatch(run.output, /preflight safety check could not run/, 'the refusal comes before the build reads the environment through the folder');
});

test('an upgrade stopped part way is finished by the next build, which says nothing more', async (t) => {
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

test('a folder in a newer format is a halt that changes nothing', async (t) => {
  const app = await formatOneFolder();
  fs.writeFileSync(path.join(app.workspace, 'manifest.json'), JSON.stringify({ ...manifestOf(app), schemaVersion: 99 }, null, 2));
  const before = treeOf(app.workspace);
  const opened = await openWith(app);
  assert.strictEqual(opened.error && opened.error.code, 'INCOMPATIBLE_WORKSPACE', opened.error && opened.error.stack);
  assert.match(opened.error.message, /format 99/);
  assert.match(opened.error.message, /Update the model-apps plugin/, 'the writer\u2019s halt, not the SDK\u2019s own words');
  const run = await runBuild(t, app, ['--apply']);
  assert.strictEqual(run.error && run.error.code, 'INCOMPATIBLE_WORKSPACE', run.output);
  assert.match(run.error.message, /format 99/);
  assert.deepStrictEqual(treeOf(app.workspace), before);
});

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

test('the notice names the first plugin version that reads format 2', async () => {
  const ws = makeTempDir('ws-healthy-');
  const { writes, store } = diskStore();
  const said = [];
  const writer = announcingStorage(store, { workspaceDir: ws, spec: kitchenSinkSpec(), warn: (m) => said.push(m) });
  await writer.writeTextAtomic(['manifest.json'], PENDING);
  await writer.writeTextAtomic(['manifest.json'], PENDING);
  assert.strictEqual(said.length, 1, 'said once');
  assert.strictEqual(writes.length, 2);
  assert.ok(said[0].includes(`before ${FIRST_FORMAT_2_PLUGIN_VERSION} cannot open`), said[0]);
});

// The first plugin version that reads format 2 is set by the change that vendors a bundle writing it. This fails from that change on
// until it is set, and whenever it names a version later than the plugin's own (the notice would then send the maker to a release that
// does not exist yet).
test('the notice\u2019s first version is set and is no later than this plugin\u2019s', async () => {
  assert.match(String(FIRST_FORMAT_2_PLUGIN_VERSION), /^\d+\.\d+\.\d+$/, 'set FIRST_FORMAT_2_PLUGIN_VERSION (host/node/workspace-upgrade.js) to the release that ships this bundle');
  const parts = (v) => v.split('.').map(Number);
  const [first, own] = [parts(FIRST_FORMAT_2_PLUGIN_VERSION), parts(pluginVersion())];
  const order = first.map((n, i) => n - own[i]).find((d) => d !== 0) || 0;
  assert.ok(order <= 0, `FIRST_FORMAT_2_PLUGIN_VERSION ${FIRST_FORMAT_2_PLUGIN_VERSION} is later than the plugin\u2019s ${pluginVersion()}`);
});

// --- the read-only store ------------------------------------------------------------------------------

const refuseLikeTheProbe = (calls) => (member, key) => { calls.push(`${member} ${[].concat(key).join('/')}`); return Promise.reject(Object.assign(new Error('read only'), { code: WORKSPACE_PROBE_READ_ONLY })); };

test('a read-only store keeps the SDK\u2019s upgrade in memory: the folder reads as upgraded, the disk is unchanged', async (t) => {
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
