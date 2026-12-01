'use strict'; // @test area=build layer=entry kind=pin

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { runEntry, TOKEN } = require('./helpers/reach-cli.js');
const { ENVIRONMENT, answerWith, makeOrg, spec } = require('./helpers/route-oracle-org.js');
const { markReach } = require('./helpers/build-reach.js');
const dataverseAuth = require('../lib/dataverse-auth.js');
const { useOldRouteSeam } = require('./helpers/old-route-seam.js');
useOldRouteSeam('on the engine host its first failure is: build, data and inline verification share setup only within one invocation');

test('build, data and inline verification share setup only within one invocation', async (t) => {
  const steps = [];
  const calls = (name) => steps.filter((step) => step.name === name);
  const hits = [];
  const watch = (owner, key, name, effect) => {
    const real = owner[key];
    t.mock.method(owner, key, function (...args) {
      const step = { name, args, receiver: this };
      steps.push(step);
      step.result = Reflect.apply(real, this, args);
      if (effect) effect(step);
      return step.result;
    });
  };
  const maker = require('../lib/maker-sdk.js');
  watch(maker, 'createNodeWorkspaceStorage', 'storage');
  watch(maker, 'createMakerSdk', 'sdk', ({ result }) => {
    watch(result, 'initWorkspace', 'init');
    watch(result, 'dispose', 'dispose sdk');
  });
  const budget = require('../../engine/transport/throttle-budget.js');
  watch(budget, 'makeThrottleBudget', 'budget');
  const barrier = require('../lib/publication-barrier.js');
  watch(barrier, 'createPublicationBarrier', 'barrier', ({ result }) => watch(result, 'gateRequest', 'screen socket'));
  const contract = require('../lib/managed-feature-contract.js');
  watch(contract, 'createAttemptSendObserver', 'observer', ({ result }) => watch(result, 'wrap', 'observe socket'));
  const workflow = require('../lib/deferred-workflow-gate.js');
  watch(workflow, 'createDeferredWorkflowGate', 'workflow', ({ result }) => watch(result, 'bind', 'bind workflow'));
  const managed = require('../lib/managed-create-transport.js');
  watch(managed, 'createDeferredManagedCreateGate', 'managed', ({ result }) => watch(result, 'bind', 'bind managed'));
  watch(managed, 'composeWriteGates', 'compose gates');
  const bridge = require('../lib/configuration-create-bridge.js');
  watch(bridge, 'attachConfigurationCreateBridge', 'attach bridge');
  const writer = require('../lib/configuration-create-writer.js');
  watch(writer, 'configurationCreateBridgeOf', 'find bridge');
  watch(writer, 'createDefaultConfigurationWriter', 'config writer', () => markReach(hits, 'configuration.writer'));
  const runtime = require('../lib/configuration-build.js');
  watch(runtime, 'createConfigurationRuntime', 'config runtime');
  const dashboard = require('../lib/dashboard-reconcile.js');
  watch(dashboard, 'settleDeclaredDashboard', 'dashboard', () => markReach(hits, 'dashboard.settle'));
  watch(dashboard, 'publishDeclaredDashboard', 'dashboard publish', () => markReach(hits, 'dashboard.publish'));
  const rules = require('../lib/rule-settlement.js');
  watch(rules, 'settleDeclaredRule', 'rule', () => markReach(hits, 'workflow.rule'));
  const stable = require('../lib/creates-stable-build.js');
  watch(stable, 'createStableCreates', 'stable', () => markReach(hits, 'managed.stable-create'));
  const publisher = require('../lib/managed-scope-publisher.js');
  watch(publisher, 'createManagedTablePublisher', 'table publisher');
  const resources = require('../lib/web-resource-reconcile.js');
  watch(resources, 'applyWebResourceUpdate', 'web resource', () => markReach(hits, 'web-resource.declared'));
  const theme = require('../../engine/features/app/app-theme.js');
  watch(theme, 'applyDeclaredAppTheme', 'theme', () => markReach(hits, 'theme.apply'));
  watch(theme, 'verifyAppTheme', 'theme proof', () => markReach(hits, 'theme.verify'));
  const verify = require('../verify-model-app.js');
  watch(verify, 'readerFor', 'verify reader', () => markReach(hits, 'verify.inline'));
  watch(verify, 'isolatedReaderFor', 'isolate factory');
  const page = require('../lib/genpage-sdk.js');
  watch(page, 'makeGenpageSdk', 'page backend', ({ result }) => watch(result, 'dispose', 'dispose page'));
  const verifySpec = require('../lib/verify-spec.js');
  watch(verifySpec, 'verifySpec', 'verify');
  const journal = require('../lib/build-journal.js');
  watch(journal, 'openJournal', 'journal');
  const sdkBuild = require('../lib/sdk-build.js');
  watch(sdkBuild, 'protectedConfigurationInPlay', 'protected predicate');
  watch(sdkBuild, 'openBuildBindingGroups', 'binding groups');
  const real = sdkBuild.runSdkBuild;
  let retry;
  t.mock.method(sdkBuild, 'runSdkBuild', (...args) => {
    steps.push({ name: 'attempt', args });
    if (retry) {
      // The command's own retry loop chooses whether to try again. Inject the failure at its attempt boundary rather
      // than causing an HTTP retry, which would not exercise the lifetime of the command's setup.
      retry = false;
      throw new sdkBuild.BuildHalt('service unavailable', { phase: 'data-model', statusCode: 503, retry: 'service' });
    }
    return real(...args);
  });
  const http = require('../lib/sdk-http-client.js');
  const httpOffline = { ...http, createAzHttpClient(env, opts = {}) {
    const result = http.createAzHttpClient(env, { ...opts, getToken: () => TOKEN, sleep: async () => {} });
    steps.push({ name: 'client', args: [env, opts], result });
    return result;
  } };
  const entity = require('../lib/entity-provision.js');
  const features = require('../../engine/contract/declared-features.js');
  watch(features, 'declaredFeatureOn', 'feature predicate');
  const { setTimeout: nativeTimeout } = globalThis;
  t.mock.method(globalThis, 'setTimeout', function (fn, delay, ...args) {
    // Let the retry loop observe its normal wait request without sleeping.
    if (steps.at(-1)?.name === 'attempt' && calls('attempt').length === 1 && !retry && delay >= 3000 && delay < 4000) {
      steps.push({ name: 'retry wait', args: [delay] });
      return queueMicrotask(() => fn(...args));
    }
    return nativeTimeout(fn, delay, ...args);
  });

  const cold = spec({
    minimumPluginVersion: '2.25.0',
    environmentVariables: [{ schemaName: 'contoso_Seed', type: 'string' }],
  });
  const producers = spec({
    minimumPluginVersion: cold.minimumPluginVersion,
    environmentVariables: cold.environmentVariables,
    createIdentity: 'stable-v1',
    app: { theme: { basePaletteColor: '#0f6cbd' } },
    entities: [{ ...cold.entities[0], columns: [
      { schemaName: 'contoso_status', displayName: 'Status', type: 'Choice', options: ['Open', 'Closed'] },
      { schemaName: 'contoso_notes', displayName: 'Notes', type: 'Memo' },
    ] }],
    businessRules: [{ entity: 'contoso_project', name: 'Hide notes', reconcile: 'declared',
      conditions: [{ key: 'closed', field: 'contoso_status', operator: 'Equals', value: '100000001', dataType: 'Picklist' }],
      actions: [{ key: 'hide', type: 'SetVisibility', field: 'contoso_notes', visible: false }],
    }],
    views: [{ entity: 'contoso_project', name: 'Projects', reconcile: 'declared', activeOnly: false, columns: ['contoso_name'] }],
    dashboards: [{ name: 'Status board', reconcile: 'declared', tiles: [{ key: 'status', type: 'iframe', url: 'https://contoso.example/status', name: 'Status' }] }],
    webResources: [{ name: 'contoso_/check.js', displayName: 'Check', type: 'js', content: 'void 0;', reconcile: 'declared' }],
  });
  const rows = [
    { name: 'build', args: [], expectedAttempts: 1 },
    { name: 'retry', args: [], retry: true, expectedAttempts: 2 },
    { name: 'build with inline verify', args: ['--verify'], verify: true, expectedAttempts: 1 },
    { name: 'declared producers with inline verify', args: ['--publish', '--verify'], producers: true, verify: true, expectedAttempts: 1 },
    { name: 'data', args: ['--stage', 'data'], protected: true, expectedAttempts: 1 },
    { name: 'data with inline verify', args: ['--stage', 'data', '--verify'], protected: true, verify: true, expectedAttempts: 1, missingApp: true },
    { name: 'protected changed-only with inline verify', args: ['--changed-only', '--verify'], protected: true, verify: true, expectedAttempts: 1, changedOnly: true },
  ];
  let prior;
  for (const row of rows) {
    const app = makeTempDir('build-setup-');
    const specPath = path.join(app, 'app-spec.json');
    fs.writeFileSync(specPath, JSON.stringify(row.producers ? producers : row.protected ? { ...cold, configurationIdentity: 'stable-v1' } : cold));
    const org = row.producers ? null : makeOrg({ org: { configuration: true } });
    const answer = row.producers ? answerWith({ org: { configuration: true }, themeDefinitions: true, workflows: true }) : null;
    const shared = {};
    const request = org ? org.request : async ({ url, method, headers, body }) => {
      const { pathname, search } = new URL(url);
      const response = await answer({
        url, method, headers, path: decodeURIComponent(pathname + search).replace(/^\/api\/data\/v9\.\d/, ''), text: body == null ? '' : String(body),
      }, shared);
      assert.ok(response, `${method} ${pathname}: fixture must answer every send`);
      return { statusCode: response.status, headers: response.headers, body: response.body };
    };
    steps.length = 0;
    hits.length = 0;
    retry = row.retry === true;
    const run = await runEntry('build-model-app.js', {
      argv: ['--env', ENVIRONMENT, '--spec', `@${specPath}`, '--apply', '--non-interactive', '--allow-destructive', ...row.args],
      request,
      // The build's own reads (the dashboard's provisioned languages, say) go through lib/dataverse-auth.js dataverseRequest, whose
      // token comes from the Azure CLI unless the caller hands in `getToken`. reach-cli replaces only the socket under it, so without
      // this the read asked a signed-in machine for a real token and failed on one that is not signed in.
      auth: {
        preflightAuth: () => { steps.push({ name: 'auth' }); return { ok: true }; },
        dataverseRequest: (envUrl, method, apiPath, body, options = {}) => dataverseAuth.dataverseRequest(envUrl, method, apiPath, body, { ...options, getToken: () => TOKEN }),
      },
      requires: {
        './lib/sdk-http-client.js': httpOffline,
        './lib/entity-provision.js': { ...entity, resolveAuthoringLanguage: () => { steps.push({ name: 'language' }); return 1033; } },
      },
    });
    assert.ifError(run.thrown);
    assert.equal(run.exitCode ?? 0, row.missingApp ? 1 : 0, `${row.name}\n${run.stderr}\n${run.processStderr}`);
    if (row.missingApp) {
      assert.ok(run.payload, `${row.name}\n${run.stdout}\n${run.stderr}\n${run.processStderr}`);
      assert.equal(run.payload.ok, true, 'the data build succeeded');
      assert.equal(run.payload.verify.ok, false, 'the explicit verify checks the app, which data did not build');
    }
    if (row.changedOnly) assert.equal(run.payload?.changedOnly?.decision, 'full');
    if (org) assert.deepEqual(org.unexpected, []);
    const setupOrder = ['auth', 'language', 'budget', 'barrier', 'observer', 'workflow', 'protected predicate',
      ...(row.protected ? ['managed', 'compose gates'] : []),
      'observe socket', 'screen socket', 'client', 'sdk', 'sdk', 'init', 'init', 'attach bridge', 'isolate factory', 'journal'];
    // Isolated reader SDKs can be made later by verify. They must not be mistaken for another setup.
    const setup = steps.filter((s) => setupOrder.includes(s.name) && (!row.producers || !['sdk', 'init'].includes(s.name) || steps.indexOf(s) < steps.indexOf(calls('journal')[0])));
    assert.deepEqual(setup.map((s) => s.name), setupOrder, row.name);
    assert.deepEqual(
      calls('feature predicate').filter((s) => steps.indexOf(s) < steps.indexOf(calls('journal')[0])).map((s) => s.args[0]),
      ['forms', 'dashboards', 'rules', 'bpf', 'rules'],
      row.name,
    );
    const [barrierMade] = calls('barrier');
    const [observer] = calls('observer');
    const [workflowGate] = calls('workflow');
    const [managedGate] = calls('managed');
    const [raw] = calls('client');
    const [solution, provision] = calls('sdk');
    assert.notEqual(solution.result, provision.result);
    assert.notEqual(solution.result.dataverse, provision.result.dataverse);
    assert.equal(solution.args[0].solutionUniqueName, cold.solution.uniqueName);
    assert.equal(provision.args[0].solutionUniqueName, undefined);
    assert.equal(solution.args[0].httpClient, raw.result);
    assert.equal(provision.args[0].httpClient, raw.result);
    const storageOf = (sdk) => calls('storage').findLast((step) => steps.indexOf(step) < steps.indexOf(sdk));
    // The app folder's store reaches the SDK as host/node/workspace-upgrade.js announcingStorage made it: a view over that very
    // store (its prototype) that only checks the folder and says so before a format upgrade's first write.
    const over = (store, storage) => store === storage || Object.getPrototypeOf(store) === storage;
    assert.ok(over(solution.args[0].workspaceStorage, storageOf(solution).result), row.name);
    assert.ok(over(provision.args[0].workspaceStorage, storageOf(provision).result), row.name);
    assert.notEqual(storageOf(solution).args[0], storageOf(provision).args[0]);
    assert.equal(calls('isolate factory')[0].args[1].httpClient, raw.result);
    assert.equal(calls('init')[0].receiver, provision.result);
    assert.equal(calls('init')[1].receiver, solution.result);
    assert.equal(calls('observe socket')[0].receiver, observer.result);
    assert.equal(calls('screen socket')[0].receiver, barrierMade.result);
    assert.equal(calls('screen socket')[0].args[0], calls('observe socket')[0].result);
    assert.equal(raw.args[1].request, calls('screen socket')[0].result);
    if (row.protected) {
      const [combined] = calls('compose gates');
      assert.equal(combined.args[0], workflowGate.result);
      assert.equal(combined.args[1], managedGate.result);
      assert.equal(raw.args[1].workflowEffectGate, combined.result);
    } else assert.equal(raw.args[1].workflowEffectGate, workflowGate.result);
    assert.equal(calls('attach bridge')[0].args[0], solution.result);
    const savedBridge = bridge.configurationCreateBridgeOf(solution.result);
    assert.equal(savedBridge.httpClient, raw.result);
    assert.equal(savedBridge.reader, provision.result);
    assert.equal(savedBridge.workspaceDir, storageOf(provision).args[0]);
    assert.equal(bridge.configurationCreateBridgeOf(provision.result), null);
    assert.equal(bridge.configurationCreateBridgeOf({ ...solution.result }), null);

    const attempts = calls('attempt');
    assert.equal(attempts.length, row.expectedAttempts, row.name);
    assert.equal(calls('retry wait').length, row.retry ? 1 : 0);
    assert.equal(calls('binding groups').length, 1, row.name);
    for (const { args: [, opts] } of attempts) {
      assert.equal(opts.sdk, solution.result);
      assert.equal(opts.provisionSdk, provision.result);
      assert.equal(opts.publicationBarrier, barrierMade.result);
      assert.equal(opts.sendObserver, observer.result);
      assert.equal(opts.workflowEffectGate, workflowGate.result);
      assert.equal(opts.managedCreateGate, managedGate?.result);
      assert.equal(opts.bindingGroups, calls('binding groups')[0].result);
    }
    assert.equal(calls('bind managed').length, row.protected ? 1 : 0);
    assert.equal(calls('bind workflow').length, row.producers ? 1 : 0);
    if (row.producers) {
      const store = calls('binding groups')[0].result.store;
      assert.equal(calls('bind workflow')[0].args[0], store);
      for (const seam of ['dashboard', 'dashboard publish', 'rule', 'stable']) {
        const [call] = calls(seam);
        assert.equal(call.args[0].sdk, provision.result, seam);
        assert.equal(call.args[0].store, store, seam);
        assert.equal(call.args[0].barrier, barrierMade.result, seam);
      }
      assert.equal(calls('dashboard')[0].args[0].sendObserver, observer.result);
      assert.equal(calls('rule')[0].args[0].sendObserver, observer.result);
      assert.equal(calls('rule')[0].args[0].httpClient, provision.result.dataverse.httpClient);
      assert.notEqual(calls('rule')[0].args[0].httpClient, raw.result);
      assert.equal(calls('table publisher')[0].args[0].client, provision.result.dataverse);
      assert.equal(calls('web resource')[0].args[1].sdk, provision.result);
      assert.equal(calls('theme')[0].args[1].sdk, provision.result);
    }
    if (row.protected) {
      assert.equal(calls('bind managed')[0].receiver, managedGate.result);
      assert.equal(calls('bind managed')[0].args[0], calls('binding groups')[0].result.store);
    }
    assert.equal(calls('config runtime').length, 1);
    assert.equal(calls('config runtime')[0].args[0].sdk, solution.result);
    assert.equal(calls('config runtime')[0].args[0].provision, provision.result);
    if (!row.protected) {
      assert.equal(calls('find bridge')[0].args[0], solution.result);
      assert.equal(calls('find bridge')[0].result, savedBridge);
      assert.equal(calls('config writer')[0].args[0].bridge, savedBridge);
    }
    const isolated = calls('sdk').slice(2);
    if (row.producers) {
      // The view and dashboard first serialize create bodies without sending. Unlike those workspaces, verify's
      // separate dashboard and theme readers must send through the run's existing raw client.
      assert.deepEqual(isolated.map(({ args: [opts] }) => {
        const storage = calls('storage').find((step) => step.result === opts.workspaceStorage);
        const prefix = path.basename(storage.args[0]).replace(/-(?:\d+-)?[a-z\d]{6}$/i, '');
        return [prefix, !!opts.themeReads, opts.httpClient === raw.result];
      }), [
        ['create-body', false, false], ['create-body', false, false],
        ['verify-dashboard', false, true], ['verify-theme', true, true],
        ['verify-dashboard', false, true], ['verify-dashboard', false, true],
      ]);
      assert.equal(new Set(calls('sdk').map((s) => s.result)).size, 8);
      const verifyTheme = calls('theme proof').find((s) => s.args[1].sdk !== provision.result);
      assert.equal(verifyTheme.args[1].sdk, isolated.find((s) => s.args[0].themeReads).result);
      const disposed = calls('dispose sdk').map((s) => s.receiver);
      assert.deepEqual(disposed.slice(-2), [solution.result, provision.result]);
      assert.deepEqual(new Set(disposed.slice(0, -2)), new Set(isolated.map((s) => s.result)));
      const verifyStarted = steps.indexOf(calls('verify')[0]);
      for (const [i, { result }] of isolated.entries()) {
        assert.equal(steps.indexOf(calls('dispose sdk').find((s) => s.receiver === result)) < verifyStarted, i < 2);
      }
    } else assert.deepEqual(calls('dispose sdk').map((s) => s.receiver), [solution.result, provision.result]);
    assert.equal(calls('verify').length, row.verify ? 1 : 0);
    assert.equal(calls('page backend').length, row.verify ? 1 : 0);
    if (row.verify) {
      assert.equal(calls('verify reader')[0].args[0], provision.result);
      assert.equal(calls('verify reader')[0].args[2].genpage, calls('page backend')[0].result);
      assert.equal(calls('verify')[0].args[1], calls('verify reader')[0].result);
      const dropSolution = calls('dispose sdk').find((step) => step.receiver === solution.result);
      assert.equal(calls('dispose page').length, 1);
      assert.ok(steps.indexOf(calls('dispose page')[0]) < steps.indexOf(dropSolution), 'page disposal precedes build SDK disposal');
    }
    assert.deepEqual(hits.map((hit) => hit.seam).sort(), [
      ...(!row.protected ? ['configuration.writer'] : []), ...(row.verify ? ['verify.inline'] : []),
      ...(row.producers ? ['dashboard.settle', 'dashboard.publish', 'workflow.rule', 'managed.stable-create',
        'web-resource.declared', 'theme.apply', 'theme.verify', 'theme.verify'] : []),
    ].sort(), row.name);
    assert.notEqual(prior?.solution, solution.result);
    assert.notEqual(prior?.barrier, barrierMade.result);
    assert.notEqual(prior?.observer, observer.result);
    assert.notEqual(prior?.workflow, workflowGate.result);
    prior = { solution: solution.result, barrier: barrierMade.result, observer: observer.result, workflow: workflowGate.result };
  }
});
