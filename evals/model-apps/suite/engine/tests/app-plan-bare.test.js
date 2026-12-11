'use strict'; // @test area=engine-core layer=unit kind=behaviour
// app.plan runs where there is no Node: the engine loaded into a bare V8 context (helpers/bare-vm.js — no `process`, `Buffer`,
// `URL`, timers or Node built-ins) plans over memory ports exactly as the same engine loaded by Node does: the same envelope and the
// same progress text, line for line. A mutant of the plan's body that reaches a Node global fails the proof.

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBare } = require('./helpers/bare-vm.js');
const { SERVICES } = require('./helpers/node-url-facts.js');
const { planFiles, planSpec } = require('./helpers/plan-files.js');
const nodeEngine = require('../../../../../plugins/model-apps/engine/index.js');

// What the build's phases answer for a dry run: the plan's items, the push preview's and command states' plans, so the closing
// summary (build-console.js printDryRunSummary) has every line to print.
const answer = () => ({
  ok: true, dryRun: true, livePlan: false, appExists: true,
  planItems: [{ state: 'create' }, { state: 'reuse' }, { state: 'unknown', wouldHalt: true }, { op: 'remove-main-form', destructive: true }],
});

// The ports of one run, in memory: the progress text is collected, the workspace holds an earlier apply's snapshot (so the plan
// says which phases changed since), and the build answers the plan above.
function memoryPorts() {
  const text = [];
  const files = {
    ...planFiles({ build: () => answer(), report: (t) => { text.push(t); } }),
    lastApplied: () => () => ({ phases: {} }),
  };
  return { files, text };
}

const request = (extra) => ({
  op: 'app.plan',
  input: { spec: { ...planSpec(), description: 'Tracks tasks' }, env: 'https://contoso.crm.dynamics.com', workspaceDir: 'w', options: { livePlan: false, nonInteractive: true }, ...extra },
});

// A data file the engine requires (a .json table) is data in the bare context too, as Node's loader makes it.
const asData = (abs, source) => (abs.endsWith('.json') ? `module.exports = ${source};` : source);

async function planOn(createEngine, extra) {
  const { files, text } = memoryPorts();
  const envelope = await createEngine({ files }, { profile: 'local', capabilities: ['files'], services: SERVICES, diagnostics: 'full' }).run(request(extra));
  // An envelope from the bare context is of that realm: compare it as data.
  return { envelope: JSON.parse(JSON.stringify(envelope)), text: text.join('') };
}

test('app.plan in a bare V8 context plans as it does on Node: the same envelope and the same progress text', async () => {
  const bare = loadBare({ index: 'index.js' }, { transform: asData }).exports.index;
  for (const extra of [{}, { changedOnly: true }]) {
    const onNode = await planOn(nodeEngine.createEngine, extra);
    assert.equal(onNode.envelope.ok, true, JSON.stringify(onNode.envelope.error));
    assert.match(onNode.text, /dry run — 4 steps, spec-only/);
    const there = await planOn(bare.createEngine, extra);
    assert.deepEqual(there, onNode);
  }
});

test('app.plan in a bare V8 context: a plan body that reaches a Node global fails the proof', async () => {
  const mutant = loadBare({ index: 'index.js' }, {
    transform: (abs, source) => (/[\\/]build[\\/]plan-body\.js$/.test(abs)
      ? source.replace('async function planBody(spec, opts, deps, v, node) {', 'async function planBody(spec, opts, deps, v, node) {\n  void process.env;')
      : asData(abs, source)),
  }).exports.index;
  const onNode = await planOn(nodeEngine.createEngine, {});
  const there = await planOn(mutant.createEngine, {});
  assert.equal(there.envelope.ok, false);
  assert.match(JSON.stringify(there.envelope.error), /process is not defined/);
  assert.notDeepEqual(there, onNode);
});
