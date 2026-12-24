'use strict';
// TEST CODE: a change set's answer delivered as BYTES through the command line's own socket. A loopback HTTP server stands in front of a
// fake environment's transport (`seam`), and the stock Node socket (plugins/model-apps/scripts/host/node-transport.js nodeTransport) sends to
// it, so the answer the plugin reads is the one a real peer put on the wire: its octets as sent (an invalid UTF-8 octet stays one), its
// header lines as written, and the outer length Node counted from those octets.
//
// What the server records, in order:
//   served  every request it received, as { method, url, body } (the url with the environment's origin, the body as UTF-8 text)
//   tape    the octets it wrote on the connection for each answer (status line, headers and body), one Buffer per request, at the
//           request's index in `served`, so a test can show which octets the peer emitted - e.g. an `FF` inside an error message, and not
//           the `EF BF BD` a replacement would have written
// An answer from `seam` is `{ statusCode, headers, body }`, the body a string (written as UTF-8) or a Buffer (written as it is).
//
// nodeTransport is required when a socket is made, not when this module loads: a decision control (authorized-decision-graph.js) makes
// its socket inside its body, so the socket is the graph's copy, as every other plugin module of that body is.
const http = require('node:http');
const path = require('node:path');
const { PLUGIN_ROOT } = require('./plugin-root.js');

const NODE_TRANSPORT = path.resolve(PLUGIN_ROOT, 'scripts', 'host', 'node-transport.js');

/**
 * @param {string} origin the environment's origin the client addresses (e.g. https://contoso.crm.dynamics.com)
 * @returns {Promise<{ over: (seam: Function) => Function, served: object[], tape: Buffer[], close: () => Promise<void> }>}
 *   `over(seam)` points the server at `seam` and answers the request port to hand createAzHttpClient.
 */
async function batchAnswerSocket(origin, { unref = false } = {}) {
  let seam = null;
  const served = [];
  const tape = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const request = { method: req.method, url: origin + req.url, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') };
      const at = served.push({ method: request.method, url: request.url, body: request.body }) - 1;
      const answer = await seam(request);
      // The chunks written from here on are this answer's: one connection answers one request at a time.
      req.socket.tapeAt = [];
      tape[at] = req.socket.tapeAt;
      const lines = Object.entries(answer.headers || {}).flatMap(([name, value]) => [].concat(value).flatMap((v) => [name, v]));
      // An answer that states neither its length nor a transfer coding is sent with its octet count as Content-Length, so the outer length
      // the plugin checks is the length of the octets on the wire (Node would otherwise chunk it).
      const stated = Object.keys(answer.headers || {}).some((name) => /^(content-length|transfer-encoding)$/i.test(name));
      if (!stated && answer.body !== undefined && answer.body !== null && answer.statusCode !== 204 && answer.statusCode !== 304) lines.push('content-length', String(Buffer.byteLength(answer.body)));
      res.writeHead(answer.statusCode, lines);
      res.end(answer.body === undefined || answer.body === null ? undefined : answer.body);
    });
  });
  // Node's server writes an answer's head and body through the connection's own `write` (OutgoingMessage _writeRaw), so wrapping it
  // per connection tapes exactly the octets that left; a chunk Node hands over as a string carries the encoding it is written in.
  server.on('connection', (socket) => {
    if (unref) socket.unref();
    const write = socket.write;
    socket.write = function taped(data, encoding, cb) {
      if (socket.tapeAt) socket.tapeAt.push(typeof data === 'string' ? Buffer.from(data, typeof encoding === 'string' ? encoding : 'utf8') : Buffer.from(data));
      return write.call(this, data, encoding, cb);
    };
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  if (unref) server.unref();
  const local = `http://127.0.0.1:${server.address().port}`;
  return {
    over(given) {
      seam = given;
      const { nodeTransport } = require(NODE_TRANSPORT);
      const socket = nodeTransport(local).request;
      return (req) => socket({ ...req, url: req.url.replace(origin, local) });
    },
    served,
    get tape() { return Array.from(tape, (t) => (t ? Buffer.concat(t) : null)); },
    close: async () => { server.closeAllConnections(); await new Promise((resolve) => { server.close(resolve); }); },
  };
}

module.exports = { batchAnswerSocket };
