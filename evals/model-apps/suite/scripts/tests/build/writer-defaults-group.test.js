'use strict'; // @test area=build layer=unit kind=behaviour
// A default that is a group of functions reaches the parts as a default that is one function does (engine/ports/writer.js
// WRITER_DEFAULTS): declared as the list of its methods, read once by each entry, each method bound to the group the composition handed,
// frozen as handed, and on `callInputs.defaults` and `run.defaults` of every attempt. Its Node supplier forwards each method to the
// library at the call (`(...args) => require(...).fn(...args)`), so a library binding replaced after the composition was made — a test's
// mock of a module that a facade loaded first — is the one called.
//
// The group is a probe of this test only: this file (which runs in a process of its own) adds it to the contract's source as the module
// loads, before anything requires it. No product default is a group yet.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

const WRITER = path.resolve(PLUGIN_ROOT, 'engine', 'ports', 'writer.js');
assert.equal(require.cache[WRITER], undefined, 'the contract is not loaded yet');
const compile = Module.prototype._compile;
Module.prototype._compile = function compileWithProbe(content, filename) {
  if (filename !== WRITER) return compile.call(this, content, filename);
  const probed = content.replace(/(const WRITER_DEFAULTS = Object\.freeze\(\{[\s\S]*?)(\r?\n\}\);)/, "$1\n  settleProbe: Object.freeze(['settleA', 'settleB']),$2");
  assert.notEqual(probed, content, 'the probe was added to the contract');
  return compile.call(this, probed, filename);
};

const callInputsModule = require('../../../../../../plugins/model-apps/engine/build/writer/call-inputs.js');
const notesModule = require('../../../../../../plugins/model-apps/engine/build/writer/run-notes.js');

const seen = { callInputs: [], runs: [] };
const { createCallInputs } = callInputsModule;
callInputsModule.createCallInputs = function createCallInputsSeen(...args) {
  const made = createCallInputs(...args);
  seen.callInputs.push(made);
  return made;
};
const { setupNotes } = notesModule;
notesModule.setupNotes = function setupNotesSeen(run) {
  seen.runs.push(run);
  return setupNotes(run);
};

const { WRITER_DEFAULTS } = require('../../../../../../plugins/model-apps/engine/ports/writer.js');
const { PHASES } = require('../../../../../../plugins/model-apps/engine/support/stages.js');
const { entriesOver } = require('../../../../../../plugins/model-apps/engine/build/entry-pair.js');
const { runSdkBuild: body } = require('../../../../../../plugins/model-apps/engine/build/writer/entry.js');
const sdkBuild = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const spec = Object.freeze({
  schemaVersion: 2,
  minimumPluginVersion: '2.21.0',
  solution: { uniqueName: 'contoso', publisherPrefix: 'contoso' },
  app: { name: 'Group Probe' },
  entities: [{ schemaName: 'contoso_order', primaryAttribute: { schemaName: 'contoso_name' }, columns: [] }],
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'Main', subAreas: [] }] }] },
});
// The SDK answers nothing: an apply halts at the solution step's first request, after its run state is set up.
const apply = () => ({ apply: true, workspaceDir: makeTempDir('writer-defaults-group'), env: 'https://contoso.crm.dynamics.com', sdk: {}, phases: PHASES.filter((p) => p !== 'pages') });

// The supplier as the recipe writes one: each method looked up on its module when it is called. These two library modules stand in for
// the facades a settlement default would forward to; neither is called by this build otherwise.
const genpage = require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js');
const themeReads = require('../../../../../../plugins/model-apps/scripts/host/app-theme-reads.js');
const settleProbe = Object.freeze({
  settleA: (...args) => require('../../../../../../plugins/model-apps/scripts/host/genpage-sdk.js').makeGenpageSdk(...args),
  settleB: (...args) => require('../../../../../../plugins/model-apps/scripts/host/app-theme-reads.js').ambientThemeRunFor(...args),
});

test('a default that is a group of functions is read once, frozen as handed, and reaches every attempt\'s parts', async (t) => {
  assert.deepEqual([...WRITER_DEFAULTS.settleProbe], ['settleA', 'settleB']);
  let reads = 0;
  const defaults = Object.defineProperty({ ...sdkBuild.nodeWriterDefaults }, 'settleProbe', { enumerable: true, get() { reads += 1; return settleProbe; } });
  const pair = entriesOver(body, { portsOf: sdkBuild.nodeWriterPorts, defaults });
  for (let i = 0; i < 2; i += 1) await assert.rejects(pair.runSdkBuild(spec, apply()), (error) => error.code === 'sdk-error' && error.phase === 'solution');
  assert.equal(reads, 1, 'read once by the entry, whatever the attempts');
  assert.equal(seen.callInputs.length, 2);
  for (const [i, inputs] of seen.callInputs.entries()) {
    const group = inputs.defaults.settleProbe;
    assert.ok(group !== settleProbe && Object.isFrozen(group), 'a frozen copy of the group');
    assert.deepEqual(Object.keys(group), ['settleA', 'settleB'], 'exactly its declared methods');
    assert.equal(seen.runs[i].defaults, inputs.defaults, '`run` holds the call inputs\' copy');
  }
  // Replaced on the module after the composition was made and its copy taken: the forwarded call reaches the replacement, with the
  // part's arguments and its answer as they are.
  const answers = { a: Object.freeze({}), b: Object.freeze({}) };
  const calls = [];
  t.mock.method(genpage, 'makeGenpageSdk', (...args) => { calls.push(['a', ...args]); return answers.a; });
  t.mock.method(themeReads, 'ambientThemeRunFor', (...args) => { calls.push(['b', ...args]); return answers.b; });
  const options = {};
  const { settleProbe: taken } = seen.callInputs[1].defaults;
  assert.equal(taken.settleA('https://contoso.crm.dynamics.com', options), answers.a);
  assert.equal(taken.settleB(options), answers.b);
  assert.deepEqual(calls, [['a', 'https://contoso.crm.dynamics.com', options], ['b', options]]);
  assert.equal(calls[0][2], options);
});

test('a group the composition does not hand whole is refused by its missing methods before anything is read', async () => {
  const trap = new Proxy({}, { get: () => { throw new Error('read'); }, has: () => { throw new Error('read'); } });
  for (const [group, missing] of [[undefined, 'settleProbe.settleA, settleProbe.settleB'], [{ settleA: settleProbe.settleA }, 'settleProbe.settleB']]) {
    const pair = entriesOver(body, { portsOf: sdkBuild.nodeWriterPorts, defaults: { ...sdkBuild.nodeWriterDefaults, settleProbe: group } });
    await assert.rejects(pair.runSdkBuild(trap, trap), (error) => error.code === 'PORT_MISSING' && error.message.endsWith(`must supply ${missing}`), missing);
  }
});
