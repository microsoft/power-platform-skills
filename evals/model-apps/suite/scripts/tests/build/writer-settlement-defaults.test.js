'use strict'; // @test area=build layer=root kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The managed settlements the writer's feature parts use — the declared form's reconcile, the declared rule's and process flow's
// settlements, the declared dashboard's publication, recovery and reconcile, the run's managed table publisher and the stable
// creates — are each made over the one managed feature contract a process keeps (host/managed-feature-contract.js), with the one
// workflow effect context (host/workflow-effect-context.js). Pinned here: a process makes each of those two ONCE, when the writer
// loads; the settlements the parts required at their top are made then too, before any request; the ones they required where they
// first used them are not made by loading the writer (a build that never settles a declared rule loads no rule settlement).

// A temp folder of this file's own, before anything reads os.tmpdir(): the builds below make throwaway workspaces (helpers/own-temp-folder.js).
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
require('../helpers/own-temp-folder.js');
// Required at the top, so its removal of the folders the tests make runs when the file's tests are done (helpers/temp-dirs.js).
const { makeTempDir } = require('../helpers/temp-dirs.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');

// A library binding that moved, unchanged, to scripts/host/ is read there.
const libOrHost = (file) => (fs.existsSync(path.join(PLUGIN_ROOT, 'scripts', 'lib', `${file}.js`)) ? `../../../../../../plugins/model-apps/scripts/lib/${file}.js` : `../../../../../../plugins/model-apps/scripts/host/${file}.js`);

const ROOT = path.resolve(PLUGIN_ROOT);

// Run `body` (source text) in a node process of its own, with the engine's two factories counted from before the writer loads.
function inFreshProcess(body) {
  const source = `
    const E = require('./engine/managed/managed-feature-contract.js');
    const W = require('./engine/managed/workflow-effect-context.js');
    const made = { contract: 0, effectContext: 0 };
    const contract = E.createManagedFeatureContract;
    E.createManagedFeatureContract = (...a) => { made.contract += 1; return contract(...a); };
    const effect = W.createWorkflowEffectContext;
    W.createWorkflowEffectContext = (...a) => { made.effectContext += 1; return effect(...a); };
    const loaded = () => Object.keys(require.cache).map((p) => p.replace(/\\\\/g, '/').replace(/^.*?\\/model-apps\\//, ''));
    // A settlement module is in scripts/lib/ until the fold moves it beside the build in scripts/host/.
    const modulePath = (m) => (require('node:fs').existsSync('./scripts/lib/' + m + '.js') ? 'scripts/lib/' : 'scripts/host/') + m + '.js';
    (async () => { ${body} })().then((out) => process.stdout.write(JSON.stringify(out)), (e) => { process.stderr.write(String(e && e.stack)); process.exit(1); });
  `;
  const r = spawnSync(process.execPath, ['-e', source], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' } });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

const EAGER = ['dashboard-recovery-workspace', 'dashboard-plain-publication', 'dashboard-reconcile', 'form-layout-reconcile'];
const LAZY = ['rule-settlement', 'bpf-settlement', 'workflow-drive', 'managed-scope-publisher', 'creates-stable-build', 'stable-view-refusal'];

test('loading the writer makes one contract and one effect context, and the settlements the parts required at their top', () => {
  const out = inFreshProcess(`
    require('./scripts/host/sdk-build.js');
    const names = loaded();
    const at = (m) => names.indexOf(modulePath(m));
    return { made, eager: ${JSON.stringify(EAGER)}.map((m) => at(m) >= 0), lazy: ${JSON.stringify(LAZY)}.map((m) => at(m) >= 0) };
  `);
  assert.deepEqual(out.made, { contract: 1, effectContext: 1 });
  assert.deepEqual(out.eager, EAGER.map(() => true), 'made when the writer loads, before any request');
  assert.deepEqual(out.lazy, LAZY.map(() => false), 'made only where a part first uses one');
});

test('both entries keep the process\'s one contract and one effect context: loading every settlement makes no other', () => {
  const out = inFreshProcess(`
    const sdkBuild = require('./scripts/host/sdk-build.js');
    for (const m of ${JSON.stringify(LAZY)}) require('./' + modulePath(m));
    sdkBuild.createEngineEntry();
    return { made };
  `);
  assert.deepEqual(out.made, { contract: 1, effectContext: 1 });
});

// A run host without the Node library bindings (engine/build/run-settlements.js, here the memory composition's) makes its own ONE
// contract and ONE effect context from its run's ports, at the first call of a settlement, and no more however many it calls; another
// composition makes its own. The process's library instances stay one each, beside them.
test('a run host without the library bindings makes one contract and one effect context of its own, at its first settlement', () => {
  const out = inFreshProcess(`
    require('./scripts/host/sdk-build.js');
    const { createMemoryWriterPorts } = require(${JSON.stringify(path.join(SORTED_TESTS_DIR, 'helpers', 'memory-writer-ports.js'))});
    const counts = [];
    const note = () => counts.push({ ...made });
    const [one, other] = [createMemoryWriterPorts(), createMemoryWriterPorts()];
    note();
    const call = async (s) => {
      for (const fn of [() => s.managedContract.confirmUncertainPublication({}), () => s.workflowSettlement.settleDeclaredRule({}), () => s.formSettlement.reconcileDeclaredForm({})]) {
        try { await fn(); } catch { /* the arguments are not a settlement's: only the instances made are counted */ }
      }
    };
    const before = one.settlements.made();
    await call(one.settlements); note();
    await call(one.settlements); note();
    await call(other.settlements); note();
    const a = one.settlements.made();
    const b = other.settlements.made();
    return { counts, before, same: a.contract === one.settlements.made().contract, apart: a.contract !== b.contract && a.workflowEffectContext !== b.workflowEffectContext };
  `);
  assert.deepEqual(out.counts, [{ contract: 1, effectContext: 1 }, { contract: 2, effectContext: 2 }, { contract: 2, effectContext: 2 }, { contract: 3, effectContext: 3 }]);
  assert.deepEqual([out.before, out.same, out.apart], [null, true, true]);
});

// The Node composition hands each settlement as the old part took it. One the part required where it used it is a forwarder to the
// library binding's export, looked up when it is called: the process keeps its one contract, a forwarder made at load makes nothing (the
// binding loads where it is first called, as a part's own require did), and a test that replaces a library export reaches the build.
const SUPPLIED = {
  managedContract: { confirmUncertainPublication: 'managed-feature-contract', createManagedTablePublisher: 'managed-scope-publisher' },
  formSettlement: { reconcileDeclaredForm: 'form-layout-reconcile' },
  workflowSettlement: { settleDeclaredRule: 'rule-settlement', settleDeclaredBpf: 'bpf-settlement' },
  dashboardSettlement: {
    openPlainDashboardPublication: 'dashboard-plain-publication', withDashboardWorkspaceScope: 'dashboard-recovery-workspace',
    boundCoordinator: 'dashboard-recovery-workspace', settleDeclaredDashboard: 'dashboard-reconcile', publishDeclaredDashboard: 'dashboard-reconcile',
  },
  stableCreates: { createStableCreates: 'creates-stable-build' },
};

// How each old part called its settlement: on its module (`require(...).createManagedTablePublisher(...)`), else a destructured, bare
// function, as the parts call what they are handed.
const CALLED_ON = { createManagedTablePublisher: 'module' };
// The ones the old parts took at their top, when the writer loaded: handed as the export as it stood then, bound to `undefined` so it is
// called bare whatever group it is called on (settlement-capture-moment.test.js runs both: a replacement after load is not reached, and a
// strict export that refuses any receiver settles).
const TAKEN_AT_LOAD = new Set(['reconcileDeclaredForm', ...Object.keys(SUPPLIED.dashboardSettlement)]);

test('each settlement the Node composition hands is the library binding\'s export as the old part took it: at load, or when called', () => {
  const { WRITER_DEFAULTS } = require('../../../../../../plugins/model-apps/engine/ports/writer.js');
  const { nodeWriterDefaults } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
  for (const [group, methods] of Object.entries(SUPPLIED)) {
    assert.deepEqual(Object.keys(methods), [...WRITER_DEFAULTS[group]], group);
    for (const [method, file] of Object.entries(methods)) {
      const binding = require(libOrHost(file));
      const real = binding[method];
      if (TAKEN_AT_LOAD.has(method)) {
        binding[method] = () => 'replaced';
        try {
          const settle = nodeWriterDefaults[group][method];
          assert.notEqual(settle, binding[method], `${group}.${method}: the export as it stood at load`);
          assert.equal(settle.name, `bound ${real.name}`, `${group}.${method}: the export as it stood at load, bound`);
        } finally {
          binding[method] = real;
        }
        continue;
      }
      const seen = [];
      binding[method] = function recorder(...args) { seen.push({ self: this, args }); return 'answered'; };
      try {
        const settle = nodeWriterDefaults[group][method];
        assert.equal(settle('a', 'b', undefined), 'answered', `${group}.${method}`);
      } finally {
        binding[method] = real;
      }
      assert.equal(seen.length, 1, `${group}.${method}`);
      assert.deepEqual(seen[0].args, ['a', 'b', undefined], `${group}.${method}: every argument, as handed`);
      assert.equal(seen[0].args.length, 3, `${group}.${method}: as many as handed`);
      assert.equal(seen[0].self, CALLED_ON[method] === 'module' ? binding : undefined, `${group}.${method}: called as the part called it`);
    }
  }
});

// The other forwarders of the Node composition — its page backend maker, theme run and the ports' lazy stores — each call
// their module's export on the module, and pass every argument on too.
const FORWARDERS = [
  ['defaults', ['genpageSdk'], 'genpage-sdk', 'makeGenpageSdk'],
  ['defaults', ['themeRun'], 'app-theme-reads', 'ambientThemeRunFor'],
  ...['defaultViewHolds', 'holdPersistedDefaultViews'].map((m) => ['ports', ['stores', 'defaultViewHolds', m], 'default-view-holds', m]),
  ...['readRecord', 'amendRecord', 'holdsDraftFile'].map((m) => ['ports', ['stores', 'viewContinuations', m], 'ordinary-view-continuation', m]),
  ...['placeOf', 'readAt', 'underLease', 'fileOf'].map((m) => ['ports', ['stores', 'refusedViewCreates', m], 'stable-view-refusal', m]),
];

test('every other forwarder of the Node composition passes every argument on, as many as it was given', () => {
  const { nodeWriterDefaults, nodeWriterPorts } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
  const of = { defaults: nodeWriterDefaults, ports: nodeWriterPorts() };
  for (const [where, at, file, name] of FORWARDERS) {
    const binding = require(libOrHost(file));
    const real = binding[name];
    const seen = [];
    binding[name] = function recorder(...args) { seen.push({ self: this, args }); return 'answered'; };
    try {
      assert.equal(at.reduce((o, k) => o[k], of[where])('a', 'b', undefined), 'answered', at.join('.'));
    } finally {
      binding[name] = real;
    }
    assert.deepEqual(seen.map((s) => [s.self === binding, s.args.length, ...s.args]), [[true, 3, 'a', 'b', undefined]], at.join('.'));
  }
  const scratch = require('../../../../../../plugins/model-apps/scripts/host/node/ports/scratch.js');
  const real = scratch.scratchPort;
  const seen = [];
  scratch.scratchPort = () => ({ make: (...args) => seen.push(['make', ...args]), remove: (...args) => seen.push(['remove', ...args]) });
  try {
    of.ports.scratch.make('p', 'q');
    of.ports.scratch.remove('d', undefined);
  } finally {
    scratch.scratchPort = real;
  }
  assert.deepEqual(seen, [['make', 'p', 'q'], ['remove', 'd', undefined]]);
});

test('calling a settlement first loads its binding then, over the process\'s one contract', () => {
  const out = inFreshProcess(`
    const { nodeWriterDefaults } = require('./scripts/host/sdk-build.js');
    const at = (m) => loaded().includes(modulePath(m));
    const before = ['rule-settlement', 'bpf-settlement', 'managed-scope-publisher'].map(at);
    const rule = require('./' + modulePath('rule-settlement'));
    const real = rule.settleDeclaredRule;
    rule.settleDeclaredRule = () => 'answered';
    const answered = nodeWriterDefaults.workflowSettlement.settleDeclaredRule({});
    rule.settleDeclaredRule = real;
    return { made, before, answered };
  `);
  assert.deepEqual(out, { made: { contract: 1, effectContext: 1 }, before: [false, false, false], answered: 'answered' });
});

// Only an apply settles, and each settlement only what its spec declares (engine/build/writer/entry.js willCall): a host that does not
// hand one builds what does not use it, as before; a build that will use one is refused at the entry, typed and naming it, never
// retried, before its first request — here an SDK that answers nothing, so any request would end the build at the solution step.
test('a composition that does not hand a settlement builds what does not use it, and refuses at the entry, before any request, what will', async () => {
  const { entriesOver } = require('../../../../../../plugins/model-apps/engine/build/entry-pair.js');
  const { runSdkBuild: body } = require('../../../../../../plugins/model-apps/engine/build/writer/entry.js');
  const { nodeWriterPorts, nodeWriterDefaults } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
  const { PHASES } = require('../../../../../../plugins/model-apps/engine/support/stages.js');
  const { RETRY, retryPolicyFor } = require('../../../../../../plugins/model-apps/engine/transport/retry-policy.js');
  const base = {
    schemaVersion: 2, minimumPluginVersion: '2.21.0', solution: { uniqueName: 'contoso', publisherPrefix: 'contoso' }, app: { name: 'Defaults Probe' },
    entities: [{ schemaName: 'contoso_order', primaryAttribute: { schemaName: 'contoso_name' }, columns: [] }],
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'Main', subAreas: [] }] }] },
  };
  const declared = {
    formSettlement: { forms: [{ entity: 'contoso_order', type: 'main', name: 'Order', reconcile: 'declared' }] },
    workflowSettlement: { businessRules: [{ entity: 'contoso_order', name: 'Rule', reconcile: 'declared' }] },
    dashboardSettlement: {},
    stableCreates: { createIdentity: {} },
    managedContract: {},
  };
  const apply = () => ({ apply: true, workspaceDir: makeTempDir('writer-settlement-defaults'), env: 'https://contoso.crm.dynamics.com', sdk: {}, phases: PHASES.filter((p) => p !== 'pages') });
  const endOf = (promise) => promise.then(() => 'built', (error) => (error.code === 'PORT_MISSING'
    ? [error instanceof TypeError, error.code, [...error.ports], error.message, retryPolicyFor(error) === RETRY.NEVER]
    : `${error.code}@${error.phase}`));
  for (const name of Object.keys(declared)) {
    const { [name]: _, ...without } = nodeWriterDefaults;
    const { runSdkBuild } = entriesOver(body, { portsOf: nodeWriterPorts, defaults: Object.freeze(without) });
    const spec = Object.freeze({ ...base, ...declared[name] });
    assert.deepEqual(await endOf(runSdkBuild(spec, apply())), [true, 'PORT_MISSING', [name], `runSdkBuild: the host must supply ${name}`, true], `${name}: refused at the entry`);
    assert.equal(await endOf(runSdkBuild(spec, { sdk: {}, livePlan: false })), 'built', `${name}: a dry run settles nothing`);
    if (name !== 'managedContract' && name !== 'dashboardSettlement') {
      assert.equal(await endOf(runSdkBuild(Object.freeze(base), apply())), 'sdk-error@solution', `${name}: an apply that declares nothing of it builds as before, to its first request`);
    }
  }
  // A dashboards phase may confirm a stored dashboard the spec no longer declares, so an apply that runs it needs that group whatever it declares; one that runs no dashboards phase does not.
  const { dashboardSettlement: _, ...without } = nodeWriterDefaults;
  const { runSdkBuild } = entriesOver(body, { portsOf: nodeWriterPorts, defaults: Object.freeze(without) });
  assert.equal(await endOf(runSdkBuild(Object.freeze(base), { ...apply(), phases: PHASES.filter((p) => p !== 'pages' && p !== 'dashboards') })), 'sdk-error@solution');
  // The contract's group is used as its part uses it: by the run's managed table publisher, made only when the apply has a binding
  // store and a dataverse client (engine/build/writer/run-form-retirement.js), and by the dashboards phase over a store. An apply with
  // no store to open, or one handed groups without a store, or one whose client has no dataverse client and that runs no dashboards
  // phase, builds without it.
  const { managedContract: __, ...noContract } = nodeWriterDefaults;
  const contractless = entriesOver(body, { portsOf: nodeWriterPorts, defaults: Object.freeze(noContract) }).runSdkBuild;
  const spec = Object.freeze(base);
  const dataverse = { dataverse: {} };
  assert.deepEqual(await Promise.all([
    endOf(contractless(spec, { ...apply(), phases: [] })),
    endOf(contractless(spec, { ...apply(), phases: [], sdk: dataverse, bindingGroups: { store: null } })),
    endOf(contractless(spec, { ...apply(), phases: [], sdk: dataverse, env: 'http://localhost:5555' })),
  ]), ['built', 'built', 'built']);
  assert.deepEqual(await endOf(contractless(spec, { ...apply(), phases: [], sdk: dataverse })), [true, 'PORT_MISSING', ['managedContract'], 'runSdkBuild: the host must supply managedContract', true]);
});

// The entry checks what the phases build: the declarations it reads to decide a missing settlement are read once, and the phases are
// handed what was checked (engine/build/writer/entry.js) — so a family that answered nothing at the check is built as nothing, never
// refused after the build's first writes because a later read of the same spec answered entries.
test('the entry and the phases read the declarations through one view: a family that answers nothing at the check is built as nothing', async () => {
  const { entriesOver } = require('../../../../../../plugins/model-apps/engine/build/entry-pair.js');
  const { runSdkBuild: body } = require('../../../../../../plugins/model-apps/engine/build/writer/entry.js');
  const { nodeWriterPorts, nodeWriterDefaults } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
  const { AS, SPEC, chain, engineBuild } = require('../helpers/workflow-reclaim-cut.js');
  const { workflowSettlement: _, ...without } = nodeWriterDefaults;
  const entry = () => entriesOver(body, { portsOf: nodeWriterPorts, defaults: Object.freeze(without) }).createEngineEntry();
  let reads = 0;
  const spec = Object.defineProperty({ ...SPEC }, 'businessRules', { enumerable: true, get() { reads += 1; return reads === 1 ? [] : AS.rule.extra.businessRules; } });
  const r = await engineBuild(AS.rule, { entry, spec });
  assert.ifError(r.err && new Error(chain(r.err)));
  assert.deepEqual([r.made, reads], [[], 1]);
});
// The stable creates are made inside a `try` that turns what the making throws into the spec's createIdentity refusal. What the default
// could not make them over is not that: a member it could not take passes on typed (PORT_MISSING), and a failure to load its module
// passes on as it is — the part loaded the module itself before that `try` — while a throw of the making itself stays the refusal. The
// failed loads are the Node default's own (its module's load made to throw), one of them a frozen error, which comes back as itself too.
test('the stable creates\' refusal of a createIdentity is the making\'s own: a missing port or a failed load passes on as it is', async (t) => {
  const Module = require('node:module');
  const { entriesOver } = require('../../../../../../plugins/model-apps/engine/build/entry-pair.js');
  const { runSdkBuild: body } = require('../../../../../../plugins/model-apps/engine/build/writer/entry.js');
  const { nodeWriterPorts, nodeWriterDefaults } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
  const { PHASES } = require('../../../../../../plugins/model-apps/engine/support/stages.js');
  const spec = Object.freeze({
    schemaVersion: 2, minimumPluginVersion: '2.21.0', createIdentity: 'stable-v1', solution: { uniqueName: 'contoso', publisherPrefix: 'contoso' }, app: { name: 'Defaults Probe' },
    entities: [{ schemaName: 'contoso_order', primaryAttribute: { schemaName: 'contoso_name' }, columns: [] }],
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'Main', subAreas: [] }] }] },
  });
  const making = (error) => ({ error, stableCreates: Object.freeze({ createStableCreates: () => { throw error; } }) });
  const loading = (error) => ({ error, stableCreates: nodeWriterDefaults.stableCreates, loadThrows: error });
  const thrown = {
    port: () => making(Object.assign(new TypeError('createStableCreates: the host must supply store'), { code: 'PORT_MISSING', ports: ['store'] })),
    load: () => loading(Object.assign(new Error("Cannot find module './creates-stable-build.js'"), { code: 'MODULE_NOT_FOUND' })),
    frozenLoad: () => loading(Object.freeze(Object.assign(new Error('cannot load stable'), { code: 'MODULE_NOT_FOUND' }))),
    own: () => making(new TypeError('createStableCreates: basePort must be a create port')),
  };
  const load = Module._load;
  t.after(() => { Module._load = load; });
  const ends = {};
  for (const [kind, make] of Object.entries(thrown)) {
    const { error, stableCreates, loadThrows } = make();
    Module._load = loadThrows
      ? function failingStableCreates(request, ...rest) { if (/creates-stable-build\.js$/.test(request)) throw loadThrows; return load.call(this, request, ...rest); }
      : load;
    const { runSdkBuild } = entriesOver(body, { portsOf: nodeWriterPorts, defaults: Object.freeze({ ...nodeWriterDefaults, stableCreates }) });
    try {
      ends[kind] = await runSdkBuild(spec, { apply: true, workspaceDir: makeTempDir('writer-settlement-defaults'), env: 'https://contoso.crm.dynamics.com', sdk: {}, phases: PHASES.filter((p) => p !== 'pages') })
        .then(() => 'built', (e) => [e === error, e.code, e.message, Object.keys(e)]);
    } finally {
      Module._load = load;
    }
  }
  assert.deepEqual(ends, {
    port: [true, 'PORT_MISSING', 'createStableCreates: the host must supply store', ['code', 'ports']],
    load: [true, 'MODULE_NOT_FOUND', "Cannot find module './creates-stable-build.js'", ['code']],
    frozenLoad: [true, 'MODULE_NOT_FOUND', 'cannot load stable', ['code']],
    own: [false, 'create-identity-invalid', 'createIdentity: createStableCreates: basePort must be a create port; the build stopped before writing anything', ['transient', 'code']],
  });
});
// What a host must hand is what this build will call, by the same rule its part calls it by (engine/build/writer/when-used.js): the
// view publication recovery only for an apply with a dataverse client, a binding store and a phase from `views` onward; of the
// configuration group, the runtime only for a spec that uses configuration and the protected hookup only for an apply handed a
// managed-create gate. The receipt guard, the pending-debt sweep and the lease's carrier stay required by every apply, a spec that
// declares no configuration included. Each input ends as the full composition ends it, with as many SDK calls — or is refused at the
// entry, naming what is missing, with none.
test('an apply needs the view recovery, the configuration runtime and the protected hookup only where their parts will call them', async () => {
  const { entriesOver } = require('../../../../../../plugins/model-apps/engine/build/entry-pair.js');
  const { runSdkBuild: body } = require('../../../../../../plugins/model-apps/engine/build/writer/entry.js');
  const { nodeWriterPorts, nodeWriterDefaults } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
  const { makeSimpleMockSdk } = require('../helpers/mock-sdk.js');
  const base = {
    schemaVersion: 2, minimumPluginVersion: '2.21.0', solution: { uniqueName: 'contoso', publisherPrefix: 'contoso' }, app: { name: 'Defaults Probe' },
    entities: [{ schemaName: 'contoso_order', primaryAttribute: { schemaName: 'contoso_name' }, columns: [] }],
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'Main', subAreas: [] }] }] },
  };
  const versioned = Object.freeze({ ...base, solution: { ...base.solution, version: '1.0.0.0' } });
  // Every SDK call counted, the dataverse client's included.
  const sdkOf = (dataverse) => {
    const seen = [];
    const count = (target, prefix) => new Proxy(target, { get(t, k) { const v = t[k]; if (k === 'dataverse' && v) return count(v, 'dataverse.'); return typeof v === 'function' ? (...a) => { seen.push(prefix + String(k)); return v.apply(t, a); } : v; } });
    const { sdk } = makeSimpleMockSdk();
    return { sdk: count(dataverse ? { ...sdk, dataverse: { get: async () => ({ value: [] }) } } : sdk, ''), seen };
  };
  const endOf = (promise) => promise.then(() => 'built', (error) => (error.code === 'PORT_MISSING' ? ['PORT_MISSING', [...error.ports], error.message] : `${error.code}@${error.phase}`));
  const build = async (defaults, spec, { dataverse = false, ...opts }) => {
    const { sdk, seen } = sdkOf(dataverse);
    const { runSdkBuild } = entriesOver(body, { portsOf: nodeWriterPorts, defaults: Object.freeze(defaults) });
    const end = await endOf(runSdkBuild(spec, { apply: true, workspaceDir: makeTempDir('writer-settlement-defaults'), env: 'https://contoso.crm.dynamics.com', sdk, ...opts }));
    return [end, seen.length];
  };
  const missing = (group, member) => [
    (() => { const { [member]: _, ...rest } = group; return rest; })(),
    { ...group, [member]: null },
    Object.defineProperty({ ...group }, member, { enumerable: true, get() { throw new Error('a getter that throws'); } }),
  ];
  // The view recovery: a solution-only apply with a dataverse client and a store, and a dashboards-only apply without a dataverse client,
  // never reach it; an intact counting maker is never called by either.
  const recoveries = [];
  const counting = { ...nodeWriterDefaults, viewRecovery: () => { recoveries.push('made'); return nodeWriterDefaults.viewRecovery(); } };
  const { viewRecovery: _, ...noRecovery } = nodeWriterDefaults;
  for (const opts of [{ dataverse: true, phases: ['solution'] }, { phases: ['dashboards'] }]) {
    const stock = await build(counting, Object.freeze(base), opts);
    assert.equal(typeof stock[1], 'number');
    for (const defaults of [noRecovery, { ...nodeWriterDefaults, viewRecovery: null }]) assert.deepEqual(await build(defaults, Object.freeze(base), opts), stock, JSON.stringify(opts));
  }
  assert.deepEqual(recoveries, []);
  // One that runs the views phase with both is refused, before any call.
  assert.deepEqual(await build(noRecovery, Object.freeze(base), { dataverse: true, phases: ['solution', 'views'] }), [['PORT_MISSING', ['viewRecovery'], 'runSdkBuild: the host must supply viewRecovery'], 0]);
  // The configuration group: the runtime and the hookup only where called.
  const configuration = nodeWriterDefaults.configuration;
  const solutionOnly = { phases: ['solution'] };
  const stock = await build(nodeWriterDefaults, Object.freeze(base), solutionOnly);
  for (const member of ['createConfigurationRuntime', 'protectedConfigurationFor']) {
    for (const [i, group] of missing(configuration, member).entries()) {
      assert.deepEqual(await build({ ...nodeWriterDefaults, configuration: group }, Object.freeze(base), solutionOnly), stock, `${member} ${i}: not used, not asked`);
    }
  }
  const needs = (member) => [['PORT_MISSING', [`configuration.${member}`], `runSdkBuild: the host must supply configuration.${member}`], 0];
  for (const [i, group] of missing(configuration, 'createConfigurationRuntime').entries()) {
    assert.deepEqual(await build({ ...nodeWriterDefaults, configuration: group }, versioned, solutionOnly), needs('createConfigurationRuntime'), `runtime ${i}: used, refused`);
  }
  const gate = { bind() {} };
  for (const [i, group] of missing(configuration, 'protectedConfigurationFor').entries()) {
    assert.deepEqual(await build({ ...nodeWriterDefaults, configuration: group }, Object.freeze(base), { ...solutionOnly, managedCreateGate: gate }), needs('protectedConfigurationFor'), `hookup ${i}: used, refused`);
  }
  // The guard, the sweep and the carrier: every apply, and the whole group with them.
  const whole = [['PORT_MISSING', ['configuration'], 'runSdkBuild: the host must supply configuration'], 0];
  for (const member of ['assertCreatesClear', 'sweepPendingConfiguration', 'carriedConfiguration']) {
    for (const [i, group] of missing(configuration, member).entries()) {
      assert.deepEqual(await build({ ...nodeWriterDefaults, configuration: group }, Object.freeze(base), solutionOnly), whole, `${member} ${i}`);
    }
  }
  const { configuration: __, ...noConfiguration } = nodeWriterDefaults;
  assert.deepEqual(await build(noConfiguration, Object.freeze(base), solutionOnly), whole, 'no group');
});
