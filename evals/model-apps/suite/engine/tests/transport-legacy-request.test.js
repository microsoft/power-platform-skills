'use strict'; // @test area=hosts layer=unit kind=behaviour
// engine/transport/legacy-request.js: the `request(opts)` the HTTP client policy sends through, made over an `http` port. These
// cases hold what it hands the port for a request and what it gives back for each outcome, on a port written here that records
// each call and answers a scripted outcome. What it does on a real socket, against the older helper, is in
// scripts/tests/hosts/transport-wire-parity.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBare } = require('./helpers/bare-vm.js');
const { createLegacyRequest, mergedHeaders, requestHeaders, GENERIC_WORDS, DEFAULT_IDLE_MS } = require('../../../../../plugins/model-apps/engine/transport/legacy-request.js');
const { HTTP_CAUSES, NOT_SENT_ONLY_CAUSES } = require('../../../../../plugins/model-apps/engine/ports/http.js');
const { isTransientTransportFailure } = require('../../../../../plugins/model-apps/engine/transport/http-client.js');
const { createCancelController } = require('../../../../../plugins/model-apps/engine/ports/cancel.js');
const { answerEvidence, mayResend } = require('../../../../../plugins/model-apps/engine/transport/answer-evidence.js');

const NOW = 1_000_000;
const utf8 = (text) => new TextEncoder().encode(text);

function scriptedPort(outcomes, { idleTimeout = true } = {}) {
  const calls = [];
  const port = {
    credentials: 'host',
    audiences: ['dataverse'],
    idleTimeout,
    send: async (call) => {
      calls.push(call);
      const next = outcomes.shift();
      return typeof next === 'function' ? next(call) : next;
    },
  };
  return { port, calls };
}

function legacy(outcomes, options = {}) {
  const { port, calls } = scriptedPort(outcomes, options);
  const request = createLegacyRequest({ http: port, deadlineMs: NOW + 5000, maxResponseBytes: 1000, ...options.host });
  return { request, calls };
}

const OK = () => ({ kind: 'reply', status: 200, headers: {}, body: utf8('{}') });

test('requestHeaders writes the caller\'s headers as Node\'s setHeader would, without Content-Length', () => {
  assert.deepEqual(requestHeaders({
    Accept: 'application/json', 'X-Count': 3, 'x-list': ['a', 'b'], 'X-None': [], 'content-length': '12', accept: 'text/plain',
  }), { accept: 'text/plain', 'X-Count': '3', 'x-list': ['a', 'b'] });
  // First position, last spelling and value: `Accept` then `accept` is one header where `Accept` stood.
  assert.deepEqual(Object.keys(requestHeaders({ Accept: '1', 'X-A': '2', accept: '3' })), ['accept', 'X-A']);
  assert.deepEqual(requestHeaders(undefined), {});
});

test('mergedHeaders merges repeated values the way Node merges res.headers', () => {
  const merged = mergedHeaders({
    'set-cookie': ['a=1', 'b=2'], 'content-type': ['text/plain', 'application/json'], cookie: ['x=1', 'y=2'], 'x-many': ['1', '2'],
    __proto__: ['p'],
  });
  assert.deepEqual(merged['set-cookie'], ['a=1', 'b=2']);
  assert.equal(merged['content-type'], 'text/plain');
  assert.equal(merged.cookie, 'x=1; y=2');
  assert.equal(merged['x-many'], '1, 2');
  // A header named like an Object.prototype member is an own property, not a prototype change.
  assert.equal(Object.getPrototypeOf(merged), Object.prototype);
  assert.ok(Object.keys(mergedHeaders(JSON.parse('{"__proto__":["p"]}'))).includes('__proto__'));
});

test('a request hands the port one call: method, url, headers, body bytes, deadline and idle limit', async () => {
  const { request, calls } = legacy([OK, OK, OK, OK, OK]);
  await request({ url: 'https://contoso.crm.dynamics.com/a', method: 'post', headers: { 'Content-Length': '2', X: 'y' }, body: 'é' });
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].url, 'https://contoso.crm.dynamics.com/a');
  assert.deepEqual(calls[0].headers, { X: 'y' });
  assert.deepEqual([...calls[0].body], [0xc3, 0xa9]);
  assert.equal(calls[0].audience, 'dataverse');
  assert.equal(calls[0].deadlineMs, NOW + 5000);
  assert.equal(calls[0].idleMs, DEFAULT_IDLE_MS);
  assert.equal(calls[0].maxResponseBytes, 1000);
  assert.equal(calls[0].cancel.isCancelled(), false);

  // makeRequest's `timeout` is the idle limit; 0 turned it off, so no idleMs is passed.
  await request({ url: 'https://contoso.crm.dynamics.com/b', timeout: 300000 });
  assert.equal(calls[1].idleMs, 300000);
  assert.equal(calls[1].method, 'GET');
  await request({ url: 'https://contoso.crm.dynamics.com/c', timeout: 0 });
  assert.equal('idleMs' in calls[2], false);

  // '' and null are no body; empty bytes are a body (makeRequest wrote them), so they go out with a Content-Length of 0.
  await request({ url: 'https://contoso.crm.dynamics.com/d', method: 'POST', body: '' });
  assert.equal('body' in calls[3], false);
  await request({ url: 'https://contoso.crm.dynamics.com/e', method: 'PATCH', body: new Uint8Array(0) });
  assert.equal(calls[4].body.length, 0);

  await assert.rejects(request({ url: 'https://contoso.crm.dynamics.com/f', method: 'POST', body: { a: 1 } }), TypeError);
});

// A PREPARED call is what a gate holds a decided request to before it lets it leave: everything between `prepare` and
// `sendPrepared` (the session's policy, its observers) runs over a call already made. Its view is the call's own frozen copy,
// and what the port is handed is the call as it was prepared — not the caller's buffer as it is by then — once.
test('a prepared call: a frozen view of its own copies; the port gets the call as prepared, whatever the caller\'s buffer becomes, once', async () => {
  const { request, calls } = legacy([OK, OK]);
  const bytes = utf8('{"a":1}');
  const headers = { 'X-List': ['a', 'b'], Accept: 'application/json' };
  const view = request.prepare({ url: 'https://contoso.crm.dynamics.com/a#frag', method: 'post', headers, body: bytes });
  assert.ok(Object.isFrozen(view) && Object.isFrozen(view.headers) && Object.isFrozen(view.headers['X-List']));
  assert.deepEqual({ ...view, body: [...view.body] }, {
    method: 'POST', url: 'https://contoso.crm.dynamics.com/a', headers: { 'X-List': ['a', 'b'], Accept: 'application/json' }, body: [...bytes],
  });
  assert.notEqual(view.body.buffer, bytes.buffer, 'the view\'s body is a copy');
  // The caller changes its buffer and its header list after the call was prepared, before it is sent.
  bytes[2] = 0x62;
  headers['X-List'].push('c');
  assert.equal(calls.length, 0, 'preparing sends nothing');
  assert.equal((await request.sendPrepared(view)).statusCode, 200);
  assert.deepEqual([new TextDecoder().decode(calls[0].body), calls[0].headers], ['{"a":1}', { 'X-List': ['a', 'b'], Accept: 'application/json' }]);
  await assert.rejects(request.sendPrepared(view), /already sent/, 'one view is one attempt');
  await assert.rejects(request.sendPrepared({ ...view }), /not a call this request prepared/);
  assert.equal(calls.length, 1);
  assert.throws(() => request.prepare({ url: 'https://contoso.crm.dynamics.com/b', method: 'POST', body: { a: 1 } }), TypeError);
});

test('a port that does not honour idleMs is never handed one', async () => {
  const { request, calls } = legacy([OK], { idleTimeout: false });
  await request({ url: 'https://contoso.crm.dynamics.com/a', timeout: 1000 });
  assert.equal('idleMs' in calls[0], false);
});

test('a reply is the answer makeRequest gave: status, text or bytes, Node\'s merged headers when asked', async () => {
  const headers = { 'content-type': ['application/json'], 'x-many': ['1', '2'] };
  const body = utf8('{"a":"é"}');
  const { request } = legacy([
    { kind: 'reply', status: 201, headers, body },
    { kind: 'reply', status: 200, headers, body },
    { kind: 'reply', status: 200, headers, body },
  ], { host: { toHostBytes: (bytes) => ({ host: [...bytes] }) } });
  assert.deepEqual(await request({ url: 'https://contoso.crm.dynamics.com/a' }), { statusCode: 201, body: '{"a":"é"}' });
  assert.deepEqual(await request({ url: 'https://contoso.crm.dynamics.com/a', includeHeaders: true }),
    { statusCode: 200, body: '{"a":"é"}', headers: { 'content-type': 'application/json', 'x-many': '1, 2' } });
  assert.deepEqual((await request({ url: 'https://contoso.crm.dynamics.com/a', binary: true })).body, { host: [...body] });
});

test('without describeFailure, a failure carries only the fixed words of its cause', async () => {
  const outcomes = [];
  for (const cause of HTTP_CAUSES) {
    outcomes.push({ kind: 'not-sent', cause });
    if (!NOT_SENT_ONLY_CAUSES.includes(cause)) {
      outcomes.push({ kind: 'no-answer', cause, phase: 'before-headers' });
      outcomes.push({ kind: 'no-answer', cause, phase: 'during-body', status: 200, headers: {} });
    }
  }
  const expected = outcomes.map((o) => {
    const words = GENERIC_WORDS[o.cause];
    if (o.phase === 'during-body') return { error: words.during || words.error, ...(words.during ? {} : (words.code ? { code: words.code } : {})), incompleteResponse: true, statusCode: 200 };
    return { error: words.error, ...(words.code ? { code: words.code } : {}) };
  });
  const { request } = legacy([...outcomes]);
  for (let i = 0; i < expected.length; i += 1) {
    assert.deepEqual(await request({ url: 'https://contoso.crm.dynamics.com/a' }), expected[i], JSON.stringify(outcomes[i]));
  }
});

test('the fixed words are read by the policy as makeRequest\'s were: reset, timeout and a temporary lookup failure are transient', () => {
  const transient = Object.keys(GENERIC_WORDS).filter((cause) => {
    const w = GENERIC_WORDS[cause];
    return isTransientTransportFailure(w.error, w.code);
  });
  assert.deepEqual(transient.sort(), ['dns-temporary', 'reset', 'timeout']);
  assert.equal(isTransientTransportFailure(GENERIC_WORDS.reset.during), true);
  assert.equal(isTransientTransportFailure(GENERIC_WORDS.timeout.during), true);
});

test('describeFailure gives the host\'s own words for the very outcome object; a throw or nothing falls back to the fixed ones', async () => {
  const kept = new WeakMap();
  const torn = { kind: 'no-answer', cause: 'reset', phase: 'during-body', status: 200, headers: {} };
  const refused = { kind: 'no-answer', cause: 'other', phase: 'before-headers' };
  kept.set(torn, { message: 'Response aborted before it completed' });
  kept.set(refused, { message: 'connect ECONNREFUSED 127.0.0.1:1', code: 'ECONNREFUSED' });
  const plain = { kind: 'no-answer', cause: 'timeout', phase: 'before-headers' };
  let calls = 0;
  const { request } = legacy([torn, refused, plain, { kind: 'not-sent', cause: 'reset' }], {
    host: {
      describeFailure: (outcome) => {
        calls += 1;
        if (calls === 4) throw new Error('boom');
        return kept.get(outcome) || null;
      },
    },
  });
  assert.deepEqual(await request({ url: 'https://contoso.crm.dynamics.com/a' }), { error: 'Response aborted before it completed', incompleteResponse: true, statusCode: 200 });
  assert.deepEqual(await request({ url: 'https://contoso.crm.dynamics.com/a' }), { error: 'connect ECONNREFUSED 127.0.0.1:1', code: 'ECONNREFUSED' });
  assert.deepEqual(await request({ url: 'https://contoso.crm.dynamics.com/a' }), { error: 'Request timed out' });
  assert.deepEqual(await request({ url: 'https://contoso.crm.dynamics.com/a' }), { error: 'socket hang up', code: 'ECONNRESET' });
});

test('an outcome that breaks the port contract is a failure with no words of its own', async () => {
  const { request } = legacy([{ kind: 'reply', status: 700, headers: {}, body: utf8('') }, { kind: 'mystery', text: 'socket said this' }]);
  assert.deepEqual(await request({ url: 'https://contoso.crm.dynamics.com/a' }), { error: 'The request failed' });
  assert.deepEqual(await request({ url: 'https://contoso.crm.dynamics.com/a' }), { error: 'The request failed' });
});

test('it loads where no Node runtime exists', () => {
  const { exports: { legacy: bare } } = loadBare({ legacy: 'transport/legacy-request.js' });
  assert.equal(typeof bare.createLegacyRequest, 'function');
});

test('construction refuses what it cannot use', () => {
  const { port } = scriptedPort([]);
  assert.throws(() => createLegacyRequest({ http: {}, deadlineMs: 1, maxResponseBytes: 1 }), /http port breaks its contract/);
  assert.throws(() => createLegacyRequest({ http: port, maxResponseBytes: 1 }), /deadlineMs/);
  assert.throws(() => createLegacyRequest({ http: port, deadlineMs: Number.POSITIVE_INFINITY, maxResponseBytes: 1 }), /deadlineMs/);
  assert.throws(() => createLegacyRequest({ http: port, deadlineMs: 1, maxResponseBytes: 1.5 }), /maxResponseBytes/);
  assert.throws(() => createLegacyRequest({ http: port, deadlineMs: 1, maxResponseBytes: 1, cancel: {} }), /cancel/);
});

test('every send of one request function is bound by the invocation\'s one deadline and one cancellation, however late it goes', async () => {
  const controller = createCancelController();
  const { port, calls } = scriptedPort([OK, OK, OK]);
  const request = createLegacyRequest({ http: port, deadlineMs: NOW + 5000, cancel: controller.signal, maxResponseBytes: 1000 });
  await request({ url: 'https://contoso.crm.dynamics.com/a' });
  await request({ url: 'https://contoso.crm.dynamics.com/b', method: 'POST', body: '{}' });
  assert.deepEqual(calls.map((call) => call.deadlineMs), [NOW + 5000, NOW + 5000], 'a later send gets no renewed deadline');
  controller.cancel();
  assert.deepEqual(calls.map((call) => call.cancel.isCancelled()), [true, true], 'the owner\'s cancellation reaches every send');
});

// The port contract: a singleton header (one ETag, one OData-EntityId, one Retry-After, one Content-Type) repeated with values
// that differ is an answer the engine cannot read; values equal but for the whitespace around them are one value. Node's merged
// form instead keeps the first ETag, Content-Type and Retry-After and joins OData-EntityIds, which is what the command line has
// always read: it keeps that, by its own choice.
test('a reply repeating a singleton header with different values is unreadable, never resolved by picking one', async () => {
  for (const [name, values] of [['etag', ['W/"1"', 'W/"2"']], ['odata-entityid', ['a(1)', 'a(2)']], ['retry-after', ['1', '2']], ['content-type', ['application/json', 'text/plain']]]) {
    const reply = () => ({ kind: 'reply', status: 204, headers: { [name]: values }, body: utf8('') });
    const { request, calls } = legacy([reply, reply]);
    // Unreadable whether or not the caller asked for the headers: the answer is one the engine cannot read either way.
    for (const includeHeaders of [true, false]) {
      const answer = await request({ url: 'https://contoso.crm.dynamics.com/a', method: 'PATCH', body: '{}', includeHeaders });
      assert.equal(answer.statusCode, 204, name);
      assert.equal(answer.incompleteResponse, true, name);
      assert.equal(typeof answer.error, 'string', name);
      assert.equal('headers' in answer, false, name);
      assert.deepEqual(answerEvidence(answer), { kind: 'no-answer', cause: 'other', phase: 'during-body', status: 204, diagnosed: false }, name);
      assert.equal(mayResend(answer), false, `${name}: an answer that arrived is never sent for again`);
    }
    assert.equal(calls.length, 2);
  }
  const { request } = legacy([{ kind: 'reply', status: 204, headers: { 'odata-entityid': ['a(1)', ' a(1) '], etag: ['W/"1"'] }, body: utf8('') }]);
  assert.deepEqual(await request({ url: 'https://contoso.crm.dynamics.com/a', includeHeaders: true }),
    { statusCode: 204, body: '', headers: { 'odata-entityid': 'a(1)', etag: 'W/"1"' } }, 'equal values are one value, said once');
});

test('singletons: \'as-node-merged\' keeps the answer Node\'s request client made of the same reply', async () => {
  const headers = { etag: ['W/"1"', 'W/"2"'], 'odata-entityid': ['a(1)', 'a(2)'], 'retry-after': ['1', '2'], 'content-type': ['application/json', 'text/plain'] };
  const { request } = legacy([{ kind: 'reply', status: 204, headers, body: utf8('') }], { host: { singletons: 'as-node-merged' } });
  assert.deepEqual(await request({ url: 'https://contoso.crm.dynamics.com/a', includeHeaders: true }), {
    statusCode: 204, body: '', headers: { etag: 'W/"1"', 'odata-entityid': 'a(1), a(2)', 'retry-after': '1', 'content-type': 'application/json' },
  });
  const { port } = scriptedPort([]);
  assert.throws(() => createLegacyRequest({ http: port, deadlineMs: 1, maxResponseBytes: 1, singletons: 'last' }), /singletons/);
});

test('answerHeaderView: a reply is read by the host\'s view of its headers for that very outcome; none, or a throw, reads the outcome\'s own', async () => {
  const reply = { kind: 'reply', status: 429, headers: { 'x-v': ['1'], 'retry-after': ['42'] }, body: utf8('') };
  const seen = [];
  const answerHeaderView = (outcome) => { seen.push(outcome); return outcome === reply ? { 'x-v': ['1'] } : null; };
  const { request } = legacy([reply, { ...reply }], { host: { answerHeaderView } });
  const url = 'https://contoso.crm.dynamics.com/a';
  assert.deepEqual(await request({ url, includeHeaders: true }), { statusCode: 429, body: '', headers: { 'x-v': '1' } });
  assert.deepEqual(await request({ url, includeHeaders: true }), { statusCode: 429, body: '', headers: { 'x-v': '1', 'retry-after': '42' } });
  assert.equal(seen[0], reply);
  const throwing = legacy([reply], { host: { answerHeaderView: () => { throw new Error('no'); } } });
  assert.deepEqual(await throwing.request({ url, includeHeaders: true }), { statusCode: 429, body: '', headers: { 'x-v': '1', 'retry-after': '42' } });
});