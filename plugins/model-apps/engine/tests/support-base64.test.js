'use strict'; // @test area=support layer=unit kind=behaviour
// engine/support/base64.js and hex.js against Buffer. Encoding is Buffer#toString('base64' | 'base64url' | 'hex'). Decoding comes
// in two kinds:
//   - lenient: exactly Buffer.from(text, 'base64' | 'base64url' | 'hex'), quirks included, because the callers that decode
//     that way today (sdk-build.js, web-resource-reconcile.js, pages/manifest.js, the token claims read, the identity GUID and the
//     approval nonce) must see the same bytes after they move. The quirks are sampled hard below: characters outside the
//     alphabet skipped (base64) or ending the decode (hex), '=' ending it, both alphabets taken by both base64 names, a
//     trailing partial group dropped, and a UTF-16 code unit above 0xFF read by its low byte.
//   - strict: decodeBase64Strict is the one check a caller makes today (translation-labels.js: a length that is a multiple of
//     four and /^[A-Za-z0-9+/]*={0,2}$/), so it answers null for anything that check refuses and Buffer's bytes otherwise;
//     decodeHexStrict answers null unless the text is an even number of hex digits.

const test = require('node:test');
const assert = require('node:assert/strict');
const { seeded, int, randomBytes, corpusBytes, CORPUS, bareSupport } = require('./helpers/support-corpus.js');
const { encodeBase64, encodeBase64Url, decodeBase64, decodeBase64Url, decodeBase64Strict } = require('../support/base64.js');
const { encodeHex, decodeHex, decodeHexStrict } = require('../support/hex.js');

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const URL64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
// Characters a lenient decode has to step over or stop at: padding, whitespace, other ASCII, Latin-1 above 0x7F, and code units
// above 0xFF whose low byte is (U+0141 'Ł' → 0x41 'A', U+012B → '+') or is not (U+0100 → 0x00) in the alphabet.
const NOISE = ['=', ' ', '\n', '\r', '\t', '.', '*', '#', '%', '\u0000', '\u007f', '\u0080', '\u00c1', '\u00ff', '\u0141', '\u012b', '\u012f', '\u013d', '\u0100', '\u2014', '\ufeff', '\ud83d'];

function noisy(next, valid, length, noiseRate) {
  let s = '';
  for (let i = 0; i < length; i += 1) s += next() < noiseRate ? NOISE[int(next, NOISE.length)] : valid[int(next, valid.length)];
  return s;
}

function byteSamples(seed) {
  const next = seeded(seed);
  const out = corpusBytes();
  for (const length of CORPUS.hashLengths) out.push(randomBytes(next, length));
  for (let i = 0; i < 2000; i += 1) out.push(randomBytes(next, int(next, 70)));
  return out;
}

function textSamples(seed, alphabets) {
  const next = seeded(seed);
  const out = ['', '=', '==', '===', '====', 'Q', 'QQ', 'QQ=', 'QQ==', 'QR==', 'QUJ', 'QUJ=', 'QUJD', 'QU=JD', '=QUJD', 'QQ==QQ==', 'Q===', 'QUJDRA===', '-_-_', '+/+/', '-/+_'];
  for (let i = 0; i < 12000; i += 1) {
    const valid = alphabets[i % alphabets.length];
    out.push(noisy(next, valid, int(next, 40), [0, 0.02, 0.1, 0.4][i % 4]));
  }
  // Long inputs, where a vectorised decoder takes a fast path and falls back on the first character it does not expect.
  for (let i = 0; i < 400; i += 1) {
    const valid = alphabets[i % alphabets.length];
    out.push(noisy(next, valid, 60 + int(next, 2000), [0, 0.0005, 0.005, 0.05][i % 4]));
    out.push(Buffer.from(randomBytes(next, int(next, 1500))).toString(i % 2 ? 'base64' : 'base64url'));
  }
  return out;
}

test('encoding answers what Buffer#toString does, with and without padding', () => {
  for (const bytes of byteSamples(301)) {
    const buf = Buffer.from(bytes);
    assert.equal(encodeBase64(bytes), buf.toString('base64'));
    assert.equal(encodeBase64(bytes, { pad: false }), buf.toString('base64').replace(/=+$/, ''));
    assert.equal(encodeBase64Url(bytes), buf.toString('base64url'));
    assert.equal(encodeBase64Url(bytes, { pad: true }), buf.toString('base64url') + '='.repeat((4 - (buf.toString('base64url').length % 4)) % 4));
    assert.equal(encodeHex(bytes), buf.toString('hex'));
  }
});

test('the lenient base64 decodes answer what Buffer.from does, byte for byte, on every input', () => {
  for (const text of textSamples(302, [B64, URL64, B64 + URL64])) {
    assert.deepEqual(Buffer.from(decodeBase64(text)), Buffer.from(text, 'base64'), `base64 ${JSON.stringify(text)}`);
    assert.deepEqual(Buffer.from(decodeBase64Url(text)), Buffer.from(text, 'base64url'), `base64url ${JSON.stringify(text)}`);
  }
});

test('the strict base64 decode refuses exactly what translation-labels.js refuses, and otherwise answers Buffer\'s bytes', () => {
  const callerAccepts = (file) => file.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(file);
  let accepted = 0;
  const texts = textSamples(303, [B64, B64 + '=', URL64]);
  for (const bytes of byteSamples(304)) texts.push(Buffer.from(bytes).toString('base64'));
  for (const text of texts) {
    const strict = decodeBase64Strict(text);
    if (callerAccepts(text)) {
      accepted += 1;
      assert.deepEqual(Buffer.from(strict), Buffer.from(text, 'base64'), JSON.stringify(text));
    } else {
      assert.equal(strict, null, JSON.stringify(text));
    }
  }
  assert.ok(accepted > 2000, `only ${accepted} accepted samples`);
  // Non-zero bits after the last byte are accepted, as the caller accepts them; the bytes are Buffer's.
  assert.deepEqual([...decodeBase64Strict('QR==')], [0x41]);
  assert.deepEqual([...decodeBase64Strict('QQ==')], [0x41], 'two texts, one content: strict is the syntax check, not canonical form');
  assert.deepEqual([...decodeBase64Strict('')], [], 'the empty text is zero bytes; the translation caller refuses it with its own guard');
  assert.equal(decodeBase64Strict('QQ'), null, 'unpadded');
  assert.equal(decodeBase64Strict('-_-_'), null, 'the URL alphabet');
});

test('the hex decodes answer what Buffer.from(text, "hex") does, and the strict one refuses all but even hex digits', () => {
  const HEX = '0123456789abcdefABCDEF';
  const next = seeded(305);
  const texts = ['', '4', '41', '414', '41g2', 'g241', '4 1', '0x41', 'AbCd', '\u0141\u0141', '\u0130\u0131'];
  for (let i = 0; i < 12000; i += 1) texts.push(noisy(next, HEX, int(next, 40), [0, 0.02, 0.1, 0.4][i % 4]));
  for (const bytes of byteSamples(306)) texts.push(Buffer.from(bytes).toString('hex'), Buffer.from(bytes).toString('hex').toUpperCase());
  for (const text of texts) {
    assert.deepEqual(Buffer.from(decodeHex(text)), Buffer.from(text, 'hex'), JSON.stringify(text));
    const strict = decodeHexStrict(text);
    if (/^(?:[0-9a-fA-F]{2})*$/.test(text)) assert.deepEqual(Buffer.from(strict), Buffer.from(text, 'hex'));
    else assert.equal(strict, null, JSON.stringify(text));
  }
});

test('a decode is handed text and an encode is handed bytes, or the call is refused with a code', () => {
  for (const decode of [decodeBase64, decodeBase64Url, decodeBase64Strict, decodeHex, decodeHexStrict]) {
    assert.throws(() => decode(Uint8Array.of(0x41)), { code: 'SUPPORT_NOT_TEXT' });
    assert.throws(() => decode(null), { code: 'SUPPORT_NOT_TEXT' });
  }
  for (const encode of [encodeBase64, encodeBase64Url, encodeHex]) assert.throws(() => encode('AQID'), { code: 'SUPPORT_NOT_BYTES' });
  assert.throws(() => encodeBase64(Uint8Array.of(1), { pad: 'yes' }), { code: 'SUPPORT_BAD_OPTION' });
  // Every answer is a plain Uint8Array of its own.
  const out = decodeBase64('QUJD');
  assert.equal(Object.getPrototypeOf(out), Uint8Array.prototype);
  assert.equal(out.buffer.byteLength, out.length);
});

test('the base64 and hex helpers run in a bare V8 context with no Node global', () => {
  const b64 = bareSupport('base64').module;
  const hex = bareSupport('hex').module;
  const bytes = b64.decodeBase64('+/8=\nAA');
  assert.deepEqual([...bytes], [...Buffer.from('+/8=\nAA', 'base64')]);
  assert.equal(b64.encodeBase64Url(hex.decodeHex('fbff')), '-_8');
  assert.equal(hex.encodeHex(b64.decodeBase64Strict('AAEC/w==')), '000102ff');
});
