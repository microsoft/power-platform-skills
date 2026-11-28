'use strict';
// Every engine/support helper that takes bytes, against the shapes bytes arrive in. Each answer must be the answer for the bytes the
// array really holds — its [[ViewedArrayBuffer]] from [[ByteOffset]] for [[ArrayLength]] bytes — whatever realm made it, whatever
// view it is, and whatever an own `length` property or a subclass getter claims; and a detached or out-of-bounds view is a coded
// refusal (SUPPORT_DETACHED_BYTES) in every one of them, never an uncoded TypeError or a silent empty answer.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const vm = require('node:vm');
const bytes = require('../support/bytes.js');
const utf8 = require('../support/utf8.js');
const pagesUtf8 = require('../pages/utf8.js');
const { sha256Hex } = require('../support/sha256.js');
const { sha1Bytes, sha1Hex } = require('../support/sha1.js');
const { encodeBase64, encodeBase64Url, decodeBase64 } = require('../support/base64.js');
const { encodeHex, decodeHex } = require('../support/hex.js');
const { uuidV5, bytesToGuid, guidToBytes } = require('../support/uuid5.js');
const { clonePlain } = require('../support/clone.js');
// Loaded in the tests that use it, so the rest of the file still reports on a tree without it.
const blocks = () => require('../support/hash-blocks.js');

const NS = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';

// [name, helper, what Node answers for the same bytes as a Buffer]. The helper's answer is turned into something deepEqual compares.
// While the typed-array intrinsics are replaced (below), spreading an array would call the replaced iterator, so the helper's own answer
// is kept as it is and turned into an array once the intrinsics are back.
const deferred = { on: false };
const asArray = (u8) => (deferred.on ? u8 : [...u8]);
// A fatal TextDecoder throws where the fatal helpers answer null.
const fatal = (options) => (buf) => {
  try {
    return new TextDecoder('utf-8', options).decode(buf);
  } catch {
    return null;
  }
};
const HELPERS = [
  ['ownedCopy', (b) => asArray(bytes.ownedCopy(b)), (buf) => asArray(buf)],
  ['concatBytes', (b) => asArray(bytes.concatBytes([b, b])), (buf) => asArray(Buffer.concat([buf, buf]))],
  ['bytesEqual', (b, plain) => bytes.bytesEqual(b, plain), () => true],
  ['decodeUtf8 replace', (b) => utf8.decodeUtf8(b, utf8.UTF8_MODES.REPLACE), (buf) => buf.toString('utf8')],
  ['decodeUtf8 fatal-keep-bom', (b) => utf8.decodeUtf8(b, utf8.UTF8_MODES.FATAL_KEEP_BOM), fatal({ fatal: true, ignoreBOM: true })],
  ['decodeUtf8Fatal', (b) => utf8.decodeUtf8Fatal(b), fatal({ fatal: true })],
  ['pages decodeUtf8Fatal', (b) => pagesUtf8.decodeUtf8Fatal(b), fatal({ fatal: true })],
  ['sha256Hex', (b) => sha256Hex(b), (buf) => crypto.createHash('sha256').update(buf).digest('hex')],
  ['sha1Hex', (b) => sha1Hex(b), (buf) => crypto.createHash('sha1').update(buf).digest('hex')],
  ['sha1Bytes', (b) => asArray(sha1Bytes(b)), (buf) => asArray(crypto.createHash('sha1').update(buf).digest())],
  ['encodeBase64', (b) => encodeBase64(b), (buf) => buf.toString('base64')],
  ['encodeBase64Url', (b) => encodeBase64Url(b), (buf) => buf.toString('base64url')],
  ['encodeHex', (b) => encodeHex(b), (buf) => buf.toString('hex')],
  ['uuidV5', (b) => uuidV5(NS, b), (buf) => require('../../scripts/lib/creates-identity.js').uuidV5(NS, buf)],
  ['clonePlain', (b) => asArray(clonePlain(b)), (buf) => asArray(structuredClone(new Uint8Array(buf)))],
  ['clonePlain nested', (b) => asArray(clonePlain({ b }).b), (buf) => asArray(buf)],
];

// The bytes an array really holds, read through the intrinsic slots and never through its own `length`.
const realBuffer = (u8) => Buffer.from(Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), 'buffer').get.call(u8),
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), 'byteOffset').get.call(u8),
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), 'length').get.call(u8));

class ShortLength extends Uint8Array {
  get length() { return 1; }
}

// Each shape holds 'ABC' (or more) but may say otherwise.
function shapes() {
  const realm = vm.createContext({});
  return [
    ['a foreign-realm array', vm.runInContext('new Uint8Array([65, 66, 67])', realm)],
    ['a foreign-realm view at a non-zero offset', vm.runInContext('new Uint8Array([9, 9, 65, 66, 67, 9]).subarray(2, 5)', realm)],
    ['a foreign-realm [1, 2, 3]', vm.runInContext('new Uint8Array([1, 2, 3])', realm)],
    ['a foreign-realm UTF-8 text', vm.runInContext('new Uint8Array([0xef, 0xbb, 0xbf, 0xc3, 0xa9, 0x41])', realm)],
    ['a pooled Buffer', Buffer.from('ABC')],
    ['a view at a non-zero offset', new Uint8Array([9, 65, 66, 67, 9]).subarray(1, 4)],
    ['an own length property', Object.defineProperty(new Uint8Array([65, 66, 67]), 'length', { value: 1 })],
    ['a foreign array with an own length property', Object.defineProperty(vm.runInContext('new Uint8Array([65, 66, 67])', realm), 'length', { value: 7 })],
    ['a subclass whose length getter says 1', ShortLength.from([65, 66, 67])],
    ['16 foreign bytes', vm.runInContext('new Uint8Array(16).map((_, i) => i * 17)', realm)],
  ];
}

test('every byte-taking helper answers for the bytes an array really holds, whatever realm, view or length property', () => {
  for (const [shape, input] of shapes()) {
    const real = realBuffer(input);
    const plain = Uint8Array.from(real);
    for (const [name, helper, node] of HELPERS) {
      const want = node(real);
      assert.deepEqual(helper(input, plain), want, `${name} of ${shape}`);
      assert.deepEqual(helper(plain, plain), want, `${name} of the plain copy of ${shape}`);
    }
    if (real.length === 16) assert.equal(bytesToGuid(input), bytesToGuid(plain), `bytesToGuid of ${shape}`);
    else assert.throws(() => bytesToGuid(input), { code: 'SUPPORT_NOT_BYTES' }, `bytesToGuid of ${shape}`);
  }
});

test('the review\'s pinned answers: a foreign [1, 2, 3] and an own length of 1', () => {
  const foreign = vm.runInNewContext('new Uint8Array([1, 2, 3])');
  assert.equal(sha256Hex(foreign), '039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81');
  assert.notEqual(sha256Hex(foreign), sha256Hex('1,2,3'), 'bytes are never hashed as their printed form');
  const ownLength = Object.defineProperty(new Uint8Array([65, 66, 67]), 'length', { value: 1 });
  assert.equal(utf8.decodeUtf8(ownLength, utf8.UTF8_MODES.REPLACE), 'ABC');
  assert.equal(sha1Hex(ownLength), '3c01bdbb26f358bab27f267924aa2c9a03fcfdb8');
  assert.deepEqual([...clonePlain(ownLength)], [65, 66, 67]);
});

test('sha256Hex keeps String() for what is not bytes, as its callers have it', () => {
  for (const value of [12, null, undefined, [1, 2, 3], { toString: () => 'x' }, new Uint16Array([1, 2]), vm.runInNewContext('new Uint16Array([1, 2])')]) {
    assert.equal(sha256Hex(value), crypto.createHash('sha256').update(Buffer.from(String(value), 'utf8')).digest('hex'), String(value));
  }
});

test('a value String() cannot convert is SUPPORT_NOT_TEXT in every text-coercing helper; a Symbol keeps its printed form', () => {
  const unprintable = [Object.create(null), { toString: null, valueOf: null }, { [Symbol.toPrimitive]() { throw { get name() { throw new Error('secondary'); } }; } }];
  for (const value of unprintable) {
    assert.throws(() => String(value)); // Node's own coercion refuses each of them
    assert.throws(() => sha256Hex(value), (e) => e instanceof Error && e.code === 'SUPPORT_NOT_TEXT', 'sha256Hex');
    assert.throws(() => utf8.encodeUtf8(value), (e) => e instanceof Error && e.code === 'SUPPORT_NOT_TEXT', 'encodeUtf8');
    assert.throws(() => pagesUtf8.encodeUtf8(value), (e) => e instanceof Error && e.code === 'SUPPORT_NOT_TEXT', 'pages encodeUtf8');
    assert.throws(() => utf8.encodeUtf8('x', value), (e) => e instanceof Error && e.code === 'SUPPORT_BAD_OPTION', 'an unprintable mode');
  }
  // String(Symbol('x')) is 'Symbol(x)', so the existing sha256 coercion hashes a Symbol as that text; that stays.
  assert.equal(sha256Hex(Symbol('x')), crypto.createHash('sha256').update('Symbol(x)', 'utf8').digest('hex'));
});

function detachedViews() {
  const out = [];
  const whole = new ArrayBuffer(4);
  const view = new Uint8Array(whole);
  structuredClone(whole, { transfer: [whole] });
  out.push(['a view of a detached buffer', view]);
  const realm = vm.createContext({});
  const foreign = vm.runInContext('const b = new ArrayBuffer(3); const v = new Uint8Array(b, 1); structuredClone(b, { transfer: [b] }); v', Object.assign(realm, { structuredClone }));
  out.push(['a foreign view of a detached buffer', foreign]);
  const resizable = new ArrayBuffer(8, { maxByteLength: 8 });
  const outOfBounds = new Uint8Array(resizable, 4, 4);
  resizable.resize(2);
  out.push(['a fixed view a resizable buffer shrank past', outOfBounds]);
  return out;
}

test('a detached or out-of-bounds view is SUPPORT_DETACHED_BYTES in every byte-taking helper', () => {
  for (const [shape, input] of detachedViews()) {
    for (const [name, helper] of HELPERS) {
      assert.throws(() => helper(input, new Uint8Array(0)), { code: 'SUPPORT_DETACHED_BYTES' }, `${name} of ${shape}`);
    }
    assert.throws(() => bytesToGuid(input), { code: 'SUPPORT_DETACHED_BYTES' }, `bytesToGuid of ${shape}`);
    assert.throws(() => bytes.bytesEqual(new Uint8Array(0), input), { code: 'SUPPORT_DETACHED_BYTES' });
    assert.equal(bytes.isBytes(input), true, 'it is still a Uint8Array; it just holds nothing that can be read');
  }
  // A real empty array is not that: it is zero bytes.
  for (const empty of [new Uint8Array(0), new Uint8Array(new ArrayBuffer(4), 4), vm.runInNewContext('new Uint8Array(0)')]) {
    assert.equal(sha256Hex(empty), crypto.createHash('sha256').digest('hex'));
    assert.deepEqual([...bytes.ownedCopy(empty)], []);
  }
});

test('the padding arithmetic is exact past 2^31 bytes, without allocating the message', () => {
  // The old ((length + 9 + 63) >> 6) << 6 is negative here, so both hashes threw a RangeError allocating it.
  const boundary = 2147483576;
  assert.ok((((boundary + 9 + 63) >> 6) << 6) < 0, 'the 32-bit expression the helpers used overflows at this length');
  for (const length of [0, 1, 55, 56, 63, 64, 119, 120, 0x1fffffff, 0x20000000, 0x20000001, boundary, 2 ** 32 + 7, 2 ** 40 + 3, Number.MAX_SAFE_INTEGER]) {
    const { fullBytes, tail } = blocks().paddingTail(length);
    const rest = length % 64;
    assert.equal(fullBytes, length - rest, `full blocks of ${length}`);
    assert.equal(tail.length, rest < 56 ? 64 : 128, `tail of ${length}`);
    assert.equal(tail[rest], 0x80);
    for (let i = rest + 1; i < tail.length - 8; i += 1) assert.equal(tail[i], 0);
    const bits = BigInt(length) * 8n;
    const written = tail.slice(tail.length - 8).reduce((n, b) => (n << 8n) | BigInt(b), 0n);
    assert.equal(written, bits, `the length in bits of ${length}`);
  }
  for (const bad of [-1, 1.5, NaN, Number.MAX_SAFE_INTEGER + 1, '64']) assert.throws(() => blocks().paddingTail(bad), { code: 'SUPPORT_BAD_OPTION' });
});

test('the block walk over a real message is the padded message FIPS 180-4 §5.1.1 describes', () => {
  for (const length of [0, 1, 55, 56, 63, 64, 65, 119, 120, 127, 128, 200]) {
    const message = Uint8Array.from({ length }, (_, i) => (i * 31 + 7) & 0xff);
    const seen = [];
    blocks().forEachBlock(message, length, (block, at) => seen.push(...block.subarray(at, at + 64)));
    const padded = new Uint8Array(Math.ceil((length + 9) / 64) * 64);
    padded.set(message);
    padded[length] = 0x80;
    new DataView(padded.buffer).setUint32(padded.length - 4, length * 8);
    assert.deepEqual(seen, [...padded], `length ${length}`);
  }
});

// Everything a helper may not consult once it is loaded: the shared typed-array prototype's length and methods, and its constructor's
// statics. Each is replaced by one that lies or throws, the way a script that ran after load could replace it.
function replaceTypedArrayIntrinsics() {
  const proto = Object.getPrototypeOf(Uint8Array.prototype);
  const ctor = Object.getPrototypeOf(Uint8Array);
  const saved = [];
  const replace = (target, key, descriptor) => {
    saved.push([target, key, Object.getOwnPropertyDescriptor(target, key)]);
    Object.defineProperty(target, key, { configurable: true, ...descriptor });
  };
  const thrower = (key) => ({ writable: true, value() { throw new Error(`%TypedArray%.${String(key)} was consulted`); } });
  replace(proto, 'length', { get: () => 1 });
  for (const key of ['set', 'subarray', 'slice', 'fill', 'values', 'map', Symbol.iterator]) replace(proto, key, thrower(key));
  for (const key of ['of', 'from']) replace(ctor, key, thrower(key));
  return () => { for (const [target, key, descriptor] of saved.reverse()) Object.defineProperty(target, key, descriptor); };
}

test('a typed-array prototype replaced after load changes nothing a helper reads or answers', () => {
  const realm = vm.createContext({});
  const inputs = [['Uint8Array.of(65, 66, 67)', Uint8Array.of(65, 66, 67)], ['a foreign [65, 66, 67]', vm.runInContext('new Uint8Array([65, 66, 67])', realm)],
    ['16 bytes', Uint8Array.from({ length: 16 }, (_, i) => i * 17)]];
  const extra = [
    ['encodeUtf8', () => utf8.encodeUtf8('aé€😀\ud800'), (out) => [...out], () => [...Buffer.from('aé€😀\ud800', 'utf8')]],
    ['sha256Hex of text', () => sha256Hex('aé€'), (out) => out, () => crypto.createHash('sha256').update('aé€').digest('hex')],
    ['decodeHex', () => decodeHex('41424g'), (out) => [...out], () => [...Buffer.from('41424g', 'hex')]],
    ['decodeBase64', () => decodeBase64('QUJD RA=='), (out) => [...out], () => [...Buffer.from('QUJD RA==', 'base64')]],
    ['guidToBytes', () => guidToBytes(NS), (out) => [...out], () => [...Buffer.from(NS.replace(/-/g, ''), 'hex')]],
    ['uuidV5 of text', () => uuidV5(NS, 'name'), (out) => out, () => require('../../scripts/lib/creates-identity.js').uuidV5(NS, 'name')],
  ];
  const want = [];
  for (const [shape, input] of inputs) for (const [name, , node] of HELPERS) want.push([`${name} of ${shape}`, node(realBuffer(input))]);
  for (const [name, , , node] of extra) want.push([name, node()]);
  const plain = Uint8Array.of(65, 66, 67);
  const got = [];
  const restore = replaceTypedArrayIntrinsics();
  deferred.on = true;
  try {
    for (const [, input] of inputs) {
      for (const [, helper] of HELPERS) {
        try { got.push({ value: helper(input, input === inputs[0][1] ? plain : input) }); } catch (error) { got.push({ error }); }
      }
    }
    for (const [, run] of extra) {
      try { got.push({ value: run() }); } catch (error) { got.push({ error }); }
    }
  } finally {
    deferred.on = false;
    restore();
  }
  const converters = [...inputs.flatMap(() => HELPERS.map(() => (v) => (ArrayBuffer.isView(v) ? [...v] : v))), ...extra.map(([, , convert]) => convert)];
  for (let i = 0; i < want.length; i += 1) {
    const [label, expected] = want[i];
    assert.equal(got[i].error, undefined, `${label} threw ${got[i].error && got[i].error.message}`);
    assert.deepEqual(converters[i](got[i].value), expected, label);
  }
});

test('concatBytes snapshots its list, so an item detached by a later getter is the coded refusal', () => {
  const a = Uint8Array.of(65);
  const list = [a];
  Object.defineProperty(list, 1, { enumerable: true, get() { structuredClone(a.buffer, { transfer: [a.buffer] }); return Uint8Array.of(66); } });
  assert.throws(() => bytes.concatBytes(list), { code: 'SUPPORT_DETACHED_BYTES' });
  // A list read that throws, even with a thrown value whose own properties throw, is a coded refusal and the value is not read.
  const hostile = { get name() { throw new Error('secondary'); }, get message() { throw new Error('secondary'); } };
  const throwing = [];
  Object.defineProperty(throwing, 0, { get() { throw hostile; } });
  assert.throws(() => bytes.concatBytes(throwing), { code: 'SUPPORT_NOT_BYTES' });
  assert.throws(() => bytes.concatBytes(new Proxy([], { get() { throw hostile; } })), { code: 'SUPPORT_NOT_BYTES' });
});
