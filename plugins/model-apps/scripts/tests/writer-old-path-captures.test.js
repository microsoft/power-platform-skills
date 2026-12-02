'use strict'; // @test area=build layer=root kind=transition
// The writer's retained library paths (scripts/lib/build-writer/{steps,run,entry}.js) take, when each loads, the library functions it took
// while the writer lived there: the solution step its provisioner, the run the configuration runtime and its sweep (and, through the
// steps it loads, the provisioner), the entry the receipt guard (and, through its run, the rest). A library export replaced after one
// of them loaded does not reach a build, whichever loaded first, the command line's facade or the path; one replaced before every one of
// them loaded does. Each probe runs in a process of its own: what a process captured is fixed for the rest of it.
//
// Each replacement forwards to the export it replaced, so the build is the same build whichever is called; the probe reads which was.

require('./helpers/own-temp-folder.js');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');

// [module, export, the build that calls it]: the guard every apply, the runtime a spec with a solution version, its sweep one without.
const CAPTURED = [
  ['configuration-create-guard', 'assertConfigurationCreatesClear'],
  ['configuration-build', 'createConfigurationRuntime'],
  ['configuration-build', 'sweepPendingConfiguration'],
  ['entity-provision', 'provisionSolution'],
];

function probe(preload, workspace) {
  const source = `
    const preload = ${JSON.stringify(preload)};
    if (preload) require(preload);
    const called = [];
    for (const [file, name] of ${JSON.stringify(CAPTURED)}) {
      const binding = require('./scripts/lib/' + file + '.js');
      const real = binding[name];
      binding[name] = function replaced(...args) { called.push(name); return real.apply(this, args); };
    }
    const { runSdkBuild } = require('./scripts/lib/sdk-build.js');
    const { makeSimpleMockSdk } = require('./scripts/tests/helpers/mock-sdk.js');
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
    './scripts/lib/sdk-build.js': [],
    './scripts/lib/build-writer/steps.js': all.filter((name) => name !== 'provisionSolution'),
    './scripts/lib/build-writer/run.js': ['assertConfigurationCreatesClear'],
    './scripts/lib/build-writer/entry.js': [],
  };
  for (const [preload, called] of Object.entries(expected)) {
    const out = probe(preload, makeTempDir('writer-old-path-captures'));
    // The versioned spec's runtime finds the mock's solution answers incomplete: it stops before any write, the same stop each time.
    assert.deepEqual(out, { ends: ['built', 'configuration-incomplete'], called }, preload || 'nothing loaded first');
  }
});
