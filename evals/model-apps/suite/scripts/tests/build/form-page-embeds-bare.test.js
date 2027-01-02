'use strict'; // @test area=build layer=unit kind=behaviour
// The form page embeds step (engine/features/app/form-page-embeds.js) runs where the hosting worker runs the engine. Two proofs:
//   - bundled the way a host bundles the engine and loaded in the hosted realm, it reaches for nothing the realm does not offer;
//   - loaded in a bare V8 context with the case table (engine/tests/helpers/form-page-embeds-cases.js) beside it, every decision, request,
//     report and halt text is the one the copy Node loads gives, and the one recorded before the step moved into the engine.

const test = require('node:test');
const assert = require('node:assert/strict');

const { loadBare } = require('../../../engine/tests/helpers/bare-vm.js');
const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
const GOLDEN = require('../fixtures/form-page-embeds-decisions.golden.json');
const { formPageEmbedsTranscript } = require('../../../engine/tests/helpers/form-page-embeds-cases.js');

const MODULE = 'features/app/form-page-embeds.js';
const nodeEmbeds = require(`../../../../../../plugins/model-apps/engine/${MODULE}`);
const plain = (v) => JSON.parse(JSON.stringify(v));

test('the form page embeds step bundles and loads in the hosted realm, reaching for nothing it does not offer', () => {
  const { engine, trespass } = createHostedRealm({ entries: { embeds: MODULE } });
  assert.deepStrictEqual(Object.keys(engine.embeds).sort(), Object.keys(nodeEmbeds).sort());
  assert.deepStrictEqual(trespass(), []);
});

test('form page embeds in bare V8 and on Node: identical decisions, requests, reports and halt texts, as recorded', async () => {
  const { exports: bare } = loadBare({ embeds: MODULE, cases: 'tests/helpers/form-page-embeds-cases.js' });
  const inBare = plain(await bare.cases.formPageEmbedsTranscript(bare.embeds));
  const onNode = plain(await formPageEmbedsTranscript(nodeEmbeds));
  assert.deepStrictEqual(inBare, onNode);
  assert.deepStrictEqual(onNode, GOLDEN);
});
