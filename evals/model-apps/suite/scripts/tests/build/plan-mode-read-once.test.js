'use strict'; // @test area=build layer=entry kind=pin
// A plan's mode is one value. `livePlan` is read from the caller's options once, where the plan asks for its build: an options
// object that answers the read through an accessor is asked once, and that answer is the plan's mode — whatever a second read
// would have said.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const PLUGIN = path.resolve(PLUGIN_ROOT);
const ENV = 'https://contoso.crm.dynamics.com';

// The build command called directly (scripts/build-model-app.js runBuildCommand), in a process of its own with its own temp folder:
// `livePlan` answers false to its first read and true to any later one, and counts them.
const CHILD = `
const fs = require('node:fs');
const path = require('node:path');
const entry = require(${JSON.stringify(path.join(PLUGIN, 'scripts', 'build-model-app.js'))});
const dir = process.env.RUN_DIR;
const app = path.join(dir, 'app');
const workspaceDir = path.join(app, '.maker-workspace');
const opts = { apply: false, phases: undefined, profile: 'plan', nonInteractive: true, appDir: app, env: ${JSON.stringify(ENV)}, workspaceDir };
let reads = 0;
Object.defineProperty(opts, 'livePlan', { enumerable: true, configurable: true, get() { reads += 1; return reads !== 1; } });
entry.runBuildCommand({ env: ${JSON.stringify(ENV)}, spec: JSON.parse(fs.readFileSync(path.join(app, 'app-spec.json'), 'utf8')), workspaceDir, opts })
  .then((r) => { process.stdout.write('\\nRESULT ' + JSON.stringify({ ok: r.ok, livePlan: r.payload.livePlan, reads })); process.exit(0); },
    (e) => { process.stdout.write('\\nRESULT ' + JSON.stringify({ error: String(e && e.message), reads })); process.exit(0); });
`;

test('a caller\'s livePlan is read once: an accessor that answers false, then true, is asked once, and the plan is made from the spec alone', () => {
  const dir = makeTempDir('plan-mode-read-once-');
  const temp = path.join(dir, 'temp');
  fs.mkdirSync(temp);
  fs.mkdirSync(path.join(dir, 'app'));
  fs.copyFileSync(path.join(PLUGIN, 'samples', 'app-spec.support-desk.json'), path.join(dir, 'app', 'app-spec.json'));
  const r = spawnSync(process.execPath, ['-e', CHILD], { cwd: dir, encoding: 'utf8', timeout: 120000,
    env: { ...process.env, NODE_OPTIONS: '', TEMP: temp, TMP: temp, TMPDIR: temp, RUN_DIR: dir, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' } });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout.slice(r.stdout.lastIndexOf('RESULT ') + 7)), { ok: true, livePlan: false, reads: 1 });
});
