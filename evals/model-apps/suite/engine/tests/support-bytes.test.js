'use strict'; // @test area=support layer=unit kind=behaviour
// engine/support/bytes.js against Node's Buffer: concat, equals and an owned copy that shares no storage with its source.

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { seeded, int, randomBytes, corpusBytes, bareSupport } = require('./helpers/support-corpus.js');
const { isBytes, concatBytes, bytesEqual, ownedCopy, anyBytesView } = require('../../../../../plugins/model-apps/engine/support/bytes.js');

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

// What anyBytesView answers, in plain numbers: the bytes it reads, whether they are shared memory, or that they cannot be reached.
const readOf = (answer) => (answer === null ? null : answer.invalid ? 'invalid' : { bytes: [...answer.view], length: answer.length, shared: answer.shared });

test('anyBytesView reads the bytes of any typed array, DataView or ArrayBuffer by its slots, in bytes, whatever its element type or realm', () => {
  const words = Uint16Array.of(0x4241, 0x4443);
  const wide = [
    [words, [0x41, 0x42, 0x43, 0x44]],
    [new Uint16Array(words.buffer, 2, 1), [0x43, 0x44]],
    [Int32Array.of(-1), [0xff, 0xff, 0xff, 0xff]],
    [new Float64Array(1), [0, 0, 0, 0, 0, 0, 0, 0]],
    [BigInt64Array.of(1n), [1, 0, 0, 0, 0, 0, 0, 0]],
    [new BigInt64Array(0), []],
    [new Uint8ClampedArray([7]), [7]],
    [new DataView(words.buffer, 1, 2), [0x42, 0x43]],
    [words.buffer, [0x41, 0x42, 0x43, 0x44]],
    [Buffer.from('AB'), [0x41, 0x42]],
    [vm.runInNewContext('Uint16Array.of(0x4241)'), [0x41, 0x42]],
    [vm.runInNewContext('new DataView(Uint8Array.of(1, 2, 3).buffer, 1)'), [2, 3]],
    [vm.runInNewContext('Uint8Array.of(9).buffer'), [9]],
  ];
  for (const [value, expected] of wide) {
    const answer = anyBytesView(value);
    assert.deepEqual(readOf(answer), { bytes: expected, length: expected.length, shared: false });
    assert.equal(Object.getPrototypeOf(answer.view), Uint8Array.prototype, 'a plain Uint8Array of this realm');
  }
  // The same memory, not a copy.
  const source = new Uint8Array(2);
  anyBytesView(source).view[1] = 5;
  assert.equal(source[1], 5);
});

test('anyBytesView tells shared memory, unreachable bytes and values that hold no bytes apart, and runs none of a value\'s code', () => {
  const shared = new SharedArrayBuffer(2);
  new Uint8Array(shared).set([1, 2]);
  assert.deepEqual(readOf(anyBytesView(new Uint8Array(shared))), { bytes: [1, 2], length: 2, shared: true });
  assert.deepEqual(readOf(anyBytesView(new DataView(shared, 1))), { bytes: [2], length: 1, shared: true });
  assert.deepEqual(readOf(anyBytesView(Buffer.from(shared))), { bytes: [1, 2], length: 2, shared: true });
  assert.equal(anyBytesView(shared), null, 'a bare SharedArrayBuffer is not read');

  const detached = (view) => { structuredClone(view.buffer, { transfer: [view.buffer] }); return view; };
  const shrinking = new ArrayBuffer(8, { maxByteLength: 8 });
  const past = new Uint8Array(shrinking, 4, 4);
  const pastView = new DataView(shrinking, 4, 4);
  const tracking = new Uint8Array(shrinking, 2);
  shrinking.resize(3);
  const unreachable = [
    detached(Uint8Array.of(1)), detached(Uint8Array.of(1)).buffer, detached(new DataView(new ArrayBuffer(2))),
    detached(new Uint8Array(new ArrayBuffer(4), 4)), detached(Buffer.from(new ArrayBuffer(2))), past, pastView,
  ];
  unreachable.forEach((value, i) => assert.equal(readOf(anyBytesView(value)), 'invalid', `unreachable #${i}`));
  assert.deepEqual(readOf(anyBytesView(tracking)), { bytes: [0], length: 1, shared: false }, 'a length-tracking view keeps what is left');
  assert.deepEqual(readOf(anyBytesView(new Uint8Array(0))), { bytes: [], length: 0, shared: false }, 'a genuinely empty view is empty, not invalid');

  let traps = 0;
  const trap = () => { traps += 1; throw new Error('trapped'); };
  const counted = new Proxy(Uint8Array.of(1), Object.fromEntries(['get', 'has', 'getPrototypeOf', 'ownKeys', 'getOwnPropertyDescriptor'].map((k) => [k, trap])));
  const forged = [
    counted,
    { [Symbol.toStringTag]: 'Uint8Array', buffer: new ArrayBuffer(1), byteOffset: 0, byteLength: 1, length: 1 },
    Object.create(Uint8Array.prototype),
    Object.create(DataView.prototype),
    Object.create(ArrayBuffer.prototype),
    [1, 2],
    null, undefined, 'AB', 1, () => {},
  ];
  forged.forEach((value, i) => assert.equal(anyBytesView(value), null, `forged #${i}`));
  assert.equal(traps, 0, 'no trap of a Proxy ran');
});

test('anyBytesView reads in a bare V8 context with no Node global', () => {
  const { module, context } = bareSupport('bytes');
  const answer = module.anyBytesView(vm.runInContext('new DataView(Uint16Array.of(0x4241).buffer)', context));
  assert.deepEqual([...answer.view], [0x41, 0x42]);
  assert.equal(answer.shared, false);
  assert.equal(module.anyBytesView(vm.runInContext('({ byteLength: 1 })', context)), null);
});
