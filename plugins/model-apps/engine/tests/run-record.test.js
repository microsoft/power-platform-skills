'use strict';
// The run record that carries the journal (engine/journal/run-record.js): the journal contract over it, and the
// mixed-fleet cases — today's writers (helpers/legacy-run-workers.js) and the v3 writer on ONE record in a fake of the
// service's store (helpers/fake-run-table.js). No timer runs: the store's clock is moved by the test, and every
// interleaving is written out in order.
const test = require('node:test');
const assert = require('node:assert/strict');
const { runJournalContract } = require('./helpers/journal-contract.js');
const { createFakeRunTable } = require('./helpers/fake-run-table.js');
const { entryValue, planOf } = require('./helpers/entry-values.js');
const { createLegacyWorker, adminDelete } = require('./helpers/legacy-run-workers.js');
const { createViewsEnvironment, viewBody, idOf } = require('./helpers/views-environment.js');
const { openRunRecord, decodeRecord, RUN_BUSY, RUN_HELD, RUN_FENCED, RUN_RELEASE_REFUSED, RUN_RECORD_STATE_UNKNOWN, RUN_RECORD_INCOMPATIBLE } = require('../journal/run-record.js');
const { createJsonCodec } = require('../journal/json-codec.js');
const { createOneOperation } = require('../operations/create-one.js');
const { sha256Hex } = require('../pages/sha256.js');
const { JOURNAL_VERSION_UNKNOWN, JOURNAL_WRITE_FAILED } = require('../ports/journal.js');
const { compactValue } = require('../journal/entry-state.js');

const SOLUTION = 'ContosoSupportDesk';
const MINUTE = 60 * 1000;
const TTL = 600;
// Every create these tests make, planned at admission so the record's budget covers it.
const PLAN = planOf('view:a', 'view:b', 'view:c', 'view:p', 'view:contoso_a:open');
const run = (runId, extra = {}) => ({ runId, secret: `secret-of-${runId}`, host: 'service', instance: `worker-${runId}`, ttlSeconds: TTL, plan: PLAN, ...extra });
const codec = () => createJsonCodec();
const recordOf = (table) => { const row = table.rows.get(SOLUTION); return row ? JSON.parse(row.text) : null; };
const writesOf = (table) => table.writes(SOLUTION).length;

runJournalContract('run record (fake service store)', async () => {
  const table = createFakeRunTable();
  const { handle } = await openRunRecord({ store: table.bind(SOLUTION), maxChars: 1048576 }).admit(run('contract', { plan: { creates: [], entries: [{ scope: 'environment:contoso/operation:1', maxChars: 2000 }] } }));
  return {
    durable: true,
    open: ({ schemaVersion = 1, maxBytes } = {}) => handle.journal(createJsonCodec({ schemaVersion, maxBytes })),
    restart: () => {},
    failNextWrite: ({ committed }) => { table.failNext('update', { committed }); },
    age: () => { table.advance(24 * 60 * MINUTE); },
    // The run record cannot read another operation's entry, so it never drops one (engine/journal/entry-history.js).
    keepsUnknownOnRelease: true,
  };
});

// A v3 run that recorded the intent of a create and may have sent it: create-one stopped at `sending`.
async function v3RunWithUnknownWrite(table, runId = 'run-new') {
  const rr = openRunRecord({ store: table.bind(SOLUTION), maxChars: 1048576 });
  const { handle } = await rr.admit(run(runId));
  const j = handle.journal(codec());
  await j.begin('create-one:view:a', entryValue('created', { id: 'id-a' }));
  const { record } = await j.begin('create-one:view:b', entryValue('begun', { id: 'id-b' }));
  await j.replace('create-one:view:b', record.revision, entryValue('sending', { id: 'id-b' }));
  return { rr, handle };
}

test.describe('A v3 run holds after an unknown write; today\'s writers arrive', () => {
  test('the current fleet cannot take, renew or clear the hold, live or expired: it refuses and writes nothing', async () => {
    const table = createFakeRunTable();
    await v3RunWithUnknownWrite(table); // the worker stops here: its process ended, the record stays `running`
    const before = table.rows.get(SOLUTION);
    const g1 = createLegacyWorker({ table, solution: SOLUTION, generation: 'g1', instance: 'old-1' });
    assert.deepEqual(await g1.start({ runId: 'run-old' }), { status: 'COORDINATION_UNAVAILABLE', reason: 'incompatible' });
    table.advance(TTL * 1000 + MINUTE);
    assert.deepEqual(await g1.start({ runId: 'run-old-2' }), { status: 'COORDINATION_UNAVAILABLE', reason: 'incompatible' });
    assert.deepEqual(table.rows.get(SOLUTION), before, 'the record is untouched: same ETag, same text');
  });

  test('the same when the v3 run finished with the write still open (state `held`)', async () => {
    const table = createFakeRunTable();
    const { handle } = await v3RunWithUnknownWrite(table);
    assert.deepEqual(await handle.finish({ outcome: 'failed' }), { state: 'held', open: ['create-one:view:b'], obligations: ['create-one:view:a', 'create-one:view:b'] });
    const before = table.rows.get(SOLUTION);
    const g1 = createLegacyWorker({ table, solution: SOLUTION, generation: 'g1', instance: 'old-1' });
    assert.equal((await g1.start({ runId: 'run-old' })).status, 'COORDINATION_UNAVAILABLE');
    assert.deepEqual(table.rows.get(SOLUTION), before);
  });

  test('HAZARD: the older fleet takes an expired v3 hold over and its whole-value write drops the journal — drain it first', async () => {
    const table = createFakeRunTable();
    await v3RunWithUnknownWrite(table);
    const g0 = createLegacyWorker({ table, solution: SOLUTION, generation: 'g0', instance: 'older-1' });
    assert.equal((await g0.start({ runId: 'run-older' })).status, 'SOLUTION_BUSY', 'while it is renewed the older fleet waits');
    table.advance(TTL * 1000 + MINUTE);
    assert.deepEqual(await g0.start({ runId: 'run-older' }), { status: 'claimed', tookOver: 'run-new' });
    const after = recordOf(table);
    assert.equal(after.v, 2);
    assert.equal(after.journal, undefined, 'the intent of the unknown create is gone');
  });

  test('HAZARD: the older fleet takes a `held` v3 record (which it cannot read) once it is ten minutes old', async () => {
    const table = createFakeRunTable();
    const { handle } = await v3RunWithUnknownWrite(table);
    await handle.finish({ outcome: 'failed' });
    const g0 = createLegacyWorker({ table, solution: SOLUTION, generation: 'g0', instance: 'older-1' });
    assert.equal((await g0.start({ runId: 'run-older' })).status, 'SOLUTION_BUSY');
    table.advance(10 * MINUTE);
    assert.equal((await g0.start({ runId: 'run-older' })).status, 'claimed');
    assert.equal(recordOf(table).journal, undefined);
  });

  test('HAZARD: today\'s administrator release (a conditional delete) destroys the evidence; the evidenced release keeps it', async () => {
    const table = createFakeRunTable();
    const { rr } = await v3RunWithUnknownWrite(table);
    table.advance(TTL * 1000 + MINUTE);
    const first = await rr.inspect();
    table.advance(3 * MINUTE);
    const second = await rr.inspect();
    // Evidence: the row at id-b holds the intended content, and a view's second create under the id is refused, so the
    // request still outstanding is bounded by the row: the create is settled as made (its publish still owed).
    const out = await rr.releaseByEvidence({ first, second, by: 'admin', settle: async (scope, v) => ({ value: { ...v, phase: 'created', dispatches: v.dispatches.map((d) => ({ ...d, status: 'row-bounded' })) } }) });
    assert.deepEqual(out, { released: true, settled: ['create-one:view:b'], obligations: [] });
    const kept = recordOf(table);
    assert.equal(kept.state, 'ended');
    assert.deepEqual(Object.keys(kept.journal).sort(), ['create-one:view:a', 'create-one:view:b']);
    await adminDelete(table, SOLUTION);
    assert.equal(table.rows.get(SOLUTION), undefined, 'a delete leaves nothing to read: every binding and incarnation is lost');
  });
});

test.describe('Today\'s writer holds; the v3 writer arrives', () => {
  test('busy while renewed, held once expired, taken only after it ended — and nothing written before', async () => {
    const table = createFakeRunTable();
    const g1 = createLegacyWorker({ table, solution: SOLUTION, generation: 'g1', instance: 'old-1' });
    assert.equal((await g1.start({ runId: 'run-old' })).status, 'claimed');
    const rr = openRunRecord({ store: table.bind(SOLUTION), maxChars: 1048576 });
    await assert.rejects(rr.admit(run('run-new')), (e) => e.code === RUN_BUSY && e.held.runId === 'run-old');
    table.advance(2 * MINUTE);
    await g1.renew();
    g1.crash();
    table.advance(TTL * 1000);
    const writes = writesOf(table);
    await assert.rejects(rr.admit(run('run-new')), (e) => e.code === RUN_HELD && e.held.runId === 'run-old' && /evidenced release/.test(e.message));
    assert.equal(writesOf(table), writes, 'a held v2 record is not written');
    // A second run of today's writer, after the first ended, and then the v3 writer.
    await adminDelete(table, SOLUTION);
    await g1.start({ runId: 'run-old-2' });
    await g1.finish('succeeded');
    const { handle } = await rr.admit(run('run-new'));
    assert.equal(recordOf(table).v, 3);
    assert.equal(handle.runId, 'run-new');
  });
});

test.describe('Finished-run turnover keeps the evidence', () => {
  test('a v3 run ends; the next v3 run inherits every binding and obligation', async () => {
    const table = createFakeRunTable();
    const rr = openRunRecord({ store: table.bind(SOLUTION), maxChars: 1048576 });
    const first = await rr.admit(run('run-1'));
    const j = first.handle.journal(codec());
    await j.begin('create-one:view:a', entryValue('published', { id: 'id-a' }));
    await j.begin('create-one:view:c', entryValue('created', { id: 'id-c' }));
    assert.deepEqual(await first.handle.finish({ outcome: 'succeeded' }), { state: 'ended', open: [], obligations: ['create-one:view:c'] });
    const evidence = recordOf(table).journal;

    const second = await rr.admit(run('run-2'));
    assert.equal(second.carried, 2);
    const a = evidence['create-one:view:a'];
    assert.deepEqual(recordOf(table).journal, { ...evidence, 'create-one:view:a': { ...a, v: compactValue(a.v) } }, 'the entries are carried across the turnover, the published one as its binding');
    assert.deepEqual(second.obligations, ['create-one:view:c']);
    const j2 = second.handle.journal(codec());
    assert.equal((await j2.read('create-one:view:a')).value.id, 'id-a');
    assert.equal((await j2.read('create-one:view:c')).value.phase, 'created', 'the publish still owed is still owed');
    // The first run is fenced: its handle can no longer write.
    await assert.rejects(first.handle.renew(), { code: RUN_FENCED });
    // ... nor read or write its journal.
    await assert.rejects(j.read('create-one:view:c'), { code: RUN_FENCED });
    await assert.rejects(j.replace('create-one:view:c', '1', entryValue('published', { id: 'id-c' })), (e) => e.code === JOURNAL_WRITE_FAILED && e.cause.code === RUN_FENCED);
  });

  test('today\'s writer cannot take a finished v3 record (so it cannot drop it): ship the v3 reader to the whole fleet first', async () => {
    const table = createFakeRunTable();
    const rr = openRunRecord({ store: table.bind(SOLUTION), maxChars: 1048576 });
    const { handle } = await rr.admit(run('run-1'));
    await handle.journal(codec()).begin('create-one:view:a', entryValue('published'));
    await handle.finish({ outcome: 'succeeded' });
    const before = table.rows.get(SOLUTION);
    const g1 = createLegacyWorker({ table, solution: SOLUTION, generation: 'g1', instance: 'old-1' });
    assert.equal((await g1.start({ runId: 'run-old' })).status, 'COORDINATION_UNAVAILABLE');
    assert.deepEqual(table.rows.get(SOLUTION), before);
  });

  test('HAZARD: the naive layout (version 2 plus a journal member) loses the evidence when today\'s writer starts the next run', async () => {
    const table = createFakeRunTable();
    table.plant(SOLUTION, JSON.stringify({ v: 2, runId: 'run-1', state: 'ended', outcome: 'succeeded', instance: 'w', ttlSeconds: TTL, journal: { 'create-one:view:a': { phase: 'published', incarnation: 2 } } }));
    const g1 = createLegacyWorker({ table, solution: SOLUTION, generation: 'g1', instance: 'old-1' });
    assert.equal((await g1.start({ runId: 'run-old' })).status, 'claimed');
    assert.equal(recordOf(table).journal, undefined);
  });
});

test.describe('A worker restarts after an unknown write and reads the record again', () => {
  test('the hold is seen by every host; an evidenced release keeps the open create as an obligation, and the next run makes one row', async () => {
    const table = createFakeRunTable();
    const env = createViewsEnvironment();
    const ids = idOf(sha256Hex);
    const key = 'view:contoso_a:open';
    const rr = openRunRecord({ store: table.bind(SOLUTION), maxChars: 1048576 });
    const { handle } = await rr.admit(run('run-1'));
    // The create is sent and the server commits it; the answer is lost and the worker's process ends before it reads.
    let sentOnce = false;
    const crashing = {
      ...env.port,
      async create(...a) { await env.port.create(...a); sentOnce = true; throw new Error('no answer'); },
      async readSaved(id) { if (sentOnce) throw new Error('the worker stopped'); return env.port.readSaved(id); },
    };
    await assert.rejects(createOneOperation({ journal: handle.journal(codec()), environment: crashing, idOf: ids, sha256Hex, now: () => 0, kind: 'view' })({ key, entity: 'contoso_a', body: viewBody('contoso_a', 1) }), /stopped/);
    // A restarted worker has no secret (a hosted worker keeps none): to it, and to any other host, the solution is in use, then held.
    const restarted = openRunRecord({ store: table.bind(SOLUTION), maxChars: 1048576 });
    await assert.rejects(restarted.admit(run('run-2')), { code: RUN_BUSY });
    table.advance(TTL * 1000 + MINUTE);
    const first = await restarted.inspect();
    await assert.rejects(restarted.admit(run('run-2')), (e) => e.code === RUN_HELD && e.held.runId === 'run-1');
    assert.equal(first.record.journal[`create-one:${key}`].v.phase, 'sending');
    table.advance(3 * MINUTE);
    const second = await restarted.inspect();
    // Evidence for a create under a deterministic id: present with the intended content proves it was made, and — a view's
    // second create under the id being refused — bounds the request that may still arrive.
    const settle = async (scope, v) => {
      const row = await env.port.readSaved(v.id);
      if (!row) return { obligation: true };
      return row.name === 'View 1' ? { value: { ...v, phase: 'created', dispatches: v.dispatches.map((d) => ({ ...d, status: 'row-bounded' })) } } : { unknown: 'other content at the id' };
    };
    assert.deepEqual(await restarted.releaseByEvidence({ first, second, settle, by: 'service' }), { released: true, settled: [`create-one:${key}`], obligations: [] });
    assert.deepEqual(recordOf(table).obligations, [`create-one:${key}`], 'the publish it still owes is the next run\'s obligation');
    const next = await restarted.admit(run('run-2'));
    const result = await createOneOperation({ journal: next.handle.journal(codec()), environment: env.port, idOf: ids, sha256Hex, now: () => 0, kind: 'view' })({ key, entity: 'contoso_a', body: viewBody('contoso_a', 1) });
    assert.equal(result.status, 'published');
    assert.equal(env.sent.filter(([op2]) => op2 === 'create').length, 1, 'exactly one create was ever sent');
  });

  test('a publish that may have been dispatched is released neither by absence nor by a claim that it was answered', async () => {
    const table = createFakeRunTable();
    const rr = openRunRecord({ store: table.bind(SOLUTION), maxChars: 1048576 });
    const { handle } = await rr.admit(run('run-1'));
    await handle.journal(codec()).begin('create-one:view:p', entryValue('publish-dispatched', { id: 'id-p' }));
    table.advance(TTL * 1000 + MINUTE);
    const first = await rr.inspect();
    table.advance(3 * MINUTE);
    const second = await rr.inspect();
    const before = table.rows.get(SOLUTION);
    await assert.rejects(rr.releaseByEvidence({ first, second, by: 'service', settle: async () => ({ unknown: 'the published layer does not show it' }) }), (e) => e.code === RUN_RELEASE_REFUSED && e.unknown.length === 1);
    // The published layer showing the content is not this request's answer: only the request's own answer says so.
    const answered = async (scope, v) => ({ value: { ...v, phase: 'published', dispatches: v.dispatches.map((d) => ({ ...d, status: 'answered' })) } });
    await assert.rejects(rr.releaseByEvidence({ first, second, by: 'service', settle: answered }), (e) => e.code === RUN_RELEASE_REFUSED && /own answer/.test(e.message));
    await assert.rejects(rr.releaseByEvidence({ first, second, by: 'service', settle: async () => ({ obligation: true }) }), (e) => e.code === RUN_RELEASE_REFUSED && /needs a person/.test(e.message));
    assert.deepEqual(table.rows.get(SOLUTION), before);
  });

  test('an evidenced release needs the record unrenewed for its lifetime, two reads apart, of one version', async () => {
    const table = createFakeRunTable();
    const { rr, handle } = await v3RunWithUnknownWrite(table);
    const settle = async (s, v) => ({ value: { ...v, phase: 'created' } });
    let first = await rr.inspect();
    table.advance(3 * MINUTE);
    await assert.rejects(rr.releaseByEvidence({ first, second: await rr.inspect(), settle, by: 'x' }), /lifetime/);
    table.advance(TTL * 1000);
    first = await rr.inspect();
    await assert.rejects(rr.releaseByEvidence({ first, second: await rr.inspect(), settle, by: 'x' }), /apart/);
    table.advance(3 * MINUTE);
    await handle.renew(); // the run was alive after all
    await assert.rejects(rr.releaseByEvidence({ first, second: await rr.inspect(), settle, by: 'x' }), /changed between/);
  });
});

test.describe('A record from a future version is refused and never overwritten', () => {
  const cases = [
    ['a higher version number', { v: 4, runId: 'r', state: 'ended', outcome: 'succeeded' }],
    ['a v3 record with a member this engine does not know', { v: 3, runId: 'r', state: 'ended', outcome: 'succeeded', instance: 'w', ttlSeconds: TTL, holder: { host: 'service', proof: 'p' }, reservedChars: 0, seq: 1, journal: {}, obligations: [], fence: 'r:1', gen: 1, carry: [], chain2: 7 }],
    ['a v3 journal entry of a shape this engine does not know', { v: 3, runId: 'r', state: 'ended', outcome: 'succeeded', instance: 'w', ttlSeconds: TTL, holder: { host: 'service', proof: 'p' }, reservedChars: 0, seq: 1, journal: { s: { r: 1, s: 1, v: {}, chain: 'x' } }, obligations: [], fence: 'r:1', gen: 1, carry: [] }],
  ];
  for (const [label, record] of cases) {
    test(label, async () => {
      const table = createFakeRunTable();
      table.plant(SOLUTION, JSON.stringify(record));
      const before = table.rows.get(SOLUTION);
      const rr = openRunRecord({ store: table.bind(SOLUTION), maxChars: 1048576 });
      await assert.rejects(rr.admit(run('run-new')), { code: JOURNAL_VERSION_UNKNOWN });
      await assert.rejects(rr.resume({ runId: 'r', secret: 'x' }), { code: JOURNAL_VERSION_UNKNOWN });
      assert.throws(() => decodeRecord(before.text), { code: JOURNAL_VERSION_UNKNOWN });
      assert.deepEqual(table.rows.get(SOLUTION), before);
      assert.equal(writesOf(table), 0);
    });
  }

  // The service's finished record says `state: "succeeded"` and carries no `outcome`; this engine knows only `running`
  // and `ended` of today's states, and does not guess the rest of the service's vocabulary. A state it does not know
  // is a record it cannot take over: typed, naming the state, and nothing written.
  test('a v2 record in a state this engine does not know (the service\'s `succeeded`) is not taken over, and the state is named', async () => {
    const table = createFakeRunTable();
    const observed = { v: 2, fence: 'f-1', runId: 'run-0', instance: 'w0', gen: 3, ttlSeconds: TTL, identity: { kind: 'apply', digest: 'd', specSha256: 'e'.repeat(64), options: {} },
      state: 'succeeded', startedAt: 1, updatedAt: 2, completedAt: 3, eventCount: 1, recentEvents: [], progress: {}, response: 'r' };
    table.plant(SOLUTION, JSON.stringify(observed));
    const before = table.rows.get(SOLUTION);
    const rr = openRunRecord({ store: table.bind(SOLUTION), maxChars: 1048576 });
    const named = (e) => e.code === RUN_RECORD_STATE_UNKNOWN && e.state === 'succeeded' && /"succeeded"/.test(e.message);
    assert.throws(() => decodeRecord(before.text), named);
    await assert.rejects(rr.admit(run('run-new')), named);
    await assert.rejects(rr.inspect(), named);
    assert.deepEqual(table.rows.get(SOLUTION), before);
    assert.equal(writesOf(table), 0);
  });

  test('a run whose record a newer writer replaced is fenced on its next write', async () => {
    const table = createFakeRunTable();
    const { handle } = await v3RunWithUnknownWrite(table);
    const row = table.rows.get(SOLUTION);
    await table.update(SOLUTION, JSON.stringify({ ...JSON.parse(row.text), v: 4 }), row.etag);
    const before = table.rows.get(SOLUTION);
    await assert.rejects(handle.renew(), { code: JOURNAL_VERSION_UNKNOWN });
    assert.deepEqual(table.rows.get(SOLUTION), before);
  });
});

test.describe('Races between v3 writers', () => {
  test('two engines of one run replace one revision: exactly one wins', async () => {
    const table = createFakeRunTable();
    const { handle } = await openRunRecord({ store: table.bind(SOLUTION), maxChars: 1048576 }).admit(run('run-1'));
    const { record } = await handle.journal(codec()).begin('create-one:view:a', entryValue('begun'));
    const results = await Promise.all([1, 2, 3].map((n) => handle.journal(codec()).replace('create-one:view:a', record.revision, entryValue('sending', { at: n }))));
    assert.equal(results.filter((r) => r.ok).length, 1);
    assert.equal(results.filter((r) => !r.ok).length, 2);
  });

  test('two runs admitted at once on a free solution: one holds, the other is told it is busy', async () => {
    const table = createFakeRunTable();
    const a = openRunRecord({ store: table.bind(SOLUTION), maxChars: 1048576 });
    const b = openRunRecord({ store: table.bind(SOLUTION), maxChars: 1048576 });
    const results = await Promise.allSettled([a.admit(run('run-a')), b.admit(run('run-b'))]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(results.find((r) => r.status === 'rejected').reason.code, RUN_BUSY);
  });

  test('two runs admitted at once after a finished run: one carries the evidence, the other is busy', async () => {
    const table = createFakeRunTable();
    const rr = openRunRecord({ store: table.bind(SOLUTION), maxChars: 1048576 });
    const { handle } = await rr.admit(run('run-0'));
    await handle.journal(codec()).begin('create-one:view:a', entryValue('published'));
    await handle.finish({ outcome: 'succeeded' });
    const results = await Promise.allSettled([rr.admit(run('run-a')), rr.admit(run('run-b'))]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    assert.deepEqual(Object.keys(recordOf(table).journal), ['create-one:view:a']);
  });
});


test('every number the record holds has a longest form the budget reserves: a stored number that is not a safe count is refused', async () => {
  for (const [what, spoil] of [
    ['gen', (r) => { r.gen = -9.007199254740991e300; }],
    ['seq', (r) => { r.seq = 1.5; }],
    ['reservedChars', (r) => { r.reservedChars = -1; }],
    ['an entry\'s revision', (r) => { r.journal['create-one:view:a'].r = 1e300; }],
  ]) {
    const table = createFakeRunTable();
    const rr = openRunRecord({ store: table.bind(SOLUTION), maxChars: 1048576 });
    const { handle } = await rr.admit(run('run-1'));
    await handle.journal(codec()).begin('create-one:view:a', entryValue('published', { id: 'id-a' }));
    await handle.finish({ outcome: 'succeeded' });
    const record = recordOf(table);
    spoil(record);
    table.plant(SOLUTION, JSON.stringify(record));
    const before = table.rows.get(SOLUTION);
    await assert.rejects(rr.admit(run('run-2')), (e) => [RUN_RECORD_INCOMPATIBLE, JOURNAL_VERSION_UNKNOWN].includes(e.code), what);
    assert.deepEqual(table.rows.get(SOLUTION), before, `${what}: left as it is`);
  }
});
