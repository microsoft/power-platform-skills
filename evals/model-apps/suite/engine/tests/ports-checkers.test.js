'use strict'; // @test area=hosts layer=unit kind=behaviour
// engine/ports/*: the port checkers. A checker is how the engine judges a host before trusting it, so every one must be TOTAL —
// any JavaScript value in, a frozen list of plain problems out, never a throw — and must read each property of what it is given
// once, never call a method, and never let host text (a key, a value, an error message) into a problem. These tests hold every
// exported checker to that against hostile values, then hold each port's rules one by one.

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { seeded, int } = require('./helpers/support-corpus.js');
const { loadBare } = require('./helpers/bare-vm.js');
const { nodeUrlFacts } = require('./helpers/node-url-facts.js');

const MODULES = ['shape', 'http', 'credentials', 'cancel', 'clock', 'entropy', 'sources', 'records', 'records-reader', 'records-owner', 'storage', 'staging', 'authority', 'grant', 'sinks', 'url', 'compiler', 'sdk', 'requirements', 'capabilities'];
const ports = Object.fromEntries(MODULES.map((name) => [name, require(`../../../../../plugins/model-apps/engine/ports/${name}.js`)]));
const { PORT_PROBLEMS } = ports.shape;
const CODES = new Set(Object.values(PORT_PROBLEMS));
const { createCancelController } = ports.cancel;

const HOST_TEXT = 'HOST-TEXT-must-not-leak';
const bytes = (n = 0) => new Uint8Array(n);
const SHA = 'a'.repeat(64);
const codes = (list) => list.map((p) => `${p.code} ${p.at}`);

// The trusted options a few checkers take besides the value they judge (never the host's to choose).
const SINK_RULES = { PAGE_SKIPPED: { count: 'count', name: 'text', ok: 'flag', share: 'number' }, LOWER: { nested: 'text' } };
const TRUSTED_OPTIONS = {
  checkEntropyBytes: [4], takeEntropyBytes: [4],
  checkSink: ['warn'], takeSink: ['warn'],
  checkSinkEntry: [SINK_RULES], takeSinkEntry: [SINK_RULES],
  takeOwnerName: ['distrust-marker'],
  takeBoundRead: [{ issuanceId: 'issuance-0001' }],
  takeBoundOutcome: [Object.freeze({ issuanceId: 'issuance-0001', tenant: 'tenant-placeholder', subject: 'subject-placeholder', organisation: 'https://contoso.crm.dynamics.com', audience: 'https://contoso.crm.dynamics.com', generation: 'generation-1' })],
};

// Every exported checker and taker, with a call that takes one value (and the trusted options it needs). A taker answers
// { problems, value } (or { problems, port } for a port); takeSendCall, which also reserves a byte budget, answers its own union.
const CHECKERS = [];
const unwrap = (key, answer) => {
  if (!key.startsWith('take')) return answer;
  if (key === 'takeSendCall') return answer.ok ? Object.freeze([]) : answer.problems;
  // takeBoundRead answers { ok, read } or { ok: false, why }: a refusal's words, never the value's own text.
  if (key === 'takeBoundRead') {
    assert.ok(Object.isFrozen(answer) && (answer.ok === true ? Object.isFrozen(answer.read) : typeof answer.why === 'string' && !answer.why.includes(HOST_TEXT)), `${key}: a frozen answer quoting no host text`);
    return Object.freeze([]);
  }
  // takeBoundOutcome answers { outcome } or { refusal: { kind, why } }: again the refusal's words, never the value's own text.
  if (key === 'takeBoundOutcome') {
    assert.ok(Object.isFrozen(answer) && (answer.refusal === undefined ? Object.isFrozen(answer.outcome) : Object.isFrozen(answer.refusal) && typeof answer.refusal.why === 'string' && !answer.refusal.why.includes(HOST_TEXT)), `${key}: a frozen answer quoting no host text`);
    return Object.freeze([]);
  }
  assert.ok(Object.isFrozen(answer) && Array.isArray(answer.problems), `${key}: a frozen { problems, … }`);
  const slot = 'port' in answer ? 'port' : 'value';
  assert.deepEqual(Object.keys(answer).sort(), ['problems', slot].sort(), `${key}: only problems and ${slot}`);
  if (answer.problems.length > 0) assert.equal(answer[slot], null, `${key}: nothing is handed out with a problem`);
  return answer.problems;
};
for (const name of MODULES.filter((m) => m !== 'shape')) {
  for (const [key, fn] of Object.entries(ports[name])) {
    if (typeof fn !== 'function' || !(key.startsWith('check') || key.startsWith('take'))) continue;
    if (key === 'checkSendCall' || key === 'takeSendCall') {
      CHECKERS.push([`${name}.${key}(host)`, (v) => unwrap(key, fn(v, { credentials: 'host' }))]);
      CHECKERS.push([`${name}.${key}(engine)`, (v) => unwrap(key, fn(v, { credentials: 'engine' }))]);
    } else CHECKERS.push([`${name}.${key}`, (v) => unwrap(key, fn(v, ...(TRUSTED_OPTIONS[key] || [])))]);
  }
}

function hostileValues() {
  const thrower = () => { throw new Error(HOST_TEXT); };
  const trapAll = new Proxy({}, { get: thrower, getOwnPropertyDescriptor: thrower, ownKeys: thrower, has: thrower, getPrototypeOf: thrower });
  const revocable = Proxy.revocable({}, {});
  revocable.revoke();
  const revocableArray = Proxy.revocable([], {});
  revocableArray.revoke();
  const getterEverywhere = {};
  for (const key of ['kind', 'send', 'credentials', 'tokens', 'files', 'problems', 'bytes', 'version', 'entries', 'complete', 'storage', 'release', 'status', 'headers', 'body', 'cause', 'phase', 'path', 'code', 'rights', 'identity', 'sha256', 'core', 'attestation', 'open', 'purposes', 'persistent', 'coordination', 'writes', 'families', 'read', 'list', 'withLease', 'probe', 'claim', 'settle', 'token', 'method', 'url', 'audience', 'cancel']) {
    Object.defineProperty(getterEverywhere, key, { get: thrower, enumerable: true });
  }
  const lyingKeys = new Proxy({}, { ownKeys: () => ['kind', HOST_TEXT], getOwnPropertyDescriptor: () => undefined });
  const lyingArray = new Proxy([], { getOwnPropertyDescriptor: (t, k) => (k === 'length' ? { value: 3, writable: true, enumerable: false, configurable: false } : undefined) });
  const hugeArray = new Proxy([], { getOwnPropertyDescriptor: (t, k) => (k === 'length' ? { value: 2 ** 32 - 1, writable: true, enumerable: false, configurable: false } : undefined) });
  const nullProto = Object.assign(Object.create(null), { kind: HOST_TEXT, [HOST_TEXT]: HOST_TEXT });
  const symbolKey = { kind: 'reply', [Symbol(HOST_TEXT)]: 1 };
  const otherRealm = vm.runInNewContext(`({ kind: 'reply', status: 200, headers: { a: ['b'] }, body: new Uint8Array(1), entries: [1, 2], files: [] })`);
  const detached = new Uint8Array(new ArrayBuffer(8));
  structuredClone(detached.buffer, { transfer: [detached.buffer] });
  // A key the host chose, met where a checker cannot read it: an accessor, and a Proxy whose descriptor trap throws for it.
  const hostKeyAccessor = {};
  Object.defineProperty(hostKeyAccessor, HOST_TEXT, { get: thrower, enumerable: true });
  const hostKeyTrap = new Proxy({ [HOST_TEXT]: ['x'] }, { getOwnPropertyDescriptor: thrower });
  const lengthOf = (value) => new Proxy([], { getOwnPropertyDescriptor: (t, k) => (k === 'length' ? { value, writable: true, enumerable: false, configurable: false } : undefined) });
  const extraArray = Object.assign(['x'], { [HOST_TEXT]: 1 });
  const symbolArray = Object.assign(['x'], { [Symbol(HOST_TEXT)]: 1 });
  const nested = (inner) => [
    { kind: 'reply', status: 200, body: bytes(), headers: inner },
    { kind: 'no-answer', cause: 'reset', phase: 'during-body', headers: inner },
    { code: 'PAGE_SKIPPED', [HOST_TEXT]: inner },
    { method: 'GET', url: 'https://contoso.crm.dynamics.com/', audience: 'dataverse', deadlineMs: 1, maxResponseBytes: 1, cancel: createCancelController().signal, headers: inner },
    { rights: inner, version: 'v' }, { entries: inner, complete: true }, { paths: inner }, { kind: 'files', files: inner, problems: inner },
  ];
  return [
    undefined, null, 0, -0, NaN, Infinity, 1n, '', HOST_TEXT, true, Symbol(HOST_TEXT), () => {}, [], [HOST_TEXT], {},
    trapAll, revocable.proxy, revocableArray.proxy, getterEverywhere, lyingKeys, lyingArray, hugeArray, nullProto, symbolKey,
    otherRealm, detached, Object.freeze({ kind: 'not-sent', cause: HOST_TEXT }), { [HOST_TEXT]: [HOST_TEXT] },
    { headers: { [HOST_TEXT]: HOST_TEXT }, kind: 'reply', status: 200, body: bytes() },
    ...[hostKeyAccessor, hostKeyTrap, new Date(0), bytes(0), lengthOf(NaN), lengthOf(-1), lengthOf(1.5), extraArray, symbolArray].flatMap(nested),
  ];
}

// A random plain structure: nested objects and arrays of the contract's own keys, odd values and host text.
function randomValue(next, depth = 0) {
  const keys = ['kind', 'cause', 'phase', 'status', 'headers', 'body', 'files', 'problems', 'path', 'bytes', 'sha256', 'version', 'entries', 'name', 'problem', 'complete', 'storage', 'release', 'code', HOST_TEXT];
  const leaves = [null, undefined, 0, 200, -1, 1.5, '', 'reply', 'not-sent', 'no-answer', 'timeout', HOST_TEXT, true, bytes(2), SHA, 1n];
  const r = next();
  if (depth > 3 || r < 0.4) return leaves[int(next, leaves.length)];
  if (r < 0.7) return Array.from({ length: int(next, 4) }, () => randomValue(next, depth + 1));
  const out = {};
  for (let i = int(next, 5); i > 0; i -= 1) out[keys[int(next, keys.length)]] = randomValue(next, depth + 1);
  return out;
}

function assertTotal(label, check, value) {
  let result;
  assert.doesNotThrow(() => { result = check(value); }, `${label} threw`);
  assert.ok(Array.isArray(result) && Object.isFrozen(result), `${label}: a frozen list`);
  for (const p of result) {
    assert.ok(Object.isFrozen(p) && CODES.has(p.code) && typeof p.at === 'string', `${label}: a plain problem`);
    assert.deepEqual(Object.keys(p).sort(), ['at', 'code']);
    assert.ok(!p.at.includes(HOST_TEXT), `${label}: no host text in ${p.at}`);
  }
}

test('every checker is total over hostile values and never lets host text into a problem', () => {
  const values = hostileValues();
  for (const [label, check] of CHECKERS) for (const value of values) assertTotal(label, check, value);
});

test('every checker is total over random structures', () => {
  const next = seeded(0x9e3779b9);
  for (let i = 0; i < 400; i += 1) {
    const value = randomValue(next);
    for (const [label, check] of CHECKERS) assertTotal(label, check, value);
  }
});

test('the port modules load and check in a bare V8 context, with values of that realm and of this one', () => {
  const entries = Object.fromEntries(MODULES.map((name) => [name, `ports/${name}.js`]));
  const { exports, context } = loadBare(entries);
  const bareReply = vm.runInContext(`({ kind: 'reply', status: 204, headers: { etag: ['"1"'] }, body: new Uint8Array(0) })`, context);
  assert.deepEqual([...exports.http.checkHttpOutcome(bareReply)], []);
  assert.deepEqual([...exports.http.checkHttpOutcome({ kind: 'reply', status: 204, headers: {}, body: bytes() })], []);
  assert.deepEqual([...exports.records.checkRecordRead({ bytes: bytes(1), version: 'v1' })], []);
});

test('a port is read once per property, and no method is called', () => {
  const reads = new Map();
  const called = [];
  const counting = (shape) => new Proxy(shape, {
    get(target, key) {
      reads.set(key, (reads.get(key) || 0) + 1);
      const value = target[key];
      return typeof value === 'function' ? (...a) => { called.push(key); return value(...a); } : value;
    },
  });
  const ports_ = {
    http: [ports.http.checkHttp, { send() {}, credentials: 'engine', tokens: { identity() {}, read() {} } }],
    records: [ports.records.checkRecords, { read() {}, probe() {}, list() {}, withLease() {}, write() {}, remove() {}, writes: 'cas', persistent: false, coordination: 'process', families: { record: 'cas' } }],
    storage: [ports.storage.checkStorage, { open() {}, purposes: ['scratch'] }],
    compiler: [ports.compiler.checkCompiler, { load() {}, identity: { name: 'typescript', version: '5.8.3', sha256: SHA } }],
    sdk: [ports.sdk.checkSdk, { core: {}, attestation: { sha256: SHA, byteLength: 1 } }],
  };
  for (const [name, [check, shape]] of Object.entries(ports_)) {
    reads.clear();
    assert.deepEqual([...check(counting(shape))], [], name);
    for (const [key, count] of reads) assert.equal(count, 1, `${name}.${String(key)} read ${count} times`);
  }
  assert.deepEqual(called, []);
});

test('a result is read by its own data properties: an accessor is a problem and is never invoked', () => {
  let invoked = false;
  const reply = { kind: 'reply', status: 200, headers: {} };
  Object.defineProperty(reply, 'body', { get() { invoked = true; return bytes(); }, enumerable: true });
  assert.deepEqual(codes(ports.http.checkHttpOutcome(reply)), [`${PORT_PROBLEMS.ACCESSOR} outcome.body`, `${PORT_PROBLEMS.MISSING} outcome.body`]);
  assert.equal(invoked, false);
  // An inherited property is never read: an object whose prototype carries data is not plain data at all, so it is refused whole
  // (stricter than reading it as absent, which is what it once answered).
  assert.deepEqual(codes(ports.records.checkRecordRead(Object.create({ bytes: bytes(), version: 'v' }))), [`${PORT_PROBLEMS.NOT_AN_OBJECT} read`]);
});

// ---- http -------------------------------------------------------------------------------------------------------------------

const cancel = () => createCancelController().signal;
const call = (over = {}) => ({ method: 'GET', url: 'https://contoso.crm.dynamics.com/api/data/v9.2/accounts', headers: { accept: 'application/json' }, audience: 'dataverse', deadlineMs: 1000, maxResponseBytes: 1024, cancel: cancel(), ...over });

test('http: the port declares who signs, and only the engine-signing shape carries a tokens port', () => {
  const { checkHttp } = ports.http;
  const tokens = { identity() {}, read() {} };
  assert.deepEqual(codes(checkHttp({ send() {}, credentials: 'host' })), []);
  assert.deepEqual(codes(checkHttp({ send() {}, credentials: 'engine', tokens })), []);
  assert.deepEqual(codes(checkHttp({ send() {}, credentials: 'host', tokens })), [`${PORT_PROBLEMS.BAD_VALUE} http.tokens`]);
  assert.deepEqual(codes(checkHttp({ send() {}, credentials: 'engine' })), [`${PORT_PROBLEMS.MISSING} http.tokens`]);
  assert.deepEqual(codes(checkHttp({ send() {}, credentials: 'engine', tokens: { read() {} } })), [`${PORT_PROBLEMS.MISSING} http.tokens.identity`]);
  assert.deepEqual(codes(checkHttp({ send: 1, credentials: 'both' })), [`${PORT_PROBLEMS.NOT_A_FUNCTION} http.send`, `${PORT_PROBLEMS.BAD_VALUE} http.credentials`]);
  // A class instance whose methods live on its prototype is a port too.
  class Host { send() {} }
  Host.prototype.credentials = 'host';
  assert.deepEqual(codes(checkHttp(new Host())), []);
});

test('http: the audiences a port serves are declared, unique and bounded; absent, it serves none', () => {
  const { checkHttp, takeHttp } = ports.http;
  assert.deepEqual(codes(checkHttp({ send() {}, credentials: 'host', audiences: ['dataverse', 'graph'] })), []);
  assert.deepEqual([...takeHttp({ send() {}, credentials: 'host', audiences: ['dataverse'] }).port.audiences], ['dataverse']);
  assert.deepEqual([...takeHttp({ send() {}, credentials: 'host' }).port.audiences], []);
  const given = ['dataverse'];
  const taken = takeHttp({ send() {}, credentials: 'host', audiences: given }).port;
  given.push('graph');
  assert.deepEqual([...taken.audiences], ['dataverse'], 'the list is copied');
  assert.equal(Object.isFrozen(taken.audiences), true);
  assert.deepEqual(codes(checkHttp({ send() {}, credentials: 'host', audiences: 'dataverse' })), [`${PORT_PROBLEMS.BAD_VALUE} http.audiences`]);
  assert.deepEqual(codes(checkHttp({ send() {}, credentials: 'host', audiences: ['dataverse', 'Dataverse'] })), [`${PORT_PROBLEMS.DUPLICATE} http.audiences[1]`]);
  assert.deepEqual(codes(checkHttp({ send() {}, credentials: 'host', audiences: ['', 7] })), [`${PORT_PROBLEMS.BAD_VALUE} http.audiences[0]`, `${PORT_PROBLEMS.BAD_VALUE} http.audiences[1]`]);
  assert.deepEqual(codes(checkHttp({ send() {}, credentials: 'host', audiences: Array.from({ length: 17 }, (_, i) => `a${i}`) })), [`${PORT_PROBLEMS.TOO_MANY} http.audiences`]);
});

test('http: a call carrying a credential or impersonation header is refused, by shape', () => {
  const { checkSendCall } = ports.http;
  assert.deepEqual(codes(checkSendCall(call(), { credentials: 'host' })), []);
  for (const name of ['Cookie', 'proxy-authorization', 'MSCRMCallerID', 'CallerObjectId']) {
    for (const credentials of ['host', 'engine']) {
      assert.deepEqual(codes(checkSendCall(call({ headers: { accept: 'x', [name]: 'v' } }), { credentials })), [`${PORT_PROBLEMS.FORBIDDEN_HEADER} call.headers#1`], `${name} ${credentials}`);
    }
  }
  const bearer = { authorization: 'Bearer abc.def-ghi_' };
  assert.deepEqual(codes(checkSendCall(call({ headers: bearer }), { credentials: 'host' })), [`${PORT_PROBLEMS.FORBIDDEN_HEADER} call.headers#0`]);
  assert.deepEqual(codes(checkSendCall(call({ headers: bearer }), { credentials: 'engine' })), []);
  assert.deepEqual(codes(checkSendCall(call({ headers: { Authorization: 'Basic eDp5' } }), { credentials: 'engine' })), [`${PORT_PROBLEMS.FORBIDDEN_HEADER} call.headers#0`]);
  assert.deepEqual(codes(checkSendCall(call({ headers: { authorization: ['Bearer a', 'Bearer b'] } }), { credentials: 'engine' })), [`${PORT_PROBLEMS.FORBIDDEN_HEADER} call.headers#0`]);
});

test('http: a malformed call is named field by field', () => {
  const { checkSendCall } = ports.http;
  const host = { credentials: 'host' };
  assert.deepEqual(codes(checkSendCall(call({ method: 'get', deadlineMs: Infinity, maxResponseBytes: -1, body: 'text', url: '' }), host)).sort(), [
    `${PORT_PROBLEMS.BAD_VALUE} call.body`, `${PORT_PROBLEMS.BAD_VALUE} call.deadlineMs`, `${PORT_PROBLEMS.BAD_VALUE} call.maxResponseBytes`,
    `${PORT_PROBLEMS.BAD_VALUE} call.method`, `${PORT_PROBLEMS.BAD_VALUE} call.url`,
  ]);
  assert.deepEqual(codes(checkSendCall(call({ headers: { Accept: 'a', accept: 'b' } }), host)), [`${PORT_PROBLEMS.DUPLICATE} call.headers#1`]);
  assert.deepEqual(codes(checkSendCall(call({ headers: { 'x-a': 'one\r\nx-b: two' } }), host)), [`${PORT_PROBLEMS.BAD_VALUE} call.headers#0`]);
  assert.deepEqual(codes(checkSendCall(call({ cancel: {} }), host)), [`${PORT_PROBLEMS.MISSING} call.cancel.isCancelled`, `${PORT_PROBLEMS.MISSING} call.cancel.subscribe`]);
  assert.deepEqual(codes(checkSendCall(call({ freshCredential: true }), host)), []);
  assert.deepEqual(codes(checkSendCall(call({ freshCredential: true }), { credentials: 'engine' })), [`${PORT_PROBLEMS.BAD_VALUE} call.freshCredential`]);
  assert.deepEqual(codes(checkSendCall(call({ body: bytes(0) }), host)), []);
});

test('http: takeSendCall never throws: a body detached by a field read after it is a problem, and a reservation is released if the copy fails', () => {
  const { takeSendCall } = ports.http;
  const detach = (view) => { structuredClone(view.buffer, { transfer: [view.buffer] }); };
  const ledger = { reserved: 0 };
  const budget = { reserve: (n) => { ledger.reserved += n; return true; }, release: (n) => { ledger.reserved -= n; } };
  // The cancel port is read after the body was judged readable; its getter detaches the body before the copy is made.
  const body = new Uint8Array(8);
  const cancel = { isCancelled: () => false, get subscribe() { detach(body); return () => () => {}; } };
  let answer;
  assert.doesNotThrow(() => { answer = takeSendCall(call({ method: 'POST', body, cancel }), { credentials: 'host', ...budget }); });
  assert.equal(answer.ok, false);
  assert.deepEqual(codes(answer.problems), [`${PORT_PROBLEMS.BAD_VALUE} call.body`]);
  assert.equal(ledger.reserved, 0, 'nothing was reserved for a body that could not be read');
  // A copy that fails after its reservation (only a host's own reserve callback could cause one) gives the reservation back.
  const late = new Uint8Array(8);
  const failing = takeSendCall(call({ method: 'POST', body: late }), {
    credentials: 'host', reserve: (n) => { ledger.reserved += n; detach(late); return true; }, release: budget.release,
  });
  assert.equal(failing.ok, false);
  assert.deepEqual(codes(failing.problems), [`${PORT_PROBLEMS.BAD_VALUE} call.body`]);
  assert.equal(ledger.reserved, 0, 'the reservation was released');
  assert.throws(() => takeSendCall(call(), { credentials: 'host', reserve: () => true, release: 'no' }), TypeError, 'release is trusted, like reserve');
});

test('http: idleTimeout is a declared boolean (absent is false), and the snapshot keeps idleMs and the caller\'s header spelling', () => {
  const { checkHttp, takeHttp, takeSendCall } = ports.http;
  assert.equal(takeHttp({ send() {}, credentials: 'host' }).port.idleTimeout, false);
  assert.equal(takeHttp({ send() {}, credentials: 'host', idleTimeout: true }).port.idleTimeout, true);
  assert.deepEqual(codes(checkHttp({ send() {}, credentials: 'host', idleTimeout: 'yes' })), [`${PORT_PROBLEMS.BAD_VALUE} http.idleTimeout`]);
  const taken = takeSendCall(call({ idleMs: 60_000, headers: { 'OData-Version': '4.0', accept: 'a' } }), { credentials: 'host' });
  assert.equal(taken.call.idleMs, 60_000);
  assert.deepEqual(taken.call.headers.map(([name]) => name), ['odata-version', 'accept']);
  assert.deepEqual([...taken.call.headerNames], ['OData-Version', 'accept']);
  assert.equal(Object.isFrozen(taken.call.headerNames), true);
  assert.equal(takeSendCall(call(), { credentials: 'host' }).call.idleMs, undefined);
});

test('http: the three outcomes, the closed cause list and the phase rules', () => {
  const { checkHttpOutcome, HTTP_CAUSES, NOT_SENT_ONLY_CAUSES } = ports.http;
  const ok = (v) => assert.deepEqual(codes(checkHttpOutcome(v)), [], JSON.stringify(v));
  for (const cause of HTTP_CAUSES) ok({ kind: 'not-sent', cause });
  for (const cause of HTTP_CAUSES.filter((c) => !NOT_SENT_ONLY_CAUSES.includes(c))) ok({ kind: 'no-answer', cause, phase: 'before-headers' });
  ok({ kind: 'no-answer', cause: 'too-large', phase: 'during-body', status: 200, headers: { 'content-type': ['application/json'] } });
  ok({ kind: 'no-answer', cause: 'reset', phase: 'during-body' });
  ok({ kind: 'reply', status: 204, headers: {}, body: bytes() });
  ok({ kind: 'reply', status: 200, headers: { 'set-cookie': ['a=1', 'b=2'] }, body: bytes(3) });
  const bad = (v, expected) => assert.deepEqual(codes(checkHttpOutcome(v)), expected, JSON.stringify(v));
  bad({ kind: 'not-sent', cause: 'Timeout' }, [`${PORT_PROBLEMS.BAD_VALUE} outcome.cause`]);
  bad({ kind: 'not-sent', cause: 'timeout', status: 500 }, [`${PORT_PROBLEMS.UNKNOWN_PROPERTY} outcome.status`]);
  bad({ kind: 'no-answer', cause: 'refused-url', phase: 'before-headers' }, [`${PORT_PROBLEMS.BAD_VALUE} outcome.cause`]);
  bad({ kind: 'no-answer', cause: 'reset', phase: 'before-headers', status: 200 }, [`${PORT_PROBLEMS.UNKNOWN_PROPERTY} outcome.status`]);
  bad({ kind: 'no-answer', cause: 'reset', phase: 'during-body', body: bytes() }, [`${PORT_PROBLEMS.UNKNOWN_PROPERTY} outcome.body`]);
  bad({ kind: 'no-answer', cause: 'reset' }, [`${PORT_PROBLEMS.MISSING} outcome.phase`]);
  bad({ kind: 'reply', status: 200, headers: {} }, [`${PORT_PROBLEMS.MISSING} outcome.body`]);
  bad({ kind: 'reply', status: 99, headers: {}, body: bytes() }, [`${PORT_PROBLEMS.BAD_VALUE} outcome.status`]);
  bad({ kind: 'reply', status: 200, headers: {}, body: [1] }, [`${PORT_PROBLEMS.BAD_VALUE} outcome.body`]);
  bad({ kind: 'reply', status: 200, headers: { ETag: ['"1"'] }, body: bytes() }, [`${PORT_PROBLEMS.BAD_VALUE} outcome.headers#0`]);
  bad({ kind: 'reply', status: 200, headers: { etag: '"1"' }, body: bytes() }, [`${PORT_PROBLEMS.BAD_VALUE} outcome.headers#0`]);
  bad({ kind: 'reply', status: 200, headers: { etag: [] }, body: bytes() }, [`${PORT_PROBLEMS.BAD_VALUE} outcome.headers#0`]);
  bad({ kind: 'reply', status: 200, headers: {}, body: bytes(), cause: 'other' }, [`${PORT_PROBLEMS.UNKNOWN_PROPERTY} outcome.cause`]);
  bad({ kind: 'done' }, [`${PORT_PROBLEMS.BAD_VALUE} outcome.kind`]);
});

test('http: answer limits are the hosted ones unless widened; never narrower, and only whole numbers within a three-digit status', () => {
  const { answerLimits, checkHttpOutcome, HOSTED_ANSWER_LIMITS } = ports.http;
  assert.deepEqual(answerLimits(undefined), HOSTED_ANSWER_LIMITS);
  const wide = answerLimits({ maxHeaders: 8192, maxHeaderValues: 8192, minStatus: 0, maxStatus: 999 });
  assert.ok(Object.isFrozen(wide));
  for (const narrow of [{ maxHeaders: 10 }, { maxHeaderValues: 1 }, { minStatus: 200 }, { maxStatus: 500 }, { maxStatus: 1000 }, { minStatus: -1 }, { maxHeaders: 300.5 }, { extra: 1 }]) {
    assert.throws(() => answerLimits({ ...HOSTED_ANSWER_LIMITS, ...narrow }), TypeError, JSON.stringify(narrow));
  }
  const reply = { kind: 'reply', status: 0, headers: {}, body: bytes() };
  assert.deepEqual(codes(checkHttpOutcome(reply)), [`${PORT_PROBLEMS.BAD_VALUE} outcome.status`]);
  assert.deepEqual(codes(checkHttpOutcome(reply, wide)), []);
});

test('http: a singleton header with differing repeated values is a conflict, never the first or the last', () => {
  const { readSingletonHeader } = ports.http;
  assert.deepEqual(readSingletonHeader({}, 'etag'), { kind: 'absent' });
  assert.deepEqual(readSingletonHeader({ etag: ['W/"1"'] }, 'etag'), { kind: 'value', value: 'W/"1"' });
  assert.deepEqual(readSingletonHeader({ etag: [' "1"', '"1"\t'] }, 'etag'), { kind: 'value', value: '"1"' });
  assert.deepEqual(readSingletonHeader({ etag: ['"1"', '"2"'] }, 'etag'), { kind: 'conflict' });
  assert.deepEqual(readSingletonHeader({ 'retry-after': ['5', '6'] }, 'retry-after'), { kind: 'conflict' });
  // An inherited key is not a header.
  assert.deepEqual(readSingletonHeader(Object.create({ etag: ['"1"'] }), 'etag'), { kind: 'absent' });
});

test('http: a target is allowed only for its audience\'s origins, with no userinfo and no fragment', () => {
  const { allowedTarget } = ports.http;
  const allow = { dataverse: ['https://contoso.crm.dynamics.com'] };
  const at = (url, audience = 'dataverse') => allowedTarget({ parse: nodeUrlFacts, url, audience, allow }).ok;
  assert.equal(at('https://contoso.crm.dynamics.com/api/data/v9.2/'), true);
  assert.equal(at('https://CONTOSO.crm.dynamics.com:443/x'), true);
  assert.equal(at('https://contoso.crm.dynamics.com:8443/x'), false);
  assert.equal(at('http://contoso.crm.dynamics.com/x'), false);
  assert.equal(at('https://user@contoso.crm.dynamics.com/x'), false);
  assert.equal(at('https://contoso.crm.dynamics.com/x#frag'), false);
  assert.equal(at('https://contoso.crm.dynamics.com/x#'), false);
  assert.equal(at('https://contoso.crm.dynamics.com.fabrikam.example/x'), false);
  assert.equal(at('/relative'), false);
  assert.equal(at('https://contoso.crm.dynamics.com/x', 'graph'), false);
  assert.equal(at('https://contoso.crm.dynamics.com/x', '__proto__'), false);
  assert.equal(allowedTarget({ parse: () => { throw new Error('x'); }, url: 'https://contoso.crm.dynamics.com/', audience: 'dataverse', allow }).ok, false);
  assert.equal(allowedTarget({ parse: () => ({ origin: 'https://contoso.crm.dynamics.com' }), url: 'https://x/', audience: 'dataverse', allow }).ok, false);
});

// ---- credentials, cancel, clock, entropy -------------------------------------------------------------------------------------

test('credentials: token answers, identities and bindings', () => {
  const { checkTokenAnswer, checkTokenIdentity, checkCredentialBinding } = ports.credentials;
  assert.deepEqual(codes(checkTokenAnswer({ token: 't', expiresOn: 1, identity: 'k' })), []);
  assert.deepEqual(codes(checkTokenAnswer({ token: 't', expiresOn: null })), []);
  assert.deepEqual(codes(checkTokenAnswer({ token: null, failure: 'not-signed-in' })), []);
  assert.deepEqual(codes(checkTokenAnswer({ token: null })), [`${PORT_PROBLEMS.MISSING} answer.failure`]);
  assert.deepEqual(codes(checkTokenAnswer({ token: null, failure: 'AADSTS50076: ' + HOST_TEXT })), [`${PORT_PROBLEMS.BAD_VALUE} answer.failure`]);
  assert.deepEqual(codes(checkTokenAnswer({ token: '', failure: 'x' })), [`${PORT_PROBLEMS.BAD_VALUE} answer.token`, `${PORT_PROBLEMS.UNKNOWN_PROPERTY} answer.failure`]);
  assert.deepEqual(codes(checkTokenIdentity(null)), []);
  assert.deepEqual(codes(checkTokenIdentity('')), [`${PORT_PROBLEMS.BAD_VALUE} identity`]);
  assert.deepEqual(codes(checkCredentialBinding({ tenant: 't', subject: 's', generation: 'g' })), []);
  assert.deepEqual(codes(checkCredentialBinding({ tenant: 't', subject: '' })), [`${PORT_PROBLEMS.MISSING} binding.generation`, `${PORT_PROBLEMS.BAD_VALUE} binding.subject`]);
});

test('cancel: an already-cancelled signal notifies at once, every listener is told once, and errors are thrown together', () => {
  const { signal, cancel: fire } = createCancelController();
  assert.deepEqual(codes(ports.cancel.checkCancel(signal)), []);
  const told = [];
  const fn = () => told.push('twice');
  const off = signal.subscribe(fn);
  signal.subscribe(fn);
  signal.subscribe(() => { told.push('throws'); throw new Error('one'); });
  const removed = signal.subscribe(() => told.push('removed'));
  removed();
  off();
  assert.throws(() => fire(), (e) => e instanceof AggregateError && e.errors.length === 1);
  assert.deepEqual(told, ['twice', 'throws']);
  assert.equal(signal.isCancelled(), true);
  fire();
  assert.deepEqual(told, ['twice', 'throws']);
  let late = 0;
  const unsubscribe = signal.subscribe(() => { late += 1; });
  assert.equal(late, 1);
  assert.deepEqual(codes(ports.cancel.checkUnsubscribe(unsubscribe)), []);
  assert.throws(() => signal.subscribe('x'), TypeError);
});

test('clock and entropy answers', () => {
  const { checkNow, checkSleepOutcome } = ports.clock;
  const { checkUuid, checkEntropyBytes, uuidV4FromBytes } = ports.entropy;
  assert.deepEqual(codes(checkNow(0)), []);
  assert.deepEqual(codes(checkNow(NaN)), [`${PORT_PROBLEMS.BAD_VALUE} now`]);
  assert.deepEqual(codes(checkSleepOutcome({ kind: 'cancelled' })), []);
  assert.deepEqual(codes(checkSleepOutcome({ kind: 'woke' })), [`${PORT_PROBLEMS.BAD_VALUE} sleep.kind`]);
  assert.deepEqual(codes(checkUuid('00000000-0000-4000-8000-000000000000')), []);
  for (const bad of ['00000000-0000-0000-8000-000000000000', '00000000-0000-4000-c000-000000000000', 'ABCDEF00-0000-4000-8000-000000000000', '{00000000-0000-4000-8000-000000000000}']) {
    assert.deepEqual(codes(checkUuid(bad)), [`${PORT_PROBLEMS.BAD_VALUE} uuid`], bad);
  }
  assert.deepEqual(codes(checkEntropyBytes(bytes(4), 4)), []);
  assert.deepEqual(codes(checkEntropyBytes(bytes(3), 4)), [`${PORT_PROBLEMS.BAD_VALUE} bytes`]);
  assert.deepEqual(codes(checkEntropyBytes([0, 0, 0, 0], 4)), [`${PORT_PROBLEMS.BAD_VALUE} bytes`]);
  assert.equal(uuidV4FromBytes(new Uint8Array(16).fill(0xff)), 'ffffffff-ffff-4fff-bfff-ffffffffffff');
  assert.equal(uuidV4FromBytes(new Uint8Array(16)), '00000000-0000-4000-8000-000000000000');
  assert.throws(() => uuidV4FromBytes(bytes(15)), TypeError);
});

// ---- sources ----------------------------------------------------------------------------------------------------------------

test('sources: the declared form, and a files snapshot with canonical unique paths', () => {
  const { checkSources, checkSourceSnapshot, isLogicalPath } = ports.sources;
  assert.deepEqual(codes(checkSources({ snapshot() {}, form: 'files' })), []);
  assert.deepEqual(codes(checkSources({ snapshot() {}, form: 'live' })), [`${PORT_PROBLEMS.BAD_VALUE} sources.form`]);
  for (const ok of ['spec.json', 'pages/home.tsx', 'a/b/c']) assert.equal(isLogicalPath(ok), true, ok);
  for (const bad of ['', '/abs', 'a//b', './a', 'a/../b', 'a\\b', 'a/', 'a\0b', 'C:/x'.replace('C:', '..')]) assert.equal(isLogicalPath(bad), false, bad);
  const file = (path) => ({ path, bytes: bytes(1), sha256: SHA });
  assert.deepEqual(codes(checkSourceSnapshot({ kind: 'files', files: [file('spec.json')], problems: [{ path: 'pages/a.tsx', kind: 'missing' }] }, { form: 'files' })), []);
  assert.deepEqual(codes(checkSourceSnapshot({ kind: 'files', files: [file('Spec.json'), file('spec.json')], problems: [] })), [`${PORT_PROBLEMS.DUPLICATE} snapshot.paths[1]`]);
  assert.deepEqual(codes(checkSourceSnapshot({ kind: 'files', files: [file('a')], problems: [{ path: 'a', kind: 'denied' }] })), [`${PORT_PROBLEMS.DUPLICATE} snapshot.paths[1]`]);
  assert.deepEqual(codes(checkSourceSnapshot({ kind: 'files', files: [{ path: '../x', bytes: 'x', sha256: SHA.toUpperCase() }], problems: [{ path: 'b', kind: 'gone' }] })), [
    `${PORT_PROBLEMS.BAD_VALUE} snapshot.files[0].path`, `${PORT_PROBLEMS.BAD_VALUE} snapshot.files[0].bytes`, `${PORT_PROBLEMS.BAD_VALUE} snapshot.files[0].sha256`, `${PORT_PROBLEMS.BAD_VALUE} snapshot.problems[0].kind`,
  ]);
  assert.deepEqual(codes(checkSourceSnapshot({ kind: 'files', files: [] })), [`${PORT_PROBLEMS.MISSING} snapshot.problems`]);
  assert.deepEqual(codes(checkSourceSnapshot({ kind: 'files', files: [], problems: [] }, { form: 'handle' })), [`${PORT_PROBLEMS.BAD_VALUE} snapshot.kind`]);
});

test('sources: a folder that could not be listed is a { prefix, kind } problem of the files form — one per prefix, never beside a path', () => {
  const { checkSourceSnapshot, takeSourceSnapshot, isLogicalPrefix } = ports.sources;
  for (const ok of ['pages/', 'a/b/']) assert.equal(isLogicalPrefix(ok), true, ok);
  for (const bad of ['pages', '/pages/', 'a//', '../', '', 'a/./']) assert.equal(isLogicalPrefix(bad), false, bad);
  const file = (path) => ({ path, bytes: bytes(1), sha256: SHA });
  const snap = (problems, files = []) => codes(checkSourceSnapshot({ kind: 'files', files: files.map(file), problems }));
  assert.deepEqual(snap([{ prefix: 'pages/', kind: 'denied' }], ['pages/home.tsx']), [], 'an include read beside a prefix that failed');
  assert.deepEqual(snap([{ prefix: 'pages', kind: 'denied' }]), [`${PORT_PROBLEMS.BAD_VALUE} snapshot.problems[0].prefix`]);
  assert.deepEqual(snap([{ prefix: 'pages/', path: 'pages/a', kind: 'denied' }]), [`${PORT_PROBLEMS.BAD_VALUE} snapshot.problems[0]`]);
  assert.deepEqual(snap([{ kind: 'denied' }]), [`${PORT_PROBLEMS.MISSING} snapshot.problems[0]`]);
  assert.deepEqual(snap([{ prefix: 'pages/', kind: 'denied' }, { prefix: 'Pages/', kind: 'unsafe' }]), [`${PORT_PROBLEMS.DUPLICATE} snapshot.prefixes[1]`]);
  assert.deepEqual(snap([{ prefix: '', kind: 'denied' }, { prefix: '', kind: 'denied' }]), [`${PORT_PROBLEMS.DUPLICATE} snapshot.prefixes[1]`], 'the root failed twice');
  // Failed folders are disjoint as requested prefixes are: a failure inside a failed folder is already that folder's failure.
  assert.deepEqual(snap([{ prefix: '', kind: 'denied' }, { prefix: 'nested/', kind: 'denied' }]), [`${PORT_PROBLEMS.DUPLICATE} snapshot.prefixes[1]`], 'a folder inside the failed root');
  assert.deepEqual(snap([{ prefix: 'pages/sub/', kind: 'denied' }, { prefix: 'PAGES/', kind: 'denied' }]), [`${PORT_PROBLEMS.DUPLICATE} snapshot.prefixes[1]`], 'a failed folder around another');
  const taken = takeSourceSnapshot({ kind: 'files', files: [], problems: [{ prefix: 'pages/', kind: 'denied' }] }, { form: 'files' });
  assert.deepEqual(taken.value.problems, [{ prefix: 'pages/', kind: 'denied' }]);
});

test('sources: a handle snapshot, its reads and its listings', () => {
  const { checkSourceSnapshot, checkSourceRead, checkSourceListing } = ports.sources;
  const handle = { kind: 'handle', read() {}, list() {}, release() {} };
  assert.deepEqual(codes(checkSourceSnapshot(handle, { form: 'handle' })), []);
  class Handle { read() {} list() {} release() {} }
  const instance = Object.assign(new Handle(), { kind: 'handle' });
  assert.deepEqual(codes(checkSourceSnapshot(instance)), []);
  assert.deepEqual(codes(checkSourceSnapshot({ kind: 'handle', read() {}, list: 1 })), [`${PORT_PROBLEMS.NOT_A_FUNCTION} snapshot.list`, `${PORT_PROBLEMS.MISSING} snapshot.release`]);
  assert.deepEqual(codes(checkSourceSnapshot({ ...handle, files: [] })), [`${PORT_PROBLEMS.UNKNOWN_PROPERTY} snapshot.files`]);
  assert.deepEqual(codes(checkSourceSnapshot(handle, { form: 'files' })), [`${PORT_PROBLEMS.BAD_VALUE} snapshot.kind`]);
  assert.deepEqual(codes(checkSourceRead({ bytes: bytes(2) })), []);
  assert.deepEqual(codes(checkSourceRead({ problem: 'too-large' })), []);
  assert.deepEqual(codes(checkSourceRead({ bytes: bytes(2), problem: 'denied' })), [`${PORT_PROBLEMS.BAD_VALUE} read`]);
  assert.deepEqual(codes(checkSourceRead({})), [`${PORT_PROBLEMS.MISSING} read`]);
  assert.deepEqual(codes(checkSourceListing({ paths: ['a', 'b/c'] })), []);
  assert.deepEqual(codes(checkSourceListing({ paths: ['a', 'A'] })), [`${PORT_PROBLEMS.DUPLICATE} list.paths[1]`]);
  assert.deepEqual(codes(checkSourceListing({ paths: ['/a'] })), [`${PORT_PROBLEMS.BAD_VALUE} list.paths[0]`]);
  assert.deepEqual(codes(checkSourceListing({ problem: 'unsafe' })), []);
  assert.deepEqual(codes(checkSourceListing({ paths: [], complete: false })), [`${PORT_PROBLEMS.UNKNOWN_PROPERTY} list#1`]);
});

test('sources: one canonical path set — case folded both ways, Unicode composed, a file never beside a folder of its name', () => {
  const { checkSourceSnapshot, checkSourceListing } = ports.sources;
  const file = (path) => ({ path, bytes: bytes(1), sha256: SHA });
  const snap = (...paths) => codes(checkSourceSnapshot({ kind: 'files', files: paths.map(file), problems: [] }));
  const dup = [`${PORT_PROBLEMS.DUPLICATE} snapshot.paths[1]`];
  assert.deepEqual(snap('pages/a.tsx', 'pages/b.tsx', 'spec.json'), []);
  assert.deepEqual(snap('Pages/a.tsx', 'pages/b.tsx'), dup, 'two spellings of one folder');
  assert.deepEqual(snap('a', 'a/b'), dup, 'a file beside a folder of its name');
  assert.deepEqual(snap('a/b', 'A'), dup, 'a folder beside a file of its name, by case');
  assert.deepEqual(snap('caf\u00e9.tsx', 'cafe\u0301.tsx'), dup, 'precomposed and decomposed');
  assert.deepEqual(snap('stra\u00dfe.tsx', 'STRASSE.tsx'), dup, 'equal once upper-cased');
  assert.deepEqual(codes(checkSourceListing({ paths: ['x/y', 'X/z'] })), [`${PORT_PROBLEMS.DUPLICATE} list.paths[1]`]);
  assert.deepEqual(codes(checkSourceListing({ paths: ['x', 'x/z'] })), [`${PORT_PROBLEMS.DUPLICATE} list.paths[1]`]);
  assert.deepEqual(codes(checkSourceListing({ paths: ['n\u00e9', 'ne\u0301'] })), [`${PORT_PROBLEMS.DUPLICATE} list.paths[1]`]);
});

test('sources: count and byte bounds are judged before anything is copied, and a taken snapshot is owned', () => {
  const { takeSourceSnapshot, checkSourceSnapshot, takeSourceRead, takeSourceListing } = ports.sources;
  const file = (path, n = 2) => ({ path, bytes: new Uint8Array(n).fill(1), sha256: SHA });
  const three = { kind: 'files', files: [file('a'), file('b'), file('c')], problems: [] };
  assert.deepEqual(codes(checkSourceSnapshot(three, { form: 'files', maxFiles: 2 })), [`${PORT_PROBLEMS.TOO_MANY} snapshot.files`]);
  assert.deepEqual(codes(checkSourceSnapshot(three, { form: 'files', maxBytes: 5 })), [`${PORT_PROBLEMS.TOO_MANY} snapshot.bytes`]);
  assert.deepEqual(codes(checkSourceSnapshot(three, { form: 'files', maxBytes: 6 })), []);
  assert.deepEqual(codes(takeSourceRead({ bytes: bytes(9) }, { maxBytes: 8 }).problems), [`${PORT_PROBLEMS.TOO_MANY} read.bytes`]);
  assert.deepEqual(codes(takeSourceListing({ paths: ['a', 'b'] }, { maxPaths: 1 }).problems), [`${PORT_PROBLEMS.TOO_MANY} list.paths`]);
  for (const bad of [{ maxFiles: -1 }, { maxBytes: 1.5 }, { form: 'files', maxFiles: Infinity }]) {
    assert.throws(() => checkSourceSnapshot(three, bad), TypeError, JSON.stringify(bad));
  }
  const taken = takeSourceSnapshot(three, { form: 'files' });
  three.files[0].bytes[0] = 9;
  three.files.push(file('d'));
  assert.equal(taken.value.files.length, 3);
  assert.equal(taken.value.files[0].bytes[0], 1);
  assert.ok(Object.isFrozen(taken.value.files) && Object.isFrozen(taken.value.files[0]));
  let reads = 0;
  const handle = { kind: 'handle', list() {}, release() {} };
  Object.defineProperty(handle, 'read', { value() { reads += 1; return this === handle; }, enumerable: true });
  const held = takeSourceSnapshot(handle, { form: 'handle' });
  assert.equal(held.value.read('a'), true, 'called on the handle it was read from');
  assert.equal(reads, 1);
});

// ---- records ----------------------------------------------------------------------------------------------------------------

test('sources: the files form judges the bytes it copies — a buffer resized or detached while a later entry is read is seen as it is copied', () => {
  const { takeSourceSnapshot } = ports.sources;
  // A length-tracking view over a resizable buffer: one byte when its entry is read, seven once the next entry's read ran.
  const growable = new ArrayBuffer(1, { maxByteLength: 64 });
  const tracking = new Uint8Array(growable);
  const after = (effect) => new Proxy({ path: 'b', bytes: new Uint8Array(0), sha256: SHA }, {
    getOwnPropertyDescriptor(target, key) { effect(); return Reflect.getOwnPropertyDescriptor(target, key); },
  });
  const resized = { kind: 'files', files: [{ path: 'a', bytes: tracking, sha256: SHA }, after(() => growable.resize(7))], problems: [] };
  assert.deepEqual(codes(takeSourceSnapshot(resized, { form: 'files', maxBytes: 1 }).problems), [`${PORT_PROBLEMS.TOO_MANY} snapshot.bytes`]);
  growable.resize(1);
  const fits = takeSourceSnapshot(resized, { form: 'files', maxBytes: 7 });
  assert.deepEqual(codes(fits.problems), []);
  assert.equal(fits.value.files[0].bytes.length, 7, 'the copy is of the bytes that were counted');
  const doomed = new Uint8Array(4);
  const detached = { kind: 'files', files: [{ path: 'a', bytes: doomed, sha256: SHA }, after(() => { if (doomed.buffer.byteLength) structuredClone(doomed.buffer, { transfer: [doomed.buffer] }); })], problems: [] };
  let answer;
  assert.doesNotThrow(() => { answer = takeSourceSnapshot(detached, { form: 'files' }); });
  assert.deepEqual(codes(answer.problems), [`${PORT_PROBLEMS.BAD_VALUE} snapshot.files[0].bytes`]);
});

test('sources: a capture counts every entry it answers for — files, problems and failed folders together — against one bound', () => {
  const { checkSourceSnapshot } = ports.sources;
  const file = (path) => ({ path, bytes: bytes(1), sha256: SHA });
  const value = { kind: 'files', files: [file('app.json')], problems: [{ path: 'locked/a', kind: 'denied' }, { path: 'locked/b', kind: 'denied' }] };
  assert.deepEqual(codes(checkSourceSnapshot(value, { form: 'files', maxFiles: 2 })), [`${PORT_PROBLEMS.TOO_MANY} snapshot.entries`]);
  assert.deepEqual(codes(checkSourceSnapshot(value, { form: 'files', maxFiles: 3 })), []);
});

test('sources: the capture root is the empty prefix, and the host\'s own folder is outside every namespace', () => {
  const { isSourcePrefix, checkSourceSnapshot, checkSourceListing, RESERVED_SOURCE_FOLDERS } = ports.sources;
  assert.deepEqual([...RESERVED_SOURCE_FOLDERS], ['.maker-workspace/']);
  for (const ok of ['', 'pages/', 'a/b/']) assert.equal(isSourcePrefix(ok), true, ok);
  for (const bad of ['pages', '/', 'a//', '.maker-workspace/', '.Maker-Workspace/sub/']) assert.equal(isSourcePrefix(bad), false, bad);
  const file = (path) => ({ path, bytes: bytes(1), sha256: SHA });
  assert.deepEqual(codes(checkSourceSnapshot({ kind: 'files', files: [file('app.json')], problems: [{ prefix: '', kind: 'denied' }] })), []);
  assert.deepEqual(codes(checkSourceSnapshot({ kind: 'files', files: [file('.maker-workspace/apply-snapshot.json')], problems: [] })), [`${PORT_PROBLEMS.BAD_VALUE} snapshot.files[0].path`]);
  assert.deepEqual(codes(checkSourceSnapshot({ kind: 'files', files: [], problems: [{ path: '.MAKER-WORKSPACE/x', kind: 'denied' }] })), [`${PORT_PROBLEMS.BAD_VALUE} snapshot.problems[0].path`]);
  assert.deepEqual(codes(checkSourceListing({ paths: ['app.json', '.maker-workspace/a'] })), [`${PORT_PROBLEMS.BAD_VALUE} list.paths[1]`]);
});

test('sources: a request is taken once — canonical names, one path set, folders that do not overlap — and copied', () => {
  const { takeSourceRequest, MAX_SOURCE_FILES } = ports.sources;
  const problems = (request) => codes(takeSourceRequest(request).problems);
  const given = { spec: 'app.json', include: ['lib/util.ts'], prefixes: [''] };
  const taken = takeSourceRequest(given);
  assert.deepEqual(codes(taken.problems), []);
  given.include.push('other.ts');
  assert.deepEqual({ ...taken.value, include: [...taken.value.include], prefixes: [...taken.value.prefixes] }, { spec: 'app.json', include: ['lib/util.ts'], prefixes: [''] });
  assert.ok(Object.isFrozen(taken.value) && Object.isFrozen(taken.value.include));
  assert.deepEqual(problems({ include: [], prefixes: ['pages/', 'pages/sub/'] }), [`${PORT_PROBLEMS.DUPLICATE} request.prefixes[1]`], 'a folder inside another');
  assert.deepEqual(problems({ include: [], prefixes: ['pages/sub/', 'pages/'] }), [`${PORT_PROBLEMS.DUPLICATE} request.prefixes[1]`], 'either order');
  assert.deepEqual(problems({ include: [], prefixes: ['', 'lib/'] }), [`${PORT_PROBLEMS.DUPLICATE} request.prefixes[1]`], 'the root holds every folder');
  assert.deepEqual(problems({ include: [], prefixes: ['pages/', 'PAGES/'] }), [`${PORT_PROBLEMS.DUPLICATE} request.prefixes[1]`], 'one folder spelled twice');
  assert.deepEqual(problems({ include: [], prefixes: ['pages/', 'pages-old/'] }), [], 'a sibling that shares a spelling is another folder');
  assert.deepEqual(problems({ spec: 'app.json', include: ['APP.JSON'], prefixes: [] }), [`${PORT_PROBLEMS.DUPLICATE} request.paths[1]`]);
  assert.deepEqual(problems({ include: ['../x'], prefixes: ['pages'] }), [`${PORT_PROBLEMS.BAD_VALUE} request.include[0]`, `${PORT_PROBLEMS.BAD_VALUE} request.prefixes[0]`]);
  assert.deepEqual(problems({ include: ['.maker-workspace/a'], prefixes: [] }), [`${PORT_PROBLEMS.BAD_VALUE} request.include[0]`]);
  assert.deepEqual(problems({ include: Array.from({ length: MAX_SOURCE_FILES + 1 }, (_, i) => `f${i}`), prefixes: [] }), [`${PORT_PROBLEMS.TOO_MANY} request.include`]);
  assert.deepEqual(problems({ include: [], prefixes: [], extra: 1 }), [`${PORT_PROBLEMS.UNKNOWN_PROPERTY} request#2`]);
});

// ---- records ----------------------------------------------------------------------------------------------------------------

const casRecords = (over = {}) => ({ read() {}, probe() {}, list() {}, withLease() {}, write() {}, remove() {}, writes: 'cas', persistent: false, coordination: 'process', families: { record: 'cas', app: 'none' }, ...over });

test('records: the advertised write capability, and no method of the other one', () => {
  const { checkRecords } = ports.records;
  assert.deepEqual(codes(checkRecords(casRecords())), []);
  const underLease = { read() {}, probe() {}, list() {}, withLease() {}, createExclusive() {}, replaceUnderLease() {}, removeUnderLease() {}, writes: 'under-lease', persistent: true, coordination: 'workspace', families: { record: 'upsert', app: 'none', pages: 'none', snapshot: 'replace' } };
  assert.deepEqual(codes(checkRecords(underLease)), []);
  assert.deepEqual(codes(checkRecords({ ...underLease, write() {} })), [`${PORT_PROBLEMS.UNADVERTISED} records.write`]);
  assert.deepEqual(codes(checkRecords(casRecords({ createExclusive() {} }))), [`${PORT_PROBLEMS.UNADVERTISED} records.createExclusive`]);
  assert.deepEqual(codes(checkRecords(casRecords({ remove: undefined }))), [`${PORT_PROBLEMS.MISSING} records.remove`]);
  assert.deepEqual(codes(checkRecords(casRecords({ writes: 'hash' }))), [`${PORT_PROBLEMS.BAD_VALUE} records.writes`]);
  assert.deepEqual(codes(checkRecords(casRecords({ persistent: 'yes', coordination: 'global' }))), [`${PORT_PROBLEMS.BAD_VALUE} records.persistent`, `${PORT_PROBLEMS.BAD_VALUE} records.coordination`]);
  assert.deepEqual(codes(checkRecords(casRecords({ families: { record: 'cas', Record: 'cas' } }))), [`${PORT_PROBLEMS.UNKNOWN_PROPERTY} records.families#1`]);
  assert.deepEqual(codes(checkRecords(casRecords({ families: undefined }))), [`${PORT_PROBLEMS.MISSING} records.families`]);
});

test('records: a read-only port reads and does nothing else — a write, a lease, a family, a grant or an owner refuses it, never attenuated', () => {
  const { takeRecordReader, takeAnyRecords, READER_FORBIDDEN } = ports['records-reader'];
  const { takeRecords } = ports.records;
  const reader = { readOnly: true, read() {}, list() {}, persistent: true, coordination: 'workspace' };
  assert.deepEqual(codes(takeRecordReader(reader).problems), []);
  const taken = takeAnyRecords(reader).port;
  assert.deepEqual(Object.keys(taken).sort(), ['coordination', 'list', 'persistent', 'read', 'readOnly']);
  assert.ok(Object.isFrozen(taken));
  for (const name of READER_FORBIDDEN) {
    const got = takeAnyRecords({ ...reader, [name]: name === 'writes' ? 'cas' : name === 'families' ? { record: 'cas' } : () => {} });
    assert.equal(got.port, null, name);
    assert.deepEqual(codes(got.problems), [`${PORT_PROBLEMS.UNADVERTISED} records.${name}`], name);
  }
  // Only an affirmative `readOnly: true` makes a reader. Any other value is no claim to be one: the port is judged as a full store,
  // exactly as it was before the reader existed, so a malformed flag can neither make a reader nor change how a full store is judged.
  for (const readOnly of ['yes', false, 0]) {
    assert.deepEqual(codes(takeAnyRecords({ ...reader, readOnly }).problems), codes(takeRecords({ ...reader, readOnly }).problems), String(readOnly));
    assert.equal(takeAnyRecords({ ...reader, readOnly }).port, null, `${readOnly}: a reader's members are no full store`);
  }
  assert.deepEqual(codes(takeAnyRecords({ ...reader, list: undefined }).problems), [`${PORT_PROBLEMS.MISSING} records.list`]);
  // A full store that also claims to be read-only is refused, not taken as either.
  const full = casRecords({ readOnly: true });
  assert.equal(takeAnyRecords(full).port, null);
  assert.deepEqual(codes(takeAnyRecords(casRecords()).problems), codes(takeRecords(casRecords()).problems));
});

test('records: the read-only flag is read ONCE; a flag that cannot be read refuses the port; any flag but true is the full store\'s judgement', () => {
  const { takeAnyRecords } = ports['records-reader'];
  const { takeRecords } = ports.records;
  const { composeHost } = ports.capabilities;
  const reader = { read() {}, list() {}, persistent: true, coordination: 'workspace' };
  // A getter that says `true` once and something else after: one read, so the answer is the reader of the first.
  let reads = 0;
  const flipping = Object.defineProperty({ ...reader }, 'readOnly', { enumerable: true, get() { reads += 1; return reads === 1 ? true : 'no'; } });
  const taken = takeAnyRecords(flipping);
  assert.equal(reads, 1);
  assert.deepEqual(codes(taken.problems), []);
  assert.equal(taken.port.readOnly, true);
  // A flag whose read throws is not known, so the port is neither: refused by name.
  const throwing = Object.defineProperty({ ...reader }, 'readOnly', { enumerable: true, get() { throw new Error(HOST_TEXT); } });
  const refused = takeAnyRecords(throwing);
  assert.equal(refused.port, null);
  assert.deepEqual(codes(refused.problems), [`${PORT_PROBLEMS.UNREADABLE} records.readOnly`]);
  // A full store with the flag absent, false, undefined or 0 is taken, and offered, exactly as the full store's own taker takes it.
  const offersOf = (records) => JSON.parse(JSON.stringify(composeHost({ records }).offers));
  for (const over of [{}, { readOnly: false }, { readOnly: undefined }, { readOnly: 0 }]) {
    const port = casRecords(over);
    const any = takeAnyRecords(port);
    const plain = takeRecords(port);
    assert.deepEqual(codes(any.problems), codes(plain.problems), JSON.stringify(over));
    assert.deepEqual(Object.keys(any.port).sort(), Object.keys(plain.port).sort(), JSON.stringify(over));
    assert.equal('readOnly' in any.port, false, JSON.stringify(over));
    assert.deepEqual(offersOf(port), offersOf(casRecords()), JSON.stringify(over));
  }
});
test('records: unguarded writes are granted per record kind, with exactly the methods the grant needs and an owner to mint names', () => {
  const { checkRecords, takeRecords, identityProblem, unguardedAllows, UNGUARDED_KINDS } = ports.records;
  const owner = { stamp() {}, judge() {}, expired() {}, uniqueName() {} };
  const base = { read() {}, probe() {}, list() {}, withLease() {}, createExclusive() {}, replaceUnderLease() {}, removeUnderLease() {}, writes: 'under-lease', persistent: true, coordination: 'workspace', families: { record: 'upsert', app: 'none', pages: 'none', snapshot: 'upsert' } };
  const full = { ...base, unguarded: { 'distrust-marker': ['create', 'retire'] }, publish() {}, retire() {}, owner };
  assert.deepEqual([...UNGUARDED_KINDS], ['distrust-marker', 'page-ownership', 'page-published', 'deployed-baseline'], 'the kinds today\'s runs write without a lock of their own');
  assert.deepEqual(codes(checkRecords(full)), []);
  assert.deepEqual(codes(checkRecords({ ...base, owner })), [], 'the owner service on its own');
  assert.deepEqual(codes(checkRecords({ ...full, owner: undefined })), [`${PORT_PROBLEMS.MISSING} records.owner`], 'create mints names');
  assert.deepEqual(codes(checkRecords({ ...full, retire: undefined })), [`${PORT_PROBLEMS.MISSING} records.retire`]);
  assert.deepEqual(codes(checkRecords({ ...full, unguarded: { 'distrust-marker': ['retire'] }, owner: undefined, publish: undefined })), [], 'retire alone');
  assert.deepEqual(codes(checkRecords({ ...full, unguarded: { 'distrust-marker': ['retire'] } })), [`${PORT_PROBLEMS.UNADVERTISED} records.publish`]);
  assert.deepEqual(codes(checkRecords({ ...base, publish() {} })), [`${PORT_PROBLEMS.UNADVERTISED} records.publish`], 'a method without a grant');
  // An action is refused unless the row names it: replace and create-if-absent only where a page row does.
  for (const bad of [['replace'], ['create-if-absent'], ['create', 'replace'], ['create', 'create'], [], ['remove']]) {
    assert.deepEqual(codes(checkRecords({ ...full, unguarded: { 'distrust-marker': bad } })).filter((c) => c.includes('unguarded')), [`${PORT_PROBLEMS.BAD_VALUE} records.unguarded.distrust-marker`], JSON.stringify(bad));
  }
  const pages = { 'page-ownership': ['create-if-absent', 'retire'], 'page-published': ['replace'], 'deployed-baseline': ['replace'] };
  assert.deepEqual(codes(checkRecords({ ...base, unguarded: pages, publish() {}, retire() {} })), [], 'the page rows name replace and create-if-absent; no owner needed');
  for (const [kind, bad] of [['page-ownership', ['create']], ['page-ownership', ['replace']], ['page-published', ['create-if-absent']], ['page-published', ['retire']], ['deployed-baseline', ['create']]]) {
    assert.deepEqual(codes(checkRecords({ ...base, unguarded: { [kind]: bad }, publish() {}, retire() {} })).filter((c) => c.includes('unguarded')), [`${PORT_PROBLEMS.BAD_VALUE} records.unguarded.${kind}`], `${kind} ${bad}`);
  }
  assert.ok(codes(checkRecords({ ...full, unguarded: { snapshot: ['create'] } })).includes(`${PORT_PROBLEMS.UNKNOWN_PROPERTY} records.unguarded#0`), 'a kind written under its lease');
  assert.deepEqual(codes(checkRecords({ ...full, owner: { ...owner, judge: 1 } })), [`${PORT_PROBLEMS.NOT_A_FUNCTION} records.owner.judge`]);
  const grant = { 'distrust-marker': ['create'] };
  const taken = takeRecords({ ...full, unguarded: grant, retire: undefined });
  grant['distrust-marker'].push('retire');
  assert.deepEqual([...taken.port.unguarded['distrust-marker']], ['create'], 'the grant is copied when taken');
  const name = 'apply-snapshot.distrust.123.1700000000000.abc.json';
  assert.equal(unguardedAllows(taken.port.unguarded, name, 'create'), true);
  assert.equal(unguardedAllows(taken.port.unguarded, name, 'retire'), false);
  assert.equal(unguardedAllows(taken.port.unguarded, 'apply-snapshot.json', 'create'), false);
  const body = (value) => new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));
  assert.equal(identityProblem(name, body({ id: '123.1700000000000.abc', reason: 'r' })), null);
  assert.match(identityProblem(name, body({ id: '123.1700000000000.abd' })), /id in its name/);
  assert.match(identityProblem(name, body('[]')), /not a JSON object/);
  assert.match(identityProblem(name, Uint8Array.of(0xff, 0x7b, 0x7d)), /not a JSON object/, 'bytes that are not UTF-8');
  assert.equal(identityProblem('apply-snapshot.json', body('x')), null, 'a kind with no identity rule');
  const { takeRecordPublish } = ports.records;
  const outcome = (value, options) => codes(takeRecordPublish(value, options).problems);
  assert.deepEqual(outcome({ kind: 'kept', version: 'v' }, { action: 'create-if-absent' }), [], 'kept: a create-if-absent\'s own');
  for (const options of [{}, { action: 'create' }, { action: 'replace' }, { retire: true }]) {
    assert.deepEqual(outcome({ kind: 'kept', version: 'v' }, options), [`${PORT_PROBLEMS.BAD_VALUE} write.kind`], JSON.stringify(options));
  }
  assert.deepEqual(outcome({ kind: 'kept' }, { action: 'create-if-absent' }), [`${PORT_PROBLEMS.MISSING} write.version`]);
  assert.deepEqual(outcome({ kind: 'conflict' }, { action: 'create-if-absent' }), []);
  assert.deepEqual(outcome({ kind: 'conflict' }, { action: 'replace' }), [`${PORT_PROBLEMS.BAD_VALUE} publish.kind`], 'a replace never conflicts');
  assert.throws(() => takeRecordPublish({ kind: 'done' }, { retire: true, action: 'replace' }), TypeError);
});

test('records: the owner service answers alive, dead or unknown; expiry is a separate answer over two times', () => {
  const { takeOwnerVerdict, takeOwnerStamp, takeOwnerName, ownerExpired, OWNER_EXPIRY_MS, OWNER_VERDICTS } = ports['records-owner'];
  assert.deepEqual([...OWNER_VERDICTS], ['alive', 'dead', 'unknown']);
  for (const verdict of OWNER_VERDICTS) assert.deepEqual(codes(takeOwnerVerdict(verdict).problems), []);
  assert.deepEqual(codes(takeOwnerVerdict('expired').problems), [`${PORT_PROBLEMS.BAD_VALUE} owner.judge`]);
  assert.deepEqual(codes(takeOwnerStamp({ v: 1, host: 'h', id: 'x' }).problems), []);
  assert.ok(takeOwnerStamp('x'.repeat(2048)).problems.length > 0, 'a stamp past its bound');
  const nested = (levels) => { const stamp = { v: 1 }; let at = stamp; for (let i = 0; i < levels; i += 1) { at.a = {}; at = at.a; } return stamp; };
  assert.deepEqual(codes(takeOwnerStamp(nested(8)).problems), [], 'nested 8 levels below the stamp');
  assert.deepEqual(codes(takeOwnerStamp(nested(9)).problems), [`${PORT_PROBLEMS.BAD_VALUE} owner.stamp`], 'nested 9 levels');
  assert.deepEqual(codes(takeOwnerStamp({ v: 2 ** 53 }).problems), [`${PORT_PROBLEMS.BAD_VALUE} owner.stamp`], 'a v that is not a safe integer');
  assert.deepEqual(codes(takeOwnerName({ name: 'apply-snapshot.distrust.a.json', id: 'a' }, 'distrust-marker').problems), []);
  assert.deepEqual(codes(takeOwnerName({ name: 'apply-snapshot.distrust.a.json' }, 'distrust-marker').problems), [`${PORT_PROBLEMS.MISSING} owner.uniqueName.id`]);
  assert.deepEqual(codes(takeOwnerName({ name: 'apply-snapshot.json', id: 'unrelated' }, 'distrust-marker').problems),
    [`${PORT_PROBLEMS.BAD_VALUE} owner.uniqueName.name`], 'a name of another kind');
  assert.deepEqual(codes(takeOwnerName({ name: 'fence/a', id: 'a' }, 'distrust-marker').problems),
    [`${PORT_PROBLEMS.BAD_VALUE} owner.uniqueName.name`], 'a name of no known kind');
  assert.deepEqual(codes(takeOwnerName({ name: 'apply-snapshot.distrust.a.json', id: 'b' }, 'distrust-marker').problems),
    [`${PORT_PROBLEMS.BAD_VALUE} owner.uniqueName.id`], 'an id that is not the one its name spells');
  assert.throws(() => takeOwnerName({ name: 'apply-snapshot.distrust.a.json', id: 'a' }), TypeError, 'no kind to check the name against');
  const now = 2_000_000_000_000;
  assert.equal(ownerExpired(now, now), false);
  assert.equal(ownerExpired(now - OWNER_EXPIRY_MS + 1, now), false);
  assert.equal(ownerExpired(now - OWNER_EXPIRY_MS, now), true);
  assert.equal(ownerExpired(now + 60_000, now), false, 'a time ahead of the clock has not expired');
  assert.equal(ownerExpired('soon', now), true);
});

test('records: write capabilities are advertised per family, each one the port\'s write methods can give', () => {
  const { checkRecords, takeRecords, FAMILY_WRITES } = ports.records;
  assert.deepEqual([...FAMILY_WRITES], ['cas', 'upsert', 'replace', 'none']);
  // A list of names said which families exist, not what each one lets a holder write: it is no longer the declaration.
  assert.deepEqual(codes(checkRecords(casRecords({ families: ['record'] }))), [`${PORT_PROBLEMS.NOT_AN_OBJECT} records.families`]);
  assert.deepEqual(codes(checkRecords(casRecords({ families: {} }))), [`${PORT_PROBLEMS.BAD_VALUE} records.families`], 'a store that gives no family');
  assert.deepEqual(codes(checkRecords(casRecords({ families: { record: 'upsert' } }))), [`${PORT_PROBLEMS.BAD_VALUE} records.families.record`], 'a cas store has no write under a lease');
  const underLease = casRecords({ write: undefined, remove: undefined, createExclusive() {}, replaceUnderLease() {}, removeUnderLease() {}, writes: 'under-lease' });
  delete underLease.write;
  delete underLease.remove;
  assert.deepEqual(codes(checkRecords({ ...underLease, families: { record: 'cas' } })), [`${PORT_PROBLEMS.BAD_VALUE} records.families.record`], 'an under-lease store has no compare-and-swap');
  assert.deepEqual(codes(checkRecords({ ...underLease, families: { record: 'sometimes' } })), [`${PORT_PROBLEMS.BAD_VALUE} records.families.record`]);
  const families = { record: 'upsert', snapshot: 'replace', app: 'none' };
  const taken = takeRecords({ ...underLease, families });
  assert.deepEqual(codes(taken.problems), []);
  families.app = 'upsert';
  assert.deepEqual({ ...taken.port.families }, { record: 'upsert', snapshot: 'replace', app: 'none' }, 'the declaration is copied when taken');
  assert.ok(Object.isFrozen(taken.port.families));
});

test('records: each family\'s lock names are the files the workspace protocol takes today, spelled as its scripts spell them', () => {
  const { lockNames } = ports.records;
  const hash = (text) => require('node:crypto').createHash('sha256').update(text, 'utf8').digest('hex');
  const record = 'web-resource-unconfirmed.0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.json';
  assert.deepEqual([...lockNames('record', record)], [`${record}.lock`], 'beside the record file');
  assert.deepEqual([...lockNames('app', 'Contoso!App')], [`app-build.${hash('contoso!app')}.lock`], 'the hash of the lower-cased unique name');
  assert.deepEqual([...lockNames('pages', 'Contoso!App')], [`app-pages.${hash('contoso!app')}.lock`, 'pages-Contoso_App.lock'],
    'the hashed lock first, then the legacy name: case kept, every character outside [A-Za-z0-9_-] spelled _');
  assert.deepEqual([...lockNames('snapshot', 'apply-snapshot.json')], ['apply-snapshot.lock'], 'one lock for the workspace');
});

test('records: the namespace says which lease covers each record and what it may do; nothing else is granted', () => {
  const { leaseCovers } = ports.records;
  const id = '00000000-0000-4000-8000-000000000001';
  const state = 'configuration-create-state.v1.json';
  const marker = `configuration-create-state.quarantine.${id}.json`;
  const archive = `configuration-create-state.unreadable.${id}.bin`;
  const receipt = 'dashboard-creation.0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.json';
  const rows = [
    // [lease family, lease name, record, action, granted]
    ['snapshot', 'apply-snapshot.json', 'apply-snapshot.json', 'create', true],
    ['snapshot', 'apply-snapshot.json', 'apply-snapshot.json', 'replace', true],
    ['snapshot', 'apply-snapshot.json', 'apply-snapshot.json', 'remove', true],
    ['record', 'apply-snapshot.json', 'apply-snapshot.json', 'replace', false],
    ['snapshot', 'apply-snapshot.json', state, 'replace', false],
    ['record', state, state, 'create', true],
    ['record', state, state, 'replace', true],
    ['record', state, state, 'remove', true],
    ['record', state, marker, 'replace', true],
    ['record', state, marker, 'create', false],
    ['record', state, marker, 'remove', false],
    ['record', state, archive, 'replace', false],
    ['record', state, archive, 'remove', false],
    ['record', marker, marker, 'replace', false],
    ['record', receipt, receipt, 'create', true],
    ['record', receipt, receipt, 'remove', true],
    ['record', receipt, marker, 'replace', false],
    ['record', 'fence/a', 'fence/a', 'replace', true],
    ['record', 'fence/a', 'fence/a', 'remove', true],
    ['record', 'fence/a', 'fence/a', 'create', false],
    ['record', 'fence/a', 'fence/b', 'replace', false],
    ['app', 'fence/a', 'fence/a', 'replace', false],
    ['pages', 'fence/a', 'fence/a', 'replace', false],
  ];
  for (const [family, lease, name, action, granted] of rows) assert.equal(leaseCovers(family, lease, name, action), granted, `${family} ${lease} ? ${action} ${name}`);
});

test('records: read, probe, write and lease outcomes are distinct and closed', () => {
  const { checkRecordRead, checkRecordProbe, checkRecordWrite, checkLeaseOptions, checkLeaseOutcome, RECORD_UNREADABLE_KINDS } = ports.records;
  assert.deepEqual(codes(checkRecordRead(null)), []);
  assert.deepEqual(codes(checkRecordRead({ bytes: bytes(), version: '1' })), []);
  for (const kind of RECORD_UNREADABLE_KINDS) assert.deepEqual(codes(checkRecordRead({ unreadable: kind })), []);
  assert.deepEqual(codes(checkRecordRead({ unreadable: 'damaged', bytes: bytes() })), [`${PORT_PROBLEMS.UNKNOWN_PROPERTY} read.bytes`]);
  assert.deepEqual(codes(checkRecordRead({ bytes: bytes(), version: '' })), [`${PORT_PROBLEMS.BAD_VALUE} read.version`]);
  assert.deepEqual(codes(checkRecordRead(undefined)), [`${PORT_PROBLEMS.NOT_AN_OBJECT} read`]);
  assert.deepEqual(codes(checkRecordProbe({ present: false })), []);
  assert.deepEqual(codes(checkRecordProbe({ present: 1 })), [`${PORT_PROBLEMS.BAD_VALUE} probe.present`]);
  assert.deepEqual(codes(checkRecordProbe({ present: true, unreadable: 'denied' })), [`${PORT_PROBLEMS.BAD_VALUE} probe`]);
  assert.deepEqual(codes(checkRecordWrite({ kind: 'done', version: '2' })), []);
  assert.deepEqual(codes(checkRecordWrite({ kind: 'done' })), [`${PORT_PROBLEMS.MISSING} write.version`]);
  assert.deepEqual(codes(checkRecordWrite({ kind: 'done' }, { removal: true })), []);
  assert.deepEqual(codes(checkRecordWrite({ kind: 'done', version: '3' }, { removal: true })), [`${PORT_PROBLEMS.UNKNOWN_PROPERTY} write.version`]);
  for (const kind of ['conflict', 'busy', 'uncertain']) assert.deepEqual(codes(checkRecordWrite({ kind })), [], kind);
  assert.deepEqual(codes(checkRecordWrite({ kind: 'unreadable', unreadable: 'damaged' })), []);
  assert.deepEqual(codes(checkRecordWrite({ kind: 'uncertain', version: '1' })), [`${PORT_PROBLEMS.UNKNOWN_PROPERTY} write.version`]);
  assert.deepEqual(codes(checkRecordWrite({ kind: 'conflict', unreadable: 'damaged' })), [`${PORT_PROBLEMS.UNKNOWN_PROPERTY} write.unreadable`]);
  assert.deepEqual(codes(checkRecordWrite({ kind: 'failed' })), [`${PORT_PROBLEMS.BAD_VALUE} write.kind`]);
  assert.deepEqual(codes(checkLeaseOptions({ family: 'record' })), []);
  assert.deepEqual(codes(checkLeaseOptions({ family: 'pages', borrow: {} })), []);
  assert.deepEqual(codes(checkLeaseOptions({ family: 'lock', borrow: 'id' })), [`${PORT_PROBLEMS.BAD_VALUE} lease.family`, `${PORT_PROBLEMS.BAD_VALUE} lease.borrow`]);
  assert.deepEqual(codes(checkLeaseOutcome({ kind: 'held', value: undefined })), []);
  // `held` carries the callback's value, even when that value is undefined: a held outcome without it is not one withLease gives.
  assert.deepEqual(codes(checkLeaseOutcome({ kind: 'held' })), [`${PORT_PROBLEMS.MISSING} lease.value`]);
  assert.deepEqual(codes(checkLeaseOutcome({ kind: 'busy' })), []);
  assert.deepEqual(codes(checkLeaseOutcome({ kind: 'busy', value: 1 })), [`${PORT_PROBLEMS.UNKNOWN_PROPERTY} lease.value`]);
});

test('records: a listing is a complete (revalidated) enumeration, an overflow, or unreadable — never partial', () => {
  const { checkRecordList } = ports.records;
  assert.deepEqual(codes(checkRecordList({ entries: [{ name: 'a', version: '1' }, { name: 'b', problem: 'damaged' }, { name: 'c', problem: 'unknown' }], complete: true })), []);
  assert.deepEqual(codes(checkRecordList({ overflow: true })), []);
  assert.deepEqual(codes(checkRecordList({ unreadable: 'denied' })), []);
  assert.deepEqual(codes(checkRecordList({ entries: [] })), [`${PORT_PROBLEMS.MISSING} list.complete`]);
  assert.deepEqual(codes(checkRecordList({ entries: [], complete: false })), [`${PORT_PROBLEMS.BAD_VALUE} list.complete`]);
  assert.deepEqual(codes(checkRecordList({ entries: [], complete: true, overflow: true })), [`${PORT_PROBLEMS.BAD_VALUE} list`]);
  assert.deepEqual(codes(checkRecordList({ entries: [{ name: 'a', version: '1' }, { name: 'a', version: '2' }], complete: true })), [`${PORT_PROBLEMS.DUPLICATE} list.names[1]`]);
  // Record names are exact: two that differ in case are two records.
  assert.deepEqual(codes(checkRecordList({ entries: [{ name: 'a', version: '1' }, { name: 'A', version: '2' }], complete: true })), []);
  assert.deepEqual(codes(checkRecordList({ entries: [{ name: 'a' }, { name: 'b', version: '1', problem: 'damaged' }], complete: true })), [`${PORT_PROBLEMS.MISSING} list.entries[0]`, `${PORT_PROBLEMS.BAD_VALUE} list.entries[1]`]);
  assert.deepEqual(codes(checkRecordList({ entries: [{ name: 'a', version: '1' }, { name: 'b', version: '1' }], complete: true }, { max: 1 })), [`${PORT_PROBLEMS.TOO_MANY} list.entries`]);
});

test('records: an overflow names its bound only for a caller that asks for one; by default it is the bare overflow, as before', () => {
  const { checkRecordList, takeRecordList } = ports.records;
  const bounds = ['matches', 'scanned', 'bytes'];
  for (const bound of bounds) {
    assert.deepEqual(codes(checkRecordList({ overflow: true, bound })), [`${PORT_PROBLEMS.UNKNOWN_PROPERTY} list#1`], `default: ${bound} is not part of the contract`);
    const taken = takeRecordList({ overflow: true, bound }, { bounds });
    assert.deepEqual(codes(taken.problems), []);
    assert.deepEqual(taken.value, { overflow: true, bound });
    assert.ok(Object.isFrozen(taken.value));
  }
  assert.deepEqual(takeRecordList({ overflow: true }, { bounds }).value, { overflow: true }, 'a host that names no bound still overflows');
  assert.deepEqual(codes(checkRecordList({ overflow: true, bound: 'other' }, { bounds })), [`${PORT_PROBLEMS.BAD_VALUE} list.bound`]);
  assert.deepEqual(codes(checkRecordList({ overflow: false, bound: 'bytes' }, { bounds })), [`${PORT_PROBLEMS.BAD_VALUE} list.overflow`]);
  assert.deepEqual(codes(checkRecordList({ unreadable: 'denied', bound: 'bytes' }, { bounds })), [`${PORT_PROBLEMS.BAD_VALUE} list`]);
  assert.throws(() => checkRecordList({ overflow: true }, { bounds: 'bytes' }), TypeError);
});

// ---- storage, authority, grant, sinks, url, compiler, sdk --------------------------------------------------------------------

test('storage: declared purposes, the open request and the opened pair', () => {
  const { checkStorage, checkStorageRequest, checkStorageOpened } = ports.storage;
  assert.deepEqual(codes(checkStorage({ open() {}, purposes: ['scratch', 'preview'] })), []);
  assert.deepEqual(codes(checkStorage({ open() {}, purposes: [] })), [`${PORT_PROBLEMS.BAD_VALUE} storage.purposes`]);
  assert.deepEqual(codes(checkStorage({ open() {}, purposes: ['scratch', 'scratch', 'live'] })), [`${PORT_PROBLEMS.BAD_VALUE} storage.purposes[2]`, `${PORT_PROBLEMS.DUPLICATE} storage.purposes[1]`]);
  assert.deepEqual(codes(checkStorageRequest({ role: 'provision', purpose: 'apply' })), []);
  assert.deepEqual(codes(checkStorageRequest({ role: 'scratch', purpose: 'isolated-read' })), []);
  assert.deepEqual(codes(checkStorageRequest({ role: 'scratch', purpose: 'apply' })), [`${PORT_PROBLEMS.BAD_VALUE} open.role`]);
  assert.deepEqual(codes(checkStorageRequest({ role: 'x', purpose: 'y' })), [`${PORT_PROBLEMS.BAD_VALUE} open.role`, `${PORT_PROBLEMS.BAD_VALUE} open.purpose`]);
  const storage = { readText() {}, writeTextAtomic() {}, deleteFile() {}, deleteByPrefix() {} };
  assert.deepEqual(codes(checkStorageOpened({ storage, release() {} })), []);
  assert.deepEqual(codes(checkStorageOpened({ storage: { ...storage, exists: 1 }, release: 1 })), [`${PORT_PROBLEMS.NOT_A_FUNCTION} opened.release`, `${PORT_PROBLEMS.NOT_A_FUNCTION} opened.storage.exists`]);
  assert.deepEqual(codes(checkStorageOpened({ storage: {} })), [
    `${PORT_PROBLEMS.MISSING} opened.release`, `${PORT_PROBLEMS.MISSING} opened.storage.readText`, `${PORT_PROBLEMS.MISSING} opened.storage.writeTextAtomic`,
    `${PORT_PROBLEMS.MISSING} opened.storage.deleteFile`, `${PORT_PROBLEMS.MISSING} opened.storage.deleteByPrefix`,
  ]);
});

test('authority: claim requests and answers, settle outcomes and answers', () => {
  const { checkAuthority, checkClaimRequest, checkClaimAnswer, checkSettleOutcome, checkSettleAnswer } = ports.authority;
  assert.deepEqual(codes(checkAuthority({ claim() {}, settle() {} })), []);
  assert.deepEqual(codes(checkClaimRequest({ op: 'app.build', target: {}, principal: {}, intentDigest: SHA, grantVersion: null })), []);
  assert.deepEqual(codes(checkClaimRequest({ op: '', target: null, principal: 'me', intentDigest: 'abc', grantVersion: 3 })), [
    `${PORT_PROBLEMS.BAD_VALUE} claim.op`, `${PORT_PROBLEMS.BAD_VALUE} claim.target`, `${PORT_PROBLEMS.BAD_VALUE} claim.principal`, `${PORT_PROBLEMS.BAD_VALUE} claim.intentDigest`, `${PORT_PROBLEMS.BAD_VALUE} claim.grantVersion`,
  ]);
  assert.deepEqual(codes(checkClaimAnswer({ kind: 'claimed', claim: {} })), []);
  assert.deepEqual(codes(checkClaimAnswer({ kind: 'claimed' })), [`${PORT_PROBLEMS.MISSING} claim.claim`]);
  assert.deepEqual(codes(checkClaimAnswer({ kind: 'claimed', claim: null })), [`${PORT_PROBLEMS.BAD_VALUE} claim.claim`]);
  assert.deepEqual(codes(checkClaimAnswer({ kind: 'plan-changed' })), []);
  assert.deepEqual(codes(checkClaimAnswer({ kind: 'plan-changed', claim: 1 })), [`${PORT_PROBLEMS.UNKNOWN_PROPERTY} claim.claim`]);
  assert.deepEqual(codes(checkClaimAnswer({ kind: 'refused', reason: 'spent' })), []);
  assert.deepEqual(codes(checkClaimAnswer({ kind: 'refused', reason: HOST_TEXT })), [`${PORT_PROBLEMS.BAD_VALUE} claim.reason`]);
  assert.deepEqual(codes(checkClaimAnswer({ kind: 'refused' })), [`${PORT_PROBLEMS.MISSING} claim.reason`]);
  assert.deepEqual(codes(checkClaimAnswer({ kind: 'unknown' })), []);
  for (const outcome of ['done', 'nothing-sent', 'partial', 'unknown']) assert.deepEqual(codes(checkSettleOutcome(outcome)), []);
  assert.deepEqual(codes(checkSettleOutcome('ok')), [`${PORT_PROBLEMS.BAD_VALUE} settle.outcome`]);
  assert.deepEqual(codes(checkSettleAnswer({ kind: 'settled' })), []);
  assert.deepEqual(codes(checkSettleAnswer({ kind: 'done' })), [`${PORT_PROBLEMS.BAD_VALUE} settle.kind`]);
});

test('grant, sinks, url, compiler and sdk', () => {
  const { checkGrant, checkGrantAnswer } = ports.grant;
  assert.deepEqual(codes(checkGrant({ rightsFor() {} })), []);
  assert.deepEqual(codes(checkGrantAnswer(null)), []);
  assert.deepEqual(codes(checkGrantAnswer({ rights: ['add-table'], version: 'g1' })), []);
  assert.deepEqual(codes(checkGrantAnswer({ rights: ['a', 'a', ''], version: '' })), [`${PORT_PROBLEMS.BAD_VALUE} grant.version`, `${PORT_PROBLEMS.DUPLICATE} grant.rights[1]`, `${PORT_PROBLEMS.BAD_VALUE} grant.rights[2]`]);
  const { checkSink, checkSinkEntry } = ports.sinks;
  assert.deepEqual(codes(checkSink(() => {}, 'warn')), []);
  assert.deepEqual(codes(checkSink(undefined, 'progress')), [`${PORT_PROBLEMS.MISSING} progress`]);
  assert.deepEqual(codes(checkSinkEntry({ code: 'PAGE_SKIPPED', count: 2, name: 'x', ok: true }, SINK_RULES)), []);
  assert.deepEqual(codes(checkSinkEntry({ code: 'lower', nested: {} }, SINK_RULES)), [`${PORT_PROBLEMS.BAD_VALUE} entry.code`]);
  assert.deepEqual(codes(checkSinkEntry({ code: 'LOWER', nested: {} }, SINK_RULES)), [`${PORT_PROBLEMS.BAD_VALUE} entry.nested`]);
  const { checkUrl, checkUrlAnswer } = ports.url;
  assert.deepEqual(codes(checkUrl({ parse: nodeUrlFacts })), []);
  assert.deepEqual(codes(checkUrlAnswer(nodeUrlFacts('https://contoso.crm.dynamics.com/a?b#c'))), []);
  assert.deepEqual(codes(checkUrlAnswer(null)), []);
  assert.deepEqual(codes(checkUrlAnswer(Promise.resolve(null))), [`${PORT_PROBLEMS.BAD_VALUE} parse`]);
  assert.deepEqual(codes(checkUrlAnswer({ ...nodeUrlFacts('https://contoso.crm.dynamics.com/'), origin: 'https://fabrikam.example' })), [`${PORT_PROBLEMS.BAD_VALUE} parse`]);
  const { checkCompiler } = ports.compiler;
  assert.deepEqual(codes(checkCompiler({ load() {}, identity: { name: 'typescript', version: '5.8.3', sha256: SHA } })), []);
  assert.deepEqual(codes(checkCompiler({ load() {}, identity: { name: 'typescript', version: '5.8', sha256: SHA } })), [`${PORT_PROBLEMS.BAD_VALUE} compiler.identity.version`]);
  assert.deepEqual(codes(checkCompiler({ load() {} })), [`${PORT_PROBLEMS.MISSING} compiler.identity`]);
  const { checkSdk } = ports.sdk;
  assert.deepEqual(codes(checkSdk({ core: {}, attestation: { sha256: SHA, byteLength: 10 } })), []);
  assert.deepEqual(codes(checkSdk({ core: 1, attestation: { sha256: SHA, byteLength: 0 } })), [`${PORT_PROBLEMS.NOT_AN_OBJECT} sdk.core`, `${PORT_PROBLEMS.BAD_VALUE} sdk.attestation.byteLength`]);
});

// The offers as plain data of this realm, so a null-prototype copy compares by content.
const plain = (list) => JSON.parse(JSON.stringify(list));

test('capabilitiesOf offers qualified capabilities, each only when its port passes its checker', () => {
  const { capabilitiesOf } = ports.capabilities;
  const host = {
    sources: { snapshot() {}, form: 'files' },
    sdk: { core: {}, attestation: { sha256: SHA, byteLength: 1 } },
    http: { send() {}, credentials: 'host', audiences: ['dataverse'] },
    clock: { now() {}, sleep() {} },
    entropy: { uuid() {}, bytes() {} },
    storage: { open() {}, purposes: ['scratch', 'isolated-read'] },
    records: casRecords({ persistent: true, coordination: 'workspace' }),
    compiler: { load() {}, identity: { name: 'typescript', version: '5.8.3', sha256: SHA } },
    authority: { claim() {}, settle() {} },
    staging: { open() {}, purposes: ['download'], limits: { maxEntries: 10, maxTotalBytes: 1000 } },
  };
  assert.deepEqual(plain(capabilitiesOf(host)), [
    { capability: 'sources' }, { capability: 'sdk' },
    { capability: 'http', audience: 'dataverse' }, { capability: 'credentials', audience: 'dataverse' },
    { capability: 'clock' }, { capability: 'entropy' },
    { capability: 'storage', purpose: 'scratch' }, { capability: 'storage', purpose: 'isolated-read' },
    { capability: 'records', persistent: true, coordination: 'workspace', families: { record: 'cas', app: 'none' } },
    { capability: 'compiler' }, { capability: 'authority' },
    { capability: 'staging', purpose: 'download', limits: { maxEntries: 10, maxTotalBytes: 1000 } },
  ]);
  // A sink of one byte is not offered as one of a thousand: the bounds are part of the offer.
  assert.deepEqual(plain(capabilitiesOf({ staging: { ...host.staging, limits: { maxEntries: 1, maxTotalBytes: 1 } } })),
    [{ capability: 'staging', purpose: 'download', limits: { maxEntries: 1, maxTotalBytes: 1 } }]);
  assert.ok(capabilitiesOf(host).every(Object.isFrozen));
  // The engine-signing shape with no tokens port: the send stands, its credential does not. No declared audience: no http at all.
  assert.deepEqual(plain(capabilitiesOf({ ...host, http: { send() {}, credentials: 'engine', audiences: ['dataverse'] }, records: casRecords({ write: undefined }), storage: { open() {}, purposes: ['apply', 'apply'] }, staging: { open() {} } })),
    [{ capability: 'sources' }, { capability: 'sdk' }, { capability: 'http', audience: 'dataverse' }, { capability: 'clock' }, { capability: 'entropy' }, { capability: 'compiler' }, { capability: 'authority' }]);
  assert.deepEqual(plain(capabilitiesOf({ http: { send() {}, credentials: 'host' } })), []);
  assert.deepEqual(plain(capabilitiesOf({ http: { send() {}, credentials: 'host', audiences: ['dataverse', 'graph'] } })),
    [{ capability: 'http', audience: 'dataverse' }, { capability: 'http', audience: 'graph' }, { capability: 'credentials', audience: 'dataverse' }, { capability: 'credentials', audience: 'graph' }]);
  assert.deepEqual([...capabilitiesOf(null)], []);
  const throwing = new Proxy({}, { get() { throw new Error(HOST_TEXT); } });
  assert.deepEqual([...capabilitiesOf(throwing)], []);
});

test('composeHost takes each port ONCE and derives the offers and the views from that one capture', () => {
  const { composeHost, capabilitiesOf } = ports.capabilities;
  const reads = {};
  const clockAnswers = [{ now() {}, sleep() {} }, undefined];
  // The nested audience list answers 'dataverse' on its first read and 'other' afterwards; the clock getter a clock and then
  // nothing: an offer made from one read and a view from another would disagree.
  const audienceReads = { n: 0 };
  const audiences = new Proxy(['dataverse'], {
    get(target, key) {
      if (key === '0') { audienceReads.n += 1; return audienceReads.n === 1 ? 'dataverse' : 'other'; }
      return Reflect.get(target, key);
    },
    getOwnPropertyDescriptor(target, key) {
      if (key === '0') { audienceReads.n += 1; return { value: audienceReads.n === 1 ? 'dataverse' : 'other', writable: true, enumerable: true, configurable: true }; }
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
  });
  const host = {};
  const define = (key, get) => Object.defineProperty(host, key, { enumerable: true, get() { reads[key] = (reads[key] || 0) + 1; return get(); } });
  define('http', () => ({ send() {}, credentials: 'host', audiences }));
  define('clock', () => clockAnswers.shift());
  define('storage', () => ({ open() {}, purposes: ['scratch'] }));
  define('staging', () => ({ open() {}, purposes: ['download'], limits: { maxEntries: 2, maxTotalBytes: 3 } }));
  const composed = composeHost(host);
  assert.ok(Object.values(reads).every((n) => n === 1), `a port was read more than once: ${JSON.stringify(reads)}`);
  const offered = plain(composed.offers);
  assert.deepEqual(offered.filter((o) => o.capability === 'http').map((o) => o.audience), [...composed.views.http.audiences], 'the http view declares the audiences that were offered');
  assert.equal(offered.some((o) => o.capability === 'clock'), composed.views.clock !== null, 'a clock was offered with no clock to use, or the reverse');
  assert.deepEqual([...composed.views.storage.purposes], ['scratch']);
  assert.deepEqual({ ...composed.views.staging.limits }, { maxEntries: 2, maxTotalBytes: 3 });
  assert.equal(composed.views.records, null, 'a port that is absent has no view');
  assert.ok(Object.isFrozen(composed) && Object.isFrozen(composed.views) && Object.isFrozen(composed.offers));
  assert.deepEqual(plain(capabilitiesOf({ storage: { open() {}, purposes: ['scratch'] } })), [{ capability: 'storage', purpose: 'scratch' }], 'capabilitiesOf is the offers of one composition');
});

// A host is often a class instance: its send reads its own private state through `this`. The method read once must still be
// called on the port it was read from — the composed view, the signed shape included, keeps that receiver.
test('composeHost keeps the receiver: a class-backed http port whose send reads its own private field works through the view', async () => {
  const { composeHost } = ports.capabilities;
  class Http {
    #answer = { kind: 'answered', status: 204 };
    get credentials() { return 'host'; }
    get audiences() { return ['dataverse']; }
    send() { return this.#answer; }
  }
  const host = new Http();
  assert.deepEqual(host.send(), { kind: 'answered', status: 204 }, 'the class works called directly');
  const composed = composeHost({ http: host });
  assert.deepEqual(plain(composed.offers), [{ capability: 'http', audience: 'dataverse' }, { capability: 'credentials', audience: 'dataverse' }]);
  assert.deepEqual(await composed.views.http.send({}), { kind: 'answered', status: 204 }, 'the composed view called send on another receiver');
});

test('staging: the local staging sink declares its purpose and bounds; a session can write, read, commit and abort', () => {
  const { checkStaging, takeStaging, checkStagingSession } = ports.staging;
  const port = { open() {}, purposes: ['download'], limits: { maxEntries: 10, maxTotalBytes: 1000 } };
  assert.deepEqual(codes(checkStaging(port)), []);
  const taken = takeStaging(port).port;
  port.limits.maxEntries = 1e9;
  assert.equal(taken.limits.maxEntries, 10, 'the bounds are copied');
  assert.equal(Object.isFrozen(taken.limits), true);
  assert.deepEqual(codes(checkStaging({ purposes: ['download'], limits: port.limits })), [`${PORT_PROBLEMS.MISSING} staging.open`]);
  assert.deepEqual(codes(checkStaging({ ...port, purposes: ['upload'] })), [`${PORT_PROBLEMS.BAD_VALUE} staging.purposes[0]`]);
  assert.deepEqual(codes(checkStaging({ ...port, purposes: [] })), [`${PORT_PROBLEMS.BAD_VALUE} staging.purposes`]);
  assert.deepEqual(codes(checkStaging({ open() {}, purposes: ['download'] })), [`${PORT_PROBLEMS.MISSING} staging.limits`]);
  assert.deepEqual(codes(checkStaging({ ...port, limits: { maxEntries: 0, maxTotalBytes: Infinity } })), [`${PORT_PROBLEMS.BAD_VALUE} staging.limits.maxEntries`, `${PORT_PROBLEMS.BAD_VALUE} staging.limits.maxTotalBytes`]);
  assert.deepEqual(codes(checkStaging({ ...port, limits: { maxEntries: 1, maxTotalBytes: 1, quota: 2 } })), [`${PORT_PROBLEMS.UNKNOWN_PROPERTY} staging.limits#2`]);
  const session = { write() {}, read() {}, commit() {}, abort() {} };
  assert.deepEqual(codes(checkStagingSession(session)), []);
  assert.deepEqual(codes(checkStagingSession({ ...session, commit: undefined })), [`${PORT_PROBLEMS.MISSING} staging.session.commit`]);
  // commit() acknowledges at today's boundaries: refused before anything was replaced; uncertain — the steps up to `confirmed`
  // took effect, the step `unknown` may or may not have (a rename that took effect and reported an error, a tree publish that
  // failed after the managed fragments were written, a spec write that reported an error after the tree was published);
  // or the tree and the spec written, with the best-effort baseline written or not.
  const { checkStagingCommit, stagingOverLimit } = ports.staging;
  for (const ok of [
    { kind: 'refused' }, { kind: 'published', baseline: 'written' }, { kind: 'published', baseline: 'not-written' },
    { kind: 'uncertain', confirmed: 'checks', unknown: 'fragments' }, { kind: 'uncertain', confirmed: 'checks', unknown: 'tree' },
    { kind: 'uncertain', confirmed: 'fragments', unknown: 'tree' }, { kind: 'uncertain', confirmed: 'tree', unknown: 'spec' },
  ]) {
    assert.deepEqual(codes(checkStagingCommit(ok)), [], JSON.stringify(ok));
  }
  assert.deepEqual(codes(checkStagingCommit({ kind: 'published' })), [`${PORT_PROBLEMS.MISSING} commit.baseline`]);
  assert.deepEqual(codes(checkStagingCommit({ kind: 'refused', baseline: 'written' })), [`${PORT_PROBLEMS.UNKNOWN_PROPERTY} commit.baseline`]);
  assert.deepEqual(codes(checkStagingCommit({ kind: 'committed' })), [`${PORT_PROBLEMS.BAD_VALUE} commit.kind`]);
  // The tree-published, spec-unknown case is the uncertain outcome; there is no second spelling of it.
  assert.deepEqual(codes(checkStagingCommit({ kind: 'spec-unconfirmed' })), [`${PORT_PROBLEMS.BAD_VALUE} commit.kind`]);
  assert.deepEqual(codes(checkStagingCommit({ kind: 'uncertain', confirmed: 'tree' })), [`${PORT_PROBLEMS.MISSING} commit.unknown`]);
  assert.deepEqual(codes(checkStagingCommit({ kind: 'uncertain', unknown: 'spec' })), [`${PORT_PROBLEMS.MISSING} commit.confirmed`]);
  // The unknown step is one after the last confirmed one; the baseline is best-effort, never an uncertain step.
  assert.deepEqual(codes(checkStagingCommit({ kind: 'uncertain', confirmed: 'tree', unknown: 'tree' })), [`${PORT_PROBLEMS.BAD_VALUE} commit.unknown`]);
  assert.deepEqual(codes(checkStagingCommit({ kind: 'uncertain', confirmed: 'spec', unknown: 'tree' })), [`${PORT_PROBLEMS.BAD_VALUE} commit.confirmed`]);
  assert.deepEqual(codes(checkStagingCommit({ kind: 'uncertain', confirmed: 'tree', unknown: 'baseline' })), [`${PORT_PROBLEMS.BAD_VALUE} commit.unknown`]);
  assert.deepEqual(codes(checkStagingCommit({ kind: 'uncertain', confirmed: 'tree', unknown: 'spec', baseline: 'written' })), [`${PORT_PROBLEMS.UNKNOWN_PROPERTY} commit.baseline`]);
  assert.deepEqual(codes(checkStagingCommit({ kind: 'published', baseline: 'written', confirmed: 'tree' })), [`${PORT_PROBLEMS.UNKNOWN_PROPERTY} commit.confirmed`]);
  // Capacity is checked while consuming, against the bounds the port declared: admission saw only that a sink is there.
  const limits = { maxEntries: 2, maxTotalBytes: 10 };
  assert.equal(stagingOverLimit(limits, { entries: 2, bytes: 10 }), null);
  assert.equal(stagingOverLimit(limits, { entries: 3, bytes: 1 }), 'maxEntries');
  assert.equal(stagingOverLimit(limits, { entries: 1, bytes: 11 }), 'maxTotalBytes');
  assert.throws(() => stagingOverLimit(limits, { entries: -1, bytes: 0 }), TypeError, 'the counts are the engine\'s own: trusted');
});

test('staging: a key names the spec, one page file or the fragments file; the steps due are what was staged, and an answer is held to them', () => {
  const { stagingKeyOf, stagingDue, checkStagingCommit } = ports.staging;
  assert.deepEqual(stagingKeyOf('app-spec.json'), { kind: 'spec' });
  assert.deepEqual(stagingKeyOf('managed-fragments.json'), { kind: 'fragments' });
  assert.deepEqual(stagingKeyOf('pages/0a1b/page.tsx'), { kind: 'page', pageId: '0a1b', file: 'page.tsx' });
  for (const bad of ['pages/0a1b', 'pages/0a1b/src/page.tsx', 'pages//page.tsx', 'pages/./page.tsx', 'pages/../page.tsx', 'pages/a/con.tsx',
    'pages/a/b:c', 'pages\\a\\page.tsx', '/pages/a/page.tsx', 'other.json', 'App-Spec.json', 'pages/a/page.tsx ', '', 7, null]) {
    assert.equal(stagingKeyOf(bad), null, JSON.stringify(bad));
  }
  // No page file staged: no tree is due, so the maker's pages/ is left as it is rather than replaced by an empty tree.
  assert.deepEqual(stagingDue(['app-spec.json']), ['spec']);
  assert.deepEqual(stagingDue([]), ['spec'], 'the spec is always due: a commit without one is refused at its checks');
  assert.deepEqual(stagingDue(['pages/a/page.tsx', 'app-spec.json', 'pages/b/config.json']), ['tree', 'spec']);
  assert.deepEqual(stagingDue(['managed-fragments.json', 'app-spec.json']), ['fragments', 'spec']);
  assert.throws(() => stagingDue(['app-spec.json', 'notes.txt']), TypeError);
  const uncertain = (confirmed, unknown) => ({ kind: 'uncertain', confirmed, unknown });
  const specOnly = stagingDue(['app-spec.json']);
  const tree = stagingDue(['pages/a/page.tsx', 'app-spec.json']);
  assert.deepEqual(codes(checkStagingCommit(uncertain('checks', 'spec'), specOnly)), []);
  assert.deepEqual(codes(checkStagingCommit(uncertain('checks', 'tree'), tree)), []);
  assert.deepEqual(codes(checkStagingCommit(uncertain('tree', 'spec'), tree)), []);
  // Shape-valid, but naming a step that had nothing to do, or skipping a due one.
  assert.deepEqual(codes(checkStagingCommit(uncertain('checks', 'tree'), specOnly)), [`${PORT_PROBLEMS.BAD_VALUE} commit.unknown`]);
  assert.deepEqual(codes(checkStagingCommit(uncertain('tree', 'spec'), specOnly)), [`${PORT_PROBLEMS.BAD_VALUE} commit.confirmed`]);
  assert.deepEqual(codes(checkStagingCommit(uncertain('checks', 'spec'), tree)), [`${PORT_PROBLEMS.BAD_VALUE} commit.unknown`]);
  assert.deepEqual(codes(checkStagingCommit(uncertain('fragments', 'tree'), tree)), [`${PORT_PROBLEMS.BAD_VALUE} commit.confirmed`]);
  assert.deepEqual(codes(checkStagingCommit(uncertain('checks', 'spec'))), [], 'without `due`, only the shape is judged');
});

// ---- consumption: what was checked is what is used ---------------------------------------------------------------------------

test('every checker has a taker, and a taker hands out only what it checked', () => {
  for (const name of MODULES.filter((m) => m !== 'shape' && m !== 'requirements' && m !== 'capabilities')) {
    for (const key of Object.keys(ports[name]).filter((k) => k.startsWith('check'))) {
      assert.equal(typeof ports[name][`take${key.slice(5)}`], 'function', `${name}.take${key.slice(5)}`);
    }
  }
});

test('a key the host chose never reaches a problem, even where it cannot be read', () => {
  const accessor = {};
  Object.defineProperty(accessor, 'host-selected-marker', { get() { throw new Error('x'); }, enumerable: true });
  const trap = new Proxy({ 'host-selected-marker': ['x'] }, { getOwnPropertyDescriptor() { throw new Error('x'); } });
  for (const headers of [accessor, trap]) {
    const found = codes(ports.http.checkHttpOutcome({ kind: 'reply', status: 200, body: bytes(), headers }));
    assert.ok(found.length > 0 && found.every((p) => !p.includes('marker') && p.endsWith('outcome.headers#0')), found.join());
    const sent = codes(ports.http.checkSendCall(call({ headers }), { credentials: 'host' }));
    assert.ok(sent.length > 0 && sent.every((p) => !p.includes('marker')), sent.join());
  }
});

test('a list is a real, bounded, plain array: a lying length, an extra or a symbol property is a problem', () => {
  const lengthOf = (value) => new Proxy([], { getOwnPropertyDescriptor: (t, k) => (k === 'length' ? { value, writable: true, enumerable: false, configurable: false } : undefined) });
  for (const length of [NaN, -1, 1.5, Infinity]) {
    assert.deepEqual(codes(ports.grant.checkGrantAnswer({ rights: lengthOf(length), version: 'v' })), [`${PORT_PROBLEMS.BAD_VALUE} grant.rights`], String(length));
  }
  assert.deepEqual(codes(ports.grant.checkGrantAnswer({ rights: Object.assign(['a'], { extra: 1 }), version: 'v' })), [`${PORT_PROBLEMS.UNKNOWN_PROPERTY} grant.rights`]);
  assert.deepEqual(codes(ports.grant.checkGrantAnswer({ rights: Object.assign(['a'], { [Symbol('s')]: 1 }), version: 'v' })), [`${PORT_PROBLEMS.UNKNOWN_PROPERTY} grant.rights`]);
  // An array of another realm is a real array.
  assert.deepEqual(codes(ports.grant.checkGrantAnswer({ rights: vm.runInNewContext('["a"]'), version: 'v' })), []);
});

test('a result is plain data: a Date, a typed array or a class instance is not a map, and a map of many keys is one problem', () => {
  for (const headers of [new Date(0), bytes(0), new (class Headers {})()]) {
    assert.deepEqual(codes(ports.http.checkHttpOutcome({ kind: 'reply', status: 200, body: bytes(), headers })), [`${PORT_PROBLEMS.NOT_AN_OBJECT} outcome.headers`], String(headers));
  }
  assert.deepEqual(codes(ports.http.checkHttpOutcome({ kind: 'reply', status: 200, body: bytes(), headers: vm.runInNewContext('({ etag: ["1"] })') })), []);
  assert.deepEqual(codes(ports.http.checkHttpOutcome({ kind: 'reply', status: 200, body: bytes(), headers: Object.create(null) })), []);
  const wide = { kind: 'elapsed' };
  for (let i = 0; i < 5000; i += 1) wide[`k${i}`] = i;
  assert.deepEqual(codes(ports.clock.checkSleepOutcome(wide)), [`${PORT_PROBLEMS.TOO_MANY} sleep`]);
  const open = {};
  for (let i = 0; i < 5000; i += 1) open[`x-${i}`] = ['v'];
  assert.deepEqual(codes(ports.http.checkHttpOutcome({ kind: 'reply', status: 200, body: bytes(), headers: open })), [`${PORT_PROBLEMS.TOO_MANY} outcome.headers`]);
});

test('a handle method rejected as an own accessor is never read again through the prototype', () => {
  let invoked = 0;
  class Handle { read() {} list() {} release() {} }
  const handle = Object.assign(new Handle(), { kind: 'handle' });
  Object.defineProperty(handle, 'read', { get() { invoked += 1; return () => {}; }, enumerable: true });
  assert.deepEqual(codes(ports.sources.checkSourceSnapshot(handle)), [`${PORT_PROBLEMS.ACCESSOR} snapshot.read`]);
  assert.equal(invoked, 0);
});

test('a taken port keeps the methods it was checked with', () => {
  let reads = 0;
  const clock = { sleep() {} };
  Object.defineProperty(clock, 'now', { get() { reads += 1; return reads === 1 ? () => 42 : null; } });
  const taken = ports.clock.takeClock(clock);
  assert.deepEqual(codes(taken.problems), []);
  assert.equal(taken.port.now(), 42);
  assert.equal(taken.port.now(), 42);
  assert.equal(reads, 1);
  assert.ok(Object.isFrozen(taken.port));
  // The method is called on the port it was read from.
  const self = { now() { return this === self ? 1 : 0; }, sleep() {} };
  assert.equal(ports.clock.takeClock(self).port.now(), 1);
});

test('a taken result is owned: changing what the host handed over afterwards changes nothing taken', () => {
  const body = new Uint8Array([1, 2]);
  const list = ['"1"'];
  const reply = { kind: 'reply', status: 200, headers: { etag: list }, body };
  const taken = ports.http.takeHttpOutcome(reply);
  assert.deepEqual(codes(taken.problems), []);
  body[0] = 9;
  list[0] = '"2"';
  reply.status = 500;
  assert.deepEqual([...taken.value.body], [1, 2]);
  assert.deepEqual(taken.value.headers.etag, ['"1"']);
  assert.equal(taken.value.status, 200);
  assert.ok(Object.isFrozen(taken.value) && Object.isFrozen(taken.value.headers) && Object.isFrozen(taken.value.headers.etag));
  const record = { bytes: new Uint8Array([7]), version: 'v1' };
  const read = ports.records.takeRecordRead(record);
  record.bytes[0] = 0;
  assert.deepEqual([...read.value.bytes], [7]);
  const rights = ['a'];
  const grant = ports.grant.takeGrantAnswer({ rights, version: 'g' });
  rights.push('b');
  assert.deepEqual(grant.value.rights, ['a']);
  assert.equal(ports.grant.takeGrantAnswer(null).value, null);
  assert.deepEqual(codes(ports.grant.takeGrantAnswer(null).problems), []);
});

test('a trusted option is validated apart from the value: a wrong one throws, a hostile value answers problems', () => {
  assert.throws(() => ports.records.checkRecordList({ overflow: true }, { max: -1 }), TypeError);
  assert.throws(() => ports.records.checkRecordWrite({ kind: 'done' }, { removal: 'yes' }), TypeError);
  assert.throws(() => ports.sources.checkSourceSnapshot({ kind: 'files' }, { form: 'live' }), TypeError);
  assert.throws(() => ports.entropy.checkEntropyBytes(bytes(1), -1), TypeError);
  assert.throws(() => ports.sinks.checkSink(() => {}, 'stdout'), TypeError);
  assert.throws(() => ports.sinks.checkSinkEntry({ code: 'A' }, { A: { x: 'object' } }), TypeError);
  assert.throws(() => ports.http.checkSendCall(call()), TypeError);
});

test('entropy: only a version-4 UUID is a uuid', () => {
  assert.deepEqual(codes(ports.entropy.checkUuid('00000000-0000-4000-8000-000000000000')), []);
  for (const version of ['1', '3', '5', '7', '8']) {
    assert.deepEqual(codes(ports.entropy.checkUuid(`00000000-0000-${version}000-8000-000000000000`)), [`${PORT_PROBLEMS.BAD_VALUE} uuid`], version);
  }
});

test('credentials: the token source is composed with the invocation clock, explicitly', () => {
  const { composeTokenSource } = ports.credentials;
  const tokens = { identity: () => 'k', read: () => ({ token: 't', expiresOn: null }) };
  const source = composeTokenSource({ tokens, clock: { now: () => 1234, sleep() {} } });
  assert.equal(source.now(), 1234);
  assert.equal(source.identity(), 'k');
  assert.deepEqual(source.read({ resource: 'r', identity: 'k' }), { token: 't', expiresOn: null });
  assert.ok(Object.isFrozen(source));
  assert.throws(() => composeTokenSource({ tokens, clock: { sleep() {} } }), TypeError);
  assert.throws(() => composeTokenSource({ tokens: { read() {} }, clock: { now() {}, sleep() {} } }), TypeError);
});

test('sinks: an entry follows its code\'s registered fields, types and sizes', () => {
  const { checkSinkEntry, MAX_SINK_TEXT } = ports.sinks;
  assert.deepEqual(codes(checkSinkEntry({ code: 'PAGE_SKIPPED', count: 2, name: 'x', ok: true, share: 0.5 }, SINK_RULES)), []);
  assert.deepEqual(codes(checkSinkEntry({ code: 'PAGE_SKIPPED' }, SINK_RULES)), []);
  assert.deepEqual(codes(checkSinkEntry({ code: 'UNREGISTERED', name: 'x' }, SINK_RULES)), [`${PORT_PROBLEMS.BAD_VALUE} entry.code`]);
  assert.deepEqual(codes(checkSinkEntry({ code: 'PAGE_SKIPPED', other: 'x' }, SINK_RULES)), [`${PORT_PROBLEMS.UNKNOWN_PROPERTY} entry#1`]);
  assert.deepEqual(codes(checkSinkEntry({ code: 'PAGE_SKIPPED', count: -1, name: 3, ok: 'yes', share: NaN }, SINK_RULES)), [
    `${PORT_PROBLEMS.BAD_VALUE} entry.count`, `${PORT_PROBLEMS.BAD_VALUE} entry.name`, `${PORT_PROBLEMS.BAD_VALUE} entry.ok`, `${PORT_PROBLEMS.BAD_VALUE} entry.share`,
  ]);
  assert.deepEqual(codes(checkSinkEntry({ code: 'PAGE_SKIPPED', name: 'x'.repeat(MAX_SINK_TEXT + 1) }, SINK_RULES)), [`${PORT_PROBLEMS.BAD_VALUE} entry.name`]);
  assert.deepEqual(codes(checkSinkEntry({ code: 'PAGE_SKIPPED', name: 'a\u0007b' }, SINK_RULES)), [`${PORT_PROBLEMS.BAD_VALUE} entry.name`]);
});

test('compiler: the identity is the pinned TypeScript 5.8 line', () => {
  const { checkCompilerIdentity } = ports.compiler;
  assert.deepEqual(codes(checkCompilerIdentity({ name: 'typescript', version: '5.8.3', sha256: SHA })), []);
  assert.deepEqual(codes(checkCompilerIdentity({ name: 'typescript', version: '5.9.0', sha256: SHA })), [`${PORT_PROBLEMS.BAD_VALUE} identity.version`]);
  assert.deepEqual(codes(checkCompilerIdentity({ name: 'babel', version: '5.8.3', sha256: SHA })), [`${PORT_PROBLEMS.BAD_VALUE} identity.name`]);
});
test('http: request limits are the hosted ones unless widened, never narrower, and a host checks and takes a call by its own', () => {
  const { checkSendCall, takeSendCall, requestLimits, HOSTED_REQUEST_LIMITS } = ports.http;
  assert.deepEqual({ ...HOSTED_REQUEST_LIMITS }, { maxHeaders: 64, maxHeaderValues: 64, maxUrlLength: 32768 });
  assert.equal(requestLimits(undefined), HOSTED_REQUEST_LIMITS);
  for (const bad of [null, 7, { maxHeaders: 64 }, { ...HOSTED_REQUEST_LIMITS, maxUrlLength: 100 }, { ...HOSTED_REQUEST_LIMITS, maxHeaders: 63 },
    { ...HOSTED_REQUEST_LIMITS, extra: 1 }, { ...HOSTED_REQUEST_LIMITS, maxHeaderValues: 64.5 }]) {
    assert.throws(() => requestLimits(bad), TypeError, JSON.stringify(bad));
  }
  const wide = requestLimits({ maxHeaders: 2000, maxHeaderValues: 2000, maxUrlLength: 1e6 });
  assert.equal(Object.isFrozen(wide), true);
  const names = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`x-h${i}`, '1']));
  const longUrl = `https://contoso.crm.dynamics.com/${'a'.repeat(40000)}`;
  const past = [
    [{ headers: names(65) }, `${PORT_PROBLEMS.TOO_MANY} call.headers`],
    [{ headers: names(1100) }, `${PORT_PROBLEMS.TOO_MANY} call.headers`],
    [{ headers: { 'x-many': Array.from({ length: 65 }, () => '1') } }, `${PORT_PROBLEMS.BAD_VALUE} call.headers#0`],
    [{ url: longUrl }, `${PORT_PROBLEMS.BAD_VALUE} call.url`],
  ];
  for (const credentials of ['host', 'engine']) {
    for (const [over, refused] of past) {
      assert.deepEqual(codes(checkSendCall(call(over), { credentials })), [refused], refused);
      assert.equal(takeSendCall(call(over), { credentials }).ok, false, refused);
      assert.deepEqual(codes(checkSendCall(call(over), { credentials, requestLimits: wide })), [], refused);
      assert.equal(takeSendCall(call(over), { credentials, requestLimits: wide }).ok, true, refused);
    }
    assert.deepEqual(codes(checkSendCall(call({ headers: names(2001) }), { credentials, requestLimits: wide })), [`${PORT_PROBLEMS.TOO_MANY} call.headers`]);
    assert.throws(() => checkSendCall(call(), { credentials, requestLimits: { maxHeaders: 1 } }), TypeError);
  }
});