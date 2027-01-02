'use strict'; // @test area=download layer=recorded kind=golden
// The managed download's membership check (solutionMembershipCheck), pinned as recorded from scripts/host/managed-restore-report.js
// before its host-free half moved into the engine: for each scripted solution and table answer, whether a restore accepts a row
// (null), refuses it as no longer in the solution, or cannot tell — and every read the check asks for, in order. A changed answer
// would let a download restore a row the solution no longer holds, or drop one it does, so the record is never regenerated to make
// this pass: a difference is a behaviour change to explain.
const test = require('node:test');
const assert = require('node:assert');
const GOLDEN = require('../fixtures/restore-membership-golden.json');
const V = require('../../../engine/tests/helpers/restore-membership-vectors.js');
const { solutionMembershipCheck } = require('../../../../../../plugins/model-apps/scripts/host/managed-restore-report.js');
const engineHalf = require('../../../../../../plugins/model-apps/engine/managed/managed-restore-report.js');
const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');

test('the membership check a managed restore makes answers and reads exactly as recorded', async () => {
  assert.strictEqual(GOLDEN.membership.length, V.SCENARIOS.length);
  assert.deepStrictEqual(await V.membershipAnswers(solutionMembershipCheck), GOLDEN.membership);
  // The Node module re-exports the engine's check itself, not a copy that could drift from it.
  assert.strictEqual(solutionMembershipCheck, engineHalf.solutionMembershipCheck);
});

// The same check from the engine module alone, bundled and run in a strict realm laid out as the hosting worker's V8 (no Node
// built-ins, no host globals): the scripted SDKs are built inside it by the same vectors helper. Compared as JSON, since the
// realm's objects carry the realm's own prototypes.
test('the same check, answered by the engine alone in a bare-V8 realm, is exactly as recorded and touches nothing outside it', async () => {
  const hosted = createHostedRealm({
    entries: { restore: 'managed/managed-restore-report.js' },
    helpers: { vectors: 'restore-membership-vectors.js' },
  });
  const answers = await hosted.helpers.vectors.membershipAnswers(hosted.engine.restore.solutionMembershipCheck);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(answers)), GOLDEN.membership);
  assert.deepStrictEqual(hosted.trespass(), []);
});
