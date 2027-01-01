'use strict'; // @test area=support layer=unit kind=behaviour
// The port conformance suite (engine/tests/port-conformance/), run against the strict in-memory host
// (helpers/memory-host.js), and that host's own strictness: what it refuses, what it logs, and what assertDone catches.
// A real host runs the same conformance modules against its own adapters (the Node adapters do, in
// scripts/tests/hosts/host-node-conformance.test.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createMemoryHost } = require('./helpers/memory-host.js');
const { createCancelController } = require('../../../../../plugins/model-apps/engine/ports/cancel.js');
const { registerHttpConformance, BIG_BODY } = require('./port-conformance/http.js');
const { registerRecordsConformance } = require('./port-conformance/records.js');
const { registerStorageConformance } = require('./port-conformance/storage.js');
const { createMemoryStoragePort } = require('../../../../../plugins/model-apps/engine/transport/memory-storage-port.js');
const { registerClockConformance } = require('./port-conformance/clock.js');
const { registerEntropyConformance } = require('./port-conformance/entropy.js');
const { registerLanguagesConformance } = require('./port-conformance/languages.js');
const { createMemoryLanguages } = require('./helpers/memory-languages.js');
const { registerSdkErrorsConformance } = require('./port-conformance/sdk-errors.js');
const { sdkErrorsOf } = require('../../../../../plugins/model-apps/engine/support/sdk-errors.js');
const { registerPromotionCodecConformance } = require('./port-conformance/promotion-codec.js');
const { createMemoryPromotionCodec } = require('./helpers/memory-promotion-codec.js');
const { registerCancelConformance } = require('./port-conformance/cancel.js');
const { registerSourcesConformance, SOURCE_FILES } = require('./port-conformance/sources.js');
const { registerStagingConformance } = require('./port-conformance/staging.js');
const { registerLeasesConformance } = require('./port-conformance/leases.js');
const { createMemoryLeases } = require('./helpers/memory-leases.js');
const { registerPlanFilesConformance } = require('./port-conformance/plan-files.js');
const { planFiles } = require('./helpers/plan-files.js');

const ORIGIN = 'https://contoso.crm.dynamics.com';
const REFUSED = 'https://fabrikam.crm.dynamics.com/conformance/refused';
const DIGEST = 'a'.repeat(64);

// The end of a case: exactly the misuse the case provoked on purpose, and nothing else the host would complain about.
function finisher(host) {
  return async ({ misuse = 0 } = {}) => {
    const taken = host.takeMisuse();
    assert.equal(taken.length, misuse, `misuse recorded: ${taken.join('; ') || 'none'}`);
    host.assertDone();
  };
}

// ---- http: the strict fake Web API in port mode, each scenario one declared expectation ----------------------------------------
function httpFixture({ credentials = 'host', idleTimeout = false } = {}) {
  return async () => {
    const host = createMemoryHost({ credentials, idleTimeout, allow: { dataverse: [ORIGIN] } });
    const served = [];
    const SCENARIOS = {
      ok: { method: 'GET', reply: { status: 200, headers: { 'x-repeat': ['a', 'b'] }, body: 'hello' } },
      big: { method: 'GET', reply: { status: 200, body: 'x'.repeat(BIG_BODY) } },
      // An in-memory answer cannot hang part-way: it hands over the bytes it has, which are already past any limit the case sets.
      'hang-big': { method: 'GET', reply: { status: 200, body: 'x'.repeat(2 * BIG_BODY) } },
      redirect: { method: 'GET', reply: { status: 302, headers: { location: `${ORIGIN}/conformance/redirect/target` } } },
      auth: { method: 'GET', reply: { status: 401, headers: { 'www-authenticate': 'Bearer' } } },
      torn: { method: 'POST', anyBody: true, torn: { status: 200 } },
      // Never answered within any case: the deadline or the cancellation always settles it first.
      silent: { method: 'GET', reply: { status: 200, body: 'late' }, delayMs: 3_600_000 },
    };
    // What reached the "server": the declared expectation, if it was consumed, plus any request the fake refused as
    // unexpected for the scenario's paths (the redirect target, a second attempt).
    const unmet = (path) => {
      try { host.http.assertDone(); return []; } catch (error) { return error.message.split('\n').filter((line) => line.includes(`never sent: `) && line.endsWith(path)); }
    };
    return {
      port: host.ports.http,
      now: host.time.now,
      audience: 'dataverse',
      serve(name) {
        // An in-memory answer arrives whole: it cannot trickle, nor pause part-way.
        if (name === 'trickle' || name === 'paused') return null;
        const path = `/conformance/${name}`;
        const { method, ...answer } = SCENARIOS[name];
        host.http.expect({ method, path, ...answer });
        served.push(path);
        return {
          url: `${ORIGIN}${path}`,
          hits: () => (unmet(path).length ? 0 : 1) + host.http.problems().filter((line) => line.startsWith('unexpected I/O: ') && line.includes(`${ORIGIN}${path}`)).length,
        };
      },
      refusedUrl: REFUSED,
      refusedHits: () => host.http.problems().filter((line) => line.startsWith('unexpected I/O: ') && line.includes(REFUSED)).length,
      elapse: (ms) => host.time.advance(ms),
      async finish(expected) {
        // The fake records every refusal as a problem, and every expectation left unmet: each case declares how many of each
        // it provoked on purpose (a refused contract break, a refused URL, a served scenario nothing was meant to reach), and
        // the fake must report exactly those — the reason and the target of each — and nothing else.
        let lines = [];
        try { host.http.assertDone(); } catch (error) { lines = error.message.split('\n').slice(1).map((line) => line.trim()); }
        const contract = lines.filter((line) => line.startsWith('refused: the call breaks the http contract: '));
        const url = lines.filter((line) => line.startsWith('refused: the url is not allowed for the audience '));
        const unmetLines = lines.filter((line) => line.startsWith('expected but never sent: ') && served.some((path) => line.endsWith(path)));
        assert.equal(contract.length, expected.contract, `contract refusals: ${contract.join('; ')}`);
        const reason = expected.contractAt === undefined ? 'PORT_FORBIDDEN_HEADER at call.headers#0' : ` at ${expected.contractAt})`;
        assert.ok(contract.every((line) => line.includes(reason)), `each contract refusal is the one the case provoked (${reason}): ${contract.join('; ')}`);
        assert.equal(url.length, expected.url, `url refusals: ${url.join('; ')}`);
        // Each names a URL the case itself sent: the refused origin, or a served one under an audience it does not belong to.
        const sentUrls = [REFUSED, ...served.map((path) => `${ORIGIN}${path}`)];
        assert.ok(url.every((line) => sentUrls.some((target) => line.endsWith(` ${target}`))), `each url refusal names a URL the case sent: ${url.join('; ')}`);
        assert.equal(unmetLines.length, expected.unmet, `unmet: ${unmetLines.join('; ')}`);
        const left = lines.filter((line) => !contract.includes(line) && !url.includes(line) && !unmetLines.includes(line));
        assert.deepEqual(left, []);
        assert.deepEqual(host.takeMisuse(), []);
      },
    };
  };
}
registerHttpConformance('memory host', httpFixture());
registerHttpConformance('memory host (engine credentials)', httpFixture({ credentials: 'engine' }));
registerHttpConformance('memory host (honouring idleMs)', httpFixture({ idleTimeout: true }));

// ---- records, storage, sources, clock, entropy, cancel ------------------------------------------------------------------------
const secrets = { last: 0 };
function recordsFixture(records) {
  return async () => {
    const host = createMemoryHost({ records });
    return {
      port: host.ports.records,
      elapse: (ms) => host.time.advance(ms),
      recordWaitMs: records.waitMs === undefined ? 1000 : records.waitMs,
      inject: (target, spec) => host.inject(target, spec),
      damage: (name, kind) => host.damageRecord(name, kind),
      plantLease: (name, family, holder, lock) => host.plantLease(name, family, holder, lock),
      releasePlanted: (name, family, lock) => host.releasePlanted(name, family, lock),
      // The in-memory volume's case rule is an option, so both answers a real volume can give are exercised.
      foldsCase: records.foldsCase === true,
      listMax: records.listMax,
      deadStamp: () => host.ownerStamp({ dead: true }),
      // Another host's own stamp, alive there: a real second owner authority, which this one cannot judge.
      foreignStamp: () => createMemoryHost({ records: { owner: true } }).ports.records.owner.stamp(),
      another: () => createMemoryHost({ records }).ports.records,
      // An injected write answer is queued and taken by the next write that can give it; a write can be held before its commit.
      queuesWriteAnswers: true,
      holdWrite: (until) => host.inject('records.write', { kind: 'wait', until }),
      noteSecret: () => { secrets.last += 1; const secret = `memory-secret-${secrets.last}`; host.noteSecret(secret); return secret; },
      finish: finisher(host),
    };
  };
}
const DISTRUST_GRANT = { 'distrust-marker': ['create', 'retire'] };
const FULL_GRANT = { ...DISTRUST_GRANT, 'page-ownership': ['create-if-absent', 'retire'], 'page-published': ['replace'], 'deployed-baseline': ['replace'] };
registerRecordsConformance('memory host (cas)', recordsFixture({ writes: 'cas', listMax: 3 }));
registerRecordsConformance('memory host (cas, unguarded distrust markers, owner service)', recordsFixture({ writes: 'cas', unguarded: DISTRUST_GRANT, owner: true }));
registerRecordsConformance('memory host (under-lease, a volume that folds case)', recordsFixture({ writes: 'under-lease', waitMs: 400, listMax: 5, foldsCase: true, unguarded: DISTRUST_GRANT, owner: true }));
registerRecordsConformance('memory host (under-lease, every unguarded kind)', recordsFixture({ writes: 'under-lease', unguarded: FULL_GRANT, owner: true }));
test('memory host: records: the unguarded grant is the one given when the host was made; changing that object later grants nothing', async () => {
  const grant = { 'distrust-marker': ['create'] };
  const host = createMemoryHost({ records: { writes: 'under-lease', unguarded: grant, owner: true } });
  grant.snapshot = ['create'];
  grant['distrust-marker'].push('retire');
  const { records } = host.ports;
  await assert.rejects(records.publish('apply-snapshot.json', new TextEncoder().encode('{}'), { action: 'create' }), TypeError);
  assert.equal(records.retire, undefined, 'retire was not granted when the host was made');
  assert.ok(Object.isFrozen(records.unguarded) && Object.isFrozen(records.unguarded['distrust-marker']));
  assert.deepEqual(JSON.parse(JSON.stringify(records.unguarded)), { 'distrust-marker': ['create'] });
  assert.throws(() => records.owner.uniqueName('snapshot'), TypeError);
  assert.equal(await records.read('apply-snapshot.json'), null);
  assert.equal(host.takeMisuse().length, 2);
  host.assertDone();
});

// A retirement removes whatever is there, so it never answers conflict (the retire taker refuses that answer): an injected
// conflict is left queued for the next write that can report it.
test('memory host: records: an injected conflict is not answered by a retirement; the next write that can be refused takes it', async () => {
  const host = createMemoryHost({ records: { writes: 'under-lease', unguarded: DISTRUST_GRANT, owner: true } });
  const { records } = host.ports;
  const { name, id } = records.owner.uniqueName('distrust-marker');
  assert.equal((await records.publish(name, new TextEncoder().encode(JSON.stringify({ id })), { action: 'create' })).kind, 'done');
  host.inject('records.write', { kind: 'conflict' });
  assert.deepEqual(await records.retire(name), { kind: 'done' }, 'a retirement answered the injected conflict');
  assert.equal(await records.read(name), null);
  assert.deepEqual(await records.createExclusive('receipt/a', new TextEncoder().encode('x')), { kind: 'conflict' }, 'the conflict was not left queued');
  assert.equal(await records.read('receipt/a'), null);
  host.assertDone();
});

// A store whose snapshot family replaces only an existing record, as a host may give it: the replace-existing rule is exercised too.
registerRecordsConformance('memory host (under-lease, replace-existing snapshot)', recordsFixture({
  writes: 'under-lease', families: { record: 'upsert', app: 'none', pages: 'none', snapshot: 'replace' },
}));

// The order in which leases nest is the caller's obligation — the app lease before the pages lease, the configuration state's
// record lease (its recovery) and the snapshot lease (a teardown fence) — and a store cannot see which caller holds what. A
// test of one operation can ask the in-memory host to check the parent: a lease of those kinds is refused unless an active app
// lease on ITS app is held in this store — the pages' own app, and for the workspace's records the app the workspace is for.
// It checks that the parent lease is held, not that the caller holding it is the one asking.
test('memory host: with records.enforceOrder, the parent app lease comes first — none, or another app\'s, is refused; the right one held', async () => {
  const host = createMemoryHost({ records: { writes: 'under-lease', enforceOrder: { workspaceApp: 'Contoso' } } });
  const { records } = host.ports;
  const ordered = [['Contoso', 'pages'], ['configuration-create-state.v1.json', 'record'], ['apply-snapshot.json', 'snapshot']];
  for (const [name, family] of ordered) {
    await assert.rejects(records.withLease(name, { family }, () => 'first'), /app lease/, `${family} before the app lease`);
    host.takeMisuse();
  }
  // Another app's lease is not the parent of this app's pages, nor of the records of a workspace for Contoso.
  const elsewhere = await records.withLease('First', { family: 'app' }, async () => {
    await assert.rejects(records.withLease('Second', { family: 'pages' }, () => 'pages'), /app lease/, 'pages of Second under the app lease of First');
    for (const [name, family] of ordered) await assert.rejects(records.withLease(name, { family }, () => 'x'), /app lease/, `${family} under the app lease of First`);
    return 'refused';
  });
  assert.deepEqual(elsewhere, { kind: 'held', value: 'refused' });
  assert.equal(host.takeMisuse().length, 4);
  // A record of no known kind takes its lease on its own.
  assert.deepEqual(await records.withLease('fence/a', { family: 'record' }, () => 'alone'), { kind: 'held', value: 'alone' });
  // The app's unique name is case-insensitive: the app lease on 'CONTOSO' is the parent of the pages of 'Contoso'.
  const nested = await records.withLease('CONTOSO', { family: 'app' }, async () => {
    const pages = await records.withLease('Contoso', { family: 'pages' }, () => 'pages');
    await assert.rejects(records.withLease('Other', { family: 'pages' }, () => 'other'), /app lease/);
    const state = await records.withLease('configuration-create-state.v1.json', { family: 'record' }, () => 'state');
    const fence = await records.withLease('apply-snapshot.json', { family: 'snapshot' }, () => 'fence');
    return [pages.value, state.value, fence.value];
  });
  assert.deepEqual(nested, { kind: 'held', value: ['pages', 'state', 'fence'] });
  assert.equal(host.takeMisuse().length, 1);
  host.assertDone();
});

// What a cas store advertises for a family is what it does: where the family is 'none' (or not given), a write or remove of
// one of its records is refused, not completed.
test('memory host (cas): a family advertised \'none\' writes nothing — a write or remove of an ordinary record is refused', async () => {
  const host = createMemoryHost({ records: { writes: 'cas', families: { record: 'none', app: 'none', pages: 'none', snapshot: 'cas' } } });
  const { records } = host.ports;
  await assert.rejects(records.write('fence/a', new Uint8Array([1]), { ifVersion: null }), /record family/);
  await assert.rejects(records.remove('fence/a', { ifVersion: 'v1' }), /record family/);
  assert.equal(host.takeMisuse().length, 2);
  assert.equal(await records.read('fence/a'), null, 'nothing was written');
  // The snapshot record's family is written by compare-and-swap here.
  assert.equal((await records.write('apply-snapshot.json', new Uint8Array([1]), { ifVersion: null })).kind, 'done');
  host.assertDone();
});

// The local download's commit is a sequence, not one atomic step — its checks, the managed fragments file, the page tree in one
// rename, the spec, the best-effort baseline — and each failure is answered at the boundary it really reached. A step whose
// result is unknown (a rename that took effect and reported an error) is named as such; abort then discards only what was
// never published and never rewinds what became visible.
test('memory host: staging answers each commit boundary honestly, and abort never rewinds what became visible', async () => {
  const { checkStagingCommit, checkStaging } = require('../../../../../plugins/model-apps/engine/ports/staging.js');
  assert.deepEqual(checkStaging(createMemoryHost({ staging: {} }).ports.staging), [], 'the fake has the port\'s shape');
  const bytesOf = (value) => new Uint8Array(Buffer.from(value, 'utf8'));
  const stage = async (session, content, { fragments = true } = {}) => {
    if (fragments) await session.write('managed-fragments.json', bytesOf(`fragments ${content}`));
    await session.write('pages/home/page.tsx', bytesOf(`page ${content}`));
    await session.write('app-spec.json', bytesOf(`spec ${content}`));
  };
  const visible = (state, fragments, tree, spec, baseline) => assert.deepEqual(
    { fragments: state.fragments, tree: state.tree, spec: state.spec, baseline: state.baseline },
    { fragments: `fragments ${fragments}`, tree: { 'pages/home/page.tsx': `page ${tree}` }, spec: `spec ${spec}`, baseline: `spec ${baseline}` },
  );
  const uncertain = (confirmed, unknown) => ({ kind: 'uncertain', confirmed, unknown });
  const cases = [
    { at: null, answer: { kind: 'published', baseline: 'written' }, shows: ['new', 'new', 'new', 'new'] },
    { at: 'baseline', answer: { kind: 'published', baseline: 'not-written' }, shows: ['new', 'new', 'new', 'old'] },
    { at: 'checks', answer: { kind: 'refused' }, shows: ['old', 'old', 'old', 'old'] },
    { at: 'fragments', took: false, answer: uncertain('checks', 'fragments'), shows: ['old', 'old', 'old', 'old'] },
    { at: 'fragments', took: true, answer: uncertain('checks', 'fragments'), shows: ['new', 'old', 'old', 'old'] },
    { at: 'tree', took: false, answer: uncertain('fragments', 'tree'), shows: ['new', 'old', 'old', 'old'] },
    { at: 'tree', took: true, answer: uncertain('fragments', 'tree'), shows: ['new', 'new', 'old', 'old'] },
    { at: 'tree', took: false, fragments: false, answer: uncertain('checks', 'tree'), shows: ['old', 'old', 'old', 'old'] },
    { at: 'spec', took: false, answer: uncertain('tree', 'spec'), shows: ['new', 'new', 'old', 'old'] },
    { at: 'spec', took: true, answer: uncertain('tree', 'spec'), shows: ['new', 'new', 'new', 'old'] },
  ];
  for (const c of cases) {
    const label = JSON.stringify(c);
    const host = createMemoryHost({ staging: {} });
    const { staging } = host.ports;
    const first = await staging.open({ purpose: 'download' });
    await stage(first, 'old');
    assert.deepEqual(await first.commit(), { kind: 'published', baseline: 'written' });
    const session = await staging.open({ purpose: 'download' });
    await stage(session, 'new', { fragments: c.fragments !== false });
    assert.equal(host.stagingState().spec, 'spec old', 'nothing staged is visible before the commit');
    assert.deepEqual([...await session.read('app-spec.json')], [...bytesOf('spec new')], 'a staged entry reads back');
    if (c.at !== null) host.inject('staging.commit', c.took === undefined ? { at: c.at } : { at: c.at, took: c.took });
    const answer = await session.commit();
    assert.deepEqual(checkStagingCommit(answer), [], label);
    assert.deepEqual(answer, c.answer, label);
    const after = host.stagingState();
    visible(after, ...c.shows);
    if (answer.kind !== 'published') {
      await session.abort();
      const aborted = host.stagingState();
      assert.equal(aborted.unpublished, 0, `${label}: abort discards what was never published`);
      visible(aborted, ...c.shows);
    }
    host.assertDone();
  }
  // A session never committed is aborted with the previous copy untouched; one left open fails the end-of-test check.
  const host = createMemoryHost({ staging: {} });
  const left = await host.ports.staging.open({ purpose: 'download' });
  await stage(left, 'never');
  assert.match(host.problems().join('\n'), /staging session/);
  await left.abort();
  assert.equal(host.stagingState().spec, null);
  host.assertDone();
});

registerStagingConformance('memory host', async ({ limits }) => {
  const host = createMemoryHost({ staging: limits ? { limits } : {} });
  return {
    port: host.ports.staging,
    spec: (generation) => generation,
    visible: () => {
      const state = host.stagingState();
      return { spec: state.spec, tree: Object.keys(state.tree).length ? state.tree : null, baseline: state.baseline };
    },
    scratch: () => host.stagingState().unpublished,
    inject: (at, took) => host.inject('staging.commit', { at, took }),
    fragments: true,
    finish: finisher(host),
  };
});

// A value whose `key` answers `first` on its first read (as a property or a descriptor) and `later` afterwards: a consumer that
// checks one read and then uses another is caught by what it logged.
function shifting(base, key, first, later) {
  const n = { reads: 0 };
  const answer = () => { n.reads += 1; return n.reads === 1 ? first : later; };
  return new Proxy(base, {
    get: (target, k) => (k === key ? answer() : Reflect.get(target, k)),
    getOwnPropertyDescriptor: (target, k) => (k === key ? { value: answer(), writable: true, enumerable: true, configurable: true } : Reflect.getOwnPropertyDescriptor(target, k)),
  });
}

test('memory host: every consumer uses the value its taker returned, never the original it checked', async () => {
  const host = createMemoryHost({ records: { writes: 'under-lease' } });
  const { storage, records, warn } = host.ports;
  const opened = await storage.open(shifting({ role: 'scratch', purpose: 'scratch' }, 'purpose', 'scratch', 'apply'));
  const openEvent = host.events.filter((e) => e.port === 'storage' && e.op === 'open').pop();
  assert.deepEqual([openEvent.role, openEvent.purpose], ['scratch', 'scratch'], 'a checked scratch request opened another workspace');
  assert.equal(host.storageState().allocated, 1, 'a fresh scratch workspace');
  await opened.release();
  const held = await records.withLease('fence/a', shifting({ family: 'record' }, 'family', 'record', 'app'), () => 'x');
  assert.deepEqual(held, { kind: 'held', value: 'x' });
  assert.equal(host.events.filter((e) => e.op === 'lease-taken').pop().family, 'record');
  warn(shifting({ code: 'FIRST_CODE', detail: 'a' }, 'code', 'FIRST_CODE', 'SECOND_CODE'));
  assert.equal(host.events.filter((e) => e.port === 'warn').pop().entry.code, 'FIRST_CODE', 'the sink logged another entry than it checked');
  const cancel = shifting({ isCancelled: () => false, subscribe: () => () => {} }, 'isCancelled', () => false, () => true);
  const sleeping = host.ports.clock.sleep(10, { cancel });
  await host.time.advance(10);
  assert.deepEqual(await sleeping, { kind: 'elapsed' }, 'the sleep used another cancel method than it checked');
  host.assertDone();
});

registerStorageConformance('memory host', async () => {
  const host = createMemoryHost();
  return {
    port: host.ports.storage,
    allocated: () => host.storageState().allocated,
    inject: (target, spec) => host.inject(target, spec),
    finish: finisher(host),
  };
});

// The port the memory host watches is engine/transport/memory-storage-port.js; by itself, with no host around it, it keeps the
// same contract. Its refusals are counted here, and an injected failure fails the next open after it allocated.
registerStorageConformance('memory storage port', async () => {
  let failNext = false;
  let refused = 0;
  const made = createMemoryStoragePort({
    hooks: {
      refuse: (message) => { refused += 1; return Promise.reject(new TypeError(message)); },
      failOpen: () => { const fail = failNext; failNext = false; return fail ? new Error('storage.open failed (injected)') : null; },
    },
  });
  return {
    port: made.port,
    allocated: () => made.state().allocated,
    inject: (target, spec) => { assert.equal(target, 'storage.open'); failNext = Boolean(spec && spec.fail); },
    finish: async ({ misuse }) => {
      assert.equal(refused, misuse, 'the calls the contract refuses, and no other');
      assert.deepEqual(made.livePurposes(), [], 'every session was released');
    },
  };
});

// The memory host's storage before the port moved out of it (its own open/release/view code) logged exactly this for one
// scenario — opens, calls with their key and content fingerprints, refusals, an injected failure — and counted exactly this.
// Watching the moved port, it must log and count the same.
test('memory host: the storage it watches logs and counts exactly what its own storage did before the port moved out', async () => {
  const host = createMemoryHost({ storage: { maxEntries: 50 } });
  const s = host.ports.storage;
  const a = await s.open({ role: 'provision', purpose: 'apply' });
  await a.storage.writeTextAtomic(['app', 'one.json'], '{"a":1}');
  await a.storage.readText(['app', 'one.json']);
  await a.release();
  const p = await s.open({ role: 'scratch', purpose: 'preview' });
  await p.storage.writeTextAtomic(['x'], 'preview');
  await p.storage.deleteByPrefix(['x']);
  await p.release(); await p.release();
  const refusals = [await p.storage.readText(['x']).catch((e) => e.message)];
  refusals.push(await s.open({ role: 'scratch', purpose: 'apply' }).catch((e) => e.message));
  refusals.push(await s.open({ role: 'scratch', purpose: 'nope' }).catch((e) => e.message));
  host.inject('storage.open', { fail: true });
  const failed = await s.open({ role: 'scratch', purpose: 'scratch' }).catch((e) => e.message);
  const live = await s.open({ role: 'provision', purpose: 'isolated-read' });
  const out = { failed, refusals, events: host.events.filter((e) => e.port === 'storage'), state: host.storageState(), seeded: await host.applyWorkspace.readText(['app', 'one.json']) };
  await live.release();
  out.after = host.storageState();
  assert.deepEqual(out, BEFORE_THE_MOVE);
});
const BEFORE_THE_MOVE = {
  failed: "memory host: storage.open failed (injected); its allocation was cleaned up",
  refusals: ["memory host: storage.readText: the preview storage was released","memory host: storage.open: { role, purpose } (apply is the provision role only)","memory host: storage.open: { role, purpose } (apply is the provision role only)"],
  events: [
    {"role":"provision","purpose":"apply","seq":1,"invocation":"invocation-1","port":"storage","op":"open"},
    {"role":"provision","purpose":"apply","method":"writeTextAtomic","keySha256":"055dc9b1b4dddb6332ccbc48d7e58a734e287c1b45cd023b1637cb19d7a5558c","contentSha256":"015abd7f5cc57a2dd94b7590f04ad8084273905ee33ec5cebeae62276a97f862","seq":2,"invocation":"invocation-1","port":"storage","op":"call"},
    {"role":"provision","purpose":"apply","method":"readText","keySha256":"055dc9b1b4dddb6332ccbc48d7e58a734e287c1b45cd023b1637cb19d7a5558c","seq":3,"invocation":"invocation-1","port":"storage","op":"call"},
    {"role":"provision","purpose":"apply","seq":4,"invocation":"invocation-1","port":"storage","op":"release"},
    {"role":"scratch","purpose":"preview","seq":5,"invocation":"invocation-1","port":"storage","op":"open"},
    {"role":"scratch","purpose":"preview","method":"writeTextAtomic","keySha256":"cd65ea2c2ad99e94a85b1b6df72efef9cb2ed0ae933a60c32ce16317f7d7d6aa","contentSha256":"5975cf1bba432391c94667f5886225f69377c0aa8b9fa21fddfb21c89bcf9092","seq":6,"invocation":"invocation-1","port":"storage","op":"call"},
    {"role":"scratch","purpose":"preview","method":"deleteByPrefix","keySha256":"cd65ea2c2ad99e94a85b1b6df72efef9cb2ed0ae933a60c32ce16317f7d7d6aa","seq":7,"invocation":"invocation-1","port":"storage","op":"call"},
    {"role":"scratch","purpose":"preview","seq":8,"invocation":"invocation-1","port":"storage","op":"release"},
    {"disposition":"refused","seq":9,"invocation":"invocation-1","port":"storage","op":"readText"},
    {"disposition":"refused","seq":10,"invocation":"invocation-1","port":"storage","op":"open"},
    {"disposition":"refused","seq":11,"invocation":"invocation-1","port":"storage","op":"open"},
    {"role":"scratch","purpose":"scratch","failed":true,"injected":true,"seq":12,"invocation":"invocation-1","port":"storage","op":"open"},
    {"role":"provision","purpose":"isolated-read","seq":13,"invocation":"invocation-1","port":"storage","op":"open"},
  ],
  state: {"opened":3,"released":2,"allocated":1,"live":1},
  seeded: "{\"a\":1}",
  after: {"opened":3,"released":3,"allocated":0,"live":0},
};
for (const form of ['files', 'handle']) {
  registerSourcesConformance(`memory host (${form})`, async () => {
    const limits = { maxFiles: 8, maxBytes: 64, maxTotalBytes: 100 };
    const host = createMemoryHost({ sources: { form, files: SOURCE_FILES, ...limits } });
    return {
      port: host.ports.sources,
      change: (path, text) => host.setSource(path, text),
      plant: (path, kind) => host.setSourceProblem(path, kind),
      failListing: (prefix, kind) => host.failSourceListing(prefix, kind),
      visits: () => host.sourceVisits(),
      limits,
      finish: finisher(host),
    };
  });
}

registerClockConformance('memory host', async () => {
  const host = createMemoryHost();
  return { port: host.ports.clock, elapse: (ms) => host.time.advance(ms), pendingTimers: host.time.pending };
});
registerEntropyConformance('memory host', async () => ({ port: createMemoryHost().ports.entropy }));
registerPlanFilesConformance('memory plan files', async () => {
  const text = [];
  return { files: planFiles({ report: (s) => text.push(s), sources: [] }), workspace: () => '/work/ws', reported: () => text.join('') };
});
let leaseFolders = 0;
registerLeasesConformance('memory leases', async () => ({ port: createMemoryLeases(), workspace: () => `/work/ws${++leaseFolders}`, appDir: () => `/work/app${++leaseFolders}` }));
registerLanguagesConformance('memory languages', async ({ reachable, fault }) => ({
  port: createMemoryLanguages({ [ORIGIN]: reachable ? { base: 1033, provisioned: [1033, 3082] } : fault ? { fault: new Error('test port unavailable') } : { unreachable: 'HTTP 503' } }).port,
  envUrl: ORIGIN,
}));
test('memory languages: a declared provisioned list the contract does not allow is answered as null (all or nothing)', async () => {
  for (const provisioned of [[], [1033, 0], [1033, 65536], [1033, '3082'], [1033, 1.5], [null]]) {
    const { port } = createMemoryLanguages({ [ORIGIN]: { base: 1033, provisioned } });
    assert.equal(await port.provisionedLanguages(ORIGIN), null, JSON.stringify(provisioned));
  }
  assert.deepEqual(await createMemoryLanguages({ [ORIGIN]: { provisioned: [3082] } }).port.provisionedLanguages(ORIGIN), [3082]);
});
// engine/support/sdk-errors.js over a core of the test's own, whose class is shaped as the SDK's (code first, then message).
registerSdkErrorsConformance('engine sdkErrors over a test core', async () => {
  class SdkError extends Error {
    constructor(code, message) { super(message); this.code = code; this.name = 'SdkError'; }
  }
  return { port: sdkErrorsOf(() => ({ SdkError })) };
});
// The engine's pure inflate and hash as the SDK's promotion codec: what a host that is only ECMAScript hands the SDK.
registerPromotionCodecConformance('memory promotionCodec (the engine\'s pure inflate and hash)', async () => ({ port: createMemoryPromotionCodec() }));
registerCancelConformance('memory host', async () => {
  const host = createMemoryHost();
  return { signal: host.ports.cancel, cancel: host.cancel };
});

// ---- the memory host's own strictness -----------------------------------------------------------------------------------------
test('memory host: assertDone fails on a lease still held, storage still open, a snapshot not released and a sleep waiting', async () => {
  const host = createMemoryHost({ sources: { form: 'handle', files: SOURCE_FILES } });
  const { ports } = host;
  const hold = {};
  const leased = ports.records.withLease('app/1', { family: 'app' }, () => new Promise((resolve) => { hold.open = resolve; }));
  const opened = await ports.storage.open({ role: 'scratch', purpose: 'preview' });
  const snapshot = await ports.sources.snapshot({ include: [], prefixes: ['pages/'] });
  const sleeping = ports.clock.sleep(10_000, { cancel: ports.cancel });
  await new Promise((resolve) => { setImmediate(resolve); });
  const lines = host.problems();
  assert.ok(lines.includes('a lease still held: app app/1'), lines.join('\n'));
  assert.ok(lines.includes('storage still open: preview'));
  assert.ok(lines.includes('a sources snapshot was not released (1)'));
  assert.ok(lines.includes('a sleep still waiting (1)'));
  assert.throws(() => host.assertDone(), /a lease still held/);
  hold.open();
  await leased;
  await opened.release();
  await snapshot.release();
  host.cancel();
  assert.deepEqual(await sleeping, { kind: 'cancelled' });
  host.assertDone();
});

test('memory host: an injection never used fails assertDone, and one the target cannot take is refused when declared', () => {
  const host = createMemoryHost();
  host.inject('records.write', { kind: 'busy' });
  assert.throws(() => host.assertDone(), /an injection at records\.write was never used \(1\)/);
  assert.throws(() => host.inject('records.write', { kind: 'done' }), /not an injection it takes/);
  assert.throws(() => host.inject('http.send', {}), /nothing to inject at http\.send/);
});

test('memory host: misuse is refused with a TypeError and fails assertDone even when the caller caught it', async () => {
  const host = createMemoryHost({ storage: { purposes: ['preview'] } });
  const { ports } = host;
  await assert.rejects(ports.records.read(''), TypeError);
  await assert.rejects(ports.storage.open({ role: 'provision', purpose: 'apply' }), /not one this host declared/);
  await assert.rejects(ports.records.withLease('app/1', { family: 'app', borrow: {} }, () => 1), /only an active handle/);
  await assert.rejects(ports.clock.sleep(-1, { cancel: ports.cancel }), TypeError);
  assert.throws(() => host.assertDone(), /misuse: records\.read/);
  assert.equal(host.takeMisuse().length, 4);
  host.assertDone();
});

test('memory host: a sink entry that is not { code, scalar fields } is a problem; good ones are logged in order with the port calls', async () => {
  const host = createMemoryHost();
  const { ports } = host;
  // A payload naming the log's own fields stays the payload: it cannot relabel or renumber the event that carries it.
  ports.progress({ code: 'STEP', n: 1, port: 'records', op: 'write', seq: 99 });
  await ports.records.read('fence/a');
  ports.warn({ code: 'CAREFUL', detail: 'x' });
  ports.warn({ code: 'nested', detail: { deep: true } });
  const I = 'invocation-1';
  assert.deepEqual(host.events, [
    { seq: 1, invocation: I, port: 'progress', op: 'entry', entry: { code: 'STEP', n: 1, port: 'records', op: 'write', seq: 99 } },
    { seq: 2, invocation: I, port: 'records', op: 'read', name: 'fence/a' },
    { seq: 3, invocation: I, port: 'warn', op: 'entry', entry: { code: 'CAREFUL', detail: 'x' } },
  ]);
  assert.throws(() => host.assertDone(), /warn: the entry is not/);
});

test('memory host: the event log carries sizes, fingerprints and outcomes, never content, and is a copy', async () => {
  const host = createMemoryHost({ invocation: 'inv-7' });
  const { ports } = host;
  const record = new Uint8Array([1, 2, 3]);
  await ports.records.write('fence/a', record, { ifVersion: null });
  const body = Buffer.from('SECRET-BODY-CONTENT');
  host.http.expect({ method: 'POST', path: '/api/data/v9.2/WhoAmI', body, reply: { status: 200, body: { UserId: 'u' } } });
  await ports.http.send({
    method: 'POST', url: `${ORIGIN}/api/data/v9.2/WhoAmI`, headers: {}, body: new Uint8Array(body), audience: 'dataverse',
    deadlineMs: host.time.now() + 1000, maxResponseBytes: 10_000, cancel: createCancelController().signal,
  });
  const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
  const events = host.events;
  assert.deepEqual(events, [
    { seq: 1, invocation: 'inv-7', port: 'records', op: 'write', name: 'fence/a', kind: 'done', version: 'v1', size: 3, sha256: sha(record) },
    { seq: 2, invocation: 'inv-7', port: 'http', op: 'send', attempt: 1, audience: 'dataverse', method: 'POST', url: `${ORIGIN}/api/data/v9.2/WhoAmI`, bodyBytes: body.length, bodySha256: sha(body) },
    { seq: 3, invocation: 'inv-7', port: 'http', op: 'handoff', attempt: 1 },
    { seq: 4, invocation: 'inv-7', port: 'http', op: 'outcome', attempt: 1, disposition: 'handed-off', kind: 'reply', status: 200 },
  ]);
  assert.equal(JSON.stringify(events).includes('SECRET'), false);
  events.length = 0;
  assert.equal(host.events.length, 4);
  host.assertDone();
});

test('memory host: entropy draws, clock reads, cancellation, workspace calls and refusals are logged too', async () => {
  const host = createMemoryHost();
  const { ports } = host;
  const now = ports.clock.now();
  ports.entropy.uuid();
  ports.entropy.bytes(4);
  host.cancel();
  host.cancel();
  const { storage, release } = await ports.storage.open({ role: 'scratch', purpose: 'scratch' });
  await storage.writeTextAtomic(['a', 'b.json'], 'PRIVATE-WORKSPACE-TEXT');
  await release();
  await assert.rejects(storage.readText(['a', 'b.json']), TypeError);
  const refused = await ports.http.send({
    method: 'GET', url: 'https://elsewhere.contoso.com/x', headers: {}, audience: 'dataverse', deadlineMs: now + 1000, maxResponseBytes: 10,
    cancel: createCancelController().signal,
  });
  assert.equal(refused.kind, 'not-sent');
  const sha = (text) => createHash('sha256').update(Buffer.from(text)).digest('hex');
  const shape = host.events.map(({ seq, invocation, ...rest }) => rest);
  assert.deepEqual(shape, [
    { port: 'clock', op: 'now', value: now },
    { port: 'entropy', op: 'uuid' },
    { port: 'entropy', op: 'bytes', n: 4 },
    { port: 'cancel', op: 'cancelled' },
    { port: 'storage', op: 'open', role: 'scratch', purpose: 'scratch' },
    { port: 'storage', op: 'call', role: 'scratch', purpose: 'scratch', method: 'writeTextAtomic', keySha256: sha('["a","b.json"]'), contentSha256: sha('PRIVATE-WORKSPACE-TEXT') },
    { port: 'storage', op: 'release', role: 'scratch', purpose: 'scratch' },
    { port: 'storage', op: 'readText', disposition: 'refused' },
    { port: 'http', op: 'send', attempt: 1, audience: 'dataverse', method: 'GET', url: 'https://elsewhere.contoso.com/x' },
    { port: 'http', op: 'outcome', attempt: 1, disposition: 'refused', kind: 'not-sent', cause: 'refused-url' },
  ]);
  assert.deepEqual(host.events.map((e) => e.seq), shape.map((_, i) => i + 1));
  assert.equal(JSON.stringify(host.events).includes('PRIVATE'), false);
  assert.equal(host.takeMisuse().length, 1);
  assert.throws(() => host.assertDone(), /refused: the url is not allowed/);
});

test('memory host: effects that differ give events that differ — record bytes, workspace keys, effect headers, the lost phase and the handoff', async () => {
  const shape = (host) => host.events.map(({ seq, invocation, ...rest }) => rest);
  // Two writes whose answer was lost after they committed, of different bytes.
  const lostWrite = async (bytes) => {
    const host = createMemoryHost();
    host.inject('records.write', { kind: 'uncertain', committed: true });
    assert.deepEqual(await host.ports.records.write('fence/a', new Uint8Array(bytes), { ifVersion: null }), { kind: 'uncertain' });
    host.assertDone();
    return shape(host);
  };
  assert.notDeepEqual(await lostWrite([1]), await lostWrite([2]), 'two lost writes of different bytes');
  const refusedWrite = async (bytes) => {
    const host = createMemoryHost();
    await host.ports.records.write('fence/a', new Uint8Array([0]), { ifVersion: null });
    assert.deepEqual(await host.ports.records.write('fence/a', new Uint8Array(bytes), { ifVersion: null }), { kind: 'conflict' });
    return shape(host);
  };
  assert.notDeepEqual(await refusedWrite([1]), await refusedWrite([2]), 'two refused writes of different bytes');
  // The same text written under two different workspace keys.
  const workspaceWrite = async (key) => {
    const host = createMemoryHost();
    const { storage, release } = await host.ports.storage.open({ role: 'scratch', purpose: 'scratch' });
    await storage.writeTextAtomic(key, 'same text');
    await release();
    host.assertDone();
    return shape(host);
  };
  const [one, other] = [await workspaceWrite(['a', 'one.json']), await workspaceWrite(['a', 'other.json'])];
  assert.notDeepEqual(one, other, 'one text under two keys');
  assert.equal(JSON.stringify([one, other]).includes('one.json'), false, 'a workspace key is fingerprinted, not logged');
  // An effect header is logged by name and value, every other header only in the digest; the handoff is its own event, and a
  // lost answer keeps its phase.
  const host = createMemoryHost();
  const call = (headers) => ({
    method: 'PATCH', url: `${ORIGIN}/api/data/v9.2/accounts(1)`, headers, body: new Uint8Array([123, 125]), audience: 'dataverse',
    deadlineMs: host.time.now() + 1000, maxResponseBytes: 100, cancel: createCancelController().signal,
  });
  host.http.expect({ method: 'PATCH', path: '/api/data/v9.2/accounts(1)', anyBody: true, lost: { cause: 'reset', phase: 'before-headers' } });
  host.http.expect({ method: 'PATCH', path: '/api/data/v9.2/accounts(1)', anyBody: true, reply: { status: 204 } });
  await host.ports.http.send(call({ 'If-Match': '*', 'X-Trace': 'PRIVATE-TRACE' }));
  await host.ports.http.send(call({ 'If-Match': '*', 'X-Trace': 'PRIVATE-OTHER' }));
  const events = shape(host);
  assert.deepEqual(events.map((e) => e.op), ['send', 'handoff', 'outcome', 'send', 'handoff', 'outcome']);
  assert.deepEqual(events[0].effectHeaders, { 'if-match': ['*'] });
  assert.match(events[0].headersSha256, /^[0-9a-f]{64}$/);
  assert.notEqual(events[0].headersSha256, events[3].headersSha256, 'the digest covers the headers that are not logged');
  assert.equal(JSON.stringify(events).includes('PRIVATE'), false);
  assert.deepEqual([events[1].attempt, events[2].phase, events[2].cause], [1, 'before-headers', 'reset']);
  host.assertDone();
});

test('memory host: a lease request still waiting on another holder fails the end-of-test check', async () => {
  const host = createMemoryHost();
  host.plantLease('fence/a', 'record', 'live');
  const waiting = host.ports.records.withLease('fence/a', { family: 'record' }, () => 'x');
  await new Promise((resolve) => { setImmediate(resolve); });
  assert.ok(host.problems().includes('a lease request still waiting (1)'), host.problems().join('\n'));
  host.releasePlanted('fence/a', 'record');
  assert.deepEqual(await waiting, { kind: 'held', value: 'x' });
  host.assertDone();
});

test('memory host: a sink logs the entry its taker copied — the data descriptor it checked, not what a later read answers', () => {
  const host = createMemoryHost();
  const entry = new Proxy({ code: 'CHECKED' }, {
    get: (target, key) => (key === 'code' ? 'OTHER' : Reflect.get(target, key)),
  });
  host.ports.warn(entry);
  assert.equal(host.events.at(-1).entry.code, 'CHECKED');
  host.assertDone();
});

test('memory host: the fake Web API serves each configured audience\'s origin', async () => {
  const GRAPH = 'https://graph.contoso.com';
  const host = createMemoryHost({ allow: { dataverse: [ORIGIN], graph: [GRAPH] } });
  host.http.expect({ origin: GRAPH, method: 'GET', path: '/v1.0/me', reply: { status: 200 } });
  const answer = await host.ports.http.send({
    method: 'GET', url: `${GRAPH}/v1.0/me`, headers: {}, audience: 'graph', deadlineMs: host.time.now() + 1000, maxResponseBytes: 10,
    cancel: createCancelController().signal,
  });
  assert.equal(answer.status, 200);
  host.assertDone();
});

test('memory host authority: the invocation\'s own approval is matched; a mismatch is not consumed and is not absence', async () => {
  const target = { solution: 'ContosoSolution', app: 'contoso_app' };
  const principal = { user: 'maker' };
  const approval = (id, op, extra = {}) => ({ id, op, target, principal, intentDigest: DIGEST, grantVersion: 'g1', ...extra });
  const host = createMemoryHost({ authority: { approval: 'a1', approvals: [approval('a1', 'app.build'), approval('a2', 'app.build'), approval('old', 'app.build', { expired: true })] } });
  const { authority } = host.ports;
  const request = (extra = {}) => ({ op: 'app.build', target, principal, intentDigest: DIGEST, grantVersion: 'g1', ...extra });

  // Every mismatch against THIS record answers plan-changed and leaves it unspent.
  assert.deepEqual(await authority.claim(request({ intentDigest: 'b'.repeat(64) })), { kind: 'plan-changed' });
  assert.deepEqual(await authority.claim(request({ grantVersion: 'g2' })), { kind: 'plan-changed' });
  assert.deepEqual(await authority.claim(request({ target: { app: 'other_app' } })), { kind: 'plan-changed' });
  assert.deepEqual(await authority.claim(request({ op: 'app.teardown' })), { kind: 'plan-changed' });
  assert.deepEqual(await authority.claim(request({ principal: { user: 'other' } })), { kind: 'refused', reason: 'not-authorized' });
  // Absence is its own answer: an invocation naming a record the authority does not have.
  assert.deepEqual(await host.authorityFor('missing').claim(request()), { kind: 'refused', reason: 'not-found' });
  assert.deepEqual(await host.authorityFor('old').claim(request()), { kind: 'refused', reason: 'expired' });

  const claimed = await authority.claim(request());
  assert.equal(claimed.kind, 'claimed');
  assert.deepEqual(await authority.claim(request()), { kind: 'refused', reason: 'spent' });
  // One hold per target: another approval for the same target waits for the first claim to settle.
  const second = host.authorityFor('a2');
  assert.deepEqual(await second.claim(request()), { kind: 'refused', reason: 'held' });
  assert.match(host.problems().join('\n'), /a claim never settled: app\.build/);
  assert.deepEqual(await authority.settle(claimed.claim, 'done'), { kind: 'settled' });
  await assert.rejects(authority.settle(claimed.claim, 'done'), /settles once/);
  await assert.rejects(authority.settle({}, 'done'), /not one this authority gave/);
  assert.equal(host.takeMisuse().length, 2);
  const next = await second.claim(request());
  assert.equal(next.kind, 'claimed', 'a settled claim frees its target');
  assert.deepEqual(await second.settle(next.claim, 'nothing-sent'), { kind: 'settled' });
  assert.deepEqual(host.claims(), [{ op: 'app.build', settled: 'done' }, { op: 'app.build', settled: 'nothing-sent' }]);
  host.assertDone();
});

test('memory host authority: a lost claim or settle leaves the target held; nothing claims it again until it is reconciled', async () => {
  const target = { solution: 'ContosoSolution', app: 'contoso_app' };
  const principal = { user: 'maker' };
  const request = { op: 'app.build', target, principal, intentDigest: DIGEST, grantVersion: 'g1' };
  const histories = {
    'a lost claim that was applied': async (host, first) => { host.inject('authority.claim', { lost: true, applied: true }); assert.deepEqual(await first.claim(request), { kind: 'unknown' }); },
    'a lost claim that was not applied': async (host, first) => { host.inject('authority.claim', { lost: true, applied: false }); assert.deepEqual(await first.claim(request), { kind: 'unknown' }); },
    'a lost settle that was not applied': async (host, first) => {
      const { claim } = await first.claim(request);
      host.inject('authority.settle', { lost: true, applied: false });
      assert.deepEqual(await first.settle(claim, 'done'), { kind: 'unknown' });
    },
    'a lost settle that was applied': async (host, first) => {
      const { claim } = await first.claim(request);
      host.inject('authority.settle', { lost: true, applied: true });
      assert.deepEqual(await first.settle(claim, 'done'), { kind: 'unknown' });
    },
    'a settle whose outcome is unknown': async (host, first) => {
      const { claim } = await first.claim(request);
      assert.deepEqual(await first.settle(claim, 'unknown'), { kind: 'settled' });
    },
  };
  for (const [name, history] of Object.entries(histories)) {
    const approvals = ['a1', 'a2'].map((id) => ({ id, ...request }));
    const host = createMemoryHost({ authority: { approval: 'a1', approvals } });
    const first = host.ports.authority;
    await history(host, first);
    const claimedBefore = host.events.filter((e) => e.port === 'authority' && e.op === 'claim' && e.kind === 'claimed').length;
    // The same approval again, the same approval from a second worker, and another approval: none may claim the target.
    for (const worker of [first, host.authorityFor('a1'), host.authorityFor('a2')]) {
      const answer = await worker.claim(request);
      assert.notEqual(answer.kind, 'claimed', name);
      assert.equal(answer.kind, 'refused', name);
    }
    assert.equal(host.events.filter((e) => e.port === 'authority' && e.op === 'claim' && e.kind === 'claimed').length, claimedBefore, `${name}: no second claim`);
    assert.deepEqual(host.authorityState().held.map(({ resource, target: held, state }) => ({ resource, target: held, state })), [{ resource: 'contososolution', target, state: 'unknown' }], name);
    // Reconciliation (the host's own, out of band) frees the target; then another approval may claim it.
    host.reconcile(target);
    const after = await host.authorityFor('a2').claim(request);
    assert.equal(after.kind, 'claimed', name);
    await host.authorityFor('a2').settle(after.claim, 'done');
    host.assertDone();
  }
});

test('memory host authority: an unknown settlement is terminal; a rejected claim or settle holds until reconciled', async () => {
  const target = { solution: 'ContosoSolution', app: 'contoso_app' };
  const principal = { user: 'maker' };
  const request = { op: 'app.build', target, principal, intentDigest: DIGEST, grantVersion: 'g1' };
  const make = () => createMemoryHost({ authority: { approval: 'a1', approvals: ['a1', 'a2'].map((id) => ({ id, ...request })) } });
  const secondCannotClaim = async (host, name) => {
    const answer = await host.authorityFor('a2').claim(request);
    assert.deepEqual(answer, { kind: 'refused', reason: 'held' }, name);
    assert.equal(host.authorityState().held.length, 1, name);
  };
  // A lost settle, applied or not, makes the token's settlement unknown for good: settling it again changes nothing.
  for (const applied of [false, true]) {
    const host = make();
    const { claim } = await host.ports.authority.claim(request);
    host.inject('authority.settle', { lost: true, applied });
    assert.deepEqual(await host.ports.authority.settle(claim, 'done'), { kind: 'unknown' });
    await assert.rejects(host.ports.authority.settle(claim, 'done'), TypeError);
    await secondCannotClaim(host, `lost settle, applied: ${applied}`);
  }
  // A settle that reports 'unknown' is terminal too.
  {
    const host = make();
    const { claim } = await host.ports.authority.claim(request);
    assert.deepEqual(await host.ports.authority.settle(claim, 'unknown'), { kind: 'settled' });
    await assert.rejects(host.ports.authority.settle(claim, 'done'), TypeError);
    await secondCannotClaim(host, 'unknown settle');
  }
  // A rejected claim is read as unknown, so it holds the resource: a second worker on another approval cannot claim it.
  for (const applied of [false, true]) {
    const host = make();
    host.inject('authority.claim', { reject: true, applied });
    await assert.rejects(host.ports.authority.claim(request), /rejected/);
    await secondCannotClaim(host, `rejected claim, applied: ${applied}`);
    host.reconcile(target);
    const after = await host.authorityFor('a2').claim(request);
    assert.equal(after.kind, 'claimed');
    await host.authorityFor('a2').settle(after.claim, 'done');
  }
  // A rejected settle is the same as a lost one.
  {
    const host = make();
    const { claim } = await host.ports.authority.claim(request);
    host.inject('authority.settle', { reject: true, applied: false });
    await assert.rejects(host.ports.authority.settle(claim, 'done'), /rejected/);
    await assert.rejects(host.ports.authority.settle(claim, 'done'), TypeError);
    await secondCannotClaim(host, 'rejected settle');
  }
});

test('memory host authority: settlement only from the active owner and generation; the hold is on the solution', async () => {
  const principal = { user: 'maker' };
  const base = { op: 'app.build', principal, intentDigest: DIGEST, grantVersion: 'g1' };
  const a = { ...base, target: { solution: 'ContosoSolution', app: 'contoso_app' } };
  const b = { ...base, target: { solution: 'contososolution', app: 'contoso_other' } };
  const host = createMemoryHost({ authority: { approval: 'a1', approvals: [{ id: 'a1', ...a }, { id: 'a2', ...a }, { id: 'b1', ...b }] } });
  // Another app in the same solution (the unique name compares without case) is the same serialized resource: held.
  const first = await host.ports.authority.claim(a);
  assert.equal(first.kind, 'claimed');
  assert.deepEqual(await host.authorityFor('b1').claim(b), { kind: 'refused', reason: 'held' });
  assert.deepEqual(host.authorityState().held.map(({ resource, state }) => ({ resource, state })), [{ resource: 'contososolution', state: 'claimed' }]);
  // After an unknown and a reconciliation, a new owner holds a new generation; the old token cannot settle it.
  assert.deepEqual(await host.ports.authority.settle(first.claim, 'unknown'), { kind: 'settled' });
  host.reconcile(a.target);
  const second = await host.authorityFor('a2').claim(a);
  assert.equal(second.kind, 'claimed');
  await assert.rejects(host.ports.authority.settle(first.claim, 'done'), TypeError);
  assert.equal(host.authorityState().held[0].state, 'claimed');
  assert.notEqual(host.authorityState().held[0].generation, 1);
  assert.deepEqual(await host.authorityFor('a2').settle(second.claim, 'done'), { kind: 'settled' });
  assert.deepEqual(host.authorityState().held, []);
  host.takeMisuse();
  host.assertDone();
});

test('memory host authority: an approval is copied at registration; editing the fixture afterwards changes nothing', async () => {
  const target = { solution: 'ContosoSolution', app: 'contoso_app' };
  const principal = { user: 'maker' };
  const approval = { id: 'a1', op: 'app.build', target, principal, intentDigest: DIGEST, grantVersion: 'g1' };
  const host = createMemoryHost({ authority: { approvals: [approval] } });
  const { id, ...asked } = approval;
  target.app = 'edited_app';
  principal.user = 'someone-else';
  assert.equal(id, 'a1');
  assert.deepEqual(await host.ports.authority.claim({ ...asked, target: { solution: 'ContosoSolution', app: 'edited_app' }, principal: { user: 'someone-else' } }), { kind: 'refused', reason: 'not-authorized' });
  const answer = await host.ports.authority.claim({ ...asked, target: { solution: 'ContosoSolution', app: 'contoso_app' }, principal: { user: 'maker' } });
  assert.equal(answer.kind, 'claimed');
  await host.ports.authority.settle(answer.claim, 'done');
  host.assertDone();
  // An approval whose target names no solution has no resource to hold: refused at registration.
  assert.throws(() => createMemoryHost({ authority: { approvals: [{ ...approval, target: { app: 'contoso_app' } }] } }), /solution/);
});

test('memory host: grant answers the listed app, null for another, and an injected rejection rejects', async () => {
  const host = createMemoryHost({ grant: { contoso_app: { rights: ['build'], version: 'g7' } } });
  const { grant } = host.ports;
  assert.deepEqual(await grant.rightsFor({ app: 'contoso_app' }), { rights: ['build'], version: 'g7' });
  assert.equal(await grant.rightsFor({ app: 'other_app' }), null);
  host.inject('grant.rightsFor', { reject: true });
  await assert.rejects(grant.rightsFor({ app: 'contoso_app' }), /rejected \(injected\)/);
  host.assertDone();
});

test('memory host: the same seed gives the same entropy; another seed does not', () => {
  const draw = (seed) => { const { entropy } = createMemoryHost({ seed }).ports; return [entropy.uuid(), [...entropy.bytes(8)]]; };
  assert.deepEqual(draw(7), draw(7));
  assert.notDeepEqual(draw(7), draw(8));
});

test('memory host: time moves only when the test advances it, and timers fire at their own due time', async () => {
  const host = createMemoryHost();
  const { clock } = host.ports;
  const t0 = clock.now();
  const seen = [];
  const a = clock.sleep(300, { cancel: host.ports.cancel }).then(() => seen.push(['a', clock.now() - t0]));
  const b = clock.sleep(100, { cancel: host.ports.cancel }).then(() => seen.push(['b', clock.now() - t0]));
  await new Promise((resolve) => { setTimeout(resolve, 20); });
  assert.equal(clock.now(), t0);
  await host.time.advance(500);
  await Promise.all([a, b]);
  assert.deepEqual(seen, [['b', 100], ['a', 300]]);
  assert.equal(clock.now() - t0, 500);
  host.assertDone();
});
