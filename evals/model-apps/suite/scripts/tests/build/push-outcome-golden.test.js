'use strict'; // @test area=build layer=recorded kind=golden
// What the build makes of a push's answer, pinned as recorded from scripts/host/push-outcome.js before it was split for the engine:
// whether a push failed, the halt (code, retry, words) for one that did, the warnings for one that committed in part, and — for a
// form or view create whose answer was lost — whether the failed request was that create's own POST and so must never be sent again.
// The last is read from a URL parse, so every spelling a WHATWG parse rewrites is among the inputs
// (engine/tests/helpers/push-outcome-vectors.js). A changed answer here can make a build send a create twice, so the record is never
// regenerated to make this pass: a difference is a behaviour change to explain.
const test = require('node:test');
const assert = require('node:assert');
const V = require('../../../engine/tests/helpers/push-outcome-vectors.js');
const GOLDEN = V.unpackAnswers(require('../fixtures/push-outcome-golden.json'));

const plain = (value) => JSON.parse(JSON.stringify(value));

test('push outcomes: every failed push, partial push, lost create and record scope is answered exactly as recorded', () => {
  const answers = plain(V.pushOutcomeAnswers(require('../../../../../../plugins/model-apps/scripts/host/push-outcome.js')));
  for (const key of Object.keys(GOLDEN)) assert.deepStrictEqual(answers[key], GOLDEN[key], key);
  assert.deepStrictEqual(Object.keys(answers), Object.keys(GOLDEN));
});

test('push outcomes: the engine half parses no URL itself — the readers of a lost create are refused without a url port and read through the one given', () => {
  const engine = require('../../../../../../plugins/model-apps/engine/managed/push-outcome.js');
  for (const ports of [undefined, null, {}, { url: {} }, { url: { parse: 'x' } }]) {
    assert.throws(() => engine.createPushOutcomeReaders(ports), { name: 'TypeError', code: 'PORT_MISSING' });
  }
  // A lost view create's own POST (the first such input the vectors hold): Node's parse finds it is the create's own, so the build
  // stops rather than send it again. A port that finds no URL there, or throws, reads as a request that is not the create's own POST.
  const [lost, type] = V.lostCreateInputs().find(([error, t]) => t === 'view' && typeof error.url === 'string' && require('../../../../../../plugins/model-apps/scripts/host/push-outcome.js').unansweredCreateHalt(error, { type: t, id: 'i', name: 'n' }));
  const what = { type, id: '00000000-0000-0000-0000-000000000001', name: 'Open items' };
  const asked = [];
  const facts = require('../../../../../../plugins/model-apps/scripts/host/node/url.js').parse(lost.url);
  const seen = engine.createPushOutcomeReaders({ url: { parse: (text) => (asked.push(text), facts) } }).unansweredCreateHalt(lost, what);
  assert.deepStrictEqual([seen && seen.code, asked], ['ARTIFACT_CREATE_OUTCOME_UNKNOWN', [lost.url]]);
  assert.strictEqual(engine.createPushOutcomeReaders({ url: { parse: () => null } }).unansweredCreateHalt(lost, what), null);
  assert.strictEqual(engine.createPushOutcomeReaders({ url: { parse: () => { throw new Error('no'); } } }).unansweredCreateHalt(lost, what), null);
});

// The same answers from engine/managed/push-outcome.js alone, bundled and run in a strict realm laid out as the hosting worker's V8
// (no Node built-ins, no host globals, no `URL`): the inputs are built inside it by the same vectors helper, and its one way to read
// a URL is the `url` port it is given — here the Node host's, as a host binds its own. Compared as JSON: the realm's objects carry its
// own prototypes.
test('push outcomes: the engine module alone, in a bare-V8 realm over a url port, answers exactly as recorded and touches nothing outside it', () => {
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const hosted = createHostedRealm({ entries: { pushOutcome: 'managed/push-outcome.js' }, helpers: { vectors: 'push-outcome-vectors.js' } });
  const engine = hosted.engine.pushOutcome;
  const url = { parse: require('../../../../../../plugins/model-apps/scripts/host/node/url.js').parse };
  const po = { ...engine, ...engine.createPushOutcomeReaders({ url }) };
  const answers = plain(hosted.helpers.vectors.pushOutcomeAnswers(po));
  for (const key of Object.keys(GOLDEN)) assert.deepStrictEqual(answers[key], GOLDEN[key], key);
  assert.deepStrictEqual(Object.keys(answers), Object.keys(GOLDEN));
  assert.deepStrictEqual(hosted.trespass(), []);
});
