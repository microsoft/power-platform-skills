// @test area=cli layer=entry kind=behaviour
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const {
  compareSemver,
  detectHost,
  formatUpdateMessage,
  readMarketplaceName,
} = require('../../../../../../plugins/model-apps/scripts/check-version.js');

test('compareSemver compares major, minor, and patch versions', () => {
  assert.equal(compareSemver('1.2.0', '1.2.0'), 0);
  assert.equal(compareSemver('1.2', '1.2.0'), 0);
  assert.equal(compareSemver('1.2.0', '2.0.0'), 1);
  assert.equal(compareSemver('1.2.0', '1.3.0'), 1);
  assert.equal(compareSemver('1.2.0', '1.2.1'), 1);
  assert.equal(compareSemver('2.0.0', '1.9.9'), -1);
});

test('detectHost recognizes GitHub Copilot CLI', () => {
  assert.equal(detectHost({ COPILOT_CLI: '1' }), 'copilot');
  assert.equal(detectHost({}), 'claude');
});

test('formatUpdateMessage emits Copilot update commands', () => {
  const message = formatUpdateMessage(
    'model-apps',
    '2.4.3',
    '2.4.4',
    'power-platform-skills',
    'copilot'
  );

  assert.match(message, /model-apps 2\.4\.3 -> 2\.4\.4/);
  assert.match(message, /copilot plugin marketplace update power-platform-skills/);
  assert.match(message, /copilot plugin update model-apps@power-platform-skills/);
  assert.ok(message.indexOf('marketplace update') < message.indexOf('plugin update model-apps@'));
});

test('formatUpdateMessage emits Claude update commands', () => {
  const message = formatUpdateMessage(
    'model-apps',
    '2.4.3',
    '2.4.4',
    'power-platform-skills',
    'claude'
  );

  assert.match(message, /claude plugin marketplace update power-platform-skills/);
  assert.match(message, /claude plugin update model-apps@power-platform-skills/);
});

test('formatUpdateMessage uses the plain plugin name without a marketplace', () => {
  const message = formatUpdateMessage('model-apps', '2.4.3', '2.4.4', null, 'copilot');

  assert.match(message, /copilot plugin update model-apps/);
  assert.doesNotMatch(message, /marketplace update/);
  assert.doesNotMatch(message, /@/);
});

test('readMarketplaceName reads the repository marketplace', () => {
  const { execSync } = require('node:child_process');
  const gitRoot = execSync('git rev-parse --show-toplevel', { encoding: 'utf8' }).trim();

  assert.equal(readMarketplaceName(gitRoot), 'power-platform-skills');
});

test('readMarketplaceName falls back to the legacy marketplace path', () => {
  const tempDir = makeTempDir('model-apps-version-');
  fs.mkdirSync(path.join(tempDir, '.claude-plugin'));
  fs.writeFileSync(
    path.join(tempDir, '.claude-plugin', 'marketplace.json'),
    JSON.stringify({ name: 'legacy-marketplace' })
  );

  assert.equal(readMarketplaceName(tempDir), 'legacy-marketplace');
});

test('readMarketplaceName returns null when no marketplace exists', () => {
  const tempDir = makeTempDir('model-apps-version-');
  assert.equal(readMarketplaceName(tempDir), null);
});

// End-to-end: the skills run `node "${PLUGIN_ROOT}/scripts/check-version.js"` from the USER's project
// directory, so every git call must be anchored to the plugin, never to process.cwd().
const SCRIPT = path.join(PLUGIN_ROOT, 'scripts', 'check-version.js');
// check-version.js starts git through the plugin's process runner, so a copied plugin needs it too — with every module the runner
// requires, at any depth (it puts the output guard on before it starts a program: host/output-redaction.js and the rule it reads).
// The requires are read from the source, `require('./x.js')` or `require('../../engine/…')`, so a module the runner comes to need is copied too.
const copyRunner = (pluginDir) => {
  const seen = new Set();
  const visit = (rel) => {
    if (seen.has(rel)) return;
    seen.add(rel);
    const text = fs.readFileSync(path.join(PLUGIN_ROOT, rel), 'utf8');
    fs.mkdirSync(path.dirname(path.join(pluginDir, rel)), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, rel), text);
    for (const [, spec] of text.matchAll(/require\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g)) {
      visit(path.relative(PLUGIN_ROOT, path.resolve(PLUGIN_ROOT, path.dirname(rel), spec)));
    }
  };
  visit(path.join('scripts', 'host', 'process-runner.js'));
};

// The fixture's own git calls (not check-version's: the script's git runs once, as a user's would).
function git(cwd, ...args) {
  return execFileSync('git', ['-c', 'user.email=test@example.com', '-c', 'user.name=test', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

// On a busy Windows machine the antivirus opens each object git has just written to scan it, and git, reading it back a moment later,
// fails with
//   error: unable to open loose object 389e2046…: Permission denied
//   fatal: loose object 389e2046… (stored in .git/objects/38/9e2046…) is corrupt
// although nothing is corrupt and the same command succeeds once the scan ends (seen on `push`). Such a failed command may already have
// moved a ref, the index or the remote, so it is never repeated in place: the whole fixture is thrown away and built again in a new folder,
// from nothing, a few times with a growing pause. Any other failure, or one that outlasts the pauses, fails the test as before. Only the
// setup is built again; the script under test runs once, on a fixture that was built whole.
const SCAN_HELD = /Permission denied|Access is denied|being used by another process/;
function freshFixture(build, attempts = 3) {
  for (let attempt = 1; ; attempt += 1) {
    const tmp = shortPathOnWindows(fs.mkdtempSync(path.join(os.tmpdir(), 'check-version-e2e-')));
    try {
      return { tmp, ...build(tmp) };
    } catch (e) {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      if (process.platform !== 'win32' || attempt >= attempts || !SCAN_HELD.test(String(e.stderr || ''))) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500 * attempt);
    }
  }
}

// On Windows, spell a folder with its 8.3 short name when it has one (C:\Users\RUNNER~1\...). The
// GitHub Windows runner's temp directory is spelled that way while git reports the long name, which is
// how the version check once pointed outside its own repository; spelling it short here reproduces that
// on any Windows machine, not only on the runner.
function shortPathOnWindows(p) {
  if (process.platform !== 'win32') return p;
  // A shell string, not an argv array: Node would escape the inner quotes and cmd would read them
  // literally, so `for` would echo a mangled path instead of the short name.
  const r = spawnSync(`for %I in ("${p}") do @echo %~sI`, { shell: true, encoding: 'utf8' });
  const out = String(r.stdout || '').trim();
  return out && fs.existsSync(out) ? out : p;
}

function writePluginManifest(pluginDir, version) {
  fs.mkdirSync(path.join(pluginDir, '.plugin'), { recursive: true });
  fs.writeFileSync(path.join(pluginDir, '.plugin', 'plugin.json'), JSON.stringify({ name: 'model-apps', version }));
}

// A user project that is a git repo with its own origin: the script must never fetch it.
function makeUserProject(tmp) {
  git(tmp, 'init', '-q', '--bare', 'user-origin.git');
  git(tmp, 'init', '-q', '-b', 'main', 'project');
  const project = path.join(tmp, 'project');
  git(project, 'commit', '-q', '--allow-empty', '-m', 'init');
  git(project, 'remote', 'add', 'origin', path.join(tmp, 'user-origin.git'));
  git(project, 'push', '-q', 'origin', 'main');
  fs.rmSync(path.join(project, '.git', 'FETCH_HEAD'), { force: true });
  return project;
}

function runScript(scriptPath, cwd) {
  return execFileSync(process.execPath, [scriptPath], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, COPILOT_CLI: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

test('check-version compares against the PLUGIN clone, not the git repo it is run from', () => {
  const { tmp, project } = freshFixture((tmp) => {
    // The plugin's own repository: origin/main publishes 1.1.0 after this clone was taken at 1.0.0.
    git(tmp, 'init', '-q', '--bare', 'origin.git');
    git(tmp, 'init', '-q', '-b', 'main', 'seed');
    const seed = path.join(tmp, 'seed');
    fs.writeFileSync(path.join(seed, 'marketplace.json'), JSON.stringify({ name: 'test-market' }));
    const seedPlugin = path.join(seed, 'plugins', 'model-apps');
    writePluginManifest(seedPlugin, '1.0.0');
    fs.mkdirSync(path.join(seedPlugin, 'scripts'), { recursive: true });
    fs.copyFileSync(SCRIPT, path.join(seedPlugin, 'scripts', 'check-version.js'));
    copyRunner(seedPlugin);
    git(seed, 'add', '-A');
    git(seed, 'commit', '-q', '-m', 'v1.0.0');
    git(seed, 'remote', 'add', 'origin', path.join(tmp, 'origin.git'));
    git(seed, 'push', '-q', 'origin', 'main');
    git(tmp, 'clone', '-q', '-b', 'main', path.join(tmp, 'origin.git'), 'clone');
    writePluginManifest(seedPlugin, '1.1.0');
    git(seed, 'commit', '-q', '-am', 'v1.1.0');
    git(seed, 'push', '-q', 'origin', 'main');
    return { project: makeUserProject(tmp) };
  });
  try {
    const out = runScript(path.join(tmp, 'clone', 'plugins', 'model-apps', 'scripts', 'check-version.js'), project);

    assert.match(out, /Plugin update available: model-apps 1\.0\.0 -> 1\.1\.0\./);
    assert.match(out, /copilot plugin marketplace update test-market/);
    assert.equal(fs.existsSync(path.join(project, '.git', 'FETCH_HEAD')), false, 'the user project must not be fetched');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// The shipped script itself (not a copy, so its own manifest is the local version), run as a child process with a fake `git` alone on
// PATH (helpers/fake-pac.js): every answer git could give is scripted, so no network, clone or real git is needed. The local version
// changes with every release, so the remote one is derived from it.
const { installFakePac, envWithOnlyOnPath } = require('../helpers/fake-pac.js');
const LOCAL = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, '.plugin', 'plugin.json'), 'utf8'));
const NEWER = `${Number(LOCAL.version.split('.')[0]) + 1}.0.0`;
const PREFIX = 'plugins/model-apps/';
const SHOW_OPEN = ['show', `origin/main:${PREFIX}.plugin/plugin.json`];
const SHOW_LEGACY = ['show', `origin/main:${PREFIX}.claude-plugin/plugin.json`];
const FATAL = { status: 128, stderr: 'fatal: not a git repository (or any of the parent directories): .git\n' };

// `git`: the fake's answers after `rev-parse` (null: no git on PATH at all); `marketplace`: the file at the repository root, if any.
function runWithGit(git, { marketplace = JSON.stringify({ name: 'test-market' }), host = {} } = {}) {
  const tmp = makeTempDir('check-version-git-');
  const bin = path.join(tmp, 'bin');
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(bin);
  fs.mkdirSync(repo);
  if (marketplace !== null) fs.writeFileSync(path.join(repo, 'marketplace.json'), marketplace);
  const fake = git && installFakePac(bin, {
    name: 'git',
    responses: [{ match: ['rev-parse', '--show-toplevel'], stdout: `${repo}\n` }, { match: ['rev-parse', '--show-prefix'], stdout: `${PREFIX}\n` }, ...git],
  });
  const base = { ...process.env };
  for (const key of Object.keys(base)) if (/^(COPILOT_|FAKE_PAC_)/i.test(key)) delete base[key];
  const r = spawnSync(process.execPath, [SCRIPT], {
    cwd: tmp,
    encoding: 'utf8',
    env: envWithOnlyOnPath(base, bin, { ...(fake ? { FAKE_PAC_CONFIG: fake.configPath } : {}), ...host }),
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, calls: fake ? fake.calls().map((c) => c.args.join(' ')) : [] };
}
const remote = (version) => ({ stdout: JSON.stringify({ name: 'model-apps', version }) });
const notice = (host, market) => `\nPlugin update available: ${LOCAL.name} ${LOCAL.version} -> ${NEWER}.\n${market
  ? `Run:\n  ${host} plugin marketplace update ${market}\n  ${host} plugin update ${LOCAL.name}@${market}`
  : `Run: ${host} plugin update ${LOCAL.name}`}\n`;

test('check-version prints the update notice, on stdout only, when origin/main carries a newer version', () => {
  const r = runWithGit([{ match: ['fetch'] }, { match: SHOW_OPEN, ...remote(NEWER) }], { host: { COPILOT_CLI: '1' } });
  assert.deepStrictEqual({ status: r.status, stdout: r.stdout, stderr: r.stderr }, { status: 0, stdout: notice('copilot', 'test-market'), stderr: '' });
  assert.deepStrictEqual(r.calls, ['rev-parse --show-toplevel', 'rev-parse --show-prefix', 'fetch origin main --quiet', SHOW_OPEN.join(' ')]);

  const plain = runWithGit([{ match: ['fetch'] }, { match: SHOW_OPEN, ...remote(NEWER) }], { marketplace: null });
  assert.strictEqual(plain.stdout, notice('claude', null), 'no marketplace file: the plain plugin name, for the default host');
});

test('check-version is silent when origin/main carries the same or an older version', () => {
  for (const version of [LOCAL.version, '0.0.1']) {
    const r = runWithGit([{ match: ['fetch'] }, { match: SHOW_OPEN, ...remote(version) }]);
    assert.deepStrictEqual({ status: r.status, stdout: r.stdout, stderr: r.stderr }, { status: 0, stdout: '', stderr: '' }, version);
    assert.strictEqual(r.calls.length, 4);
  }
});

test('check-version is silent, and exits 0, when git is missing or the plugin is not a checkout', () => {
  assert.deepStrictEqual(runWithGit(null), { status: 0, stdout: '', stderr: '', calls: [] }, 'no git on PATH');
  const bin = makeTempDir('check-version-nogit-');
  const fake = installFakePac(bin, { name: 'git', responses: [{ match: ['rev-parse'], ...FATAL }] });
  const r = spawnSync(process.execPath, [SCRIPT], { cwd: bin, encoding: 'utf8', env: envWithOnlyOnPath(process.env, bin, { FAKE_PAC_CONFIG: fake.configPath }) });
  assert.deepStrictEqual({ status: r.status, stdout: r.stdout, stderr: r.stderr }, { status: 0, stdout: '', stderr: '' }, 'git refuses: not a repository');
  assert.deepStrictEqual(fake.calls().map((c) => c.args.join(' ')), ['rev-parse --show-toplevel'], 'nothing is fetched');
});

test('a fetch that fails (no network, a timeout) falls back to the cached origin/main', () => {
  const r = runWithGit([{ match: ['fetch'], status: 128, stderr: 'fatal: unable to access: Could not resolve host: github.com\n' }, { match: SHOW_OPEN, ...remote(NEWER) }], { host: { COPILOT_CLI: '1' } });
  assert.deepStrictEqual({ status: r.status, stdout: r.stdout, stderr: r.stderr }, { status: 0, stdout: notice('copilot', 'test-market'), stderr: '' });
  assert.strictEqual(r.calls[3], SHOW_OPEN.join(' '));
});

test('origin/main without the Open Plugins manifest is read at the legacy path; with neither, or no usable version, nothing is said', () => {
  const legacy = runWithGit([{ match: ['fetch'] }, { match: SHOW_OPEN, ...FATAL }, { match: SHOW_LEGACY, ...remote(NEWER) }], { host: { COPILOT_CLI: '1' } });
  assert.strictEqual(legacy.stdout, notice('copilot', 'test-market'));
  assert.deepStrictEqual(legacy.calls.slice(3), [SHOW_OPEN.join(' '), SHOW_LEGACY.join(' ')]);

  for (const [what, answers] of [
    ['neither path', [{ match: SHOW_OPEN, ...FATAL }, { match: SHOW_LEGACY, ...FATAL }]],
    ['no version', [{ match: SHOW_OPEN, stdout: JSON.stringify({ name: 'model-apps' }) }]],
    ['not JSON', [{ match: SHOW_OPEN, stdout: 'not json' }, { match: SHOW_LEGACY, stdout: '{' }]],
  ]) {
    const r = runWithGit([{ match: ['fetch'] }, ...answers]);
    assert.deepStrictEqual({ status: r.status, stdout: r.stdout, stderr: r.stderr }, { status: 0, stdout: '', stderr: '' }, what);
    assert.strictEqual(r.calls[3], SHOW_OPEN.join(' '), `${what}: origin/main was read`);
  }
});

test('an unreadable marketplace file at the repository root swallows the notice: every error is silent', () => {
  const r = runWithGit([{ match: ['fetch'] }, { match: SHOW_OPEN, ...remote(NEWER) }], { marketplace: '{ not json' });
  assert.deepStrictEqual({ status: r.status, stdout: r.stdout, stderr: r.stderr }, { status: 0, stdout: '', stderr: '' });
  assert.strictEqual(r.calls.length, 4, 'the newer version was read before the marketplace file');
});

test('check-version exits silently, touching no repository, when the plugin is not a git clone', () => {
  // Marketplace installs are plain copies of the plugin directory, not clones.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'check-version-copy-'));
  try {
    const plugin = path.join(tmp, 'installed', 'model-apps');
    writePluginManifest(plugin, '1.0.0');
    fs.mkdirSync(path.join(plugin, 'scripts'), { recursive: true });
    fs.copyFileSync(SCRIPT, path.join(plugin, 'scripts', 'check-version.js'));
    copyRunner(plugin);
    const project = makeUserProject(tmp);

    const out = runScript(path.join(plugin, 'scripts', 'check-version.js'), project);

    assert.equal(out, '');
    assert.equal(fs.existsSync(path.join(project, '.git', 'FETCH_HEAD')), false, 'the user project must not be fetched');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// The plugin's process runner guards the streams before it starts a program (it may print what that program said), and NOT the error that ends the
// process: a crash after git ran prints what Node prints — its own text, the line of source it quotes, its exit status — as a process that started git
// directly does. The preload lets git run once, for real, then ends the process with an error nothing catches, once check-version is past its calls.
test('a crash after check-version started git prints exactly what Node prints for it, as without the plugin\'s runner', () => {
  const dir = makeTempDir('check-version-crash-');
  const preload = path.join(dir, 'crash.js');
  fs.writeFileSync(preload, [
    "const childProcess = require('node:child_process');",
    'const real = childProcess.execFileSync;',
    'let calls = 0;',
    'childProcess.execFileSync = function execFileSync(...args) {',
    '  calls += 1;',
    "  if (calls > 1) throw new Error('no second call');",
    '  const out = real.apply(this, args);',
    "  setImmediate(() => { throw new Error('crash after git'); });",
    '  return out;',
    '};',
    '',
  ].join('\n'));
  const env = { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' };
  const crashed = spawnSync(process.execPath, ['-r', preload, SCRIPT], { cwd: dir, encoding: 'utf8', env });
  const control = spawnSync(process.execPath, ['-r', preload, '-e', "require('node:child_process').execFileSync('git', ['--version'])"], { cwd: dir, encoding: 'utf8', env });
  assert.equal(control.status, 1, control.stderr);
  assert.match(control.stderr, /crash after git/);
  assert.equal(crashed.status, 1, crashed.stderr);
  assert.equal(crashed.stdout, '');
  assert.equal(crashed.stderr, control.stderr);
  assert.match(crashed.stderr, /Node\.js v\d/);
  assert.doesNotMatch(crashed.stderr, /^Uncaught/);
});
