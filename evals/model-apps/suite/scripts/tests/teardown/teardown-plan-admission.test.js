'use strict'; // @test area=teardown layer=unit kind=behaviour
// app.teardown.plan's ADMISSION AND VIEWS (engine/native-views.js): what the teardown preview is handed, keyed by its admitted
// operation id and nothing a request says — its read session and a READ-ONLY records view, never staging, the earlier spec or the
// page compiler; a private in-memory scratch, so the host's storage port is never called; and a records view that lists only the
// page-ownership prefix, reads only a record's exact name, and is live only while the run's read session runs. Every refusal of the
// view faults the run (first-wins), so a caller that catches one still fails. `hosting` refuses the operation before anything is
// looked at. The command line's recorded plans, through the registered operation, are teardown-plan-native-differential.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createMemoryHost } = require('../../../engine/tests/helpers/memory-host.js');
const { createEngine, CODES } = require('../../../../../../plugins/model-apps/engine/index.js');
const { admitNative, openNative } = require('../../../../../../plugins/model-apps/engine/native-views.js');
const { takeUrl, contractParse } = require('../../../../../../plugins/model-apps/engine/ports/url.js');
const { PREFIX, MAX_LISTED, RECORD_LIMITS } = require('../../../../../../plugins/model-apps/engine/contract/page-ownership-names.js');
const { createRunGuard } = require('../../../../../../plugins/model-apps/engine/teardown/run-guard.js');
const { KIND_HANDLERS } = require('../../../../../../plugins/model-apps/scripts/host/sdk-teardown.js');
const plan = require('../../../../../../plugins/model-apps/engine/operations/app-teardown-plan.js');
const appRead = require('../../../../../../plugins/model-apps/engine/operations/app-read.js');

// The Node adapters first, in the order host/sdk-bundle.js loads them.
require('../../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.node.cjs');
const core = require('../../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.core.cjs');

const SDK_PORT = Object.freeze({ core, attestation: Object.freeze({ sha256: '0'.repeat(64), byteLength: 1 }) });
const TARGET = 'https://contoso.crm.dynamics.com';
const APP = 'contoso_app';
const RECEIPT = `${PREFIX}created.${'a'.repeat(64)}.json`;

// Every offer a local host can make — staging, sources, a full records store and storage among them.
const hostFor = () => createMemoryHost({ credentials: 'engine', sources: { form: 'files', files: {} }, staging: {} });

// A read-only records port that logs each call; `list`/`read` answer what the case says (a promise it holds, too).
function reader({ list = () => ({ entries: [], complete: true }), read = () => null } = {}) {
  const calls = [];
  const port = Object.freeze({
    readOnly: true, persistent: true, coordination: 'workspace',
    list: (prefix) => { calls.push(['list', prefix]); return Promise.resolve(list(prefix)); },
    read: (name) => { calls.push(['read', name]); return Promise.resolve(read(name)); },
  });
  return { port, calls };
}

const invocationOf = (host, ports = {}) => ({
  ports: { ...host.ports, sdk: SDK_PORT, ...ports }, target: TARGET, deadlineMs: host.time.now() + 600_000, maxResponseBytes: 1024 * 1024,
  app: { uniqueName: APP },
});
const engineOver = (host, profile = 'local') => createEngine({}, { profile, services: { url: host.ports.url, facts: { pluginVersion: '0.0.0-test' } } });
const SPEC = Object.freeze({ app: { name: 'contoso_app', displayName: 'Contoso' } });

function open(host, records, { op = plan, admitted = null, views = op.views } = {}) {
  const native = admitted || admitNative(op, invocationOf(host, records ? { records: records.port } : {}), 'local').native;
  assert.ok(native, 'admitted');
  return openNative({
    op: { ...op, views }, native, input: op === plan ? { spec: SPEC } : { app: APP }, scope: { note() {} },
    parseUrl: contractParse(takeUrl(host.ports.url).port), warn: () => {},
  });
}

test('hosting refuses the preview by its profile cell, before the invocation is looked at, whatever the host offers', async () => {
  const host = hostFor();
  const records = reader();
  let looked = 0;
  const hooks = { get invocation() { looked += 1; return invocationOf(host, { records: records.port }); } };
  const answer = await engineOver(host, 'hosting').run({ op: plan.id, input: { spec: SPEC, solutionId: '00000000-0000-4000-8000-000000000001', appId: '00000000-0000-4000-8000-000000000002' } }, hooks);
  assert.equal(answer.ok, false);
  assert.equal(answer.error.code, CODES.NOT_ENABLED_IN_PROFILE);
  assert.equal(looked, 0);
  assert.deepEqual(host.events, []);
  assert.deepEqual(records.calls, []);
});

test('the preview is admitted with only a read session\'s ports and a read-only records port; without records it is refused by name', async () => {
  const host = hostFor();
  const { storage, staging, sources, records: full, ...reads } = host.ports;
  assert.ok(storage && staging && sources && full);
  const admitted = admitNative(plan, { ...invocationOf(host), ports: { ...reads, sdk: SDK_PORT, records: reader().port } }, 'local');
  assert.ok(admitted.native, JSON.stringify(admitted));
  // The host's storage offer is replaced by the run's private memory one: it is the only storage the composition holds.
  assert.equal(admitted.native.composed.offers.filter((o) => o.capability === 'storage').length, 1);

  const none = await engineOver(host).run({ op: plan.id, input: { spec: SPEC } }, { invocation: { ...invocationOf(host), ports: { ...reads, sdk: SDK_PORT } } });
  assert.equal(none.error.code, CODES.CAPABILITY_UNAVAILABLE);
  assert.deepEqual(none.error.details, { operation: plan.id, capability: 'records' });
  // A port that says it is read-only and carries a lease is wrong about what it is: refused, never attenuated into a reader.
  const liar = Object.freeze({ ...reader().port, withLease: async () => null });
  const lying = await engineOver(host).run({ op: plan.id, input: { spec: SPEC } }, { invocation: invocationOf(host, { records: liar }) });
  assert.equal(lying.error.code, CODES.CAPABILITY_UNAVAILABLE);
  assert.deepEqual(lying.error.details, { operation: plan.id, capability: 'records' });
  assert.deepEqual(host.events, []);
});

test('the operation id is the authority for the views: each run is handed its own, in both directions, and a mismatched pair is refused', () => {
  const host = hostFor();
  assert.deepEqual(plan.views, ['session.read', 'records.list', 'records.read']);
  const all = open(host, reader()).ports;
  assert.deepEqual(Reflect.ownKeys(all), ['session', 'records']);
  assert.deepEqual(Reflect.ownKeys(all.records), ['list', 'read']);
  for (const group of [all, all.session, all.records]) {
    assert.equal(Object.getPrototypeOf(group), null);
    assert.equal(Object.isFrozen(group), true);
  }
  // The preview declaring a view of the download, and the download declaring the records: neither row offers it.
  for (const view of ['prior.capture', 'staging.open', 'compiler.offered', 'compiler.ensure', 'compiler.parser']) {
    assert.throws(() => open(host, reader(), { views: ['session.read', view] }), /is not offered to this operation/, view);
  }
  const readAdmitted = admitNative(appRead, invocationOf(host), 'local');
  assert.ok(readAdmitted.native, JSON.stringify(readAdmitted));
  for (const view of ['records.list', 'records.read']) {
    assert.throws(() => open(host, null, { op: appRead, admitted: readAdmitted.native, views: ['session.read', view] }), /is not offered to this operation/, view);
  }
  // A composition admitted for one operation is never opened for another.
  assert.throws(() => open(host, reader(), { admitted: readAdmitted.native }), /admitted for app\.read, not app\.teardown\.plan/);
  // An id with no row of its own — unknown, or a member every object inherits — is the engine's defect, refused before anything.
  for (const id of ['app.teardown', 'toString', '__proto__', 'constructor']) {
    assert.throws(() => admitNative({ id }, invocationOf(host), 'local'), /no native run/, id);
  }
  assert.deepEqual(host.events, []);
});

test('the preview\'s scratch is private memory: its read session never calls the host\'s storage port (the download\'s does)', async () => {
  const host = hostFor();
  const outcome = await open(host, reader()).ports.session.read(() => 1);
  assert.equal(outcome.status, 'ok', outcome.error && outcome.error.message);
  assert.deepEqual(host.events.filter((e) => e.port === 'storage'), []);
  // The control: the download's read session opens its scratch on the host's storage, and the log shows it.
  const control = hostFor();
  const read = await open(control, null, { op: appRead }).ports.session.read(() => 1);
  assert.equal(read.status, 'ok', read.error && read.error.message);
  assert.ok(control.events.some((e) => e.port === 'storage'), 'the download opens the host\'s storage');
});

test('the records view is live only inside the read session: a call before or after it is refused, unsent, and faults the run', async () => {
  const host = hostFor();
  const records = reader({ list: () => ({ entries: [{ name: RECEIPT, version: 'v1' }], complete: true }), read: () => ({ bytes: new Uint8Array([123, 125]), version: 'v1' }) });
  const early = open(host, records);
  await assert.rejects(early.ports.records.list(PREFIX), { code: 'SESSION_CLOSED' });
  assert.equal(early.fault().code, 'SESSION_CLOSED');

  const run = open(host, records);
  let held = null;
  const outcome = await run.ports.session.read(async () => {
    held = run.ports.records;
    const listed = await held.list(PREFIX);
    assert.deepEqual(listed.entries.map((e) => e.name), [RECEIPT]);
    assert.deepEqual([...(await held.read(RECEIPT)).bytes], [123, 125]);
    return true;
  });
  assert.equal(outcome.status, 'ok', outcome.error && outcome.error.message);
  assert.equal(run.fault(), null);
  assert.deepEqual(records.calls, [['list', PREFIX], ['read', RECEIPT]]);
  await assert.rejects(held.read(RECEIPT), { code: 'SESSION_CLOSED' });
  assert.equal(run.fault().code, 'SESSION_CLOSED');
  assert.equal(records.calls.length, 2, 'a call after the session reaches no port');
});

// Turns of the event loop, so that whatever could settle by now has (a macrotask each: every microtask between runs first).
const turns = async (n) => { for (let i = 0; i < n; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

test('a records call still outstanding when the read session ends faults the run; the session answers only once that call is settled', async () => {
  const host = hostFor();
  let answer;
  const records = reader({ list: () => new Promise((resolve) => { answer = resolve; }) });
  const run = open(host, records);
  const order = [];
  let pending = null;
  const session = run.ports.session.read(() => {
    pending = run.ports.records.list(PREFIX);
    pending.then(() => order.push('pending resolved'), (error) => order.push(`pending rejected ${error.code}`));
    return true;
  }).then((outcome) => { order.push('session answered'); return outcome; });
  // The use has returned and the close has run (the fault is raised there), but the session does not answer while the call is out.
  for (let i = 0; i < 50 && run.fault() === null; i += 1) await turns(1);
  assert.equal(run.fault() && run.fault().code, 'SESSION_CLOSED');
  assert.match(run.fault().message, /still outstanding/);
  await turns(20);
  assert.deepEqual(order, [], 'the session waits for the outstanding call');
  order.push('answer arrives');
  answer({ entries: [], complete: true });
  await session;
  assert.deepEqual(order, ['answer arrives', 'pending rejected SESSION_CLOSED', 'session answered']);
  await assert.rejects(pending, { code: 'SESSION_CLOSED' });
});

test('a records call that never answers holds the session until the invocation is cancelled, and no longer', async () => {
  const host = hostFor();
  const records = reader({ list: () => new Promise(() => {}) });
  const run = open(host, records);
  let answered = false;
  const session = run.ports.session.read(() => { run.ports.records.list(PREFIX).catch(() => undefined); return true; }).then((outcome) => { answered = true; return outcome; });
  for (let i = 0; i < 50 && run.fault() === null; i += 1) await turns(1);
  assert.equal(run.fault() && run.fault().code, 'SESSION_CLOSED');
  await turns(20);
  assert.equal(answered, false, 'held while the call is out');
  host.cancel();
  await session;
  assert.equal(answered, true);
});

test('the read session is entered ONCE: a second call, during the session or after it, is refused, opens nothing and faults the run', async () => {
  for (const when of ['during', 'after']) {
    const host = hostFor();
    const records = reader();
    const run = open(host, records);
    let second = null;
    let opened = 0;
    const first = await run.ports.session.read(async () => {
      if (when === 'during') second = run.ports.session.read(() => { opened += 1; return 'again'; });
      return true;
    });
    assert.equal(first.status, 'ok', when);
    const eventsBefore = host.events.length;
    if (when === 'after') second = run.ports.session.read(() => { opened += 1; return 'again'; });
    await assert.rejects(second, { code: 'SESSION_CLOSED' }, when);
    assert.equal(opened, 0, `${when}: the second use never runs`);
    assert.equal(run.fault() && run.fault().code, 'SESSION_CLOSED', when);
    if (when === 'after') assert.equal(host.events.length, eventsBefore, 'a refused second entry opens nothing');
    assert.deepEqual(records.calls, [], when);
  }
});

test('the records view lists only the page-ownership prefix and reads only a record\'s exact name; a refusal the caller swallows still faults', async () => {
  const host = hostFor();
  const refusedArgument = async (call) => {
    const records = reader();
    const run = open(host, records);
    await run.ports.session.read(async () => { await call(run.ports.records).catch(() => 'swallowed'); return true; });
    assert.equal(run.fault() && run.fault().code, 'SESSION_ARGUMENT_UNAPPROVED');
    assert.deepEqual(records.calls, [], 'a refused argument reaches no port');
  };
  for (const prefix of ['', 'page-ownership', 'PAGE-OWNERSHIP.', 'snapshot.', 'page-ownership.created.']) await refusedArgument((r) => r.list(prefix));
  for (const name of [RECEIPT.toUpperCase(), `../${RECEIPT}`, `${PREFIX}created.${'a'.repeat(63)}.json`, `${RECEIPT}.tmp`, 'app-spec.json', 7]) await refusedArgument((r) => r.read(name));
});

test('a records answer the contract refuses faults the run: an overlong listing, a name outside the prefix, an incomplete listing, a misshapen read', async () => {
  const host = hostFor();
  const many = (n) => Array.from({ length: n }, (_, i) => ({ name: `${PREFIX}created.${i.toString(16).padStart(64, '0')}.json`, version: 'v' }));
  const refusedAnswer = async (answers, call) => {
    const run = open(host, reader(answers));
    await run.ports.session.read(async () => { await call(run.ports.records).catch(() => 'swallowed'); return true; });
    return run.fault() && run.fault().code;
  };
  const list = (r) => r.list(PREFIX);
  assert.equal(await refusedAnswer({ list: () => ({ entries: many(MAX_LISTED), complete: true }) }, list), null, 'the bound itself is a listing');
  assert.equal(await refusedAnswer({ list: () => ({ entries: many(MAX_LISTED + 1), complete: true }) }, list), 'SESSION_RESULT_UNAPPROVED');
  assert.equal(await refusedAnswer({ list: () => ({ entries: [{ name: 'notes.json', version: 'v' }], complete: true }) }, list), 'SESSION_RESULT_UNAPPROVED');
  assert.equal(await refusedAnswer({ list: () => ({ entries: [] }) }, list), 'SESSION_RESULT_UNAPPROVED');
  assert.equal(await refusedAnswer({ read: () => ({ bytes: 'text', version: 'v' }) }, (r) => r.read(RECEIPT)), 'SESSION_RESULT_UNAPPROVED');
  // A name the host could not classify may differ from the prefix only in case: handed on, for the reader to refuse as ambiguous.
  assert.equal(await refusedAnswer({ list: () => ({ entries: [{ name: RECEIPT.toUpperCase(), problem: 'unknown' }], complete: true }) }, list), null);
});

test('a local host may hand its own record limits, which bound the listing and are handed on; a hosted runtime keeps its own', async () => {
  const host = hostFor();
  const many = (n) => Array.from({ length: n }, (_, i) => ({ name: `${PREFIX}created.${i.toString(16).padStart(64, '0')}.json`, version: 'v' }));
  const LOCAL = { matches: 300, scanned: 1048576, recordBytes: 1024, listBytes: 2048 };
  const openWith = (recordLimits, profile = 'local', entries = []) => {
    const records = reader({ list: () => ({ entries, complete: true }) });
    const admitted = admitNative(plan, { ...invocationOf(host, { records: records.port }), recordLimits }, profile);
    assert.ok(admitted.native, JSON.stringify(admitted));
    return open(host, records, { admitted: admitted.native });
  };
  const listed = async (run) => {
    let answer = null;
    await run.ports.session.read(async () => { answer = await run.ports.records.list(PREFIX).catch((e) => e.code); return true; });
    return { answer, fault: run.fault() && run.fault().code };
  };
  const local = await listed(openWith(LOCAL, 'local', many(MAX_LISTED + 1)));
  assert.equal(local.fault, null);
  assert.equal(local.answer.entries.length, MAX_LISTED + 1);
  assert.deepEqual(local.answer.limits, LOCAL);
  assert.equal((await listed(openWith(LOCAL, 'local', many(301)))).fault, 'SESSION_RESULT_UNAPPROVED');
  assert.deepEqual((await listed(openWith(undefined))).answer.limits, RECORD_LIMITS, 'a host that hands none is bounded as a hosted runtime');
  // Only a local host's composition hands its own, and only the four of them, each a positive whole number.
  assert.throws(() => openWith(LOCAL, 'hosting'), /only a local host hands the run its own record limits/);
  for (const bad of [null, {}, { ...LOCAL, extra: 1 }, { ...LOCAL, matches: 0 }, { ...LOCAL, scanned: 1.5 }, { ...LOCAL, listBytes: '2048' }, { matches: 1, scanned: 1, recordBytes: 1, other: 1 }]) {
    assert.throws(() => openWith(bad), /record limits are exactly matches, scanned, recordBytes, listBytes/, JSON.stringify(bad));
  }
  // A local host may name its records folder, by its own name only, which the listing hands on for the reader's words.
  const named = (recordFolder, profile = 'local') => {
    const records = reader();
    const admitted = admitNative(plan, { ...invocationOf(host, { records: records.port }), recordFolder }, profile);
    return open(host, records, { admitted: admitted.native });
  };
  assert.equal((await listed(named('.maker-workspace'))).answer.folder, '.maker-workspace');
  assert.equal('folder' in (await listed(openWith(undefined))).answer, false);
  assert.throws(() => named('.maker-workspace', 'hosting'), /only a local host names the run's records folder/);
  for (const bad of ['', '.', '..', 'a/b', 'a\\b', 'a\nb', 7, 'x'.repeat(256)]) assert.throws(() => named(bad), /named by its own name, with no path/, String(bad));
});

// The preview judges its plan with no guarded kind (operations/app-teardown-plan.js hands previewTeardown no handlers), and the
// command line's runner with KIND_HANDLERS. While none of those is guarded, planFor is a pass-through for both, so the preview lists
// the steps an apply runs, in its order. The day a handler is guarded, the preview must be handed the same frozen flags: this fails first.
test('no teardown handler is guarded yet, so the preview and an apply judge the same plan', () => {
  assert.deepEqual(createRunGuard({ handlers: KIND_HANDLERS }).guardedKinds, []);
});
