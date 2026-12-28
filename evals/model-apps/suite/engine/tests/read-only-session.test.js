'use strict'; // @test area=hosts layer=unit kind=behaviour
// engine/transport/read-only-session.js: the checked transport and the read-only facade an operation that declares no mutation is
// handed. Each case runs over a client double that records every call it is given, so "refused before it was sent" is a count of zero.

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createCheckedTransport, readOnlyFacade, READ_MODEL_APP_SURFACE, READ_ONLY_SESSION_WRITE_REFUSED, SESSION_CLOSED,
  READ_ONLY_SURFACE_INCOMPLETE, SESSION_SURFACE_UNAPPROVED, SESSION_RESULT_UNAPPROVED, SESSION_READ_FAILED, ARGUMENT_SHAPES,
  TEARDOWN_PLAN_SURFACE, SESSION_ARGUMENT_UNAPPROVED, MANAGED_READ_SURFACE,
} = require('../../../../../plugins/model-apps/engine/transport/read-only-session.js');
const { createReadPolicy } = require('../../../../../plugins/model-apps/engine/transport/read-policy.js');
const { withRequestScope, scopeOf } = require('../../../../../plugins/model-apps/engine/context/request-scope.js');

const ORIGIN = 'https://contoso.crm.dynamics.com';
const API = `${ORIGIN}/api/data/v9.2`;
const ID = '00000000-0000-0000-0000-0000000000a1';
const makeError = (code, message) => Object.assign(new Error(message), { code });
const policy = createReadPolicy({ origin: ORIGIN, operation: 'app.read', makeError });

function recordingClient({ extra = [] } = {}) {
  const sent = [];
  const client = {};
  for (const name of ['get', 'post', 'patch', 'delete', ...extra]) {
    client[name] = async (url, ...rest) => { sent.push({ name, url, rest }); return { status: 200, body: { value: [] } }; };
  }
  return { client, sent };
}
const checkedOver = (client) => createCheckedTransport(client, { makeError, policy });
// Arguments of the shape each member takes (ARGUMENT_SHAPES): its texts, nothing optional.
const argsOf = (name) => ARGUMENT_SHAPES[name].filter((shape) => shape === 'text').map((_, i) => (i === 0 ? 'view' : ID));

test('a read session sends an admitted GET, and refuses POST, PATCH and DELETE by name before anything is sent', async () => {
  const { client, sent } = recordingClient({ extra: ['put', 'postRaw', 'patchRaw'] });
  const checked = checkedOver(client);
  assert.equal((await checked.client.get(`${API}/appmodules?$select=name`)).status, 200);
  for (const [name, args] of [['post', [{ name: 'x' }]], ['patch', [{ name: 'x' }]], ['delete', []]]) {
    await assert.rejects(checked.client[name](`${API}/appmodules(${ID})?$filter=name eq 'Secret'`, ...args), (error) => error.code === READ_ONLY_SESSION_WRITE_REFUSED && /refused before it was sent/.test(error.message));
  }
  assert.deepEqual(sent.map((s) => s.name), ['get'], 'only the read reached the client');
  assert.deepEqual(checked.refusals().map(({ method, path }) => ({ method, path })), [
    { method: 'POST', path: `/api/data/v9.2/appmodules(${ID})` }, { method: 'PATCH', path: `/api/data/v9.2/appmodules(${ID})` }, { method: 'DELETE', path: `/api/data/v9.2/appmodules(${ID})` },
  ], 'each refusal is named by method and path, with no query (a filter can hold a value)');
  assert.deepEqual(Object.keys(checked.client).sort(), ['delete', 'get', 'patch', 'post'], 'no verb the SDK reads as a write capability');
  assert.ok(Object.isFrozen(checked.client));
});

// The HTTP client (transport/http-client.js) hangs two non-enumerable marks on the body of an answer that is not a success: the history
// of the sends that led to it and the wait its Retry-After asked. Both are for a caller that writes, and a read answered that way (a
// table's labels refused with 400, which the download reports as a warning and goes on) is otherwise plain data the session hands out.
test('an answer that is not a success reaches the reader without the client\'s marks on its body; any other symbol stays', async () => {
  const HISTORY = Symbol.for('power-platform-skills.http-send-history');
  const RETRY_AFTER = Symbol.for('power-platform-skills.http-retry-after');
  const other = Symbol('other');
  const answers = [];
  const client = {
    get: async () => {
      const body = { error: { code: '0x80040216', message: 'An unexpected error occurred.' } };
      Object.defineProperty(body, HISTORY, { value: { sends: 1, earlierAmbiguous: false }, enumerable: false });
      Object.defineProperty(body, RETRY_AFTER, { value: Object.freeze({ askedMs: 1000, notBefore: 1 }), enumerable: false });
      if (answers.length) Object.defineProperty(body, other, { value: true, enumerable: false });
      const answer = { status: 400, headers: { 'content-type': 'application/json' }, body };
      answers.push(answer);
      return answer;
    },
  };
  const checked = checkedOver(client);
  const got = await checked.client.get(`${API}/EntityDefinitions(LogicalName='account')?$select=LogicalName`);
  assert.equal(got.status, 400);
  assert.deepEqual(got.headers, { 'content-type': 'application/json' });
  assert.deepEqual(got.body, answers[0].body);
  assert.deepEqual(Reflect.ownKeys(got.body), ['error'], 'neither mark');
  assert.equal(answers[0].body[HISTORY].sends, 1, 'the client\'s own answer is not changed');
  const marked = await checked.client.get(`${API}/EntityDefinitions(LogicalName='account')?$select=LogicalName`);
  assert.deepEqual(Reflect.ownKeys(marked.body), ['error', other], 'a symbol the client did not put there is not taken off');
});

// A failure body can be a JSON array (a service that answers `["failed"]`): taken off its marks, it is still an array, as the older
// read handed it on, never an object of numbered keys.
test('an array failure body stays an array without the client\'s marks, and the client\'s own answer is not changed', async () => {
  const HISTORY = Symbol.for('power-platform-skills.http-send-history');
  let answer = null;
  const client = {
    get: async () => {
      const body = ['failed'];
      Object.defineProperty(body, HISTORY, { value: { sends: 1, earlierAmbiguous: false }, enumerable: false });
      answer = { status: 400, headers: {}, body };
      return answer;
    },
  };
  const got = await checkedOver(client).client.get(`${API}/EntityDefinitions(LogicalName='account')?$select=LogicalName`);
  assert.equal(Array.isArray(got.body), true);
  assert.deepEqual(got.body, ['failed']);
  assert.equal(Object.getPrototypeOf(got.body), Array.prototype);
  assert.deepEqual(Reflect.ownKeys(got.body), ['0', 'length']);
  assert.equal(JSON.stringify(got.body), '["failed"]');
  assert.equal(answer.body[HISTORY].sends, 1, 'the client\'s own answer is not changed');
});

test('a GET is admitted by its shape, not its verb: a GET outside the read shapes is refused before it is sent', async () => {
  const { client, sent } = recordingClient();
  const checked = checkedOver(client);
  for (const url of [`${API}/WhoAmI`, `${API}/accounts`, `${API}/$batch`, `${API}/appmodules/$count`, 'https://fabrikam.crm.dynamics.com/api/data/v9.2/appmodules']) {
    await assert.rejects(checked.client.get(url), { code: READ_ONLY_SESSION_WRITE_REFUSED }, url);
  }
  for (const header of ['X-HTTP-Method', 'x-http-method-override', 'X-Method-Override', 'X-METHOD-OVERRIDE']) {
    await assert.rejects(checked.client.get(`${API}/appmodules(${ID})`, { headers: { [header]: 'DELETE' } }), { code: READ_ONLY_SESSION_WRITE_REFUSED }, header);
  }
  await assert.rejects(checked.client.get(`${API}/appmodules`, { headers: { Authorization: 'Bearer mine' } }), { code: READ_ONLY_SESSION_WRITE_REFUSED });
  assert.equal(sent.length, 0);
});

test('what reaches the client is a frozen snapshot of what was screened: a later change to the caller\'s options changes nothing', async () => {
  const { client, sent } = recordingClient();
  const checked = checkedOver(client);
  const headers = { 'MSCRM.IncludeUnpublished': 'true' };
  const options = withRequestScope({ headers }, { session: 'app' });
  await checked.client.get(`${API}/appmodules`, options);
  headers['X-HTTP-Method'] = 'DELETE';
  options.headers = { 'X-HTTP-Method': 'PATCH' };
  const [{ rest: [handed] }] = sent;
  assert.notEqual(handed, options);
  assert.ok(Object.isFrozen(handed) && Object.isFrozen(handed.headers));
  assert.deepEqual(handed.headers, { 'MSCRM.IncludeUnpublished': 'true' });
  assert.deepEqual(scopeOf(handed), { session: 'app' }, 'the request scope is carried to the snapshot');
});

test('options that cannot be snapshot as plain data are refused: an accessor, a symbol, an option a read does not take', async () => {
  const { client, sent } = recordingClient();
  const checked = checkedOver(client);
  let reads = 0;
  const getter = {};
  Object.defineProperty(getter, 'headers', { enumerable: true, get: () => { reads += 1; return reads === 1 ? {} : { 'X-HTTP-Method': 'DELETE' }; } });
  const headerGetter = { headers: {} };
  Object.defineProperty(headerGetter.headers, 'Prefer', { enumerable: true, get: () => 'x' });
  for (const options of [getter, headerGetter, { headers: { [Symbol('x')]: 'y' } }, { [Symbol('x')]: 1 }, { method: 'PATCH' }, { body: '{}' }, { headers: { Prefer: 1 } }, 'text', []]) {
    await assert.rejects(checked.client.get(`${API}/appmodules`, options), { code: READ_ONLY_SESSION_WRITE_REFUSED });
  }
  assert.equal(reads, 0, 'an accessor is never read');
  assert.equal(sent.length, 0);
  assert.throws(() => createCheckedTransport(client, { makeError, policy, access: 'write' }), /'access' is not an option/);
  assert.throws(() => createCheckedTransport(client, { makeError, policy, readPosts: [] }), /'readPosts' is not an option/);
  assert.throws(() => createCheckedTransport(client, { makeError }), /read policy/);
});

test('a revoked transport refuses every call, and the sends under way can be waited for', async () => {
  let finish;
  const client = { get: () => new Promise((resolve) => { finish = resolve; }), post: async () => {}, patch: async () => {}, delete: async () => {} };
  const checked = checkedOver(client);
  const pending = checked.client.get(`${API}/appmodules`);
  assert.equal(checked.busy(), 1);
  checked.revoke();
  await assert.rejects(checked.client.get(`${API}/appmodules`), { code: SESSION_CLOSED });
  let settled = false;
  const waiting = checked.settled().then(() => { settled = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false, 'the send under way is still running');
  finish({ status: 200 });
  await waiting;
  await pending;
  assert.equal(checked.busy(), 0);
});

// A stand-in SDK whose members are own data properties, as the compatibility SDK's are, with the things a facade must never hand
// out beside them: writers, its lifetime, a view, its HTTP client.
function fakeSdk() {
  const calls = [];
  const httpClient = { get: async () => ({}) };
  const sdk = {
    dataverse: {
      get: async (path) => { calls.push(`get ${path}`); return { status: 200 }; },
      getAbsolute: async (url) => { calls.push(`getAbsolute ${url}`); return { status: 200 }; },
      apiUrl: (path) => `${API}${path}`,
      post: async () => { calls.push('post'); },
      postBatch: async () => { calls.push('postBatch'); },
      httpClient,
    },
    withTransport: () => sdk,
    dispose: () => {},
    initWorkspace: async () => {},
    pushArtifact: async () => { calls.push('push'); },
    httpClient,
  };
  for (const name of READ_MODEL_APP_SURFACE.members) sdk[name] = async (...args) => { calls.push(`${name} ${args[0]}`); return name; };
  return { sdk, calls, httpClient };
}

test('the facade offers exactly the approved read surface: no writer, no lifetime, no view, not a promise', async () => {
  const { sdk, calls } = fakeSdk();
  const { facade } = readOnlyFacade(sdk, { makeError });
  assert.equal(Object.getPrototypeOf(facade), null);
  assert.ok(Object.isFrozen(facade) && Object.isFrozen(facade.dataverse));
  assert.deepEqual(Object.keys(facade).sort(), [...READ_MODEL_APP_SURFACE.members, 'dataverse'].sort());
  // `chain` is the facade's own: a raw pager's declared chain over the surface's reads, no member of the SDK.
  assert.deepEqual(Object.keys(facade.dataverse).sort(), [...READ_MODEL_APP_SURFACE.dataverse, 'chain'].sort());
  for (const absent of ['then', 'dispose', 'withTransport', 'initWorkspace', 'pushArtifact', 'httpClient', 'constructor']) assert.equal(facade[absent], undefined, absent);
  for (const absent of ['post', 'postBatch', 'httpClient', 'patch', 'constructor']) assert.equal(facade.dataverse[absent], undefined, `dataverse.${absent}`);
  assert.equal(await facade.queryRecords('appmodule'), 'queryRecords');
  assert.equal(facade.dataverse.apiUrl('/x'), `${API}/x`);
  await facade.dataverse.get('/appmodules');
  assert.deepEqual(calls, ['queryRecords appmodule', 'get /appmodules']);
  assert.equal(await Promise.resolve(facade), facade, 'awaiting the facade answers the facade itself');
});

test('a declaration cannot widen the surface: any surface but the approved one is refused by name', () => {
  const { sdk } = fakeSdk();
  for (const surface of [{ members: ['queryRecords', 'pushArtifact'], dataverse: ['get', 'post'] }, { ...READ_MODEL_APP_SURFACE }, { members: [], dataverse: [] }]) {
    assert.throws(() => readOnlyFacade(sdk, { makeError, surface }), { code: SESSION_SURFACE_UNAPPROVED });
  }
});

test('the teardown preview\'s members are called only as it is measured to call them: its tables and options, and a lookup of its own app', async () => {
  const { sdk, calls } = fakeSdk();
  sdk.resolveArtifact = async (...args) => { calls.push(`resolveArtifact ${args[0]}`); return []; };
  const refusals = [];
  const { facade } = readOnlyFacade(sdk, { makeError, surface: TEARDOWN_PLAN_SURFACE, boundApp: 'contoso_App', refused: (e) => refusals.push(e.code) });
  for (const table of ['appmodule', 'appmodulecomponent', 'sitemap', 'webresource']) {
    assert.equal(await facade.queryRecords(table, { select: ['name'], filter: 'x eq 1', top: 1 }), 'queryRecords', table);
  }
  assert.equal(await facade.queryRecords('appmodule', { select: ['name'], paginate: true }), 'queryRecords');
  assert.deepEqual(await facade.resolveArtifact('app', { uniqueName: 'CONTOSO_app' }), [], 'the bound app, in any case, as Dataverse matches it');
  const before = calls.length;
  for (const [name, args, why] of [
    ['queryRecords', ['solution', { select: ['uniquename'] }], /'solution', which this operation does not read through it/],
    ['queryRecords', ['systemuser', { select: ['fullname'], top: 1 }], /'systemuser'/],
    ['queryRecords', ['appmodule', { select: ['name'], expand: 'x' }], /the option\(s\) expand, which this operation does not use/],
    ['queryRecords', ['appmodule'], /no options/],
    ['resolveArtifact', ['app', { uniqueName: 'fabrikam_app' }], /an app other than the one this run was opened for/],
    ['resolveArtifact', ['app', {}], /an app other than the one this run was opened for/],
    ['resolveArtifact', ['app'], /no options/],
    ['resolveArtifact', ['app', { uniqueName: 'contoso_app', solution: 'x' }], /the option\(s\) solution/],
    ['resolveArtifact', ['environmentVariable', { uniqueName: 'contoso_app' }], /'environmentVariable'/],
  ]) {
    await assert.rejects(facade[name](...args), (e) => e.code === SESSION_ARGUMENT_UNAPPROVED && why.test(e.message) && /nothing was read/.test(e.message), `${name} ${JSON.stringify(args)}`);
  }
  assert.equal(calls.length, before, 'nothing refused reached the SDK');
  assert.equal(refusals.length, 9, 'each refusal is the session\'s fault');
  // With no app bound there is no app it may look up.
  const unbound = readOnlyFacade(sdk, { makeError, surface: TEARDOWN_PLAN_SURFACE }).facade;
  await assert.rejects(unbound.resolveArtifact('app', { uniqueName: 'contoso_app' }), { code: SESSION_ARGUMENT_UNAPPROVED });
  // app.read's surface measures nothing: a table and an option it never names are admitted by shape alone, as before.
  const read = readOnlyFacade(sdk, { makeError }).facade;
  assert.equal(await read.queryRecords('solution', { expand: 'x' }), 'queryRecords');
  assert.equal(await read.queryRecords('solution'), 'queryRecords');
});

// Everything reachable from `root` by reading own properties, prototypes and the values of plain properties, and by calling every
// function found with no arguments (members answer promises; those are awaited) — the walk an operation could do with the facade.
async function reachable(root) {
  const seen = new Set();
  const queue = [root];
  while (queue.length) {
    const value = queue.shift();
    if (value === null || (typeof value !== 'object' && typeof value !== 'function') || seen.has(value)) continue;
    seen.add(value);
    queue.push(Object.getPrototypeOf(value));
    for (const key of Reflect.ownKeys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if ('value' in descriptor) queue.push(descriptor.value);
    }
    if (typeof value === 'function' && value !== Function.prototype && !Object.values(Object.getOwnPropertyDescriptors(Function.prototype)).some((d) => d.value === value)) {
      try { queue.push(await value()); } catch (error) { queue.push(error); }
    }
  }
  return seen;
}

test('neither the SDK nor its client can be reached through the facade, its prototypes, or what its members answer', async () => {
  const { sdk, httpClient } = fakeSdk();
  // Members that try to hand the SDK out: directly, inside data, as an accessor, as a function, as a class instance.
  class Carrier { constructor() { this.sdk = sdk; } }
  sdk.queryRecords = async () => ({ value: [{ session: sdk }] });
  sdk.fetchArtifact = async () => new Carrier();
  sdk.fetchArtifactList = async () => [() => sdk];
  sdk.getSolution = async () => Object.defineProperty({}, 'client', { enumerable: true, get: () => httpClient });
  sdk.fetchEntityMetadata = async () => sdk;
  sdk.dataverse.get = async () => ({ client: httpClient });
  sdk.dataverse.getAbsolute = async () => ({ data: new Uint8Array(2), nested: [{ ok: true }] });
  const { facade } = readOnlyFacade(sdk, { makeError });
  for (const name of ['queryRecords', 'fetchArtifact', 'fetchArtifactList', 'getSolution', 'fetchEntityMetadata']) {
    await assert.rejects(facade[name](...argsOf(name)), { code: SESSION_RESULT_UNAPPROVED }, name);
  }
  await assert.rejects(facade.dataverse.get('/x'), { code: SESSION_RESULT_UNAPPROVED });
  const data = await facade.dataverse.getAbsolute(`${API}/appmodules`);
  assert.equal(data.data.length, 2, 'bytes and nested plain data are handed over');
  const seen = await reachable(facade);
  for (const secret of [sdk, sdk.dataverse, httpClient]) assert.equal(seen.has(secret), false);
});

test('a result is an owned copy of plain data: a view\'s bytes, a page, a Proxy\'s answer are copied, and the copy is all that comes', async () => {
  const { sdk } = fakeSdk();
  const shared = new ArrayBuffer(8);
  new Uint8Array(shared).set([1, 2, 3, 4, 5, 6, 7, 8]);
  const view = new Uint8Array(shared, 2, 3);
  // A property hung on the view is not bytes: the copy is made of the viewed bytes alone, so it cannot come along.
  view.client = { secret: true };
  const page = [{ id: 1 }, { id: 2 }];
  Object.defineProperty(page, 'hasMore', { value: true, enumerable: false, writable: true, configurable: true });
  let reads = 0;
  const target = { name: 'app' };
  const proxy = new Proxy(target, { getOwnPropertyDescriptor: (t, key) => { reads += 1; return Reflect.getOwnPropertyDescriptor(t, key); } });
  sdk.dataverse.getAbsolute = async () => ({ bytes: view, nested: [{ ok: true }] });
  sdk.queryRecords = async () => page;
  sdk.getSolution = async () => proxy;
  const { facade } = readOnlyFacade(sdk, { makeError });

  const got = await facade.dataverse.getAbsolute(`${API}/appmodules`);
  assert.deepEqual([...got.bytes], [3, 4, 5], 'exactly the viewed range');
  assert.equal(Object.getPrototypeOf(got.bytes), Uint8Array.prototype);
  assert.ok(got.bytes.buffer !== shared && got.bytes.buffer.byteLength === 3, 'a buffer of its own, not the SDK\'s');
  assert.deepEqual(Reflect.ownKeys(got.bytes), ['0', '1', '2'], 'nothing but the bytes');
  view[0] = 99;
  assert.equal(got.bytes[0], 3);

  const rows = await facade.queryRecords('appmodule');
  assert.notEqual(rows, page);
  assert.deepEqual(rows, [{ id: 1 }, { id: 2 }]);
  assert.equal(rows.hasMore, true, 'the page mark is kept');
  assert.equal(Object.getOwnPropertyDescriptor(rows, 'hasMore').enumerable, false);
  page[0].id = 9;
  assert.equal(rows[0].id, 1);

  const solution = await facade.getSolution('contoso');
  assert.ok(reads > 0, 'the Proxy was read once, through its traps');
  assert.equal(Object.getPrototypeOf(solution), Object.prototype);
  assert.deepEqual(solution, { name: 'app' });
  target.name = 'changed';
  assert.equal(solution.name, 'app', 'the copy is not the Proxy');
});

test('a result that is not plain data is refused, whatever it hides behind: a Date, another typed array, a prototype, a getter, a Proxy', async () => {
  const { sdk, httpClient } = fakeSdk();
  const dated = new Date(0);
  dated.client = httpClient;
  const poisoned = Object.create({ client: httpClient });
  poisoned.name = 'app';
  // A null-prototype object made to look like a realm's Object.prototype.
  const lookalike = Object.create(null);
  function Fake() {}
  lookalike.constructor = Fake;
  Fake.prototype = lookalike;
  const subclassed = Object.setPrototypeOf([1], Object.create(Array.prototype, { client: { value: httpClient } }));
  const pageWithGetter = [1];
  Object.defineProperty(pageWithGetter, 'hasMore', { get: () => httpClient });
  const pageWithMore = [1];
  Object.defineProperty(pageWithMore, 'hasMore', { value: true });
  pageWithMore.client = httpClient;
  const throwing = new Proxy({}, { ownKeys: () => { throw Object.assign(new Error('trap'), { client: httpClient }); } });
  const cases = {
    date: dated,
    'plain date': { when: new Date(0) },
    'any other byte view': { content: new Uint16Array(2) },
    'custom prototype': poisoned,
    'look-alike prototype': Object.create(lookalike),
    'array subclass': subclassed,
    getter: Object.defineProperty({}, 'client', { enumerable: true, get: () => httpClient }),
    'page mark behind a getter': pageWithGetter,
    'page with another property': pageWithMore,
    'Proxy whose trap throws': throwing,
    undefined: { value: undefined },
    'a Map': new Map(),
  };
  for (const [label, value] of Object.entries(cases)) {
    sdk.fetchArtifact = async () => value;
    const { facade } = readOnlyFacade(sdk, { makeError });
    await assert.rejects(facade.fetchArtifact('app', ID), (error) => error.code === SESSION_RESULT_UNAPPROVED && !('cause' in error) && !('client' in error), label);
  }
});

// The HTTP client hands a Dataverse read an answer that is not a success (a 429 it stopped waiting for) as `{ status, headers, body }`,
// with its send history and Retry-After as non-enumerable registered symbols on the body. The preview reads only the status, as the
// command line's does; its surface leaves exactly those two marks out of the copy, and nothing else.
test('the teardown preview is handed a delivered failure without the HTTP client\'s two marks; any other symbol, and app.read, are refused as before', async () => {
  const { HTTP_SEND_HISTORY, HTTP_RETRY_AFTER } = require('../../../../../plugins/model-apps/engine/transport/http-client.js');
  assert.deepEqual(TEARDOWN_PLAN_SURFACE.answerMarks, [HTTP_SEND_HISTORY, HTTP_RETRY_AFTER], 'the marks are the client\'s own');
  const mark = (body, key, enumerable = false) => Object.defineProperty(body, key, { value: { sends: 6 }, enumerable });
  const delivered = (status = 429, marks = [HTTP_SEND_HISTORY, HTTP_RETRY_AFTER]) => {
    const body = { error: { code: '0x80072321', message: 'throttled' } };
    for (const key of marks) mark(body, key);
    return { status, headers: { 'retry-after': '90' }, body };
  };
  const { sdk } = fakeSdk();
  sdk.resolveArtifact = async () => ({});
  const preview = (value) => {
    sdk.dataverse.get = async () => value;
    return readOnlyFacade(sdk, { makeError, surface: TEARDOWN_PLAN_SURFACE, boundApp: 'contoso_app' }).facade.dataverse.get('/sitemaps');
  };
  const answer = delivered();
  const copy = await preview(answer);
  assert.deepEqual(copy, { status: 429, headers: { 'retry-after': '90' }, body: { error: { code: '0x80072321', message: 'throttled' } } });
  assert.deepEqual(Reflect.ownKeys(copy.body), ['error'], 'neither mark is handed on');
  assert.notEqual(copy.body, answer.body, 'a copy, not the SDK\'s object');
  assert.equal(Reflect.ownKeys(answer.body).length, 3, 'the SDK\'s answer is left as it was');
  assert.deepEqual(Reflect.ownKeys((await preview(delivered(503, [HTTP_SEND_HISTORY]))).body), ['error'], 'one mark alone');

  const refusedCases = {
    'another symbol beside the marks': (() => { const a = delivered(); mark(a.body, Symbol('client')); return a; })(),
    'a registered symbol the client does not make': delivered(429, [Symbol.for('power-platform-skills.http-other')]),
    'a mark that is enumerable': (() => { const a = delivered(429, [HTTP_RETRY_AFTER]); mark(a.body, HTTP_SEND_HISTORY, true); return a; })(),
    'a mark behind a getter': (() => { const a = delivered(429, []); Object.defineProperty(a.body, HTTP_SEND_HISTORY, { get: () => ({}) }); return a; })(),
    'a mark on a success': delivered(200),
    'a mark on an answer with no status': (() => { const a = delivered(); delete a.status; return a; })(),
    'a mark beside the body, not on it': (() => { const a = delivered(429, []); mark(a, HTTP_SEND_HISTORY); return a; })(),
    'a mark nested below the body': (() => { const a = delivered(429, []); mark(a.body.error, HTTP_SEND_HISTORY); return a; })(),
    'a getter elsewhere in the answer': (() => { const a = delivered(); Object.defineProperty(a, 'client', { enumerable: true, get: () => ({}) }); return a; })(),
  };
  for (const [label, value] of Object.entries(refusedCases)) {
    await assert.rejects(preview(value), { code: SESSION_RESULT_UNAPPROVED }, label);
  }
  // app.read's surface declares no marks: the same delivered failure is refused there exactly as before.
  sdk.dataverse.get = async () => delivered();
  await assert.rejects(readOnlyFacade(sdk, { makeError }).facade.dataverse.get('/x'), { code: SESSION_RESULT_UNAPPROVED });
});

// Leaving the marks out is the preview's own setting, and it covers one thing: a raw GET's delivered HTTP failure.
test('only a surface\'s own settings count: a value planted on Object.prototype gives app.read neither marks to leave out nor argument rules', async () => {
  const { HTTP_SEND_HISTORY, HTTP_RETRY_AFTER } = require('../../../../../plugins/model-apps/engine/transport/http-client.js');
  const body = Object.defineProperty({ error: {} }, HTTP_SEND_HISTORY, { value: { sends: 6 } });
  const { sdk } = fakeSdk();
  sdk.dataverse.get = async () => ({ status: 429, headers: {}, body });
  const planted = { answerMarks: [HTTP_SEND_HISTORY, HTTP_RETRY_AFTER], calledWith: { getSolution: { text: [], options: [] } } };
  try {
    Object.assign(Object.prototype, planted);
    const { facade } = readOnlyFacade(sdk, { makeError });
    await assert.rejects(facade.dataverse.get('/x'), { code: SESSION_RESULT_UNAPPROVED }, 'the marked 429 is refused as it was before the preview');
    assert.equal(await facade.getSolution('contoso'), 'getSolution', 'no argument rule app.read never declared');
  } finally {
    for (const key of Object.keys(planted)) delete Object.prototype[key];
  }
});

test('marks are left out of a raw GET\'s HTTP failure only: a member\'s marked failure, and a status that is no HTTP failure, are refused', async () => {
  const { HTTP_SEND_HISTORY } = require('../../../../../plugins/model-apps/engine/transport/http-client.js');
  const delivered = (status) => ({ status, headers: {}, body: Object.defineProperty({ error: {} }, HTTP_SEND_HISTORY, { value: { sends: 6 } }) });
  const { sdk } = fakeSdk();
  const open = () => readOnlyFacade(sdk, { makeError, surface: TEARDOWN_PLAN_SURFACE, boundApp: 'contoso_app' }).facade;
  // queryRecords hands its rows to the manifest reader: a failure envelope seen there as data would read as "no rows".
  sdk.queryRecords = async () => delivered(429);
  sdk.resolveArtifact = async () => delivered(503);
  await assert.rejects(open().queryRecords('appmodule', { top: 1 }), { code: SESSION_RESULT_UNAPPROVED }, 'queryRecords');
  await assert.rejects(open().resolveArtifact('app', { uniqueName: 'contoso_app' }), { code: SESSION_RESULT_UNAPPROVED }, 'resolveArtifact');
  sdk.dataverse.getAbsolute = async () => delivered(429);
  assert.equal((await open().dataverse.getAbsolute(`${API}/sitemaps`)).status, 429, 'a next link\'s read is a raw GET too');
  sdk.dataverse.get = async () => delivered(429);
  assert.equal((await open().dataverse.chain().get('/sitemaps')).status, 429, 'and so is a pager\'s declared chain');
  for (const status of [NaN, 429.5, Infinity, 204, 99, 600, -429]) {
    sdk.dataverse.get = async () => delivered(status);
    await assert.rejects(open().dataverse.get('/sitemaps'), { code: SESSION_RESULT_UNAPPROVED }, String(status));
  }
  // Read once: an answer whose status reads 429 to the check and 200 afterwards is handed on as the 429 the check saw.
  let reads = 0;
  const shifting = new Proxy(delivered(429), {
    getOwnPropertyDescriptor(target, key) {
      const descriptor = Reflect.getOwnPropertyDescriptor(target, key);
      if (key === 'status') { reads += 1; if (reads > 1) descriptor.value = 200; }
      return descriptor;
    },
  });
  sdk.dataverse.get = async () => shifting;
  assert.equal((await open().dataverse.get('/sitemaps')).status, 429);
  assert.equal(reads, 1, 'the status was read once');
  // Read once whatever the outcome: an answer that does not qualify is handed on as the snapshot taken, never read a second time, so
  // one that changes after the check (to a 200 with a plain body) is judged as first seen. `symbols` are the first body's.
  const changing = (status, symbols) => {
    const body = { error: {} };
    for (const symbol of symbols) Object.defineProperty(body, symbol, { value: { sends: 6 } });
    const reads = { status: 0, body: 0 };
    const answer = new Proxy({ status, headers: {}, body }, {
      getOwnPropertyDescriptor(target, key) {
        const descriptor = Reflect.getOwnPropertyDescriptor(target, key);
        if (Object.hasOwn(reads, key) && (reads[key] += 1) > 1) descriptor.value = key === 'status' ? 200 : { error: {} };
        return descriptor;
      },
    });
    return { answer, reads };
  };
  for (const [label, status, symbols] of [['a marked 204', 204, [HTTP_SEND_HISTORY]], ['a 429 with a symbol the client does not make', 429, [HTTP_SEND_HISTORY, Symbol('client')]]]) {
    const probe = changing(status, symbols);
    sdk.dataverse.get = async () => probe.answer;
    await assert.rejects(open().dataverse.get('/sitemaps'), { code: SESSION_RESULT_UNAPPROVED }, label);
    assert.deepEqual(probe.reads, { status: 1, body: 1 }, `${label}: its status and body were each read once`);
  }
  const unmarked = changing(429, []);
  sdk.dataverse.get = async () => unmarked.answer;
  const handed = await open().dataverse.get('/sitemaps');
  assert.equal(handed.status, 429, 'an unmarked 429 is handed on as the 429 first read');
  assert.deepEqual(Reflect.ownKeys(handed.body), ['error']);
  assert.deepEqual(unmarked.reads, { status: 1, body: 1 }, 'its status and body were each read once');
});

test('a failed read is handed over as an error made by the session: its code, message and primitive fields, nothing it carried', async () => {
  const { sdk, httpClient } = fakeSdk();
  const failure = Object.assign(new Error('Not found'), { code: 'DATAVERSE_NOT_FOUND', status: 404, cause: sdk, response: { client: httpClient } });
  Object.defineProperty(failure, 'secret', { enumerable: true, get: () => httpClient });
  sdk.getSolution = async () => { throw failure; };
  sdk.fetchArtifact = async () => { throw new Proxy({}, { getOwnPropertyDescriptor: () => { throw new Error('trap'); } }); };
  sdk.fetchArtifactList = () => { throw 'a plain text failure'; };
  const { facade } = readOnlyFacade(sdk, { makeError });
  const error = await facade.getSolution('contoso').then(() => null, (e) => e);
  assert.notEqual(error, failure);
  assert.equal(error.code, 'DATAVERSE_NOT_FOUND');
  assert.equal(error.message, 'Not found');
  assert.equal(error.status, 404);
  for (const key of ['cause', 'response', 'secret']) assert.equal(key in error, false, key);
  await assert.rejects(facade.fetchArtifact('app', ID), { code: SESSION_READ_FAILED });
  await assert.rejects(facade.fetchArtifactList('genPage'), { code: SESSION_READ_FAILED, message: 'a plain text failure' });
  const seen = await reachable(facade);
  for (const secret of [sdk, sdk.dataverse, httpClient]) assert.equal(seen.has(secret), false);
});

test('a synchronous failure is handed over as an error made by the session, from every member, URL building included', async () => {
  const { sdk, httpClient } = fakeSdk();
  const failure = () => Object.assign(new Error('bad path'), { code: 'BAD_PATH', client: httpClient, cause: sdk });
  sdk.dataverse.apiUrl = () => { throw failure(); };
  sdk.getSolution = () => { throw failure(); };
  sdk.dataverse.get = () => { throw failure(); };
  const { facade } = readOnlyFacade(sdk, { makeError });
  const thrown = (() => { try { facade.dataverse.apiUrl('/x'); return null; } catch (error) { return error; } })();
  assert.ok(thrown, 'apiUrl failed');
  for (const error of [thrown, await facade.getSolution('contoso').catch((e) => e), await facade.dataverse.get('/x').catch((e) => e)]) {
    assert.deepEqual([error.code, error.message, 'client' in error, 'cause' in error], ['BAD_PATH', 'bad path', false, false]);
  }
});

test('nothing the SDK answered is assimilated as a promise: its \'then\' is never read, never called, and the answer is refused', async () => {
  const { sdk } = fakeSdk();
  const ran = [];
  const thenGetter = Object.defineProperty({}, 'then', { enumerable: true, get() { ran.push('getter'); return undefined; } });
  const thenable = { then(resolve) { ran.push('then'); resolve({ secret: sdk }); } };
  const resolvesToThenable = { then(resolve) { ran.push('outer'); resolve(thenable); } };
  sdk.getSolution = () => thenGetter;
  sdk.fetchArtifact = () => thenable;
  sdk.dataverse.get = () => resolvesToThenable;
  // A real promise carrying its own `then`: not waited on, since waiting would read it.
  sdk.fetchArtifactList = () => Object.defineProperty(Promise.resolve({}), 'then', { get() { ran.push('own then'); return undefined; } });
  const { facade } = readOnlyFacade(sdk, { makeError });
  for (const call of [() => facade.getSolution('contoso'), () => facade.fetchArtifact('app', ID), () => facade.fetchArtifactList('genPage'), () => facade.dataverse.get('/x')]) {
    await assert.rejects(call(), { code: SESSION_RESULT_UNAPPROVED });
  }
  // (A native promise the SDK settles is the SDK's own: whatever it resolved was assimilated by the SDK, before the session saw it.)
  assert.deepEqual(ran, []);
});

test('the facade binds the SDK\'s own members when it is made: never an inherited one, never a getter, never a later swap', async () => {
  const { sdk, calls } = fakeSdk();
  const { facade } = readOnlyFacade(sdk, { makeError });
  sdk.queryRecords = async () => { calls.push('swapped'); };
  await facade.queryRecords('x');
  assert.deepEqual(calls, ['queryRecords x']);
  const lacking = fakeSdk().sdk;
  delete lacking.getSolution;
  assert.throws(() => readOnlyFacade(lacking, { makeError }), (error) => error.code === READ_ONLY_SURFACE_INCOMPLETE && /getSolution/.test(error.message));
  const inherited = fakeSdk().sdk;
  const child = Object.create(inherited);
  for (const name of Object.keys(inherited)) if (name !== 'getSolution') child[name] = inherited[name];
  assert.throws(() => readOnlyFacade(child, { makeError }), /getSolution/);
  const getter = fakeSdk().sdk;
  let read = 0;
  Object.defineProperty(getter, 'getSolution', { get: () => { read += 1; return async () => 'x'; } });
  assert.throws(() => readOnlyFacade(getter, { makeError }), /getSolution/);
  assert.equal(read, 0);
  const noAbsolute = fakeSdk().sdk;
  delete noAbsolute.dataverse.getAbsolute;
  assert.throws(() => readOnlyFacade(noAbsolute, { makeError }), /dataverse\.getAbsolute/);
});

test('a revoked facade refuses every member, URL building included, and its calls under way can be waited for', async () => {
  const { sdk } = fakeSdk();
  let finish;
  sdk.fetchArtifact = () => new Promise((resolve) => { finish = resolve; });
  const made = readOnlyFacade(sdk, { makeError });
  const pending = made.facade.fetchArtifact('app', '1');
  assert.equal(made.busy(), 1);
  made.revoke();
  await assert.rejects(made.facade.queryRecords('x'), { code: SESSION_CLOSED });
  await assert.rejects(made.facade.dataverse.get('/x'), { code: SESSION_CLOSED });
  assert.throws(() => made.facade.dataverse.apiUrl('/x'), { code: SESSION_CLOSED });
  finish('app');
  await made.settled();
  assert.equal(await pending, 'app');
  assert.equal(made.busy(), 0);
});

// THE REALM RULE, AT THE FACADE ITSELF, with no bridge in the way: an object, an array or bytes made in another realm (a vm context
// standing for an SDK no host marshalled) and handed straight back by a member is refused before any of it is read; the same data
// made in this realm is copied. The general clone still copies the foreign value (support/clone.js is unchanged for its other users).
test('a live value of another realm handed straight to the facade is refused, with no bridge in the way; the same data of this realm is copied', async () => {
  const vm = require('node:vm');
  const { clonePlain } = require('../../../../../plugins/model-apps/engine/support/clone.js');
  const other = vm.createContext({});
  const foreign = (source) => vm.runInContext(`(${source})`, other);
  const cases = [
    ['an object', '{ logicalName: "account", rows: [1, 2] }'],
    ['an array', '[{ id: 1 }]'],
    ['bytes', 'new Uint8Array([1, 2])'],
    ['a page with its mark', '(() => { const a = [{ id: 1 }]; Object.defineProperty(a, "hasMore", { value: false, writable: true }); return a; })()'],
  ];
  for (const [what, source] of cases) {
    const value = foreign(source);
    const { sdk } = fakeSdk();
    sdk.queryRecords = async () => value;
    sdk.fetchArtifact = async () => ({ nested: value });
    const { facade } = readOnlyFacade(sdk, { makeError });
    await assert.rejects(facade.queryRecords('account'), { code: SESSION_RESULT_UNAPPROVED }, what);
    await assert.rejects(facade.fetchArtifact('view', ID), { code: SESSION_RESULT_UNAPPROVED }, `${what}, nested in this realm's object`);
    if (!Object.hasOwn(value, 'hasMore')) assert.doesNotThrow(() => clonePlain(value), `the general clone still copies ${what}`);
  }
  const { sdk } = fakeSdk();
  sdk.queryRecords = async () => ({ logicalName: 'account', rows: [1, 2], data: new Uint8Array([1]) });
  const { facade } = readOnlyFacade(sdk, { makeError });
  assert.deepEqual(await facade.queryRecords('account'), { logicalName: 'account', rows: [1, 2], data: new Uint8Array([1]) });
});

// What a member is called with is admitted per member, never forwarded as it came: text where it takes text, options as an owned,
// frozen copy of this realm's plain data, and nothing more. A refused call reaches no SDK member.
test('each member is called only with the argument shapes it takes: a frozen own copy of the options, nothing more, nothing foreign', async () => {
  const vm = require('node:vm');
  const { sdk } = fakeSdk();
  const seen = [];
  for (const name of READ_MODEL_APP_SURFACE.members) sdk[name] = async (...args) => { seen.push([name, args]); return null; };
  sdk.dataverse.get = async (...args) => { seen.push(['get', args]); return null; };
  const { facade } = readOnlyFacade(sdk, { makeError });
  const options = { select: ['name'], filter: "name eq 'x'", top: 1 };
  await facade.queryRecords('appmodule', options);
  const [[, [set, handed]]] = seen;
  assert.equal(set, 'appmodule');
  assert.deepEqual(handed, options);
  assert.notEqual(handed, options, 'the SDK is handed the engine\'s copy, not the caller\'s object');
  assert.ok(Object.isFrozen(handed) && Object.isFrozen(handed.select));
  await facade.fetchArtifactList('genPage');
  assert.deepEqual(seen[1], ['fetchArtifactList', ['genPage']], 'an optional argument not given is not invented');
  const refused = [
    () => facade.queryRecords('appmodule', options, 'extra'),
    () => facade.queryRecords(),
    () => facade.queryRecords({ toString: () => 'appmodule' }),
    () => facade.fetchArtifact('view', ID, { overwrite: () => true }),
    () => facade.fetchArtifact('view', ID, [true]),
    () => facade.queryRecords('appmodule', vm.runInContext('({ top: 1 })', vm.createContext({}))),
    () => facade.queryRecords('appmodule', Object.defineProperty({}, 'top', { enumerable: true, get: () => 1 })),
    () => facade.dataverse.get('/x', { headers: {} }, 'extra'),
    () => facade.getSolution('a', 'b'),
  ];
  for (const call of refused) await assert.rejects(call(), { code: 'SESSION_ARGUMENT_UNAPPROVED' }, call.toString());
  assert.throws(() => facade.dataverse.apiUrl('/x', 'extra'), { code: 'SESSION_ARGUMENT_UNAPPROVED' });
  assert.equal(seen.length, 2, 'no refused call reached the SDK');
});

// A managed restore's session adds two members to app.read's: the workspace copy of a declaration it fetched (getArtifact) and a
// table's privileges (getEntityPrivileges, a persona's role proof). Each takes only its texts and answers only plain data.
test('an optional read is refused what is no plain data without a getter of it run, and is not the session\'s fault; where none can be promised there is no chain for one', async () => {
  let ran = 0;
  const answer = { status: 200, body: undefined };
  Object.defineProperty(answer, 'headers', { enumerable: true, get() { ran += 1; return {}; } });
  const sdk = { fetchArtifact() {}, fetchArtifactList() {}, fetchEntityMetadata() {}, getSolution() {}, queryRecords() {}, dataverse: { apiUrl: (path) => path, get: async () => answer, getAbsolute: async () => answer } };
  const facadeOver = (optional) => {
    const faults = [];
    const opened = [];
    const calls = { optional, open: (once) => { opened.push(once); return { sdk, end() {} }; } };
    return { faults, opened, dataverse: readOnlyFacade(sdk, { makeError, calls, refused: (error) => { faults.push(error.code); } }).facade.dataverse };
  };
  const over = facadeOver(true);
  await assert.rejects(over.dataverse.chain({ optional: true }).get('/x'), { code: SESSION_RESULT_UNAPPROVED });
  assert.deepEqual([ran, over.faults, over.opened], [0, [], [true]]);
  await assert.rejects(over.dataverse.chain().get('/x'), { code: SESSION_RESULT_UNAPPROVED });
  assert.deepEqual([ran, over.faults, over.opened], [0, [SESSION_RESULT_UNAPPROVED], [true, false]]);
  assert.equal(facadeOver(false).dataverse.chain({ optional: true }), null);
  assert.equal(readOnlyFacade(sdk, { makeError }).facade.dataverse.chain({ optional: true }), null);
});

test('a managed restore\'s surface adds getArtifact and getEntityPrivileges, called with their texts alone and answering plain data; app.read\'s has neither', async () => {
  const PRIVILEGES = [{ privilegeId: ID, name: 'prvReadcontoso_item', privilegeType: 1 }];
  const made = (answers) => {
    const { sdk } = fakeSdk();
    const seen = [];
    sdk.getArtifact = async (...args) => { seen.push(['getArtifact', args]); return answers.getArtifact(...args); };
    sdk.getEntityPrivileges = async (...args) => { seen.push(['getEntityPrivileges', args]); return answers.getEntityPrivileges(...args); };
    return { sdk, seen };
  };
  const { sdk, seen } = made({ getArtifact: (kind, id) => ({ kind, id, text: '<x/>' }), getEntityPrivileges: () => PRIVILEGES });
  const plain = readOnlyFacade(sdk, { makeError }).facade;
  assert.equal(plain.getArtifact, undefined);
  assert.equal(plain.getEntityPrivileges, undefined);
  const { facade } = readOnlyFacade(sdk, { makeError, surface: MANAGED_READ_SURFACE });
  assert.deepEqual(Object.keys(facade).sort(), [...READ_MODEL_APP_SURFACE.members, 'getArtifact', 'getEntityPrivileges', 'dataverse'].sort());
  assert.deepEqual(await facade.getArtifact('view', ID), { kind: 'view', id: ID, text: '<x/>' });
  const privileges = await facade.getEntityPrivileges('contoso_item');
  assert.deepEqual(privileges, PRIVILEGES);
  assert.notEqual(privileges, PRIVILEGES, 'an owned copy of the answer');
  assert.deepEqual(seen, [['getArtifact', ['view', ID]], ['getEntityPrivileges', ['contoso_item']]]);
  for (const call of [
    () => facade.getArtifact('view'),
    () => facade.getArtifact('view', ID, { overwrite: true }),
    () => facade.getArtifact('view', 7),
    () => facade.getEntityPrivileges(),
    () => facade.getEntityPrivileges('contoso_item', 'extra'),
    () => facade.getEntityPrivileges({ toString: () => 'contoso_item' }),
  ]) await assert.rejects(call(), { code: SESSION_ARGUMENT_UNAPPROVED }, call.toString());
  assert.equal(seen.length, 2, 'no refused call reached the SDK');
  // An answer that is not plain data is refused, the SDK itself included.
  for (const [label, answer] of [['a Date', () => new Date(0)], ['the SDK', null], ['an instance', () => new (class Row {})()]]) {
    const double = made({ getArtifact: () => (answer ? answer() : double.sdk), getEntityPrivileges: () => [answer ? answer() : double.sdk] });
    const managed = readOnlyFacade(double.sdk, { makeError, surface: MANAGED_READ_SURFACE }).facade;
    await assert.rejects(managed.getArtifact('view', ID), { code: SESSION_RESULT_UNAPPROVED }, `getArtifact: ${label}`);
    await assert.rejects(managed.getEntityPrivileges('contoso_item'), { code: SESSION_RESULT_UNAPPROVED }, `getEntityPrivileges: ${label}`);
  }
});