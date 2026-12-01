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

// The same capture from the engine module alone, bundled and run in a strict realm laid out as the hosting worker's V8 (no Node
// built-ins; `URL` there throws): its URLs are read through the url port handed it — Node's here, the parse the binding hands it —
// and today's route reaches the scripted opener through its `throwawaySdk` port. Compared as JSON, since the realm's objects carry
// the realm's own prototypes.
test('the same capture, worked by the engine alone in a bare-V8 realm, is exactly as recorded and touches nothing outside it', async () => {
  const { createHostedRealm } = require('../../engine/tests/helpers/hosted-realm.js');
  const { parse } = require('../host/node/url.js');
  const hosted = createHostedRealm({ entries: { crb: 'managed/create-request-body.js' }, helpers: { vectors: 'create-request-body-vectors.js' } });
  const bodies = (withThrowawaySdk) => hosted.engine.crb.createRequestBodies({ url: { parse }, throwawaySdk: () => ({ withThrowawaySdk }) });
  const refused = () => { throw new Error('today\'s route asked for the throwaway opener'); };
  const { captureCreateBody, expectedCreateBody } = bodies(refused);
  const answers = await hosted.helpers.vectors.createBodyAnswers({ expectedWith: (w) => bodies(w).expectedCreateBody, captureCreateBody, expectedCreateBody });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(answers)), GOLDEN.answers);
  assert.deepStrictEqual(hosted.trespass(), []);
});

test('a host that hands no url parse or no throwaway opener is refused by name before anything is worked out', () => {
  const { createRequestBodies } = require('../../engine/managed/create-request-body.js');
  const opened = [];
  const throwawaySdk = () => { opened.push('throwaway'); return {}; };
  const cases = [
    [undefined, ['url.parse', 'throwawaySdk']],
    [{ throwawaySdk }, ['url.parse']],
    [{ url: {}, throwawaySdk }, ['url.parse']],
    [{ url: { parse() {} }, throwawaySdk: {} }, ['throwawaySdk']],
  ];
  for (const [ports, missing] of cases) {
    assert.throws(() => createRequestBodies(ports), (e) => e instanceof TypeError && e.code === 'PORT_MISSING' && assert.deepStrictEqual([...e.ports], missing) === undefined);
  }
  assert.deepStrictEqual(opened, []);
});
