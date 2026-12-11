'use strict';
// The child process of process-socket.test.js: plain GETs to one Dataverse environment through the teardown's two routes' own
// sockets, in a process whose environment (NODE_USE_ENV_PROXY, HTTPS_PROXY, NODE_EXTRA_CA_CERTS) the test chose, because Node
// reads the proxy setting once, when it builds its global agent at start-up.
// `node process-socket-child.js <config.json>`; config: { serverPort, routes: ['older'|'engine'|'engine-readers', …], perRoute,
// out, workspace? }.
//
//   - older   the older route: createAzHttpClient(env, nodeTransport(env)) — teardown-model-app.js builds its client so, and hands
//             the Node adapter no agent;
//   - engine  the engine route's host (host/teardown-apply.js openTeardownApply) handed host/node-transport.js processSocket(),
//             as the command line hands it on --apply; the GETs are sent by the teardown root's own client, inside `own`;
//   - engine-readers  the same, with the page-ownership readers the entry hands the engine route (host/teardown-records.js
//             teardownPageReaders, over `workspace`) made and read between the GETs: what they read, and how many requests and
//             client sockets Node made from just before they were made to the end of the second GET, are returned.
// A route that fails returns the error's message and the `code` of it and of each `cause` under it (a TLS refusal is a code such as
// DEPTH_ZERO_SELF_SIGNED_CERT, usually wrapped by the client that saw it).
// Each route sends `perRoute` GETs one after the other, and the routes run one after the other, in this one process.
//
// What it writes to `out`: each request Node made (diagnostics channel `http.client.request.start`, which Node publishes for
// every ClientRequest: https://nodejs.org/api/diagnostics_channel.html#http) with whether its agent IS the global agent this
// process started with, and the index of that agent among the agents seen; each direct TLS connection to the environment's
// host; and each route's outcome.
// The environment's host name is kept to the end — the TLS server name and the CONNECT a proxy is sent — but a DIRECT connection
// to it is redirected to the test's loopback server (tls.connect, which Node's https agent calls through the module), so nothing
// here resolves a name or reaches a real service. A connection through a proxy is handed its socket (`options.socket`) and is not
// redirected: it goes where the proxy took it.
const fs = require('node:fs');
const tls = require('node:tls');
const https = require('node:https');
const channels = require('node:diagnostics_channel');

const config = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const HOST = 'contoso.crm.dynamics.com';
const ORIGIN = `https://${HOST}`;
const TOKEN = 'process-socket-token-0123456789';
const seen = { requests: [], direct: [], routes: [] };

// Before anything reads the token: host/dataverse-auth.js reads it through its own binding of getAuthToken, so the one place to
// answer it is the Azure CLI call itself. Nothing else this child runs starts `az`.
const processRunner = require('../../../../../../plugins/model-apps/scripts/host/process-runner.js');
const realRunSync = processRunner.runSync;
processRunner.runSync = (command, args, options) => (command === 'az' && args[0] === 'account' && args[1] === 'get-access-token' ? `${TOKEN}\n` : realRunSync(command, args, options));

const globalAtStart = https.globalAgent;
const agents = [];
// One entry per ClientRequest: Node can publish `start` more than once for one request (it is published from the request's
// finish, which a request handed a pooled socket can reach twice), so a request already seen is not counted again.
const counted = new WeakSet();
channels.subscribe('http.client.request.start', ({ request }) => {
  if (counted.has(request)) return;
  counted.add(request);
  if (!agents.includes(request.agent)) agents.push(request.agent);
  seen.requests.push({ route: seen.routes.length < config.routes.length ? config.routes[seen.routes.length] : null, path: request.path, global: request.agent === globalAtStart, agent: agents.indexOf(request.agent) });
});

const realConnect = tls.connect;
tls.connect = function redirected(...args) {
  const options = args[0];
  if (options && typeof options === 'object' && !options.socket && (options.host === HOST || options.servername === HOST)) {
    seen.direct.push({ host: options.host, servername: options.servername || null });
    return realConnect.call(this, { ...options, host: '127.0.0.1', port: config.serverPort, servername: HOST }, ...args.slice(1));
  }
  return realConnect.apply(this, args);
};

const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { nodeTransport, processSocket } = require('../../../../../../plugins/model-apps/scripts/host/node-transport.js');
const { openTeardownApply } = require('../../../../../../plugins/model-apps/scripts/host/teardown-apply.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { teardownPageReaders } = require('../../../../../../plugins/model-apps/scripts/host/teardown-records.js');

// Every socket a client opens in this process, whichever module opens it (net.connect / tls.connect build a net.Socket and
// connect it): counted while the page readers read, so a reader that reached the network by any path, not only by an http
// request, is seen. Node's `net.client.socket` channel publishes each client socket: https://nodejs.org/api/diagnostics_channel.html#net
let sockets = 0;
channels.subscribe('net.client.socket', () => { sockets += 1; });
// The app the readers read records for: the spec's unique name and its pages' names (helpers/page-teardown-world.js pageSpec).
const READER_SPEC = {
  solution: { uniqueName: 'ContosoPages', publisherPrefix: 'contoso' },
  app: { name: 'Contoso Pages', uniqueName: 'contoso_pages' },
  pages: [{ key: 'overview', name: 'Overview' }, { key: 'detail', name: 'Detail' }],
};

const WHO = '/api/data/v9.2/WhoAmI';
const codesOf = (error) => {
  const codes = [];
  for (let e = error, depth = 0; e && typeof e === 'object' && depth < 8; e = e.cause, depth += 1) if (typeof e.code === 'string') codes.push(e.code);
  return codes;
};
const ended = (owned) => ({ failed: owned.failed, error: owned.error ? String(owned.error && owned.error.message) : null, codes: codesOf(owned.error), end: owned.outcome.status });
// Node gives a keep-alive socket back to the agent's pool only once the response has ended AND the request has finished
// (lib/_http_client.js: responseOnEnd releases only when `req.writableFinished`, else requestOnFinish does, and the socket's
// 'free' comes a tick after either). A GET here resolves at the response's end, so on a loaded machine the next GET can be asked
// for before the earlier request's 'finish', find no free socket, and open a second connection (a Windows runner on Node 20
// counted 2 for 4 requests). So each GET first waits, bounded, until the global agent holds no socket in use; a route that never
// gives its socket back still ends the wait, and the second connection it then makes is what the test counts.
const RELEASE_WAIT_MS = 2000;
async function released() {
  const until = Date.now() + RELEASE_WAIT_MS;
  while (Object.values(https.globalAgent.sockets).some((list) => list.length) && Date.now() < until) await new Promise((resolve) => setImmediate(resolve));
}
const getWho = async (client) => { await released(); return client.get(`${ORIGIN}${WHO}`); };
const ROUTES = {
  async older() {
    const client = createAzHttpClient(ORIGIN, nodeTransport(ORIGIN));
    const bodies = [];
    for (let i = 0; i < config.perRoute; i += 1) bodies.push(await getWho(client));
    return { bodies };
  },
  async engine() {
    const root = openTeardownApply({ env: ORIGIN, managed: { publicationBarrier: createPublicationBarrier() }, host: processSocket() });
    const owned = await root.own(async ({ client }) => {
      const bodies = [];
      for (let i = 0; i < config.perRoute; i += 1) bodies.push(await getWho(client));
      return { bodies };
    });
    return { ...owned.value, ...ended(owned) };
  },
  // The window measured: from just before the readers are made (teardownPageReaders, as the entry makes them) through both reads,
  // all inside the root's `own`; then, separately, through the GET after them. It covers the readers' construction, their reads,
  // and any work they left running that reached the network before that GET ended; it does not cover work started later than
  // that, nor how the runner wires the readers into the page step (teardown-apply-page-readers.test.js runs that wiring).
  async 'engine-readers'() {
    const root = openTeardownApply({ env: ORIGIN, managed: { publicationBarrier: createPublicationBarrier() }, host: processSocket() });
    const owned = await root.own(async ({ client }) => {
      const bodies = [await getWho(client)];
      const before = { requests: seen.requests.length, sockets };
      const readers = teardownPageReaders({ env: ORIGIN, spec: READER_SPEC, workspaceDir: config.workspace });
      const ownership = await readers.ownership();
      const pending = await readers.pendingCreations();
      const read = {
        created: ownership.created.map((r) => r.pageId),
        teardown: ownership.teardown.map((r) => r.pageId),
        pending: [...pending].map(([key, entries]) => [key, entries.map((e) => e.pageId)]),
        requests: seen.requests.length - before.requests,
        sockets: sockets - before.sockets,
      };
      bodies.push(await getWho(client));
      read.throughGet = { requests: seen.requests.length - before.requests, sockets: sockets - before.sockets };
      return { bodies, read };
    });
    return { ...owned.value, ...ended(owned) };
  },
};

(async () => {
  for (const route of config.routes) {
    try {
      seen.routes.push({ route, ...(await ROUTES[route]()) });
    } catch (error) {
      seen.routes.push({ route, thrown: String(error && error.stack), codes: codesOf(error) });
    }
  }
  seen.globalUnchanged = https.globalAgent === globalAtStart;
  fs.writeFileSync(config.out, JSON.stringify(seen));
  // The global agent keeps its keep-alive sockets open; the test is answered, so end now rather than wait for them to idle out.
  process.exit(0);
})();
