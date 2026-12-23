'use strict';
// Preloaded (`node --require <this file> <script>`) into a real pcf command so that nothing it sends leaves the machine: every
// http / https request, DNS lookup and fetch is answered here. pcf's HTTP client (host/dataverse-auth.js makeRequest) calls
//   https.request({ method, headers, hostname, port, path, timeout }, (res) => ...)
// and reads `res.statusCode`, `res.headers`, the body's 'data' / 'end' and `res.complete`; a request that cannot be sent fails with the
// request's 'error' event, which for a host that does not resolve is
//   Error: getaddrinfo ENOTFOUND contoso.crm.dynamics.com   (code 'ENOTFOUND', syscall 'getaddrinfo')
// The command under test runs its own code end to end — the SDK, its transport, the printer — over answers the test chose:
//   PCF_FAKE_NET_ROUTES_FILE  path to a UTF-8 JSON array of { match, status, body } (or { match, status, text }, or { match, fail: true }).
//                             The first route whose `match` (a regular expression) is found in "<METHOD> <decoded path>" answers;
//                             `body` is sent as JSON, `text` as it is, as text/plain (a gateway or proxy page, not a Dataverse error).
//                             Every other request, and a route with `fail`, fails as a host that does not resolve: the network is never reached.
//   PCF_FAKE_NET_SUFFIX  appended to that failure's message: a test plants a value there to see what a command prints of it.
//   PCF_FAKE_NET_LOG     a file each request is appended to, one "<METHOD> <host><path>" line, so a test can count what was sent.
const fs = require('node:fs');
const dns = require('node:dns');
const http = require('node:http');
const https = require('node:https');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');

const routes = JSON.parse(fs.readFileSync(process.env.PCF_FAKE_NET_ROUTES_FILE, 'utf8')).map((route) => ({ ...route, re: new RegExp(route.match) }));

function notFound(hostname) {
  const suffix = process.env.PCF_FAKE_NET_SUFFIX ? ` ${process.env.PCF_FAKE_NET_SUFFIX}` : '';
  return Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}${suffix}`), { code: 'ENOTFOUND', syscall: 'getaddrinfo', hostname });
}

function record(line) {
  if (process.env.PCF_FAKE_NET_LOG) fs.appendFileSync(process.env.PCF_FAKE_NET_LOG, `${line}\n`);
}

// Both call shapes Node accepts: request(options, callback) and request(url, [options], callback).
function fakeRequest(first, second, third) {
  let options = first;
  let callback = typeof second === 'function' ? second : third;
  if (typeof first === 'string' || first instanceof URL) {
    const url = new URL(first);
    options = { method: 'GET', hostname: url.hostname, path: `${url.pathname}${url.search}`, ...(second && typeof second === 'object' ? second : {}) };
  }
  const method = String(options.method || 'GET').toUpperCase();
  const hostname = String(options.hostname || options.host || 'localhost');
  const requestPath = String(options.path || '/');
  const req = new EventEmitter();
  let finished = false;
  req.write = () => true;
  req.setTimeout = () => req;
  req.setHeader = () => {};
  req.destroy = () => { finished = true; return req; };
  req.abort = req.destroy;
  req.end = () => {
    record(`${method} ${hostname}${requestPath}`);
    const key = `${method} ${decodeURIComponent(requestPath)}`;
    const route = routes.find((candidate) => candidate.re.test(key));
    setImmediate(() => {
      if (finished) return;
      finished = true;
      if (!route || route.fail) {
        req.emit('error', notFound(hostname));
        return;
      }
      const res = new PassThrough();
      res.statusCode = route.status || 200;
      const text = typeof route.text === 'string';
      res.headers = { 'content-type': text ? 'text/plain; charset=utf-8' : 'application/json; odata.metadata=minimal' };
      res.complete = false;
      res.on('end', () => { res.complete = true; });
      if (callback) callback(res);
      res.end(Buffer.from(text ? route.text : JSON.stringify(route.body === undefined ? {} : route.body), 'utf8'));
    });
    return req;
  };
  return req;
}

for (const mod of [http, https]) {
  mod.request = fakeRequest;
  mod.get = (...args) => { const req = fakeRequest(...args); req.end(); return req; };
}
dns.lookup = function lookup(hostname, options, callback) {
  const done = typeof options === 'function' ? options : callback;
  process.nextTick(() => done(notFound(hostname)));
  return {};
};
dns.promises.lookup = async (hostname) => {
  throw notFound(hostname);
};
globalThis.fetch = async (input) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  record(`FETCH ${url.hostname}${url.pathname}${url.search}`);
  throw new TypeError('fetch failed', { cause: notFound(url.hostname) });
};
