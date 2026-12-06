'use strict'; // @test area=support layer=unit kind=behaviour
// Self-test of the strict fake Web API (helpers/strict-web-api.js): it answers only what a test declared, consumes
// expectations per resource in order, records exact bytes, and fails loudly on unexpected or missing I/O.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createStrictWebApi, PERMISSION_BODY } = require('./helpers/strict-web-api');

const ORIGIN = 'https://contoso.crm.dynamics.com';
const API = `${ORIGIN}/api/data/v9.2`;

test('replies in declared order per resource, interleaving across resources', async () => {
  const api = createStrictWebApi();
  api.expect({ method: 'GET', path: '/api/data/v9.2/accounts', reply: { status: 200, body: { value: [1] } } })
    .expect({ method: 'GET', path: '/api/data/v9.2/contacts', reply: { status: 200, body: { value: ['c'] } } })
    .expect({ method: 'GET', path: '/api/data/v9.2/accounts', reply: { status: 200, body: { value: [2] } } });
  const c = await api.httpClient.get(`${API}/contacts`);
  const a1 = await api.httpClient.get(`${API}/accounts`);
  const a2 = await api.httpClient.get(`${API}/accounts`);
  assert.deepEqual([c.body.value, a1.body.value, a2.body.value], [['c'], [1], [2]]);
  api.assertDone();
});

test('an unexpected request is rejected, consumes nothing, and fails assertDone', async () => {
  const api = createStrictWebApi();
  api.expect({ method: 'POST', path: '/api/data/v9.2/accounts', anyBody: true, reply: { status: 204 } });
  await assert.rejects(api.httpClient.get(`${API}/accounts`), { code: 'UNEXPECTED_IO' });
  await assert.rejects(api.httpClient.get(`https://other.example.com/api/data/v9.2/accounts`), { code: 'UNEXPECTED_IO' });
  assert.equal((await api.send({ method: 'DELETE', url: `${API}/systemusers` })).kind, 'not-sent');
  assert.equal(api.problems().length, 3);
  assert.throws(() => api.assertDone(), (err) => /unexpected I\/O: GET .*accounts: expected POST next/.test(err.message)
    && /another origin/.test(err.message) && /nothing \(more\) expected/.test(err.message)
    && /expected but never sent: POST .*accounts/.test(err.message));
  // The POST is still at the head of the queue: the mismatches consumed nothing.
  assert.equal((await api.httpClient.post(`${API}/accounts`, { name: 'A' })).status, 204);
});

test('an expectation never met fails assertDone', () => {
  const api = createStrictWebApi();
  api.expect({ method: 'GET', path: '/api/data/v9.2/WhoAmI', reply: { status: 200, body: {} } });
  assert.throws(() => api.assertDone(), /expected but never sent: GET https:\/\/contoso\.crm\.dynamics\.com\/api\/data\/v9\.2\/WhoAmI/);
});

test('query and body, when declared, must match exactly; sent records the exact bytes', async () => {
  const api = createStrictWebApi();
  api.expect({ method: 'GET', path: '/api/data/v9.2/accounts?$select=name', reply: { status: 200, body: {} } })
    .expect({ method: 'POST', path: '/api/data/v9.2/accounts', body: '{"name":"A"}', reply: { status: 204 } });
  await assert.rejects(api.httpClient.get(`${API}/accounts?$select=name,id`), /unexpected I\/O/);
  await api.httpClient.get(`${API}/accounts?$select=name`);
  await assert.rejects(api.httpClient.post(`${API}/accounts`, '{"name": "A"}'), /unexpected I\/O/);
  await api.httpClient.post(`${API}/accounts`, { name: 'A' }, { headers: { 'If-Match': '*' } });
  const last = api.sent.at(-1);
  assert.deepEqual([last.face, last.method, last.body.toString('utf8'), last.headers['if-match']], ['httpClient', 'POST', '{"name":"A"}', ['*']]);
  assert.match(api.problems().join('\n'), /expected the query \?\$select=name/);
  assert.match(api.problems().join('\n'), /a different body/);
  assert.equal(api.sent.length, 4);
});

test('torn replies, no answer and permission errors on both faces', async () => {
  const api = createStrictWebApi();
  for (let i = 0; i < 2; i += 1) {
    api.expect({ method: 'GET', path: '/api/data/v9.2/a', torn: { status: 200, headers: { ETag: 'W/"1"' } } })
      .expect({ method: 'GET', path: '/api/data/v9.2/b', noAnswer: true })
      .expect({ method: 'POST', path: '/api/data/v9.2/c', anyBody: true, permission: true });
  }
  await assert.rejects(api.httpClient.get(`${API}/a`), { code: 'ECONNRESET' });
  await assert.rejects(api.httpClient.get(`${API}/b`), { code: 'ETIMEDOUT' });
  const denied = await api.httpClient.post(`${API}/c`, {});
  assert.deepEqual([denied.status, denied.body], [403, JSON.parse(JSON.stringify(PERMISSION_BODY))]);

  assert.deepEqual(await api.send({ method: 'GET', url: `${API}/a` }), { kind: 'no-answer', cause: 'reset', phase: 'during-body', status: 200, headers: { etag: ['W/"1"'] } });
  assert.deepEqual(await api.send({ method: 'GET', url: `${API}/b` }), { kind: 'no-answer', cause: 'timeout', phase: 'before-headers' });
  const portDenied = await api.send({ method: 'POST', url: `${API}/c`, body: new Uint8Array([123, 125]) });
  assert.equal(portDenied.kind, 'reply');
  assert.equal(portDenied.status, 403);
  assert.deepEqual(portDenied.headers, { 'content-type': ['application/json'] });
  assert.deepEqual(JSON.parse(Buffer.from(portDenied.body).toString('utf8')), JSON.parse(JSON.stringify(PERMISSION_BODY)));
  assert.deepEqual([...api.sent.at(-1).body], [123, 125]);
  api.assertDone();
});

test('the send face returns exact bytes and array headers; it refuses a non-byte body, and records it', async () => {
  const api = createStrictWebApi();
  api.expect({ method: 'GET', path: '/api/data/v9.2/x', reply: { status: 200, headers: { 'OData-Version': '4.0' }, body: '' } });
  const answer = await api.send({ method: 'GET', url: `${API}/x` });
  assert.deepEqual([answer.kind, answer.status, answer.headers, answer.body.length], ['reply', 200, { 'odata-version': ['4.0'] }, 0]);
  assert.ok(answer.body instanceof Uint8Array);
  await assert.rejects(api.send({ method: 'POST', url: `${API}/x`, body: '{}' }), /body must be bytes/);
  assert.throws(() => api.assertDone(), /malformed: send POST .*body must be bytes/);
});

test('a delayed answer waits on the injected timer', async () => {
  const timers = [];
  const api = createStrictWebApi({ setTimeout: (fn, ms) => timers.push({ fn, ms }) });
  api.expect({ method: 'GET', path: '/api/data/v9.2/slow', delayMs: 5000, reply: { status: 200, body: { ok: true } } });
  let settled = false;
  const pending = api.httpClient.get(`${API}/slow`).then((r) => { settled = true; return r; });
  await Promise.resolve();
  assert.deepEqual([settled, timers.length, timers[0].ms], [false, 1, 5000]);
  timers[0].fn();
  assert.deepEqual((await pending).body, { ok: true });
  api.assertDone();
});

test('malformed expectations are refused when declared', () => {
  const api = createStrictWebApi();
  assert.throws(() => api.expect({ method: 'GET', path: 'accounts', reply: { status: 200 } }), /absolute path/);
  assert.throws(() => api.expect({ method: 'GET', path: '/a' }), /exactly one/);
  assert.throws(() => api.expect({ method: 'GET', path: '/a', notSent: true }), /notSent is \{ cause \}/);
  assert.throws(() => api.expect({ method: 'POST', path: '/a', body: '', anyBody: true, reply: { status: 204 } }), /body or anyBody/);
  assert.throws(() => api.expect({ method: 'GET', path: '/a', reply: { status: 200 }, noAnswer: true }), /exactly one/);
  assert.throws(() => api.expect({ method: 'GET', path: '/a', noAnswer: true, delayMs: 1 }), /delayMs/);
});

// ── Planted: inputs that once slipped past the fake; each must make it fail (or refuse), not pass ──

const vm = require('node:vm');
const fails = (api, pattern) => assert.throws(() => api.assertDone(), pattern);

test('planted: a malformed attempt is recorded before it is refused, so a caught rejection still fails assertDone', async () => {
  const api = createStrictWebApi();
  await api.send({ method: 'POST', url: `${API}/x`, body: '{}' }).catch(() => null);
  await api.httpClient.post(42, 'a').catch(() => null);
  assert.equal(api.sent.length, 2);
  fails(api, /malformed: .*body must be bytes[\s\S]*malformed: .*url/);
});

test('planted: bytes made in another realm are bytes', async () => {
  const api = createStrictWebApi();
  api.expect({ method: 'POST', path: '/api/data/v9.2/x', body: 'a', reply: { status: 204 } });
  const answer = await api.send({ method: 'POST', url: `${API}/x`, body: vm.runInNewContext('new Uint8Array([0x61])') });
  assert.equal(answer.status, 204);
  api.assertDone();
});

test('planted: failure state is private — nothing a test can reach clears it', async () => {
  const api = createStrictWebApi();
  await api.httpClient.get(`${API}/nothing`).catch(() => null);
  if (Array.isArray(api.unexpected)) api.unexpected.length = 0;
  api.sent.length = 0;
  fails(api, /unexpected I\/O/);
  assert.equal(api.sent.length, 1);
});

test('planted: an empty body declared does not match an absent one, nor the reverse; an undeclared body is a mismatch', async () => {
  const api = createStrictWebApi();
  api.expect({ method: 'POST', path: '/api/data/v9.2/e', body: '', reply: { status: 204 } })
    .expect({ method: 'POST', path: '/api/data/v9.2/n', body: null, reply: { status: 204 } })
    .expect({ method: 'POST', path: '/api/data/v9.2/u', reply: { status: 204 } });
  await assert.rejects(api.httpClient.post(`${API}/e`, undefined), /unexpected I\/O/);
  await assert.rejects(api.httpClient.post(`${API}/n`, ''), /unexpected I\/O/);
  await assert.rejects(api.httpClient.post(`${API}/u`, { a: 1 }), /unexpected I\/O/);
  assert.match(api.problems().join('\n'), /a body where none was expected[\s\S]*no body where one was expected|no body where one was expected[\s\S]*a body where none was expected/);
});

test('planted: a declared header is enforced (If-Match, the solution header), and can be declared absent', async () => {
  const api = createStrictWebApi();
  api.expect({ method: 'PATCH', path: '/api/data/v9.2/a(1)', headers: { 'If-Match': 'A' }, anyBody: true, reply: { status: 204 } })
    .expect({ method: 'POST', path: '/api/data/v9.2/b', headers: { 'MSCRM.SolutionUniqueName': 'ContosoCore' }, anyBody: true, reply: { status: 204 } })
    .expect({ method: 'PATCH', path: '/api/data/v9.2/c(1)', headers: { 'If-Match': null }, anyBody: true, reply: { status: 204 } });
  await assert.rejects(api.httpClient.patch(`${API}/a(1)`, {}, { headers: { 'If-Match': 'B' } }), /unexpected I\/O/);
  await assert.rejects(api.httpClient.post(`${API}/b`, {}, { headers: {} }), /unexpected I\/O/);
  await assert.rejects(api.httpClient.patch(`${API}/c(1)`, {}, { headers: { 'if-match': '*' } }), /unexpected I\/O/);
  await api.httpClient.patch(`${API}/a(1)`, {}, { headers: { 'if-match': 'A' } });
  await api.httpClient.post(`${API}/b`, {}, { headers: { 'MSCRM.SolutionUniqueName': 'ContosoCore' } });
  await api.httpClient.patch(`${API}/c(1)`, {});
  assert.equal(api.problems().length, 3);
});

test('planted: the query is exact unless the expectation declares any query; a fragment or userinfo is refused', async () => {
  const api = createStrictWebApi();
  api.expect({ method: 'GET', path: '/api/data/v9.2/q', reply: { status: 200, body: {} } })
    .expect({ method: 'GET', path: '/api/data/v9.2/w', anyQuery: true, reply: { status: 200, body: {} } });
  await assert.rejects(api.httpClient.get(`${API}/q?$top=1`), /unexpected I\/O/);
  await assert.rejects(api.httpClient.get(`${API}/q#frag`), /unexpected I\/O/);
  await assert.rejects(api.httpClient.get(`https://user:pw@contoso.crm.dynamics.com/api/data/v9.2/q`), /unexpected I\/O/);
  await api.httpClient.get(`${API}/q`);
  await api.httpClient.get(`${API}/w?$top=1`);
  assert.match(api.problems().join('\n'), /expected no query[\s\S]*a fragment[\s\S]*userinfo/);
  assert.throws(() => api.expect({ method: 'GET', path: '/a#b', reply: { status: 200 } }), /fragment/);
});

test('planted: repeated response headers keep every value under the lower-cased name', async () => {
  const api = createStrictWebApi();
  api.expect({ method: 'GET', path: '/api/data/v9.2/t', torn: { status: 200, headers: { ETag: 'a', etag: 'b' } } });
  assert.deepEqual((await api.send({ method: 'GET', url: `${API}/t` })).headers, { etag: ['a', 'b'] });
});

test('planted: not-sent is a declarable outcome on both faces', async () => {
  const api = createStrictWebApi();
  api.expect({ method: 'GET', path: '/api/data/v9.2/o', notSent: { cause: 'offline' } })
    .expect({ method: 'GET', path: '/api/data/v9.2/o', notSent: { cause: 'offline' } });
  assert.deepEqual(await api.send({ method: 'GET', url: `${API}/o` }), { kind: 'not-sent', cause: 'offline' });
  await assert.rejects(api.httpClient.get(`${API}/o`), { code: 'NOT_SENT' });
  api.assertDone();
});

test('planted: a reply queued but not yet delivered fails assertDone', async () => {
  const timers = [];
  const api = createStrictWebApi({ setTimeout: (fn, ms) => timers.push({ fn, ms }) });
  api.expect({ method: 'GET', path: '/api/data/v9.2/slow', delayMs: 10, reply: { status: 200, body: {} } });
  const pending = api.httpClient.get(`${API}/slow`);
  fails(api, /not yet delivered: GET .*slow/);
  timers[0].fn();
  await pending;
  api.assertDone();
});

// A call must never throw synchronously and must leave its record even when its arguments cannot be read or converted:
// otherwise code that catches the failure leaves assertDone green.
async function settles(call) {
  let thrown = null;
  let promise;
  try { promise = call(); } catch (error) { thrown = error; }
  assert.equal(thrown, null, 'the fake threw synchronously instead of rejecting');
  await promise.catch(() => null);
}

test('planted: an attempt whose body or headers cannot be converted is still recorded, and fails assertDone', async () => {
  const cyclic = {};
  cyclic.self = cyclic;
  const tagged = { [Symbol.toStringTag]: 'Uint8Array', length: 1, 0: 97 };
  const hostile = { get method() { throw new Error('a getter on the call'); } };
  const throwingHeaders = { get 'If-Match'() { throw new Error('a getter on a header'); } };
  for (const [label, call] of [
    ['a cyclic body', (api) => api.httpClient.post(`${API}/r`, cyclic)],
    ['an object only tagged as bytes', (api) => api.send({ method: 'POST', url: `${API}/r`, body: tagged })],
    ['a call object whose getter throws', (api) => api.send(hostile)],
    ['a header getter that throws', (api) => api.httpClient.get(`${API}/r`, { headers: throwingHeaders })],
    ['a header value that is an object', (api) => api.httpClient.get(`${API}/r`, { headers: { 'If-Match': { toString() { return 'A'; } } } })],
  ]) {
    const api = createStrictWebApi();
    api.expect({ method: label === 'an object only tagged as bytes' || label === 'a cyclic body' ? 'POST' : 'GET', path: '/api/data/v9.2/r', anyBody: true, reply: { status: 204 } });
    await settles(() => call(api));
    assert.equal(api.sent.length, 1, `${label}: not recorded`);
    assert.ok(api.sent[0].malformed, `${label}: not marked malformed`);
    assert.throws(() => api.assertDone(), /unexpected I\/O: malformed/, `${label}: assertDone passed`);
  }
});

test('planted: a header named constructor or __proto__ is an ordinary header', async () => {
  const api = createStrictWebApi();
  api.expect({ method: 'GET', path: '/api/data/v9.2/h', headers: { constructor: 'value', ['__proto__']: 'p' }, reply: { status: 200, headers: { constructor: 'c' }, body: {} } });
  const headers = { constructor: 'value' };
  Object.defineProperty(headers, '__proto__', { value: 'p', enumerable: true });
  await api.httpClient.get(`${API}/h`, { headers });
  await settles(() => api.httpClient.get(`${API}/h`, { headers: { constructor: 'value' } }));
  assert.deepEqual([api.sent[0].headers.constructor, api.sent[0].headers.__proto__], [['value'], ['p']]);
  assert.equal(Object.getPrototypeOf(api.sent[0].headers), null);
  assert.throws(() => api.assertDone(), /unexpected I\/O: GET .*\/h: nothing \(more\) expected/);
});

test('planted: two identical requests in flight are two answers not yet delivered', async () => {
  const timers = [];
  const api = createStrictWebApi({ setTimeout: (fn, ms) => timers.push({ fn, ms }) });
  api.expect({ method: 'GET', path: '/api/data/v9.2/r', delayMs: 10, reply: { status: 200, body: {} } })
    .expect({ method: 'GET', path: '/api/data/v9.2/r', delayMs: 10, reply: { status: 200, body: {} } });
  const first = api.httpClient.get(`${API}/r`);
  const second = api.httpClient.get(`${API}/r`);
  timers[0].fn();
  await first;
  fails(api, /not yet delivered: GET .*\/r/);
  timers[1].fn();
  await second;
  api.assertDone();
});

test('planted: a snapshot of sent cannot change the record', async () => {
  const api = createStrictWebApi();
  api.expect({ method: 'POST', path: '/api/data/v9.2/r', body: 'a', headers: { 'x-test': 'one' }, reply: { status: 204 } });
  await api.httpClient.post(`${API}/r`, 'a', { headers: { 'X-Test': 'one' } });
  const snapshot = api.sent;
  snapshot[0].headers['x-test'].push('two');
  snapshot[0].body[0] = 0x62;
  snapshot[0].method = 'GET';
  assert.deepEqual([api.sent[0].headers['x-test'], api.sent[0].body.toString('utf8'), api.sent[0].method], [['one'], 'a', 'POST']);
});

test('planted: declared headers are normalized as sent headers are: case-variant names are one header, values in order', async () => {
  const api = createStrictWebApi();
  api.expect({ method: 'GET', path: '/api/data/v9.2/r', headers: { 'if-match': 'A', 'IF-MATCH': 'B' }, reply: { status: 200, body: {} } })
    .expect({ method: 'GET', path: '/api/data/v9.2/r', headers: { 'If-Match': ['A', 'B'] }, reply: { status: 200, body: {} } })
    .expect({ method: 'GET', path: '/api/data/v9.2/r', headers: { 'If-Match': ['A', 'B'] }, reply: { status: 200, body: {} } });
  await api.httpClient.get(`${API}/r`, { headers: { 'If-Match': ['A', 'B'] } });
  await api.httpClient.get(`${API}/r`, { headers: { 'if-match': 'A', 'IF-MATCH': 'B' } });
  await settles(() => api.httpClient.get(`${API}/r`, { headers: { 'If-Match': ['B', 'A'] } }));
  assert.match(api.problems().join('\n'), /expected the header if-match: A, B/);
  assert.throws(() => api.expect({ method: 'GET', path: '/a', headers: { 'If-Match': null, 'if-match': 'A' }, reply: { status: 200 } }), /conflicting/);
  assert.throws(() => api.expect({ method: 'GET', path: '/a', headers: { 'If-Match': { v: 'A' } }, reply: { status: 200 } }), /not text/);
});

test('planted: an expectation path names a resource on the fake\'s origin, never userinfo or another host', () => {
  const api = createStrictWebApi();
  for (const path of ['//a:b@contoso.crm.dynamics.com/r', '//other.example.com/r', '/\\other.example.com/r', '/r#f']) {
    assert.throws(() => api.expect({ method: 'GET', path, reply: { status: 200 } }), /expect: /, path);
  }
  api.assertDone();
});

test('planted: the query option declares the query; it may not also be in the path', async () => {
  const api = createStrictWebApi();
  api.expect({ method: 'GET', path: '/api/data/v9.2/r', query: '$top=1', reply: { status: 200, body: {} } })
    .expect({ method: 'GET', path: '/api/data/v9.2/r', query: '?$top=2', reply: { status: 200, body: {} } });
  await settles(() => api.httpClient.get(`${API}/r`));
  await api.httpClient.get(`${API}/r?$top=1`);
  await api.httpClient.get(`${API}/r?$top=2`);
  assert.match(api.problems().join('\n'), /expected the query \?\$top=1/);
  assert.throws(() => api.expect({ method: 'GET', path: '/a?x=1', query: 'x=1', reply: { status: 200 } }), /query/);
  assert.throws(() => api.expect({ method: 'GET', path: '/a', query: 'x=1', anyQuery: true, reply: { status: 200 } }), /query/);
});

test('planted: queryInAnyOrder compares the parameters as a multiset, literally; it is not a wildcard', async () => {
  const api = createStrictWebApi();
  const any = (n) => { for (let i = 0; i < n; i += 1) api.expect({ method: 'GET', path: '/api/data/v9.2/r?a=1&b=2&x=%2f', queryInAnyOrder: true, reply: { status: 200, body: {} } }); };
  any(4);
  await api.httpClient.get(`${API}/r?x=%2f&b=2&a=1`);
  await settles(() => api.httpClient.get(`${API}/r?a=1&b=2`));
  await settles(() => api.httpClient.get(`${API}/r?a=1&b=2&x=%2f&a=1`));
  await settles(() => api.httpClient.get(`${API}/r?a=1&b=2&x=%2F`));
  assert.equal(api.problems().length, 3);
  assert.throws(() => api.expect({ method: 'GET', path: '/a', queryInAnyOrder: true, anyQuery: true, reply: { status: 200 } }), /query/);
});

test('an empty query is no query, as the URL standard reads it; percent-encoding is compared literally', async () => {
  const api = createStrictWebApi();
  api.expect({ method: 'GET', path: '/api/data/v9.2/r', reply: { status: 200, body: {} } })
    .expect({ method: 'GET', path: '/api/data/v9.2/r?x=%2f', reply: { status: 200, body: {} } });
  await api.httpClient.get(`${API}/r?`);
  await settles(() => api.httpClient.get(`${API}/r?x=%2F`));
  assert.match(api.problems().join('\n'), /expected the query \?x=%2f/);
});

test('planted: an expectation is validated when declared — its answer, its outcome kind and its mode flags', () => {
  const api = createStrictWebApi();
  const refused = [
    { method: 'GET', path: '/a', reply: null },
    { method: 'GET', path: '/a', reply: 'ok' },
    { method: 'GET', path: '/a', reply: {} },
    { method: 'GET', path: '/a', reply: { status: '200' } },
    { method: 'GET', path: '/a', reply: { status: 200, headers: { a: {} } } },
    { method: 'GET', path: '/a', reply: { status: 200, body: (() => { const b = {}; b.self = b; return b; })() } },
    { method: 'GET', path: '/a', reply: { status: 200, bogus: 1 } },
    { method: 'GET', path: '/a', torn: null },
    { method: 'GET', path: '/a', torn: { status: 200, body: 'x' } },
    { method: 'GET', path: '/a', timeout: true },
    { method: 'GET', path: '/a', reply: { status: 200 }, noReply: true },
    { method: 'GET', path: '/a', noAnswer: 'true' },
    { method: 'GET', path: '/a', permission: 'yes' },
    { method: 'GET', path: '/a', reply: { status: 200 }, anyQuery: 'false' },
    { method: 'GET', path: '/a', reply: { status: 200 }, queryInAnyOrder: 1 },
    { method: 'GET', path: '/a', reply: { status: 200 }, anyBody: 'no' },
    { method: 'GET', path: '/a', reply: { status: 200 }, delayMs: -1 },
    { method: 'GET', path: '/a', reply: { status: 200 }, delayMs: '5' },
    null,
  ];
  const accepted = refused.filter((e) => { try { api.expect(e); return true; } catch (error) { return !(error instanceof TypeError); } });
  assert.deepEqual(accepted, []);
  api.assertDone();
});

test('planted: an answer is taken when declared, so a later change to it, or a getter that throws on a second read, changes nothing', async () => {
  const api = createStrictWebApi();
  let reads = 0;
  const reply = { status: 200, body: { get n() { reads += 1; if (reads > 1) throw new Error('read twice'); return 1; } } };
  api.expect({ method: 'GET', path: '/api/data/v9.2/a', reply });
  api.expect({ method: 'POST', path: '/api/data/v9.2/b', reply: { status: 201 } });
  reply.status = 500;
  reply.headers = { a: {} };
  const got = await api.httpClient.get(`${API}/a`);
  const bytes = await api.send({ method: 'POST', url: `${API}/b` });
  assert.deepEqual([got.status, got.body, reads, bytes.status], [200, { n: 1 }, 1, 201]);
  api.assertDone();
});

test('planted: a failure while building an answer is not a completed reply, and neither face throws synchronously', async () => {
  const api = createStrictWebApi({ setTimeout: () => { throw new Error('no timer'); } });
  api.expect({ method: 'GET', path: '/api/data/v9.2/a', delayMs: 1, reply: { status: 200 } });
  api.expect({ method: 'GET', path: '/api/data/v9.2/b', delayMs: 1, reply: { status: 200 } });
  let client;
  let bytes;
  assert.doesNotThrow(() => { client = api.httpClient.get(`${API}/a`); });
  assert.doesNotThrow(() => { bytes = api.send({ method: 'GET', url: `${API}/b` }); });
  await assert.rejects(client);
  await assert.rejects(bytes);
  fails(api, /an answer could not be built: GET .*\/a[\s\S]*an answer could not be built: GET .*\/b/);
});

// ---- port mode: the byte face as the engine's `http` port (ports/http.js) ----------------------------------------------
const { createCancelController } = require('../../../../../plugins/model-apps/engine/ports/cancel.js');
const { checkHttpOutcome, HTTP_CAUSES, NOT_SENT_ONLY_CAUSES } = require('../../../../../plugins/model-apps/engine/ports/http.js');

// A hand-stepped clock and timer queue: `now` is the port's clock, the timers are the ones the fake waits on.
function manualTime(start = 1_000_000) {
  const state = { now: start, next: 1 };
  const timers = new Map();
  return {
    now: () => state.now,
    setTimeout: (fn, ms) => { const id = state.next; state.next += 1; timers.set(id, { at: state.now + ms, fn }); return id; },
    clearTimeout: (id) => { timers.delete(id); },
    pending: () => timers.size,
    advance(ms) {
      state.now += ms;
      for (const [id, timer] of [...timers].sort((a, b) => a[1].at - b[1].at)) {
        if (timer.at <= state.now && timers.has(id)) { timers.delete(id); timer.fn(); }
      }
    },
  };
}
const AUDIENCE = 'dataverse';
function portApi(time, extra = {}) {
  return createStrictWebApi({ setTimeout: time.setTimeout, clearTimeout: time.clearTimeout, port: { now: time.now, allow: { [AUDIENCE]: [ORIGIN] }, ...extra } });
}
function call(time, overrides = {}) {
  return { method: 'GET', url: `${API}/x`, headers: {}, audience: AUDIENCE, deadlineMs: time.now() + 30_000, maxResponseBytes: 1024, cancel: createCancelController().signal, ...overrides };
}
const outcomeOk = (outcome) => assert.deepEqual(checkHttpOutcome(outcome), [], JSON.stringify(outcome));

test('port mode: a reply keeps repeated header values separate under the lower-cased name, and the exact bytes', async () => {
  const time = manualTime();
  const api = portApi(time);
  api.expect({ method: 'GET', path: '/api/data/v9.2/x', reply: { status: 200, headers: { 'Set-Thing': ['a', 'b'], ETag: 'W/"1"' }, body: 'hello' } });
  const answer = await api.send(call(time));
  outcomeOk(answer);
  assert.deepEqual([answer.kind, answer.status, answer.headers, Buffer.from(answer.body).toString()], ['reply', 200, { 'set-thing': ['a', 'b'], etag: ['W/"1"'] }, 'hello']);
  api.assertDone();
});

test('port mode: a call that breaks the contract is not sent (cause other), consumes nothing, and fails assertDone', async () => {
  const cases = [
    (time) => { const c = call(time); delete c.deadlineMs; return c; },
    (time) => call(time, { headers: { Cookie: 'a=1' } }),
    (time) => call(time, { headers: { MSCRMCallerID: '00000000-0000-0000-0000-000000000002' } }),
    (time) => call(time, { headers: { CallerObjectId: '00000000-0000-0000-0000-000000000002' } }),
    (time) => call(time, { headers: { 'Proxy-Authorization': 'Basic x' } }),
    (time) => call(time, { headers: { Authorization: 'Bearer abc' } }), // the host signs: JavaScript sets no credential
    (time) => call(time, { headers: { accept: 'a', Accept: 'b' } }),
    (time) => call(time, { body: 'text, not bytes' }),
    (time) => call(time, { extra: 1 }),
  ];
  for (const make of cases) {
    const time = manualTime();
    const api = portApi(time);
    api.expect({ method: 'GET', path: '/api/data/v9.2/x', reply: { status: 200 } });
    const answer = await api.send(make(time));
    assert.deepEqual(answer, { kind: 'not-sent', cause: 'other' });
    assert.match(api.problems().join('\n'), /refused: the call breaks the http contract/);
    // The expectation is still queued: the refused call consumed nothing.
    assert.deepEqual((await api.send(call(time))).status, 200);
  }
});

test('port mode: the engine shape allows exactly one bearer authorization header; freshCredential is the host shape only', async () => {
  const time = manualTime();
  const engine = portApi(time, { credentials: 'engine' });
  engine.expect({ method: 'GET', path: '/api/data/v9.2/x', headers: { authorization: 'Bearer abc' }, reply: { status: 200 } });
  assert.equal((await engine.send(call(time, { headers: { Authorization: 'Bearer abc' } }))).status, 200);
  assert.deepEqual(await engine.send(call(time, { freshCredential: true })), { kind: 'not-sent', cause: 'other' });
  const host = portApi(time);
  host.expect({ method: 'GET', path: '/api/data/v9.2/x', reply: { status: 200 } });
  assert.equal((await host.send(call(time, { freshCredential: true }))).status, 200);
  host.assertDone();
});

test('port mode: an origin not allow-listed for the audience is refused before anything is sent', async () => {
  const time = manualTime();
  const api = portApi(time);
  api.expect({ method: 'GET', path: '/api/data/v9.2/x', reply: { status: 200 } });
  for (const overrides of [
    { url: 'https://other.crm.dynamics.com/api/data/v9.2/x' },
    { audience: 'graph' },
    { url: 'https://user@contoso.crm.dynamics.com/api/data/v9.2/x' },
    { url: `${API}/x#frag` },
    { url: 'not a url' },
  ]) {
    assert.deepEqual(await api.send(call(time, overrides)), { kind: 'not-sent', cause: 'refused-url' }, JSON.stringify(overrides));
  }
  assert.match(api.problems().join('\n'), /refused: the url is not allowed for the audience/);
  assert.equal((await api.send(call(time))).status, 200);
});

test('port mode: every origin the allow-list names is served; an expectation names its origin, and only a served one', async () => {
  const time = manualTime();
  const GRAPH = 'https://graph.contoso.com';
  const api = portApi(time, { allow: { [AUDIENCE]: [ORIGIN], graph: [GRAPH] } });
  api.expect({ origin: GRAPH, method: 'GET', path: '/v1.0/me', reply: { status: 200, body: 'g' } });
  api.expect({ method: 'GET', path: '/api/data/v9.2/x', reply: { status: 200, body: 'd' } });
  assert.throws(() => api.expect({ origin: 'https://other.contoso.com', method: 'GET', path: '/x', reply: { status: 200 } }), /not an origin this fake serves/);
  assert.throws(() => api.expect({ origin: `${GRAPH}/path`, method: 'GET', path: '/x', reply: { status: 200 } }), /an origin, not a URL/);
  const graph = await api.send(call(time, { url: `${GRAPH}/v1.0/me`, audience: 'graph' }));
  assert.equal(Buffer.from(graph.body).toString(), 'g');
  assert.equal(Buffer.from((await api.send(call(time))).body).toString(), 'd');
  // Served is not allowed: the graph origin under the dataverse audience is still refused before anything is sent.
  api.expect({ origin: GRAPH, method: 'GET', path: '/v1.0/me', reply: { status: 200 } });
  assert.deepEqual(await api.send(call(time, { url: `${GRAPH}/v1.0/me` })), { kind: 'not-sent', cause: 'refused-url' });
  assert.equal((await api.send(call(time, { url: `${GRAPH}/v1.0/me`, audience: 'graph' }))).status, 200);
});

test('port mode: an already cancelled call, or one past its deadline, is not sent and consumes nothing', async () => {
  const time = manualTime();
  const api = portApi(time);
  api.expect({ method: 'GET', path: '/api/data/v9.2/x', reply: { status: 200 } });
  const controller = createCancelController();
  controller.cancel();
  assert.deepEqual(await api.send(call(time, { cancel: controller.signal })), { kind: 'not-sent', cause: 'cancelled' });
  assert.deepEqual(await api.send(call(time, { deadlineMs: time.now() })), { kind: 'not-sent', cause: 'timeout' });
  assert.deepEqual(api.problems(), []);
  assert.equal((await api.send(call(time))).status, 200);
  api.assertDone();
});

test('port mode: maxResponseBytes is enforced on the body — over it the answer is no-answer too-large during the body', async () => {
  const time = manualTime();
  const api = portApi(time);
  api.expect({ method: 'GET', path: '/api/data/v9.2/x', reply: { status: 200, headers: { 'content-type': 'text/plain' }, body: 'x'.repeat(11) } });
  api.expect({ method: 'GET', path: '/api/data/v9.2/x', reply: { status: 200, body: 'x'.repeat(10) } });
  const over = await api.send(call(time, { maxResponseBytes: 10 }));
  outcomeOk(over);
  assert.deepEqual(over, { kind: 'no-answer', cause: 'too-large', phase: 'during-body', status: 200, headers: { 'content-type': ['text/plain'] } });
  assert.equal((await api.send(call(time, { maxResponseBytes: 10 }))).body.length, 10);
  api.assertDone();
});

test('port mode: a delayed answer races the deadline and the cancellation; the loser\'s timer is cleared', async () => {
  const time = manualTime();
  const api = portApi(time);
  api.expect({ method: 'GET', path: '/api/data/v9.2/x', delayMs: 5000, reply: { status: 200 } });
  api.expect({ method: 'GET', path: '/api/data/v9.2/x', delayMs: 5000, reply: { status: 200 } });
  api.expect({ method: 'GET', path: '/api/data/v9.2/x', delayMs: 5000, reply: { status: 204 } });

  const late = api.send(call(time, { deadlineMs: time.now() + 1000 }));
  await Promise.resolve();
  time.advance(1000);
  const timedOut = await late;
  outcomeOk(timedOut);
  assert.deepEqual(timedOut, { kind: 'no-answer', cause: 'timeout', phase: 'before-headers' });
  assert.equal(time.pending(), 0);

  const controller = createCancelController();
  const cancelled = api.send(call(time, { cancel: controller.signal }));
  await Promise.resolve();
  controller.cancel();
  assert.deepEqual(await cancelled, { kind: 'no-answer', cause: 'cancelled', phase: 'before-headers' });
  assert.equal(time.pending(), 0);

  const onTime = api.send(call(time));
  await Promise.resolve();
  time.advance(5000);
  assert.equal((await onTime).status, 204);
  assert.equal(time.pending(), 0);
  api.assertDone();
});

test('port mode: `lost` injects each no-answer cause and phase; it is validated when declared', async () => {
  const time = manualTime();
  const api = portApi(time);
  const lostCauses = HTTP_CAUSES.filter((cause) => !NOT_SENT_ONLY_CAUSES.includes(cause));
  for (const cause of lostCauses) {
    api.expect({ method: 'GET', path: '/api/data/v9.2/x', lost: { cause, phase: 'before-headers' } });
    api.expect({ method: 'GET', path: '/api/data/v9.2/x', lost: { cause, phase: 'during-body', status: 200, headers: { ETag: 'W/"2"' } } });
  }
  for (const cause of lostCauses) {
    const before = await api.send(call(time));
    const during = await api.send(call(time));
    outcomeOk(before);
    outcomeOk(during);
    assert.deepEqual(before, { kind: 'no-answer', cause, phase: 'before-headers' });
    assert.deepEqual(during, { kind: 'no-answer', cause, phase: 'during-body', status: 200, headers: { etag: ['W/"2"'] } });
  }
  api.assertDone();
  for (const bad of [
    { cause: 'refused-url', phase: 'before-headers' },
    { cause: 'no-credential', phase: 'before-headers' },
    { cause: 'offline', phase: 'before-headers' },
    { cause: 'reset', phase: 'later' },
    { cause: 'reset', phase: 'before-headers', status: 200 },
    { cause: 'reset', phase: 'during-body' },
    { cause: 'reset', phase: 'during-body', status: 200, extra: 1 },
    null,
  ]) {
    assert.throws(() => api.expect({ method: 'GET', path: '/api/data/v9.2/x', lost: bad }), /expect: lost/, JSON.stringify(bad));
  }
  assert.throws(() => api.expect({ method: 'GET', path: '/api/data/v9.2/x', notSent: { cause: 'offline' } }), /expect: notSent/);
});

test('`lost` on the SDK face rejects as a Node transport does', async () => {
  const api = createStrictWebApi();
  api.expect({ method: 'GET', path: '/api/data/v9.2/x', lost: { cause: 'reset', phase: 'during-body', status: 200 } });
  api.expect({ method: 'GET', path: '/api/data/v9.2/x', lost: { cause: 'timeout', phase: 'before-headers' } });
  api.expect({ method: 'GET', path: '/api/data/v9.2/x', lost: { cause: 'tls', phase: 'before-headers' } });
  await assert.rejects(api.httpClient.get(`${API}/x`), { code: 'ECONNRESET' });
  await assert.rejects(api.httpClient.get(`${API}/x`), { code: 'ETIMEDOUT' });
  await assert.rejects(api.httpClient.get(`${API}/x`), { code: 'NO_ANSWER', cause: 'tls' });
  api.assertDone();
});

test('port mode: the options are checked when the fake is made', () => {
  const time = manualTime();
  assert.throws(() => createStrictWebApi({ port: { allow: { [AUDIENCE]: [ORIGIN] } } }), /port: now/);
  assert.throws(() => createStrictWebApi({ port: { now: time.now } }), /port: allow/);
  assert.throws(() => createStrictWebApi({ port: { now: time.now, allow: { [AUDIENCE]: [ORIGIN] }, credentials: 'nobody' } }), /port: credentials/);
});
