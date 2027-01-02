'use strict'; // @test area=hosts layer=unit kind=behaviour
// engine/transport/run-transport.js `reading`: what a LOCAL host hands the run so that its client reads, waits and resends as the
// client of the host's older socket did (scripts/host/node-transport.js NODE_SOCKET_READING; the loopback differential is
// scripts/tests/hosts/run-transport-node-parity.test.js). Here: what a reading may hold, that a failure the host's words diagnose is sent
// again — each attempt through the session's fence, its observers and the gate's handoff — that the download's session (its gated settings,
// read-policy.js SESSION_SETTINGS) waits a throttle out as the older client did, and that the caller's own backoff wait is ended by the session's close.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createMemoryHost } = require('./helpers/memory-host.js');
const { createRunTransport, SESSION_CLOSED } = require('../../../../../plugins/model-apps/engine/transport/run-transport.js');
const { createReadPolicy } = require('../../../../../plugins/model-apps/engine/transport/read-policy.js');
const { createGateRun } = require('../../../../../plugins/model-apps/engine/gates/gate-run.js');
const { SCOPE_REFUSED } = require('../../../../../plugins/model-apps/engine/context/scope-lineage.js');

const ORIGIN = 'https://contoso.crm.dynamics.com';
const TOKEN = 'run-transport-reading-token-0123456789';
const APPS = '/api/data/v9.2/appmodules';
const refusal = (code, message) => Object.assign(new Error(message), { code });
const policy = createReadPolicy({ origin: ORIGIN, operation: 'app.read', makeError: refusal });
const stray = () => {};

// An http port answering each send with the next of `answers` (the last again after the list); `sent` counts the sends. A
// no-answer outcome is a fresh object each time, its words kept beside it as a host keeps them (never inside the outcome).
function scriptedHttp(host, answers) {
  const words = new WeakMap();
  let sent = 0;
  const port = Object.freeze({
    credentials: 'engine',
    audiences: Object.freeze(['dataverse']),
    tokens: host.ports.http.tokens,
    send: async () => {
      const answer = answers[Math.min(sent, answers.length - 1)];
      sent += 1;
      if (answer === 'reset') {
        const outcome = Object.freeze({ kind: 'no-answer', cause: 'reset', phase: 'before-headers' });
        words.set(outcome, Object.freeze({ message: 'read ECONNRESET', code: 'ECONNRESET' }));
        return outcome;
      }
      return answer;
    },
  });
  return { port, sent: () => sent, describeFailure: (outcome) => words.get(outcome) || null };
}
const rows = Object.freeze({ kind: 'reply', status: 200, headers: Object.freeze({ 'content-type': Object.freeze(['application/json']) }), body: new TextEncoder().encode('{"value":[]}') });
const throttled = (after) => Object.freeze({ kind: 'reply', status: 429, headers: Object.freeze({ 'retry-after': Object.freeze([after]) }), body: new Uint8Array(0) });

function transportOver(host, http, overrides = {}) {
  return createRunTransport({
    http, clock: host.ports.clock, entropy: host.ports.entropy, url: host.ports.url, cancel: host.ports.cancel,
    getToken: () => TOKEN, dataverseOrigin: (text) => (text.replace(/\/+$/, '') === ORIGIN ? ORIGIN : null), target: ORIGIN,
    makeError: refusal, deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024, ...overrides,
  });
}

test('a reading is plain data the transport knows, read once: anything else is refused before the run is made', () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const { port } = scriptedHttp(host, [rows]);
  for (const [reading, why] of [
    [null, /reading is an object/],
    [{ fetch: () => {} }, /a member this transport does not know \(fetch\)/],
    [{ [Symbol('x')]: 1 }, /a member this transport does not know/],
    [Object.defineProperty({}, 'parseDate', { get: () => Date.parse, enumerable: true }), /reading\.parseDate is not plain data/],
    [{ sleep: 5 }, /reading\.sleep is a function/],
    // How a throttle is waited out is each session's gated setting (read-policy.js SESSION_SETTINGS), never the reading's.
    [{ throttleBudget: false }, /a member this transport does not know \(throttleBudget\)/],
  ]) assert.throws(() => transportOver(host, port, { reading }), why);
  assert.throws(() => transportOver(host, port, { reading: { answerLimits: undefined, singletons: 'as-node-merged' }, answerLimits: {} }), TypeError);
  host.assertDone();
});

test('without the host\'s words a reset read is not sent again; with them it is, each attempt through the fence, the observers and the gate', async () => {
  for (const words of [false, true]) {
    const host = createMemoryHost({ credentials: 'engine' });
    const http = scriptedHttp(host, ['reset', rows]);
    const waits = [];
    let observed = 0;
    const run = transportOver(host, http.port, {
      onDispatch: [() => { observed += 1; }],
      ...(words ? { reading: { describeFailure: http.describeFailure, sleep: async (ms) => { waits.push(ms); } } } : {}),
    });
    const gateRun = createGateRun({ issue: run.claimGateIssuer() });
    const admitted = [];
    const session = run.openSession({ admitSend: (scope, request) => { admitted.push(request.url); policy.admitSend(scope, request); }, admitCall: policy.admitCall, report: stray, gate: gateRun.connection('dataverse') });
    const root = gateRun.views({ clients: { dataverse: session.client } });
    if (!words) {
      await assert.rejects(root.dataverse.get(`${ORIGIN}${APPS}`), { message: 'Request failed: socket hang up' });
      assert.deepEqual([http.sent(), admitted.length, observed], [1, 1, 1]);
    } else {
      assert.equal((await root.dataverse.get(`${ORIGIN}${APPS}`)).status, 200);
      assert.deepEqual([http.sent(), admitted.length, observed, waits.length], [2, 2, 2, 1], 'the resend passed the fence and the observers again');
    }
    await session.close();
    host.assertDone();
  }
});

test('the resend of a diagnosed reset is handed off by the gate like the first attempt: a scope closed between the two stops it unsent', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const http = scriptedHttp(host, ['reset', rows]);
  let child = null;
  let gateRun = null;
  let observed = 0;
  const run = transportOver(host, http.port, {
    onDispatch: [() => { observed += 1; if (observed === 2) gateRun.cancel(child); }],
    reading: { describeFailure: http.describeFailure, sleep: async () => {} },
  });
  gateRun = createGateRun({ issue: run.claimGateIssuer() });
  const session = run.openSession({ admitSend: policy.admitSend, admitCall: policy.admitCall, report: stray, gate: gateRun.connection('dataverse') });
  const root = gateRun.views({ clients: { dataverse: session.client } });
  const read = root.withScope(gateRun.configurationWrite(), (view) => { child = view; return view.dataverse.get(`${ORIGIN}${APPS}`); });
  await assert.rejects(read, (error) => error.code === SCOPE_REFUSED && /handed off: its scope closed/.test(error.message));
  assert.equal(http.sent(), 1, 'the resend never reached the port');
  await session.close();
  host.assertDone();
});

test('the download\'s session (app.read on the local profile) waits a throttle out as the older client did: capped, told nowhere, outside the run\'s budget', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const http = scriptedHttp(host, [throttled('99999'), rows]);
  const waits = [];
  const told = [];
  const run = transportOver(host, http.port, { warn: (line) => told.push(line), reading: { parseDate: Date.parse, sleep: async (ms) => { waits.push(ms); } } });
  const local = createReadPolicy({ origin: ORIGIN, operation: 'app.read', makeError: refusal, profile: 'local' });
  assert.deepEqual([local.resendSafeReads, local.throttleBudget], [false, false]);
  const gateRun = createGateRun({ issue: run.claimGateIssuer() });
  const session = run.openSession({ admitSend: local.admitSend, admitCall: local.admitCall, report: stray, gate: gateRun.connection('dataverse') },
    { resendSafeReads: local.resendSafeReads, throttleBudget: local.throttleBudget });
  const root = gateRun.views({ clients: { dataverse: session.client } });
  assert.equal((await root.dataverse.get(`${ORIGIN}${APPS}`)).status, 200);
  assert.deepEqual([waits, told, http.sent(), run.throttle.spentMs()], [[60_000], [], 2, 0]);
  await session.close();
  host.assertDone();
});

test('a caller\'s backoff wait is ended by the session\'s close: the retry settles as closed and is never sent', async () => {
  const host = createMemoryHost({ credentials: 'engine' });
  const http = scriptedHttp(host, ['reset', rows]);
  let waiting = false;
  const run = transportOver(host, http.port, {
    reading: { describeFailure: http.describeFailure, sleep: () => { waiting = true; return new Promise(() => {}); } },
  });
  const session = run.openSession({ admitSend: policy.admitSend, report: stray });
  const pending = session.client.get(`${ORIGIN}${APPS}`);
  for (let i = 0; i < 50 && !waiting; i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.ok(waiting, 'the retry is waiting on the caller\'s sleep');
  await session.close();
  await assert.rejects(pending, { code: SESSION_CLOSED });
  assert.equal(http.sent(), 1);
  host.assertDone();
});
