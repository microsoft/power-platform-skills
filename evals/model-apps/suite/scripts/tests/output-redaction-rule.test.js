'use strict'; // @test area=hosts layer=unit kind=behaviour
// The pure rule of host/output-redaction.js (engine/contract/output-redaction.js, token-spellings.js and token-bytes.js) against its Node binding: the rule reads and masks with no
// Node built-in and no Buffer — it is run here with the global Buffer taken away — and answers what the binding answered before the split:
// the same spellings, the same text, the same masked bytes. The binding still hands bytes back as a Buffer (or the very bytes when none
// were masked), which is what every writer it guards has always been given.

const test = require('node:test');
const assert = require('node:assert/strict');

const rule = { ...require('../../../../../plugins/model-apps/engine/contract/output-redaction.js'), ...require('../../../../../plugins/model-apps/engine/contract/token-bytes.js') };
const binding = require('../../../../../plugins/model-apps/scripts/host/output-redaction.js');
const { TOKEN } = require('./helpers/synthetic-token.js');

// A token as an error page, a JSON body, a query string and a log line may spell it, and its start cut at the end of a write.
const TEXTS = [
  `Authorization: Bearer ${TOKEN}`,
  JSON.stringify({ error: { message: `token ${TOKEN} refused` } }),
  `https://contoso.crm.dynamics.com/?t=${encodeURIComponent(TOKEN)}`,
  `"${TOKEN.slice(0, 40)}" +\n  "${TOKEN.slice(40)}"`,
  `cut: ${TOKEN.slice(0, 30)}`,
  'nothing secret here',
];

function withoutBuffer(run) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'Buffer');
  delete globalThis.Buffer;
  try {
    assert.equal(typeof globalThis.Buffer, 'undefined');
    return run();
  } finally {
    Object.defineProperty(globalThis, 'Buffer', saved);
  }
}

test('the rule spells, reads and masks with no Buffer in reach, and answers what the binding answers', () => {
  const expected = {
    spellings: binding.spellingsOf(TOKEN),
    texts: TEXTS.map((text) => binding.redactTokens(text, [TOKEN], { edges: true })),
    bytes: TEXTS.map((text) => binding.maskTokenBytes(Buffer.from(text, 'utf8'), [TOKEN], { edges: true })),
  };
  const inputs = TEXTS.map((text) => new Uint8Array(Buffer.from(text, 'utf8')));
  const got = withoutBuffer(() => {
    const prepared = rule.prepare([TOKEN]);
    return {
      spellings: rule.spellingsOf(TOKEN),
      texts: TEXTS.map((text) => rule.redactTokens(text, [TOKEN], { edges: true })),
      bytes: inputs.map((bytes) => rule.maskWith(prepared, bytes, true, 0)),
    };
  });
  assert.deepEqual(got.spellings, expected.spellings);
  assert.deepEqual(got.texts, expected.texts);
  assert.ok(got.texts.slice(0, 5).every((text, i) => text !== TEXTS[i]), 'every text that holds the token is changed');
  got.bytes.forEach((bytes, i) => {
    assert.ok(!Buffer.isBuffer(bytes), 'the rule answers a plain Uint8Array');
    assert.deepEqual([...bytes], [...expected.bytes[i]], TEXTS[i]);
  });
});

test('the binding hands masked bytes back as a Buffer copy, and bytes that hold no token as the very bytes', () => {
  const held = Buffer.from(`Bearer ${TOKEN}`, 'utf8');
  const masked = binding.maskTokenBytes(held, [TOKEN]);
  assert.ok(Buffer.isBuffer(masked));
  assert.notEqual(masked, held);
  assert.equal(held.toString('utf8'), `Bearer ${TOKEN}`, 'the caller\'s bytes are not written to');
  assert.equal(masked.toString('utf8'), `Bearer ${'*'.repeat(TOKEN.length)}`);
  const clean = new Uint8Array([0x61, 0x62, 0x63]);
  assert.equal(binding.maskTokenBytes(clean, [TOKEN]), clean);
});

test('the rule finds a needle\'s end at the start of a write only where the needle holds that run of bytes', () => {
  // The start of a write that is the last 30 bytes of the token is masked; 30 bytes the token does not hold in that order are not,
  // though each byte is one of the token's (a Uint8Array's own indexOf would find neither).
  const tail = TOKEN.slice(-30);
  const shuffled = tail.split('').reverse().join('');
  const prepared = rule.prepare([TOKEN]);
  const asBytes = (text) => new Uint8Array(Buffer.from(text, 'utf8'));
  assert.deepEqual(new TextDecoder().decode(rule.maskWith(prepared, asBytes(`${tail} end`), true, 0)), `${'*'.repeat(30)} end`);
  const other = asBytes(`${shuffled} end`);
  assert.equal(rule.maskWith(prepared, other, true, 0), other);
});
