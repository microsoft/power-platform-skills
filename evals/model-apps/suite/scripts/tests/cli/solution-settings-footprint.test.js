'use strict'; // @test area=cli layer=entry kind=guard
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// What the engine route costs solution-settings.js in memory, measured against a reference taken in the same test on the same Node:
// a process that loads only what the run itself needs — the entry, its Node ports, the operation's rules and the maker SDK — without
// the engine. The entry is run for real (a named-solution template over the fake Power Platform, helpers/fake-power-platform-preload.js)
// and measured at its first request, after a full collection. The difference is what constructing the engine and its registry added.
//
// Why: a ~20 MiB import sends ImportSolution and then needs room to read the answer. When the engine route loaded the whole engine
// host (every operation's descriptor and their spec modules), a run that the script alone completed ran out of heap after the import
// was sent, so a rerun sent a second import. A budget relative to the reference holds on every Node version without pinning one
// version's absolute numbers; it fails when a change makes the engine load what a run that reads no app spec does not need.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const PLUGIN = path.resolve(PLUGIN_ROOT);
const PRELOAD = path.join(SORTED_TESTS_DIR, 'helpers', 'fake-power-platform-preload.js');
const MiB = 1024 * 1024;

// What the engine may add over the reference: its core (errors, policy, profiles, snapshot, envelope, services, bindings), the request
// rules, the registry with every operation's descriptor (data only), and this operation's file. Measured: about 75 modules and
// 1.7 MiB on Node 20 to 26; loading the full engine host instead added about 170 modules and 6 MiB.
const MAX_EXTRA_MODULES = 100;
const MAX_EXTRA_HEAP = 4 * MiB;

// Writes, once, the plugin modules in the require cache and the heap in use after a full collection, at the first request the run
// makes (every request goes through dataverse-auth.js makeRequest, which the fake preload has already replaced) or, for the
// reference, right after loading.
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
  for (const m of JSON.parse(process.env.FOOTPRINT_REFERENCE)) require(path.join(PLUGIN, m));
  snap();
} else {
  const auth = require(path.join(PLUGIN, 'scripts', 'host', 'dataverse-auth.js'));
  const real = auth.makeRequest;
  auth.makeRequest = function (...args) { snap(); return real.apply(this, args); };
}
`;

// The modules the run needs whatever route it takes.
const REFERENCE = [
  'scripts/solution-settings.js',
  'scripts/host/solution-settings-node.js',
  'engine/features/solution/settings-run.js',
  'engine/features/solution/settings-transport.js',
  'engine/features/solution/settings-file.js',
  'scripts/host/maker-sdk.js',
];

function measure(dir, reference) {
  const out = path.join(dir, `footprint-${reference ? 'reference' : 'run'}.json`);
  const snapshot = path.join(dir, 'snapshot.js');
  fs.writeFileSync(snapshot, SNAPSHOT);
  const args = ['--expose-gc', '--require', PRELOAD, '--require', snapshot];
  if (reference) args.push('-e', '');
  else args.push(path.join(PLUGIN, 'scripts', 'solution-settings.js'), 'template', '--env', 'https://contoso.crm.dynamics.com', '--solution', 'ContosoCore', '--out', 'settings.json');
  const r = spawnSync(process.execPath, args, {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      NODE_OPTIONS: '',
      POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1',
      FAKE_PLATFORM: path.join(dir, 'platform.json'),
      FOOTPRINT_PLUGIN: PLUGIN,
      FOOTPRINT_OUT: out,
      FOOTPRINT_REFERENCE: reference ? JSON.stringify(REFERENCE) : '',
    },
  });
  assert.equal(r.status, 0, r.stderr);
  if (!reference) assert.match(r.stdout, /"ok":true/);
  return JSON.parse(fs.readFileSync(out, 'utf8'));
}

test('the engine route of solution-settings.js loads little more than the run itself needs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ss-footprint-'));
  try {
    fs.writeFileSync(path.join(dir, 'platform.json'), JSON.stringify({
      solution: { stage: { variables: [{ schemaName: 'new_Url', defaultValue: 'https://example.org/a' }], references: [] } },
    }));
    const reference = measure(dir, true);
    const run = measure(dir, false);
    const extraModules = run.mods - reference.mods;
    const extraHeap = run.heap - reference.heap;
    const said = `reference ${reference.mods} modules / ${(reference.heap / MiB).toFixed(2)} MiB, run ${run.mods} / ${(run.heap / MiB).toFixed(2)} MiB`;
    assert.ok(extraModules <= MAX_EXTRA_MODULES, `the engine route loads ${extraModules} modules more than the run needs (${said}); `
      + 'an operation that reads no app spec must not load the spec modules, other operations\' implementations or host ports it never takes');
    assert.ok(extraHeap <= MAX_EXTRA_HEAP, `the engine route keeps ${(extraHeap / MiB).toFixed(2)} MiB more than the run needs (${said})`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
