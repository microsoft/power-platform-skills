'use strict'; // @test area=build layer=unit kind=behaviour
// The stable creates the engine now holds (engine/managed/creates-stable-build.js, its prover and the stable view refusal, over the
// rest of the folded create chain) reach no Node global: the stable identity scenarios — a view and a chart created once at their
// derived ids and a rerun that binds them with no write, a fresh workspace that adopts them only with the approval, a lost create
// answer whose draft remains, the attempt journaled as sending before its create leaves, a pinned create that passes only its own
// body — run again, unchanged, over the chain loaded with every global a fresh V8 context lacks shadowed
// (helpers/bare-engine-swap.js), and pass with the requests, ids and store records they assert on Node. The mutant case plants a
// `process` read where the stable creates of a build start, and the first scenario must then fail.
const test = require('node:test');
const assert = require('node:assert/strict');
const { runSwapped } = require('../helpers/bare-engine-swap.js');

const SCENARIOS = 'created once at the derived ids|a fresh workspace on the same environment|journaled as sending|whose create answer was lost and whose draft remains|a pinned create passes only';

test('the stable identity scenarios pass over the folded create chain with every Node global shadowed', () => {
  const run = runSwapped({ suites: ['create-stable-identities'], namePattern: SCENARIOS });
  assert.equal(run.status, 0, run.out.slice(-4000));
  assert.ok(run.tests >= 6 && run.fail === 0, `${run.tests} tests, ${run.fail} failed`);
});

test('the proof fails when the stable creates reach a Node global', () => {
  const mutant = { file: 'managed/creates-stable-build.js', anchor: 'function stableCreatesOver(take, { spec, sdk, store = null, barrier = null, basePort, fallback = null, refusedDraft = () => null, localCopy = null } = {}, runFeature = null, creationPort = null) {' };
  const run = runSwapped({ suites: ['create-stable-identities'], namePattern: 'created once at the derived ids', mutant });
  assert.notEqual(run.status, 0, run.out.slice(-2000));
  assert.ok(run.fail > 0, run.out.slice(-2000));
  assert.match(run.out, /reading 'pid'/);
});