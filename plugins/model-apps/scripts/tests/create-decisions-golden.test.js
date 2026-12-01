'use strict'; // @test area=build layer=recorded kind=golden
// The create decisions a resend depends on, pinned as recorded from the code before it moved into the engine: the stable ids a
// create is sent with (creates-identity.js), what a create through the pass-through port answers (creates-passthrough.js
// answerOf: created, matched, refused or unknown), and how a create's ConnectionError is read before anything is sent again
// (unanswered-create.js). A changed answer here can make a build send a create twice, so the record is never regenerated to
// make this pass: a difference is a behaviour change to explain.
const test = require('node:test');
const assert = require('node:assert');
const GOLDEN = require('./fixtures/create-decisions-golden.json');
const V = require('../../engine/tests/helpers/create-decisions-vectors.js');
const I = require('../../engine/contract/creates-identity.js');
const { createPassthroughCreates } = require('../lib/creates-passthrough.js');
const U = require('../../engine/transport/unanswered-create.js');

const errOf = (fn) => {
  try {
    return { value: fn() };
  } catch (e) {
    return { error: { name: e.name, code: e.code === undefined ? null : e.code, message: e.message } };
  }
};

async function passthroughAnswers() {
  const out = [];
  for (const input of V.passthroughInputs()) {
    let n = 0;
    const port = createPassthroughCreates({ newId: () => `minted-${(n += 1)}` });
    try {
      const a = await port.run(input.request, async () => V.resultOf(input.result));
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
