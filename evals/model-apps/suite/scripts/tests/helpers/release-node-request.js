'use strict';
// The peer an older release's Node requests meet in a route trace (helpers/publish-route-trace.js over another checkout,
// helpers/plugin-layout.js). A release has no request port: its one sender, scripts/lib/dataverse-auth.js makeRequest, calls Node's
// `https.request` itself, in the classic form, and reads the reply from the callback:
//
//   https.request({ method, headers, hostname, port, path, timeout }, (res) => …)   -> req
//   req.write(body)?, req.end()                                                   -> the request is handed over
//   res.statusCode, res.headers, res 'data'…, res 'end' (res.complete true)        -> a reply
//   req 'error' (error.code)                                                       -> no answer
//
// This stand-in answers that form through the recorder's one strict fake service (`serve`, the recorder's `port`), so a release's send
// is keyed, answered and recorded as every other send is, and makeRequest itself (its timeouts, its reading of the reply) runs as it
// does for a maker. Only the fixture's exact origin is answered; anything else is refused, as every socket is in a recording. A set-up's
// prior build (helpers/reach-cli.js) passes `origin: null`: its `serve` is the scenario's whole fake world, platform hosts included.
const { EventEmitter } = require('node:events');
const { sameOrigin } = require('./route-parity-node-request.js');

function createReleaseRequest({ origin, serve, refuse }) {
  return function request(options, onResponse) {
    if (typeof options === 'string' || options instanceof URL || !options || typeof options !== 'object') return refuse();
    const port = options.port ? `:${options.port}` : '';
    const url = `https://${options.hostname || options.host}${port}${options.path || '/'}`;
    if (origin !== null && !sameOrigin(url, origin)) return refuse();
    const req = new EventEmitter();
    const pieces = [];
    let ended = false;
    let destroyed = false;
    req.setTimeout = () => req;
    req.write = (chunk) => { pieces.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))); return true; };
    req.destroy = () => { destroyed = true; return req; };
    req.end = (chunk) => {
      if (ended) return req;
      ended = true;
      if (chunk !== undefined && chunk !== null) req.write(chunk);
      const body = pieces.length ? Buffer.concat(pieces).toString('utf8') : null;
      Promise.resolve(serve({ url, method: options.method || 'GET', headers: options.headers || {}, body })).then((answer) => {
        if (destroyed) return;
        if (answer.error) {
          const error = new Error(answer.error);
          if (answer.code) error.code = answer.code;
          req.emit('error', error);
          return;
        }
        const res = new EventEmitter();
        res.statusCode = answer.statusCode;
        // Node gives header names in lower case.
        res.headers = Object.fromEntries(Object.entries(answer.headers || {}).map(([name, value]) => [name.toLowerCase(), value]));
        res.complete = false;
        if (typeof onResponse === 'function') onResponse(res);
        const bytes = Buffer.isBuffer(answer.body) ? answer.body : Buffer.from(String(answer.body || ''), 'utf8');
        if (bytes.length) res.emit('data', bytes);
        res.complete = true;
        res.emit('end');
        res.emit('close');
      }, (error) => { if (!destroyed) req.emit('error', error); });
      return req;
    };
    return req;
  };
}

module.exports = { createReleaseRequest };
