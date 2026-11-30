'use strict'; // @test area=build layer=unit kind=behaviour
// One publication authority per build: the run's publication barrier (lib/publication-barrier.js) decides every send of the build,
// the page backend's included. The build makes its page backend itself (lib/sdk-build.js pagesPhase, makeGenpageSdk), and that
// backend gates its HTTP client only when it is handed the barrier (lib/genpage-sdk.js, `publicationBarrier`), so these tests drive
// the real command line and the real page backend over the fake environment and look at what reached the socket.
require('./helpers/own-temp-folder.js');

const assert = require('node:assert/strict');
const { leaseCreates } = require('./helpers/plain-configuration-lease.js');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const childProcess = require('node:child_process');
const { useOldRouteSeam } = require('./helpers/old-route-seam.js');
useOldRouteSeam('on the engine host its first failure is: the build sends its page change set and the page publish through the run\'s own publication barrier, the one its other ...');

// helpers/reach-cli.js replaces the HTTP client constructor the entry imports, but the build's page backend is made deeper down
// (lib/genpage-sdk.js takes `createAzHttpClient` from lib/sdk-http-client.js when it loads) and would ask the Azure CLI for a real
// token (lib/dataverse-auth.js readAzToken). So the constructor's export is wrapped here, BEFORE any module that destructures it is
// loaded: a client made without a token provider of its own gets a fake one, and keeps the request it was given (the barrier's).
const http = require('../lib/sdk-http-client.js');
assert.ok(!require.cache[require.resolve('../lib/genpage-sdk.js')], 'the page backend must load after the token provider is replaced');
const FAKE_TOKEN = 'fake-page-token-0123456789abcdef';
const tokens = { asked: 0 };
const realCreateClient = http.createAzHttpClient;
http.createAzHttpClient = (orgUrl, deps = {}) => realCreateClient(orgUrl, { getToken: () => { tokens.asked += 1; return FAKE_TOKEN; }, ...deps });

const { makeTempDir } = require('./helpers/temp-dirs.js');
const { runEntry } = require('./helpers/reach-cli.js');
const { ENVIRONMENT, answerWith, makeOrg, spec } = require('./helpers/route-oracle-org.js');
const barriers = require('../lib/publication-barrier.js');
const { makeGenpageSdk } = require('../lib/genpage-sdk.js');

const PAGE_SOURCE = "import * as React from 'react';\nexport default function OverviewPage() { return <div>Overview</div>; }\n";
const PAGE_SEND = (s) => (s.method === 'POST' && s.path === '/$batch' && /^(POST|PATCH) \S+\/uxagentprojects(\(| )/m.test(s.text))
  || (s.method === 'POST' && s.path === '/PublishXml' && /<uxagentproject>[0-9a-f-]{36}<\/uxagentproject>/.test(s.text));

// A page-navigated app, as a maker's app folder holds it; `dataSources` and `extra` widen it for the placement case.
function pageAppSpec({ dataSources = [], extra = {} } = {}) {
  return spec({
    entities: [],
    pages: [{ key: 'overview', name: 'Overview Page', purpose: 'A page.', dataSources, source: { kind: 'tsx', codeFile: 'OverviewPage.tsx' } }],
    appShell: { areas: [{ label: 'Work', groups: [{ label: 'Plan', subAreas: [{ page: 'overview', title: 'Overview' }] }] }] },
    ...extra,
  });
}

// Runs `build-model-app.js --apply` in this process over the fake environment (helpers/route-oracle-org.js answerWith). Every
// barrier the command line makes is watched: the transport its gateRequest wraps marks each request the barrier hands it, so a request
// that reached the socket (`by`) names the barrier that let it through, or is -1. `onBarrier(barrier)` may change the barrier before the
// build uses it.
async function runPageBuild(t, appSpec, { onBarrier, argv = [] } = {}) {
  const app = makeTempDir('page-barrier-');
  fs.writeFileSync(path.join(app, 'OverviewPage.tsx'), PAGE_SOURCE);
  fs.writeFileSync(path.join(app, 'app-spec.json'), JSON.stringify(appSpec, null, 2));
  const made = [];
  const gated = [];
  const screened = new WeakMap();
  const checks = [];
  const sent = [];
  // A start of the Azure CLI is recorded and refused, never run: the test must not take a real token from a signed-in machine.
  const azSpawns = [];
  for (const name of ['spawnSync', 'spawn', 'execFile', 'execFileSync', 'exec', 'execSync']) {
    const real = childProcess[name];
    t.mock.method(childProcess, name, function guarded(file, ...rest) {
      const line = [file, ...(Array.isArray(rest[0]) ? rest[0] : [])].join(' ');
      if (/get-access-token|(^|[\\/\s"])az(\.cmd|\.exe)?("|\s|$)/i.test(line)) {
        azSpawns.push(line);
        throw new Error('this test refuses to start the Azure CLI');
      }
      return real.call(this, file, ...rest);
    });
  }
  const tokensBefore = tokens.asked;
  const realCreate = barriers.createPublicationBarrier;
  t.mock.method(barriers, 'createPublicationBarrier', (...args) => {
    const barrier = realCreate(...args);
    const index = made.length;
    made.push(barrier);
    const realGate = barrier.gateRequest;
    barrier.gateRequest = function watchedGate(inner) {
      gated.push(index);
      // What the barrier sends is the request object the client made, or a copy it cut down; either is marked as it leaves the barrier.
      return realGate.call(this, (req) => { screened.set(req, index); return inner(req); });
    };
    const realCheck = barrier.checkAppWrite;
    barrier.checkAppWrite = function watchedCheck(...checkArgs) {
      const verdict = realCheck.apply(this, checkArgs);
      checks.push({ at: sent.length, verdict });
      return verdict;
    };
    if (onBarrier) onBarrier(barrier);
    return barrier;
  });
  const answer = answerWith({});
  const shared = {};
  const request = async (req) => {
    const { url, method, headers, body } = req;
    const { pathname, search } = new URL(url);
    const text = body == null ? '' : Buffer.isBuffer(body) ? body.toString('utf8') : String(body);
    const apiPath = decodeURIComponent(pathname + search).replace(/^\/api\/data\/v9\.\d/, '');
    sent.push({ method, url, path: apiPath.replace(/\?.*$/, ''), text, by: screened.has(req) ? screened.get(req) : -1 });
    const response = await answer({ url, method, headers, path: apiPath, text }, shared);
    assert.ok(response, `${method} ${pathname}: the fake must answer every send`);
    return { statusCode: response.status, headers: response.headers, body: response.body };
  };
  const cwd = process.cwd();
  process.chdir(app);
  let run;
  try {
    run = await runEntry('build-model-app.js', {
      argv: ['--env', ENVIRONMENT, '--spec', '@app-spec.json', '--apply', '--non-interactive', ...argv],
      request,
      auth: { preflightAuth: async () => ({ ok: true }) },
      requires: { './lib/entity-provision.js': { ...require('../lib/entity-provision.js'), resolveAuthoringLanguage: async () => 1033 } },
    });
  } finally {
    process.chdir(cwd);
  }
  // No Azure CLI was started, and the clients made below the entry (the page backend's) took the fake token.
  assert.deepEqual(azSpawns, [], 'no token command was started');
  assert.ok(tokens.asked > tokensBefore, 'the page backend\'s client asked the fake token provider');
  return { run, made, gated, checks, sent };
}

test('the build sends its page change set and the page publish through the run\'s own publication barrier, the one its other clients share', async (t) => {
  const { run, made, gated, sent } = await runPageBuild(t, pageAppSpec());
  assert.ifError(run.thrown);
  assert.equal(run.exitCode ?? 0, 0, `${run.stderr}\n${run.processStderr}`);
  // One barrier per run (build-model-app.js main), and both the build's socket and the page backend's are gated by it: each request
  // below names the barrier that let it through.
  assert.equal(made.length, 1, 'the command line makes one publication barrier');
  assert.ok(gated.length >= 2, 'the build\'s socket and the page backend\'s are both gated');
  const pageSends = sent.filter(PAGE_SEND);
  assert.deepEqual(pageSends.map((s) => `${s.method} ${s.path}`), ['POST /$batch', 'POST /PublishXml'], 'the page is created and published once');
  assert.deepEqual(pageSends.map((s) => s.by), [0, 0], 'both page sends were let through by the run\'s barrier');
  // And no write of the run reaches the socket around it.
  const writes = sent.filter((s) => !['GET', 'HEAD'].includes(s.method));
  const unscreened = writes.filter((s) => s.by !== 0).map((s) => `${s.method} ${s.path}`);
  assert.deepEqual(unscreened, [], 'every write of the run went out through the run\'s barrier');
});

// The page placement (sdk-build.js appWriters.placeViews -> genpage-sdk.js placeInApp) writes the app inside the page backend, and asks
// the barrier's app check first (beforeAppWrite -> publishTablesBeforeApp -> checkAppWrite). Handing the backend the barrier screens its
// requests too, but adds no second app check: the placement's write is checked once, and the screen then lets the app write through.
test('the page placement\'s app write is checked by checkAppWrite exactly once while the barrier withholds an unrelated table', async (t) => {
  const appSpec = pageAppSpec({
    dataSources: ['contoso_project'],
    extra: { appShell: { areas: [{ label: 'Work', groups: [{ label: 'Plan', subAreas: [{ entity: 'contoso_other' }, { page: 'overview', title: 'Overview' }] }] }] } },
  });
  appSpec.entities = [
    { schemaName: 'contoso_project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] },
    { schemaName: 'contoso_other', displayName: 'Other', pluralName: 'Others', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] },
  ];
  const { run, checks, sent } = await runPageBuild(t, appSpec, { onBarrier: (b) => b.block('contoso_unrelated', 'a declared view') });
  // The withheld table is the one thing the build did not finish (repair and rerun), so it ends 1 for it, and for nothing else.
  assert.match(String(run.thrown && run.thrown.message), /did not finish what the spec asks for: table contoso_unrelated was not published: a declared view ended refused or unknown after saving[^;]*; repair and rerun$/);
  assert.equal(run.exitCode, 1);
  // The placement pins the default view of the page's table: an AddAppComponents naming a view, then the app's publish.
  const isAppPublish = (s) => s.method === 'POST' && s.path === '/PublishXml' && /<appmodule>/.test(s.text);
  const pin = sent.findLastIndex((s) => s.method === 'POST' && s.path === '/AddAppComponents' && /savedquery/.test(s.text));
  assert.ok(pin > sent.findIndex(PAGE_SEND), 'the placement writes the app after the page is written');
  const before = sent.slice(0, pin).findLastIndex(isAppPublish);
  const after = sent.findIndex((s, i) => i > pin && isAppPublish(s));
  assert.ok(before >= 0 && after > pin, 'the app was published before the placement, and the placement publishes it');
  // `at`: how many sends reached the socket when the check was made. One check between the app's previous publish and the pin.
  assert.deepEqual(checks.filter((c) => c.at > before && c.at <= pin).map((c) => c.verdict), [{ ok: true }], 'one app check for the placement\'s write');
  assert.equal(checks.filter((c) => c.at > pin && c.at <= after).length, 0, 'and none again before its publish');
  // The placement's writes went through the run's barrier's screen, which let them through unchanged.
  const placement = sent.slice(before + 1, after + 1).filter((s) => s.method !== 'GET');
  assert.deepEqual(placement.map((s) => `${s.method} ${s.path.replace(/\(.*$/, '')}`), ['PATCH /sitemaps', 'POST /AddAppComponents', 'POST /PublishXml']);
  assert.deepEqual(placement.map((s) => s.by), [0, 0, 0]);
});

// The page backend over the real bundled SDK and the lifecycle fake, with and without a barrier in each state a build reaches. A barrier
// that withholds nothing of a page — inert, a blocked or held table, a routed table, a live create pin — lets the page's change set and
// publish go out byte for byte as an ungated backend sends them. Only a barrier that withholds every publish refuses the page publish.
const SOURCE = PAGE_SOURCE;
const PIN_ID = 'a1d1e2a3-0000-4000-8000-000000000001';
const STATES = {
  inert: () => barriers.createPublicationBarrier(),
  'a blocked table': () => { const b = barriers.createPublicationBarrier(); b.block('contoso_project', 'a declared view'); return b; },
  'a hold': () => { const b = barriers.createPublicationBarrier(); b.hold('settle', [{ type: 'table', table: 'contoso_project' }], [], 'a declared dashboard'); return b; },
  'a route': () => { const b = barriers.createPublicationBarrier(); b.route('contoso_project', 'a managed group'); return b; },
  'a live pin': () => {
    const b = barriers.createPublicationBarrier();
    // A pin holds only on a transport the barrier gates (gatesTransport), as the build's own client is before any create is pinned.
    b.gateRequest(() => {});
    b.pinCreate({ collection: 'savedqueries', idField: 'savedqueryid', id: PIN_ID, matches: () => true });
    return b;
  },
};

async function createPage(publicationBarrier, { through } = {}) {
  // The lifecycle fake (helpers/fake-lifecycle-org.js), loaded with the id source the build above needs too.
  const org = makeOrg();
  const writes = [];
  const request = async (req) => {
    if (req.method !== 'GET') {
      const text = req.body == null ? '' : Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body);
      writes.push(`${req.method} ${new URL(req.url).pathname.replace(/^\/api\/data\/v9\.\d/, '')}\n${text
        .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>')
        .replace(/(batch|changeset)_[\w-]+/g, '$1_x')}`);
    }
    return org.request(req);
  };
  const genpage = makeGenpageSdk(org.origin, {
    request,
    ...(publicationBarrier ? { publicationBarrier } : {}),
    createHttpClient: (env, options) => realCreateClient(env, { ...options, getToken: () => FAKE_TOKEN, sleep: async () => {} }),
  });
  if (through) return { writes, ...(await through(genpage)) };
  try {
    const created = await genpage.create({ name: 'Overview', source: Buffer.from(SOURCE), dataSources: '', model: 'gpt-4.1', prompt: 'p', agentMessage: 'a' });
    return { writes, publish: created && created.publish && created.publish.kind };
  } finally {
    await genpage.dispose();
  }
}

// The engine route (host/engine-build-deps.js): an attempt's page backend is the lease's (Lease.genpage, made by the run's root over its
// publication gate), handed to the body through the invocation's own entry pair, and disposed by the runner once the attempt ends. The
// lease here is a test-loader stand-in for the root's; the body stands in for sdk-build.js pagesPhase, which uses `opts.genpage` when it
// is handed one. So what is proven is the hand-over: the body's page sends are the lease backend's, screened by the barrier that backend has.
async function createPageOnEngineEntry(publicationBarrier) {
  const { entriesOver } = require('../lib/sdk-build-entry.js');
  const { engineBuildDeps } = require('../host/engine-build-deps.js');
  return createPage(publicationBarrier, { through: async (backend) => {
    let disposed = 0;
    const leaseBackend = Object.freeze({ create: (...a) => backend.create(...a), dispose: async () => { disposed += 1; return backend.dispose(); } });
    let publish;
    const pair = entriesOver(async (spec, opts) => {
      const created = await opts.genpage.create({ name: 'Overview', source: Buffer.from(SOURCE), dataSources: '', model: 'gpt-4.1', prompt: 'p', agentMessage: 'a' });
      publish = created && created.publish && created.publish.kind;
      return { ok: true };
    }).createEngineEntry();
    const built = Object.freeze({ withAttempt: async (kind, work) => {
      let state = 'ready';
      try {
        return await work(Object.freeze({ ops: pair.seal(Object.freeze({}), { state: () => state, creates: leaseCreates, bound: {} }), genpage: async () => leaseBackend }));
      } finally { state = 'finished-ok'; }
    } });
    const deps = engineBuildDeps(built, pair.run, { spec: { pages: [{ key: 'overview' }] }, opts: { checkCollisions: false }, disposed: () => {} });
    await deps.runBuild({ pages: [{ key: 'overview' }] }, { publicationBarrier: 'the command\'s, never handed on', sdk: null });
    assert.equal(disposed, 1, 'the runner disposes the lease\'s page backend once');
    return { publish };
  } });
}

test('on the engine entry an attempt\'s page sends go through the lease\'s page backend and the barrier it was made with, exactly as the build\'s own', async () => {
  const ungated = await createPage(null);
  for (const [state, make] of Object.entries(STATES)) {
    const viaEngine = await createPageOnEngineEntry(make());
    assert.deepEqual(viaEngine.writes, ungated.writes, state);
    assert.equal(viaEngine.publish, ungated.publish, state);
  }
  // Withheld by the lease backend's barrier, so screened by it: a barrier that withholds every publish refuses the page publish here too.
  const withheld = await createPageOnEngineEntry(barriers.createWithholdAllBarrier('a command that publishes nothing'));
  assert.deepEqual(withheld.writes.map((w) => w.split('\n')[0]), ['POST /$batch']);
  assert.equal(withheld.publish, 'failed');
});

// The inline verify on the engine route (host/engine-build-deps.js `verify`, build-model-app.js `verifyOver`): it runs in a post lease
// and reads only through what that lease hands it. The lease's provision SDK client is a trap, so a translation export, a page
// read or an isolated read made through anything else is seen; the reader is the command's real one (inlineVerifyReader over readerFor).
test('on the engine entry the inline verify reads through its post lease\'s own readers and translation export, and never a reader of its own', async () => {
  const { engineBuildDeps } = require('../host/engine-build-deps.js');
  const { inlineVerifyReader } = require('../build-model-app.js');
  const { exportZip, workbookXml } = require('./helpers/translation-export.js');
  const archive = exportZip(workbookXml({ languages: [1033, 3082], captions: [{ entity: 'contoso_project', id: '{0b0c0d0e-0000-4000-8000-000000000001}', texts: { 1033: 'Details', 3082: 'Detalles' } }] }));
  const workspaceDir = makeTempDir('engine-verify-');
  const app = { app: { uniqueName: 'contoso_app' }, pages: [{ key: 'overview' }] };
  let reached;
  for (const translationExport of [async (name) => { reached.push(`translation export of ${name}`); return archive; }, undefined]) {
    reached = [];
    const trap = (what) => (..._a) => { reached.push(what); throw new Error(`the verify reached ${what}`); };
    const backend = Object.freeze({ enumerateEnv: async () => { reached.push('lease page backend'); return { ok: true, ids: ['page-1'] }; }, dispose: async () => ({ removed: true }) });
    const lease = Object.freeze({
      provisionSdk: Object.freeze({ dataverse: Object.freeze({ get: trap('the provision SDK client'), post: trap('the provision SDK client') }) }),
      isolatedReader: async () => { reached.push('lease isolated reader'); throw new Error('read on the lease\'s isolated reader'); },
      commandStateClient: Object.freeze({ request: trap('the command-state client') }),
      genpage: async () => backend,
      ...(translationExport ? { translationExport } : {}),
    });
    const kinds = [];
    const built = Object.freeze({ withAttempt: async (kind, work) => { kinds.push(kind); return work(lease); } });
    const disposals = [];
    const deps = engineBuildDeps(built, async () => assert.fail('the verify must not run a build'), {
      spec: app, opts: { checkCollisions: false }, disposed: (result) => disposals.push(result),
      verifyOver: async (s, l, genpage, verifyOpts, readers) => {
        assert.equal(l, lease, 'the verify reads over the post lease itself');
        assert.equal(genpage, backend, 'the verify\'s page backend is the lease\'s');
        assert.deepEqual(verifyOpts, { strict: true });
        assert.equal(readers.themeRunFor(l.provisionSdk), undefined, 'a post lease has no theme run to hand on');
        const reader = inlineVerifyReader(l, s, { genpage, workspaceDir, ...readers });
        assert.deepEqual(await reader.existenceIds(), ['page-1']);
        await assert.rejects(reader.declaredForm('0b0c0d0e-0000-4000-8000-000000000002'), /the lease's isolated reader/);
        return reader.translationLabels('contoso_solution');
      },
    });
    const labels = await deps.verify(app, { strict: true });
    assert.deepEqual(kinds, ['post']);
    assert.deepEqual(disposals, [{ removed: true }], 'the lease\'s page backend is disposed once the verify ends');
    if (translationExport) {
      assert.equal(labels.ok, true, labels.reason);
      assert.deepEqual(labels.languages, [1033, 3082]);
      assert.deepEqual(reached, ['lease page backend', 'lease isolated reader', 'translation export of contoso_solution']);
    } else {
      assert.equal(labels.ok, false, 'a lease without a translation export reader leaves the captions unverified');
      assert.deepEqual(reached, ['lease page backend', 'lease isolated reader'], 'and exports nothing through the provision SDK instead');
    }
  }
});

test('under every barrier state a build reaches, the page change set and publish go out exactly as an ungated backend sends them', async () => {
  const ungated = await createPage(null);
  assert.deepEqual(ungated.writes.map((w) => w.split('\n')[0]), ['POST /$batch', 'POST /PublishXml']);
  assert.equal(ungated.publish, 'verified');
  for (const [state, make] of Object.entries(STATES)) {
    const gated = await createPage(make());
    assert.deepEqual(gated.writes, ungated.writes, state);
    assert.equal(gated.publish, ungated.publish, state);
  }
});

test('a barrier that withholds every publish refuses the page publish: a build never makes one, so the hand-over cannot do this to a build', async () => {
  // createWithholdAllBarrier is the barrier of a command that may publish nothing at all; build-model-app.js makes the ordinary one.
  const gated = await createPage(barriers.createWithholdAllBarrier('a command that publishes nothing'));
  assert.deepEqual(gated.writes.map((w) => w.split('\n')[0]), ['POST /$batch']);
  assert.equal(gated.publish, 'failed');
});

// On the engine route the page backend is made by the build root's reader part over the lease's own session, whose sends the run's
// publication barrier screens as it screens every other: the maker is handed no barrier at all, so none can be left out or swapped.
// build-root-reader-ports.test.js drives a real backend's publish through that barrier.
test('on the engine root the page backend\'s maker is handed the lease\'s client and the environment, and no barrier', async () => {
  const { witness, noDryCreate, noRootReads } = require('./helpers/build-root-witness.js');
  const barrier = barriers.createPublicationBarrier();
  const handed = [];
  const readers = { isolatedReader: () => async () => ({ sdk: {}, dispose: () => {} }), genpage: async (...args) => { handed.push(args); return { dispose: () => ({ left: [] }) }; }, dryCreate: noDryCreate, ...noRootReads };
  const w = await witness({ readers, writeRootExtra: { barrier } });
  try {
    await w.built.withAttempt('attempt', async (lease) => { await lease.genpage(); });
    assert.equal(w.counts.writeRoots[0].barrier, barrier, 'the write root was composed with it');
    assert.equal(handed.length, 1);
    assert.deepEqual(handed[0].slice(1), [w.server.origin], 'the client and the environment, nothing more');
    assert.ok(!Object.values(handed[0][0]).includes(barrier) && handed[0][0] !== barrier);
  } finally { await w.built.settle({ r: { ok: true }, thrown: null }); await w.server.close(); }
});
