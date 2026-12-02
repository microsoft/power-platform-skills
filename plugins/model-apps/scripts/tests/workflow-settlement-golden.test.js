'use strict'; // @test area=gates layer=recorded kind=golden
// What a declared business rule and a declared business process flow do to a user's environment, pinned as recorded from the
// code before the two settlements and their shared workflow driver moved into the engine: every request in order (method, path,
// the If-Match it carried and its body), the effect record each write is persisted under and the state it ends in, the result
// or the halt (its code and text down the cause chain) and every wait the client made between retries. Each scenario is one of
// the settlement's decisions: a create and its activation, an unchanged rerun, an edit refused with the conditional-edit switch
// off, the same edit with it on (Draft, body, Active), a lost create answer proved by reading and the rerun after it, a refused
// activation and its rerun, a busy create never sent again, a row of the same name adopted with approval and refused without it.
//
// A changed transcript changes what is sent to a maker's environment, so the record is never regenerated to make this pass: a
// difference is a behaviour change to explain. (WORKFLOW_SETTLEMENT_GOLDEN_RECORD=1 writes it; it was written once, before the move.)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { createWorkflowWire, ORIGIN } = require('./helpers/workflow-wire.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../lib/sdk-bundle.js');
const { createAzHttpClient } = require('../lib/sdk-http-client.js');
const { openManagedBindings } = require('../lib/managed-bindings.js');
const { createWorkflowEffectGate } = require('../lib/workflow-effect-context.js');
const { createPublicationBarrier } = require('../lib/publication-barrier.js');
const { createIntentCatalog } = require('../../engine/contract/creates-catalog.js');
const { BuildHalt } = require('../lib/entity-provision.js');
const { RETRY } = require('../lib/retry-policy.js');
const { settleDeclaredRule } = require('../lib/rule-settlement.js');
const { settleDeclaredBpf } = require('../lib/bpf-settlement.js');

const GOLDEN_FILE = path.join(__dirname, 'fixtures', 'workflow-settlement-golden.json');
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
  },
  bpf: {
    family: 'bpf', key: 'account/Ticket flow', declared: FLOW, changed: { ...FLOW, stages: [{ ...FLOW.stages[0], name: 'Qualify now' }, FLOW.stages[1]] },
    catalogKind: 'bpf', create: (e) => e.method === 'POST' && e.path === 'workflows',
    settle: (declared, extra) => settleDeclaredBpf({ flow: declared, ensureMembership: async () => {}, ...extra }),
  },
};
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
  const httpClient = createAzHttpClient(ORIGIN, { getToken, request: wire.request, sleep: async (ms) => { sleeps.push(ms); }, workflowEffectGate });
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
};

// The two answers that read text the engine has no host parser for: the completion reservation counts UTF-8 bytes, and the
// availability refusal of a rule create is recognised by the path of the URL it answered (the vectors: process-flow-vectors.js).
const V = require('../../engine/tests/helpers/process-flow-vectors.js');
const { HTTP_SEND_HISTORY } = require('../lib/sdk-http-client.js');
function vectors() {
  const { completionBytesFor } = require('../lib/workflow-drive.js');
  const { isAvailabilityRefusal } = require('../lib/rule-settlement.js');
  return V.pureAnswers({ completionBytesFor, isAvailabilityRefusal, HTTP_SEND_HISTORY });
}

async function transcript() {
  const out = { vectors: vectors() };
  for (const [family, f] of Object.entries(FAMILIES)) {
    for (const [name, run] of Object.entries(SCENARIOS)) out[`${family}: ${name}`] = await run(f, normalizer());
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
// recorded, and nothing reached outside the realm.
test('the engine settlements in a bare-V8 realm decide, read, record and halt exactly as the library bindings on Node', async () => {
  const { createHostedRealm } = require('../../engine/tests/helpers/hosted-realm.js');
  const { createRealmCopy } = require('../../engine/tests/helpers/realm-copy.js');
  const { nodeUrlFacts } = require('../../engine/tests/helpers/node-url-facts.js');
  const { createIntentCatalog: nodeCatalog } = require('../../engine/contract/creates-catalog.js');
  const { createMemoryManagedStore } = require('../../engine/tests/helpers/memory-managed-store.js');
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
  assert.deepStrictEqual(hosted.trespass(), []);
});
