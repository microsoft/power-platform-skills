'use strict'; // @test area=support layer=unit kind=behaviour
// The row store's measured semantics, pinned against the in-test fake (helpers/fake-row-store.js). Every case below
// states something that was observed on the live service; the fake exists so that a journal built on rows can be
// tested offline against exactly those rules — uniqueness by alternate key, conditional writes by row version,
// all-or-nothing change sets, a lost answer, and a clock of whole seconds.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeRowStore, ROW_STORE_CODES: CODES } = require('./helpers/fake-row-store.js');

const MEMO = 1048576;
const GUARD = 'guard';
const ENTRY = 'entry';

// A store with a guard table (one row per solution) and an entry table (one row per journal entry), both keys active.
function newStore({ keysActive = true, ...options } = {}) {
  const store = createFakeRowStore(options);
  store.defineTable(GUARD, { solutionkey: { maxLength: 100 }, fence: {}, payload: { maxLength: MEMO } });
  store.defineTable(ENTRY, { runkey: { maxLength: 100 }, entrykey: { maxLength: 100 }, seq: {}, body: { maxLength: MEMO } });
  store.addKey(GUARD, 'guard_key', ['solutionkey']);
  store.addKey(ENTRY, 'entry_key', ['runkey', 'entrykey']);
  if (keysActive) store.advance(90000);
  return store;
}
const guardRow = (store, key = 'sol-1', fence = 1) => store.create(GUARD, { solutionkey: key, fence }, { representation: true });
const entry = (run, key, extra = {}) => ({ op: 'create', table: ENTRY, values: { runkey: run, entrykey: key, seq: 1, ...extra } });
const bump = (id, etag, fence) => ({ op: 'update', table: GUARD, id, ifMatch: etag, values: { fence }, representation: true });
const entriesOf = (store, run) => store.query(ENTRY, { where: { runkey: run } }).value;

test('a key that is still pending does not enforce uniqueness; a key that activates over duplicates fails for good', () => {
  const store = newStore({ keysActive: false });
  assert.equal(store.keyStatus(GUARD, 'guard_key'), 'Pending');
  assert.equal(store.create(GUARD, { solutionkey: 'a' }).status, 204);
  assert.equal(store.create(GUARD, { solutionkey: 'a' }).status, 204);
  assert.equal(store.upsertByKey(GUARD, { solutionkey: 'a' }, { fence: 2 }).code, CODES.KEY_NOT_USABLE);
  store.advance(72000);
  assert.equal(store.keyStatus(GUARD, 'guard_key'), 'Failed');
  assert.equal(store.reactivateKey(GUARD, 'guard_key').code, CODES.CANNOT_REACTIVATE);
});

test('a failed key is replaced by deleting it and creating it again on a table without duplicates', () => {
  const store = newStore({ keysActive: false });
  store.create(GUARD, { solutionkey: 'a' });
  store.create(GUARD, { solutionkey: 'a' });
  store.advance(72000);
  assert.equal(store.keyStatus(GUARD, 'guard_key'), 'Failed');
  store.deleteKey(GUARD, 'guard_key');
  for (const row of store.query(GUARD).value) store.remove(GUARD, row.id);
  store.addKey(GUARD, 'guard_key', ['solutionkey']);
  store.advance(72000);
  assert.equal(store.keyStatus(GUARD, 'guard_key'), 'Active');
  assert.equal(store.create(GUARD, { solutionkey: 'a' }).status, 204);
  assert.equal(store.create(GUARD, { solutionkey: 'a' }).code, CODES.KEY_VIOLATION);
});

test('an active key refuses a sequential duplicate with 412, compares case-insensitively, and a composite key is per pair', () => {
  const store = newStore();
  assert.equal(store.create(ENTRY, { runkey: 'run-a', entrykey: 'e-0' }).status, 204);
  assert.equal(store.create(ENTRY, { runkey: 'run-a', entrykey: 'e-0' }).code, CODES.KEY_VIOLATION);
  assert.equal(store.create(ENTRY, { runkey: 'RUN-A', entrykey: 'E-0' }).status, 412);
  assert.equal(store.create(ENTRY, { runkey: 'run-b', entrykey: 'e-0' }).status, 204);
  assert.equal(store.count(ENTRY), 2);
});

test('two concurrent inserts of one key: exactly one wins, the other gets 412, one row is left', async () => {
  for (let round = 0; round < 5; round += 1) {
    const store = newStore();
    const answers = await Promise.all([1, 2].map(async () => store.create(GUARD, { solutionkey: `k${round}` })));
    assert.deepEqual(answers.map((a) => a.status).sort(), [204, 412]);
    assert.equal(answers.find((a) => a.status === 412).code, CODES.KEY_VIOLATION);
    assert.equal(store.count(GUARD), 1);
  }
});

test('a key value can be created again right after its row is deleted', () => {
  const store = newStore();
  const made = guardRow(store, 'again');
  assert.equal(store.remove(GUARD, made.id).status, 204);
  assert.equal(store.create(GUARD, { solutionkey: 'again' }).status, 204);
});

test('versions: the ETag is the version number; a 204 answer has none, a representation answer has it', () => {
  const store = newStore();
  const plain = store.create(GUARD, { solutionkey: 'p' });
  assert.equal(plain.status, 204);
  assert.equal(plain.etag, undefined);
  const rep = guardRow(store, 'q');
  assert.equal(rep.status, 201);
  assert.equal(rep.etag, `W/"${rep.body.versionnumber}"`);
  const noRep = store.update(GUARD, rep.id, { fence: 2 }, { ifMatch: rep.etag });
  assert.equal(noRep.status, 204);
  assert.equal(noRep.etag, undefined);
  assert.notEqual(store.read(GUARD, rep.id).etag, rep.etag);
});

test('an update that changes nothing still bumps the version, and the counter runs across tables', () => {
  const store = newStore();
  const made = guardRow(store, 'n', 1);
  const same = store.update(GUARD, made.id, { fence: 1 }, { ifMatch: made.etag, representation: true });
  assert.equal(same.status, 200);
  assert.ok(same.body.versionnumber > made.body.versionnumber);
  const other = store.create(ENTRY, { runkey: 'r', entrykey: 'e' }, { representation: true });
  assert.equal(other.body.versionnumber, same.body.versionnumber + 1);
});

test('a stale If-Match is refused with 412 on update and on delete, and nothing changes', () => {
  const store = newStore();
  const made = guardRow(store, 's', 1);
  const first = store.update(GUARD, made.id, { fence: 2 }, { ifMatch: made.etag, representation: true });
  const stale = store.update(GUARD, made.id, { fence: 3 }, { ifMatch: made.etag });
  assert.equal(stale.status, 412);
  assert.equal(stale.code, CODES.STALE_VERSION);
  assert.equal(store.remove(GUARD, made.id, { ifMatch: made.etag }).code, CODES.STALE_VERSION);
  assert.equal(store.read(GUARD, made.id).body.fence, 2);
  assert.equal(store.remove(GUARD, made.id, { ifMatch: first.etag }).status, 204);
  assert.equal(store.read(GUARD, made.id).status, 404);
});

test('two concurrent conditional updates from one version: exactly one wins; unconditional updates both succeed', async () => {
  const store = newStore();
  const made = guardRow(store, 'c', 1);
  const raced = await Promise.all([2, 3].map(async (fence) => store.update(GUARD, made.id, { fence }, { ifMatch: made.etag, representation: true })));
  assert.deepEqual(raced.map((a) => a.status).sort(), [200, 412]);
  const winner = raced.find((a) => a.status === 200);
  assert.equal(store.read(GUARD, made.id).body.fence, winner.body.fence);
  const free = await Promise.all([4, 5].map(async (fence) => store.update(GUARD, made.id, { fence })));
  assert.deepEqual(free.map((a) => a.status), [204, 204]);
});

test('upsert by id: If-None-Match * is create-only, If-Match * is update-only, a plain PATCH is an upsert', () => {
  const store = newStore();
  const id = '11111111-1111-4111-8111-111111111111';
  assert.equal(store.update(GUARD, id, { solutionkey: 'u' }, { ifMatch: '*' }).code, CODES.NO_ROW);
  assert.equal(store.count(GUARD), 0);
  assert.equal(store.update(GUARD, id, { solutionkey: 'u' }, { ifNoneMatch: '*' }).status, 204);
  assert.equal(store.update(GUARD, id, { fence: 2 }, { ifNoneMatch: '*' }).code, CODES.ALREADY_EXISTS);
  assert.equal(store.update(GUARD, id, { fence: 3 }, { ifMatch: '*' }).status, 204);
  assert.equal(store.update(GUARD, '22222222-2222-4222-8222-222222222222', { solutionkey: 'v' }).status, 204);
  assert.equal(store.update(GUARD, id, { fence: 4 }, { ifNoneMatch: '"*"' }).status, 400);
});

test('upsert by key: create-only does not work (404, nothing created), update-only does, a plain PATCH is an upsert', () => {
  const store = newStore();
  assert.equal(store.upsertByKey(GUARD, { solutionkey: 'k' }, { fence: 1 }, { ifNoneMatch: '*' }).code, CODES.NO_ROW_BY_KEY);
  assert.equal(store.upsertByKey(GUARD, { solutionkey: 'k' }, { fence: 1 }, { ifMatch: '*' }).code, CODES.NO_ROW_BY_KEY);
  assert.equal(store.count(GUARD), 0);
  assert.equal(store.upsertByKey(GUARD, { solutionkey: 'k' }, { fence: 1 }, { representation: true }).status, 201);
  assert.equal(store.upsertByKey(GUARD, { solutionkey: 'k' }, { fence: 2 }).status, 204);
  assert.equal(store.upsertByKey(GUARD, { solutionkey: 'k' }, { fence: 3 }, { representation: true }).status, 200);
  assert.equal(store.upsertByKey(GUARD, { solutionkey: 'k' }, { fence: 4 }, { ifNoneMatch: '*' }).code, CODES.ALREADY_EXISTS);
  assert.equal(store.upsertByKey(GUARD, { solutionkey: 'k' }, { fence: 5 }, { ifMatch: '*' }).status, 204);
  assert.equal(store.count(GUARD), 1);
});

test('concurrent create-only upserts by key find no row to create: neither wins', async () => {
  const store = newStore();
  const answers = await Promise.all([1, 2].map(async () => store.upsertByKey(GUARD, { solutionkey: 'race' }, { fence: 1 }, { ifNoneMatch: '*' })));
  assert.deepEqual(answers.map((a) => a.code), [CODES.NO_ROW_BY_KEY, CODES.NO_ROW_BY_KEY]);
  assert.equal(store.count(GUARD), 0);
});

test('a change set of a guard update and an entry insert applies both and answers the new version', () => {
  const store = newStore();
  const guard = guardRow(store);
  const set = store.changeSet([bump(guard.id, guard.etag, 2), entry('sol-1', 'e-1')]);
  assert.equal(set.status, 200);
  assert.deepEqual(set.parts.map((p) => p.status), [200, 204]);
  assert.equal(set.parts[0].etag, store.read(GUARD, guard.id).etag);
  assert.equal(entriesOf(store, 'sol-1').length, 1);
});

test('a stale guard refuses the whole set whichever request comes first: the outer status is the failing one, one part, no effect', () => {
  for (const guardFirst of [true, false]) {
    const store = newStore();
    const guard = guardRow(store);
    store.update(GUARD, guard.id, { fence: 9 });
    const ops = [bump(guard.id, guard.etag, 2), entry('sol-1', 'e-1')];
    const set = store.changeSet(guardFirst ? ops : ops.reverse());
    assert.equal(set.status, 412);
    assert.equal(set.parts.length, 1);
    assert.equal(set.parts[0].code, CODES.STALE_VERSION);
    assert.equal(set.parts[0].contentId, guardFirst ? 1 : 2);
    assert.equal(entriesOf(store, 'sol-1').length, 0);
    assert.equal(store.read(GUARD, guard.id).body.fence, 9);
  }
});

test('a duplicate entry key rolls back the guard update that came before it', () => {
  const store = newStore();
  const guard = guardRow(store);
  store.create(ENTRY, { runkey: 'sol-1', entrykey: 'e-1' });
  const set = store.changeSet([bump(guard.id, guard.etag, 2), entry('sol-1', 'e-1')]);
  assert.equal(set.status, 412);
  assert.equal(set.parts[0].code, CODES.KEY_VIOLATION);
  assert.equal(set.parts[0].contentId, 2);
  assert.equal(store.read(GUARD, guard.id).body.fence, 1);
});

test('everything in a set is undone when a later request fails, rows of any table included', () => {
  const store = newStore();
  store.defineTable('view', { name: { maxLength: 100 } });
  const guard = guardRow(store);
  const set = store.changeSet([
    { op: 'create', table: 'view', values: { name: 'v1' } },
    entry('sol-1', 'e-1'),
    bump(guard.id, 'W/"1"', 2),
  ]);
  assert.equal(set.status, 412);
  assert.equal(store.count('view'), 0);
  assert.equal(store.count(ENTRY), 0);
});

test('a change set holds at most 1,000 requests; one more is refused as a whole with 400', () => {
  const store = newStore();
  const guard = guardRow(store);
  const rows = (n) => Array.from({ length: n }, (_, i) => entry('sol-1', `e-${i}`));
  const over = store.changeSet([bump(guard.id, guard.etag, 2), ...rows(1000)]);
  assert.equal(over.status, 400);
  assert.equal(over.error.code, CODES.TOO_MANY_REQUESTS_IN_SET);
  assert.equal(store.count(ENTRY), 0);
  const fits = store.changeSet([bump(guard.id, guard.etag, 2), ...rows(999)]);
  assert.equal(fits.status, 200);
  assert.equal(store.count(ENTRY), 999);
});

test('a value over the column length is refused with 400, never truncated, and the old value stays', () => {
  const store = newStore();
  const guard = guardRow(store);
  assert.equal(store.update(GUARD, guard.id, { payload: 'a'.repeat(MEMO) }).status, 204);
  const refused = store.update(GUARD, guard.id, { payload: 'b'.repeat(MEMO + 1) });
  assert.equal(refused.status, 400);
  assert.equal(refused.code, CODES.TOO_LONG);
  assert.equal(store.read(GUARD, guard.id).body.payload, 'a'.repeat(MEMO));
});

test('the column length counts UTF-16 code units, not bytes', () => {
  const store = newStore();
  const guard = guardRow(store);
  const wide = '€'.repeat(MEMO);
  assert.ok(Buffer.byteLength(wide) > 2 * MEMO);
  assert.equal(store.update(GUARD, guard.id, { payload: wide }).status, 204);
  assert.equal(store.update(GUARD, guard.id, { payload: '😀'.repeat(MEMO / 2) }).status, 204);
  assert.equal(store.update(GUARD, guard.id, { payload: '😀'.repeat(MEMO / 2 + 1) }).status, 400);
});

test('an over-long value in a set refuses the whole set: the guard is unchanged and the entry absent', () => {
  const store = newStore();
  const guard = guardRow(store);
  const set = store.changeSet([bump(guard.id, guard.etag, 2), entry('sol-1', 'big', { body: 'a'.repeat(MEMO + 1) })]);
  assert.equal(set.status, 400);
  assert.equal(set.parts[0].code, CODES.TOO_LONG);
  assert.equal(store.read(GUARD, guard.id).body.fence, 1);
  assert.equal(entriesOf(store, 'sol-1').length, 0);
});

test('createdon is whole seconds and shared inside a change set; versionnumber is the order', () => {
  const store = newStore();
  const guard = guardRow(store);
  store.advance(1500);
  const set = store.changeSet([bump(guard.id, guard.etag, 2), ...Array.from({ length: 5 }, (_, i) => entry('sol-1', `e-${i}`))]);
  assert.equal(set.status, 200);
  const rows = store.query(ENTRY, { where: { runkey: 'sol-1' }, orderBy: 'seq' }).value;
  assert.equal(new Set(rows.map((r) => r.createdon)).size, 1);
  assert.match(rows[0].createdon, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  const versions = rows.map((r) => r.versionnumber);
  assert.deepEqual(versions, [...versions].sort((a, b) => a - b));
  assert.equal(new Set(versions).size, 5);
});

test('rows written in different milliseconds of one second share createdon, so it cannot order them', () => {
  const store = newStore();
  const a = store.create(ENTRY, { runkey: 'r', entrykey: 'a' }, { representation: true });
  store.advance(300);
  const b = store.create(ENTRY, { runkey: 'r', entrykey: 'b' }, { representation: true });
  assert.equal(a.body.createdon, b.body.createdon);
  assert.ok(b.body.versionnumber > a.body.versionnumber);
});

test('a client cannot set createdon or versionnumber, but can set overriddencreatedon', () => {
  const store = newStore();
  const made = store.create(ENTRY, { runkey: 'r', entrykey: 'x', createdon: '2001-01-01T00:00:00Z', versionnumber: 1 }, { representation: true });
  assert.notEqual(made.body.createdon, '2001-01-01T00:00:00Z');
  assert.notEqual(made.body.versionnumber, 1);
  const over = store.create(ENTRY, { runkey: 'r', entrykey: 'y', overriddencreatedon: '2001-01-01T00:00:00Z' }, { representation: true });
  assert.equal(over.body.createdon, '2001-01-01T00:00:00Z');
});

test('a lost answer after the server read the set: nothing is visible at first, then the whole set — never a part', () => {
  const store = newStore();
  const guard = guardRow(store);
  store.dropNextChangeSetAnswer({ applied: true });
  assert.throws(() => store.changeSet([bump(guard.id, guard.etag, 2), ...Array.from({ length: 100 }, (_, i) => entry('sol-1', `e-${i}`))]), (e) => e.uncertain === true);
  assert.equal(entriesOf(store, 'sol-1').length, 0);
  assert.equal(store.read(GUARD, guard.id).body.fence, 1);
  store.advance(1000);
  assert.equal(entriesOf(store, 'sol-1').length, 100);
  assert.equal(store.read(GUARD, guard.id).body.fence, 2);
});

test('a lost answer before the server read the set: nothing is ever applied', () => {
  const store = newStore();
  const guard = guardRow(store);
  store.dropNextChangeSetAnswer({ applied: false });
  assert.throws(() => store.changeSet([bump(guard.id, guard.etag, 2), entry('sol-1', 'e-1')]), (e) => e.uncertain === true);
  store.advance(60000);
  assert.equal(entriesOf(store, 'sol-1').length, 0);
  assert.equal(store.read(GUARD, guard.id).body.fence, 1);
});

test('resending a set whose answer was lost proves it was applied: the same request now fails as a duplicate', () => {
  const store = newStore();
  const guard = guardRow(store);
  const send = () => store.changeSet([bump(guard.id, guard.etag, 2), entry('sol-1', 'e-1')]);
  store.dropNextChangeSetAnswer({ applied: true });
  assert.throws(send, (e) => e.uncertain === true);
  store.advance(1000);
  const again = send();
  assert.equal(again.status, 412);
  assert.equal(again.parts[0].code, CODES.STALE_VERSION);
  assert.equal(entriesOf(store, 'sol-1').length, 1);
});

test('a set the server was still finishing, resent at once, is applied once: the late copy fails whole', () => {
  const store = newStore();
  const guard = guardRow(store);
  const ops = () => [bump(guard.id, guard.etag, 2), entry('sol-1', 'e-1')];
  store.dropNextChangeSetAnswer({ applied: true });
  assert.throws(() => store.changeSet(ops()), (e) => e.uncertain === true);
  assert.equal(store.changeSet(ops()).status, 200);
  store.advance(1000);
  assert.equal(entriesOf(store, 'sol-1').length, 1);
  assert.equal(store.read(GUARD, guard.id).body.fence, 2);
});
