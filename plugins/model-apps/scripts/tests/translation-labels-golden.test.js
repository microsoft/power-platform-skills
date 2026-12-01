'use strict'; // @test area=verify layer=unit kind=golden
// The captions `--verify` compares in a language a form's own read does not carry come from ONE translation export of the app's
// solution (lib/translation-labels.js): the export is asked for once, its base64 archive opened, its workbook decoded as UTF-8 and
// read; anything it cannot read with certainty is a reason, never an answer. Pinned here as a golden of plain data, captured from
// the module before it took its URL parser and archive codec as ports and before it stopped using Buffer and TextDecoder, so a change
// that alters one reason, one request, one caption or which request is sent once fails: every refusal on the way (the client, the
// HTTP answer, the file, base64 Node would read leniently, archives damaged or too large, malformed UTF-8, byte order marks, a
// declared encoding), what a read export answers, and odd URLs (scripts/tests/helpers/translation-label-cases.js). The comparison
// ignores how git checked the golden out (LF or CRLF). Regenerate (only for an intended change) with UPDATE_GOLDENS=1.
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { assertGolden, normalizeEol, GOLDEN_DIR } = require('./helpers/golden.js');
const { translationLabelCases } = require('./helpers/translation-label-cases.js');
const { translationLabelVectors } = require('../../engine/tests/helpers/translation-label-vectors.js');

const NAME = 'translation-labels-vectors.json';
const vectorText = (v) => `${[...v.reads.map((r) => JSON.stringify(r)), ...v.urls.map((u) => JSON.stringify(u))].join('\n')}\n`;

test('the translation export reasons, requests, captions and send-once rule match the golden (Node)', async () => {
  assertGolden(NAME, vectorText(await translationLabelVectors(require('../lib/translation-labels.js'), translationLabelCases())));
});

test('the golden compares the same under a CRLF checkout', () => {
  const lf = fs.readFileSync(path.join(GOLDEN_DIR, NAME), 'utf8').replace(/\r\n/g, '\n');
  const crlf = lf.replace(/\n/g, '\r\n');
  assert.notEqual(crlf, lf);
  assert.equal(normalizeEol(crlf), lf);
  assert.equal(normalizeEol(lf), lf);
});

// The engine module over plain ports (engine/tests/helpers/translation-label-vectors.js): a url port that answers from the cases' table of
// Node's facts, and the engine's own inflate as the archive codec — the same golden, in Node and INSIDE a hosted realm (the hosting worker's
// globals only), where neither Buffer, TextDecoder, URL nor zlib is there to be reached for.
test('the translation export over plain ports matches the golden (Node, the engine module and its pure codec)', async () => {
  const { translationLabelPortVectors } = require('../../engine/tests/helpers/translation-label-vectors.js');
  const { PURE_CODEC } = require('../../engine/codec/zip-read.js');
  assertGolden(NAME, vectorText(await translationLabelPortVectors(require('../../engine/verify/translation-labels.js'), PURE_CODEC, translationLabelCases())));
});

test('the translation export over plain ports matches the golden (bare V8)', async () => {
  const { createHostedRealm } = require('../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../engine/tests/helpers/realm-copy.js');
  const hosted = createHostedRealm({ entries: { subject: 'verify/translation-labels.js', zip: 'codec/zip-read.js' }, helpers: { vectors: 'translation-label-vectors.js' } });
  const copy = createRealmCopy({ realm: hosted.realm });
  const run = copy.toHost(hosted.helpers.vectors.translationLabelPortVectors);
  const vectors = await run(copy.toHost(hosted.engine.subject), copy.toHost(hosted.engine.zip).PURE_CODEC, translationLabelCases());
  assertGolden(NAME, vectorText(vectors));
  assert.deepEqual(hosted.trespass(), [], 'the module reached for nothing the hosting worker lacks');
});

test('a host that hands the translation export too few ports is refused by name, before anything is asked', () => {
  const { createTranslationLabels } = require('../../engine/verify/translation-labels.js');
  const calls = [];
  const url = { parse: () => { calls.push('url.parse'); return null; } };
  const codec = { inflateRaw: () => { calls.push('codec.inflateRaw'); } };
  for (const [ports, missing] of [[undefined, ['url.parse', 'codec.inflateRaw']], [{}, ['url.parse', 'codec.inflateRaw']], [{ url }, ['codec.inflateRaw']], [{ codec }, ['url.parse']], [{ url: {}, codec }, ['url.parse']], [{ url, codec: { inflateRaw: 'x' } }, ['codec.inflateRaw']]]) {
    assert.throws(() => createTranslationLabels(ports), (err) => err.code === 'PORT_MISSING' && /createTranslationLabels/.test(err.message) && JSON.stringify(err.ports) === JSON.stringify(missing));
  }
  const made = createTranslationLabels({ url, codec });
  assert.deepEqual(Object.keys(made).sort(), ['isTranslationExport', 'readTranslationLabels']);
  assert.deepEqual(calls, [], 'checking and making ask nothing');
});
