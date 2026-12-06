'use strict';
// A `node --require` preload that records every request a page / data / request write script hands to its Dataverse layer, in
// order, around the fake the case runs over (or none). page-write-scripts-pinned.test.js runs the goldens' cases of genpage,
// genpage-upload, add-page-to-solution, data-fix and dataverse-request under it, so moving a script's logic behind an engine
// operation cannot change what the environment is sent while the printed output stays the same.
//
//   PAGE_PIN_INNER_PRELOADS   the case's own fake preloads (absolute paths, joined by path.delimiter), or empty for none
//   PAGE_PIN_REQUEST_LOG      the file the requests are written to, as JSON, when the process exits
//
// The fakes replace different layers, so four are recorded, each tagged `via`:
//   client          BEFORE the fake, `createAzHttpClient` is wrapped so the wire `request` it is handed (the Node socket, or a
//                   fake's such as data-fix-org's) is recorded. Headers are recorded too: the bearer token is the fake's fixed one.
//   http            AFTER the fake, the client `createAzHttpClient` answers is wrapped (a Proxy, so its prototype and identity
//                   checks stay as they were): each get / post / patch / delete / postRaw / patchRaw call the SDK or a script makes
//                   on it is recorded — this is the only layer the page fake (fake-genpage-preload.js) exposes, because it hands
//                   out its own client and never reaches a wire request.
//   makeRequest     AFTER the fake, `auth.makeRequest` (what the Node socket of a fake transport calls at request time).
//   dataverseRequest AFTER the fake, `auth.dataverseRequest` (scripts take it at load, which is after this preload).
// One request is recorded once, at the lowest layer that saw it: a `makeRequest` call made while a recorded `client` request runs is
// that request one layer down, and so is a `client` request made while a recorded `http` call runs — that call's entry is then
// replaced by the first `client` request beneath it, which carries the wire headers (a retry beneath the same call is one more
// `client` entry). "While it runs" is the call's whole asynchronous life, not its first synchronous turn: each layer runs its inner
// call in an AsyncLocalStorage context, which follows every await beneath it, so a token read or a backoff before the request is
// sent cannot let it be recorded again.
// GUIDs are replaced by `<guid-N>` in order of first appearance, because the fakes mint row ids at random (randomUUID).
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const { AsyncLocalStorage } = require('node:async_hooks');
const path = require('node:path');

const LIB = path.resolve(PLUGIN_ROOT, 'scripts', 'lib');
const log = [];
// What the call being recorded is: { client: true } beneath a client request; { http: entry index, lowered } beneath an http call.
const layer = new AsyncLocalStorage();

const text = (body) => {
  if (body === undefined || body === null) return null;
  if (body instanceof Uint8Array) return Buffer.from(body.buffer, body.byteOffset, body.byteLength).toString('utf8');
  return typeof body === 'string' ? body : JSON.stringify(body);
};
const headersOf = (headers) => Object.fromEntries(Object.entries(headers || {}).map(([k, v]) => [k.toLowerCase(), String(v)])
  .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
const entry = (via, req) => ({ via, method: String(req.method || 'GET').toUpperCase(), url: String(req.url), headers: headersOf(req.headers), body: text(req.body) });

const client = require(path.join(LIB, '..', 'host', 'sdk-http-client.js'));
const realCreate = client.createAzHttpClient;
client.createAzHttpClient = (origin, deps = {}) => {
  if (!deps || typeof deps.request !== 'function') return realCreate(origin, deps);
  const inner = deps.request;
  return realCreate(origin, {
    ...deps,
    request: (req) => {
      const above = layer.getStore();
      if (above && above.http !== undefined && !above.lowered) {
        log[above.http] = entry('client', req);
        above.lowered = true;
      } else {
        log.push(entry('client', req));
      }
      return layer.run({ client: true }, () => inner(req));
    },
  });
};

for (const inner of (process.env.PAGE_PIN_INNER_PRELOADS || '').split(path.delimiter).filter(Boolean)) require(inner);

// The client's verbs: (url, options) for a read or a delete, (url, body, options) for a write.
const BODILESS = new Set(['get', 'delete']);
const VERBS = new Set(['get', 'post', 'patch', 'delete', 'postRaw', 'patchRaw']);
const methodOf = (verb) => verb.replace(/Raw$/, '').toUpperCase();
const afterFake = client.createAzHttpClient;
client.createAzHttpClient = (...args) => {
  const made = afterFake(...args);
  if (!made || typeof made !== 'object') return made;
  return new Proxy(made, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver);
      if (typeof key !== 'string' || !VERBS.has(key) || typeof value !== 'function') return value;
      return function recorded(url, ...rest) {
        const options = BODILESS.has(key) ? rest[0] : rest[1];
        log.push({ via: 'http', method: methodOf(key), url: String(url), headers: headersOf(options && options.headers), body: BODILESS.has(key) ? null : text(rest[0]) });
        return layer.run({ http: log.length - 1, lowered: false }, () => value.apply(target, [url, ...rest]));
      };
    },
  });
};

const auth = require(path.join(LIB, '..', 'host', 'dataverse-auth.js'));
const realMake = auth.makeRequest;
auth.makeRequest = (req) => {
  const above = layer.getStore();
  if (!(above && above.client)) log.push(entry('makeRequest', req));
  return realMake(req);
};
const realDataverse = auth.dataverseRequest;
auth.dataverseRequest = (envUrl, method, apiPath, body, opts) => {
  log.push({ via: 'dataverseRequest', method: String(method).toUpperCase(), url: `${envUrl}|${apiPath}`, headers: {}, body: text(body) });
  return realDataverse(envUrl, method, apiPath, body, opts);
};

process.on('exit', () => {
  if (!process.env.PAGE_PIN_REQUEST_LOG) return;
  const names = new Map();
  const guid = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/g;
  const rename = (s) => (typeof s === 'string' ? s.replace(guid, (g) => {
    const key = g.toLowerCase();
    if (!names.has(key)) names.set(key, `<guid-${names.size + 1}>`);
    return names.get(key);
  }) : s);
  const out = log.map((r) => ({ via: r.via, method: r.method, url: rename(r.url), headers: Object.fromEntries(Object.entries(r.headers).map(([k, v]) => [k, rename(v)])), body: rename(r.body) }));
  fs.writeFileSync(process.env.PAGE_PIN_REQUEST_LOG, JSON.stringify(out));
});
