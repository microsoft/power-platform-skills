'use strict';
// An https.Agent whose connections are an in-memory socket pair to an http.Server in this process: a request sent through it is a
// real Node ClientRequest (its headers, its body, its framing written as Node writes them to a socket), read by a real Node server
// parser, and answered by a test's handler — with no listening port, no DNS and no TLS. The Node adapter (host/node/http.js) takes
// it through its `agents` option, so everything above the socket is the product's own: the allow-list, the byte limits, the
// hand-over and the 'finish' a write root's evidence reads.
//
// The pair is written here rather than taken from `stream.duplexPair`, which Node 20 (in the test matrix) does not have. Each end
// is a Duplex whose writes are pushed to the other; ending one ends the other's reading, and destroying one destroys the other,
// as a closed TCP connection would. The socket methods Node's client and server call on a net.Socket (timeouts, keep-alive,
// Nagle, ref) are no-ops: there is no kernel socket to tune.
const { Duplex } = require('node:stream');
const nodeHttp = require('node:http');
const nodeHttps = require('node:https');

function socketPair() {
  const ends = [];
  const make = (peerIndex) => {
    const peer = () => ends[peerIndex];
    const end = new Duplex({
      read() {},
      write(chunk, encoding, done) {
        const other = peer();
        if (other && !other.destroyed) other.push(chunk);
        done();
      },
      final(done) {
        const other = peer();
        if (other && !other.destroyed) other.push(null);
        done();
      },
      destroy(error, done) {
        const other = peer();
        if (other && !other.destroyed) other.destroy();
        done(error);
      },
    });
    for (const name of ['setTimeout', 'setNoDelay', 'setKeepAlive', 'ref', 'unref']) end[name] = () => end;
    Object.assign(end, { remoteAddress: '127.0.0.1', remotePort: 443, remoteFamily: 'IPv4', localAddress: '127.0.0.1', localPort: 50000 });
    return end;
  };
  ends.push(make(1), make(0));
  return ends;
}

/**
 * @param {(req: object) => Promise<{ statusCode: number, headers?: object, body?: string|Buffer } | { reset: true } | { raw: string } | { idleTimeout: true }>} answer
 *   given `{ method, url, headers, rawHeaders, body }` (the url absolute, on the Host the request named; `headers` with each name
 *   as the client wrote it, without the four a Node client adds for its own framing — Host, Connection, Content-Length,
 *   Transfer-Encoding — which `rawHeaders` keeps; `body` a Buffer, or undefined when the request had none). Besides a status, the
 *   answer may be `{ reset: true }` (the connection destroyed with no answer at all) or `{ raw }` (those bytes written on the
 *   connection as they are — a status line Node's server would not write, such as a 101 that switches protocols), or
 *   `{ idleTimeout: true }` (no answer, and the client's socket reports its idle timeout, as one left silent past it would)
 * @param {{ holdConnection?: (request: { method: string, path: string }) => (Promise<unknown> | null) }} [options]
 *   `holdConnection`: asked for each new connection with the request it is made for; a promise keeps that connection CONNECTING
 *   until it settles — the request waits for its socket as one
 *   whose TCP connect or TLS handshake has not finished, so none of it has been handed over — and one that never settles leaves
 *   it there until the request is given up
 * @returns {{ agent: import('node:https').Agent, connections: () => number, close: () => void }}
 */
function inMemoryHttps(answer, { holdConnection = null } = {}) {
  let connections = 0;
  const clients = new WeakMap();
  const server = nodeHttp.createServer((req, res) => {
    const parts = [];
    req.on('data', (b) => parts.push(b));
    req.on('end', async () => {
      const rawHeaders = [];
      const headers = {};
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const [name, value] = [req.rawHeaders[i], req.rawHeaders[i + 1]];
        rawHeaders.push([name, value]);
        if (!FRAMING.has(name.toLowerCase())) headers[name] = value;
      }
      const body = parts.length ? Buffer.concat(parts) : undefined;
      let reply;
      try {
        reply = await answer({ method: req.method, url: `https://${req.headers.host}${req.url}`, headers, rawHeaders, body });
      } catch (error) {
        reply = { statusCode: 599, headers: {}, body: `in-memory-https: the answer threw: ${error && error.message}` };
      }
      if (reply && reply.reset === true) { req.socket.destroy(); return; }
      // No answer, and the client's idle timer fires as it would on a real socket left silent past it (the pair's own
      // setTimeout is a no-op, so the timer is told here): the client gives the request up as timed out.
      if (reply && reply.idleTimeout === true) { const client = clients.get(req.socket); if (client) client.emit('timeout'); return; }
      if (reply && typeof reply.raw === 'string') { req.socket.write(reply.raw); return; }
      const text = reply.body === undefined || reply.body === null ? '' : reply.body;
      // The answer's Date is this process's own clock, which a recorded run keeps still: Node's server would read the machine's past it, and
      // a build keeps the Date of the answer that made a part (the creation record's `answeredAt`), so two runs would write other bytes.
      res.writeHead(reply.statusCode, { Date: new Date().toUTCString(), ...(reply.headers || {}), 'Content-Length': Buffer.byteLength(text) });
      res.end(text);
    });
  });
  const agent = new nodeHttps.Agent();
  // Node's agent hands createConnection socket options, whose path it has cleared; the request it is for is the one being added,
  // since an agent with no socket limit creates its connection inside addRequest.
  let adding = null;
  const addRequest = agent.addRequest;
  agent.addRequest = function add(req, options) {
    adding = req;
    try { return addRequest.call(this, req, options); } finally { adding = null; }
  };
  agent.createConnection = () => {
    connections += 1;
    const [client, served] = socketPair();
    clients.set(served, client);
    const held = holdConnection && adding ? holdConnection({ method: adding.method, path: adding.path }) : null;
    if (!held) {
      server.emit('connection', served);
      return client;
    }
    client.connecting = true;
    held.then(() => {
      if (client.destroyed) return;
      client.connecting = false;
      server.emit('connection', served);
      client.emit('connect');
      client.emit('secureConnect');
    });
    return client;
  };
  return { agent, connections: () => connections, close: () => { agent.destroy(); server.close(); } };
}

const FRAMING = new Set(['host', 'connection', 'content-length', 'transfer-encoding']);

module.exports = { inMemoryHttps, socketPair };
