'use strict'; // @test area=genpage layer=recorded kind=golden
// The page plan (engine/features/pages/page-plan.js) and the lexical page-file rule it holds every target to (host/page-file-targets.js
// pageFileProblems without a working directory; its lexical half is engine/features/pages/page-file-rules.js) pinned as recorded
// from the code before they moved into the engine: for each
// scenario (engine/tests/helpers/page-plan-vectors.js) the plan's whole text or the refusal's class and words, each helper's
// answer, and every problem the rule reports, in order. The plan is read as instructions by a page worker and its headings are a
// contract the genpage validator polices, so a changed record is never regenerated to make this pass: a difference is a behaviour
// change to explain.
const test = require('node:test');
const assert = require('node:assert/strict');
const GOLDEN = require('../fixtures/page-plan-golden.json');
const { pagePlanAnswers } = require('../../../engine/tests/helpers/page-plan-vectors.js');

function assertRecorded(answers) {
  for (const part of Object.keys(GOLDEN)) {
    for (const [name, recorded] of Object.entries(GOLDEN[part])) assert.deepEqual(answers[part][name], recorded, `${part} ${name}`);
    assert.deepEqual(Object.keys(answers[part]), Object.keys(GOLDEN[part]));
  }
  assert.deepEqual(Object.keys(answers), Object.keys(GOLDEN));
}

test('the page plan, its helpers and the lexical page-file rule answer and refuse exactly as recorded', () => {
  const { pageFileProblems } = require('../../../../../../plugins/model-apps/scripts/host/page-file-targets.js');
  assertRecorded(JSON.parse(JSON.stringify(pagePlanAnswers(require('../../../../../../plugins/model-apps/engine/features/pages/page-plan.js'), pageFileProblems))));
});

// The same scenarios on the engine's own page plan and lexical rule (engine/features/pages/page-file-rules.js), first on Node and then
// in a bare-V8 realm (no Node built-in, no Buffer, no URL, no timers of Node's): every plan, refusal and problem must be the recorded
// one in both, and nothing may reach outside the realm.
test('the page plan and the lexical page-file rule answer the same in a bare-V8 realm as on Node', () => {
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../../engine/tests/helpers/realm-copy.js');
  const { pageTargetProblems } = require('../../../../../../plugins/model-apps/engine/features/pages/page-file-rules.js');
  const node = JSON.parse(JSON.stringify(pagePlanAnswers(require('../../../../../../plugins/model-apps/engine/features/pages/page-plan.js'), pageTargetProblems)));
  assertRecorded(node);
  const hosted = createHostedRealm({
    entries: { plan: 'features/pages/page-plan.js', rules: 'features/pages/page-file-rules.js' },
    helpers: { vectors: 'page-plan-vectors.js', hosted: 'page-plan-hosted.js' },
  });
  const copy = createRealmCopy({ realm: hosted.realm });
  const bare = JSON.parse(JSON.stringify(copy.toHost(hosted.helpers.hosted.hostedPagePlan)()));
  assert.deepEqual(bare, node);
  assert.deepEqual(hosted.trespass(), []);
});
