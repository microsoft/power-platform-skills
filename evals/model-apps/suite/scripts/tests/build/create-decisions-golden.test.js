'use strict'; // @test area=build layer=recorded kind=golden
// The create decisions a resend depends on, pinned as recorded from the code before it moved into the engine: the stable ids a
// create is sent with (creates-identity.js), what a create through the pass-through port answers (creates-passthrough.js
// answerOf: created, matched, refused or unknown), and how a create's ConnectionError is read before anything is sent again
// (unanswered-create.js). A changed answer here can make a build send a create twice, so the record is never regenerated to
// make this pass: a difference is a behaviour change to explain.
const test = require('node:test');
const assert = require('node:assert');
const GOLDEN = require('../fixtures/create-decisions-golden.json');
const V = require('../../../engine/tests/helpers/create-decisions-vectors.js');
const I = require('../../../../../../plugins/model-apps/engine/contract/creates-identity.js');
const { createPassthroughCreates } = require('../../../../../../plugins/model-apps/scripts/host/creates-passthrough.js');
const U = require('../../../../../../plugins/model-apps/engine/transport/unanswered-create.js');
const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');

const errOf = (fn) => {
  try {
    return { value: fn() };
  } catch (e) {
    return { error: { name: e.name, code: e.code === undefined ? null : e.code, message: e.message } };
  }
};

async function passthroughAnswers(vectors = V, create = createPassthroughCreates) {
  const out = [];
  for (const input of vectors.passthroughInputs()) {
    let n = 0;
    const port = create({ newId: () => `minted-${(n += 1)}` });
    try {
      const a = await port.run(input.request, async () => vectors.resultOf(input.result));
      out.push({ outcome: a.outcome, id: a.id === undefined ? null : a.id, evidence: a.evidence === undefined ? null : a.evidence, childIds: a.childIds });
    } catch (e) {
      out.push({ error: { name: e.name, message: e.message } });
    }
  }
  return out;
}

test('stable create ids: uuidV5, root and child ids and name keys answer exactly as recorded', () => {
  assert.deepStrictEqual(V.uuidInputs().map(([ns, name]) => errOf(() => I.uuidV5(ns, name))), GOLDEN.uuidV5);
  assert.deepStrictEqual(V.rootSpecs().map((spec) => errOf(() => I.stableCreateIdV1(spec))), GOLDEN.roots);
  assert.deepStrictEqual(V.childInputs().map(([p, k, parts]) => errOf(() => I.stableChildIdV1(p, k, parts))), GOLDEN.children);
  assert.deepStrictEqual(V.nameKeyInputs().map((name) => errOf(() => I.nameKeyPart(name))), GOLDEN.nameKeys);
});

test('pass-through creates: the outcome and id each push answer reads as are exactly as recorded', async () => {
  assert.deepStrictEqual(await passthroughAnswers(), GOLDEN.passthrough);
});

test('a create\u2019s ConnectionError: unanswered and proved-unsent are exactly as recorded', () => {
  const answers = V.connectionInputs().map((input) => {
    const e = V.connectionErrorOf(input);
    return [U.unansweredCreateOf(e), U.createProvedUnsent(e)];
  });
  assert.deepStrictEqual(answers, GOLDEN.unanswered);
});

// The same decisions from the engine modules alone, bundled and run in a strict realm laid out as the hosting worker's V8 (no Node
// built-ins, no host globals): the inputs are built inside it by the same vectors helper, and every answer must equal the record.
// An answer is compared as JSON, since the realm's objects carry the realm's own prototypes.
test('the same decisions, answered by the engine alone in a bare-V8 realm, are exactly as recorded and touch nothing outside it', async () => {
  const hosted = createHostedRealm({
    entries: { identity: 'contract/creates-identity.js', passthrough: 'managed/creates-passthrough.js', unanswered: 'transport/unanswered-create.js' },
    helpers: { vectors: 'create-decisions-vectors.js' },
  });
  const { identity: RI, passthrough: RP, unanswered: RU } = hosted.engine;
  const RV = hosted.helpers.vectors;
  const plain = (value) => JSON.parse(JSON.stringify(value));
  assert.deepStrictEqual(plain(RV.uuidInputs().map(([ns, name]) => errOf(() => RI.uuidV5(ns, name)))), GOLDEN.uuidV5);
  assert.deepStrictEqual(plain(RV.rootSpecs().map((spec) => errOf(() => RI.stableCreateIdV1(spec)))), GOLDEN.roots);
  assert.deepStrictEqual(plain(RV.childInputs().map(([p, k, parts]) => errOf(() => RI.stableChildIdV1(p, k, parts)))), GOLDEN.children);
  assert.deepStrictEqual(plain(RV.nameKeyInputs().map((name) => errOf(() => RI.nameKeyPart(name)))), GOLDEN.nameKeys);
  assert.deepStrictEqual(plain(await passthroughAnswers(RV, RP.createPassthroughCreates)), GOLDEN.passthrough);
  assert.deepStrictEqual(plain(RV.connectionInputs().map((input) => { const e = RV.connectionErrorOf(input); return [RU.unansweredCreateOf(e), RU.createProvedUnsent(e)]; })), GOLDEN.unanswered);
  assert.deepStrictEqual(hosted.trespass(), []);
});
