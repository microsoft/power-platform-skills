'use strict';
// Conformance cases for the writer's `stores.refusedViewCreates` port (engine/ports/writer.js: the companion record of a stable view
// create that service protection limits refused before it ran), for any host.
//
//   registerRefusedViewCreatesConformance(label, async () => ({ port, store(), plant(at, text) }))
//     store() answers a binding store kept in a fresh, made folder (an object whose `file` is the store's file there; the companion
//     reads nothing else of it); plant(at, text) leaves `text` at the companion's place `at`.
//
// A record is the one the library binding writes (scripts/host/stable-view-refusal.js): its exact fields, for the store and attempt its
// file name hashes, so a host that checks what it reads (the Node one does) reads it back.

const test = require('node:test');
const assert = require('node:assert/strict');
const { sha256 } = require('../../../../../../plugins/model-apps/engine/support/hash.js');

const METHODS = ['placeOf', 'readAt', 'underLease', 'fileOf'];
const VIEW_ID = '11111111-2222-4333-8444-555555555555';
const HEX = 'a'.repeat(64);
const UNREADABLE = /is not a refused view create record this build can read$/;

const recordOf = (at, token, extra = {}) => ({
  schemaVersion: 1, storeSha256: at.storeSha256, keySha256: sha256('open projects'), viewId: VIEW_ID, token, epoch: 1,
  declarationSha256: HEX, draftSha256: 'b'.repeat(64), bodySha256: 'c'.repeat(64), ...extra,
});

function registerRefusedViewCreatesConformance(label, makeFixture) {
  const run = (name, body) => test(`${label}: refusedViewCreates: ${name}`, async () => body(await makeFixture()));

  run('the store has placeOf, readAt, underLease and fileOf', async ({ port }) => {
    for (const method of METHODS) assert.equal(typeof port[method], 'function', method);
  });

  run('placeOf names the companion beside the store, by the store\'s file name and the attempt; none for a store kept nowhere or no attempt', async ({ port, store }) => {
    const s = store();
    const at = port.placeOf(s, 'attempt-1');
    const base = s.file.slice(at.root.length + 1);
    assert.deepEqual(at, { root: at.root, base, name: `stable-view-refused.${sha256(JSON.stringify([base, 'attempt-1']))}.json`, storeSha256: sha256(base) });
    assert.equal(s.file.startsWith(at.root), true);
    assert.notEqual(port.placeOf(s, 'attempt-2').name, at.name);
    for (const [kept, token] of [[null, 'attempt-1'], [{}, 'attempt-1'], [{ file: 7 }, 'attempt-1'], [s, ''], [s, undefined]]) assert.equal(port.placeOf(kept, token), null);
    const file = port.fileOf(at);
    assert.deepEqual([file.startsWith(at.root), file.endsWith(at.name), file.length], [true, true, at.root.length + 1 + at.name.length]);
  });

  run('a companion that is not there reads as null', async ({ port, store }) => {
    assert.equal(port.readAt(port.placeOf(store(), 'attempt-1')), null);
  });

  run('a change is handed the companion as it is now: what it answers is written and read back, null leaves it, false removes it', async ({ port, store }) => {
    const at = port.placeOf(store(), 'attempt-1');
    const record = recordOf(at, 'attempt-1');
    const seen = [];
    assert.equal(port.underLease(at, (now) => { seen.push(now); return record; }), undefined);
    assert.deepEqual(port.readAt(at), record);
    const later = { ...record, epoch: 2 };
    port.underLease(at, (now) => { seen.push(now); return later; });
    port.underLease(at, (now) => { seen.push(now); return null; });
    assert.deepEqual(port.readAt(at), later);
    port.underLease(at, (now) => { seen.push(now); return false; });
    assert.equal(port.readAt(at), null);
    assert.deepEqual(seen, [null, record, later, later]);
  });

  run('a change that refuses changes nothing, and the refusal is what the store throws', async ({ port, store }) => {
    const at = port.placeOf(store(), 'attempt-1');
    const record = recordOf(at, 'attempt-1');
    port.underLease(at, () => record);
    const refusal = new Error('a later run of this attempt recorded its own');
    assert.throws(() => port.underLease(at, () => { throw refusal; }), (e) => e === refusal);
    assert.deepEqual(port.readAt(at), record);
  });

  run('companions of two attempts are apart', async ({ port, store }) => {
    const s = store();
    const [a, b] = [port.placeOf(s, 'attempt-a'), port.placeOf(s, 'attempt-b')];
    port.underLease(a, () => recordOf(a, 'attempt-a'));
    assert.equal(port.readAt(b), null);
    assert.deepEqual(port.readAt(a), recordOf(a, 'attempt-a'));
  });

  run('a companion with a field this build does not write, of another schema version or of another attempt is refused by name, and a change is not asked', async ({ port, store, plant }) => {
    const at = port.placeOf(store(), 'attempt-1');
    for (const extra of [{ note: 'hand edited' }, { schemaVersion: 2 }, { token: 'attempt-2' }, { viewId: `{${VIEW_ID}}` }]) {
      plant(at, `${JSON.stringify(recordOf(at, 'attempt-1', extra))}\n`);
      assert.throws(() => port.readAt(at), (e) => UNREADABLE.test(e.message) && e.message.startsWith(port.fileOf(at)), JSON.stringify(extra));
      const asked = [];
      assert.throws(() => port.underLease(at, (now) => { asked.push(now); return null; }), UNREADABLE);
      assert.deepEqual(asked, []);
    }
  });

  run('a companion it cannot parse is never read as none: the read throws, and a change throws without being asked', async ({ port, store, plant }) => {
    const at = port.placeOf(store(), 'attempt-1');
    plant(at, 'not a record');
    assert.throws(() => port.readAt(at));
    const asked = [];
    assert.throws(() => port.underLease(at, (now) => { asked.push(now); return recordOf(at, 'attempt-1'); }));
    assert.deepEqual(asked, []);
  });
}

module.exports = { registerRefusedViewCreatesConformance, recordOf };
