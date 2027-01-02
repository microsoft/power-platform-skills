'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The in-memory `environment` port (helpers/memory-environment.js) held to the conformance cases of the Web API request port
// (port-conformance/environment.js); scripts/tests/hosts/environment-port-conformance.test.js runs the same cases on the Node port.
// The conformance cases run the port on its own default clock.
const test = require('node:test');
const assert = require('node:assert/strict');
const { registerEnvironmentConformance } = require('./port-conformance/environment.js');
const { createMemoryEnvironment, MEMORY_ENVIRONMENT_SOURCE } = require('./helpers/memory-environment.js');

registerEnvironmentConformance('memory', (options) => {
  const port = createMemoryEnvironment(options);
  return { port, wire: port.wire, waits: port.waits, handovers: port.handovers };
});

const ORIGIN = 'https://contoso.crm.dynamics.com';
const PROTECTION = { error: { code: '0x80072322', message: 'Number of requests exceeded the limit of 6000 over time window of 300 seconds.' } };

test('memory: environment: a service protection 429 whose Retry-After is an HTTP-date ahead waits on the default clock, as the Node port does', async () => {
  const port = createMemoryEnvironment({ origin: ORIGIN, answers: [
    { method: 'POST', status: 429, body: PROTECTION, headers: { 'retry-after': new Date(Date.now() + 3600000).toUTCString() }, once: true },
    { method: 'POST', status: 204, body: null },
  ] });
  assert.deepEqual(await port.request({ method: 'POST', path: 'accounts', body: { name: 'A' } }), { status: 204, data: null });
  assert.equal(port.wire().length, 2);
  assert.deepEqual(port.waits(), [2000]);
});

test('memory: environment: a GET whose failure has empty words is still a failure to this port, and is sent again as before', async () => {
  const port = createMemoryEnvironment({ origin: ORIGIN, answers: [
    { method: 'GET', error: '', once: true },
    { method: 'GET', status: 200, body: { value: [] } },
  ] });
  assert.deepEqual(await port.request({ method: 'GET', path: 'accounts', body: null }), { status: 200, data: { value: [] } });
  assert.equal(port.wire().length, 2);
  assert.deepEqual(port.waits(), []);
});

// The port's older loop, for every request the send rule does not govern (a method that is not POST, and the root AddSolutionComponent
// action): a failure's evidence takes no part, and a failure's status is read only when the answer was cut off.
test('memory: environment: a GET or the AddSolutionComponent action whose failure carries evidence is sent again as before', async () => {
  for (const [method, path] of [['GET', 'accounts'], ['POST', 'AddSolutionComponent']]) {
    const port = createMemoryEnvironment({ origin: ORIGIN, answers: [
      { method, error: 'read ECONNRESET', evidence: { kind: 'no-answer', cause: 'reset', diagnosed: false }, once: true },
      { method, status: 204, body: null },
    ] });
    assert.deepEqual(await port.request({ method, path, body: method === 'POST' ? { ComponentId: '1' } : null }).then((answer) => answer, (error) => error.message), { status: 204, data: null }, method);
    assert.equal(port.wire().length, 2, method);
  }
});

test('memory: environment: a GET whose failure was not cut off never has its status read', async () => {
  const failure = { method: 'GET', error: 'socket hang up', once: true };
  Object.defineProperty(failure, 'statusCode', { enumerable: true, get() { throw new Error('a failure\'s status was read'); } });
  const port = createMemoryEnvironment({ origin: ORIGIN, answers: [failure, { method: 'GET', status: 200, body: { value: [] } }] });
  assert.deepEqual(await port.request({ method: 'GET', path: 'accounts', body: null }).then((answer) => answer, (error) => error.message), { status: 200, data: { value: [] } });
  assert.equal(port.wire().length, 2);
});

// The clock's now() is called only for a Retry-After that is a date, at most once per decision; a delay, or text that is no date, needs none.
const clockOf = (now, reads) => {
  const clock = {};
  Object.defineProperty(clock, 'now', { get() { reads.push('now'); if (now instanceof Error) throw now; return () => now; } });
  return clock;
};

test('memory: environment: a service protection 429 with a leap second still ahead is sent again', async () => {
  const reads = [];
  const port = createMemoryEnvironment({ origin: ORIGIN, clock: clockOf(Date.UTC(2015, 5, 30, 23, 59, 0), reads), answers: [
    { method: 'POST', status: 429, body: PROTECTION, headers: { 'retry-after': 'Tue, 30 Jun 2015 23:59:60 GMT' }, once: true },
    { method: 'POST', status: 204, body: null },
  ] });
  assert.deepEqual(await port.request({ method: 'POST', path: 'accounts', body: { name: 'A' } }).then((answer) => answer, (error) => error.message), { status: 204, data: null });
  assert.deepEqual(port.waits(), [2000]);
  assert.deepEqual(reads, ['now']);
});

test('memory: environment: a service protection 429 never reads the clock for a delay or for text that is no date, and a clock that fails asks no wait', async () => {
  const reads = [];
  const broken = clockOf(new Error('the clock was read'), reads);
  for (const [value, expected] of [['soon', 429], ['7', 204], ['Wed, 30 Sep 2099 10:00:20 UTC', 429], ['Wed, 30 Sep 2099 10:00:20 GMT', 429]]) {
    const port = createMemoryEnvironment({ origin: ORIGIN, clock: broken, answers: [
      { method: 'POST', status: 429, body: PROTECTION, headers: { 'retry-after': value }, once: true },
      { method: 'POST', status: 204, body: null },
    ] });
    assert.equal(await port.request({ method: 'POST', path: 'accounts', body: { name: 'A' } }).then((answer) => answer.status, (error) => error.message), expected, value);
  }
  // Only the one viable date asked the time.
  assert.deepEqual(reads, ['now']);
  const port = createMemoryEnvironment({ origin: ORIGIN, clock: broken, answers: [{ method: 'GET', status: 200, body: null }] });
  assert.equal((await port.request({ method: 'GET', path: 'WhoAmI', body: null })).status, 200);
  assert.deepEqual(reads, ['now']);
});

// What the in-memory environment port (helpers/memory-environment.js) reads of the scripted rules it answers from, and of the clock
// it is handed, field by field and in order - run under Node and, its source evaluated there, in the strict bare V8 realm
// (helpers/strict-sdk-realms.js engineRealm), whose own Date throws. Every rule field is a recording accessor
// (helpers/observation-recorder.js); so are the nested evidence, a header view and the clock.
//
// A request the raw POST rule does not govern runs the base commit's loop and builds its answer as that loop did, so the base
// commit's own run, by this harness, is the oracle (BASE). In each case a raw POST reads each field once, in the fixed order - the evidence, then
// the words, the cut marker and the status, the body only to decide a 429 or 500 or on return, the headers only for a Retry-After
// (then by name, one value) or when asked for - and no field it does not need; a read the plan does not name throws.
const { observationRecorder, memoryObservation } = require('./helpers/observation-recorder.js');
const { engineRealm, disposeSdkRealm } = require('./helpers/strict-sdk-realms.js');

test.after(disposeSdkRealm);

const RULE_FIELDS = ['method', 'pathIncludes', 'once', 'evidence', 'error', 'incompleteResponse', 'statusCode', 'status', 'body', 'headers'];
/** A rule's plan: the fields given, every other one absent (and readable, as absent). */
const rule = (fields) => Object.fromEntries(RULE_FIELDS.map((key) => [key, fields[key] || (key === 'method' ? ['POST'] : ['$undefined'])]));
const evidence = (label, fields) => ({ $watch: label, plan: Object.fromEntries(['status', 'phase', 'kind', 'cause'].map((key) => [key, fields[key] || ['$undefined']])) });
const DEADLOCK = { error: { code: '0x80044150', message: ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205' } };
const OTHER_SQL = { error: { code: '0x80044150', message: ' Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 2627' } };
const POST = (path, rules, more = {}) => ({ strict: true, rules, request: { method: 'POST', path, body: { name: 'A' }, ...(more.request || {}) }, ...(more.options ? { options: more.options } : {}), ...(more.clock ? { clock: more.clock } : {}), ...(more.token ? { token: more.token } : {}) });
const R = (n, ...fields) => fields.map((field) => `rule${n}.${field}`);
const MATCH = (n) => R(n, 'method', 'pathIncludes', 'once');
const ACCOUNTS = 'Settle it with GET accounts(<primary-key>) before resending.';
const NONE = 'No single settling read can be determined; verify the action\'s effect before resending.';
const unknown = (what, guidance = ACCOUNTS) => ({ error: `POST outcome unknown (${what}); this attempt was not retried. ${guidance}` });
const done = (status, data = null, headers = 'none') => ({ status, data, headers });
const AT = Date.UTC(2100, 11, 31, 23, 59, 0);
const OK = rule({ status: [204] });

// Requests the raw POST rule does not govern, read as the base commit read them (not strict: the base loop's own reads are the oracle).
const UNGOVERNED = {
  'a GET whose connection reset is sent again': { rules: [{ method: ['GET'], error: ['read ECONNRESET'], once: [true] }, { method: ['GET'], status: [200], body: [{ value: [] }] }], request: { method: 'GET', path: 'accounts' } },
  'a GET answered 401 reads a fresh token and is sent again': { rules: [{ status: [401], once: [true] }, { status: [200], body: [{ value: [] }] }], request: { method: 'GET', path: 'accounts' } },
  'a GET sent once hands its failure back': { rules: [{ error: ['read ECONNRESET'] }], request: { method: 'GET', path: 'accounts' }, options: { once: true } },
  'a PATCH answered 412 hands back its headers': { rules: [{ method: ['PATCH'], status: [412], body: [{ error: { code: '0x80060882', message: 'The version of the existing record does not match.' } }], headers: [{ $watch: 'headers0', plan: { etag: ['W/"1"'] } }] }], request: { method: 'PATCH', path: 'accounts(1)', body: { name: 'A' }, includeHeaders: true } },
  'the AddSolutionComponent action answered 503 waits and is sent again': { rules: [{ method: ['POST'], status: [503], once: [true] }, { method: ['POST'], status: [204] }], request: { method: 'POST', path: 'AddSolutionComponent', body: { name: 'A' } } },
  'the AddSolutionComponent action cut off after its status is not sent again': { rules: [{ method: ['POST'], error: ['aborted'], incompleteResponse: [true], statusCode: [201] }], request: { method: 'POST', path: 'AddSolutionComponent', body: { name: 'A' } } },
  'the AddSolutionComponent action reached through a dot segment keeps the older loop': { rules: [{ method: ['POST'], status: [503], once: [true] }, { method: ['POST'], status: [204] }], request: { method: 'POST', path: 'x/../AddSolutionComponent', body: { name: 'A' } } },
};
/* eslint-disable quotes */
const BASE = {
  "a GET whose connection reset is sent again": {"trace":["rule0.method","rule0.method","rule0.pathIncludes","rule0.once","rule0.error","rule0.error","rule0.incompleteResponse","rule1.method","rule1.method","rule1.pathIncludes","rule1.once","rule1.error","rule1.body","rule1.status","rule1.headers"],"ended":{"status":200,"data":{"value":[]},"headers":"none"},"sent":2,"waits":[]},
  "a GET answered 401 reads a fresh token and is sent again": {"trace":["rule0.method","rule0.pathIncludes","rule0.once","rule0.error","rule0.body","rule0.status","rule0.headers","rule1.method","rule1.pathIncludes","rule1.once","rule1.error","rule1.body","rule1.status","rule1.headers"],"ended":{"status":200,"data":{"value":[]},"headers":"none"},"sent":2,"waits":[]},
  "a GET sent once hands its failure back": {"trace":["rule0.method","rule0.pathIncludes","rule0.once","rule0.error","rule0.error","rule0.incompleteResponse"],"ended":{"error":"Request failed: read ECONNRESET"},"sent":1,"waits":[]},
  "a PATCH answered 412 hands back its headers": {"trace":["rule0.method","rule0.method","rule0.pathIncludes","rule0.once","rule0.error","rule0.body","rule0.status","rule0.headers","headers0 keys","headers0 describe etag","headers0.etag"],"ended":{"status":412,"data":{"error":{"code":"0x80060882","message":"The version of the existing record does not match."}},"headers":"object"},"sent":1,"waits":[]},
  "the AddSolutionComponent action answered 503 waits and is sent again": {"trace":["rule0.method","rule0.method","rule0.pathIncludes","rule0.once","rule0.error","rule0.body","rule0.status","rule0.headers","rule1.method","rule1.method","rule1.pathIncludes","rule1.once","rule1.error","rule1.body","rule1.status","rule1.headers"],"ended":{"status":204,"data":null,"headers":"none"},"sent":2,"waits":[2000]},
  "the AddSolutionComponent action cut off after its status is not sent again": {"trace":["rule0.method","rule0.method","rule0.pathIncludes","rule0.once","rule0.error","rule0.error","rule0.incompleteResponse","rule0.statusCode"],"ended":{"error":"Request failed: aborted \u2014 the server had already answered 201, so this POST may have been applied; it was not re-sent. Check the result before running it again."},"sent":1,"waits":[]},
  "the AddSolutionComponent action reached through a dot segment keeps the older loop": {"trace":["rule0.method","rule0.method","rule0.pathIncludes","rule0.once","rule0.error","rule0.body","rule0.status","rule0.headers","rule1.method","rule1.method","rule1.pathIncludes","rule1.once","rule1.error","rule1.body","rule1.status","rule1.headers"],"ended":{"status":204,"data":null,"headers":"none"},"sent":2,"waits":[2000]},
};
/* eslint-enable quotes */

const GOVERNED = {
  'a 204 is read once, its body on return': [POST('accounts', [rule({ status: [204, 500] })]),
    { trace: [...MATCH(0), ...R(0, 'evidence', 'error', 'status', 'body')], ended: done(204), sent: 1, waits: [] }],
  'a 204 asked for its headers reads each of them once': [POST('accounts', [rule({ status: [204], headers: [{ $watch: 'headers0', plan: { 'odata-entityid': ['x', { $throw: 'read twice' }] } }] })], { request: { includeHeaders: true } }),
    { trace: [...MATCH(0), ...R(0, 'evidence', 'error', 'status', 'body', 'headers'), 'headers0 keys', 'headers0 describe odata-entityid', 'headers0.odata-entityid'], ended: done(204, null, 'object'), sent: 1, waits: [] }],
  'a 204 not asked for its headers never reads them': [POST('accounts', [rule({ status: [204], headers: [{ $throw: 'headers read' }] })]),
    { trace: [...MATCH(0), ...R(0, 'evidence', 'error', 'status', 'body')], ended: done(204), sent: 1, waits: [] }],
  'an answer cut off stops on its cut marker, its status never read': [POST('accounts', [rule({ error: ['aborted'], incompleteResponse: [true, false], statusCode: [{ $throw: 'status read' }] })]),
    { trace: [...MATCH(0), ...R(0, 'evidence', 'error', 'incompleteResponse')], ended: unknown('incomplete response'), sent: 1, waits: [] }],
  'a failure with empty words and a status stops once, however it reads later': [POST('accounts', [rule({ error: ['', '$undefined'], statusCode: [401] })]),
    { trace: [...MATCH(0), ...R(0, 'evidence', 'error', 'incompleteResponse', 'statusCode')], ended: unknown('incomplete response'), sent: 1, waits: [] }],
  'a lost answer stops on its words alone': [POST('accounts', [rule({ error: ['read ECONNRESET'] })]),
    { trace: [...MATCH(0), ...R(0, 'evidence', 'error', 'incompleteResponse', 'statusCode')], ended: unknown('transport failure'), sent: 1, waits: [] }],
  'evidence naming a status stops before the words are read': [POST('accounts', [rule({ error: [{ $throw: 'error read' }], evidence: [evidence('evidence0', { status: [201], phase: [{ $throw: 'phase read' }], kind: [{ $throw: 'kind read' }] })] })]),
    { trace: [...MATCH(0), ...R(0, 'evidence'), 'evidence0.status'], ended: unknown('incomplete response'), sent: 1, waits: [] }],
  'evidence of a body cut short stops before the words are read': [POST('accounts', [rule({ error: [{ $throw: 'error read' }], evidence: [evidence('evidence0', { phase: ['during-body'], kind: [{ $throw: 'kind read' }] })] })]),
    { trace: [...MATCH(0), ...R(0, 'evidence'), 'evidence0.status', 'evidence0.phase'], ended: unknown('incomplete response'), sent: 1, waits: [] }],
  'a failure proved never sent is sent again': [POST('accounts', [rule({ once: [true], error: ['connect ECONNREFUSED'], evidence: [evidence('evidence0', { kind: ['not-sent'], cause: ['refused'] })] }), OK]),
    { trace: [...MATCH(0), ...R(0, 'evidence'), 'evidence0.status', 'evidence0.phase', 'evidence0.kind', 'evidence0.cause', ...R(0, 'error', 'incompleteResponse', 'statusCode'), ...MATCH(1), ...R(1, 'evidence', 'error', 'status', 'body')], ended: done(204), sent: 2, waits: [] }],
  'a 503 stops on its status, its body never read': [POST('accounts', [rule({ status: [503], body: [{ $throw: 'body read' }] })]),
    { trace: [...MATCH(0), ...R(0, 'evidence', 'error', 'status')], ended: unknown('HTTP 503'), sent: 1, waits: [] }],
  'a 503 at a spelling that is not the root action stops naming no read': [POST('/AddSolutionComponent', [rule({ status: [503] })]),
    { trace: [...MATCH(0), ...R(0, 'evidence', 'error', 'status')], ended: unknown('HTTP 503', NONE), sent: 1, waits: [] }],
  'a 401 reads a fresh token and is sent again, its body never read': [POST('accounts', [rule({ once: [true], status: [401], body: [{ $throw: 'body read' }] }), OK]),
    { trace: [...MATCH(0), ...R(0, 'evidence', 'error', 'status'), ...MATCH(1), ...R(1, 'evidence', 'error', 'status', 'body')], ended: done(204), sent: 2, waits: [] }],
  'a 500 whose body is no deadlock stops after one read of the body': [POST('accounts', [rule({ status: [500], body: [OTHER_SQL, DEADLOCK] })]),
    { trace: [...MATCH(0), ...R(0, 'evidence', 'error', 'status', 'body')], ended: unknown('HTTP 500'), sent: 1, waits: [] }],
  'a proved deadlock waits and is sent again': [POST('accounts', [rule({ once: [true], status: [500], body: [DEADLOCK, OTHER_SQL] }), OK]),
    { trace: [...MATCH(0), ...R(0, 'evidence', 'error', 'status', 'body'), ...MATCH(1), ...R(1, 'evidence', 'error', 'status', 'body')], ended: done(204), sent: 2, waits: [2000] }],
  'a protection 429 finds its Retry-After by name, reads it once, and the clock once for a date': [POST('accounts', [rule({ once: [true], status: [429], body: [PROTECTION], headers: [{ $watch: 'headers0', plan: { 'Content-Type': [{ $throw: 'unrelated value read' }], 'Retry-After': ['Fri, 31 Dec 2100 23:59:59 GMT', '0'] } }] }), OK], { clock: { now: [{ $returns: AT }] } }),
    { trace: [...MATCH(0), ...R(0, 'evidence', 'error', 'status', 'body', 'headers'), 'headers0 keys', 'headers0 describe Content-Type', 'headers0 describe Retry-After', 'headers0.Retry-After', 'clock.now', ...MATCH(1), ...R(1, 'evidence', 'error', 'status', 'body')], ended: done(204), sent: 2, waits: [2000] }],
  'a protection 429 with a delta never asks the clock': [POST('accounts', [rule({ once: [true], status: [429], body: [PROTECTION], headers: [{ $watch: 'headers0', plan: { 'retry-after': [`1${'0'.repeat(309)}`] } }] }), OK], { clock: { now: [{ $returns: { $throw: 'clock read' } }] } }),
    { trace: [...MATCH(0), ...R(0, 'evidence', 'error', 'status', 'body', 'headers'), 'headers0 keys', 'headers0 describe retry-after', 'headers0.retry-after', ...MATCH(1), ...R(1, 'evidence', 'error', 'status', 'body')], ended: done(204), sent: 2, waits: [2000] }],
  'a protection 429 on the last attempt reads no body for a decision and no header': [POST('accounts', [rule({ status: [429], body: [PROTECTION], headers: [{ $throw: 'headers read' }] })], { options: { once: true } }),
    { trace: [...MATCH(0), ...R(0, 'evidence', 'error', 'status', 'body')], ended: done(429, PROTECTION), sent: 1, waits: [] }],
};

const AMBIENT = { now: () => { throw new Error('the host clock was read'); } };
const settle = (promise) => Promise.resolve().then(promise).then((text) => JSON.parse(text), (error) => ({ failed: String(error && error.message) }));
const named = (cases, out) => (Array.isArray(out) ? Object.fromEntries(Object.keys(cases).map((name, i) => [name, out[i]])) : out);

async function inNode(cases) {
  const text = JSON.stringify(Object.values(cases));
  return named(cases, await settle(() => memoryObservation((options) => createMemoryEnvironment(options), observationRecorder, text)));
}

async function inRealm(cases) {
  const { realm, bridge } = engineRealm({ bundles: false });
  const recorderOf = realm.evaluate(`(${observationRecorder})`, { filename: 'observation-recorder.js', owner: 'driver' });
  const observe = realm.evaluate(`(${memoryObservation})`, { filename: 'memory-observation.js', owner: 'driver' });
  const composed = realm.evaluate(`(${MEMORY_ENVIRONMENT_SOURCE})`, { filename: 'memory-environment.js', owner: 'driver' });
  const text = JSON.stringify(Object.values(cases));
  const out = await settle(() => observe(composed(bridge.toInner(AMBIENT)), recorderOf, text));
  await realm.drain();
  assert.deepEqual(realm.leaks(), [], 'the run left something behind in the realm');
  return named(cases, out);
}

test('in Node and in the bare realm, a request the raw POST rule does not govern reads its rules as the base commit did', async () => {
  assert.deepEqual({ node: await inNode(UNGOVERNED), realm: await inRealm(UNGOVERNED) }, { node: BASE, realm: BASE });
});

test('in Node and in the bare realm, a raw POST reads each rule field once, in the fixed order, and no field it does not need', async () => {
  const cases = Object.fromEntries(Object.entries(GOVERNED).map(([name, [c]]) => [name, c]));
  const expected = Object.fromEntries(Object.entries(GOVERNED).map(([name, [, e]]) => [name, e]));
  assert.deepEqual({ node: await inNode(cases), realm: await inRealm(cases) }, { node: expected, realm: expected });
});

// A raw POST's nested facts - a header's value, a body's error envelope, its code and its words - are read once each in the cases below, and only those
// the decision needs; the answer handed back is built from those very reads. A clock is read only for a date some century makes possible.
const LONG_TOKEN = 'syntheticTokenLongEnoughToBeScrubbed0123456789';
const CAPTURED = {
  'a protection 429 asked for its headers hands back the Retry-After it read once, cleaned of a token': [POST('accounts', [rule({ status: [429], body: [PROTECTION], headers: [{ $watch: 'headers0', plan: { 'Retry-After': ['0', { $throw: 'read twice' }] } }] })], { request: { includeHeaders: true }, token: LONG_TOKEN }),
    { trace: [...MATCH(0), ...R(0, 'evidence', 'error', 'status', 'body', 'headers'), 'headers0 keys', 'headers0 describe Retry-After', 'headers0.Retry-After'], ended: done(429, PROTECTION, 'object'), sent: 1, waits: [] }],
  'a proved deadlock reads its envelope, code and words, and nothing else of its body': [POST('accounts', [rule({ once: [true], status: [500], body: [{ $watch: 'body0', plan: { error: [{ $watch: 'error0', plan: { code: [DEADLOCK.error.code], message: [DEADLOCK.error.message], innererror: [{ $throw: 'innererror read' }] } }] } }] }), OK]),
    { trace: [...MATCH(0), ...R(0, 'evidence', 'error', 'status', 'body'), 'body0.error', 'error0.code', 'error0.message', ...MATCH(1), ...R(1, 'evidence', 'error', 'status', 'body')], ended: done(204), sent: 2, waits: [2000] }],
  'a protection 429 whose RFC 850 date no century makes possible never asks the clock': [POST('accounts', [rule({ status: [429], body: [PROTECTION], headers: [{ $watch: 'headers0', plan: { 'retry-after': ['Tuesday, 31-Feb-15 12:00:00 GMT'] } }] })], { clock: { now: [{ $returns: { $throw: 'clock read' } }] } }),
    { trace: [...MATCH(0), ...R(0, 'evidence', 'error', 'status', 'body', 'headers'), 'headers0 keys', 'headers0 describe retry-after', 'headers0.retry-after'], ended: done(429, PROTECTION), sent: 1, waits: [] }],
};

test('in Node and in the bare realm, a raw POST reads each nested fact it needs once, builds its answer from those reads, and asks no clock for an impossible date', async () => {
  const cases = Object.fromEntries(Object.entries(CAPTURED).map(([name, [c]]) => [name, c]));
  const expected = Object.fromEntries(Object.entries(CAPTURED).map(([name, [, e]]) => [name, e]));
  assert.deepEqual({ node: await inNode(cases), realm: await inRealm(cases) }, { node: expected, realm: expected });
});

// A raw POST's body handed back is what the base commit's loop made of it, the JSON text of the scripted body read back: a Date nested in
// it is its ISO text (Date.prototype.toJSON), and the body is read as JSON.stringify reads it - its toJSON asked, its keys listed, each
// value's path read once (the case's trace is exact). Plain JSON input crosses into the realm as text, so the Date is the realm's own there.
const DATED = {
  'a raw POST\'s body with a nested Date is handed back as its JSON text read back': { rules: [rule({ status: [201], body: [{ $watch: 'body0', plan: { when: [{ $date: 0 }], name: ['A'] } }] })], request: { method: 'POST', path: 'accounts', body: { name: 'A' } } },
};
test('in Node and in the bare realm, a raw POST hands back a nested Date as the base commit\'s JSON text of it', async () => {
  const base = JSON.parse(JSON.stringify({ when: new Date(0), name: 'A' }));
  const expected = { [Object.keys(DATED)[0]]: { trace: [...MATCH(0), ...R(0, 'evidence', 'error', 'status', 'body'), 'body0.toJSON', 'body0 keys', 'body0 describe when', 'body0 describe name', 'body0.when', 'body0.name'], ended: done(201, base), sent: 1, waits: [] } };
  assert.deepEqual({ node: await inNode(DATED), realm: await inRealm(DATED) }, { node: expected, realm: expected });
});

test('memory: environment: a raw POST\'s headers handed back are those it read once, cleaned of the token it sent', async () => {
  let reads = 0;
  const headers = { 'x-echo': `Bearer ${LONG_TOKEN}` };
  Object.defineProperty(headers, 'retry-after', { enumerable: true, get() { reads += 1; if (reads > 1) throw new Error('the Retry-After was read twice'); return '0'; } });
  const port = createMemoryEnvironment({ origin: ORIGIN, token: LONG_TOKEN, answers: [{ method: 'POST', status: 429, body: PROTECTION, headers }] });
  assert.deepEqual(await port.request({ method: 'POST', path: 'accounts', body: { name: 'A' }, includeHeaders: true }).then((answer) => answer, (error) => error.message),
    { status: 429, data: PROTECTION, headers: { 'content-type': 'application/json', 'x-echo': 'Bearer <token>', 'retry-after': '0' } });
  assert.equal(reads, 1);
  assert.equal(port.wire().length, 1);
});

test('memory: environment: a clock handed in is not read to build the port, nor for a request that needs no time', async () => {
  const options = { origin: ORIGIN, answers: [{ method: 'GET', status: 200, body: { value: [] } }] };
  Object.defineProperty(options, 'clock', { enumerable: true, get() { throw new Error('the clock was read'); } });
  const built = (() => { try { return createMemoryEnvironment(options); } catch (error) { return error.message; } })();
  assert.equal(typeof built, 'object', String(built));
  assert.deepEqual(await built.request({ method: 'GET', path: 'accounts', body: null }).then((answer) => answer, (error) => error.message), { status: 200, data: { value: [] } });
});

// The scripted socket answers a request the raw POST rule does not govern as the base commit's socket did - a failure's words, and its
// status only when the answer was cut off - and keeps a raw POST's status and evidence.
test('memory: environment: the socket answers a GET and the AddSolutionComponent action as the base commit did, and a raw POST with its status and evidence', () => {
  const failure = (method) => {
    const rule = { method, error: 'socket hang up', evidence: { kind: 'no-answer', cause: 'hang-up', diagnosed: false } };
    Object.defineProperty(rule, 'statusCode', { enumerable: true, get() { throw new Error('a failure\'s status was read'); } });
    return rule;
  };
  const answered = (method, path, rule) => {
    const port = createMemoryEnvironment({ origin: ORIGIN, answers: [rule] });
    try { return port.socket(method, `${ORIGIN}/api/data/v9.2/${path}`); } catch (error) { return error.message; }
  };
  assert.deepEqual(answered('GET', 'accounts', failure('GET')), { error: 'socket hang up' });
  assert.deepEqual(answered('POST', 'AddSolutionComponent', failure('POST')), { error: 'socket hang up' });
  assert.deepEqual(answered('GET', 'accounts', { method: 'GET', error: 'aborted', incompleteResponse: true, statusCode: 200, evidence: { kind: 'no-answer', cause: 'reset', diagnosed: false } }), { error: 'aborted', incompleteResponse: true, statusCode: 200 });
  assert.deepEqual(answered('POST', 'accounts', { method: 'POST', error: 'socket hang up', statusCode: 201, evidence: { kind: 'no-answer', cause: 'hang-up', diagnosed: false } }),
    { error: 'socket hang up', statusCode: 201, evidence: { kind: 'no-answer', cause: 'hang-up', diagnosed: false } });
});
