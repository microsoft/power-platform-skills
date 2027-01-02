'use strict'; // @test area=build layer=unit kind=behaviour
// The mutants of configuration-foldb-bare-v8.test.js: each plants a `process` read in a function of one moved protected
// configuration module that the pins call, and the same pins, run over the swapped modules, must then fail — so the proof that they
// pass bare ran over the swapped code (helpers/bare-engine-swap.js). Kept apart so each file stays short.
const test = require('node:test');
const assert = require('node:assert/strict');
const { runSwapped } = require('../helpers/bare-engine-swap.js');
const { MODULES } = require('../helpers/configuration-foldb-bare.js');

const MUTANTS = [
  { file: 'features/configuration/configuration-value-entrance.js', anchor: 'function acceptValueResult(recorded) {' },
  { file: 'features/configuration/configuration-create-writer.js', anchor: 'function createDefaultConfigurationWriter(options = {}) {' },
  { file: 'features/configuration/configuration-create-guard.js', anchor: 'function assertConfigurationCreatesClear(workspaceDir, options = {}) {' },
  { file: 'features/configuration/configuration-build.js', anchor: 'function createConfigurationRuntime(parts = {}, view = undefined, scope) {' },
  { file: 'features/configuration/configuration-protected.js', anchor: 'async function locateItem(env, kind, key, sink) {' },
  { file: 'managed/declared-configuration-io.js', anchor: 'async function restoreManagedConfiguration({ sdk, spec, file, environment, appUniqueName, solutionUniqueName, validate, connections }) {' },
];
for (const { file, anchor, suites = ['configuration-foldb-pins'] } of MUTANTS) {
  test(`the proof fails when ${file} reaches a Node global`, () => {
    const run = runSwapped({ modules: MODULES, suites, mutant: { file, anchor } });
    assert.notEqual(run.status, 0, run.out.slice(-2000));
    assert.ok(run.fail > 0, run.out.slice(-2000));
    assert.match(run.out, /reading 'pid'/);
  });
}
