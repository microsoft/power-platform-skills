'use strict';
// The journal port's contract (engine/ports/journal.js), as one suite every adapter runs.
//
// runJournalContract(name, makeHarness): `makeHarness()` answers a fresh, empty store and:
//   durable                       whether a record outlives a restart
//   open({ schemaVersion, maxBytes })  a journal over that store (a JSON codec of that version and capacity); two opens
//                                 are two engines sharing the store, as two builds share a workspace
//   restart()                     the process ends: what is not durable is lost
//   failNextWrite({ committed })  optional — the next write fails before it reaches storage, or (committed) after
//   age(scope)                    optional — make the stored record look as old as anything can be
//   keepsUnknownOnRelease         optional — the journal reads its records and refuses to release one it cannot read
//                                 (the run record: JOURNAL_RELEASE_REFUSED, nothing written); the test's records are such
//   cleanup()                     optional

const test = require('node:test');
const assert = require('node:assert/strict');
const { JOURNAL_VERSION_UNKNOWN, JOURNAL_CAPACITY, JOURNAL_WRITE_FAILED, JOURNAL_RELEASE_REFUSED } = require('../../ports/journal.js');

function runJournalContract(name, makeHarness) {
  const withHarness = (fn) => async () => {
    const h = await makeHarness();
    try { await fn(h); } finally { if (h.cleanup) await h.cleanup(); }
  };
  const S = 'environment:contoso/operation:1';

  test.describe(`journal contract: ${name}`, () => {
    test('begin is atomic: one engine acquires, another sees its record', withHarness(async (h) => {
      const a = h.open();
      const b = h.open();
      const first = await a.begin(S, { step: 'a' });
      assert.equal(first.acquired, true);
      assert.deepEqual(first.record.value, { step: 'a' });
      const second = await b.begin(S, { step: 'b' });
      assert.equal(second.acquired, false);
      assert.deepEqual(second.record, first.record);
    }));

    test('concurrent begins: exactly one acquires', withHarness(async (h) => {
      const results = await Promise.all([1, 2, 3, 4].map((n) => h.open().begin(S, { n })));
      assert.equal(results.filter((r) => r.acquired).length, 1);
      const winner = results.find((r) => r.acquired).record;
      for (const r of results) assert.deepEqual(r.record, winner);
    }));

    test('begin refuses an empty value', withHarness(async (h) => {
      await assert.rejects(h.open().begin(S, null), TypeError);
      assert.equal(await h.open().read(S), null);
    }));

    test('read-your-writes, in the writer and in another engine', withHarness(async (h) => {
      const a = h.open();
      const { record } = await a.begin(S, { step: 1 });
      const r = await a.replace(S, record.revision, { step: 2 });
      assert.equal(r.ok, true);
      assert.notEqual(r.revision, record.revision);
      assert.deepEqual(await a.read(S), { revision: r.revision, value: { step: 2 } });
      assert.deepEqual(await h.open().read(S), { revision: r.revision, value: { step: 2 } });
    }));

    test('replace is compare-and-set: a stale revision is refused and the record is unchanged', withHarness(async (h) => {
      const a = h.open();
      const { record } = await a.begin(S, { step: 1 });
      const won = await a.replace(S, record.revision, { step: 2 });
      const lost = await h.open().replace(S, record.revision, { step: 'stale' });
      assert.equal(lost.ok, false);
      assert.deepEqual(lost.current, { revision: won.revision, value: { step: 2 } });
      assert.deepEqual(await a.read(S), { revision: won.revision, value: { step: 2 } });
    }));

    test('concurrent replaces of one revision: exactly one wins', withHarness(async (h) => {
      const { record } = await h.open().begin(S, { step: 0 });
      const results = await Promise.all([1, 2, 3].map((n) => h.open().replace(S, record.revision, { step: n })));
      assert.equal(results.filter((r) => r.ok).length, 1);
      const winner = results.find((r) => r.ok);
      assert.equal((await h.open().read(S)).revision, winner.revision);
    }));

    test('release is compare-and-set; after it the scope can begin again', withHarness(async (h) => {
      const a = h.open();
      const { record } = await a.begin(S, { step: 1 });
      const r = await a.replace(S, record.revision, { step: 2 });
      assert.equal((await a.release(S, record.revision)).ok, false);
      assert.deepEqual((await a.read(S)).value, { step: 2 });
      if (h.keepsUnknownOnRelease) {
        await assert.rejects(a.release(S, r.revision), { code: JOURNAL_RELEASE_REFUSED });
        assert.deepEqual(await a.read(S), { revision: r.revision, value: { step: 2 } });
        return;
      }
      assert.equal((await a.release(S, r.revision)).ok, true);
      assert.equal(await a.read(S), null);
      assert.equal((await a.begin(S, { step: 'again' })).acquired, true);
    }));

    test('durability: a record outlives a restart, or the journal says it is not durable', withHarness(async (h) => {
      const a = h.open();
      assert.equal(a.durable, h.durable);
      const { record } = await a.begin(S, { step: 1 });
      const r = await a.replace(S, record.revision, { step: 2 });
      h.restart();
      const after = await h.open().read(S);
      if (h.durable) assert.deepEqual(after, { revision: r.revision, value: { step: 2 } });
      else assert.equal(after, null);
    }));

    test('a record of an unknown version is refused, never read as empty or overwritten', withHarness(async (h) => {
      const { record } = await h.open({ schemaVersion: 2 }).begin(S, { future: true });
      const old = h.open({ schemaVersion: 1 });
      await assert.rejects(old.read(S), { code: JOURNAL_VERSION_UNKNOWN });
      await assert.rejects(old.begin(S, { step: 1 }), { code: JOURNAL_VERSION_UNKNOWN });
      assert.deepEqual(await h.open({ schemaVersion: 2 }).read(S), record);
    }));

    test('capacity is checked before anything is written', withHarness(async (h) => {
      const small = h.open({ maxBytes: 200 });
      const big = { pad: 'x'.repeat(400) };
      await assert.rejects(small.begin('other', big), { code: JOURNAL_CAPACITY });
      assert.equal(await small.read('other'), null);
      const { record } = await small.begin(S, { step: 1 });
      await assert.rejects(small.replace(S, record.revision, big), { code: JOURNAL_CAPACITY });
      assert.deepEqual(await small.read(S), record);
      // Capacity is in UTF-8 bytes, not characters: 100 three-byte characters do not fit in 200 bytes.
      await assert.rejects(small.replace(S, record.revision, { pad: '\u20ac'.repeat(100) }), { code: JOURNAL_CAPACITY });
    }));

    test('a held record never expires by time', withHarness(async (h) => {
      const { record } = await h.open().begin(S, { step: 1 });
      if (h.age) await h.age(S);
      const later = h.open();
      assert.equal((await later.begin(S, { step: 'taken over' })).acquired, false);
      assert.equal((await later.renew(S, record.revision)).ok, true);
      assert.equal((await later.renew(S, 'not-a-revision')).ok, false);
      assert.deepEqual(await later.read(S), record);
    }));

    test('a write that fails before storage rejects, certainly unwritten', withHarness(async (h) => {
      if (!h.failNextWrite) return;
      const a = h.open();
      const { record } = await a.begin(S, { step: 1 });
      h.failNextWrite({ committed: false });
      await assert.rejects(a.replace(S, record.revision, { step: 2 }), (e) => e.code === JOURNAL_WRITE_FAILED && e.uncertain === false);
      assert.deepEqual(await a.read(S), record);
    }));

    test('a write whose answer is lost rejects as uncertain; a read settles it', withHarness(async (h) => {
      if (!h.failNextWrite) return;
      const a = h.open();
      const { record } = await a.begin(S, { step: 1 });
      h.failNextWrite({ committed: true });
      await assert.rejects(a.replace(S, record.revision, { step: 2 }), (e) => e.code === JOURNAL_WRITE_FAILED && e.uncertain === true);
      assert.deepEqual((await a.read(S)).value, { step: 2 });
    }));
  });
}

module.exports = { runJournalContract };
