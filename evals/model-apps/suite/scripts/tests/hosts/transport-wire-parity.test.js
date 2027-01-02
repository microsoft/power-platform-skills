'use strict'; // @test area=hosts layer=unit kind=behaviour
// The command line's Dataverse socket (host/node-transport.js: the Node http adapter under engine/transport/legacy-request.js)
// held against the helper it replaces (host/dataverse-auth.js makeRequest) on a real loopback socket: the same requests, the same
// bytes on the wire, the same answers and the same words for a failure — except for the differences listed in WIRE_DIFFERENCES,
// each pinned to the requests it touches, so a new one fails here.
//
// The requests are the ones the HTTP client policy builds (host/sdk-http-client.js createAzHttpClient), recorded from the policy
// itself and then sent by both sockets to a server that reads the raw bytes. What Node chooses by itself — its agent and
// connection reuse, the proxy routing NODE_USE_ENV_PROXY sets up, the CA store with NODE_EXTRA_CA_CERTS, SNI, the address family,
// no Accept-Encoding or User-Agent, no retry when a reused connection is reset — is compared in child processes, so the variables
// are read at start-up as Node reads them.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFile } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { makeTestCertificate } = require('../helpers/test-certificate.js');
const { makeRequest } = require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { nodeTransport } = require('../../../../../../plugins/model-apps/scripts/host/node-transport.js');
const { createNodeHttp } = require('../../../../../../plugins/model-apps/scripts/host/node/http.js');
const { createNodeClock, MAX_TIMER_MS } = require('../../../../../../plugins/model-apps/scripts/host/node/clock.js');
const { createLegacyRequest, GENERIC_WORDS } = require('../../../../../../plugins/model-apps/engine/transport/legacy-request.js');

const ORG = 'https://contoso.crm.dynamics.com';
const TOKEN = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.wire-parity-test-token';
const API = `${ORG}/api/data/v9.2/`;

// The differences from makeRequest on the wire, the only ones there are:
//   'length-framed'          a body makeRequest let Node send chunked (any text; bytes with no Content-Length among the headers)
//                            goes out with a Content-Length, written after the caller's headers, and no Transfer-Encoding;
//   'content-length-moved'   a Content-Length the caller put among its own headers is written after them, where the adapter
//                            writes it, instead of at the caller's place (same value, same body).
const WIRE_DIFFERENCES = Object.freeze(['length-framed', 'content-length-moved']);

// Each request the policy builds, as the client is asked for it, and the difference expected on the wire (null: none).
const CASES = [
  ['GET of rows', (c) => c.get(`${API}accounts?$top=1`), null],
  ['DELETE', (c) => c.delete(`${API}accounts(1)`), null],
  ['POST with no body', (c) => c.post(`${API}Publish`, undefined), null],
  ['POST of JSON', (c) => c.post(`${API}accounts`, { name: 'é' }), 'length-framed'],
  ['PATCH of JSON with If-Match', (c) => c.patch(`${API}accounts(1)`, { name: 'x' }, { headers: { 'If-Match': '*' } }), 'length-framed'],
  ['POST of a $batch', (c) => c.postRaw(`${API}$batch`, '--b\r\nX\r\n--b--', { headers: { 'Content-Type': 'multipart/mixed; boundary=b' } }), 'length-framed'],
  ['PATCH of bytes', (c) => c.patchRaw(`${API}accounts(1)/file`, Buffer.from([0, 1, 255]), { headers: { 'x-ms-file-name': 'a.bin' } }), null],
  ['PATCH of empty bytes', (c) => c.patchRaw(`${API}accounts(1)/file`, Buffer.alloc(0), { headers: { 'x-ms-file-name': 'a.bin' } }), null],
  // The vendored SDK's file upload (a generative page's source) declares the Content-Length itself, before its file name.
  ['PATCH of bytes with the caller\'s Content-Length', (c) => c.patchRaw(`${API}accounts(1)/filecontent`, Buffer.from([1, 2, 3]), {
    headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': '3', 'x-ms-file-name': 'a.bin', 'If-Match': '*' },
  }), 'content-length-moved'],
  ['GET of a file\'s bytes', (c) => c.get(`${API}accounts(1)/file/$value`, { binary: true }), null],
  ['DELETE with If-Match', (c) => c.delete(`${API}accounts(1)`, { headers: { 'If-Match': 'W/"7"' } }), null],
  ['POST of an empty text body', (c) => c.postRaw(`${API}Publish`, '', { headers: { 'Content-Type': 'text/plain' } }), null],
  ['POST of a 2.2 MB JSON body', (c) => c.post(`${API}accounts`, { text: 'é'.repeat(1_100_000) }), 'length-framed'],
  ['PATCH of bytes with a Latin-1 file name', (c) => c.patchRaw(`${API}accounts(1)/file`, Buffer.from([7]), { headers: { 'x-ms-file-name': 'résumé ©.bin' } }), null],
  ['GET of a percent-encoded non-ASCII filter', (c) => c.get(`${API}accounts?$filter=name%20eq%20%27%C3%A9%E2%82%AC%27`), null],
  ['GET of a raw non-ASCII filter', (c) => c.get(`${API}accounts?$filter=name eq 'é€'`), null],
];

// A loopback server that keeps the raw bytes of every request, per connection, and answers each with `reply` (raw bytes, or a
// function of the request returning them; null to stay silent; 'destroy' to close the connection unanswered; or
// { bytes, thenDestroyMs } to write the bytes and close the connection that long after). `early(head)`, when given, is asked as
// soon as a request's head has arrived, before its body: bytes it returns are written then, and that request gets no `reply`.
async function rawServer(reply = () => 'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}', { early } = {}) {
  const requests = [];
  let connections = 0;
  const sockets = new Set();
  const server = net.createServer((socket) => {
    const connection = ++connections;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    // What arrived, joined only once a length-framed request can be whole (a large upload arrives in many chunks).
    let chunks = [];
    let total = 0;
    let need = 0;
    let earlyAsked = false;
    let answeredEarly = false;
    socket.on('data', (data) => {
      chunks.push(data);
      total += data.length;
      if (total < need) return;
      let buffered = Buffer.concat(chunks);
      for (;;) {
        const end = buffered.indexOf('\r\n\r\n');
        if (early && !earlyAsked && end >= 0) {
          earlyAsked = true;
          const bytes = early(buffered.subarray(0, end).toString('latin1'));
          if (bytes) { socket.write(bytes); answeredEarly = true; }
        }
        const parsed = parseRequest(buffered);
        if (!parsed) {
          const declared = end >= 0 && /\r\ncontent-length: *(\d+)/i.exec(buffered.subarray(0, end).toString('latin1'));
          need = declared ? end + 4 + Number(declared[1]) : 0;
          chunks = [buffered];
          total = buffered.length;
          return;
        }
        buffered = buffered.subarray(parsed.length);
        chunks = [buffered];
        total = buffered.length;
        need = 0;
        const request = { connection, ...parsed };
        requests.push(request);
        const wasEarly = answeredEarly;
        earlyAsked = false;
        answeredEarly = false;
        if (wasEarly) continue;
        const answer = reply(request);
        if (answer === 'destroy') { socket.destroy(); return; }
        if (answer && answer.thenDestroyMs !== undefined) {
          socket.write(answer.bytes);
          setTimeout(() => socket.destroy(), answer.thenDestroyMs);
        } else if (answer !== null) socket.write(answer);
      }
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin, requests, connections: () => connections,
    close: () => new Promise((resolve) => { for (const s of sockets) s.destroy(); server.close(resolve); }),
  };
}

// One HTTP/1.1 request from the front of `bytes`, or null when it has not all arrived:
//   <head lines>\r\n\r\n then, by the head's framing, `Content-Length` bytes, or chunks (<hex size>\r\n<bytes>\r\n … 0\r\n\r\n).
function parseRequest(bytes) {
  const end = bytes.indexOf('\r\n\r\n');
  if (end < 0) return null;
  const head = bytes.subarray(0, end).toString('latin1');
  let at = end + 4;
  if (/\r\ntransfer-encoding: *chunked/i.test(head)) {
    const chunks = [];
    for (;;) {
      const line = bytes.indexOf('\r\n', at);
      if (line < 0) return null;
      const size = parseInt(bytes.subarray(at, line).toString('latin1'), 16);
      if (bytes.length < line + 2 + size + 2) return null;
      chunks.push(bytes.subarray(line + 2, line + 2 + size));
      at = line + 2 + size + 2;
      if (size === 0) break;
    }
    return { head, framing: 'chunked', body: Buffer.concat(chunks), length: at };
  }
  const declared = /\r\ncontent-length: *(\d+)/i.exec(head);
  const size = declared ? Number(declared[1]) : 0;
  if (bytes.length < at + size) return null;
  return { head, framing: declared ? 'length' : 'none', body: Buffer.from(bytes.subarray(at, at + size)), length: at + size };
}

// The head makeRequest wrote, changed by the one listed difference `kind` names, as the adapter is expected to write it.
function expectedHead(head, kind, bodyLength) {
  const lines = head.split('\r\n');
  const host = lines.findIndex((l) => /^host:/i.test(l));
  if (kind === 'length-framed') {
    const out = lines.filter((l) => !/^transfer-encoding:/i.test(l));
    out.splice(host, 0, `Content-Length: ${bodyLength}`);
    return out.join('\r\n');
  }
  if (kind === 'content-length-moved') {
    const at = lines.findIndex((l, i) => i < host && /^content-length:/i.test(l));
    const [line] = lines.splice(at, 1);
    lines.splice(host - 1, 0, line);
    return lines.join('\r\n');
  }
  return head;
}

// The difference a pair of heads shows: null when equal, else the listed one that explains it, else 'unlisted'.
function differenceOf(before, after, bodyLength) {
  if (before === after) return null;
  return WIRE_DIFFERENCES.find((kind) => expectedHead(before, kind, bodyLength) === after) || 'unlisted';
}

// The options the policy hands its `request` for each case, recorded from the policy itself.
async function recordedRequests() {
  const recorded = [];
  const client = createAzHttpClient(ORG, {
    getToken: () => TOKEN,
    request: async (opts) => { recorded.push(opts); return { statusCode: 200, headers: {}, body: opts.binary ? Buffer.alloc(0) : '{}' }; },
  });
  const out = [];
  for (const [name, call, difference] of CASES) {
    const before = recorded.length;
    await call(client);
    assert.equal(recorded.length, before + 1, name);
    out.push({ name, opts: recorded[before], difference });
  }
  return out;
}

const toLoopback = (opts, origin) => ({ ...opts, url: opts.url.replace(ORG, origin) });

test('each request the policy builds goes on the wire as makeRequest wrote it, but for the listed differences', async () => {
  const server = await rawServer();
  try {
    const adapter = nodeTransport(server.origin);
    for (const { name, opts, difference } of await recordedRequests()) {
      const sent = toLoopback(opts, server.origin);
      const first = server.requests.length;
      const old = await makeRequest(sent);
      const now = await adapter.request(sent);
      const [a, b] = server.requests.slice(first);
      assert.deepEqual(now, old, `${name}: the answer`);
      assert.ok(a.body.equals(b.body), `${name}: the body bytes`);
      assert.equal(differenceOf(a.head, b.head, a.body.length), difference, `${name}:\n${a.head}\n----\n${b.head}`);
      if (difference === 'length-framed') assert.deepEqual([a.framing, b.framing], ['chunked', 'length'], name);
      else assert.equal(b.framing, a.framing, name);
    }
  } finally {
    await server.close();
  }
});

test('both publish sockets preserve invalid UTF-8 without changing a real replacement character', async () => {
  const invalid = Buffer.from([0xff]);
  const valid = Buffer.from('\uFFFD');
  for (const [body, expected] of [[invalid, invalid], [valid, '\uFFFD']]) {
    const head = Buffer.from(`HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\n\r\n`);
    const server = await rawServer(() => Buffer.concat([head, body]));
    try {
      const sent = { url: `${server.origin}/api/data/v9.0/PublishXml`, method: 'POST', body: '{}' };
      assert.deepEqual((await makeRequest(sent)).body, expected);
      assert.deepEqual((await nodeTransport(server.origin).request(sent)).body, expected);
    } finally {
      await server.close();
    }
  }
});

test('an empty body of bytes with no Content-Length among the headers is length-framed too', async () => {
  const server = await rawServer();
  try {
    const sent = { url: `${server.origin}/empty`, method: 'POST', headers: { 'X-A': '1' }, body: Buffer.alloc(0) };
    await makeRequest(sent);
    await nodeTransport(server.origin).request(sent);
    const [a, b] = server.requests;
    assert.equal(differenceOf(a.head, b.head, 0), 'length-framed');
    assert.deepEqual([a.framing, b.framing], ['chunked', 'length']);
  } finally {
    await server.close();
  }
});

test('both sockets share Node\'s default agent: one keep-alive connection for a run that sends through both', async () => {
  const server = await rawServer();
  try {
    const adapter = nodeTransport(server.origin);
    const get = { url: `${server.origin}/a`, method: 'GET', headers: {} };
    await makeRequest(get);
    await makeRequest(get);
    await adapter.request(get);
    await adapter.request(get);
    await nodeTransport(server.origin).request(get);
    await makeRequest(get);
    assert.equal(server.requests.length, 6);
    assert.equal(server.connections(), 1);
    assert.ok(server.requests.every((r) => /\r\nConnection: keep-alive(\r\n|$)/.test(r.head)));
  } finally {
    await server.close();
  }
});

// Repeated singleton headers with values that differ (two Content-Types, two ETags, two OData-EntityIds, two Retry-Afters) are an
// answer the port contract calls unreadable; the command line reads them as Node merged them (the first, or OData-EntityIds
// joined), as it always has, so the composition asks for that reading (engine/transport/legacy-request.js `singletons`).
test('an answer reads the same: status, text, bytes and Node\'s merged headers, repeated ones included', async () => {
  const text = Buffer.from('{"name":"é€😀"}', 'utf8');
  const answers = {
    '/headers': Buffer.concat([Buffer.from([
      'HTTP/1.1 200 OK', 'Content-Type: application/json', 'Content-Type: text/plain', 'Set-Cookie: a=1', 'Set-Cookie: b=2',
      'X-Many: 1', 'x-many: 2', 'ETag: W/"1"', 'ETag: W/"2"', 'OData-EntityId: a(1)', 'OData-EntityId: a(2)', 'Retry-After: 1',
      'Retry-After: 2', 'Cookie: c=1', 'Cookie: d=2', 'OData-Version: 4.0', 'Transfer-Encoding: chunked', '', '',
    ].join('\r\n'), 'latin1'), Buffer.from(`${(5).toString(16)}\r\n`), text.subarray(0, 5), Buffer.from(`\r\n${(text.length - 5).toString(16)}\r\n`),
    text.subarray(5), Buffer.from('\r\n0\r\n\r\n')]),
    '/bad-utf8': Buffer.from('HTTP/1.1 400 Bad Request\r\nContent-Length: 3\r\n\r\n\xff\xfe!', 'latin1'),
    '/none': Buffer.from('HTTP/1.1 204 No Content\r\n\r\n', 'latin1'),
    '/bytes': Buffer.concat([Buffer.from('HTTP/1.1 200 OK\r\nContent-Length: 256\r\n\r\n', 'latin1'), Buffer.from(Array.from({ length: 256 }, (_, i) => i))]),
  };
  const server = await rawServer((r) => answers[/^\w+ (\S+)/.exec(r.head)[1]]);
  try {
    const adapter = nodeTransport(server.origin);
    for (const [route, binary] of [['/headers', false], ['/bad-utf8', false], ['/none', false], ['/bytes', true], ['/headers', true]]) {
      for (const includeHeaders of [false, true]) {
        const sent = { url: `${server.origin}${route}`, method: 'GET', headers: {}, includeHeaders, ...(binary ? { binary } : {}) };
        const old = await makeRequest(sent);
        const now = await adapter.request(sent);
        assert.deepEqual(now, old, `${route} binary=${binary} includeHeaders=${includeHeaders}`);
        if (binary) assert.ok(Buffer.isBuffer(now.body));
      }
    }
  } finally {
    await server.close();
  }
});

// A failure's answer, with the server's port taken out (it is in Node's words for a refused connection).
const portless = (answer, port) => JSON.parse(JSON.stringify(answer).split(String(port)).join('<port>'));

test('a failure is worded as makeRequest worded it, so the policy reads it and the command line prints it the same', async () => {
  const cases = [
    ['hang-up before the status', () => 'destroy', {}],
    ['torn after the status', () => ({ bytes: 'HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nabc', thenDestroyMs: 30 }), {}],
    ['silent past the idle limit', () => null, { timeout: 150 }],
    ['stalled in the body past the idle limit', () => 'HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\nabc', { timeout: 150 }],
  ];
  for (const [name, reply, extra] of cases) {
    const server = await rawServer(reply);
    try {
      const sent = { url: `${server.origin}/f`, method: 'GET', headers: {}, ...extra };
      const old = await makeRequest(sent);
      const now = await nodeTransport(server.origin).request(sent);
      assert.deepEqual(now, old, name);
      assert.ok(old.error, name);
    } finally {
      await server.close();
    }
  }
  // A refused connection: Node's words carry the address and port.
  const closed = await rawServer();
  await closed.close();
  const port = new URL(closed.origin).port;
  const sent = { url: `${closed.origin}/f`, method: 'GET', headers: {} };
  const old = await makeRequest(sent);
  assert.equal(old.code, 'ECONNREFUSED');
  assert.deepEqual(portless(await nodeTransport(closed.origin).request(sent), port), portless(old, port));
});

test('without describeFailure (as a hosting host gives none) nothing the socket said reaches the answer', async () => {
  const closed = await rawServer();
  await closed.close();
  const clock = createNodeClock();
  const port = createNodeHttp({ credentials: 'engine', tokens: { identity: () => null, read: () => ({ token: null }) }, allow: { dataverse: [closed.origin] }, maxInFlightBytes: 1_000_000, clock });
  const request = createLegacyRequest({ http: port, deadlineMs: clock.now() + MAX_TIMER_MS, maxResponseBytes: 1_000_000 });
  const answer = await request({ url: `${closed.origin}/f`, method: 'GET', headers: {} });
  assert.ok(Object.values(GENERIC_WORDS).some((w) => w.error === answer.error), JSON.stringify(answer));
  assert.doesNotMatch(JSON.stringify(answer), /127\.0\.0\.1|ECONNREFUSED|connect /);
});

test('what Node refuses before sending, the adapter\'s socket refuses with the same error', async () => {
  const origin = 'http://127.0.0.1:9';
  const adapter = nodeTransport(origin);
  for (const sent of [
    { url: 'not a url', method: 'GET', headers: {} },
    { url: `${origin}/x`, method: 'GET', headers: { 'Bad Name': '1' } },
    { url: `${origin}/x`, method: 'GET', headers: { 'X-A': 'one\r\ntwo' } },
    { url: `${origin}/x`, method: 'GET', headers: { 'X-A': undefined } },
  ]) {
    const old = await makeRequest(sent).then(() => null, (e) => e);
    const now = await adapter.request(sent).then(() => null, (e) => e);
    assert.ok(old, JSON.stringify(sent));
    assert.deepEqual([now && now.name, now && now.code, now && now.message], [old.name, old.code, old.message], JSON.stringify(sent));
  }
});

// ---- What Node chooses by itself, read at start-up: compared in child processes -------------------------------------------------

const CHILD = `
const [modules, label, cfgText] = process.argv.slice(1);
const { makeRequest } = require(modules + '/host/dataverse-auth.js');
const { nodeTransport } = require(modules + '/host/node-transport.js');
const cfg = JSON.parse(cfgText);
const send = (url, o = {}) => (label === 'makeRequest' ? makeRequest : nodeTransport(new URL(url).origin).request)({ url, method: 'GET', headers: { 'X-Who': label }, includeHeaders: true, ...o });
(async () => {
  const out = {};
  for (const [name, url, o] of cfg.requests) {
    try {
      const answer = await send(url, o);
      if (answer.headers) delete answer.headers.date;
      if (Buffer.isBuffer(answer.body)) answer.body = answer.body.toString('hex');
      out[name] = answer;
    } catch (e) { out[name] = { threw: e.message, code: e.code }; }
  }
  process.stdout.write(JSON.stringify(out));
})();
`;

function runChild(label, requests, env, nodeArgs = []) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [...nodeArgs, '-e', CHILD, path.resolve(PLUGIN_ROOT, 'scripts'), label, JSON.stringify({ requests })], { env, timeout: 30000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(new Error(`${label}: ${error.message}\n${stderr}`));
      else resolve(JSON.parse(stdout));
    });
  });
}

const listenOn = (server, host = '127.0.0.1') => new Promise((resolve) => {
  server.on('connection', (s) => s.on('error', () => {}));
  server.on('clientError', () => {});
  server.listen(0, host, () => resolve(server.address().port));
});

test('Node\'s own choices are the same for both: CA store, SNI, family, keep-alive, encoding, no retry on a reset reuse, proxy', async () => {
  const seen = [];
  const cert = makeTestCertificate();
  const caFile = path.join(makeTempDir('wire-parity-'), 'ca.pem');
  fs.writeFileSync(caFile, cert.cert);
  const servers = [];
  const serve = (server, host) => { servers.push(server); return listenOn(server, host); };
  let connection = 0;
  const gz = zlib.gzipSync('hello');
  const tlsPort = await serve(https.createServer({ key: cert.key, cert: cert.cert }, (req, res) => {
    seen.push(`tls ${req.headers['x-who']} ${req.url} sni=${req.socket.servername} host=${req.headers.host}`);
    res.end('ok');
  }));
  const dualPort = await serve(http.createServer((req, res) => {
    seen.push(`family ${req.headers['x-who']} ${req.socket.remoteFamily} ${req.socket.remoteAddress}`);
    res.end('ok');
  }), '::').catch(() => null);
  const port = await serve(http.createServer((req, res) => {
    if (!req.socket.connection) { connection += 1; req.socket.connection = connection; }
    seen.push(`${req.headers['x-who']} ${req.url} connection=${req.socket.connection} accept-encoding=${req.headers['accept-encoding']} user-agent=${req.headers['user-agent']}`);
    if (req.url === '/reset') { req.socket.destroy(); return; }
    if (req.url === '/gzip') { res.writeHead(200, { 'content-encoding': 'gzip', 'content-length': gz.length }); res.end(gz); return; }
    res.end('ok');
  }));
  const proxyLines = [];
  const proxyPort = await serve(net.createServer((s) => {
    s.on('error', () => {});
    s.once('data', (d) => {
      proxyLines.push(d.toString('latin1'));
      s.end('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
    });
  }));
  const direct = [
    ['tls by name', `https://localhost:${tlsPort}/sni`],
    ['tls by address', `https://127.0.0.1:${tlsPort}/no-sni`],
    ...(dualPort ? [['family', `http://localhost:${dualPort}/family`]] : []),
    ['first', `http://127.0.0.1:${port}/first`],
    ['reused', `http://127.0.0.1:${port}/reused`],
    ['reset on reuse', `http://127.0.0.1:${port}/reset`],
    ['gzip', `http://127.0.0.1:${port}/gzip`, { binary: true }],
  ];
  const proxied = [
    ['http via proxy', `http://127.0.0.1:${port}/via-proxy`],
    ['https via proxy', `https://localhost:${tlsPort}/via-proxy`],
  ];
  const env = { ...process.env, NODE_EXTRA_CA_CERTS: caFile };
  const proxyEnv = { ...env, NODE_USE_ENV_PROXY: '1', HTTP_PROXY: `http://127.0.0.1:${proxyPort}`, HTTPS_PROXY: `http://127.0.0.1:${proxyPort}`, NO_PROXY: '' };
  delete proxyEnv.no_proxy;
  try {
    const results = {};
    for (const label of ['makeRequest', 'adapter']) {
      results[label] = await runChild(label, direct, env);
      results[`${label} proxied`] = await runChild(label, proxied, proxyEnv);
    }
    assert.deepEqual(results.adapter, results.makeRequest);
    assert.deepEqual(results['adapter proxied'], results['makeRequest proxied']);
    // What each server saw from one process, its name taken out; connection numbers differ between the two processes.
    const by = (label) => seen.filter((line) => line.includes(` ${label} `) || line.startsWith(`${label} `)).map((line) => line.replace(label, '<who>'));
    assert.deepEqual(by('adapter').map((l) => l.replace(/connection=\d+/, 'connection')), by('makeRequest').map((l) => l.replace(/connection=\d+/, 'connection')));
    for (const label of ['makeRequest', 'adapter']) {
      // The reset closed that connection, so the next request (gzip) opens a new one, for both.
      const numbers = by(label).filter((line) => /\/(first|reused|reset) /.test(line)).map((line) => /connection=(\d+)/.exec(line)[1]);
      assert.equal(numbers.length, 3, label);
      assert.equal(new Set(numbers).size, 1, `${label}: one keep-alive connection for first, reused and reset (${numbers})`);
      assert.equal(by(label).filter((line) => line.includes('/reset')).length, 1, `${label}: no retry after the reset`);
    }
    assert.ok(by('adapter').includes(`tls <who> /sni sni=localhost host=localhost:${tlsPort}`), 'SNI by name');
    assert.ok(by('adapter').includes(`tls <who> /no-sni sni=false host=127.0.0.1:${tlsPort}`), 'no SNI for an address');
    assert.equal(results.makeRequest['tls by name'].statusCode, 200, 'the test CA is trusted through NODE_EXTRA_CA_CERTS');
    assert.equal(results.makeRequest['reset on reuse'].code, 'ECONNRESET');
    assert.equal(results.makeRequest.gzip.body, gz.toString('hex'), 'no decompression');
    assert.ok(seen.filter((line) => line.includes('accept-encoding=')).every((line) => line.endsWith('accept-encoding=undefined user-agent=undefined')));
    // The proxy saw the same lines from both, in the same order (when this Node routes through it: NODE_USE_ENV_PROXY is read by
    // Node 24 and later; an older one sends both directly, and the answers above are then equal for that reason).
    const half = proxyLines.length / 2;
    assert.ok(Number.isInteger(half), proxyLines.join('\n'));
    assert.deepEqual(proxyLines.slice(half).map((l) => l.replace('X-Who: adapter', 'X-Who: <who>')), proxyLines.slice(0, half).map((l) => l.replace('X-Who: makeRequest', 'X-Who: <who>')));
  } finally {
    for (const server of servers) server.close();
  }
});

// ---- What the command line accepted before, it still accepts and sends the same ---------------------------------------------------

test('a URL with a #fragment is sent as makeRequest sent it: the path and query, never the fragment', async () => {
  const server = await rawServer();
  try {
    const adapter = nodeTransport(server.origin);
    for (const url of [`${server.origin}/api/data/v9.2/accounts?$top=1#part`, `${server.origin}/api/data/v9.2/WhoAmI#`, `${server.origin}/a#b#c?d`]) {
      const sent = { url, method: 'GET', headers: { 'X-A': '1' } };
      const first = server.requests.length;
      const old = await makeRequest(sent);
      const now = await adapter.request(sent);
      assert.deepEqual(now, old, url);
      const [a, b] = server.requests.slice(first);
      assert.ok(b, `${url}: the adapter sent nothing`);
      assert.equal(b.head, a.head, url);
    }
  } finally {
    await server.close();
  }
});

// host/dataverse-origin.js trims Unicode white space (String.prototype.trim: NBSP, U+FEFF and the rest) from an environment URL
// before it checks it, and every request URL is built on that canonical origin — so the socket allow-lists that origin too.
test('an environment URL the command line accepts with white space around it is the origin the socket sends to', async () => {
  const lookups = [];
  const lookup = (host, options, callback) => {
    lookups.push(host);
    const error = Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND', errno: -3008, syscall: 'getaddrinfo', hostname: host });
    process.nextTick(() => callback(error));
  };
  for (const env of [`\u00a0${ORG}\u00a0`, `\ufeff${ORG}/`, ` ${ORG}\n`, ORG.toUpperCase().replace('HTTPS', 'https')]) {
    const answer = await nodeTransport(env, { lookup }).request({ url: `${ORG}/api/data/v9.2/WhoAmI`, method: 'GET', headers: {} });
    assert.equal(answer.code, 'ENOTFOUND', `${JSON.stringify(env)}: ${JSON.stringify(answer)}`);
  }
  assert.equal(lookups.length, 4);
});
// What Node's parser accepts the command line read before as an answer, and still does: any three-digit status (Node reads
// 000–999), and a header block as large as Node's default limit lets through — more names and more values of one name than a
// hosting host takes (engine/ports/http.js HOSTED_ANSWER_LIMITS). The local limits (host/node-transport.js) are Node's own.
test('an answer the old socket read is read the same: any status Node parses, and every header line up to Node\'s limit', async () => {
  const lines = (n, line) => Array.from({ length: n }, (_, i) => line(i)).join('\r\n');
  const answers = {
    '/s000': 'HTTP/1.1 000 X\r\nContent-Length: 2\r\n\r\nok',
    '/s099': 'HTTP/1.1 099 X\r\nContent-Length: 2\r\n\r\nok',
    '/s600': 'HTTP/1.1 600 X\r\nContent-Length: 2\r\n\r\nok',
    '/s999': 'HTTP/1.1 999 X\r\nContent-Length: 2\r\n\r\nok',
    '/names': `HTTP/1.1 200 OK\r\n${lines(300, (i) => `X-N${i}: ${i}`)}\r\nContent-Length: 2\r\n\r\nok`,
    '/values': `HTTP/1.1 200 OK\r\n${lines(990, (i) => `X-V: ${i % 10}`)}\r\nContent-Length: 2\r\n\r\nok`,
    '/during': { bytes: 'HTTP/1.1 600 X\r\nContent-Length: 10\r\n\r\nabc', thenDestroyMs: 30 },
  };
  const server = await rawServer((r) => answers[/^\w+ (\S+)/.exec(r.head)[1]]);
  try {
    const adapter = nodeTransport(server.origin);
    for (const route of Object.keys(answers)) {
      for (const includeHeaders of [false, true]) {
        const sent = { url: `${server.origin}${route}`, method: 'GET', headers: {}, includeHeaders };
        const old = await makeRequest(sent);
        const now = await adapter.request(sent);
        if (old.headers) { delete old.headers.date; delete now.headers.date; }
        assert.deepEqual(now, old, `${route} includeHeaders=${includeHeaders}`);
      }
    }
  } finally {
    await server.close();
  }
});

// A reply's headers as a script sees them (--include-headers, `includeHeaders`) are the object Node's request client made of the
// lines (IncomingMessage `headers`), names Node handles its own way included: a `__proto__` line is assigned to a plain object,
// so it is dropped; names like Object.prototype members are headers; set-cookie stays a list, cookie joins with '; ', a known
// single-valued name keeps its first value, anything else joins with ', '. Held against a real response of Node's own on loopback.
test('a reply\'s headers are the object Node itself makes of them: a __proto__ line dropped, the special names merged as Node merges them', async () => {
  const lines = [
    '__proto__: {"polluted":1}', 'Constructor: c', 'toString: t', 'hasOwnProperty: h', '__defineGetter__: g', 'valueOf: v',
    'Set-Cookie: a=1', 'set-cookie: b=2', 'Cookie: x=1', 'cookie: y=2', 'ETag: W/"1"', 'etag: W/"2"', 'Retry-After: 5',
    'retry-after: 6', 'Content-Type: application/json', 'Content-Type: text/plain', 'OData-EntityId: e1', 'OData-EntityId: e2',
    'X-Many: 1', 'x-many: 2', '__PROTO__: upper', 'Authorization: a', 'authorization: b', 'Proxy-Authenticate: p1',
    'Proxy-Authenticate: p2', 'WWW-Authenticate: w1', 'www-authenticate: w2', 'Date: d1', 'date: d2',
  ];
  const server = await rawServer(() => `HTTP/1.1 200 OK\r\n${lines.join('\r\n')}\r\nContent-Length: 2\r\n\r\n{}`);
  try {
    const url = `${server.origin}/api/data/v9.2/WhoAmI`;
    const native = await new Promise((resolve, reject) => {
      http.get(url, { agent: false }, (res) => { res.resume(); res.on('end', () => resolve(res.headers)); }).on('error', reject);
    });
    const sent = { url, method: 'GET', headers: {}, includeHeaders: true };
    const old = await makeRequest(sent);
    const now = await nodeTransport(server.origin).request(sent);
    assert.equal(Object.hasOwn(native, '__proto__'), false);
    assert.deepEqual(Object.keys(old.headers), Object.keys(native));
    assert.deepEqual(old.headers, native);
    assert.deepEqual(Object.keys(now.headers), Object.keys(native));
    assert.deepEqual(now.headers, native);
    assert.equal(Object.getPrototypeOf(now.headers), Object.prototype);
  } finally {
    await server.close();
  }
});

// An answer of more than 1000 header lines reads as makeRequest read it. Node's request client keeps the first 1000 header lines
// of an answer and drops the rest without a word (its default maxHeadersCount, https://nodejs.org/api/http.html#requestmaxheaderscount),
// and the command line has always read that view: a late ETag or Retry-After was not there, and the retry decisions that read
// them were made without it. The adapter's outcome holds every line; the command line's composition reads the first 1000 of them,
// in the order they arrived (host/node-transport.js).
test('an answer of more than 1000 header lines reads as makeRequest read it: the first 1000 lines, a late ETag or Retry-After unseen', async () => {
  const lines = (n, line) => Array.from({ length: n }, (_, i) => line(i)).join('\r\n');
  const answers = {
    '/late': `HTTP/1.1 200 OK\r\n${lines(1100, (i) => `X-V: ${i}`)}\r\nETag: W/"7"\r\nRetry-After: 42\r\nContent-Length: 2\r\n\r\nok`,
    '/at-the-limit': `HTTP/1.1 429 Too Many Requests\r\n${lines(999, () => 'X: a')}\r\nRetry-After: 1\r\nRetry-After: 42\r\nETag: W/"1"\r\nContent-Length: 2\r\n\r\nno`,
    '/split': `HTTP/1.1 200 OK\r\nETag: W/"1"\r\nX-S: 1\r\n${lines(997, () => 'Y: b')}\r\nX-S: 2\r\nX-S: 3\r\nETag: W/"2"\r\nContent-Length: 2\r\n\r\nok`,
  };
  const server = await rawServer((r) => answers[/^\w+ (\S+)/.exec(r.head)[1]]);
  try {
    for (const route of Object.keys(answers)) {
      for (const includeHeaders of [true, false]) {
        const sent = { url: `${server.origin}${route}`, method: 'GET', headers: {}, includeHeaders };
        const old = await makeRequest(sent);
        const now = await nodeTransport(server.origin).request(sent);
        assert.deepEqual(now, old, `${route} includeHeaders=${includeHeaders}`);
      }
    }
    const late = await makeRequest({ url: `${server.origin}/late`, method: 'GET', headers: {}, includeHeaders: true });
    assert.deepEqual([late.headers.etag, late.headers['retry-after'], late.headers['x-v'].split(', ').length], [undefined, undefined, 1000]);
  } finally {
    await server.close();
  }
  // More lines than the adapter's parser bound for a hosting host, under a header block size that lets them through: the command
  // line read such an answer, and still does, the same. Run in child processes, where the flag is read at start-up.
  const many = await rawServer(() => `HTTP/1.1 200 OK\r\n${lines(9000, () => 'X: a')}\r\nETag: W/"9"\r\nContent-Length: 2\r\n\r\nok`);
  try {
    const requests = [['9000 lines', `${many.origin}/many`]];
    const flags = ['--max-http-header-size=200000'];
    const old = await runChild('makeRequest', requests, process.env, flags);
    assert.equal(old['9000 lines'].statusCode, 200, JSON.stringify(old).slice(0, 300));
    assert.deepEqual(await runChild('adapter', requests, process.env, flags), old);
  } finally {
    await many.close();
  }
});

// A protocol switch — a 101 with Upgrade, or the answer to a CONNECT — reads as makeRequest read it: never. With no 'upgrade' or
// 'connect' listener Node destroys the connection and the request emits nothing more, so the call never settled and a script went
// on until its process ran out of work, then exited (https://nodejs.org/api/http.html#event-upgrade). The command line's
// composition keeps that, outside the port, once the port has settled the attempt and given back what it held
// (host/node-transport.js); a hosting host is handed the settled answer at once (node/http.js). A 101 with no Upgrade is an
// answer to both.
test('a protocol switch is never settled, as makeRequest never settled it; a 101 without Upgrade is an answer to both', async () => {
  const server = await rawServer((request) => (request.head.startsWith('CONNECT ') ? 'HTTP/1.1 200 Connection Established\r\n\r\n'
    : request.head.startsWith('POST /plain ') ? 'HTTP/1.1 101 Switching Protocols\r\n\r\n'
      : 'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'));
  const pending = (promise) => Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve('pending'), 500))]);
  try {
    for (const sent of [
      { url: `${server.origin}/switch`, method: 'POST', headers: {}, body: '{}' },
      { url: `${server.origin}/switch`, method: 'GET', headers: {}, includeHeaders: true },
      { url: `${server.origin}/tunnel`, method: 'CONNECT', headers: {} },
    ]) {
      assert.equal(await pending(makeRequest(sent)), 'pending', `makeRequest ${sent.method}`);
      assert.equal(await pending(nodeTransport(server.origin).request(sent)), 'pending', `adapter ${sent.method}`);
    }
    const plain = { url: `${server.origin}/plain`, method: 'POST', headers: {}, body: '{}' };
    assert.deepEqual(await nodeTransport(server.origin).request(plain), await makeRequest(plain));
  } finally {
    await server.close();
  }
});

// What a process that sends through each socket prints and how it ends, for what Node itself reports: a switch nobody listens for
// (the call never settles and the process exits when it runs out of work) and an idle limit longer than a Node timer reaches
// (Node shortens it to the longest one, with a TimeoutOverflowWarning on stderr).
const PROCESS_CHILD = `
const [modules, label, url, optionsText] = process.argv.slice(1);
const { makeRequest } = require(modules + '/host/dataverse-auth.js');
const { nodeTransport } = require(modules + '/host/node-transport.js');
const send = label === 'makeRequest' ? makeRequest : nodeTransport(new URL(url).origin).request;
process.on('exit', (code) => process.stdout.write('exit ' + code + '\\n'));
send({ url, method: 'POST', headers: {}, body: '{}', ...JSON.parse(optionsText) }).then((a) => process.stdout.write(JSON.stringify(a) + '\\n'), (e) => process.stdout.write('threw ' + e.message + '\\n'));
`;
test('a process ends as it did with makeRequest: a switch never settles and the process exits, an idle limit past a Node timer is shortened with Node\'s warning', async () => {
  const server = await rawServer((request) => (request.head.includes(' /switch ')
    ? 'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'
    : 'HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}'));
  const run = (label, route, options) => new Promise((resolve) => {
    execFile(process.execPath, ['-e', PROCESS_CHILD, path.resolve(PLUGIN_ROOT, 'scripts'), label, `${server.origin}${route}`, JSON.stringify(options)], { timeout: 30000 }, (error, stdout, stderr) => {
      resolve({ code: error ? error.code : 0, stdout, stderr: stderr.replace(/\(node:\d+\)/g, '(node:<pid>)') });
    });
  });
  try {
    for (const [route, options] of [['/switch', {}], ['/ok', { timeout: 2 ** 31 }], ['/ok', { timeout: 1e12 }]]) {
      const old = await run('makeRequest', route, options);
      assert.deepEqual(await run('adapter', route, options), old, `${route} ${JSON.stringify(options)}`);
      if (route === '/switch') assert.equal(old.stdout, 'exit 0\n');
      else assert.match(old.stderr, /TimeoutOverflowWarning/);
    }
  } finally {
    await server.close();
  }
});

// An idle limit means for an upload what it meant to makeRequest: the body is handed to Node in one write, which is one moment of
// progress for the socket's inactivity timer, so an upload the server reads steadily for longer than the limit fails as a timeout
// (https://nodejs.org/api/net.html#socketsettimeouttimeout-callback). A hosting host hands a large body over in pieces, each one
// progress (node/http.js UPLOAD_PIECE_BYTES); the command line's composition keeps the one write.
test('a large upload the server keeps reading past the idle limit times out on both, as it did with makeRequest', async () => {
  const server = http.createServer((req, res) => {
    let bursts = 0;
    req.on('data', () => {
      bursts += 1;
      if (bursts <= 20) { req.pause(); setTimeout(() => req.resume(), 100); }
    });
    req.on('end', () => { res.end('{}'); });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    // Far larger than what the operating system buffers, so the server's 2 s of pauses fall while the body is still going out.
    const body = 'x'.repeat(32 * 1024 * 1024);
    const sent = { url: `${origin}/upload`, method: 'POST', headers: { 'Content-Type': 'application/json' }, body, timeout: 250 };
    assert.deepEqual(await makeRequest(sent), { error: 'Request timed out' });
    assert.deepEqual(await nodeTransport(origin).request(sent), { error: 'Request timed out' });
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => { server.close(resolve); });
  }
});

// A final answer before the body was all read (a 413 to an upload): Node finishes writing the body it was handed in its one write,
// the answer is the reply, and the connection goes back to the pool once the body is out, so the next request reuses it. The same
// on the adapter's socket: the server reads the whole body and the next request on the one connection.
test('an answer that arrives before an upload is all read: the same reply, the whole body sent, the next request on the same connection', async () => {
  const SIZE = 16 * 1024 * 1024;
  const results = {};
  const early = (head) => (head.startsWith('POST ') ? 'HTTP/1.1 413 Payload Too Large\r\nContent-Length: 0\r\n\r\n' : null);
  for (const label of ['makeRequest', 'adapter']) {
    const server = await rawServer(undefined, { early });
    const send = label === 'makeRequest' ? makeRequest : nodeTransport(server.origin).request;
    const wait = (ms) => new Promise((resolve) => { setTimeout(() => resolve('pending'), ms); });
    try {
      // With its own Content-Length, so both frame the body by length and the server can read it as it comes.
      const upload = await Promise.race([send({ url: `${server.origin}/upload`, method: 'POST', headers: { 'Content-Length': String(SIZE) }, body: 'x'.repeat(SIZE) }), wait(5000)]);
      // The answer can settle the upload while the body is still going out. On Windows the loopback socket takes the whole body at
      // once, so it is out by then; on Linux and macOS it is not, and a request sent now finds the connection still busy and opens a
      // second one (as the agent should). So the next request is sent once the server has read the whole body, and the client a
      // moment later has seen its write end, which is when the connection goes back to the pool.
      for (let i = 0; i < 100 && !server.requests.some((r) => r.head.startsWith('POST ')); i += 1) await new Promise((resolve) => { setTimeout(resolve, 50); });
      await new Promise((resolve) => { setTimeout(resolve, 50); });
      const next = await Promise.race([send({ url: `${server.origin}/next`, method: 'GET', headers: {} }), wait(2000)]);
      results[label] = { upload, next, connections: server.connections(), requests: server.requests.map((r) => `${r.connection} ${r.head.split('\r\n')[0]} ${r.body.length}`) };
    } finally {
      await server.close();
    }
  }
  assert.deepEqual(results.makeRequest.upload, { statusCode: 413, body: '' });
  assert.deepEqual(results.makeRequest.next, { statusCode: 200, body: '{}' });
  assert.deepEqual(results.makeRequest.requests, [`1 POST /upload HTTP/1.1 ${SIZE}`, '1 GET /next HTTP/1.1 0']);
  assert.deepEqual(results.adapter, results.makeRequest);
});

// A wall clock that jumps forward does not end a request the command line sends: makeRequest had no deadline, and the adapter's
// composition sets the one deadline it must give as one no clock reaches (host/node-transport.js).
test('a wall clock that jumps forward by more than a Node timer reaches does not end a request', async () => {
  const shift = { ms: 0 };
  const clock = { now: () => Date.now() + shift.ms };
  const server = http.createServer((req, res) => { shift.ms = 2 ** 31 + 60_000; setTimeout(() => res.end('{}'), 1500); });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.deepEqual(await nodeTransport(origin, { clock }).request({ url: `${origin}/x`, method: 'GET', headers: {} }), { statusCode: 200, body: '{}' });
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => { server.close(resolve); });
  }
});

// What the old socket sent and the port's own request limits refuse — more header names or values of one name than a hosting host
// takes, a URL longer than it takes (a query built from many names: genpage-sdk.js, persona-restore.js; an apiPath given to
// dataverse-request.js) — the command line's adapter sends the same, under Node's limits (host/node-transport.js).
test('a request past the hosted request limits, which makeRequest sent, the adapter sends the same', async () => {
  const server = await rawServer();
  try {
    const adapter = nodeTransport(server.origin);
    for (const [name, sent] of [
      ['65 header names', { url: `${server.origin}/x`, method: 'GET', headers: Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`X-H${i}`, String(i)])) }],
      ['65 values of one name', { url: `${server.origin}/x`, method: 'GET', headers: { 'X-Many': Array.from({ length: 65 }, (_, i) => String(i)) } }],
      ['a 40,000-character URL', { url: `${server.origin}/api/data/v9.2/accounts?$filter=${"name eq 'a' or ".repeat(2600)}name eq 'b'`, method: 'GET', headers: {} }],
    ]) {
      const first = server.requests.length;
      const old = await makeRequest(sent);
      const now = await adapter.request(sent);
      assert.deepEqual(now, old, name);
      const [a, b] = server.requests.slice(first);
      assert.ok(b, `${name}: the adapter sent nothing (${JSON.stringify(now)})`);
      assert.equal(b.head, a.head, name);
    }
  } finally {
    await server.close();
  }
});
