'use strict'; // @test area=hosts layer=entry kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The process socket (scripts/host/node-transport.js processSocket): what the command line hands the teardown's engine route
// on --apply, so the engine route's requests go out on the same Node agent as the older route's did — by identity — and so keep
// the keep-alive pool, the proxy routing NODE_USE_ENV_PROXY sets up, and the CA store that the older route had.
//
// The older route (createAzHttpClient over nodeTransport, as teardown-model-app.js builds it) hands the Node adapter no agent, so
// Node sends on `https.globalAgent`. Each case below runs both routes as real child processes (helpers/process-socket-child.js),
// in an environment the case chose — Node reads NODE_USE_ENV_PROXY once, when it builds its global agent at start-up — against a
// loopback TLS server for the environment's own host name, through a loopback CONNECT proxy when the case sets one.
//
// NODE_USE_ENV_PROXY is Node's built-in proxy support (added in Node 22.21.0 and 24.5.0): with it, Node builds its GLOBAL agent
// with `proxyEnv: process.env`, and an agent made with `new https.Agent()` and no `proxyEnv` option sends direct
// (https://nodejs.org/api/http.html#built-in-proxy-support). So a route handed a fresh agent would silently stop using a proxy
// the maker configured; the proxy cases below go red on that. On a Node without the feature (Node 20 in the test matrix) neither
// route can use a proxy; those cases are skipped, by name and with that reason.
//
// The teardown command line (teardown-model-app.js main) is the one production caller of processSocket; the last case pins that.
const { PLUGIN_ROOT: MODEL_APPS_PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const nodeHttps = require('node:https');
const { spawn } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { makeTestCertificate } = require('../helpers/test-certificate.js');
const { processSocket } = require('../../../../../../plugins/model-apps/scripts/host/node-transport.js');
const { takeSocket } = require('../../../../../../plugins/model-apps/scripts/host/injected-socket.js');
const { recordPageCreation, recordPagePending } = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');

const PLUGIN_ROOT = path.resolve(MODEL_APPS_PLUGIN_ROOT);
const CHILD = path.join(SORTED_TESTS_DIR, 'helpers', 'process-socket-child.js');
const HOST = 'contoso.crm.dynamics.com';
const CHILD_HANG_GUARD_MS = 60000;

// Node's built-in proxy support: 22.21 onwards on 22, 24.5 onwards, and every later major.
const [MAJOR, MINOR] = process.versions.node.split('.').map(Number);
const ENV_PROXY = MAJOR >= 25 || (MAJOR === 24 && MINOR >= 5) || (MAJOR === 22 && MINOR >= 21);
const NO_ENV_PROXY = `Node ${process.versions.node} has no built-in proxy support (NODE_USE_ENV_PROXY needs 22.21+ or 24.5+), so neither route can use a proxy here`;

const certificate = makeTestCertificate({ dnsNames: [HOST] });
const CA_FILE = path.join(certificate.dir, 'cert.pem');

// The environment's service: one answer for every request, and each TLS connection and each request (its header lines as
// sent) counted.
async function startService(t) {
  const seen = { connections: 0, requests: [] };
  const server = nodeHttps.createServer({ key: certificate.key, cert: certificate.cert }, (req, res) => {
    seen.requests.push({ method: req.method, url: req.url, rawHeaders: req.rawHeaders });
    res.setHeader('content-type', 'application/json');
    res.end('{"UserId":"00000000-0000-0000-0000-000000000001"}');
  });
  server.on('secureConnection', () => { seen.connections += 1; });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  return { port: server.address().port, seen };
}

// A CONNECT proxy: each request head as it arrived, and the tunnel opened to the service whatever host the CONNECT named.
async function startProxy(t, servicePort) {
  const heads = [];
  const sockets = new Set();
  const proxy = net.createServer((client) => {
    sockets.add(client);
    client.on('error', () => {});
    let head = Buffer.alloc(0);
    const onData = (chunk) => {
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf('\r\n\r\n');
      if (end < 0) return;
      client.off('data', onData);
      heads.push(head.subarray(0, end).toString('latin1'));
      const upstream = net.connect(servicePort, '127.0.0.1', () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length > end + 4) upstream.write(head.subarray(end + 4));
        upstream.pipe(client);
        client.pipe(upstream);
      });
      sockets.add(upstream);
      upstream.on('error', () => client.destroy());
    };
    client.on('data', onData);
  });
  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { for (const s of sockets) s.destroy(); proxy.close(resolve); }));
  return { url: `http://127.0.0.1:${proxy.address().port}`, heads };
}

// The child's environment: this process's, less every setting that changes where a request goes or which certificate it trusts
// (proxy variables; NODE_TLS_REJECT_UNAUTHORIZED, which with `0` accepts any certificate; the CA store variables Node and OpenSSL
// read; NODE_OPTIONS, which can carry --use-env-proxy, --use-system-ca or --use-openssl-ca), plus the test CA when the case trusts
// it, and the case's own settings. So no case passes because the machine running it turned verification off or added a CA.
const INHERITED = /^(https?_proxy|all_proxy|no_proxy|node_use_env_proxy|node_tls_reject_unauthorized|node_extra_ca_certs|node_use_system_ca|ssl_cert_file|ssl_cert_dir|node_options)$/i;
function childEnv(extra, trusted) {
  const env = {};
  for (const [name, value] of Object.entries(process.env)) if (!INHERITED.test(name)) env[name] = value;
  return { ...env, ...(trusted ? { NODE_EXTRA_CA_CERTS: CA_FILE } : {}), POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', ...extra };
}

// One child: it must exit 0 by itself, within the guard, having written what it saw — a child ended by the guard, one that could
// not start, or one that wrote nothing fails the case. A child the guard kills is waited for (`close`: it has exited and its
// output is shut) before the case fails, so nothing of it outlives the case. `trusted: false` runs it without the test CA and
// leaves each route's failure to the case.
async function runChild({ servicePort, routes, perRoute, env = {}, workspace, trusted = true }) {
  const dir = makeTempDir('process-socket-');
  const out = path.join(dir, 'seen.json');
  const configFile = path.join(dir, 'config.json');
  fs.writeFileSync(configFile, JSON.stringify({ serverPort: servicePort, routes, perRoute, out, workspace }));
  const child = spawn(process.execPath, [CHILD, configFile], { cwd: dir, env: childEnv(env, trusted), stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.stdout.resume();
  const ended = await new Promise((resolve) => {
    let guarded = false;
    const guard = setTimeout(() => { guarded = true; child.kill('SIGKILL'); }, CHILD_HANG_GUARD_MS);
    child.on('error', (error) => { clearTimeout(guard); resolve({ error }); });
    child.on('close', (code, signal) => { clearTimeout(guard); resolve(guarded ? { guard: true, code, signal } : { code, signal }); });
  });
  assert.deepEqual(ended, { code: 0, signal: null }, `the child ended by itself: ${stderr}`);
  assert.ok(fs.existsSync(out), `the child wrote what it saw: ${stderr}`);
  const seen = JSON.parse(fs.readFileSync(out, 'utf8'));
  // Each route ran to its end and was answered every time.
  assert.deepEqual(seen.routes.map((r) => r.route), routes, stderr);
  if (!trusted) return seen;
  // Each route ran to its end and was answered every time.
  for (const r of seen.routes) {
    assert.equal(r.thrown, undefined, `${r.route} threw`);
    assert.deepEqual(r.bodies.map((b) => b.status), Array(perRoute).fill(200), r.route);
    if (r.route !== 'older') assert.deepEqual({ failed: r.failed, error: r.error, codes: r.codes, end: r.end }, { failed: false, error: null, codes: [], end: 'ok' });
  }
  assert.equal(seen.globalUnchanged, true, 'nothing replaced the global agent during the run');
  return seen;
}

const WHO = '/api/data/v9.2/WhoAmI';

test('both routes send on the very agent object Node made as its global agent, and share its one keep-alive pool', async (t) => {
  const service = await startService(t);
  const seen = await runChild({ servicePort: service.port, routes: ['older', 'engine', 'older'], perRoute: 2 });
  assert.deepEqual(seen.requests, [
    ...Array(2).fill({ route: 'older', path: WHO, global: true, agent: 0 }),
    ...Array(2).fill({ route: 'engine', path: WHO, global: true, agent: 0 }),
    ...Array(2).fill({ route: 'older', path: WHO, global: true, agent: 0 }),
  ]);
  // Six requests, one connection: the engine route took the older route's pooled socket, and its end (the teardown root's
  // drain and close) left the pool to the requests after it.
  assert.equal(service.seen.requests.length, 6);
  assert.equal(service.seen.connections, 1);
  assert.equal(seen.direct.length, 1);
  // The same request on the wire from both routes.
  for (const r of service.seen.requests) assert.deepEqual(r, service.seen.requests[0]);
});

test('with the page-ownership readers handed in, the engine route still sends on the global agent, and the readers send nothing', async (t) => {
  // The records the readers must find, so a reader that read nothing cannot pass: one page this app made, one still pending.
  const workspace = path.join(makeTempDir('process-socket-records-'), '.maker-workspace');
  const OWN = '11111111-1111-4111-8111-111111111111';
  const PENDING = '22222222-2222-4222-8222-222222222222';
  recordPageCreation(workspace, 'contoso_pages', 'overview', OWN, 'Overview', `https://${HOST}`);
  recordPagePending(workspace, 'contoso_pages', 'detail', PENDING, 'Detail', `https://${HOST}`, 'c'.repeat(64));
  const service = await startService(t);
  const seen = await runChild({ servicePort: service.port, routes: ['older', 'engine-readers'], perRoute: 2, workspace });
  assert.deepEqual(seen.requests, [
    ...Array(2).fill({ route: 'older', path: WHO, global: true, agent: 0 }),
    ...Array(2).fill({ route: 'engine-readers', path: WHO, global: true, agent: 0 }),
  ]);
  // The readers are reads of local disk: from just before they were made through both reads, Node made no request and no client
  // socket; through the GET after them, only that GET, on the pooled connection. (The window is described at the child's
  // `engine-readers` route.)
  assert.deepEqual(seen.routes[1].read, {
    created: [OWN], teardown: [], pending: [['detail', [PENDING]]], requests: 0, sockets: 0, throughGet: { requests: 1, sockets: 0 },
  });
  assert.deepEqual({ requests: service.seen.requests.length, connections: service.seen.connections }, { requests: 4, connections: 1 });
});

// The trust the cases here rely on is the test CA alone: without it, each route refuses the loopback server's certificate at the
// handshake, so nothing reaches the origin — and that holds with NODE_TLS_REJECT_UNAUTHORIZED=0 in this process, which the child
// does not inherit.
for (const route of ['older', 'engine']) {
  test(`without the test CA the ${route} route refuses the server's certificate and sends nothing to the origin`, async (t) => {
    const service = await startService(t);
    const seen = await runChild({ servicePort: service.port, routes: [route], perRoute: 1, trusted: false });
    const [r] = seen.routes;
    assert.equal(route === 'older' ? r.thrown !== undefined : r.failed, true, JSON.stringify(r));
    assert.ok(r.codes.includes('DEPTH_ZERO_SELF_SIGNED_CERT'), JSON.stringify(r));
    if (route === 'engine') assert.notEqual(r.end, 'ok');
    assert.ok(seen.direct.length >= 1, 'the route did try the origin');
    assert.deepEqual({ requests: service.seen.requests.length, connections: service.seen.connections }, { requests: 0, connections: 0 });
  });
}

for (const route of ['older', 'engine']) {
  test(`keep-alive: two requests one after the other on the ${route} route go out on one connection`, async (t) => {
    const service = await startService(t);
    const seen = await runChild({ servicePort: service.port, routes: [route], perRoute: 2 });
    assert.deepEqual(seen.requests.map((r) => r.global), [true, true]);
    assert.deepEqual({ requests: service.seen.requests.length, connections: service.seen.connections }, { requests: 2, connections: 1 });
  });
}

// What one route sends with the case's proxy settings: the proxy's CONNECT heads, the direct connections, the service's requests.
async function sendOnce(t, route, proxied) {
  const service = await startService(t);
  const proxy = await startProxy(t, service.port);
  const env = proxied ? { NODE_USE_ENV_PROXY: '1', HTTPS_PROXY: proxy.url } : { HTTPS_PROXY: proxy.url };
  const seen = await runChild({ servicePort: service.port, routes: [route], perRoute: 1, env });
  return { connects: proxy.heads, direct: seen.direct.length, requests: service.seen.requests };
}

test('with NODE_USE_ENV_PROXY and HTTPS_PROXY set, both routes send the same CONNECT to the proxy and the same request through it', { skip: ENV_PROXY ? false : NO_ENV_PROXY }, async (t) => {
  const older = await sendOnce(t, 'older', true);
  const engine = await sendOnce(t, 'engine', true);
  assert.equal(older.connects.length, 1);
  assert.match(older.connects[0], new RegExp(`^CONNECT ${HOST.replace(/\./g, '\\.')}:443 HTTP/1\\.1\r\n`));
  assert.equal(older.direct, 0);
  assert.equal(older.requests.length, 1);
  assert.equal(older.requests[0].url, WHO);
  assert.deepEqual(engine, older);
});

test('with HTTPS_PROXY set but NODE_USE_ENV_PROXY not, neither route sends to the proxy: both connect direct, with the same request', async (t) => {
  const older = await sendOnce(t, 'older', false);
  const engine = await sendOnce(t, 'engine', false);
  assert.deepEqual({ connects: older.connects, direct: older.direct, requests: older.requests.length }, { connects: [], direct: 1, requests: 1 });
  assert.deepEqual(engine, older);
});

test('processSocket hands the engine route Node\'s global https agent itself, frozen, and takeSocket takes it like any host\'s', () => {
  const socket = processSocket();
  assert.ok(Object.isFrozen(socket) && Object.isFrozen(socket.agents));
  assert.deepEqual(Object.keys(socket), ['agents']);
  assert.deepEqual(Object.keys(socket.agents), ['https']);
  assert.equal(socket.agents.https, nodeHttps.globalAgent);
  const taken = takeSocket(socket);
  assert.notEqual(taken, socket, 'taken into an object of takeSocket\'s own');
  assert.equal(taken.agents.https, nodeHttps.globalAgent);
  assert.deepEqual(Object.keys(taken), ['agents']);
});

test('a host that hands Node\'s global agent from a test is taken as an injected socket: by the same own-property, read-once checks, with no exemption for that agent', () => {
  const global = nodeHttps.globalAgent;
  const lookup = () => {};
  const cancel = { aborted: false };
  const taken = takeSocket({ agents: { https: global }, lookup, cancel });
  assert.deepEqual({ https: taken.agents.https, lookup: taken.lookup, cancel: taken.cancel }, { https: global, lookup, cancel });
  // The global agent does not stand in for a missing or inherited socket: each is refused as it is for any other agent.
  for (const host of [undefined, {}, { agents: {} }, { agents: { https: undefined } }, Object.create({ agents: { https: global } }), { agents: Object.create({ https: global }) }]) {
    assert.throws(() => takeSocket(host), /a socket handed to it/);
  }
  let reads = 0;
  const once = takeSocket({ get agents() { reads += 1; return { https: global }; } });
  assert.equal(once.agents.https, global);
  assert.equal(reads, 1);
});

test('the teardown command line, the build\'s write parts and the two plan hosts are the production files that reach the process socket, besides the module that makes it', () => {
  // Code lines only: a comment may name it (host/injected-socket.js does), a call or an import may not.
  const inCode = (text) => text.split('\n').some((line) => !/^\s*(\/\/|\/?\*)/.test(line) && /\bprocessSocket\b/.test(line));
  const found = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(PLUGIN_ROOT, full).split(path.sep).join('/');
      if (entry.isDirectory()) {
        if (!['node_modules', '.git'].includes(entry.name) && rel !== 'scripts/tests' && rel !== 'engine/tests') walk(full);
      } else if (/\.(c|m)?js$/.test(entry.name) && inCode(fs.readFileSync(full, 'utf8'))) found.push(rel);
    }
  };
  walk(PLUGIN_ROOT);
  // host/build-plan-host.js: a plan's or a preview's one read session (build-model-app.js loads it on demand). host/build-plan-ports.js: the
  // same session of the command line's offline plan, whose composition is its own (offlinePlanHost).
  assert.deepEqual(found, ['scripts/host/build-plan-host.js', 'scripts/host/build-plan-ports.js', 'scripts/host/build-write-parts.js', 'scripts/host/node-transport.js', 'scripts/teardown-model-app.js']);
});
