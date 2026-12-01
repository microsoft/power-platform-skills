'use strict'; // @test area=download layer=recorded kind=golden
// The managed download's membership check (solutionMembershipCheck), pinned as recorded from scripts/lib/managed-restore-report.js
// before its host-free half moved into the engine: for each scripted solution and table answer, whether a restore accepts a row
// (null), refuses it as no longer in the solution, or cannot tell — and every read the check asks for, in order. A changed answer
// would let a download restore a row the solution no longer holds, or drop one it does, so the record is never regenerated to make
// this pass: a difference is a behaviour change to explain.
const test = require('node:test');
const assert = require('node:assert');
const GOLDEN = require('./fixtures/restore-membership-golden.json');
const V = require('../../engine/tests/helpers/restore-membership-vectors.js');
const { solutionMembershipCheck } = require('../lib/managed-restore-report.js');

test('the membership check a managed restore makes answers and reads exactly as recorded', async () => {
  assert.strictEqual(GOLDEN.membership.length, V.SCENARIOS.length);
  assert.deepStrictEqual(await V.membershipAnswers(solutionMembershipCheck), GOLDEN.membership);
});
