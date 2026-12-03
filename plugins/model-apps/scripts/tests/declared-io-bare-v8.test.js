'use strict'; // @test area=download layer=unit kind=behaviour
// The declared read and write-back modules as the engine now holds them (engine/managed/declared-store-read.js, declared-view-io.js,
// managed-fragments.js; engine/features/{forms,charts,dashboards,process-flows,app}/…) in a bare V8 context
// (engine/tests/helpers/bare-vm.js: no Node built-in, no `process`, `Buffer` or timers, no require outside engine/): every pure answer
// and every restore over a scripted SDK and store reader answers exactly what the code answered on Node BEFORE it moved
// (fixtures/declared-io-pins.json, the same inputs: helpers/declared-io-vectors.js). A mutant that reaches a Node global fails the
// proof, and each factory refuses a host that hands it no port (PORT_MISSING) before it reads or sends anything.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadBare } = require('../../engine/tests/helpers/bare-vm.js');
const vectors = require('./helpers/declared-io-vectors.js');

const FIXTURE = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'declared-io-pins.json'), 'utf8').replace(/\r\n/g, '\n'));
const MODULES = {
  storeRead: 'managed/declared-store-read.js',
  form: 'features/forms/declared-form-io.js',
  view: 'managed/declared-view-io.js',
  chart: 'features/charts/declared-chart-io.js',
  dashboard: 'features/dashboards/declared-dashboard-io.js',
  rule: 'features/process-flows/declared-rule-io.js',
  bpf: 'features/process-flows/declared-bpf-io.js',
  fragments: 'managed/managed-fragments.js',
  persona: 'features/app/persona-restore.js',
};
// What committedUnits reads of its ports: only the codes (a pending unit's code); the rest must merely be present.
const STORE_PORTS = {
  bindings: { discoverManagedStore() {}, managedManifestView() {}, readManagedManifest() {}, isStoreEnvironment() {}, storeFileName() {} },
  codes: { pending: 'managed-settlement-pending' },
  fingerprint: () => 'fp',
  files: { resolve: (p) => p, basename: (p) => p, dirname: (p) => p },
};

// Every section the pins hold at the old paths, answered by the given engine modules.
async function sections(engine) {
  const { reader: storeReader, run } = vectors.storeHarness();
  // Handed as the Node bindings hand it: an arrow that calls a captured reader bare.
  const reader = { store: { readManagedFormFile: (...args) => storeReader(...args) } };
  const { committedUnits } = engine.storeRead.createDeclaredStoreRead(STORE_PORTS);
  return {
    viewDeclarationFromLive: vectors.viewDeclarationAnswers(engine.view),
    chartDeclarationFromLive: vectors.chartDeclarationAnswers(engine.chart),
    fragmentsText: vectors.plain(vectors.fragmentsTextAnswers(engine.fragments, engine.persona)),
    committedUnits: vectors.committedAnswers({ committedUnits }, engine.rule, engine.bpf),
    proofIssues: vectors.proofAnswers(engine.rule, engine.bpf, engine.dashboard),
    restoreViewsCharts: await vectors.restoreViewsChartsAnswers({ ...engine.view.createDeclaredViewIo(reader), ...engine.chart.createDeclaredChartIo(reader) }, run),
    restoreDashboardRuleBpf: await vectors.restoreDashboardRuleBpfAnswers({
      ...engine.dashboard.createDeclaredDashboardIo(reader),
      ...engine.rule.createDeclaredRuleIo(reader),
      ...engine.bpf.createDeclaredBpfIo(reader),
    }, run),
  };
}

test('in bare V8 the moved modules answer every pinned section as the code answered on Node before it moved', async () => {
  const answers = await sections(loadBare(MODULES).exports);
  for (const [name, value] of Object.entries(answers)) assert.deepEqual(value, FIXTURE[name], name);
});

test('the store reader answers in bare V8 what it answers on Node, over the same store port, with the same calls', () => {
  const run = (engine) => {
    const calls = [];
    const units = [
      { family: 'form', key: 'f1', group: { family: 'form', root: { id: '1' }, consumerState: { children: ['c'] }, publication: { state: 'confirmed' } } },
      { family: 'rule', key: 'r1', attempt: { root: { id: '2' } } },
      { family: 'dashboard', key: 'd1', group: { family: 'dashboard', consumerState: { managed: [] } } },
      { family: 'view', key: 'v1', invalid: 'bad' },
    ];
    const loaded = { units: () => units };
    const bindings = {
      isStoreEnvironment: (env) => { calls.push(['isStoreEnvironment', env]); return env !== 'x'; },
      discoverManagedStore: (args) => { calls.push(['discover', args.workspaceDir]); return args.workspaceDir === 'none' ? { absent: true } : { loaded }; },
      managedManifestView: (l) => { calls.push(['view', !!l]); return { groups: [{ family: 'form', key: 'f1' }, { family: 'dashboard', key: 'd1' }], pending: [{ family: 'rule', key: 'r1' }] }; },
      readManagedManifest: () => { calls.push(['readManagedManifest']); return { invalid: true }; },
      storeFileName: (fp, app, sol) => `${fp}.${app}.${sol}.json`,
    };
    const api = engine.createDeclaredStoreRead({ ...STORE_PORTS, bindings, files: { resolve: (p) => `/abs/${p}`, basename: (p) => p.split('/').pop(), dirname: (p) => p.split('/').slice(0, -1).join('/') } });
    const answer = (fn) => vectors.outcome(fn);
    const args = { file: 'ws/fp.app.sol.json', environment: 'https://contoso.crm.dynamics.com', appUniqueName: 'app', solutionUniqueName: 'sol' };
    return vectors.plain({
      verify: answer(() => api.readVerifyManifest({ workspaceDir: 'ws', environment: 'https://contoso.crm.dynamics.com' })),
      verifyAbsent: answer(() => api.readVerifyManifest({ workspaceDir: 'none', environment: 'https://contoso.crm.dynamics.com' })),
      verifyNotStore: answer(() => api.readVerifyManifest({ environment: 'x' })),
      file: answer(() => api.readManagedFormFile(args)),
      fileDashboard: answer(() => api.readManagedFormFile(args, 'dashboard')),
      fileWrongName: answer(() => api.readManagedFormFile({ ...args, file: 'ws/other.json' })),
      fileEmpty: answer(() => api.readManagedFormFile({ ...args, file: '' })),
      calls,
    });
  };
  const onNode = run(require('../../engine/managed/declared-store-read.js'));
  assert.equal(onNode.verify.value.groups[0].consumerState.children[0], 'c');
  assert.deepEqual(run(loadBare({ storeRead: MODULES.storeRead }).exports.storeRead), onNode);
});

test('a mutant that reaches a Node global fails the bare proof, in every moved module', async () => {
  for (const [name, rel] of Object.entries(MODULES)) {
    const mutant = (abs, source) => (abs.endsWith(path.normalize(rel)) ? source.replace("'use strict';", "'use strict'; process.cwd();") : source);
    assert.throws(() => loadBare(MODULES, { transform: mutant }), (e) => /process is not defined/.test(e && e.message), name);
  }
  // A reach made only when a restore runs fails the answers, not the load.
  const atCall = (abs, source) => (abs.endsWith(path.normalize(MODULES.view)) ? source.replace('portsNow().store.readManagedFormFile({', '(Buffer.alloc(0), portsNow()).store.readManagedFormFile({') : source);
  const answers = await sections(loadBare(MODULES, { transform: atCall }).exports);
  assert.notDeepEqual(answers.restoreViewsCharts, FIXTURE.restoreViewsCharts);
  assert.match(answers.restoreViewsCharts.views.answer.threw.message, /Buffer is not defined/);
});

test('each factory refuses a host that hands it no port, by name, before it reads the store or calls the SDK', async () => {
  const engine = loadBare(MODULES).exports;
  const refused = (e) => e.code === 'PORT_MISSING';
  for (const [make, restore] of [
    [() => engine.form.createDeclaredFormIo({}), 'restoreManagedForms'],
    [() => engine.view.createDeclaredViewIo({}), 'restoreManagedViews'],
    [() => engine.chart.createDeclaredChartIo({}), 'restoreManagedCharts'],
    [() => engine.dashboard.createDeclaredDashboardIo({ store: {} }), 'restoreManagedDashboards'],
    [() => engine.rule.createDeclaredRuleIo(null), 'restoreManagedRules'],
    [() => engine.bpf.createDeclaredBpfIo({ store: { readManagedFormFile: 'not a function' } }), 'restoreManagedBpfs'],
  ]) {
    const sdk = vectors.scriptedSdk();
    await assert.rejects(make()[restore]({ sdk, spec: {}, file: 'f', validate: vectors.validators.ok }), refused, restore);
    assert.deepEqual(sdk.calls, [], restore);
  }
  const store = engine.storeRead.createDeclaredStoreRead({ ...STORE_PORTS, files: undefined });
  assert.throws(() => store.readVerifyManifest({ environment: 'https://contoso.crm.dynamics.com' }), refused);
  // Checks of its own arguments come first, as before: a missing file path is the store reader's own refusal.
  assert.throws(() => store.readManagedFormFile({ file: '' }), (e) => e.code === 'managed-manifest-unusable');
  assert.deepEqual(vectors.plain(store.committedUnits(null, 'form')), { groups: { map: [] }, pending: [], invalid: [] });
  const fragments = engine.fragments.createManagedFragments({ files: {} });
  assert.equal(fragments.settleFragments('out', { items: [] }), null);
  assert.throws(() => fragments.settleFragments('out', { app: 'a', items: [{ family: 'form', key: 'k', reason: 'r', needs: [], paste: {} }] }), refused);
});
