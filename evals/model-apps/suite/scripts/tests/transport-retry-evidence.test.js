'use strict'; // @test area=hosts layer=unit kind=behaviour
// What a failed send proves about its dispatch reaches both retry loops the command line runs on the Node socket: the HTTP client
// policy's (engine/transport/http-client.js, through host/sdk-http-client.js) and the raw loop of host/dataverse-auth.js
// dataverseRequest. A failure Node reported is re-sent exactly as when the older socket (makeRequest) reported it; a failure the
// port alone decided once dispatch was possible is never re-sent (engine/transport/answer-evidence.js) — except a SAFE read by a
// client made to re-send one (`resendSafeReads`, the teardown preview's sessions), which is judged by its words as before.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createLegacyRequest } = require('../../../../../plugins/model-apps/engine/transport/legacy-request.js');
const { answerEvidence, mayResend } = require('../../../../../plugins/model-apps/engine/transport/answer-evidence.js');
const { createHttpClient } = require('../../../../../plugins/model-apps/engine/transport/http-client.js');
const { parseUrlFacts } = require('../../../../../plugins/model-apps/scripts/host/contract-host.js');
const { dataverseRequest } = require('../../../../../plugins/model-apps/scripts/host/dataverse-auth.js');
const { createAzHttpClient } = require('../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');

const ORG = 'https://contoso.crm.dynamics.com';
const RECORD = `${ORG}/api/data/v9.2/accounts(00000000-0000-0000-0000-000000000001)`;

// A socket over a port that answers `outcome` to every send; `words` are what the host's socket said (describeFailure), none when
// the port decided the failure alone.
function portSocket(outcome, words = null) {
  const sends = [];
  const port = { credentials: 'host', audiences: ['dataverse'], idleTimeout: true, send: async (call) => { sends.push(call.method); return { ...outcome }; } };
  const request = createLegacyRequest({ http: port, deadlineMs: 1000, maxResponseBytes: 1000, describeFailure: () => words });
  return { request, sends };
}
// The older socket answering `answer` to every send.
function oldSocket(answer) {
  const sends = [];
  return { request: async (opts) => { sends.push(opts.method); return { ...answer }; }, sends };
}

const raw = (socket, method) => dataverseRequest(ORG, method, 'accounts', method === 'GET' ? null : { name: 'a' }, { getToken: () => 'TOK', request: socket.request });
const policy = (socket, method) => {
  const client = createAzHttpClient(ORG, { request: socket.request, getToken: () => 'TOK', sleep: async () => {} });
  return method === 'GET' ? client.get(RECORD) : method === 'PATCH' ? client.patch(RECORD, { name: 'a' }) : client.post(`${ORG}/api/data/v9.2/accounts`, { name: 'a' });
};
async function attempts(run, socket, method) {
  await run(socket, method).then(() => assert.fail('the send failed every time'), (error) => assert.match(error.message, /^Request failed: /));
  return socket.sends.length;
}

const RESET = { kind: 'no-answer', cause: 'reset', phase: 'before-headers' };
const NODE_RESET = { message: 'socket hang up', code: 'ECONNRESET' };

test('a failure the port alone decided after dispatch is sent once: the raw loop no longer repeats a POST three times', async () => {
  for (const method of ['POST', 'PATCH', 'DELETE', 'GET']) {
    assert.equal(await attempts(raw, portSocket({ kind: 'no-answer', cause: 'other', phase: 'before-headers' }), method), 1, method);
    assert.equal(await attempts(raw, portSocket(RESET), method), 1, `${method} reset`);
    assert.equal(await attempts(raw, portSocket({ kind: 'no-answer', cause: 'too-large', phase: 'during-body', status: 200 }), method), 1, `${method} too-large`);
  }
});

test('the policy does not repeat one either, though its words read as a reset', async () => {
  for (const method of ['GET', 'PATCH', 'POST']) {
    assert.equal(await attempts(policy, portSocket(RESET), method), 1, method);
    assert.equal(await attempts(policy, portSocket({ kind: 'no-answer', cause: 'timeout', phase: 'before-headers' }), method), 1, `${method} timeout`);
  }
});

test('a failure Node reported is re-sent as often as when makeRequest reported it, in both loops', async () => {
  const cases = [
    [RESET, NODE_RESET, { error: 'socket hang up', code: 'ECONNRESET' }],
    [{ kind: 'no-answer', cause: 'timeout', phase: 'before-headers' }, { message: 'Request timed out' }, { error: 'Request timed out' }],
    [{ kind: 'not-sent', cause: 'dns-temporary' }, { message: 'getaddrinfo EAI_AGAIN contoso.crm.dynamics.com', code: 'EAI_AGAIN' }, { error: 'getaddrinfo EAI_AGAIN contoso.crm.dynamics.com', code: 'EAI_AGAIN' }],
    [{ kind: 'no-answer', cause: 'reset', phase: 'during-body', status: 200, headers: {} }, { message: 'Response aborted before it completed' },
      { error: 'Response aborted before it completed', incompleteResponse: true, statusCode: 200 }],
  ];
  for (const [outcome, words, answer] of cases) {
    for (const [name, run] of [['raw', raw], ['policy', policy]]) {
      for (const method of ['GET', 'PATCH', 'POST']) {
        const now = await attempts(run, portSocket(outcome, words), method);
        const before = await attempts(run, oldSocket(answer), method);
        assert.equal(now, before, `${name} ${method} ${outcome.cause} ${outcome.phase || outcome.kind}`);
      }
    }
  }
});

test('nothing dispatched may be sent again: a not-sent the port decided alone keeps the loop\'s own count', async () => {
  const refused = { kind: 'not-sent', cause: 'other' };
  const old = { error: 'The request failed' };
  for (const method of ['POST', 'GET']) {
    assert.equal(await attempts(raw, portSocket(refused), method), await attempts(raw, oldSocket(old), method), method);
    assert.equal(await attempts(policy, portSocket(refused), method), await attempts(policy, oldSocket(old), method), method);
  }
});

test('a send the invocation itself ended — cancelled, or past its one deadline, by the port alone — is not sent again by either loop', async () => {
  for (const cause of ['cancelled', 'timeout']) {
    for (const method of ['GET', 'PATCH', 'POST']) {
      assert.equal(await attempts(raw, portSocket({ kind: 'not-sent', cause }), method), 1, `raw ${method} ${cause}`);
      assert.equal(await attempts(policy, portSocket({ kind: 'not-sent', cause }), method), 1, `policy ${method} ${cause}`);
    }
  }
  // Node's own timeout before the request was handed over (a connection that never completed) keeps the older socket's count.
  const connectTimeout = portSocket({ kind: 'not-sent', cause: 'timeout' }, { message: 'Request timed out' });
  assert.equal(await attempts(raw, connectTimeout, 'GET'), await attempts(raw, oldSocket({ error: 'Request timed out' }), 'GET'));
});

test('the evidence is on the answer, out of reach of reflection, and a copy carries none', async () => {
  const answer = await portSocket(RESET).request({ url: RECORD, method: 'POST', body: '{}' });
  assert.deepEqual(answerEvidence(answer), { kind: 'no-answer', cause: 'reset', phase: 'before-headers', diagnosed: false });
  assert.equal(Object.isFrozen(answerEvidence(answer)), true);
  assert.deepEqual(Reflect.ownKeys(answer).sort(), ['code', 'error']);
  assert.equal(mayResend(answer), false);
  assert.equal(answerEvidence({ ...answer }), null);
  assert.equal(mayResend({ ...answer }), true, 'a copy is judged as an older socket\'s answer');
  const diagnosed = await portSocket({ kind: 'no-answer', cause: 'reset', phase: 'during-body', status: 207, headers: {} }, NODE_RESET).request({ url: RECORD });
  assert.deepEqual(answerEvidence(diagnosed), { kind: 'no-answer', cause: 'reset', phase: 'during-body', status: 207, diagnosed: true });
  assert.equal(mayResend(diagnosed), true);
});

test('a client made to re-send safe reads re-sends a reset GET as often as the older socket did, and nothing else it would not', async () => {
  const safe = (socket, method) => {
    const client = createHttpClient(ORG, {
      request: socket.request, getToken: () => 'TOK', now: Date.now, random: () => 0, sleep: async () => {}, url: { parse: parseUrlFacts },
      parseDate: Date.parse, dataverseOrigin: (text) => (text === ORG ? ORG : null),
    }, { resendSafeReads: true });
    const one = `${ORG}/api/data/v9.2/accounts`;
    switch (method) {
      case 'GET': return client.get(RECORD);
      case 'PATCH': return client.patch(RECORD, { name: 'a' });
      case 'PUT': return client.put(`${RECORD}/name`, { value: 'a' });
      case 'DELETE': return client.delete(RECORD);
      case 'POST raw': return client.postRaw(one, new Uint8Array([123, 125]));
      case 'PATCH raw': return client.patchRaw(RECORD, new Uint8Array([123, 125]));
      default: return client.post(one, { name: 'a' });
    }
  };
  assert.equal(await attempts(safe, portSocket(RESET), 'GET'), await attempts(policy, oldSocket({ error: 'socket hang up', code: 'ECONNRESET' }), 'GET'));
  assert.equal(await attempts(safe, portSocket(RESET), 'GET'), 6);
  // Only a bodyless GET is a safe read: every other method the client sends still waits for dispatch to decide, a DELETE included
  // (idempotent, so the older socket re-sent it, but it is not safe: its first attempt may have applied).
  for (const method of ['PATCH', 'POST', 'PUT', 'DELETE', 'POST raw', 'PATCH raw']) assert.equal(await attempts(safe, portSocket(RESET), method), 1, method);
  // Nor does a read outlive its invocation, nor is a failure re-sent that its words do not call transient.
  for (const cause of ['cancelled', 'timeout']) assert.equal(await attempts(safe, portSocket({ kind: 'no-answer', cause, phase: 'before-headers' }), 'GET'), 1, cause);
  assert.equal(await attempts(safe, portSocket({ kind: 'no-answer', cause: 'other', phase: 'before-headers' }), 'GET'), 1);
});

// The host dependencies a client has always looked up, constructing and sending a GET — nothing else may be asked of an ungated
// caller's object (the re-send of safe reads is the client's own option, not a dependency).
const HOST_LOOKUPS = ['request', 'getToken', 'now', 'random', 'sleep', 'parseDate', 'dataverseOrigin', 'url', 'tokenFailureMessage', 'noteToken',
  'toHostBytes', 'sendOnce', 'workflowEffectGate', 'admitScope', 'judgeAnswer', 'judgeFailure', 'judgeUrls', 'throttle'];

test('a client made without the option asks its host\'s object nothing new, and re-sends no reset GET; a malformed option is refused', async () => {
  for (const options of [[], [{ resendSafeReads: false }]]) {
    const socket = portSocket(RESET);
    const asked = [];
    const deps = {
      request: socket.request, getToken: () => 'TOK', now: Date.now, random: () => 0, sleep: async () => {}, url: { parse: parseUrlFacts },
      parseDate: Date.parse, dataverseOrigin: (text) => (text === ORG ? ORG : null),
    };
    // Any lookup outside the list throws, so a new question fails the construction or the send that asked it.
    const traced = new Proxy(deps, {
      get(target, key, receiver) {
        if (!HOST_LOOKUPS.includes(key)) throw new Error(`the client asked its host for ${String(key)}`);
        asked.push(key);
        return Reflect.get(target, key, receiver);
      },
      has(_target, key) { throw new Error(`the client asked whether its host has ${String(key)}`); },
      ownKeys() { throw new Error('the client listed its host\'s keys'); },
      getOwnPropertyDescriptor(_target, key) { throw new Error(`the client read its host's ${String(key)} descriptor`); },
    });
    const client = createHttpClient(ORG, traced, ...options);
    await client.get(RECORD).then(() => assert.fail('the send failed'), (error) => assert.match(error.message, /^Request failed: /));
    assert.equal(socket.sends.length, 1, 'a reset the port decided alone is not re-sent');
    assert.deepEqual([...new Set(asked)].sort(), [...HOST_LOOKUPS].sort());
  }
  const host = { request: async () => ({}), getToken: () => 'TOK', now: Date.now, random: () => 0, sleep: async () => {}, url: { parse: parseUrlFacts },
    parseDate: Date.parse, dataverseOrigin: (text) => (text === ORG ? ORG : null) };
  for (const bad of [null, 'yes', {}, { resendSafeReads: 'true' }, { resendSafeReads: 1 }]) {
    assert.throws(() => createHttpClient(ORG, host, bad), /createHttpClient: options are \{ resendSafeReads: boolean \}/, String(JSON.stringify(bad)));
  }
});
