'use strict'; // @test area=hosts layer=root kind=behaviour
// Engine-route pieces held on their own, apart from any recording: the Node peer the route oracle's recorder answers a product-route
// run's sends through (helpers/route-parity-node-request.js), the logical clock and jitter supply that run keeps
// (helpers/route-parity-clock.js), the build write root's compat clients (one per origin, made at that origin's first GET), and the
// changed-only flow's certification read inside the build's end. The recordings themselves are held by record-route-oracle.js --check.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const recorder = require('../helpers/route-oracle-recorder.js');
const { tempDir } = require('../helpers/route-oracle-kit.js');
// Loaded here, not in a test: its folders' removal (helpers/temp-dirs.js) is a hook on whichever test is running when it loads, so a later
// test's certificate folder would outlive the file.
const { makeTestCertificate } = require('../helpers/test-certificate.js');

const { createNodeRequest } = require('../helpers/route-parity-node-request.js');
const ORIGIN = 'https://contoso.crm.dynamics.com';
const turn = () => new Promise((resolve) => setImmediate(resolve));

function bridge(answer = () => ({ status: 200, headers: { 'content-type': 'application/json' }, body: '{}' })) {
  const served = [];
  const cuts = [];
  const request = createNodeRequest({
    origin: ORIGIN,
    serve: async (req) => { served.push(req); return answer(req); },
    refuse: () => { throw new Error('route parity: refused'); },
    interrupted: (what) => cuts.push(what),
  });
  return { request, served, cuts };
}

// Sends one request as the adapter does — wait for the socket, hand over the pieces, end — and gathers what came back.
async function exchange(request, pieces, { href = `${ORIGIN}/api/data/v9.0/WhoAmI`, method = 'POST' } = {}) {
  const req = request(href, { method, headers: { Accept: 'application/json' }, timeout: 1000 });
  const seen = { events: [], body: '' };
  req.on('error', (err) => seen.events.push(`error:${err.code}`));
  req.on('response', (res) => {
    seen.events.push(`response:${res.statusCode}`);
    res.on('data', (b) => { seen.body += b; });
    res.on('aborted', () => seen.events.push('aborted'));
    res.on('end', () => seen.events.push(`end:${res.complete}`));
  });
  await new Promise((resolve) => req.once('socket', resolve));
  if (pieces === null) req.end();
  else { for (const p of pieces.slice(0, -1)) req.write(p); req.end(pieces[pieces.length - 1]); }
  for (let i = 0; i < 4; i += 1) await turn();
  return seen;
}

test('the Node peer serves each request once, its pieces joined in order, and tells an absent body from an empty one', async () => {
  const { request, served } = bridge();
  const seen = await exchange(request, ['{"a":', '1', '}']);
  assert.equal(served.length, 1);
  assert.equal(served[0].body.toString('utf8'), '{"a":1}');
  assert.deepEqual(seen.events, ['response:200', 'end:true']);
  await exchange(request, null, { method: 'GET' });
  await exchange(request, ['']);
  assert.equal(served.length, 3);
  assert.equal(served[1].body, undefined);
  assert.equal(served[2].body.length, 0);
});

test('the Node peer tells a reset before the headers from an answer cut after them', async () => {
  const lost = bridge(() => ({ lost: 'ECONNRESET', message: 'socket hang up' }));
  assert.deepEqual((await exchange(lost.request, ['x'])).events, ['error:ECONNRESET']);
  const cut = bridge(() => ({ status: 200, headers: {}, chunks: ['{"v":', '1}'], cutAfter: 1 }));
  const seen = await exchange(cut.request, ['x']);
  assert.deepEqual(seen.events, ['response:200', 'aborted']);
  assert.equal(seen.body, '{"v":');
});

test('the Node peer refuses another origin, a retargeted request and a callback, and reports a request cut in its own body', async () => {
  const { request, served, cuts } = bridge();
  for (const href of ['https://contoso.crm.dynamics.com.example/x', 'https://contoso.crm.dynamics.com:8443/x', 'http://contoso.crm.dynamics.com/x', 'https://u:p@contoso.crm.dynamics.com/x']) {
    assert.throws(() => request(href, { method: 'GET' }), /refused/, href);
  }
  assert.throws(() => request(`${ORIGIN}/x`, { method: 'GET', hostname: 'elsewhere.example' }), /refused/);
  assert.throws(() => request(`${ORIGIN}/x`, { method: 'GET' }, () => {}), /refused/);
  const req = request(`${ORIGIN}/x`, { method: 'POST', headers: {} });
  await new Promise((resolve) => req.once('socket', resolve));
  req.write('par');
  req.destroy();
  assert.equal(served.length, 0);
  assert.equal(cuts.length, 1);
  assert.match(cuts[0], /3 body byte/);
});

// The route clock over a fake loader: an HTTP client whose host is handed back as made, and the real node clock.
function routeClock({ logical }) {
  const { installRouteClock } = require('../helpers/route-parity-clock.js');
  const files = { http: path.join(recorder.PLUGIN_DIR, 'engine', 'transport', 'http-client.js'), clock: path.join(recorder.PLUGIN_DIR, 'scripts', 'host', 'node', 'clock.js') };
  const modules = { http: { createHttpClient: (url, host) => host }, clock: { createNodeClock: require(files.clock).createNodeClock } };
  const Module = { _load: (name) => modules[name], _resolveFilename: (name) => files[name] };
  const installed = installRouteClock({ Module, pluginDir: recorder.PLUGIN_DIR, workDir: null, logical, epoch: 1000 });
  const clock = Module._load('clock').createNodeClock();
  const cancel = (() => {
    let cancelled = false;
    const subs = new Set();
    return { isCancelled: () => cancelled, subscribe: (fn) => { subs.add(fn); return () => subs.delete(fn); }, fire: () => { cancelled = true; for (const fn of [...subs]) fn(); } };
  })();
  const host = Module._load('http').createHttpClient('https://contoso.crm.dynamics.com', { request: async () => ({ status: 503 }), sleep: (ms) => clock.sleep(ms, { cancel }) });
  return { ...installed, clock, cancel, host };
}

test('on the engine route a backoff wait elapses on the logical clock: overlapping waits share its timeline, each request recorded first', async () => {
  const { host, clock, cancel, sleeps, elapsed } = routeClock({ logical: true });
  await host.request({ method: 'GET', url: 'https://contoso.crm.dynamics.com/api/data/v9.0/savedqueries?$top=1' });
  const order = [];
  const long = host.sleep(300).then((v) => order.push(['long', v.kind, elapsed()]));
  const short = host.sleep(100).then((v) => order.push(['short', v.kind, elapsed()]));
  assert.deepEqual(sleeps, [{ owner: 'http', op: 'GET /api/data/v9.0/savedqueries', call: 1, attempt: 1, ms: 300 }, { owner: 'http', op: 'GET /api/data/v9.0/savedqueries', call: 1, attempt: 1, ms: 100 }]);
  await Promise.all([long, short]);
  assert.deepEqual(order, [['short', 'elapsed', 100], ['long', 'elapsed', 300]]);
  // A wait the client did not ask for (a deadline) is the node clock's own, in real time.
  const started = Date.now();
  assert.equal((await clock.sleep(40, { cancel })).kind, 'elapsed');
  assert.ok(Date.now() - started >= 35 && elapsed() === 300);
  // A cancel ends a logical wait at once, and the clock does not move for it.
  const cut = host.sleep(5000);
  cancel.fire();
  assert.deepEqual(await cut, { kind: 'cancelled' });
  assert.deepEqual(await host.sleep(10), { kind: 'cancelled' });
  assert.equal(elapsed(), 300);
});

// The jitter observer over a fake loader: a client whose `get` sends, draws, waits and sends again, as http-client.js `call` does,
// over the real node entropy (a run's engine reads its jitter from entropy.bytes(4)), and the whole build's draw and wait from a
// function compiled AS build-model-app.js, so its frames name that file and function as the real one's do.
function jitterRig({ supply = null } = {}) {
  const vm = require('node:vm');
  const { installRouteClock } = require('../helpers/route-parity-clock.js');
  const files = { http: path.join(recorder.PLUGIN_DIR, 'engine', 'transport', 'http-client.js'), entropy: path.join(recorder.PLUGIN_DIR, 'scripts', 'host', 'node', 'entropy.js'), build: path.join(recorder.PLUGIN_DIR, 'scripts', 'build-model-app.js') };
  const ownDraws = [];
  const entropyModule = { createNodeEntropy: () => ({ bytes: (n) => { ownDraws.push(n); return new Uint8Array(n).fill(0x80); } }) };
  const httpModule = {
    createHttpClient: (url, host) => ({
      async get(u, gap) {
        await host.request({ method: 'GET', url: u });
        await new Promise((resolve) => setTimeout(resolve, gap));
        const r = host.random();
        await host.sleep(1000 + Math.floor(r * 250));
        await host.request({ method: 'GET', url: u });
        return r;
      },
    }),
  };
  const Module = { _load: (name) => ({ http: httpModule, entropy: entropyModule })[name], _resolveFilename: (name) => files[name] };
  const evidence = [];
  const globals = { Math: { random: () => 0.75 }, setTimeout: (fn, ms) => { fn(); return ms; } };
  const installed = installRouteClock({ Module, pluginDir: recorder.PLUGIN_DIR, workDir: null, globals, evidence: (l) => evidence.push(l), supply });
  const entropy = Module._load('entropy').createNodeEntropy();
  const random = () => { const b = entropy.bytes(4); return (((b[0] << 24) >>> 0) + (b[1] << 16) + (b[2] << 8) + b[3]) / 0x100000000; };
  const client = Module._load('http').createHttpClient(ORIGIN, { request: async () => ({ status: 503 }), sleep: async () => ({ kind: 'elapsed' }), random });
  const build = vm.runInThisContext('(function backoffMs(G) { const ms = 3000 + Math.floor(G.Math.random() * 1000); return new Promise((resolve) => G.setTimeout(resolve, ms)); })', { filename: files.build });
  return { ...installed, client, evidence, ownDraws, wholeBuild: () => build(globals) };
}

test('each jitter draw and wait is keyed by the request it retries, even with a sibling in flight, and a supplied draw is drawn again at its source', async () => {
  const today = jitterRig();
  const [a, b] = await Promise.all([today.client.get(`${ORIGIN}/api/data/v9.0/accounts`, 20), today.client.get(`${ORIGIN}/api/data/v9.0/contacts`, 0)]);
  await today.wholeBuild();
  assert.deepEqual([a, b], [0x80808080 / 0x100000000, 0x80808080 / 0x100000000]);
  const keys = (rig) => rig.evidence.map(({ ev, op, call, attempt, k, fn, n, ms }) => [ev, op || fn, call || n, attempt, k, ms].filter((x) => x !== undefined).join(' '));
  assert.deepEqual(keys(today), [
    'draw GET /api/data/v9.0/contacts 1 1 1', 'sleep GET /api/data/v9.0/contacts 1 1 1125', 'slept GET /api/data/v9.0/contacts 1 1',
    'draw GET /api/data/v9.0/accounts 1 1 1', 'sleep GET /api/data/v9.0/accounts 1 1 1125', 'slept GET /api/data/v9.0/accounts 1 1',
    'draw backoffMs 1', 'sleep 3750',
  ]);
  // The engine run is given today's draws (other numbers here, so a supplied one is told from its own): each is the supplied one,
  // its own draw still taken, and the client and the whole build wait what the supplied numbers ask.
  const supply = today.evidence.filter((e) => e.ev === 'draw').map((d) => (d.owner === 'http' ? { ...d, u32: d.op.endsWith('accounts') ? 0x40000000 : 0xc0000000 } : { ...d, value: 0.25 }));
  const engine = jitterRig({ supply });
  const [c, d] = await Promise.all([engine.client.get(`${ORIGIN}/api/data/v9.0/accounts`, 20), engine.client.get(`${ORIGIN}/api/data/v9.0/contacts`, 0)]);
  await engine.wholeBuild();
  assert.deepEqual([c, d, engine.ownDraws], [0.25, 0.75, [4, 4]]);
  assert.deepEqual(engine.evidence.filter((e) => e.ev === 'sleep').map((e) => e.ms), [1187, 1062, 3250]);
  assert.ok(engine.evidence.every((e) => !e.unsupplied && !e.notAtSource));
  // A draw no supplied one has the key of is told: the supply is the whole of what the run may draw.
  const short = jitterRig({ supply: supply.slice(1) });
  await Promise.all([short.client.get(`${ORIGIN}/api/data/v9.0/accounts`, 20), short.client.get(`${ORIGIN}/api/data/v9.0/contacts`, 0)]);
  assert.deepEqual(short.evidence.filter((e) => e.unsupplied).map((e) => e.op), ['GET /api/data/v9.0/contacts']);
});

// The compat origins the build write root reads: the environment row on the BAP origin, the connections on the runtime one.
const ORG = 'https://contoso.crm.dynamics.com';
const BAP = 'https://api.bap.microsoft.com';
const RUNTIME = 'https://unitedstates.api.powerapps.com';
const ENV_ROW = `${BAP}/providers/Microsoft.BusinessAppPlatform/environments/11111111-1111-4111-8111-111111111111?api-version=2021-04-01`;
const CONNECTIONS = `${RUNTIME}/providers/Microsoft.PowerApps/connections?api-version=2016-11-01`;

test('the engine makes one compat client per origin, on the invocation\'s own agent and cancel, at that origin\'s first GET', async (t) => {
  const https = require('node:https');
  const auth = require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');
  const nt = require('../../../../../../plugins/model-apps/scripts/host/node-transport.js');
  const { loopbackAgent } = require('../helpers/write-root-probe.js');
  const { createBuildWriteRoot } = require('../../../../../../plugins/model-apps/engine/gates/write-root.js');
  const { makeThrottleBudget } = require('../../../../../../plugins/model-apps/engine/transport/throttle-budget.js');
  const { createNodeCancel } = require('../../../../../../plugins/model-apps/scripts/host/node/cancel.js');
  const PARTS = require.resolve('../../../../../../plugins/model-apps/scripts/host/build-write-parts.js');
  const built = [];
  const real = nt.nodeTransport;
  const cached = require.cache[PARTS];
  nt.nodeTransport = (origin, overrides) => { built.push({ origin, overrides }); return real(origin, overrides); };
  delete require.cache[PARTS];
  let writeRootOver;
  try { ({ writeRootOver } = require(PARTS)); } finally {
    nt.nodeTransport = real;
    if (cached) require.cache[PARTS] = cached; else delete require.cache[PARTS];
  }
  const certificate = makeTestCertificate();
  const seen = [];
  const held = [];
  const server = https.createServer({ key: certificate.key, cert: certificate.cert }, (req, res) => {
    req.resume();
    req.on('end', () => {
      seen.push({ url: `https://${req.headers.host}${req.url}`, authorization: req.headers.authorization });
      if (req.url.includes('hold')) { held.push(res); return; }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '2' });
      res.end('{}');
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const injected = loopbackAgent(server.address().port, certificate);
  const failing = new https.Agent();
  let defaulted = 0;
  failing.createConnection = () => { defaulted += 1; throw new Error('the default agent was used'); };
  const globalAgent = https.globalAgent;
  https.globalAgent = failing;
  const agents = [];
  const request = https.request;
  https.request = function counted(...args) {
    const options = args.find((a) => a !== null && typeof a === 'object' && !(a instanceof URL)) || {};
    agents.push(options.agent === injected ? 'injected' : options.agent === undefined ? 'default' : 'other');
    return Reflect.apply(request, this, args);
  };
  const tokens = { getPowerAppsToken: auth.getPowerAppsToken, getPowerAppsTokenAsync: auth.getPowerAppsTokenAsync, getAuthToken: auth.getAuthToken };
  const reads = [];
  // The compat client reads its credential with the asynchronous helper; a synchronous read would be recorded as its own kind.
  auth.getPowerAppsTokenAsync = async () => { reads.push('powerapps'); return 'compat-token'; };
  auth.getPowerAppsToken = () => { reads.push('powerapps-sync'); return 'compat-token'; };
  auth.getAuthToken = () => { reads.push('dataverse'); return null; };
  const control = createNodeCancel();
  const b = createBuildWriteRoot(writeRootOver({ agents: { https: injected }, cancel: control.signal })({
    env: ORG, throttle: makeThrottleBudget(), roles: { commandState: false, translationExport: false, connectivity: true }, workspaceDir: tempDir(t, 'compat-clients'),
  }));
  const outcome = (p) => Promise.resolve(p).then(() => 'sent', (e) => (e && e.code) || (e && e.message) || String(e));
  try {
    // The failing default is distinguishable: a client on it reaches for that agent, fails there and never reaches the peer.
    assert.ok((await real(BAP, {}).request({ method: 'GET', url: ENV_ROW, headers: {} })).error, 'a GET on the default agent fails');
    assert.deepEqual([defaulted, seen.length], [1, 0]);
    agents.length = 0;
    b.workflow.mode('off');
    const compat = b.root.connect('compat');
    assert.deepEqual(built, [], 'nothing is constructed before a GET');
    assert.equal(await outcome(compat.get(ENV_ROW)), 'sent');
    assert.deepEqual(built.map((x) => x.origin), [BAP], 'the first GET of an origin constructs its client');
    assert.equal(await outcome(compat.get(ENV_ROW)), 'sent');
    assert.deepEqual(built.map((x) => x.origin), [BAP], 'a repeated GET of the origin reuses its client');
    assert.equal(await outcome(compat.get(CONNECTIONS)), 'sent');
    assert.deepEqual(built.map((x) => x.origin), [BAP, RUNTIME], 'one client for each origin read');
    for (const x of built) {
      assert.equal(x.overrides.agents.https, injected, `${x.origin}: the invocation's own agent`);
      assert.equal(x.overrides.cancel, control.signal, `${x.origin}: the invocation's own cancel`);
    }
    assert.deepEqual(seen.map((s) => s.url), [ENV_ROW, ENV_ROW, CONNECTIONS], 'every GET reaches the peer, counted');
    assert.ok(seen.every((s) => s.authorization === 'Bearer compat-token'), 'each signed with the Power Apps credential');
    assert.deepEqual(reads, ['powerapps', 'powerapps', 'powerapps'], 'never the Dataverse credential');
    assert.deepEqual(agents, ['injected', 'injected', 'injected'], 'every GET on the injected agent');
    assert.equal(defaulted, 1, 'none on the default one');
    // A held GET ends when the invocation is cancelled; no client is made for it.
    const answered = outcome(compat.get(`${CONNECTIONS}&hold=1`));
    for (let waited = 0; held.length === 0 && waited < 5000; waited += 10) await new Promise((r) => setTimeout(r, 10));
    assert.equal(held.length, 1);
    control.cancel();
    const settled = await Promise.race([answered, new Promise((r) => setTimeout(r, 3000, 'still waiting').unref())]);
    assert.ok(!['sent', 'still waiting'].includes(settled), `the cancel reaches the held GET: ${settled}`);
    assert.deepEqual(built.map((x) => x.origin), [BAP, RUNTIME]);
  } finally {
    https.request = request;
    https.globalAgent = globalAgent;
    Object.assign(auth, tokens);
    injected.destroy();
    server.closeAllConnections();
    await new Promise((resolve) => { server.close(resolve); });
    await b.root.end();
  }
});

// The flow's side of the certification read (host/changed-only-flow.js, the Before it hands the build): one read, inside the build's end,
// only for an app with no id on the generation this run still holds; nothing blessed before it answers, and never once the generation
// moved.
test('the engine reads the new app\'s id once inside the build\'s end, blesses nothing before that read answers or after the generation moved, and a cut there reopens to the same baseline', { timeout: 120000 }, async (t) => {
  const os = require('node:os');
  const { spawn } = require('node:child_process');
  const FLOW = path.join(PLUGIN_ROOT, 'scripts', 'host', 'changed-only-flow.js');
  const flow = require(FLOW);
  const store = require('../../../../../../plugins/model-apps/scripts/host/apply-snapshot-store.js');
  const root = tempDir(t, 'parity-certify');
  const spec = () => ({
    solution: { uniqueName: 'S', publisherPrefix: 'new' }, app: { name: 'App', icon: 'i1' },
    appShell: { areas: [{ label: 'M', groups: [{ subAreas: [{ page: 'overview' }] }] }] },
    entities: [{ schemaName: 'new_x', primaryAttribute: { schemaName: 'new_name' }, columns: [] }],
    views: [], charts: [], forms: [], commands: [], dashboards: [], webResources: [],
    pages: [{ key: 'overview', name: 'Overview', source: { kind: 'tsx', codeFile: 'overview.tsx' } }], ai: {}, sampleData: {},
  });
  const COLD = Object.freeze({ orgId: 'org-1', envUrl: 'https://e', appUniqueName: 'new_app', appId: null });
  const MADE = Object.freeze({ ...COLD, appId: 'app-9' });
  const LEASE = Object.freeze({ lease: 'end' });
  // The baseline a certified run records, but for its generation. Pinned from the old build route's run of this flow (which read the
  // identity again after its build instead of inside the end) when that route was removed: the engine's run recorded the same bytes.
  // The claim's placeholder a run leaves while the identity read is out (and keeps when that read throws).
  const PLACEHOLDER = Object.freeze({ schema: 3, orgId: 'org-1', envUrl: 'https://e', appUniqueName: 'new_app', appId: null, solutionUniqueName: 'S', eligible: false, debt: [], priorSpec: null, expectedSitemap: null, artifacts: {} });
  const CERTIFIED = Object.freeze(JSON.parse('{"schema":3,"orgId":"org-1","envUrl":"https://e","appUniqueName":"new_app","appId":"app-9","solutionUniqueName":"S","eligible":true,"debt":[],"priorSpec":{"solution":{"uniqueName":"S","publisherPrefix":"new"},"app":{"name":"App","icon":"i1"},"appShell":{"areas":[{"label":"M","groups":[{"subAreas":[{"page":"overview"}]}]}]},"entities":[{"schemaName":"new_x","primaryAttribute":{"schemaName":"new_name"},"columns":[]}],"views":[],"charts":[],"forms":[],"commands":[],"dashboards":[],"webResources":[],"pages":[{"key":"overview","name":"Overview","source":{"kind":"tsx","codeFile":"overview.tsx"},"__contentSha":"3bfc269594ef649228e9a74bab00f042efc91d5acc6fbee31a382e80d42388fe"}],"ai":{},"sampleData":{}},"expectedSitemap":null,"artifacts":{"pages":{"overview":{"pageId":"page-1","sourceSha":"3bfc269594ef649228e9a74bab00f042efc91d5acc6fbee31a382e80d42388fe","deployedSha":"3bfc269594ef649228e9a74bab00f042efc91d5acc6fbee31a382e80d42388fe"}},"forms":{},"views":{},"app":{"appId":"app-9"},"webResources":{},"entities":{},"charts":{},"commands":{},"dashboards":{}},"sampleDataApplied":false}'));
  let n = 0;
  const fresh = () => { const dir = path.join(root, `ws-${n += 1}`); fs.mkdirSync(dir); return dir; };
  // A build that ends as the real one does: it runs its Before in the end's lease when its verify passed (build-model-app.js, the
  // root's complete). `during` runs inside the end, `after` once the Before returned.
  const build = ({ verify = true, during = () => {}, after = () => {} } = {}) => async (s, o, buildDeps) => {
    during(o.workspaceDir);
    if (verify && buildDeps.before) await buildDeps.before(LEASE);
    after(o.workspaceDir);
    return { ok: true, dryRun: false, created: { app: 'app-9', pages: { overview: 'page-1' } }, verify: { ok: verify } };
  };
  const run = (dir, reads, buildModelApp = build()) => {
    const calls = [];
    const deps = { log: () => {}, buildDeps: {}, buildModelApp, readContent: () => 'v1', resolveLiveIdentity: async (lease) => { calls.push(lease === LEASE ? 'end' : lease === undefined ? 'flow' : 'other'); return reads.shift()(); } };
    return { calls, done: flow.runChangedOnlyApply({ spec: spec(), opts: { workspaceDir: dir, apply: true }, deps }) };
  };
  const kept = (dir) => { const s = store.readSnapshot(dir); if (!s) return null; const { generation, ...rest } = s; return rest; };
  // Positive: the read paused inside the end — nothing certified yet — then released.
  let release;
  const paused = fresh();
  const engine = run(paused, [() => COLD, () => new Promise((resolve) => { release = resolve; })]);
  let settled = false;
  engine.done.then(() => { settled = true; }, () => { settled = true; });
  while (!release) await turn();
  for (let k = 0; k < 5; k += 1) await turn();
  assert.equal(settled, false, 'no result before the read answers');
  assert.deepEqual([engine.calls, kept(paused).eligible, kept(paused).appId || null], [['flow', 'end'], false, null], 'only the claim\'s placeholder while the read is out');
  release(MADE);
  assert.equal((await engine.done).ok, true);
  assert.deepEqual([kept(paused).eligible, kept(paused).appId], [true, 'app-9']);
  assert.deepEqual(kept(paused), CERTIFIED, 'the persisted identity and bytes, but for the generation');
  // A known id, a generation moved before the end, or a failed verify: no certification read, and no read after the build either.
  const known = run(fresh(), [() => ({ ...COLD, appId: 'app-1' })]);
  assert.equal((await known.done).ok, true);
  assert.deepEqual(known.calls, ['flow']);
  const movedFirst = fresh();
  const moving = run(movedFirst, [() => COLD], build({ during: (d) => store.invalidateSnapshot(d, { expectedGeneration: store.readSnapshot(d).generation }) }));
  assert.equal((await moving.done).ok, false, 'the run that was overlapped fails');
  assert.deepEqual([moving.calls, kept(movedFirst).eligible], [['flow'], false]);
  const failed = fresh();
  const unverified = run(failed, [() => COLD, () => MADE], build({ verify: false }));
  await unverified.done;
  assert.deepEqual([unverified.calls, kept(failed).eligible], [['flow'], false], 'a failed verify reads and blesses nothing');
  // A generation moved after the read: the CAS fence still refuses, so the id read is never blessed on a stale generation.
  const movedLate = fresh();
  const late = run(movedLate, [() => COLD, () => MADE], build({ after: (d) => store.invalidateSnapshot(d, { expectedGeneration: store.readSnapshot(d).generation }) }));
  assert.equal((await late.done).ok, false);
  assert.deepEqual([late.calls, kept(movedLate).eligible], [['flow', 'end'], false]);
  // A read that throws escapes, blessing nothing; one the reader answers with no identity records the app's id the build reported.
  const boom = Object.assign(new Error('read failed'), { code: 'E_READ' });
  const escaped = fresh();
  await assert.rejects(run(escaped, [() => COLD, () => { throw boom; }]).done, /read failed/);
  assert.deepEqual(kept(escaped), PLACEHOLDER);
  const unread = fresh();
  const handled = await run(unread, [() => COLD, () => null]).done;
  assert.deepEqual([handled.ok, kept(unread)], [true, CERTIFIED], 'the app\'s id the build reported is recorded');
  // A cut while the read is out, inside the end: the child is killed there, its workspace inspected as it was left, then reopened by
  // a whole run that certifies.
  const cutAt = async () => {
    const dir = fresh();
    const own = fs.mkdtempSync(path.join(root, 'tmp-cut-'));
    const marker = path.join(own, 'reading');
    const source = `const flow = require(${JSON.stringify(FLOW)}); const fs = require('fs'); let k = 0;
      setInterval(() => {}, 1000);
      flow.runChangedOnlyApply({ spec: ${JSON.stringify(spec())}, opts: { workspaceDir: ${JSON.stringify(dir)}, apply: true },
        deps: { log: () => {}, buildDeps: {}, readContent: () => 'v1',
          buildModelApp: async (s, o, b) => { if (b.before) await b.before({ lease: 'end' }); return { ok: true, dryRun: false, created: { app: 'app-9', pages: { overview: 'page-1' } }, verify: { ok: true } }; },
          resolveLiveIdentity: async () => { if ((k += 1) === 1) return ${JSON.stringify(COLD)}; fs.writeFileSync(${JSON.stringify(marker)}, 'x'); return new Promise(() => {}); } } });`;
    const child = spawn(process.execPath, ['-e', source], { env: { ...process.env, TEMP: own, TMP: own, TMPDIR: own }, stdio: 'ignore' });
    const gone = new Promise((resolve) => { child.on('exit', resolve); });
    for (let waited = 0; !fs.existsSync(marker); waited += 1) {
      assert.ok(waited < 600, 'the child reached the read');
      await new Promise((resolve) => { setTimeout(resolve, 50); });
    }
    child.kill('SIGKILL');
    await gone;
    const cut = kept(dir);
    const reopened = run(dir, [() => COLD, () => MADE]);
    const r = await reopened.done;
    return { cut, ok: r.ok, calls: reopened.calls, after: kept(dir) };
  };
  const cut = await cutAt();
  assert.deepEqual(cut.cut, PLACEHOLDER, 'the cut leaves only the placeholder');
  assert.equal(cut.ok, true);
  assert.deepEqual(cut.calls, ['flow', 'end']);
  assert.deepEqual(cut.after, CERTIFIED, 'once reopened, the baseline a certified run records');
});
