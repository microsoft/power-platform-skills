'use strict'; // @test area=build layer=root kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The writer's retained steps path (scripts/host/build-writer/steps.js) takes, when it loads, the library function it took while the
// writer lived there: the solution step its provisioner. The entry's and the run's old paths are gone (nothing but tests required them). A library export replaced after one
// of them loaded does not reach a build, whichever loaded first, the command line's facade or the path; one replaced before every one of
// them loaded does. Each probe runs in a process of its own: what a process captured is fixed for the rest of it.
//
// Each replacement forwards to the export it replaced, so the build is the same build whichever is called; the probe reads which was.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
require('../helpers/own-temp-folder.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(PLUGIN_ROOT);

// [module, export, the build that calls it]: the guard every apply, the runtime a spec with a solution version, its sweep one without.
const CAPTURED = [
  ['host/configuration-create-guard', 'assertConfigurationCreatesClear'],
  ['host/configuration-build', 'createConfigurationRuntime'],
  ['host/configuration-build', 'sweepPendingConfiguration'],
  ['host/entity-provision', 'provisionSolution'],
];

function probe(preload, workspace) {
  const source = `
    const preload = ${JSON.stringify(preload)};
    if (preload) require(preload);
    const called = [];
    for (const [file, name] of ${JSON.stringify(CAPTURED)}) {
      const binding = require('./scripts/' + file + '.js');
      const real = binding[name];
      binding[name] = function replaced(...args) { called.push(name); return real.apply(this, args); };
    }
    const { runSdkBuild } = require('./scripts/host/sdk-build.js');
    const { makeSimpleMockSdk } = require(${JSON.stringify(path.join(SORTED_TESTS_DIR, 'helpers', 'mock-sdk.js'))});
    const spec = (version) => ({
      schemaVersion: 2, minimumPluginVersion: '2.21.0', solution: { uniqueName: 'contoso', publisherPrefix: 'contoso', ...(version ? { version: '1.0.0.0' } : {}) },
      app: { name: 'Capture Probe' }, entities: [{ schemaName: 'contoso_order', primaryAttribute: { schemaName: 'contoso_name' }, columns: [] }],
      appShell: { areas: [{ label: 'Main', groups: [{ label: 'Main', subAreas: [] }] }] },
    });
    (async () => {
      const ends = [];
      for (const version of [false, true]) {
        const { sdk } = makeSimpleMockSdk();
        ends.push(await runSdkBuild(spec(version), { apply: true, workspaceDir: ${JSON.stringify(workspace)} + (version ? '/versioned' : '/plain'), env: 'https://contoso.crm.dynamics.com', sdk, phases: ['solution'] })
          .then(() => 'built', (e) => String(e.code)));
      }
      return { ends, called: [...new Set(called)].sort() };
    })().then((out) => process.stdout.write(JSON.stringify(out)), (e) => { process.stderr.write(String(e && e.stack)); process.exit(1); });
  `;
  const r = spawnSync(process.execPath, ['-e', source], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' } });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test('each retained writer path takes, when it loads, the library functions it took before the writer moved, and nothing else', () => {
  const all = CAPTURED.map(([, name]) => name).sort();
  const expected = {
    '': all,
    './scripts/host/sdk-build.js': [],
    './scripts/host/build-writer/steps.js': all.filter((name) => name !== 'provisionSolution'),
  };
  for (const [preload, called] of Object.entries(expected)) {
    const out = probe(preload, makeTempDir('writer-old-path-captures'));
    // The versioned spec's runtime finds the mock's solution answers incomplete: it stops before any write, the same stop each time.
    assert.deepEqual(out, { ends: ['built', 'configuration-incomplete'], called }, preload || 'nothing loaded first');
  }
});
