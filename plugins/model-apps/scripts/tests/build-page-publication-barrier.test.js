'use strict'; // @test area=build layer=unit kind=behaviour
// One publication authority per build: the run's publication barrier (lib/publication-barrier.js) decides every send of the build,
// the page backend's included. A page backend gates its HTTP client only when it is handed the barrier (lib/genpage-sdk.js,
// `publicationBarrier`), so these tests drive the real page backend over the fake environment, and the engine route's hand-over of the
// lease's backend, and look at what reached the socket. The command line's own run over the page backend is the route oracle's (build/page-new).
require('./helpers/own-temp-folder.js');

const assert = require('node:assert/strict');
const { leaseCreates } = require('./helpers/plain-configuration-lease.js');
const test = require('node:test');

// The page backends below are handed a real HTTP client over a fake token, so no test asks the Azure CLI for one.
const realCreateClient = require('../lib/sdk-http-client.js').createAzHttpClient;
const FAKE_TOKEN = 'fake-page-token-0123456789abcdef';

const { makeTempDir } = require('./helpers/temp-dirs.js');
const { makeOrg } = require('./helpers/route-oracle-org.js');
const barriers = require('../lib/publication-barrier.js');
const { makeGenpageSdk } = require('../lib/genpage-sdk.js');

const PAGE_SOURCE = "import * as React from 'react';\nexport default function OverviewPage() { return <div>Overview</div>; }\n";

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
