'use strict'; // @test area=engine-core layer=root kind=behaviour
// The bare-V8 write harness (helpers/hosted-write-host.js) end to end: the engine's write root, running in a bare V8 context
// over in-memory ports, sends one create, one update and one create whose answer is lost after the server applied it — and
// the run is judged from what a hosted proof can see: the answers, the dispatch records and what the server holds. Hosting has the
// build 'later' and every write closed (engine/tests/hosted-scope.test.js), so each proof here names the operation it turns on.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHostedWriteHost } = require('./helpers/hosted-write-host.js');

test('hosted write: a create, an update and a create whose answer was lost run on bare V8 — the lost one is marked possibly applied, and its dispatch is on record', async () => {
  const host = createHostedWriteHost({ operation: 'app.build', profileOverride: 'app.build' });
  const dv = host.views.dataverse;

  const account = host.verbs.create('accounts', { body: { name: 'Contoso' } });
  const created = await dv.post(host.url('accounts'), { name: 'Contoso' });
  assert.equal(created.status, 204);
  assert.equal(created.headers['odata-entityid'], host.url(`accounts(${account})`));
  const etag = created.headers.etag;

  host.verbs.update('accounts', account, { ifMatch: etag, body: { name: 'Contoso Ltd' } });
  const updated = await dv.patch(host.url(`accounts(${account})`), { name: 'Contoso Ltd' }, { headers: { 'If-Match': etag } });
  assert.equal(updated.status, 204);

  // A form create (a row create the engine sends once): the server applies it and the connection resets before any answer.
  const form = host.verbs.create('systemforms', { answer: 'drop' });
  const lost = await dv.post(host.url('systemforms'), { formid: form, name: 'Main' }).then(() => null, (error) => error);
  assert.ok(lost instanceof Error, 'the error the realm made, handed to the test as a copy of this realm');
  assert.equal(lost[host.marks.CREATE_ANSWER_LOST], true, 'the engine reads a lost create answer as possibly applied, never as failed');

  const judged = await host.end();
  assert.equal(judged.status, 'ok');
  assert.deepEqual(judged.attempts.map((a) => `${a.method} ${a.url.replace(/^.*\/v9\.0\//, '')}`), ['POST accounts', `PATCH accounts(${account})`, 'POST systemforms']);
  assert.deepEqual(judged.dispatch, ['attempt-0001', 'attempt-0002', 'attempt-0003'], 'every hand-off is on record, the unanswered one included');
  assert.deepEqual(Object.keys(judged.held).sort(), [`accounts(${account})`, `systemforms(${form})`], 'the server holds the lost create');
  assert.equal(judged.held[`accounts(${account})`].row.name, 'Contoso Ltd');
});

test('hosted write: the host refuses an operation the hosting profile does not offer, unless the proof says it is turning it on', () => {
  assert.throws(() => createHostedWriteHost({ operation: 'app.teardown' }), /'off' in the hosting profile/);
  const host = createHostedWriteHost({ operation: 'app.teardown', profileOverride: 'app.teardown' });
  assert.deepEqual({ ...host.profile }, { name: 'hosting', operation: 'app.teardown', state: 'off' });
  return host.end();
});

test('hosted write: a refused create gets its OData error and is not applied; a throttled one is waited out on the hosted clock and sent again', async () => {
  const host = createHostedWriteHost({ operation: 'data.add', profileOverride: 'data.add' });
  const dv = host.views.dataverse;
  host.verbs.create('accounts', { answer: { refuse: { status: 400, code: '0x80040203', message: 'Invalid argument.' } } });
  const refused = await dv.post(host.url('accounts'), { name: 'x' }).then((r) => r, (e) => e);
  assert.equal(refused.status, 400);
  assert.equal(refused.body.error.code, '0x80040203');

  // Service protection: the 429 says "retry after 1 s"; the engine waits on the hosted clock (its own backoff, at least that
  // long), so the proof moves that clock until the re-send is answered — never a real wait.
  const contact = host.verbs.create('contacts', { answer: { throttle: 1 } });
  host.verbs.create('contacts', { id: contact });
  let answer = null;
  dv.post(host.url('contacts'), { lastname: 'Ito' }).then((r) => { answer = r; }, (e) => { answer = e; });
  for (let i = 0; i < 50 && host.clock.pendingTimers() === 0; i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(host.clock.pendingTimers(), 1, 'the throttled create waits on the hosted clock');
  const before = host.clock.now();
  for (let i = 0; i < 120 && answer === null; i += 1) await host.clock.advance(1000);
  assert.ok(host.clock.now() - before >= 1000, 'not re-sent before the Retry-After');
  assert.equal(answer && answer.status, 204);

  const judged = await host.end();
  assert.deepEqual(Object.keys(judged.held), [`contacts(${contact})`], 'the refused create left nothing; the throttled one landed once');
  assert.equal(judged.attempts.length, 3, 'the refused create, the throttled one, and its re-send');
});


test('hosted write: the other recorded write verbs answer as the recordings did — delete, CreateMultiple, AddSolutionComponent, PublishXml and a $batch change set', async () => {
  const host = createHostedWriteHost({ operation: 'data.add', profileOverride: 'data.add' });
  const dv = host.views.dataverse;
  const ids = host.verbs.createMultiple('contacts', { count: 2 });
  const bulk = await dv.post(host.url('contacts/Microsoft.Dynamics.CRM.CreateMultiple'), { Targets: [{}, {}] });
  assert.deepEqual([bulk.status, [...bulk.body.Ids]], [200, ids]);
  host.verbs.remove('contacts', ids[0], { ifMatch: '*' });
  assert.equal((await dv.delete(host.url(`contacts(${ids[0]})`), { headers: { 'If-Match': '*' } })).status, 204);
  const component = host.verbs.addSolutionComponent();
  assert.equal((await dv.post(host.url('AddSolutionComponent'), { ComponentId: ids[1], ComponentType: 1, SolutionUniqueName: 'Contoso', AddRequiredComponents: false })).body.id, component);
  host.verbs.publishXml();
  assert.equal((await dv.post(host.url('PublishXml'), { ParameterXml: '<importexportxml/>' })).status, 204);
  host.verbs.batch({ changes: 2 });
  const batch = await dv.post(host.url('$batch'), '--batch_x--', { headers: { 'Content-Type': 'multipart/mixed; boundary=batch_x' } });
  assert.equal(batch.status, 200);
  assert.match(String(batch.headers['content-type']), /^multipart\/mixed; boundary=batchresponse_/);
  assert.equal((String(batch.body).match(/HTTP\/1\.1 204 No Content/g) || []).length, 2);
  const judged = await host.end();
  assert.deepEqual(Object.keys(judged.held).sort(), [`contacts(${ids[1]})`, `solutioncomponents(${component})`]);
});
// ---- the realm is the hosting worker's, and nothing of Node's is reachable from it ---------------------------------------
// A probe run IN the realm, over everything a write touches (the shim's root, views, ports and transport, whose http port and
// url parse call out to the test) and the realm's global object: every object it reaches — by own property, accessor or
// prototype — is the realm's; no function's `constructor.constructor` makes code; a throw from the test arrives as the realm's
// own error; call sites (Error.prepareStackTrace) give no `this` or function of the test's; a test callback gets the realm's
// values as `this` and arguments. The global object holds the ECMAScript allow-list and the hosting worker's names, nothing
// more; Node's names read as missing; the ambient clock and randomness throw.
const PROBE = `((g) => function probe(roots, callOut, throwOut) {
  'use strict';
  const found = [];
  const seen = new Set();
  const ours = (v) => v instanceof Object || Object.getPrototypeOf(v) === null;
  const makesCode = (f) => {
    try { f.constructor.constructor('return process')(); return 'its constructor.constructor made code'; } catch (e) { return ours(e) ? null : 'a foreign error from constructor.constructor'; }
  };
  const walk = (value, at) => {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function') || seen.has(value)) return;
    seen.add(value);
    // The global object's prototype is the strict realm's trap (a proxy over a null-prototype target), so it is judged by that.
    if (!(value === g ? ours(Object.getPrototypeOf(g)) : ours(value))) { found.push(at + ': not of this realm'); return; }
    if (typeof value === 'function') { const made = makesCode(value); if (made) found.push(at + ': ' + made); }
    walk(Object.getPrototypeOf(value), at + '.__proto__');
    for (const key of Reflect.ownKeys(value)) {
      const d = Reflect.getOwnPropertyDescriptor(value, key);
      const name = at + '.' + String(key);
      if ('value' in d) walk(d.value, name); else { walk(d.get, name + '<get>'); walk(d.set, name + '<set>'); }
    }
  };
  walk(roots, 'shim');
  walk(g, 'global');
  walk(callOut, 'callOut');
  let thrown = null;
  try { throwOut(); } catch (e) { thrown = e; }
  if (!(thrown instanceof TypeError) || thrown.message !== 'from the test') found.push('a throw of the test arrived as ' + Object.prototype.toString.call(thrown));
  walk(thrown, 'thrown');
  if (typeof thrown.stack !== 'string') found.push('the stack of a crossed error is not text');
  const sites = [];
  let self = 'unset';
  let given = null;
  Error.prepareStackTrace = (e, s) => s;
  try {
    callOut(function inner() { self = this; given = arguments; for (const site of new Error('probe').stack) sites.push(site); });
  } finally {
    delete Error.prepareStackTrace;
  }
  if (sites.length < 3) found.push('the probe saw no call sites through the test');
  sites.forEach((site, i) => { walk(site, 'site' + i); walk(site.getThis(), 'site' + i + '.getThis()'); walk(site.getFunction(), 'site' + i + '.getFunction()'); });
  if (self !== undefined) walk(self, 'callback this');
  walk(given, 'callback arguments');
  const absent = [];
  for (const name of ['require', 'module', 'exports', 'Buffer', 'global', 'globalThis', 'eval', 'Function', 'setImmediate', 'setInterval', 'queueMicrotask', 'fetch', 'AbortController', 'structuredClone', 'performance', 'TextEncoder', 'TextDecoder', 'Intl', 'WebAssembly', 'SharedArrayBuffer', 'Atomics']) {
    try { void g[name]; found.push(name + ' is reachable'); } catch (e) { if (e instanceof ReferenceError) absent.push(name); else found.push(name + ': a foreign error'); }
  }
  try { void typeof require; found.push('typeof require answered'); } catch (e) { if (!(e instanceof ReferenceError)) found.push('typeof require: a foreign error'); }
  for (const [label, f] of [['Date.now()', () => Date.now()], ['new Date()', () => new Date()], ['Math.random()', () => Math.random()]]) {
    try { f(); found.push(label + ' answered'); } catch (e) { if (!(e instanceof TypeError)) found.push(label + ': a foreign error'); }
  }
  const proc = g.process;
  if (Reflect.ownKeys(proc).join() !== 'env' || !Object.isFrozen(proc) || Reflect.ownKeys(proc.env).length !== 0) found.push('process is more than a frozen empty env');
  return JSON.stringify({ found, absent, names: Reflect.ownKeys(g).filter((k) => typeof k === 'string') });
})(this)`;

test('hosted write: the realm offers the hosting worker\'s globals and no more, and nothing of Node\'s is reachable from it', () => {
  const { ALLOWED_GLOBALS } = require('./helpers/strict-realm.js');
  const { WORKER_GLOBALS } = require('./helpers/hosted-realm.js');
  const host = createHostedWriteHost({ operation: 'app.build', profileOverride: 'app.build' });
  const probe = host.hosted.realm.evaluate(PROBE, { filename: 'escape-probe.js', owner: 'driver' });
  const callOut = host.copy.toBare((fn) => fn.call({ from: 'the test' }, { when: 1 }, [2], new Uint8Array([3]), new RangeError('an argument')));
  const throwOut = host.copy.toBare(() => { throw new TypeError('from the test'); });
  const { found, absent, names } = JSON.parse(probe(host.inRealm, callOut, throwOut));
  assert.deepEqual(found, []);
  assert.equal(absent.length, 21, `every Node and missing-worker name reads as absent: ${absent.join(', ')}`);
  const extra = names.filter((name) => !ALLOWED_GLOBALS.includes(name)).sort();
  assert.deepEqual(extra, [...WORKER_GLOBALS].sort(), 'the global object holds the ECMAScript allow-list and the hosting worker\'s names, nothing more');
  const reached = host.hosted.trespass();
  assert.ok(reached.some((line) => /^clock Date\.now/.test(line)) && reached.some((line) => /^codegen /.test(line)), 'the realm recorded the probe\'s reaches');
  assert.throws(() => host.copy.toBare(new Map()), /cannot be handed to the realm/, 'a Node object the copy cannot rebuild is refused, never handed over raw');
});

test('hosted write: the realm copy keeps symbol marks, null prototypes and frozenness in both directions', () => {
  const host = createHostedWriteHost({ operation: 'app.build', profileOverride: 'app.build' });
  const mark = host.marks.CREATE_ANSWER_LOST;
  const made = host.hosted.realm.evaluate(`(function (mark) { 'use strict';
    const bare = Object.create(null); bare.kind = 'bare'; bare[mark] = true;
    const error = new TypeError('lost'); Object.defineProperty(error, mark, { value: true });
    return Object.freeze({ bare, error, echo: (value) => [Object.getPrototypeOf(value) === null, value[mark] === true, Object.isFrozen(value)] });
  })`, { filename: 'copy-probe.js', owner: 'driver' })(mark);
  const copied = host.copy.toHost(made);
  assert.equal(Object.getPrototypeOf(copied.bare), null);
  assert.equal(copied.bare[mark], true);
  assert.ok(copied.error instanceof TypeError);
  assert.equal(copied.error[mark], true, 'a non-enumerable mark crosses too');
  const handed = Object.freeze(Object.assign(Object.create(null), { [mark]: true }));
  assert.deepEqual(copied.echo(handed), [true, true, true]);
});

// ---- the server's ledger and its answers ---------------------------------------------------------------------------------
test('hosted write: what the server holds changes when a write is SENT — a read sent before it sees nothing, a read after sees the row', async () => {
  const host = createHostedWriteHost({ operation: 'data.add', profileOverride: 'data.add' });
  const dv = host.views.dataverse;
  const id = host.verbs.create('accounts', { body: { name: 'A' } });
  host.verbs.readBack('accounts', id);
  host.verbs.readBack('accounts', id);
  const early = await dv.get(host.url(`accounts(${id})`)).then((r) => r, (e) => e);
  assert.equal(early.status, 404, 'declared, not yet sent: the server holds nothing');
  assert.equal(early.headers['odata-version'], '4.0');
  assert.equal(host.verbs.declared()[0].sent, false);
  await dv.post(host.url('accounts'), { name: 'A' });
  const late = await dv.get(host.url(`accounts(${id})`));
  assert.deepEqual([late.status, late.body.name], [200, 'A']);
  await host.end();
});

test('hosted write: a not-sent attempt is neither accepted nor flushed, and leaves no dispatch record', async () => {
  const host = createHostedWriteHost({ operation: 'data.add', profileOverride: 'data.add' });
  host.verbs.create('accounts', { answer: { notSent: 'other' } });
  const refused = await host.views.dataverse.post(host.url('accounts'), { name: 'A' }).then(() => null, (e) => e);
  assert.ok(refused instanceof Error);
  const judged = await host.end();
  assert.deepEqual(judged.attempts.map(({ accepted, delivery }) => ({ accepted, delivery })), [{ accepted: false, delivery: 'unsent' }]);
  assert.deepEqual(judged.dispatch, [], 'nothing left, so nothing is on record as sent');
  assert.deepEqual(judged.held, {});
  assert.deepEqual(host.verbs.declared().map(({ sent, applied }) => ({ sent, applied })), [{ sent: true, applied: false }]);
});

test('hosted write: answers carry the recorded shapes — a representation, an ETag on update, and the server\'s own 412 and 404', async () => {
  const host = createHostedWriteHost({ operation: 'data.add', profileOverride: 'data.add' });
  const dv = host.views.dataverse;
  const view = host.verbs.create('savedqueries', { body: { name: 'V' }, representation: 'savedqueryid' });
  const created = await dv.post(host.url('savedqueries?$select=savedqueryid'), { name: 'V' }, { headers: { Prefer: 'return=representation' } });
  assert.equal(created.status, 201);
  assert.equal(created.body.savedqueryid, view);
  assert.equal(created.body['@odata.etag'], created.headers.etag);
  assert.equal(created.headers['odata-entityid'], host.url(`savedqueries(${view})`));

  host.verbs.update('savedqueries', view, { ifMatch: created.headers.etag, body: { name: 'W' } });
  const updated = await dv.patch(host.url(`savedqueries(${view})`), { name: 'W' }, { headers: { 'If-Match': created.headers.etag } });
  assert.equal(updated.status, 204);
  assert.match(String(updated.headers.etag), /^W\/"\d+"$/, 'an update answers its new ETag');

  // The server decides these itself, from what it holds when each one is sent.
  host.verbs.create('savedqueries', { id: view, body: { name: 'again' } });
  const duplicate = await dv.post(host.url('savedqueries'), { name: 'again' }).then((r) => r, (e) => e);
  assert.deepEqual([duplicate.status, duplicate.body.error.code, duplicate.headers['odata-version']], [412, '0x80040237', '4.0']);
  host.verbs.update('savedqueries', view, { ifMatch: created.headers.etag, body: { name: 'stale' } });
  const stale = await dv.patch(host.url(`savedqueries(${view})`), { name: 'stale' }, { headers: { 'If-Match': created.headers.etag } }).then((r) => r, (e) => e);
  assert.deepEqual([stale.status, stale.body.error.code], [412, '0x80060882']);
  const ghost = 'f0e00000-0000-4000-8000-00000000ffff';
  host.verbs.remove('savedqueries', ghost, { ifMatch: '*' });
  const missing = await dv.delete(host.url(`savedqueries(${ghost})`), { headers: { 'If-Match': '*' } }).then((r) => r, (e) => e);
  assert.deepEqual([missing.status, missing.body.error.code], [404, '0x80040217']);
  const judged = await host.end();
  assert.equal(judged.held[`savedqueries(${view})`].row.name, 'W', 'neither refused write was applied');
});

test('hosted write: a $batch answer is framed as the service frames it, each part with its own status; a failed change set answers that part alone and applies nothing', async () => {
  const host = createHostedWriteHost({ operation: 'data.add', profileOverride: 'data.add' });
  const dv = host.views.dataverse;
  const headers = { headers: { 'Content-Type': 'multipart/mixed; boundary=batch_x' } };
  let applied = 0;
  host.verbs.batch({ parts: [{ status: 201, headers: { Location: 'x' }, body: { id: 1 } }, { status: 204 }], apply: () => { applied += 1; } });
  const good = await dv.post(host.url('$batch'), '--batch_x--', headers);
  const text = String(good.body);
  assert.match(text, /HTTP\/1\.1 201 Created\r\nLocation: x\r\nOData-Version: 4\.0\r\nContent-Type: application\/json; odata\.metadata=minimal\r\n\r\n\{"id":1\}\r\n/);
  assert.match(text, /HTTP\/1\.1 204 No Content\r\n/);
  assert.match(text, /^--batchresponse_[^\r]+\r\nContent-Type: multipart\/mixed; boundary=(changesetresponse_[^\r]+)\r\n\r\n--\1\r\n/, 'one blank line ends the change set header, as the service writes it');
  host.verbs.batch({ parts: [{ status: 204 }, { status: 412, body: { error: { code: '0x80060882', message: 'stale' } } }], apply: () => { applied += 1; } });
  const failed = String((await dv.post(host.url('$batch'), '--batch_x--', headers)).body);
  assert.deepEqual([(failed.match(/^Content-ID: /gm) || []).length, /Content-ID: 2/.test(failed), /412 Precondition Failed/.test(failed)], [1, true, true]);
  assert.equal(applied, 1, 'the failed change set applied nothing');
  await host.end();
});