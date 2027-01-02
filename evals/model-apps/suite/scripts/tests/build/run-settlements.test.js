'use strict'; // @test area=build layer=root kind=behaviour
// The managed settlements a run host without the Node library bindings hands the writer (engine/build/run-settlements.js), driven
// as a build drives them: through the sealed engine entry over the memory composition's writer ports and ITS settlements, against
// the fake workflow service — not through recording doubles, which take whatever they are handed and so cannot miss an argument.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { entriesOver } = require('../../../../../../plugins/model-apps/engine/build/entry-pair.js');
const { runSdkBuild: body } = require('../../../../../../plugins/model-apps/engine/build/writer/entry.js');
const { nodeWriterDefaults } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { createMemoryWriterPorts } = require('../helpers/memory-writer-ports.js');
const { AS, chain, engineBuild } = require('../helpers/workflow-reclaim-cut.js');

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
const ENGINE = path.resolve(PLUGIN_ROOT, 'engine');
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
  const { WRITER_DEFAULTS } = require('../../../../../../plugins/model-apps/engine/ports/writer.js');
  const { createRunSettlements } = require('../../../../../../plugins/model-apps/engine/build/run-settlements.js');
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

// The run settlements take no async context: every send observer's receipts and the run host's workflow effect get the one
// run-scope-gates.js NO_AMBIENT_SLOT, as the Node host hands it (host/managed-feature-contract.js receiptStore,
// host/workflow-effect-context.js). So an ambient enter refuses unsent (RUN_SCOPE_MISSING), and a run carries its receipt and its
// effect on its requests — no observer can read another's receipt and no run host another's effect, in one run host or two.
const { createHash } = require('node:crypto');
const { canonicalJson } = require('../../../../../../plugins/model-apps/engine/contract/declared-reconcile.js');
function runHost() {
  const memory = createMemoryWriterPorts();
  return createRunSettlements({ clock: memory.ports.clock, entropy: memory.ports.entropy, url: memory.ports.url, hash: memory.ports.hash, redact: (x) => x });
}
const { createRunSettlements } = require('../../../../../../plugins/model-apps/engine/build/run-settlements.js');
async function madeOf(s) {
  try { await s.formSettlement.reconcileDeclaredForm({}); } catch { /* not a settlement's arguments: only the instances are wanted */ }
  return s.made();
}
const ROOT = '0b7c5c1e-2d3f-4a5b-8c6d-7e8f9a0b1c2d';
const BODY = { formid: ROOT, name: 'A dashboard' };
const CREATE = { method: 'POST', url: 'https://contoso.crm.dynamics.com/api/data/v9.2/systemforms', headers: { 'content-type': 'application/json' }, body: JSON.stringify(BODY) };
const ANSWERED = { statusCode: 204, headers: { 'OData-EntityId': `https://contoso.crm.dynamics.com/api/data/v9.2/systemforms(${ROOT})` }, body: '' };
function receiptOf(token, notes) {
  const store = {
    noteDashboardCreateDispatch: (t) => { notes.push(['dispatch', t]); return { dispatchToken: `d-${t}` }; },
    noteDashboardCreateAnswer: (t) => { notes.push(['answer', t]); },
    noteAttemptDispatch() {},
    noteAttemptNotStarted() {},
  };
  return { store, token, sendEpoch: 1, rootId: ROOT, bodySha256: createHash('sha256').update(canonicalJson(BODY)).digest('hex') };
}

test('a second send observer never reads the first one\'s create receipt: in one run host, and across two', async () => {
  const { NO_AMBIENT_SLOT } = require('../../../../../../plugins/model-apps/engine/context/run-scope-gates.js');
  for (const [what, hosts] of [['one run host', (h) => [h, h]], ['two run hosts', (h) => [h, runHost()]]]) {
    const [one, other] = hosts(runHost());
    const a = (await madeOf(one)).contract.createAttemptSendObserver();
    const b = (await madeOf(other)).contract.createAttemptSendObserver();
    a.wrap(async () => ANSWERED);
    const sendB = b.wrap(async () => ANSWERED);
    const notes = [];
    let pushed = 0;
    await assert.rejects(async () => a.withDashboardCreateReceipt(receiptOf('A', notes), () => { pushed += 1; return sendB({ ...CREATE }); }), { code: 'RUN_SCOPE_MISSING' }, what);
    assert.equal(pushed, 0, `${what}: the ambient enter refuses before its push`);
    assert.deepEqual(notes, [], `${what}: B's create is not recorded against A's receipt`);
    assert.equal(NO_AMBIENT_SLOT.read(), undefined);
  }
});

test('a run host never reads another\'s workflow effect', async () => {
  const one = (await madeOf(runHost())).workflowEffectContext;
  const other = (await madeOf(runHost())).workflowEffectContext;
  await assert.rejects(async () => one.runWithWorkflowEffect({ token: 'A', request: {} }, async () => 'ran'), { code: 'RUN_SCOPE_MISSING' });
  assert.equal(one.currentWorkflowEffect(), null);
  assert.equal(other.currentWorkflowEffect(), null);
});
// The run settlements take their ports once, as every engine factory does (engine/support/required-ports.js takePorts): a port missing,
// or a getter that throws, is refused by name before anything is made; the contract's wait is the clock port's sleep, called as the
// port declares it (engine/ports/clock.js: `sleep(ms, { cancel })`), so a settle wait waits on the run's own clock.
function hostOf(memory, over = {}) {
  return { clock: memory.ports.clock, entropy: memory.ports.entropy, url: memory.ports.url, hash: memory.ports.hash, redact: (x) => x, ...over };
}
test('a settle wait waits on the run\'s own clock: the memory clock until it is advanced, the Node clock until its time has passed', async () => {
  const memory = createMemoryWriterPorts();
  const { contract } = await madeOf(createRunSettlements(hostOf(memory)));
  let done = false;
  const waited = contract.settleSleep(undefined)(40).then((v) => { done = true; return v; });
  await new Promise((r) => setImmediate(r));
  assert.equal(done, false, 'pending before the clock is advanced');
  memory.time.advance(40);
  assert.equal(await waited, undefined);
  const { createNodeClock } = require('../../../../../../plugins/model-apps/scripts/host/node/clock.js');
  const node = (await madeOf(createRunSettlements(hostOf(memory, { clock: createNodeClock() })))).contract;
  const from = Date.now();
  assert.equal(await node.settleSleep(undefined)(30), undefined);
  assert.ok(Date.now() - from >= 25, 'the Node clock waited');
});

test('the run settlements read each port once, and refuse a missing or throwing one by name, before anything is made', async () => {
  const memory = createMemoryWriterPorts();
  let reads = 0;
  const clock = { get sleep() { reads += 1; if (reads > 1) return undefined; return memory.ports.clock.sleep; } };
  const once = createRunSettlements(hostOf(memory, { clock }));
  const { contract } = await madeOf(once);
  const waited = contract.settleSleep(undefined)(5);
  memory.time.advance(5);
  assert.equal(await waited, undefined, 'the sleep taken at the start is the one called');
  assert.equal(reads, 1);
  const throwing = { get sleep() { throw new Error('gone'); } };
  for (const [over, ports] of [[{ clock: throwing }, ['clock.sleep']], [{ hash: {}, redact: undefined }, ['hash.sha256Hex', 'redact']]]) {
    assert.throws(() => createRunSettlements(hostOf(memory, over)), (err) => err instanceof TypeError && err.code === 'PORT_MISSING' && JSON.stringify(err.ports) === JSON.stringify(ports), JSON.stringify(ports));
  }
});

test('the effect kit decodes a request body\'s bytes from any realm as text', async (t) => {
  const vm = require('node:vm');
  let decodeText;
  const real = require('../../../../../../plugins/model-apps/engine/context/workflow-effect-gate.js').createWorkflowEffectKit;
  t.mock.method(require('../../../../../../plugins/model-apps/engine/context/workflow-effect-gate.js'), 'createWorkflowEffectKit', (host) => { decodeText = host.decodeText; return real(host); });
  await madeOf(createRunSettlements(hostOf(createMemoryWriterPorts())));
  assert.equal(decodeText(vm.runInNewContext('new Uint8Array([104, 105])')), 'hi');
  assert.equal(decodeText(new Uint8Array([104, 105])), 'hi');
  assert.equal(decodeText('{"a":1}'), '{"a":1}');
});

// A run host's transport screens its workflow writes with the gates of the run settlements' ONE kit (`effectGates`,
// engine/transport/run-transport.js), so that kit answers as each transport's own kit answered: a text as it came, no body as no
// text, bytes of any realm as their text and any other value refused (SUPPORT_NOT_BYTES), and a request's path by its pathname
// alone, which is the same whatever origin a relative one is read against.
test('the one effect kit answers as a run transport\'s own kit did: its text, its bytes, no body, any other value refused, and a path by its pathname', async (t) => {
  const vm = require('node:vm');
  const host = {};
  const real = require('../../../../../../plugins/model-apps/engine/context/workflow-effect-gate.js').createWorkflowEffectKit;
  t.mock.method(require('../../../../../../plugins/model-apps/engine/context/workflow-effect-gate.js'), 'createWorkflowEffectKit', (h) => { Object.assign(host, h); return real(h); });
  const memory = createMemoryWriterPorts();
  await madeOf(createRunSettlements(hostOf(memory)));
  assert.equal(host.decodeText(null), '');
  assert.equal(host.decodeText(undefined), '');
  assert.equal(host.decodeText(''), '');
  assert.equal(host.decodeText(vm.runInNewContext('new Uint8Array([104, 105])')), 'hi');
  for (const odd of [{}, new ArrayBuffer(2), 7, true]) {
    assert.throws(() => host.decodeText(odd), { code: 'SUPPORT_NOT_BYTES' }, Object.prototype.toString.call(odd));
  }
  for (const text of ['https://example.crm.dynamics.com/api/data/v9.2/workflows(1)?$select=name', '/api/data/v9.2/$batch', 'workflows', '//other.host/api/data/v9.2/workflows', 'http://[bad']) {
    const facts = memory.ports.url.parse(text, 'https://example.crm.dynamics.com');
    assert.equal(host.pathnameOf(text), facts ? facts.pathname : null, text);
  }
});

test('a run host\'s effect gates make its one kit and effect context at their first gate, and the settlements made after share them', async (t) => {
  const counts = { createWorkflowEffectKit: 0, createWorkflowEffectContext: 0 };
  for (const [file, factory] of [['context/workflow-effect-gate.js', 'createWorkflowEffectKit'], ['managed/workflow-effect-context.js', 'createWorkflowEffectContext']]) {
    const real = require(path.join(ENGINE, file))[factory];
    t.mock.method(require(path.join(ENGINE, file)), factory, (...args) => { counts[factory] += 1; return real(...args); });
  }
  const s = createRunSettlements(hostOf(createMemoryWriterPorts()));
  assert.ok(Object.isFrozen(s.effectGates));
  assert.deepEqual(Object.keys(s.effectGates), ['createRunWorkflowEffectGate']);
  assert.deepEqual(Object.values(counts), [0, 0], 'nothing is made before a gate is asked for');
  const store = { snapshot: () => ({ envelope: { workflowEffects: [], attempts: [] } }) };
  const gate = s.effectGates.createRunWorkflowEffectGate({ store });
  assert.equal(gate.screen({ method: 'PATCH', url: 'https://contoso.crm.dynamics.com/api/data/v9.2/accounts(1)', body: '{}' }), null);
  s.effectGates.createRunWorkflowEffectGate({ store });
  assert.deepEqual(Object.values(counts), [1, 1], 'one kit and one context for every gate');
  assert.equal(s.made(), null, 'the contract is still unmade');
  assert.notEqual(await madeOf(s), null);
  assert.deepEqual(Object.values(counts), [1, 1], 'the settlements made after share them');
});