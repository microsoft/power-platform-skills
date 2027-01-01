'use strict';
// A `node --require` preload that records every request an entry script hands to the Dataverse transport, in order, around the
// fake the case runs over (or none). It pins what a write script SENDS, beside the streams, exit status and files
// helpers/cli-characterization.js already records, so a refactor that keeps the output but changes the wire is caught.
//
//   WRITE_PIN_INNER_PRELOAD   the case's own fake preload (an absolute path), or empty for none; required in the middle, below
//   WRITE_PIN_REQUEST_LOG     the file the requests are written to, as JSON, when the process exits
//
// Why three places, and in this order. The fakes replace different layers: fake-apps-org-preload.js and
// fake-connection-reference-preload.js wrap `createAzHttpClient` and hand it their own `request`; fake-power-platform-preload.js
// replaces `auth.makeRequest` and the Node socket (host/node-transport.js), and answers `auth.dataverseRequest` itself. So:
//   1. BEFORE the fake, `createAzHttpClient` is wrapped: whatever `request` it is handed (the socket, or a fake's) is recorded as
//      `client`. A fake that wraps the export later captures this wrapper as "the real one", so its own request is recorded too.
//   2. The fake is loaded.
//   3. AFTER it, `auth.makeRequest` (what the fake socket calls at request time) and `auth.dataverseRequest` are wrapped. A
//      makeRequest made from inside a recorded `client` request is the same request one layer down, so it is not recorded twice.
// A request is { via, method, url, headers, body } with the body as text. GUIDs are replaced by `<guid-N>` in order of first
// appearance, because the fakes mint row ids at random (randomUUID); a pinned GUID the case passes is renamed alike in every run.
//
//   WRITE_PIN_AT_SOCKET=1     record at the socket instead: every `auth.makeRequest` (what the fake socket hands each request to), nested
//                             or not, as `socket`, and nothing at the two upper layers. For a script whose client answers a request by
//                             sending others inside it — solution-settings.js's long action reads the import job back while the
//                             ImportSolution request is still the one in flight — so that those reads are pinned too, not folded
//                             into the request that made them.
//
//   WRITE_PIN_VIRTUAL_CLOCK=1 skip the back-offs a refused or unanswered read is sent again after (helpers/virtual-clock.js): the same
//                             requests in the same order, without the seconds between them. Installed before any product module loads.
if (process.env.WRITE_PIN_VIRTUAL_CLOCK === '1') require('./virtual-clock.js').installVirtualClock({ maxSkippedMs: 45000 }); // no command waits over 29 s
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const { AsyncLocalStorage } = require('node:async_hooks');

const LIB = path.resolve(PLUGIN_ROOT, 'scripts', 'lib');
const log = [];
const AT_SOCKET = process.env.WRITE_PIN_AT_SOCKET === '1';
// Whether the code running now is inside a recorded request (a `client` or a `dataverseRequest`). Held as async context, not a
// counter: a transport that awaits (a token read, a retry's sleep) before calling makeRequest would find a counter already back
// at zero — a try/finally around a call that returns a promise unwinds before the promise settles — and record the request twice.
const inRecorded = new AsyncLocalStorage();
// WRITE_PIN_AZ_TOKEN=1 has the az-token client read its token through `auth.getAuthToken` at call time — the export the generic fake
// (fake-power-platform-preload.js) replaces with its own Azure CLI token. The client otherwise holds the original function, taken
// when it was loaded (before the fake), so a case over that fake stops at "Azure CLI (az) is not on PATH" and sends nothing.
const TEST_TOKEN = process.env.WRITE_PIN_AZ_TOKEN === '1' ? (origin, options) => require(path.join(LIB, '..', 'host', 'dataverse-auth.js')).getAuthToken(origin, options) : null;

const text = (body) => (body === undefined || body === null ? null : Buffer.isBuffer(body) ? body.toString('utf8') : typeof body === 'string' ? body : JSON.stringify(body));
const headersOf = (headers) => Object.fromEntries(Object.entries(headers || {}).map(([k, v]) => [k.toLowerCase(), String(v)]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
const entry = (via, req) => ({ via, method: String(req.method || 'GET').toUpperCase(), url: String(req.url), headers: headersOf(req.headers), body: text(req.body) });

const client = require(path.join(LIB, '..', 'host', 'sdk-http-client.js'));
const realCreate = client.createAzHttpClient;
client.createAzHttpClient = (origin, deps = {}) => {
  const signed = TEST_TOKEN ? { ...(deps || {}), getToken: TEST_TOKEN } : deps;
  if (!signed || typeof signed.request !== 'function') return realCreate(origin, signed);
  const inner = signed.request;
  return realCreate(origin, {
    ...signed,
    request: (req) => {
      if (!AT_SOCKET) log.push(entry('client', req));
      return inRecorded.run(true, () => inner(req));
    },
  });
};

if (process.env.WRITE_PIN_INNER_PRELOAD) require(process.env.WRITE_PIN_INNER_PRELOAD);

const auth = require(path.join(LIB, '..', 'host', 'dataverse-auth.js'));
const realMake = auth.makeRequest;
auth.makeRequest = (req) => {
  if (AT_SOCKET) log.push(entry('socket', req));
  else if (!inRecorded.getStore()) log.push(entry('makeRequest', req));
  return realMake(req);
};
const realDataverse = auth.dataverseRequest;
auth.dataverseRequest = (envUrl, method, apiPath, body, opts) => {
  if (!AT_SOCKET) log.push({ via: 'dataverseRequest', method: String(method).toUpperCase(), url: `${envUrl}|${apiPath}`, headers: {}, body: text(body) });
  return inRecorded.run(true, () => realDataverse(envUrl, method, apiPath, body, opts));
};

process.on('exit', () => {
  if (!process.env.WRITE_PIN_REQUEST_LOG) return;
  const names = new Map();
  const guid = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/g;
  const rename = (s) => (typeof s === 'string' ? s.replace(guid, (g) => {
    const key = g.toLowerCase();
    if (!names.has(key)) names.set(key, `<guid-${names.size + 1}>`);
    return names.get(key);
  }) : s);
  const out = log.map((r) => ({ via: r.via, method: r.method, url: rename(r.url), headers: Object.fromEntries(Object.entries(r.headers).map(([k, v]) => [k, rename(v)])), body: rename(r.body) }));
  fs.writeFileSync(process.env.WRITE_PIN_REQUEST_LOG, JSON.stringify(out));
});

// The requests so far, for a preload that records where its own events fall among them (helpers/effect-order-preload.js).
module.exports = { log };
