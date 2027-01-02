'use strict'; // @test area=build layer=unit kind=behaviour
// One publication authority per build: the run's publication barrier (host/publication-barrier.js) decides every send of the build,
// the page backend's included. A page backend gates its HTTP client only when it is handed the barrier (host/genpage-sdk.js,
// `publicationBarrier`), so these tests drive the real page backend over the fake environment, and the engine route's hand-over of the
// lease's backend, and look at what reached the socket. The command line's own run over the page backend is the route oracle's (build/page-new).
require('../helpers/own-temp-folder.js');

// The build's writer takes createAppPublication when it loads, so the watch is in place before anything here can load it: a test that sets
// `onPublicationPort` is handed the app-publication port each build makes (engine/features/app/app-publication-policy.js).
const appPublicationPolicy = require('../../../../../../plugins/model-apps/engine/features/app/app-publication-policy.js');
const { createAppPublication } = appPublicationPolicy;
let onPublicationPort = null;
appPublicationPolicy.createAppPublication = (...args) => {
  const port = createAppPublication(...args);
  if (onPublicationPort) onPublicationPort(port);
  return port;
};

const assert = require('node:assert/strict');
const { leaseCreates } = require('../helpers/plain-configuration-lease.js');
const test = require('node:test');

// The page backends below are handed a real HTTP client over a fake token, so no test asks the Azure CLI for one.
const realCreateClient = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js').createAzHttpClient;
const FAKE_TOKEN = 'fake-page-token-0123456789abcdef';

const { makeTempDir } = require('../helpers/temp-dirs.js');
const { makeOrg } = require('../helpers/route-oracle-org.js');
const barriers = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { makeGenpageSdk } = require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js');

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
  const { entriesOver } = require('../../../../../../plugins/model-apps/engine/build/entry-pair.js');
  const { engineBuildDeps } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-deps.js');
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
  const { engineBuildDeps } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-deps.js');
  const { inlineVerifyReader } = require('../../../../../../plugins/model-apps/scripts/build-model-app.js');
  const { exportZip, workbookXml } = require('../helpers/translation-export.js');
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
  const { witness, noDryCreate, noRootReads } = require('../helpers/build-root-witness.js');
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

// The page placement (sdk-build.js appWriters.placeViews -> genpage-sdk.js placeInApp) writes the app inside the page backend, and asks
// the barrier's app check first (beforeAppWrite -> publishTablesBeforeApp -> checkAppWrite). On the engine route the run's barrier is
// the one host/build-write-parts.js makes, and the page backend is the lease's: the placement's write is still checked once, and the
// screen then lets the app write through. Driven through the real command line (helpers/reach-cli.js runEntry, which takes the engine
// route) over the fake environment, with every barrier the run makes watched.
test('on the engine route the page placement\'s app write is checked by checkAppWrite exactly once while the barrier withholds an unrelated table', async (t) => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { runEntry } = require('../helpers/reach-cli.js');
  const { ENVIRONMENT, answerWith, spec } = require('../helpers/route-oracle-org.js');
  const appSpec = spec({
    entities: [
      { schemaName: 'contoso_project', displayName: 'Project', pluralName: 'Projects', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] },
      { schemaName: 'contoso_other', displayName: 'Other', pluralName: 'Others', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] },
    ],
    pages: [{ key: 'overview', name: 'Overview Page', purpose: 'A page.', dataSources: ['contoso_project'], source: { kind: 'tsx', codeFile: 'OverviewPage.tsx' } }],
    appShell: { areas: [{ label: 'Work', groups: [{ label: 'Plan', subAreas: [{ entity: 'contoso_other' }, { page: 'overview', title: 'Overview' }] }] }] },
  });
  const app = makeTempDir('page-placement-check-');
  fs.writeFileSync(path.join(app, 'OverviewPage.tsx'), "import * as React from 'react';\nexport default function OverviewPage() { return <div>Overview</div>; }\n");
  fs.writeFileSync(path.join(app, 'app-spec.json'), JSON.stringify(appSpec, null, 2));
  // Each barrier the run makes is watched: the screens it hands out note each request they let through — the transport gateRequest
  // wraps, and publishScreen's `screen`, which the engine's dispatch facets (engine/gates/dispatch-facets.js) ask — and the socket names
  // the barrier that let a send through (`by`, or -1). The engine host's socket is an in-memory https agent that hands `request` a new
  // object (helpers/reach-cli.js engineRouteOver), so a send is matched to what a barrier let through by its method and URL. Each
  // checkAppWrite verdict is kept with how many sends had reached the socket when it was asked (`at`). The run's barrier withholds a
  // table the app does not hold, so the app check has something to look past.
  const made = [];
  const screened = [];
  const checks = [];
  const sent = [];
  const keyOf = (method, url) => `${String(method).toUpperCase()} ${decodeURIComponent(new URL(url).href)}`;
  const realCreate = barriers.createPublicationBarrier;
  t.mock.method(barriers, 'createPublicationBarrier', (...args) => {
    const barrier = realCreate(...args);
    const index = made.length;
    made.push(barrier);
    const realGate = barrier.gateRequest;
    barrier.gateRequest = function watchedGate(inner) {
      return realGate.call(this, (req) => { screened.push({ key: keyOf(req.method, req.url), index }); return inner(req); });
    };
    const realScreen = barrier.publishScreen;
    barrier.publishScreen = function watchedScreen(...screenArgs) {
      const port = realScreen.apply(this, screenArgs);
      return Object.freeze({ ...port, screen(req, ...rest) {
        const verdict = port.screen(req, ...rest);
        if (verdict && verdict.req) screened.push({ key: keyOf(verdict.req.method, verdict.req.url), index });
        return verdict;
      } });
    };
    const realCheck = barrier.checkAppWrite;
    barrier.checkAppWrite = function watchedCheck(...checkArgs) {
      const verdict = realCheck.apply(this, checkArgs);
      checks.push({ at: sent.length, verdict });
      return verdict;
    };
    barrier.block('contoso_unrelated', 'a declared view');
    return barrier;
  });
  const answer = answerWith({});
  const shared = {};
  const request = async (req) => {
    const { url, method, headers, body } = req;
    const { pathname, search } = new URL(url);
    const text = body == null ? '' : Buffer.isBuffer(body) ? body.toString('utf8') : String(body);
    const apiPath = decodeURIComponent(pathname + search).replace(/^\/api\/data\/v9\.\d/, '');
    const let_ = screened.findIndex((m) => m.key === keyOf(method, url));
    sent.push({ method, path: apiPath.replace(/\?.*$/, ''), text, by: let_ < 0 ? -1 : screened.splice(let_, 1)[0].index });
    const response = await answer({ url, method, headers, path: apiPath, text }, shared);
    assert.ok(response, `${method} ${pathname}: the fake must answer every send`);
    return { statusCode: response.status, headers: response.headers, body: response.body };
  };
  const cwd = process.cwd();
  process.chdir(app);
  let run;
  try {
    run = await runEntry('build-model-app.js', {
      argv: ['--env', ENVIRONMENT, '--spec', '@app-spec.json', '--apply', '--non-interactive'],
      request,
      auth: { preflightAuth: async () => ({ ok: true }) },
      requires: { './host/entity-provision.js': { ...require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js'), resolveAuthoringLanguage: async () => 1033 } },
    });
  } finally {
    process.chdir(cwd);
  }
  assert.equal(run.engineHost, true, 'the build ran on the engine host');
  assert.equal(made.length, 1, 'the run makes one publication barrier');
  // The withheld table is the one thing the build did not finish (repair and rerun), so it ends 1 for it, and for nothing else.
  assert.match(String(run.thrown && run.thrown.message), /did not finish what the spec asks for: table contoso_unrelated was not published: a declared view ended refused or unknown after saving[^;]*; repair and rerun$/);
  assert.equal(run.exitCode, 1);
  // The placement pins the default view of the page's table: an AddAppComponents naming a view, then the app's publish.
  const isPageSend = (s) => s.method === 'POST' && s.path === '/$batch' && /^(POST|PATCH) \S+\/uxagentprojects(\(| )/m.test(s.text);
  const isAppPublish = (s) => s.method === 'POST' && s.path === '/PublishXml' && /<appmodule>/.test(s.text);
  const pin = sent.findLastIndex((s) => s.method === 'POST' && s.path === '/AddAppComponents' && /savedquery/.test(s.text));
  assert.ok(pin > sent.findIndex(isPageSend) && sent.findIndex(isPageSend) >= 0, 'the placement writes the app after the page is written');
  const before = sent.slice(0, pin).findLastIndex(isAppPublish);
  const after = sent.findIndex((s, i) => i > pin && isAppPublish(s));
  assert.ok(before >= 0 && after > pin, 'the app was published before the placement, and the placement publishes it');
  assert.deepEqual(checks.filter((c) => c.at > before && c.at <= pin).map((c) => c.verdict), [{ ok: true }], 'one app check for the placement\'s write');
  assert.equal(checks.filter((c) => c.at > pin && c.at <= after).length, 0, 'and none again before its publish');
  // The placement's writes went through the run's barrier's screen, which let them through unchanged.
  const placement = sent.slice(before + 1, after + 1).filter((s) => s.method !== 'GET');
  assert.deepEqual(placement.map((s) => `${s.method} ${s.path.replace(/\(.*$/, '')}`), ['PATCH /sitemaps', 'POST /AddAppComponents', 'POST /PublishXml']);
  assert.deepEqual(placement.map((s) => s.by), [0, 0, 0]);
});

// An app that holds an exact Main-form list has one publisher, the build's SDK, which holds the list and withholds the app's publish while the
// app's Main forms are not that list. Its three moments in a build: the publish after the push that saved the list, the default-view placement
// (appWriters.placeViews: the page backend pushes the app with its own SDK, which holds no list, and hands the publish back), and the final
// flush, which publishes what is still owed. The SDK lets its guard go once it has seen the list published, so a later publish is checked by the
// build itself (app-publication-policy.js withheldByDrift). Watched on the wire, over the real vendored SDK and the real page backend: each app PublishXml that
// was sent, plain or inside the SDK's guarded change set, and each answer reported to the app-publication port, in order. The build's SDK is
// not wrapped, so what is seen is the ownership of the publish and nothing a wrapper adds.
const PUBLISH_MOMENTS = [
  // [the app's other Main form, what happens at each moment, how the build ends]
  ['stays out of the app: each publish is sent once, and the flush owes none', {},
    ['PublishXml', 'reported accepted', 'placement', 'PublishXml', 'reported accepted', 'flush'], undefined],
  ['is put back before the first publish and taken out before the flush: only the flush publishes', { putBack: 'publish', takenOut: true },
    ['reported APP_MAIN_FORM_PUBLISH_WITHHELD', 'placement', 'reported APP_MAIN_FORM_PUBLISH_WITHHELD', 'flush', 'PublishXml', 'reported accepted'], undefined],
  ['is put back after the first publish, just before the placement: nothing more is published', { putBack: 'placement' },
    ['PublishXml', 'reported accepted', 'placement', 'reported APP_MAIN_FORM_PUBLISH_WITHHELD', 'flush', 'reported APP_MAIN_FORM_PUBLISH_WITHHELD'], 'APP_MAIN_FORM_PUBLISH_WITHHELD'],
  ['is put back before the first publish and stays: no publish is sent', { putBack: 'publish', takenOut: false },
    ['reported APP_MAIN_FORM_PUBLISH_WITHHELD', 'placement', 'reported APP_MAIN_FORM_PUBLISH_WITHHELD', 'flush', 'reported APP_MAIN_FORM_PUBLISH_WITHHELD'], 'APP_MAIN_FORM_PUBLISH_WITHHELD'],
];
for (const [what, { putBack, takenOut }, expected, halt] of PUBLISH_MOMENTS) {
  test(`an app with an exact Main-form list is published by the build's SDK alone, after the push, at the placement and at the flush; its other Main form ${what}`, async (t) => {
    const fs = require('node:fs');
    const path = require('node:path');
    const { appPinServer } = require('../helpers/app-pin-server.js');
    const { membershipSpec, FORM_B } = require('../helpers/app-membership-sdk.js');
    const { PAGE_TYPE_PATH, withPageType } = require('../helpers/page-component-type.js');
    const { standIn } = require('../helpers/sdk-views.js');
    const { runSdkBuild } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
    const PAGE_ID = '99999999-0000-4000-8000-000000000031';
    const PAGE_VIEW = '66666666-0000-4000-8000-000000000031';
    const ORIGIN = 'https://contoso.crm.dynamics.com';

    // The pin server models the app and its components. What else a build with a page reads is answered in front of it: the system tables'
    // entity sets, the app's icon and its solution (both exist), the page table's component type, and the default view the placement pins.
    const server = appPinServer(t);
    const { get } = server.httpClient;
    const SETS = { webresource: 'webresourceset', appmodule: 'appmodules', appmodulecomponent: 'appmodulecomponents', solution: 'solutions', solutioncomponent: 'solutioncomponents', sitemap: 'sitemaps', savedquery: 'savedqueries' };
    const pageType = withPageType(get);
    const bodyOf = (url) => {
      const definition = /EntityDefinitions\(LogicalName='([a-z]+)'\)/.exec(url);
      if (definition && SETS[definition[1]]) return { EntitySetName: SETS[definition[1]], LogicalName: definition[1] };
      if (url.includes('/webresourceset')) return { value: [{ webresourceid: '88888888-0000-4000-8000-000000000031', name: 'contoso_membership_icon' }] };
      if (url.includes('/solutions?')) return { value: [{ solutionid: '99999999-0000-4000-8000-000000000032' }] };
      if (url.includes('/savedqueries') && url.includes('isdefault eq true')) return { value: [{ savedqueryid: PAGE_VIEW }] };
      return null;
    };
    server.httpClient.get = async (url) => {
      const decoded = decodeURIComponent(url);
      if (decoded.endsWith(PAGE_TYPE_PATH)) return pageType(PAGE_TYPE_PATH);
      const body = bodyOf(decoded);
      return body ? { status: 200, headers: {}, body } : get(url);
    };
    await server.sdk.initWorkspace();
    const query = server.sdk.queryRecords.bind(server.sdk);
    standIn(server.sdk, {
      queryRecords: async (type, options = {}) => (type === 'webresource' && /_pagemanifest/.test(options.filter || '') ? [] : query(type, options)),
      createWebResource: async () => ({ id: '88888888-0000-4000-8000-000000000032' }),
      updateWebResource: async () => ({}),
    });

    // One list, in order: the server's own list of requests, with a line of this test's put in it at each moment and each report.
    //   POST https://.../PublishXml {"ParameterXml":"<importexportxml><appmodules><appmodule>..."}
    //   BATCH PATCH /appmodules(...) {} | POST /PublishXml {"ParameterXml":"...<appmodule>..."}
    const { requests, members } = server.state;
    const say = (line) => requests.push(`SEEN ${line}`);
    const seen = () => requests.flatMap((line) => (line.startsWith('SEEN ') ? [line.slice('SEEN '.length)]
      : /^(POST|BATCH) /.test(line) && line.includes('/PublishXml') && line.includes('<appmodule>') ? ['PublishXml'] : []));
    const report = (answer) => {
      const { kind, error } = (answer && answer.publish) || {};
      say(`reported ${['submitted', 'verified', 'unverifiable'].includes(kind) ? 'accepted' : (error && error.code) || String(kind)}`);
    };
    let ports = 0;
    onPublicationPort = (port) => {
      ports += 1;
      const { publishApp, noteAppPublication, flush } = port;
      // publishApp and the flush judge the answer they get themselves; a publish made elsewhere is handed to noteAppPublication. So an answer
      // that went both ways is two lines here.
      port.publishApp = async (appId) => {
        if (putBack === 'publish') members.add(`60:${FORM_B}`); // as another maker could, once the push had taken it out
        const answer = await publishApp(appId);
        report(answer);
        return answer;
      };
      port.noteAppPublication = async (appId, outcome) => { report(outcome.answer); return noteAppPublication(appId, outcome); };
      port.flush = async () => {
        if (takenOut) members.delete(`60:${FORM_B}`);
        say('flush');
        const out = await flush();
        for (const _id of out.published) say('reported accepted');
        for (const { code } of [...out.withheld, ...out.failed]) say(`reported ${code}`);
        return out;
      };
    };
    t.after(() => { onPublicationPort = null; });

    // The page itself is written by a stand-in; the placement is the real backend's.
    const backend = makeGenpageSdk(ORIGIN, { httpClient: server.httpClient });
    t.after(() => backend.dispose());
    const live = [];
    const written = (options) => ({ pageId: PAGE_ID, name: options.name, publish: { kind: 'verified' }, warnings: [] });
    const genpage = {
      enumerateEnv: async () => ({ ok: true, ids: live.map((row) => row.pageId), pages: live }),
      create: async (options) => { live.push({ pageId: PAGE_ID, name: options.name }); return written(options); },
      update: async (_id, options) => written(options),
      placeInApp: async (appId, options) => { say('placement'); if (putBack === 'placement') members.add(`60:${FORM_B}`); return backend.placeInApp(appId, options); },
    };
    const appDir = makeTempDir('page-publish-owner-');
    fs.writeFileSync(path.join(appDir, 'overview.tsx'), PAGE_SOURCE);
    const spec = {
      ...membershipSpec({ hidden: false }), schemaVersion: 2,
      pages: [{ key: 'overview', name: 'Overview', dataSources: ['contoso_other'], source: { kind: 'tsx', codeFile: 'overview.tsx' } }],
    };
    spec.app.mainFormsOnUpdate = 'exact';
    // The barrier is named: the build's own is made by a function sdk-build.js took when it loaded, which can be the watched one of the test above.
    const result = await runSdkBuild(spec, {
      sdk: server.sdk, apply: true, phases: ['app-shell', 'pages'], appDir, env: ORIGIN, genpage, allowDestructive: true, publish: false,
      publicationBarrier: barriers.createPublicationBarrier(), warn: () => {}, log: () => {},
    }).catch((error) => ({ error }));
    assert.deepEqual(seen(), expected, result.error && result.error.stack);
    assert.equal(ports, 1, 'one app-publication port decides them all');
    assert.equal(result.error && result.error.code, halt, result.error && result.error.stack);
  });
}
