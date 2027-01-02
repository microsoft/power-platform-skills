'use strict'; // @test area=teardown layer=root kind=behaviour
// A teardown's apply on the engine route (teardown-model-app.js main: host/teardown-apply.js, engine/gates/teardown-root.js) through
// the real entry (helpers/reach-cli.js runEntry) over the stateful fake organisation, an in-memory socket
// (helpers/teardown-engine-route.js engineRoute) and a fake Azure CLI. The entry's Node transport is denied by call. Each run is on
// its own fresh build of SPEC, and is measured by what it printed (stdout and stderr whole), exited with, wrote to the workspace and
// left in the temp folder, and every request the socket read: its method, URL, header lines in order (the token included) and body.
//
// Cases: a clean teardown; a record delete answered 401 once (the token is read again and the delete re-sent) and on every send;
// the app's build lease already held (refused before anything is fenced); a configuration create receipt found before or under the
// lease; the clean-up of the SDK's throwaway folder failing after a teardown that succeeded or failed (the result is kept and the
// clean-up's failure added); a startup failure whose quiet clean-up also fails; and the invocation's cancel signal firing mid-run —
// nothing further is sent, and the run's unclean end keeps the tombstone and the workspace. Plus the entry: what main() reads of its
// dependencies and flags, that it hands the engine route Node's global agent, and the refusal of a host with no socket of its own.
// The cases marked DECLARED are where the retired older route (the SDK's own client over the Node transport, which --apply ran before
// it moved to the engine) did otherwise; each pins what the engine route does.

const { describe, test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const nodeHttps = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');
const { runEntry } = require('../helpers/reach-cli.js');
const { seededNames, named } = require('../helpers/reach-ids.js');
const { engineRoute, removeAz } = require('../helpers/teardown-engine-route.js');
const { createNodeCancel } = require('../../../../../../plugins/model-apps/scripts/host/node/cancel.js');
const realTempWorkspace = require('../../../../../../plugins/model-apps/scripts/host/temp-workspace.js');
const realSdk = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const { withAppBuildLease } = require('../../../../../../plugins/model-apps/scripts/host/app-operation-lease.js');
const snapStore = require('../../../../../../plugins/model-apps/scripts/host/apply-snapshot-store.js');
const { getAuthToken } = require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');
const { teardownBarrier, openTeardownApply } = require('../../../../../../plugins/model-apps/scripts/host/teardown-apply.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');

// This file's own temp folder, so the SDK throwaway folders counted as a run's leftovers (tempLeftovers) are this file's alone: test
// files run in parallel processes, and another's teardown makes and removes folders of the same name in a shared one.
const TEMP_KEYS = ['TEMP', 'TMP', 'TMPDIR'];
const ambientTemp = Object.fromEntries(TEMP_KEYS.map((k) => [k, process.env[k]]));
const OWN_TEMP = fs.mkdtempSync(path.join(os.tmpdir(), 'teardown-routes-temp-'));
for (const k of TEMP_KEYS) process.env[k] = OWN_TEMP;

after(() => removeAz());
after(() => {
  for (const k of TEMP_KEYS) { if (ambientTemp[k] === undefined) delete process.env[k]; else process.env[k] = ambientTemp[k]; }
  fs.rmSync(OWN_TEMP, { recursive: true, force: true });
});

const SPEC = {
  schemaVersion: 2,
  minimumPluginVersion: '2.13.0',
  solution: { uniqueName: 'ContosoRoutes', displayName: 'Contoso Routes', publisherPrefix: 'contoso' },
  app: { name: 'Routes', uniqueName: 'contoso_routes' },
  entities: [
    { schemaName: 'contoso_item', displayName: 'Item', pluralName: 'Items', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] },
  ],
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_item', title: 'Items' }] }] }] },
};

const roots = [];
after(() => { for (const root of roots) fs.rmSync(root, { recursive: true, force: true }); });

// One environment with `spec` (SPEC unless another is given) built in it, and the spec file the teardown is pointed at.
async function built(spec = SPEC) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'teardown-routes-'));
  roots.push(root);
  const org = createLifecycleOrg();
  const harness = createLifecycleHarness(org, root);
  const build = await harness.build(spec, { verify: false });
  assert.equal(build.result.ok, true, `the build failed: ${build.stderr}`);
  const specPath = path.join(harness.appDir, 'app-spec.json');
  fs.writeFileSync(specPath, JSON.stringify(spec));
  return { root, org, harness, specPath, workspaceDir: harness.workspaceDir, names: seededNames(org) };
}

const UNAUTHORIZED = { statusCode: 401, headers: { 'content-type': 'application/json', 'www-authenticate': 'Bearer' }, body: JSON.stringify({ error: { code: '0x80072560', message: 'The user is not a member of the organization.' } }) };
const SERVER_ERROR = { statusCode: 500, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040216', message: 'An unexpected error occurred.' } }) };
const isIconDelete = (req) => req.method === 'DELETE' && /\/webresourceset\(/.test(req.url);
const isTableDelete = (req) => req.method === 'DELETE' && /\/EntityDefinitions\(/.test(req.url);
const isSolutionDelete = (req) => req.method === 'DELETE' && /\/solutions\(/.test(req.url);

// The temp folders the SDK's throwaway workspaces are made in (host/temp-workspace.js), as names: a run must leave none of its own.
function tempLeftovers() {
  const parent = realTempWorkspace.workspaceParent();
  return fs.existsSync(parent) ? fs.readdirSync(parent).filter((name) => name.startsWith('teardown-')).sort() : [];
}

// The workspace as files and bytes, its lock and the run's time-stamped fields aside: what the route wrote there.
function workspaceFiles(dir) {
  if (!fs.existsSync(dir)) return null;
  const out = {};
  for (const name of fs.readdirSync(dir).sort()) {
    const file = path.join(dir, name);
    if (fs.statSync(file).isDirectory()) { out[`${name}/`] = workspaceFiles(file); continue; }
    out[name] = name === snapStore.SNAPSHOT_FILE ? shapeOfSnapshot(fs.readFileSync(file, 'utf8')) : fs.readFileSync(file).length;
  }
  return out;
}
// A tombstone's generation and teardown ids are random, and its times are the run's: its shape is what a case compares.
function shapeOfSnapshot(text) {
  const doc = JSON.parse(text);
  return { eligible: doc.eligible, keys: Object.keys(doc).sort() };
}

/**
 * Runs the teardown command line over a fresh build, and measures it.
 * @param {{ answer?: Function, argv?: string[], envArg?: string, requires?: object, cancel?: object, holdConnection?: Function, around?: Function, deps?: object, auth?: object, unauthorized?: boolean }} [options]
 *   `answer(req, ask)`: the socket's answer to each request (`ask()` is the fake organisation's own); `around(env, go)` runs the
 *   teardown inside something the test holds (the app's build lease); `deps` is handed to main(), which reads none of it; `auth` replaces
 *   exports of the entry's host/dataverse-auth.js (reach-cli.js); `unauthorized`: without --allow-destructive; `host(agents)`: the engine
 *   route's runOnEngine is handed what this makes of the socket's agents; `spec`: the spec built and torn down (SPEC unless given)
 */
async function teardownOn(options = {}) {
  const env = await built(options.spec);
  const answer = options.answer || ((req, ask) => ask());
  const socket = engineRoute((req) => answer(req, () => env.org.request(req), env), { cancel: options.cancel, holdConnection: options.holdConnection });
  const leftBefore = tempLeftovers();
  // The process's token memo (host/dataverse-auth.js) is filled before the run, so the Azure CLI calls it makes are its own re-reads
  // (a 401's `{ fresh: true }`), not the first read of whichever case happened to run first.
  getAuthToken(env.org.origin);
  const azBefore = socket.az.calls().length;
  const go = () => runEntry('teardown-model-app.js', {
    argv: ['--env', options.envArg || env.org.origin, '--spec', `@${env.specPath}`, '--apply', ...(options.unauthorized ? [] : ['--allow-destructive']), ...(options.argv || [])],
    request: () => { throw new Error('the reach-cli transport is not this test\'s: every request goes through the socket'); },
    requires: { ...socket.requires, ...(options.requires || {}) },
    ...(options.auth ? { auth: options.auth } : {}),
    ...(Object.hasOwn(options, 'deps') ? { deps: options.deps } : options.host ? { enter: (exported) => exported.runOnEngine(options.host(socket.agents)) } : { enter: socket.enter }),
  });
  let result;
  try {
    result = options.around ? await options.around(env, go) : await go();
  } finally {
    socket.close();
  }
  assert.deepEqual(socket.denied, [], 'the engine route called the entry\'s Node transport');
  const wire = socket.wire.map((req) => ({
    method: req.method,
    url: req.url,
    headers: req.rawHeaders.map(([name, value]) => `${name}: ${value.replace(/boundary=batch_[0-9a-f-]+/i, 'boundary=<boundary>')}`),
    ...(req.body === undefined ? {} : { body: req.body.replace(/batch_[0-9a-f-]+/gi, '<boundary>') }),
  }));
  // The run's folder is named first, then every id by the row it was seeded as (helpers/reach-ids.js), so two builds' runs compare
  // wherever the checkout or temp folder is, even under a folder named by a GUID; an id the build did not make reads
  // `<unseeded id>` and fails the comparison.
  return { ...named(env.names, rooted(env.root, {
    exitCode: result.exitCode,
    thrown: result.thrown ? result.thrown.message : null,
    stdout: result.stdout,
    stderr: result.stderr,
    processStderr: result.processStderr,
    wire,
    workspace: workspaceFiles(env.workspaceDir),
    // how many SDK throwaway folders the run left (their names are random)
    leftovers: tempLeftovers().filter((name) => !leftBefore.includes(name)).length,
    payload: result.payload,
    azCalls: socket.az.calls().length - azBefore,
  })), env };
}

// The run's folder, wherever a path names it (a refusal names the lock file it found), as <root>: each run builds in its own. A
// run that resolves the folder prints its real path, which on macOS is not the path it was given (/private/var/… for /var/…),
// so that is a form of the folder too, matched first since it holds the other.
function rooted(root, value) {
  let real = root;
  try { real = fs.realpathSync.native(root); } catch { /* gone already: only the given path */ }
  const forms = [...(real === root ? [] : [real, JSON.stringify(real).slice(1, -1)]), root, JSON.stringify(root).slice(1, -1)];
  const walk = (v) => {
    if (typeof v === 'string') return forms.reduce((text, form) => text.split(form).join('<root>'), v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value);
}

describe('teardown apply over one socket', () => {
  test('a clean teardown: the icon and the table deleted, exit 0, and no leftovers', async () => {
    const run = await teardownOn({});
    assert.equal(run.exitCode, 0, run.stderr);
    assert.equal(run.leftovers, 0);
    assert.ok(run.wire.some(isIconDelete) && run.wire.some(isTableDelete));
  });

  test('a record delete answered 401 once: the token is read again and the delete sent again', async () => {
    let refused = 0;
    const run = await teardownOn({ answer: (req, ask) => (isIconDelete(req) && refused++ % 2 === 0 ? UNAUTHORIZED : ask()) });
    assert.equal(run.wire.filter(isIconDelete).length, 2, 'the delete re-sent once');
    assert.equal(run.azCalls, 1, 'the token read again once');
    assert.equal(run.exitCode, 0, run.stderr);
  });

  test('a record delete answered 401 on every send: re-sent, and the step failed', async () => {
    const run = await teardownOn({ answer: (req, ask) => (isIconDelete(req) ? UNAUTHORIZED : ask()) });
    assert.equal(run.exitCode, 1);
    assert.ok(run.wire.filter(isIconDelete).length >= 2);
  });

  test('the app\'s build lease already held: refused before anything is fenced or deleted', async () => {
    const run = await teardownOn({
      around: (env, go) => withAppBuildLease({ workspaceDir: env.workspaceDir, appUniqueName: 'contoso_routes', warn: () => {} }, go),
    });
    assert.equal(run.exitCode, 1);
    assert.equal(run.wire.filter((req) => req.method !== 'GET').length, 0);
  });

  test('a configuration create receipt found before the lease: refused with the document, and the engine root is never opened', async () => {
    const halt = () => Object.assign(new Error('a configuration create unit is not settled (configuration-create-pending)'), {
      name: 'ConfigurationCreateHalt', code: 'configuration-create-pending', retry: 'never', nextStep: 'Run configuration-recovery.js inspect.',
    });
    const guard = { assertTeardownClear: () => { throw halt(); } };
    const run = await teardownOn({
      requires: {
        './host/configuration-create-guard.js': guard,
        './host/teardown-apply.js': { openTeardownApply: () => { throw new Error('the engine root was opened for a refused teardown'); } },
      },
    });
    assert.equal(run.exitCode, 1);
    assert.match(run.stdout, /configuration-create-pending/);
    assert.deepEqual(run.wire, []);
  });

  test('a configuration create receipt found under the lease: refused before the fence, with the document', async () => {
    const halt = () => Object.assign(new Error('a configuration create unit is not settled (configuration-create-pending)'), {
      name: 'ConfigurationCreateHalt', code: 'configuration-create-pending', retry: 'never', nextStep: 'Run configuration-recovery.js inspect.',
    });
    const guard = () => {
      let n = 0;
      return { assertTeardownClear: () => { n += 1; if (n === 2) throw halt(); } };
    };
    // The second check is the one under the lease.
    const run = await teardownOn({ requires: { './host/configuration-create-guard.js': guard() } });
    assert.equal(run.exitCode, 1);
    assert.match(run.stdout, /configuration-create-pending/);
    assert.equal(run.wire.filter((req) => req.method !== 'GET').length, 0);
  });
});


// ---- The run's lifecycle --------------------------------------------------------------------------------------------------------
// The SDK's throwaway folder whose removal fails (host/temp-workspace.js sdkWorkspace, given an rmSync that throws), the folders it
// kept noted so the test removes them itself.
const PLANTED_RM = 'planted: the folder is busy';
function busyFolders() {
  const kept = [];
  return {
    module: { ...realTempWorkspace, sdkWorkspace: (dirs) => { kept.push(...[].concat(dirs)); return realTempWorkspace.sdkWorkspace(dirs, { rmSync: () => { throw new Error(PLANTED_RM); } }); } },
    remove: () => { for (const dir of kept) fs.rmSync(dir, { recursive: true, force: true }); },
  };
}
async function withBusyFolders(options = {}) {
  const busy = busyFolders();
  try {
    return await teardownOn({ ...options, requires: { ...(options.requires || {}), './host/temp-workspace.js': busy.module } });
  } finally {
    busy.remove();
  }
}
const BAD_REQUEST = { statusCode: 400, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040203', message: 'The table cannot be deleted.' } }) };
const writesOf = (run) => run.wire.filter((req) => req.method !== 'GET').map((req) => `${req.method} ${req.url}`);
const WARNED = `⚠ the teardown's temporary SDK folder could not be removed: ${PLANTED_RM}\n`;
const tombstoned = (run) => run.workspace && run.workspace[snapStore.SNAPSHOT_FILE] && run.workspace[snapStore.SNAPSHOT_FILE].eligible === false;

describe('teardown apply on the engine route: one owner from the client to the emitted result', () => {
  // DECLARED: the older route's clean-up error replaced the result.
  test('DECLARED: the throwaway folder\'s removal fails after a clean teardown — the engine route keeps the result, failed, with the clean-up\'s failure beside it', async () => {
    const engine = await withBusyFolders();
    assert.equal(engine.exitCode, 1);
    const { payload } = engine;
    assert.ok(engine.stdout.startsWith('{"ok":false,') && engine.stdout.endsWith(`,"cleanupError":"${PLANTED_RM}"}\n`), engine.stdout);
    assert.deepEqual({ ok: payload.ok, errors: payload.errors, cleanupError: payload.cleanupError }, { ok: false, errors: [], cleanupError: PLANTED_RM });
    assert.deepEqual(payload.deleted.table, ['contoso_item']);
    assert.ok(engine.stderr.endsWith(`${WARNED}Operation completed with 0 error(s); see stdout JSON\n`), engine.stderr);
  });

  test('a teardown that failed a step and whose folder removal also fails: the failed result is kept whole, the clean-up\'s failure added, the tombstone kept', async () => {
    const answer = (req, ask) => (isTableDelete(req) ? BAD_REQUEST : ask());
    const engine = await withBusyFolders({ answer });
    const { payload } = engine;
    assert.equal(payload.ok, false);
    assert.deepEqual(payload.errors.map((e) => e.step), ['table contoso_item']);
    assert.equal(payload.cleanupError, PLANTED_RM);
    assert.ok(engine.stderr.endsWith(`${WARNED}Operation completed with 1 error(s); see stdout JSON\n`), engine.stderr);
    assert.ok(tombstoned(engine));
  });

  test('a startup failure whose quiet clean-up also fails: the startup error alone is printed, exit 1', async () => {
    const failingStart = { ...realSdk, createMakerSdk: (o) => new Proxy(realSdk.createMakerSdk(o), { get: (sdk, key, receiver) => (key === 'initWorkspace' ? async () => { throw new Error('planted: the SDK could not start'); } : Reflect.get(sdk, key, receiver)) }) };
    const engine = await withBusyFolders({ requires: { './host/maker-sdk.js': failingStart } });
    // printed from main(), not by the entry's failure handler: nothing is thrown
    assert.equal(engine.thrown, null);
    assert.equal(engine.exitCode, 1);
    assert.equal(engine.stdout, '');
    assert.equal(engine.stderr, 'planted: the SDK could not start\n');
    assert.deepEqual(engine.wire, []);
  });

  test('the invocation cancelled while a delete is in flight: nothing further is sent, every later step fails unsent, and the tombstone and workspace are kept', async () => {
    const cancel = createNodeCancel();
    const run = await teardownOn({ cancel: cancel.signal, argv: ['--clear-workspace'], answer: (req, ask) => { if (isTableDelete(req)) cancel.cancel(); return ask(); } });
    assert.deepEqual(writesOf(run).map((w) => w.split(' ')[0]), ['POST', 'DELETE']);
    assert.ok(isTableDelete(run.wire[run.wire.length - 1]), 'the table delete is the last request the socket read');
    assert.equal(run.exitCode, 1);
    const { payload } = run;
    assert.deepEqual(payload.errors.map((e) => e.step), ['table contoso_item', 'web resource contoso_routes_icon (generated app icon)', 'web resource contoso_routes_pagemanifest (page manifest)']);
    assert.match(payload.errors[1].message, /This session was closed; nothing was sent\.$/);
    assert.ok(tombstoned(run), 'the tombstone is kept');
  });

  test('a run whose end is not clean though every step succeeded: the teardown fails, the tombstone stays and --clear-workspace clears nothing', async () => {
    // A cancel signal that cannot be left: the session's clean-up fails at the end (engine/gates/teardown-root.js own's settle).
    const sticky = { isCancelled: () => false, subscribe: () => () => { throw new Error('planted: the cancel signal cannot be left'); } };
    const run = await teardownOn({ cancel: sticky, argv: ['--clear-workspace'] });
    assert.equal(run.exitCode, 1);
    const { payload } = run;
    assert.deepEqual(payload.deleted.table, ['contoso_item'], 'every step succeeded');
    const unsettled = "the teardown's requests did not all end cleanly (dataverse session: run.unsubscribe failed) — the changed-only snapshot stays tombstoned; re-run the teardown";
    assert.deepEqual({ ok: payload.ok, errors: payload.errors }, { ok: false, errors: [unsettled] });
    assert.ok(run.stderr.includes(`\n✗ ${unsettled}\n`), run.stderr);
    assert.ok(tombstoned(run), 'the tombstone is kept: the release read an unclean run');
  });
});

// ---- The entry ------------------------------------------------------------------------------------------------------------------
// main() is what the command line runs (`main()` under require.main): on --apply it hands the engine route the process socket
// (host/node-transport.js processSocket — Node's global agent, by identity), and what it reads of the one argument a caller hands it,
// and of the parsed flags, is what it read before the engine route existed. A preview ignores the socket. A host with no socket of
// its own is refused (host/injected-socket.js takeSocket), whichever entry hands it. Traps record every read of a watched object.
function watched(target = {}) {
  const traps = [];
  const proxy = new Proxy(target, {
    get: (o, key, receiver) => { traps.push(['get', String(key)]); return Reflect.get(o, key, receiver); },
    has: (o, key) => { traps.push(['has', String(key)]); return Reflect.has(o, key); },
    getOwnPropertyDescriptor: (o, key) => { traps.push(['own', String(key)]); return Reflect.getOwnPropertyDescriptor(o, key); },
    ownKeys: (o) => { traps.push(['keys']); return Reflect.ownKeys(o); },
  });
  return { proxy, traps };
}
// The parsed flags watched: host/dataverse-auth.js parseArgs as the entry calls it, its `flags` behind traps.
function watchedFlags() {
  const { parseArgs } = require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');
  let seen = null;
  return {
    auth: { parseArgs: (argv) => { const parsed = parseArgs(argv); seen = watched(parsed.flags); return { ...parsed, flags: seen.proxy }; } },
    traps: () => seen.traps,
  };
}
// The flags an apply with --clear-workspace reads, in order, as the entry before the engine route existed read them: on a refusal at
// startup or under the lease, and on a clean run, which then reads --clear-workspace twice under the lease.
const STARTUP_FLAG_READS = [['get', 'env'], ['get', 'spec'], ['get', 'workspace'], ['get', 'apply'], ['get', 'allow-destructive']];
const CLEAN_FLAG_READS = [...STARTUP_FLAG_READS, ['get', 'clear-workspace'], ['get', 'clear-workspace']];
const configurationHalt = () => Object.assign(new Error('a configuration create unit is not settled (configuration-create-pending)'), {
  name: 'ConfigurationCreateHalt', code: 'configuration-create-pending', retry: 'never', nextStep: 'Run configuration-recovery.js inspect.',
});
const haltOnCheck = (nth) => { let n = 0; return { assertTeardownClear: () => { n += 1; if (n === nth) throw configurationHalt(); } }; };

// A getter that answers once and throws when read again; each read is noted in `reads` by `name`.
function readOnce(value, reads, name) {
  return { enumerable: true, get() { reads.push(name); if (reads.filter((n) => n === name).length > 1) throw new Error(`${name} read twice`); return value; } };
}

describe('the entry: main() is the engine route over the process socket, whatever it is handed; a preview ignores the socket', () => {
  test('a default apply reads nothing of the dependencies it is handed, and runs the engine route (the entry\'s Node transport is denied)', async () => {
    const deps = watched();
    const run = await teardownOn({ deps: deps.proxy });
    assert.equal(run.exitCode, 0, run.stderr);
    assert.deepEqual(deps.traps, []);
  });

  test('main(null) applies, and dependencies that inherit anything run the engine route', async () => {
    assert.equal((await teardownOn({ deps: null })).exitCode, 0);
    const inherited = watched();
    const run = await teardownOn({ deps: Object.create(inherited.proxy) });
    assert.equal(run.exitCode, 0, run.stderr);
    assert.deepEqual(inherited.traps, []);
  });

  test('a preview reads nothing of its dependencies', async () => {
    const env = await built();
    const deps = watched();
    const plan = { planForTeardown: async () => [true, { ok: true, dryRun: true }] };
    const result = await runEntry('teardown-model-app.js', {
      argv: ['--env', env.org.origin, '--spec', `@${env.specPath}`],
      request: () => { throw new Error('a preview sends nothing here'); },
      requires: { './host/app-teardown-plan.js': plan, './host/teardown-apply.js': { openTeardownApply: () => { throw new Error('the engine root for a preview'); } } },
      deps: deps.proxy,
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(deps.traps, []);
  });

  test('--clear-workspace is read only under the lease, twice on a clean run and never on a refusal at startup or under the lease', async () => {
    const startup = watchedFlags();
    const refusedAtStartup = await teardownOn({ argv: ['--clear-workspace'], auth: startup.auth, requires: { './host/configuration-create-guard.js': haltOnCheck(1) } });
    assert.equal(refusedAtStartup.exitCode, 1);
    assert.deepEqual(startup.traps(), STARTUP_FLAG_READS, 'a refusal at startup');
    const lease = watchedFlags();
    const refusedUnderLease = await teardownOn({ argv: ['--clear-workspace'], auth: lease.auth, requires: { './host/configuration-create-guard.js': haltOnCheck(2) } });
    assert.equal(refusedUnderLease.exitCode, 1);
    assert.match(refusedUnderLease.stdout, /configuration-create-pending/);
    assert.deepEqual(lease.traps(), STARTUP_FLAG_READS, 'a refusal under the lease');
    const clean = watchedFlags();
    assert.equal((await teardownOn({ argv: ['--clear-workspace'], auth: clean.auth })).exitCode, 0);
    assert.deepEqual(clean.traps(), CLEAN_FLAG_READS, 'a clean run');
  });

  test('a host with no socket of its own — its own agents holding its own https.Agent — is refused, by runOnEngine and by main(), before any token, SDK, folder, request or output exists', async () => {
    const env = await built();
    const leftBefore = tempLeftovers();
    // An agent of its own that connects nowhere: a host the check wrongly let through would be told here, not on the network.
    const touched = [];
    const agent = new nodeHttps.Agent();
    agent.createConnection = () => { touched.push('socket'); throw new Error('socket: not reached'); };
    const REFUSED = /a socket handed to it/;
    for (const host of [undefined, null, {}, Object.create({ agents: { https: agent } }), { agents: null }, 'agents',
      { agents: {} }, { agents: { https: undefined } }, { agents: Object.create({ https: agent }) }, { agents: { https: {} } }, { agents: { http: agent } }]) {
      const trap = (name) => () => { touched.push(name); throw new Error(`${name}: not reached`); };
      // The test entry, handed the host; and main(), whose process socket is the host (the one check on the shipped path).
      for (const entered of [{ enter: (exported) => exported.runOnEngine(host) }, { requires: { './host/node-transport.js': { processSocket: () => host } } }]) {
        const run = await runEntry('teardown-model-app.js', {
          argv: ['--env', env.org.origin, '--spec', `@${env.specPath}`, '--apply', '--allow-destructive'],
          request: trap('request'),
          auth: { getAuthToken: trap('token'), preflightAuth: trap('preflight') },
          requires: { './host/maker-sdk.js': { ...realSdk, createMakerSdk: trap('sdk') }, ...entered.requires },
          ...(entered.enter ? { enter: entered.enter } : {}),
        });
        assert.ok(run.thrown instanceof TypeError && REFUSED.test(run.thrown.message), String(run.thrown));
        assert.equal(run.stderr, `${run.thrown.message}\n`, 'nothing of a teardown ran: only the failure handler wrote');
        assert.deepEqual(touched, []);
      }
      // The lower host entry refuses the same host, before the --env it is handed is even read.
      assert.throws(() => openTeardownApply({ get env() { touched.push('env'); return env.org.origin; }, managed: { publicationBarrier: createPublicationBarrier() }, host }), REFUSED);
      assert.deepEqual(touched, []);
    }
    assert.deepEqual(tempLeftovers().filter((name) => !leftBefore.includes(name)), []);
  });

  // The shipped path, unreplaced: main() as the command line runs it, the real processSocket. The engine root is stood in for at its
  // opener, which records the host it was handed and stops the run there, so nothing is sent; the entry's Node transport is denied.
  test('on --apply, main() hands the engine route Node\'s global https agent itself — the object, not a copy or a fresh agent — and a preview hands it nothing it reads', async () => {
    const env = await built();
    const handed = [];
    const STOP = 'stopped at the engine root';
    const realTransport = require('../../../../../../plugins/model-apps/scripts/host/node-transport.js');
    const shipped = {
      './host/node-transport.js': { ...realTransport, nodeTransport: () => { throw new Error('the entry\'s Node transport'); } },
      './host/teardown-apply.js': { openTeardownApply: (options) => { handed.push(options.host); throw new Error(STOP); } },
    };
    const run = await runEntry('teardown-model-app.js', {
      argv: ['--env', env.org.origin, '--spec', `@${env.specPath}`, '--apply', '--allow-destructive'],
      request: () => { throw new Error('nothing is sent'); },
      requires: shipped,
    });
    assert.equal(run.thrown && run.thrown.message, STOP, run.stderr);
    assert.equal(handed.length, 1);
    assert.equal(handed[0].agents.https, nodeHttps.globalAgent);
    assert.ok(handed[0].agents.https instanceof nodeHttps.Agent);
    // A preview takes the same host and reads nothing of it: its plan is the engine's own operation.
    const watchedHost = watched({ agents: watched({ https: nodeHttps.globalAgent }).proxy });
    const plan = { planForTeardown: async () => [true, { ok: true, dryRun: true }] };
    const preview = await runEntry('teardown-model-app.js', {
      argv: ['--env', env.org.origin, '--spec', `@${env.specPath}`],
      request: () => { throw new Error('a preview sends nothing here'); },
      requires: { ...shipped, './host/node-transport.js': { processSocket: () => watchedHost.proxy }, './host/app-teardown-plan.js': plan },
    });
    assert.equal(preview.exitCode, 0, preview.stderr);
    assert.deepEqual(watchedHost.traps, []);
  });

  test('the injected socket is read once, from own properties only: an inherited lookup and cancel are never read, and own getters that throw when read again are read once', async () => {
    const inherited = (agents, reads) => Object.defineProperty(Object.create(Object.defineProperties({}, {
      lookup: readOnce(() => { throw new Error('the inherited lookup'); }, reads, 'inherited lookup'),
      cancel: readOnce(createNodeCancel().signal, reads, 'inherited cancel'),
    })), 'agents', readOnce(Object.defineProperty({}, 'https', readOnce(agents.https, reads, 'https')), reads, 'agents'));
    const own = (agents, reads) => Object.defineProperties({}, {
      agents: readOnce(Object.defineProperty({}, 'https', readOnce(agents.https, reads, 'https')), reads, 'agents'),
      lookup: readOnce((hostname, options, done) => done(null, '127.0.0.1', 4), reads, 'lookup'),
      cancel: readOnce(createNodeCancel().signal, reads, 'cancel'),
    });
    for (const [make, expected] of [[inherited, ['agents', 'https']], [own, ['agents', 'https', 'lookup', 'cancel']]]) {
      const reads = [];
      const run = await teardownOn({ host: (agents) => make(agents, reads) });
      assert.equal(run.exitCode, 0, run.stderr);
      assert.deepEqual(reads, expected);
    }
  });
});

describe('the engine route\'s host takes what the entry read, and nothing else', () => {
  test('an --env that is not a Dataverse origin: refused, before any folder or request', async () => {
    const run = await teardownOn({ envArg: 'https://contoso.crm.dynamics.com/main.aspx' });
    assert.equal(run.thrown, 'Invalid Dataverse org URL "https://contoso.crm.dynamics.com/main.aspx": expected the environment\'s https:// origin only (e.g. https://contoso.crm.dynamics.com).');
    assert.deepEqual([run.wire, run.leftovers], [[], 0]);
  });

  test('the managed debt is exactly one own outcome: a failed read withholds everything, an inherited barrier never stands in for it, and neither or both is refused', () => {
    const failed = new Error('the managed binding store could not be read');
    const fenced = createPublicationBarrier();
    assert.equal(teardownBarrier({ publicationBarrier: fenced }), fenced);
    const withheldAll = (barrier) => barrier !== fenced && barrier.blocks('account') === true;
    assert.ok(withheldAll(teardownBarrier({ managedFenceError: failed })));
    assert.ok(withheldAll(teardownBarrier(Object.assign(Object.create({ publicationBarrier: fenced }), { managedFenceError: failed }))), 'an inherited barrier is not read');
    for (const managed of [undefined, null, {}, Object.create({ publicationBarrier: fenced }), Object.create({ managedFenceError: failed }),
      { publicationBarrier: fenced, managedFenceError: failed }, { publicationBarrier: null }, { publicationBarrier: 'barrier' }]) {
      assert.throws(() => teardownBarrier(managed), TypeError);
    }
    let reads = 0;
    const once = Object.defineProperty({}, 'publicationBarrier', { enumerable: true, get: () => { reads += 1; return fenced; } });
    assert.equal(teardownBarrier(once), fenced);
    assert.equal(reads, 1, 'read once');
  });
});

// ---- Ends that keep the run's first failure, and a run whose end is still in flight ---------------------------------------------
// A gate a test opens: what the socket answers once it is.
function gate() {
  let open;
  const opened = new Promise((resolve) => { open = resolve; });
  return { opened, open };
}
// Until `ready()` is true, polled every 10 ms (a request the socket read, say).
async function until(ready, ms = 10_000) {
  const start = Date.now();
  while (!ready()) {
    if (Date.now() - start > ms) throw new Error('waited too long');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
// The SDK the entry makes, with its `method`'s `nth` call detached: the real call is started — its requests are the run's — and
// the caller is answered at once, so the run reaches its end while that call is still in flight.
function detachedCall(method, nth) {
  let calls = 0;
  const started = [];
  const module = {
    ...realSdk,
    createMakerSdk: (o) => new Proxy(realSdk.createMakerSdk(o), {
      get: (sdk, key, receiver) => {
        const value = Reflect.get(sdk, key, receiver);
        if (key !== method || typeof value !== 'function') return value;
        return (...args) => {
          calls += 1;
          if (calls !== nth) return value.apply(sdk, args);
          started.push(Promise.resolve(value.apply(sdk, args)).then(() => 'answered', (error) => error));
          return Promise.resolve();
        };
      },
    }),
  };
  return { module, started };
}
// The SDK the entry makes, whose start leaves a read of the run in flight (this SDK's own start sends nothing; the read stands in for
// one that a start could send, and is the run's: it goes through the client the owner handed the SDK). The start returns once
// `reached` settles (the socket has the read).
function startLeavingAReadInFlight(reached) {
  const started = [];
  const module = {
    ...realSdk,
    createMakerSdk: (o) => new Proxy(realSdk.createMakerSdk(o), {
      get: (sdk, key, receiver) => {
        const value = Reflect.get(sdk, key, receiver);
        if (key !== 'initWorkspace') return value;
        return async (...args) => {
          const ready = await value.apply(sdk, args);
          started.push(sdk.queryRecords('webresource', { select: ['webresourceid'], filter: "name eq 'contoso_routes_icon'", top: 1 }).then(() => 'answered', (error) => error));
          await reached;
          return ready;
        };
      },
    }),
  };
  return { module, started };
}
// A startup whose SDK fails to start with `thrown`.
const startingWith = (thrown) => ({ ...realSdk, createMakerSdk: (o) => new Proxy(realSdk.createMakerSdk(o), { get: (sdk, key, receiver) => (key === 'initWorkspace' ? async () => { throw thrown; } : Reflect.get(sdk, key, receiver)) }) });
// A cancel signal that cannot be left, which says whether the app's build lease was still held when the run's end left it.
function stickyCancel() {
  const seen = { dir: null, leased: [] };
  const signal = {
    isCancelled: () => false,
    subscribe: () => () => {
      seen.leased.push(seen.dir !== null && fs.existsSync(seen.dir) && fs.readdirSync(seen.dir).some((name) => /^app-build\..*\.lock$/.test(name)));
      throw new Error('planted: the cancel signal cannot be left');
    },
  };
  return { signal, seen, around: (env, go) => { seen.dir = env.workspaceDir; return go(); } };
}
const STICKY_END = "the teardown's requests did not all end cleanly (dataverse session: run.unsubscribe failed)";
const STICKY_LEAK = "⚠ the teardown's end also failed (leak): dataverse session: run.unsubscribe failed\n";
const isLocked = (dir) => fs.existsSync(dir) && fs.readdirSync(dir).some((name) => /^app-build\..*\.lock$/.test(name));
const isTombstoned = (dir) => {
  const file = path.join(dir, snapStore.SNAPSHOT_FILE);
  return fs.existsSync(file) && JSON.parse(fs.readFileSync(file, 'utf8')).eligible === false;
};

describe('the engine route keeps the run\'s first failure, and ends the run inside the lease', () => {
  // DECLARED: the older route's error writing the outcome replaced the result.
  test('DECLARED: the --clear-workspace outcome cannot be written after a clean teardown — the engine route keeps the result, failed, with the reason beside it', async () => {
    // A workspace the teardown makes itself (none was there): the clear is deferred, and its outcome is checked only when written.
    const fresh = (env, go) => { fs.rmSync(env.workspaceDir, { recursive: true, force: true }); return go(); };
    const paths = { ...require('../../../../../../plugins/model-apps/scripts/host/workspace-paths.js'), checkWorkspaceClearable: () => { throw new Error('planted: the workspace could not be checked'); } };
    const options = { argv: ['--clear-workspace'], around: fresh, requires: { './host/workspace-paths.js': paths } };
    const engine = await teardownOn(options);
    assert.equal(engine.exitCode, 1);
    assert.deepEqual({ ok: engine.payload.ok, errors: engine.payload.errors, cleanupError: engine.payload.cleanupError }, { ok: false, errors: [], cleanupError: 'planted: the workspace could not be checked' });
    assert.ok(engine.stderr.endsWith('⚠ the --clear-workspace outcome could not be written: planted: the workspace could not be checked\nOperation completed with 0 error(s); see stdout JSON\n'), engine.stderr);
    assert.equal(engine.leftovers, 0, 'the SDK\'s throwaway folder was retired though the report failed');
  });

  test('a clean-up that throws nothing at all: the result is kept, failed, and the failure is still said', async () => {
    const kept = [];
    const module = { ...realTempWorkspace, sdkWorkspace: (dirs) => { kept.push(...[].concat(dirs)); return realTempWorkspace.sdkWorkspace(dirs, { rmSync: () => { throw undefined; } }); } }; // eslint-disable-line no-throw-literal
    let run;
    try {
      run = await teardownOn({ requires: { './host/temp-workspace.js': module } });
    } finally {
      for (const dir of kept) fs.rmSync(dir, { recursive: true, force: true });
    }
    assert.equal(run.exitCode, 1);
    assert.equal(run.payload.cleanupError, 'it failed without giving a reason');
    assert.deepEqual(run.payload.deleted.table, ['contoso_item']);
    assert.ok(run.stderr.includes("⚠ the teardown's temporary SDK folder could not be removed: it failed without giving a reason\n"), run.stderr);
  });

  test('a startup failure that is frozen, a primitive or a proxy whose traps throw, and an end that also fails: the startup failure is what is printed, the end\'s failure beside it, exit 1', async () => {
    const hostile = new Proxy(new Error('planted: a proxied startup failure'), { isExtensible: () => { throw new Error('trap'); }, defineProperty: () => { throw new Error('trap'); }, preventExtensions: () => { throw new Error('trap'); } });
    for (const [thrown, printed] of [
      [Object.freeze(new Error('planted: a frozen startup failure')), 'planted: a frozen startup failure'],
      ['planted: a string thrown at startup', 'planted: a string thrown at startup'],
      [hostile, 'planted: a proxied startup failure'],
    ]) {
      const sticky = stickyCancel();
      const busy = busyFolders();
      let run;
      try {
        run = await teardownOn({ cancel: sticky.signal, around: sticky.around, requires: { './host/maker-sdk.js': startingWith(thrown), './host/temp-workspace.js': busy.module } });
      } finally {
        busy.remove();
      }
      assert.equal(run.exitCode, 1, printed);
      assert.equal(run.stdout, '', printed);
      // The quiet clean-up of a startup failure stays quiet; the end's failure is said once, before the startup failure.
      assert.equal(run.stderr, `${STICKY_LEAK}${printed}\n`, printed);
      assert.deepEqual(run.wire, [], printed);
    }
  });

  test('a configuration refusal under the lease and an end that fails: both are kept, the end inside the lease, and no tombstone is claimed', async () => {
    const sticky = stickyCancel();
    const run = await teardownOn({ cancel: sticky.signal, around: sticky.around, requires: { './host/configuration-create-guard.js': haltOnCheck(2) } });
    assert.equal(run.exitCode, 1);
    assert.equal(run.payload.ok, false);
    assert.match(JSON.stringify(run.payload), /configuration-create-pending/);
    assert.ok(run.stderr.includes(`✗ ${STICKY_END}\n`), run.stderr);
    assert.ok(!run.stdout.includes('tombstoned') && !run.stderr.includes('tombstoned'), 'no tombstone was written, and none is said to stay');
    assert.deepEqual(sticky.seen.leased, [true], 'the end ran once, while the lease was held');
  });

  test('a tombstone that could not be written and an end that fails: both failures kept, the end inside the lease, and no tombstone said to stay', async () => {
    const sticky = stickyCancel();
    const store = { ...snapStore, tombstoneSnapshot: () => { throw new Error('planted: the tombstone could not be written'); } };
    const engine = await teardownOn({ cancel: sticky.signal, around: sticky.around, requires: { './host/apply-snapshot-store.js': store } });
    assert.deepEqual(writesOf(engine), []);
    // The tombstone's failure is the run's, printed alone as the failure handler prints one; the end's failure before it; no
    // tombstone is said to stay.
    assert.deepEqual([engine.exitCode, engine.stdout, engine.stderr], [1, '', `${STICKY_LEAK}planted: the tombstone could not be written\n`]);
    assert.deepEqual(sticky.seen.leased, [true]);
    assert.equal(engine.leftovers, 0, 'the SDK\'s throwaway folder was retired though the owner rejected');
  });

  test('an owner that runs the real work (the SDK folder made) and then rejects: the rejection is the run\'s, exit 1, and the folder is retired', async () => {
    const realEnd = require('../../../../../../plugins/model-apps/scripts/host/teardown-apply-end.js');
    const ran = [];
    // The host root's own(): the real root's, awaited to the end, then a rejection of its own — not a returned failure.
    const rejecting = (openTeardownApply) => (args) => {
      const root = openTeardownApply(args);
      return { own: async (work) => { ran.push(await root.own(work)); throw new Error('planted: the owner rejected after the work'); } };
    };
    const end = { ...realEnd, applyOnEngine: (a, parts) => realEnd.applyOnEngine(a, { ...parts, openTeardownApply: rejecting(parts.openTeardownApply) }) };
    const engine = await teardownOn({ requires: { './host/teardown-apply-end.js': end } });
    assert.equal(ran.length, 1, 'the real work ran once, through the real root');
    assert.equal(ran[0].failed, false, 'the work itself completed');
    assert.deepEqual([engine.exitCode, engine.stdout], [1, ''], engine.stderr);
    assert.ok(engine.stderr.endsWith('planted: the owner rejected after the work\n'), engine.stderr);
    assert.equal(engine.leftovers, 0, 'the SDK\'s throwaway folder was retired though the owner rejected');
  });
});

describe('the engine route\'s end is awaited under the lease while a request is still in flight', () => {
  test('a delete still in flight when the steps are done: the end cuts it under the lease, and with no answer the run is not clean — the tombstone stays', async () => {
    const hold = gate();
    let held = 0;
    let solutionSent = false;
    const detached = detachedCall('deleteWebResource', 1);
    let dir = null;
    const running = teardownOn({
      requires: { './host/maker-sdk.js': detached.module },
      around: (env, go) => { dir = env.workspaceDir; return go(); },
      answer: async (req, ask) => { if (isIconDelete(req)) { held += 1; await hold.opened; } if (isSolutionDelete(req)) solutionSent = true; return ask(); },
    });
    // Every step is done — the solution, the last, deleted — while the icon's delete is still unanswered.
    const run = await running;
    hold.open();
    assert.deepEqual([held, solutionSent], [1, true]);
    assert.match(String(await Promise.all(detached.started)), /The request was cancelled/);
    assert.equal(run.exitCode, 1);
    assert.equal(run.payload.ok, false);
    const msg = "the teardown's requests did not all end cleanly (a write still in flight when the write operation ended had no answer: it may have been applied — check before retrying) — the changed-only snapshot stays tombstoned; a write may have been applied: check the environment before you re-run the teardown";
    assert.deepEqual(run.payload.errors, [msg]);
    assert.ok(run.stderr.includes(`\n✗ ${msg}\n`), run.stderr);
    assert.ok(isTombstoned(dir), 'the changed-only snapshot is still tombstoned');
    assert.ok(!isLocked(dir), 'the lease was let go once the end was read');
  });

  test('a cut delete, a failed step and a cancel signal that cannot be left: the failed step stays first, both failures of the end are said once each, the tombstone stays and the lease is let go', async () => {
    const hold = gate();
    const sticky = stickyCancel();
    const detached = detachedCall('deleteWebResource', 1);
    const BAD = { statusCode: 400, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040203', message: 'planted: the solution cannot be deleted.' } }) };
    const running = teardownOn({
      cancel: sticky.signal,
      around: sticky.around,
      requires: { './host/maker-sdk.js': detached.module },
      answer: async (req, ask) => { if (isIconDelete(req)) await hold.opened; return isSolutionDelete(req) ? BAD : ask(); },
    });
    const run = await running;
    hold.open();
    assert.match(String(await Promise.all(detached.started)), /The request was cancelled/);
    const drain = 'a write still in flight when the write operation ended had no answer: it may have been applied — check before retrying';
    const msg = `the teardown's requests did not all end cleanly (${drain}; dataverse session: run.unsubscribe failed) — the changed-only snapshot stays tombstoned; a write may have been applied: check the environment before you re-run the teardown`;
    assert.equal(run.exitCode, 1);
    assert.equal(run.payload.ok, false);
    assert.equal(run.payload.errors.length, 2, JSON.stringify(run.payload.errors));
    assert.match(run.payload.errors[0].message, /planted: the solution cannot be deleted/);
    assert.equal(run.payload.errors[1], msg);
    assert.equal(run.stderr.split(`\n✗ ${msg}\n`).length, 2, run.stderr);
    assert.equal(run.stderr.split('run.unsubscribe failed').length, 2, 'the signal\'s failure is said once');
    assert.ok(isTombstoned(sticky.seen.dir), 'the changed-only snapshot is still tombstoned');
    assert.deepEqual(sticky.seen.leased, [true], 'the run was ended once, inside the lease');
    assert.ok(!isLocked(sticky.seen.dir), 'the lease was let go');
  });

  test('a required delete still waiting for its connection when the steps are done: the end gives it up unsent — the work is not done, so the tombstone stays, nothing is cleared and nothing is sent again', async () => {
    const asked = [];
    const detached = detachedCall('deleteWebResource', 1);
    let dir = null;
    const run = await teardownOn({
      argv: ['--clear-workspace'],
      requires: { './host/maker-sdk.js': detached.module },
      // The icon's delete is never connected: it waits as a request whose TCP connect has not finished, nothing of it handed over.
      holdConnection: ({ method, path: at }) => (method === 'DELETE' && /\/webresourceset\(/.test(at) ? (asked.push(at), new Promise(() => {})) : null),
      around: (env, go) => { dir = env.workspaceDir; return go(); },
    });
    assert.equal(asked.length, 1, 'the delete asked for its connection once');
    assert.match(String(await Promise.all(detached.started)), /The request was cancelled/);
    assert.equal(run.wire.filter(isIconDelete).length, 0, 'the delete never reached the service, and was not sent again');
    assert.ok(run.wire.some(isSolutionDelete), 'the steps after it ran');
    assert.equal(run.exitCode, 1);
    assert.equal(run.payload.ok, false);
    const msg = "the teardown's requests did not all end cleanly (a write still waiting to be sent when the write operation ended was not sent: the work it was for is not done) — the changed-only snapshot stays tombstoned; re-run the teardown";
    assert.deepEqual(run.payload.errors, [msg]);
    assert.ok(isTombstoned(dir), 'the changed-only snapshot is still tombstoned');
    assert.ok(fs.existsSync(dir) && !isLocked(dir), 'the workspace was not cleared, and the lease was let go');
  });

  const CUT = 'a read still in flight when the write operation ended had no answer: the work it was for is not done';
  const PENDING = 'a configuration create unit is not settled (configuration-create-pending)';
  for (const [why, requires, expected] of [
    ['the second configuration check refuses', { './host/configuration-create-guard.js': haltOnCheck(2) }, [
      `${JSON.stringify({ ok: false, errors: [PENDING, `the teardown's requests did not all end cleanly (${CUT})`], code: 'configuration-create-pending', retry: 'never', nextStep: 'Run configuration-recovery.js inspect.' })}\n`,
      `\n✗ ${PENDING} Nothing was deleted.\n\n✗ the teardown's requests did not all end cleanly (${CUT})\n\n✗ teardown finished with errors — 0 deleted, 0 not found, 0 failed (0 steps)\n▸ the publisher with prefix 'contoso' is kept: teardown never deletes a publisher, which other solutions may share — delete it in Power Apps (Solutions → Publishers) once nothing uses it\nOperation completed with 2 error(s); see stdout JSON\n`,
    ]],
    ['the tombstone cannot be written', { './host/apply-snapshot-store.js': { ...snapStore, tombstoneSnapshot: () => { throw new Error('planted: the tombstone could not be written'); } } }, [
      '', `⚠ the teardown's end also failed (drain): ${CUT}\nplanted: the tombstone could not be written\n`,
    ]],
  ]) {
    test(`a read still in flight when ${why}: the end cuts it inside the lease, and its unknown end is kept beside the refusal`, async () => {
      const hold = gate();
      const reached = gate();
      let seen = 0;
      const detached = startLeavingAReadInFlight(reached.opened);
      let dir = null;
      const run = await teardownOn({
        requires: { ...requires, './host/maker-sdk.js': detached.module },
        around: (env, go) => { dir = env.workspaceDir; return go(); },
        answer: async (req, ask) => { seen += 1; reached.open(); await hold.opened; return ask(); },
      });
      hold.open();
      assert.equal(seen, 1, 'the read reached the socket, and the run ended without its answer');
      assert.match(String(await Promise.all(detached.started)), /The request was cancelled/);
      assert.equal(run.exitCode, 1);
      assert.deepEqual(writesOf(run), []);
      assert.ok(!isLocked(dir) && !isTombstoned(dir), 'the lease let go; no tombstone written');
      assert.deepEqual([run.stdout, run.stderr], expected);
    });
  }
});

describe('a run that threw, and whose end failed twice', () => {
  test('a tombstone that could not be written, a read cut and a cancel signal that cannot be left: the thrown failure is printed, each failure of the end said once before it', async () => {
    const hold = gate();
    const reached = gate();
    const sticky = stickyCancel();
    const detached = startLeavingAReadInFlight(reached.opened);
    const store = { ...snapStore, tombstoneSnapshot: () => { throw new Error('planted: the tombstone could not be written'); } };
    const run = await teardownOn({
      cancel: sticky.signal,
      around: sticky.around,
      requires: { './host/apply-snapshot-store.js': store, './host/maker-sdk.js': detached.module },
      answer: async (req, ask) => { reached.open(); await hold.opened; return ask(); },
    });
    hold.open();
    assert.match(String(await Promise.all(detached.started)), /The request was cancelled/);
    const cut = 'a read still in flight when the write operation ended had no answer: the work it was for is not done';
    assert.deepEqual([run.exitCode, run.stdout, run.stderr], [1, '', `⚠ the teardown's end also failed (drain): ${cut}\n${STICKY_LEAK}planted: the tombstone could not be written\n`]);
    assert.deepEqual(sticky.seen.leased, [true], 'the run was ended once, inside the lease');
    assert.ok(!isLocked(sticky.seen.dir) && !isTombstoned(sticky.seen.dir), 'the lease let go; no tombstone written');
  });
});

describe('the lease\'s take-over warning is said inside the engine route\'s held scope', () => {
  test('a take-over warning that cannot be written while a read of the run is in flight: the run is ended — the read cut — before the lease is let go', async () => {
    const { deadPid } = require('../helpers/kill-target-client.js');
    const { ownerStamp } = require('../../../../../../plugins/model-apps/scripts/host/process-owner.js');
    const realEnd = require('../../../../../../plugins/model-apps/scripts/host/teardown-apply-end.js');
    const hold = gate();
    const reached = gate();
    let seenReads = 0;
    const detached = startLeavingAReadInFlight(reached.opened);
    // The run's cancel signal, which says whether the app's build lease was still held when the run's end left it.
    const seen = { dir: null, leased: [] };
    const cancel = { isCancelled: () => false, subscribe: () => () => { seen.leased.push(isLocked(seen.dir)); } };
    // The entry's process, whose stderr throws on the lease's take-over warning: the lease says it once the lock is ours, before
    // the work (host/app-operation-lease.js withAppBuildLease), and a throw there lets the lock go.
    const end = {
      ...realEnd,
      applyOnEngine: (a, parts) => realEnd.applyOnEngine(a, { ...parts, proc: { stdout: parts.proc.stdout, stderr: { write: (s) => { if (String(s).includes('released the build lock')) throw new Error('planted: the take-over warning could not be written'); return parts.proc.stderr.write(s); } } } }),
    };
    const run = await teardownOn({
      cancel,
      requires: { './host/maker-sdk.js': detached.module, './host/teardown-apply-end.js': end },
      // A lock whose owner is gone: the lease takes it over, and says so.
      around: (env, go) => {
        seen.dir = env.workspaceDir;
        fs.writeFileSync(path.join(env.workspaceDir, realLease.buildLockName(SPEC.app.uniqueName)), JSON.stringify({ ...ownerStamp({ pid: deadPid() }), rnd: 'held' }));
        return go();
      },
      answer: async (req, ask) => { seenReads += 1; reached.open(); await hold.opened; return ask(); },
    });
    hold.open();
    assert.equal(seenReads, 1, 'the read reached the socket, and the run ended without its answer');
    assert.match(String(await Promise.all(detached.started)), /The request was cancelled/);
    assert.deepEqual(seen.leased, [true], 'the run was ended once, while the lease was held');
    const cut = 'a read still in flight when the write operation ended had no answer: the work it was for is not done';
    assert.deepEqual([run.exitCode, run.stdout, run.stderr], [1, '', `⚠ the teardown's end also failed (drain): ${cut}\nplanted: the take-over warning could not be written\n`]);
    assert.deepEqual(writesOf(run), []);
    assert.ok(!isLocked(seen.dir) && !isTombstoned(seen.dir), 'the lease let go; no tombstone written');
  });
});

// ---- Named cases ---------------------------------------------------------------------------------------------------------------
const P = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-plan.js');
const S = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-state.js');
const A = require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js');
const realLease = require('../../../../../../plugins/model-apps/scripts/host/app-operation-lease.js');
// A real prepared configuration create unit in the workspace (host/configuration-create-state.js), as a build that stopped mid-create
// leaves it: a connection reference of SPEC's solution and app.
function writeReceipt(workspaceDir) {
  const s = { ...SPEC, connectionReferences: [{ logicalName: 'contoso_c1', connectorId: '/providers/Microsoft.PowerApps/apis/shared_sharepointonline' }] };
  const c = P.compileConfigurationCreateUnit(s, { kind: 'connection-reference', key: 'contoso_c1', bindings: A.readDeploymentBindings({}, s), solution: SPEC.solution.uniqueName });
  assert.equal(c.ok, true, JSON.stringify(c));
  const { solution, ...unit } = c.unit;
  const context = S.createStateContext({ environmentUrl: 'https://contoso.crm.dynamics.com', solutionUniqueName: SPEC.solution.uniqueName, appUniqueName: SPEC.app.uniqueName, authoringLanguageCode: 1033 });
  S.prepareCreateUnit(workspaceDir, { kindTable: P.CONFIGURATION_CREATE_RECEIPT_KIND_TABLE, context, unit });
}
const ETAG = /W\/\\"(\d+)\\"/;
// Every file under `dir`, by path relative to it, with its exact bytes: what a run must leave as it found it.
function bytesUnder(dir, at = '') {
  const out = {};
  for (const name of fs.readdirSync(path.join(dir, at)).sort()) {
    const rel = path.join(at, name);
    if (fs.statSync(path.join(dir, rel)).isDirectory()) Object.assign(out, bytesUnder(dir, rel));
    else out[rel] = fs.readFileSync(path.join(dir, rel)).toString('base64');
  }
  return out;
}

describe('named cases', () => {
  test('a real pending configuration create receipt before the run: refused with the document, no write sent, and the workspace left byte for byte as it was found', async () => {
    // No client is made for a refused run: the engine root, the SDK, the SDK's own HTTP client, the Node transport and the run itself
    // are denied by call. The managed fence is opened once before the receipt check, as the entry orders it: a read of the persisted
    // holds into a barrier that, with no client made, gates nothing.
    const opened = [];
    const denied = (name) => () => { opened.push(name); throw new Error(`${name} was called for a refused teardown`); };
    const fences = [];
    const found = new Map();
    const realFence = require('../../../../../../plugins/model-apps/scripts/host/managed-standalone-fence.js');
    const engine = await teardownOn({
      around: async (env, go) => {
        writeReceipt(env.workspaceDir);
        const before = bytesUnder(env.workspaceDir);
        const run = await go();
        found.set(env.workspaceDir, [before, bytesUnder(env.workspaceDir)]);
        return run;
      },
      requires: {
        './host/teardown-apply.js': { openTeardownApply: denied('openTeardownApply') },
        './host/maker-sdk.js': { ...require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js'), createMakerSdk: denied('createMakerSdk') },
        './host/sdk-http-client.js': { ...require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js'), createAzHttpClient: denied('createAzHttpClient') },
        './host/node-transport.js': { ...require('../../../../../../plugins/model-apps/scripts/host/node-transport.js'), nodeTransport: denied('nodeTransport') },
        './host/sdk-teardown.js': { ...require('../../../../../../plugins/model-apps/scripts/host/sdk-teardown.js'), runTeardown: denied('runTeardown') },
        './host/managed-standalone-fence.js': { ...realFence, openStandaloneManagedFence: (...a) => { fences.push(a[0].workspaceDir); return realFence.openStandaloneManagedFence(...a); } },
      },
    });
    assert.deepEqual(opened, []);
    assert.deepEqual(fences, [engine.env.workspaceDir], 'one fence read, of the run\'s own workspace');
    assert.equal(engine.exitCode, 1);
    assert.match(engine.stdout, /configuration-create/);
    assert.deepEqual(writesOf(engine), []);
    const [before, after] = found.get(engine.env.workspaceDir);
    assert.ok(Object.keys(before).length > 0, 'the receipt is in the workspace');
    assert.deepEqual(after, before, 'a refused run leaves its workspace as it found it');
  });

  test('a real receipt that appears between the first check and the lease: refused under the lease with the document', async () => {
    const lease = { ...realLease, withAppBuildLease: (o, fn) => { writeReceipt(o.workspaceDir); return realLease.withAppBuildLease(o, fn); } };
    const run = await teardownOn({ requires: { './host/app-operation-lease.js': lease } });
    assert.equal(run.exitCode, 1);
    assert.match(run.stdout, /configuration-create/);
    assert.deepEqual(writesOf(run), []);
  });

  test('--clear-workspace after a clean teardown: an existing workspace is cleared, and a fresh one reported as nothing to clear', async () => {
    const existing = await teardownOn({ argv: ['--clear-workspace'] });
    assert.equal(existing.exitCode, 0, existing.stderr);
    assert.match(existing.stderr, /\ncleared workspace <root>/);
    assert.equal(existing.workspace, null);
    const fresh = await teardownOn({ argv: ['--clear-workspace'], around: (env, go) => { fs.rmSync(env.workspaceDir, { recursive: true, force: true }); return go(); } });
    assert.equal(fresh.exitCode, 0, fresh.stderr);
    assert.match(fresh.stderr, /\nskipped --clear-workspace: /);
  });

  test('an apply without --allow-destructive: refused, and nothing is written', async () => {
    const run = await teardownOn({ unauthorized: true });
    assert.equal(run.exitCode, 1);
    assert.match(run.stdout + run.stderr, /--allow-destructive/);
    assert.deepEqual(writesOf(run), []);
  });

  test('a malformed version token in every answer: no request carries it — the SDK refuses the app delete before any write', async () => {
    const answer = async (req, ask) => {
      const reply = await ask();
      if (req.method !== 'GET' || typeof reply.body !== 'string' || !ETAG.test(reply.body)) return reply;
      return { ...reply, body: reply.body.replace(ETAG, 'W/\\"$1\\r\\nX-Injected: 1\\"') };
    };
    const run = await teardownOn({ answer });
    // Since SDK commit 4e3a1001250e the app delete is conditional on the app's and its site map's row tokens: a token that is not
    // a well-formed W/"<n>" is no token, so the SDK refuses the delete (APP_SITEMAP_UNRESOLVED, "the app read returned no ETag")
    // and nothing is written. Before, the app was deleted unconditionally and only the batch carried an If-Match.
    assert.equal(run.exitCode, 1, run.stderr);
    assert.match(run.stdout, /Refusing to delete app '<appmodules "Routes">': the app read returned no ETag/);
    assert.deepEqual(writesOf(run), []);
    assert.ok(run.wire.every((req) => !/X-Injected/.test(`${req.headers.join('\n')}\n${req.body || ''}`)), 'never on the wire');
  });
});

describe('DECLARED: an answer Node\'s request client never settles', () => {
  const SWITCH = 'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n';
  // Node destroys the request's socket itself and reports only 'close' (no 'response', no 'error'): simulated as
  // host-node-conformance.test.js closingOnly does, on the one request `which` picks, once it is handed over.
  function closingOnly(which) {
    const realRequest = nodeHttps.request;
    nodeHttps.request = function patched(url, options, ...rest) {
      const req = realRequest.call(this, url, options, ...rest);
      if (which(String(url), options || {})) {
        nodeHttps.request = realRequest;
        req.on('finish', () => setImmediate(() => { req.emit = ((emit) => (name, ...args) => (name === 'error' ? false : emit.call(req, name, ...args)))(req.emit); req.destroy(); }));
      }
      return req;
    };
    return () => { nodeHttps.request = realRequest; };
  }
  const iconDelete = (url, options) => options.method === 'DELETE' && /\/webresourceset\(/.test(url);
  // DECLARED: on the older route such a run never ended.
  for (const [what, prepare, words] of [
    ['a 101 that switches protocols', () => ({ answer: (req, ask) => (isIconDelete(req) ? { raw: SWITCH } : ask()), undo: () => {} }), 'The request failed'],
    ['a socket Node closes before any answer', () => ({ answer: (req, ask) => (isIconDelete(req) ? new Promise(() => {}) : ask()), undo: closingOnly(iconDelete) }), 'socket hang up'],
  ]) {
    test(`${what} to a web resource delete: the engine route fails that step, sent once, and keeps the solution`, async () => {
      const engine = prepare();
      const run = await teardownOn({ answer: engine.answer }).finally(engine.undo);
      assert.equal(run.exitCode, 1);
      assert.equal(run.wire.filter(isIconDelete).length, 1, 'the delete sent once');
      assert.ok(!run.wire.some(isSolutionDelete), 'the solution is kept, as after any failed step');
      const failure = `Transport failure reaching https://contoso.crm.dynamics.com/api/data/v9.0/webresourceset(<webresourceset "contoso_routes_icon">): Request failed: ${words}`;
      assert.deepEqual(run.payload.errors, [{ step: 'web resource contoso_routes_icon (generated app icon)', message: failure }]);
      assert.deepEqual(run.payload.deleted, { app: ['<appmodules "Routes">'], table: ['contoso_item'] });
      assert.ok(run.stderr.includes(`  [4/6] ✗ web resource contoso_routes_icon (generated app icon) — ${failure}\n`), run.stderr);
      assert.ok(run.stderr.endsWith("\n✗ teardown finished with errors — 2 deleted, 2 not found, 1 failed, 1 kept (6 steps)\n▸ the publisher with prefix 'contoso' is kept: teardown never deletes a publisher, which other solutions may share — delete it in Power Apps (Solutions → Publishers) once nothing uses it\nOperation completed with 1 error(s); see stdout JSON\n"), run.stderr);
      assert.ok(tombstoned(run));
    });
  }
});

describe('DECLARED: the engine gate refuses what the command line\'s barrier sends', () => {
  const { openTeardownApply } = require('../../../../../../plugins/model-apps/scripts/host/teardown-apply.js');
  const ORIGIN = 'https://contoso.crm.dynamics.com';
  const PUBLISH = `${ORIGIN}/api/data/v9.2/PublishXml`;
  const publishOf = (tables, pad = '') => ({ ParameterXml: `<importexportxml><entities>${tables.map((t) => `<entity>${t}</entity>`).join('')}</entities></importexportxml>${pad}` });
  const NO_CONTENT = { statusCode: 204, headers: {}, body: '' };
  const outcomeOf = (p) => Promise.resolve(p).then((res) => (res && res.status) || 'answered', (error) => error.code || error.message);
  // The older route's client sent these (whole, or trimmed to the unheld tables); the engine gate refuses them unsent.
  async function engineSends(barrierOf, body) {
    const engine = engineRoute(() => NO_CONTENT);
    let engineSaid;
    try {
      const root = openTeardownApply({ env: ORIGIN, managed: { publicationBarrier: barrierOf() }, host: { agents: engine.agents } });
      const owned = await root.own(({ client }) => outcomeOf(client.post(PUBLISH, body)));
      engineSaid = owned.value;
    } finally { engine.close(); }
    return { said: engineSaid, sent: engine.wire.map((req) => req.body) };
  }

  test('a PublishXml past the budget the gate reads a publish within, nothing held: the engine refuses it unsent (teardown\'s reset publish names one table per reset, far below)', async () => {
    const body = publishOf(['contoso_item'], `<!--${'x'.repeat(270_000)}-->`);
    const seen = await engineSends(() => createPublicationBarrier(), body);
    assert.deepEqual(seen.sent, []);
    assert.match(String(seen.said), /refused|budget/);
  });

  test('a PublishXml naming a held table beside an unheld one: the engine refuses it unsent (teardown\'s reset publishes ask per table first, so never send one)', async () => {
    const holding = () => {
      const b = createPublicationBarrier();
      b.hold('held-1', [{ type: 'table', table: 'contoso_item' }], [], 'a managed view that may be pending');
      return b;
    };
    const seen = await engineSends(holding, publishOf(['contoso_item', 'account']));
    assert.deepEqual(seen.sent, []);
    assert.equal(seen.said, 'gate-scope-refused');
  });
});

// The engine route's SDK (teardown-model-app.js `sdkOver` -> host/maker-sdk.js createMakerSdk) is made over the root's FROZEN client
// and works by composition, not by accident: the session decorator (engine/transport/sdk-session.js decorate) wraps that client in
// guards whose Proxies have their own empty targets (collection-answers.js, app-header-writes.js), and the compat layer
// (engine/transport/sdk-facade.js `guarded`) wraps THAT delegating client — a Proxy over a frozen object could not answer a wrapped
// function for its members (the get invariant), and an assignment to one throws in strict code. Seen by a spy on the Proxy
// constructor for the run and the client's own members before and after it.
describe('the engine route\'s SDK over the root\'s frozen client', () => {
  const realHost = require('../../../../../../plugins/model-apps/scripts/host/teardown-apply.js');
  const { isProxy } = require('node:util').types;
  const membersOf = (o) => Object.fromEntries(Reflect.ownKeys(o).map((k) => [String(k), Object.getOwnPropertyDescriptor(o, k).value]));

  test('the SDK is made over the frozen client itself, which is never a Proxy target nor written to; a read and a delete go through it and the teardown completes', async () => {
    const seen = { clients: [], handed: [], targets: [], built: null, thrown: null, before: null };
    const sent = [];
    const host = {
      ...realHost,
      openTeardownApply: (...args) => {
        const root = realHost.openTeardownApply(...args);
        return { own: (fn) => root.own((ctx) => { seen.clients.push(ctx.client); seen.before = membersOf(ctx.client); return fn(ctx); }), attempts: () => root.attempts() };
      },
    };
    const sdk = {
      ...realSdk,
      createMakerSdk: (options) => {
        seen.handed.push(options.httpClient);
        try { return realSdk.createMakerSdk(options); } catch (error) { seen.thrown = error; throw error; } finally { seen.built = sent.length; }
      },
    };
    const RealProxy = Proxy;
    function SpyProxy(target, handler) {
      if (!new.target) throw new TypeError('Constructor Proxy requires \'new\'');
      seen.targets.push(target);
      return new RealProxy(target, handler);
    }
    SpyProxy.revocable = (target, handler) => { seen.targets.push(target); return RealProxy.revocable(target, handler); };
    const run = await teardownOn({
      requires: { './host/teardown-apply.js': host, './host/maker-sdk.js': sdk },
      answer: (req, ask) => { sent.push(req.method); return ask(); },
      around: async (_env, go) => { globalThis.Proxy = SpyProxy; try { return await go(); } finally { globalThis.Proxy = RealProxy; } },
    });
    assert.equal(seen.thrown, null, `constructing the vendored SDK over the root's frozen client threw — the bundle assigned to or wrapped a member of it: ${seen.thrown && seen.thrown.message}`);
    assert.equal(seen.clients.length, 1, 'the root handed its owner one client');
    const [client] = seen.clients;
    assert.ok(Object.isFrozen(client), 'the root\'s client is frozen (the premise of this pin)');
    assert.deepEqual(seen.handed.length, 1);
    assert.ok(seen.handed[0] === client, 'sdkOver hands createMakerSdk the root\'s client itself, not a copy');
    const members = new Set(Object.values(seen.before).filter((v) => (v !== null && typeof v === 'object') || typeof v === 'function'));
    const onFrozen = seen.targets.filter((t) => t === client || members.has(t));
    assert.equal(onFrozen.length, 0, 'the vendored SDK made a Proxy over the root\'s frozen client or one of its members: the compat layer must wrap the delegating client the session decorator made, never the frozen object');
    assert.deepEqual(membersOf(client), seen.before, 'a member of the root\'s frozen client was replaced');
    // The compat layer's `guarded` is a Proxy over a Proxy (the decorator's delegating client), whose own target is an empty object.
    assert.ok(seen.targets.some((t) => isProxy(t)), 'no Proxy wraps the delegating client: the SDK was not made through the session decorator and the compat layer');
    assert.ok(seen.targets.some((t) => !isProxy(t) && !Object.isFrozen(t) && Reflect.ownKeys(t).length === 0), 'no delegating Proxy over an empty target of its own');
    const after = sent.slice(seen.built);
    assert.ok(after.includes('GET') && after.includes('DELETE'), `the SDK made over the frozen client read and deleted through it (sent after it was made: ${after.join(', ')})`);
    assert.equal(run.exitCode, 0, run.stderr);
    assert.equal(run.leftovers, 0);
  });
});

// A dashboard another app still uses (live-captured): its conditional delete is refused with HTTP 400 and CannotDeleteInUseComponent
//   {"error":{"code":"0x8004f01f","message":"The SystemForm(<id>) component cannot be deleted because it is referenced by 1 other components. For a list of referenced components, use the RetrieveDependenciesForDeleteRequest."}}
// and RetrieveDependenciesForDelete names one row per app that holds it (dependent component type 80). The teardown keeps that dashboard
// as another app's, says so on its line, and finishes the rest: exit 0, as a teardown that keeps another app's role.
const DASHBOARD_SPEC = { ...SPEC, dashboards: [{ name: 'Routes Overview', tiles: [{ type: 'iframe', url: 'https://contoso.example/status', name: 'Status' }] }] };
const dashboardIdOf = (env) => env.org.find('systemforms', (f) => f.type === 0 && f.name === 'Routes Overview')[0].formid;
const isDashboardDelete = (req, env) => req.method === 'DELETE' && req.url.includes(`/systemforms(${dashboardIdOf(env)})`);
const isDependencyRead = (req) => req.method === 'GET' && /\/RetrieveDependenciesForDelete\(/.test(req.url);
const json = (statusCode, body) => ({ statusCode, headers: { 'content-type': 'application/json; odata.metadata=minimal' }, body: JSON.stringify(body) });
const inUse = (env, code = '0x8004f01f') => json(400, { error: { code, message: `The SystemForm(${dashboardIdOf(env)}) component cannot be deleted because it is referenced by 1 other components. For a list of referenced components, use the RetrieveDependenciesForDeleteRequest.` } });
const usedBy = (env, types) => json(200, { value: types.map((type, i) => ({ dependencyid: `0d0d0d0d-0000-4000-8000-00000000000${i}`, dependencytype: 4, requiredcomponenttype: 60, requiredcomponentobjectid: dashboardIdOf(env), dependentcomponenttype: type, dependentcomponentobjectid: `0a0a0a0a-0000-4000-8000-00000000000${i}` })) });
const sharedDashboard = (types = [80], code) => (req, ask, env) => (isDashboardDelete(req, env) ? inUse(env, code) : isDependencyRead(req) ? usedBy(env, types) : ask());
const KEPT_LINE = 'dashboard "Routes Overview" (1 kept — another app still uses it)';

describe('teardown apply: a dashboard another app still uses', () => {
  test('kept, said so on its line, one dependency read after the refusal, and the rest of the teardown done: exit 0 and the workspace cleared as on a clean run', async () => {
    const healthy = await teardownOn({ spec: DASHBOARD_SPEC, argv: ['--clear-workspace'] });
    assert.equal(healthy.exitCode, 0, healthy.stderr);
    assert.ok(!healthy.wire.some(isDependencyRead), 'a healthy teardown sends no dependency read');
    const { env, ...kept } = await teardownOn({ spec: DASHBOARD_SPEC, argv: ['--clear-workspace'], answer: sharedDashboard() });
    assert.equal(kept.exitCode, 0, kept.stderr);
    assert.ok(kept.stderr.includes(KEPT_LINE), kept.stderr);
    assert.match(kept.stderr, /teardown complete — \d+ deleted, \d+ not found, 0 failed, 1 kept/);
    const at = kept.wire.findIndex((req) => req.method === 'DELETE' && req.url.includes('/systemforms('));
    assert.ok(at >= 0 && isDependencyRead(kept.wire[at + 1]), 'the dependency read is sent right after the refusal');
    assert.equal(kept.wire.filter(isDependencyRead).length, 1);
    assert.ok(kept.wire.some(isTableDelete) && kept.wire.some(isSolutionDelete), 'the steps after the dashboard ran');
    assert.equal(env.org.find('systemforms', (f) => f.type === 0 && f.name === 'Routes Overview').length, 1, 'the dashboard is still there');
    // Every request but the refusal's dependency read is the healthy teardown's, in order; the workspace ends as the healthy run's.
    const shape = (wire) => wire.filter((req) => !isDependencyRead(req)).map((req) => `${req.method} ${req.url}`);
    assert.deepEqual(shape(kept.wire), shape(healthy.wire));
    assert.deepEqual(kept.workspace, healthy.workspace);
  });

  test('controls: another 400 code, or a dependent that is not an app, is today\'s unresolved answer — the run stops, exit 1', async () => {
    const other = await teardownOn({ spec: DASHBOARD_SPEC, answer: sharedDashboard([80], '0x80040237') });
    assert.equal(other.exitCode, 1);
    assert.ok(!other.wire.some(isDependencyRead), 'no dependency read for another code');
    assert.ok(!other.stderr.includes(KEPT_LINE) && !other.wire.some(isSolutionDelete), other.stderr);
    const mixed = await teardownOn({ spec: DASHBOARD_SPEC, answer: sharedDashboard([80, 59]) });
    assert.equal(mixed.exitCode, 1);
    assert.equal(mixed.wire.filter(isDependencyRead).length, 1);
    assert.ok(!mixed.stderr.includes(KEPT_LINE) && !mixed.wire.some(isSolutionDelete), mixed.stderr);
    // A row whose dependent type is not the number 80 (here an array holding it) proves nothing: the run stops, and --clear-workspace
    // keeps the workspace for the retry.
    const healthy = await teardownOn({ spec: DASHBOARD_SPEC, argv: ['--clear-workspace'] });
    const malformed = await teardownOn({ spec: DASHBOARD_SPEC, argv: ['--clear-workspace'], answer: sharedDashboard([[80]]) });
    assert.equal(malformed.exitCode, 1);
    assert.ok(!malformed.stderr.includes(KEPT_LINE) && !malformed.wire.some(isSolutionDelete), malformed.stderr);
    assert.ok(malformed.workspace && Object.keys(malformed.workspace).length > 0, 'the workspace is not cleared');
    assert.notDeepEqual(malformed.workspace, healthy.workspace, 'as a clean run clears it');
  });
});

// Somebody saves the app, or its navigation, between this run's read of it and its delete: the two go together, and each only as it was read. Dataverse answers the whole
// request with 412 (live), or a part of it. No run names a change of the app before it deletes it, so the stop says that the next one takes it along.
for (const [what, set, change, whole] of [
  ['the app', 'appmodules', { description: 'A colleague was here' }, true],
  ['the navigation of the app', 'sitemaps', { sitemapname: 'A colleague was here' }, false],
]) {
  test(`${what} saved by somebody while the teardown runs: nothing is deleted, the stop says so and that the change would go too, and the same command then finishes`, async () => {
    const isAppDelete = (req) => req.method === 'POST' && /\/\$batch$/.test(req.url) && /DELETE \S*\/appmodules\(/.test(req.body || '');
    let deletes = 0;
    const runs = [];
    await teardownOn({
      answer: async (req, ask, { org }) => {
        if (!isAppDelete(req) || (deletes += 1) > 1) return ask();
        const send = async (method, where, body) => assert.equal((await org.request({ method, url: `${org.origin}/api/data/v9.0/${where}`, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).statusCode, 204);
        await send('PATCH', `${set}(${[...org.rowsOf(set).keys()][0]})`, change);
        // Dataverse refuses the delete after the save alone; the stand-in holds a delete to either version of a row, so here the change is published too.
        await send('POST', 'PublishXml', { ParameterXml: `<importexportxml><appmodules><appmodule>${[...org.rowsOf('appmodules').keys()][0]}</appmodule></appmodules></importexportxml>` });
        const answer = await ask();
        assert.match(String(answer.body), /HTTP\/1\.1 412/);
        return whole ? { ...answer, statusCode: 412 } : answer;
      },
      around: async ({ org }, go) => {
        for (const run of ['first', 'second']) {
          const { exitCode, stderr } = await go();
          runs.push({ run, exitCode, stderr, left: [org.rowsOf('appmodules').size, org.rowsOf('sitemaps').size, org.rowsOf('solutions').size] });
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      },
    });
    const [first, second] = runs;
    assert.equal(first.exitCode, 1);
    const line = first.stderr.split('\n').find((one) => one.includes('app module "Routes"'));
    assert.match(line, /\u2717 app module "Routes" \u2014 somebody saved the app or its navigation after this teardown had read it, so Dataverse did not delete it \(HTTP 412\)\. Nothing was deleted\. Once that change may go too, run the same command again: it reads the app again, deletes it together with that change, and goes on with the rest$/);
    assert.doesNotMatch(first.stderr, /\$batch|Version conflict/);
    assert.match(first.stderr, /0 deleted, 0 not found, 1 failed, 5 not attempted/);
    assert.deepEqual([second.exitCode, second.left[0], second.left[1]], [0, 0, 0], second.stderr);
    assert.deepEqual(first.left.slice(0, 2), [1, 1], 'the app and its navigation are still there');
    assert.equal(second.left[2], first.left[2] - 1, 'and the second run goes on to the end');
  });
}
