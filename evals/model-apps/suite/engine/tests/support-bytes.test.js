'use strict'; // @test area=support layer=unit kind=behaviour
// engine/support/bytes.js against Node's Buffer: concat, equals and an owned copy that shares no storage with its source.

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { seeded, int, randomBytes, corpusBytes, bareSupport } = require('./helpers/support-corpus.js');
const { isBytes, concatBytes, bytesEqual, ownedCopy } = require('../../../../../plugins/model-apps/engine/support/bytes.js');

function parts(next) {
  const out = [];
  for (let i = int(next, 5); i > 0; i -= 1) {
    const whole = randomBytes(next, int(next, 40));
    // A view into the middle of a larger buffer, and a pooled Buffer (Buffer.from shares an 8 KiB pool, so its byteOffset is not 0).
    const r = next();
    if (r < 0.3) out.push(whole.subarray(int(next, whole.length + 1)));
    else if (r < 0.6) out.push(Buffer.from(whole));
    else out.push(whole);
  }
  return out;
}

test('concatBytes answers the bytes Buffer.concat does, as a plain Uint8Array', () => {
  const next = seeded(101);
  const lists = [[], [new Uint8Array(0)], corpusBytes()];
  for (let i = 0; i < 300; i += 1) lists.push(parts(next));
  for (const list of lists) {
    const ours = concatBytes(list);
    assert.equal(Object.getPrototypeOf(ours), Uint8Array.prototype);
    assert.deepEqual(Buffer.from(ours), Buffer.concat(list));
  }
  assert.throws(() => concatBytes(['abc']), { code: 'SUPPORT_NOT_BYTES' });
  assert.throws(() => concatBytes('abc'), { code: 'SUPPORT_NOT_BYTES' });
});

test('bytesEqual answers what Buffer.equals does, whatever views the two arrive in', () => {
  const next = seeded(102);
  const all = corpusBytes();
  for (let i = 0; i < 300; i += 1) all.push(randomBytes(next, int(next, 4)));
  for (const a of all) {
    for (const b of all.slice(0, 60)) {
      assert.equal(bytesEqual(a, b), Buffer.from(a).equals(Buffer.from(b)));
      assert.equal(bytesEqual(Buffer.from(a), b.slice()), Buffer.from(a).equals(Buffer.from(b)));
    }
  }
  assert.throws(() => bytesEqual('a', 'a'), { code: 'SUPPORT_NOT_BYTES' });
});

test('ownedCopy shares no storage with its source, where a Buffer\'s own slice does', () => {
  const pooled = Buffer.from('owned copy');
  assert.notEqual(pooled.byteOffset + pooled.length, pooled.buffer.byteLength, 'Buffer.from is pooled, so its buffer is larger than it');
  const sharing = pooled.slice(0, 4);
  sharing[0] = 0x4f;
  assert.equal(pooled[0], 0x4f, "Buffer's slice shares its storage: the reason ownedCopy never calls the input's own methods");

  // A subclass whose slice and subarray hand back views of the same memory, as Buffer's do.
  class SharingBytes extends Uint8Array {
    slice(start, end) { return this.subarray(start, end); }
  }
  for (const source of [pooled, SharingBytes.from([1, 2, 3, 4]), new Uint8Array(16).subarray(3, 9), new Uint8Array(0)]) {
    const copy = ownedCopy(source);
    assert.equal(Object.getPrototypeOf(copy), Uint8Array.prototype, 'a plain Uint8Array, never the subclass');
    assert.equal(copy.byteOffset, 0);
    assert.equal(copy.buffer.byteLength, source.length, 'its own buffer, exactly its length');
    assert.deepEqual([...copy], [...source]);
    if (source.length) {
      const before = source[0];
      source[0] ^= 0xff;
      assert.equal(copy[0], before, 'a write to the source does not reach the copy');
      copy[1] ^= 0xff;
      assert.notEqual(copy[1], source[1], 'a write to the copy does not reach the source');
    }
  }
  assert.throws(() => ownedCopy([1, 2]), { code: 'SUPPORT_NOT_BYTES' });
  assert.throws(() => ownedCopy(new Uint16Array(2)), { code: 'SUPPORT_NOT_BYTES' });
  assert.throws(() => ownedCopy(new DataView(new ArrayBuffer(2))), { code: 'SUPPORT_NOT_BYTES' });
});

test('isBytes knows a Uint8Array from any realm, and nothing else', () => {
  const foreign = vm.runInNewContext('new Uint8Array([1, 2])');
  assert.equal(foreign instanceof Uint8Array, false, 'instanceof does not cross a realm');
  assert.equal(isBytes(foreign), true);
  assert.deepEqual([...ownedCopy(foreign)], [1, 2]);
  assert.equal(Object.getPrototypeOf(ownedCopy(foreign)), Uint8Array.prototype, 'the copy belongs to the realm that made it');
  for (const yes of [new Uint8Array(1), Buffer.alloc(1)]) assert.equal(isBytes(yes), true);
  const fake = { length: 1, 0: 1, [Symbol.toStringTag]: 'Uint8Array' };
  const nos = [null, undefined, 'ab', [1], new Uint8ClampedArray(1), new Int8Array(1), new ArrayBuffer(1), fake, Object.create(Uint8Array.prototype)];
  nos.forEach((no, i) => assert.equal(isBytes(no), false, `not bytes #${i}`));
});

test('the bytes helpers run in a bare V8 context with no Node global', () => {
  const { module, context } = bareSupport('bytes');
  const a = vm.runInContext('new Uint8Array([1, 2])', context);
  const joined = module.concatBytes([a, new Uint8Array([3])]);
  assert.deepEqual([...joined], [1, 2, 3]);
  assert.equal(module.bytesEqual(joined, Uint8Array.of(1, 2, 3)), true);
  assert.equal(module.isBytes(module.ownedCopy(a)), true);
});
