'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The guards of dataverse.request on Node: every case of helpers/dataverse-request-guards.js run with the engine required as a host
// requires it, over the in-memory environment port. engine/tests/page-write-ops-bare-v8.test.js runs the same cases in a bare V8
// realm. A hosted case runs under the hosting profile with dataverse.request and dataverse.read on (helpers/dataverse-request-guards.js
// probeEngineApi); the registered hosting profile has neither on. The header cases run both operations: what a hosted run answers of
// the response headers, and that a local run answers them as before.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEngineWithProfile } = require('../../../../../plugins/model-apps/engine/create-with-profile.js');
const registered = require('../../../../../plugins/model-apps/engine/index.js');
const { createMemoryEnvironment } = require('./helpers/memory-environment.js');
const { nodeUrlFacts } = require('./helpers/node-url-facts.js');
const { ENV, JWT, DATE_10S, guardCases, headerCase, answering, runGuardCase, judgeGuardCase, probeEngineApi } = require('./helpers/dataverse-request-guards.js');
const vm = require('node:vm');
const { sendWebApiRequest } = require('../../../../../plugins/model-apps/engine/transport/web-api-request.js');

const engineApi = probeEngineApi(registered, createEngineWithProfile, registered.PROFILES);

const hostUrl = (text, base) => JSON.stringify(nodeUrlFacts(text, base));

for (const c of guardCases()) {
  test(`dataverse.request on Node: ${c.id}`, async () => {
    const out = JSON.parse(await runGuardCase(engineApi, createMemoryEnvironment, hostUrl, JSON.stringify(c), ENV, JWT));
    judgeGuardCase(assert, c, out);
  });
}

// The host's clock is read for a Retry-After only by a hosted run asked for headers, once, and only when the delay is a date: a
// local run reads it no more for a date than for seconds, under every level of diagnostics.
test('the host clock is read once more for a hosted Retry-After date than for seconds, and no more by a local run', async () => {
  const clockReads = async (op, profile, diagnostics, after) => {
    const c = headerCase('clock', op, profile, diagnostics, true, answering({ 'retry-after': after }), null);
    return JSON.parse(await runGuardCase(engineApi, createMemoryEnvironment, hostUrl, JSON.stringify(c), ENV, JWT)).clockAfterSend;
  };
  for (const op of ['dataverse.request', 'dataverse.read']) {
    for (const diagnostics of ['default', 'safe', 'full']) {
      assert.equal(await clockReads(op, 'local', diagnostics, DATE_10S), await clockReads(op, 'local', diagnostics, '5'), `${op}, local, ${diagnostics}`);
    }
    assert.equal(await clockReads(op, 'hosting', 'safe', DATE_10S), (await clockReads(op, 'hosting', 'safe', '5')) + 1, `${op}, hosting`);
  }
});

// A Retry-After is held to the HTTP-date grammar before the clock is asked: a value in none of its forms is left out unread. So is
// a date that holds the token the run obtained (a token source answering part of the date as its token): it is left out before it
// is read as a date.
test('the host clock is not read by a hosted run for a Retry-After that is no HTTP-date, or a date holding the obtained token', async () => {
  const clockReads = async (op, after, more = {}) => {
    const c = headerCase('clock', op, 'hosting', 'safe', true, answering({ 'retry-after': after }), null, more);
    const out = JSON.parse(await runGuardCase(engineApi, createMemoryEnvironment, hostUrl, JSON.stringify(c), ENV, JWT));
    assert.equal(out.ok, true, JSON.stringify(out.error));
    return out;
  };
  for (const op of ['dataverse.request', 'dataverse.read']) {
    const seconds = (await clockReads(op, '5')).clockAfterSend;
    for (const after of ['soon', 'Thu, 01 Jan 1970 00:00:10 UTC', 'thu, 01 Jan 1970 00:00:10 GMT', '1970-01-01T00:00:10Z']) assert.equal((await clockReads(op, after)).clockAfterSend, seconds, `${op}: ${after}`);
    const holding = await clockReads(op, DATE_10S, { sourceToken: '01 Jan 1970 00:00:10' });
    assert.deepEqual(holding.result.responseMetadata, {}, `${op}: a date holding the token`);
    assert.equal(holding.clockAfterSend, seconds, `${op}: a date holding the token`);
    assert.equal((await clockReads(op, DATE_10S)).clockAfterSend, seconds + 1, `${op}: control, a date`);
  }
});

// A header map made in another realm (a port running in a vm context or another frame) is a plain map there: read as one. One that
// inherits from another object of that realm is not.
test('a hosted run reads a header map made in another realm as plain data, and refuses one that inherits there', async () => {
  const otherRealm = (text) => vm.runInNewContext(`(${text})`);
  for (const op of ['dataverse.request', 'dataverse.read']) {
    const run = async (shape, headers) => JSON.parse(await runGuardCase(engineApi, createMemoryEnvironment, hostUrl, JSON.stringify(headerCase(shape, op, 'hosting', 'safe', true, answering(headers), null, { shape })), ENV, JWT, otherRealm));
    const read = await run('other-realm', { ETag: 'W/"5"', 'retry-after': ['3', '3'], 'set-cookie': [] });
    assert.equal(read.ok, true, JSON.stringify(read.error));
    assert.deepEqual(read.result.responseMetadata, { etag: 'W/"5"', retryAfterSeconds: 3 });
    const inherited = await run('other-realm-inherited', { etag: 'W/"5"' });
    assert.equal(inherited.ok, false);
    assert.equal(inherited.error.code, 'OPERATION_FAILED');
  }
});

// The shared request rules called directly, as dataverse.request calls them: one GET, the port answering `answer` (a function is
// called for it). `hosted` is the engine's hosted view ({ now }) or false for the command line's.
const parseUrl = (text, base) => {
  const facts = nodeUrlFacts(text, base);
  if (!facts) throw new Error('no URL');
  return facts;
};
function sendOnce(answer, { hosted = false, includeHeaders = true } = {}) {
  return sendWebApiRequest({
    input: { env: ENV, method: 'GET', path: 'accounts', body: null, includeHeaders },
    failure: (code, message) => ({ failed: code, message }),
    CODES: { INVALID_INPUT: 'INVALID_INPUT' },
    facts: { parseUrl },
    tokens: null,
    safe: hosted !== false,
    hosted,
    boundOrigin: () => ENV,
    send: async () => (typeof answer === 'function' ? answer() : answer),
  });
}
const HOSTED = Object.freeze({ now: null });

test('GET and confirmed DELETE refuse a supplied body before dispatch in every mode', async () => {
  for (const [safe, hosted] of [[false, false], [true, false], [true, HOSTED]]) {
    for (const method of ['get', 'delete']) {
      for (const body of [{}, false, '']) {
        const result = await sendWebApiRequest({
          input: { env: ENV, method, path: 'accounts', body, confirm: true }, safe, hosted,
          failure: (code, message, { details }) => ({ code, message, field: details.field }),
          CODES: { INVALID_INPUT: 'INVALID_INPUT' }, facts: { parseUrl }, boundOrigin: () => ENV,
          send: async () => assert.fail(`dispatched ${method} with a body`),
        });
        assert.deepEqual(result, { code: 'INVALID_INPUT', message: `A ${method.toUpperCase()} carries no body.`, field: 'body' });
      }
    }
  }
});

// A proxy over `target` that records every look at it, in order: its prototype, a property's descriptor, a read, a key snapshot, a
// membership test, and a call.
const recorded = (target, log = []) => {
  const proxy = new Proxy(target, {
    ownKeys: (t) => { log.push('keys'); return Reflect.ownKeys(t); },
    getOwnPropertyDescriptor: (t, key) => { log.push(`describe ${String(key)}`); return Reflect.getOwnPropertyDescriptor(t, key); },
    get: (t, key, receiver) => { log.push(`get ${String(key)}`); return Reflect.get(t, key, receiver); },
    has: (t, key) => { log.push(`has ${String(key)}`); return Reflect.has(t, key); },
    getPrototypeOf: (t) => { log.push('prototype'); return Reflect.getPrototypeOf(t); },
    apply: (t, self, args) => { log.push('call'); return Reflect.apply(t, self, args); },
  });
  return { proxy, log };
};
// The port's promise settling with the answer reads its `then` before the engine is handed it: that read is the transport's, not
// the engine's, and is left out of what the engine is judged to have looked at.
const afterResolution = (log) => log.filter((entry) => entry !== 'get then');
const OPS = ['dataverse.request', 'dataverse.read'];
// One hosted run of `op` (the hosting profile, both operations on: probeEngineApi) whose port answers `answer`, asked for headers or
// not (undefined: not given).
function hostedRun(op, answer, includeHeaders) {
  const engine = engineApi.createEngine({ environment: { origin: () => ENV, request: async () => answer } }, { profile: 'hosting', capabilities: ['environment'], diagnostics: 'safe', services: { url: { parse: nodeUrlFacts } } });
  const input = op === 'dataverse.read' ? { env: ENV, path: 'appmodules?$select=name' } : { env: ENV, method: 'GET', path: 'WhoAmI' };
  return engine.run({ op, input: includeHeaders === undefined ? input : { ...input, includeHeaders } });
}
// The engine's fixed failure, naming only the operation (create-with-profile.js projectFailure).
function assertFixedFailure(out, op, label) {
  assert.equal(out.ok, false, `${op}: ${label}: ${JSON.stringify(out.result)}`);
  assert.equal(out.error.code, 'OPERATION_FAILED', `${op}: ${label}: ${JSON.stringify(out.error)}`);
  assert.equal(out.error.message, `operation '${op}' failed; ${op === 'dataverse.read' ? 'it changed nothing' : 'whether it changed anything is not known'}`);
}

// A hosted answer is admitted as a record before any member of it is looked at: an ordinary object of any realm, or one with no
// prototype. A callable or a list - even one holding a `headers` getter - and null, a primitive or a class instance are refused with
// the fixed failure, no member of theirs looked at. On a record, `headers` is looked at once, through its descriptor: absent, and
// asked for, it is empty metadata; an own undefined, an accessor, or a map nobody asked for is refused on that one look.
test('a hosted answer is admitted as a record before anything of it is looked at; then its headers are looked at once', async () => {
  for (const op of OPS) {
    for (const includeHeaders of [true, false]) {
      for (const [label, target] of [['a callable', function answer() { return { status: 200 }; }], ['a list', [{ status: 200 }]]]) {
        let getterCalls = 0;
        Object.defineProperty(target, 'headers', { get: () => { getterCalls += 1; return { etag: 'W/"1"' }; }, enumerable: true, configurable: true });
        const { proxy, log } = recorded(target);
        assertFixedFailure(await hostedRun(op, proxy, includeHeaders), op, `${label}, includeHeaders ${includeHeaders}`);
        assert.deepEqual(afterResolution(log), [], `${op}: ${label}: nothing of it is looked at`);
        assert.equal(getterCalls, 0, `${op}: ${label}: its headers getter ran`);
      }
    }
    class Answer { constructor() { this.status = 200; this.data = { a: 1 }; } }
    for (const [label, answer] of [['null', null], ['a number', 200], ['text', 'status: 200'], ['a class instance', new Answer()]]) {
      assertFixedFailure(await hostedRun(op, answer, true), op, label);
    }
    for (const [label, make] of [['an ordinary record', () => ({ status: 200, data: { a: 1 } })], ['a record of another realm', () => vm.runInNewContext('({ status: 200, data: { a: 1 } })')],
      ['a record with no prototype', () => Object.assign(Object.create(null), { status: 200, data: { a: 1 } })]]) {
      const asked = await hostedRun(op, make(), true);
      assert.equal(asked.ok, true, `${op}: ${label}: ${JSON.stringify(asked.error)}`);
      assert.equal(JSON.stringify(asked.result), JSON.stringify({ status: 200, data: { a: 1 }, responseMetadata: {} }), `${op}: ${label}, asked`);
      const unasked = await hostedRun(op, make(), undefined);
      assert.equal(JSON.stringify(unasked.result), JSON.stringify({ status: 200, data: { a: 1 } }), `${op}: ${label}, not asked`);
    }
    for (const [label, includeHeaders, shape] of [['an own undefined, asked', true, { value: undefined }], ['an accessor, asked', true, null], ['a map nobody asked for', undefined, { value: { etag: 'W/"1"' } }]]) {
      let getterCalls = 0;
      const held = shape || { get: () => { getterCalls += 1; return { etag: 'W/"1"' }; } };
      const target = Object.defineProperty({ status: 200, data: { a: 1 } }, 'headers', { ...held, enumerable: true, configurable: true });
      const { proxy, log } = recorded(target);
      assertFixedFailure(await hostedRun(op, proxy, includeHeaders), op, label);
      assert.deepEqual(afterResolution(log), ['prototype', 'describe headers'], `${op}: ${label}: refused on its one look, before its keys`);
      assert.equal(getterCalls, 0, `${op}: ${label}: its headers getter ran`);
    }
  }
});

// The facts are read in one order: the whole map checked, then each fact's texts agreed, then a fact holding a credential left out,
// then the rest typed, ETag before Retry-After. So two different texts of a fact - one of them holding the credential - are refused
// before any text is checked for a credential or the clock is read, and nothing of either is in the refusal; texts agree once their
// optional whitespace is off, not once they are numbers.
test('a hosted fact in two different texts is refused before any text is checked for a credential or the clock is read', () => {
  const { hostedResponseMetadata } = require('../../../../../plugins/model-apps/engine/transport/hosted-response-metadata.js');
  const CREDENTIAL = '1234567890123456';
  const counted = (credential = CREDENTIAL) => {
    const counts = { checks: 0, clock: 0 };
    return { counts, reading: { now: () => { counts.clock += 1; return 1500; }, holdsCredential: (text) => { counts.checks += 1; return text.includes(credential); } } };
  };
  const conflicts = [];
  for (const [first, second] of [[`W/"${CREDENTIAL}"`, 'W/"24680"'], ['W/"24680"', `W/"${CREDENTIAL}"`]]) conflicts.push({ ETag: first, etag: second }, { etag: [first, second] });
  for (const [first, second] of [[CREDENTIAL, DATE_10S], [DATE_10S, CREDENTIAL]]) conflicts.push({ 'Retry-After': first, 'retry-after': second }, { 'retry-after': [first, second] });
  for (const headers of conflicts) {
    // The other fact agreed and safe beside it: nothing of it is checked or typed either.
    const other = Object.hasOwn(headers, 'etag') || Object.hasOwn(headers, 'ETag') ? { 'retry-after': DATE_10S } : { etag: 'W/"5"' };
    for (const map of [headers, { ...other, ...headers }, { ...headers, ...other }]) {
      const { counts, reading } = counted();
      assert.throws(() => hostedResponseMetadata(map, reading), (error) => !error.message.includes(CREDENTIAL) && !error.message.includes('24680') && !error.message.includes('1970'), JSON.stringify(map));
      assert.deepEqual(counts, { checks: 0, clock: 0 }, JSON.stringify(map));
    }
  }
  assert.throws(() => hostedResponseMetadata({ 'retry-after': ['5', '05'] }, counted().reading), 'texts are compared, not numbers');
  // Agreed: a fact holding the credential is left out before it is typed; the other is kept; equal safe texts are one fact.
  const agreed = (map, credential) => {
    const { counts, reading } = counted(credential);
    return { metadata: hostedResponseMetadata(map, reading), counts };
  };
  assert.deepEqual(agreed({ ETag: ` W/"${CREDENTIAL}"`, etag: [`W/"${CREDENTIAL}"\t`], 'retry-after': DATE_10S }).metadata, { retryAfterSeconds: 9 });
  const omittedDate = agreed({ etag: 'W/"5"', 'Retry-After': DATE_10S, 'retry-after': [` ${DATE_10S}`] }, '01 Jan 1970 00:00:10');
  assert.deepEqual(omittedDate, { metadata: { etag: 'W/"5"' }, counts: { checks: omittedDate.counts.checks, clock: 0 } }, 'a date holding the credential is left out unread');
  assert.ok(omittedDate.counts.checks >= 2);
  assert.deepEqual(agreed({ ETag: 'W/"5"', etag: ' W/"5"\t', 'retry-after': ['3', '3 '] }).metadata, { etag: 'W/"5"', retryAfterSeconds: 3 });
});

// What a hosted run reads of the port's answer, recorded by a proxy over an ordinary record: its prototype (admitted as a record),
// whether it holds headers (one look), its keys (one snapshot), then the data and the status in the order the answer holds them,
// each looked at and read once - and only then is anything of them copied, so a getter inside the data runs after the status is
// read. A member the hosted answer has no place for (a throwing getter between the two, the port's own counts or metadata) is not
// looked at. Every count is one; the transport's `get then` is left out.
test('a hosted answer is looked at once: prototype, headers, one snapshot of its keys, its data and status in order, and only then copied', async () => {
  const answer = (log) => {
    const nested = Object.defineProperty({}, 'leaf', { get: () => { log.push('nested leaf'); return 1; }, enumerable: true });
    return Object.defineProperties({}, {
      headers: { value: { etag: 'W/"4"' }, enumerable: true },
      data: { get: () => nested, enumerable: true },
      dropped: { get: () => { throw new Error('a member the hosted answer has no place for was read'); }, enumerable: true },
      status: { get: () => 200, enumerable: true },
      droppedHeaders: { value: 3, enumerable: true },
      responseMetadata: { value: { etag: 'W/"666"' }, enumerable: true },
    });
  };
  const run = (includeHeaders, op) => {
    // One log: the proxy's looks and the nested getter's run, in the order they happened.
    const log = [];
    const { proxy } = recorded(answer(log), log);
    return { log, out: op ? hostedRun(op, proxy, includeHeaders) : sendOnce(proxy, { hosted: HOSTED, includeHeaders }) };
  };
  const expected = ['prototype', 'describe headers', 'keys', 'describe data', 'get data', 'describe status', 'get status', 'nested leaf'];
  const direct = run(true);
  assert.equal(JSON.stringify(await direct.out), JSON.stringify({ data: { leaf: 1 }, status: 200, responseMetadata: { etag: 'W/"4"' } }));
  assert.deepEqual(afterResolution(direct.log), expected);
  for (const op of OPS) {
    const viaEngine = run(true, op);
    const out = await viaEngine.out;
    // The engine projects its own result (status first); the order looked at is the log's to show.
    assert.deepEqual(out.result, { status: 200, data: { leaf: 1 }, responseMetadata: { etag: 'W/"4"' } }, `${op}: ${JSON.stringify(out.error)}`);
    assert.deepEqual(afterResolution(viaEngine.log), expected, op);
  }
  const unasked = run(false);
  await assert.rejects(unasked.out);
  assert.deepEqual(afterResolution(unasked.log), ['prototype', 'describe headers'], 'refused on its one look, before any member is read');
  // Control: the command line reads the answer as it always did, every member as Object.entries reads it.
  const localAnswer = () => ({ data: { value: [1] }, droppedHeaders: 3, status: 200, headers: { etag: 'W/"4"' }, responseMetadata: { etag: 'W/"666"' }, extra: 'x' });
  const local = recorded(localAnswer());
  await sendOnce(local.proxy);
  assert.deepEqual(local.log, ['get then', 'keys', ...['data', 'droppedHeaders', 'status', 'headers', 'responseMetadata', 'extra'].flatMap((key) => [`describe ${key}`, `get ${key}`])]);
});

test('a hosted answer runs its status and data getters once each, in the answer\'s order, and never one of a member it has no place for', async () => {
  const order = [];
  const unread = () => { throw new Error('a member the hosted answer has no place for was read'); };
  const answer = Object.defineProperties({}, {
    data: { get: () => { order.push('data'); return { a: 1 }; }, enumerable: true },
    droppedHeaders: { get: unread, enumerable: true },
    status: { get: () => { order.push('status'); return 200; }, enumerable: true },
    responseMetadata: { get: unread, enumerable: true },
    hidden: { get: unread, enumerable: false },
  });
  assert.equal(JSON.stringify(await sendOnce(answer, { hosted: HOSTED, includeHeaders: false })), '{"data":{"a":1},"status":200}');
  assert.deepEqual(order, ['data', 'status']);
  // A status or data that is not listed is left out, as a local copy leaves it out; its getter does not run.
  const hiddenData = Object.defineProperty({ status: 204 }, 'data', { get: unread, enumerable: false });
  assert.equal(JSON.stringify(await sendOnce(hiddenData, { hosted: HOSTED, includeHeaders: false })), '{"status":204}');
});

// The copy a hosted run makes of the data is the one a local run makes, level for level: the same depth is cut, each list and
// object is a new one (two places holding one list hold two copies), a frozen member is copied, and the copy shares nothing with
// what the port answered.
test('a hosted answer\'s data is copied as a local one is: the same depth cut, fresh nested lists, frozen siblings copied, nothing shared', async () => {
  let deep = 'leaf';
  for (let i = 0; i < 120; i += 1) deep = { [`k${i}`]: [deep] };
  const local = await sendOnce({ status: 200, data: deep }, { includeHeaders: false });
  const hosted = await sendOnce({ status: 200, data: deep }, { hosted: HOSTED, includeHeaders: false });
  assert.match(JSON.stringify(local.data), /too deeply nested to scrub/);
  assert.equal(JSON.stringify(hosted.data), JSON.stringify(local.data));
  const shared = [[1, 2], [3]];
  const sibling = Object.freeze({ list: Object.freeze([Object.freeze(['x'])]) });
  const data = { a: shared, b: shared, c: sibling, d: sibling };
  const copy = (await sendOnce({ status: 200, data }, { hosted: HOSTED, includeHeaders: false })).data;
  assert.deepEqual(copy, { a: [[1, 2], [3]], b: [[1, 2], [3]], c: { list: [['x']] }, d: { list: [['x']] } });
  assert.notEqual(copy.a, copy.b);
  assert.notEqual(copy.a[0], shared[0]);
  assert.notEqual(copy.c, copy.d);
  assert.equal(Object.isFrozen(copy.c), false);
  shared[0].push(9);
  copy.b[1].push(7);
  assert.deepEqual(copy.a, [[1, 2], [3]]);
  assert.deepEqual(shared[1], [3]);
});

test('a hosted run reads a header list longer than one call can take as arguments', async () => {
  const out = await sendOnce({ status: 200, data: null, headers: { etag: new Array(500000).fill('W/"1"') } }, { hosted: HOSTED });
  assert.deepEqual(out.responseMetadata, { etag: 'W/"1"' });
});

// The host's clock is the host's code, and synchronous: asked once, and only for a Retry-After date that is one (seconds, `soon`
// or a UTC zone ask nothing). A finite number it answers is the time; a throw or any other answer is no time, and the delay is left
// out - that answer not looked at: no `then`, `constructor` or species read, no handler attached to it, a promise's fulfilment value
// untouched. A host that answers a promise owns its settlement: this one handles its own rejection before handing it over, and the
// engine adds no rejection of its own.
test('a hosted Retry-After date asks a synchronous clock once and takes only a number; any other answer is not looked at', async () => {
  const ask = async (after, now) => (await sendOnce({ status: 200, data: null, headers: { 'retry-after': after } }, { hosted: { now } })).responseMetadata;
  let calls = 0;
  const counting = (answer) => () => { calls += 1; return answer(); };
  for (const after of ['5', 'soon', 'Thu, 01 Jan 1970 00:00:10 UTC']) {
    calls = 0;
    await ask(after, counting(() => 1500));
    assert.equal(calls, 0, after);
  }
  calls = 0;
  assert.deepEqual(await ask(DATE_10S, counting(() => 1500)), { retryAfterSeconds: 9 });
  assert.equal(calls, 1);

  const looks = [];
  const watched = (label, target) => new Proxy(target, Object.fromEntries(['get', 'getOwnPropertyDescriptor', 'has', 'ownKeys', 'getPrototypeOf'].map((trap) => [trap, (...args) => {
    looks.push(`${label}: ${trap} ${typeof args[1] === 'string' ? args[1] : ''}`.trim());
    return Reflect[trap](...args);
  }])));
  class Species extends Promise {
    static get [Symbol.species]() {
      looks.push('species');
      return Promise;
    }
  }
  const instrumented = (promise, label) => Object.defineProperty(promise, 'constructor', { get: () => { looks.push(`${label}: constructor`); return Species; } });
  const fulfilled = instrumented(Promise.resolve(watched('fulfilment value', {})), 'fulfilled');
  const rejected = Promise.reject(watched('rejection reason', new Error('the clock failed')));
  // The host's own handler, attached before the engine is handed the promise.
  rejected.catch(() => {});
  instrumented(rejected, 'rejected');
  // Making the fixture looked at it - resolving a promise with an object reads that object's `then` - before any handoff.
  looks.length = 0;
  const answers = [
    ['a throw', () => { throw new Error('the clock failed'); }], ['NaN', () => NaN], ['text', () => '1500'], ['a bigint', () => 1500n],
    ['a thenable', () => watched('thenable', { then: (resolve) => resolve(1500) })], ['a fulfilled promise', () => fulfilled], ['a rejected promise', () => rejected],
  ];
  const attached = [];
  const original = { then: Promise.prototype.then, catch: Promise.prototype.catch, finally: Promise.prototype.finally };
  const unhandled = [];
  const listener = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', listener);
  for (const name of Object.keys(original)) {
    // Counts a handler attached to the clock's promises; the methods are put back below.
    Promise.prototype[name] = function attach(...args) {
      if (this === fulfilled || this === rejected) attached.push(name);
      return original[name].apply(this, args);
    };
  }
  try {
    for (const [label, answer] of answers) {
      calls = 0;
      assert.deepEqual(await ask(DATE_10S, counting(answer)), {}, label);
      assert.equal(calls, 1, label);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  } finally {
    Object.assign(Promise.prototype, original);
    process.off('unhandledRejection', listener);
  }
  assert.deepEqual(looks, [], 'the clock\'s answer was looked at');
  assert.deepEqual(attached, [], 'a handler was attached to the clock\'s promise');
  assert.deepEqual(unhandled, []);
});

// What a hosted engine describes of `includeHeaders` is what it answers: the facts it read, never the map. A local engine describes
// it as it always did.
test('a hosted engine describes includeHeaders as the facts it answers; a local engine describes every input as before', () => {
  const describedInput = (profile, op) => engineApi.createEngine({ environment: { origin: () => ENV, request: async () => ({}) } }, { profile, capabilities: ['environment'], diagnostics: 'safe', services: { url: { parse: nodeUrlFacts } } })
    .describe().operations.find((entry) => entry.id === op).input;
  for (const op of ['dataverse.request', 'dataverse.read']) {
    const local = describedInput('local', op);
    const hosted = describedInput('hosting', op);
    assert.equal(local.properties.includeHeaders.description, 'answer the response headers too');
    assert.match(hosted.properties.includeHeaders.description, /responseMetadata/);
    assert.doesNotMatch(hosted.properties.includeHeaders.description, /answer the response headers too/);
    hosted.properties.includeHeaders.description = local.properties.includeHeaders.description;
    assert.equal(JSON.stringify(hosted), JSON.stringify(local), 'nothing else of the input is described differently');
  }
});