'use strict'; // @test area=features layer=root kind=pin
// Locks on today's configuration route, before the build root's configuration port reaches it: what the build reads of the
// hookup it hands over (opts.protectedConfiguration) and of its options, in order, for a default App Spec, an opted-in one,
// one whose only configuration is a binding store's debt, and one that declares no configuration item at all; and that the
// store's debt is swept in the same turn as the runtime is made, ahead of anything the preflight awaits. The engine route
// must reach these through the root's selected view without changing a read here.
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const H = require('../helpers/protected-config-harness.js');
const { createConfigurationRuntime, sweepPendingConfiguration } = require('../../../../../../plugins/model-apps/scripts/host/configuration-build.js');
const { runSdkBuild } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { STAGES } = require('../../../../../../plugins/model-apps/engine/support/stages.js');

// Every read of `target` as `<label>.<key>` in `log`; a function member is logged again when it is called.
function watched(target, label, log) {
  return new Proxy(target, {
    get(t, k, r) {
      const v = Reflect.get(t, k, r);
      if (typeof k !== 'string') return v;
      log.push(`${label}.${k}`);
      return typeof v === 'function' ? function called(...args) { log.push(`${label}.${k}()`); return Reflect.apply(v, this === r ? t : this, args); } : v;
    },
    has(t, k) { log.push(`${label} has ${String(k)}`); return Reflect.has(t, k); },
    ownKeys(t) { log.push(`${label} ownKeys`); return Reflect.ownKeys(t); },
  });
}
const { configurationIdentity: _optIn, ...plainSpec } = H.configSpec({ customApis: [], environmentVariables: [{ schemaName: 'contoso_Plain', type: 'string', defaultValue: 'x' }] });
const { configurationIdentity: _none, ...noConfiguration } = H.configSpec({ customApis: [] });
const ctxShape = (ctx) => Reflect.ownKeys(ctx).map((k) => `${String(k)}${Object.getOwnPropertyDescriptor(ctx, k).enumerable ? '' : '(hidden)'}`);

async function runtimeReads(h, spec) {
  const log = [];
  const opts = watched({ protectedConfiguration: watched(h.protectedConfiguration, 'hookup', log), warn: () => {} }, 'opts', log);
  const runtime = createConfigurationRuntime({ spec, sdk: h.sdk, opts, appUniqueName: 'contoso_configured' });
  const made = log.length;
  // The sweep is synchronous inside preflight(): its reads are in the log before the returned promise is awaited.
  const pending = runtime.preflight();
  const sameTurn = log.slice(made);
  let code = null;
  await pending.catch((e) => { code = e.code; });
  return { made: log.slice(0, made), sameTurn, after: log.slice(made + sameTurn.length), ctx: ctxShape(runtime.ctx), code };
}

test('today: a default App Spec reads the hookup only for its debt and its obligations, and creates through its own units', async () => {
  const r = await runtimeReads(await H.configHarness(), plainSpec);
  assert.deepEqual(r.made, ['opts.creates', 'opts.managed', 'opts.configurationBindings', 'opts.authorizedDestructive', 'opts.connections', 'opts.managedIdOf', 'opts.preResolvedLanguageCode']);
  assert.deepEqual(r.sameTurn, ['opts.protectedConfiguration', 'opts.protectedConfiguration', 'hookup.sweep', 'hookup.sweep()', 'opts.warn', 'opts.configurationQuarantineAcknowledgment', 'opts.protectedConfiguration', 'opts.protectedConfiguration', 'hookup.obligations', 'hookup.obligations()']);
  assert.deepEqual(r.after, []);
  assert.deepEqual(r.ctx, ['sdk', 'solutionUniqueName', 'authorizedDestructive', 'createUnits(hidden)']);
  assert.equal(r.code, null);
});

test('today: an opted-in App Spec takes its port from the hookup once, then sweeps in the same turn before the hookup preflight', async () => {
  const r = await runtimeReads(await H.configHarness(), H.configSpec());
  assert.deepEqual(r.made, ['opts.protectedConfiguration', 'opts.protectedConfiguration', 'hookup.port', 'opts.protectedConfiguration', 'hookup.port', 'opts.configurationBindings', 'hookup.port()', 'hookup.publicationHint', 'hookup.publicationHint', 'opts.managed', 'opts.configurationBindings', 'opts.authorizedDestructive', 'opts.connections', 'opts.managedIdOf']);
  assert.deepEqual(r.sameTurn, ['opts.protectedConfiguration', 'opts.protectedConfiguration', 'hookup.sweep', 'hookup.sweep()', 'opts.warn', 'hookup.preflight', 'opts.configurationBindings', 'opts.authorizedOverwrite', 'hookup.preflight()']);
  assert.deepEqual(r.ctx, ['sdk', 'creates', 'solutionUniqueName', 'authorizedDestructive']);
  assert.equal(r.code, null);
});

test('today: a binding store debt stops a default App Spec in the sweep, and a declared one in its obligations', async () => {
  const undeclared = await H.configHarness();
  await H.savedUnpublishedRule(undeclared);
  const r = await runtimeReads(H.withContext(undeclared), plainSpec);
  assert.deepEqual(r.sameTurn, ['opts.protectedConfiguration', 'opts.protectedConfiguration', 'hookup.sweep', 'hookup.sweep()', 'opts.warn']);
  assert.equal(r.code, 'managed-settlement-pending');
  const declared = await H.configHarness();
  const { spec } = await H.savedUnpublishedRule(declared);
  const { configurationIdentity, ...withoutOptIn } = spec;
  const d = await runtimeReads(H.withContext(declared), withoutOptIn);
  assert.deepEqual(d.sameTurn.slice(-3), ['opts.protectedConfiguration', 'hookup.obligations', 'hookup.obligations()']);
  assert.equal(d.code, 'create-identity-opt-in-required');
});

test('today: an App Spec with no configuration item still sweeps the debt, reading the hookup and nothing else', async () => {
  const h = await H.configHarness();
  await H.savedUnpublishedRule(h);
  const log = [];
  const opts = watched({ protectedConfiguration: watched(H.withContext(h).protectedConfiguration, 'hookup', log), warn: () => {} }, 'opts', log);
  assert.throws(() => sweepPendingConfiguration(noConfiguration, opts), { code: 'managed-settlement-pending' });
  assert.deepEqual(log, ['opts.protectedConfiguration', 'opts.protectedConfiguration', 'hookup.sweep', 'hookup.sweep()', 'opts.warn']);
});

// The build itself: what it reads of the hookup, and that nothing it awaits comes between making the runtime and the sweep.
async function buildReads(h, spec) {
  const log = [];
  const hookup = watched(h.protectedConfiguration, 'hookup', log);
  const mark = h.org.requests.length;
  let code = null;
  await runSdkBuild(spec, { sdk: h.sdk, apply: true, phases: STAGES.data, workspaceDir: makeTempDir('cfg-route-lock-ws-'), protectedConfiguration: hookup, emit: () => {}, warn: () => {} })
    .catch((e) => { code = e.code; });
  return { log, code, writes: h.org.requests.slice(mark).filter((r) => r.method !== 'GET').length };
}

test('today: the build reads its hookup in the same order for each App Spec, and a debt stops it with nothing written', async () => {
  const plain = await buildReads(await H.configHarness(), plainSpec);
  assert.deepEqual(plain.log, ['hookup.sweep', 'hookup.sweep()', 'hookup.obligations', 'hookup.obligations()']);
  assert.equal(plain.code, null);
  const opted = await buildReads(await H.configHarness(), H.configSpec());
  assert.deepEqual(opted.log, ['hookup.port', 'hookup.port', 'hookup.port()', 'hookup.publicationHint', 'hookup.publicationHint', 'hookup.sweep', 'hookup.sweep()', 'hookup.preflight', 'hookup.preflight()']);
  assert.equal(opted.code, null);
  for (const spec of [plainSpec, noConfiguration]) {
    const h = await H.configHarness();
    await H.savedUnpublishedRule(h);
    const debt = await buildReads(H.withContext(h), spec);
    assert.deepEqual(debt.log, ['hookup.sweep', 'hookup.sweep()']);
    assert.equal(debt.code, 'managed-settlement-pending');
    assert.equal(debt.writes, 0);
  }
});

test('today: the build sweeps in the same turn as it makes the configuration runtime', async () => {
  const h = await H.configHarness();
  const log = [];
  // A microtask queued when the runtime takes its port runs only after the sweep when nothing is awaited between them.
  const real = h.protectedConfiguration;
  const port = (...args) => { queueMicrotask(() => log.push('turn')); return real.port(...args); };
  const hookup = watched(Object.assign(Object.create(null), real, { port }), 'hookup', log);
  await runSdkBuild(H.configSpec(), { sdk: h.sdk, apply: true, phases: STAGES.data, workspaceDir: makeTempDir('cfg-route-lock-ws-'), protectedConfiguration: hookup, emit: () => {}, warn: () => {} });
  assert.ok(log.includes('hookup.sweep()') && log.indexOf('hookup.sweep()') < log.indexOf('turn'), log.join(' '));
});
