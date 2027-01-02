'use strict'; // @test area=gates layer=recorded kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// What a declared business rule and a declared business process flow do to a user's environment, pinned as recorded from the
// code before the two settlements and their shared workflow driver moved into the engine: every request in order (method, path,
// the If-Match it carried and its body), the effect record each write is persisted under and the state it ends in, the result
// or the halt (its code and text down the cause chain) and every wait the client made between retries. Each scenario is one of
// the settlement's decisions: a create and its activation, an unchanged rerun, an edit refused with the conditional-edit switch
// off, the same edit with it on (Draft, body, Active), a lost create answer proved by reading and the rerun after it, a refused
// activation and its rerun, a busy create never sent again, a row of the same name adopted with approval and refused without it;
// then the ones that wait (a throttled read, a lost read of the created row: the client's jitter is fixed, so each wait is exact)
// and the halts the first never reach (identity conflict or unverified, a refused create, drift, an unmanaged shape, a body that
// is not the whole declared one, a stage removed), a Draft-only create and a state-only deactivation.
//
// A changed transcript changes what is sent to a maker's environment, so the record is never regenerated to make this pass: a
// difference is a behaviour change to explain. (WORKFLOW_SETTLEMENT_GOLDEN_RECORD=1 writes it; it was written before the move, and
// the later scenarios were added by recording this file against the code before the move, never against the moved code. Recorded
// once more for one change: the rerun after a create that never landed reads its id absent and sends the same create again.)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createWorkflowWire, ORIGIN } = require('../helpers/workflow-wire.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { openManagedBindings } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { createWorkflowEffectGate } = require('../../../../../../plugins/model-apps/scripts/host/workflow-effect-context.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { createIntentCatalog } = require('../../../../../../plugins/model-apps/engine/contract/creates-catalog.js');
const { BuildHalt } = require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js');
const { RETRY } = require('../../../../../../plugins/model-apps/scripts/host/retry-policy.js');
const { settleDeclaredRule } = require('../../../../../../plugins/model-apps/scripts/host/rule-settlement.js');
const { settleDeclaredBpf } = require('../../../../../../plugins/model-apps/scripts/host/bpf-settlement.js');

const GOLDEN_FILE = path.join(SORTED_TESTS_DIR, 'fixtures', 'workflow-settlement-golden.json');
const APP = 'contoso_app';
const SOL = 'contoso_solution';
const SWITCH = { workflowConditionalEdits: true };
const getToken = () => 'x'.repeat(40);
const managedStop = (phase, label, code, { cause } = {}) => new BuildHalt(`${label}: ${code}`, { phase, code, recoverable: false, retry: RETRY.NEVER, cause });

const RULE = {
  name: 'Hide fax', entity: 'account', reconcile: 'declared',
  conditions: [{ key: 'by-name', field: 'name', operator: 'Equals', value: 'A' }],
  actions: [{ key: 'hide-fax', type: 'SetVisibility', field: 'fax', visible: false }],
};
const FLOW = {
  name: 'Ticket flow', entity: 'account', reconcile: 'declared',
  stages: [
    { key: 'qualify', name: 'Qualify', steps: [{ key: 'name', name: 'Name', field: 'name', required: true }] },
    { key: 'close', name: 'Close', steps: [{ key: 'fax', name: 'Fax', field: 'fax' }] },
  ],
};
const FAMILIES = {
  rule: {
    family: 'rule', key: 'account/Hide fax', declared: RULE, changed: { ...RULE, conditions: [{ ...RULE.conditions[0], value: 'C' }] },
    catalogKind: 'businessRule', create: (e) => /CreateProcessWithWfomJson/.test(e.path),
    settle: (declared, extra) => settleDeclaredRule({ rule: declared, ...extra }),
    // A maker's change to the stored rule (the condition's value), and a stored body the settlement does not manage.
    drift: (row) => { row.wfom = row.wfom.split('"A"').join('"B"'); },
    unsupported: (row) => { row.wfom = row.wfom.split('SetVisibilityStep').join('SetMessageStep'); },
  },
  bpf: {
    family: 'bpf', key: 'account/Ticket flow', declared: FLOW, changed: { ...FLOW, stages: [{ ...FLOW.stages[0], name: 'Qualify now' }, FLOW.stages[1]] },
    catalogKind: 'bpf', create: (e) => e.method === 'POST' && e.path === 'workflows',
    settle: (declared, extra) => settleDeclaredBpf({ flow: declared, ensureMembership: async () => {}, ...extra }),
    drift: (row) => { row.xaml = row.xaml.split('Qualify').join('Qualify later'); },
    unsupported: (row) => { row.xaml = '<Activity />'; },
  },
};
const busy = (statusCode, message) => ({ statusCode, body: { error: { code: '0x80072321', message } }, unapplied: true });
const nameRead = (e) => e.method === 'GET' && e.path === 'workflows' && /\$filter=/.test(e.query);
const rowRead = (e) => e.method === 'GET' && /^workflows\(/.test(e.path);
const onlyRow = (wire) => [...wire.rows.values()][0];
const statePatch = (e) => e.method === 'PATCH' && e.body && typeof e.body === 'object' && 'statecode' in e.body && Object.keys(e.body).length === 2;

// Ids, tokens, hashes and times are minted afresh each run; each distinct one is written as its first-appearance index within
// the scenario, so a transcript says which request names which row without depending on the random value.
function normalizer() {
  const seen = new Map();
  const mark = (kind, v) => {
    const k = `${kind}:${v.toLowerCase()}`;
    if (!seen.has(k)) seen.set(k, `<${kind}${[...seen.keys()].filter((x) => x.startsWith(`${kind}:`)).length + 1}>`);
    return seen.get(k);
  };
  const text = (s) => s
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, (g) => (/^0{8}-/.test(g) && /^[0-]+$/.test(g) ? g : mark('id', g)))
    .replace(/\b[0-9a-f]{64}\b/gi, (h) => mark('sha', h))
    .replace(/\b[0-9a-f]{16,63}\b/gi, (h) => mark('hex', h))
    .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g, '<time>')
    .replace(/\/Date\(\d+\)\//g, '/Date(<ms>)/');
  const value = (v) => JSON.parse(JSON.stringify(v === undefined ? null : v, (_k, x) => (typeof x === 'string' ? text(x) : x)));
  return { text, value };
}

function requestOf(e, n) {
  let body = e.body == null ? null : n.value(e.body);
  // A WFOM or XAML body is long: kept as its normalized digest, so a change of one byte still shows.
  const flat = body == null ? '' : JSON.stringify(body);
  if (flat.length > 400) body = { sha256: crypto.createHash('sha256').update(flat).digest('hex'), length: flat.length };
  const ifMatch = e.headers['If-Match'] || e.headers['if-match'] || null;
  return { line: n.text(`${e.method} ${e.path}${e.query || ''}`), ifMatch, body };
}

function errorOf(err, n) {
  const chain = [];
  for (let e = err; e && chain.length < 8; e = e.cause) chain.push({ name: e.name, code: e.code === undefined ? null : e.code, message: n.text(String(e.message)) });
  return chain;
}

async function processOver(wire, dir, sleeps) {
  const barrier = createPublicationBarrier();
  const store = openManagedBindings({ workspaceDir: dir, environment: ORIGIN, appUniqueName: APP, solutionUniqueName: SOL, barrier });
  const workflowEffectGate = createWorkflowEffectGate({ store });
  const httpClient = createAzHttpClient(ORIGIN, { getToken, request: wire.request, sleep: async (ms) => { sleeps.push(ms); }, random: () => 0.5, workflowEffectGate });
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(path.join(dir, 'sdk')), instanceUrl: ORIGIN, httpClient });
  await sdk.initWorkspace();
  return { barrier, store, sdk, httpClient };
}

// One settlement in a fresh process over `wire` and the workspace `dir`: its requests, waits, outcome and the group's records after it.
async function step(f, wire, dir, n, { declared = f.declared, ...extra } = {}) {
  const sleeps = [];
  const p = await processOver(wire, dir, sleeps);
  const catalog = createIntentCatalog([{ catalogKind: f.catalogKind, key: f.key, scope: { kind: 'table', solution: SOL, table: 'account' }, declaration: declared }]);
  const from = wire.log.length;
  let outcome;
  try {
    outcome = { result: n.value(await f.settle(declared, { ...p, catalog, halt: managedStop, instanceUrl: ORIGIN, ...extra })) };
  } catch (err) {
    outcome = { halt: n.value(errorOf(err, n)) };
  }
  const group = p.store.readGroup(f.family, f.key);
  return {
    requests: wire.log.slice(from).map((e) => requestOf(e, n)),
    sleeps,
    ...outcome,
    effects: n.value(group.effects),
    pending: n.value(group.pending),
    committed: n.value(group.committed),
  };
}

const SCENARIOS = {
  'create then unchanged rerun': async (f, n) => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('wf-golden-');
    return [await step(f, wire, dir, n), await step(f, wire, dir, n)];
  },
  'edit refused with the switch off, then sent with it on': async (f, n) => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('wf-golden-');
    return [await step(f, wire, dir, n), await step(f, wire, dir, n, { declared: f.changed }), await step(f, wire, dir, n, { declared: f.changed, opts: SWITCH })];
  },
  'a lost create answer that landed is proved by reading, then the rerun': async (f, n) => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('wf-golden-');
    wire.script(f.create, { error: 'socket hang up', code: 'ECONNRESET' });
    return [await step(f, wire, dir, n), await step(f, wire, dir, n)];
  },
  'a lost create that never landed; the rerun': async (f, n) => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('wf-golden-');
    wire.script(f.create, { error: 'socket hang up', code: 'ECONNRESET', unapplied: true });
    return [await step(f, wire, dir, n), await step(f, wire, dir, n)];
  },
  'a refused activation, then the rerun': async (f, n) => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('wf-golden-');
    wire.script(statePatch, { statusCode: 400, body: { error: { code: '0x80040203', message: 'invalid' } }, unapplied: true });
    return [await step(f, wire, dir, n), await step(f, wire, dir, n)];
  },
  'a busy answer to a create is never sent again': async (f, n) => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('wf-golden-');
    wire.script(f.create, { statusCode: 503, body: { error: { code: '0x80040216', message: 'busy' } }, unapplied: true });
    return [await step(f, wire, dir, n)];
  },
  'a row of the same name: refused unapproved, adopted with approval': async (f, n) => {
    const wire = createWorkflowWire();
    await step(f, wire, makeTempDir('wf-golden-'), normalizer());
    const dir = makeTempDir('wf-golden-');
    return [await step(f, wire, dir, n), await step(f, wire, dir, n, { approvals: new Set([`${f.family}:${f.key}`]) })];
  },
  // The scenarios below wait, or halt with a text the ones above never reach.
  'a throttled read is waited out and read again': async (f, n) => {
    const wire = createWorkflowWire();
    wire.script(nameRead, busy(429, 'throttled'));
    return [await step(f, wire, makeTempDir('wf-golden-'), n)];
  },
  'a created row the first read does not find': async (f, n) => {
    const wire = createWorkflowWire();
    wire.script((e) => rowRead(e) && wire.log.some(f.create), {
      statusCode: 404, body: { error: { code: '0x80040217', message: 'workflow With Id Does Not Exist' } }, unapplied: true,
    });
    return [await step(f, wire, makeTempDir('wf-golden-'), n)];
  },
  'a lost answer to the first read of a created row': async (f, n) => {
    const wire = createWorkflowWire();
    wire.script((e) => rowRead(e) && wire.log.some(f.create), { error: 'socket hang up', code: 'ECONNRESET' });
    return [await step(f, wire, makeTempDir('wf-golden-'), n)];
  },
  'a lost activation answer, then the rerun': async (f, n) => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('wf-golden-');
    wire.script(statePatch, { error: 'socket hang up', code: 'ECONNRESET' });
    return [await step(f, wire, dir, n), await step(f, wire, dir, n)];
  },
  'a declared shape that is not managed': async (f, n) => {
    const declared = f.family === 'bpf' ? { ...f.declared, stages: 'qualify' } : { ...f.declared, actions: [{ key: 'r', type: 'SetRecommendation', field: 'fax' }] };
    return [await step(f, createWorkflowWire(), makeTempDir('wf-golden-'), n, { declared })];
  },
  'a throttled activation': async (f, n) => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('wf-golden-');
    wire.script(statePatch, busy(429, 'throttled'));
    return [await step(f, wire, dir, n), await step(f, wire, dir, n)];
  },
  'a create refused outright': async (f, n) => {
    const wire = createWorkflowWire();
    wire.script(f.create, { statusCode: 400, body: { error: { code: '0x80040203', message: 'invalid' } }, unapplied: true });
    return [await step(f, wire, makeTempDir('wf-golden-'), n)];
  },
  'two rows of its name': async (f, n) => {
    const wire = createWorkflowWire();
    await step(f, wire, makeTempDir('wf-golden-'), normalizer());
    const row = onlyRow(wire);
    const other = 'abcdefab-cdef-4abc-8def-abcdefabcdef';
    wire.rows.set(other, { ...row, workflowid: other });
    return [await step(f, wire, makeTempDir('wf-golden-'), n, { approvals: new Set([`${f.family}:${f.key}`]) })];
  },
  'the read of its name refused': async (f, n) => {
    const wire = createWorkflowWire();
    wire.script(nameRead, { statusCode: 403, body: { error: { code: '0x80040220', message: 'denied' } }, unapplied: true });
    return [await step(f, wire, makeTempDir('wf-golden-'), n)];
  },
  'a row changed outside the spec': async (f, n) => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('wf-golden-');
    const first = await step(f, wire, dir, n);
    const row = onlyRow(wire);
    f.drift(row);
    row.version += 1;
    return [first, await step(f, wire, dir, n), await step(f, wire, dir, n, { declared: f.changed, opts: SWITCH })];
  },
  'a stored body the settlement does not manage': async (f, n) => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('wf-golden-');
    const first = await step(f, wire, dir, n);
    const row = onlyRow(wire);
    f.unsupported(row);
    row.version += 1;
    return [first, await step(f, wire, dir, n)];
  },
  'adopting a row whose body is not the declared one': async (f, n) => {
    const wire = createWorkflowWire();
    await step(f, wire, makeTempDir('wf-golden-'), normalizer());
    return [await step(f, wire, makeTempDir('wf-golden-'), n, { declared: f.changed, approvals: new Set([`${f.family}:${f.key}`]) })];
  },
  'a stage removed': async (f, n) => {
    if (f.family !== 'bpf') return undefined;
    const wire = createWorkflowWire();
    const dir = makeTempDir('wf-golden-');
    const declared = { ...f.declared, stages: [f.declared.stages[0]] };
    return [await step(f, wire, dir, n), await step(f, wire, dir, n, { declared, opts: SWITCH })];
  },
  'a Draft-only create, then activated': async (f, n) => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('wf-golden-');
    return [await step(f, wire, dir, n, { declared: { ...f.declared, status: 'Draft' } }), await step(f, wire, dir, n, { opts: SWITCH })];
  },
  'a state-only deactivation': async (f, n) => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('wf-golden-');
    const draft = { ...f.declared, status: 'Draft' };
    return [await step(f, wire, dir, n), await step(f, wire, dir, n, { declared: draft }), await step(f, wire, dir, n, { declared: draft, opts: SWITCH })];
  },
};

// The two answers that read text the engine has no host parser for: the completion reservation counts UTF-8 bytes, and the
// availability refusal of a rule create is recognised by the path of the URL it answered (the vectors: process-flow-vectors.js).
const V = require('../../../engine/tests/helpers/process-flow-vectors.js');
const { HTTP_SEND_HISTORY } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
function vectors() {
  const { completionBytesFor } = require('../../../../../../plugins/model-apps/scripts/host/workflow-drive.js');
  const { isAvailabilityRefusal } = require('../../../../../../plugins/model-apps/scripts/host/rule-settlement.js');
  return V.pureAnswers({ completionBytesFor, isAvailabilityRefusal, HTTP_SEND_HISTORY });
}

async function transcript() {
  const out = { vectors: vectors() };
  for (const [family, f] of Object.entries(FAMILIES)) {
    for (const [name, run] of Object.entries(SCENARIOS)) {
      const steps = await run(f, normalizer());
      if (steps !== undefined) out[`${family}: ${name}`] = steps;
    }
  }
  return out;
}

test('every declared rule and process flow decision sends, records and halts exactly as recorded', async () => {
  const actual = await transcript();
  if (process.env.WORKFLOW_SETTLEMENT_GOLDEN_RECORD === '1') {
    fs.writeFileSync(GOLDEN_FILE, `${JSON.stringify(actual, null, 2)}\n`);
    return;
  }
  const golden = JSON.parse(fs.readFileSync(GOLDEN_FILE, 'utf8'));
  assert.deepEqual(Object.keys(actual), Object.keys(golden));
  for (const name of Object.keys(golden)) assert.deepEqual(actual[name], golden[name], name);
});

// The same settlements made from the engine's own factories in a bare-V8 realm (helpers/hosted-realm.js: no Node built-in, no
// Buffer, no URL), handed the engine's own contract and workflow effect members and a url parse from outside
// (helpers/process-flow-hosted.js), against the library bindings on Node over the same in-memory store and scripted SDK
// (helpers/process-flow-vectors.js): the same decisions, SDK calls in order, store calls and halt texts, the pure answers as
// recorded, the factories' call surface (process-flow-vectors.js handInAnswers), and nothing reached outside the realm.
test('the engine settlements in a bare-V8 realm decide, read, record and halt exactly as the library bindings on Node', async () => {
  const { createHostedRealm } = require('../../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../../engine/tests/helpers/realm-copy.js');
  const { nodeUrlFacts } = require('../../../engine/tests/helpers/node-url-facts.js');
  const { createIntentCatalog: nodeCatalog } = require('../../../../../../plugins/model-apps/engine/contract/creates-catalog.js');
  const { createMemoryManagedStore } = require('../../../engine/tests/helpers/memory-managed-store.js');
  const hosted = createHostedRealm({
    entries: {
      drive: 'features/process-flows/workflow-drive.js',
      rule: 'features/process-flows/rule-settlement.js',
      bpf: 'features/process-flows/bpf-settlement.js',
      contract: 'managed/managed-feature-contract.js',
      answers: 'managed/dashboard-create-answers.js',
      effect: 'managed/workflow-effect-context.js',
      kit: 'context/workflow-effect-gate.js',
      facts: 'managed/binding-facts.js',
      sha256: 'support/sha256.js',
      utf8: 'support/utf8.js',
      entropy: 'ports/entropy.js',
      http: 'transport/http-client.js',
      catalog: 'contract/creates-catalog.js',
      compiler: 'ports/compiler.js',
      shape: 'ports/shape.js',
      records: 'ports/records.js',
      reconcile: 'contract/declared-reconcile.js',
      scope: 'context/request-scope.js',
    },
    helpers: { ports: 'hosted-ports.js', store: 'memory-managed-store.js', vectors: 'process-flow-vectors.js', hosted: 'process-flow-hosted.js' },
  });
  const run = createRealmCopy({ realm: hosted.realm }).toHost(hosted.helpers.hosted.hostedAnswers);
  const realm = JSON.parse(JSON.stringify(await run((text, base) => nodeUrlFacts(text, base))));
  const node = JSON.parse(JSON.stringify(await V.settleAnswers({ settleDeclaredRule, settleDeclaredBpf, createIntentCatalog: nodeCatalog, createMemoryManagedStore })));
  const golden = JSON.parse(fs.readFileSync(GOLDEN_FILE, 'utf8'));
  assert.deepStrictEqual(realm.pure, golden.vectors);
  assert.deepStrictEqual(Object.keys(realm.settle), Object.keys(node));
  for (const name of Object.keys(node)) assert.deepStrictEqual(realm.settle[name], node[name], name);
  // The factories' call surface (process-flow-hand-ins.test.js pins Node's answer): the same refusals, reads and receivers.
  assert.deepStrictEqual(realm.handIns, JSON.parse(JSON.stringify(await engineHandIns())));
  assert.deepStrictEqual(hosted.trespass(), []);
});

// The engine's own factories on Node, handed the library's single instances as the bindings at the old paths hand them.
function engineHands(contract = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js')) {
  const factories = {
    createWorkflowDrive: require('../../../../../../plugins/model-apps/engine/features/process-flows/workflow-drive.js').createWorkflowDrive,
    createRuleSettlement: require('../../../../../../plugins/model-apps/engine/features/process-flows/rule-settlement.js').createRuleSettlement,
    createBpfSettlement: require('../../../../../../plugins/model-apps/engine/features/process-flows/bpf-settlement.js').createBpfSettlement,
  };
  const url = { parse: require('../../../../../../plugins/model-apps/scripts/host/contract-host.js').parseUrlFacts };
  return { ...factories, contract, workflowEffect: require('../../../../../../plugins/model-apps/scripts/host/workflow-effect-context.js'), url };
}
const engineHandIns = () => V.handInAnswers(engineHands());

// A contract whose withWorkflowEffect answers once and then nothing: the driver took it once, at its factory, so the create and
// its activation are both sent, exactly as recorded, and the member is never read again.
test('a contract that hands its withWorkflowEffect once still creates and activates exactly as recorded', async () => {
  const golden = JSON.parse(fs.readFileSync(GOLDEN_FILE, 'utf8'));
  const library = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
  for (const [family, f] of Object.entries(FAMILIES)) {
    let reads = 0;
    const contract = { get withWorkflowEffect() { reads += 1; return reads === 1 ? library.withWorkflowEffect : null; }, runManagedFeature: library.runManagedFeature };
    const S = engineHands(contract);
    const drive = S.createWorkflowDrive(S);
    const settlement = family === 'rule'
      ? S.createRuleSettlement({ ...S, contract: library, drive }).settleDeclaredRule
      : S.createBpfSettlement({ ...S, contract: library, drive }).settleDeclaredBpf;
    const engine = { ...f, settle: (declared, extra) => settlement({ ...(family === 'rule' ? { rule: declared } : { flow: declared, ensureMembership: async () => {} }), ...extra }) };
    const wire = createWorkflowWire();
    const sent = await step(engine, wire, makeTempDir('wf-golden-'), normalizer());
    assert.deepEqual(JSON.parse(JSON.stringify(sent)), golden[`${family}: create then unchanged rerun`][0], family);
    assert.ok(wire.log.some(f.create) && wire.log.some(statePatch), `${family}: the create and its activation were sent`);
    assert.equal(reads, 1, family);
  }
});