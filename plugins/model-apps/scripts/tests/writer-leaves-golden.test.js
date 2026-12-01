'use strict'; // @test area=build layer=recorded kind=golden
// Four leaves of the build writer — the app's own artifacts (icon, page manifest, sitemap membership) and the pages phase's
// identity reads, deployment receipts and writes in place — pinned as recorded before they moved into the engine: for each
// scripted SDK, page backend and record store, what the part answers, every request it sends and every store effect, in order.
// The page manifest's stored text was decoded with Buffer (base64, then UTF-8 with replacement); the engine decodes it with its own
// helpers, so the manifest contents include malformed base64 and ill-formed UTF-8, and the `decode` table pins Buffer's answer for
// each apart from the call site. The record is never regenerated to make this pass: a difference is a behaviour change to explain.
const test = require('node:test');
const assert = require('node:assert');
const GOLDEN = require('./fixtures/writer-leaves-golden.json');
const V = require('../../engine/tests/helpers/writer-leaves-vectors.js');
const { decodeBase64 } = require('../../engine/support/base64.js');
const { decodeUtf8, UTF8_MODES } = require('../../engine/support/utf8.js');
const { createHostedRealm } = require('../../engine/tests/helpers/hosted-realm.js');

const parts = () => ({
  artifacts: require('../../engine/build/writer/app-artifacts.js'),
  identity: require('../../engine/build/writer/pages-identity.js'),
  deployment: require('../../engine/build/writer/pages-deployment.js'),
  inPlace: require('../../engine/build/writer/pages-write-in-place.js'),
});

test('the four writer leaves answer, send and record exactly as recorded', async () => {
  assert.deepStrictEqual(JSON.parse(JSON.stringify(await V.leafAnswers(parts()))), GOLDEN.leaves);
});

// The same parts from the engine alone, bundled and run in a strict realm laid out as the hosting worker's V8 (no Node built-ins, no host
// globals): the scripted SDK and the memory stores are built inside it by the same vectors helper, so the requests, the store effects and
// the answers are the engine realm's against the Node ones recorded above. Compared as JSON, since the realm's objects carry its own prototypes.
test('the same leaves, run by the engine alone in a bare-V8 realm, are exactly as recorded and touch nothing outside it', async () => {
  const hosted = createHostedRealm({
    entries: {
      artifacts: 'build/writer/app-artifacts.js',
      identity: 'build/writer/pages-identity.js',
      deployment: 'build/writer/pages-deployment.js',
      inPlace: 'build/writer/pages-write-in-place.js',
    },
    helpers: { vectors: 'writer-leaves-vectors.js' },
  });
  const { artifacts, identity, deployment, inPlace } = hosted.engine;
  const answers = await hosted.helpers.vectors.leafAnswers({ artifacts, identity, deployment, inPlace });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(answers)), GOLDEN.leaves);
  assert.deepStrictEqual(hosted.trespass(), []);
});

// What the page manifest read now decodes with: the engine's base64 and UTF-8 (replacement) decoders, against Buffer's answers
// recorded for every manifest content, malformed ones included.
test('the engine decodes each stored manifest text as Buffer did', () => {
  const contents = V.MANIFEST_CONTENTS.filter(([, c]) => typeof c === 'string');
  assert.deepStrictEqual(GOLDEN.decode.map((d) => d.name), contents.map(([name]) => name));
  for (const [i, [name, content]] of contents.entries()) {
    assert.strictEqual(decodeUtf8(decodeBase64(content), UTF8_MODES.REPLACE), GOLDEN.decode[i].text, name);
  }
});
