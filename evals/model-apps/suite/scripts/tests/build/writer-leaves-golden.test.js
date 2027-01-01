'use strict'; // @test area=build layer=recorded kind=golden
// Four leaves of the build writer — the app's own artifacts (icon, page manifest, sitemap membership) and the pages phase's
// identity reads, deployment receipts and writes in place — pinned as recorded before they moved into the engine: for each
// scripted SDK, page backend and record store, what the part answers, every request it sends and every store effect, in order.
// The page manifest's stored text was decoded with Buffer (base64, then UTF-8 with replacement); the engine decodes it with its own
// helpers, so the manifest contents include malformed base64 and ill-formed UTF-8, and the `decode` table pins Buffer's answer for
// each apart from the call site. The record is never regenerated to make this pass: a difference is a behaviour change to explain.
// Changed since: the three page publishes whose failure does not say the publish was refused (a 429 with no service protection code, words only,
// nothing) stop `publish-owed`, where they stopped `pages-publish-failed` and were sent again.
const test = require('node:test');
const assert = require('node:assert');
const GOLDEN = require('../fixtures/writer-leaves-golden.json');
const V = require('../../../engine/tests/helpers/writer-leaves-vectors.js');
const { decodeBase64 } = require('../../../../../../plugins/model-apps/engine/support/base64.js');
const { decodeUtf8, UTF8_MODES } = require('../../../../../../plugins/model-apps/engine/support/utf8.js');
const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');

const parts = () => ({
  artifacts: require('../../../../../../plugins/model-apps/engine/build/writer/app-artifacts.js'),
  identity: require('../../../../../../plugins/model-apps/engine/build/writer/pages-identity.js'),
  deployment: require('../../../../../../plugins/model-apps/engine/build/writer/pages-deployment.js'),
  inPlace: require('../../../../../../plugins/model-apps/engine/build/writer/pages-write-in-place.js'),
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

// The other three leaves — the shared-page scan, the form grids and the site map fence — EXECUTED in the same realm, with their waits on
// a hand clock built there (helpers/writer-waits-vectors.js): every request, every wait and when it was taken, and every answer are
// the realm's exactly as Node's, and the waits are the ones the timers they replaced took, in the same order.
test('the shared-page scan, the form grids and the site map fence, run by the engine alone in a bare-V8 realm, send, wait and answer as on Node', async () => {
  const W = require('../../../engine/tests/helpers/writer-waits-vectors.js');
  const node = JSON.parse(JSON.stringify(await W.waitAnswers({
    sharedScan: require('../../../../../../plugins/model-apps/engine/build/writer/pages-shared-scan.js'),
    formGrids: require('../../../../../../plugins/model-apps/engine/build/writer/run-form-grids.js'),
    fence: require('../../../../../../plugins/model-apps/engine/build/writer/sitemap-fence.js'),
  })));
  const sleeps = (log) => log.filter((entry) => entry[0] === 'sleep').map(([, ms]) => ms);
  assert.deepStrictEqual(sleeps(node.sharedScan.rescanOnClock.log), [5000, 10000, 20000]);
  assert.deepStrictEqual(node.sharedScan.rescanOnOptsSleep.log.filter((entry) => entry[0] === 'opts.sleep').map(([, ms]) => ms), [5000, 10000, 20000]);
  assert.deepStrictEqual(sleeps(node.formGrids.raceRecovers.log), [150, 300, 450]);
  assert.deepStrictEqual(node.formGrids.raceRecovers.outcome, { value: { id: 'f-3', kind: 'form', name: 'Main' } });
  assert.strictEqual(node.fence.rewrite.appearedLater.answer.error.code, 'sitemap-removal-unapproved');
  const hosted = createHostedRealm({
    entries: {
      sharedScan: 'build/writer/pages-shared-scan.js',
      formGrids: 'build/writer/run-form-grids.js',
      fence: 'build/writer/sitemap-fence.js',
    },
    helpers: { vectors: 'writer-leaves-vectors.js', waits: 'writer-waits-vectors.js' },
  });
  const realm = await hosted.helpers.waits.waitAnswers(hosted.engine);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(realm)), node);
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
