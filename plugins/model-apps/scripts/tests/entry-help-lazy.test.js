'use strict'; // @test area=cli layer=entry kind=guard
// `--help` of an entry script prints its usage and exits: it constructs no engine and loads no build writer. Each entry requires
// the engine (scripts/host/engine-node-core.js requires engine/index.js inside createNodeEngine) and the heavy libraries it calls
// at the point of use, so a maker asking for usage does not pay for them. An eager require at the top of an entry — or at the top
// of a module an entry requires at start-up — loads them again, and this guard names the entry and the first such module.
//
// Each case runs in a fresh child process whose preload records require.cache at exit, so the check counts what that process
// loaded. It measures no time. The children write only under a temp folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const PLUGIN = path.resolve(__dirname, '..', '..');
const SCRIPTS_DIR = path.join(PLUGIN, 'scripts');
const rel = (file) => path.relative(PLUGIN, file).split(path.sep).join('/');

// The entry scripts that construct the engine, and data-fix.js (the bulk-write entry): the same list entry-effect-order.test.js pins.
const SCRIPTS = [
  'add-page-to-solution.js', 'ai-preflight.js', 'apps.js', 'build-model-app.js', 'connector.js', 'data-fix.js', 'dataverse-request.js',
  'download-model-app.js', 'genpage-base.js', 'genpage-shared-check.js', 'get-lookup-metadata.js', 'lint-app-spec.js', 'list-command-states.js',
  'list-connections.js', 'list-custom-apis.js', 'list-languages.js', 'list-tables.js', 'modelapps.js', 'plan-app-promotion.js',
  'preview-app.js', 'preview-form.js', 'provision-solution.js', 'solutions.js', 'teardown-model-app.js', 'verify-model-app.js',
  'write-app-spec-doc.js',
];

// The engine is engine/index.js and the factory it re-exports; the writer is the build writer, in the engine and in its Node host.
const FORBIDDEN = [
  (m) => m === 'engine/index.js' || m === 'engine/create-with-profile.js' || m === 'engine/operations/index.js',
  (m) => m.startsWith('engine/build/writer/'),
  (m) => m.startsWith('scripts/lib/build-writer/'),
];

const PRELOAD = `'use strict';
const fs = require('node:fs');
process.on('exit', () => { fs.writeFileSync(process.env.ENTRY_HELP_LAZY_OUT, JSON.stringify(Object.keys(require.cache))); });
`;

test('--help of every engine-hosting entry constructs no engine and loads no build writer', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-help-lazy-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const preload = path.join(tmp, 'preload.js');
  fs.writeFileSync(preload, PRELOAD);
  const cwd = path.join(tmp, 'cwd');
  fs.mkdirSync(cwd);
  const failures = [];
  for (const script of SCRIPTS) {
    const out = path.join(tmp, `${script}.json`);
    const env = { ...process.env, ENTRY_HELP_LAZY_OUT: out, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', NODE_OPTIONS: '' };
    const run = spawnSync(process.execPath, ['--require', preload, path.join(SCRIPTS_DIR, script), '--help'], { cwd, env, encoding: 'utf8', timeout: 60000 });
    // A few entries answer `--help` as an unknown flag (usage and exit 1); that is the usage path too, and the goldens pin its text.
    assert.equal(typeof run.status, 'number', `${script} --help ran to an exit\n${run.stderr}`);
    const loaded = JSON.parse(fs.readFileSync(out, 'utf8')).filter((f) => f.startsWith(PLUGIN + path.sep)).map(rel);
    const bad = loaded.filter((m) => FORBIDDEN.some((is) => is(m)));
    if (bad.length) failures.push(`${script}: ${bad.length} engine / writer module(s), first ${bad[0]}`);
  }
  assert.deepEqual(failures, []);
});
