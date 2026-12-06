'use strict'; // @test area=engine-core layer=unit kind=behaviour
// engine/support/hash.js (Node's crypto) and engine/support/sha256.js (plain JavaScript, for a host with no crypto) must be one function:
// a module that moves into engine/ takes its SHA-256 from the engine, the Node callers that stay keep hash.js, and a hash one of them
// persisted (a binding's intentSha256, a page's content fingerprint, a turn record's digests) is compared with a hash the other answers.
// So every form a caller hands either of them today is hashed here by both and compared byte for byte, and a few known answers pin
// both, so the two cannot drift together.
//
// What the callers pass: text built by canonicalJson / stableStringify / a template, a page's source text, and (Node callers only) a
// Buffer. Both hash a Uint8Array (a Buffer among them) as its bytes and anything else as the UTF-8 of String(value); only the input
// encoding 'utf8' and the digest 'hex' are in use.
//
// The boundary, pinned below: strings and Buffers hash as they always did. A non-empty plain Uint8Array is now its bytes, where hash.js
// once hashed its printed form ('1,2,3'); an empty one is the empty message either way. Every other typed array, a DataView and an
// ArrayBuffer are still the text String() makes of them. A view whose bytes are gone (a detached buffer, or a resizable one shrunk past
// the view) is where the two differ: hash.js hashes it as the empty message, the engine refuses it (SUPPORT_DETACHED_BYTES). No caller
// passes a plain Uint8Array or another typed array today.

const test = require('node:test');
const assert = require('node:assert');
const { sha256 } = require('../../../../../plugins/model-apps/engine/support/hash.js');
const { sha256Hex } = require('../../../../../plugins/model-apps/engine/support/sha256.js');

function random(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

const same = (value, label) => {
  const node = sha256(value);
  assert.match(node, /^[0-9a-f]{64}$/, `${label}: hash.js answers lower-case hex`);
  assert.strictEqual(sha256Hex(value), node, label);
};

test('known answers: both give the FIPS 180-4 example digests', () => {
  const vectors = [
    ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    ['abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq', '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'],
  ];
  for (const [text, digest] of vectors) {
    assert.strictEqual(sha256(text), digest, `hash.js of ${JSON.stringify(text)}`);
    assert.strictEqual(sha256Hex(text), digest, `the engine's of ${JSON.stringify(text)}`);
  }
});

test('text: non-ASCII, lone and reversed surrogates, a byte order mark and every length around a block boundary', () => {
  const texts = ['', 'abc', 'é', '漢字', '😀', 'é漢😀', '\ud800', '\udfff', 'a\ud800b', 'a\udc00b', '\udc00\ud800', '😀\ud83d', '\ufeffbom', '\u0000nul', 'line\r\nline\n', '\u2028\u2029'];
  for (let n = 0; n <= 130; n += 1) texts.push('x'.repeat(n));
  // A multi-byte character that straddles the 64-byte block and the 55/56-byte padding boundary.
  for (let n = 50; n <= 66; n += 1) texts.push('x'.repeat(n) + 'é漢😀');
  texts.push('é漢😀'.repeat(70000), 'x'.repeat(1 << 20));
  // What the callers build: canonical JSON of an intent, a versioned template, a page's source.
  texts.push('{"columns":["name","statecode"],"entity":"account","filter":null,"label":"Ünïcödé — 名前"}');
  texts.push(`form-page-embed/1\n${JSON.stringify({ form: 'account/main', key: 'k', page: 'p', tab: 'general', section: null, after: null })}`);
  texts.push(`genpage-content/1\n${JSON.stringify({ source: 'export default function Page() { return <div>Ω</div>; }\n', name: 'Page' })}`);
  const next = random(7);
  for (let i = 0; i < 400; i += 1) texts.push(String.fromCharCode(...Array.from({ length: Math.floor(next() * 300) }, () => Math.floor(next() * 0x10000))));
  for (const text of texts) same(text, `text of length ${text.length}: ${JSON.stringify(text.slice(0, 40))}`);
});

test('Buffers: hashed as the bytes they hold, whatever their offset in the memory under them', () => {
  // A small Buffer.from is carved out of Node's shared pool, so it starts at an offset in a larger ArrayBuffer.
  const pooled = Buffer.from('pooled small buffer');
  const big = Buffer.alloc(200000);
  for (let i = 0; i < big.length; i += 1) big[i] = (i * 31 + 7) & 0xff;
  const buffers = [Buffer.alloc(0), Buffer.from([0, 255, 1]), Buffer.from('é漢😀\ud800', 'utf8'), pooled, big, big.subarray(3, 1003), Buffer.from(big.buffer, big.byteOffset + 64, 64)];
  for (const buf of buffers) same(buf, `a Buffer of ${buf.length} bytes at offset ${buf.byteOffset}`);
  // configuration-artifacts hashes the UTF-8 Buffer of its canonical JSON: the same digest as the text itself.
  const text = '{"a":"é漢😀"}';
  assert.strictEqual(sha256(Buffer.from(text, 'utf8')), sha256Hex(text));
});

test('anything else is hashed as the UTF-8 of String(value), by both', () => {
  const values = [0, -0, 1.5, NaN, Infinity, 10n, null, undefined, true, false, {}, [], [1, [2, 3]], { toString: () => 'custom' }, { [Symbol.toPrimitive]: () => 'primitive' },
    new Date(0), Symbol('x'), new Uint16Array([1, 2]), new Int8Array([-1, 2]), new Uint8ClampedArray([1, 2]), new Float64Array([1.5]), new DataView(new ArrayBuffer(2)), new ArrayBuffer(3)];
  for (const value of values) same(value, `${typeof value} ${String(value)}`);
});

test('a value String() cannot convert is refused by both, with a coded error from the engine only', () => {
  for (const value of [Object.create(null), { [Symbol.toPrimitive]: () => { throw new Error('no'); } }]) {
    assert.throws(() => sha256(value));
    assert.throws(() => sha256Hex(value), { code: 'SUPPORT_NOT_TEXT' });
  }
  assert.throws(() => sha256(Object.create(null)), (error) => error instanceof TypeError && error.code === undefined);
});

// Where the two part, and where hash.js parts from the version that read only a Buffer as bytes. Each is pinned so a later change to
// either side shows here instead of in a persisted hash that stops matching.
test('the boundary: strings and Buffers as before, a non-empty plain Uint8Array now as bytes, other typed arrays still as text', () => {
  // A non-empty plain Uint8Array: its bytes (sha256 of 01 02 03), where hash.js once hashed the printed form '1,2,3'.
  assert.strictEqual(sha256(Uint8Array.from([1, 2, 3])), '039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81');
  assert.strictEqual(sha256('1,2,3'), '8a6ae15122001229edb8866f56e342af12ae8187203c3e3b33931743e7c0c48d');
  // An empty one hashed the empty message either way.
  assert.strictEqual(sha256(new Uint8Array(0)), sha256(''));
  // Every other typed array, a DataView and an ArrayBuffer are still the text String() makes of them.
  for (const [value, text] of [[new Uint16Array([1, 2]), '1,2'], [new Int8Array([-1, 2]), '-1,2'], [new Uint8ClampedArray([1, 2]), '1,2'],
    [new Float64Array([1.5]), '1.5'], [new DataView(new ArrayBuffer(2)), '[object DataView]'], [new ArrayBuffer(3), '[object ArrayBuffer]']]) {
    assert.strictEqual(sha256(value), sha256(text), `hash.js: ${Object.prototype.toString.call(value)} as '${text}'`);
    assert.strictEqual(sha256Hex(value), sha256(text), `the engine: ${Object.prototype.toString.call(value)} as '${text}'`);
  }
});

test('the boundary: a view whose bytes are gone is the empty message to hash.js and a coded refusal from the engine', () => {
  const empty = sha256('');
  const transferred = () => {
    const buffer = new ArrayBuffer(8);
    const view = new Uint8Array(buffer);
    structuredClone(buffer, { transfer: [buffer] });
    return view;
  };
  const shrunk = (offset, length) => {
    const buffer = new ArrayBuffer(8, { maxByteLength: 16 });
    const view = new Uint8Array(buffer, offset, length);
    buffer.resize(2);
    return view;
  };
  const transferredBuffer = () => {
    const buffer = new ArrayBuffer(8);
    const view = Buffer.from(buffer);
    structuredClone(buffer, { transfer: [buffer] });
    return view;
  };
  for (const [label, make] of [['detached', transferred], ['a detached Buffer', transferredBuffer], ['shrunk past its end', () => shrunk(0, 8)], ['shrunk past its offset', () => shrunk(4, 4)]]) {
    assert.strictEqual(sha256(make()), empty, `hash.js, ${label}`);
    assert.throws(() => sha256Hex(make()), { code: 'SUPPORT_DETACHED_BYTES' }, `the engine, ${label}`);
  }
});

test('a Uint8Array that is not a Buffer is hashed as the bytes it holds by both, from any realm and as any view', () => {
  // The engine has no Buffer, so it cannot tell one from a plain Uint8Array and reads every Uint8Array as bytes. hash.js once hashed a
  // plain one as its printed form '1,2,3', which is what no caller means: every caller that hands bytes means the bytes (a file read,
  // a response body, a nonce decoded from hex). So hash.js reads a Uint8Array as bytes too, and a Buffer hashes exactly as before.
  const vm = require('node:vm');
  const big = Uint8Array.from({ length: 5000 }, (_, i) => (i * 13 + 5) & 0xff);
  const views = [new Uint8Array(0), Uint8Array.from([1, 2, 3]), Uint8Array.from([0, 255, 1]), big, big.subarray(7, 4007), new Uint8Array(big.buffer, 64, 64),
    vm.runInNewContext('new Uint8Array([1, 2, 3])'), vm.runInNewContext('new Uint8Array(new ArrayBuffer(16), 4, 8).fill(9)')];
  for (const view of views) {
    const bytes = Buffer.from(view.buffer, view.byteOffset, view.byteLength);
    same(view, `a Uint8Array of ${view.byteLength} bytes at offset ${view.byteOffset}`);
    assert.strictEqual(sha256(view), sha256(bytes), `hash.js reads a Uint8Array of ${view.byteLength} bytes as a Buffer of the same bytes`);
  }
  assert.notStrictEqual(sha256(Uint8Array.from([1, 2, 3])), sha256('1,2,3'), 'a Uint8Array is no longer hashed as its printed form');
});
