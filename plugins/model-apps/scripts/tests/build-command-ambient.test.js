'use strict'; // @test area=build layer=unit kind=pin
// Run build-setup.test.js (client workflow gate and retry barrier identities) and app-build-lease.test.js alongside these captures when rethreading the command.

const assert = require('node:assert/strict');
const test = require('node:test');
const { appFiles, command, watch } = require('./helpers/build-command-capture.js');
const { makeOrg, spec } = require('./helpers/route-oracle-org.js');
const { buildModelApp } = require('../build-model-app.js');
const engine = require('../lib/sdk-build.js');
const maker = require('../lib/maker-sdk.js');
const features = require('../../engine/contract/declared-features.js');
const gates = require('../lib/publication-barrier.js');
const observers = require('../lib/managed-feature-contract.js');
const workflow = require('../lib/deferred-workflow-gate.js');
const http = require('../lib/sdk-http-client.js');
const journal = require('../lib/build-journal.js');
const language = require('../lib/entity-provision.js');
const budget = require('../../engine/transport/throttle-budget.js');
const { useOldRouteSeam } = require('./helpers/old-route-seam.js');
useOldRouteSeam('on the engine host its first failure is: today the build captures its entry-local client, socket and runner and opens groups before the two-argument attempt');

test('today the build captures its entry-local client, socket and runner and opens groups before the two-argument attempt', async (t) => {
  const trace = [];
  const app = spec({ minimumPluginVersion: '2.25.0', environmentVariables: [{ schemaName: 'contoso_Seed', type: 'string' }] });
  const files = appFiles(app);
  const org = makeOrg({ org: { configuration: true } });
  const sdks = [];
  const seen = {};
  const attempts = [];
  const real = engine.runSdkBuild;
  t.mock.method(http, 'createAzHttpClient', () => assert.fail('the entry must compose the offline client it was given'));
  t.mock.method(language, 'resolveAuthoringLanguage', () => { trace.push('language'); return 1033; });
  watch(t, budget, 'makeThrottleBudget', () => trace.push('budget'), (x) => { seen.budget = x; });
  watch(t, gates, 'createPublicationBarrier', () => trace.push('barrier'), (barrier) => {
    seen.barrier = barrier;
    watch(t, barrier, 'gateRequest', ([request]) => assert.equal(request, seen.observed), (screened) => { seen.screened = screened; });
  });
  watch(t, observers, 'createAttemptSendObserver', () => trace.push('observer'), (observer) => {
    seen.observer = observer;
    watch(t, observer, 'wrap', ([request]) => assert.equal(request, entry.offline.request), (wrapped) => { seen.observed = wrapped; });
  });
  watch(t, features, 'declaredFeatureOn', ([role]) => trace.push(`role ${role}`));
  watch(t, workflow, 'createDeferredWorkflowGate', () => trace.push('workflow'), (gate) => { seen.workflow = gate; });
  watch(t, engine, 'protectedConfigurationInPlay', () => trace.push('protected predicate'));
  watch(t, maker, 'createMakerSdk', () => trace.push('sdk'), (sdk, [opts]) => {
    sdks.push({ sdk, opts });
    watch(t, sdk, 'initWorkspace', () => trace.push('init'));
  });
  watch(t, journal, 'openJournal', () => trace.push('journal'));
  watch(t, engine, 'openBuildBindingGroups', () => trace.push('groups'), (x) => { seen.groups = x; });
  t.mock.method(engine, 'runSdkBuild', (...args) => {
    trace.push('attempt');
    attempts.push(args);
    return real(...args);
  });
  const entry = command('build-model-app.js', {
    org, trace, argv: ['--env', org.origin, '--spec', `@${files.specPath}`, '--apply', '--non-interactive', '--allow-destructive'],
  });
  t.mock.method(engine, 'runSdkBuild', () => assert.fail('the entry loaded its runner before this replacement'));
  const r = await entry.run();
  assert.equal(r.exit, 0, r.stderr);
  const traceBeforeAttempt = trace.slice(0, trace.indexOf('attempt') + 1);
  assert.deepEqual(traceBeforeAttempt, [
    'role forms', 'role dashboards', 'role rules', 'role bpf', 'transport', 'auth', 'language',
    'budget', 'barrier', 'observer', 'role rules', 'workflow', 'protected predicate', 'client', 'sdk', 'sdk', 'init', 'init', 'journal', 'groups', 'attempt',
  ]);
  assert.equal(trace.filter((s) => s === 'groups').length, 1);
  assert.equal(attempts.length, 1);
  assert.equal(attempts[0].length, 2);
  const [actualSpec, opts] = attempts[0];
  assert.deepEqual(actualSpec, app);
  assert.equal(opts.sdk, sdks[0].sdk);
  assert.equal(opts.provisionSdk, sdks[1].sdk);
  assert.equal(opts.bindingGroups, seen.groups);
  assert.equal(opts.transport, entry.offline);
  assert.equal(opts.publicationBarrier, seen.barrier);
  assert.equal(opts.sendObserver, seen.observer);
  assert.equal(opts.workflowEffectGate, seen.workflow);
  assert.equal(opts.throttle, seen.budget);
  assert.equal(entry.cliClients.length, 1);
  assert.equal(entry.cliClients[0].opts.request, seen.screened);
  assert.ok(sdks.every(({ opts: sdkOpts }) => sdkOpts.httpClient === entry.cliClients[0].client));
  assert.deepEqual(org.unexpected, []);
});

test('today deps.runBuild intercepts both CLI-style attempts with two arguments and one binding group', async (t) => {
  const app = spec();
  const files = appFiles(app);
  const trace = [];
  const calls = [];
  const org = makeOrg();
  const sdk = maker.createMakerSdk({
    instanceUrl: org.origin, workspaceStorage: maker.createNodeWorkspaceStorage(files.workspace),
    httpClient: http.createAzHttpClient(org.origin, { request: org.request, getToken: () => 'offline-command-token' }),
  });
  t.after(() => sdk.dispose());
  await sdk.initWorkspace();
  let groups;
  watch(t, engine, 'openBuildBindingGroups', () => trace.push('groups'), (x) => { groups = x; });
  // Reload the entry so the watch sees its destructured binding. No timers are needed: the caller supplies the wait.
  const { buildModelApp: build } = command('build-model-app.js', { org, trace, argv: [] }).cli.exports;
  assert.notEqual(build, buildModelApp);
  const result = await build(app, {
    apply: true, env: org.origin, appDir: files.root, workspaceDir: files.workspace, nonInteractive: true,
    allowDestructive: true, retryDelayMs: 0,
  }, {
    sdk, provisionSdk: sdk, log() {},
    sleep: async () => trace.push('wait'),
    runBuild(...args) {
      trace.push('run');
      calls.push(args);
      if (calls.length === 1) throw new engine.BuildHalt('service unavailable', { phase: 'data-model', statusCode: 503, retry: 'service' });
      return { ok: true, dryRun: false, created: {} };
    },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(trace, ['groups', 'run', 'wait', 'run']);
  assert.notEqual(calls[0][1], calls[1][1], 'each attempt gets fresh options with the same SDK and binding group');
  for (const args of calls) {
    assert.equal(args.length, 2);
    assert.equal(args[0], app);
    assert.equal(args[1].sdk, sdk);
    assert.equal(args[1].provisionSdk, sdk);
    assert.equal(args[1].bindingGroups, groups);
  }
});
