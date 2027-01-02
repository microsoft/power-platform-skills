'use strict'; // @test area=cli layer=entry kind=guard
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// What the engine route costs the folded write scripts in memory, each measured against a reference taken in the same test on the same
// Node: a process that loads only what the run itself needs — the entry, its Node ports, the operation's rules (and, for a script that
// talks to Dataverse, the maker SDK) — without the engine. The entry is run for real and measured at its first effect (its first
// request, or its first write to stdout for a script that sends none), after a full collection. The difference is what constructing
// the engine and its registry added.
//
// Why: a budget relative to the reference holds on every Node version without pinning one version's absolute numbers; it fails when a
// change makes the engine load what a run that reads no app spec does not need (another operation's implementation, the spec modules,
// a host port the operation never takes). The engine's fixed core (about 2 MiB at the smallest heap limits) is inside the budget;
// nothing that grows with the input is.

const { PLUGIN_ROOT, TESTS_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const PLUGIN = path.resolve(PLUGIN_ROOT);
const MiB = 1024 * 1024;

// What the engine may add over the reference: its core (errors, policy, profiles, snapshot, envelope, services, bindings), the request
// rules, the registry with every operation's descriptor (data only), and the operation's own file — the same budget as
// solution-settings-footprint.test.js.
const MAX_EXTRA_MODULES = 100;
const MAX_EXTRA_HEAP = 4 * MiB;

// Writes, once, the plugin modules in the require cache and the heap in use after a full collection: for a run, at its first request
// (node:https request, which every Dataverse call goes through, or the first call on the plugin's client over a fake) or its first write
// to stdout, whichever comes first; for the reference,
// right after loading.
const SNAPSHOT = `
const fs = require('node:fs');
const path = require('node:path');
const PLUGIN = process.env.FOOTPRINT_PLUGIN;
let done = false;
const snap = () => {
  if (done) return;
  done = true;
  global.gc(); global.gc();
  const mods = Object.keys(require.cache).filter((f) => f.startsWith(PLUGIN + path.sep));
  fs.writeFileSync(process.env.FOOTPRINT_OUT, JSON.stringify({ heap: process.memoryUsage().heapUsed, mods: mods.length }));
};
if (process.env.FOOTPRINT_REFERENCE) {
  // A test helper of the reference (a preload) is in the suite, outside the plugin, so it is not counted on either side.
  const at = (m) => (m.startsWith('scripts/tests/') || m.startsWith('engine/tests/') ? path.join(process.env.FOOTPRINT_SUITE, m) : path.join(PLUGIN, m));
  for (const m of JSON.parse(process.env.FOOTPRINT_REFERENCE)) require(at(m));
  snap();
} else {
  const https = require('node:https');
  const request = https.request;
  https.request = function (...args) { snap(); return request.apply(this, args); };
  const write = process.stdout.write;
  process.stdout.write = function (...args) { snap(); return write.apply(this, args); };
  // A run over an in-process fake (a preload that swaps the az-token client's transport) sends no https request: its first request is
  // the first call on the client the plugin made.
  if (process.env.FOOTPRINT_AT_CLIENT) {
    const http = require(path.join(PLUGIN, 'scripts', 'host', 'sdk-http-client.js'));
    const create = http.createAzHttpClient;
    http.createAzHttpClient = (...args) => {
      const client = create(...args);
      for (const [name, value] of Object.entries(client)) if (typeof value === 'function') client[name] = function (...a) { snap(); return value.apply(this, a); };
      return client;
    };
  }
}
`;

function measure(dir, { reference, script, args = [], env = {}, preloads = [] }, which) {
  const out = path.join(dir, `footprint-${which}.json`);
  const snapshot = path.join(dir, 'snapshot.js');
  fs.writeFileSync(snapshot, SNAPSHOT);
  const argv = ['--expose-gc', ...preloads.flatMap((p) => ['--require', p]), '--require', snapshot];
  if (which === 'reference') argv.push('-e', '');
  else argv.push(path.join(PLUGIN, script), ...args);
  const r = spawnSync(process.execPath, argv, {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      NODE_OPTIONS: '',
      POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1',
      // The run's own config folder, removed with it: an unnamed `apps.js create` keeps its record there while it runs, never in the
      // machine's own ~/.power-platform-skills.
      POWER_PLATFORM_SKILLS_CONFIG_DIR: path.join(dir, 'config'),
      ...env,
      FOOTPRINT_PLUGIN: PLUGIN,
      FOOTPRINT_SUITE: TESTS_ROOT,
      FOOTPRINT_OUT: out,
      FOOTPRINT_REFERENCE: which === 'reference' ? JSON.stringify(reference) : '',
    },
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(fs.readFileSync(out, 'utf8'));
}

function withinBudget(name, run, t) {
  const dir = makeTempDir('write-footprint-');
  try {
    const reference = measure(dir, run, 'reference');
    const ran = measure(dir, run, 'run');
    const extraModules = ran.mods - reference.mods;
    const extraHeap = ran.heap - reference.heap;
    const said = `reference ${reference.mods} modules / ${(reference.heap / MiB).toFixed(2)} MiB, run ${ran.mods} / ${(ran.heap / MiB).toFixed(2)} MiB`;
    assert.ok(extraModules <= MAX_EXTRA_MODULES, `${name}: the engine route loads ${extraModules} modules more than the run needs (${said}); `
      + 'an operation that reads no app spec must not load the spec modules, other operations\' implementations or host ports it never takes');
    assert.ok(extraHeap <= MAX_EXTRA_HEAP, `${name}: the engine route keeps ${(extraHeap / MiB).toFixed(2)} MiB more than the run needs (${said})`);
    t.diagnostic(said);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('the engine route of list-dataverse-operations.js loads little more than the listing itself needs', (t) => {
  withinBudget('list-dataverse-operations.js', {
    script: 'scripts/list-dataverse-operations.js',
    env: { GENPAGE_ENABLE_DATAVERSE_OPERATIONS: '1' },
    reference: [
      'scripts/list-dataverse-operations.js',
      'engine/features/pages/dataverse-operation-offer.js',
      'engine/contract/dataverse-operations.js',
    ],
  }, t);
});

test('the engine route of create-connection-reference.js loads little more than the create itself needs', (t) => {
  withinBudget('create-connection-reference.js', {
    script: 'scripts/create-connection-reference.js',
    args: ['https://contoso.crm.dynamics.com', 'contoso_ref', '/providers/Microsoft.PowerApps/apis/shared_sharepointonline'],
    env: { FOOTPRINT_AT_CLIENT: '1' },
    preloads: [path.join(SORTED_TESTS_DIR, 'helpers', 'fake-connection-reference-preload.js')],
    reference: [
      'scripts/tests/helpers/fake-connection-reference-preload.js',
      'scripts/create-connection-reference.js',
      'scripts/host/connection-reference-create-node.js',
      'scripts/host/standalone-read.js',
      'scripts/host/node-transport.js',
      'scripts/host/configuration-transport.js',
      'scripts/host/maker-sdk.js',
      'engine/features/configuration/connection-reference-create.js',
      // What the run loads before its first request whatever route it takes: the spec rules the reference's validation reads, the
      // throwaway workspace and the configuration helper's default create port.
      'engine/contract/app-spec.js',
      'scripts/host/temp-workspace.js',
      'scripts/host/creates-passthrough.js',
    ],
  }, t);
});

test('the engine route of provision-entities.js --apply loads little more than the provisioning itself needs', (t) => {
  withinBudget('provision-entities.js', {
    script: 'scripts/provision-entities.js',
    args: ['--env', 'https://contoso.crm.dynamics.com', '--input', '@' + path.join(PLUGIN, 'samples', 'app-spec.support-desk.json'), '--apply'],
    env: { FOOTPRINT_AT_CLIENT: '1' },
    preloads: [path.join(SORTED_TESTS_DIR, 'helpers', 'write-pin-lifecycle-org-preload.js')],
    reference: [
      'scripts/tests/helpers/write-pin-lifecycle-org-preload.js',
      'scripts/provision-entities.js',
      'scripts/host/entities-provision-node.js',
      'scripts/host/node-transport.js',
      'scripts/host/entity-provision.js',
      'scripts/host/maker-sdk.js',
      'scripts/host/temp-workspace.js',
      'engine/features/tables/entities-provision.js',
    ],
  }, t);
});

test('the engine route of apps.js create loads little more than the create itself needs', (t) => {
  const page = '0f8fad5b-d9cb-469f-a165-70867728950e';
  withinBudget('apps.js create', {
    script: 'scripts/apps.js',
    args: ['create', '--env', 'https://contoso.crm.dynamics.com', '--name', 'Account Metrics', '--solution', 'ContosoCore', '--page-id', page, '--publish'],
    env: { FOOTPRINT_AT_CLIENT: '1', FAKE_APPS_ORG: JSON.stringify({ pages: [{ id: page, name: 'Overview' }], baseLanguage: 1033 }) },
    preloads: [path.join(SORTED_TESTS_DIR, 'helpers', 'fake-apps-org-preload.js')],
    reference: [
      'scripts/tests/helpers/fake-apps-org-preload.js',
      'scripts/apps.js',
      'scripts/host/app-create-node.js',
      'scripts/host/node-transport.js',
      'scripts/host/throwaway-sdk.js',
      'scripts/host/maker-sdk.js',
      'scripts/host/temp-workspace.js',
      'engine/features/app/app-create.js',
    ],
  }, t);
});
