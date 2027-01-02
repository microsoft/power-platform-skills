'use strict'; // @test area=build layer=unit kind=behaviour
// The five writer parts that settle managed artifacts, now held by the engine (engine/build/writer/forms.js, business-rules.js,
// business-process-flows.js, dashboards.js, run-form-retirement.js), in a bare V8 context (engine/tests/helpers/bare-vm.js: no Node
// built-in, no require outside engine/) do what they do under Node, each handed its settlement as a composition hands it
// (`callInputs.defaults`, engine/ports/writer.js WRITER_DEFAULTS) and each on a path that sends: a declared form's update and publish, a
// declared rule's create and activation, a declared process flow's create, a declared dashboard's publish and a form's retirement. The
// requests (the provision SDK's calls), the records and decisions (every other call the part makes on what it was handed) and the halt
// text are compared as JSON text, since traces cross realms. The settlements here are recording doubles that send through the SDK they
// are handed: each settlement's own behaviour is proved by its own tests.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBare } = require('../../../engine/tests/helpers/bare-vm.js');
const { createMemoryWriterPorts } = require('../helpers/memory-writer-ports.js');

const ENV = 'https://contoso.crm.dynamics.com';
const FORM_ID = '11111111-1111-4111-8111-111111111111';
const RULE_ID = '22222222-2222-4222-8222-222222222222';
const FLOW_ID = '33333333-3333-4333-8333-333333333333';
const DASH_ID = '44444444-4444-4444-8444-444444444444';
const text = (value) => JSON.stringify(value, null, 1);

// What a call was handed, in a form that crosses realms and holds no function: a function is 'ƒ', and past two levels only a shape.
function shape(value, depth = 0) {
  if (value === undefined) return '∅';
  if (value === null || typeof value !== 'object') return typeof value === 'function' ? 'ƒ' : value;
  if (depth >= 2) return Array.isArray(value) ? `[${value.length}]` : '{…}';
  if (Array.isArray(value)) return value.map((x) => shape(x, depth + 1));
  return Object.fromEntries(Object.keys(value).sort().map((k) => [k, shape(value[k], depth + 1)]));
}

// An object whose every member the part did not get from `own` is a function that records its call and answers undefined.
function recorder(events, name, own = {}) {
  return new Proxy(own, {
    get(target, key) {
      if (key in target) return target[key];
      if (typeof key === 'symbol' || key === 'then' || key === 'toJSON') return undefined;
      return (...args) => { events.push([`${name}.${key}`, shape(args)]); return undefined; };
    },
  });
}

// A member the part reads that is a function the case gives: records the call, then answers what the case answers.
const told = (events, name, answer) => (...args) => { events.push([name, shape(args)]); return typeof answer === 'function' ? answer(...args) : answer; };

// A binding store double: no group is committed or pending for any key, unless the case hands units of its own.
function storeOf(events, own = {}) {
  return recorder(events, 'store', {
    readGroup: told(events, 'store.readGroup', { committed: null, pending: null, effects: [] }),
    snapshot: () => ({ envelope: { appUniqueName: 'contoso_app', environmentFingerprint: 'fp' }, units: () => own.units || [] }),
    incarnations: () => [],
    ...own,
  });
}

// The writer's call inputs and the attempt's state over memory ports, every member the part does not read on the case's path left
// as a recorder, so a read the part makes off that path shows in the trace rather than passing silently.
function fixture(events, c) {
  const { ports } = createMemoryWriterPorts();
  const runner = recorder(events, 'runner', {
    async run(phase, label, fn) {
      events.push(['runner.run', phase, label]);
      try {
        return await fn();
      } catch (error) {
        events.push(['runner.failed', label, error && error.code, error && error.message]);
        throw error;
      }
    },
    async mapLimit(items, limit, fn) {
      const out = [];
      for (let i = 0; i < items.length; i += 1) out.push(await fn(items[i], i));
      return out;
    },
  });
  const owed = { barrier: recorder(events, 'barrier'), buildLease: { token: 'lease' }, heldBack: new Map() };
  const provision = recorder(events, 'provision', { ...(c.provision ? c.provision(events) : {}) });
  const opts = { env: ENV, workspaceDir: '/memory/ws', warn: told(events, 'warn'), sendObserver: null, ...(c.opts ? c.opts(events) : {}) };
  const callInputs = {
    spec: c.spec,
    opts,
    provision,
    concurrency: 1,
    bound: undefined,
    ports: {
      ...ports,
      leases: recorder(events, 'leases', { workspaceOf: () => '/memory/ws', isBuildActive: () => true }),
      stores: { ...ports.stores, dashboardCreations: { openDashboardCreations: told(events, 'dashboardCreations.open', recorder(events, 'creations')) } },
    },
    defaults: c.defaults(events),
  };
  const attemptState = recorder(events, 'attempt', {
    sol: { uniqueName: 'contososolution' },
    owed,
    runner,
    result: { created: { views: {}, forms: {}, formIds: {}, businessRules: {}, businessProcessFlows: {}, bpfBackingTables: {}, dashboards: {} }, skipped: { businessRules: [] } },
    featureCtx: { authorizedAdoption: [], authorizedOverwrite: [], authorizedDestructive: [] },
    bindingGroups: null,
    workflow: undefined,
    publication: undefined,
    managedTables: null,
    createdTables: new Set(),
    solutionMembers: null,
    readFresh: (table, fn) => fn(),
    retryFreshRead: async () => false,
    saveConflicts: { refuseDeclaredForm() {}, endForm: () => null, areDone() {}, dashboardStops() {}, dashboardSettled() {} }, // no save met a change (run-save-conflicts.js)
    holdRemovedWorkflowAttempts: told(events, 'attempt.holdRemovedWorkflowAttempts', { heldName: () => undefined, heldRow: () => undefined }),
    managedStop: (phase, label, code, { cause } = {}) => Object.assign(new Error(`${label}: ${code}: ${cause && cause.message}`), { code, phase }),
    declaredWorkflowStop: (family, id) => (phase, label, code, { cause } = {}) => Object.assign(new Error(`${family} ${id}: ${code}: ${cause && cause.message}`), { code, phase }),
    ...(c.attempt ? c.attempt(events) : {}),
  });
  return { callInputs, attemptState };
}

async function trace(phase, c) {
  const events = [];
  const { callInputs, attemptState } = fixture(events, c);
  let halt = null;
  try {
    await (c.drive ? c.drive(phase, callInputs, attemptState) : phase(callInputs, attemptState));
  } catch (error) {
    halt = { code: error && error.code, message: String(error && error.message) };
  }
  return text({ events, halt });
}

const solution = { publisherPrefix: 'contoso', uniqueName: 'contososolution' };
const TICKET = { logicalName: 'contoso_ticket', displayName: 'Ticket', columns: [{ logicalName: 'contoso_title', type: 'text', displayName: 'Title' }] };
const spec = (more) => ({ schemaVersion: 2, solution, tables: [TICKET], ...more });
// The gate the build's client binds to the store a declared rule or flow is written under (opts.workflowEffectGate).
const gated = (events) => ({ workflowEffectGate: { boundTo: told(events, 'gate.boundTo', true) } });

const CASES = {
  'a declared form: its update and publish': {
    part: 'forms', phase: 'formsPhase',
    spec: spec({ forms: [{ entity: 'contoso_ticket', name: 'Ticket main', reconcile: 'declared', sections: [{ name: 'General', fields: ['contoso_title'] }] }] }),
    attempt: (events) => ({
      bindingGroups: { store: storeOf(events) },
      managedTables: { owedTables: told(events, 'managedTables.owedTables', ['contoso_ticket']) },
      // The build's publish of a routed table (the managed publisher pays it), handed by the attempt.
      publishReconciled: told(events, 'attempt.publishReconciled'),
    }),
    defaults: (events) => ({
      formSettlement: {
        async reconcileDeclaredForm(args, ctx, runner) {
          events.push(['formSettlement.reconcileDeclaredForm', shape(args), shape(ctx), typeof runner]);
          await args.sdk.updateRecord('systemforms', FORM_ID, { formxml: '<form />' });
          return { formId: FORM_ID };
        },
      },
    }),
    sends: ['provision.updateRecord', 'attempt.publishReconciled'],
  },
  'a declared rule: its create and activation': {
    part: 'business-rules', phase: 'businessRulesPhase',
    spec: spec({ businessRules: [{ entity: 'contoso_ticket', name: 'Title required', reconcile: 'declared', conditions: [], actions: [] }] }),
    opts: gated,
    attempt: (events) => ({ bindingGroups: { store: storeOf(events) } }),
    defaults: (events) => ({
      workflowSettlement: {
        async settleDeclaredRule(args, runner) {
          events.push(['workflowSettlement.settleDeclaredRule', shape(args), typeof runner]);
          await args.sdk.createRecord('workflows', { workflowid: RULE_ID, name: args.rule.name, statecode: 0 });
          await args.sdk.updateRecord('workflows', RULE_ID, { statecode: 1, statuscode: 2 });
          return { id: RULE_ID, committed: true };
        },
      },
    }),
    sends: ['provision.createRecord', 'provision.updateRecord'],
  },
  'a declared rule with no gate bound to its store: its halt, nothing sent': {
    part: 'business-rules', phase: 'businessRulesPhase',
    spec: spec({ businessRules: [{ entity: 'contoso_ticket', name: 'Title required', reconcile: 'declared', conditions: [], actions: [] }] }),
    attempt: (events) => ({ bindingGroups: { store: storeOf(events) } }),
    defaults: (events) => ({ workflowSettlement: { settleDeclaredRule: told(events, 'workflowSettlement.settleDeclaredRule') } }),
    halts: 'workflow-state-path-unavailable',
    sends: [],
  },
  'a declared process flow: its create': {
    part: 'business-process-flows', phase: 'businessProcessFlowsPhase',
    spec: spec({ businessProcessFlows: [{ entity: 'contoso_ticket', name: 'Ticket flow', reconcile: 'declared', stages: [{ name: 'Open', steps: [{ field: 'contoso_title' }] }] }] }),
    opts: gated,
    attempt: (events) => ({ bindingGroups: { store: storeOf(events) } }),
    defaults: (events) => ({
      workflowSettlement: {
        async settleDeclaredBpf(args, runner) {
          events.push(['workflowSettlement.settleDeclaredBpf', shape(args), typeof runner]);
          await args.sdk.createRecord('workflows', { workflowid: FLOW_ID, name: args.flow.name, category: 4 });
          return { id: FLOW_ID, uniqueName: 'contoso_ticketflow' };
        },
      },
    }),
    sends: ['provision.createRecord'],
  },
  'a declared dashboard: its publish': {
    part: 'dashboards', phase: 'dashboardsPhase',
    spec: spec({ dashboards: [{ name: 'Ticket overview', key: 'ticket-overview', reconcile: 'declared', dashboardId: DASH_ID, tiles: [] }] }),
    defaults: (events) => ({
      dashboardSettlement: {
        openPlainDashboardPublication: told(events, 'dashboardSettlement.openPlainDashboardPublication', recorder(events, 'plainPub', { leftover: () => [] })),
        withDashboardWorkspaceScope: (args, fn) => { events.push(['dashboardSettlement.withDashboardWorkspaceScope', shape(args)]); return fn({ currentSdk: args.sourceSdk, selection: null }); },
        boundCoordinator: told(events, 'dashboardSettlement.boundCoordinator'),
        settleDeclaredDashboard: told(events, 'dashboardSettlement.settleDeclaredDashboard', { id: DASH_ID }),
        async publishDeclaredDashboard(args) {
          events.push(['dashboardSettlement.publishDeclaredDashboard', shape(args)]);
          await args.sdk.publishXml(`<importexportxml><dashboards><dashboard>{${args.id}}</dashboard></dashboards></importexportxml>`);
          return { published: true };
        },
      },
      managedContract: recorder(events, 'managedContract'),
    }),
    sends: ['provision.publishXml'],
  },
  'a removed declared form whose form is gone: its retirement': {
    part: 'run-form-retirement', phase: 'setupFormRetirement',
    spec: spec({ forms: [] }),
    provision: (events) => ({
      dataverse: recorder(events, 'dataverse', {
        get: told(events, 'dataverse.get', { status: 404, body: { error: { code: '0x80040217', message: 'systemform With Id = x Does Not Exist' } } }),
      }),
    }),
    attempt: (events) => ({
      bindingGroups: {
        store: storeOf(events, {
          units: [{ family: 'form', key: 'contoso_ticket/main/ticket main', group: { generation: 3, root: { id: FORM_ID }, publication: { state: 'confirmed' } } }],
          observeRetirement: told(events, 'store.observeRetirement', { observation: { token: 'seen' } }),
          retireAbsentGroup: told(events, 'store.retireAbsentGroup', { retired: true }),
        }),
      },
    }),
    defaults: (events) => ({ stableCreates: recorder(events, 'stableCreates'), managedContract: recorder(events, 'managedContract', { createManagedTablePublisher: told(events, 'managedContract.createManagedTablePublisher', recorder(events, 'managedTables')) }) }),
    // The part is a setup over the run's carrier: it hands the sweep and the table publisher back on it, and the build runs the sweep.
    drive: async (setup, callInputs, attemptState) => {
      const run = { ...callInputs, owed: attemptState.owed, runner: attemptState.runner, featureCtx: attemptState.featureCtx, bindingGroups: attemptState.bindingGroups, managedStop: attemptState.managedStop, ops: undefined, managedArtifacts: null, createPort: null, unconfirmedRetirements: [] };
      setup(run);
      await run.retireAbsentRemovedForms();
      callInputs.opts.warn('after', { unconfirmed: run.unconfirmedRetirements.length, managedTables: !!run.managedTables, tablePublication: !!run.tablePublication });
    },
    sends: ['dataverse.get', 'store.retireAbsentGroup'],
  },
};

for (const [name, c] of Object.entries(CASES)) {
  test(`${name}: bare V8 does what Node does`, async () => {
    const node = require(`../../../../../../plugins/model-apps/engine/build/writer/${c.part}.js`)[c.phase];
    const bare = loadBare({ part: `build/writer/${c.part}.js` }).exports.part[c.phase];
    const underNode = await trace(node, c);
    assert.equal(await trace(bare, c), underNode, name);
    const { events, halt } = JSON.parse(underNode);
    if (c.halts) {
      assert.equal(halt && halt.code, c.halts, `${name}: the part halted with ${c.halts}`);
      assert.ok(!events.some(([e]) => /^(provision|dataverse|workflowSettlement)\./.test(e)), `${name}: nothing was sent and nothing settled`);
    } else assert.equal(halt, null, `${name}: the part ran to its end`);
    for (const request of c.sends) assert.ok(events.some(([e]) => e === request), `${name}: ${request} was sent`);
  });
}

