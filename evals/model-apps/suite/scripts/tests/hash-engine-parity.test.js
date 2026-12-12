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
//
// The third: the Node host's `hash` port (scripts/host/node/ports/hash.js), the engine's sha256 over node:crypto (hash.js sha256With).
// It must answer what hash.js answers for every input, the parting cases included (it decides them in hash.js before node:crypto sees
// a byte), so every comparison below is made through it too: the stored baselines, page records and settlements it now hashes keep
// the digests hash.js recorded.

const test = require('node:test');
const assert = require('node:assert');
const { sha256, sha256With } = require('../../../../../plugins/model-apps/engine/support/hash.js');
const { sha256Hex } = require('../../../../../plugins/model-apps/engine/support/sha256.js');
const { hashPort } = require('../../../../../plugins/model-apps/scripts/host/node/ports/hash.js');

const platform = hashPort().sha256Hex;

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
  assert.strictEqual(platform(value), node, `${label}: the platform port`);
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
    assert.strictEqual(platform(text), digest, `the platform port's of ${JSON.stringify(text)}`);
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
  // The platform port lets out exactly what hash.js lets out: the bare TypeError, and the value's own error as it was thrown.
  assert.throws(() => platform(Object.create(null)), (error) => error instanceof TypeError && error.code === undefined);
  const own = new RangeError('no text');
  assert.throws(() => platform({ toString() { throw own; } }), (error) => error === own);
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
    assert.strictEqual(platform(value), sha256(text), `the platform port: ${Object.prototype.toString.call(value)} as '${text}'`);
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
    assert.strictEqual(platform(make()), empty, `the platform port, ${label}`);
  }
  // Another realm's view whose buffer was transferred away: the same empty message, read from the slot.
  const vm = require('node:vm');
  const foreign = vm.runInNewContext('const b = new ArrayBuffer(8); const v = new Uint8Array(b); structuredClone(b, { transfer: [b] }); v', { structuredClone });
  assert.strictEqual(sha256(foreign), empty, 'hash.js, a detached view of another realm');
  assert.strictEqual(platform(foreign), empty, 'the platform port, a detached view of another realm');
  // A view that tracks a resizable buffer's length is not detached when the buffer shrinks: it holds the bytes left.
  const tracking = new Uint8Array(new ArrayBuffer(8, { maxByteLength: 16 }));
  tracking.set([1, 2, 3, 4, 5, 6, 7, 8]);
  tracking.buffer.resize(3);
  same(tracking, 'a length-tracking view of a shrunk buffer');
  assert.strictEqual(platform(tracking), sha256(Uint8Array.from([1, 2, 3])));
});

// What the host's digest is handed: this realm's plain Uint8Array over exactly the message's bytes — the text's UTF-8 as the engine
// encodes it (a lone surrogate as EF BF BD), a view's own bytes and no more of its buffer — and what it may answer.
test('the platform port: the host digest sees exactly the bytes the engine hashes, and its answer is checked', () => {
  const seen = [];
  const capture = sha256With((bytes) => {
    seen.push({ plain: Object.getPrototypeOf(bytes) === Uint8Array.prototype, bytes: Array.from(bytes) });
    return sha256Hex(bytes);
  });
  const backing = Uint8Array.from([9, 9, 1, 2, 3, 9]);
  const vm = require('node:vm');
  for (const value of ['a\ud800😀', backing.subarray(2, 5), Buffer.from([4, 5]), vm.runInNewContext('new Uint8Array([6, 7])'), 42]) capture(value);
  assert.deepStrictEqual(seen, [
    { plain: true, bytes: [0x61, 0xef, 0xbf, 0xbd, 0xf0, 0x9f, 0x98, 0x80] },
    { plain: true, bytes: [1, 2, 3] },
    { plain: true, bytes: [4, 5] },
    { plain: true, bytes: [6, 7] },
    { plain: true, bytes: [0x34, 0x32] },
  ]);
  // A view whose bytes are gone never reaches the host's digest.
  const gone = new Uint8Array(new ArrayBuffer(4));
  structuredClone(gone.buffer, { transfer: [gone.buffer] });
  assert.strictEqual(capture(gone), sha256(''));
  assert.strictEqual(seen.length, 5);
  for (const answer of [undefined, 42, 'ABC', 'E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855', `${'0'.repeat(63)}`, `${'0'.repeat(64)}\n`]) {
    assert.throws(() => sha256With(() => answer)('x'), { code: 'SUPPORT_BAD_OPTION' }, `a host digest answering ${JSON.stringify(answer)}`);
  }
  assert.throws(() => sha256With('sha256'), { code: 'SUPPORT_BAD_OPTION' });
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

// Generated inputs at the sizes and shapes a page source reaches, each with the digest the code answered before any host digest was
// bound (recorded once, from that code, and checked against Node's crypto of Buffer.from(text, 'utf8')): a text of several MiB with
// non-BMP characters and lone surrogates in it, the same size as bytes, and the small edges. A digest that moves here is a stored
// baseline or page record that stops matching.
const GENERATED = [
  ['empty text', () => '', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
  ['empty bytes', () => new Uint8Array(0), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
  ['non-BMP only', () => '😀🀄𝄞'.repeat(1000), 'c1c1d083850b8b6c4cd54df1f2f8ef549e676ba97249671360fa8b1731d5b12d'],
  ['lone surrogates', () => '\ud800a\udc00b\udbff\udfff\udfff\ud800', '04829b1c8f21b1abf3df414544b44fd23dcef3626a442f0e8ca52d79e508d2f5'],
  ['8 MiB text', () => generatedText(8 << 20), 'a4bcc880004c7c41e89eac44a92bae43d6c7a269ef3f4cfed4adfb0368569eec'],
  ['8 MiB bytes', () => generatedBytes(8 << 20), '303246876272f669e1217ec2156681260e1d7d94d178d6e2a2aa131ab0e6ac8e'],
];

// About `bytes` UTF-8 bytes of text drawn from every plane, with lone and reversed surrogates among them.
function generatedText(bytes) {
  const next = random(911);
  const parts = [];
  let size = 0;
  while (size < bytes) {
    const pick = next();
    let part;
    if (pick < 0.6) part = 'export const line = 1;\n';
    else if (pick < 0.75) part = String.fromCharCode(0x80 + Math.floor(next() * 0x780));
    else if (pick < 0.88) part = String.fromCharCode(0x800 + Math.floor(next() * 0xd000));
    else if (pick < 0.97) part = String.fromCodePoint(0x10000 + Math.floor(next() * 0xfffff));
    else part = next() < 0.5 ? '\ud83d' : '\ude00';
    parts.push(part);
    size += Buffer.byteLength(part, 'utf8');
  }
  return parts.join('');
}

function generatedBytes(length) {
  const next = random(2024);
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i += 1) out[i] = Math.floor(next() * 256);
  return out;
}

test('generated inputs: the digests the code answered before a host digest was bound', () => {
  for (const [label, make, recorded] of GENERATED) {
    const value = make();
    assert.strictEqual(sha256(value), recorded, `${label}: as recorded`);
    same(value, label);
  }
});

// A large input: node:crypto's update refuses one piece of 2 GiB or more ("data is too long"), so the port feeds ONE hash bounded
// pieces of the view. The bound is a parameter of the port so the boundary is tested on a few bytes: one less than a piece, a piece,
// one more, and several pieces, at an offset into their buffer and as text, each the portable digest, and no piece over the bound.
test('a large input: the port feeds one node:crypto hash bounded pieces, and the digest is the portable one', () => {
  const crypto = require('node:crypto');
  const createHash = crypto.createHash;
  const pieces = [];
  let hashes = 0;
  crypto.createHash = (...args) => {
    hashes += 1;
    const hash = createHash(...args);
    const update = hash.update.bind(hash);
    hash.update = (piece) => { pieces.push(piece.length); update(piece); return hash; };
    return hash;
  };
  try {
    const chunked = hashPort({ chunkBytes: 4 }).sha256Hex;
    const inputs = [0, 3, 4, 5, 8, 13].map((size) => [`${size} bytes at an offset`, generatedBytes(size + 2).subarray(1, size + 1), size]);
    inputs.push(['five two-byte characters', 'é'.repeat(5), 10]);
    for (const [label, value, size] of inputs) {
      pieces.length = 0;
      hashes = 0;
      assert.strictEqual(chunked(value), sha256Hex(value), label);
      assert.strictEqual(hashes, 1, `${label}: one hash`);
      assert.deepStrictEqual(pieces, Array.from({ length: Math.ceil(size / 4) }, (_, i) => Math.min(4, size - i * 4)), `${label}: the pieces`);
    }
    pieces.length = 0;
    assert.strictEqual(platform(generatedBytes(13)), sha256Hex(generatedBytes(13)));
    assert.deepStrictEqual(pieces, [13], 'the default piece holds a page-sized input whole');
  } finally {
    crypto.createHash = createHash;
  }
  for (const chunkBytes of [0, -1, 1.5, '4']) assert.throws(() => hashPort({ chunkBytes }), { code: 'SUPPORT_BAD_OPTION' }, `chunkBytes ${chunkBytes}`);
});

// The pieces are made from the view's own buffer, byte offset and length, read by the intrinsic getters, never by calling `subarray`
// through Uint8Array.prototype: a script that replaces that method after the port is loaded would otherwise choose the bytes node:crypto
// hashes (an empty view made [1,2,3] the empty message's digest). And no piece size reaches 2 GiB, the size Hash.update refuses, so no
// setting brings "data is too long" back.
test('a large input: each piece is the view\'s own bytes, whatever Uint8Array.prototype.subarray does, and no piece size reaches 2 GiB', () => {
  const ports = [['the default piece', hashPort().sha256Hex], ['two-byte pieces', hashPort({ chunkBytes: 2 }).sha256Hex]];
  const inputs = [['[1,2,3]', new Uint8Array([1, 2, 3])], ['bytes at an offset', generatedBytes(9).subarray(2, 7)], ['text', 'é 漢 😀']];
  const expected = inputs.map(([, value]) => sha256Hex(value));
  // `subarray` lives on %TypedArray%.prototype, so the assignment below makes an own property of Uint8Array.prototype: the finally puts
  // back exactly the own descriptor that was there (none, normally) so no later test sees the replacement or a leftover own property.
  const ownBefore = Object.hasOwn(Uint8Array.prototype, 'subarray');
  const descriptorBefore = Object.getOwnPropertyDescriptor(Uint8Array.prototype, 'subarray');
  Uint8Array.prototype.subarray = function emptied() { return new Uint8Array(0); };
  try {
    for (const [portLabel, port] of ports) {
      inputs.forEach(([label, value], i) => assert.strictEqual(port(value), expected[i], `${portLabel}, ${label}`));
    }
  } finally {
    if (descriptorBefore) Object.defineProperty(Uint8Array.prototype, 'subarray', descriptorBefore);
    else delete Uint8Array.prototype.subarray;
  }
  assert.strictEqual(Object.hasOwn(Uint8Array.prototype, 'subarray'), ownBefore, 'no own subarray is left on Uint8Array.prototype');
  assert.deepStrictEqual(Object.getOwnPropertyDescriptor(Uint8Array.prototype, 'subarray'), descriptorBefore, 'its own descriptor is as before');
  for (const chunkBytes of [2 ** 31, 2 ** 32, Number.MAX_SAFE_INTEGER]) assert.throws(() => hashPort({ chunkBytes }), { code: 'SUPPORT_BAD_OPTION' }, `chunkBytes ${chunkBytes}`);
  assert.strictEqual(hashPort({ chunkBytes: 2 ** 31 - 1 }).sha256Hex(new Uint8Array([1, 2, 3])), expected[0], 'the largest piece size Hash.update takes');
});

// The inputs the bare-V8 vectors hash, built by one self-contained function so the realm and Node hash the same values: the FIPS
// examples, the empty message, lone surrogates, non-BMP text, 8 Mi code units of mixed text, bytes as a view at an offset, a value that
// is not text, and a view of a resizable buffer that shrank past it.
function bareInputs() {
  var s = 911;
  var next = function () { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 0x100000000; };
  var parts = [];
  var size = 0;
  while (size < 8388608) {
    var pick = next();
    var part = pick < 0.6 ? 'export const line = 1;\n' : pick < 0.8 ? String.fromCharCode(0x800 + Math.floor(next() * 0xd000)) : pick < 0.97 ? String.fromCodePoint(0x10000 + Math.floor(next() * 0xfffff)) : next() < 0.5 ? '\ud83d' : '\ude00';
    parts.push(part);
    size += part.length;
  }
  var backing = new Uint8Array([9, 1, 2, 3, 9]);
  var resizable = new ArrayBuffer(8, { maxByteLength: 16 });
  var shrunk = new Uint8Array(resizable, 0, 8);
  resizable.resize(4);
  return [
    ['empty', ''], ['abc', 'abc'], ['fips two-block', 'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'],
    ['lone surrogates', '\ud800a\udc00b\udbff\udfff\udfff\ud800'], ['non-BMP', '😀🀄𝄞'.repeat(1000)], ['8 Mi units of mixed text', parts.join('')],
    ['bytes at an offset', backing.subarray(1, 4)], ['empty bytes', new Uint8Array(0)], ['a number', 42], ['shrunk past the view', shrunk],
  ];
}

// The realm a hosting worker's V8 is: no Node and no crypto. The engine's sha256, and its sha256With over a digest the realm binds
// (here the realm's own plain-JavaScript one, as a host's native digest would be bound through its bridge), answer what Node's
// platform port answers for the same inputs — the bytes each digest reads are decided by the engine in both.
test('bare V8: the engine digest and a digest bound in the realm answer what the platform port answers in Node', () => {
  const { createHostedRealm } = require('../../engine/tests/helpers/hosted-realm.js');
  const { realm, engine, trespass } = createHostedRealm({ entries: { hash: 'support/hash.js', sha256: 'support/sha256.js' } });
  const answers = JSON.parse(realm.evaluate(`(function (hash, sha, inputs) {
    var bound = hash.sha256With(function (bytes) { return sha.sha256Hex(bytes); });
    return JSON.stringify(inputs().map(function (entry) { return [entry[0], hash.sha256(entry[1]), bound(entry[1])]; }));
  })`, { filename: 'hash-parity-bare.js', owner: 'harness' })(engine.hash, engine.sha256, realm.evaluate(`(${bareInputs})`, { filename: 'hash-parity-inputs.js', owner: 'harness' })));
  const inNode = bareInputs().map(([label, value]) => [label, sha256(value), platform(value)]);
  assert.deepStrictEqual(answers, inNode);
  for (const [label, portable, native] of inNode) assert.strictEqual(native, portable, `${label}: Node's two answers agree`);
  assert.deepStrictEqual(trespass(), [], 'what the realm recorded besides the globals it offers');
});

test('a baseline written again with other formatting: its raw text hashes anew, its canonical value as before', () => {
  const { canonicalJson } = require('../../../../../plugins/model-apps/engine/contract/canonical.js');
  const compact = '{"etag":"W/\\"5180\\"","snapshot":{"name":"Oracle Build","areas":[{"id":"area_0","title":"Wörk 😀"}]},"languageCode":1033}';
  const pretty = '{\n  "languageCode": 1033,\n  "snapshot": {\n    "areas": [\n      {\n        "title": "W\\u00f6rk \\ud83d\\ude00",\n        "id": "area_0"\n      }\n    ],\n    "name": "Oracle Build"\n  },\n  "etag": "W/\\"5180\\""\n}\n';
  for (const raw of [compact, pretty]) same(raw, `raw baseline ${JSON.stringify(raw.slice(0, 20))}`);
  assert.notStrictEqual(sha256(compact), sha256(pretty), 'the raw texts differ');
  const canonical = [compact, pretty].map((raw) => canonicalJson(JSON.parse(raw)));
  assert.strictEqual(canonical[0], canonical[1]);
  same(canonical[0], 'the canonical value');
  assert.strictEqual(sha256(canonical[0]), 'ef4353f0f4e293f9a638d4a80135444c46c8e351224aa666550c60a10220e07f');
});

// Every text the fixture corpus records a file being written with, or a run folder ending with — stored baselines (the SDK's
// .metadata records, last-applied.json with its __contentSha), page records (page-published, page-ownership, the page sources the
// records name), turn records, receipts and logs — hashed by each implementation, as text and as its UTF-8 bytes, against the digest
// the recorder made of the bytes on disk with Node's crypto. The old-workspace fixtures (the folders a route-oracle run starts in) carry
// no digest; there the implementations are compared with each other.
function corpusTexts() {
  const fs = require('node:fs');
  const path = require('node:path');
  const texts = new Map();
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const item of node) visit(item); return; }
    if (typeof node.text === 'string') {
      const digest = typeof node.sha256 === 'string' && /^[0-9a-f]{64}$/.test(node.sha256) ? node.sha256 : null;
      if (!texts.has(node.text) || digest) texts.set(node.text, digest || texts.get(node.text) || null);
    }
    for (const value of Object.values(node)) visit(value);
  };
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (entry.name.endsWith('.jsonl')) for (const line of fs.readFileSync(file, 'utf8').split('\n')) { if (line.trim()) visit(JSON.parse(line)); }
      else if (entry.name.endsWith('.json')) visit(JSON.parse(fs.readFileSync(file, 'utf8')));
    }
  };
  walk(path.join(__dirname, '..', '..', '..', 'engine', 'recordings'));
  walk(path.join(__dirname, 'fixtures', 'old-workspaces'));
  return texts;
}

test('the fixture corpus: every stored baseline, page record and recorded file hashes to the digest recorded of it', () => {
  const texts = corpusTexts();
  let withDigest = 0;
  for (const [text, digest] of texts) {
    const label = `a recorded text of ${text.length} characters: ${JSON.stringify(text.slice(0, 60))}`;
    same(text, label);
    assert.strictEqual(sha256(Buffer.from(text, 'utf8')), sha256(text), `${label}, as bytes`);
    if (digest) {
      withDigest += 1;
      assert.strictEqual(sha256(text), digest, `${label}: the digest recorded of it`);
    }
  }
  // The corpus is the route-oracle and download-oracle recordings: thousands of texts, most with the recorder's digest.
  assert.ok(texts.size > 1000 && withDigest > 1000, `the corpus was read (${texts.size} texts, ${withDigest} with a recorded digest)`);
});

// The encoding share of a rebuild: the page reads decode a file's bytes (engine/features/pages/content.js sourceText), and a text is
// hashed as its UTF-8 (engine/support/utf8.js encodeUtf8). The host's fatal decoder (scripts/host/node/ports/utf8.js decodeFatal) and an
// engine fast path for ASCII text may stand in for the engine's own only where they answer the same: so every page source of the fixture
// corpus, generated text, and the malformed inputs a page file can hold are decoded by both decoders, refused alike, and refused by
// sourceText with the same code and message; and every such text, and the ASCII edges, encodes to the bytes Node writes for it and
// hashes through the port to the portable digest. This ran before either stood in and runs unchanged after.
const PAGE_SOURCE_NOT_UTF8 = 'the page source is not valid UTF-8 — a page is stored as UTF-8 text, and sending it with bytes replaced would deploy something other than what was checked. Save the file as UTF-8 and run it again.';
const MALFORMED_PAGE_BYTES = [
  ['empty', [], ''],
  ['one BOM', [0xef, 0xbb, 0xbf, 0x61], 'a'],
  ['only a BOM', [0xef, 0xbb, 0xbf], ''],
  ['two BOMs', [0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf, 0x61], '\ufeffa'],
  ['a lone surrogate, as UTF-8 would spell it', [0x61, 0xed, 0xa0, 0x80], null],
  ['a lone low surrogate', [0xed, 0xb0, 0x80], null],
  ['an invalid byte', [0x61, 0xff, 0x62], null],
  ['an overlong NUL', [0xc0, 0x80], null],
  ['an overlong slash', [0xe0, 0x80, 0xaf], null],
  ['a truncated four-byte sequence', [0xf0, 0x9f, 0x98], null],
  ['a stray continuation byte', [0x80], null],
  ['past U+10FFFF', [0xf4, 0x90, 0x80, 0x80], null],
  ['a BOM then an invalid byte', [0xef, 0xbb, 0xbf, 0xfe], null],
  ['a non-BMP character', [0xf0, 0x9f, 0x98, 0x80], '\u{1f600}'],
];

function decodedBySourceText(bytes) {
  const { sourceText } = require('../../../../../plugins/model-apps/engine/features/pages/content.js');
  try {
    return { text: sourceText(bytes) };
  } catch (e) {
    return { code: e.code, message: e.message };
  }
}

test('the encoding share: the host decoder and the engine decoder read every page source and malformed input alike', () => {
  const vm = require('node:vm');
  const { utf8Port } = require('../../../../../plugins/model-apps/scripts/host/node/ports/utf8.js');
  const { decodeUtf8Fatal } = require('../../../../../plugins/model-apps/engine/support/utf8.js');
  const { decodeFatal } = utf8Port();
  // sourceText takes bytes by `instanceof Uint8Array`, so a view from another realm is not a page's bytes to it, as before.
  const alike = (bytes, label, foreign = false) => {
    const engine = decodeUtf8Fatal(bytes);
    assert.strictEqual(decodeFatal(bytes), engine, `${label}: the host decoder`);
    const viaSourceText = decodedBySourceText(bytes);
    if (foreign) assert.deepStrictEqual(viaSourceText, { code: 'GENPAGE_SOURCE_INVALID', message: 'the page source must be text or the bytes of a file' }, `${label}: not bytes to sourceText`);
    else if (engine === null) assert.deepStrictEqual(viaSourceText, { code: 'GENPAGE_SOURCE_NOT_UTF8', message: PAGE_SOURCE_NOT_UTF8 }, `${label}: refused`);
    else assert.deepStrictEqual(viaSourceText, { text: engine }, `${label}: decoded`);
    return engine;
  };
  for (const [label, bytes, text] of MALFORMED_PAGE_BYTES) {
    assert.strictEqual(alike(Uint8Array.from(bytes), label), text, `${label}: as before`);
    const padded = Buffer.from([0x20, ...bytes, 0x20]);
    alike(padded.subarray(1, 1 + bytes.length), `${label}, an offset view`);
    alike(vm.runInNewContext(`new Uint8Array(${JSON.stringify(bytes)})`), `${label}, from another realm`, true);
  }
  let pages = 0;
  for (const text of corpusTexts().keys()) {
    const bytes = Buffer.from(text, 'utf8');
    const decoded = alike(bytes, `a recorded text of ${text.length} characters`);
    if (text.isWellFormed() && !text.startsWith('\ufeff')) {
      assert.strictEqual(decoded, text, 'a well-formed recorded text decodes to itself');
      pages += 1;
    }
  }
  assert.ok(pages > 1000, `the corpus was read (${pages} texts)`);
  const text = generatedText(1 << 20);
  alike(Buffer.from(text, 'utf8'), 'a generated text of 1 MiB');
  alike(generatedBytes(1 << 16), 'generated bytes');
  const next = random(5);
  for (let i = 0; i < 2000; i += 1) alike(Uint8Array.from({ length: 1 + (i % 6) }, () => Math.floor(next() * 256)), `generated short bytes ${i}`);
});

test('the encoding share: every text encodes to the bytes Node writes for it, and hashes through the port to the portable digest', () => {
  const { encodeUtf8 } = require('../../../../../plugins/model-apps/engine/support/utf8.js');
  const texts = [
    '', 'a', '\x00', '\x7f', '\x80', 'é', 'export default 1;\n', 'a'.repeat(4095) + '\x80', '\x80' + 'a'.repeat(4095),
    'abc\ud800', '\ud800abc', '\udc00', '\ufeffa', '\ufeff\ufeffa', '\u{1f600}', 'x'.repeat(1 << 16),
    generatedText(1 << 18), 'export const line = 1;\n'.repeat(1 << 12),
    ...corpusTexts().keys(),
  ];
  for (const text of texts) {
    const label = `a text of ${text.length} characters: ${JSON.stringify(text.slice(0, 40))}`;
    assert.deepStrictEqual(Buffer.from(encodeUtf8(text)), Buffer.from(text, 'utf8'), `${label}: its UTF-8`);
    assert.strictEqual(platform(text), sha256Hex(text), `${label}: the port`);
  }
});

// The timing pin. What it protects: the port stays Node's native digest. The routing tests say WHERE a digest is made (genpage-sdk.test.js
// records the messages node:crypto is handed); this says the port is still the fast one — a port that hashed in JavaScript, or encoded
// text twice, would pass every equality above. On bytes the port reads about 0.07 of the portable time, on text about 0.5 (the engine's
// own UTF-8 encode, which both sides run, is most of it); a port that fell back to the JavaScript digest reads about 1 on both.
// How it is measured, to reduce sensitivity to load: both sides are warmed first (the first calls compile them); then they are timed in
// PAIRS, the two halves of a pair back to back and the order alternating from pair to pair, so a burst from another process lands on
// both halves alike or on each side in turn; the ratio taken is the median of the pairs' ratios, which a minority of disturbed pairs
// cannot move. The bounds (0.5 on bytes, 0.85 on text) sit far from the ratio measured (about 0.07 and 0.5, at a CPU load near 100 %)
// and below the 1 a regression reads: a loaded runner slows both halves of a pair and barely moves their ratio. Ratchet down, never up.
test('timing: the platform port hashes in well under the portable digest\'s time, on text and on bytes', () => {
  const measure = (fn) => {
    const start = performance.now();
    fn();
    return performance.now() - start;
  };
  const best = (port, portable) => {
    for (let i = 0; i < 2; i += 1) { port(); portable(); }
    const ratios = [];
    for (let pair = 0; pair < 9; pair += 1) {
      let tPort;
      let tPortable;
      if (pair % 2 === 0) { tPort = measure(port); tPortable = measure(portable); } else { tPortable = measure(portable); tPort = measure(port); }
      ratios.push(tPort / Math.max(tPortable, 0.001));
    }
    return ratios.sort((a, b) => a - b)[Math.floor(ratios.length / 2)];
  };
  const text = 'export const line = "Wörk 😀";\n'.repeat(4 * 1024 * 1024 / 32);
  const bytes = Buffer.from(text, 'utf8');
  const onBytes = best(() => platform(bytes), () => sha256Hex(bytes));
  assert.ok(onBytes < 0.5, `on ${bytes.length} bytes the port took ${onBytes.toFixed(3)} of the portable time (bound 0.5)`);
  const onText = best(() => platform(text), () => sha256Hex(text));
  assert.ok(onText < 0.85, `on ${text.length} characters the port took ${onText.toFixed(3)} of the portable time (bound 0.85)`);
});