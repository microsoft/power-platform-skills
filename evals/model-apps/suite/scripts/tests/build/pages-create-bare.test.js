'use strict'; // @test area=build layer=unit kind=behaviour
// The pages phase's create part (engine/build/writer/pages-create.js) runs where the hosting worker runs the engine. Two proofs:
//   - bundled the way a host bundles the engine and loaded in the hosted realm, it reaches for nothing the realm does not offer;
//   - loaded in a bare V8 context and handed only memory ports — the case table's `files` and `hash`, the engine's own sha256, page readers
//     made with no parser, the case table's page-ownership store and page backend double — every halt of the source scan, what the scan
//     keeps, and the order a create writes its pending record, sends and records its verdict or receipt are the ones the copy Node loads
//     gives with the plugin's ports, and the ones recorded before the part moved into the engine.

const test = require('node:test');
const assert = require('node:assert/strict');

const { loadBare } = require('../../../engine/tests/helpers/bare-vm.js');
const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
const GOLDEN = require('../fixtures/pages-create-decisions.golden.json');
const { pagesCreateTranscript } = require('../../../engine/tests/helpers/pages-create-cases.js');
const { nodeWriterPorts } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');

const MODULE = 'build/writer/pages-create.js';
const nodePart = require(`../../../../../../plugins/model-apps/engine/${MODULE}`);
const plain = (v) => JSON.parse(JSON.stringify(v));

// The page readers port, counting the reads, so the proof also shows the part reads its pages through the port it is handed.
function countingViews(pageViews) {
  const reads = [];
  return { reads, pageViews: { guessedPageViews: (src, options) => { reads.push(src.length); return pageViews.guessedPageViews(src, options); } } };
}

test('the pages create part bundles and loads in the hosted realm, reaching for nothing it does not offer', () => {
  const { engine, trespass } = createHostedRealm({ entries: { part: MODULE } });
  assert.deepStrictEqual(Object.keys(engine.part).sort(), Object.keys(nodePart).sort());
  assert.deepStrictEqual(trespass(), []);
});

test('pages create in bare V8 and on Node: identical requests, pending records, warnings and halt texts, as recorded', async () => {
  const { exports: bare } = loadBare({ part: MODULE, cases: 'tests/helpers/pages-create-cases.js', sha: 'support/sha256.js', views: 'features/pages/typescript-views.js' });
  const inBareViews = countingViews(bare.views.createPageViews());
  const inBare = plain(await bare.cases.pagesCreateTranscript({ setupPageCreation: bare.part.setupPageCreation, sha256Hex: bare.sha.sha256Hex, pageViews: inBareViews.pageViews }));
  const ports = nodeWriterPorts();
  const onNodeViews = countingViews(ports.pageViews);
  const onNode = plain(await pagesCreateTranscript({ setupPageCreation: nodePart.setupPageCreation, sha256Hex: ports.hash.sha256Hex, pageViews: onNodeViews.pageViews }));
  assert.deepStrictEqual(inBare, onNode);
  assert.deepStrictEqual(onNode, GOLDEN);
  assert.ok(inBareViews.reads.length > 0, 'the part read its pages through the page readers it was handed');
  assert.deepStrictEqual(inBareViews.reads, onNodeViews.reads);
});
