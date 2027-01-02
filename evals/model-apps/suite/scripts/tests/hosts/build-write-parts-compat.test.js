'use strict'; // @test area=hosts layer=unit kind=behaviour
// The compat connection's GETs — the SDK's connection reads on the Power Apps service — on both routes of a build.
// Today's route sends them through the Power Apps service client's own request path (host/power-apps-service-client.js over
// host/dataverse-auth.js makeRequest). The route oracle records them, and record-route-oracle.js --check replays today's command
// line against that recording. So the recording is what today's route sends, and this file locks the part of it that the
// engine route must equal: how many GETs, in what order, to which URLs, with which headers and request policy.

const test = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const path = require('node:path');
const { spawn } = require('node:child_process');
const auth = require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');
const outputRedaction = require('../../../../../../plugins/model-apps/scripts/host/output-redaction.js');
const { createBuildWriteRoot } = require('../../../../../../plugins/model-apps/engine/gates/write-root.js');
const { makeThrottleBudget } = require('../../../../../../plugins/model-apps/engine/transport/throttle-budget.js');
const { writeRootOver, compatRequest } = require('../../../../../../plugins/model-apps/scripts/host/build-write-parts.js');
const { linesOf, ORACLE } = require('../helpers/route-oracle-kit.js');
const { recordingsSkip } = require('../helpers/recordings-dir.js');
const { loopbackAgent } = require('../helpers/write-root-probe.js');
const { makeTestCertificate } = require('../helpers/test-certificate.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { fakeCli, alive, until, LIVE_TOKEN } = require('../helpers/secure-build-root.js');
const { setTimeout: delay } = require('node:timers/promises');
const { createNodeCancel } = require('../../../../../../plugins/model-apps/scripts/host/node/cancel.js');

// The Power Apps service hosts (host/power-apps-service-client.js: the two Business Application Platform hosts, and
// `api.powerapps.com` or a name under it). Every other send of a build goes to the Dataverse org.
const COMPAT_HOST = /^https:\/\/((test\.)?api\.bap\.microsoft\.com|([a-z0-9.-]+\.)?api\.powerapps\.com)\//;
// A cold apply that creates an environment variable and a connection reference: proving the reference's binding reads the
// environment's connections.
const SCENARIO = 'configuration-create-401';
const ENVIRONMENT = '11111111-1111-4111-8111-111111111111';
const skip = recordingsSkip('route-oracle');

// A recorded send line, e.g.:
//   {"ev":"send","method":"GET","url":"https://api.bap.microsoft.com/…","headers":[["Authorization","string","Bearer …"],
//    ["Accept","string","application/json"]],"policy":{"includeHeaders":true,"timeout":60000},"body":null,…}
// Each header is [name, type, value]: the request as the client handed it to its request function.
function todaysCompatGets() {
  return linesOf(path.join(ORACLE, 'build'), SCENARIO)
    .filter((l) => l.ev === 'send' && COMPAT_HOST.test(l.url))
    .map((l) => ({ method: l.method, url: l.url, headers: l.headers.map(([name, , value]) => [name, value]), policy: l.policy, body: l.body }));
}

const TOKEN = /^Bearer \S+$/;

test('today\'s compat GETs for a build that binds a connection reference: the environment\'s platform row, then its connections, each signed and asking for JSON', { skip }, () => {
  const gets = todaysCompatGets();
  assert.deepEqual(gets.map((g) => [g.method, g.url]), [
    ['GET', `https://api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/environments/${ENVIRONMENT}?api-version=2021-04-01`],
    ['GET', `https://unitedstates.api.powerapps.com/providers/Microsoft.PowerApps/connections?api-version=2016-11-01&$filter=environment%20eq%20%27${ENVIRONMENT}%27`],
  ]);
  for (const g of gets) {
    assert.deepEqual(g.headers.map(([name]) => name), ['Authorization', 'Accept']);
    assert.match(g.headers[0][1], TOKEN);
    assert.equal(g.headers[1][1], 'application/json');
    assert.deepEqual(g.policy, { includeHeaders: true, timeout: 60000 });
    assert.equal(g.body, null);
  }
});

const ORG = 'https://contoso.crm.dynamics.com';
const POWER_APPS_TOKEN = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.build-write-parts-compat';
const ROLES = Object.freeze({ commandState: false, translationExport: false, connectivity: false });
const inputOf = (roles) => ({ env: ORG, throttle: makeThrottleBudget(), roles: { ...ROLES, ...roles }, workspaceDir: makeTempDir('ma-write-parts-compat-') });
const outcome = (p) => Promise.resolve(p).then(() => 'sent', (e) => (e && e.code) || (e && e.message) || String(e));

// A loopback TLS server standing in for every Power Apps host, reached only through the injected socket. Each request is kept as
// the wire carried it: method, the full URL its Host header and path name, and its header lines in order, Node's own connection
// lines (Host, Connection) aside, as the recording keeps only the headers the client handed its request function. Each answer
// carries a header of its own, so a caller that sees it was handed the answer's headers. With `hold` set, a request is kept
// unanswered (in `held`) until the server closes.
async function powerAppsHosts() {
  const certificate = makeTestCertificate();
  const seen = [];
  const held = [];
  const hosts = { seen, held, hold: false };
  const server = https.createServer({ key: certificate.key, cert: certificate.cert }, (req, res) => {
    req.resume();
    req.on('end', () => {
      const headers = [];
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        if (!/^(host|connection)$/i.test(req.rawHeaders[i])) headers.push([req.rawHeaders[i], req.rawHeaders[i + 1]]);
      }
      seen.push({ method: req.method, url: `https://${req.headers.host}${req.url}`, headers });
      if (hosts.hold) { held.push(res); return; }
      const body = Buffer.from('{}');
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': String(body.length), 'x-ms-request-id': `answer-${seen.length}` });
      res.end(body);
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  hosts.agent = loopbackAgent(server.address().port, certificate);
  hosts.close = () => new Promise((resolve) => { hosts.agent.destroy(); server.closeAllConnections(); server.close(resolve); });
  return hosts;
}

// Every https request the process starts in the test, refused unless it is made on the injected socket: a GET on the client's
// own request path (makeRequest, Node's global agent) is caught here before it can reach the network. For each request let
// through, the idle timeout Node was handed (`timeouts`): the client's 60 s, as today's makeRequest arms it. A request that named
// no timeout would get the same 60 s (engine/transport/legacy-request.js DEFAULT_IDLE_MS, makeRequest's default), so what this
// pins is the value on the socket: neither off (0) nor any other.
function onlyThrough(t, agent) {
  const escaped = [];
  const timeouts = [];
  const original = https.request;
  https.request = function guarded(...args) {
    const options = args.find((a) => a !== null && typeof a === 'object' && !(a instanceof URL)) || {};
    if (options.agent !== agent) {
      escaped.push(options.hostname || options.host || String(args[0]));
      throw new Error('a request left on a socket other than the injected one');
    }
    timeouts.push(options.timeout);
    return Reflect.apply(original, this, args);
  };
  t.after(() => { https.request = original; });
  return { escaped, timeouts };
}

// The Power Apps token reads, watched where build-write-parts.js asks for them (through the module, at each call).
function watchTokens(t) {
  const reads = [];
  const original = { getPowerAppsTokenAsync: auth.getPowerAppsTokenAsync, getAuthToken: auth.getAuthToken };
  auth.getPowerAppsTokenAsync = async () => { reads.push('powerapps'); return POWER_APPS_TOKEN; };
  auth.getAuthToken = () => { reads.push('dataverse'); return null; };
  t.after(() => Object.assign(auth, original));
  return reads;
}

test('on the engine route the compat GETs leave through the injected socket and equal today\'s', { skip }, async (t) => {
  const hosts = await powerAppsHosts();
  try {
    const { escaped, timeouts } = onlyThrough(t, hosts.agent);
    const reads = watchTokens(t);
    const writeRoot = writeRootOver({ agents: { https: hosts.agent } });
    assert.deepEqual(Reflect.ownKeys(writeRoot(inputOf()).sources), ['dataverse'], 'no Power Apps source without the compat role');
    const parts = writeRoot(inputOf({ connectivity: true }));
    assert.deepEqual(Reflect.ownKeys(parts.sources.powerapps), ['audience', 'get'], 'the GET alone: no write of the client is handed on');
    assert.deepEqual(reads, [], 'no token is read when the parts are made');
    const b = createBuildWriteRoot(parts);
    b.workflow.mode('off');
    const compat = b.root.connect('compat');

    const today = todaysCompatGets();
    const answers = [];
    for (const g of today) answers.push(await compat.get(g.url));
    assert.deepEqual(answers.map((a) => [a.status, a.headers['x-ms-request-id']]), today.map((g, i) => [200, `answer-${i + 1}`]), 'each answer with its headers, as today\'s `includeHeaders` asks');
    assert.deepEqual(timeouts, today.map((g) => g.policy.timeout), 'the client\'s idle timeout reaches the socket, as today\'s');
    assert.deepEqual(escaped, [], 'nothing left on another socket');
    assert.deepEqual(reads, today.map(() => 'powerapps'), 'the Power Apps credential, read at each GET as today\'s client reads it; never the Dataverse one');
    const signed = (headers) => headers.map(([name, value]) => [name, name === 'Authorization' ? 'Bearer <token>' : value]);
    assert.deepEqual(hosts.seen.map((s) => [s.method, s.url, signed(s.headers)]), today.map((g) => [g.method, g.url, signed(g.headers)]), 'count, order, URL and headers as today\'s');
    assert.ok(hosts.seen.every((s) => s.headers[0][1] === `Bearer ${POWER_APPS_TOKEN}`), 'signed with the Power Apps credential');

    await b.root.end();
    assert.equal(await outcome(compat.get(today[0].url)), 'WRITE_ROOT_CLOSED');
    assert.deepEqual([hosts.seen.length, escaped, reads.length], [today.length, [], today.length], 'after the root\'s end nothing is read or sent');
  } finally {
    await hosts.close();
  }
});

test('on the engine route a compat GET in flight ends when the invocation is cancelled, as its Dataverse sends do', { skip }, async (t) => {
  const hosts = await powerAppsHosts();
  const control = createNodeCancel();
  const parts = writeRootOver({ agents: { https: hosts.agent }, cancel: control.signal })(inputOf({ connectivity: true }));
  const b = createBuildWriteRoot(parts);
  try {
    const { escaped } = onlyThrough(t, hosts.agent);
    watchTokens(t);
    b.workflow.mode('off');
    const compat = b.root.connect('compat');
    hosts.hold = true;
    const answered = outcome(compat.get(todaysCompatGets()[0].url));
    for (let waited = 0; hosts.seen.length === 0 && waited < 5000; waited += 10) await delay(10);
    assert.equal(hosts.seen.length, 1, 'the GET reached the server and is held there');
    control.cancel();
    // Without the signal the GET would wait out the client's 60 s idle timeout; cancelled, it ends at once.
    const settled = await Promise.race([answered, delay(3000, 'still waiting', { ref: false })]);
    assert.notEqual(settled, 'still waiting', 'the cancel signal reaches the compat GET');
    assert.notEqual(settled, 'sent');
    assert.deepEqual(escaped, []);
  } finally {
    await hosts.close();
    await b.root.end();
  }
});

// The compat adapter itself (compatRequest), against a peer that never answers. The 60 s the client names cannot be waited out in a
// test, so a short idle timeout stands in for it: what is pinned is that the adapter hands the caller's value to the socket and that the
// request then ENDS with today's words for it (engine/transport/legacy-request.js) — an adapter that dropped the value would arm the
// default 60 s instead, and this request would still be waiting. Then the same held peer with the client's own 60 s and a cancel: the
// GET ends within a bound, long before its timeout.
test('engine route: the compat adapter hands the idle timeout to the socket, a peer that is slow to answer ends the GET with today\'s timeout, and a cancel ends a held GET at once', async (t) => {
  const hosts = await powerAppsHosts();
  const control = createNodeCancel();
  try {
    const { escaped, timeouts } = onlyThrough(t, hosts.agent);
    const request = compatRequest({ agents: { https: hosts.agent }, cancel: control.signal });
    hosts.hold = true;
    const IDLE_MS = 400;
    const started = Date.now();
    const timedOut = request({ url: PLATFORM_ROW, method: 'GET', headers: { Accept: 'application/json' }, timeout: IDLE_MS });
    const first = await Promise.race([timedOut.then((r) => r, (e) => ({ thrown: e })), delay(5000, 'still waiting', { ref: false })]);
    assert.notEqual(first, 'still waiting', 'the idle timeout the caller named ended the GET');
    assert.equal(first.error, 'Request timed out', 'today\'s outcome for a peer that did not answer in time');
    assert.ok(Date.now() - started >= IDLE_MS - 50, 'not before the timeout');
    assert.deepEqual(timeouts, [IDLE_MS], 'the caller\'s idle timeout is the one on the socket');
    assert.equal(hosts.seen.length, 1, 'the GET reached the peer');

    const held = request({ url: PLATFORM_ROW, method: 'GET', headers: { Accept: 'application/json' }, timeout: 60000 }).then((r) => r, (e) => ({ thrown: e }));
    for (let waited = 0; hosts.seen.length < 2 && waited < 5000; waited += 10) await delay(10);
    assert.equal(hosts.seen.length, 2, 'the second GET is held at the peer');
    const cancelledAt = Date.now();
    control.cancel();
    const settled = await Promise.race([held, delay(3000, 'still waiting', { ref: false })]);
    assert.notEqual(settled, 'still waiting', 'a cancel ends a held GET within a bound, not at its 60 s timeout');
    assert.ok(settled.thrown || (settled.error && settled.statusCode === undefined), `the held GET ended without an answer: ${JSON.stringify(settled)}`);
    assert.notEqual(settled.error, 'Request timed out', 'ended by the cancel, not by a timeout');
    assert.ok(Date.now() - cancelledAt < 3000);
    assert.deepEqual(timeouts, [IDLE_MS, 60000]);
    assert.deepEqual(escaped, []);
  } finally {
    await hosts.close();
  }
});

// --- The compat GET's Power Apps credential, read off the event loop and ended with the invocation ------------------------------
//
// On the engine route the compat GET's token is read the way today's route reads it (host/sdk-first.js: getPowerAppsTokenAsync), so
// the event loop keeps running while the Azure CLI does, and an interrupt is not deferred until the CLI's own timeout. These tests run
// the REAL helper (host/dataverse-auth.js) against a stand-in `az` on PATH: a node program that records its pid, starts a child of its
// own that holds its output pipe (as the Azure CLI's Python does under az.cmd), waits `hold` ms — its own bounded watchdog, so a run
// that fails leaves nothing running for long — then prints the token (or fails). A stand-in `pac` records any start. Every pid the
// tests stop is one the stand-in recorded. The memo of host/dataverse-auth.js is the process's and has no reset, so the tests run in
// order: the cold ones first, then those that warm it.

const AZ_ARGV = ['account', 'get-access-token', '--resource', 'https://service.powerapps.com/', '--query', 'accessToken', '-o', 'tsv'];
const HOLD_MS = 8000;
const PLATFORM_ROW = `https://api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/environments/${ENVIRONMENT}?api-version=2021-04-01`;
const CONNECTIONS = `https://unitedstates.api.powerapps.com/providers/Microsoft.PowerApps/connections?api-version=2016-11-01&$filter=environment%20eq%20%27${ENVIRONMENT}%27`;
const PROCESS_EVENTS = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK', 'exit'];
const listenerCounts = () => Object.fromEntries(PROCESS_EVENTS.map((name) => [name, process.listenerCount(name)]));
const caught = (p) => Promise.resolve(p).then(() => null, (e) => e);

// The invocation's cancel port, with its live subscriptions counted: a read that listens must stop listening when it is done.
function countedCancel() {
  const control = createNodeCancel();
  const live = { count: 0 };
  const port = Object.freeze({
    isCancelled: () => control.signal.isCancelled(),
    subscribe(fn) {
      const unsubscribe = control.signal.subscribe(fn);
      live.count += 1;
      let open = true;
      return () => { if (open) { open = false; live.count -= 1; } unsubscribe(); };
    },
  });
  return { port, live, cancel: () => control.cancel() };
}

function compatOver(hosts, cancel, roles = { connectivity: true }) {
  const b = createBuildWriteRoot(writeRootOver({ agents: { https: hosts.agent }, cancel })(inputOf(roles)));
  b.workflow.mode('off');
  return { b, compat: b.root.connect('compat') };
}

test('engine route: a cancel while the compat GET\'s Power Apps credential is being read stops the Azure CLI and what it started at once, sends nothing and records no failure', async (t) => {
  const fake = fakeCli(t);
  fake.set({ hold: HOLD_MS });
  const hosts = await powerAppsHosts();
  const cancel = countedCancel();
  const before = listenerCounts();
  const failure = auth.powerAppsTokenFailureKind();
  let b;
  try {
    const { escaped } = onlyThrough(t, hosts.agent);
    const made = compatOver(hosts, cancel.port);
    b = made.b;
    const subscribed = cancel.live.count;
    const answered = caught(made.compat.get(PLATFORM_ROW));
    const [launch] = await fake.started(1);
    const natural = launch.start + launch.hold;
    const beat = await new Promise((resolve) => { setTimeout(() => resolve(Date.now()), 25); });
    assert.ok(beat < natural, `the event loop ran while the Azure CLI was held (a heartbeat at +${beat - launch.start} ms; the CLI exits by itself at +${launch.hold} ms)`);
    assert.ok(alive(launch.pid) && alive(launch.child), 'the Azure CLI and the process it started are running, held');
    assert.equal(process.listenerCount('SIGINT'), before.SIGINT + 1, 'while the CLI runs, the process ending stops it (host/node/exit-cleanup.js)');
    assert.equal(cancel.live.count, subscribed + 1, 'the read listens to the invocation\'s cancel');
    const cancelledAt = Date.now();
    cancel.cancel();
    const error = await answered;
    const settledAt = Date.now();
    const goneAt = await fake.gone(launch);
    assert.equal(error && error.code, 'CANCELLED', 'refused as a cancellation, not as a missing credential');
    assert.ok(!alive(launch.pid) && !alive(launch.child), 'the Azure CLI and its child are gone');
    assert.ok(settledAt < natural && goneAt < natural, `ended at cancel+${goneAt - cancelledAt} ms, before the CLI's own exit at cancel+${natural - cancelledAt} ms`);
    t.diagnostic(`cancel to settled ${settledAt - cancelledAt} ms; cancel to helper tree gone ${goneAt - cancelledAt} ms; the helper's own exit was due at cancel+${natural - cancelledAt} ms`);
    assert.deepEqual([hosts.seen.length, escaped, fake.pac(), fake.launches().length], [0, [], [], 1], 'nothing sent, no pac, one launch');
    assert.equal(auth.powerAppsTokenFailureKind(), failure, 'no failed sign-in is recorded');
    assert.deepEqual(listenerCounts(), before, 'the process\'s listeners are as they were');
    assert.equal(cancel.live.count, subscribed, 'the read no longer listens to the cancel');
    assert.equal(outputRedaction.obtainedTokens().includes(LIVE_TOKEN), false, 'no token was obtained');
  } finally {
    if (b) await b.root.end();
    await hosts.close();
  }
});

test('engine route: the process ending while the credential is read stops the Azure CLI it started (a termination signal, raised in JavaScript, so this runs on Windows too)', async (t) => {
  const fake = fakeCli(t);
  fake.set({ hold: HOLD_MS });
  const hosts = await powerAppsHosts();
  // The program's own handler: with it, the cleanup stops the CLI and leaves the decision how to end to it, so the test process lives.
  const own = () => {};
  process.on('SIGINT', own);
  const before = listenerCounts();
  const failure = auth.powerAppsTokenFailureKind();
  let b;
  try {
    onlyThrough(t, hosts.agent);
    const made = compatOver(hosts, createNodeCancel().signal);
    b = made.b;
    const answered = caught(made.compat.get(PLATFORM_ROW));
    const [launch] = await fake.started(1);
    const natural = launch.start + launch.hold;
    assert.ok(Date.now() < natural && alive(launch.pid), 'the CLI is held');
    process.emit('SIGINT');
    const error = await answered;
    const goneAt = await fake.gone(launch);
    assert.equal(error && error.code, 'CANCELLED');
    assert.ok(goneAt < natural && !alive(launch.pid) && !alive(launch.child), 'the CLI and its child were stopped by the process ending, not by their own exit');
    assert.deepEqual([hosts.seen.length, fake.pac(), auth.powerAppsTokenFailureKind()], [0, [], failure], 'nothing sent, no pac, no failure recorded');
    assert.deepEqual(listenerCounts(), before, 'the cleanup took its listeners off');
  } finally {
    process.removeListener('SIGINT', own);
    if (b) await b.root.end();
    await hosts.close();
  }
});

test('engine route: a real SIGINT to the process while the credential is read stops the Azure CLI, and the process still ends by the signal (POSIX)', {
  skip: process.platform === 'win32' ? 'Windows has no signal one process can send another that runs JavaScript (process.kill there is TerminateProcess); the test above raises it in JavaScript instead' : false,
}, async (t) => {
  const fake = fakeCli(t);
  fake.set({ hold: HOLD_MS });
  const mod = (spec) => JSON.stringify(require.resolve(spec));
  // The driver's socket can reach nothing: a lookup that refuses every name, so a GET that escaped the cancel never leaves the machine.
  const driver = `
    const { createBuildWriteRoot } = require(${mod('../../../../../../plugins/model-apps/engine/gates/write-root.js')});
    const { makeThrottleBudget } = require(${mod('../../../../../../plugins/model-apps/engine/transport/throttle-budget.js')});
    const { writeRootOver } = require(${mod('../../../../../../plugins/model-apps/scripts/host/build-write-parts.js')});
    const lookup = (host, options, callback) => callback(Object.assign(new Error('no network in this test'), { code: 'ENOTFOUND' }));
    const parts = writeRootOver({ agents: { https: new (require('https').Agent)() }, lookup })({ env: ${JSON.stringify(ORG)}, throttle: makeThrottleBudget(), roles: ${JSON.stringify({ ...ROLES, connectivity: true })}, workspaceDir: ${JSON.stringify(makeTempDir('ma-write-parts-compat-'))} });
    const b = createBuildWriteRoot(parts);
    b.workflow.mode('off');
    b.root.connect('compat').get(${JSON.stringify(PLATFORM_ROW)}).then(() => process.stdout.write('sent'), (e) => process.stdout.write('refused ' + (e && e.code)));`;
  const child = spawn(process.execPath, ['-e', driver], { env: { ...process.env, PATH: fake.path }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (chunk) => { out += chunk; });
  const exited = new Promise((resolve) => { child.on('exit', (code, signal) => resolve({ code, signal })); });
  try {
    const [launch] = await fake.started(1);
    child.kill('SIGINT');
    const ended = await exited;
    const goneAt = await fake.gone(launch);
    assert.deepEqual(ended, { code: null, signal: 'SIGINT' }, 'the process ended by the signal, as it would have with nothing listening');
    assert.equal(out, '', 'no answer: nothing was sent');
    assert.ok(goneAt < launch.start + launch.hold && !alive(launch.pid) && !alive(launch.child), 'the CLI and its child were stopped');
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
});

test('engine route: a cancelled invocation, a refused URL and an invocation without the compat role read no credential', async (t) => {
  const fake = fakeCli(t);
  const hosts = await powerAppsHosts();
  const before = listenerCounts();
  const ends = [];
  try {
    onlyThrough(t, hosts.agent);
    const cancel = countedCancel();
    const subscribed = cancel.live.count;
    cancel.cancel();
    const cancelled = compatOver(hosts, cancel.port);
    ends.push(cancelled.b);
    assert.equal((await caught(cancelled.compat.get(PLATFORM_ROW)) || {}).code, 'CANCELLED', 'a cancelled invocation is refused as such');
    assert.equal(cancel.live.count, subscribed);
    const open = compatOver(hosts, createNodeCancel().signal);
    ends.push(open.b);
    assert.equal(await outcome(open.compat.get('https://contoso.example.com/providers/Microsoft.PowerApps/connections')), 'WRITE_TARGET_REFUSED');
    assert.deepEqual(Reflect.ownKeys(writeRootOver({ agents: { https: hosts.agent } })(inputOf()).sources), ['dataverse'], 'no Power Apps source without the role');
    assert.deepEqual([fake.launches().length, hosts.seen.length, fake.pac()], [0, 0, []], 'no Azure CLI started, nothing sent');
    assert.deepEqual(listenerCounts(), before);
  } finally {
    for (const b of ends) await b.root.end();
    await hosts.close();
  }
});

test('engine route: a credential that cannot be had is refused as today\'s client refuses it — a failed, empty, missing or slow Azure CLI — and none is kept', async (t) => {
  const fake = fakeCli(t);
  const hosts = await powerAppsHosts();
  const before = listenerCounts();
  const ends = [];
  try {
    onlyThrough(t, hosts.agent);
    const cases = [
      ['failed', () => fake.set({ hold: 300, mode: 'fail' }), 1],
      ['failed', () => fake.set({ hold: 0, mode: 'empty' }), 1],
      ['timeout', () => { process.env.POWER_PLATFORM_SKILLS_AZ_TIMEOUT_MS = '1000'; fake.set({ hold: 3000 }); }, 1],
      ['missing', () => { delete process.env.POWER_PLATFORM_SKILLS_AZ_TIMEOUT_MS; fake.withoutCli(); }, 0],
    ];
    for (const [kind, arrange, launched] of cases) {
      arrange();
      const launchedBefore = fake.launches().length;
      const cancel = countedCancel();
      const made = compatOver(hosts, cancel.port);
      ends.push(made.b);
      const subscribed = cancel.live.count;
      const startedAt = Date.now();
      assert.equal(await outcome(made.compat.get(PLATFORM_ROW)), 'POWER_APPS_TOKEN_UNAVAILABLE', kind);
      assert.equal(auth.powerAppsTokenFailureKind(), kind, `recorded as ${kind}`);
      assert.equal(fake.launches().length - launchedBefore, launched, `${kind}: launches`);
      if (kind === 'timeout') assert.ok(Date.now() - startedAt < 2900, 'the configured budget, not the CLI\'s own exit, ended the read');
      assert.deepEqual(listenerCounts(), before, `${kind}: the process's listeners are as they were`);
      assert.equal(cancel.live.count, subscribed, `${kind}: a read that failed no longer listens to the cancel`);
    }
    assert.deepEqual([hosts.seen.length, fake.pac(), outputRedaction.obtainedTokens().includes(LIVE_TOKEN)], [0, [], false]);
  } finally {
    for (const b of ends) await b.root.end();
    await hosts.close();
  }
});

test('engine route: a credential that arrives after the cancel is never sent, and the refusal does not carry it', async (t) => {
  const hosts = await powerAppsHosts();
  const late = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.late-answer-after-abort';
  const original = auth.getPowerAppsTokenAsync;
  let asked = 0;
  const order = [];
  // A helper that answers even though it was aborted (the token was printed in the moment the abort came), and settles a little
  // after the abort, as the real one settles only once the stopped CLI's process has closed.
  auth.getPowerAppsTokenAsync = (opts) => new Promise((resolve) => {
    asked += 1;
    opts.signal.addEventListener('abort', () => setTimeout(() => { order.push('helper settled'); resolve(late); }, 5), { once: true });
  });
  const cancel = countedCancel();
  let b;
  try {
    onlyThrough(t, hosts.agent);
    const made = compatOver(hosts, cancel.port);
    b = made.b;
    const answered = caught(made.compat.get(PLATFORM_ROW)).then((e) => { order.push('refused'); return e; });
    assert.ok(await until(() => asked === 1), 'the credential is being read');
    cancel.cancel();
    const error = await answered;
    assert.equal(error && error.code, 'CANCELLED');
    assert.deepEqual(order, ['helper settled', 'refused'], 'the refusal waits for the helper to settle: nothing it started outlives the GET');
    assert.equal(hosts.seen.length, 0, 'nothing sent');
    assert.ok(!String(error.message).includes(late) && !String(error.stack).includes(late), 'the refusal does not carry the token');
  } finally {
    auth.getPowerAppsTokenAsync = original;
    if (b) await b.root.end();
    await hosts.close();
  }
});

// The next two answer the root's read with a double (no Azure CLI, so the helper's memo is neither read nor warmed): what they pin is
// how the write parts share and drop reads, not how the helper reads.
test('engine route: two invocations read their credentials apart: a cancel of one refuses its own GET and leaves the other\'s read running', async (t) => {
  const hosts = await powerAppsHosts();
  const token = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.eyJhdWQiOiJmaXh0dXJlIn0.compat-two-invocations';
  const original = auth.getPowerAppsTokenAsync;
  let asked = 0;
  // As the helper answers: the token after 200 ms, or null once its signal aborts (the CLI stopped).
  auth.getPowerAppsTokenAsync = (opts) => new Promise((resolve) => {
    asked += 1;
    const timer = setTimeout(() => resolve(token), 200);
    opts.signal.addEventListener('abort', () => { clearTimeout(timer); resolve(null); }, { once: true });
  });
  const first = countedCancel();
  const second = countedCancel();
  const ends = [];
  try {
    onlyThrough(t, hosts.agent);
    const a = compatOver(hosts, first.port);
    ends.push(a.b);
    const b = compatOver(hosts, second.port);
    ends.push(b.b);
    const subscribed = second.live.count;
    const answerA = caught(a.compat.get(PLATFORM_ROW));
    const answerB = outcome(b.compat.get(PLATFORM_ROW));
    assert.ok(await until(() => asked >= 1, 2000), 'a credential is being read');
    await delay(20);
    first.cancel();
    assert.equal(((await answerA) || {}).code, 'CANCELLED', 'the cancelled invocation\'s GET is refused');
    assert.equal(await answerB, 'sent', 'the other invocation\'s GET is not');
    assert.equal(asked, 2, 'each invocation started its own read');
    assert.deepEqual(hosts.seen.map((s) => s.headers[0]), [['Authorization', `Bearer ${token}`]], 'one GET, signed by its own read');
    assert.equal(second.live.count, subscribed, 'the read that answered no longer listens');
  } finally {
    auth.getPowerAppsTokenAsync = original;
    for (const made of ends) await made.root.end();
    await hosts.close();
  }
});

test('engine route: a credential that could not be had is read again on the invocation\'s next GET, not answered from the failure', async (t) => {
  const hosts = await powerAppsHosts();
  const token = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.eyJhdWQiOiJmaXh0dXJlIn0.compat-read-again';
  const original = auth.getPowerAppsTokenAsync;
  // As the helper answers a CLI that failed (null), then one that has since been signed in.
  const answers = [null, token];
  let asked = 0;
  auth.getPowerAppsTokenAsync = () => Promise.resolve(answers[Math.min(asked++, answers.length - 1)]);
  const cancel = countedCancel();
  let b;
  try {
    onlyThrough(t, hosts.agent);
    const made = compatOver(hosts, cancel.port);
    b = made.b;
    const subscribed = cancel.live.count;
    assert.equal(await outcome(made.compat.get(PLATFORM_ROW)), 'POWER_APPS_TOKEN_UNAVAILABLE');
    assert.equal(cancel.live.count, subscribed, 'the failed read no longer listens to the cancel');
    assert.equal(await outcome(made.compat.get(PLATFORM_ROW)), 'sent', 'the next GET reads again and is sent');
    assert.equal(asked, 2);
    assert.deepEqual(hosts.seen.map((s) => s.headers[0]), [['Authorization', `Bearer ${token}`]]);
    assert.equal(cancel.live.count, subscribed);
  } finally {
    auth.getPowerAppsTokenAsync = original;
    if (b) await b.root.end();
    await hosts.close();
  }
});

// --- The availability check: after the organisation's discovery failed for good, whether the build has a Power Apps credential -----
//
// Made beside the compat client, over that client's own credential read (`powerAppsTokenOver`): it starts no second reader, keeps no
// answer of its own and hands no token on. The connections part asks it once, only after the SDK's discovery failed with a final 5xx.
const partsOver = (hosts, cancel, roles = { connectivity: true }) => writeRootOver({ agents: { https: hosts.agent }, ...(cancel ? { cancel } : {}) })(inputOf(roles));
const UNAVAILABLE = 'POWER_APPS_TOKEN_UNAVAILABLE';

test('engine route: the availability check is made only with the compat role, frozen and taking nothing, and reads no credential when it is made', async (t) => {
  const hosts = await powerAppsHosts();
  try {
    const reads = watchTokens(t);
    const without = partsOver(hosts, undefined, { connectivity: false });
    assert.equal(Object.prototype.hasOwnProperty.call(without, 'powerAppsAvailability'), false, 'no check without the role');
    const parts = partsOver(hosts);
    const d = Object.getOwnPropertyDescriptor(parts, 'powerAppsAvailability');
    assert.ok(d && typeof d.value === 'function' && !d.get, 'an own data property holding a function');
    assert.equal(Object.isFrozen(d.value), true);
    assert.equal(d.value.length, 0, 'it takes no input');
    assert.deepEqual(Reflect.ownKeys(parts.sources.powerapps), ['audience', 'get'], 'the Power Apps source is the GET alone, as before');
    assert.deepEqual([reads, hosts.seen.length], [[], 0], 'nothing read or sent when the parts are made');
  } finally {
    await hosts.close();
  }
});

test('engine route: the check and a compat GET of one invocation share one credential read, and it answers available without the token; another invocation reads its own', async (t) => {
  const hosts = await powerAppsHosts();
  const original = auth.getPowerAppsTokenAsync;
  let asked = 0;
  auth.getPowerAppsTokenAsync = () => { asked += 1; return delay(100, POWER_APPS_TOKEN); };
  let b;
  try {
    onlyThrough(t, hosts.agent);
    const parts = partsOver(hosts, createNodeCancel().signal);
    b = createBuildWriteRoot(parts);
    b.workflow.mode('off');
    const compat = b.root.connect('compat');
    const [sent, answer] = await Promise.all([outcome(compat.get(PLATFORM_ROW)), parts.powerAppsAvailability()]);
    assert.deepEqual([sent, answer, asked], ['sent', 'available', 1], 'one read, shared: the same invocation\'s credential');
    assert.equal(await partsOver(hosts, createNodeCancel().signal).powerAppsAvailability(), 'available');
    assert.equal(asked, 2, 'another invocation\'s check reads its own');
  } finally {
    auth.getPowerAppsTokenAsync = original;
    if (b) await b.root.end();
    await hosts.close();
  }
});

test('engine route: an absence is never kept: a check after a failed read reads again, and answers available once the Azure CLI has one', async (t) => {
  const hosts = await powerAppsHosts();
  const original = auth.getPowerAppsTokenAsync;
  const answers = [null, POWER_APPS_TOKEN];
  let asked = 0;
  auth.getPowerAppsTokenAsync = () => Promise.resolve(answers[Math.min(asked++, answers.length - 1)]);
  try {
    const parts = partsOver(hosts, createNodeCancel().signal);
    assert.equal((await parts.powerAppsAvailability()).code, UNAVAILABLE);
    assert.equal(await parts.powerAppsAvailability(), 'available', 'read again, not answered from the absence');
    assert.equal(asked, 2);
  } finally {
    auth.getPowerAppsTokenAsync = original;
    await hosts.close();
  }
});

test('engine route: a check with no credential answers the token-unavailable code and today\'s sentence, starting one Azure CLI and sending nothing, whatever it is handed', async (t) => {
  const fake = fakeCli(t);
  fake.set({ hold: 300, mode: 'fail' });
  const hosts = await powerAppsHosts();
  const before = listenerCounts();
  try {
    const cancel = countedCancel();
    const parts = partsOver(hosts, cancel.port);
    const subscribed = cancel.live.count;
    const answer = await parts.powerAppsAvailability('https://fabrikam.example.com', 'https://graph.microsoft.com/', 'Bearer x');
    assert.deepEqual(answer, { code: UNAVAILABLE, message: auth.powerAppsTokenFailureMessage() });
    assert.equal(Object.isFrozen(answer), true);
    assert.deepEqual(fake.launches().map((l) => l.argv), [AZ_ARGV], 'one Azure CLI, today\'s argv: nothing it was handed was used');
    assert.deepEqual([hosts.seen.length, fake.pac(), listenerCounts(), cancel.live.count], [0, [], before, subscribed]);
  } finally {
    await hosts.close();
  }
});

test('engine route: a cancel while the check reads stops the Azure CLI it started and throws the cancellation, never an unavailable answer; a cancelled invocation starts none', async (t) => {
  const fake = fakeCli(t);
  fake.set({ hold: HOLD_MS, mode: 'fail' });
  const hosts = await powerAppsHosts();
  const before = listenerCounts();
  const failure = auth.powerAppsTokenFailureKind();
  try {
    const cancel = countedCancel();
    const parts = partsOver(hosts, cancel.port);
    const subscribed = cancel.live.count;
    const answered = parts.powerAppsAvailability().then((answer) => ({ answer }), (error) => ({ error }));
    const [launch] = await fake.started(1);
    const natural = launch.start + launch.hold;
    cancel.cancel();
    const out = await answered;
    const goneAt = await fake.gone(launch);
    assert.equal(out.error && out.error.code, 'CANCELLED', 'thrown as a cancellation');
    assert.ok(goneAt < natural && !alive(launch.pid) && !alive(launch.child), 'the CLI and its child were stopped');
    assert.deepEqual([auth.powerAppsTokenFailureKind(), listenerCounts(), cancel.live.count], [failure, before, subscribed], 'no failure recorded, listeners released');
    const cancelled = countedCancel();
    cancelled.cancel();
    assert.equal(((await caught(partsOver(hosts, cancelled.port).powerAppsAvailability())) || {}).code, 'CANCELLED');
    assert.deepEqual([fake.launches().length, hosts.seen.length, fake.pac()], [1, 0, []], 'no second CLI, nothing sent, no pac');
  } finally {
    await hosts.close();
  }
});

test('engine route: overlapping cold compat GETs of one invocation start one Azure CLI, sign both with its token and note it for redaction; a cancel after it was read refuses the next GET', async (t) => {
  const fake = fakeCli(t);
  fake.set({ hold: 400 });
  const hosts = await powerAppsHosts();
  const cancel = countedCancel();
  const before = listenerCounts();
  let b;
  try {
    const { escaped } = onlyThrough(t, hosts.agent);
    const made = compatOver(hosts, cancel.port);
    b = made.b;
    const subscribed = cancel.live.count;
    const answers = await Promise.all([made.compat.get(PLATFORM_ROW), made.compat.get(CONNECTIONS)]);
    assert.deepEqual(answers.map((a) => a.status), [200, 200]);
    const launches = fake.launches();
    assert.equal(launches.length, 1, 'one Azure CLI for both');
    assert.deepEqual(launches[0].argv, AZ_ARGV, 'today\'s argv');
    await fake.gone(launches[0]);
    assert.ok(!alive(launches[0].pid) && !alive(launches[0].child), 'nothing left running');
    assert.deepEqual(hosts.seen.map((s) => [s.url, s.headers[0]]).sort(), [[CONNECTIONS, ['Authorization', `Bearer ${LIVE_TOKEN}`]], [PLATFORM_ROW, ['Authorization', `Bearer ${LIVE_TOKEN}`]]].sort());
    assert.ok(outputRedaction.obtainedTokens().includes(LIVE_TOKEN), 'the token is noted, so no output carries it');
    assert.equal(auth.powerAppsTokenFailureKind(), null, 'a read that succeeded clears the failure');
    assert.deepEqual([listenerCounts(), cancel.live.count, escaped], [before, subscribed, []]);

    cancel.cancel();
    const error = await caught(made.compat.get(PLATFORM_ROW));
    assert.equal(error && error.code, 'CANCELLED', 'after the cancel the next GET is refused as a cancellation');
    assert.ok(!String(error.message).includes(LIVE_TOKEN) && !String(error.stack).includes(LIVE_TOKEN), 'the refusal does not carry the token');
    assert.deepEqual([hosts.seen.length, fake.launches().length, fake.pac()], [2, 1, []], 'nothing more sent or started');
  } finally {
    if (b) await b.root.end();
    await hosts.close();
  }
});

test('engine route: a warm credential is read without starting the Azure CLI, and a cancelled invocation neither uses nor clears it', async (t) => {
  const fake = fakeCli(t);
  // A CLI that would fail: a launch would be seen, and a cleared memo would leave the next GET without a credential.
  fake.set({ mode: 'fail' });
  const hosts = await powerAppsHosts();
  const before = listenerCounts();
  const ends = [];
  try {
    onlyThrough(t, hosts.agent);
    const cancel = countedCancel();
    cancel.cancel();
    const cancelled = compatOver(hosts, cancel.port);
    ends.push(cancelled.b);
    assert.equal((await caught(cancelled.compat.get(PLATFORM_ROW)) || {}).code, 'CANCELLED', 'refused though the memo could answer');
    const warm = compatOver(hosts, createNodeCancel().signal);
    ends.push(warm.b);
    assert.equal(await outcome(warm.compat.get(PLATFORM_ROW)), 'sent', 'the memo still answers');
    assert.deepEqual(hosts.seen.map((s) => s.headers[0]), [['Authorization', `Bearer ${LIVE_TOKEN}`]], 'one GET, signed with the warm token');
    assert.deepEqual([fake.launches().length, fake.pac(), auth.powerAppsTokenFailureKind()], [0, [], null], 'no Azure CLI started');
    assert.deepEqual(listenerCounts(), before);
    // The check over the same warm credential: answered from it, with no child, and without the token in its answer.
    const answer = await partsOver(hosts, createNodeCancel().signal).powerAppsAvailability();
    assert.deepEqual([answer, fake.launches().length, hosts.seen.length], ['available', 0, 1], 'available, no Azure CLI, nothing sent');
  } finally {
    for (const b of ends) await b.root.end();
    await hosts.close();
  }
});
