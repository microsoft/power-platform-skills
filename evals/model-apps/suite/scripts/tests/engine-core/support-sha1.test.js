'use strict'; // @test area=engine-core layer=unit kind=behaviour
// engine/support/sha1.js must be Node's `crypto.createHash('sha1')`, byte for byte: the stable create ids (version 5 UUIDs) were
// made with Node's before the identity module moved into the engine, and a row created under one id is looked up under the other.
// Every length around the block edges (55/56 and 63/64 bytes of message in the last block), across several blocks, the known
// answers of FIPS 180-4's examples, and a message whose bytes sit in another realm's array.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { sha1Bytes } = require('../../../../../../plugins/model-apps/engine/support/sha1.js');

const hex = (bytes) => Buffer.from(bytes).toString('hex');
const node = (bytes) => crypto.createHash('sha1').update(bytes).digest('hex');

test('sha1Bytes answers what Node answers at every length from 0 to 300 bytes', () => {
  for (let n = 0; n <= 300; n += 1) {
    const bytes = new Uint8Array(n);
    for (let i = 0; i < n; i += 1) bytes[i] = (i * 31 + n) & 0xff;
    assert.strictEqual(hex(sha1Bytes(bytes)), node(bytes), `length ${n}`);
  }
});

test('sha1Bytes: the known answers, a Buffer and a view, another realm\u2019s bytes, and a refusal of anything else', () => {
  const ascii = (s) => new Uint8Array(Buffer.from(s, 'latin1'));
  assert.strictEqual(hex(sha1Bytes(ascii('abc'))), 'a9993e364706816aba3e25717850c26c9cd0d89d');
  assert.strictEqual(hex(sha1Bytes(ascii(''))), 'da39a3ee5e6b4b0d3255bfef95601890afd80709');
  assert.strictEqual(hex(sha1Bytes(ascii('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))), '84983e441c3bd26ebaae4aa1f95129e5e54670f1');
  const buf = Buffer.from('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdefXYZ');
  assert.strictEqual(hex(sha1Bytes(buf)), node(buf));
  assert.strictEqual(hex(sha1Bytes(buf.subarray(3, 70))), node(buf.subarray(3, 70)));
  const foreign = vm.runInNewContext('new Uint8Array([1, 2, 3])');
  assert.strictEqual(hex(sha1Bytes(foreign)), node(Uint8Array.of(1, 2, 3)));
  assert.throws(() => sha1Bytes('abc'), (e) => e.code === 'SUPPORT_NOT_BYTES');
});
