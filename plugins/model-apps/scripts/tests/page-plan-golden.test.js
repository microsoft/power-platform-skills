'use strict'; // @test area=genpage layer=recorded kind=golden
// The page plan (lib/page-plan.js) and the lexical page-file rule it holds every target to (lib/page-file-targets.js
// pageFileProblems without a working directory) pinned as recorded from the code before they moved into the engine: for each
// scenario (engine/tests/helpers/page-plan-vectors.js) the plan's whole text or the refusal's class and words, each helper's
// answer, and every problem the rule reports, in order. The plan is read as instructions by a page worker and its headings are a
// contract the genpage validator polices, so a changed record is never regenerated to make this pass: a difference is a behaviour
// change to explain.
const test = require('node:test');
const assert = require('node:assert/strict');
const GOLDEN = require('./fixtures/page-plan-golden.json');
const { pagePlanAnswers } = require('../../engine/tests/helpers/page-plan-vectors.js');

function assertRecorded(answers) {
  for (const part of Object.keys(GOLDEN)) {
    for (const [name, recorded] of Object.entries(GOLDEN[part])) assert.deepEqual(answers[part][name], recorded, `${part} ${name}`);
    assert.deepEqual(Object.keys(answers[part]), Object.keys(GOLDEN[part]));
  }
  assert.deepEqual(Object.keys(answers), Object.keys(GOLDEN));
}

test('the page plan, its helpers and the lexical page-file rule answer and refuse exactly as recorded', () => {
  const { pageFileProblems } = require('../lib/page-file-targets.js');
  assertRecorded(JSON.parse(JSON.stringify(pagePlanAnswers(require('../../engine/features/pages/page-plan.js'), pageFileProblems))));
});
