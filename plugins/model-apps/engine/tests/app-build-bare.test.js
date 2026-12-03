'use strict'; // @test area=engine-core layer=unit kind=behaviour
// app.build runs where there is no Node: the engine loaded into a bare V8 context (helpers/bare-vm.js — no `process`, `Buffer`,
// `URL`, timers or Node built-ins) applies over memory ports exactly as the same engine loaded by Node does — an apply, an apply
// again, a changed-only apply of the unchanged spec (a no-op) and of a changed one (the build): the same envelopes, the same progress
// text and the same calls to the ports, in the same order. A mutant of the apply that reaches a Node global fails the proof.
//
// What this proves stops at the ports: the build itself (`environment.buildModelApp`) and the construction it runs over
// (`environment.make`) are the host's, answered in memory here (helpers/apply-files.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBare } = require('./helpers/bare-vm.js');
const { SERVICES } = require('./helpers/node-url-facts.js');
const { planSpec } = require('./helpers/plan-files.js');
const { applyPorts } = require('./helpers/apply-files.js');
const nodeEngine = require('../index.js');

const ENV = 'https://contoso.crm.dynamics.com';
const asData = (abs, source) => (abs.endsWith('.json') ? `module.exports = ${source};` : source);

const request = (spec, extra) => ({ op: 'app.build', input: { spec, env: ENV, workspaceDir: 'w', options: { apply: true, nonInteractive: true }, ...extra } });

// One workspace, four runs in a row: each run's envelope, then the text and the calls of all of them.
async function applyOn(createEngine) {
  const workspace = new Map();
  const ports = applyPorts({ workspace });
  const engine = createEngine({ files: ports.files, environment: ports.environment }, { profile: 'local', capabilities: ['files', 'environment'], services: SERVICES, diagnostics: 'full' });
  const spec = planSpec();
  const changed = { ...spec, description: 'Tracks tasks' };
  const envelopes = [];
  for (const [s, extra] of [[spec, {}], [spec, {}], [spec, { changedOnly: true }], [changed, { changedOnly: true }]]) {
    envelopes.push(JSON.parse(JSON.stringify(await engine.run(request(s, extra)))));
  }
  return { envelopes, text: ports.text.join(''), trace: JSON.parse(JSON.stringify(ports.trace)) };
}

test('app.build in a bare V8 context applies as it does on Node: the same envelopes, progress text and port calls', async () => {
  const bare = loadBare({ index: 'index.js' }, { transform: asData }).exports.index;
  const onNode = await applyOn(nodeEngine.createEngine);
  for (const e of onNode.envelopes) assert.equal(e.ok, true, JSON.stringify(e.error));
  assert.deepEqual(onNode.envelopes.map((e) => e.result.payload.changedOnly && e.result.payload.changedOnly.decision), [undefined, undefined, 'noop', 'full']);
  assert.equal(onNode.trace.filter(([name]) => name === 'environment.buildModelApp').length, 3);
  assert.equal(onNode.trace.filter(([name]) => name === 'files.appLease.release').length, 4);
  assert.match(onNode.text, /live progress: read "w\/build-status\.json"/);
  const there = await applyOn(bare.createEngine);
  assert.deepEqual(there, onNode);
});

test('app.build in a bare V8 context: an apply that reaches a Node global fails the proof', async () => {
  const mutant = loadBare({ index: 'index.js' }, {
    transform: (abs, source) => (/[\\/]build[\\/]apply-run\.js$/.test(abs)
      ? source.replace('async function runApplyCommand(input, ports) {', 'async function runApplyCommand(input, ports) {\n  void process.env;')
      : asData(abs, source)),
  }).exports.index;
  const onNode = await applyOn(nodeEngine.createEngine);
  const there = await applyOn(mutant.createEngine);
  assert.equal(there.envelopes[0].ok, false);
  assert.match(JSON.stringify(there.envelopes[0].error), /process is not defined/);
  assert.notDeepEqual(there, onNode);
});
