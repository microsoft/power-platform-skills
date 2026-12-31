'use strict'; // @test area=hosts layer=root kind=behaviour
// The Node adapter's evidence of each physical attempt (host/node-transport.js `evidencedEngineHttp`, host/node/http.js
// `evidence`), as a write root (engine/gates/write-root.js) is composed over it: `accepted` once the port's send returned without
// throwing, and `delivery` as far as the adapter knows it — 'flushed' once Node handed the request's last byte to the OS,
// 'unsent' only when the attempt settled not-sent before anything was handed to Node, 'unknown' otherwise — each recorded per
// attempt with the request Node was handed, apart from the gate's books and from the status the service answered. The plain command-line ports carry none of it, and a write root refuses them.

const test = require('node:test');
const assert = require('node:assert/strict');
const nodeHttp = require('node:http');
const net = require('node:net');
const { nodeTransport, nodeEngineHttp, evidencedEngineHttp } = require('../../../../../../plugins/model-apps/scripts/host/node-transport.js');
const { createNodeHttp } = require('../../../../../../plugins/model-apps/scripts/host/node/http.js');
const { createNodeUrl } = require('../../../../../../plugins/model-apps/scripts/host/node/url.js');
const { createCancelController } = require('../../../../../../plugins/model-apps/engine/ports/cancel.js');
const { createWriteRoot, WRITE_ROOT_CODES: C } = require('../../../../../../plugins/model-apps/engine/gates/write-root.js');
const { NAMES: SEND_NAMES } = require('../helpers/inherited-send-names-preload.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const D = require('../helpers/gate-pairs-dispatch.js');

const TOKEN = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.write-root-evidence-sentinel';
const NOW = Date.UTC(2031, 4, 6, 8, 0, 0);
const ROW = '/api/data/v9.2/accounts(11111111-1111-4111-8111-111111111111)';
// The one row a command-state client writes: an app action, conditionally on its version.
const ACTION = '/api/data/v9.2/appactions(33333333-3333-4333-8333-333333333333)';
const UNSIGNED = Object.freeze({ identity: () => null, read: () => ({ token: null }) });
const NO_EFFECTS_YET = Object.freeze({ snapshot: () => ({ envelope: { workflowEffects: [], attempts: [] } }) });

// A loopback server answering each request with the next status of `statuses`, and keeping each request's method and body.
async function serve(statuses) {
  const seen = [];
  const server = nodeHttp.createServer((req, res) => {
    const parts = [];
    req.on('data', (b) => parts.push(b));
    req.on('end', () => {
      seen.push({ method: req.method, body: Buffer.concat(parts).toString('utf8') });
      res.writeHead(statuses[Math.min(seen.length - 1, statuses.length - 1)], { 'Content-Length': '0' });
      res.end();
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return { origin: `http://127.0.0.1:${server.address().port}`, seen, close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }) };
}

function rootOver(origin, http, evidence, { getToken = () => TOKEN, transportOver = {}, ...extra } = {}) {
  return createWriteRoot({
    transport: {
      http, clock: { now: () => NOW, sleep: async () => {} }, entropy: { bytes: (n) => new Uint8Array(n) }, url: createNodeUrl(),
      cancel: createCancelController().signal, dataverseOrigin: (t) => (String(t).replace(/\/+$/, '') === origin ? origin : null),
      target: origin, makeError: (code, message) => Object.assign(new Error(message), { code }), deadlineMs: NOW + 600_000, maxResponseBytes: 1_000_000,
      ...transportOver,
    },
    evidence, effects: NO_EFFECTS_YET, sources: { dataverse: { audience: 'dataverse', getToken } }, ...extra,
  });
}

test('a write through the root over the evidenced Node port: one attempt, accepted and flushed — and a 503 is still flushed, not inferred from the status', async () => {
  const server = await serve([204, 503]);
  try {
    const { port, evidence } = evidencedEngineHttp(server.origin, UNSIGNED);
    const root = rootOver(server.origin, port, evidence);
    root.connect('command-state');
    const v = root.views();
    assert.equal((await v['command-state'].patch(`${server.origin}${ACTION}`, { hidden: true }, { headers: { 'If-Match': 'W/"1"' } })).status, 204);
    const second = await v['command-state'].patch(`${server.origin}${ACTION}`, { hidden: false }, { headers: { 'If-Match': 'W/"1"' } }).then((r) => r.status, (e) => e.status || e.code);
    assert.equal(second, 503);
    assert.equal((await root.end()).status, 'ok');
    assert.deepEqual(server.seen.map((s) => [s.method, s.body]), [['PATCH', '{"hidden":true}'], ['PATCH', '{"hidden":false}']]);
    // Two calls, so two logical sends: each attempt names its own, never the other's — and never one made up for it.
    const [first, second503] = root.attempts().map((a) => a.offer);
    assert.ok(first !== null && second503 !== null && first !== second503);
    assert.deepEqual(root.attempts(), [{ attempt: 1, offer: first, request: `PATCH ${ACTION}`, accepted: true, delivery: 'flushed' }, { attempt: 2, offer: second503, request: `PATCH ${ACTION}`, accepted: true, delivery: 'flushed' }]);
  } finally {
    await server.close();
  }
});

// A valid call of the port (its headers an object, its cancellation a live signal), so each case reaches Node's request client.
const callOf = (origin, body, method = 'POST') => ({
  method, url: `${origin}/api/data/v9.2/x`, headers: { 'Content-Type': 'application/octet-stream' }, body, audience: 'dataverse',
  deadlineMs: Date.now() + 20_000, maxResponseBytes: 1000, cancel: createCancelController().signal,
});
const LARGE = 256 * 1024;

// A kept-alive pool whose sockets let only their first `limit` bytes out to the OS: a write that would pass it hands the OS the
// bytes up to the limit and is never finished (its callback is never called), so a request larger than that is part-way through
// its body when the peer resets — on any platform, whatever the loopback buffers take.
function trickling(limit = 32 * 1024) {
  const agent = new nodeHttp.Agent({ keepAlive: true });
  const create = agent.createConnection.bind(agent);
  agent.createConnection = (...args) => {
    const socket = create(...args);
    let out = 0;
    const write = socket._write.bind(socket);
    const pass = (bytes, done) => {
      const room = Math.max(0, limit - out);
      out += Math.min(room, bytes.length);
      if (bytes.length <= room) write(bytes, 'buffer', done);
      else if (room > 0) write(bytes.subarray(0, room), 'buffer', () => {});
    };
    socket._write = (chunk, encoding, done) => pass(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding), done);
    socket._writev = (chunks, done) => pass(Buffer.concat(chunks.map((c) => (Buffer.isBuffer(c.chunk) ? c.chunk : Buffer.from(c.chunk, c.encoding)))), done);
    return socket;
  };
  return agent;
}

// A loopback server: each request is answered 204 after its body, except those `resets` names (by arrival, from 1), whose
// connection is reset as soon as the first piece of the body arrives. It counts connections and the body bytes it received.
async function resetting(resets) {
  const got = [];
  let connections = 0;
  const server = nodeHttp.createServer((req, res) => {
    const n = got.push(0);
    req.on('data', (b) => {
      got[n - 1] += b.length;
      if (resets.includes(n)) req.socket.resetAndDestroy();
    });
    req.on('end', () => { res.writeHead(204, { 'Content-Length': '0' }); res.end(); });
  });
  server.on('connection', () => { connections += 1; });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return { origin: `http://127.0.0.1:${server.address().port}`, got, connections: () => connections, close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }) };
}

test('a connection refused before anything was handed to Node is the one proved unsent', async () => {
  const gone = await serve([204]);
  const origin = gone.origin;
  await gone.close();
  const { port, evidence } = evidencedEngineHttp(origin, UNSIGNED);
  const outcome = await port.send(callOf(origin, new Uint8Array([1])));
  assert.equal(outcome.kind, 'not-sent');
  // Sent straight to the port of unbound evidence (no reader registered): no logical send is named, and none is made up.
  assert.deepEqual(evidence.attempts(), [{ attempt: 1, offer: null, request: null, accepted: true, delivery: 'unsent' }]);
});

test('a socket destroyed before the first byte was written is unsent; a request whose connection was reset part-way through its body is unknown — never read as no bytes', async () => {
  const agent = new nodeHttp.Agent();
  const create = agent.createConnection.bind(agent);
  agent.createConnection = (...args) => { const socket = create(...args); socket.destroy(); return socket; };
  const early = await resetting([]);
  try {
    const { port, evidence } = evidencedEngineHttp(early.origin, UNSIGNED, { agents: { http: agent } });
    const outcome = await port.send(callOf(early.origin, new Uint8Array([1])));
    assert.equal(outcome.kind, 'not-sent');
    assert.deepEqual([evidence.attempts()[0].delivery, early.got.length], ['unsent', 0]);
  } finally {
    await early.close();
  }
  const partial = await resetting([1]);
  try {
    const { port, evidence } = evidencedEngineHttp(partial.origin, UNSIGNED, { agents: { http: trickling() } });
    const outcome = await port.send(callOf(partial.origin, new Uint8Array(LARGE)));
    assert.notEqual(outcome.kind, 'reply');
    assert.ok(partial.got[0] > 0, 'the peer received part of the body');
    assert.deepEqual(evidence.attempts(), [{ attempt: 1, offer: null, request: 'POST /api/data/v9.2/x', accepted: true, delivery: 'unknown' }]);
  } finally {
    await partial.close();
  }
});

test('a kept-alive socket\'s next request does not inherit the first one\'s evidence', async () => {
  const server = await resetting([2]);
  try {
    const { port, evidence } = evidencedEngineHttp(server.origin, UNSIGNED, { agents: { http: trickling() } });
    assert.equal((await port.send(callOf(server.origin, new Uint8Array([1])))).status, 204);
    assert.notEqual((await port.send(callOf(server.origin, new Uint8Array(LARGE)))).kind, 'reply');
    assert.equal(server.connections(), 1, 'the second request reused the first one\'s socket');
    assert.deepEqual(evidence.attempts().map((a) => a.delivery), ['flushed', 'unknown']);
  } finally {
    await server.close();
  }
});

test('a write root refuses the plain command-line port: it reports no attempt, so nothing is written through it', () => {
  const plain = nodeEngineHttp('http://127.0.0.1:9', UNSIGNED);
  assert.throws(() => rootOver('http://127.0.0.1:9', plain, undefined), { code: C.EVIDENCE_UNREPORTED });
  const other = evidencedEngineHttp('http://127.0.0.1:9', UNSIGNED);
  assert.throws(() => rootOver('http://127.0.0.1:9', plain, other.evidence), { code: C.EVIDENCE_UNREPORTED });
});

test('the evidenced port reads exactly what the plain port reads of a call, in the same order', async () => {
  const trace = async (port) => {
    const keys = [];
    const call = { method: 'GET', url: 'http://127.0.0.2:9/x', headers: [], audience: 'dataverse', deadlineMs: Date.now() + 5000, maxResponseBytes: 10 };
    const handler = {};
    for (const trap of ['get', 'getOwnPropertyDescriptor', 'ownKeys', 'has', 'getPrototypeOf']) {
      handler[trap] = (...args) => { keys.push(`${trap} ${args[1] === undefined ? '' : String(args[1])}`); return Reflect[trap](...args); };
    }
    await port.send(new Proxy(call, handler));
    return keys;
  };
  const plain = await trace(nodeEngineHttp('http://127.0.0.1:9', UNSIGNED));
  assert.ok(plain.length > 0);
  assert.deepEqual(await trace(evidencedEngineHttp('http://127.0.0.1:9', UNSIGNED).port), plain);
});

// The plain adapter is constructed as it always was: its own option keys, read in their order, and nothing a write root adds
// (the evidence hook travels on its own constructor, createEvidencedNodeHttp). A strict options object that answers only those
// keys still makes a port, and an inherited getter for any other name is never reached by the command line's own ports.
// Every name a write root's parts or its per-send identity travel under: none is ever looked up by the plain ports.
const CHANNELS = ['evidence', 'role', 'effects', 'sendOnce', ...SEND_NAMES];
const ADAPTER_OPTIONS = ['clock', 'allow', 'credentials', 'binding', 'sign', 'tokens', 'url', 'lookup', 'agents', 'maxInFlightBytes', 'answerLimits', 'requestLimits', 'asNodeRequestClient'];
test('the plain Node adapter reads exactly its own options, in order, and a planted inherited option is never read by the command line\'s ports', () => {
  const read = [];
  const options = { credentials: 'engine', tokens: UNSIGNED, allow: { dataverse: ['https://contoso.crm.dynamics.com'] }, maxInFlightBytes: 1000, asNodeRequestClient: true };
  const strict = new Proxy(options, {
    get(target, key) {
      read.push(key);
      if (!ADAPTER_OPTIONS.includes(key)) throw new Error(`undeclared options.${String(key)}`);
      return target[key];
    },
  });
  assert.equal(typeof createNodeHttp(strict).send, 'function');
  assert.deepEqual(read, ADAPTER_OPTIONS);
  for (const name of CHANNELS) {
    Object.defineProperty(Object.prototype, name, { configurable: true, get() { throw new Error(`an inherited ${name} was read`); } });
  }
  try {
    assert.equal(typeof nodeEngineHttp('https://contoso.crm.dynamics.com', UNSIGNED).send, 'function');
    assert.equal(typeof nodeTransport('https://contoso.crm.dynamics.com').request, 'function');
  } finally {
    for (const name of CHANNELS) delete Object.prototype[name];
  }
});

// An ordinary send of the command line's port is sent and answered as it always was: the evidence hook a write root's adapter is
// told at the hand-over is looked up only on that adapter, never on the plain port's per-send record, where an inherited getter
// that throws would turn a send into no send.
test('an ordinary send through the plain command-line port is sent and answered with an inherited evidence getter planted', async () => {
  const server = await serve([204]);
  for (const name of ['handedOver', ...CHANNELS]) Object.defineProperty(Object.prototype, name, { configurable: true, get() { throw new Error(`an inherited ${name} was read`); } });
  try {
    const plain = nodeEngineHttp(server.origin, UNSIGNED);
    const cancel = createCancelController();
    const outcome = await within(plain.send({ method: 'PATCH', url: `${server.origin}${ROW}`, headers: { 'Content-Type': 'application/json' }, body: new TextEncoder().encode('{"a":1}'), audience: 'dataverse', deadlineMs: Date.now() + 5000, maxResponseBytes: 1000, cancel: cancel.signal }));
    assert.equal(outcome.kind, 'reply');
    assert.equal(outcome.status, 204);
    assert.deepEqual(server.seen, [{ method: 'PATCH', body: '{"a":1}' }]);
  } finally {
    for (const name of ['handedOver', ...CHANNELS]) delete Object.prototype[name];
    await server.close();
  }
});

// A loopback server that answers every request's first bytes with `101 Switching Protocols`: Node's request client hands such a
// connection to an 'upgrade' listener and settles nothing, so the adapter destroys the socket and settles (http.js `switched`).
// `lines` keeps the request line of each connection's first bytes, e.g. 'PATCH /api/data/v9.2/appactions(...) HTTP/1.1'.
async function switching() {
  const sockets = new Set();
  const lines = [];
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.once('data', (b) => {
      lines.push(b.toString('latin1').split('\r\n')[0]);
      socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: probe\r\n\r\n');
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return { origin: `http://127.0.0.1:${server.address().port}`, lines, close: () => new Promise((resolve) => { sockets.forEach((x) => x.destroy()); server.close(resolve); }) };
}

// `p`'s value, or 'still pending' once `ms` passed: a send that never settles is a failed assertion, never a hung test.
function within(p, ms = 3000) {
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve('still pending'), ms); });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

test('a write answered 101 Switching Protocols through the evidenced port settles, and the end completes; the plain command-line port keeps its outcome that never settles', async () => {
  const server = await switching();
  try {
    const { port, evidence } = evidencedEngineHttp(server.origin, UNSIGNED);
    const root = rootOver(server.origin, port, evidence);
    root.connect('command-state');
    const out = await within(root.views()['command-state'].patch(`${server.origin}${ACTION}`, { hidden: true }, { headers: { 'If-Match': 'W/"1"' } }).then((r) => ({ status: r.status }), (e) => e));
    const ended = await within(root.end());
    assert.notEqual(out, 'still pending');
    // The upgrade request reached the wire, once: the switch answered it, so it may have been applied.
    assert.deepEqual(server.lines, [`PATCH ${ACTION} HTTP/1.1`]);
    // Refused as a conditional write that may still commit and was not re-sent — no status read as an answer, and no code,
    // since the adapter settled it as no answer for a cause it does not name.
    assert.ok(out instanceof Error, 'the write is refused');
    assert.equal(out.code, undefined);
    assert.equal(out.status, undefined);
    assert.match(out.message, /^Request failed: .* — this conditional PATCH was not re-sent, because it may still commit and a re-send could only be refused as a false version conflict$/);
    assert.equal(ended.status, 'ok');
    // Handed to Node and flushed before the switch was read: one attempt, the delivery said as far as the adapter knows it.
    const [only] = root.attempts();
    assert.ok(only.offer !== null);
    assert.deepEqual(root.attempts(), [{ attempt: 1, offer: only.offer, request: `PATCH ${ACTION}`, accepted: true, delivery: 'flushed' }]);
    const plain = nodeEngineHttp(server.origin, UNSIGNED);
    const cancel = createCancelController();
    const today = await within(plain.send({ method: 'PATCH', url: `${server.origin}${ROW}`, headers: { 'Content-Type': 'application/json' }, body: new TextEncoder().encode('{}'), audience: 'dataverse', deadlineMs: Date.now() + 5000, maxResponseBytes: 1000, cancel: cancel.signal }), 1000);
    assert.equal(today, 'still pending');
  } finally {
    await server.close();
  }
});

// THE LOGICAL SEND OF EACH ATTEMPT, at the real adapter through the root (`offer`, engine/gates/write-root.js `framed`): one
// opaque token per call of a client, the same for every attempt of that call and another for an identical sibling call; on
// root-bound evidence null for an attempt the root's port did not name, and on unbound evidence null for every attempt. A
// loopback server whose every answer the test decides: `answer(n)` for the n-th arrival
// (from 1) gives `{ status, headers?, body? }` or a promise of it (an answer held on the wire). Each arrival is kept as read: its
// method, path, authorization and body decoded as UTF-8 — the bytes as written are compared through `relay` below.
async function controlled(answer) {
  const seen = [];
  const server = nodeHttp.createServer((req, res) => {
    const parts = [];
    req.on('data', (b) => parts.push(b));
    req.on('end', async () => {
      const n = seen.push({ method: req.method, path: req.url, authorization: req.headers.authorization || null, body: Buffer.concat(parts).toString('utf8') });
      const a = await answer(n);
      const body = a.body === undefined ? '' : a.body;
      res.writeHead(a.status, { 'Content-Length': String(Buffer.byteLength(body)), ...(a.headers || {}) });
      res.end(body);
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return { origin: `http://127.0.0.1:${server.address().port}`, seen, close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }) };
}
const statusOf = (p) => p.then((r) => r.status, (e) => e.status || e.code || 'failed');
// What an identity may carry: nothing. A frozen object of no prototype and no keys, compared by reference only.
const opaque = (offer) => [Object.isFrozen(offer), Object.getPrototypeOf(offer), Reflect.ownKeys(offer), JSON.stringify(offer)];
const OPAQUE = [true, null, [], '{}'];

test('a send answered 401 then 204 through the root: two attempts of ONE logical send, the second signed with the refreshed token; the snapshots name it by the same reference', async () => {
  const REFRESHED = `${TOKEN}-refreshed`;
  const server = await controlled((n) => ({ status: n === 1 ? 401 : 204 }));
  try {
    const { port, evidence } = evidencedEngineHttp(server.origin, UNSIGNED);
    const root = rootOver(server.origin, port, evidence, { getToken: (origin, options) => (options && options.fresh ? REFRESHED : TOKEN) });
    root.connect('dataverse');
    assert.equal(await statusOf(root.views().dataverse.patch(`${server.origin}${ROW}`, { name: 'a' })), 204);
    assert.equal((await root.end()).status, 'ok');
    assert.deepEqual(server.seen.map((s) => [s.method, s.path, s.authorization, s.body]), [['PATCH', ROW, `Bearer ${TOKEN}`, '{"name":"a"}'], ['PATCH', ROW, `Bearer ${REFRESHED}`, '{"name":"a"}']]);
    const [a] = root.attempts();
    assert.deepEqual(opaque(a.offer), OPAQUE);
    assert.deepEqual(root.attempts(), [
      { attempt: 1, offer: a.offer, request: `PATCH ${ROW}`, accepted: true, delivery: 'flushed' },
      { attempt: 2, offer: a.offer, request: `PATCH ${ROW}`, accepted: true, delivery: 'flushed' },
    ]);
    assert.equal(root.attempts()[1].offer, a.offer);
    assert.equal(evidence.attempts()[0].offer, a.offer);
  } finally {
    await server.close();
  }
});

const deferred = () => { let open; const promise = new Promise((resolve) => { open = resolve; }); return { promise, open }; };
const until = async (ready) => { for (let i = 0; i < 2000 && !ready(); i += 1) await new Promise((resolve) => setImmediate(resolve)); assert.ok(ready(), 'reached'); };

// Ordered at the server, so the attempts' order is the test's, not the scheduler's: A's first attempt arrives and is held; only
// then is B sent, and its first attempt arrives and is held; A's is answered 503 and its re-send arrives (answered 204) while B's
// first is still held on the wire; B's is answered last. The evidence records each attempt as it enters the port: A1, B1, A2.
test('two byte-identical sibling sends in flight together, the first re-sent after a 503 while the other is held on the wire: the re-send names the send it repeats, never its sibling', async () => {
  const a1 = deferred();
  const b1 = deferred();
  const server = await controlled((n) => {
    if (n === 1) return a1.promise.then(() => ({ status: 503 }));
    if (n === 2) return b1.promise.then(() => ({ status: 204 }));
    return { status: 204 };
  });
  try {
    const { port, evidence } = evidencedEngineHttp(server.origin, UNSIGNED);
    const root = rootOver(server.origin, port, evidence);
    root.connect('dataverse');
    const v = root.views();
    const a = statusOf(v.dataverse.patch(`${server.origin}${ROW}`, { name: 'same' }));
    await until(() => server.seen.length === 1);
    const b = statusOf(v.dataverse.patch(`${server.origin}${ROW}`, { name: 'same' }));
    await until(() => server.seen.length === 2);
    a1.open();
    await until(() => server.seen.length === 3);
    assert.equal(await a, 204);
    b1.open();
    assert.equal(await b, 204);
    assert.equal((await root.end()).status, 'ok');
    assert.deepEqual(server.seen.map((s) => [s.method, s.path, s.body]), Array(3).fill(['PATCH', ROW, '{"name":"same"}']));
    const offers = root.attempts().map((x) => x.offer);
    assert.equal(offers.length, 3);
    for (const offer of offers) assert.deepEqual(opaque(offer), OPAQUE);
    assert.notEqual(offers[0], offers[1], 'identical siblings are two sends');
    assert.equal(offers[2], offers[0], 'A\'s re-send names A');
    assert.notEqual(offers[2], offers[1], 'A\'s re-send never names B');
  } finally {
    await server.close();
  }
});
// A $batch is one POST: one call of the client, so one logical send, whatever it carries and however often it is re-sent.
const READS = 'batch_reads_0c0c0c0c-0000-4000-8000-000000000002';
test('a $batch re-sent after a 401 is one logical send: both attempts name it', async () => {
  const server = await controlled((n) => (n === 1 ? { status: 401 } : { status: 200, headers: { 'Content-Type': 'multipart/mixed; boundary=batchresponse_r' }, body: '--batchresponse_r--\r\n' }));
  try {
    const { port, evidence } = evidencedEngineHttp(server.origin, UNSIGNED);
    const root = rootOver(server.origin, port, evidence);
    root.connect('dataverse');
    const body = [`--${READS}`, 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', '', `GET ${server.origin}/api/data/v9.2/accounts?$select=name HTTP/1.1`, 'Accept: application/json', '', `--${READS}--`, ''].join('\r\n');
    assert.equal(await statusOf(root.views().dataverse.postRaw(`${server.origin}/api/data/v9.2/$batch`, body, { headers: { 'Content-Type': `multipart/mixed;boundary=${READS}` } })), 200);
    assert.equal((await root.end()).status, 'ok');
    assert.deepEqual(server.seen.map((s) => [s.method, s.path]), [['POST', '/api/data/v9.2/$batch'], ['POST', '/api/data/v9.2/$batch']]);
    const [a, b] = root.attempts();
    assert.deepEqual(opaque(a.offer), OPAQUE);
    assert.equal(b.offer, a.offer);
  } finally {
    await server.close();
  }
});

test('a send the policy refused after its call was prepared makes no attempt and names nothing; a redirect is one arrival and one attempt; the send after each names its own', async () => {
  const server = await controlled((n) => (n === 1 ? { status: 307, headers: { Location: '/api/data/v9.2/elsewhere' } } : { status: 204 }));
  try {
    const { port, evidence } = evidencedEngineHttp(server.origin, UNSIGNED);
    let refuse = true;
    const root = rootOver(server.origin, port, evidence, { admitSend: () => { if (refuse) { refuse = false; throw new Error('not this one'); } } });
    root.connect('dataverse');
    const v = root.views();
    assert.equal(await statusOf(v.dataverse.patch(`${server.origin}${ROW}`, { name: 'a' })), 'failed');
    assert.deepEqual([server.seen.length, root.attempts().length], [0, 0]);
    await statusOf(v.dataverse.patch(`${server.origin}${ROW}`, { name: 'a' }));
    assert.equal(await statusOf(v.dataverse.patch(`${server.origin}${ROW}`, { name: 'a' })), 204);
    assert.equal((await root.end()).status, 'ok');
    assert.deepEqual(server.seen.map((s) => s.path), [ROW, ROW]);
    const offers = root.attempts().map((a) => a.offer);
    assert.equal(offers.length, 2);
    for (const offer of offers) assert.deepEqual(opaque(offer), OPAQUE);
    assert.notEqual(offers[0], offers[1]);
  } finally {
    await server.close();
  }
});

test('through the root, every attempt of a send refused a connection names that one send; a send reset part-way through its body names its own; a kept-alive socket\'s next send names another', async () => {
  const gone = await serve([204]);
  const origin = gone.origin;
  await gone.close();
  {
    const { port, evidence } = evidencedEngineHttp(origin, UNSIGNED);
    const root = rootOver(origin, port, evidence);
    root.connect('dataverse');
    await statusOf(root.views().dataverse.patch(`${origin}${ROW}`, { name: 'a' }));
    await root.end();
    const attempts = root.attempts();
    assert.ok(attempts.length >= 1);
    for (const a of attempts) assert.deepEqual([a.offer, a.request, a.delivery], [attempts[0].offer, null, 'unsent']);
    assert.deepEqual(opaque(attempts[0].offer), OPAQUE);
  }
  const server = await resetting([2]);
  try {
    const { port, evidence } = evidencedEngineHttp(server.origin, UNSIGNED, { agents: { http: trickling() } });
    const root = rootOver(server.origin, port, evidence);
    root.connect('dataverse');
    const v = root.views();
    assert.equal(await statusOf(v.dataverse.patchRaw(`${server.origin}${ROW}`, new Uint8Array([1]))), 204);
    assert.notEqual(await statusOf(v.dataverse.patchRaw(`${server.origin}${ROW}`, new Uint8Array(LARGE))), 204);
    await root.end();
    assert.equal(server.connections(), 1, 'the second send reused the first one\'s socket');
    const [first, second, ...more] = root.attempts();
    assert.deepEqual([first.delivery, second.delivery], ['flushed', 'unknown']);
    assert.ok(first.offer !== null && second.offer !== null && first.offer !== second.offer);
    for (const a of more) assert.equal(a.offer, second.offer);
  } finally {
    await server.close();
  }
});

// The two ways code that is not the gate's runs while a send is entering the port. A promise hook (Node runs it as each promise
// is made, here the first one the prepared send makes) starts another gated send there; and the adapter's own clock, asked
// during the send, sends a call of its own straight to the port. Each send names its own, the raw one none.
test('a gated send started from a promise hook as another enters its port, and a raw send from the adapter\'s clock during a send: each gated attempt names its own send, the raw ones none', async () => {
  const asyncHooks = require('node:async_hooks');
  const server = await controlled(() => ({ status: 204 }));
  try {
    let arm = false;
    let fromClock = null;
    const holder = {};
    const clock = { now: () => { if (arm) { arm = false; fromClock = holder.port.send(callOf(server.origin, new Uint8Array([2]))); } return Date.now(); }, sleep: async () => {} };
    const { port, evidence } = evidencedEngineHttp(server.origin, UNSIGNED, { clock });
    holder.port = port;
    const root = rootOver(server.origin, port, evidence);
    root.connect('dataverse');
    const v = root.views();
    let inner = null;
    let started = false;
    const limit = Error.stackTraceLimit;
    const hook = asyncHooks.createHook({
      init(id, type) {
        if (started || type !== 'PROMISE') return;
        Error.stackTraceLimit = 50;
        const stack = new Error().stack;
        Error.stackTraceLimit = limit;
        if (!/\bsendPrepared\b/.test(stack)) return;
        // Set first: the send below makes promises of its own, and each runs this hook again.
        started = true;
        inner = statusOf(v.dataverse.patch(`${server.origin}${ROW}`, { name: 'inner' }));
      },
    });
    hook.enable();
    let outer;
    try {
      outer = await statusOf(v.dataverse.patch(`${server.origin}${ROW}`, { name: 'outer' }));
    } finally {
      hook.disable();
    }
    assert.ok(inner !== null, 'the hook started a send');
    assert.deepEqual([outer, await inner], [204, 204]);
    arm = true;
    assert.equal(await statusOf(v.dataverse.patch(`${server.origin}${ROW}`, { name: 'clocked' })), 204);
    assert.ok(fromClock !== null, 'the clock sent during the send');
    assert.equal((await fromClock).status, 204);
    assert.equal((await port.send(callOf(server.origin, new Uint8Array([3])))).status, 204);
    assert.equal((await root.end()).status, 'ok');
    const attempts = root.attempts();
    assert.equal(attempts.length, 5);
    const gated = attempts.filter((a) => a.request === `PATCH ${ROW}`).map((a) => a.offer);
    assert.equal(gated.length, 3);
    for (const offer of gated) assert.deepEqual(opaque(offer), OPAQUE);
    assert.equal(new Set(gated).size, 3);
    assert.deepEqual(attempts.filter((a) => a.request === 'POST /api/data/v9.2/x').map((a) => a.offer), [null, null]);
  } finally {
    await server.close();
  }
});
// THE BINDING, on the real evidence. The root binds the evidence's reader as the last step of being made (write-root.js), so a
// root refused for its url port, its barrier or the making of its façade leaves the evidence unbound, and a root made over it
// after, its parts corrected, binds it; a second root over the same evidence is then refused.
test('a root refused for its url port, then for its barrier, then as its façade is made, leaves the real evidence unbound: a root made over it after binds it and names its sends; a second root is refused', async () => {
  const server = await controlled(() => ({ status: 204 }));
  try {
    const { port, evidence } = evidencedEngineHttp(server.origin, UNSIGNED);
    assert.throws(() => rootOver(server.origin, port, evidence, { transportOver: { url: {} } }), /transport\.url is not a url port/);
    assert.throws(() => rootOver(server.origin, port, evidence, { dispatch: D.D_KIT, barrier: {} }), (e) => e.code !== C.EVIDENCE_UNREPORTED);
    // The façade's freeze (the object naming `connect` and `attempts`) fails once: the root is refused, the evidence still unbound.
    const freeze = Object.freeze;
    const planted = new Error('façade not made');
    Object.freeze = (o) => {
      if (o !== null && typeof o === 'object' && Object.hasOwn(o, 'connect') && Object.hasOwn(o, 'attempts')) {
        Object.freeze = freeze;
        throw planted;
      }
      return freeze(o);
    };
    try {
      assert.throws(() => rootOver(server.origin, port, evidence), (e) => e === planted);
    } finally {
      Object.freeze = freeze;
    }
    const root = rootOver(server.origin, port, evidence);
    root.connect('dataverse');
    assert.equal(await statusOf(root.views().dataverse.patch(`${server.origin}${ROW}`, { name: 'a' })), 204);
    assert.equal((await root.end()).status, 'ok');
    assert.deepEqual(opaque(evidence.attempts()[0].offer), OPAQUE);
    assert.throws(() => rootOver(server.origin, port, evidence), { code: C.EVIDENCE_UNREPORTED });
    assert.equal(server.seen.length, 1);
  } finally {
    await server.close();
  }
});

// `offer` is what the one registered reader answers, and only that (node-transport.js `evidencedEngineHttp`): null for every
// send while none is registered; a reader registered first by anyone is kept — so a root over that evidence is refused, and a
// raw send records whatever that reader said, which is why a consumer trusts `offer` only on evidence it gave to a root itself;
// once a root bound it, a second registration (a replay of an offer a snapshot showed) is refused and replaces nothing.
test('the evidence names what its one registered reader says: null before any, a reader registered first is kept and the root refused, and a second registration after a root bound it replaces nothing', async () => {
  const server = await controlled(() => ({ status: 204 }));
  try {
    const raw = (port) => port.send(callOf(server.origin, new Uint8Array([1])));
    const unbound = evidencedEngineHttp(server.origin, UNSIGNED);
    await raw(unbound.port);
    assert.deepEqual(unbound.evidence.attempts().map((x) => x.offer), [null]);
    const first = evidencedEngineHttp(server.origin, UNSIGNED);
    const recycled = Object.freeze(Object.create(null));
    const rogue = () => recycled;
    assert.equal(first.evidence.offers(rogue), rogue);
    assert.throws(() => rootOver(server.origin, first.port, first.evidence), { code: C.EVIDENCE_UNREPORTED });
    await raw(first.port);
    assert.equal(first.evidence.attempts()[0].offer, recycled);
    const { port, evidence } = evidencedEngineHttp(server.origin, UNSIGNED);
    const root = rootOver(server.origin, port, evidence);
    root.connect('dataverse');
    const v = root.views();
    assert.equal(await statusOf(v.dataverse.patch(`${server.origin}${ROW}`, { name: 'a' })), 204);
    const [named] = evidence.attempts();
    assert.throws(() => evidence.offers(() => named.offer), TypeError);
    await raw(port);
    assert.equal(await statusOf(v.dataverse.patch(`${server.origin}${ROW}`, { name: 'a' })), 204);
    assert.equal((await root.end()).status, 'ok');
    const offers = evidence.attempts().map((x) => x.offer);
    assert.equal(offers.length, 3);
    assert.equal(offers[1], null, 'the raw send after the replay names none');
    assert.ok(offers[0] !== null && offers[2] !== null && offers[2] !== offers[0], 'the root\'s sends name their own');
  } finally {
    await server.close();
  }
});

// Every path under `value` (own keys, string and symbol, a few levels down; bytes and signals not entered) whose value is one of
// `offers` or whose key is a name the identity travels under: where an identity would have leaked.
function carried(value, offers, at = '', seen = new Set(), depth = 0) {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function') || seen.has(value) || depth > 4 || ArrayBuffer.isView(value)) return [];
  seen.add(value);
  if (typeof AbortSignal === 'function' && value instanceof AbortSignal) return [];
  const found = [];
  for (const key of Reflect.ownKeys(value)) {
    const d = Object.getOwnPropertyDescriptor(value, key);
    const path = `${at}.${String(key)}`;
    if (SEND_NAMES.includes(key)) found.push(path);
    if (!('value' in d)) continue;
    if (offers.includes(d.value)) found.push(`${path} is an offer`);
    found.push(...carried(d.value, offers, path, seen, depth + 1));
  }
  return found;
}

test('the identity is the evidence\'s alone: the call the host port is handed, its outcome, the client\'s answer and failure, and the port carry none of it; a snapshot is frozen and cannot replay an offer into the evidence', async () => {
  const server = await controlled((n) => [{ status: 204 }, { status: 400, headers: { 'Content-Type': 'application/json' }, body: '{"error":{"code":"0x80040217","message":"not found"}}' }, { status: 200, body: 'x'.repeat(1_100_000) }][n - 1] || { status: 204 });
  try {
    const { port, evidence } = evidencedEngineHttp(server.origin, UNSIGNED);
    const handed = [];
    const host = { ...port, send: (call) => { const out = port.send(call); handed.push({ call, out }); return out; } };
    const keys = (x) => Reflect.ownKeys(x).map(String);
    const before = [keys(port), keys(host)];
    const root = rootOver(server.origin, host, { covers: (h) => h === host, attempts: evidence.attempts, offers: evidence.offers });
    root.connect('dataverse');
    root.connect('command-state');
    const v = root.views();
    const ok = await v.dataverse.patch(`${server.origin}${ROW}`, { name: 'a' });
    const refused = await v.dataverse.patch(`${server.origin}${ROW}`, { name: 'b' });
    // A conditional write answered with more than the call's limit of bytes fails the call (and is not re-sent).
    const failure = await v['command-state'].patch(`${server.origin}${ACTION}`, { hidden: true }, { headers: { 'If-Match': 'W/"1"' } }).then(() => null, (e) => e);
    assert.deepEqual([ok.status, refused.status, failure instanceof Error], [204, 400, true]);
    assert.equal((await root.end()).status, 'ok');
    const offers = evidence.attempts().map((x) => x.offer);
    assert.equal(offers.length, 3);
    for (const offer of offers) assert.deepEqual(opaque(offer), OPAQUE);
    const outcomes = await Promise.all(handed.map((h) => h.out));
    assert.deepEqual(carried({ calls: handed.map((h) => h.call), outcomes, ok, refused, failure, port, host }, offers), []);
    assert.deepEqual([keys(port), keys(host)], before);
    const snapshot = evidence.attempts();
    assert.ok(Object.isFrozen(snapshot) && Object.isFrozen(snapshot[0]));
    assert.throws(() => { snapshot[0].offer = offers[1]; }, TypeError);
    assert.throws(() => snapshot.push({ attempt: 9, offer: offers[0] }), TypeError);
    assert.deepEqual(evidence.attempts().map((x) => x.offer), offers);
    assert.throws(() => evidence.offers(() => offers[0]), TypeError);
    await port.send(callOf(server.origin, new Uint8Array([1])));
    assert.deepEqual(evidence.attempts().map((x) => x.offer), [...offers, null]);
  } finally {
    await server.close();
  }
});

// The retries the client makes of one call beside the 401 re-send: a 429 waited out as `Retry-After` asks (the root's clock
// waits nothing), and a record DELETE chosen as a SQL deadlock victim (a 500 whose last SQL number is 1205), re-sent.
test('a write throttled 429 with Retry-After, and a record DELETE answered as a deadlock victim, are each re-sent: two attempts of one logical send', async () => {
  const DEADLOCK = '{"error":{"code":"0x80044150","message":" Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205"}}';
  const cases = [
    ['PATCH', { status: 429, headers: { 'Retry-After': '1' } }, (v, origin) => v.dataverse.patch(`${origin}${ROW}`, { name: 'a' })],
    ['DELETE', { status: 500, headers: { 'Content-Type': 'application/json' }, body: DEADLOCK }, (v, origin) => v.dataverse.delete(`${origin}${ROW}`)],
  ];
  for (const [method, first, send] of cases) {
    const server = await controlled((n) => (n === 1 ? first : { status: 204 }));
    try {
      const { port, evidence } = evidencedEngineHttp(server.origin, UNSIGNED);
      const root = rootOver(server.origin, port, evidence);
      root.connect('dataverse');
      assert.equal(await statusOf(send(root.views(), server.origin)), 204, method);
      assert.equal((await root.end()).status, 'ok');
      const [a, b, ...more] = root.attempts();
      assert.deepEqual([server.seen.map((s) => s.method), more.length], [[method, method], 0]);
      assert.deepEqual(opaque(a.offer), OPAQUE);
      assert.equal(b.offer, a.offer, `${method}: the re-send names the same send`);
    } finally {
      await server.close();
    }
  }
});

// A paged read: each page is its own call of the client (the caller follows `@odata.nextLink`, same-origin), so its own logical
// send; a page re-sent after a 503 is still that page's.
test('a paged GET: the next page is another logical send, and its re-send after a 503 names that page', async () => {
  const json = (body) => ({ status: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  let origin = null;
  const server = await controlled((n) => (n === 1 ? json({ value: [{ name: 'a' }], '@odata.nextLink': `${origin}/api/data/v9.2/accounts?$skiptoken=2` }) : n === 2 ? { status: 503 } : json({ value: [{ name: 'b' }] })));
  origin = server.origin;
  try {
    const { port, evidence } = evidencedEngineHttp(server.origin, UNSIGNED);
    const root = rootOver(server.origin, port, evidence);
    root.connect('dataverse');
    const v = root.views();
    const first = await v.dataverse.get(`${server.origin}/api/data/v9.2/accounts`);
    const second = await v.dataverse.get(first.body['@odata.nextLink']);
    assert.deepEqual([first.body.value, second.body.value], [[{ name: 'a' }], [{ name: 'b' }]]);
    assert.equal((await root.end()).status, 'ok');
    assert.deepEqual(server.seen.map((s) => s.path), ['/api/data/v9.2/accounts', '/api/data/v9.2/accounts?$skiptoken=2', '/api/data/v9.2/accounts?$skiptoken=2']);
    const [p1, p2, p2again] = root.attempts().map((x) => x.offer);
    for (const offer of [p1, p2]) assert.deepEqual(opaque(offer), OPAQUE);
    assert.notEqual(p1, p2, 'the next page is another send');
    assert.equal(p2again, p2, 'a page\'s re-send names that page');
  } finally {
    await server.close();
  }
});

// A publish under a real permit whose attempt window's dispatch mark waits: the request is handed back for another pass
// (final-leave.js `passed`) and leaves only once the mark settled. Nothing is recorded for it while it waits; a sibling that
// leaves meanwhile names its own send; the publish, once it leaves, names its own. A publish the barrier withholds is answered
// locally and makes no attempt at all.
test('a publish held in its dispatch mark is recorded only once it leaves, naming its own send, after a sibling that left meanwhile; a withheld publish makes no attempt', async () => {
  const ACCOUNT = Object.freeze({ type: 'table', table: 'account' });
  const PUBLISH = '/api/data/v9.2/PublishXml';
  const server = await controlled(() => ({ status: 204 }));
  try {
    const barrier = createPublicationBarrier();
    const { port, evidence } = evidencedEngineHttp(server.origin, UNSIGNED);
    const root = rootOver(server.origin, port, evidence, { dispatch: D.D_KIT, barrier });
    root.connect('dataverse');
    const mark = deferred();
    let marking = 0;
    root.run.openAttemptWindow({ noteAttemptDispatch: () => { marking += 1; return marking === 1 ? mark.promise : undefined; }, noteAttemptNotStarted() {}, holdEpoch: (t, e, handOff) => handOff() }, 'attempt-1', 1);
    const trace = [];
    const v = root.views();
    const publishUnder = (token) => root.command(v, (s) => root.run.runPublishPermit(s, D.permitOf(trace, token, ACCOUNT), (p) => statusOf(p.dataverse.post(`${server.origin}${PUBLISH}`, D.publishOf(['account'])))));
    const publish = publishUnder('p1');
    await until(() => marking === 1);
    assert.deepEqual(evidence.attempts(), [], 'nothing recorded while the mark waits');
    assert.equal(await statusOf(v.dataverse.patch(`${server.origin}${ROW}`, { name: 'a' })), 204);
    assert.deepEqual(evidence.attempts().map((x) => x.request), [`PATCH ${ROW}`]);
    mark.open();
    assert.equal(await publish, 204);
    barrier.block('account', 'a view of account whose save was not read back');
    assert.equal(await publishUnder('p2'), 204);
    assert.equal((await root.end()).status, 'ok');
    assert.deepEqual(server.seen.map((s) => `${s.method} ${s.path}`), [`PATCH ${ROW}`, `POST ${PUBLISH}`]);
    assert.deepEqual(trace, ['permit dispatch', 'permit withheld']);
    const [sibling, published, ...more] = root.attempts();
    assert.deepEqual([sibling.request, published.request, more.length], [`PATCH ${ROW}`, `POST ${PUBLISH}`, 0]);
    for (const offer of [sibling.offer, published.offer]) assert.deepEqual(opaque(offer), OPAQUE);
    assert.notEqual(published.offer, sibling.offer);
  } finally {
    await server.close();
  }
});

// A loopback TCP relay in front of `port` that keeps every byte a client wrote, exactly as written (request line, header names
// in their case and order, framing, body): `cut()` takes what arrived since the last cut. Sends here are one at a time, so a
// cut taken as the server reads the end of a request is that request's bytes, whole.
async function relay(port) {
  const sockets = new Set();
  let got = [];
  const server = net.createServer((client) => {
    const up = net.connect(port, '127.0.0.1');
    for (const s of [client, up]) { sockets.add(s); s.on('error', () => {}); s.on('close', () => { client.destroy(); up.destroy(); }); }
    client.on('data', (b) => { got.push(Buffer.from(b)); up.write(b); });
    up.on('data', (b) => client.write(b));
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const cut = () => { const out = Buffer.concat(got); got = []; return out; };
  return { origin: `http://127.0.0.1:${server.address().port}`, cut, close: () => new Promise((resolve) => { sockets.forEach((s) => s.destroy()); server.close(resolve); }) };
}

// The identity reaches the evidence and nothing else: the same sends — a 401 re-send with a refreshed token, a 503 re-send, a
// file's non-UTF-8 bytes, a $batch — made through the root over the evidenced port (each attempt named) and over the plain
// command-line port (nothing to name, its evidence a stand-in), put the same bytes on the wire, request by request.
test('the bytes on the wire are the same, request by request, whether or not the root names each attempt\'s send', async () => {
  const REFRESHED = `${TOKEN}-refreshed`;
  const MULTIPART = { status: 200, headers: { 'Content-Type': 'multipart/mixed; boundary=batchresponse_r' }, body: '--batchresponse_r--\r\n' };
  const SCRIPT = [{ status: 401 }, { status: 204 }, { status: 503 }, { status: 204 }, { status: 204 }, MULTIPART];
  let front = null;
  const raws = [];
  const server = await controlled((n) => { raws.push(front.cut()); return SCRIPT[(n - 1) % SCRIPT.length]; });
  front = await relay(Number(new URL(server.origin).port));
  const origin = front.origin;
  const batch = [`--${READS}`, 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', '', `GET ${origin}/api/data/v9.2/accounts?$select=name HTTP/1.1`, 'Accept: application/json', '', `--${READS}--`, ''].join('\r\n');
  const run = async (port, evidence) => {
    const mark = raws.length;
    const root = rootOver(origin, port, evidence, { getToken: (o, options) => (options && options.fresh ? REFRESHED : TOKEN) });
    root.connect('dataverse');
    const v = root.views().dataverse;
    const statuses = [
      await statusOf(v.patch(`${origin}${ROW}`, { name: 'a' })),
      await statusOf(v.patch(`${origin}${ROW}`, { name: 'b' })),
      await statusOf(v.patchRaw(`${origin}${ROW}`, new Uint8Array([0xff, 0xfe, 0x00, 0x80]))),
      await statusOf(v.postRaw(`${origin}/api/data/v9.2/$batch`, batch, { headers: { 'Content-Type': `multipart/mixed;boundary=${READS}` } })),
    ];
    assert.deepEqual(statuses, [204, 204, 204, 200]);
    assert.equal((await root.end()).status, 'ok');
    return { wire: raws.slice(mark).map((b) => b.toString('latin1')), offers: root.attempts().map((x) => x.offer) };
  };
  try {
    const plain = nodeEngineHttp(origin, UNSIGNED);
    const baseline = await run(plain, { covers: (h) => h === plain, attempts: () => [], offers: (fn) => fn });
    const named = evidencedEngineHttp(origin, UNSIGNED);
    const withOffers = await run(named.port, named.evidence);
    assert.equal(baseline.wire.length, 6);
    assert.ok(baseline.wire[4].endsWith('\xff\xfe\x00\x80'), 'the file\'s bytes as written');
    assert.match(baseline.wire[1], new RegExp(`\\r\\nAuthorization: Bearer ${REFRESHED}\\r\\n`));
    assert.deepEqual(withOffers.wire, baseline.wire);
    const o = withOffers.offers;
    assert.equal(o.length, 6);
    for (const offer of o) assert.deepEqual(opaque(offer), OPAQUE);
    assert.deepEqual([o[1] === o[0], o[3] === o[2], new Set(o).size], [true, true, 4]);
  } finally {
    await front.close();
    await server.close();
  }
});