'use strict'; // @test area=build layer=unit kind=behaviour
// The makers of what a part uses when its options hand none (engine/ports/writer.js WRITER_DEFAULTS) reach the parts: the entry takes
// them once (engine/build/entry-pair.js), and every attempt hands that frozen copy on, as it is, to the attempt's shared state (`run`)
// and its call inputs (`callInputs.defaults`), the two things every part and every step is handed. A part that makes its default
// through them makes it with the composition's maker, at the point it made its own before.
//
// The call inputs and the run state are made inside the body and never returned, so this file (which runs in a process of its own)
// wraps the two functions that receive them on their modules' exports BEFORE the build's modules load and destructure them.

require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');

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

const { PHASES } = require('../../../../../../plugins/model-apps/engine/support/stages.js');
const { entriesOver } = require('../../../../../../plugins/model-apps/engine/build/entry-pair.js');
const { runSdkBuild: body } = require('../../../../../../plugins/model-apps/engine/build/writer/entry.js');
const sdkBuild = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { WRITER_DEFAULTS } = require('../../../../../../plugins/model-apps/engine/ports/writer.js');
const { madeFor, defaultsFor, assertMakes } = require('../helpers/writer-defaults-of.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { configuration, configurationView } = require('../helpers/plain-configuration-lease.js');

const spec = Object.freeze({
  schemaVersion: 2,
  minimumPluginVersion: '2.21.0',
  solution: { uniqueName: 'contoso', publisherPrefix: 'contoso' },
  app: { name: 'Defaults Probe' },
  entities: [{ schemaName: 'contoso_order', primaryAttribute: { schemaName: 'contoso_name' }, columns: [] }],
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'Main', subAreas: [] }] }] },
});

// Makers that answer an object of their own, one per member of the contract in its shape (helpers/writer-defaults-of.js), so what a
// part would make through the copy can be told from anything else; the barrier is a real one, which every apply uses.
// The solution's provisioner is the composition's own too, so an apply reaches its first request; called with no argument (as
// assertMakes calls each member) it answers its own object, like every other maker here.
function makers() {
  const made = { ...madeFor(WRITER_DEFAULTS), publicationBarrier: sdkBuild.nodeWriterDefaults.publicationBarrier() };
  const defaults = defaultsFor(WRITER_DEFAULTS, made);
  const { provisionSolution } = sdkBuild.nodeWriterDefaults.provisioning;
  const provisioning = Object.freeze({ provisionSolution: (...args) => (args.length === 0 ? made.provisioning.provisionSolution : provisionSolution(...args)) });
  return { made, defaults: Object.freeze({ ...defaults, provisioning }) };
}

test('every attempt hands the parts the default makers its entry took: one frozen copy, on `run` and in the call inputs', async () => {
  for (const entry of ['ambient', 'engine']) {
    seen.callInputs.length = 0;
    seen.runs.length = 0;
    const { made, defaults } = makers();
    const pair = entriesOver(body, { portsOf: sdkBuild.nodeWriterPorts, defaults });
    const ref = { state: () => 'ready', sdk: {}, provisionSdk: {}, creates: Object.freeze({ run: async () => ({ outcome: 'created' }) }), bound: { configurationView } };
    const run = entry === 'ambient' ? (opts) => pair.runSdkBuild(spec, opts) : ((engine) => ({ sdk: _, ...opts }) => engine.run(spec, opts, engine.seal(Object.freeze({ configuration }), ref)))(pair.createEngineEntry());
    // The SDK answers nothing: each apply halts at its first request (the solution step's), after the run state is set up; the dry run lists the plan.
    const apply = { apply: true, workspaceDir: makeTempDir('writer-defaults-reach'), env: 'https://contoso.crm.dynamics.com', sdk: {}, phases: PHASES.filter((p) => p !== 'pages') };
    for (let i = 0; i < 2; i += 1) await assert.rejects(run(apply), (error) => error.code === 'sdk-error' && error.phase === 'solution', `${entry}: the apply halts at the solution step's first request`);
    await run({ sdk: {}, livePlan: false });
    assert.equal(seen.callInputs.length, 3, `${entry}: three attempts`);
    assert.equal(seen.runs.length, 2, `${entry}: two applies set up their run state`);
    const [first] = seen.callInputs;
    // The body takes the entry's copy again for each attempt (a frozen copy of a frozen copy: nothing of the composition's is read again).
    for (const inputs of seen.callInputs) {
      assert.ok(inputs.defaults !== defaults && Object.isFrozen(inputs.defaults), `${entry}: a frozen copy of what the composition gave`);
      assertMakes(WRITER_DEFAULTS, inputs.defaults, made, `${entry}: the composition's maker`);
    }
    assert.deepEqual(Object.keys(first.defaults).sort(), Object.keys(made).sort(), `${entry}: only the declared makers`);
    for (const [i, runState] of seen.runs.entries()) assert.equal(runState.defaults, seen.callInputs[i].defaults, `${entry}: \`run\` holds the call inputs' copy`);
  }
});

// The configuration create receipt guard reads the workspace's receipt files, so it is the host's (WRITER_DEFAULTS configuration): the
// entry calls the host's guard under the lease, before the attempt sends anything, with what it called the library's guard with; a host
// that hands no guard is refused before the lease when it applies, and a dry run (which runs no guard) is not.
test('every apply calls the host\'s configuration guard under the lease with the guard\'s arguments; a host that hands none is refused only when it applies', async () => {
  const { made, defaults } = makers();
  const calls = [];
  const guarded = Object.freeze({
    ...defaults,
    configuration: Object.freeze({ ...defaults.configuration, assertCreatesClear(...args) { calls.push({ args, requests: requests.length }); return {}; } }),
  });
  const requests = [];
  const sdk = new Proxy({}, { get(_, name) { requests.push(String(name)); return undefined; } });
  const workspaceDir = makeTempDir('writer-defaults-guard');
  const opts = { apply: true, workspaceDir, env: 'https://contoso.crm.dynamics.com', sdk, phases: PHASES.filter((p) => p !== 'pages'), preResolvedLanguageCode: 1033 };
  const pair = entriesOver(body, { portsOf: sdkBuild.nodeWriterPorts, defaults: guarded });
  await assert.rejects(pair.runSdkBuild(spec, opts), (error) => error.code === 'sdk-error' && error.phase === 'solution');
  assert.equal(calls.length, 1, 'one guard call for one attempt');
  const [workspace, args] = calls[0].args;
  assert.equal(calls[0].requests, 0, 'before the attempt reads its SDK');
  assert.equal(workspace, workspaceDir, 'over the lease\'s workspace');
  assert.deepEqual(Object.keys(args), ['spec', 'env', 'languageCode', 'phases', 'quarantineAcknowledgment']);
  assert.equal(args.spec, spec);
  assert.equal(args.env, opts.env);
  assert.equal(args.languageCode, 1033);
  assert.equal(args.phases, opts.phases);
  assert.equal(args.quarantineAcknowledgment, undefined);
  assert.ok(made.configuration, 'control: the makers carry the group');

  const { configuration: _, ...unguarded } = defaults;
  const bare = entriesOver(body, { portsOf: sdkBuild.nodeWriterPorts, defaults: Object.freeze(unguarded) });
  requests.length = 0;
  await assert.rejects(bare.runSdkBuild(spec, { ...opts, workspaceDir: makeTempDir('writer-defaults-unguarded') }),
    (error) => error.code === 'PORT_MISSING' && /configuration/.test(error.message));
  assert.deepEqual(requests, [], 'refused before the attempt reads its SDK');
  await bare.runSdkBuild(spec, { sdk: {}, livePlan: false });
});
