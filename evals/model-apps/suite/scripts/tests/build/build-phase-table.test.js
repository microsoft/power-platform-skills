'use strict'; // @test area=build layer=unit kind=pin
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The build's step table (sdk-build.js BUILD_STEPS), its driver (driveBuildSteps), and the two kinds of state a call of the build uses.
// The table fixes the order of the steps and nothing else; each step decides for itself, when reached, whether it does anything
// (build-step-decisions.test.js pins those decisions). One call of runSdkBuild is one attempt: the caller that retries a halted build
// (build-model-app.js) shares some of its objects with every attempt by reference and makes a new options bag for each.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { BUILD_STEPS, driveBuildSteps } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { PHASES } = require('../../../../../../plugins/model-apps/engine/support/stages.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { mapLimit } = require('../../../../../../plugins/model-apps/engine/support/map-limit.js');

test('the step table names each step, its phase and its function, in the order the build runs them', () => {
  assert.deepEqual(BUILD_STEPS.map(({ id, phase, run }) => [id, phase, run.name]), [
    ['unpublished-work', null, 'unpublishedWorkStep'],
    ['solution', 'solution', 'solutionStep'],
    ['solution-version', 'solution', 'solutionVersionStep'],
    ['fresh-table-reads', null, 'freshTableReadsStep'],
    ['data-model', 'data-model', 'dataModelStep'],
    ['field-security-profiles', 'data-model', 'fieldSecurityProfilesStep'],
    ['configuration', 'data-model', 'configurationStep'],
    ['entity-sets', null, 'entitySetsStep'],
    ['sample-data', 'sample-data', 'sampleDataStep'],
    ['web-resources', 'web-resources', 'webResourcesStep'],
    ['form-order-spec', null, 'formOrderSpecStep'],
    ['exact-main-forms', null, 'exactMainFormsStep'],
    ['recover-undeclared', 'views', 'recoverUndeclaredStep'],
    ['views', 'views', 'viewsStep'],
    ['quick-find', 'views', 'quickFindStep'],
    ['default-view-enrichment', 'views', 'defaultViewEnrichmentStep'],
    ['charts', 'charts', 'chartsStep'],
    ['forms', 'forms', 'formsStep'],
    ['business-rules', 'business-rules', 'businessRulesStep'],
    ['business-process-flows', 'business-process-flows', 'businessProcessFlowsStep'],
    ['commands', 'commands', 'commandsStep'],
    ['dashboards', 'dashboards', 'dashboardsStep'],
    ['app-shell', 'app-shell', 'appShellStep'],
    ['pages', 'pages', 'pagesStep'],
    ['app-new-look', 'app-shell', 'appNewLookStep'],
    ['app-header-navigation-refresh', 'app-shell', 'appHeaderNavigationRefreshStep'],
    ['ai-features', 'ai-features', 'aiFeaturesStep'],
    ['security', 'security', 'securityStep'],
    ['publish', 'publish', 'publishStep'],
  ]);
  assert.deepEqual([...new Set(BUILD_STEPS.map((s) => s.phase).filter(Boolean))], PHASES, 'the phases appear in the order of PHASES');
  assert.equal(new Set(BUILD_STEPS.map((s) => s.run)).size, BUILD_STEPS.length, 'every step has a function of its own');
  assert.ok(Object.isFrozen(BUILD_STEPS), 'the table cannot be reordered or spliced');
  for (const s of BUILD_STEPS) assert.ok(Object.isFrozen(s), s.id);
});

test('the driver runs steps that return nothing without waiting, and waits on the very promise a step returns before the next', async () => {
  const trail = [];
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const steps = [
    { id: 'a', run: () => { trail.push('a'); return undefined; } },
    { id: 'b', run: () => { trail.push('b'); return undefined; } },
    { id: 'c', run: () => { trail.push('c'); return held; } },
    { id: 'd', run: () => { trail.push('d'); return undefined; } },
  ];
  const driving = driveBuildSteps(steps, {}, {});
  assert.deepEqual(trail, ['a', 'b', 'c'], 'the steps before the first promise ran within the call; the one after it waits');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(trail, ['a', 'b', 'c'], 'and keeps waiting while the promise is pending');
  release();
  await driving;
  assert.deepEqual(trail, ['a', 'b', 'c', 'd']);
});

// A minimal call in which no phase is selected: each step's own decision says no, or the step is a statement between phases.
const nothingSelected = () => ({
  callInputs: { spec: { entities: [] }, opts: {}, sdk: {}, provision: {}, apply: true, sampleData: false, publish: false, phases: [], has: () => false, emit: () => undefined, concurrency: 4 },
  attemptState: { sol: {}, runner: {}, result: { created: {} }, configurationRun: null, stable: null, publishInPhase8: false, dataModel: { entities: {} } },
});

test('a step that does no work returns undefined synchronously, so the driver does not wait on it', () => {
  const { callInputs, attemptState } = nothingSelected();
  for (const s of BUILD_STEPS) assert.equal(s.run(callInputs, attemptState), undefined, s.id);
});

test('a step whose work is one call returns that call\'s own promise', () => {
  const { callInputs, attemptState } = nothingSelected();
  const pending = Promise.resolve('the version is set');
  const runner = { run: () => pending };
  const version = BUILD_STEPS.find((s) => s.id === 'solution-version');
  const sol = { uniqueName: 'ContosoSol', version: '1.0.0.1' };
  assert.equal(version.run({ ...callInputs, has: (p) => p === 'solution' }, { ...attemptState, sol, runner, configurationRun: {} }), pending);
  // The solution step's call is the provisioner's (entity-provision.js provisionSolution), read by the build as it loads and handed to
  // the step in its defaults (host/sdk-build.js nodeWriterDefaults provisioning): a fresh process stands one in before the build loads
  // and compares what the step returns with what it returned.
  const { execFileSync } = require('node:child_process');
  const lib = path.join(PLUGIN_ROOT, 'scripts', 'lib');
  const probe = `const ep = require(${JSON.stringify(path.join(lib, '..', 'host', 'entity-provision.js'))});
const pending = Promise.resolve('provisioned');
ep.provisionSolution = () => pending;
const { BUILD_STEPS, nodeWriterDefaults } = require(${JSON.stringify(path.join(lib, '..', 'host', 'sdk-build.js'))});
const solution = BUILD_STEPS.find((s) => s.id === 'solution');
console.log(solution.run({ has: (p) => p === 'solution', defaults: nodeWriterDefaults }, { sol: {}, runner: {} }) === pending);`;
  assert.equal(execFileSync(process.execPath, ['-e', probe], { encoding: 'utf8' }).trim(), 'true');
});

test('the driver hands every step the same two states, and stops at the first that rejects or throws', async () => {
  const callInputs = {};
  const attemptState = {};
  const seen = [];
  const halt = new Error('the step failed');
  const steps = [
    { id: 'a', run: async (c, s) => { seen.push(['a', c, s]); } },
    { id: 'b', run: async (c, s) => { seen.push(['b', c, s]); throw halt; } },
    { id: 'c', run: () => { seen.push(['c']); } },
  ];
  await assert.rejects(driveBuildSteps(steps, callInputs, attemptState), halt);
  assert.deepEqual(seen, [['a', callInputs, attemptState], ['b', callInputs, attemptState]]);
  const thrown = new Error('thrown synchronously');
  const later = [];
  await assert.rejects(driveBuildSteps([{ run: () => { throw thrown; } }, { run: () => { later.push('ran'); } }], callInputs, attemptState), thrown);
  assert.deepEqual(later, []);
});

// What a halted attempt still owes (sdk-build.js runSdkBuildAttempt: owedPublishes, owedPaid, owedLengths) is decided once, by the driver,
// as soon as the failing step's promise has settled — where the step fans out through mapLimit, after its admitted workers have drained —
// and before anything that reacts to the step's failure after the driver does. `owed` is the attempt's own record, as runSdkBuildAttempt makes it.
const owedRecord = () => ({
  tables: new Map([['cnt_project', ['view', 'v-project', ['default views of cnt_project']]]]),
  paid: false,
  lengths: new Map([['cnt_task', { table: 'cnt_task', column: 'cnt_name', asked: 120, tried: true }]]),
  barrier: createPublicationBarrier(),
  carriedIn: 0,
});

test('the driver settles a halt\'s debts when the failing step has settled: what changes the record after that does not reach the error', async () => {
  const owed = owedRecord();
  owed.tables.set('cnt_task', ['view', 'v-task', ['default views of cnt_task']]);
  const halt = new Error('publish down');
  const steps = [{
    id: 'publish',
    run: () => {
      const failing = (async () => { await null; throw halt; })();
      // Registered after the driver's own wait on the step: it runs when the step has failed, after the driver has seen it.
      queueMicrotask(() => failing.catch(() => {
        owed.barrier.block('cnt_task', 'blocked after the step failed');
        owed.paid = true;
        owed.lengths.clear();
      }));
      return failing;
    },
  }];
  await assert.rejects(driveBuildSteps(steps, {}, { owed }), halt);
  assert.equal(owed.barrier.allow('cnt_task', 'probe'), false, 'the barrier was changed after the step failed');
  assert.deepEqual(halt.owedPublishes, [['view', 'v-project', ['default views of cnt_project']], ['view', 'v-task', ['default views of cnt_task']]]);
  assert.equal(halt.owedPaid, false);
  assert.deepEqual(halt.owedLengths, [{ table: 'cnt_task', column: 'cnt_name', asked: 120, tried: true }]);
});

test('the driver settles a halt\'s debts once the failing step\'s mapLimit workers have drained: a sibling worker that saves after the first rejection is owed', async () => {
  const owed = owedRecord();
  const halt = new Error('view refused');
  const steps = [{
    id: 'views',
    run: () => mapLimit(['refused', 'saved later'], 2, async (item) => {
      if (item === 'refused') throw halt;
      await new Promise((resolve) => setImmediate(resolve));
      owed.tables.set('cnt_task', ['view', 'v-task', ['view Open Tasks']]);
      return item;
    }),
  }];
  await assert.rejects(driveBuildSteps(steps, {}, { owed }), halt);
  assert.deepEqual(halt.owedPublishes.map(([, id]) => id), ['v-project', 'v-task']);
});

// The two attempts run in a process of their own (helpers/attempt-state-retry-child.js), which wraps the attempt-state factory before
// the build is loaded: the build itself has no observer of its state.
test('two attempts of one retrying build: the caller shares its own objects with both by reference; each attempt gets new options and makes its own state', () => {
  const { spawnSync } = require('node:child_process');
  const run = spawnSync(process.execPath, [path.join(SORTED_TESTS_DIR, 'helpers', 'attempt-state-retry-child.js')], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^ok$/m, run.stderr);
});

// The phase list is read by every entry script before it decides anything, so requiring it must stay cheap: it names the phases and
// refuses an unknown one, and that refusal is the only thing it takes from the build's error vocabulary — not the retry policy, and not
// the HTTP client the policy reads its answers through.
test('requiring the phase list loads neither the retry policy nor the HTTP client', () => {
  const { execFileSync } = require('node:child_process');
  const probe = `require(${JSON.stringify(path.join(PLUGIN_ROOT, 'engine', 'support', 'stages.js'))});`
    + "console.log(JSON.stringify(Object.keys(require.cache).map((k) => require('path').basename(k))));";
  const loaded = JSON.parse(execFileSync(process.execPath, ['-e', probe], { encoding: 'utf8' }));
  assert.ok(loaded.includes('stages.js'));
  assert.deepEqual(loaded.filter((name) => ['retry-policy.js', 'sdk-http-client.js', 'http-client.js'].includes(name)), []);
  const { resolvePhases } = require('../../../../../../plugins/model-apps/engine/support/stages.js');
  assert.throws(() => resolvePhases({ only: ['nope'] }), (err) => err.transient === false && /unknown phase\(s\): nope/.test(err.message));
});
