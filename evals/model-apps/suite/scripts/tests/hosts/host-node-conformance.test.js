'use strict'; // @test area=hosts layer=unit kind=behaviour
// The simple Node adapters (scripts/host/node/) held to the engine's port contracts: the shared conformance cases
// (engine/tests/port-conformance/) for http, clock, entropy and cancel, run against them, and the Node-specific behaviour those
// cases cannot reach from outside — the mapping of Node's error codes to the closed cause list, what is not-sent and what is
// no-answer around the connection, and the host signer.
//
// The http cases run over plain HTTP on 127.0.0.1, and the cases about the TLS handshake and a pooled TLS socket over HTTPS on
// 127.0.0.1 with a self-signed certificate made for the test (helpers/test-certificate.js). Nothing here exercises a proxy, a
// real name lookup, or a TLS provider other than Node's own: the error mapping for those is tested on the codes themselves, and
// a lookup failure is injected through Node's own `lookup` request option.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const https = require('node:https');
const { createCancelController } = require('../../../../../../plugins/model-apps/engine/ports/cancel.js');
const { registerHttpConformance, BIG_BODY, TRICKLE, unlessPaused } = require('../../../engine/tests/port-conformance/http.js');
const { registerClockConformance } = require('../../../engine/tests/port-conformance/clock.js');
const { registerEntropyConformance } = require('../../../engine/tests/port-conformance/entropy.js');
const { registerLanguagesConformance } = require('../../../engine/tests/port-conformance/languages.js');
const { registerSdkErrorsConformance } = require('../../../engine/tests/port-conformance/sdk-errors.js');
const { registerCancelConformance } = require('../../../engine/tests/port-conformance/cancel.js');
const { registerHostBytesConformance } = require('../../../engine/tests/port-conformance/host-bytes.js');
const { checkHttpOutcome } = require('../../../../../../plugins/model-apps/engine/ports/http.js');
const { checkUrl } = require('../../../../../../plugins/model-apps/engine/ports/url.js');
const CORPUS = require('../../../../../../plugins/model-apps/engine/support/url-facts.corpus.json');
const { createNodeHttp, causeOfNodeError, failureWords, leftUnsettledByNode } = require('../../../../../../plugins/model-apps/scripts/host/node/http.js');
const { makeRequest } = require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');
const { makeTestCertificate } = require('../helpers/test-certificate.js');
const { createNodeClock } = require('../../../../../../plugins/model-apps/scripts/host/node/clock.js');
const { createNodeEntropy } = require('../../../../../../plugins/model-apps/scripts/host/node/entropy.js');
const { createNodeLanguages } = require('../../../../../../plugins/model-apps/scripts/host/node/languages.js');
const { sdkErrorsOf } = require('../../../../../../plugins/model-apps/engine/support/sdk-errors.js');
const { nodePorts } = require('../../../../../../plugins/model-apps/scripts/host/node/ports.js');
const { createNodeCancel, cancelFromAbortSignal } = require('../../../../../../plugins/model-apps/scripts/host/node/cancel.js');
const { createNodeUrl } = require('../../../../../../plugins/model-apps/scripts/host/node/url.js');
const { parseUrlFacts } = require('../../../../../../plugins/model-apps/scripts/host/contract-host.js');
const { nodeTransport } = require('../../../../../../plugins/model-apps/scripts/host/node-transport.js');
const { registerPromotionCodecConformance } = require('../../../engine/tests/port-conformance/promotion-codec.js');
const { NODE_CODEC } = require('../../../../../../plugins/model-apps/scripts/host/node/promotion-codec.js');

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// The invocation's pinned credential binding: a host-signing adapter is made for it and signs for it only.
const BINDING = Object.freeze({ tenant: 'tenant-1', subject: 'subject-1', generation: 'sign-in-1' });
// An adapter with a budget no case here reaches unless it means to, and, in the host shape, the pinned binding.
const nodeHttp = (options) => createNodeHttp({ maxInFlightBytes: 8_000_000, ...(options.credentials === 'host' ? { binding: BINDING } : {}), ...options });

// A loopback server playing the http conformance scenarios, counting what reached it per path prefix.
async function listen(handler, tls) {
  const server = tls ? https.createServer(tls, handler) : http.createServer(handler);
  const sockets = new Set();
  server.on('connection', (socket) => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return {
    origin: `${tls ? 'https' : 'http'}://127.0.0.1:${server.address().port}`,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => { server.close(resolve); });
    },
  };
}

// The 'trickle' and 'paused' answers: TRICKLE.bytes bytes, each one TRICKLE.gapMs after the one before it was written (a chain
// of timeouts, so a pause of this process stretches the gap it falls in and never bunches the bytes after it), 'paused' with
// one gap of TRICKLE.pauseMs. It stops when the client has gone.
function drip(res, paused) {
  res.writeHead(200);
  let sent = 0;
  let timer = null;
  const next = () => {
    if (res.destroyed) return;
    sent += 1;
    res.write('x');
    if (sent === TRICKLE.bytes) { res.end(); return; }
    timer = setTimeout(next, paused && sent === TRICKLE.pauseAfter ? TRICKLE.pauseMs : TRICKLE.gapMs);
  };
  res.on('close', () => clearTimeout(timer));
  timer = setTimeout(next, TRICKLE.gapMs);
}

function scenarioServer() {
  const seen = [];
  const requests = [];
  const handler = (req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      seen.push(req.url);
      requests.push({ url: req.url, method: req.method, headers: req.headers, rawHeaders: req.rawHeaders, body: Buffer.concat(chunks) });
      const name = req.url.split('/')[2];
      if (name === 'ok') { res.setHeader('x-repeat', ['a', 'b']); res.end('hello'); return; }
      if (name === 'big') { res.setHeader('content-length', BIG_BODY); res.end('x'.repeat(BIG_BODY)); return; }
      if (name === 'hang-big') { res.writeHead(200, { 'content-length': 100 * BIG_BODY }); res.write('x'.repeat(2 * BIG_BODY)); return; }
      if (name === 'redirect') { res.writeHead(302, { location: '/conformance/redirect/target' }); res.end(); return; }
      if (name === 'auth') { res.writeHead(401, { 'www-authenticate': 'Bearer' }); res.end(); return; }
      if (name === 'torn') { res.writeHead(200, { 'content-length': 100 }); res.write('0123456789', () => res.socket.destroy()); return; }
      if (name === 'silent') return;
      if (name === 'trickle' || name === 'paused') { drip(res, name === 'paused'); return; }
      res.writeHead(404);
      res.end();
    });
  };
  return { handler, seen, requests };
}

// Over TLS the servers present a certificate made for the test, and the adapter trusts it through an agent of its own that is
// given that certificate as its only CA: verification stays on, and nothing global changes.
function nodeHttpFixture({ credentials, tls = false }) {
  return async () => {
    const certificate = tls ? makeTestCertificate() : null;
    const serverTls = tls ? { key: certificate.key, cert: certificate.cert } : undefined;
    const agent = tls ? new https.Agent({ ca: certificate.cert, keepAlive: true }) : null;
    const play = scenarioServer();
    const server = await listen(play.handler, serverTls);
    const refusedSeen = [];
    const refused = await listen((req, res) => { refusedSeen.push(req.url); res.end(); }, serverTls);
    const clock = createNodeClock();
    const port = nodeHttp({
      clock,
      allow: { dataverse: [server.origin] },
      credentials,
      ...(agent ? { agents: { https: agent } } : {}),
      ...(credentials === 'host'
        ? { sign: () => 'Bearer host-signed' }
        : { tokens: { identity: () => 'profile', read: () => ({ token: 'engine-token' }) } }),
    });
    return {
      port,
      now: clock.now,
      audience: 'dataverse',
      serve: (name) => ({ url: `${server.origin}/conformance/${name}`, hits: () => play.seen.filter((p) => p.startsWith(`/conformance/${name}`)).length }),
      refusedUrl: `${refused.origin}/conformance/refused`,
      refusedHits: () => refusedSeen.length,
      elapse: wait,
      async finish() { if (agent) agent.destroy(); await server.close(); await refused.close(); },
    };
  };
}
registerHttpConformance('node http (host credentials)', nodeHttpFixture({ credentials: 'host' }));
registerHttpConformance('node http (engine credentials)', nodeHttpFixture({ credentials: 'engine' }));
registerHttpConformance('node http (TLS, host credentials)', nodeHttpFixture({ credentials: 'host', tls: true }));
registerHttpConformance('node http (TLS, engine credentials)', nodeHttpFixture({ credentials: 'engine', tls: true }));

registerClockConformance('node clock', async () => ({ port: createNodeClock(), elapse: wait }));
registerEntropyConformance('node entropy', async () => ({ port: createNodeEntropy() }));
// Node's bytes are a Buffer: a plain Uint8Array is not, and the create pin's screen refuses it as a body it cannot read.
registerHostBytesConformance('node', () => ({ port: require('../../../../../../plugins/model-apps/scripts/host/node/ports/hostBytes.js').hostBytesPort(), bytesOf: (numbers) => Buffer.from(numbers), others: [['a plain Uint8Array', new Uint8Array([0x7b, 0x7d])]] }));

// The Node languages adapter over host/dataverse-auth.js's own readers, sent on a request that answers as dataverseRequest does
// ({ status, data } for every HTTP answer); unreachable, it answers 503 to one read and throws a refused socket for the other, so both
// of the readers' failure surfaces are crossed. Built directly and through nodePorts, which is how a host composes it.
function nodeLanguagesFixture(viaPorts) {
  return async ({ reachable, fault }) => {
    const envUrl = 'https://contoso.crm.dynamics.com';
    const request = async (url, method, apiPath) => {
      assert.equal(url, envUrl);
      assert.equal(method, 'GET');
      if (!reachable) {
        if (apiPath === 'RetrieveProvisionedLanguages') throw new Error('Request failed: connect ECONNREFUSED');
        return { status: 503, data: 'Service Unavailable' };
      }
      if (apiPath === 'RetrieveProvisionedLanguages') return { status: 200, data: { RetrieveProvisionedLanguages: [1033, 3082] } };
      if (apiPath === 'organizations?$select=languagecode&$top=1') return { status: 200, data: { value: [{ languagecode: 1033 }] } };
      return { status: 404, data: null };
    };
    const unavailable = () => { throw new Error('test port unavailable'); };
    const load = fault === 'loader' ? unavailable
      : fault === 'reader' ? () => ({ readOrgLanguageCode: unavailable, readProvisionedLanguages: unavailable })
        : () => require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');
    const languageReads = { load, request };
    return { port: viaPorts ? nodePorts({ languageReads }).languages : createNodeLanguages(languageReads), envUrl };
  };
}
registerLanguagesConformance('node languages', nodeLanguagesFixture(false));
registerLanguagesConformance('node languages (through nodePorts)', nodeLanguagesFixture(true));

// The sdkErrors port (engine/support/sdk-errors.js) over the vendored bundle host/maker-sdk.js loads: the class every SDK the plugin
// makes throws. Its refusals of a missing loader and of a core without the class are held in engine/tests/support-sdk-errors.test.js.
registerSdkErrorsConformance('node sdkErrors (the vendored bundle)', async () => ({ port: sdkErrorsOf(() => require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js')) }));

test('node sdkErrors: the bundle is loaded at the first error made or classified, each time, and is the class host/maker-sdk.js exports', () => {
  const makerSdk = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
  let loads = 0;
  const port = sdkErrorsOf(() => { loads += 1; return makerSdk; });
  assert.equal(loads, 0, 'nothing is loaded until an error is made or classified');
  const made = port.make('X_CODE', 'x');
  assert.ok(made instanceof makerSdk.SdkError);
  assert.equal(port.isSdkError(new makerSdk.SdkError('Y', 'y')), true);
  assert.equal(loads, 2);
});
registerCancelConformance('node cancel', async () => createNodeCancel());
registerCancelConformance('node cancel (from an AbortSignal)', async () => {
  const controller = new AbortController();
  return { signal: cancelFromAbortSignal(controller.signal), cancel: () => controller.abort() };
});

// ---- url ----------------------------------------------------------------------------------------------------------------------
// Two Node parses answer the url port: the host's (host/node/url.js) and the one code under scripts/lib hands the engine (contract-host.js,
// which may not require scripts/host/node). Both are held to the corpus, so they cannot drift apart.
const NODE_URLS = { 'host/node/url.js': createNodeUrl(), 'host/contract-host.js': Object.freeze({ parse: parseUrlFacts }) };

for (const [name, url] of Object.entries(NODE_URLS)) {
test(`node url (${name}): the parse has the url port's shape and answers every case of the url-facts corpus`, () => {
  assert.deepEqual(checkUrl(url).map((p) => `${p.code} ${p.at}`), []);
  for (const c of CORPUS.cases) assert.deepEqual(url.parse(c.input, c.base), c.facts, JSON.stringify(c.input));
});

test(`node url (${name}): on every unsettled corpus input (where Node versions disagree) the parse gives one of the answers seen`, () => {
  assert.ok(CORPUS.unsettled.length > 0);
  for (const c of CORPUS.unsettled) {
    const answer = url.parse(c.input, c.base);
    assert.ok(c.answers.some((a) => JSON.stringify(a) === JSON.stringify(answer)), `${JSON.stringify(c.input)} → ${JSON.stringify(answer)}`);
  }
});
}

// ---- http: Node-specific ------------------------------------------------------------------------------------------------------
const call = (url, overrides = {}) => ({
  method: 'GET', url, headers: {}, audience: 'dataverse', deadlineMs: Date.now() + 10_000, maxResponseBytes: 100_000,
  cancel: createNodeCancel().signal, ...overrides,
});

test('node http: Node\'s error codes map to the closed cause list as the retry policy reads them', () => {
  const table = {
    EAI_AGAIN: 'dns-temporary', ENOTFOUND: 'dns-permanent', EAI_FAIL: 'dns-permanent', EAI_NONAME: 'dns-permanent',
    ECONNRESET: 'reset', EPIPE: 'reset', ECONNABORTED: 'reset',
    ETIMEDOUT: 'timeout', ESOCKETTIMEDOUT: 'timeout',
    ERR_TLS_CERT_ALTNAME_INVALID: 'tls', UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'tls', CERT_HAS_EXPIRED: 'tls', DEPTH_ZERO_SELF_SIGNED_CERT: 'tls',
    SELF_SIGNED_CERT_IN_CHAIN: 'tls', ERR_SSL_WRONG_VERSION_NUMBER: 'tls',
    ECONNREFUSED: 'other', EHOSTUNREACH: 'other', ENETUNREACH: 'other', ERR_INVALID_CHAR: 'other', undefined: 'other',
  };
  for (const [code, cause] of Object.entries(table)) assert.equal(causeOfNodeError(code === 'undefined' ? {} : { code }), cause, code);
  // A host name can spell anything, so only Node's code decides, never the message.
  assert.equal(causeOfNodeError({ code: 'ERR_TLS_CERT_ALTNAME_INVALID', message: 'Host: DNS:ECONNRESET.example.com' }), 'tls');
  assert.equal(causeOfNodeError({ message: 'read ECONNRESET' }), 'other');
});

test('node http: a failed name lookup is not-sent — nothing left the host — temporary and permanent kept apart', async () => {
  for (const [code, cause] of [['EAI_AGAIN', 'dns-temporary'], ['ENOTFOUND', 'dns-permanent']]) {
    const port = nodeHttp({
      allow: { dataverse: ['http://contoso.invalid'] }, credentials: 'host', sign: () => 'Bearer x',
      lookup: (hostname, options, callback) => { callback(Object.assign(new Error(`getaddrinfo ${code} ${hostname}`), { code })); },
    });
    const outcome = await port.send(call('http://contoso.invalid/api'));
    assert.deepEqual(outcome, { kind: 'not-sent', cause });
  }
});

test('node http: a refused connection is not-sent other; nothing was dispatched', async () => {
  const server = await listen(() => {});
  const { origin } = server;
  await server.close();
  const port = nodeHttp({ allow: { dataverse: [origin] }, credentials: 'host', sign: () => 'Bearer x' });
  assert.deepEqual(await port.send(call(`${origin}/api`)), { kind: 'not-sent', cause: 'other' });
});

test('node http: the host signs each send; no credential is not-sent no-credential; freshCredential reaches the signer', async () => {
  const play = scenarioServer();
  const server = await listen(play.handler);
  const asked = [];
  const signer = { value: 'Bearer host-signed' };
  const port = nodeHttp({ allow: { dataverse: [server.origin] }, credentials: 'host', sign: (request) => { asked.push(request); return signer.value; } });
  try {
    const body = new Uint8Array(Buffer.from('{"a":1}'));
    const outcome = await port.send(call(`${server.origin}/conformance/ok`, { method: 'POST', body, headers: { 'Content-Type': 'application/json', Prefer: ['a', 'b'] }, freshCredential: true }));
    assert.equal(outcome.kind, 'reply');
    const seen = play.requests[0];
    assert.equal(seen.headers.authorization, 'Bearer host-signed');
    assert.equal(seen.headers['content-length'], String(body.length));
    assert.equal(seen.body.toString('utf8'), '{"a":1}');
    assert.deepEqual(seen.rawHeaders.filter((_, i, all) => i % 2 === 1 && all[i - 1].toLowerCase() === 'prefer'), ['a', 'b']);
    assert.deepEqual(asked, [{ binding: BINDING, audience: 'dataverse', origin: server.origin, freshCredential: true }]);
    assert.notEqual(asked[0].binding, BINDING, 'the signer is handed a copy of the binding the adapter was made for');
    signer.value = null;
    assert.deepEqual(await port.send(call(`${server.origin}/conformance/ok`)), { kind: 'not-sent', cause: 'no-credential' });
    assert.equal(play.requests.length, 1);
  } finally { await server.close(); }
});

test('node http: in the engine shape the tokens port is handed through and the engine\'s one bearer header is sent', async () => {
  const play = scenarioServer();
  const server = await listen(play.handler);
  const tokens = { identity: () => 'profile', read: () => ({ token: 't' }) };
  const port = nodeHttp({ allow: { dataverse: [server.origin] }, credentials: 'engine', tokens });
  try {
    assert.equal(port.tokens, tokens);
    assert.equal((await port.send(call(`${server.origin}/conformance/ok`, { headers: { Authorization: 'Bearer engine-token' } }))).kind, 'reply');
    assert.equal(play.requests[0].headers.authorization, 'Bearer engine-token');
    assert.deepEqual(await port.send(call(`${server.origin}/conformance/ok`, { freshCredential: true })), { kind: 'not-sent', cause: 'other' }, 'freshCredential exists only in the host shape');
  } finally { await server.close(); }
});

test('node http: a body over the limit is cut off while it is read, before the rest arrives', async () => {
  const released = {};
  const server = await listen((req, res) => {
    res.writeHead(200, { 'content-length': 2_000_000 });
    res.write(Buffer.alloc(64 * 1024));
    released.res = res;
  });
  const port = nodeHttp({ allow: { dataverse: [server.origin] }, credentials: 'host', sign: () => 'Bearer x' });
  try {
    const outcome = await port.send(call(`${server.origin}/big`, { maxResponseBytes: 1000 }));
    assert.deepEqual(checkHttpOutcome(outcome), []);
    assert.deepEqual([outcome.kind, outcome.cause, outcome.phase, outcome.status], ['no-answer', 'too-large', 'during-body', 200]);
  } finally { await server.close(); }
});

test('node http: a deadline is absolute, in the clock\'s domain: an hour ahead on a clock that runs fast is already past', async () => {
  const server = await listen((req, res) => res.end('x'));
  const fast = { now: () => Date.now() + 7_200_000, sleep: () => Promise.resolve({ kind: 'elapsed' }) };
  const port = nodeHttp({ clock: fast, allow: { dataverse: [server.origin] }, credentials: 'host', sign: () => 'Bearer x' });
  try {
    assert.deepEqual(await port.send(call(`${server.origin}/x`, { deadlineMs: Date.now() + 3_600_000 })), { kind: 'not-sent', cause: 'timeout' });
  } finally { await server.close(); }
});

test('node http: a malformed call never throws: it is not-sent other', async () => {
  const port = nodeHttp({ allow: { dataverse: ['http://127.0.0.1:1'] }, credentials: 'host', sign: () => 'Bearer x' });
  for (const bad of [undefined, null, {}, { ...call('http://127.0.0.1:1/'), body: 'text, not bytes' }, { ...call('http://127.0.0.1:1/'), headers: { a: 'x', A: 'y' } }]) {
    assert.deepEqual(await port.send(bad), { kind: 'not-sent', cause: 'other' });
  }
});

test('node http: a status outside the answer limits was read, so it is no-answer during the body, with no status; wider limits read it', async () => {
  const server = await listen((req, res) => { res.writeHead(Number(req.url.slice(1))); res.end('ok'); });
  const hosted = nodeHttp({ allow: { dataverse: [server.origin] }, credentials: 'host', sign: () => 'Bearer x' });
  const limits = { maxHeaders: 256, maxHeaderValues: 1024, minStatus: 0, maxStatus: 999 };
  const wide = nodeHttp({ allow: { dataverse: [server.origin] }, credentials: 'host', sign: () => 'Bearer x', answerLimits: limits });
  try {
    assert.deepEqual(await hosted.send(call(`${server.origin}/600`)), { kind: 'no-answer', cause: 'other', phase: 'during-body' });
    assert.equal((await hosted.send(call(`${server.origin}/599`))).status, 599);
    const outcome = await wide.send(call(`${server.origin}/600`));
    assert.deepEqual([outcome.kind, outcome.status, Buffer.from(outcome.body).toString()], ['reply', 600, 'ok']);
    assert.notDeepEqual(checkHttpOutcome(outcome), [], 'judged by the hosted limits, it breaks the contract');
    assert.deepEqual(checkHttpOutcome(outcome, limits), [], 'judged by the limits the adapter was made with, it holds');
  } finally { await server.close(); }
});

// ---- http: what is dispatched, judged by the socket (TLS) -----------------------------------------------------------------------
const bytes = (text) => new Uint8Array(Buffer.from(text, 'utf8'));
// The watchdog is cleared once the send settles: a pending timer holds the test process open for its whole bound (15 s for the 101 case)
// after a test that already passed.
const within = (promise, ms, what) => {
  let timer;
  const watchdog = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what}: still pending after ${ms} ms`)), ms); });
  return Promise.race([promise, watchdog]).finally(() => clearTimeout(timer));
};

// A loopback HTTPS server that records each request it read completely (method, path, body) and lets a case hold a reply.
async function tlsServer(certificate, { onRequest }) {
  const seen = [];
  const server = await listen((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      seen.push(`${req.method} ${req.url} ${Buffer.concat(chunks).toString('utf8')}`);
      onRequest(req, res);
    });
  }, { key: certificate.key, cert: certificate.cert });
  return { ...server, seen };
}

test('node http (TLS): a queued request handed an already-handshaken socket is dispatched: when it fails it is no-answer, never not-sent', async () => {
  const certificate = makeTestCertificate();
  const held = {};
  const arrived = new Promise((resolve) => { held.arrived = resolve; });
  const server = await tlsServer(certificate, {
    onRequest(req, res) {
      if (req.url === '/hold') { held.res = res; held.arrived(); return; }
      // The server has read the write, and the connection goes away before any answer.
      req.socket.destroy();
    },
  });
  // One socket: the POST waits in the agent's queue, then takes over the socket the GET finished with. It is handed a socket
  // whose handshake is long done, so it never sees a 'secureConnect' of its own, and Node does not mark it reusedSocket.
  const agent = new https.Agent({ ca: certificate.cert, maxSockets: 1, keepAlive: true });
  const port = nodeHttp({ allow: { dataverse: [server.origin] }, credentials: 'host', sign: () => 'Bearer x', agents: { https: agent } });
  try {
    const first = port.send(call(`${server.origin}/hold`));
    await arrived;
    const write = port.send(call(`${server.origin}/write`, { method: 'POST', body: bytes('B') }));
    await wait(50);
    held.res.end('a');
    assert.equal((await first).kind, 'reply');
    const outcome = await write;
    assert.deepEqual(server.seen, ['GET /hold ', 'POST /write B'], 'the server read the write');
    assert.deepEqual(checkHttpOutcome(outcome), []);
    assert.deepEqual([outcome.kind, outcome.phase], ['no-answer', 'before-headers']);
  } finally { agent.destroy(); await server.close(); }
});

test('node http (TLS): a handshake that fails is not-sent tls — nothing of the request was written — and a failed lookup is not-sent too', async () => {
  const certificate = makeTestCertificate();
  const server = await tlsServer(certificate, { onRequest: (req, res) => res.end('reached') });
  // An agent that does not trust the test certificate: the handshake fails on verification, before any request byte.
  const untrusting = new https.Agent({ maxSockets: 1 });
  const lookupFails = (hostname, options, callback) => { callback(Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' })); };
  try {
    const refused = nodeHttp({ allow: { dataverse: [server.origin] }, credentials: 'host', sign: () => 'Bearer x', agents: { https: untrusting } });
    assert.deepEqual(await refused.send(call(`${server.origin}/write`, { method: 'POST', body: bytes('B') })), { kind: 'not-sent', cause: 'tls' });
    const offline = nodeHttp({ allow: { dataverse: ['https://contoso.invalid'] }, credentials: 'host', sign: () => 'Bearer x', lookup: lookupFails });
    assert.deepEqual(await offline.send(call('https://contoso.invalid/write', { method: 'POST', body: bytes('B') })), { kind: 'not-sent', cause: 'dns-permanent' });
    assert.deepEqual(server.seen, []);
  } finally { untrusting.destroy(); await server.close(); }
});

// ---- http: what was checked is what is sent ------------------------------------------------------------------------------------
test('node http: the call is taken once, before the signer is awaited: a body byte or a header changed afterwards is not sent', async () => {
  const play = scenarioServer();
  const server = await listen(play.handler);
  let release;
  const signed = new Promise((resolve) => { release = resolve; });
  const port = nodeHttp({ allow: { dataverse: [server.origin] }, credentials: 'host', sign: () => signed });
  try {
    const body = bytes('A');
    const headers = { Prefer: ['a'] };
    const request = call(`${server.origin}/conformance/ok`, { method: 'POST', body, headers });
    const pending = port.send(request);
    body[0] = 0x42;
    headers.Prefer.push('b');
    headers['X-Late'] = 'late';
    request.url = `${server.origin}/conformance/other`;
    request.method = 'DELETE';
    release('Bearer x');
    assert.equal((await pending).kind, 'reply');
    const seen = play.requests[0];
    assert.deepEqual([seen.method, seen.url, seen.body.toString('utf8')], ['POST', '/conformance/ok', 'A']);
    assert.deepEqual(seen.rawHeaders.filter((_, i, all) => i % 2 === 1 && all[i - 1].toLowerCase() === 'prefer'), ['a']);
    assert.equal(seen.headers['x-late'], undefined);
  } finally { await server.close(); }
});

test('node http: the whole attempt races cancellation and the deadline, the signer\'s wait included; a late signer never sends', async () => {
  const play = scenarioServer();
  const server = await listen(play.handler);
  const releases = [];
  const port = nodeHttp({ allow: { dataverse: [server.origin] }, credentials: 'host', sign: () => new Promise((resolve) => { releases.push(resolve); }) });
  try {
    const controller = createCancelController();
    const cancelled = port.send(call(`${server.origin}/conformance/ok`, { cancel: controller.signal }));
    await wait(20);
    controller.cancel();
    assert.deepEqual(await within(cancelled, 1000, 'a cancelled send whose signer is held'), { kind: 'not-sent', cause: 'cancelled' });
    const expired = port.send(call(`${server.origin}/conformance/ok`, { deadlineMs: Date.now() + 100 }));
    assert.deepEqual(await within(expired, 1000, 'an expired send whose signer is held'), { kind: 'not-sent', cause: 'timeout' });
    // The signers answer now, one with a credential and one with none: neither send goes out, and neither changes its outcome.
    releases[0]('Bearer late');
    releases[1](null);
    await wait(100);
    assert.equal(play.requests.length, 0);
  } finally { await server.close(); }
});

test('node http: a host-signing adapter is made for one pinned binding; without one it is not made', () => {
  assert.throws(() => createNodeHttp({ maxInFlightBytes: 1000, allow: { dataverse: [] }, credentials: 'host', sign: () => 'Bearer x' }), TypeError);
  assert.throws(() => createNodeHttp({ maxInFlightBytes: 1000, allow: { dataverse: [] }, credentials: 'host', binding: { tenant: 't' }, sign: () => 'Bearer x' }), TypeError);
  assert.throws(() => createNodeHttp({ allow: { dataverse: [] }, credentials: 'host', binding: BINDING, sign: () => 'Bearer x' }), TypeError, 'the byte budget is required');
});

// ---- http: the adapter's byte budget -------------------------------------------------------------------------------------------
test('node http: one byte budget for every send in flight: request bytes reserved before they are copied, reply bytes debited as read, all released', async () => {
  const held = [];
  const arrivals = [];
  const server = await listen((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      arrivals.push(`${req.method} ${req.url} ${Buffer.concat(chunks).length}`);
      if (req.url === '/hold') { held.push(res); return; }
      if (req.url === '/stream') { res.writeHead(200, { 'content-length': 5000 }); res.write(Buffer.alloc(600)); return; }
      res.end('ok');
    });
  });
  const port = nodeHttp({ maxInFlightBytes: 1000, allow: { dataverse: [server.origin] }, credentials: 'host', sign: () => 'Bearer x' });
  try {
    // One request larger than the whole budget never leaves.
    assert.deepEqual(await port.send(call(`${server.origin}/ok`, { method: 'POST', body: new Uint8Array(1001) })), { kind: 'not-sent', cause: 'too-large' });
    // A send in flight holds its 600 request bytes until it settles: a second of 600 does not fit beside it…
    const first = port.send(call(`${server.origin}/hold`, { method: 'POST', body: new Uint8Array(600) }));
    while (held.length === 0) await wait(10);
    assert.deepEqual(await port.send(call(`${server.origin}/ok`, { method: 'POST', body: new Uint8Array(600) })), { kind: 'not-sent', cause: 'too-large' });
    // …and a reply read beside it is cut off when the two together pass the budget, though its own limit is far off.
    const streamed = await port.send(call(`${server.origin}/stream`, { maxResponseBytes: 100_000 }));
    assert.deepEqual([streamed.kind, streamed.cause, streamed.phase, streamed.status], ['no-answer', 'too-large', 'during-body', 200]);
    held[0].end('done');
    assert.equal((await first).kind, 'reply');
    // Everything was released: the same 600-byte send now fits.
    assert.equal((await port.send(call(`${server.origin}/ok`, { method: 'POST', body: new Uint8Array(600) }))).kind, 'reply');
    assert.deepEqual(arrivals, ['POST /hold 600', 'GET /stream 0', 'POST /ok 600']);
  } finally { await server.close(); }
});

// ---- http: the deadline on the injected clock ----------------------------------------------------------------------------------
test('node http: the deadline is re-checked against the clock when the answer arrives: a clock that jumped past it gives no-answer timeout', async () => {
  const offset = { ms: 0 };
  const clock = { now: () => Date.now() + offset.ms, sleep: () => Promise.resolve({ kind: 'elapsed' }) };
  // The server reads the request, the clock jumps two minutes, then the answer comes: the deadline a minute out has passed.
  const server = await listen((req, res) => { offset.ms = 120_000; res.end('late'); });
  const port = nodeHttp({ clock, allow: { dataverse: [server.origin] }, credentials: 'host', sign: () => 'Bearer x' });
  try {
    const outcome = await port.send(call(`${server.origin}/x`, { deadlineMs: clock.now() + 60_000 }));
    assert.deepEqual(checkHttpOutcome(outcome), []);
    assert.deepEqual([outcome.kind, outcome.cause], ['no-answer', 'timeout']);
  } finally { await server.close(); }
});

test('node http: an answer that arrives past the deadline keeps the status and headers it was seen with', async () => {
  const offset = { ms: 0 };
  const clock = { now: () => Date.now() + offset.ms, sleep: () => Promise.resolve({ kind: 'elapsed' }) };
  // The clock jumps just before the server answers, so the deadline has passed when the status line is read.
  const server = await listen((req, res) => { offset.ms = 120_000; res.writeHead(200, { 'x-seen': 'yes' }); res.end('late'); });
  const port = nodeHttp({ clock, allow: { dataverse: [server.origin] }, credentials: 'host', sign: () => 'Bearer x' });
  try {
    const outcome = await port.send(call(`${server.origin}/x`, { deadlineMs: clock.now() + 60_000 }));
    assert.deepEqual(checkHttpOutcome(outcome), []);
    assert.deepEqual([outcome.kind, outcome.cause, outcome.phase, outcome.status], ['no-answer', 'timeout', 'during-body', 200]);
    assert.deepEqual(outcome.headers['x-seen'], ['yes']);
  } finally { await server.close(); }
});

// A clock the test sets, and a one-socket keep-alive agent: the second request waits for the socket the first holds.
const setClock = (ms) => { const at = { ms }; return { at, clock: { now: () => at.ms, sleep: () => Promise.resolve({ kind: 'elapsed' }) } }; };
const queued = (agent) => Object.values(agent.requests).reduce((n, list) => n + list.length, 0);

for (const credentials of ['host', 'engine']) {
  test(`node http (${credentials} credentials): the deadline is checked last before a queued request is handed its socket: a late one is never written`, async () => {
    const arrivals = [];
    const held = {};
    const server = await listen((req, res) => {
      req.resume();
      req.on('end', () => { arrivals.push(`${req.method} ${req.url}`); if (req.url === '/hold') held.res = res; else res.end('b'); });
    });
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    const { at, clock } = setClock(100);
    const shape = credentials === 'host'
      ? { sign: () => 'Bearer x' }
      : { tokens: { identity: () => 'profile', read: () => ({ token: 't' }) } };
    const port = nodeHttp({ clock, allow: { dataverse: [server.origin] }, credentials, ...shape, agents: { http: agent } });
    const headers = credentials === 'engine' ? { Authorization: 'Bearer t' } : {};
    try {
      const first = port.send(call(`${server.origin}/hold`, { deadlineMs: 90_000, headers }));
      while (!held.res) await wait(5);
      const late = port.send(call(`${server.origin}/late`, { method: 'POST', body: bytes('B'), deadlineMs: 10_000, headers }));
      while (queued(agent) === 0) await wait(5);
      // The clock passes B's deadline, and A's socket is released at once — before any timer of the adapter could notice.
      at.ms = 11_000;
      held.res.end('a');
      assert.equal((await first).kind, 'reply');
      assert.deepEqual(await within(late, 2000, 'the queued send'), { kind: 'not-sent', cause: 'timeout' });
      await wait(50);
      assert.deepEqual(arrivals, ['GET /hold'], 'the late POST reached the server');
    } finally { agent.destroy(); await server.close(); }
  });
}

test('node http: a signer that runs the clock past the deadline is a timeout, whatever it answers', async () => {
  const play = scenarioServer();
  const server = await listen(play.handler);
  try {
    for (const answer of [() => null, () => Promise.resolve(null), () => Promise.reject(new Error('no')), () => 'not\na header', () => { throw new Error('no'); }]) {
      const { at, clock } = setClock(100);
      const port = nodeHttp({ clock, allow: { dataverse: [server.origin] }, credentials: 'host', sign: () => { at.ms = 20_000; return answer(); } });
      assert.deepEqual(await port.send(call(`${server.origin}/conformance/ok`, { deadlineMs: 10_000 })), { kind: 'not-sent', cause: 'timeout' }, String(answer));
    }
    assert.equal(play.requests.length, 0);
  } finally { await server.close(); }
});

// ---- http: what the adapter was made with is read once ------------------------------------------------------------------------
test('node http: the binding, the allow-list and the agents are each read once, at construction; the signer gets the binding checked', async () => {
  const play = scenarioServer();
  const server = await listen(play.handler);
  // Each value answers one thing to its first read and another to any later one.
  const twoFaced = (target, key, first, later) => {
    const reads = { n: 0 };
    const answer = () => { reads.n += 1; return reads.n === 1 ? first : later; };
    return new Proxy(target, {
      get: (t, k) => (k === key ? answer() : Reflect.get(t, k)),
      getOwnPropertyDescriptor: (t, k) => (k === key ? { value: answer(), writable: true, enumerable: true, configurable: true } : Reflect.getOwnPropertyDescriptor(t, k)),
    });
  };
  const binding = twoFaced({ ...BINDING }, 'generation', BINDING.generation, 'different');
  const origins = twoFaced([server.origin], '0', server.origin, 'http://contoso.invalid');
  const agent = new http.Agent();
  const agentReads = { n: 0 };
  const agents = { get http() { agentReads.n += 1; return agentReads.n === 1 ? agent : new http.Agent(); } };
  const asked = [];
  const port = createNodeHttp({ maxInFlightBytes: 100_000, allow: { dataverse: origins }, credentials: 'host', binding, agents, sign: (request) => { asked.push(request); return 'Bearer x'; } });
  try {
    assert.equal((await port.send(call(`${server.origin}/conformance/ok`))).kind, 'reply', 'the origin that was checked is the one allowed');
    assert.equal(asked[0].binding.generation, BINDING.generation, 'the signer was handed another binding than the one checked');
    assert.equal(agentReads.n, 1);
  } finally { agent.destroy(); await server.close(); }
});

// ---- http: what the adapter holds ---------------------------------------------------------------------------------------------
// The collector is exposed for this test only. Where neither --expose-gc nor the V8 flag route is available the case is skipped,
// and says so: without a forced collection it could not tell retained bytes from bytes not yet collected.
function forcedGc() {
  if (typeof global.gc === 'function') return global.gc;
  try {
    require('node:v8').setFlagsFromString('--expose-gc');
    return require('node:vm').runInNewContext('gc');
  } catch { return null; }
}

test('node http: a settled send holds none of its bytes, even while its signer is still held', async (t) => {
  const gc = forcedGc();
  if (!gc) { t.skip('needs a forced garbage collection (--expose-gc)'); return; }
  const SIZE = 8 * 1024 * 1024;
  const releases = [];
  const port = nodeHttp({ maxInFlightBytes: SIZE, allow: { dataverse: ['http://127.0.0.1:1'] }, credentials: 'host', sign: () => new Promise((resolve) => { releases.push(resolve); }) });
  const settle = async () => { for (let i = 0; i < 4; i += 1) { gc(); await wait(0); } };
  await settle();
  const before = process.memoryUsage().arrayBuffers;
  for (let i = 0; i < 4; i += 1) {
    const controller = createCancelController();
    const pending = port.send(call('http://127.0.0.1:1/x', { method: 'POST', body: new Uint8Array(SIZE), cancel: controller.signal }));
    controller.cancel();
    assert.deepEqual(await pending, { kind: 'not-sent', cause: 'cancelled' }, 'each fits the budget once the one before it was refunded');
  }
  await settle();
  const retained = process.memoryUsage().arrayBuffers - before;
  assert.ok(retained < SIZE, `the four cancelled sends still hold ${retained} bytes while their signers are held`);
  for (const release of releases) release('Bearer late');
});

test('node http: a call whose body is detached while it is taken is not-sent, and its budget is whole again', async () => {
  const play = scenarioServer();
  const server = await listen(play.handler);
  const port = nodeHttp({ maxInFlightBytes: 1000, allow: { dataverse: [server.origin] }, credentials: 'host', sign: () => 'Bearer x' });
  try {
    const body = new Uint8Array(600);
    const cancel = { isCancelled: () => false, get subscribe() { structuredClone(body.buffer, { transfer: [body.buffer] }); return () => () => {}; } };
    assert.deepEqual(await port.send(call(`${server.origin}/conformance/ok`, { method: 'POST', body, cancel })), { kind: 'not-sent', cause: 'other' });
    assert.equal((await port.send(call(`${server.origin}/conformance/ok`, { method: 'POST', body: new Uint8Array(995) }))).kind, 'reply', 'the whole budget is free: the body and the five-byte reply');
  } finally { await server.close(); }
});

test('node http: a reply is assembled in one buffer the budget counts once: a reply as large as the budget fits, with or without a length', async () => {
  const server = await listen((req, res) => {
    if (req.url === '/sized') { res.end(Buffer.alloc(1000, 1)); return; }
    // No Content-Length: chunked, in uneven pieces.
    res.writeHead(200);
    for (const n of [1, 300, 299, 400]) res.write(Buffer.alloc(n, 2));
    res.end();
  });
  const port = nodeHttp({ maxInFlightBytes: 1000, allow: { dataverse: [server.origin] }, credentials: 'host', sign: () => 'Bearer x' });
  try {
    for (const path of ['/sized', '/chunked']) {
      const outcome = await port.send(call(`${server.origin}${path}`, { maxResponseBytes: 1000 }));
      assert.equal(outcome.kind, 'reply', path);
      assert.equal(outcome.body.length, 1000, path);
      assert.equal(outcome.body.buffer.byteLength, 1000, `${path}: the body owns exactly its bytes`);
    }
    const over = await port.send(call(`${server.origin}/sized`, { maxResponseBytes: 999 }));
    assert.deepEqual([over.kind, over.cause, over.phase, over.status], ['no-answer', 'too-large', 'during-body', 200]);
  } finally { await server.close(); }
});

test('node http: a header block too large to represent is no-answer too-large during the body, with the status read and no headers', async () => {
  const server = await listen((req, res) => {
    // Node's server adds its own (Date, Connection, Keep-Alive, Content-Length) to these: they count too.
    if (req.url === '/names') for (let i = 0; i < 254; i += 1) res.setHeader(`x-h-${i}`, 'v');
    if (req.url === '/values') res.setHeader('x-r', Array.from({ length: 1025 }, () => 'a'));
    res.end('x');
  });
  const port = nodeHttp({ allow: { dataverse: [server.origin] }, credentials: 'host', sign: () => 'Bearer x' });
  try {
    for (const path of ['/names', '/values']) {
      const outcome = await port.send(call(`${server.origin}${path}`));
      assert.deepEqual(checkHttpOutcome(outcome), [], path);
      // The status line WAS read, so this is during the body and reports it; the header block could not be represented whole,
      // so no header is reported at all — never a partial set made up from the lines that fitted.
      assert.deepEqual(outcome, { kind: 'no-answer', cause: 'too-large', phase: 'during-body', status: 200 }, path);
    }
  } finally { await server.close(); }
});

// ---- http: the attempt is owned through connection acquisition -----------------------------------------------------------------
// The request and its body are handed to Node only on a connected socket, after the live deadline and cancellation check: a new
// connection whose lookup finishes late sends nothing, and a request cancelled while it waits for a socket holds nothing in Node.

test('node http: a new connection whose lookup completes after the deadline sends nothing: not-sent timeout', async () => {
  const arrivals = [];
  const server = await listen((req, res) => { arrivals.push(`${req.method} ${req.url}`); res.end('x'); });
  const port80 = new URL(server.origin).port;
  const { at, clock } = setClock(100);
  const held = {};
  // The name lookup is held after Node has assigned the request its new socket; the clock passes the deadline meanwhile, and
  // the lookup then completes before the adapter's deadline poll can notice. (Node asks with `all: true` when it may try
  // several addresses: https://nodejs.org/api/net.html#socketconnectoptions-connectlistener)
  const lookup = (hostname, options, callback) => {
    held.complete = () => (options && options.all ? callback(null, [{ address: '127.0.0.1', family: 4 }]) : callback(null, '127.0.0.1', 4));
  };
  const agent = new http.Agent({ keepAlive: false });
  const origin = `http://localhost:${port80}`;
  const port = nodeHttp({ clock, allow: { dataverse: [origin] }, credentials: 'host', sign: () => 'Bearer x', lookup, agents: { http: agent } });
  try {
    const pending = port.send(call(`${origin}/late`, { deadlineMs: 10_000 }));
    while (!held.complete) await wait(5);
    at.ms = 11_000;
    held.complete();
    const outcome = await within(pending, 2000, 'the late send');
    await wait(50);
    assert.deepEqual(arrivals, [], 'nothing reached the server after its deadline');
    assert.deepEqual(outcome, { kind: 'not-sent', cause: 'timeout' });
  } finally { agent.destroy(); await server.close(); }
});

test('node http: cancelled queued requests hold no body bytes in Node\'s own queue', async () => {
  const SIZE = 65_536;
  const arrivals = [];
  const hold = {};
  const server = await listen((req, res) => {
    req.resume();
    req.on('end', () => { arrivals.push(`${req.method} ${req.url}`); if (req.url === '/hold') hold.res = res; else res.end('b'); });
  });
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  // A budget of one body: each cancelled send is refunded, so the next one fits it again.
  const port = nodeHttp({ maxInFlightBytes: SIZE, allow: { dataverse: [server.origin] }, credentials: 'host', sign: () => 'Bearer x', agents: { http: agent } });
  // The body bytes each queued request still buffers inside Node (its outputData), the head excluded.
  const pendingBodies = () => Object.values(agent.requests).flat()
    .map((req) => (req.outputData || []).filter((entry) => typeof entry.data !== 'string').reduce((n, entry) => n + entry.data.length, 0));
  try {
    const first = port.send(call(`${server.origin}/hold`));
    while (!hold.res) await wait(5);
    for (let i = 0; i < 3; i += 1) {
      const controller = createCancelController();
      const queuedSend = port.send(call(`${server.origin}/q${i}`, { method: 'POST', body: new Uint8Array(SIZE), cancel: controller.signal }));
      while (queued(agent) <= i) await wait(5);
      assert.equal(pendingBodies().reduce((n, bytes) => n + bytes, 0), 0, 'a request waiting for a socket has handed Node no body byte');
      controller.cancel();
      assert.deepEqual(await within(queuedSend, 2000, 'a cancelled queued send'), { kind: 'not-sent', cause: 'cancelled' });
    }
    assert.equal(pendingBodies().reduce((n, bytes) => n + bytes, 0), 0, 'no cancelled request holds a body byte in Node\'s queue');
    hold.res.end('a');
    assert.equal((await first).kind, 'reply');
    await wait(50);
    assert.deepEqual(arrivals, ['GET /hold'], 'none of the cancelled requests reached the server');
  } finally { agent.destroy(); await server.close(); }
});

// ---- http: idle, bodiless answers, a cancelled body read, and the words kept beside a failure --------------------------------------

test('node http: an answer with no body is a reply whatever length it declares (HEAD, 304), judged on what it carries', async () => {
  const server = await listen((req, res) => {
    if (req.method === 'HEAD') { res.writeHead(200, { 'content-length': 5000 }); res.end(); return; }
    res.writeHead(304, { 'content-length': 5000 });
    res.end();
  });
  const port = nodeHttp({ allow: { dataverse: [server.origin] }, credentials: 'host', sign: () => 'Bearer x' });
  try {
    for (const [method, status] of [['HEAD', 200], ['GET', 304]]) {
      const outcome = await port.send(call(`${server.origin}/x`, { method, maxResponseBytes: 10 }));
      assert.deepEqual([outcome.kind, outcome.status, outcome.body.length], ['reply', status, 0], method);
    }
  } finally { await server.close(); }
});

test('node http: cancelling while the body is read ends the read and closes the socket: no-answer cancelled during the body', async () => {
  const closed = {};
  const server = await listen((req, res) => {
    res.writeHead(200, { 'content-length': 100 });
    res.write('0123456789');
    closed.socket = new Promise((resolve) => { res.socket.on('close', resolve); });
  });
  const port = nodeHttp({ allow: { dataverse: [server.origin] }, credentials: 'host', sign: () => 'Bearer x' });
  try {
    const controller = createCancelController();
    const pending = port.send(call(`${server.origin}/x`, { cancel: controller.signal }));
    while (!closed.socket) await wait(5);
    await wait(50);
    controller.cancel();
    const outcome = await within(pending, 2000, 'the cancelled read');
    assert.deepEqual(checkHttpOutcome(outcome), []);
    assert.deepEqual([outcome.kind, outcome.cause, outcome.phase, outcome.status], ['no-answer', 'cancelled', 'during-body', 200]);
    await within(closed.socket, 2000, 'the server-side socket close');
    assert.equal(failureWords(outcome), null, 'a failure the adapter decides itself carries no Node words');
  } finally { await server.close(); }
});

test('node http: each failure Node reports keeps, beside the outcome, the words and code makeRequest gives the same event', async () => {
  const server = await listen((req, res) => {
    req.resume();
    req.on('end', () => {
      if (req.url === '/silent') return;
      if (req.url === '/stall') { res.writeHead(200, { 'content-length': 10 }); res.write('ab'); return; }
      if (req.url === '/torn') { res.writeHead(200, { 'content-length': 100 }); res.write('0123456789', () => res.socket.destroy()); return; }
      if (req.url === '/hangup') { req.socket.destroy(); return; }
      res.end('ok');
    });
  });
  const gone = await listen(() => {});
  const goneOrigin = gone.origin;
  await gone.close();
  const port = nodeHttp({ allow: { dataverse: [server.origin, goneOrigin] }, credentials: 'host', sign: () => 'Bearer x' });
  try {
    const cases = [[`${goneOrigin}/refused`, 'not-sent'], [`${server.origin}/silent`, 'before-headers'], [`${server.origin}/hangup`, 'before-headers'],
      [`${server.origin}/stall`, 'during-body'], [`${server.origin}/torn`, 'during-body']];
    for (const [url, where] of cases) {
      const legacy = await makeRequest({ url, method: 'POST', body: 'B', timeout: 150 });
      const outcome = await port.send(call(url, { method: 'POST', body: bytes('B'), idleMs: 150 }));
      assert.deepEqual(checkHttpOutcome(outcome), [], url);
      assert.equal(outcome.kind === 'not-sent' ? 'not-sent' : outcome.phase, where, url);
      assert.equal(Boolean(legacy.incompleteResponse), where === 'during-body', `${url}: makeRequest saw the same phase`);
      assert.ok(typeof legacy.error === 'string' && legacy.error.length > 0, url);
      assert.deepEqual(failureWords(outcome), { message: legacy.error, ...(legacy.code ? { code: legacy.code } : {}) }, url);
      assert.ok(!JSON.stringify(outcome).includes(legacy.error), `${url}: the words are never inside the outcome`);
    }
    const reply = await port.send(call(`${server.origin}/ok`));
    assert.equal(reply.kind, 'reply');
    assert.equal(failureWords(reply), null);
    assert.equal(failureWords({ kind: 'no-answer', cause: 'reset', phase: 'before-headers' }), null, 'only an outcome the adapter answered has words');
  } finally { await server.close(); }
});

test('node http: an honoured idleMs ends a stalled body as no-answer timeout during the body, before a far deadline', async () => {
  const server = await listen((req, res) => { res.writeHead(200, { 'content-length': 10 }); res.write('ab'); });
  const port = nodeHttp({ allow: { dataverse: [server.origin] }, credentials: 'host', sign: () => 'Bearer x' });
  try {
    assert.equal(port.idleTimeout, true);
    const started = Date.now();
    const outcome = await within(port.send(call(`${server.origin}/x`, { idleMs: 100, deadlineMs: Date.now() + 60_000 })), 5000, 'the idle stall');
    assert.deepEqual([outcome.kind, outcome.cause, outcome.phase, outcome.status], ['no-answer', 'timeout', 'during-body', 200]);
    assert.ok(Date.now() - started < 5000);
  } finally { await server.close(); }
});

// ---- cancel: the AbortSignal bridge --------------------------------------------------------------------------------------------
test('node cancel: an AbortSignal listener registered earlier cannot keep the port\'s subscriber from being told, and unsubscribe disposes', () => {
  const controller = new AbortController();
  controller.signal.addEventListener('abort', (event) => event.stopImmediatePropagation());
  const signal = cancelFromAbortSignal(controller.signal);
  const told = [];
  signal.subscribe(() => told.push('kept'));
  const unsubscribe = signal.subscribe(() => told.push('disposed'));
  unsubscribe();
  controller.abort();
  assert.equal(signal.isCancelled(), true);
  assert.deepEqual(told, ['kept']);
});

test('node clock: sleep refuses a call that breaks the contract, and a huge sleep is cancellable', async () => {
  const clock = createNodeClock();
  const cancel = createNodeCancel();
  await assert.rejects(clock.sleep(-1, { cancel: cancel.signal }), TypeError);
  await assert.rejects(clock.sleep(10, {}), TypeError);
  const sleeping = clock.sleep(10 * 2 ** 31, { cancel: cancel.signal });
  cancel.cancel();
  assert.deepEqual(await sleeping, { kind: 'cancelled' });
});

// ---- http: a protocol switch is no answer this port can carry -------------------------------------------------------------------
// A 101 that switches protocols (Upgrade) hands the connection to whoever listens for 'upgrade'; with nobody listening Node
// destroys the socket and the request emits neither 'response' nor 'error', so a send waited for its deadline. It settles at once
// as no-answer during the body — a status line was read — keeping the status and headers it read; the connection is never reused.
function rawSocketServer(answer) {
  const net = require('node:net');
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.once('data', () => answer(socket));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    origin: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((done) => { for (const s of sockets) s.destroy(); server.close(done); }),
  })));
}

test('node http: a 101 switching protocols settles at once as no-answer during the body, with the status and headers read', async () => {
  for (const close of [true, false]) {
    const server = await rawSocketServer((socket) => {
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
      if (close) socket.end();
    });
    const port = nodeHttp({ allow: { dataverse: [server.origin] }, credentials: 'host', sign: () => 'Bearer x' });
    try {
      // No stopwatch: how soon the server was scheduled to write its 101 is not the client's doing. The watchdog only catches a
      // send that hangs on to its idle (30 s) or deadline (60 s) fallback, with room to spare for a slow, loaded runner.
      const outcome = await within(port.send(call(`${server.origin}/x`, { method: 'POST', body: new Uint8Array([123, 125]), deadlineMs: Date.now() + 60_000, idleMs: 30_000 })), 15_000, `101, closed ${close}`);
      assert.deepEqual(checkHttpOutcome(outcome), []);
      assert.deepEqual({ ...outcome, headers: { ...outcome.headers } }, { kind: 'no-answer', cause: 'other', phase: 'during-body', status: 101, headers: { upgrade: ['websocket'], connection: ['Upgrade'] } });
    } finally { await server.close(); }
  }
});

test('node http: a request whose connection closes with no answer and no error from Node settles at once, not at its deadline', async () => {
  // Node can end a request with only 'close' (a socket it destroyed itself). Simulated on the request the adapter made: the socket
  // goes away without a word once the request was handed over.
  const server = await rawSocketServer(() => {});
  const realRequest = http.request;
  http.request = function patched(...args) {
    const req = realRequest.apply(this, args);
    req.on('finish', () => setImmediate(() => { req.emit = ((emit) => (name, ...rest) => (name === 'error' ? false : emit.call(req, name, ...rest)))(req.emit); req.destroy(); }));
    return req;
  };
  const port = nodeHttp({ allow: { dataverse: [server.origin] }, credentials: 'host', sign: () => 'Bearer x' });
  try {
    const outcome = await within(port.send(call(`${server.origin}/x`, { deadlineMs: Date.now() + 60_000 })), 2000, 'close only');
    assert.deepEqual(outcome, { kind: 'no-answer', cause: 'reset', phase: 'before-headers' });
  } finally { http.request = realRequest; await server.close(); }
});
// ---- http: what a settled send keeps, and what its reply allocates ------------------------------------------------------------

test('node http: a queued send that is cancelled or times out holds none of its body while the agent has not drained', async (t) => {
  const gc = forcedGc();
  if (!gc) { t.skip('needs a forced garbage collection (--expose-gc)'); return; }
  const SIZE = 8 * 1024 * 1024;
  const hold = {};
  const server = await listen((req, res) => { req.resume(); req.on('end', () => { if (req.url === '/hold') hold.res = res; else res.end('b'); }); });
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const { at, clock } = setClock(0);
  const port = nodeHttp({ clock, maxInFlightBytes: 4 * SIZE, allow: { dataverse: [server.origin] }, credentials: 'host', sign: () => 'Bearer x', agents: { http: agent } });
  const settle = async () => { for (let i = 0; i < 4; i += 1) { gc(); await wait(0); } };
  try {
    const first = port.send(call(`${server.origin}/hold`, { deadlineMs: 1e12 }));
    while (!hold.res) await wait(5);
    await settle();
    const before = process.memoryUsage().arrayBuffers;
    const controller = createCancelController();
    const cancelled = port.send(call(`${server.origin}/c`, { method: 'POST', body: new Uint8Array(SIZE), cancel: controller.signal, deadlineMs: 1e12 }));
    const timed = port.send(call(`${server.origin}/t`, { method: 'POST', body: new Uint8Array(SIZE), deadlineMs: 1000 }));
    while (queued(agent) < 2) await wait(5);
    controller.cancel();
    at.ms = 2000;
    assert.deepEqual(await within(cancelled, 2000, 'the cancelled queued send'), { kind: 'not-sent', cause: 'cancelled' });
    assert.deepEqual(await within(timed, 2000, 'the queued send past its deadline'), { kind: 'not-sent', cause: 'timeout' });
    await settle();
    const retained = process.memoryUsage().arrayBuffers - before;
    assert.ok(retained < SIZE, `two settled queued sends still hold ${retained} bytes while the agent has not drained`);
    hold.res.end('a');
    assert.equal((await first).kind, 'reply');
  } finally { agent.destroy(); await server.close(); }
});

test('node http: a reply\'s buffer grows with the bytes received, never sized up front from its Content-Length', async () => {
  // A declared length far beyond what arrives, within maxResponseBytes but beyond the byte budget: sized from the declaration
  // the reply would be refused (or allocated) at once; grown from what arrives, the cut-off is the reset it is.
  const server = await rawSocketServer((socket) => {
    socket.write('HTTP/1.1 200 OK\r\nContent-Length: 50000000\r\n\r\n0123456789');
    setTimeout(() => socket.destroy(), 50);
  });
  const port = nodeHttp({ maxInFlightBytes: 1_000_000, allow: { dataverse: [server.origin] }, credentials: 'host', sign: () => 'Bearer x' });
  try {
    const outcome = await within(port.send(call(`${server.origin}/x`, { maxResponseBytes: 100_000_000 })), 2000, 'the cut-off reply');
    assert.deepEqual([outcome.kind, outcome.cause, outcome.phase, outcome.status], ['no-answer', 'reset', 'during-body', 200]);
  } finally { await server.close(); }
});
// ---- http: inactivity — when the idle timer runs, what resets it, and what an absent idleMs means -------------------------------

test('node http: an absent idleMs is no inactivity bound at all: an agent\'s own socket timeout does not end a quiet request, fresh or reused', async () => {
  // The older socket passed `timeout: 0` for a caller's disabled timeout, which turned off the agent's own timer too (Node's
  // global agent has one: 5 s). A send without idleMs must wait on in the same way, bounded by its deadline alone.
  const server = await listen((req, res) => { setTimeout(() => res.end('late'), 190); });
  const agent = new http.Agent({ keepAlive: true, timeout: 60 });
  const port = nodeHttp({ allow: { dataverse: [server.origin] }, credentials: 'host', sign: () => 'Bearer x', agents: { http: agent } });
  try {
    for (const which of ['fresh', 'reused']) {
      const outcome = await port.send(call(`${server.origin}/quiet`));
      assert.deepEqual([outcome.kind, outcome.status], ['reply', 200], which);
    }
  } finally { agent.destroy(); await server.close(); }
});

test('node http: time waiting for a socket is not inactivity: the idle timer starts when the request is given its connection', async () => {
  const hold = {};
  const server = await listen((req, res) => { if (req.url === '/hold') { hold.res = res; return; } res.end('b'); });
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const port = nodeHttp({ allow: { dataverse: [server.origin] }, credentials: 'host', sign: () => 'Bearer x', agents: { http: agent } });
  try {
    const first = port.send(call(`${server.origin}/hold`));
    while (!hold.res) await wait(5);
    const second = port.send(call(`${server.origin}/queued`, { idleMs: 100 }));
    await wait(300);
    hold.res.end('a');
    assert.equal((await first).kind, 'reply');
    assert.deepEqual([(await second).kind, (await second).status], ['reply', 200], 'three idle bounds spent in the queue ended nothing');
  } finally { agent.destroy(); await server.close(); }
});

test('node http: progress either way resets the idle timer: a slow steady upload and a slow steady reply outlast idleMs', async () => {
  // Reading from a receive buffer need not move the client's write queue. Instead cork each client write and release it after
  // 40 ms and after the preceding bytes reached the server's request handler. A one-byte writable high-water mark lets Node
  // supply the real backpressure and drain. TLS over paired in-memory streams keeps Node's real socket timer without a kernel
  // buffer between the peers. A failure's last events look like: +81ms client-write bytes=131072 queue=65536.
  const idleMs = 250;
  const gapMs = 40;
  const size = 1024 * 1024;
  const { key, cert } = makeTestCertificate();
  await unlessPaused(idleMs - gapMs, async () => {
    const { once } = require('node:events');
    const { duplexPair } = require('node:stream');
    const { connect } = require('node:tls');
    const [wire, peer] = duplexPair();
    const events = [];
    const zero = performance.now();
    let queued = 0;
    let received = 0;
    let turn = null;
    let timer;
    const sink = https.createServer({ key, cert }, (req, res) => {
      req.on('data', (chunk) => {
        received += chunk.length;
        mark('server-data', received);
        release();
      });
      req.on('end', () => {
        mark('server-end', received);
        res.end(String(received));
      });
    });
    sink.emit('connection', peer);
    const socket = connect({ socket: wire, servername: 'localhost', ca: cert, highWaterMark: 1 });
    function mark(event, bytes) {
      if (events.length === 24) events.shift();
      events.push(`+${Math.round(performance.now() - zero)}ms ${event} bytes=${bytes} queue=${socket.writableLength}`);
    }
    function release() {
      if (!turn?.ready || received < turn.after || socket.destroyed) return;
      turn = null;
      mark('client-write', queued);
      socket.uncork();
    }
    socket.on('drain', () => mark('client-drain', queued));
    socket.on('timeout', () => mark('socket-timeout', queued));
    const agent = new http.Agent();
    agent.createConnection = () => socket;
    const addRequest = agent.addRequest;
    agent.addRequest = function add(req, ...options) {
      // Some Node versions emit a request drain after socket assignment when the request's own buffer is empty, even
      // while the corked socket still holds bytes. Delay that signal until the actual socket drains.
      const emit = req.emit;
      let deferredDrain = false;
      req.emit = function pacedDrain(event, ...args) {
        if (event === 'drain') {
          if (deferredDrain) return true;
          if (socket.writableLength !== 0) {
            deferredDrain = true;
            socket.once('drain', () => {
              deferredDrain = false;
              emit.call(this, event, ...args);
            });
            return true;
          }
        }
        return emit.call(this, event, ...args);
      };
      const write = req.write;
      req.write = function paced(chunk, ...args) {
        turn = { after: queued, ready: false };
        queued += chunk.length;
        socket.cork();
        const accepted = write.call(this, chunk, ...args);
        mark('client-queued', queued);
        timer = setTimeout(() => { turn.ready = true; release(); }, gapMs);
        return accepted;
      };
      return addRequest.call(this, req, ...options);
    };
    try {
      await once(socket, 'secureConnect');
      const origin = 'http://127.0.0.1';
      const port = nodeHttp({ allow: { dataverse: [origin] }, credentials: 'host', sign: () => 'Bearer x', agents: { http: agent } });
      const started = performance.now();
      const up = await port.send(call(`${origin}/upload`, { method: 'POST', body: new Uint8Array(size), idleMs }));
      const timeline = events.join('\n');
      assert.equal(up.kind, 'reply', `the upload ended as ${JSON.stringify(up)}\n${timeline}`);
      assert.deepEqual([up.status, Buffer.from(up.body).toString()], [200, String(size)], `the upload was not read in full\n${timeline}`);
      assert.ok(performance.now() - started > 2 * idleMs, `the upload must last more than twice idleMs\n${timeline}`);
    } finally {
      clearTimeout(timer);
      agent.destroy();
      socket.destroy();
      wire.destroy();
      peer.destroy();
      sink.close();
    }
  });
  const server = await listen((req, res) => drip(res, false));
  const port = nodeHttp({ maxInFlightBytes: 64 * 1024 * 1024, allow: { dataverse: [server.origin] }, credentials: 'host', sign: () => 'Bearer x' });
  try {
    await unlessPaused(TRICKLE.idleMs - TRICKLE.gapMs, async () => {
      const started = Date.now();
      const down = await port.send(call(`${server.origin}/download`, { idleMs: TRICKLE.idleMs }));
      assert.equal(down.kind, 'reply', `the download ended as ${JSON.stringify(down)}`);
      assert.deepEqual([down.status, Buffer.from(down.body).toString()], [200, 'x'.repeat(TRICKLE.bytes)]);
      assert.ok(Date.now() - started > TRICKLE.idleMs, 'the download outlasted idleMs, or it proves nothing');
    });
  } finally { await server.close(); }
});

// ---- http: a large body handed over in pieces — an early answer, and the deadline and cancellation between pieces --------------

test('node http: a peer that stops reading an upload is inactive once the connection\'s buffers are full: an honoured idleMs ends it as no-answer timeout', async () => {
  const SIZE = 32 * 1024 * 1024;
  const server = await listen((req) => { req.pause(); });
  const port = nodeHttp({ maxInFlightBytes: 2 * SIZE, allow: { dataverse: [server.origin] }, credentials: 'host', sign: () => 'Bearer x' });
  try {
    const outcome = await within(port.send(call(`${server.origin}/upload`, { method: 'POST', body: new Uint8Array(SIZE), idleMs: 250 })), 5000, 'the stalled upload');
    assert.deepEqual([outcome.kind, outcome.cause, outcome.phase], ['no-answer', 'timeout', 'before-headers']);
  } finally { await server.close(); }
});

// A raw keep-alive server that answers each request as soon as its head has arrived (413 to a POST, 200 'ok' to anything else)
// and then reads the request's Content-Length bytes before the next head, counting them per connection.
function earlyAnswerServer() {
  const net = require('node:net');
  const connections = [];
  const sockets = new Set();
  const server = net.createServer((socket) => {
    const seen = { heads: [], bodyBytes: 0, closed: false };
    connections.push(seen);
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => { seen.closed = true; sockets.delete(socket); });
    let buffered = Buffer.alloc(0);
    let remaining = 0;
    socket.on('data', (data) => {
      buffered = Buffer.concat([buffered, data]);
      for (;;) {
        if (remaining > 0) {
          const take = Math.min(remaining, buffered.length);
          remaining -= take;
          seen.bodyBytes += take;
          buffered = buffered.subarray(take);
          if (remaining > 0 || buffered.length === 0) return;
        }
        const end = buffered.indexOf('\r\n\r\n');
        if (end < 0) return;
        const head = buffered.subarray(0, end).toString('latin1');
        buffered = buffered.subarray(end + 4);
        seen.heads.push(head.split('\r\n')[0]);
        const length = /\r\ncontent-length: *(\d+)/i.exec(head);
        remaining = length ? Number(length[1]) : 0;
        socket.write(head.startsWith('POST ') ? 'HTTP/1.1 413 Payload Too Large\r\nContent-Length: 0\r\n\r\n' : 'HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok');
      }
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    origin: `http://127.0.0.1:${server.address().port}`,
    connections,
    close: () => new Promise((done) => { for (const s of sockets) s.destroy(); server.close(done); }),
  })));
}

test('node http: a final answer that arrives while a large body is still handed over is the reply; the unfinished upload is retired, never pooled, so the next request goes out', async () => {
  const SIZE = 16 * 1024 * 1024;
  const server = await earlyAnswerServer();
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const port = nodeHttp({ maxInFlightBytes: 2 * SIZE, allow: { dataverse: [server.origin] }, credentials: 'host', sign: () => 'Bearer x', agents: { http: agent } });
  try {
    const early = await within(port.send(call(`${server.origin}/upload`, { method: 'POST', body: new Uint8Array(SIZE) })), 5000, 'the early answer');
    assert.deepEqual([early.kind, early.status], ['reply', 413]);
    const next = await within(port.send(call(`${server.origin}/next`)), 2000, 'the request after the early answer');
    assert.deepEqual([next.kind, next.status, Buffer.from(next.body).toString()], ['reply', 200, 'ok']);
    // The connection the upload was cut off on is closed (a peer that read a part of a body cannot read a next request on it),
    // and the next request went out on a connection of its own.
    assert.equal(server.connections.length, 2, JSON.stringify(server.connections.map((c) => c.heads)));
    assert.ok(server.connections[0].bodyBytes < SIZE, 'the unfinished upload was not written out after the answer');
    assert.deepEqual(server.connections[1].heads, ['GET /next HTTP/1.1']);
    await wait(50);
    assert.equal(server.connections[0].closed, true);
  } finally { agent.destroy(); await server.close(); }
});

test('node http: the deadline and cancellation are checked each time a large body\'s hand-over resumes: nothing is written after either', async () => {
  const SIZE = 32 * 1024 * 1024;
  for (const stop of ['deadline', 'cancel']) {
    const { at, clock } = setClock(0);
    const controller = createCancelController();
    const state = { stopped: false, after: 0 };
    const server = await listen((req, res) => {
      req.once('data', () => {
        // The moment the attempt runs out of time (or is cancelled), while pieces of the body are still to be handed over; the
        // server then stops reading for a while, so the adapter waits for 'drain' before it would hand over the next piece.
        state.stopped = true;
        if (stop === 'deadline') at.ms = 2000; else controller.cancel();
        req.pause();
        setTimeout(() => req.resume(), 200);
      });
      req.on('end', () => res.end('late'));
    });
    const realRequest = http.request;
    http.request = function counted(...args) {
      const req = realRequest.apply(this, args);
      for (const method of ['write', 'end']) {
        const original = req[method];
        req[method] = function (...rest) { if (state.stopped) state.after += 1; return original.apply(this, rest); };
      }
      return req;
    };
    const port = nodeHttp({ clock, maxInFlightBytes: 2 * SIZE, allow: { dataverse: [server.origin] }, credentials: 'host', sign: () => 'Bearer x' });
    try {
      const outcome = await within(port.send(call(`${server.origin}/upload`, { method: 'POST', body: new Uint8Array(SIZE), deadlineMs: 1000, cancel: controller.signal })), 5000, stop);
      assert.deepEqual([outcome.kind, outcome.cause], ['no-answer', stop === 'deadline' ? 'timeout' : 'cancelled'], stop);
      assert.equal(state.after, 0, `${stop}: pieces handed over after it`);
    } finally { http.request = realRequest; await server.close(); }
  }
});
// ---- http: what every way a send can end leaves held -----------------------------------------------------------------------------
// A cancel signal that counts the subscriptions a send still holds: subscribed and not yet unsubscribed.
function countedCancel() {
  const controller = createCancelController();
  const counts = { live: 0 };
  const signal = {
    isCancelled: () => controller.signal.isCancelled(),
    subscribe: (listener) => {
      const unsubscribe = controller.signal.subscribe(listener);
      counts.live += 1;
      let held = true;
      return () => { if (held) { held = false; counts.live -= 1; } return unsubscribe(); };
    },
  };
  return { signal, cancel: () => controller.cancel(), counts };
}

// A loopback server that answers each request by the last segment of its path: 'ok' (200, once the body is read), 'early' (413 as
// soon as the head is read), 'switch' (101 with Upgrade), 'reset' (the connection destroyed) and 'silent' (nothing at all).
function pathServer() {
  const net = require('node:net');
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    let buffered = Buffer.alloc(0);
    let remaining = 0;
    let afterBody = null;
    socket.on('data', (data) => {
      buffered = Buffer.concat([buffered, data]);
      for (;;) {
        if (remaining > 0) {
          const take = Math.min(remaining, buffered.length);
          remaining -= take;
          buffered = buffered.subarray(take);
          if (remaining > 0) return;
          if (afterBody) { socket.write(afterBody); afterBody = null; }
        }
        const end = buffered.indexOf('\r\n\r\n');
        if (end < 0) return;
        const head = buffered.subarray(0, end).toString('latin1');
        buffered = buffered.subarray(end + 4);
        const length = /\r\ncontent-length: *(\d+)/i.exec(head);
        remaining = length ? Number(length[1]) : 0;
        const name = /^\w+ \S*\/(\w+)/.exec(head)[1];
        if (name === 'reset') { socket.destroy(); return; }
        if (name === 'switch') { socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'); return; }
        if (name === 'early') socket.write('HTTP/1.1 413 Payload Too Large\r\nContent-Length: 0\r\n\r\n');
        if (name === 'ok') {
          const answer = 'HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok';
          if (remaining === 0) socket.write(answer); else afterBody = answer;
        }
      }
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    origin: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((done) => { for (const s of sockets) s.destroy(); server.close(done); }),
  })));
}

// Node ends the next request made with 'close' alone (a socket it destroyed itself): simulated as in the case above, the socket
// going away without a word once the request was handed over. The patch undoes itself on that request, which the adapter makes
// only after its signer answers, so it is in place until then.
function closingOnly(run) {
  const realRequest = http.request;
  http.request = function patched(...args) {
    http.request = realRequest;
    const req = realRequest.apply(this, args);
    req.on('finish', () => setImmediate(() => { req.emit = ((emit) => (name, ...rest) => (name === 'error' ? false : emit.call(req, name, ...rest)))(req.emit); req.destroy(); }));
    return req;
  };
  return run();
}

for (const asNodeRequestClient of [false, true]) {
  test(`node http (${asNodeRequestClient ? 'as Node\'s request client' : 'hosted'}): every way a send ends gives back its whole byte reservation and its cancel subscription`, { timeout: 60_000 }, async () => {
    const BUDGET = 2 * 1024 * 1024;
    const server = await pathServer();
    const agent = new http.Agent({ keepAlive: true });
    const port = nodeHttp({ maxInFlightBytes: BUDGET, allow: { dataverse: [server.origin] }, credentials: 'host', sign: () => 'Bearer x', agents: { http: agent }, asNodeRequestClient });
    const body = (size) => new Uint8Array(size);
    // [path, how it ends, the call's own overrides, what it settles as]
    const paths = [
      ['success', 'ok', {}, 'reply'],
      // Counted from its own send: the cases before it can take longer than that on a slow machine, and a deadline that is over is not sent at all.
      ['deadline', 'silent', { get deadlineMs() { return Date.now() + 300; } }, 'no-answer timeout'],
      ['idle', 'silent', { idleMs: 200 }, 'no-answer timeout'],
      ['cancel', 'silent', {}, 'no-answer cancelled'],
      ['socket error', 'reset', {}, 'no-answer reset'],
      ['early reply', 'early', { body: body(1024 * 1024) }, 'reply'],
      ['protocol switch', 'switch', {}, 'no-answer other'],
      ['request-only close', 'silent', {}, 'no-answer reset'],
    ];
    try {
      for (const [label, name, overrides, settles] of paths) {
        const watched = countedCancel();
        const sending = () => port.send(call(`${server.origin}/x/${name}`, { method: 'POST', body: body(100_000), deadlineMs: Date.now() + 20_000, cancel: watched.signal, ...overrides }));
        const pending = label === 'request-only close' ? closingOnly(sending) : sending();
        if (label === 'cancel') setTimeout(() => watched.cancel(), 100);
        const outcome = await within(pending, 5000, label);
        assert.equal(outcome.kind === 'reply' ? 'reply' : `${outcome.kind} ${outcome.cause}`, settles, label);
        // Marked as Node's request client never settled it only in that mode, and only for those two ends.
        assert.equal(leftUnsettledByNode(outcome), asNodeRequestClient && ['protocol switch', 'request-only close'].includes(label), label);
        assert.equal(watched.counts.live, 0, `${label}: a cancel subscription is still held`);
        // The whole budget is free again: a body as large as all of it is taken, and refused only for its URL.
        const probe = await port.send(call('http://127.0.0.1:1/probe', { method: 'POST', body: body(BUDGET) }));
        assert.deepEqual(probe, { kind: 'not-sent', cause: 'refused-url' }, `${label}: bytes still reserved`);
      }
    } finally { agent.destroy(); await server.close(); }
  });
}

// The command line's socket keeps the older socket's pending request on a protocol switch, or on an end Node reports by 'close'
// alone — but only after the port has settled the attempt and given back what it held, so the next request on the same live
// transport goes out (it was refused as too large while the first still held its reservation).
test('the command line\'s socket: a protocol switch or a close with no answer leaves the request pending as before, and the next POST goes out', { timeout: 30_000 }, async () => {
  const server = await pathServer();
  const agent = new http.Agent({ keepAlive: true });
  const watched = countedCancel();
  const BODY = 'x'.repeat(40_000);
  const transport = nodeTransport(server.origin, { agents: { http: agent }, maxInFlightBytes: 64 * 1024, cancel: watched.signal });
  const post = (name) => transport.request({ url: `${server.origin}/x/${name}`, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: BODY });
  try {
    for (const end of ['protocol switch', 'request-only close']) {
      const first = end === 'protocol switch' ? post('switch') : closingOnly(() => post('silent'));
      const state = await Promise.race([first.then(() => 'settled', () => 'settled'), wait(500).then(() => 'pending')]);
      assert.equal(state, 'pending', end);
      assert.equal(watched.counts.live, 0, `${end}: a cancel subscription is still held`);
      const next = await within(post('ok'), 5000, `the POST after the ${end}`);
      assert.deepEqual([next.statusCode, next.body, next.error], [200, 'ok', undefined], end);
    }
  } finally { agent.destroy(); await server.close(); }
});

// The Node promotion codec (zlib and crypto) the promotion planner hands the SDK (scripts/plan-app-promotion.js).
registerPromotionCodecConformance('node promotionCodec (zlib and crypto)', async () => ({ port: NODE_CODEC }));
