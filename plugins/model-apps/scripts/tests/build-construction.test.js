'use strict'; // @test area=build layer=entry kind=guard

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

// These are the ambient stores allocated while loading each graph, not scopes opened by running the producer.
// Anything not listed here (a client, gate, store factory, timer or listener) must not be constructed by a require.
const rows = {
  // The two entries require the barrier where a build or a verify uses it, so requiring an entry constructs no barrier store: it is
  // constructed once, by its module's first require, as before. The configuration write, the workflow effect context, the managed create
  // set and the publication barrier keep no store at all.
  'scripts/build-model-app.js': [],
  'scripts/verify-model-app.js': [],
  'scripts/host/sdk-build.js': [],
  'scripts/host/configuration-build.js': [],
  'scripts/host/configuration-create-bridge.js': [],
  'scripts/host/configuration-create-writer.js': [],
  'scripts/host/configuration-protected.js': [],
  'scripts/host/configuration-create-bindings.js': [],
  'scripts/host/configuration-artifacts.js': [],
  'scripts/host/configuration-transport.js': [],
  'scripts/host/deferred-workflow-gate.js': [],
  'scripts/host/workflow-drive.js': [],
  'scripts/host/workflow-effect-context.js': [],
  'scripts/host/rule-settlement.js': [],
  'scripts/host/bpf-settlement.js': [],
  'scripts/host/managed-create-context.js': [],
  'scripts/host/managed-create-transport.js': [],
  'scripts/host/creates-stable-build.js': [],
  'engine/features/web-resources/web-resource-reconcile.js': [],
  'engine/features/web-resources/web-resource-reconcile.js': [],
  'scripts/host/create-request-body.js': [],
  'scripts/host/dashboard-reconcile.js': [],
  'scripts/host/dashboard-recovery-workspace.js': [],
  'scripts/host/managed-feature-contract.js': [],
  'scripts/host/managed-scope-publisher.js': [],
  'scripts/host/form-layout-reconcile.js': [],
  'scripts/host/publication-barrier.js': [],
  'scripts/host/app-theme-reads.js': [],
  'scripts/host/genpage-sdk.js': [],
  'scripts/host/command-state-run.js': [],
  'scripts/host/sdk-first.js': [],
  'engine/features/app/app-theme.js': [],
};

function constructions(...targets) {
  const child = spawnSync(process.execPath, [require.resolve('./helpers/build-import-child.js'), ...targets], {
    encoding: 'utf8',
    env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
  });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout);
}

const httpEntries = new Set(['scripts/build-model-app.js', 'scripts/verify-model-app.js']);
for (const [file, stores] of Object.entries(rows)) {
  test(`requiring ${file} constructs only its existing ambient resources`, () => {
    const expected = Object.fromEntries(stores.map((name) => [`AsyncLocalStorage: scripts/lib/${name}.js`, 1]));
    if (httpEntries.has(file)) Object.assign(expected, constructions('node:http', 'node:https'));
    assert.deepEqual(constructions(file), expected);
  });
}
