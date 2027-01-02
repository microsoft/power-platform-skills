'use strict'; // @test area=gates layer=root kind=behaviour
// How a declared business rule's or process flow's workflow writes are sent on today's route (host/workflow-drive.js
// sendOnce), through the REAL vendored SDK, the plugin's REAL HTTP client and the ambient workflow-effect gate, over an
// in-memory workflow table: a write first proposed in this run is recorded and opened by the shared contract
// (managed-feature-contract.js withWorkflowEffect); a write a stored record says never left is opened under that very record
// (workflow-effect-context.js withWorkflowEffectView), never recorded again; a write that may have left is proved by
// reading. Each write is prepared once and dispatched once; nothing is prepared or sent again for a resumed or an unknown
// one. A body write of an existing row is reached only with the conditional-edit switch, which no command turns on.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

// The driver and the shared contract take `withWorkflowEffectView` from the module when they load, so it is observed here,
// before either is loaded. The contract opens a fresh record synchronously, so an open made while it runs is its own.
const events = [];
const context = require('../../../../../../plugins/model-apps/scripts/host/workflow-effect-context.js');
const ambientOpen = context.withWorkflowEffectView;
let inContract = 0;
const opened = [];
context.withWorkflowEffectView = (record, fn) => {
  opened.push(record);
  if (!inContract) events.push(`stored ${record.effect}`);
  return ambientOpen(record, fn);
};
const contract = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const freshOpen = contract.withWorkflowEffect;
contract.withWorkflowEffect = (o, fn) => {
  events.push(`fresh${o.ops ? '-port' : ''} ${o.effect.effect}`);
  inContract += 1;
  try { return freshOpen(o, fn); } finally { inContract -= 1; }
};

const { makeTempDir } = require('../helpers/temp-dirs.js');
const { carryToViews } = require('../helpers/sdk-views.js');
const { createWorkflowWire, ORIGIN } = require('../helpers/workflow-wire.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { openManagedBindings } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { createIntentCatalog } = require('../../../../../../plugins/model-apps/engine/contract/creates-catalog.js');
const { BuildHalt } = require('../../../../../../plugins/model-apps/scripts/host/entity-provision.js');
const { RETRY } = require('../../../../../../plugins/model-apps/scripts/host/retry-policy.js');
const { settleDeclaredRule } = require('../../../../../../plugins/model-apps/scripts/host/rule-settlement.js');
const { settleDeclaredBpf } = require('../../../../../../plugins/model-apps/scripts/host/bpf-settlement.js');
const { createWorkflowDriver } = require('../../../../../../plugins/model-apps/scripts/host/workflow-drive.js');

const RULE = {
  name: 'Hide fax', entity: 'account', reconcile: 'declared',
  conditions: [{ key: 'by-name', field: 'name', operator: 'Equals', value: 'A' }],
  actions: [{ key: 'hide-fax', type: 'SetVisibility', field: 'fax', visible: false }],
};
const FLOW = {
  name: 'Ticket flow', entity: 'account', reconcile: 'declared',
  stages: [{ key: 'qualify', name: 'Qualify', steps: [{ key: 'name', name: 'Name', field: 'name', required: true }] }],
};
const AS = {
  rule: { family: 'rule', key: 'account/Hide fax', settle: settleDeclaredRule, input: (d) => ({ rule: d }), catalog: 'businessRule', declaration: RULE },
  bpf: { family: 'bpf', key: 'account/Ticket flow', settle: settleDeclaredBpf, input: (d) => ({ flow: d }), catalog: 'bpf', declaration: FLOW },
};
const managedStop = (phase, label, code, { cause } = {}) => new BuildHalt(`${label}: ${code}`, { phase, code, recoverable: false, retry: RETRY.NEVER, cause });

// One build process over the shared wire and workspace. Each prepare and each dispatch of a write is an event, beside the
// opens above: `prepare` (the SDK's preparePush), `push` (its pushPrepared), `patch` (the conditional state write through
// the client the settlement is handed). `failLocally`: the first push throws on this side before any request leaves.
// `port`: the settlement is handed a workflow port's effect (ambientPort below) and opens every write through it.
async function settle(as, wire, dir, { failLocally = false, approvals, port = false, drop, declaration = as.declaration, opts } = {}) {
  const barrier = createPublicationBarrier();
  const store = openManagedBindings({ workspaceDir: dir, environment: ORIGIN, appUniqueName: 'contoso_app', solutionUniqueName: 'contoso_solution', barrier });
  const httpClient = createAzHttpClient(ORIGIN, { getToken: () => 'x'.repeat(40), request: wire.request, sleep: async () => {}, workflowEffectGate: context.createWorkflowEffectGate({ store }) });
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(path.join(dir, 'sdk')), instanceUrl: ORIGIN, httpClient });
  await sdk.initWorkspace();
  let failed = !failLocally;
  // The writes leave through the views the settlement is handed, so the SDK and every view of it are observed alike.
  carryToViews(sdk, (target) => {
    const prepare = target.preparePush.bind(target);
    target.preparePush = (...a) => { events.push('prepare'); return prepare(...a); };
    const push = target.pushPrepared.bind(target);
    target.pushPrepared = async (...a) => {
      events.push('push');
      if (!failed) { failed = true; throw Object.assign(new Error('the prepared request could not be built'), { code: 'LOCAL_SEND_FAILED' }); }
      return push(...a);
    };
  });
  const stateClient = { get: (...a) => httpClient.get(...a), patch: (...a) => { events.push('patch'); return httpClient.patch(...a); } };
  const viaPort = port ? ambientPort(sdk, httpClient, drop) : null;
  const catalog = createIntentCatalog([{ catalogKind: as.catalog, key: as.key, scope: { kind: 'table', solution: 'contoso_solution', table: 'account' }, declaration }]);
  events.length = 0;
  opened.length = 0;
  const from = wire.log.length;
  try {
    const result = await as.settle({ ...as.input(declaration), sdk, store, barrier, catalog, halt: managedStop, httpClient: stateClient, instanceUrl: ORIGIN, ...(approvals ? { approvals } : {}), ...(opts ? { opts } : {}), ...(viaPort ? { workflowEffect: viaPort.effect } : {}) }, viaPort ? ownRunner(store, barrier, viaPort.effect) : undefined);
    return { result, store, events: [...events], opened: [...opened], from, touched: viaPort && viaPort.touched };
  } catch (error) {
    return { error, store, events: [...events], opened: [...opened], from, touched: viaPort && viaPort.touched };
  }
}
// A port's writes run on a runner: this one runs the real lifecycle on the settlement's own store and barrier, and hands its
// apply a facet over that store and the port's effect, so the port's mechanics are seen alone (the lease's bound runner, whose
// facet is keyed to its claim, is covered by workflow-engine-build.test.js).
const FACET = ['readGroup', 'noteSaved', 'recordWorkflowEffect', 'recordFulfilledEffect', 'confirmEffect', 'noteEffectOutcome'];
const ownRunner = (store, barrier, effect) => (feature) => contract.runManagedFeature({
  ...feature, store, barrier,
  apply: (arg) => feature.apply(arg, Object.freeze({ store: Object.freeze(Object.fromEntries(FACET.map((m) => [m, store[m].bind(store)]))), effect })),
});
const writeLines = (wire, from) => wire.lines(from).filter((l) => !l.startsWith('GET'));

for (const kind of ['rule', 'bpf']) {
  const as = AS[kind];
  test(`a new declared ${kind}: its create and its activation are each recorded fresh, prepared once and dispatched once`, async () => {
    const wire = createWorkflowWire();
    const out = await settle(as, wire, makeTempDir('wf-effect-route-'));
    assert.ifError(out.error);
    assert.deepEqual(out.events, ['prepare', 'fresh create', 'push', 'fresh state', 'patch']);
    assert.equal(writeLines(wire, out.from).length, 2, 'two writes left: the create and the activation');
  });

  test(`a declared ${kind} whose create never left: the next run sends it under its stored record, once, from one prepare`, async () => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('wf-effect-route-');
    const first = await settle(as, wire, dir, { failLocally: true });
    assert.ok(first.error, 'the first run stops');
    assert.deepEqual(first.events, ['prepare', 'fresh create', 'push']);
    const [unsent] = first.store.readGroup(as.family, as.key).effects;
    assert.deepEqual([unsent.effect, unsent.state], ['create', 'definitely-unsent']);
    const again = await settle(as, wire, dir);
    assert.ifError(again.error);
    assert.deepEqual(again.events, ['prepare', 'stored create', 'push', 'fresh state', 'patch']);
    assert.equal(again.opened[0].token, unsent.token, 'opened under the record the first run stored, not a new one');
    assert.deepEqual(writeLines(wire, first.from).filter((l) => l.startsWith('POST')).length, 1, 'the create left once over both runs');
  });

  test(`a declared ${kind} whose create answer was lost: the next run proves it by reading; it is not prepared, opened or sent again`, async () => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('wf-effect-route-');
    wire.script((e) => e.method === 'POST', { error: 'socket hang up', code: 'ECONNRESET' });
    const first = await settle(as, wire, dir);
    assert.deepEqual(first.events.slice(0, 3), ['prepare', 'fresh create', 'push']);
    const creates = () => wire.log.filter((e) => e.method === 'POST').length;
    const sentBefore = creates();
    assert.equal(sentBefore, 1);
    // A create no answer acknowledged is bound only with the adoption approval; the read finds it, nothing re-sends it.
    const again = await settle(as, wire, dir, { approvals: new Set([`${as.family}:${as.key}`]) });
    assert.ifError(again.error);
    assert.equal(again.events.filter((e) => e === 'prepare' || e.endsWith('create') || e === 'push').length, 0, `${again.events}`);
    assert.equal(creates(), sentBefore, 'the create is not sent again');
  });
}

// A stored activation whose conditional write was refused (412) waits unsent under its record: the same record is opened
// again, once. One that may have left (its answer lost) is proved by reading: no open, no dispatch.
test('the driver: a definitely-unsent state record is dispatched again under that record, once; an unknown one is only read', async () => {
  const { createManagedWire, sdkOver } = require('../helpers/managed-wire.js');
  const ROW = '33333333-3333-4333-8333-33333333333a';
  for (const [name, answer, expected] of [
    ['refused 412', { statusCode: 412, body: { error: { message: 'stale' } }, unapplied: true }, ['fresh state', 'write', 'stored state', 'write']],
    ['answer lost', { error: 'socket hang up', code: 'ECONNRESET' }, ['fresh state', 'write']],
  ]) {
    const wire = createManagedWire();
    wire.workflows.set(ROW, { workflowid: ROW, statecode: 0, statuscode: 1 });
    const answerOf = wire.request;
    wire.request = async (req) => {
      const out = await answerOf(req);
      if (req.method === 'GET' && new URL(req.url).pathname.endsWith('/workflows')) {
        return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value: [...wire.workflows.values()] }) };
      }
      return out;
    };
    wire.script((e) => e.method === 'PATCH', answer);
    const store = openManagedBindings({ workspaceDir: path.join(makeTempDir('wf-effect-route-'), 'ws'), environment: ORIGIN, appUniqueName: 'contoso_app', solutionUniqueName: 'contoso_solution' });
    const { sdk, httpClient } = await sdkOver(wire, { workspaceDir: path.join(makeTempDir('wf-effect-route-'), 'sdk'), workflowEffectGate: context.createWorkflowEffectGate({ store }) });
    const token = store.prepareAttempt({ family: 'rule', key: 'account/hide', baseGeneration: null, root: { kind: 'business-rule', key: 'account/hide', id: ROW }, knownScopes: [], declarationSha256: 'e'.repeat(64) });
    store.markSending(token, { proofVersion: 1, proofSchema: 'rule-v1', rootId: ROW, baseProofSha256: null, sentProjectionSha256: 'b'.repeat(64), preservationSha256: 'c'.repeat(64), baseObservation: null, children: [] });
    const writer = { get: (...a) => httpClient.get(...a), patch: (...a) => { events.push('write'); return httpClient.patch(...a); } };
    const drive = () => createWorkflowDriver({ store, sdk, httpClient: writer, instanceUrl: ORIGIN, family: 'rule', key: 'account/hide', label: 'Hide', noun: 'rule', driftCode: 'rule-drift', conditionalEdits: true })
      .driveState(token, ROW, 'Active', 'W/"1"', { conditional: true, observed: 'Draft' }).then(() => null, (e) => e);
    events.length = 0;
    await drive();
    const [first] = store.readGroup('rule', 'account/hide').effects;
    await drive();
    assert.deepEqual(events, expected, name);
    assert.equal(store.readGroup('rule', 'account/hide').effects.length, 1, `${name}: one record for the one write`);
    if (name === 'refused 412') assert.equal(opened[opened.length - 1].token, first.token, `${name}: the stored record itself`);
    assert.equal(wire.log.filter((e) => e.method === 'PATCH').length, expected.filter((e) => e === 'write').length, `${name}: what left`);
  }
});

// A body write of an existing row (the paired body update of an edit) is reached only with the conditional-edit switch,
// which no command sets (host/sdk-build.js hands the settlements `opts: {}`): with it off, the driver refuses before any
// record or open; with it on, the body is recorded fresh and dispatched once.
test('the driver: a body write is refused before any record or open with the edit switch off, and opened fresh once with it on', async () => {
  const { createManagedWire, sdkOver } = require('../helpers/managed-wire.js');
  const ROW = '44444444-4444-4444-8444-44444444444a';
  for (const conditionalEdits of [false, true]) {
    const wire = createManagedWire();
    const store = openManagedBindings({ workspaceDir: path.join(makeTempDir('wf-effect-route-'), 'ws'), environment: ORIGIN, appUniqueName: 'contoso_app', solutionUniqueName: 'contoso_solution' });
    const { sdk } = await sdkOver(wire, { workspaceDir: path.join(makeTempDir('wf-effect-route-'), 'sdk'), workflowEffectGate: context.createWorkflowEffectGate({ store }) });
    const token = store.prepareAttempt({ family: 'rule', key: 'account/edit', baseGeneration: null, root: { kind: 'business-rule', key: 'account/edit', id: ROW }, knownScopes: [], declarationSha256: 'e'.repeat(64) });
    store.markSending(token, { proofVersion: 1, proofSchema: 'rule-v1', rootId: ROW, baseProofSha256: null, sentProjectionSha256: 'b'.repeat(64), preservationSha256: 'c'.repeat(64), baseObservation: null, children: [] });
    const driver = createWorkflowDriver({ store, sdk, family: 'rule', key: 'account/edit', label: 'Edit', noun: 'rule', driftCode: 'rule-drift', conditionalEdits });
    events.length = 0;
    let dispatched = 0;
    const out = await driver.sendOnce(token, null, {
      rowId: ROW, effect: 'body', request: { method: 'POST', shape: 'rule-update' }, desiredSha256: 'd'.repeat(64), desiredState: null, expectedVersion: 'W/"1"',
    }, async () => { dispatched += 1; return { saved: true }; }).then(() => 'sent', (e) => e.code);
    const recorded = store.readGroup('rule', 'account/edit').effects.length;
    assert.deepEqual([out, events, dispatched, recorded], conditionalEdits ? ['sent', ['fresh body'], 1, 1] : ['workflow-edit-refused', [], 0, 0], `switch ${conditionalEdits}`);
  }
});

// The explicit route: a driver handed a workflow port's `effect(record, fn)` opens every write through it and never
// through the process-wide context. A fresh write is still recorded by the shared contract first (handed the port as
// its ops); a stored one is opened under that very record. `fn` gets the port's child, and the write reaches the
// service through it alone. The double below stands in for the port: it marks the record dispatching, runs `fn` with
// a child that answers only the members a workflow write needs (any other read throws), and notes a 412 as unsent.
// A child that answers only the members a workflow write needs; reading any other throws.
const only = (name, members) => new Proxy(members, {
  get(t, k) {
    if (typeof k === 'symbol' || k === 'then') return undefined;
    if (!Object.prototype.hasOwnProperty.call(t, k)) throw new Error(`the workflow port's child has no ${name}${String(k)}`);
    return t[k];
  },
});
// `drop` names a member the child lacks ('raw', 'raw.patchIfMatch', ...), to stand in for a port wired incompletely.
function childOver(touched, patch, sdk, drop = '') {
  const members = {
    raw: { patchIfMatch: (url, body, etag) => { touched.push(['raw.patchIfMatch', url, body, etag]); return patch(url, body, { headers: { 'If-Match': etag } }); } },
    provision: { pushPrepared: (prep) => { touched.push(['provision.pushPrepared']); return sdk.pushPrepared(prep); } },
  };
  const [top, leaf] = drop.split('.');
  if (leaf) delete members[top][leaf]; else if (top) delete members[top];
  return only('', Object.fromEntries(Object.entries(members).map(([k, v]) => [k, only(`${k}.`, v)])));
}
function portOver(store, client, sdk) {
  const touched = [];
  const child = childOver(touched, (...a) => client.patch(...a), sdk);
  const records = [];
  async function effect(record, fn) {
    events.push(`port ${record.effect}`);
    records.push(record);
    const dispatchToken = `d${records.length}`;
    store.markEffectDispatching(record.token, dispatchToken);
    const out = await fn(child);
    if (out && out.status === 412) store.noteEffectOutcome(record.token, 'definite-no-start', { dispatchToken });
    return out;
  }
  return { effect, child, touched, records };
}

async function portWorld(ROW) {
  const { createManagedWire, sdkOver, clientOver } = require('../helpers/managed-wire.js');
  const wire = createManagedWire();
  wire.workflows.set(ROW, { workflowid: ROW, statecode: 0, statuscode: 1 });
  const answerOf = wire.request;
  wire.request = async (req) => {
    const out = await answerOf(req);
    if (req.method === 'GET' && new URL(req.url).pathname.endsWith('/workflows')) {
      return { statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value: [...wire.workflows.values()] }) };
    }
    return out;
  };
  const store = openManagedBindings({ workspaceDir: path.join(makeTempDir('wf-effect-route-'), 'ws'), environment: ORIGIN, appUniqueName: 'contoso_app', solutionUniqueName: 'contoso_solution' });
  const { sdk } = await sdkOver(wire, { workspaceDir: path.join(makeTempDir('wf-effect-route-'), 'sdk'), workflowEffectGate: context.createWorkflowEffectGate({ store }) });
  const port = portOver(store, clientOver(wire), sdk);
  const token = store.prepareAttempt({ family: 'rule', key: 'account/port', baseGeneration: null, root: { kind: 'business-rule', key: 'account/port', id: ROW }, knownScopes: [], declarationSha256: 'e'.repeat(64) });
  store.markSending(token, { proofVersion: 1, proofSchema: 'rule-v1', rootId: ROW, baseProofSha256: null, sentProjectionSha256: 'b'.repeat(64), preservationSha256: 'c'.repeat(64), baseObservation: null, children: [] });
  const driverOf = (extra = {}) => createWorkflowDriver({ store, sdk, instanceUrl: ORIGIN, family: 'rule', key: 'account/port', label: 'Port', noun: 'rule', driftCode: 'rule-drift', conditionalEdits: true, effect: port.effect, ...extra });
  events.length = 0;
  opened.length = 0;
  return { wire, store, port, token, driverOf, effects: () => store.readGroup('rule', 'account/port').effects };
}

test('the explicit route: a state write is recorded by the contract with the port, opened through the port and sent through its child only', async () => {
  const ROW = '55555555-5555-4555-8555-55555555555a';
  const w = await portWorld(ROW);
  await w.driverOf().driveState(w.token, ROW, 'Active', 'W/"1"', { conditional: true, observed: 'Draft' });
  assert.deepEqual(events, ['fresh-port state', 'port state']);
  assert.deepEqual(opened, [], 'the process-wide context opened nothing');
  const [record] = w.effects();
  assert.equal(w.port.records[0].token, record.token, 'the port opened the record the contract persisted');
  assert.deepEqual(w.port.touched, [['raw.patchIfMatch', `${ORIGIN}/api/data/v9.2/workflows(${ROW})`, { statecode: 1, statuscode: 2 }, 'W/"1"']]);
  assert.deepEqual(w.wire.log.filter((e) => e.method !== 'GET').map((e) => e.method), ['PATCH']);
  assert.equal(record.state, 'confirmed', 'proved by the read that followed');
});

test('the explicit route: a state write the service refused (412) is opened again under its stored record, through the port, once', async () => {
  const ROW = '66666666-6666-4666-8666-66666666666a';
  const w = await portWorld(ROW);
  w.wire.script((e) => e.method === 'PATCH', { statusCode: 412, body: { error: { message: 'stale' } }, unapplied: true });
  const drive = () => w.driverOf().driveState(w.token, ROW, 'Active', 'W/"1"', { conditional: true, observed: 'Draft' }).then(() => null, (e) => e);
  await drive();
  const [first] = w.effects();
  assert.equal(first.state, 'definitely-unsent');
  await drive();
  assert.deepEqual(events, ['fresh-port state', 'port state', 'port state']);
  assert.deepEqual(opened, []);
  assert.deepEqual(w.port.records.map((r) => r.token), [first.token, first.token], 'the stored record itself, never a new one');
  assert.equal(w.effects().length, 1);
  assert.equal(w.port.touched.length, 2);
});

test('the explicit route: a state write with no row version has no path through the port and is refused before it is recorded', async () => {
  const ROW = '77777777-7777-4777-8777-77777777777a';
  const w = await portWorld(ROW);
  const err = await w.driverOf().driveState(w.token, ROW, 'Active', null, { conditional: false, observed: 'Draft' }).then(() => null, (e) => e);
  assert.equal(err && err.code, 'workflow-state-path-unavailable');
  assert.deepEqual([events, w.effects(), w.port.touched, w.wire.log.filter((e) => e.method !== 'GET')], [[], [], [], []]);
});

test('the explicit route: a body write runs with the port\'s child, and is refused before any record or open with the edit switch off', async () => {
  const ROW = '88888888-8888-4888-8888-88888888888a';
  for (const conditionalEdits of [false, true]) {
    const w = await portWorld(ROW);
    const given = [];
    const out = await w.driverOf({ conditionalEdits }).sendOnce(w.token, null, {
      rowId: ROW, effect: 'body', request: { method: 'POST', shape: 'rule-update' }, desiredSha256: 'd'.repeat(64), desiredState: null, expectedVersion: 'W/"1"',
    }, async (child) => { given.push(child); return { saved: true }; }).then(() => 'sent', (e) => e.code);
    assert.deepEqual([out, events, given.length, w.effects().length], conditionalEdits ? ['sent', ['fresh-port body', 'port body'], 1, 1] : ['workflow-edit-refused', [], 0, 0], `switch ${conditionalEdits}`);
    if (conditionalEdits) assert.equal(given[0], w.port.child, 'the write is handed the port\'s child');
    assert.deepEqual(opened, []);
  }
  assert.throws(() => createWorkflowDriver({ store: {}, sdk: {}, family: 'rule', key: 'k', label: 'L', noun: 'rule', driftCode: 'rule-drift', effect: {} }), /effect/);
});
// A port for a whole settlement: it opens each record under the gate the process already has (the unwrapped
// withWorkflowEffectView, so `opened` sees only the settlement's own opens), and its child sends through that view of the same
// SDK and client — what the effect gate needs to see a write through a port as one made inside its record.
function ambientPort(sdk, httpClient, drop) {
  const touched = [];
  return { touched, effect: (record, fn) => { events.push(`port ${record.effect}`); return ambientOpen(record, (view) => fn(childOver(touched, (...a) => view(httpClient).patch(...a), view(sdk), drop))); } };
}

const EDITED = {
  rule: { ...RULE, conditions: [{ key: 'by-name', field: 'name', operator: 'Equals', value: 'B' }] },
  bpf: { ...FLOW, stages: [{ key: 'qualify', name: 'Qualify', steps: [{ key: 'name', name: 'Name', field: 'name', required: false }] }] },
};
for (const kind of ['rule', 'bpf']) {
  const as = AS[kind];
  test(`the explicit route, a declared ${kind}: its create, activation and switched-on edit are each opened through the port and sent through its child`, async () => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('wf-effect-route-');
    const made = await settle(as, wire, dir, { port: true });
    assert.ifError(made.error);
    assert.deepEqual(made.events, ['prepare', 'fresh-port create', 'port create', 'push', 'fresh-port state', 'port state']);
    assert.deepEqual(made.touched.map(([m]) => m), ['provision.pushPrepared', 'raw.patchIfMatch']);
    assert.deepEqual(made.opened, [], 'the process-wide context opened nothing');
    const edited = await settle(as, wire, dir, { port: true, declaration: EDITED[kind], opts: { workflowConditionalEdits: true } });
    assert.ifError(edited.error);
    assert.ok(edited.events.includes('port body'), `${edited.events}`);
    assert.deepEqual(edited.events.filter((e) => e.startsWith('fresh') || e === 'patch').filter((e) => !e.startsWith('fresh-port')), [], 'nothing went the ambient way');
    assert.ok(edited.touched.some(([m]) => m === 'provision.pushPrepared'));
    assert.deepEqual(edited.opened, []);
  });

  test(`the explicit route, a declared ${kind} whose create never left: the next run opens its stored record through the port, once`, async () => {
    const wire = createWorkflowWire();
    const dir = makeTempDir('wf-effect-route-');
    const first = await settle(as, wire, dir, { port: true, failLocally: true });
    assert.ok(first.error);
    const [unsent] = first.store.readGroup(as.family, as.key).effects;
    const again = await settle(as, wire, dir, { port: true });
    assert.ifError(again.error);
    assert.deepEqual(again.events, ['prepare', 'port create', 'push', 'fresh-port state', 'port state']);
    assert.deepEqual(again.opened, []);
    assert.equal(again.store.readGroup(as.family, as.key).committed.records.length > 0, true);
    assert.equal(wire.log.filter((e) => e.method === 'POST').length, 1, `the create left once (${unsent.token})`);
  });

  // Without this check a child lacking `raw` let the create leave and then failed its activation, leaving a Draft row.
  test(`the explicit route, a declared ${kind}: a port child lacking a member a workflow write sends through is refused before anything is sent`, async () => {
    for (const drop of ['raw', 'raw.patchIfMatch', 'provision', 'provision.pushPrepared']) {
      const wire = createWorkflowWire();
      const out = await settle(as, wire, makeTempDir('wf-effect-route-'), { port: true, drop });
      assert.equal(out.error && out.error.code, 'workflow-port-incomplete', `${drop}: ${out.error && out.error.message}`);
      assert.deepEqual([writeLines(wire, out.from), out.touched, out.events.filter((e) => e === 'push' || e === 'patch')], [[], [], []], `${drop}: nothing sent`);
      const started = out.store.readGroup(as.family, as.key).effects.filter((e) => e.state !== 'definitely-unsent');
      assert.deepEqual(started, [], `${drop}: nothing recorded as started`);
    }
  });
}