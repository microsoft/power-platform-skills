'use strict'; // @test area=hosts layer=unit kind=behaviour
// A read session's raw reads, copied by what its own HTTP client parsed: the client tells the session of each success body JSON.parse
// made (transport/http-client.js `noteParsed`), the session marks every object of it (support/clone.js `markParsed`, PARSED HERE),
// and the read-only facade copies a raw read's answer (`dataverse.get`, `dataverse.getAbsolute`) without the brand probes for the
// objects so marked (transport/read-only-session.js `parsed`). The copy is still an owned copy, made by the same checks to the same
// result; only the probes are skipped, and only for objects the client's JSON.parse made. Every other member keeps them: that is
// the session's isolation boundary, and these cases hold it.

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { createHttpClient } = require('../../../../../plugins/model-apps/engine/transport/http-client.js');
const { readOnlyFacade, READ_MODEL_APP_SURFACE, SESSION_RESULT_UNAPPROVED } = require('../../../../../plugins/model-apps/engine/transport/read-only-session.js');
const { markParsed } = require('../../../../../plugins/model-apps/engine/support/clone.js');
const { createRunTransport } = require('../../../../../plugins/model-apps/engine/transport/run-transport.js');
const { createReadPolicy } = require('../../../../../plugins/model-apps/engine/transport/read-policy.js');
const { createSessionRoot } = require('../../../../../plugins/model-apps/engine/gates/session-root.js');
const { composeHost } = require('../../../../../plugins/model-apps/engine/ports/capabilities.js');
const { createMemoryHost } = require('./helpers/memory-host.js');
const { nodeUrlFacts } = require('./helpers/node-url-facts.js');
const { thrownWhile } = require('./helpers/thrown-count.js');

const ORG = 'https://contoso.crm.dynamics.com';
const API = `${ORG}/api/data/v9.2`;
const makeError = (code, message) => Object.assign(new Error(message), { code });
const json = (statusCode, body) => ({ statusCode, headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const exotic = () => Object.setPrototypeOf(new Map([[1, 2]]), Object.prototype);

// The client a read session makes (run-transport.js `openSession`), over answers the test gives, told of what it parses.
function clientOver(answers, noteParsed) {
  return clientWith(answers, noteParsed === undefined ? undefined : { resendSafeReads: false, noteParsed });
}

// The same client, made with `options` exactly as given.
function clientWith(answers, options) {
  const host = {
    request: async () => {
      const next = answers.shift();
      return typeof next === 'function' ? next() : next;
    },
    getToken: () => 'eyJ0eXAiOiJKV1QifQ.read-session-test-token',
    now: () => Date.UTC(2026, 0, 1),
    random: () => 0.5,
    sleep: async () => {},
    parseDate: (text) => Date.parse(text),
    dataverseOrigin: (text) => (text === ORG ? ORG : null),
    url: { parse: (text) => nodeUrlFacts(text) },
  };
  return createHttpClient(ORG, host, options);
}

// A session's client and its record, as run-transport.js pairs them.
function sessionClient(answers) {
  const parsed = new WeakSet();
  return { parsed, client: clientOver(answers, (value) => { markParsed(parsed, value); }) };
}

// A stand-in SDK whose raw reads go to `client` and hand back its answer as the SDK's do; `handed` is the last answer handed over.
function sdkOver(client, { edit = (answer) => answer } = {}) {
  const handed = [];
  const read = async (url) => {
    const answer = edit(await client.get(url));
    handed.push(answer);
    return answer;
  };
  const sdk = { dataverse: { get: (path) => read(`${API}${path}`), getAbsolute: read, apiUrl: (path) => `${API}${path}` } };
  for (const name of READ_MODEL_APP_SURFACE.members) sdk[name] = async () => name;
  return { sdk, handed };
}

const BODY = { value: [{ name: 'contoso_project', label: { text: 'Project', lang: 1033 }, tags: ['a', { b: null }] }, { name: 'contoso_task', n: -1.5, ok: true }], '@odata.nextLink': null };

test('the client tells noteParsed of each success body JSON.parse made, the object it returns, and of nothing else', async () => {
  const told = [];
  const client = clientOver([
    json(200, BODY),
    { statusCode: 200, headers: {}, body: 'not json' },
    { statusCode: 200, headers: {}, body: { value: [] } },
    { statusCode: 204, headers: {}, body: '' },
    json(404, { error: { code: '0x80040217', message: 'Does not exist' } }),
    { statusCode: 200, headers: {}, body: Uint8Array.of(1, 2) },
  ], (value) => told.push(value));
  const ok = await client.get(`${API}/accounts`);
  assert.deepEqual(told, [ok.body]);
  assert.equal(told[0], ok.body, 'the object returned, not a copy');
  assert.equal((await client.get(`${API}/accounts`)).body, 'not json', 'text that is no JSON is returned as text');
  const given = await client.get(`${API}/accounts`);
  assert.deepEqual(given.body, { value: [] }, 'a body the port handed as an object is returned as it came');
  assert.equal((await client.get(`${API}/accounts`)).body, undefined);
  assert.equal((await client.get(`${API}/accounts`)).status, 404, 'a failure is delivered');
  assert.deepEqual([...(await client.get(`${API}/webresourceset(00000000-0000-0000-0000-000000000001)/content/$value`)).body], [1, 2], 'bytes');
  assert.equal(told.length, 1, 'only the parsed success was told');
});

test('a throw of noteParsed\'s own is not taken for a body that is no JSON, and options say exactly what they are', async () => {
  const client = clientOver([json(200, BODY)], () => { throw new Error('noted badly'); });
  await assert.rejects(client.get(`${API}/accounts`), /noted badly/);
  for (const noteParsed of [1, 'x', null, {}]) {
    assert.throws(() => clientOver([], noteParsed), (e) => e.name === 'TypeError' && e.message === 'createHttpClient: options.noteParsed is a function when given', String(noteParsed));
  }
});

test('a raw read of a body the session\'s client parsed is the copy the full checks make, and owned in both directions', async () => {
  const marked = sessionClient([json(200, BODY), json(200, BODY)]);
  const plain = clientOver([json(200, BODY), json(200, BODY)]);
  const over = sdkOver(marked.client);
  const facade = readOnlyFacade(over.sdk, { makeError, parsed: marked.parsed }).facade;
  const control = readOnlyFacade(sdkOver(plain).sdk, { makeError }).facade;
  for (const read of [(f) => f.dataverse.get('/accounts'), (f) => f.dataverse.getAbsolute(`${API}/accounts`)]) {
    const copy = await read(facade);
    assert.deepEqual(copy, await read(control), 'the same copy as with every probe');
    const answer = over.handed[over.handed.length - 1];
    assert.ok(marked.parsed.has(answer.body) && marked.parsed.has(answer.body.value[0].label), 'the client\'s parse was marked');
    // Deep equality cannot see an alias: each object of the copy is checked to be its own, and changed from each side.
    for (const [mine, theirs] of [[copy, answer], [copy.body, answer.body], [copy.body.value, answer.body.value], [copy.body.value[0].label, answer.body.value[0].label], [copy.body.value[0].tags[1], answer.body.value[0].tags[1]]]) {
      assert.notEqual(mine, theirs);
    }
    answer.body.value[0].label.text = 'changed by the SDK';
    copy.body.value[1].name = 'changed by the reader';
    assert.deepEqual([copy.body.value[0].label.text, answer.body.value[1].name], ['Project', 'contoso_task']);
  }
});

test('a member put in place of a parsed one between the parse and the handover is probed, and refused', async () => {
  const cases = {
    'a nested member': (answer) => { answer.body.value[0].label = exotic(); return answer; },
    'a row': (answer) => { answer.body.value[1] = Object.setPrototypeOf(new Date(0), Object.prototype); return answer; },
    'the body': (answer) => ({ ...answer, body: exotic() }),
  };
  for (const [label, edit] of Object.entries(cases)) {
    const { client, parsed } = sessionClient([json(200, BODY)]);
    const { facade } = readOnlyFacade(sdkOver(client, { edit }).sdk, { makeError, parsed });
    await assert.rejects(facade.dataverse.get('/accounts'), { code: SESSION_RESULT_UNAPPROVED }, label);
  }
});

test('a mark forged on an object the client did not parse is ignored: the object is probed, and refused', async () => {
  const { client, parsed } = sessionClient([]);
  // Marked by another session's client, or carrying what a value could claim to be a mark: neither is in this session's record.
  const elsewhere = exotic();
  markParsed(new WeakSet(), elsewhere);
  const claiming = Object.assign(exotic(), { parsed: true });
  claiming[Symbol.for('power-platform-skills.parsed')] = true;
  const cases = { 'marked by another session': elsewhere, 'claiming a mark': claiming, 'the record itself': { record: parsed } };
  for (const [label, body] of Object.entries(cases)) {
    const sdk = sdkOver(client).sdk;
    sdk.dataverse.get = async () => ({ status: 200, headers: {}, body });
    const { facade } = readOnlyFacade(sdk, { makeError, parsed });
    await assert.rejects(facade.dataverse.get('/accounts'), { code: SESSION_RESULT_UNAPPROVED }, label);
  }
});

test('every member but a raw read is probed, even for an object in the session\'s record', async () => {
  const { client, parsed } = sessionClient([]);
  // Planted in the record by hand — the strongest case: a raw read would take it unprobed (the contrast below shows the mark holds),
  // and no other member may.
  const planted = exotic();
  parsed.add(planted);
  const sdk = sdkOver(client).sdk;
  sdk.queryRecords = async () => ({ value: [planted] });
  sdk.fetchEntityMetadata = async () => planted;
  sdk.getSolution = async () => [planted];
  const { facade } = readOnlyFacade(sdk, { makeError, parsed });
  for (const name of ['queryRecords', 'fetchEntityMetadata', 'getSolution']) {
    await assert.rejects(facade[name]('account'), { code: SESSION_RESULT_UNAPPROVED }, name);
  }
  sdk.dataverse.get = async () => ({ status: 200, headers: {}, body: planted });
  assert.deepEqual((await readOnlyFacade(sdk, { makeError, parsed }).facade.dataverse.get('/x')).body, {}, 'the contrast: a raw read trusts the record');
});

test('with a record, a page keeps its mark, bytes are copied, another realm is refused, and a record that is not a WeakSet refuses every raw read', async () => {
  const { client, parsed } = sessionClient([]);
  const sdk = sdkOver(client).sdk;
  const page = markParsed(parsed, JSON.parse('[{"id":1},{"id":2}]'));
  Object.defineProperty(page, 'hasMore', { value: true, enumerable: false });
  const shared = new Uint8Array([1, 2, 3, 4]);
  const foreign = markParsed(parsed, vm.runInNewContext('JSON.parse(\'{"status":200,"headers":{},"body":{"a":1}}\')'));
  let next;
  sdk.dataverse.get = async () => next;
  const { facade } = readOnlyFacade(sdk, { makeError, parsed });
  next = page;
  const rows = await facade.dataverse.get('/x');
  assert.deepEqual([rows, rows.hasMore, Object.getOwnPropertyDescriptor(rows, 'hasMore').enumerable], [[{ id: 1 }, { id: 2 }], true, false]);
  next = markParsed(parsed, { status: 200, headers: {}, body: { bytes: shared.subarray(1, 3) } });
  const copied = await facade.dataverse.get('/x');
  assert.deepEqual([...copied.body.bytes], [2, 3]);
  shared[1] = 9;
  assert.equal(copied.body.bytes[0], 2, 'bytes of its own');
  next = foreign;
  await assert.rejects(facade.dataverse.get('/x'), { code: SESSION_RESULT_UNAPPROVED }, 'another realm, marked, is still refused');
  for (const record of [new Set(), {}, new WeakMap()]) {
    const wrong = readOnlyFacade(sdk, { makeError, parsed: record }).facade;
    next = markParsed(new WeakSet(), JSON.parse('{"status":200,"headers":{},"body":{}}'));
    await assert.rejects(wrong.dataverse.get('/x'), { code: SESSION_RESULT_UNAPPROVED }, 'fails closed');
    assert.equal(await wrong.queryRecords('account'), 'queryRecords', 'other members as before');
  }
});

// Counted rather than timed: each brand probe that finds no slot throws a TypeError, caught inside support/clone.js. A raw read's
// count must not grow with the rows its client parsed; without the record it grows by thirteen for each object.
test('a raw read costs no thrown exception for each object its client parsed; without the record, thirteen', async () => {
  const rows = (n) => ({ value: Array.from({ length: n }, (_, i) => ({ id: i, label: { text: `row ${i}` } })) });
  const thrown = async (n, withRecord) => {
    const session = withRecord ? sessionClient([json(200, rows(n))]) : { client: clientOver([json(200, rows(n))]), parsed: null };
    const { facade } = readOnlyFacade(sdkOver(session.client).sdk, { makeError, parsed: session.parsed });
    return (await thrownWhile(() => facade.dataverse.get('/accounts'))).thrown;
  };
  const [one, many] = [await thrown(1, true), await thrown(101, true)];
  assert.equal(many, one, 'not one more for 100 more rows (200 more objects)');
  const [oneProbed, manyProbed] = [await thrown(1, false), await thrown(101, false)];
  assert.equal(manyProbed - oneProbed, 13 * 200, 'the control: thirteen for each object');
  // What the marked read still probes is the answer's own envelope and headers, which the client made, not JSON.parse.
  assert.equal(oneProbed - one, 13 * (1 + 2 * 1), 'the parsed objects of one row\'s body: the body, the row, its label');
});

// The timing pin, as a ratio of two reads of the same session (an absolute time would measure the machine). One realistic metadata
// read — 400 attributes, about 4,400 objects — through the client and the facade, marked against probed; the least of alternating
// rounds of each. Measured at about 0.06 (the probed read about 128 ms, the marked one 7.3 ms, the parse included in both). RATCHET:
// lower the bound as the marked path gets cheaper; never raise it to pass — a rise means the probes, or a walk as costly, are back.
test('a raw read of a large parsed body costs a small part of the probed read (timing ratio)', async () => {
  const label = (text) => ({ LocalizedLabels: [{ Label: text, LanguageCode: 1033, IsManaged: false, MetadataId: '00000000-0000-0000-0000-000000000001', HasChanged: null }], UserLocalizedLabel: { Label: text, LanguageCode: 1033, IsManaged: false, MetadataId: '00000000-0000-0000-0000-000000000001', HasChanged: null } });
  const body = JSON.stringify({ LogicalName: 'account', Attributes: Array.from({ length: 400 }, (_, i) => ({ LogicalName: `a${i}`, AttributeType: 'String', AttributeTypeName: { Value: 'StringType' }, RequiredLevel: { Value: 'None', CanBeChanged: true }, DisplayName: label(`A ${i}`), Description: label(`D ${i}`), MaxLength: 100 })) });
  const timed = async (withRecord) => {
    const session = withRecord ? sessionClient([json(200, body)]) : { client: clientOver([json(200, body)]), parsed: null };
    const { facade } = readOnlyFacade(sdkOver(session.client).sdk, { makeError, parsed: session.parsed });
    const start = process.hrtime.bigint();
    await facade.dataverse.get('/EntityDefinitions');
    return Number(process.hrtime.bigint() - start);
  };
  let [marked, probed] = [Infinity, Infinity];
  for (let round = 0; round < 5; round += 1) {
    marked = Math.min(marked, await timed(true));
    probed = Math.min(probed, await timed(false));
  }
  assert.ok(marked / probed <= 0.15, `marked ${(marked / 1e6).toFixed(1)} ms against probed ${(probed / 1e6).toFixed(1)} ms`);
});
// Planted on Object.prototype for one case, then removed: what every options object, and every record, inherits.
async function withInherited(key, descriptor, fn) {
  Object.defineProperty(Object.prototype, key, { configurable: true, ...descriptor });
  try {
    return await fn();
  } finally {
    delete Object.prototype[key];
  }
}
const ENVELOPE = '{"status":200,"headers":{},"body":{"value":[{"name":"contoso_project","label":{"text":"Project"}}]}}';
const APPS = '/api/data/v9.2/appmodules?$select=appmoduleid';
const refusal = (code, message) => Object.assign(new Error(message), { code });
const policy = createReadPolicy({ origin: ORG, operation: 'app.read', makeError: refusal });

// The run transport over the strict in-memory host, as run-transport.test.js makes it.
function transportOver(host) {
  return createRunTransport({
    http: host.ports.http,
    clock: host.ports.clock,
    entropy: host.ports.entropy,
    url: host.ports.url,
    cancel: host.ports.cancel,
    getToken: () => 'read-session-test-token-0123456789',
    dataverseOrigin: (text) => (text.replace(/\/+$/, '') === ORG ? ORG : null),
    target: ORG,
    makeError: refusal,
    deadlineMs: host.time.now() + 600_000,
    maxResponseBytes: 1024 * 1024,
  });
}

test('a record is read only as the options\' own property: one an options object inherits changes no raw read and no other read', async () => {
  const planted = exotic();
  const inherited = {
    'a string': { value: 'irrelevant', writable: true },
    'a genuine WeakSet holding a crafted value': { value: new WeakSet([planted]), writable: true },
    'a throwing getter': { get() { throw new Error('parsed was read through the prototype'); } },
  };
  for (const [label, descriptor] of Object.entries(inherited)) {
    await withInherited('parsed', descriptor, async () => {
      const sdk = sdkOver(clientOver([])).sdk;
      let next;
      sdk.dataverse.get = async () => next;
      sdk.queryRecords = async () => next;
      // No own record: the raw reads are copied with every probe, as any other member's.
      const { facade } = readOnlyFacade(sdk, { makeError });
      next = JSON.parse(ENVELOPE);
      assert.deepEqual(await facade.dataverse.get('/x'), JSON.parse(ENVELOPE), `${label}: a raw read of ordinary data`);
      next = JSON.parse(ENVELOPE);
      assert.deepEqual(await facade.queryRecords('account'), JSON.parse(ENVELOPE), `${label}: another member's`);
      next = { status: 200, headers: {}, body: planted };
      await assert.rejects(facade.dataverse.get('/x'), { code: SESSION_RESULT_UNAPPROVED }, `${label}: a raw read is still probed`);
      next = { value: [planted] };
      await assert.rejects(facade.queryRecords('account'), { code: SESSION_RESULT_UNAPPROVED }, `${label}: another member is still probed`);
    });
  }
});

test('a client\'s callback is read only as the options\' own property: one inherited is never called, by the client or by an ungated session', async () => {
  let told = 0;
  const inherited = {
    'a function': { value: () => { told += 1; }, writable: true },
    'a throwing getter': { get() { throw new Error('noteParsed was read through the prototype'); } },
  };
  for (const [label, descriptor] of Object.entries(inherited)) {
    await withInherited('noteParsed', descriptor, async () => {
      const client = clientWith([json(200, BODY)], { resendSafeReads: true });
      assert.deepEqual((await client.get(`${API}/accounts`)).body, BODY, `${label}: the client`);
      // A real ungated session of the run transport: its client is made with no callback of its own.
      const host = createMemoryHost({ credentials: 'engine' });
      host.http.expect({ method: 'GET', path: APPS, reply: { status: 200, body: { value: [{ appmoduleid: 'row-1' }] } } });
      const session = transportOver(host).openSession({ admitSend: policy.admitSend, report: (entry) => assert.fail(JSON.stringify(entry)) });
      assert.deepEqual((await session.client.get(`${ORG}${APPS}`)).body, { value: [{ appmoduleid: 'row-1' }] }, `${label}: an ungated session`);
    });
  }
  assert.equal(told, 0);
});

test('a record that is no WeakSet refuses every raw read, whatever it answers — a page included — and leaves other members as they were', async () => {
  const page = () => Object.defineProperty(JSON.parse('[{"id":1},{"id":2}]'), 'hasMore', { value: true, enumerable: false });
  const answers = { 'an ordinary body': () => JSON.parse(ENVELOPE), 'a page saying it has more': page };
  for (const record of [false, 0, '', new Set()]) {
    const sdk = sdkOver(clientOver([])).sdk;
    let next;
    sdk.dataverse.get = async () => next;
    sdk.queryRecords = async () => next;
    const { facade } = readOnlyFacade(sdk, { makeError, parsed: record });
    for (const [label, answer] of Object.entries(answers)) {
      for (const [how, read] of [['get', () => facade.dataverse.get('/x')], ['chain().get', () => facade.dataverse.chain().get('/x')]]) {
        next = answer();
        await assert.rejects(read(), { code: SESSION_RESULT_UNAPPROVED }, `${String(record) || '\'\''}: ${label}, ${how}`);
      }
      next = answer();
      const copy = await facade.queryRecords('account');
      assert.deepEqual([copy, copy.hasMore], [answer(), answer().hasMore], `${String(record) || '\'\''}: queryRecords as before`);
    }
  }
  // With a genuine record, a page is still copied with every probe: one planted in the record is refused all the same.
  const parsed = new WeakSet();
  const planted = exotic();
  parsed.add(planted);
  const sdk = sdkOver(clientOver([])).sdk;
  sdk.dataverse.get = async () => Object.defineProperty(markParsed(parsed, [planted]), 'hasMore', { value: true, enumerable: false });
  await assert.rejects(readOnlyFacade(sdk, { makeError, parsed }).facade.dataverse.get('/x'), { code: SESSION_RESULT_UNAPPROVED });
});

test('a parse function installed on JSON after the client was made certifies nothing: its answers are parsed, told to no one, and probed', async () => {
  const { parse } = JSON;
  const rows = { value: Array.from({ length: 20 }, (_, i) => ({ id: i, label: { text: `row ${i}` } })) };
  const told = [];
  const client = clientOver([json(200, BODY)], (value) => told.push(value));
  const marked = sessionClient([json(200, rows)]);
  const control = clientOver([json(200, rows)]);
  let wrapped = 0;
  JSON.parse = function wrapper(text, reviver) {
    wrapped += 1;
    return Reflect.apply(parse, JSON, [text, reviver]);
  };
  try {
    assert.deepEqual((await client.get(`${API}/accounts`)).body, BODY, 'parsed as before');
    assert.ok(wrapped >= 1, 'by the installed parser');
    assert.deepEqual(told, [], 'and told to no one');
    const count = async (session) => {
      const { facade } = readOnlyFacade(sdkOver(session.client).sdk, { makeError, parsed: session.parsed });
      return thrownWhile(() => facade.dataverse.get('/accounts'));
    };
    const [withRecord, without] = [await count(marked), await count({ client: control, parsed: null })];
    assert.deepEqual(withRecord.value, without.value);
    assert.equal(withRecord.thrown, without.thrown, 'every object probed, as with no record');
  } finally {
    JSON.parse = parse;
  }
});

test('the options are refused in the parent\'s words; noteParsed is read once, and the value checked is the one called', async () => {
  for (const options of [{}, null, 1, 'x', { resendSafeReads: 'yes' }, { noteParsed: () => {} }]) {
    assert.throws(() => clientWith([], options), (e) => e.name === 'TypeError' && e.message === 'createHttpClient: options are { resendSafeReads: boolean }', JSON.stringify(options));
  }
  assert.throws(() => clientWith([], { resendSafeReads: true, noteParsed: 1 }), (e) => e.name === 'TypeError' && e.message === 'createHttpClient: options.noteParsed is a function when given');
  let reads = 0;
  const told = [];
  const first = (value) => told.push(value);
  const options = { resendSafeReads: false, get noteParsed() { reads += 1; return reads === 1 ? first : 'not a function'; } };
  const client = clientWith([json(200, BODY)], options);
  const answer = await client.get(`${API}/accounts`);
  assert.equal(reads, 1, 'read once');
  assert.deepEqual(told, [answer.body], 'the one validated is the one called');
});

test('ownKeyCopies, an own true read once, copies a failure\'s answer keeping its own __proto__ key; without it the copy is made as before', async () => {
  const TOKEN = 'eyJ0eXAiOiJKV1QifQ.read-session-test-token';
  const failure = () => json(404, `{"error":{"message":"bearer ${TOKEN}"},"__proto__":{"polluted":"${TOKEN}"}}`);
  const failed = async (options) => (await clientWith([failure()], options).get(`${API}/accounts`)).body;
  let reads = 0;
  const owned = await failed({ resendSafeReads: false, get ownKeyCopies() { reads += 1; return true; } });
  assert.equal(reads, 1, 'read once');
  assert.equal(Object.getPrototypeOf(owned), Object.prototype);
  assert.deepEqual(Object.keys(owned), ['error', '__proto__']);
  assert.equal(JSON.stringify(owned), '{"error":{"message":"bearer <token>"},"__proto__":{"polluted":"<token>"}}');
  // Absent, inherited or anything but true, the key is assigned as the shared scrubber assigns it: it sets the copy's prototype.
  const others = [undefined, ...[false, 1, 'true', null].map((ownKeyCopies) => ({ resendSafeReads: false, ownKeyCopies })), Object.assign(Object.create({ ownKeyCopies: true }), { resendSafeReads: false })];
  for (const options of others) {
    const copied = await failed(options);
    assert.deepEqual(Object.keys(copied), ['error']);
    assert.equal(copied.polluted, '<token>');
  }
});

test('scrubOwnKeys copies what scrubAnswer copies for any answer without an own __proto__ key: keys, strings, arrays and the depth bound', () => {
  const { scrubAnswer, scrubOwnKeys } = require('../../../../../plugins/model-apps/engine/support/token-scrub.js');
  const TOKEN = 'eyJ0eXAiOiJKV1QifQ.read-session-test-token';
  let deep = { leaf: TOKEN };
  for (let i = 0; i < 120; i += 1) deep = { [`k${i}`]: [deep] };
  for (const answer of [null, 7, TOKEN, [TOKEN, { [TOKEN]: TOKEN }], { a: { b: [1, null, true, `x ${TOKEN} y`] }, [`key ${TOKEN}`]: 'v' }, deep]) {
    assert.equal(JSON.stringify(scrubOwnKeys(answer, TOKEN)), JSON.stringify(scrubAnswer(answer, TOKEN)));
  }
  assert.match(JSON.stringify(scrubOwnKeys(deep, TOKEN)), /"<too deeply nested to scrub>"/);
});

// A record given as an own accessor is not an absent one: the getter is never run, and it is no WeakSet, so every raw read is refused
// by the result refusal; other members are copied as before.
// An accessor's descriptor has no own `value`; with one planted on Object.prototype, `'value' in` would still find it there.
async function withInheritedValue(inherited, fn) {
  if (!inherited) return fn();
  assert.equal(Object.hasOwn(Object.prototype, 'value'), false, 'nothing planted before');
  Object.prototype.value = undefined;
  try {
    return await fn();
  } finally {
    delete Object.prototype.value;
    assert.equal(Object.hasOwn(Object.prototype, 'value'), false, 'nothing left behind');
  }
}

test('an own accessor `parsed` is no absent record: every raw read is refused, other members are not, and the getter never runs', async () => {
  for (const inherited of [false, true]) {
    await withInheritedValue(inherited, async () => {
      const at = inherited ? 'with Object.prototype.value' : 'as it is';
      let ran = 0;
      const sdk = sdkOver(clientOver([])).sdk;
      sdk.dataverse.get = async () => JSON.parse(ENVELOPE);
      sdk.queryRecords = async () => JSON.parse(ENVELOPE);
      const options = Object.defineProperty({ makeError }, 'parsed', { __proto__: null, enumerable: true, get() { ran += 1; return false; } });
      const { facade } = readOnlyFacade(sdk, options);
      await assert.rejects(facade.dataverse.get('/x'), { code: SESSION_RESULT_UNAPPROVED }, `get, ${at}`);
      await assert.rejects(facade.dataverse.chain().get('/x'), { code: SESSION_RESULT_UNAPPROVED }, `chain().get, ${at}`);
      assert.deepEqual(await facade.queryRecords('account'), JSON.parse(ENVELOPE), `queryRecords as before, ${at}`);
      assert.equal(ran, 0, `the getter never ran, ${at}`);
    });
  }
});

// The record is checked when the hand-over starts, before the answer is looked at: a Proxy over the answer sees no trap but the one
// look the call's promise check takes (isNativePromise's getPrototypeOf) before the hand-over — a large page included.
test('a record that is no WeakSet is refused before the answer is looked at: nothing of a large page, or of a body, is read or copied', async () => {
  const rows = JSON.parse(`[${Array(20_000).fill('{"id":1}').join(',')}]`);
  const page = Object.defineProperty(rows, 'hasMore', { value: true, enumerable: false });
  for (const [label, target] of [['a large page', page], ['a body', JSON.parse(ENVELOPE)]]) {
    const seen = [];
    const handler = {};
    for (const trap of ['get', 'getOwnPropertyDescriptor', 'ownKeys', 'has', 'getPrototypeOf']) {
      handler[trap] = (...args) => { seen.push(trap); return Reflect[trap](...args); };
    }
    const sdk = sdkOver(clientOver([])).sdk;
    sdk.dataverse.get = () => new Proxy(target, handler);
    const { facade } = readOnlyFacade(sdk, { makeError, parsed: new Set() });
    await assert.rejects(facade.dataverse.get('/x'), { code: SESSION_RESULT_UNAPPROVED }, label);
    assert.deepEqual(seen, ['getPrototypeOf'], `${label}: only the promise check looked at it`);
  }
});

// The parent reads JSON once per parse (`JSON.parse(raw)`), so a parse function is called with the JSON it was read from, even when
// reading it replaced the global. The client does the same, with and without noteParsed.
test('the parser is called on the JSON it was read from, as at the parent: a parse getter that replaces the global JSON changes no receiver', async () => {
  const original = JSON;
  const descriptor = Object.getOwnPropertyDescriptor(original, 'parse');
  const { parse, stringify } = original;
  for (const options of [undefined, { resendSafeReads: false, noteParsed: () => assert.fail('told') }]) {
    const answers = [json(200, BODY)];
    const receivers = [];
    Object.defineProperty(original, 'parse', {
      configurable: true,
      get() {
        globalThis.JSON = { parse, stringify };
        return function reporting(text) { receivers.push(this === original); return parse(text); };
      },
    });
    try {
      const client = clientWith(answers, options);
      assert.deepEqual((await client.get(`${API}/accounts`)).body, BODY, JSON.stringify(options));
    } finally {
      globalThis.JSON = original;
      Object.defineProperty(original, 'parse', descriptor);
    }
    assert.deepEqual(receivers, [true], `${options ? 'with' : 'without'} noteParsed: called on the JSON it was read from`);
  }
});

test('a direct call with null options is refused in the parent\'s words', () => {
  assert.throws(() => readOnlyFacade({}, null), (e) => e.name === 'TypeError'
    && e.message === 'Cannot destructure property \'makeError\' of \'(intermediate value)(intermediate value)(intermediate value)\' as it is null.');
});

// The real session wiring: the session root and its gate run, the run transport and its gated read session's client, over the strict
// in-memory host — not a client and facade put together by hand. A raw read's thrown count does not grow with the rows the session's
// client parsed, and a row replaced between the parse and the hand-over is probed, and refused.
const WIRED_API = '/api/data/v9.2';
const WIRED_SET = 'appmodules?$select=appmoduleid';
function wiredSdk(edit = (answer) => answer) {
  const create = async ({ httpClient, instanceUrl }) => {
    const build = (client) => {
      const getAbsolute = (url, options) => client.get(url, options).then(edit);
      const get = (path, options) => client.get(`${instanceUrl}${WIRED_API}/${String(path).replace(/^\//, '')}`, options).then(edit);
      return {
        queryRecords: async () => [],
        fetchArtifact: async () => ({}),
        fetchArtifactList: async () => [],
        fetchEntityMetadata: async () => ({}),
        getSolution: async () => ({}),
        resolveArtifact: async () => [],
        async initWorkspace() {},
        dataverse: { get, getAbsolute, apiUrl: (path) => `${instanceUrl}${WIRED_API}/${String(path).replace(/^\//, '')}` },
      };
    };
    return { ...build(httpClient), dispose() {}, withTransport(wrap) { return build(wrap(httpClient)); } };
  };
  return { create };
}
function wiredRead(n, edit, session = (opened) => opened, context = undefined) {
  const host = createMemoryHost({ credentials: 'engine' });
  const body = { ...(context === undefined ? {} : { '@odata.context': context }), value: Array.from({ length: n }, (_, i) => ({ appmoduleid: `row-${i}`, label: { text: `row ${i}` } })) };
  host.http.expect({ method: 'GET', path: `${WIRED_API}/${WIRED_SET}`, reply: { status: 200, body } });
  const port = host.ports.storage;
  const root = createSessionRoot({
    storage: { purposes: port.purposes, open: (request) => port.open(request) },
    transport: ((made) => ({ ...made, openSession: (...args) => session(made.openSession(...args)) }))(transportOver(host)),
    createSession: wiredSdk(edit).create,
    cancel: host.ports.cancel,
    clock: host.ports.clock,
    makeError: refusal,
    drainMs: 1000,
    profile: 'hosting',
    offers: [...composeHost(host.ports).offers, { capability: 'sdk' }],
  });
  const declared = { operation: 'app.read', facts: { input: 'none', profile: 'hosting', localRecordFeatures: false }, families: [{ name: 'app', role: 'scratch', purpose: 'scratch' }] };
  return root.run(declared, async ({ app }) => thrownWhile(() => app.dataverse.get(WIRED_SET)));
}

test('through the real session wiring, a raw read costs no thrown exception per parsed row, and a replaced row is refused', async () => {
  const [one, many] = [await wiredRead(1), await wiredRead(101)];
  for (const outcome of [one, many]) assert.equal(outcome.status, 'ok', outcome.error && `${outcome.error.code}: ${outcome.error.message}`);
  assert.equal(many.value.value.body.value.length, 101);
  assert.equal(many.value.thrown, one.value.thrown, 'not one more for 100 more rows (200 more objects)');
  const replaced = await wiredRead(1, (answer) => { answer.body.value[0] = exotic(); return answer; });
  assert.equal(replaced.status, 'failed');
  assert.equal(replaced.error.code, SESSION_RESULT_UNAPPROVED, replaced.error.message);
});

// The pages the SDK reads for itself alone (run-transport.js NEVER_HANDED_OUT) are not walked to be marked: their rows are never copied.
// They are told apart by the context the service names them with, so a page that only looks like one is still marked; and a page left
// unmarked that is handed out all the same is copied, and judged, by every check.
const CAST = `${API}/$metadata#EntityDefinitions('contoso_item')/Attributes/Microsoft.Dynamics.CRM.`;
async function markedRead(context, change = (answer) => answer) {
  let record;
  let marked;
  const look = (answer) => {
    marked = [answer.body, ...answer.body.value, answer.body.value[0].label].map((item) => record.has(item));
    return change(answer);
  };
  const outcome = await wiredRead(3, look, (opened) => { record = opened.parsed; return opened; }, context);
  return { outcome, marked };
}

test('the text length and lookup target pages, which only the SDK reads, get no mark; every other page gets one on each object', async () => {
  for (const context of [`${CAST}StringAttributeMetadata(LogicalName,MaxLength)`, `${CAST}LookupAttributeMetadata(LogicalName,Targets)`]) {
    assert.deepEqual((await markedRead(context)).marked, [false, false, false, false, false], context);
  }
  const others = [
    undefined, null, 7, ['StringAttributeMetadata(LogicalName,MaxLength)'],
    // The download's own typed-column reads, whose rows it is handed.
    `${CAST}StringAttributeMetadata(LogicalName,MaxLength,FormatName,AutoNumberFormat)`, `${CAST}MemoAttributeMetadata(LogicalName,MaxLength)`,
    `${CAST}StringAttributeMetadata(LogicalName,MaxLength)/$entity`, `${CAST}LookupAttributeMetadata(LogicalName)`,
  ];
  for (const context of others) assert.deepEqual((await markedRead(context)).marked, [true, true, true, true, true], JSON.stringify(context));
});

test('a page left unmarked that is handed out is the same owned copy, and a crafted row in it is refused', async () => {
  const context = `${CAST}StringAttributeMetadata(LogicalName,MaxLength)`;
  const { outcome } = await markedRead(context);
  assert.equal(outcome.status, 'ok', outcome.error && `${outcome.error.code}: ${outcome.error.message}`);
  assert.deepEqual(outcome.value.value.body, { '@odata.context': context, value: [0, 1, 2].map((i) => ({ appmoduleid: `row-${i}`, label: { text: `row ${i}` } })) });
  const replaced = await markedRead(context, (answer) => { answer.body.value[1] = exotic(); return answer; });
  assert.equal(replaced.outcome.status, 'failed');
  assert.equal(replaced.outcome.error.code, SESSION_RESULT_UNAPPROVED, replaced.outcome.error.message);
});

test('the session-root record is read the same way: an own accessor `parsed` on the session refuses the raw read and never runs', async () => {
  for (const inherited of [false, true]) {
    await withInheritedValue(inherited, async () => {
      const at = inherited ? 'with Object.prototype.value' : 'as it is';
      let ran = 0;
      const accessor = (opened) => Object.defineProperty(Object.create(opened), 'parsed', { __proto__: null, enumerable: true, get() { ran += 1; return opened.parsed; } });
      const outcome = await wiredRead(1, undefined, accessor);
      assert.equal(outcome.status, 'failed', at);
      assert.equal(outcome.error.code, SESSION_RESULT_UNAPPROVED, `${at}: ${outcome.error.message}`);
      assert.equal(ran, 0, `the getter never ran, ${at}`);
    });
  }
});