'use strict';
// The run record that carries the journal has a hard size (the service's text column). The record's peak is a budget:
// admission computes it from what the run will do (its planned creates at their largest, the content kept from
// earlier runs, the worst finish and release), refuses before anything is sent when it does not fit, and every later
// write is held to it. A write that would not fit fails closed and the record is unchanged — never truncated; and
// every journal write is a round trip, counted here.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeRunTable } = require('./helpers/fake-run-table.js');
const { createViewsEnvironment, viewBody, idOf } = require('./helpers/views-environment.js');
const { openRunRecord, RUN_BUSY, RUN_BUDGET_EXCEEDED } = require('../journal/run-record.js');
const { createJsonCodec } = require('../journal/json-codec.js');
const { createOneOperation } = require('../operations/create-one.js');
const { sha256Hex } = require('../pages/sha256.js');
const { JOURNAL_CAPACITY } = require('../ports/journal.js');

const SOLUTION = 'ContosoSupportDesk';
const ids = idOf(sha256Hex);
const planFor = (keys) => ({ creates: keys.map((key) => ({ key, kind: 'view', entity: 'contoso_a', id: ids(key) })) });
const run = (runId, keys) => ({ runId, secret: `s-${runId}`, host: 'service', instance: 'w1', ttlSeconds: 600, plan: planFor(keys) });
const keysOf = (n, prefix = 'v') => Array.from({ length: n }, (_, i) => `view:contoso_a:${prefix}${i}`);
// Today's finished record carries the service's own members; a finished one was observed at 14,000 to 17,500
// characters, almost all of it the run's stored response. This one is 17,500.
function plantFinishedServiceRecord(table, chars = 17500) {
  const record = { v: 2, fence: 'f-0', runId: 'run-0', instance: 'w0', gen: 4, ttlSeconds: 600, state: 'ended', outcome: 'succeeded',
    identity: { kind: 'apply', digest: 'd', specSha256: 'e'.repeat(64) }, startedAt: 1, updatedAt: 2, completedAt: 3, eventCount: 10,
    recentEvents: Array.from({ length: 10 }, (_, i) => ({ at: i, what: 'step' })), response: '' };
  record.response = 'r'.repeat(chars - JSON.stringify(record).length);
  table.plant(SOLUTION, JSON.stringify(record));
  assert.equal(table.rows.get(SOLUTION).text.length, chars);
}

async function apply({ table, env, keys, maxChars, runId = 'run-1' }) {
  const rr = openRunRecord({ store: table.bind(SOLUTION), maxChars });
  const admitted = await rr.admit(run(runId, keys));
  const op = createOneOperation({ journal: admitted.handle.journal(createJsonCodec()), environment: env.port, idOf: ids, sha256Hex, now: () => 0, kind: 'view' });
  const results = [];
  for (const [i, key] of keys.entries()) results.push(await op({ key, entity: 'contoso_a', body: viewBody('contoso_a', i) }));
  return { rr, handle: admitted.handle, results, reservedChars: admitted.reservedChars };
}

test('(a) a spec whose peak would not fit is refused at admission: zero requests sent, the size, the limit and the largest part named', async () => {
  const table = createFakeRunTable({ maxChars: 4000 });
  const env = createViewsEnvironment();
  await assert.rejects(apply({ table, env, keys: keysOf(40), maxChars: 4000 }), (e) => {
    assert.equal(e.code, JOURNAL_CAPACITY);
    assert.equal(e.limit, 4000);
    assert.ok(e.size > 4000);
    assert.match(e.message, new RegExp(`${e.size} characters, more than the 4000`));
    assert.match(e.message, /largest part is the 40 planned create/);
    return true;
  });
  assert.deepEqual(env.sent, [], 'nothing was sent to the environment');
  assert.deepEqual(table.writes(SOLUTION), [], 'not even the run record was written');
});

test('(a) the same spec fits a larger column, and no write exceeds what admission reserved', async () => {
  const table = createFakeRunTable({ maxChars: 100000 });
  const env = createViewsEnvironment();
  const { results, handle, reservedChars } = await apply({ table, env, keys: keysOf(40), maxChars: 100000 });
  assert.ok(results.every((r) => r.status === 'published'));
  await handle.finish({ outcome: 'succeeded' });
  const largest = Math.max(...table.writes(SOLUTION).map((w) => w.chars));
  assert.ok(largest <= reservedChars, `peak ${largest} within the reservation ${reservedChars}`);
  assert.deepEqual(table.budgetViolations, []);
});

test('(a) the content kept from the service\'s finished record is part of the budget: 17,500 characters of it can be what does not fit', async () => {
  const table = createFakeRunTable({ maxChars: 20000 });
  plantFinishedServiceRecord(table);
  const env = createViewsEnvironment();
  const before = table.rows.get(SOLUTION);
  await assert.rejects(apply({ table, env, keys: keysOf(3), maxChars: 20000 }), (e) => e.code === JOURNAL_CAPACITY
    && e.largest.chars > 17500 && /content the record keeps from earlier runs/.test(e.largest.what));
  assert.deepEqual(env.sent, []);
  assert.deepEqual(table.rows.get(SOLUTION), before, 'the finished record is left as it is');
  // The same plan on the real column fits beside it, and every write stays within the reservation.
  const big = createFakeRunTable();
  plantFinishedServiceRecord(big);
  const done = await apply({ table: big, env: createViewsEnvironment(), keys: keysOf(3), maxChars: 1048576 });
  await done.handle.finish({ outcome: 'succeeded' });
  assert.ok(done.reservedChars > 17500);
  assert.deepEqual(big.budgetViolations, []);
  assert.equal(JSON.parse(big.rows.get(SOLUTION).text).response.length, JSON.parse(before.text).response.length, 'the service\'s response is kept as it is');
});

test('(b) a reservation the store refuses sends nothing; one whose answer is lost is resumed by the same run, not taken twice', async () => {
  const table = createFakeRunTable();
  const env = createViewsEnvironment();
  table.failNext('create');
  await assert.rejects(apply({ table, env, keys: keysOf(3), maxChars: 1048576 }));
  assert.deepEqual(env.sent, []);
  assert.equal(table.rows.get(SOLUTION), undefined);

  table.failNext('create', { committed: true });
  await assert.rejects(apply({ table, env, keys: keysOf(3), maxChars: 1048576 }), (e) => e.uncertain === true);
  assert.deepEqual(env.sent, []);
  const rr = openRunRecord({ store: table.bind(SOLUTION), maxChars: 1048576 });
  // The record may be this run's: admission again says busy (it cannot tell), the run's own secret proves it.
  await assert.rejects(rr.admit(run('run-1', keysOf(3))), { code: RUN_BUSY });
  const resumed = await rr.resume({ runId: 'run-1', secret: 's-run-1' });
  assert.equal(resumed.status, 'resumed');
});

test('(c) a run whose peak would outgrow the column is refused at admission, never let through to fail part-way', async () => {
  const table = createFakeRunTable({ maxChars: 1800 });
  const env = createViewsEnvironment();
  await assert.rejects(apply({ table, env, keys: keysOf(12), maxChars: 1800 }), { code: JOURNAL_CAPACITY });
  assert.deepEqual(env.sent, [], 'no create was sent');
  assert.deepEqual(table.writes(SOLUTION), [], 'no record was written');
});

test('(c) a write over the reservation is an estimate bug: refused, typed, and nothing written', async () => {
  const table = createFakeRunTable();
  const rr = openRunRecord({ store: table.bind(SOLUTION), maxChars: 1048576 });
  const { handle } = await rr.admit(run('run-1', keysOf(1)));
  // A record whose reservation is smaller than the record itself (as an estimate that was wrong would leave it).
  const record = JSON.parse(table.rows.get(SOLUTION).text);
  record.reservedChars = 100;
  table.plant(SOLUTION, JSON.stringify(record));
  const before = table.rows.get(SOLUTION);
  await assert.rejects(handle.renew(), { code: RUN_BUDGET_EXCEEDED });
  assert.deepEqual(table.rows.get(SOLUTION), before);
  // The fake store refuses it too, so a test that let such a write through fails.
  await assert.rejects(table.update(SOLUTION, JSON.stringify({ ...record, seq: record.seq + 1 }), before.etag), { code: 'TEST_BUDGET_EXCEEDED' });
});

test('(c) the store\'s own limit refuses an over-long value even when the engine was told a larger one', async () => {
  const table = createFakeRunTable({ maxChars: 2420 });
  const env = createViewsEnvironment();
  const keys = keysOf(12);
  const rr = openRunRecord({ store: table.bind(SOLUTION), maxChars: 1048576 });
  const { handle } = await rr.admit(run('run-1', keys));
  const op = createOneOperation({ journal: handle.journal(createJsonCodec()), environment: env.port, idOf: ids, sha256Hex, now: () => 0, kind: 'view' });
  let failure;
  let failedKey;
  for (const [i, key] of keys.entries()) {
    const before = table.rows.get(SOLUTION);
    try { await op({ key, entity: 'contoso_a', body: viewBody('contoso_a', i) }); } catch (e) {
      failure = e;
      failedKey = key;
      if (e.code === JOURNAL_CAPACITY) assert.deepEqual(table.rows.get(SOLUTION), before, 'the refused write changed nothing');
      break;
    }
  }
  assert.ok(failure, 'the apply stops');
  assert.equal(failure.code, JOURNAL_CAPACITY, failure.message);
  assert.ok(!env.saved.has(ids(failedKey)), 'the create whose intent did not fit was never sent');
  const record = JSON.parse(table.rows.get(SOLUTION).text); // whole JSON: never cut
  for (const [, id] of env.sent.filter(([o]) => o === 'create')) {
    assert.ok(Object.values(record.journal).some((e) => e.v.id === id && e.v.phase !== 'begun'), 'every create sent had its intent in the record first');
  }
});

test('(d) writes per apply: six record writes per create (intent, sending, created, publish dispatch, publish answer, published) plus admission', async () => {
  const table = createFakeRunTable();
  const env = createViewsEnvironment();
  const keys = keysOf(10);
  const { handle } = await apply({ table, env, keys, maxChars: 1048576 });
  await handle.finish({ outcome: 'succeeded' });
  const writes = table.writes(SOLUTION);
  assert.equal(writes.length, 1 + 6 * keys.length + 1);
  // Each journal write also reads the record first (the fence), and so does each send (mayDispatch): reads are round trips too.
  const reads = table.requests.filter((r) => r.op === 'read').length;
  assert.ok(reads >= writes.length + 2 * keys.length);
});

test('(e) successive successful runs on one solution: every settled key keeps only its binding, so the record grows by one binding per key ever published', async () => {
  const table = createFakeRunTable();
  plantFinishedServiceRecord(table);
  const env = createViewsEnvironment();
  const sizes = [];
  for (let n = 1; n <= 20; n += 1) {
    // Each run plans the same 5 views (published by run 1, answered from the journal after) and 3 new ones.
    const { handle, results } = await apply({ table, env, keys: [...keysOf(5, 'kept'), ...keysOf(3, `run${n}-`)], maxChars: 1048576, runId: `run-${n}` });
    assert.ok(results.every((r) => r.status === 'published'));
    assert.equal((await handle.finish({ outcome: 'succeeded' })).state, 'ended');
    sizes.push(table.rows.get(SOLUTION).text.length);
  }
  const record = JSON.parse(table.rows.get(SOLUTION).text);
  assert.equal(Object.keys(record.journal).length, 5 + 3 * 20, 'every key ever published keeps its binding');
  assert.deepEqual(record.obligations, []);
  const bindings = Object.entries(record.journal).filter(([s]) => !s.includes('run20-'));
  assert.ok(bindings.every(([, e]) => e.v.dispatches.length === 0 && e.v.answeredEarlier === 2), 'only this run\'s own entries list their requests');
  // Each run adds its 3 new keys' bindings and nothing else: the growth per run is the same from the second run on.
  const perRun = sizes.slice(1).map((s, i) => s - sizes[i]);
  assert.ok(perRun.slice(1).every((d) => Math.abs(d - perRun[1]) <= 12), `the growth per run is constant: ${perRun.join(', ')}`);
  assert.deepEqual(table.budgetViolations, []);
});
