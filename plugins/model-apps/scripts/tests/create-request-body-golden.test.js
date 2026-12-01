'use strict'; // @test area=build layer=recorded kind=golden
// The create body a build pins its one create POST to (lib/create-request-body.js), pinned as recorded from the code before its
// host-free half moved into the engine: for each scripted push, the body the capture keeps — or its refusal, word for word — and
// every call the capture made of the throwaway SDK, the connection and the opener, in order, on today's route, an opener's
// entrance and the handed dry create. A changed answer can let a build send a create its pin does not match, or refuse one it
// should send, so the record is never regenerated to make this pass: a difference is a behaviour change to explain.
const test = require('node:test');
const assert = require('node:assert');
const GOLDEN = require('./fixtures/create-request-body-golden.json');
const V = require('../../engine/tests/helpers/create-request-body-vectors.js');
const crb = require('../lib/create-request-body.js');

// Today's route reaches the throwaway opener through lib/throwaway-sdk.js, required when it is called: a stand-in in the require
// cache is what it finds, so the scripted workspace is used without making a folder or loading the SDK bundle.
const TW = require.resolve('../lib/throwaway-sdk.js');
function withStandIn(fn) {
  const before = require.cache[TW];
  const expectedWith = (withThrowawaySdk) => {
    require.cache[TW] = { id: TW, filename: TW, loaded: true, exports: { withThrowawaySdk } };
    return crb.expectedCreateBody;
  };
  return Promise.resolve(fn(expectedWith)).finally(() => {
    if (before) require.cache[TW] = before;
    else delete require.cache[TW];
  });
}

test('the create body each scripted push answers, and every call made to work it out, are exactly as recorded', async () => {
  const answers = await withStandIn((expectedWith) => V.createBodyAnswers({ expectedWith, captureCreateBody: crb.captureCreateBody, expectedCreateBody: crb.expectedCreateBody }));
  assert.strictEqual(answers.length, GOLDEN.answers.length);
  for (const [i, a] of answers.entries()) assert.deepStrictEqual(a, GOLDEN.answers[i], a.name);
});
