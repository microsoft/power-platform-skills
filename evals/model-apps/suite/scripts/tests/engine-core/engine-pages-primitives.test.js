'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The pure primitives a host without Node hands a page through (engine/pages/): they must answer exactly what Node's own answers, or a page checked in one
// host is hashed or read differently in the other.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { decodeUtf8Fatal, encodeUtf8 } = require('../../../../../../plugins/model-apps/engine/pages/utf8.js');
const { sha256Hex } = require('../../../../../../plugins/model-apps/engine/support/sha256.js');
const { typescriptFromScript } = require('../../../../../../plugins/model-apps/engine/pages/typescript-script.js');
const { loadVendoredTypeScript } = require('../../../../../../plugins/model-apps/scripts/host/typescript-compiler.js');

// mulberry32: a seeded stream, so a failure names bytes that can be replayed.
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function nodeDecode(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

const EDGE_BYTES = [
  [], [0xef, 0xbb, 0xbf], [0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf, 0x41], [0xef, 0xbb], [0x41, 0xef, 0xbb, 0xbf],
  [0xc0, 0x80], [0xc1, 0xbf], [0xc2, 0x80], [0xdf, 0xbf], [0xe0, 0x80, 0x80], [0xe0, 0xa0, 0x80], [0xed, 0x9f, 0xbf], [0xed, 0xa0, 0x80],
  [0xef, 0xbf, 0xbf], [0xf0, 0x8f, 0xbf, 0xbf], [0xf0, 0x90, 0x80, 0x80], [0xf4, 0x8f, 0xbf, 0xbf], [0xf4, 0x90, 0x80, 0x80], [0xf5, 0x80, 0x80, 0x80],
  [0xff], [0x80], [0xe2, 0x82], [0xf0, 0x9f, 0x98], [0x7f], [0x00],
];

test('the engine decodes UTF-8 exactly as a fatal TextDecoder does: the same text, a leading BOM dropped, and nothing where it throws', () => {
  for (const bytes of EDGE_BYTES) assert.strictEqual(decodeUtf8Fatal(Uint8Array.from(bytes)), nodeDecode(Uint8Array.from(bytes)), `bytes ${bytes}`);
  const next = random(7);
  for (let i = 0; i < 4000; i += 1) {
    const length = Math.floor(next() * 24);
    // Mostly bytes that form or nearly form sequences, so invalid sequences are common but not the whole sample.
    const bytes = Uint8Array.from({ length }, () => (next() < 0.5 ? Math.floor(next() * 0x80) : 0x80 + Math.floor(next() * 0x80)));
    assert.strictEqual(decodeUtf8Fatal(bytes), nodeDecode(bytes), `bytes ${[...bytes]}`);
  }
  const long = Buffer.from('é漢😀'.repeat(40000), 'utf8');
  assert.strictEqual(decodeUtf8Fatal(new Uint8Array(long)), nodeDecode(long), 'a text longer than one chunk');
});

test('the engine encodes and hashes a text as Node does: the same UTF-8 bytes and the same SHA-256', () => {
  const texts = ['', 'abc', 'é漢😀', '\ud800 lone', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'x'.repeat(1000), 'é'.repeat(70000)];
  const next = random(11);
  for (let i = 0; i < 300; i += 1) texts.push(String.fromCharCode(...Array.from({ length: Math.floor(next() * 200) }, () => Math.floor(next() * 0x10000))));
  for (const text of texts) {
    assert.deepStrictEqual(Buffer.from(encodeUtf8(text)), Buffer.from(text, 'utf8'));
    assert.strictEqual(sha256Hex(text), crypto.createHash('sha256').update(text, 'utf8').digest('hex'));
  }
  assert.strictEqual(sha256Hex(Uint8Array.from([0, 255, 1])), crypto.createHash('sha256').update(Buffer.from([0, 255, 1])).digest('hex'));
});

test('the compiler is evaluated from its script text with nothing but the language, and a wrong version is refused', () => {
  const script = require('node:zlib').brotliDecompressSync(require('node:fs').readFileSync(require.resolve('../../../../../../plugins/model-apps/scripts/vendor/typescript/typescript.min.js.br'))).toString('utf8');
  const { version } = require('../../../../../../plugins/model-apps/scripts/vendor/typescript/PROVENANCE.json');
  const ts = typescriptFromScript(script, { version });
  assert.strictEqual(ts.version, loadVendoredTypeScript().version);
  assert.strictEqual(typeof globalThis.ts, 'undefined', 'the compiler leaves nothing on the global object');
  assert.throws(() => typescriptFromScript(script, { version: '0.0.0' }), /did not load as typescript 0\.0\.0/);
  assert.throws(() => typescriptFromScript('var ts = {};', { version }), /did not load/);
});
