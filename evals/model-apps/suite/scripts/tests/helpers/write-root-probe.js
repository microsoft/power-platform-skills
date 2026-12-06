'use strict';
// A write root (engine/gates/write-root.js) as a command line would compose it — over the evidenced Node port
// (host/node-transport.js `evidencedEngineHttp`) — and a loopback server that answers JSON, for the tests that state what
// the root does TODAY with the producers a command would hand it (the SDK, its pager, the page backend, the connectivity
// reads, each role). Nothing here leaves the machine: the server listens on 127.0.0.1, and an https origin is reached
// through a socket pool whose every connection goes to a loopback TLS server (`loopbackAgent`).

const nodeHttp = require('node:http');
const https = require('node:https');
const tls = require('node:tls');
const { evidencedEngineHttp } = require('../../../../../../plugins/model-apps/scripts/host/node-transport.js');
const { createNodeUrl } = require('../../../../../../plugins/model-apps/scripts/host/node/url.js');
const { createCancelController } = require('../../../../../../plugins/model-apps/engine/ports/cancel.js');
const { createWriteRoot, createBuildWriteRoot } = require('../../../../../../plugins/model-apps/engine/gates/write-root.js');

const NOW = Date.UTC(2031, 4, 6, 8, 0, 0);
// The engine signs (`credentials: 'engine'`): the tokens port the adapter is given is never asked on this route.
const UNSIGNED = Object.freeze({ identity: () => null, read: () => ({ token: null }) });
const NO_EFFECTS_YET = Object.freeze({ snapshot: () => ({ envelope: { workflowEffects: [], attempts: [] } }) });

const transportOver = (origin, port) => ({
  http: port, clock: { now: () => NOW, sleep: async () => {} }, entropy: { bytes: (n) => new Uint8Array(n) }, url: createNodeUrl(),
  cancel: createCancelController().signal, dataverseOrigin: (t) => (String(t).replace(/\/+$/, '') === origin ? origin : null),
  target: origin, makeError: (code, message) => Object.assign(new Error(message), { code }), deadlineMs: NOW + 600_000, maxResponseBytes: 10_000_000,
});

/**
 * A root pinned to `origin` over the evidenced Node port; `sources` as createWriteRoot takes them, `overrides` the adapter's,
 * `effects` the operation's workflow effect store (none recorded yet by default).
 */
function evidencedRoot(origin, sources, overrides = {}, effects = NO_EFFECTS_YET) {
  const { port, evidence } = evidencedEngineHttp(origin, UNSIGNED, overrides);
  return createWriteRoot({ transport: transportOver(origin, port), evidence, effects, sources });
}

/**
 * A build's write root (createBuildWriteRoot) over the same port, `{ root, workflow }`. `extra` is merged into its parts, so a
 * test can hand it what it must refuse; `evidence` is answered beside it, so a test can make a second root over it.
 */
function evidencedBuildRoot(origin, sources, { overrides = {}, extra = {} } = {}) {
  const { port, evidence } = evidencedEngineHttp(origin, UNSIGNED, overrides);
  const parts = Object.assign({ transport: transportOver(origin, port), evidence, sources }, extra);
  return { make: (over = parts) => createBuildWriteRoot(over), parts, evidence };
}

/**
 * A loopback http server answering each request with `answer(request, n)` — `{ status, body?, headers? }`, a body other than a
 * string or bytes sent as JSON — and keeping each request as `{ method, url (as sent), path (decoded), auth, body, headers }`.
 * `answer`'s third argument, `drop()`, destroys that request's socket, so its answer is lost while the server keeps listening.
 */
async function serve(answer) {
  const seen = [];
  const server = nodeHttp.createServer((req, res) => {
    const parts = [];
    req.on('data', (b) => parts.push(b));
    req.on('end', async () => {
      const request = { method: req.method, url: req.url, path: decodeURIComponent(req.url), auth: req.headers.authorization || null, body: Buffer.concat(parts), headers: req.headers };
      const n = seen.push(request);
      const a = await answer(request, n, () => req.socket.destroy());
      const body = a.body === undefined ? Buffer.alloc(0) : Buffer.from(typeof a.body === 'string' || a.body instanceof Uint8Array ? a.body : JSON.stringify(a.body));
      res.writeHead(a.status, { 'Content-Type': 'application/json', ...(a.headers || {}), 'Content-Length': String(body.length) });
      res.end(body);
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return { origin: `http://127.0.0.1:${server.address().port}`, seen, close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }) };
}

/**
 * An https socket pool whose every connection goes to the loopback TLS server listening on `port`, verified against the test
 * certificate (helpers/test-certificate.js, made for 127.0.0.1 and localhost): a root pinned to a Dataverse-shaped https origin
 * (https://contoso.crm.dynamics.com) then sends exactly what it would send there, and nothing leaves the machine.
 */
function loopbackAgent(port, certificate) {
  const agent = new https.Agent({ keepAlive: true });
  agent.createConnection = (options) => tls.connect({ ...options, host: '127.0.0.1', port, servername: 'localhost', ca: certificate.cert });
  return agent;
}

/** Settles `promise` to its value, or to the code (else the message) it was rejected with. */
const settle = (promise) => Promise.resolve(promise).then((v) => v, (e) => (e && e.code) || (e && e.message) || e);

module.exports = { NOW, transportOver, evidencedRoot, evidencedBuildRoot, serve, loopbackAgent, settle };
