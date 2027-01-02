'use strict'; // @test area=build layer=unit kind=behaviour

const assert = require('node:assert/strict');
const test = require('node:test');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { carriedBy } = require('../helpers/sdk-views.js');
const { markReach, callClock, fresh, binding, measureCall: measure } = require('../helpers/build-reach.js');

const configuration = require('../../../../../../plugins/model-apps/scripts/host/configuration-transport.js');
const workflow = require('../../../../../../plugins/model-apps/scripts/host/workflow-effect-context.js');
const managed = require('../../../../../../plugins/model-apps/scripts/host/managed-create-transport.js');
const { scopeOf, transferRequestScope } = require('../../../../../../plugins/model-apps/engine/context/request-scope.js');
const contractFile = require.resolve('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const workflowFile = require.resolve('../../../../../../plugins/model-apps/scripts/host/workflow-drive.js');
const contextFile = require.resolve('../../../../../../plugins/model-apps/scripts/host/managed-create-context.js');
const writerFile = require.resolve('../../../../../../plugins/model-apps/scripts/host/configuration-create-writer.js');
const artifactsFile = require.resolve('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js');

test('configuration write scope over a view forwards the exact synchronous answer or throw in the send turn; the ambient enter refuses before its send', () => {
  const answer = { sent: true };
  const error = new Error('send failed');
  const events = [];
  const mark = callClock(events);
  const send = (view) => {
    assert.equal(typeof view, 'function', 'the send is handed its view');
    mark('send');
    return answer;
  };
  assert.equal(configuration.withConfigurationWriteView(send), answer);
  mark('returned');
  assert.throws(() => configuration.withConfigurationWriteView(() => { mark('throwing send'); throw error; }), (seen) => seen === error);
  mark('caught');
  // No send-once scope follows an awaited call any more: the ambient enter refuses RUN_SCOPE_MISSING before its send runs.
  assert.throws(() => configuration.withConfigurationWrite(() => { mark('ambient send'); return answer; }), { code: 'RUN_SCOPE_MISSING' });
  assert.deepEqual(events, [['send', 0], ['returned', 0], ['throwing send', 0], ['caught', 0]]);
  assert.equal(configuration.inConfigurationWrite(), false);
});

test('the compiled configuration writer keeps its load-time write scope without a receiver', async (t) => {
  const { compileConfigurationCreateUnit } = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-plan.js');
  const { createStateContext, sealCreateRow } = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-state.js');
  const state = require('../../../../../../plugins/model-apps/scripts/host/configuration-create-state.js');
  const { readDeploymentBindings } = require('../../../../../../plugins/model-apps/scripts/host/configuration-artifacts.js');
  const origin = 'https://contoso.crm.dynamics.com';
  const solution = 'ContosoSetup';
  const spec = { environmentVariables: [{ schemaName: 'contoso_Seed', type: 'string' }] };
  const compiled = compileConfigurationCreateUnit(spec, {
    kind: 'environmentVariable', key: 'contoso_Seed', bindings: readDeploymentBindings(null, spec), solution,
  });
  assert.equal(compiled.ok, true, compiled.reason);
  const reaches = [];
  const error = new Error('raw send failed');
  const events = [];
  let mark;
  const opener = binding(t, configuration, 'withConfigurationWriteView', {
    invoke(real, receiver, args) { markReach(reaches, 'configuration.create-row'); return measure(mark, real, receiver, args); },
  });
  const { createDefaultConfigurationWriter } = fresh(writerFile);
  opener.replace();
  t.mock.method(state, 'sealCreateRow', (...args) => {
    const result = sealCreateRow(...args);
    mark = callClock(events);
    mark('sealed');
    return result;
  });
  const raw = {
    get() { assert.fail('a failed send is not read back'); },
    post(_url, _body, options) {
      assert.equal(this, raw);
      assert.equal(scopeOf(options).configurationWrite, true, 'sent through the write scope\'s view');
      mark('send');
      throw error;
    },
  };
  const writer = createDefaultConfigurationWriter({
    bridge: { httpClient: raw, apiUrl: (p) => `${origin}/api/data/v9.0${p}` },
    dataverse: { get() { assert.fail('a failed send is not read back'); } },
    workspaceDir: makeTempDir('configuration-producer-'),
    context: createStateContext({ environmentUrl: origin, solutionUniqueName: solution, appUniqueName: 'contoso_app' }),
  });
  const result = writer.executeCreateUnit(compiled);
  mark('returned');
  await assert.rejects(result, { code: 'configuration-create-pending' });
  assert.deepEqual(opener.trace, [['lookup before'], ['call before', undefined]]);
  assert.deepEqual(reaches, [{ ev: 'reach', seam: 'configuration.create-row' }]);
  // The writer intentionally wraps a lost answer in its own failure, but the raw send and throw still happen inline.
  assert.deepEqual(events, [['sealed', 0], ['scope', 0], ['send', 0], ['scope threw', 0], ['returned', 0]]);
});

const workflowRecord = {
  token: 'effect', attemptToken: 'attempt', family: 'rule', key: 'contoso_rule', state: 'definitely-unsent',
  effect: 'create', request: { method: 'POST', shape: 'rule-create' },
};

test('a fresh workflow uses the current contract method, a resumed workflow keeps its direct scope', async (t) => {
  const reaches = [];
  const events = [];
  const error = new Error('workflow send failed');
  let mark;
  const lower = binding(t, workflow, 'withWorkflowEffectView', {
    invoke(real, receiver, args) {
      markReach(reaches, 'workflow.scope');
      return measure(mark, real, receiver, args);
    },
  });
  const { contract, upper, driverModule } = fresh(contractFile, (contract) => {
    const upper = binding(t, contract, 'withWorkflowEffect', {
      invoke(real, receiver, args) {
        assert.equal(receiver, contract);
        markReach(reaches, 'workflow.effect.fresh');
        return measure(mark, real, receiver, args);
      },
    });
    return { contract, upper, driverModule: fresh(workflowFile) };
  });
  lower.replace();
  upper.replace();
  const store = {
    readGroup: () => ({ pending: { token: 'attempt', baseGeneration: 0 }, effects: [] }),
    recordWorkflowEffect() { mark('record'); return workflowRecord; },
  };
  const driver = driverModule.createWorkflowDriver({ store, family: 'rule', key: 'contoso_rule', conditionalEdits: true });

  for (const resumed of [false, true]) {
    events.length = 0;
    mark = callClock(events);
    const result = driver.sendOnce('attempt', resumed ? workflowRecord : null, workflowRecord, (_child, view) => {
      mark('send');
      let scope;
      view({ get: (_path, options) => { scope = scopeOf(options); } }).get('workflows');
      assert.equal(scope.workflowEffect.effect.token, workflowRecord.token, 'the write is handed a view in its effect');
      throw error;
    });
    mark('returned');
    assert.equal(await result, error);
    mark('settled');
    assert.deepEqual(events, resumed
      ? [['scope', 0], ['send', 0], ['scope returned', 0], ['returned', 0], ['settled', 2]]
      : [['scope', 0], ['record', 0], ['scope', 0], ['send', 0], ['scope returned', 0], ['scope returned', 0], ['returned', 0], ['settled', 4]]);
  }
  assert.deepEqual(lower.trace, [['lookup before'], ['lookup before'], ['call before', undefined], ['call before', undefined]]);
  assert.deepEqual(upper.trace, [['lookup after'], ['call after', contract]]);
  assert.deepEqual(reaches, [
    { ev: 'reach', seam: 'workflow.effect.fresh' },
    { ev: 'reach', seam: 'workflow.scope' }, { ev: 'reach', seam: 'workflow.scope' },
  ]);
});

test('on the engine route a workflow effect opens through its lease\'s workflow port and never looks up the process-wide effect context', async (t) => {
  let ambient = 0;
  const lower = binding(t, workflow, 'withWorkflowEffectView', {
    invoke() { ambient += 1; throw new Error('the engine route looked up the process-wide effect context'); },
  });
  const contract = fresh(contractFile);
  lower.replace();
  let recorded = 0;
  let state = 'definitely-unsent';
  const store = {
    readGroup: () => ({ pending: { token: 'attempt', baseGeneration: 0 }, effects: [] }),
    recordWorkflowEffect() { recorded += 1; return { ...workflowRecord, state }; },
  };
  const child = Object.freeze({ provision: {}, raw: {} });
  const opened = [];
  const ops = Object.freeze({ workflow: Object.freeze({ effect(record, work) { opened.push(record); return work(child); } }) });
  const answer = { sent: true };
  const seen = [];
  assert.equal(await contract.withWorkflowEffect({ store, effect: workflowRecord, ops }, (...args) => { seen.push(args); return answer; }), answer);
  assert.equal(opened.length, 1);
  assert.deepEqual(seen, [[opened[0], child]], 'the write gets the record the port opened and the port\'s own child');
  // A port that is missing or not callable is refused before the effect is recorded: never answered by the process-wide context.
  for (const missing of [null, {}, { workflow: null }, { workflow: {} }, { workflow: { effect: 'open' } }]) {
    await assert.rejects(contract.withWorkflowEffect({ store, effect: workflowRecord, ops: missing }, () => assert.fail('nothing runs')), { code: 'managed-not-settled' });
  }
  assert.equal(recorded, 1, 'a refused port records nothing');
  // A change the attempt already found made is refused before the port opens anything.
  state = 'fulfilled';
  await assert.rejects(contract.withWorkflowEffect({ store, effect: workflowRecord, ops }, () => assert.fail('nothing runs')), { code: 'workflow-effect-fulfilled' });
  assert.equal(opened.length, 1);
  assert.equal(ambient, 0);
});

test('a managed-create run keeps its direct opener, gives the send no child and reports its original value or error', async (t) => {
  const store = { prepareAttemptSet() {} };
  const events = [];
  let mark;
  const opener = binding(t, managed, 'withManagedCreateSetView', {
    invoke(real, receiver, args) {
      assert.equal(args[0].store, store);
      return measure(mark, real, receiver, args);
    },
  });
  const { createManagedCreateContext } = fresh(contextFile);
  opener.replace();
  const ctx = createManagedCreateContext({ store, notFoundCode: 'not-found' });
  const answer = { saved: true };
  const error = new Error('managed send failed');
  for (const failing of [false, true]) {
    events.length = 0;
    mark = callClock(events);
    const result = ctx.run({ attempts: [{ token: 'attempt', epoch: 1 }], classify: () => null }, function (...args) {
      assert.equal(args.length, 1, 'the set\'s view, and nothing else');
      assert.equal(this, null);
      assert.ok(carriedBy(args[0]).managedCreateSet);
      mark('send');
      if (failing) throw error;
      return answer;
    });
    mark('returned');
    const outcome = await result;
    mark('settled');
    assert.equal(outcome.value, failing ? undefined : answer);
    assert.equal(outcome.error, failing ? error : null);
    assert.deepEqual(outcome.facts, []);
    assert.equal(outcome.localError, null);
    assert.deepEqual(events, [
      ['scope', 0], ['send', 0], ['scope returned', 0], ['returned', 0], ['settled', failing ? 2 : 3],
    ]);
  }
  assert.deepEqual(opener.trace, [['lookup before'], ['call before', undefined], ['call before', undefined]]);
});

test('configuration artifacts look up four write scopes at call time without giving them a receiver', async (t) => {
  const { createConfigOrg } = require('../helpers/fake-config-org.js');
  const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
  const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
  const membership = require('../../../../../../plugins/model-apps/engine/managed/membership.js');
  const solution = 'ContosoSetup';
  const org = createConfigOrg({ solution: { uniqueName: solution, version: '1.0.0.0', prefix: 'contoso' } });
  const client = createAzHttpClient(org.origin, {
    request: org.request, getToken: () => 'offline-token', sleep: async () => {}, sendOnce: configuration.configurationSendOnce,
  });
  const sdk = createMakerSdk({
    instanceUrl: org.origin, httpClient: client, solutionUniqueName: solution,
    workspaceStorage: createNodeWorkspaceStorage(makeTempDir('configuration-late-')),
  });
  t.after(() => sdk.dispose());
  await sdk.initWorkspace();

  const events = [];
  const errors = [];
  const error = Object.assign(new Error('send stopped'), { code: 'SEND_STOPPED' });
  let mark;
  let failing = false;
  const opener = binding(t, configuration, 'withConfigurationWriteView', {
    invoke(real, receiver, args) {
      mark = callClock(events);
      try { return measure(mark, real, receiver, args); } catch (seen) { errors.push(seen); throw seen; }
    },
  });
  const artifacts = fresh(artifactsFile);
  opener.replace();
  // The write leaves through the scope's view of the SDK (engine/context/run-scope-gates.js scopedView, `sdk.withTransport`): the
  // watch is put on every view too, and each view's scope is the one its requests carry (helpers/sdk-views.js carriedBy).
  const scopes = new WeakMap();
  const viewsOf = (target, install) => {
    install(target);
    const derive = target.withTransport;
    target.withTransport = (transform, ...rest) => { const v = derive.call(target, transform, ...rest); scopes.set(v, carriedBy(transform)); return viewsOf(v, install); };
    return target;
  };
  const inWrite = (owner) => (scopes.get(owner) || {}).configurationWrite === true;
  const watchSend = (owner, name, sdkAt) => {
    const real = owner[name];
    t.mock.method(owner, name, function (...args) {
      assert.equal(inWrite(sdkAt === undefined ? this : args[sdkAt]), true);
      mark(name);
      if (failing) throw error;
      return Reflect.apply(real, this, args);
    });
  };
  viewsOf(sdk, (target) => { watchSend(target, 'pushArtifact'); watchSend(target, 'setSolutionVersion'); });
  watchSend(membership, 'ensureSolutionComponent', 0);
  const variable = (value) => ({ environmentVariables: [{ schemaName: 'contoso_Seed', type: 'string', defaultValue: value }] });
  const plain = { sdk };
  const rows = [
    { seam: 'create', plan: () => artifacts.planConfiguration(variable('first'), plain), method: 'pushArtifact', ctx: plain },
    { seam: 'update', plan: () => artifacts.planConfiguration(variable('second'), plain), method: 'pushArtifact', ctx: plain },
    { seam: 'version', plan: () => artifacts.planSolutionVersion({ solution: { uniqueName: solution, version: '1.1.0.0' } }, plain), method: 'setSolutionVersion', ctx: plain },
    { seam: 'membership', plan: () => artifacts.planConfiguration(variable('second'), plain), method: 'ensureSolutionComponent', ctx: { sdk, solutionUniqueName: solution } },
  ];
  for (const row of rows) {
    if (row.seam === 'membership') org.sets.get('solutioncomponents').clear();
    for (const fail of [true, false]) {
      events.length = 0;
      errors.length = 0;
      opener.trace.length = 0;
      failing = fail;
      const planned = await row.plan();
      const result = await artifacts.applyConfiguration(planned, row.ctx);
      assert.deepEqual(opener.trace, [['lookup after'], ['call after', undefined]], row.seam);
      assert.deepEqual(events, [['scope', 0], [row.method, 0], [fail ? 'scope threw' : 'scope returned', 0]], row.seam);
      assert.deepEqual(errors, fail ? [error] : [], row.seam);
      if (fail) assert.equal(result.unknown.length + result.refused.length, 1, row.seam);
      else assert.deepEqual([...result.unknown, ...result.refused], [], row.seam);
    }
  }
  assert.deepEqual(org.unexpected, []);
});

test('a publication permit over a view does not join its dispatch mark, but a synchronous mark throw prevents the send; with no view it refuses before the publish', async () => {
  const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
  const { withRequestScope } = require('../../../../../../plugins/model-apps/engine/context/request-scope.js');
  const barrier = createPublicationBarrier();
  const events = [];
  const error = new Error('dispatch mark failed');
  const answer = { statusCode: 204 };
  const req = {
    method: 'POST', url: 'https://contoso.crm.dynamics.com/api/data/v9.0/PublishXml',
    body: JSON.stringify({ ParameterXml: '<importexportxml><entities><entity>contact</entity></entities></importexportxml>' }),
  };
  const scope = { type: 'table', table: 'contact' };
  let mark;
  const request = barrier.gateRequest(() => { mark('send'); return answer; });
  for (const failing of [false, true]) {
    events.length = 0;
    mark = callClock(events);
    // The publish carries the permit as a request of its view does (sendPermitFacets), ended once the call has returned.
    const permit = barrier.sendPermitFacets({
      token: 'publish', scope,
      onDispatch() {
        assert.notEqual(this, undefined, 'the permit supplies the dispatch mark receiver');
        mark('mark');
        if (failing) throw error;
        // A thenable is sufficient to detect a join and cannot leave a rejection after this test.
        return { then(resolve) { mark('join'); resolve(); } };
      },
    });
    let result;
    try { result = request(withRequestScope(req, permit.facets)); } finally { permit.end(); }
    mark('returned');
    if (failing) {
      await result.catch((seen) => { assert.equal(seen, error); mark('rejected'); });
    }
    else assert.equal(result, answer);
    assert.deepEqual(events, failing ? [['mark', 0], ['returned', 0], ['rejected', 1]] : [['mark', 0], ['send', 0], ['returned', 0]]);
  }
  // The ambient enter has nothing to carry its permit on: refused before the publish runs, nothing marked or sent.
  events.length = 0;
  assert.throws(() => barrier.withSendPermit({ token: 'publish', scope, onDispatch: () => mark('mark') }, () => request(req)), { code: 'RUN_SCOPE_MISSING' });
  assert.deepEqual(events, []);
});

test('a dashboard receipt over a view opens before the send, forwards the same answer and rejects a throwing push; with no view it refuses before the push', async () => {
  const { createHash } = require('node:crypto');
  const { createAttemptSendObserver } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
  const observer = createAttemptSendObserver();
  const events = [];
  const error = new Error('dashboard push failed');
  const answer = { statusCode: 204 };
  const rootId = '11111111-2222-4333-8444-555555555555';
  const body = JSON.stringify({ formid: rootId });
  let mark;
  const request = observer.wrap(() => { mark('send'); return answer; });
  const store = {
    noteDashboardCreateDispatch() {
      assert.equal(this, store);
      mark('dispatch');
      return { dispatchToken: 'dispatch' };
    },
    noteDashboardCreateAnswer() { assert.equal(this, store); mark('answer'); },
  };
  const receipt = { store, token: 'dashboard', sendEpoch: 1, rootId, bodySha256: createHash('sha256').update(body).digest('hex') };
  const req = { method: 'POST', url: 'https://contoso.crm.dynamics.com/api/data/v9.0/systemforms', body };
  // The least client a view wraps: it hands the request on with the scope its options carry, as the build's client does.
  const client = { get: () => { throw new Error('no read here'); }, post: (url, sent, options = {}) => request(transferRequestScope(options, req)) };
  assert.throws(() => observer.withDashboardCreateReceipt(receipt, () => { mark('push'); }), { code: 'RUN_SCOPE_MISSING' }, 'no view: refused, the push never run');
  for (const failing of [false, true]) {
    events.length = 0;
    mark = callClock(events);
    const result = observer.withDashboardReceiptView(receipt, (...args) => {
      mark('push');
      assert.equal(args.length, 1);
      if (failing) throw error;
      return args[0](client).post(req.url, req.body);
    });
    mark('returned');
    await result.then(
      (seen) => { assert.equal(seen, answer); mark('resolved'); },
      (seen) => { assert.equal(seen, error); mark('rejected'); },
    );
    assert.deepEqual(events, failing
      ? [['push', 0], ['returned', 0], ['rejected', 1]]
      : [['push', 0], ['dispatch', 0], ['send', 0], ['returned', 0], ['answer', 1], ['resolved', 4]]);
  }
});

test('the build reads the current theme method with its module receiver in the application turn', async (t) => {
  const { inOwnFolder } = require('../helpers/own-app-folder.js');
  const { membershipSpec, membershipSdk } = require('../helpers/app-membership-sdk.js');
  const owner = require('../../../../../../plugins/model-apps/scripts/host/app-theme-reads.js');
  const theme = require('../../../../../../plugins/model-apps/engine/features/app/app-theme.js');
  const events = [];
  const error = new Error('theme run unavailable');
  let mark;
  const runs = [];
  let failing = false;
  const opener = binding(t, owner, 'ambientThemeRunFor', {
    lookup(latest) { if (latest) { mark = callClock(events); mark('lookup'); } },
    invoke(real, receiver, args) {
      assert.equal(receiver, owner);
      mark('theme run');
      if (failing) throw error;
      const run = Reflect.apply(real, receiver, args);
      runs.push(run);
      return run;
    },
  });
  const { runSdkBuild } = fresh(require.resolve('../../../../../../plugins/model-apps/scripts/host/sdk-build.js'));
  opener.replace();

  const spec = membershipSpec({ hidden: false, mainForms: false });
  spec.app.theme = { basePaletteColor: '#0f6cbd' };
  const { sdk: solution } = membershipSdk({ existing: true });
  let provision;
  const applications = [];
  t.mock.method(theme, 'verifyAppTheme', (_input, ctx) => {
    mark('proof');
    assert.equal(ctx.sdk, provision);
    assert.equal(ctx.themeRun, runs[1]);
    return [{ key: 'app.theme', ok: true, state: 'live' }];
  });
  t.mock.method(theme, 'applyDeclaredAppTheme', (input, ctx) => {
    mark('apply');
    applications.push({ input, ctx });
    // At this boundary a result with no publication debt leaves the app's original publication alone.
    return { saved: [], unchanged: ['app.theme'], pendingPublish: [], refused: [], unknown: [] };
  });
  for (const fail of [false, true]) {
    failing = fail;
    events.length = 0;
    opener.trace.length = 0;
    provision = membershipSdk({ existing: true }).sdk;
    const observed = inOwnFolder(runSdkBuild)(spec, { sdk: solution, provisionSdk: provision, apply: true, phases: ['app-shell'] });
    if (fail) await assert.rejects(observed, (seen) => {
      assert.equal(seen.cause?.cause, error);
      return true;
    });
    else {
      await observed;
      assert.equal(applications[0].input, spec);
      assert.equal(applications[0].ctx.sdk, provision);
      assert.equal(applications[0].ctx.themeRun, runs[0]);
    }
    const lookup = [['lookup after'], ['call after', owner]];
    assert.deepEqual(opener.trace, fail ? lookup : [...lookup, ...lookup]);
    assert.deepEqual(events, [['lookup', 0], ['theme run', 0],
      ...(fail ? [] : [['apply', 0], ['lookup', 0], ['theme run', 0], ['proof', 0]]),
    ]);
    assert.equal(applications.length, 1, 'a failed lookup target does not start theme application');
  }
});

test('on the engine route the build\'s theme run comes from its lease\'s theme port, opened on the provision base, and never from the SDK\'s ambient theme run', async (t) => {
  const { inOwnFolder } = require('../helpers/own-app-folder.js');
  const { membershipSpec, membershipSdk } = require('../helpers/app-membership-sdk.js');
  const owner = require('../../../../../../plugins/model-apps/scripts/host/app-theme-reads.js');
  const theme = require('../../../../../../plugins/model-apps/engine/features/app/app-theme.js');
  let ambient = 0;
  t.mock.method(owner, 'ambientThemeRunFor', () => { ambient += 1; throw new Error('the ambient theme run was looked up'); });
  const { createEngineEntry } = fresh(require.resolve('../../../../../../plugins/model-apps/scripts/host/sdk-build.js'));
  const { configuration, configurationView, leaseCreates } = require('../helpers/plain-configuration-lease.js');
  const spec = membershipSpec({ hidden: false, mainForms: false });
  spec.app.theme = { basePaletteColor: '#0f6cbd' };
  const seen = [];
  t.mock.method(theme, 'applyDeclaredAppTheme', (_input, ctx) => {
    seen.push(['apply', ctx.themeRun]);
    return { saved: [], unchanged: ['app.theme'], pendingPublish: [], refused: [], unknown: [] };
  });
  t.mock.method(theme, 'verifyAppTheme', (_input, ctx) => { seen.push(['proof', ctx.themeRun]); return [{ key: 'app.theme', ok: true, state: 'live' }]; });
  for (const withPort of [true, false]) {
    seen.length = 0;
    const opened = [];
    const run = Object.freeze({ of: 'the lease' });
    // A lease without a theme port hands the theme feature no run, which it refuses itself (nothing read); it is never replaced by another.
    const ops = Object.freeze(withPort ? { configuration, theme: Object.freeze({ open: (base) => { opened.push(base); return run; } }) } : { configuration });
    const pair = createEngineEntry();
    const lease = { state: () => 'ready', sdk: membershipSdk({ existing: true }).sdk, provisionSdk: membershipSdk({ existing: true }).sdk, creates: leaseCreates, bound: { configurationView } };
    await inOwnFolder(pair.run)(spec, { apply: true, phases: ['app-shell'] }, pair.seal(ops, lease));
    const expected = withPort ? run : undefined;
    assert.deepEqual(seen, [['apply', expected], ['proof', expected]], `with a port: ${withPort}`);
    assert.deepEqual(opened, withPort ? ['provision', 'provision'] : []);
    assert.equal(ambient, 0);
  }
});
