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
const fs = require('node:fs');
const path = require('node:path');

const LIB = path.resolve(__dirname, '..', '..', 'lib');
const log = [];
let inClient = 0;

const text = (body) => (body === undefined || body === null ? null : Buffer.isBuffer(body) ? body.toString('utf8') : typeof body === 'string' ? body : JSON.stringify(body));
const headersOf = (headers) => Object.fromEntries(Object.entries(headers || {}).map(([k, v]) => [k.toLowerCase(), String(v)]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
const entry = (via, req) => ({ via, method: String(req.method || 'GET').toUpperCase(), url: String(req.url), headers: headersOf(req.headers), body: text(req.body) });

const client = require(path.join(LIB, 'sdk-http-client.js'));
const realCreate = client.createAzHttpClient;
client.createAzHttpClient = (origin, deps = {}) => {
  if (!deps || typeof deps.request !== 'function') return realCreate(origin, deps);
  const inner = deps.request;
  return realCreate(origin, {
    ...deps,
    request: (req) => {
      log.push(entry('client', req));
      inClient += 1;
      try {
        return inner(req);
      } finally {
        inClient -= 1;
      }
    },
  });
};

if (process.env.WRITE_PIN_INNER_PRELOAD) require(process.env.WRITE_PIN_INNER_PRELOAD);

const auth = require(path.join(LIB, 'dataverse-auth.js'));
const realMake = auth.makeRequest;
auth.makeRequest = (req) => {
  if (!inClient) log.push(entry('makeRequest', req));
  return realMake(req);
};
const realDataverse = auth.dataverseRequest;
auth.dataverseRequest = (envUrl, method, apiPath, body, opts) => {
  log.push({ via: 'dataverseRequest', method: String(method).toUpperCase(), url: `${envUrl}|${apiPath}`, headers: {}, body: text(body) });
  return realDataverse(envUrl, method, apiPath, body, opts);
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
