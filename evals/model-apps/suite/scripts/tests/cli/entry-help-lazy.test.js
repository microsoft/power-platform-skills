'use strict'; // @test area=cli layer=entry kind=guard
// `--help` of an entry script prints its usage and exits: it constructs no engine and loads no build writer. Each entry requires
// the engine (scripts/host/engine-node-core.js requires engine/index.js inside createNodeEngine) and the heavy libraries it calls
// at the point of use, so a maker asking for usage does not pay for them. An eager require at the top of an entry — or at the top
// of a module an entry requires at start-up — loads them again, and this guard names the entry and the first such module.
//
// Each case runs in a fresh child process whose preload records require.cache at exit, so the check counts what that process
// loaded. It measures no time. The children write only under a temp folder, and the preload refuses child processes and sockets,
// so an entry that does not read `--help` as usage cannot reach anything.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const PLUGIN = path.resolve(PLUGIN_ROOT);
const SCRIPTS_DIR = path.join(PLUGIN_ROOT, 'scripts');
const rel = (file) => path.relative(PLUGIN, file).split(path.sep).join('/');

// Every entry script in scripts/ — a new one is checked without being registered — except the three whose `--help` is not a usage
// path: the test runner runs the suite, the icon regenerator rewrites the plugin's verified icons, and the Playwright launcher
// starts its server whatever it is passed.
const NOT_USAGE = new Set(['run-tests.js', 'regenerate-verified-icons.js', 'launch-playwright-mcp.js']);
const SCRIPTS = fs.readdirSync(SCRIPTS_DIR).filter((f) => f.endsWith('.js') && !NOT_USAGE.has(f)).sort();

// The engine is engine/index.js and the factory it re-exports; the writer is the build writer, in the engine and in its Node host.
const FORBIDDEN = [
  (m) => m === 'engine/index.js' || m === 'engine/create-with-profile.js' || m === 'engine/operations/index.js',
  (m) => m.startsWith('engine/build/writer/'),
  (m) => m.startsWith('scripts/lib/build-writer/') || m.startsWith('scripts/host/build-writer/'),
];

const PRELOAD = `'use strict';
const fs = require('node:fs');
const cp = require('node:child_process');
const net = require('node:net');
for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) cp[name] = () => { throw new Error('child process refused'); };
net.Socket.prototype.connect = function refused() { throw new Error('socket refused'); };
process.on('exit', () => { fs.writeFileSync(process.env.ENTRY_HELP_LAZY_OUT, JSON.stringify(Object.keys(require.cache))); });
`;

function helpOf(script, tmp, preload) {
  const out = path.join(tmp, `${script}.json`);
  const cwd = fs.mkdtempSync(path.join(tmp, 'cwd-'));
  const env = { ...process.env, ENTRY_HELP_LAZY_OUT: out, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', NODE_OPTIONS: '' };
  return new Promise((resolve) => {
    const child = execFile(process.execPath, ['--require', preload, path.join(SCRIPTS_DIR, script), '--help'], { cwd, env, encoding: 'utf8', timeout: 60000 }, (err, stdout, stderr) => {
      resolve({ script, exited: !err || typeof err.code === 'number', stderr, out });
    });
    child.stdin.end();
  });
}

test('--help of every entry script constructs no engine and loads no build writer', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-help-lazy-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const preload = path.join(tmp, 'preload.js');
  fs.writeFileSync(preload, PRELOAD);
  assert.ok(SCRIPTS.includes('build-model-app.js') && SCRIPTS.includes('data-fix.js'), 'the entry list is read from scripts/');
  const runs = [];
  for (let i = 0; i < SCRIPTS.length; i += 4) runs.push(...await Promise.all(SCRIPTS.slice(i, i + 4).map((s) => helpOf(s, tmp, preload))));
  const failures = [];
  for (const { script, exited, stderr, out } of runs) {
    // Most entries answer `--help` as an unknown flag (usage and exit 1); that is the usage path too, and the goldens pin its text.
    assert.ok(exited && fs.existsSync(out), `${script} --help ran to an exit\n${stderr}`);
    const loaded = JSON.parse(fs.readFileSync(out, 'utf8')).filter((f) => f.startsWith(PLUGIN + path.sep)).map(rel);
    const bad = loaded.filter((m) => FORBIDDEN.some((is) => is(m)));
    if (bad.length) failures.push(`${script}: ${bad.length} engine / writer module(s), first ${bad[0]}: require the engine host or the writer `
      + 'where the work needs it (inside main, after the arguments are read), not at the top of the entry or of a module it loads at start-up');
  }
  assert.deepEqual(failures, []);
});
