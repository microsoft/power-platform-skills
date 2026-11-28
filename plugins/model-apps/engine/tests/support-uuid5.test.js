'use strict';
// engine/support/sha1.js and uuid5.js against Node: SHA-1 against crypto.createHash('sha1') on every padding-boundary length, the corpus
// texts and a seeded sample; the name-based UUID against scripts/lib/creates-identity.js's uuidV5, the one the engine's create identities
// must keep equal to, on namespaces in both cases and names given as text and as bytes.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { seeded, int, randomBytes, randomText, hashInputs, CORPUS, bareSupport } = require('./helpers/support-corpus.js');
const { sha1Bytes, sha1Hex } = require('../support/sha1.js');
const { uuidV5, guidToBytes, bytesToGuid } = require('../support/uuid5.js');
const identity = require('../../scripts/lib/creates-identity.js');

const nodeSha1 = (data) => crypto.createHash('sha1').update(typeof data === 'string' ? Buffer.from(data, 'utf8') : data).digest();

test('SHA-1 answers what crypto.createHash("sha1") does, for text as UTF-8 and for bytes', () => {
  const inputs = hashInputs(401);
  assert.ok(inputs.length > 300);
  for (const data of inputs) {
    const want = nodeSha1(data);
    assert.equal(sha1Hex(data), want.toString('hex'), typeof data === 'string' ? JSON.stringify(data.slice(0, 40)) : `${data.length} bytes`);
    assert.deepEqual(Buffer.from(sha1Bytes(data)), want);
  }
  assert.equal(sha1Hex(''), 'da39a3ee5e6b4b0d3255bfef95601890afd80709', 'FIPS 180-4: the empty message');
  assert.equal(sha1Hex('abc'), 'a9993e364706816aba3e25717850c26c9cd0d89d', 'FIPS 180-4: "abc"');
  assert.equal(sha1Hex(new Uint8Array(1000000).fill(0x61)), '34aa973cd4c4daa4f61eeb2bdbad27316534016f', 'a million "a"s');
});

test('bytes from another realm are hashed as bytes, and anything that is neither text nor bytes is refused', () => {
  const foreign = vm.runInNewContext('Uint8Array.of(1, 2, 3)');
  assert.equal(sha1Hex(foreign), nodeSha1(Buffer.from([1, 2, 3])).toString('hex'));
  assert.equal(sha1Hex(Buffer.from([1, 2, 3])), sha1Hex(Uint8Array.of(1, 2, 3)));
  for (const bad of [null, undefined, 12, [1, 2, 3], new Uint16Array(2), { length: 0 }]) {
    assert.throws(() => sha1Hex(bad), { code: 'SUPPORT_NOT_BYTES' });
  }
});

test('uuidV5 answers what creates-identity.js computes, for every namespace and name in the corpus', () => {
  const next = seeded(402);
  const randomGuid = () => bytesToGuid(randomBytes(next, 16));
  const namespaces = [identity.URL_NAMESPACE, identity.NAMESPACE, '6ba7b810-9dad-11d1-80b4-00c04fd430c8', '00000000-0000-0000-0000-000000000000', 'ffffffff-ffff-ffff-ffff-ffffffffffff'];
  for (let i = 0; i < 20; i += 1) namespaces.push(randomGuid());
  const withUpper = [...namespaces, ...namespaces.map((ns) => ns.toUpperCase())];
  const names = [...CORPUS.texts, identity.NAMESPACE_URL, '["v1","table","account"]'];
  for (let i = 0; i < 200; i += 1) names.push(randomText(next, int(next, 120)));
  let cases = 0;
  for (const ns of withUpper) {
    for (const name of names) {
      assert.equal(uuidV5(ns, name), identity.uuidV5(ns, name), `${ns} ${JSON.stringify(name)}`);
      cases += 1;
    }
    for (let i = 0; i < 20; i += 1) {
      const bytes = randomBytes(next, int(next, 80));
      // creates-identity.js reads a Buffer name as bytes; uuidV5 here reads any Uint8Array as bytes.
      assert.equal(uuidV5(ns, bytes), identity.uuidV5(ns, Buffer.from(bytes)));
      cases += 1;
    }
  }
  assert.ok(cases > 10000, `${cases} cases`);
  // RFC 9562 Appendix A.4's vector, and the namespace creates-identity.js publishes.
  assert.equal(uuidV5('6ba7b810-9dad-11d1-80b4-00c04fd430c8', 'www.example.com'), '2ed6657d-e927-568b-95e1-2665a8aea6a2');
  assert.equal(uuidV5(identity.URL_NAMESPACE, identity.NAMESPACE_URL), identity.NAMESPACE);
});

test('a GUID is read in either case and written in lower case, and anything else is refused with a code', () => {
  const guid = '6BA7B811-9dad-11D1-80b4-00c04fd430c8';
  assert.deepEqual(Buffer.from(guidToBytes(guid)), Buffer.from(guid.replace(/-/g, ''), 'hex'));
  assert.equal(bytesToGuid(guidToBytes(guid)), guid.toLowerCase());
  for (const bad of ['', '6ba7b8119dad11d180b400c04fd430c8', '{6ba7b811-9dad-11d1-80b4-00c04fd430c8}', '6ba7b811-9dad-11d1-80b4-00c04fd430cg', ' 6ba7b811-9dad-11d1-80b4-00c04fd430c8', 42, null]) {
    assert.throws(() => uuidV5(bad, 'x'), { code: 'SUPPORT_NOT_GUID' });
    assert.throws(() => identity.uuidV5(bad, 'x'), { code: 'create-identity-invalid' }, 'creates-identity.js refuses the same namespaces');
  }
  assert.throws(() => bytesToGuid(new Uint8Array(15)), { code: 'SUPPORT_NOT_BYTES' });
  assert.throws(() => uuidV5(identity.URL_NAMESPACE, 7), { code: 'SUPPORT_NOT_TEXT' });
});

test('the SHA-1 and UUID helpers run in a bare V8 context with no Node global', () => {
  assert.equal(bareSupport('sha1').module.sha1Hex('abc'), 'a9993e364706816aba3e25717850c26c9cd0d89d');
  assert.equal(bareSupport('uuid5').module.uuidV5(identity.URL_NAMESPACE, identity.NAMESPACE_URL), identity.NAMESPACE);
});
