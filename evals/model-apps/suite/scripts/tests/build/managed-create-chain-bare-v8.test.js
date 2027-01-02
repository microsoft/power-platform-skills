'use strict'; // @test area=build layer=unit kind=behaviour
// The managed create chain the engine now holds (engine/managed/: the create-set scope, the batch and its text readers, the transport,
// the create context and its row rules, the creates port, the stable view refusal, the stable creates and their prover) reaches no
// Node global. Two proofs:
//
// - Each module loads in a bare V8 context (engine/tests/helpers/bare-vm.js: no Node built-in, no require outside engine/) and
//   exports there what it exports on Node, by name, type and arity.
// - The chain's own behaviour suites — the batch parts and their answers, the transport's gate and send, the create context's
//   adopt / refuse / retry rows, the creates port, the composite catalog, the stable publication golden, the stable create
//   acknowledgement and the create draft pins — run again, unchanged, over these modules loaded with every global a fresh V8 context
//   lacks shadowed (helpers/bare-engine-swap.js), and pass. They assert the same requests, ids and records they assert on Node, so
//   the engine code answers alike where those globals do not exist. The stable creates' own runs are in
//   stable-creates-bare-v8.test.js.
//
// The mutant cases plant a `process` read in a function the suites call and the same suites must then fail: the swap is what they
// ran over.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { loadBare } = require('../../../engine/tests/helpers/bare-vm.js');
const { CREATE_CHAIN, runSwapped } = require('../helpers/bare-engine-swap.js');

const ROOT = path.resolve(PLUGIN_ROOT);
const SUITES = ['managed-create-batch', 'managed-create-transport', 'managed-create-context', 'managed-create-port', 'creates-composite-catalog',
  'stable-publication-golden', 'stable-create-ack-facet', 'create-draft-pins'];

const shapes = (exports) => Object.keys(exports).sort().map((k) => [k, typeof exports[k], typeof exports[k] === 'function' ? exports[k].length : null]);

test('every folded module of the create chain loads in a bare V8 context and exports what it exports on Node', () => {
  const { exports } = loadBare(Object.fromEntries(CREATE_CHAIN.map((rel) => [rel, rel])));
  for (const rel of CREATE_CHAIN) {
    assert.equal(JSON.stringify(shapes(exports[rel])), JSON.stringify(shapes(require(path.join(PLUGIN_ROOT, 'engine', rel)))), rel);
  }
});

test('the chain\'s behaviour suites pass over the folded modules with every Node global shadowed', () => {
  const run = runSwapped({ suites: SUITES });
  assert.equal(run.status, 0, run.out.slice(-4000));
  assert.ok(run.tests >= 100 && run.fail === 0, `${run.tests} tests, ${run.fail} failed`);
});

const MUTANTS = [
  { file: 'managed/managed-create-transport.js', anchor: 'function createDeferredManagedCreateGate() {', suites: ['managed-create-transport'] },
  { file: 'managed/managed-create-batch.js', anchor: 'function parseCustomApiChangeset({ url, body, headers } = {}, config, { limit = MAX_BATCH_PARTS } = {}) {', suites: ['managed-create-batch'] },
];
for (const { file, anchor, suites } of MUTANTS) {
  test(`the proof fails when ${file} reaches a Node global`, () => {
    const run = runSwapped({ suites, mutant: { file, anchor } });
    assert.notEqual(run.status, 0, run.out.slice(-2000));
    assert.ok(run.fail > 0, run.out.slice(-2000));
    assert.match(run.out, /reading 'pid'/);
  });
}