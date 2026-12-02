'use strict'; // @test area=build layer=entry kind=guard

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

// These are the ambient stores allocated while loading each graph, not scopes opened by running the producer.
// Anything not listed here (a client, gate, store factory, timer or listener) must not be constructed by a require.
const configuration = 'configuration-transport';
const managed = 'managed-create-transport';
const publication = 'publication-barrier';
const rows = {
  // The two entries require the barrier where a build or a verify uses it, so requiring an entry constructs no barrier store: it is
  // constructed once, by its module's first require, as before. The workflow effect context keeps no store at all.
  'scripts/build-model-app.js': [configuration],
  'scripts/verify-model-app.js': [],
  'scripts/lib/sdk-build.js': [publication],
  'scripts/lib/configuration-build.js': [],
  'scripts/lib/configuration-create-bridge.js': [],
  'scripts/lib/configuration-create-writer.js': [managed, configuration],
  'scripts/lib/configuration-protected.js': [managed, configuration],
  'scripts/lib/configuration-create-bindings.js': [managed],
  'scripts/lib/configuration-artifacts.js': [],
  'scripts/lib/configuration-transport.js': [configuration],
  'scripts/lib/deferred-workflow-gate.js': [],
  'scripts/lib/workflow-drive.js': [],
  'scripts/lib/workflow-effect-context.js': [],
  'scripts/lib/rule-settlement.js': [],
  'scripts/lib/bpf-settlement.js': [],
  'scripts/lib/managed-create-context.js': [managed],
  'scripts/lib/managed-create-transport.js': [managed],
  'scripts/lib/creates-stable-build.js': [],
  'scripts/lib/web-resource-reconcile.js': [],
  'engine/features/web-resources/web-resource-reconcile.js': [],
  'scripts/lib/create-request-body.js': [],
  'scripts/lib/dashboard-reconcile.js': [],
  'scripts/lib/dashboard-recovery-workspace.js': [],
  'scripts/lib/managed-feature-contract.js': [],
  'scripts/lib/managed-scope-publisher.js': [],
  'scripts/lib/form-layout-reconcile.js': [],
  'scripts/lib/publication-barrier.js': [publication],
  'scripts/lib/app-theme-reads.js': ['app-theme-reads'],
  'scripts/lib/genpage-sdk.js': [],
  'scripts/lib/command-state-run.js': [],
  'scripts/lib/sdk-first.js': [],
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
