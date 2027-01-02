'use strict'; // @test area=build layer=root kind=golden
// Every library function the writer's four library files reached before they moved into the engine (fixtures/writer-library-calls.json,
// recorded from those files by helpers/record-writer-library-calls.js) is still reached as it was: one taken when the writer loaded is
// the export as it stood then, so a replacement made after the writer loads — or at the build's first POST — is never called; one looked
// up where the writer used it is the export as it stands then, called as the writer called it there: bare (`this` undefined) where it
// destructured it, as a method of its module where it called it off the require. Each export is replaced, after the writer has loaded,
// by a recorder that notes its receiver and hands on to the function it replaced, so the build is the same build either way.
//
// Each row is reached where the writer reached it: on the command line's engine route, by an apply of a declared business rule (the
// workflow drive, the lease's carried configuration and every function taken at load); by a dry run that previews its push (the preview);
// and, for the three the run reaches only with a stored lost view publish or a managed-create gate, at the host half that answers the
// writer's call there (host/sdk-build.js nodeWriterDefaults viewRecovery and configuration.protectedConfigurationFor), which the run calls
// at that moment (writer-settlement-defaults.test.js). The two values in the table (RESET_WORKSPACE, NOT_FOUND_CODE) are read, not called:
// the first is taken at load like the functions beside it, the second is read where the hookup factory runs.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { rows } = require('../fixtures/writer-library-calls.json');

const { runSdkBuild, nodeWriterDefaults } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { mainRun, ok, ruleSpec, workflowsOn } = require('../helpers/engine-entry-route.js');
const { createWorkflowWire } = require('../helpers/workflow-wire.js');
const { makeSimpleMockSdk } = require('../helpers/mock-sdk.js');

const ROOT = path.resolve(PLUGIN_ROOT);
// The table names each module where it was when it was recorded; one a recorded move took elsewhere (helpers/module-history.js)
// is loaded where it is now.
const MOVES = require('../helpers/module-history.js').readMoves();
const bindingOf = (row) => require(path.join(ROOT, MOVES.get(row.module) || row.module));
const key = (row) => `${row.module.split('/').pop()} ${row.name}`;
const FUNCTIONS = rows.filter((row) => typeof bindingOf(row)[row.name] === 'function');

// Replace every function row's export with a recorder; `restore` puts each back.
function replaceAll() {
  const hits = new Map();
  const undo = [];
  for (const row of FUNCTIONS) {
    const binding = bindingOf(row);
    const real = binding[row.name];
    binding[row.name] = function recorder(...args) {
      const receiver = this === undefined ? 'bare' : this === binding ? 'module' : 'other';
      if (!hits.has(key(row))) hits.set(key(row), new Set());
      hits.get(key(row)).add(receiver);
      return real.apply(this, args);
    };
    undo.push(() => { binding[row.name] = real; });
  }
  return { hits, restore: () => undo.forEach((fn) => fn()) };
}

const reached = (hits) => Object.fromEntries([...hits].map(([name, receivers]) => [name, [...receivers].sort().join(',')]));
const expectedOf = (names) => Object.fromEntries(rows.filter((row) => names.includes(row.name)).map((row) => [key(row), row.receiver]));

async function ruleApply(t, when) {
  const wf = createWorkflowWire();
  const rules = workflowsOn(wf);
  let installed = when === 'after the writer loads' ? replaceAll() : null;
  try {
    const answer = async (req, text) => {
      if (!installed && req.method === 'POST') installed = replaceAll();
      return rules(req, text);
    };
    const run = await mainRun(t, ruleSpec(), { answer });
    ok(run);
    assert.equal(wf.writes().filter((w) => w.method === 'POST').length, 1, 'the rule was created');
    return { hits: reached(installed.hits), sends: run.route.wire.length };
  } finally {
    if (installed) installed.restore();
  }
}

test('the table names every library function the writer reached, and each is still a function or value of its module', () => {
  assert.ok(rows.length > 0);
  for (const row of rows) assert.ok(row.name in bindingOf(row), key(row));
  assert.deepEqual(rows.filter((row) => !FUNCTIONS.includes(row)).map((row) => row.name).sort(), ['NOT_FOUND_CODE', 'RESET_WORKSPACE']);
});

test('an apply on the engine route: what the writer took at load is not reached when replaced later; what it looked up is, with its receiver', async (t) => {
  // The writer looked the workflow drive and the lease's carried configuration up as it set the run up, before its first write.
  const looked = expectedOf(['bindWorkflowPort', 'carriedConfiguration']);
  // Two more are reached, not by the writer: the command line's own file, which this harness evaluates anew for each run
  // (helpers/build-command-harness.js), takes its receipt check and its plain creates as it loads, after the replacement (the build
  // before the move answers the same).
  const command = { 'configuration-create-guard.js assertConfigurationCreatesClear': 'bare', 'creates-passthrough.js createPassthroughCreates': 'bare' };
  const after = await ruleApply(t, 'after the writer loads');
  assert.deepEqual(after.hits, { ...looked, ...command });
  const atPost = await ruleApply(t, 'at the first POST');
  assert.deepEqual(atPost.hits, {});
  assert.equal(atPost.sends, after.sends);
});

test('a dry run that previews its push looks the preview up when it runs it, and calls both its functions bare', async () => {
  const installed = replaceAll();
  try {
    const { sdk } = makeSimpleMockSdk();
    const dir = makeTempDir('writer-library-calls-');
    const spec = { schemaVersion: 2, minimumPluginVersion: '2.21.0', solution: { uniqueName: 'contoso', publisherPrefix: 'contoso' }, app: { name: 'Preview Probe' },
      entities: [{ schemaName: 'contoso_order', primaryAttribute: { schemaName: 'contoso_name' }, columns: [] }], appShell: { areas: [{ label: 'Main', groups: [{ label: 'Main', subAreas: [] }] }] } };
    const r = await runSdkBuild(spec, { sdk, apply: false, emit: () => {}, previewPush: true, env: 'https://contoso.crm.dynamics.com', preResolvedLanguageCode: 1033, workspaceDir: dir, appDir: path.join(dir, 'app') });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.ok(r.pushPreview, 'the dry run previewed');
    assert.deepEqual(reached(installed.hits), expectedOf(['runPushPreview', 'previewItemsFromPlan']));
  } finally {
    installed.restore();
  }
});

test('the view recovery and the protected hookup are looked up when the run asks for them, each called as the run called it', () => {
  // Each export is replaced after the writer has loaded by a probe that notes its receiver; the probes answer stand-ins, so nothing below
  // reaches a store or a service. The receivers are the table's.
  const recovery = require('../../../../../../plugins/model-apps/scripts/host/view-publication-recovery.js');
  const context = require('../../../../../../plugins/model-apps/scripts/host/managed-create-context.js');
  const codes = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-bindings.js');
  const protectedMaker = require('../../../../../../plugins/model-apps/scripts/host/configuration-protected.js');
  const real = [recovery.visit, context.protectedConfigurationFor, codes.NOT_FOUND_CODE, protectedMaker.createProtectedConfiguration];
  const receivers = {};
  const receiverOf = (self, binding) => (self === undefined ? 'bare' : self === binding ? 'module' : 'other');
  let factory;
  const madeBy = () => {};
  recovery.visit = function probe() { receivers.visit = receiverOf(this, recovery); return 'visited'; };
  context.protectedConfigurationFor = function probe(...args) { receivers.protectedConfigurationFor = receiverOf(this, context); factory = args[args.length - 1]; return 'hookup'; };
  codes.NOT_FOUND_CODE = 'replaced-code';
  protectedMaker.createProtectedConfiguration = madeBy;
  try {
    assert.equal(nodeWriterDefaults.viewRecovery()({}), 'visited');
    assert.equal(nodeWriterDefaults.configuration.protectedConfigurationFor({}, {}, {}), 'hookup');
    const made = factory();
    assert.equal(made.notFoundCode, 'replaced-code', 'the not-found code is read where the factory runs');
    assert.equal(made.createProtectedConfiguration, madeBy, 'the protected maker is looked up there, and handed on destructured');
    assert.deepEqual(receivers, { visit: expectedOf(['visit'])['view-publication-recovery.js visit'], protectedConfigurationFor: expectedOf(['protectedConfigurationFor'])['managed-create-context.js protectedConfigurationFor'] });
  } finally {
    [recovery.visit, context.protectedConfigurationFor, codes.NOT_FOUND_CODE, protectedMaker.createProtectedConfiguration] = real;
  }
});

test('every row of the table is reached by one of the probes above', () => {
  const probed = ['bindWorkflowPort', 'carriedConfiguration', 'runPushPreview', 'previewItemsFromPlan', 'visit', 'protectedConfigurationFor', 'createProtectedConfiguration', 'NOT_FOUND_CODE'];
  // Every other row was taken when the writer loaded: the apply's probes above show a later replacement is never called.
  assert.deepEqual(rows.filter((row) => row.moment === 'call').map((row) => row.name).sort(), [...probed].filter((name) => name !== 'RESET_WORKSPACE').sort());
});
