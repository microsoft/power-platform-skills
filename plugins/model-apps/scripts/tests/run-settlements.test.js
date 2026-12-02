'use strict'; // @test area=build layer=root kind=behaviour
// The managed settlements a run host without the Node library bindings hands the writer (engine/build/run-settlements.js), driven
// as a build drives them: through the sealed engine entry over the memory composition's writer ports and ITS settlements, against
// the fake workflow service — not through recording doubles, which take whatever they are handed and so cannot miss an argument.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { entriesOver } = require('../../engine/build/entry-pair.js');
const { runSdkBuild: body } = require('../lib/build-writer/entry.js');
const { nodeWriterDefaults } = require('../lib/sdk-build.js');
const { createMemoryWriterPorts } = require('./helpers/memory-writer-ports.js');
const { AS, chain, engineBuild } = require('./helpers/workflow-reclaim-cut.js');

// An engine entry pair whose ports are a fresh memory composition's and whose managed settlements are that composition's own run
// settlements; every other default is the Node composition's.
function memoryEntry() {
  const memory = createMemoryWriterPorts();
  const { managedContract, formSettlement, workflowSettlement } = memory.settlements;
  const defaults = Object.freeze({ ...nodeWriterDefaults, managedContract, formSettlement, workflowSettlement });
  return { memory, entry: () => entriesOver(body, { portsOf: () => memory.ports, defaults }).createEngineEntry() };
}

// The rule and process flow parts hand each settlement the lease's bound runner as its second argument
// (engine/build/writer/business-rules.js, business-process-flows.js): the run settlements must pass it on, or the settlement reads
// a lease that carries no managed lifecycle runner and stops before any write.
for (const kind of ['rule', 'bpf']) {
  const as = AS[kind];
  test(`a declared ${kind} built through the engine entry with the run host's own settlements is created and activated, its group committed`, async () => {
    const { memory, entry } = memoryEntry();
    const r = await engineBuild(as, { entry });
    assert.ifError(r.err && new Error(chain(r.err)));
    assert.equal(r.made.length, 2, `${r.made}`);
    assert.match(r.made[0], as.create);
    assert.match(r.made[1], /^PATCH \/workflows\([0-9a-f-]{36}\)$/);
    assert.ok(r.store.readGroup(as.family, as.key).committed.records.length > 0, 'the settlement committed');
    assert.notEqual(memory.settlements.made(), null, 'the run host\'s own settlement ran');
  });
}

// Every member of every group, generically: each instance the run settlements make is a recorder here, so whatever a member hands
// its settlement is seen as it was handed — every argument, as many as given (a trailing undefined included), and `this` as the part's
// own call of the library export had it (a method of the publisher, else a bare function).
const ENGINE = path.resolve(__dirname, '..', '..', 'engine');
const FACTORIES = [
  ['managed/managed-feature-contract.js', 'createManagedFeatureContract'],
  ['context/workflow-effect-gate.js', 'createWorkflowEffectKit'],
  ['managed/workflow-effect-context.js', 'createWorkflowEffectContext'],
  ['managed/managed-scope-publisher.js', 'managedScopePublisher'],
  ['features/forms/form-layout-reconcile.js', 'createFormLayoutSettlement'],
  ['features/process-flows/workflow-drive.js', 'createWorkflowDrive'],
  ['features/process-flows/rule-settlement.js', 'createRuleSettlement'],
  ['features/process-flows/bpf-settlement.js', 'createBpfSettlement'],
];
test('every run settlement passes every argument on, as many as it was given, and calls its settlement as the part called it', (t) => {
  const { WRITER_DEFAULTS } = require('../../engine/ports/writer.js');
  const { createRunSettlements } = require('../../engine/build/run-settlements.js');
  const calls = [];
  const instances = new Map();
  for (const [file, factory] of FACTORIES) {
    const recorder = new Proxy({}, { get: (_o, name) => (typeof name !== 'string' ? undefined : function recorded(...args) { calls.push({ of: factory, name, self: this, args }); return `${factory}.${name}`; }) });
    instances.set(factory, recorder);
    t.mock.method(require(path.join(ENGINE, file)), factory, () => recorder);
  }
  const memory = createMemoryWriterPorts();
  const s = createRunSettlements({ clock: memory.ports.clock, entropy: memory.ports.entropy, url: memory.ports.url, hash: memory.ports.hash, redact: (x) => x });
  const METHOD = { createManagedTablePublisher: 'managedScopePublisher' };
  const OWNER = { confirmUncertainPublication: 'createManagedFeatureContract', createManagedTablePublisher: 'managedScopePublisher', reconcileDeclaredForm: 'createFormLayoutSettlement', settleDeclaredRule: 'createRuleSettlement', settleDeclaredBpf: 'createBpfSettlement' };
  for (const group of ['managedContract', 'formSettlement', 'workflowSettlement']) {
    assert.deepEqual(Object.keys(s[group]), [...WRITER_DEFAULTS[group]], group);
    for (const name of WRITER_DEFAULTS[group]) {
      const member = s[group][name];
      const from = calls.length;
      assert.equal(member.call({ caller: true }, 'a', 2, undefined), `${OWNER[name]}.${name}`, `${group}.${name}`);
      const got = calls.slice(from);
      assert.equal(got.length, 1, `${group}.${name}: one call`);
      assert.equal(got[0].of, OWNER[name], `${group}.${name}: its own settlement`);
      assert.deepEqual([got[0].args.length, ...got[0].args], [3, 'a', 2, undefined], `${group}.${name}: every argument, as many as handed`);
      assert.equal(got[0].self, METHOD[name] ? instances.get(METHOD[name]) : undefined, `${group}.${name}: called as the part called it`);
    }
  }
});
