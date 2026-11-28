'use strict';
// What the run record does with state it does not understand, with obligations a run inherits, and with authority when
// the same run is continued by a second process (engine/journal/run-record.js, engine/journal/entry-state.js).
//
// Every rule here is about holding: an entry the engine cannot read as finished keeps the solution held, an inherited
// obligation is carried until it is settled, an older process of a run can no longer write or send, and two rows for
// one solution are never resolved by picking one.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeRunTable } = require('./helpers/fake-run-table.js');
const { entryValue, planOf, planned } = require('./helpers/entry-values.js');
const {
  openRunRecord, reconcileEntry, RUN_FENCED, RUN_RELEASE_REFUSED, RUN_RECORD_AMBIGUOUS, RUN_OBLIGATIONS_UNSETTLED,
  RUN_PLAN_CHANGED,
} = require('../journal/run-record.js');
const { createJsonCodec } = require('../journal/json-codec.js');
const { compact } = require('../journal/run-budget.js');
const REGISTER = require('../contract/create-kinds.json');
const { JOURNAL_RELEASE_REFUSED } = require('../ports/journal.js');

const SOLUTION = 'contoso_solution';
const TTL = 600;
const codec = (schemaVersion = 1) => createJsonCodec({ schemaVersion });
const run = (runId, keys = ['view:a', 'view:b'], extra = {}) => ({ runId, secret: `secret-of-${runId}`, host: 'service', instance: `worker-${runId}`, ttlSeconds: TTL, plan: planOf(...keys), ...extra });
const open = (table) => openRunRecord({ store: table.bind(SOLUTION), maxChars: 1048576 });
const stored = (table) => JSON.parse(table.rows.get(SOLUTION).text);
// An entry a newer engine wrote into the record of a running run (this engine refuses to write one it does not
// understand, so the test plants it as that newer writer would have).
function plantEntry(table, scope, s, v) {
  const rec = stored(table);
  rec.journal[scope] = { r: rec.seq, s, v };
  table.plant(SOLUTION, JSON.stringify(rec));
}

// Entries this engine does not understand, each of which must hold the solution.
const UNKNOWN = [
  ['a phase it does not know', 'create-one:view:a', 1, { ...entryValue('published'), phase: 'publish-verified' }],
  ['a value schema it does not know', 'create-one:view:a', 1, { ...entryValue('published'), schemaVersion: 9 }],
  ['an operation it does not know', 'rename-one:view:a', 1, entryValue('published')],
  ['a codec version it does not know', 'create-one:view:a', 2, entryValue('published')],
  ['a value member it does not know', 'create-one:view:a', 1, { ...entryValue('published'), supersededBy: 'id-z' }],
  ['a phase its dispatches contradict', 'create-one:view:a', 1, { ...entryValue('published'), dispatches: [] }],
  ['a kind the create register does not hold', 'create-one:view:a', 1, entryValue('published', { kind: 'future-kind' })],
];

for (const [label, scope, s, value] of UNKNOWN) {
  test(`an entry with ${label} keeps the solution held at finish, and is listed`, async () => {
    const table = createFakeRunTable();
    const rr = open(table);
    const { handle } = await rr.admit(run('run-1', ['view:a']));
    plantEntry(table, scope, s, value);
    const out = await handle.finish({ outcome: 'succeeded' });
    assert.equal(out.state, 'held');
    assert.deepEqual(stored(table).obligations, [scope]);
    assert.equal(stored(table).outcome, 'unknown');
  });
}

test('an evidenced release refuses an entry it does not understand, whatever the evidence says', async () => {
  const table = createFakeRunTable();
  const rr = open(table);
  const { handle } = await rr.admit(run('run-1'));
  plantEntry(table, 'create-one:view:a', 1, { ...entryValue('published'), phase: 'publish-verified' });
  await handle.journal(codec()).begin('create-one:view:b', entryValue('sending', { id: 'id-b' }));
  await handle.finish({ outcome: 'succeeded' });
  table.advance(TTL * 1000 + 1);
  const first = await rr.inspect();
  table.advance(120000);
  const settle = async (scope, v) => ({ value: { ...v, phase: 'created', dispatches: v.dispatches.map((d) => ({ ...d, status: 'row-bounded' })) } });
  await assert.rejects(rr.releaseByEvidence({ first, second: await rr.inspect(), settle, by: 'admin' }), (e) => e.code === RUN_RELEASE_REFUSED && /does not understand|not one this engine/.test(e.message));
  assert.equal(stored(table).state, 'held', 'nothing was released');
});

test('a published, fully answered entry of a kind the register does not hold is never released by evidence or compacted away', async () => {
  const future = entryValue('published', { kind: 'future-kind', id: 'id-f' });
  const table = createFakeRunTable();
  const rr = open(table);
  const { handle } = await rr.admit(run('run-1'));
  await handle.journal(codec()).begin('create-one:view:b', entryValue('sending', { id: 'id-b' }));
  plantEntry(table, 'create-one:future:f', 1, future);
  await handle.finish({ outcome: 'succeeded' });
  table.advance(TTL * 1000 + 1);
  const first = await rr.inspect();
  table.advance(120000);
  const settle = async (scope, v) => ({ value: { ...v, phase: 'created', dispatches: v.dispatches.map((d) => ({ ...d, status: 'row-bounded' })) } });
  await assert.rejects(rr.releaseByEvidence({ first, second: await rr.inspect(), settle, by: 'admin' }), (e) => e.code === RUN_RELEASE_REFUSED && /future:f/.test(e.message));
  assert.equal(stored(table).state, 'held', 'nothing was released');

  const journal = { 'create-one:future:f': { r: 1, s: 1, v: future } };
  assert.deepEqual(compact(journal), journal, 'an unknown kind is kept whole by compaction');
  // The same entry under a register that holds the kind (a test-only register) is understood, settled, and kept as its binding.
  const register = { ...REGISTER, clientIds: { ...REGISTER.clientIds, 'future-kind': REGISTER.clientIds.view } };
  assert.deepEqual(compact(journal, register)['create-one:future:f'].v, { ...future, dispatches: [], answeredEarlier: future.dispatches.length });
});

test('the journal\'s own release drops only an understood, settled entry whose every request was answered', async () => {
  const table = createFakeRunTable();
  const rr = open(table);
  const plan = { creates: planOf('view:a', 'view:b').creates, entries: [{ scope: 'rename-one:x', maxChars: 64 }] };
  const { handle } = await rr.admit(run('run-1', [], { plan }));
  const journal = handle.journal(codec());
  await journal.begin('rename-one:x', { step: 1 });
  await journal.begin('create-one:view:a', entryValue('published'));
  plantEntry(table, 'create-one:future:f', 1, entryValue('published', { kind: 'future-kind', id: 'id-f' }));
  for (const scope of ['rename-one:x', 'create-one:future:f']) {
    const cur = stored(table).journal[scope];
    await assert.rejects(journal.release(scope, String(cur.r)), { code: JOURNAL_RELEASE_REFUSED }, scope);
    assert.ok(stored(table).journal[scope], `${scope} is kept`);
  }
  const settled = await journal.read('create-one:view:a');
  assert.equal((await journal.release('create-one:view:a', settled.revision)).ok, true, 'a settled, fully answered entry may go');
});

test('the workspace/record reconciliation holds an entry only the record has when it does not understand it', () => {
  const unknown = { ...entryValue('published'), phase: 'publish-verified' };
  assert.equal(reconcileEntry(null, unknown).verdict, 'hold');
  assert.equal(reconcileEntry(null, entryValue('published', { kind: 'future-kind' })).verdict, 'hold');
  assert.equal(reconcileEntry(null, entryValue('published')).verdict, 'record');
});

test('a created-but-unpublished entry is carried as an obligation across two successive runs, never dropped', async () => {
  const table = createFakeRunTable();
  const rr = open(table);
  const first = await rr.admit(run('run-1', ['view:a', 'view:c']));
  await first.handle.journal(codec()).begin('create-one:view:a', entryValue('published'));
  await first.handle.journal(codec()).begin('create-one:view:c', entryValue('created', { id: 'id-c' }));
  assert.deepEqual(await first.handle.finish({ outcome: 'succeeded' }), { state: 'ended', open: [], obligations: ['create-one:view:c'] });
  assert.deepEqual(stored(table).obligations, ['create-one:view:c'], 'the publish still owed is the next run\'s obligation');

  // The second run inherits it; it does other work and carries the obligation explicitly.
  const second = await rr.admit(run('run-2', ['view:b']));
  assert.deepEqual(second.obligations, ['create-one:view:c']);
  await assert.rejects(second.handle.finish({ outcome: 'succeeded' }), { code: RUN_OBLIGATIONS_UNSETTLED }, 'it may not say succeeded while it neither settled nor carried it');
  await second.handle.carry('create-one:view:c');
  await second.handle.journal(codec()).begin('create-one:view:b', entryValue('created', { id: 'id-b' }));
  assert.deepEqual((await second.handle.finish({ outcome: 'succeeded' })).obligations, ['create-one:view:c', 'create-one:view:b']);

  const third = await rr.admit(run('run-3', []));
  assert.deepEqual(third.obligations, ['create-one:view:c', 'create-one:view:b'], 'both obligations reach the third run');
});

test('a run with an unsettled inherited obligation may not start unrelated work until it settles or carries it', async () => {
  const table = createFakeRunTable();
  const rr = open(table);
  const first = await rr.admit(run('run-1', ['view:c']));
  await first.handle.journal(codec()).begin('create-one:view:c', entryValue('created', { id: 'id-c' }));
  await first.handle.finish({ outcome: 'succeeded' });

  const { handle } = await rr.admit(run('run-2', ['view:b', 'view:c']));
  await assert.rejects(handle.mayDispatch('create-one:view:b'), (e) => e.code === RUN_OBLIGATIONS_UNSETTLED && /view:c/.test(e.message));
  await handle.mayDispatch('create-one:view:c'); // settling the obligation itself is the work it may do
  // Settled: the inherited entry is published, and unrelated work may start.
  const j = handle.journal(codec());
  const cur = await j.read('create-one:view:c');
  await j.replace('create-one:view:c', cur.revision, entryValue('published', { id: 'id-c' }));
  // A send is asked for only once something is recorded for it.
  await j.begin('create-one:view:b', entryValue('begun', { id: 'id-b' }));
  await handle.mayDispatch('create-one:view:b');
  assert.deepEqual((await handle.finish({ outcome: 'succeeded' })).obligations, []);
});

test('resuming a run starts a new generation: the older process can no longer write, renew, finish, journal or send', async () => {
  const table = createFakeRunTable();
  const rr = open(table);
  const admitted = await rr.admit(run('run-1'));
  await admitted.handle.journal(codec()).begin('create-one:view:a', entryValue('begun'));
  const genOf = () => stored(table).gen;
  const g0 = genOf();

  const p1 = await rr.resume({ runId: 'run-1', secret: 'secret-of-run-1', plan: planOf('view:a', 'view:b') });
  const p2 = await rr.resume({ runId: 'run-1', secret: 'secret-of-run-1', plan: planOf('view:a', 'view:b') });
  assert.equal(genOf(), g0 + 2, 'each resume is a new generation');

  for (const old of [admitted.handle, p1.handle]) {
    await assert.rejects(old.renew(), { code: RUN_FENCED });
    await assert.rejects(old.finish({ outcome: 'succeeded' }), { code: RUN_FENCED });
    await assert.rejects(old.mayDispatch('create-one:view:a'), { code: RUN_FENCED });
    await assert.rejects(old.journal(codec()).read('create-one:view:a'), { code: RUN_FENCED });
    await assert.rejects(old.journal(codec()).begin('create-one:view:b', entryValue('begun', { id: 'id-b' })), (e) => e.cause && e.cause.code === RUN_FENCED);
  }
  await p2.handle.mayDispatch('create-one:view:a');
  await p2.handle.renew();
});

test('two rows for one solution (the table has no uniqueness key) hold every reader: never one picked', async () => {
  const table = createFakeRunTable();
  const rr = open(table);
  const { handle } = await rr.admit(run('run-1'));
  await handle.finish({ outcome: 'succeeded' });
  table.plantDuplicate(SOLUTION, table.rows.get(SOLUTION).text);
  const ambiguous = (e) => e.code === RUN_RECORD_AMBIGUOUS && /2 rows/.test(e.message) && e.rowCount === 2;
  await assert.rejects(rr.inspect(), ambiguous);
  await assert.rejects(rr.admit(run('run-2')), ambiguous);
  await assert.rejects(rr.resume({ runId: 'run-1', secret: 'secret-of-run-1', plan: planOf() }), ambiguous);
  assert.equal(table.writes(SOLUTION).length, 2, 'nothing written after the second row appeared (the two writes are admission and finish)');
});

test('a resumed run is told which requests may still be in flight, and resuming changes none of them', async () => {
  const table = createFakeRunTable();
  const rr = open(table);
  const { handle } = await rr.admit(run('run-1'));
  await handle.journal(codec()).begin('create-one:view:a', entryValue('sending', { at: 42 }));
  const before = stored(table).journal['create-one:view:a'].v;
  const resumed = await rr.resume({ runId: 'run-1', secret: 'secret-of-run-1', plan: planOf('view:a', 'view:b') });
  assert.deepEqual(resumed.outstanding, [{ scope: 'create-one:view:a', n: 1, op: 'create', at: 42 }]);
  assert.deepEqual(stored(table).journal['create-one:view:a'].v, before);
});


test('a resumed run continues the plan it was admitted with: a changed or wider plan is refused before anything is written', async () => {
  const changedKey = (extra) => ({ creates: [planned('view:a', extra), planned('view:b')] });
  const many = Array.from({ length: 50 }, (_, i) => `view:c${i}`);
  const cases = [
    ['the same plan, listed in another order', planOf('view:b', 'view:a'), false, null],
    ['a key whose kind changed', changedKey({ kind: 'form' }), false, RUN_PLAN_CHANGED],
    ['a key whose id changed', changedKey({ id: 'id-other' }), false, RUN_PLAN_CHANGED],
    ['an added create the record would hold', planOf('view:a', 'view:b', 'view:c'), false, RUN_PLAN_CHANGED],
    ['added creates the record would not hold', planOf('view:a', 'view:b', ...many), true, RUN_PLAN_CHANGED],
  ];
  for (const [label, plan, tight, code] of cases) {
    const table = createFakeRunTable();
    const { handle, reservedChars } = await open(table).admit(run('run-1'));
    await handle.journal(codec()).begin('create-one:view:a', entryValue('begun'));
    // The tight store holds exactly what admission reserved, so no plan wider than the admitted one fits it.
    const rr = tight ? openRunRecord({ store: table.bind(SOLUTION), maxChars: reservedChars }) : open(table);
    const before = table.rows.get(SOLUTION);
    const resuming = rr.resume({ runId: 'run-1', secret: 'secret-of-run-1', plan });
    if (code === null) {
      const resumed = await resuming;
      assert.equal(resumed.status, 'resumed', label);
      await resumed.handle.journal(codec()).begin('create-one:view:b', entryValue('begun'));
      continue;
    }
    await assert.rejects(resuming, (e) => e.code === code && /plan it was admitted with/.test(e.message), label);
    assert.deepEqual(table.rows.get(SOLUTION), before, `${label}: the record is left as it is`);
    await handle.journal(codec()).begin('create-one:view:b', entryValue('begun'));
    assert.ok(stored(table).journal['create-one:view:b'], `${label}: the admitted process still holds the run`);
    await assert.rejects(handle.journal(codec()).begin('create-one:view:c', entryValue('begun')), undefined, `${label}: nothing outside the admitted plan`);
  }
});
