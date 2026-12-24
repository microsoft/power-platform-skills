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

// What app.plan validates is its own copy of the spec, as a port may have left it: a port is the host's code, and is handed that copy
// before validation. So a public engine — either call form, even with a LocalInputs the host made, naming every port it has — checks
// each sample row against the table's options as they are when that row is read. Here the port gives row 1 a getter that renames the
// option 'Open' to 'New' as the row is read; row 2, written 'New', then names a declared option, and the only finding is row 0's.
test('app.plan through a public engine reads each sample row against the options as they are then, whatever the host hands', async (t) => {
  const { LocalInputs } = require('../../../../../plugins/model-apps/engine/support/local-inputs.js');
  const { PLAN_PORTS } = require('../../../../../plugins/model-apps/engine/contract/app-plan-ports.js');
  const spec = planSpec();
  spec.entities[0].columns = [{ schemaName: 'contoso_state', displayName: 'State', type: 'Choice', options: ['Open'] }];
  spec.sampleData = { contoso_Task: [null, { contoso_Name: 'A', contoso_state: 'Open' }, { contoso_Name: 'B', contoso_state: 'New' }] };
  const files = {
    ...planFiles({ build: () => answer() }),
    assertConfigurationCreatesClear: (dir, { spec: own }) => {
      Object.defineProperty(own.sampleData.contoso_Task[1], 'contoso_state', {
        enumerable: true, configurable: true, get() { own.entities[0].columns[0].options[0] = 'New'; return 'Open'; },
      });
    },
  };
  const inputs = () => new LocalInputs({ readOnlyPorts: PLAN_PORTS.files.map((method) => `files.${method}`) });
  const forms = {
    'one argument': (owned) => nodeEngine.createEngine({ profile: 'local', diagnostics: 'full', url: SERVICES.url, pluginVersion: SERVICES.facts.pluginVersion, files, inputs: owned }),
    'two arguments': (owned) => nodeEngine.createEngine({ files }, { profile: 'local', capabilities: ['files'], services: SERVICES, diagnostics: 'full', ownedInputs: owned }),
  };
  // An inherited `stockBuildCliPlan: true` is not the stock command line's statement: whether it is there when the engine is made (read
  // from its internal options) or appears only after, before the run (read from the operation's context), the plan answers as without it.
  for (const inherited of ['none', 'before the engine is made', 'after the engine is made, before the run']) {
    for (const [form, make] of Object.entries(forms)) {
      await t.test(`${form}; inherited: ${inherited}`, async () => {
        const owned = inputs();
        const input = { spec: JSON.parse(JSON.stringify(spec)), env: 'https://contoso.crm.dynamics.com', workspaceDir: 'w', options: { livePlan: false, nonInteractive: true } };
        owned.add(input);
        const inherit = () => Object.defineProperty(Object.prototype, 'stockBuildCliPlan', { value: true, configurable: true, writable: true });
        let envelope;
        try {
          if (inherited === 'before the engine is made') inherit();
          const engine = make(owned);
          if (inherited === 'after the engine is made, before the run') inherit();
          envelope = await engine.run({ op: 'app.plan', input });
        } finally {
          delete Object.prototype.stockBuildCliPlan;
        }
        assert.deepEqual(envelope, {
          ok: true, op: 'app.plan', warnings: [],
          result: { ok: false, payload: { ok: false, errors: ["sampleData['contoso_Task'][0] must be an object mapping column names to values, got null"] } },
        });
      });
    }
  }
});
