'use strict'; // @test area=build layer=recorded kind=golden
// What the build makes of a push's answer, pinned as recorded from scripts/lib/push-outcome.js before it was split for the engine:
// whether a push failed, the halt (code, retry, words) for one that did, the warnings for one that committed in part, and — for a
// form or view create whose answer was lost — whether the failed request was that create's own POST and so must never be sent again.
// The last is read from a URL parse, so every spelling a WHATWG parse rewrites is among the inputs
// (engine/tests/helpers/push-outcome-vectors.js). A changed answer here can make a build send a create twice, so the record is never
// regenerated to make this pass: a difference is a behaviour change to explain.
const test = require('node:test');
const assert = require('node:assert');
const V = require('../../engine/tests/helpers/push-outcome-vectors.js');
const GOLDEN = V.unpackAnswers(require('./fixtures/push-outcome-golden.json'));

const plain = (value) => JSON.parse(JSON.stringify(value));

test('push outcomes: every failed push, partial push, lost create and record scope is answered exactly as recorded', () => {
  const answers = plain(V.pushOutcomeAnswers(require('../lib/push-outcome.js')));
  for (const key of Object.keys(GOLDEN)) assert.deepStrictEqual(answers[key], GOLDEN[key], key);
  assert.deepStrictEqual(Object.keys(answers), Object.keys(GOLDEN));
});
