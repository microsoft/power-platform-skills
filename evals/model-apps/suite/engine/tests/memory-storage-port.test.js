'use strict'; // @test area=hosts layer=unit kind=behaviour
// engine/transport/memory-storage-port.js beyond the storage contract (port-conformance runs that): what a released session leaves
// behind, and what an observer that throws leaves behind. A host's hooks are its own code; a bug in one must surface where it
// happened, once, and leave the port as if the open (or call) had not been made — never a workspace no one can release.

const test = require('node:test');
const assert = require('node:assert/strict');
const v8 = require('node:v8');
const vm = require('node:vm');

const { createMemoryStoragePort } = require('../../../../../plugins/model-apps/engine/transport/memory-storage-port.js');

const MB = 1024 * 1024;
const CLEAN = { opened: 0, released: 0, allocated: 0, live: 0 };

// A collection on demand, so what a workspace still holds is measurable without running the file under --expose-gc.
v8.setFlagsFromString('--expose-gc');
const gc = vm.runInNewContext('gc');

function heapAfterCollection() {
  for (let i = 0; i < 3; i += 1) gc();
  return process.memoryUsage().heapUsed;
}

test('a released scratch session keeps nothing it held, though its holder keeps the handle; the apply workspace keeps its text', async () => {
  const made = createMemoryStoragePort({ maxBytes: 64 * MB });
  const before = heapAfterCollection();
  const held = await made.port.open({ role: 'scratch', purpose: 'scratch' });
  await held.storage.writeTextAtomic(['big.txt'], 'x'.repeat(24 * MB));
  assert.ok(heapAfterCollection() - before > 20 * MB, 'the text is held while the session is');
  await held.release();
  const after = heapAfterCollection();
  assert.ok(after - before < 8 * MB, `a released session's workspace is dropped (still held: ${Math.round((after - before) / MB)} MB)`);
  await assert.rejects(held.storage.readText(['big.txt']), /was released/);
  assert.deepEqual(made.state(), { opened: 1, released: 1, allocated: 0, live: 0 });

  const apply = await made.port.open({ role: 'provision', purpose: 'apply' });
  await apply.storage.writeTextAtomic(['kept.txt'], 'kept');
  await apply.release();
  const again = await made.port.open({ role: 'provision', purpose: 'apply' });
  assert.equal(await again.storage.readText(['kept.txt']), 'kept');
  await again.release();
});

function throwingAt(where) {
  const error = new Error(`observer failed at ${where}`);
  const seen = [];
  const hooks = {
    failOpen: () => { if (where === 'failOpen') throw error; return where === 'onOpen(failed)' ? new Error('injected') : null; },
    onOpen: (event) => { seen.push(['open', event.purpose, Boolean(event.failed)]); if (where === 'onOpen' || (where === 'onOpen(failed)' && event.failed)) throw error; },
    onCall: (event) => { seen.push(['call', event.method]); if (where === 'onCall') throw error; },
    onRelease: () => { seen.push(['release']); if (where === 'onRelease') throw error; },
  };
  return { error, seen, made: createMemoryStoragePort({ hooks }) };
}

for (const purpose of ['scratch', 'apply']) {
  const role = purpose === 'apply' ? 'provision' : 'scratch';
  for (const where of ['failOpen', 'onOpen', 'onOpen(failed)']) {
    test(`an open whose ${where} observer throws (${purpose}) answers that error once, as a rejection, and is undone`, async () => {
      const { error, made } = throwingAt(where);
      let answer;
      assert.doesNotThrow(() => { answer = made.port.open({ role, purpose }); }, 'open answers a promise; nothing escapes it');
      await assert.rejects(answer, (thrown) => thrown === error);
      assert.deepEqual(made.state(), CLEAN);
      assert.deepEqual(made.livePurposes(), []);
    });
  }
}

test('a call whose observer throws answers that error, as a rejection, and is not made; the session goes on', async () => {
  const { error, made } = throwingAt('onCall');
  const s = await made.port.open({ role: 'scratch', purpose: 'scratch' });
  let answer;
  assert.doesNotThrow(() => { answer = s.storage.writeTextAtomic(['a.txt'], 'a'); });
  await assert.rejects(answer, (thrown) => thrown === error);
  await assert.rejects(s.storage.readText(['a.txt']), (thrown) => thrown === error);
  await s.release();
  assert.deepEqual(made.state(), { opened: 1, released: 1, allocated: 0, live: 0 });
});

test('a release whose observer throws is still a release: counted once, the error answered once, a second release a no-op', async () => {
  const { error, seen, made } = throwingAt('onRelease');
  const s = await made.port.open({ role: 'scratch', purpose: 'scratch' });
  await assert.rejects(s.release(), (thrown) => thrown === error);
  await s.release();
  assert.deepEqual(made.state(), { opened: 1, released: 1, allocated: 0, live: 0 });
  assert.deepEqual(seen.filter(([kind]) => kind === 'release'), [['release']]);
  await assert.rejects(s.storage.readText(['a.txt']), /was released/);
});
