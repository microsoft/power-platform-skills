'use strict';
// The peer the engine route's Node requests meet in a parity recording: a stand-in for `https.request` that the route oracle's
// recorder installs only in a child started with the parity preload (helpers/engine-route-preload.js; route-oracle-recorder.js
// installChild). The engine's own adapter (scripts/host/node/http.js dispatch) is left whole — its port, hand-over, evidence and
// retry policy are the product's; this module is only the other end of the socket, and it answers through the recorder's one
// strict fake service (`serve`, the recorder's `port`), so a request is keyed, answered and recorded as every other send is.
//
// What the adapter does with Node's request, and so what this peer must give it (see node/http.js dispatch):
//   transport.request(href, { method, headers, agent?, lookup?, timeout })  -> req
//   req 'socket' (a connected socket: not connecting, TLS protocol known)   -> the adapter hands the request over: req.end(body)
//                                                                              or req.write(piece)… then req.end()
//   req 'finish'                                                             -> its last byte went to the (fake) OS
//   req 'response' res, res 'data'…, res 'end' with res.complete            -> a reply
//   req 'error' before any 'response'                                        -> no answer, before the headers
//   res 'aborted' / 'close' with res.complete false                          -> an answer cut off after its headers
// A send is one physical request: it starts at the hand-over (the first write or end on the connected socket), not at
// `request()`, and it is served once its end is handed over, with every chunk's bytes joined in order. A request destroyed before
// the hand-over sent nothing. One destroyed after a part of its body was handed over, but before its end, sent bytes the service
// may hold without a whole request: that phase is not modelled, so it is refused (the recording then fails) rather than answered.
//
// NOT EXERCISED HERE. The peer always hands the adapter a socket that is already connected, and its `setTimeout` does nothing, so
// the adapter's connect path (a socket still connecting, a failed lookup or connect) and its socket-timeout path never run in a
// parity recording. Today's route is no different: its fake port answers below its own transport, which connects and times out
// nothing either. Both paths are equally unexercised, so parity says nothing about them; host-node-conformance.test.js covers them.
const { EventEmitter } = require('node:events');

// The options of Node's request that would send it somewhere other than its URL says, or by another route than a socket.
const RETARGETING = ['host', 'hostname', 'port', 'path', 'protocol', 'auth', 'socketPath', 'createConnection', 'defaultPort', 'localAddress', 'family'];

// The fixture's origin, exactly: scheme, host and effective port, and no credentials. Never a prefix, so a look-alike host
// (contoso.crm.dynamics.com.example) or another port is off-origin.
function sameOrigin(target, origin) {
  let url;
  try { url = new URL(String(target)); } catch { return false; }
  const want = new URL(origin);
  const port = (u) => u.port || (u.protocol === 'https:' ? '443' : u.protocol === 'http:' ? '80' : '');
  return url.protocol === want.protocol && url.hostname === want.hostname && port(url) === port(want) && !url.username && !url.password;
}

/**
 * @param {{ origin: string, serve: (req: object) => Promise<object>, refuse: () => never, interrupted: (what: string) => void }} deps
 *   `serve(req)` is the recorder's port, given `{ url, method, headers, body, ...nodeOptions }` as handed to Node; it answers
 *   `{ lost, message }` (a reset before any header) or `{ status, headers, body, chunks?, cutAfter? }`: `chunks` the body's pieces in
 *   delivery order (default: the body whole), `cutAfter` the number of them delivered before the connection is cut.
 *   `refuse` throws as the recorder's refusal does; `interrupted` reports a request cut part-way through its own body.
 */
function createNodeRequest({ origin, serve, refuse, interrupted }) {
  return function request(target, options, callback) {
    // The adapter's one shape: a URL string and an options object, no callback. Anything else is not the root's request.
    if (typeof target !== 'string' || !options || typeof options !== 'object' || callback !== undefined) return refuse();
    if (!sameOrigin(target, origin) || RETARGETING.some((k) => options[k] !== undefined)) return refuse();
    const url = new URL(target);
    const { method = 'GET', headers = {}, ...nodeOptions } = options;
    const req = new EventEmitter();
    const chunks = [];
    const state = { handedOver: false, ended: false, destroyed: false, closed: false, served: false };
    req.method = String(method).toUpperCase();
    req.path = `${url.pathname}${url.search}`;
    req.maxHeadersCount = null;
    const close = () => {
      if (state.closed) return;
      state.closed = true;
      process.nextTick(() => req.emit('close'));
    };
    const socket = Object.assign(new EventEmitter(), { destroyed: false, connecting: false, getProtocol: () => 'TLSv1.3', destroy() { this.destroyed = true; } });
    req.write = (chunk) => {
      if (state.destroyed || state.ended) return false;
      state.handedOver = true;
      if (chunk !== undefined && chunk !== null) chunks.push(Buffer.from(chunk));
      return true;
    };
    req.end = (chunk) => {
      if (state.destroyed || state.ended) return req;
      state.handedOver = true;
      state.ended = true;
      if (chunk !== undefined && chunk !== null) chunks.push(Buffer.from(chunk));
      // Absent is not empty: a request that handed over no body at all has none, one that handed over zero bytes has an empty one.
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      // Served at once, in the hand-over's own call: the send is recorded where the adapter handed it over, under the async
      // context it was handed over in (the recorder's offer ownership reads it).
      const answered = serve({ url: target, method: req.method, headers, body, ...nodeOptions });
      state.served = true;
      process.nextTick(() => { if (!state.destroyed) req.emit('finish'); });
      answered.then((answer) => deliver(answer), () => { if (!state.destroyed) { req.emit('error', Object.assign(new Error('route parity: the fake service failed'), { code: 'ROUTE_PARITY_SERVE' })); close(); } });
      return req;
    };
    req.destroy = () => {
      if (state.destroyed) return req;
      state.destroyed = true;
      socket.destroyed = true;
      if (state.handedOver && !state.ended) interrupted(`${req.method} ${target}: destroyed after ${chunks.reduce((n, c) => n + c.length, 0)} body byte(s) were handed over, before its end`);
      close();
      return req;
    };
    req.setTimeout = () => req;
    function deliver(answer) {
      if (state.destroyed || !answer) return;
      if (answer.lost) {
        // The connection reset before any header: the request's error, with the scenario's own code and words, and no response.
        req.emit('error', Object.assign(new Error(answer.message), { code: answer.lost }));
        close();
        return;
      }
      const res = new EventEmitter();
      const raw = [];
      for (const [name, value] of Object.entries(answer.headers || {})) {
        for (const v of Array.isArray(value) ? value : [value]) raw.push(name, String(v));
      }
      res.statusCode = answer.status;
      res.rawHeaders = raw;
      // Node's view of the same lines: names lower-cased, a repeated name's values joined with ', ' (set-cookie kept as a list).
      res.headers = {};
      for (let i = 0; i < raw.length; i += 2) {
        const key = raw[i].toLowerCase();
        if (key === 'set-cookie') (res.headers[key] = res.headers[key] || []).push(raw[i + 1]);
        else res.headers[key] = key in res.headers ? `${res.headers[key]}, ${raw[i + 1]}` : raw[i + 1];
      }
      res.complete = false;
      req.emit('response', res);
      const pieces = Array.isArray(answer.chunks) ? answer.chunks : [answer.body === undefined ? '' : answer.body];
      const cut = Number.isInteger(answer.cutAfter) ? answer.cutAfter : null;
      const given = cut === null ? pieces : pieces.slice(0, cut);
      for (const piece of given) {
        if (state.destroyed) return;
        const bytes = Buffer.from(String(piece), 'utf8');
        if (bytes.length) res.emit('data', bytes);
      }
      if (state.destroyed) return;
      if (cut !== null) {
        // Cut after the headers: what arrived was delivered, and the answer ends incomplete — never a successful end.
        res.emit('aborted');
        res.emit('close');
        close();
        return;
      }
      res.complete = true;
      res.emit('end');
      res.emit('close');
      close();
    }
    // Node assigns a socket on a later turn; this one is connected already (a pooled socket), so the adapter hands over at once.
    process.nextTick(() => { if (!state.destroyed) req.emit('socket', socket); });
    return req;
  };
}

module.exports = { createNodeRequest, sameOrigin, RETARGETING };
