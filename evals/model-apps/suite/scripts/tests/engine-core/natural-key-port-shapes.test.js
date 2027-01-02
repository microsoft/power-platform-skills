'use strict'; // @test area=engine-core layer=root kind=behaviour
// The readers by natural key (plugins/model-apps/engine/read/natural-key.js) against the SHAPES a port and its answers can take. A
// port supplies capabilities: a raw client's method may be inherited or a getter, and is looked up once per read, when needed, called
// on the object it was found on, and a lookup or call that fails fails the read as that very error. The SDK's queryRecords is taken
// only as an own callable of its records family (support/sdk-families.js memberAt). An answer supplies data: its envelope, status,
// body, page list, length, slots, continuation, row ids and the SDK's completeness report are read as own data, once, never through a
// getter or an iterator, and a field that cannot be read is never taken for "nothing there". Each test below is one behaviour,
// parameterized over the shapes that reach it; each case counts the getters, iterators and requests it must not cause.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

// The Promise of another V8 realm (a host's context): its promises are native, but not instances of this realm's Promise.
const OtherRealmPromise = vm.runInNewContext('Promise');
// A promise of another realm rejected with `error`, whose own `then` is a getter counted as `tick('then')` - a waiter that looked
// `then` up would be seen.
function otherRealmRejection(error, tick) {
  const rejected = OtherRealmPromise.reject(error);
  Object.defineProperty(rejected, 'then', { get() { tick('then'); return OtherRealmPromise.prototype.then; } });
  return rejected;
}

const nk = require(path.join(PLUGIN_ROOT, 'engine', 'read', 'natural-key.js'));
const { judgeFailure, serviceFailure } = require(path.join(PLUGIN_ROOT, 'engine', 'transport', 'retry-policy.js'));

const ORIGIN = 'https://contoso.crm.dynamics.com';
const GUID = (prefix, n) => `${prefix}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const APP_ID = GUID('e', 1);
const ROLE = (n) => GUID('a', n);
const TABLE_ID = GUID('7', 1);
const ASSOCIATION = `/appmodules(${APP_ID})/appmoduleroles_association?$select=roleid`;
const LINK = (n) => `${ORIGIN}/api/data/v9.2/appmodules(${APP_ID})/appmoduleroles_association?$select=roleid&$skiptoken=p${n}`;
const TABLE_PATH = "/EntityDefinitions(LogicalName='account')?$select=MetadataId";

const role = (n) => ({ roleid: ROLE(n) });
const page = (value, next) => ({ status: 200, body: next === undefined ? { value } : { value, '@odata.nextLink': next } });
const readRoles = (client) => nk.readAppRoles(client, { appId: APP_ID });
const readAccount = (client) => nk.readTable(client, { table: 'account' });
const readRolesByName = (sdk) => nk.readRolesByName(sdk, { name: 'Agent' });
const readApp = (sdk) => nk.readApp(sdk, 'contoso_app');

// What a read settled to: `{ value }` or `{ error }`, never both.
async function settle(read) {
  try {
    return { value: await read() };
  } catch (error) {
    return { error };
  }
}
const codeOf = (out) => (out.error ? nk.naturalKeyCodeOf(out.error) : undefined);
function refusedAs(out, code, label) {
  assert.equal('value' in out, false, `${label}: no value (never [] or null)`);
  assert.equal(codeOf(out), code, `${label}: ${out.error && out.error.message}`);
}
function counter() {
  const count = {};
  return { count, tick: (name) => { count[name] = (count[name] || 0) + 1; } };
}
// A raw client: `get` and `getAbsolute` answer `answers[key]` (a function is called), each send logged as [member, key].
function rawClient(answers, sends, members = ['get', 'getAbsolute']) {
  const answer = (key) => {
    const found = Object.prototype.hasOwnProperty.call(answers, key) ? answers[key] : { status: 404, body: {} };
    return typeof found === 'function' ? found() : found;
  };
  const client = {};
  for (const member of members) client[member] = async (key) => { sends.push([member, key]); return answer(key); };
  return client;
}
// An array whose own iterator is counted and yields nothing, as `name`.
function quiet(rows, tick, name = 'iterator') {
  Object.defineProperty(rows, Symbol.iterator, { value: function* nothing() { tick(name); } });
  return rows;
}
function withHasMore(rows, value) {
  Object.defineProperty(rows, 'hasMore', { value, enumerable: false });
  return rows;
}

test('a raw read looks its required get up once: absent or not callable is a missing port, a failing lookup is its own error, a changing getter is used as first found on its client', async () => {
  const reads = {
    metadata: { read: readAccount, answers: { [TABLE_PATH]: { status: 200, body: { MetadataId: TABLE_ID } } }, sent: [TABLE_PATH] },
    paged: { read: readRoles, answers: { [ASSOCIATION]: page([role(1)], LINK(2)), [LINK(2)]: page([role(2)]) }, sent: [ASSOCIATION, LINK(2)] },
  };
  for (const [kind, { read, answers, sent }] of Object.entries(reads)) {
    for (const [label, client] of Object.entries({ absent: {}, notCallable: { get: 'GET' }, anArray: { get: [] } })) {
      const out = await settle(() => read(client));
      assert.equal(out.error && out.error.code, 'PORT_MISSING', `${kind} ${label}`);
    }
    const lookupFailed = new Error('the get lookup failed');
    const { count, tick } = counter();
    const throwing = await settle(() => read({ get get() { tick('lookup'); throw lookupFailed; } }));
    assert.equal(throwing.error, lookupFailed, `${kind}: the lookup's own error, not a missing port`);
    assert.deepEqual(count, { lookup: 1 }, `${kind}: one lookup, nothing sent`);
    let made = 0;
    const calls = [];
    const changing = {
      get get() {
        made += 1;
        const which = made;
        return async function get(key) { calls.push([which, this === changing, key]); return answers[key]; };
      },
    };
    const changed = await settle(() => read(changing));
    assert.equal('value' in changed, true, `${kind}: ${changed.error && changed.error.message}`);
    assert.equal(made, 1, `${kind}: the getter is asked once`);
    assert.deepEqual(calls, sent.map((key) => [1, true, key]), `${kind}: every page through the first get, called on its client`);
    const inheritedCalls = [];
    const inherited = Object.create({ async get(key) { inheritedCalls.push(this === inherited); return answers[key]; } });
    assert.equal('value' in (await settle(() => read(inherited))), true, `${kind}: an inherited get is a get`);
    assert.deepEqual(inheritedCalls, sent.map(() => true), `${kind}: called on the client it was found through`);
  }
});

test('a paged read asks chain once and reads every page through the client it returns; a chain that cannot be read or called fails the read as itself', async () => {
  const answers = { [ASSOCIATION]: page([role(1)], LINK(2)), [LINK(2)]: page([role(2)]) };
  for (const [label, chain] of Object.entries({ absent: undefined, notCallable: 7 })) {
    const sends = [];
    const client = rawClient(answers, sends);
    if (chain !== undefined) client.chain = chain;
    const out = await settle(() => readRoles(client));
    assert.equal(out.value.length, 2, label);
    assert.deepEqual(sends, [['get', ASSOCIATION], ['getAbsolute', LINK(2)]], `${label}: the client itself`);
  }
  const { count, tick } = counter();
  const sends = [];
  const inner = rawClient(answers, sends);
  let receiver;
  const outer = {
    get chain() { tick('lookup'); return function chain() { tick('call'); receiver = this; return inner; }; },
    get: async () => { tick('outerGet'); return page([]); },
    getAbsolute: async () => { tick('outerGetAbsolute'); return page([]); },
  };
  const chained = await settle(() => readRoles(outer));
  assert.equal(chained.value.length, 2);
  assert.deepEqual(count, { lookup: 1, call: 1 }, 'chain looked up and called once; the outer client never sent through');
  assert.equal(receiver, outer);
  assert.deepEqual(sends, [['get', ASSOCIATION], ['getAbsolute', LINK(2)]], 'every page through the chained client');
  const lookupFailed = new Error('the chain lookup failed');
  const callFailed = new Error('the chain call failed');
  const chainRejected = new Error('the chain rejected');
  for (const [label, client, thrown] of [
    ['throwing lookup', { get chain() { throw lookupFailed; }, get: async () => { tick('sent'); return page([]); } }, lookupFailed],
    ['throwing call', { chain() { throw callFailed; }, get: async () => { tick('sent'); return page([]); } }, callFailed],
    ['rejecting call', { chain: () => Promise.reject(chainRejected), get: async () => { tick('sent'); return page([]); } }, chainRejected],
    ['rejecting call, a promise of another realm', { chain: () => OtherRealmPromise.reject(chainRejected), get: async () => { tick('sent'); return page([]); } }, chainRejected],
    ['rejecting call, a promise of another realm with a getter then', { chain: () => otherRealmRejection(chainRejected, tick), get: async () => { tick('sent'); return page([]); } }, chainRejected],
  ]) {
    const out = await settle(() => readRoles(client));
    assert.equal(out.error, thrown, `${label}: its own error, no fall back to the client`);
  }
  // A chain that hands its reader back later is no reader to page through: a missing port, nothing sent through either client.
  // A promise whose `constructor` is a getter is no promise to wait on (waiting would run the getter): a missing port all the same.
  const notOrdinary = (reader) => Object.defineProperty(OtherRealmPromise.resolve(reader), 'constructor', { get() { tick('constructorRead'); return OtherRealmPromise; } });
  for (const [label, handBack] of [['this realm', (reader) => Promise.resolve(reader)], ['another realm', (reader) => OtherRealmPromise.resolve(reader)], ['its constructor a getter', notOrdinary]]) {
    const later = await settle(() => readRoles({ chain: () => handBack(rawClient({ [ASSOCIATION]: page([]) }, [])), get: async () => { tick('sent'); return page([]); } }));
    assert.equal(later.error && later.error.code, 'PORT_MISSING', label);
  }
  assert.equal(count.sent, undefined, 'nothing sent');
  assert.equal(count.then, undefined, 'no then of a promise looked up');
  assert.equal(count.constructorRead, undefined, 'no constructor getter of a promise run');
});

test('getAbsolute and apiUrl are looked up only when a page needs them and at most once, an absent or uncallable one falls back as before, and a failing one fails the read with no substitute request', async () => {
  const pages = {
    one: { [ASSOCIATION]: page([role(1)]) },
    three: { [ASSOCIATION]: page([role(1)], LINK(2)), [LINK(2)]: page([role(2)], LINK(3)), [LINK(3)]: page([role(3)]) },
    refused: { [ASSOCIATION]: { status: 403, body: { error: { message: 'The user is not a member of the organization.' } } } },
  };
  // A client whose getAbsolute and apiUrl are counted getters; `member` replaces what either getter answers.
  const lazy = (answers, { getAbsolute, apiUrl } = {}) => {
    const { count, tick } = counter();
    const sends = [];
    const client = {
      get: async (key) => { sends.push(['get', key]); return answers[key]; },
      get getAbsolute() { tick('getAbsolute'); return getAbsolute !== undefined ? getAbsolute(sends, answers) : async (url) => { sends.push(['getAbsolute', url]); return answers[url]; }; },
      get apiUrl() { tick('apiUrl'); return apiUrl !== undefined ? apiUrl() : (p) => `${ORIGIN}/api/data/v9.2${p}`; },
    };
    return { client, count, sends };
  };
  let c = lazy(pages.one);
  assert.deepEqual((await settle(() => readRoles(c.client))).value, [role(1)]);
  assert.deepEqual(c.count, {}, 'one relative page: neither looked up');
  c = lazy(pages.three);
  assert.equal((await settle(() => readRoles(c.client))).value.length, 3);
  assert.deepEqual(c.count, { getAbsolute: 1 }, 'two absolute continuations: getAbsolute looked up once, apiUrl never');
  assert.deepEqual(c.sends, [['get', ASSOCIATION], ['getAbsolute', LINK(2)], ['getAbsolute', LINK(3)]]);
  c = lazy(pages.refused);
  const refused = await settle(() => readRoles(c.client));
  assert.deepEqual(c.count, { apiUrl: 1 }, 'a refused relative page: apiUrl looked up once, getAbsolute never');
  assert.match(refused.error.message, /HTTP 403 from https:\/\/contoso\.crm\.dynamics\.com\/api\/data\/v9\.2\/appmodules\(/);
  // Absent or not callable: an absolute page through get, a refusal quoted by its path.
  for (const [label, absent] of [['absent', undefined], ['notCallable', 'x']]) {
    const sends = [];
    const client = rawClient(pages.three, sends, ['get']);
    if (absent !== undefined) { client.getAbsolute = absent; client.apiUrl = absent; }
    assert.equal((await settle(() => readRoles(client))).value.length, 3, label);
    assert.deepEqual(sends, [['get', ASSOCIATION], ['get', LINK(2)], ['get', LINK(3)]], `${label}: the link as given, through get`);
    const quoted = rawClient(pages.refused, [], ['get']);
    if (absent !== undefined) quoted.apiUrl = absent;
    const out = await settle(() => readRoles(quoted));
    assert.match(out.error.message, new RegExp(`HTTP 403 from /appmodules\\(${APP_ID}\\)/appmoduleroles_association`), `${label}: the path as it is`);
  }
  // A lookup, a call or a rejection that fails: its own error, and no request in its place.
  const failed = new Error('failed');
  const seen = counter();
  const failing = {
    getAbsoluteLookup: { pages: pages.three, member: { getAbsolute: () => { throw failed; } }, sent: [['get', ASSOCIATION]] },
    getAbsoluteCall: { pages: pages.three, member: { getAbsolute: (sends) => (url) => { sends.push(['getAbsolute', url]); throw failed; } }, sent: [['get', ASSOCIATION], ['getAbsolute', LINK(2)]] },
    getAbsoluteRejects: { pages: pages.three, member: { getAbsolute: (sends) => async (url) => { sends.push(['getAbsolute', url]); throw failed; } }, sent: [['get', ASSOCIATION], ['getAbsolute', LINK(2)]] },
    apiUrlLookup: { pages: pages.refused, member: { apiUrl: () => { throw failed; } }, sent: [['get', ASSOCIATION]] },
    apiUrlCall: { pages: pages.refused, member: { apiUrl: () => () => { throw failed; } }, sent: [['get', ASSOCIATION]] },
    apiUrlRejects: { pages: pages.refused, member: { apiUrl: () => () => Promise.reject(failed) }, sent: [['get', ASSOCIATION]] },
    // A promise of another realm is a promise all the same: its rejection, as it is, and its `then` never looked up.
    getAbsoluteRejectsInAnotherRealm: { pages: pages.three, member: { getAbsolute: (sends) => (url) => { sends.push(['getAbsolute', url]); return OtherRealmPromise.reject(failed); } }, sent: [['get', ASSOCIATION], ['getAbsolute', LINK(2)]] },
    apiUrlRejectsInAnotherRealm: { pages: pages.refused, member: { apiUrl: () => () => OtherRealmPromise.reject(failed) }, sent: [['get', ASSOCIATION]] },
    apiUrlRejectsInAnotherRealmWithAGetterThen: { pages: pages.refused, member: { apiUrl: () => () => otherRealmRejection(failed, seen.tick) }, sent: [['get', ASSOCIATION]] },
    // A refused absolute continuation is quoted as it is: apiUrl is not needed, so a failing one is never reached.
    getAbsoluteRefused: { pages: { ...pages.three, [LINK(2)]: { status: 403, body: {} } }, member: { apiUrl: () => { throw failed; } }, sent: [['get', ASSOCIATION], ['getAbsolute', LINK(2)]], refusedAs: 403 },
  };
  for (const [label, { pages: answers, member, sent, refusedAs: status }] of Object.entries(failing)) {
    c = lazy(answers, member);
    const out = await settle(() => readRoles(c.client));
    if (status === undefined) assert.equal(out.error, failed, `${label}: the original error`);
    else assert.equal(out.error.statusCode, status, `${label}: the page's own refusal`);
    assert.deepEqual(c.sends, sent, `${label}: no substitute request`);
    assert.ok(Object.values(c.count).every((n) => n === 1), `${label}: looked up at most once`);
  }
  // The required get, rejecting in this realm or another: its rejection as it is, nothing sent after it.
  for (const [realm, reject] of [['this realm', (error) => Promise.reject(error)], ['another realm', (error) => OtherRealmPromise.reject(error)]]) {
    for (const [kind, read] of [['metadata', readAccount], ['paged', readRoles]]) {
      const sends = [];
      const out = await settle(() => read({ get: (key) => { sends.push(key); return reject(failed); }, getAbsolute: (url) => { sends.push(url); return reject(failed); } }));
      assert.equal(out.error, failed, `${kind}, ${realm}: the original rejection`);
      assert.equal(sends.length, 1, `${kind}, ${realm}: no substitute request`);
    }
  }
  assert.deepEqual(seen.count, {}, 'no then of a promise looked up');
});

test('the records readers take queryRecords only as an own callable of the SDK, looked up once and called on it; missing, inherited, accessor or uncallable is a missing port with no getter run and nothing sent', async () => {
  for (const [kind, read, answer] of [['top-one', readApp, [{ appmoduleid: APP_ID }]], ['paged', readRolesByName, [role(1)]]]) {
    const { count, tick } = counter();
    let receiver;
    const target = { async queryRecords() { tick('sent'); receiver = this; return answer; } };
    const sdk = new Proxy(target, {
      getOwnPropertyDescriptor(t, key) { if (key === 'queryRecords') tick('described'); return Reflect.getOwnPropertyDescriptor(t, key); },
      get(t, key, r) { if (key === 'queryRecords') tick('got'); return Reflect.get(t, key, r); },
    });
    const out = await settle(() => read(sdk));
    assert.equal('value' in out, true, `${kind}: ${out.error && out.error.message}`);
    assert.deepEqual(count, { described: 1, sent: 1 }, `${kind}: one own lookup, no [[Get]]`);
    assert.equal(receiver, sdk, `${kind}: called on the SDK it was found on`);
    const fn = async () => { tick('wrongSend'); return answer; };
    const shapes = {
      missing: {},
      inherited: Object.create({ queryRecords: fn }),
      accessor: { get queryRecords() { tick('getter'); return fn; } },
      notCallable: { queryRecords: 'queryRecords' },
    };
    for (const [label, holder] of Object.entries(shapes)) {
      const missing = await settle(() => read(holder));
      assert.equal(missing.error && missing.error.code, 'PORT_MISSING', `${kind} ${label}`);
    }
    assert.equal(count.getter, undefined, `${kind}: no getter run`);
    assert.equal(count.wrongSend, undefined, `${kind}: nothing sent`);
  }
});

test('a response that is no record, or carries no own integer HTTP status from 100 to 599, is malformed before its body, continuation or iterator is touched', async () => {
  // Each envelope's body is a counted getter; the statuses that are own data are given as data, the rest as the shape named.
  const statuses = {
    missing: undefined, string: '200', fractional: 200.5, notANumber: NaN, infinite: Infinity, below: 99, above: 600, boxed: Object(200), negative: -200,
  };
  const reads = { metadata: readAccount, paged: readRoles };
  for (const [kind, read] of Object.entries(reads)) {
    const path = kind === 'metadata' ? TABLE_PATH : ASSOCIATION;
    const { count, tick } = counter();
    const body = () => ({ MetadataId: TABLE_ID, value: quiet([role(1)], tick), get '@odata.nextLink'() { tick('link'); return undefined; } });
    const envelopes = { null: null, text: 'ok', number: 200, list: [], fn: () => ({}) };
    for (const [label, status] of Object.entries(statuses)) {
      const envelope = {};
      if (status !== undefined) envelope.status = status;
      Object.defineProperty(envelope, 'body', { get() { tick('body'); return body(); }, enumerable: true });
      envelopes[`status ${label}`] = envelope;
    }
    const inherited = Object.create({ status: 200 });
    Object.defineProperty(inherited, 'body', { get() { tick('body'); return body(); } });
    envelopes['status inherited'] = inherited;
    envelopes['status accessor'] = { get status() { tick('status'); return 200; }, get body() { tick('body'); return body(); } };
    // A Proxy that cannot be described. Resolving the port's promise with it looks its `then` up (ECMA-262 Promise Resolve Functions:
    // every awaited object is asked whether it is a thenable) - the port's promise does that, not the reader - so only other reads count.
    envelopes['status uninspectable'] = new Proxy({ status: 200 }, { getOwnPropertyDescriptor() { throw new Error('no descriptor'); }, get(t, key) { if (key !== 'then') tick('proxyGet'); return undefined; } });
    for (const [label, envelope] of Object.entries(envelopes)) {
      const sends = [];
      const out = await settle(() => read(rawClient({ [path]: () => envelope }, sends, ['get'])));
      refusedAs(out, 'READ_ANSWER_MALFORMED', `${kind} ${label}`);
      assert.equal(sends.length, 1, `${kind} ${label}: one request`);
    }
    assert.deepEqual(count, {}, `${kind}: no body, status, continuation or iterator read`);
    // An own body whose list has an own iterator that yields nothing, under a status that is no
    // number or is not there. One role must never become none.
    for (const [label, status] of [['string', '200'], ['missing', undefined]]) {
      const iterated = counter();
      const envelope = { body: { MetadataId: TABLE_ID, value: quiet([role(1)], iterated.tick) } };
      if (status !== undefined) envelope.status = status;
      const out = await settle(() => read(rawClient({ [path]: envelope }, [], ['get'])));
      refusedAs(out, 'READ_ANSWER_MALFORMED', `${kind} own body, status ${label}`);
      assert.deepEqual(iterated.count, {}, `${kind} own body, status ${label}: zero iterator calls`);
    }
  }
});

test('a metadata 404 is "no such thing" without reading the body; a collection 404 and every other failure are HTTP failures whose status and OData error are read as own data only', async () => {
  const { count, tick } = counter();
  const absent = await settle(() => readAccount({ get: async () => ({ status: 404, get body() { tick('body'); throw new Error('body read'); } }) }));
  assert.equal(absent.value, null, 'a numeric 404 of a metadata read is absence');
  assert.deepEqual(count, {}, 'its body never read');
  const notFound = await settle(() => readRoles({ get: async () => ({ status: 404, body: {} }) }));
  assert.equal('value' in notFound, false, 'a collection 404 is no empty collection');
  assert.equal(notFound.error.statusCode, 404);
  // The OData error as the retry rule reads it. A 400 is no transient status, so only the answer's code can say a run again may help:
  // 0x80044151 (SQL timeout) does, 0x80040217 (no such record) does not. The metadata read words its failure as the table read does
  // (entity-provision statusError); the collection read keeps the pager's error - its code, message and own keys - and carries the
  // answer as its cause, so the same answer is judged the same way on the first page and on an absolute continuation.
  const timeout = { code: '0x80044151', message: 'SQL timeout expired.' };
  const missing = { code: '0x80040217', message: 'No row found.' };
  const failed = await settle(() => readAccount({ get: async () => ({ status: 400, body: { error: timeout } }) }));
  assert.equal(failed.error.statusCode, 400);
  assert.equal(failed.error.retryText, 'SQL timeout expired.');
  assert.deepEqual(judgeFailure(failed.error), judgeFailure(serviceFailure('x', { status: 400, words: 'SQL timeout expired.', answered: timeout })));
  const collection = {
    'first page': (error) => ({ get: async () => ({ status: 400, body: { error } }), getAbsolute: async () => page([]) }),
    'absolute continuation': (error) => ({ get: async () => page([role(1)], LINK(2)), getAbsolute: async () => ({ status: 400, body: { error } }) }),
  };
  for (const [label, client] of Object.entries(collection)) {
    const pageFailed = await settle(() => readRoles(client(timeout)));
    assert.equal(pageFailed.error.statusCode, 400, label);
    assert.equal(pageFailed.error.code, 'APP_COMPONENTS_UNVERIFIED', `${label}: the pager's error`);
    assert.match(pageFailed.error.message, /: HTTP 400 from .*: SQL timeout expired\.$/, label);
    assert.deepEqual(Object.keys(pageFailed.error), ['code', 'statusCode'], `${label}: nothing enumerable added`);
    assert.deepEqual([judgeFailure(pageFailed.error).transient, judgeFailure(pageFailed.error).never], [true, false], `${label}: the SQL timeout code decides a run again`);
    const final = await settle(() => readRoles(client(missing)));
    assert.equal(judgeFailure(final.error).never, true, `${label}: a code that says no stays never`);
  }
  assert.equal(judgeFailure(notFound.error).never, true, 'a collection 404 is a final failure');
  // Diagnostic getters anywhere in a failure's body are not run; the failure keeps its status, and a code behind a getter decides nothing.
  const getters = {
    body: () => ({ status: 400, get body() { tick('body'); return { error: timeout }; } }),
    error: () => ({ status: 400, body: { get error() { tick('error'); return timeout; } } }),
    message: () => ({ status: 400, body: { error: { get code() { tick('code'); return timeout.code; }, get message() { tick('message'); return timeout.message; } } } }),
  };
  for (const [label, answer] of Object.entries(getters)) {
    const meta = await settle(() => readAccount({ get: async () => answer() }));
    assert.equal(meta.error.statusCode, 400, `metadata ${label}`);
    assert.equal(meta.error.message, 'could not read the table account (HTTP 400)', `metadata ${label}`);
    assert.equal(judgeFailure(meta.error).never, true, `metadata ${label}`);
    const paged = await settle(() => readRoles({ get: async () => answer() }));
    assert.equal(paged.error.statusCode, 400, `paged ${label}`);
    assert.doesNotMatch(paged.error.message, /SQL timeout/, `paged ${label}`);
    assert.equal(judgeFailure(paged.error).never, true, `paged ${label}`);
  }
  assert.deepEqual(count, {}, 'no diagnostic getter run');
});

test('a 2xx answer with no own record body, no own list or an unreadable length is refused without a getter or iterator call; an empty last page is an empty answer', async () => {
  const { count, tick } = counter();
  const unreadableLength = new Proxy(quiet([role(1)], tick), { getOwnPropertyDescriptor(t, key) { if (key === 'length') throw new Error('no length'); return Reflect.getOwnPropertyDescriptor(t, key); } });
  const bodies = {
    'body absent': { status: 200 },
    'body accessor': { status: 200, get body() { tick('body'); return { value: [role(1)], MetadataId: TABLE_ID }; } },
    'body null': { status: 200, body: null },
    'body text': { status: 200, body: 'text' },
    'body list': { status: 200, body: quiet([role(1)], tick) },
    'body inherited': Object.assign(Object.create({ body: { value: [role(1)], MetadataId: TABLE_ID } }), { status: 200 }),
  };
  const pages = {
    'value absent': { status: 200, body: {} },
    'value record': { status: 200, body: { value: {} } },
    'value text': { status: 200, body: { value: 'x' } },
    'value accessor': { status: 200, body: { get value() { tick('value'); return [role(1)]; } } },
    'value inherited': { status: 200, body: Object.create({ value: [role(1)] }) },
    'length unreadable': { status: 200, body: { value: unreadableLength } },
  };
  for (const [label, envelope] of Object.entries({ ...bodies, ...pages })) {
    refusedAs(await settle(() => readRoles(rawClient({ [ASSOCIATION]: envelope }, [], ['get']))), 'READ_ANSWER_MALFORMED', `paged ${label}`);
  }
  for (const [label, envelope] of Object.entries(bodies)) {
    refusedAs(await settle(() => readAccount(rawClient({ [TABLE_PATH]: envelope }, [], ['get']))), 'READ_ANSWER_MALFORMED', `metadata ${label}`);
  }
  assert.deepEqual(count, {}, 'no getter or iterator called');
  const sends = [];
  assert.deepEqual((await settle(() => readRoles(rawClient({ [ASSOCIATION]: page([]) }, sends)))).value, [], 'an empty page with no continuation');
  assert.equal(sends.length, 1);
});

test('a page\'s rows are read by index as own data: its own iterator is never called, and a hole, an inherited slot or an accessor slot is no row', async () => {
  const { count, tick } = counter();
  const throwing = [role(1)];
  Object.defineProperty(throwing, Symbol.iterator, { value() { tick('iterator'); throw new Error('iterated'); } });
  for (const [label, rows] of [['iterator throws', throwing], ['iterator yields nothing', quiet([role(1)], tick)]]) {
    const out = await settle(() => readRoles(rawClient({ [ASSOCIATION]: page(rows) }, [])));
    assert.deepEqual(out.value, [role(1)], label);
  }
  const hole = quiet(new Array(1), tick);
  const holeThenRow = quiet([, role(1)], tick); // eslint-disable-line no-sparse-arrays
  const inherited = [];
  inherited.length = 1;
  Object.setPrototypeOf(inherited, Object.create(Array.prototype, { 0: { value: role(1), enumerable: true } }));
  const accessor = quiet([], tick);
  Object.defineProperty(accessor, '0', { get() { tick('slot'); return role(1); }, enumerable: true });
  for (const [label, rows] of Object.entries({ hole, holeThenRow, inherited, accessor })) {
    refusedAs(await settle(() => readRoles(rawClient({ [ASSOCIATION]: page(rows) }, []))), 'READ_ID_MISSING', label);
  }
  assert.deepEqual(count, {}, 'no iterator or slot getter called');
});

test('a continuation is followed exactly as given; a malformed, accessor or repeated one fails the paging with no getter run, no shortened answer and no extra request', async () => {
  const cookie = `${ORIGIN}/api/data/v9.2/appmodules(${APP_ID})/appmoduleroles_association?$select=roleid&$skiptoken=%3Ccookie%20pagenumber=%222%22%20/%3E`;
  // A parser would write this one otherwise (a lower-case scheme and host, no default port, no dot segment, upper-case escapes): it
  // is sent as the service wrote it, never as parsed.
  const shouting = `HTTPS://CONTOSO.crm.dynamics.com:443/api/data/v9.2/./appmodules(${APP_ID})/appmoduleroles_association?$select=roleid&$skiptoken=%3cA%2Fb%3E`;
  // The port is spelled as the service spelled it - a leading zero, the default written out, none after the colon - and the host in
  // any case: the parser reads each one, and the link is sent as written, never as parsed.
  const spelled = [
    ['a port with a leading zero', LINK(2).replace(ORIGIN, `${ORIGIN}:08443`)],
    ['the default port written out', LINK(2).replace(ORIGIN, `${ORIGIN}:443`)],
    ['a colon with no port', LINK(2).replace(ORIGIN, `${ORIGIN}:`)],
    ['an upper-case host', LINK(2).replace(ORIGIN, ORIGIN.toUpperCase())],
  ];
  for (const [label, link] of [['absolute', cookie], ['absolute, its case, port, dot segment and escapes as given', shouting], ['absolute, a port of its own', LINK(2).replace(ORIGIN, `${ORIGIN}:8443`)], ...spelled]) {
    const sends = [];
    const out = await settle(() => readRoles(rawClient({ [ASSOCIATION]: page([role(1)], link), [link]: page([role(2)]) }, sends)));
    assert.equal(out.value.length, 2, label);
    assert.deepEqual(sends, [['get', ASSOCIATION], ['getAbsolute', link]], `${label}: exactly as given`);
  }
  const { count, tick } = counter();
  // A link is an absolute http or https URL with a host, written with no white space and no control character: a blank one is no
  // link, a padded one is not the link as the service wrote it, and one with no host, no scheme or another scheme, or a reference
  // relative to the page, names no page of the service.
  const tail = `/api/data/v9.2/appmodules(${APP_ID})/appmoduleroles_association?$select=roleid&$skiptoken=p2`;
  const malformed = {
    empty: '', number: 5, null: null, record: {}, undefined,
    spaces: '   ', tab: '\t', newline: '\n', 'no-break space': '\u00a0', 'byte order mark': '\ufeff',
    'padded before': ` ${LINK(2)}`, 'padded after': `${LINK(2)}\r\n`, 'a control character inside': `${LINK(2)}\u0000`,
    'no host': 'https://', 'no host, http': 'http://', 'no host, a query': 'https://?$skiptoken=p2',
    'no scheme': `contoso.crm.dynamics.com${tail}`, 'another scheme': `ftp://contoso.crm.dynamics.com${tail}`,
    'a script': 'javascript:void(0)', 'relative to the page': `/appmodules(${APP_ID})/appmoduleroles_association?$select=roleid&$skiptoken=p2`,
    'relative to the scheme': `//contoso.crm.dynamics.com${tail}`, 'a bare word': 'next',
    // A parser finds a host in these, but not one the link spells as its authority: no link the service writes.
    'a host after a third slash': `https:///contoso.crm.dynamics.com${tail}`, 'a host with no slashes': `https:contoso.crm.dynamics.com${tail}`,
    'a host behind a backslash': `https:\\\\contoso.crm.dynamics.com${tail}`, 'a user before the host': `https://maker@contoso.crm.dynamics.com${tail}`,
    // A host or port the engine's parser does not read as one: a bracketed IPv6 address (outside its grammar), a port past 65535.
    'a bracketed IPv6 host': `https://[::1]:8443${tail}`, 'a port out of range': `${ORIGIN}:99999${tail}`,
  };
  const shapes = Object.fromEntries(Object.entries(malformed).map(([label, link]) => [label, { status: 200, body: { value: [role(1)], '@odata.nextLink': link } }]));
  shapes.accessor = { status: 200, body: { value: [role(1)], get '@odata.nextLink'() { tick('link'); return LINK(2); } } };
  for (const [label, envelope] of Object.entries(shapes)) {
    const sends = [];
    // Whatever the link names answers an empty last page, so a link taken as given would end the read as a shorter success.
    const next = Object.getOwnPropertyDescriptor(envelope.body, '@odata.nextLink');
    const answers = { [ASSOCIATION]: envelope, [LINK(2)]: page([]) };
    if (next && 'value' in next && typeof next.value === 'string') answers[next.value] = page([]);
    refusedAs(await settle(() => readRoles(rawClient(answers, sends))), 'READ_ANSWER_MALFORMED', `link ${label}`);
    assert.equal(sends.length, 1, `link ${label}: no further request`);
  }
  assert.deepEqual(count, {}, 'no continuation getter run');
  // A page that links back to page one names it by the relative path it was asked by, which is no link: refused before it is sent.
  for (const [label, answers, requests, refusal] of [
    ['back to page two', { [ASSOCIATION]: page([role(1)], LINK(2)), [LINK(2)]: page([role(2)], LINK(2)) }, 2, /repeated @odata\.nextLink/],
    ['back to page one', { [ASSOCIATION]: page([role(1)], ASSOCIATION) }, 1, /the page's continuation is not a link/],
  ]) {
    const sends = [];
    const out = await settle(() => readRoles(rawClient(answers, sends)));
    assert.equal('value' in out, false, label);
    assert.match(out.error.message, refusal, label);
    assert.equal(sends.length, requests, `${label}: no extra request`);
  }
});

test('a bad id on page one waits for page two: a failing page two wins, a rejected one as its own error, and an id repeated across two pages is refused after both', async () => {
  const bad = page([{ roleid: 'not-a-guid' }], LINK(2));
  const rejected = new Error('page two failed');
  const cases = {
    'page two malformed status': { second: { status: '200', body: { value: [] } }, code: 'READ_ANSWER_MALFORMED' },
    'page two without a list': { second: { status: 200, body: { rows: [] } }, code: 'READ_ANSWER_MALFORMED' },
    'page two rejected': { second: () => Promise.reject(rejected), thrown: rejected },
  };
  for (const [label, { second, code, thrown }] of Object.entries(cases)) {
    const sends = [];
    const out = await settle(() => readRoles(rawClient({ [ASSOCIATION]: bad, [LINK(2)]: second }, sends)));
    assert.equal(sends.length, 2, `${label}: both requests`);
    if (thrown) assert.equal(out.error, thrown, label);
    else refusedAs(out, code, label);
  }
  const sends = [];
  const repeated = await settle(() => readRoles(rawClient({ [ASSOCIATION]: page([role(1)], LINK(2)), [LINK(2)]: page([{ roleid: ROLE(1).toUpperCase() }]) }, sends)));
  refusedAs(repeated, 'READ_ID_REPEATED', 'a repeat across two pages');
  assert.equal(sends.length, 2, 'after both pages');
});

test('a top-one answer is read once: the row judged is the row returned, an unreadable length is malformed and not "none", and more than one row is too many', async () => {
  const reads = {};
  const first = { appmoduleid: APP_ID };
  const shifting = new Proxy([first], {
    getOwnPropertyDescriptor(target, key) {
      reads[key] = (reads[key] || 0) + 1;
      if (key === '0' && reads[key] > 1) return { value: { appmoduleid: GUID('e', 9) }, writable: true, enumerable: true, configurable: true };
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
  });
  const out = await settle(() => readApp({ queryRecords: async () => shifting }));
  assert.equal(out.value, first, 'the exact row judged');
  assert.equal(reads.length, 1);
  assert.equal(reads[0], 1);
  const unreadable = new Proxy([first], { getOwnPropertyDescriptor(t, key) { if (key === 'length') throw new Error('no length'); return Reflect.getOwnPropertyDescriptor(t, key); } });
  refusedAs(await settle(() => readApp({ queryRecords: async () => unreadable })), 'READ_ANSWER_MALFORMED', 'unreadable length');
  refusedAs(await settle(() => readApp({ queryRecords: async () => [first, { appmoduleid: GUID('e', 2) }] })), 'READ_ANSWER_OVERSIZED', 'two rows');
  assert.equal((await settle(() => readApp({ queryRecords: async () => [] }))).value, null, 'an empty complete answer is none');
});

test('an SDK answer is judged as own data without a getter or iterator, and a valid paged answer comes back as the same untouched array', async () => {
  const { count, tick } = counter();
  const answers = {
    'not a list (record)': [{}, 'READ_ANSWER_MALFORMED'],
    'not a list (text)': ['rows', 'READ_ANSWER_MALFORMED'],
    'not a list (null)': [null, 'READ_ANSWER_MALFORMED'],
    'a number row': [quiet([5], tick), 'READ_ID_MISSING'],
    'a text row': [quiet(['row'], tick), 'READ_ID_MISSING'],
    'a null row': [quiet([null], tick), 'READ_ID_MISSING'],
    'no id': [quiet([{}], tick), 'READ_ID_MISSING'],
    'an inherited id': [quiet([Object.create({ roleid: ROLE(1), appmoduleid: APP_ID })], tick), 'READ_ID_MISSING'],
    'an accessor id': [quiet([{ get roleid() { tick('id'); return ROLE(1); }, get appmoduleid() { tick('id'); return APP_ID; } }], tick), 'READ_ID_MISSING'],
    'a braced id': [quiet([{ roleid: `{${ROLE(1)}}`, appmoduleid: `{${APP_ID}}` }], tick), 'READ_ID_MALFORMED'],
  };
  for (const [label, [answer, code]] of Object.entries(answers)) {
    refusedAs(await settle(() => readRolesByName({ queryRecords: async () => answer })), code, `paged ${label}`);
    refusedAs(await settle(() => readApp({ queryRecords: async () => answer })), code, `top-one ${label}`);
  }
  refusedAs(await settle(() => readRolesByName({ queryRecords: async () => quiet([role(1), { roleid: ROLE(1).toUpperCase() }], tick) })), 'READ_ID_REPEATED', 'a repeated id');
  assert.deepEqual(count, {}, 'no getter or iterator called');
  const rows = withHasMore(quiet([role(1), role(2)], tick), false);
  rows.note = 'kept';
  const before = Object.fromEntries(Reflect.ownKeys(rows).map((key) => [String(key), Reflect.getOwnPropertyDescriptor(rows, key)]));
  const out = await settle(() => readRolesByName({ queryRecords: async () => rows }));
  assert.equal(out.value, rows, 'the same array');
  assert.deepEqual(Object.fromEntries(Reflect.ownKeys(rows).map((key) => [String(key), Reflect.getOwnPropertyDescriptor(rows, key)])), before, 'every descriptor as it was');
  assert.equal(Object.isFrozen(rows), false);
  assert.deepEqual(count, {}, 'its iterator never called');
});

test('only an own boolean hasMore is the SDK\'s report: true is incomplete, even on an empty top-one; an inherited or accessor flag is not run; an unreadable or non-boolean flag is no proof of completeness', async () => {
  const { count, tick } = counter();
  const reads = {
    paged: { read: readRolesByName, rows: () => [role(1)] },
    'top-one': { read: readApp, rows: () => [{ appmoduleid: APP_ID }] },
    'empty top-one': { read: readApp, rows: () => [] },
  };
  for (const [kind, { read, rows }] of Object.entries(reads)) {
    refusedAs(await settle(() => read({ queryRecords: async () => withHasMore(rows(), true) })), 'READ_ANSWER_INCOMPLETE', `${kind} true`);
    for (const [label, answer] of Object.entries({
      false: () => withHasMore(rows(), false),
      absent: () => rows(),
      inherited: () => Object.setPrototypeOf(rows(), Object.create(Array.prototype, { hasMore: { value: true } })),
      'inherited accessor': () => Object.setPrototypeOf(rows(), Object.create(Array.prototype, { hasMore: { get() { tick('hasMore'); return true; } } })),
      accessor: () => Object.defineProperty(rows(), 'hasMore', { get() { tick('hasMore'); return true; } }),
    })) {
      const out = await settle(() => read({ queryRecords: async () => answer() }));
      assert.equal('value' in out, true, `${kind} ${label}: judged as usual (${out.error && out.error.message})`);
    }
    for (const [label, answer] of Object.entries({
      uninspectable: () => new Proxy(rows(), { getOwnPropertyDescriptor(t, key) { if (key === 'hasMore') throw new Error('no descriptor'); return Reflect.getOwnPropertyDescriptor(t, key); } }),
      'text true': () => withHasMore(rows(), 'true'),
      'number 0': () => withHasMore(rows(), 0),
      null: () => withHasMore(rows(), null),
    })) {
      const out = await settle(() => read({ queryRecords: async () => answer() }));
      assert.equal('value' in out, false, `${kind} ${label}: no proof of completeness`);
      assert.equal(codeOf(out), 'READ_ANSWER_MALFORMED', `${kind} ${label}`);
    }
  }
  assert.deepEqual(count, {}, 'no hasMore getter run');
});
