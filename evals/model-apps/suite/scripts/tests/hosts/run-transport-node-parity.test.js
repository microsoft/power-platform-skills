'use strict'; // @test area=hosts layer=recorded kind=behaviour
// The run's Dataverse transport (engine/transport/run-transport.js), as app.read composes it today (engine/native-views.js: the
// host's http port, no answer limits of its own, the invocation's maxResponseBytes, the run's default throttle budget), held against
// the transport the command line's download sends through today (download-model-app.js makeDownloadSdk: host/sdk-http-client.js
// createAzHttpClient over host/node-transport.js nodeTransport), on the same answers from a real loopback socket. The run side's
// http port is the Node host's adapter (host/node/http.js createNodeHttp), so what differs is the composition, not the socket.
//
// Each case is either answered ALIKE — the same answer or error (status, body, header names, error name, code and words), the same
// waits and the same number of sends — or it is one of DIFFERENCES, pinned on both sides with what causes it, so a new difference
// fails here and a settled one must be removed from the table. The DIFFERENCES are those of the run as a HOSTING host composes it
// (no reading of an older socket). The download's command line runs the run as host/app-read-download.js composes it — the
// command line's own port and byte limit, and the reading of its socket (node-transport.js NODE_SOCKET_READING) — and the last
// tests hold THAT composition to the older transport with no difference at all, a timeout included.
// The socket itself — bytes on the wire, header merging, failure words — is compared in transport-wire-parity.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { nodeTransport, nodeEngineHttp, NODE_SOCKET_READING, LOCAL_MAX_BYTES } = require('../../../../../../plugins/model-apps/scripts/host/node-transport.js');
const { createNodeHttp } = require('../../../../../../plugins/model-apps/scripts/host/node/http.js');
const { createNodeUrl } = require('../../../../../../plugins/model-apps/scripts/host/node/url.js');
const { createRunTransport } = require('../../../../../../plugins/model-apps/engine/transport/run-transport.js');
const { createCancelController } = require('../../../../../../plugins/model-apps/engine/ports/cancel.js');
const { dataverseOrigin } = require('../../../../../../plugins/model-apps/engine/contract/dataverse-origin.js');
const { createGateRun } = require('../../../../../../plugins/model-apps/engine/gates/gate-run.js');
const { READ_SESSION_SETTINGS } = require('../../../../../../plugins/model-apps/engine/transport/read-policy.js');

const ORG = 'https://contoso.crm.dynamics.com';
const ROWS = `${ORG}/api/data/v9.2/accounts?$select=name`;
const FILE = `${ORG}/api/data/v9.2/uxagentprojectfiles(00000000-0000-0000-0000-000000000001)/filecontent/$value`;
const TOKEN = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.run-transport-parity-sentinel';
// One fixed instant for both clocks, so a Retry-After date is the same wait on both, and both jitters read 0.5.
const NOW = Date.UTC(2031, 4, 6, 8, 0, 0);
const HALF = Uint8Array.of(0x80, 0, 0, 0);
const MAX_RESPONSE_BYTES = 1_000_000;

// An HTTP/1.1 answer: status line, the given header lines, a Content-Length, the body.
const reply = (status, headers, body = '') => {
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body);
  return Buffer.concat([Buffer.from(`HTTP/1.1 ${status} X\r\n${headers.map((h) => `${h}\r\n`).join('')}Content-Length: ${bytes.length}\r\n\r\n`, 'latin1'), bytes]);
};
const OK = reply(200, ['Content-Type: application/json'], '{"value":[1]}');

// A loopback server answering its n-th request (GETs, no body) with `replies[n]`, the last one again after the list; 'destroy'
// closes the connection unanswered, 'stall' never answers.
async function server(replies) {
  let count = 0;
  const sockets = new Set();
  const listener = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    let buffered = '';
    socket.on('data', (data) => {
      buffered += data.toString('latin1');
      while (buffered.includes('\r\n\r\n')) {
        buffered = buffered.slice(buffered.indexOf('\r\n\r\n') + 4);
        const answer = replies[Math.min(count, replies.length - 1)];
        count += 1;
        if (answer === 'destroy') { socket.destroy(); return; }
        if (answer === 'stall') continue;
        socket.write(answer);
      }
    });
  });
  await new Promise((resolve) => { listener.listen(0, '127.0.0.1', resolve); });
  return {
    origin: `http://127.0.0.1:${listener.address().port}`, count: () => count,
    close: () => new Promise((resolve) => { for (const s of sockets) s.destroy(); listener.close(resolve); }),
  };
}

// What a call came to, as plain data: the answer (status, the body's type and content, the header names) or the error's own fields.
function outcome(settled) {
  if (settled.error) {
    const e = settled.error;
    return { error: { name: e.name, ...(e.code !== undefined ? { code: e.code } : {}), message: String(e.message) } };
  }
  const { status, headers, body } = settled.answer;
  return {
    status,
    bodyType: body === undefined || body === null ? String(body) : body.constructor.name,
    body: body instanceof Uint8Array ? Buffer.from(body).toString('hex') : typeof body === 'string' ? body : JSON.stringify(body),
    headers: Object.keys(headers || {}).sort(),
  };
}
const settle = (promise) => promise.then((answer) => ({ answer }), (error) => ({ error }));

// The command line's download transport over the loopback origin; `events` records each wait in order.
async function viaCommandLine(origin, call, { token = TOKEN, lookup, idleMs } = {}) {
  const events = [];
  const socket = nodeTransport(origin, lookup ? { lookup } : {});
  const client = createAzHttpClient(ORG, {
    getToken: () => token, request: (opts) => socket.request({ ...opts, url: opts.url.replace(ORG, origin), ...(idleMs ? { timeout: idleMs } : {}) }),
    now: () => NOW, random: () => 0.5, sleep: async (ms) => { events.push(['sleep', ms]); },
  });
  return { outcome: outcome(await settle(call(client))), events };
}

// The run transport app.read composes, over the Node host's http adapter allow-listing the loopback origin; `events` records each
// wait and each line of the run's throttle budget, in order. `local`: composed as the download's host composes it
// (host/app-read-download.js) — the command line's own port (nodeEngineHttp), its byte limit and the reading of its socket — and its
// session opened as the download's is: gated, with app.read's settings on the local profile (read-policy.js SESSION_SETTINGS), which
// make it wait a throttle out outside the run's budget.
async function viaRun(origin, call, { token = TOKEN, lookup, local = false, idleMs } = {}) {
  const events = [];
  const unsigned = { identity: () => null, read: () => ({ token: null }) };
  const base = local
    ? nodeEngineHttp(origin, unsigned, lookup ? { lookup } : {})
    : createNodeHttp({ credentials: 'engine', tokens: unsigned, allow: { dataverse: [origin] }, maxInFlightBytes: 10_000_000, ...(lookup ? { lookup } : {}) });
  const http = { ...base, send: (request, ...rest) => base.send({ ...request, url: request.url.replace(ORG, origin), ...(idleMs ? { idleMs } : {}) }, ...rest) };
  const transport = createRunTransport({
    http, clock: { now: () => NOW, sleep: async (ms) => { events.push(['sleep', ms]); } }, entropy: { bytes: (n) => HALF.slice(0, n) },
    url: createNodeUrl(), cancel: createCancelController().signal, getToken: () => token, dataverseOrigin, target: ORG,
    makeError: (code, message) => Object.assign(new Error(message), { code }), deadlineMs: NOW + 600_000,
    maxResponseBytes: local ? LOCAL_MAX_BYTES : MAX_RESPONSE_BYTES,
    ...(local ? { reading: NODE_SOCKET_READING } : {}),
    warn: (line) => events.push(['warn', line]),
  });
  const gateRun = local ? createGateRun({ issue: transport.claimGateIssuer() }) : null;
  const session = local
    ? transport.openSession({ admitSend: () => {}, report: () => {}, gate: gateRun.connection('dataverse') }, READ_SESSION_SETTINGS['app.read'].local)
    : transport.openSession({ admitSend: () => {}, report: () => {} });
  const client = local ? gateRun.views({ clients: { dataverse: session.client } }).dataverse : session.client;
  try {
    return { outcome: outcome(await settle(call(client))), events };
  } finally {
    await session.close();
  }
}

const get = (client) => client.get(ROWS);
const date = (ms) => new Date(ms).toUTCString();
const rowsAnswer = { status: 200, bodyType: 'Object', body: '{"value":[1]}', headers: ['content-length', 'content-type'] };
const sleeps = (events) => events.filter(([kind]) => kind === 'sleep').map(([, ms]) => ms);
const asctime = 'Tue May  6 08:00:20 2031';

// The cases, each a list of answers to one GET.
const CASES = {
  'rows': [OK],
  'a throttle, Retry-After in seconds': [reply(429, ['Retry-After: 7']), OK],
  'a throttle, Retry-After in seconds with spaces': [reply(429, ['Retry-After:  7 ']), OK],
  'a throttle, Retry-After not a whole number': [reply(429, ['Retry-After: 7.5']), OK],
  'a throttle, Retry-After negative': [reply(429, ['Retry-After: -3']), OK],
  'a throttle, Retry-After not a time': [reply(429, ['Retry-After: soon']), OK],
  'unavailable, Retry-After an HTTP date ahead': [reply(503, [`Retry-After: ${date(NOW + 30_000)}`]), OK],
  'a throttle, Retry-After an HTTP date past': [reply(429, [`Retry-After: ${date(NOW - 30_000)}`]), OK],
  'unavailable every time': [reply(503, [])],
  'a throttle every time': [reply(429, ['Retry-After: 1'])],
  'an OData error': [reply(400, ['Content-Type: application/json'], '{"error":{"code":"0x80040217","message":"Entity not found"}}')],
  'a text error': [reply(404, ['Content-Type: text/plain'], 'nope')],
  'a 401, then rows': [reply(401, ['WWW-Authenticate: Bearer']), OK],
  'rows naming the token': [reply(200, ['Content-Type: application/json'], `{"t":"${TOKEN}"}`)],
  // The differences below.
  'a throttle asking more than a run waits': [reply(429, ['Retry-After: 99999']), OK],
  'a throttle, Retry-After a date that is not a day': [reply(429, ['Retry-After: Tue, 31 Jun 2031 08:00:20 GMT']), OK],
  'a throttle, Retry-After an asctime date': [reply(429, [`Retry-After: ${asctime}`]), OK],
  'a throttle, Retry-After twice with different values': [reply(429, ['Retry-After: 5', 'Retry-After: 60']), OK],
  'a throttle, Retry-After past 1000 header lines': [reply(429, [...Array.from({ length: 1001 }, (_, i) => `X-Pad-${i}: p`), 'Retry-After: 9']), OK],
  'a file\'s bytes': [reply(200, ['Content-Type: application/octet-stream'], Buffer.from([0, 1, 255]))],
  'a reset, then rows': ['destroy', OK],
  'a reset every time': ['destroy'],
  'an answer larger than the invocation accepts': [reply(200, ['Content-Type: application/json'], `{"value":["${'x'.repeat(MAX_RESPONSE_BYTES + 100)}"]}`)],
};
const CALLS = { 'a file\'s bytes': (client) => client.get(FILE, { binary: true }) };
// The backoff of a first, second, … resend with the jitter at 0.5 (http-client.js), the wait for an unreadable Retry-After.
const BACKOFF = [1125, 2250, 4500, 9000, 9000];
const failed = (message, code) => ({ error: { name: 'Error', ...(code ? { code } : {}), message } });

// case → { cause, commandLine: { outcome, sleeps, sent }, run: { outcome, sleeps, sent } }.
const DIFFERENCES = {
  'a throttle asking more than a run waits': {
    cause: 'the run waits out throttles inside one budget (throttle-budget.js) and gives a wait that does not fit back as the answer; the download today has no budget and caps each wait at 60 s',
    commandLine: { outcome: rowsAnswer, sleeps: [60_000], sent: 2 },
    run: { outcome: { status: 429, bodyType: 'undefined', body: undefined, headers: ['content-length', 'retry-after'] }, sleeps: [], sent: 1 },
  },
  'a throttle, Retry-After a date that is not a day': {
    cause: 'Retry-After dates are read by engine/support/time.js parseHttpDate, not Date.parse: 31 June is unreadable (the backoff), where Date.parse rolls it into July (the 60 s cap)',
    commandLine: { outcome: rowsAnswer, sleeps: [60_000], sent: 2 },
    run: { outcome: rowsAnswer, sleeps: [BACKOFF[0]], sent: 2 },
  },
  'a throttle, Retry-After an asctime date': {
    cause: 'an asctime date is UTC (RFC 9110), which parseHttpDate reads; Date.parse reads it in the host\'s local time, so the two agree only on a UTC host',
    // What the command line waits depends on the host's zone: it waits as for the instant Date.parse made of it (below).
    commandLine: 'as Date.parse reads it here',
    run: { outcome: rowsAnswer, sleeps: [20_000], sent: 2 },
  },
  'a throttle, Retry-After twice with different values': {
    cause: 'the run reads a conflicting singleton header as an answer it cannot read (legacy-request.js `singletons`); nodeTransport reads it as Node merged it (the first)',
    commandLine: { outcome: rowsAnswer, sleeps: [5_000], sent: 2 },
    run: { outcome: failed('Request failed: The response could not be read: a header that carries one value came with different values'), sleeps: [], sent: 1 },
  },
  'a throttle, Retry-After past 1000 header lines': {
    cause: 'the run answers under the hosted answer limits (engine/ports/http.js), so the answer is refused; nodeTransport reads any number of lines and the first 1000 of them, so the late Retry-After is unseen (the backoff)',
    commandLine: { outcome: rowsAnswer, sleeps: [BACKOFF[0]], sent: 2 },
    run: { outcome: failed('Request failed: The response is larger than this client accepts'), sleeps: [], sent: 1 },
  },
  'a file\'s bytes': {
    cause: 'the same bytes: the engine hands out a Uint8Array, the command line\'s socket a Buffer',
    commandLine: { outcome: { status: 200, bodyType: 'Buffer', body: '0001ff', headers: ['content-length', 'content-type'] }, sleeps: [], sent: 1 },
    run: { outcome: { status: 200, bodyType: 'Uint8Array', body: '0001ff', headers: ['content-length', 'content-type'] }, sleeps: [], sent: 1 },
  },
  'a reset, then rows': {
    cause: 'a failure the port decided without the host\'s words is never sent again (answer-evidence.js mayResend); the run is given no describeFailure, nodeTransport gives Node\'s words, so the download resends a reset read',
    commandLine: { outcome: rowsAnswer, sleeps: [BACKOFF[0]], sent: 2 },
    run: { outcome: failed('Request failed: socket hang up', 'ECONNRESET'), sleeps: [], sent: 1 },
  },
  'a reset every time': {
    cause: 'as above: the download resends a reset read five times with its backoff, the run not at all',
    commandLine: { outcome: failed('Request failed: socket hang up', 'ECONNRESET'), sleeps: BACKOFF, sent: 6 },
    run: { outcome: failed('Request failed: socket hang up', 'ECONNRESET'), sleeps: [], sent: 1 },
  },
  'an answer larger than the invocation accepts': {
    cause: 'the run reads an answer up to the invocation\'s maxResponseBytes; nodeTransport up to the largest Buffer Node makes',
    commandLine: { outcome: { ...rowsAnswer, body: undefined }, sleeps: [], sent: 1 },
    run: { outcome: failed('Request failed: The response is larger than this client accepts'), sleeps: [], sent: 1 },
  },
};

async function both(name) {
  const call = CALLS[name] || get;
  const one = await server(CASES[name]);
  const commandLine = await viaCommandLine(one.origin, call);
  const commandLineSent = one.count();
  await one.close();
  const two = await server(CASES[name]);
  const run = await viaRun(two.origin, call);
  const runSent = two.count();
  await two.close();
  return { commandLine: { ...commandLine, sent: commandLineSent }, run: { ...run, sent: runSent } };
}
const seen = (side) => ({ outcome: side.outcome, sleeps: sleeps(side.events), sent: side.sent });

test('the run transport answers, waits and resends as the download\'s transport does, but for the listed differences', async () => {
  for (const name of Object.keys(DIFFERENCES)) assert.ok(name in CASES, `a difference names a case: ${name}`);
  for (const name of Object.keys(CASES)) {
    const { commandLine, run } = await both(name);
    const expected = DIFFERENCES[name];
    if (!expected) {
      assert.deepEqual(seen(run), seen(commandLine), `${name}: alike`);
      continue;
    }
    if (expected.commandLine === 'as Date.parse reads it here') {
      const twin = await server([reply(429, [`Retry-After: ${date(Date.parse(asctime))}`]), OK]);
      const asRead = await viaCommandLine(twin.origin, get);
      const twinSent = twin.count();
      await twin.close();
      assert.deepEqual(seen(commandLine), seen({ ...asRead, sent: twinSent }), `: the command line (${expected.cause})`);
      assert.deepEqual(seen(run), expected.run, `: the run (${expected.cause})`);
      continue;
    }
    const cli = seen(commandLine);
    // A large body is compared by its length, not printed.
    if (name === 'an answer larger than the invocation accepts') {
      assert.ok(cli.outcome.body.length > MAX_RESPONSE_BYTES, name);
      cli.outcome = { ...cli.outcome, body: undefined };
    }
    assert.deepEqual(cli, expected.commandLine, `${name}: the command line (${expected.cause})`);
    assert.deepEqual(seen(run), expected.run, `${name}: the run (${expected.cause})`);
  }
});

test('local failures keep the host\'s words on the download and only the port\'s on the run: two failures of one code read alike', async () => {
  const closed = await server([OK]);
  const refusedAt = closed.origin;
  await closed.close();
  const notFound = (host, options, callback) => callback(Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND', hostname: host }));
  const refused = { commandLine: await viaCommandLine(refusedAt, get), run: await viaRun(refusedAt, get) };
  // Two names, so the lookup is asked (an address is not looked up); the lookup refuses each without asking a resolver.
  const unresolved = await Promise.all(['http://parity-one.invalid:9', 'http://parity-two.invalid:9'].map(async (origin) => ({
    commandLine: await viaCommandLine(origin, get, { lookup: notFound }), run: await viaRun(origin, get, { lookup: notFound }),
  })));
  assert.deepEqual(refused.commandLine.outcome, failed(`Request failed: connect ECONNREFUSED ${refusedAt.slice('http://'.length)}`, 'ECONNREFUSED'));
  assert.deepEqual(unresolved.map((one) => one.commandLine.outcome), [
    failed('Request failed: getaddrinfo ENOTFOUND parity-one.invalid', 'ENOTFOUND'),
    failed('Request failed: getaddrinfo ENOTFOUND parity-two.invalid', 'ENOTFOUND'),
  ]);
  // The run's words are the port's fixed words for the cause, with no address or host name in them; a refused connection is the
  // port's catch-all, with no code. So neither the code nor a code-to-text table gives back the command line's text: exact wording
  // needs a description of the failure of its own, made where the host's words are, never inside the port's outcome.
  assert.deepEqual(refused.run.outcome, failed('Request failed: The request failed'));
  assert.deepEqual(unresolved.map((one) => one.run.outcome), [failed('Request failed: getaddrinfo ENOTFOUND', 'ENOTFOUND'), failed('Request failed: getaddrinfo ENOTFOUND', 'ENOTFOUND')]);
  for (const side of [refused, ...unresolved].flatMap((one) => [one.commandLine, one.run])) assert.deepEqual(sleeps(side.events), []);
});
test('the run tells of a throttle before it waits, once a wait; the download\'s transport tells nothing', async () => {
  const { commandLine, run } = await both('a throttle, Retry-After in seconds');
  assert.deepEqual(commandLine.events, [['sleep', 7_000]]);
  assert.equal(run.events.length, 2);
  assert.deepEqual(run.events[1], ['sleep', 7_000]);
  assert.equal(run.events[0][0], 'warn');
  assert.match(run.events[0][1], /^the service throttled GET \/api\/data\/v9\.2\/accounts \(HTTP 429\); waiting 7 s before sending it again/);
});

test('a missing token is the same failure on both, before anything is sent; neither puts the token in a line or an error', async () => {
  const one = await server([OK]);
  const commandLine = await viaCommandLine(one.origin, get, { token: null });
  const run = await viaRun(one.origin, get, { token: null });
  assert.equal(one.count(), 0);
  await one.close();
  assert.deepEqual(run.outcome, commandLine.outcome);
  assert.match(run.outcome.error.message, /^Failed to get Azure CLI token for https:\/\/contoso\.crm\.dynamics\.com\./);
  // An answer that names the token is handed back as it came (the service said it); what neither transport adds is the token in
  // a line it tells or an error it makes.
  for (const name of ['rows naming the token', 'a throttle, Retry-After in seconds', 'a reset every time', 'an OData error', 'a throttle asking more than a run waits']) {
    const sides = await both(name);
    for (const [label, whole] of Object.entries(sides)) {
      const side = name === 'rows naming the token' ? whole.events : whole;
      assert.ok(!JSON.stringify(side).includes(TOKEN), `${name}: the token reached the ${label}'s outcome or lines`);
      assert.ok(!JSON.stringify(side).includes(TOKEN.split('.')[1]), `${name}: a part of the token reached the ${label}'s outcome or lines`);
    }
  }
});

// The download's composition of the run (host/app-read-download.js: nodeEngineHttp, LOCAL_MAX_BYTES and NODE_SOCKET_READING)
// has none of the differences above: every case, a stalled read that times out and the local failures answer, wait, resend and
// tell exactly as the download's older transport did — the same outcome, the same events (no throttle line) and the same sends.
const TIMEOUTS = { 'a timeout, then rows': ['stall', OK], 'a timeout every time': ['stall'] };
async function bothLocal(replies, call = get, options = {}) {
  const one = await server(replies);
  const commandLine = await viaCommandLine(one.origin, call, options);
  const commandLineSent = one.count();
  await one.close();
  const two = await server(replies);
  const run = await viaRun(two.origin, call, { ...options, local: true });
  const runSent = two.count();
  await two.close();
  return { commandLine: { ...commandLine, sent: commandLineSent }, run: { ...run, sent: runSent } };
}
const whole = (side) => ({ outcome: side.outcome, events: side.events, sent: side.sent });

test('the download\'s run answers, waits, resends and tells as the download\'s older transport did, case for case', async () => {
  for (const name of Object.keys(CASES)) {
    const { commandLine, run } = await bothLocal(CASES[name], CALLS[name]);
    assert.deepEqual(whole(run), whole(commandLine), `${name}: alike`);
  }
  for (const [name, replies] of Object.entries(TIMEOUTS)) {
    const { commandLine, run } = await bothLocal(replies, get, { idleMs: 40 });
    assert.deepEqual(whole(run), whole(commandLine), `${name}: alike`);
  }
  // What the two read for a reset and a timeout, so "alike" is the resending route and not two that gave up alike.
  const reset = await bothLocal(CASES['a reset every time']);
  assert.deepEqual(sleeps(reset.run.events), BACKOFF);
  assert.equal(reset.run.sent, 6);
  const stalled = await bothLocal(TIMEOUTS['a timeout, then rows'], get, { idleMs: 40 });
  assert.deepEqual(stalled.run.outcome, rowsAnswer);
  assert.equal(stalled.run.sent, 2);
});

test('the download\'s run keeps the host\'s words for a local failure, as the older transport did', async () => {
  const closed = await server([OK]);
  const refusedAt = closed.origin;
  await closed.close();
  const notFound = (host, options, callback) => callback(Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND', hostname: host }));
  for (const [origin, options] of [[refusedAt, {}], ['http://parity-one.invalid:9', { lookup: notFound }]]) {
    const commandLine = await viaCommandLine(origin, get, options);
    const run = await viaRun(origin, get, { ...options, local: true });
    assert.deepEqual(whole({ ...run, sent: 0 }), whole({ ...commandLine, sent: 0 }), origin);
  }
});