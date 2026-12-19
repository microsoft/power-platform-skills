'use strict'; // @test area=support layer=unit kind=behaviour
// engine/support/memory-storage.js. The SDK's WorkspaceStorage (scripts/vendor/cds-maker-sdk.d.ts) has one implementation today,
// createNodeWorkspaceStorage, over a folder; the in-memory one must answer as it does. The tests run the same seeded operation
// sequences against both, the Node one in a fresh folder under the test's temporary directory, and compare every answer and the final
// contents. "Answers as it does" means: the same value, or both refuse (the Node storage with an fs error, this one with
// SUPPORT_KIND_CONFLICT). The keys in those sequences are only ones on which the folder cannot differ for reasons of its own: lower-case
// names (the folder may be case-insensitive), no '' / '.' / '..' / '/' / '\' / NUL segment.
//
// Where this storage decides differently, on purpose, the test says so case by case:
//   - a key segment the folder would reinterpret is refused (SUPPORT_BAD_KEY): '' and '.' vanish in path.join, '..' climbs (and is a
//     PATH_TRAVERSAL error only when it leaves the root), '/' and '\' split one segment into several, NUL is an fs TypeError; the empty
//     key reads the root folder (EISDIR) and, as a prefix, deletes the whole workspace;
//   - names are case-sensitive, where a Windows or macOS folder would make 'Case' and 'case' one file;
//   - it is bounded: a write past maxBytes or maxEntries is refused (SUPPORT_QUOTA_EXCEEDED) and changes nothing.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { seeded, int, randomText, CORPUS, bareSupport } = require('./helpers/support-corpus.js');
const { createMemoryStorage } = require('../../../../../plugins/model-apps/engine/support/memory-storage.js');
// The SDK's own Node adapters, not host/sdk-bundle.js: the bundle binds the Node hash port into the SDK's host, and an engine test
// reaches no Node port.
const { createNodeWorkspaceStorage } = require('../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.node.cjs');

const ROOMY = { maxBytes: 1 << 24, maxEntries: 1 << 16 };
const SEGMENTS = ['a', 'b', 'c', 'd'];

function nodeStorage(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ma-support-storage-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return createNodeWorkspaceStorage(root);
}

// Every key of one to three segments over SEGMENTS.
function allKeys() {
  const keys = [];
  const grow = (prefix) => {
    for (const s of SEGMENTS) {
      const key = [...prefix, s];
      keys.push(key);
      if (key.length < 3) grow(key);
    }
  };
  grow([]);
  return keys;
}

async function answer(fn) {
  try {
    return { value: await fn() };
  } catch (error) {
    return { refused: true, code: error.code, name: error.name };
  }
}

// The memory storage's answer must be the Node storage's, and a refusal of its own must be a coded conflict, never an untyped throw.
function sameAnswer(memory, node, label) {
  if (node.refused) {
    assert.equal(memory.refused, true, `${label}: the Node storage refused (${node.code}); the memory storage answered ${JSON.stringify(memory.value)}`);
    assert.equal(memory.code, 'SUPPORT_KIND_CONFLICT', label);
    assert.equal(memory.name, 'SupportError', label);
  } else {
    assert.deepEqual(memory, node, label);
  }
}

function randomOp(next) {
  const key = Array.from({ length: 1 + int(next, 3) }, () => SEGMENTS[int(next, SEGMENTS.length)]);
  const r = next();
  if (r < 0.4) return { op: 'writeTextAtomic', key, text: next() < 0.15 ? '' : randomText(next, int(next, 40)) };
  if (r < 0.55) return { op: 'readText', key };
  if (r < 0.67) return { op: 'deleteFile', key };
  if (r < 0.75) return { op: 'deleteByPrefix', key };
  if (r < 0.87) return { op: 'ensureContainer', key };
  return { op: 'exists', key };
}

const run = (storage, { op, key, text }) => answer(() => (op === 'writeTextAtomic' ? storage[op](key, text) : storage[op](key)));

test('seeded operation sequences answer as the Node workspace storage answers, operation by operation and in the final contents', async (t) => {
  const next = seeded(701);
  const keys = allKeys();
  let refusals = 0;
  for (let sequence = 0; sequence < 12; sequence += 1) {
    const node = nodeStorage(t);
    const memory = createMemoryStorage(ROOMY);
    for (let step = 0; step < 40; step += 1) {
      const op = randomOp(next);
      const expected = await run(node, op);
      if (expected.refused) refusals += 1;
      sameAnswer(await run(memory, op), expected, `sequence ${sequence} step ${step}: ${op.op} ${op.key.join('/')}`);
    }
    for (const key of keys) {
      sameAnswer(await answer(() => memory.readText(key)), await answer(() => node.readText(key)), `sequence ${sequence}: final read ${key.join('/')}`);
      assert.equal(await memory.exists(key), await node.exists(key), `sequence ${sequence}: final exists ${key.join('/')}`);
    }
  }
  assert.ok(refusals >= 20, `the sequences reach the refusals too (${refusals})`);
});

test('text comes back as the Node storage gives it back: a BOM kept, a lone surrogate as U+FFFD, every corpus text', async (t) => {
  const node = nodeStorage(t);
  const memory = createMemoryStorage(ROOMY);
  const texts = [...CORPUS.texts, '\ufeffa\ud800b', '\udc00', 'x\r\ny\n', ''];
  const next = seeded(702);
  for (let i = 0; i < 30; i += 1) texts.push(randomText(next, int(next, 200)));
  for (const [i, text] of texts.entries()) {
    assert.equal(typeof text, 'string');
    const key = ['t', String(i)];
    await node.writeTextAtomic(key, text);
    await memory.writeTextAtomic(key, text);
    assert.equal(await memory.readText(key), await node.readText(key), `text ${i}`);
  }
  // Concurrent writes to one key: the Node storage keeps one of them (a rename race); this one keeps the last begun.
  const values = ['1', '22', '333', '4444'];
  await Promise.all(values.map((v) => node.writeTextAtomic(['c'], v)));
  await Promise.all(values.map((v) => memory.writeTextAtomic(['c'], v)));
  assert.ok(values.includes(await node.readText(['c'])));
  assert.equal(await memory.readText(['c']), '4444');
});

test('a key segment the folder would reinterpret, and text that is not a string, are refused before anything is stored', async () => {
  const memory = createMemoryStorage(ROOMY);
  const badKeys = [[], 'a', ['a', ''], ['.'], ['a', '..', 'b'], ['a/b'], ['a\\b'], ['a\0'], [1], ['a', null], undefined, { length: 1, 0: 'a' }];
  for (const key of badKeys) {
    for (const op of ['readText', 'deleteFile', 'deleteByPrefix', 'ensureContainer', 'exists']) {
      await assert.rejects(memory[op](key), { code: 'SUPPORT_BAD_KEY' }, `${op} ${JSON.stringify(key)}`);
    }
    await assert.rejects(memory.writeTextAtomic(key, 'x'), { code: 'SUPPORT_BAD_KEY' });
  }
  for (const text of [5, null, undefined, new Uint8Array(1), { toString: () => 'x' }]) {
    await assert.rejects(memory.writeTextAtomic(['k'], text), { code: 'SUPPORT_NOT_TEXT' });
  }
  assert.deepEqual(memory.usage(), { bytes: 0, entries: 0 });
  // Case-sensitive, where a case-insensitive folder would make these one file.
  await memory.writeTextAtomic(['Case'], 'upper');
  await memory.writeTextAtomic(['case'], 'lower');
  assert.equal(await memory.readText(['Case']), 'upper');
  assert.equal(await memory.readText(['case']), 'lower');
});

test('a key is read once into an owned snapshot: nothing the caller hangs on the array is consulted afterwards', async () => {
  const memory = createMemoryStorage(ROOMY);
  // Two cases: an own 'join' that is not a function, and one that names another key.
  await memory.writeTextAtomic(Object.assign(['x'], { join: 4 }), 'x');
  assert.equal(await memory.readText(['x']), 'x');
  await memory.writeTextAtomic(Object.assign(['y'], { join: () => 'wrong' }), 'y');
  assert.equal(await memory.readText(['y']), 'y');
  assert.equal(await memory.readText(['wrong']), null);
  assert.equal(await memory.exists(Object.assign(['y'], { slice: () => ['wrong'] })), true);
  // A segment that answers differently the second time it is read is read only once, after which it cannot become '..'.
  let reads = 0;
  const shifty = Object.defineProperty([], 0, { get: () => (reads++ === 0 ? 'ok' : '..'), enumerable: true });
  await memory.writeTextAtomic(shifty, 'z');
  assert.equal(reads, 1);
  assert.equal(await memory.readText(['ok']), 'z');
  assert.equal(memory.usage().entries, 3, 'x, y and ok, and nothing else');
  // A revoked Proxy, and one whose reads throw, are refused with a code, not a TypeError.
  const revocable = Proxy.revocable(['a'], {});
  revocable.revoke();
  for (const key of [revocable.proxy, new Proxy(['a'], { get() { throw new TypeError('trap'); } })]) {
    for (const op of ['readText', 'deleteFile', 'deleteByPrefix', 'ensureContainer', 'exists']) await assert.rejects(memory[op](key), { code: 'SUPPORT_BAD_KEY' }, op);
  }
});

test('a key whose read throws a hostile value is SUPPORT_BAD_KEY, and the thrown value is never looked at', async () => {
  const memory = createMemoryStorage(ROOMY);
  // The key: index 0's getter throws a value whose own 'name' getter throws, so a catch that reads it escapes uncoded.
  const looked = [];
  const hostile = () => ({ get name() { looked.push('name'); throw new Error('secondary'); }, get code() { looked.push('code'); return 'SUPPORT_BAD_KEY'; } });
  const key = () => Object.defineProperty(['x'], 0, { get() { throw hostile(); } });
  for (const op of ['readText', 'deleteFile', 'deleteByPrefix', 'ensureContainer', 'exists']) {
    await assert.rejects(memory[op](key()), (e) => e instanceof Error && e.code === 'SUPPORT_BAD_KEY' && e.message !== 'secondary', op);
  }
  await assert.rejects(memory.writeTextAtomic(key(), 'value'), (e) => e instanceof Error && e.code === 'SUPPORT_BAD_KEY');
  assert.deepEqual(looked, []);
  assert.equal(memory.usage().entries, 0);
});

test('a key segment with malformed UTF-16 is refused: no disk could store it under that name', async () => {
  const memory = createMemoryStorage(ROOMY);
  for (const key of [['a\ud800'], ['\udc00b'], ['ok', 'x\udbff'], ['\ud800\ud800']]) {
    for (const op of ['readText', 'deleteFile', 'deleteByPrefix', 'ensureContainer', 'exists']) await assert.rejects(memory[op](key), { code: 'SUPPORT_BAD_KEY' }, op);
    await assert.rejects(memory.writeTextAtomic(key, 'one'), { code: 'SUPPORT_BAD_KEY' });
  }
  await memory.writeTextAtomic(['a\ufffd', '\ud83d\ude00'], 'pair'); // U+FFFD itself and a whole pair are ordinary
  assert.equal(await memory.readText(['a\ufffd', '\ud83d\ude00']), 'pair');
});

test('with portableKeys, a write whose key collides with one a disk would fold into it is refused', async () => {
  assert.throws(() => createMemoryStorage({ ...ROOMY, portableKeys: 'yes' }), { code: 'SUPPORT_BAD_OPTION' });
  const plain = createMemoryStorage(ROOMY);
  for (const key of [['Cafe'], ['cafe'], ['f'], ['f.'], ['f '], ['\u00e9'], ['e\u0301']]) await plain.writeTextAtomic(key, key[0]);
  assert.equal(await plain.readText(['f.']), 'f.', 'without the option, the memory storage keeps every distinction');
  const portable = createMemoryStorage({ ...ROOMY, portableKeys: true });
  await portable.writeTextAtomic(['Cafe'], 'one');
  await portable.writeTextAtomic(['Cafe'], 'two', 'rewriting the very same key is not a collision');
  await portable.writeTextAtomic(['dir', 'a'], 'x');
  await portable.writeTextAtomic(['f'], 'x');
  await portable.writeTextAtomic(['\u00e9'], 'x');
  const collisions = [[['cafe'], ['Cafe']], [['CAFE', 'x'], ['Cafe']], [['DIR', 'b'], ['dir']], [['dir', 'A'], ['dir', 'a']], [['f.'], ['f']], [['f '], ['f']], [['F. .'], ['f']], [['e\u0301'], ['\u00e9']]];
  for (const [key, other] of collisions) {
    await assert.rejects(portable.writeTextAtomic(key, 'y'), (err) => err.code === 'SUPPORT_KEY_COLLISION' && JSON.stringify(err.details.other) === JSON.stringify(other), JSON.stringify(key));
    await assert.rejects(portable.ensureContainer(key), { code: 'SUPPORT_KEY_COLLISION' }, JSON.stringify(key));
  }
  assert.equal(await portable.readText(['Cafe']), 'two');
  assert.equal(await portable.exists(['cafe']), false, 'reading is exact; only a write is refused');
  await portable.deleteByPrefix(['Cafe']);
  await portable.writeTextAtomic(['cafe'], 'three', 'once the other spelling is gone, this one is free');
  assert.equal(await portable.readText(['cafe']), 'three');
});

test('the storage is bounded: an over-quota write is refused and changes nothing; deleting and overwriting give room back', async () => {
  for (const options of [undefined, {}, { maxBytes: 10 }, { maxEntries: 10 }, { maxBytes: 0, maxEntries: 1 }, { maxBytes: 1, maxEntries: 1.5 }, { maxBytes: -1, maxEntries: 1 }, { maxBytes: 2 ** 53, maxEntries: 1 }, { maxBytes: '10', maxEntries: 1 }]) {
    assert.throws(() => createMemoryStorage(options), { code: 'SUPPORT_BAD_OPTION' }, JSON.stringify(options));
  }
  // A node costs the UTF-8 length of its key written with '/', and a file the UTF-8 length of its text too: 'ab' → 2, 'ab/é' → 5 + text.
  const memory = createMemoryStorage({ maxBytes: 12, maxEntries: 3 });
  await memory.writeTextAtomic(['ab', 'é'], 'xyz'); // container 'ab' (2) + file 'ab/é' (5 + 3)
  assert.deepEqual(memory.usage(), { bytes: 10, entries: 2 });
  await assert.rejects(memory.writeTextAtomic(['ab', 'é'], 'xyzw12'), { code: 'SUPPORT_QUOTA_EXCEEDED' });
  assert.equal(await memory.readText(['ab', 'é']), 'xyz', 'the prior value is intact');
  await memory.writeTextAtomic(['ab', 'é'], 'xyzw1'); // exactly maxBytes
  assert.deepEqual(memory.usage(), { bytes: 12, entries: 2 });
  await assert.rejects(memory.writeTextAtomic(['q'], ''), { code: 'SUPPORT_QUOTA_EXCEEDED' });
  await assert.rejects(memory.ensureContainer(['q']), { code: 'SUPPORT_QUOTA_EXCEEDED' });
  assert.equal(await memory.exists(['q']), false);
  await memory.writeTextAtomic(['ab', 'é'], '');
  await memory.writeTextAtomic(['q'], 'r'); // 12 - 5 + 2 = 9 bytes, 3 entries
  assert.deepEqual(memory.usage(), { bytes: 9, entries: 3 });
  await assert.rejects(memory.writeTextAtomic(['z'], ''), { code: 'SUPPORT_QUOTA_EXCEEDED' }, 'maxEntries');
  // A write that would add a container and a file at once is refused whole, leaving no container behind.
  await memory.deleteFile(['q']);
  await assert.rejects(memory.writeTextAtomic(['m', 'n'], ''), { code: 'SUPPORT_QUOTA_EXCEEDED' });
  assert.equal(await memory.exists(['m']), false);
  await memory.deleteByPrefix(['ab']);
  assert.deepEqual(memory.usage(), { bytes: 0, entries: 0 });
  // Two storages share nothing.
  const other = createMemoryStorage(ROOMY);
  await other.writeTextAtomic(['ab'], 'x');
  assert.equal(await memory.exists(['ab']), false);
});

test('the memory storage runs in a bare V8 context with no Node global', async () => {
  const { module } = bareSupport('memory-storage');
  const storage = module.createMemoryStorage({ maxBytes: 100, maxEntries: 10 });
  await storage.writeTextAtomic(['a', 'b'], 'x\ud800');
  assert.equal(await storage.readText(['a', 'b']), 'x\ufffd');
  assert.equal(await storage.exists(['a']), true);
  await storage.deleteByPrefix(['a']);
  assert.equal(await storage.readText(['a', 'b']), null);
});
