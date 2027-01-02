'use strict'; // @test area=hosts layer=unit kind=guard
// The plugins run on the SDK (vendor/cds-maker-sdk.core.cjs; model-apps also its Node adapters, cds-maker-sdk.node.cjs): model-apps through the compatibility entry
// (host/sdk-bundle.js → engine/transport/sdk-facade.js), pcf on the bundle's native families (pcf lib/pcf-dataverse.js).
// The retired bundle is no longer vendored (its trail and the workspace it left are recorded as test fixtures), and nothing that ships
// may name it — a copy put back beside the SDK's files would load: two bundles in one process have two sets of error classes, so an
// `instanceof` in the plugin would stop matching what the SDK throws, and a path to it would bypass every guard of the SDK.
const { REPO_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const PLUGINS = path.resolve(REPO_ROOT, 'plugins');
const MODEL_APPS = path.join(PLUGINS, 'model-apps');
const PCF = path.join(PLUGINS, 'pcf');
// What ships and runs: the plugins' scripts, hooks and engine. Tests, the vendored bundles themselves and the bundle's build
// tool are not loaded by a user's run.
const SHIPPED_ROOTS = [
  path.join(MODEL_APPS, 'scripts'), path.join(MODEL_APPS, 'engine'), path.join(MODEL_APPS, 'hooks'),
  path.join(PCF, 'scripts'), path.join(PCF, 'hooks'),
];
const NOT_SHIPPED = new Set(['tests', 'vendor', '_vendor-build', 'node_modules']);

function shippedModules() {
  const out = [];
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (!NOT_SHIPPED.has(entry.name)) walk(full); } else if (/\.(?:c?js)$/.test(entry.name)) out.push(full);
    }
  };
  SHIPPED_ROOTS.forEach(walk);
  return out;
}

// Comments may still cite the retired single-file SDK bundle as where a behaviour was measured; only code that names it can load it.
function withoutComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}

test('no shipped module of model-apps or pcf names the retired single-file SDK bundle in code', () => {
  const files = shippedModules();
  assert.ok(files.length > 100, `the walk found the shipped modules (${files.length})`);
  // A string naming the retired file, or the extension-less vendor path a require would resolve to it:
  //   require('../vendor/cds-maker-sdk.cjs')   path.join(VENDOR, 'cds-maker-sdk.cjs')   require('../vendor/cds-maker-sdk')
  // (The SDK's source package directory, `packages/cds-maker-sdk`, is not a bundle: run-tests.js runs its tests from it.)
  const RETIRED_BUNDLE_PATH = /['"`](?:[^'"`\n]*[/\\])?cds-maker-sdk\.cjs['"`]|['"`][^'"`\n]*vendor[/\\]cds-maker-sdk['"`]/;
  const naming = files.filter((file) => RETIRED_BUNDLE_PATH.test(withoutComments(fs.readFileSync(file, 'utf8'))))
    .map((file) => path.relative(PLUGINS, file).split(path.sep).join('/'));
  assert.deepEqual(naming, []);
});

test('loading every shipped library module and making each plugin\'s SDK loads the SDK bundle and never the retired bundle', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-retired-bundle-not-loaded-'));
  try {
    // In a child process, so this test's own requires (and other tests') cannot hide or add a bundle. Only library modules are
    // loaded — a file with no exports is a CLI (telemetry-config.js, emit-dispatcher.js) whose top level runs it — and an exit
    // during a load is reported as a failure rather than ending the child.
    const child = `
      const fs = require('fs'); const path = require('path');
      const [modelApps, pcf, workspace] = process.argv.slice(1);
      const libs = [path.join(modelApps, 'scripts', 'lib'), path.join(modelApps, 'scripts', 'host'), path.join(modelApps, 'engine'), path.join(pcf, 'scripts', 'lib')];
      const failed = []; let loaded = 0;
      const exit = process.exit; process.exit = (code) => { throw new Error('process.exit(' + code + ') while loading'); };
      const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const f = path.join(d, e.name);
        if (e.isDirectory()) { if (!['tests', 'vendor', 'node_modules'].includes(e.name)) walk(f); continue; }
        if (!/\\.c?js$/.test(e.name) || !/module\\.exports|\\bexports\\.\\w/.test(fs.readFileSync(f, 'utf8'))) continue;
        loaded += 1;
        try { require(f); } catch (err) { failed.push(path.basename(f) + ': ' + err.message.slice(0, 80)); }
      } };
      libs.forEach(walk);
      process.exit = exit;
      const httpClient = { get: async () => ({ status: 200, headers: {}, body: { value: [] } }), post: async () => ({ status: 204, headers: {}, body: {} }),
        patch: async () => ({ status: 204, headers: {}, body: {} }), put: async () => ({ status: 204, headers: {}, body: {} }), delete: async () => ({ status: 204, headers: {}, body: {} }) };
      (async () => {
        const { createMakerSdk, createNodeWorkspaceStorage } = require(path.join(modelApps, 'scripts', 'host', 'maker-sdk.js'));
        const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(workspace), instanceUrl: 'https://contoso.crm.dynamics.com', httpClient });
        const pcfSdk = await require(path.join(pcf, 'scripts', 'lib', 'pcf-dataverse.js')).makePcfSdk('https://contoso.crm.dynamics.com', workspace, httpClient);
        if (sdk && typeof sdk.dispose === 'function') await sdk.dispose();
        const bundles = Object.keys(require.cache).filter((f) => /cds-maker-sdk[^\\\\/]*\\.cjs$/.test(f)).map((f) => path.relative(path.dirname(modelApps), f).split(path.sep).join('/')).sort();
        process.stdout.write(JSON.stringify({ bundles, failed, loaded, made: [typeof sdk.createTable, typeof pcfSdk.queryRecords] }));
        process.exit(0);
      })().catch((err) => { process.stdout.write(JSON.stringify({ error: err.message })); process.exit(0); });
    `;
    const run = spawnSync(process.execPath, ['-e', child, MODEL_APPS, PCF, path.join(dir, 'workspace')], {
      env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', POWER_PLATFORM_SKILLS_TELEMETRY_PCF_OPTOUT: '1' },
      encoding: 'utf8',
      timeout: 120000,
    });
    assert.equal(run.status, 0, run.stderr.slice(0, 2000));
    const seen = JSON.parse(run.stdout);
    assert.equal(seen.error, undefined, seen.error);
    assert.deepEqual(seen.failed, [], 'every library module loads on its own');
    assert.ok(seen.loaded > 300, `the walk loaded the library modules (${seen.loaded})`);
    assert.deepEqual(seen.made, ['function', 'function'], 'both plugins made their SDK');
    assert.deepEqual(seen.bundles, ['model-apps/scripts/vendor/cds-maker-sdk.core.cjs', 'model-apps/scripts/vendor/cds-maker-sdk.node.cjs', 'pcf/scripts/vendor/cds-maker-sdk.core.cjs']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
