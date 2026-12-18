'use strict'; // @test area=hosts layer=unit kind=behaviour
// The engine's HTTP client policy (engine/transport/http-client.js) loaded into a bare V8 context — no Buffer, URL, timers,
// Date.now or Math.random — and driven only through what a host hands it. scripts/host/sdk-http-client.js makes the same client
// with Node's answers; its own tests (scripts/tests/sdk-http-client*.test.js) hold the behaviour, this file that nothing of
// Node is needed for it.

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { loadBare } = require('./helpers/bare-vm.js');
const { nodeUrlFacts } = require('./helpers/node-url-facts.js');

const ORG = 'https://contoso.crm.dynamics.com';
const TOKEN = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.engine-transport-test-token';

// What a host hands the client besides its socket.
const bareHost = () => ({
  request: async () => ({ statusCode: 204, headers: {}, body: '' }),
  getToken: () => TOKEN,
  now: () => Date.UTC(2026, 0, 1),
  random: () => 0.5,
  sleep: async () => {},
  parseDate: (text) => Date.parse(text),
  dataverseOrigin: (text) => (text === ORG ? ORG : null),
  url: { parse: (text) => nodeUrlFacts(text) },
});
function bareClient(answers, extra = {}) {
  const { exports: { client: engine, hooks }, context } = loadBare({ client: 'transport/http-client.js', hooks: 'transport/send-hooks.js' });
  const sent = [];
  const slept = [];
  const host = {
    ...bareHost(),
    request: async (opts) => {
      sent.push(opts);
      const next = answers.shift();
      return typeof next === 'function' ? next(context) : next;
    },
    sleep: async (ms) => { slept.push(ms); },
    ...extra,
  };
  return { engine, hooks, context, sent, slept, client: engine.createHttpClient(ORG, host) };
}

test('the client asks its host for everything it needs, by name', () => {
  const { exports: { client: engine } } = loadBare({ client: 'transport/http-client.js' });
  assert.throws(() => engine.createHttpClient(ORG, {}), (e) => e.name === 'TypeError' && /must supply request, getToken, now, random, sleep, parseDate, dataverseOrigin, url$/.test(e.message));
  assert.throws(() => engine.createHttpClient(ORG), /must supply/);
});

test('in a bare context: a throttled read waits what the answer asked (an HTTP date, read by the host) and is sent again', async () => {
  const askedAt = new Date(Date.UTC(2026, 0, 1) + 7000).toUTCString();
  const { client, sent, slept } = bareClient([
    { statusCode: 429, headers: { 'retry-after': askedAt }, body: '' },
    { statusCode: 200, headers: {}, body: '{"value":[1]}' },
  ]);
  const res = await client.get(`${ORG}/api/data/v9.2/accounts`);
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(JSON.stringify(res.body)), { value: [1] });
  assert.equal(sent.length, 2);
  assert.equal(sent[0].headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(sent[0].timeout, 60000, 'a read keeps its idle limit');
  assert.deepEqual(slept, [7000]);
});

test('in a bare context: a write goes out once as JSON text with its idle limit, and a failure answer loses the token', async () => {
  const { client, sent } = bareClient([{ statusCode: 400, headers: { 'x-echo': TOKEN }, body: JSON.stringify({ error: { message: `bad ${TOKEN}` } }) }]);
  const res = await client.post(`${ORG}/api/data/v9.2/accounts`, { name: 'a' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body, '{"name":"a"}');
  assert.equal(sent[0].headers['Content-Type'], 'application/json; charset=utf-8');
  assert.equal(sent[0].timeout, 300000);
  assert.equal(res.status, 400);
  assert.ok(!JSON.stringify(res.body).includes(TOKEN) && !JSON.stringify(res.headers).includes(TOKEN));
});

test('in a bare context: bytes go out as the host\'s bytes and an answer\'s bytes lose the token through the host\'s form', async () => {
  const hosted = [];
  const toHostBytes = (bytes) => { hosted.push(bytes); return bytes; };
  const { client, sent, context } = bareClient([
    (realm) => ({ statusCode: 404, headers: {}, body: vm.runInContext(`new Uint8Array(${JSON.stringify([...Buffer.from(`no ${TOKEN}`)])})`, realm) }),
  ], { toHostBytes });
  const body = vm.runInContext('new Uint8Array([60, 255, 0])', context);
  const res = await client.patchRaw(`${ORG}/api/data/v9.2/files(1)/filecontent`, body);
  assert.deepEqual([...sent[0].body], [60, 255, 0]);
  assert.equal(sent[0].headers['Content-Length'], '3');
  assert.equal(hosted.length, 2, 'the request body and the rewritten answer');
  assert.equal(Buffer.from(res.body).toString('utf8'), 'no <token>');
});

test('in a bare context: the token never goes to another origin, and an unparseable URL is refused unsent', async () => {
  const { client, sent } = bareClient([]);
  await assert.rejects(client.get('https://other.crm.dynamics.com/api/data/v9.2/accounts'), /to a different origin \(https:\/\/other\.crm\.dynamics\.com\)/);
  await assert.rejects(client.get('/api/data/v9.2/accounts'), /non-absolute URL/);
  assert.equal(sent.length, 0);
});

// Without the explicit gates (no `admitScope`: every client the build makes today), the caller's headers are read as they
// always were — the options' `headers` at each look, each value once per send — and a name given in two spellings leaves
// as two keys. Pinned, so the explicit gates' read-once snapshot cannot leak onto this path. With an `admitScope`, the
// request is sent with what it answers, and an answer that is not an object sends nothing.
test('in a bare context: without an admitScope the caller\'s headers are read at each look and sent as given; with one, the request carries what it answered', async () => {
  const counting = () => {
    const reads = { headers: 0, 'If-Match': 0, 'if-match': 0 };
    const headers = {};
    for (const k of ['If-Match', 'if-match']) Object.defineProperty(headers, k, { enumerable: true, get: () => { reads[k] += 1; return '"v1"'; } });
    return { reads, options: Object.defineProperty({}, 'headers', { enumerable: true, get: () => { reads.headers += 1; return headers; } }) };
  };
  const results = {};
  for (const [verb, body] of [['patch', { a: 1 }], ['patchRaw', Uint8Array.from([1, 2])]]) {
    const { client, sent } = bareClient([{ statusCode: 503, headers: {}, body: '' }, { statusCode: 204, headers: {}, body: '' }]);
    const { reads, options } = counting();
    await client[verb](`${ORG}/api/data/v9.2/accounts(1)`, body, options);
    results[verb] = { reads, sends: sent.map((o) => Object.keys(o.headers).filter((k) => /^if-match$/i.test(k)).map((k) => `${k}: ${o.headers[k]}`)) };
  }
  const twice = ['If-Match: "v1"', 'if-match: "v1"'];
  assert.deepEqual(results, {
    patch: { reads: { headers: 3, 'If-Match': 2, 'if-match': 2 }, sends: [twice, twice] },
    patchRaw: { reads: { headers: 7, 'If-Match': 2, 'if-match': 2 }, sends: [twice, twice] },
  });

  const given = [];
  for (const answer of [{ 'If-Match': '"v2"' }, undefined]) {
    const { client, sent } = bareClient([{ statusCode: 204, headers: {}, body: '' }], { admitScope: (_scope, facts) => { given.push(facts.headers); return answer; } });
    let out = 'ok';
    try { await client.patch(`${ORG}/api/data/v9.2/accounts(1)`, { a: 1 }, { headers: { 'if-match': '"v1"' } }); } catch (e) { out = `${e.name}: ${e.message}`; }
    given.push(out, sent.map((o) => Object.keys(o.headers).filter((k) => /^if-match$/i.test(k)).map((k) => `${k}: ${o.headers[k]}`)));
  }
  assert.deepEqual(JSON.parse(JSON.stringify(given)), [
    { 'if-match': '"v1"' }, 'ok', [['If-Match: "v2"']],
    { 'if-match': '"v1"' }, 'TypeError: createHttpClient: admitScope must answer the headers the request carries, synchronously, as plain data; its answer is undefined', [],
  ]);
});

// `admitScope` is one function, its answer plain data given synchronously; anything else sends nothing. Every value
// below is refused by name and the request never leaves: a promise or a thenable (a verdict nobody waited for — a rejected
// one is muted, not left unhandled), a primitive, an array, a class instance, a symbol key, an accessor (headers that
// answer differently each time they are read), a hidden property. The answer is copied, so the request carries what was
// checked. `admitScope` is read once when the client is made; a list, or anything but a function, is refused there.
test('in a bare context: admitScope is one function whose answer must be plain data, synchronously', async () => {
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    const accessor = Object.defineProperty({}, 'If-Match', { enumerable: true, get: () => '"v1"' });
    const hidden = Object.defineProperty({}, 'If-Match', { enumerable: false, value: '"v1"' });
    const answers = {
      undefined, null: null, true: true, text: 'If-Match', array: [], date: new Date(0), map: new Map(),
      promise: Promise.resolve({}), rejected: Promise.reject(new Error('later')), thenable: { then: () => {} },
      symbol: { [Symbol('k')]: 'v' }, accessor, hidden, fn: () => ({}),
    };
    const out = {};
    for (const [name, answer] of Object.entries(answers)) {
      const { client, sent } = bareClient([{ statusCode: 204, headers: {}, body: '' }], { admitScope: () => answer });
      try { await client.patch(`${ORG}/api/data/v9.2/accounts(1)`, { a: 1 }); out[name] = 'sent'; } catch (err) { out[name] = `${err.name}: ${err.message.replace(/^.*; its answer /, '')}`; }
      assert.equal(sent.length, 0, name);
    }
    assert.deepEqual(out, {
      undefined: 'TypeError: is undefined', null: 'TypeError: is null', true: 'TypeError: is a boolean', text: 'TypeError: is a string',
      array: 'TypeError: is an array', date: 'TypeError: is not a plain object (a promise, a class instance)', map: 'TypeError: is not a plain object (a promise, a class instance)',
      promise: 'TypeError: is not a plain object (a promise, a class instance)', rejected: 'TypeError: is not a plain object (a promise, a class instance)',
      thenable: 'TypeError: is a thenable', symbol: 'TypeError: has a symbol key', accessor: 'TypeError: has an accessor (If-Match)',
      hidden: 'TypeError: has a property that is not enumerable (If-Match)', fn: 'TypeError: is a function',
    });
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(unhandled, [], 'a refused rejected promise is muted');
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
  // A plain object of the host's realm, or one with no prototype, is accepted; what leaves is a copy of what was checked.
  const answer = { 'If-Match': '"v2"' };
  const ok = bareClient([{ statusCode: 204, headers: {}, body: '' }, { statusCode: 204, headers: {}, body: '' }], { admitScope: () => answer });
  await ok.client.patch(`${ORG}/api/data/v9.2/accounts(1)`, { a: 1 });
  answer['If-Match'] = '"changed"';
  assert.equal(ok.sent[0].headers['If-Match'], '"v2"');
  const bare = bareClient([{ statusCode: 204, headers: {}, body: '' }], { admitScope: () => Object.assign(Object.create(null), { 'If-Match': '"v3"' }) });
  await bare.client.patch(`${ORG}/api/data/v9.2/accounts(1)`, { a: 1 });
  assert.equal(bare.sent[0].headers['If-Match'], '"v3"');

  for (const given of [[() => ({})], 'check', { admit: () => ({}) }, true]) {
    assert.throws(() => bareClient([], { admitScope: given }), (err) => err.name === 'TypeError' && /admitScope must be one function \(several checks are composed by composeAdmission\)/.test(err.message), String(given));
  }
  let looks = 0;
  const once = Object.defineProperty({}, 'admitScope', { enumerable: true, get: () => { looks += 1; return () => ({}); } });
  const { engine } = bareClient([]);
  engine.createHttpClient(ORG, { ...bareHost(), ...once });
  assert.equal(looks, 1, 'admitScope is read once when the client is made');
});

// Every value of the admitted headers is what the wire takes (engine/ports/http.js `string | string[]`): one line of text,
// or a non-empty list of lines, copied. A promise, an object, a number, a boolean, nothing, a function, a line with CR or
// LF, an empty list, a list holding anything but lines or with a hole or a getter: refused by name, nothing sent, a promise
// muted. The same holds for the headers composeAdmission reads from the caller and for those its admission answers.
test('in a bare context: every admitted header value is one line of text or a list of them; anything else is refused unsent', async () => {
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    const values = {
      promise: Promise.resolve('"v1"'), rejected: Promise.reject(new Error('later')), object: { toString: () => '"v1"' }, number: 1, boolean: true,
      undefined, null: null, fn: () => '"v1"', crlf: '"v1"\r\nX-Injected: 1', nul: 'a\0b', empty: [], numbers: ['a', 2], promises: [Promise.resolve('a')],
      hole: [, 'a'], getter: Object.defineProperty(['a'], 0, { get: () => 'a', enumerable: true }),
    };
    const out = {};
    for (const [name, value] of Object.entries(values)) {
      const { client, sent } = bareClient([{ statusCode: 204, headers: {}, body: '' }], { admitScope: () => ({ 'If-Match': value }) });
      try { await client.patch(`${ORG}/api/data/v9.2/accounts(1)`, { a: 1 }); out[name] = 'sent'; } catch (err) { out[name] = err.message.replace(/^.*; its answer has a header value that /, ''); }
      assert.equal(sent.length, 0, name);
    }
    assert.deepEqual(out, {
      promise: 'is not text (If-Match: a promise)', rejected: 'is not text (If-Match: a promise)', object: 'is not text (If-Match: an object)',
      number: 'is not text (If-Match: a number)', boolean: 'is not text (If-Match: a boolean)', undefined: 'is not text (If-Match: undefined)',
      null: 'is not text (If-Match: null)', fn: 'is not text (If-Match: a function)', crlf: 'is not one line of text (If-Match)', nul: 'is not one line of text (If-Match)',
      empty: 'is an empty list (If-Match)', numbers: 'is not a list of lines of text (If-Match)', promises: 'is not a list of lines of text (If-Match)',
      hole: 'is not a list of lines of text (If-Match)', getter: 'is not a list of lines of text (If-Match)',
    });
    const { hooks } = bareClient([]);
    const asked = [];
    for (const [where, admitScope, options] of [
      ['caller', hooks.composeAdmission({ policies: [() => { asked.push('policy'); }], admission: (s, r) => r.headers }), { headers: { 'If-Match': Promise.reject(new Error('caller')) } }],
      ['admission', hooks.composeAdmission({ admission: () => ({ 'If-Match': { etag: '"v1"' } }) }), {}]]) {
      const c = bareClient([], { admitScope });
      await assert.rejects(c.client.post(`${ORG}/api/data/v9.2/accounts`, {}, options), /has a header value that is not text \(If-Match: an? (promise|object)\)/, where);
      assert.equal(c.sent.length, 0, where);
    }
    assert.deepEqual(asked, [], 'a caller header that is not text reaches no policy');
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(unhandled, [], 'a refused promise-valued header is muted');
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
  // Accepted: one line, and a list of lines (sent as a frozen copy: the caller's list changed later changes nothing).
  const list = ['"a"', '"b"'];
  const ok = bareClient([{ statusCode: 204, headers: {}, body: '' }], { admitScope: () => ({ 'If-Match': list, Prefer: 'return=representation' }) });
  await ok.client.patch(`${ORG}/api/data/v9.2/accounts(1)`, { a: 1 });
  list.push('"c"');
  assert.deepEqual([[...ok.sent[0].headers['If-Match']], Object.isFrozen(ok.sent[0].headers['If-Match']), ok.sent[0].headers.Prefer], [['"a"', '"b"'], true, 'return=representation']);
});

// composeAdmission: read policies, then the gate's admission — in that order, by construction. Every check is given the
// same frozen request (one reading of the caller's headers); a policy that throws stops the rest, so the admission is
// never asked and nothing is sent; only `undefined` admits, and every other answer of a policy is refused by name.
test('in a bare context: composeAdmission asks the read policies before the admission, each given one frozen reading of the request', async () => {
  const { hooks } = bareClient([]);
  const asked = [];
  const policy = (name, refuse = false) => (scope, request) => { asked.push([name, request]); if (refuse) throw new Error(`${name} refused`); };
  const admission = (scope, request) => { asked.push(['admission', request]); return { ...request.headers, 'X-Admitted': '1' }; };
  const policies = [policy('first'), policy('second')];
  const admitScope = hooks.composeAdmission({ policies, admission });
  // Changed after the composition was made: not read again.
  policies.unshift(policy('late', true));
  policies.length = 1;
  const { client, sent } = bareClient([{ statusCode: 204, headers: {}, body: '' }], { admitScope });
  await client.patch(`${ORG}/api/data/v9.2/accounts(1)`, { a: 1 }, { headers: { 'if-match': '"v1"' } });
  assert.deepEqual(asked.map(([name]) => name), ['first', 'second', 'admission']);
  assert.ok(asked.every(([, r]) => r === asked[0][1] && Object.isFrozen(r) && Object.isFrozen(r.headers)), 'one frozen request for every check');
  assert.deepEqual({ ...asked[0][1].headers }, { 'if-match': '"v1"' });
  assert.deepEqual([sent[0].headers['if-match'], sent[0].headers['X-Admitted']], ['"v1"', '1']);

  asked.length = 0;
  const refusing = bareClient([], { admitScope: hooks.composeAdmission({ policies: [policy('first'), policy('second', true), policy('third')], admission }) });
  await assert.rejects(refusing.client.post(`${ORG}/api/data/v9.2/accounts`, {}), /second refused/);
  assert.deepEqual([asked.map(([name]) => name), refusing.sent.length], [['first', 'second'], 0]);

  // An empty list is the admission alone (its answer still checked).
  asked.length = 0;
  const alone = bareClient([{ statusCode: 204, headers: {}, body: '' }], { admitScope: hooks.composeAdmission({ admission }) });
  await alone.client.post(`${ORG}/api/data/v9.2/accounts`, {});
  assert.deepEqual([asked.map(([name]) => name), alone.sent.length], [['admission'], 1]);
  const answering = bareClient([], { admitScope: hooks.composeAdmission({ admission: () => Promise.resolve({}) }) });
  await assert.rejects(answering.client.post(`${ORG}/api/data/v9.2/accounts`, {}), /its admission answered headers that is not a plain object/);
  assert.equal(answering.sent.length, 0);

  // Every answer of a policy but undefined is refused by name, and the admission is not asked.
  const out = {};
  for (const [name, answer] of Object.entries({ true: true, false: false, null: null, zero: 0, empty: '', object: {}, array: [], promise: Promise.resolve(), rejected: Promise.reject(new Error('no')), thenable: { then: () => {} }, fn: () => {} })) {
    asked.length = 0;
    const c = bareClient([], { admitScope: hooks.composeAdmission({ policies: [() => answer], admission }) });
    try { await c.client.post(`${ORG}/api/data/v9.2/accounts`, {}); out[name] = 'sent'; } catch (err) { out[name] = err.message.replace(/^composeAdmission: a request was not sent: read policy 0 answered (.*); a policy admits by answering nothing \(undefined\) and refuses by throwing$/, '$1'); }
    assert.deepEqual([asked.length, c.sent.length], [0, 0], name);
  }
  assert.deepEqual(out, { true: 'true', false: 'false', null: 'null', zero: 'a number', empty: 'a string', object: 'an object', array: 'an array', promise: 'a promise', rejected: 'a promise', thenable: 'an object', fn: 'a function' });

  // The caller's headers must be plain data, refused by name before any check is asked: a policy's own descriptor checks
  // are never hidden by a normalized copy (a getter's value read into a data property).
  for (const [headers, why] of [
    [Object.defineProperty({}, 'Accept', { enumerable: true, get: () => 'application/json' }), 'has an accessor (Accept)'],
    [Object.defineProperty({}, 'Accept', { enumerable: false, value: 'application/json' }), 'has a property that is not enumerable (Accept)'],
    [{ [Symbol('h')]: 'x' }, 'has a symbol key'], [['Accept'], 'is an array'], ['Accept: x', 'is a string']]) {
    asked.length = 0;
    const c = bareClient([], { admitScope: hooks.composeAdmission({ policies: [policy('first')], admission }) });
    await assert.rejects(c.client.post(`${ORG}/api/data/v9.2/accounts`, {}, { headers }), (err) => err.message === `composeAdmission: a request was not sent: its headers ${why}`);
    assert.deepEqual([asked.length, c.sent.length], [0, 0], why);
  }

  // Made wrong, it is refused when it is made.
  const p = policy('p');
  for (const [given, message] of [
    [{}, /an admission \(the gate run's admitScope\) is required/], [{ policies: [p] }, /an admission .* is required/],
    [{ policies: p, admission }, /policies must be a list of functions/], [{ policies: [p, 'x'], admission }, /read policy 1 is not a function/],
    [{ policies: [p, p], admission }, /one check is given twice/], [{ policies: [admission], admission }, /one check is given twice/]]) {
    assert.throws(() => hooks.composeAdmission(given), (err) => err.name === 'TypeError' && message.test(err.message));
  }
  assert.throws(() => hooks.composeAdmission(), /an admission .* is required/);
});

// `judgeAnswer`: every `get` answer (after its retries) is handed to it with the scope the request carried, and the caller
// is given what it answers; `nextPage` is the client's own `get`, not judged again. Without one, `get` is the client's
// plain call — not an async wrapper — so no turn is added to any read of a client the build makes today.
test('in a bare context: judgeAnswer is given each read\'s answer and the client\'s own get; without it get is the plain call', async () => {
  const plain = bareClient([]);
  assert.notEqual(plain.client.get.constructor.name, 'AsyncFunction');
  const judged = [];
  const { client, sent } = bareClient([
    { statusCode: 503, headers: {}, body: '' }, { statusCode: 200, headers: {}, body: '{"value":[1]}' }, { statusCode: 200, headers: {}, body: '{"value":[2]}' },
    { statusCode: 204, headers: {}, body: '' },
  ], {
    judgeAnswer: async (scope, request, response, port) => {
      judged.push([scope, request.method, request.url, response.status, port.factsOf(request.url).pathname]);
      const next = await port.nextPage(`${ORG}/api/data/v9.2/accounts?page=2`, request.options);
      return { status: response.status, body: { value: [...response.body.value, ...next.body.value] } };
    },
  });
  const res = await client.get(`${ORG}/api/data/v9.2/accounts`);
  assert.deepEqual(JSON.parse(JSON.stringify(res.body)), { value: [1, 2] });
  assert.deepEqual(judged, [[null, 'GET', `${ORG}/api/data/v9.2/accounts`, 200, '/api/data/v9.2/accounts']]);
  assert.equal(sent.length, 3, 'the retried first read, then the next page through the client\'s own get, judged once');
  await client.post(`${ORG}/api/data/v9.2/accounts`, {});
  assert.equal(judged.length, 1, 'only reads are judged');
});
