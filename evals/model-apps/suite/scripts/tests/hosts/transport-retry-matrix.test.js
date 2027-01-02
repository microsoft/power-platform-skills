'use strict'; // @test area=hosts layer=unit kind=behaviour
// The retry decisions the command line makes for its writes, held per socket: the same outcome on a real loopback socket, sent
// through the older helper (host/dataverse-auth.js makeRequest) and through the command line's Node socket (host/node-transport.js),
// must be sent the same number of times and end the same way (except where only the Node socket proves a POST was not sent:
// NOT_SENT_ON_THE_NODE_SOCKET), in each of the command line's three retry loops —
//   'raw'      host/dataverse-auth.js dataverseRequest (dataverse-request.js and the scripts that send one request);
//   'policy'   the HTTP client policy (host/sdk-http-client.js createAzHttpClient), as the SDK's callers make it;
//   'budget'   the same policy with a run's throttle budget (a build's), which hands back a 429 whose wait does not fit.
// The write methods are the ones a re-send can repeat: a create (POST), a conditional update (PATCH with If-Match), a delete and a
// publish (PublishXml). What the older socket did is pinned as well (OLD), so a change to the policy shows here as a change and not
// as a pair that still agrees. The raw loop's POST cells (create, publish) are the raw request's send rule (engine/transport/
// answer-evidence.js RAW_REQUEST): sent once, and stopped as an unknown outcome, after any failure or 5xx that does not prove it was not applied.
//
// The policy's own idle limits (60 s for a read, 300 s for a write) are its own, so an idle failure is held with a short limit set
// at the request seam, where the policy hands its `timeout` to the socket: the same limit on both sockets, in every loop.

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const { makeTestCertificate } = require('../helpers/test-certificate.js');
const { makeRequest, dataverseRequest } = require('../../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { nodeTransport } = require('../../../../../../plugins/model-apps/scripts/host/node-transport.js');

const ORG = 'https://contoso.crm.dynamics.com';
const API = `${ORG}/api/data/v9.2/`;
const OK = 'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}';
const status = (code, words) => `HTTP/1.1 ${code} ${words}\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}`;
const lines = (n, line) => Array.from({ length: n }, () => line).join('\r\n');

// [label, method, apiPath, body, conditional]
const WRITES = [
  ['create', 'POST', 'accounts', { name: 'a' }, false],
  ['update', 'PATCH', 'accounts(00000000-0000-0000-0000-000000000001)', { name: 'b' }, true],
  ['delete', 'DELETE', 'accounts(00000000-0000-0000-0000-000000000001)', null, false],
  ['publish', 'POST', 'PublishXml', { ParameterXml: '<importexportxml><entities><entity>account</entity></entities></importexportxml>' }, false],
];

// The outcomes, each a sequence of answers a fresh loopback server gives to the sends it reads, in order (the last one repeats):
// raw bytes, 'destroy' (close the connection unanswered), { bytes, thenDestroyMs } (write, then close that long after) or null (say
// nothing). 'refused' and 'tls' are no server of that kind: a port nothing listens on, and a server whose certificate is not trusted.
const OUTCOMES = {
  'reset before the answer, then 200': ['destroy', OK],
  'refused': 'refused',
  'untrusted certificate': 'tls',
  'cut off in the body, then 200': [{ bytes: 'HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\n{}', thenDestroyMs: 30 }, OK],
  '401, then 200': [status(401, 'Unauthorized'), OK],
  '503, then 200': [status(503, 'Service Unavailable'), OK],
  // Node's request client read the first 1000 header lines of an answer and dropped the rest, so this Retry-After was never seen.
  '429 with Retry-After past the 1000th header line, then 200': [`HTTP/1.1 429 Too Many Requests\r\n${lines(1000, 'X: a')}\r\nRetry-After: 42\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}`, OK],
  'protocol switch': ['HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n'],
  'silent past the idle limit': [null],
};
// The outcomes held with a short idle limit (IDLE_MS, at the request seam).
const IDLE = new Set(['silent past the idle limit']);
const IDLE_MS = 250;

async function sequenceServer(answers) {
  const sockets = new Set();
  let reads = 0;
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    let buffered = Buffer.alloc(0);
    socket.on('data', (data) => {
      buffered = Buffer.concat([buffered, data]);
      for (;;) {
        const end = buffered.indexOf('\r\n\r\n');
        if (end < 0) return;
        const head = buffered.subarray(0, end).toString('latin1');
        const declared = /\r\ncontent-length: *(\d+)/i.exec(head);
        // A body Node sends chunked ends with its last chunk: 0\r\n\r\n.
        const chunked = /\r\ntransfer-encoding: *chunked/i.test(head);
        const last = chunked ? buffered.indexOf('\r\n0\r\n\r\n', end + 2) : -1;
        if (chunked && last < 0) return;
        const size = chunked ? last + 7 : end + 4 + (declared ? Number(declared[1]) : 0);
        if (buffered.length < size) return;
        buffered = buffered.subarray(size);
        const answer = answers[Math.min(reads, answers.length - 1)];
        reads += 1;
        if (answer === 'destroy') { socket.destroy(); return; }
        if (answer && answer.thenDestroyMs !== undefined) {
          socket.write(answer.bytes);
          setTimeout(() => socket.destroy(), answer.thenDestroyMs);
        } else if (answer !== null) socket.write(answer);
      }
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => { for (const s of sockets) s.destroy(); server.close(resolve); }),
  };
}

// What a cell ended with, in words that hold no port: the status a call returned, or what it threw — the policy's long
// sentences, and words Node words differently from one version or platform to the next, in short.
const CONDITIONAL = ' — this conditional PATCH was not re-sent, because it may still commit and a re-send could only be refused as a false version conflict';
function ended(value, origin) {
  const words = (text) => String(text).split(origin).join('<origin>').replace(/127\.0\.0\.1:\d+/g, '<origin>')
    .replace(/self[- ]signed certificate(;[^—]*?)?(?= —|$)/, '{untrusted}')
    .replace(CONDITIONAL, ' {conditional}')
    .replace(/ — the server had already answered (\d+), so this POST may have been applied; it was not re-sent\. Check the result before running it again\./, ' {post-raw $1}')
    .replace(/ — the server had already answered (\d+), so this POST may have been applied; it was not re-sent\. Re-run to reconcile\./, ' {post-policy $1}')
    .replace(/socket hang up|read ECONNRESET/, '{reset}');
  if (value === 'pending') return 'pending';
  if (value && value.threw !== undefined) return `threw ${words(value.threw)}`;
  return `status ${value.status}`;
}

// The raw loop's stop for a POST whose outcome is unknown, after one send: a create names its settling read, an action has none.
const STOPPED = {
  create: (what) => `1 threw POST outcome unknown (${what}); this attempt was not retried. Settle it with GET accounts(<primary-key>) before resending.`,
  publish: (what) => `1 threw POST outcome unknown (${what}); this attempt was not retried. No single settling read can be determined; verify the action's effect before resending.`,
};

const BUDGET = Object.freeze({ fits: (wait) => wait <= 10_000, decline() {}, spend: () => 0, announce() {}, note: () => '' });

async function runCell({ loop, write, socketName, origin, timeout }) {
  const [, method, apiPath, body, conditional] = write;
  const socket = socketName === 'makeRequest' ? makeRequest : nodeTransport(origin).request;
  let sends = 0;
  const request = (opts) => { sends += 1; return socket({ ...opts, url: opts.url.replace(ORG, origin), ...(timeout ? { timeout } : {}) }); };
  const getToken = () => 'TOKEN';
  let call;
  if (loop === 'raw') {
    const extraHeaders = conditional ? { 'If-Match': '*' } : {};
    call = dataverseRequest(ORG, method, apiPath, body, { getToken, request, extraHeaders, ...(timeout ? { timeout } : {}) });
  } else {
    const client = createAzHttpClient(ORG, { request, getToken, sleep: async () => {}, ...(loop === 'budget' ? { throttle: BUDGET } : {}) });
    const url = `${API}${apiPath}`;
    const options = conditional ? { headers: { 'If-Match': '*' } } : undefined;
    call = method === 'DELETE' ? client.delete(url, options) : method === 'PATCH' ? client.patch(url, body, options) : client.post(url, body, options);
  }
  const value = await Promise.race([
    call.then((v) => v, (e) => ({ threw: e && e.message })),
    new Promise((resolve) => { setTimeout(() => resolve('pending'), 8000); }),
  ]);
  return `${sends} ${ended(value, origin)}`;
}

// What the older socket did, per outcome and write: `<sends> <how it ended>` in the raw loop, the policy and the policy with a
// run's budget.
const OLD = {
  'reset before the answer, then 200': {
    create: [STOPPED.create('transport failure'), '2 status 200', '2 status 200'],
    update: ['2 status 200', '1 threw Request failed: {reset} {conditional}', '1 threw Request failed: {reset} {conditional}'],
    delete: ['2 status 200', '1 threw Request failed: {reset}', '1 threw Request failed: {reset}'],
    publish: [STOPPED.publish('transport failure'), '1 threw Request failed: {reset}', '1 threw Request failed: {reset}'],
  },
  'refused': {
    create: [STOPPED.create('transport failure'), '1 threw Request failed: connect ECONNREFUSED <origin>', '1 threw Request failed: connect ECONNREFUSED <origin>'],
    update: ['3 threw Request failed: connect ECONNREFUSED <origin>', '1 threw Request failed: connect ECONNREFUSED <origin> {conditional}', '1 threw Request failed: connect ECONNREFUSED <origin> {conditional}'],
    delete: ['3 threw Request failed: connect ECONNREFUSED <origin>', '1 threw Request failed: connect ECONNREFUSED <origin>', '1 threw Request failed: connect ECONNREFUSED <origin>'],
    publish: [STOPPED.publish('transport failure'), '1 threw Request failed: connect ECONNREFUSED <origin>', '1 threw Request failed: connect ECONNREFUSED <origin>'],
  },
  'untrusted certificate': {
    create: [STOPPED.create('transport failure'), '1 threw Request failed: {untrusted}', '1 threw Request failed: {untrusted}'],
    update: ['3 threw Request failed: {untrusted}', '1 threw Request failed: {untrusted} {conditional}', '1 threw Request failed: {untrusted} {conditional}'],
    delete: ['3 threw Request failed: {untrusted}', '1 threw Request failed: {untrusted}', '1 threw Request failed: {untrusted}'],
    publish: [STOPPED.publish('transport failure'), '1 threw Request failed: {untrusted}', '1 threw Request failed: {untrusted}'],
  },
  'cut off in the body, then 200': {
    create: [STOPPED.create('incomplete response'), '1 threw Request failed: Response aborted before it completed {post-policy 200}', '1 threw Request failed: Response aborted before it completed {post-policy 200}'],
    update: ['2 status 200', '1 threw Request failed: Response aborted before it completed {conditional}', '1 threw Request failed: Response aborted before it completed {conditional}'],
    delete: ['2 status 200', '1 threw Request failed: Response aborted before it completed', '1 threw Request failed: Response aborted before it completed'],
    publish: [STOPPED.publish('incomplete response'), '1 threw Request failed: Response aborted before it completed {post-policy 200}', '1 threw Request failed: Response aborted before it completed {post-policy 200}'],
  },
  '401, then 200': {
    create: ['2 status 200', '2 status 200', '2 status 200'],
    update: ['2 status 200', '2 status 200', '2 status 200'],
    delete: ['2 status 200', '2 status 200', '2 status 200'],
    publish: ['2 status 200', '2 status 200', '2 status 200'],
  },
  '503, then 200': {
    create: [STOPPED.create('HTTP 503'), '2 status 200', '2 status 200'],
    update: ['2 status 200', '2 status 200', '2 status 200'],
    delete: ['2 status 200', '1 status 503', '1 status 503'],
    publish: [STOPPED.publish('HTTP 503'), '1 status 503', '1 status 503'],
  },
  '429 with Retry-After past the 1000th header line, then 200': {
    create: ['1 status 429', '2 status 200', '2 status 200'],
    update: ['2 status 200', '2 status 200', '2 status 200'],
    delete: ['2 status 200', '2 status 200', '2 status 200'],
    publish: ['1 status 429', '1 status 429', '1 status 429'],
  },
  'protocol switch': {
    create: ['1 pending', '1 pending', '1 pending'],
    update: ['1 pending', '1 pending', '1 pending'],
    delete: ['1 pending', '1 pending', '1 pending'],
    publish: ['1 pending', '1 pending', '1 pending'],
  },
  'silent past the idle limit': {
    create: [STOPPED.create('transport failure'), '6 threw Request failed: Request timed out', '6 threw Request failed: Request timed out'],
    update: ['3 threw Request failed: Request timed out', '1 threw Request failed: Request timed out {conditional}', '1 threw Request failed: Request timed out {conditional}'],
    delete: ['3 threw Request failed: Request timed out', '1 threw Request failed: Request timed out', '1 threw Request failed: Request timed out'],
    publish: [STOPPED.publish('transport failure'), '1 threw Request failed: Request timed out', '1 threw Request failed: Request timed out'],
  },
};

// Where the two sockets now part, and why: the Node socket stamps a failure it raised before it handed the request over (a refused
// connection, a certificate it did not trust) as not sent, and the raw loop sends a POST again only on that stamp; the older socket
// stamps nothing, so the same failure is an unknown outcome there. Every POST the command line sends raw goes out on the Node socket
// (dataverse-request.js, add-page-to-solution.js, provision-entities.js); the older socket is left to reads.
const NOT_SENT_ON_THE_NODE_SOCKET = {
  'create | refused | raw': '3 threw Request failed: connect ECONNREFUSED <origin>',
  'publish | refused | raw': '3 threw Request failed: connect ECONNREFUSED <origin>',
  'create | untrusted certificate | raw': '3 threw Request failed: {untrusted}',
  'publish | untrusted certificate | raw': '3 threw Request failed: {untrusted}',
};

async function withPool(jobs, size) {
  const out = [];
  let next = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (next < jobs.length) { const i = next; next += 1; out[i] = await jobs[i](); }
  }));
  return out;
}

test('every write is sent as often and ends the same on both sockets, in each retry loop, for each outcome, but a raw POST only the Node socket proves was not sent', { timeout: 240_000 }, async () => {
  const cert = makeTestCertificate();
  const tls = https.createServer({ key: cert.key, cert: cert.cert }, (req, res) => res.end('{}'));
  tls.on('tlsClientError', () => {});
  await new Promise((resolve) => { tls.listen(0, '127.0.0.1', resolve); });
  // A port nothing listens on. Not a port the system just handed out and this test then freed: test files run in parallel, and on a
  // busy runner another process was given that same port again before these cells ran, so a "refused" cell was answered. Port 2 is
  // below every system's range of handed-out ports, needs privileges to listen on where the system has such a rule, and is not one
  // of the ports a fetch client declines to dial.
  const refusedOrigin = 'http://127.0.0.1:2';
  const tlsOrigin = `https://localhost:${tls.address().port}`;
  const jobs = [];
  const keys = [];
  for (const [outcome, answers] of Object.entries(OUTCOMES)) {
    for (const write of WRITES) {
      for (const loop of ['raw', 'policy', 'budget']) {

        for (const socketName of ['makeRequest', 'adapter']) {
          keys.push(`${write[0]} | ${outcome} | ${loop} | ${socketName}`);
          jobs.push(async () => {
            if (answers === 'refused') return runCell({ loop, write, socketName, origin: refusedOrigin });
            if (answers === 'tls') return runCell({ loop, write, socketName, origin: tlsOrigin });
            const server = await sequenceServer(answers);
            try {
              return await runCell({ loop, write, socketName, origin: server.origin, timeout: IDLE.has(outcome) ? IDLE_MS : undefined });
            } finally {
              await server.close();
            }
          });
        }
      }
    }
  }
  let results;
  try {
    results = await withPool(jobs, 32);
  } finally {
    tls.closeAllConnections();
    await new Promise((resolve) => { tls.close(resolve); });
  }
  const table = Object.fromEntries(keys.map((key, i) => [key, results[i]]));
  const differences = [];
  const old = {};
  for (const key of keys) {
    if (!key.endsWith('| makeRequest')) continue;
    const cell = key.slice(0, -' | makeRequest'.length);
    old[cell] = table[key];
    const adapter = NOT_SENT_ON_THE_NODE_SOCKET[cell] || table[key];
    if (table[`${cell} | adapter`] !== adapter) differences.push(`${cell}: makeRequest "${table[key]}", adapter "${table[`${cell} | adapter`]}"`);
  }
  const pinned = {};
  for (const [outcome, byWrite] of Object.entries(OLD)) {
    for (const [write, cells] of Object.entries(byWrite)) {
      cells.forEach((cell, i) => { pinned[`${write} | ${outcome} | ${['raw', 'policy', 'budget'][i]}`] = cell; });
    }
  }
  assert.deepEqual(old, pinned);
  assert.deepEqual(differences, []);
});

// An upload the server keeps reading past the idle limit: the older socket handed the body to Node in one write, one moment of
// progress for the idle limit, so it failed as a timeout before an answer, and each loop decided as for any such failure: the raw
// loop sent it again (but a POST, which it now stops once), the policy re-sent a create and nothing else (with a run's budget the same).
test('an upload past the idle limit is sent as often and ends the same on both sockets, in each retry loop', { timeout: 300_000 }, async () => {
  // A fresh server for each cell, and no connection kept: a connection a fast upload has already been through can take a whole
  // body into the operating system's buffers at once, and then the one write completes before the idle limit.
  const slowReader = async () => {
    const server = http.createServer((req, res) => {
      let bursts = 0;
      req.on('data', () => {
        bursts += 1;
        if (bursts <= 20) { req.pause(); setTimeout(() => req.resume(), 100); }
      });
      req.on('end', () => { res.setHeader('Connection', 'close'); res.end('{}'); });
    });
    await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    return { origin: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); return new Promise((resolve) => { server.close(resolve); }); } };
  };
  const big = { blob: 'x'.repeat(32 * 1024 * 1024) };
  const out = {};
  const loops = ['raw', 'policy', 'budget'];
  for (const write of WRITES.filter((w) => w[3])) {
    for (const loop of loops) {
      for (const socketName of ['makeRequest', 'adapter']) {
        const server = await slowReader();
        try {
          out[`${write[0]} ${loop} ${socketName}`] = await runCell({ loop, write: [write[0], write[1], write[2], big, write[4]], socketName, origin: server.origin, timeout: IDLE_MS });
        } finally {
          await server.close();
        }
      }
    }
  }
  const OLD_UPLOAD = {
    create: [STOPPED.create('transport failure'), '6 threw Request failed: Request timed out', '6 threw Request failed: Request timed out'],
    update: ['3 threw Request failed: Request timed out', '1 threw Request failed: Request timed out {conditional}', '1 threw Request failed: Request timed out {conditional}'],
    publish: [STOPPED.publish('transport failure'), '1 threw Request failed: Request timed out', '1 threw Request failed: Request timed out'],
  };
  const old = {};
  const now = {};
  for (const write of WRITES.filter((w) => w[3])) {
    old[write[0]] = loops.map((loop) => out[`${write[0]} ${loop} makeRequest`]);
    now[write[0]] = loops.map((loop) => out[`${write[0]} ${loop} adapter`]);
  }
  assert.deepEqual(old, OLD_UPLOAD);
  assert.deepEqual(now, old);
});
