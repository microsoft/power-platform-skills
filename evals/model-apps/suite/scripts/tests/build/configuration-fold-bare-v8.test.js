'use strict'; // @test area=build layer=unit kind=behaviour
// The configuration plan and create modules the engine now holds (engine/features/configuration/: the artifacts, the create plan,
// the create bindings and the protected sets, with the command-argument placeholder of engine/contract/cli-failure.js they share)
// reach no Node global. Two proofs:
//
// - Each module loads in a bare V8 context (engine/tests/helpers/bare-vm.js: no Node built-in, no require outside engine/) and
//   exports there what it exports on Node, by name, type and arity.
// - The configuration pins — every export's shape and answers, and each kind planned and applied (created, adopted, updated,
//   unchanged, refused) with the requests, their bodies' hashes and the files every step leaves — and the fault pins (an answer
//   lost after the org committed it, 401, 412, 429 and 500 at each write in turn, then the next build) run again, unchanged, over
//   these modules loaded with every global a fresh V8 context lacks shadowed (helpers/bare-engine-swap.js), and pass. They compare
//   against the answers recorded from the code before it moved, so the engine code answers alike where those globals do not exist.
//
// The mutant cases plant a `process` read in a function the pins call and the same pins must then fail: the swap is what they ran
// over.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { loadBare } = require('../../../engine/tests/helpers/bare-vm.js');
const { runSwapped } = require('../helpers/bare-engine-swap.js');

const ROOT = path.resolve(PLUGIN_ROOT);
const MODULES = ['contract/cli-failure.js', ...['protected-sets', 'create-bindings', 'create-plan', 'artifacts']
  .map((name) => `features/configuration/configuration-${name}.js`)];
const SUITES = ['configuration-fold-pins', 'configuration-fold-faults', 'configuration-host-ports'];

const shapes = (exports) => Object.keys(exports).sort().map((k) => [k, typeof exports[k], typeof exports[k] === 'function' ? exports[k].length : null]);

test('every moved configuration module loads in a bare V8 context and exports what it exports on Node', () => {
  const { exports } = loadBare(Object.fromEntries(MODULES.map((rel) => [rel, rel])));
  for (const rel of MODULES) {
    assert.equal(JSON.stringify(shapes(exports[rel])), JSON.stringify(shapes(require(path.join(PLUGIN_ROOT, 'engine', rel)))), rel);
  }
});

test('the configuration pins and fault pins pass over the moved modules with every Node global shadowed', () => {
  const run = runSwapped({ modules: MODULES, suites: SUITES });
  assert.equal(run.status, 0, run.out.slice(-4000));
  assert.ok(run.tests >= 25 && run.fail === 0, `${run.tests} tests, ${run.fail} failed`);
});

const MUTANTS = [
  { file: 'features/configuration/configuration-artifacts.js', anchor: 'async function applyConfiguration(plan, ctx) {' },
  { file: 'features/configuration/configuration-create-bindings.js', anchor: 'async function readAllPages(dataverse, path) {' },
  { file: 'features/configuration/configuration-create-plan.js', anchor: 'function compileConfigurationCreateUnit(spec, { kind, key, bindings, solution, boundIdOf, intentFor = defaultIntentFor, baseline, additions } = {}) {', suites: ['configuration-create-plan'] },
  { file: 'features/configuration/configuration-protected-sets.js', anchor: 'function sealOperationSeam(port, ctx, bodies, hand, lease) {', suites: ['configuration-host-ports'] },
];
for (const { file, anchor, suites = ['configuration-fold-pins'] } of MUTANTS) {
  test(`the proof fails when ${file} reaches a Node global`, () => {
    const run = runSwapped({ modules: MODULES, suites, mutant: { file, anchor } });
    assert.notEqual(run.status, 0, run.out.slice(-2000));
    assert.ok(run.fail > 0, run.out.slice(-2000));
    assert.match(run.out, /reading 'pid'/);
  });
}
