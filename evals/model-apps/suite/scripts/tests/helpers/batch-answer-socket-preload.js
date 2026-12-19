'use strict';
// A `node --require` preload for stock-apply-roots.test.js: the command line's own socket, in a child process. Loaded by the request
// recorder (write-request-recorder-preload.js) as its inner preload, it hands the plugin's HTTP client the stock Node socket
// (scripts/host/node-transport.js) to a loopback server in this process (helpers/batch-answer-socket.js), and the server hands each
// request to the fake the case runs over. So the chain at send time is
//   the client -> the recorder (records the request) -> the stock socket -> the loopback server (records it again) -> the fake,
// and the answer comes back the other way as octets on a real connection, read by the plugin's own port as it reads any answer.
//
//   WRITE_PIN_SOCKET_INNER   the fake preload to load (an absolute path; write-pin-lifecycle-org-preload.js)
//   WRITE_PIN_SOCKET_ANSWER  JSON { nth, apply, status, headers, body64 }: the nth POST /$batch is applied by the fake when `apply`, then
//                            answered `status` with `headers` and the bytes `body64` (base64) instead of the fake's own answer
//   WRITE_PIN_SOCKET_LOG     the file written at exit: { served: ['<METHOD> <path>', ...], tape: '<base64 of the octets the server wrote
//                            for that batch answer>' }
// The server and its connections are unref'd, so the process ends when the script is done, as it would with no server in it.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const { batchAnswerSocket } = require('./batch-answer-socket.js');

const client = require(path.resolve(PLUGIN_ROOT, 'scripts', 'host', 'sdk-http-client.js'));
const given = JSON.parse(process.env.WRITE_PIN_SOCKET_ANSWER || '{}');
const isBatch = (req) => String(req.method).toUpperCase() === 'POST' && /\/\$batch$/.test(new URL(req.url).pathname);

let made = null;
let live = null;
let batches = 0;
let answeredAt = -1;
const outer = client.createAzHttpClient;
client.createAzHttpClient = (origin, deps = {}) => {
  if (!deps || typeof deps.request !== 'function') return outer(origin, deps);
  const forward = deps.request;
  if (!made) made = batchAnswerSocket(new URL(String(origin)).origin, { unref: true }).then((s) => { live = s; return s; });
  const seam = async (req) => {
    if (!isBatch(req) || ++batches !== given.nth) return forward(req);
    if (given.apply) await forward(req);
    answeredAt = live.served.findLastIndex((r) => r.method === 'POST' && /\/\$batch$/.test(new URL(r.url).pathname));
    return { statusCode: given.status, headers: given.headers, body: Buffer.from(given.body64, 'base64') };
  };
  let send = null;
  const request = async (req) => {
    if (!send) send = (await made).over(seam);
    return send(req);
  };
  return outer(origin, { ...deps, request });
};

if (process.env.WRITE_PIN_SOCKET_INNER) require(process.env.WRITE_PIN_SOCKET_INNER);

process.on('exit', () => {
  if (!process.env.WRITE_PIN_SOCKET_LOG) return;
  const served = live ? live.served.map((r) => `${r.method} ${decodeURIComponent(new URL(r.url).pathname.replace(/^\/api\/data\/v9\.\d/, '') + new URL(r.url).search)}`) : [];
  const tape = live && answeredAt >= 0 ? live.tape[answeredAt] : null;
  fs.writeFileSync(process.env.WRITE_PIN_SOCKET_LOG, JSON.stringify({ served, tape: tape ? tape.toString('base64') : null }));
});
