'use strict'; // @test area=build layer=root kind=transition
// The managed settlements the writer's feature parts use — the declared form's reconcile, the declared rule's and process flow's
// settlements, the declared dashboard's publication, recovery and reconcile, the run's managed table publisher and the stable
// creates — are each made over the one managed feature contract a process keeps (lib/managed-feature-contract.js), with the one
// workflow effect context (lib/workflow-effect-context.js). Pinned here: a process makes each of those two ONCE, when the writer
// loads; the settlements the parts required at their top are made then too, before any request; the ones they required where they
// first used them are not made by loading the writer (a build that never settles a declared rule loads no rule settlement).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');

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
    require('./scripts/lib/sdk-build.js');
    const names = loaded();
    const at = (m) => names.indexOf('scripts/lib/' + m + '.js');
    return { made, eager: ${JSON.stringify(EAGER)}.map((m) => at(m) >= 0), lazy: ${JSON.stringify(LAZY)}.map((m) => at(m) >= 0) };
  `);
  assert.deepEqual(out.made, { contract: 1, effectContext: 1 });
  assert.deepEqual(out.eager, EAGER.map(() => true), 'made when the writer loads, before any request');
  assert.deepEqual(out.lazy, LAZY.map(() => false), 'made only where a part first uses one');
});

test('both entries keep the process\'s one contract and one effect context: loading every settlement makes no other', () => {
  const out = inFreshProcess(`
    const sdkBuild = require('./scripts/lib/sdk-build.js');
    for (const m of ${JSON.stringify(LAZY)}) require('./scripts/lib/' + m + '.js');
    sdkBuild.createEngineEntry();
    return { made };
  `);
  assert.deepEqual(out.made, { contract: 1, effectContext: 1 });
});
