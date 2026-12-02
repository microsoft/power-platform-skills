'use strict'; // @test area=teardown layer=entry kind=golden
// The teardown command line's apply, pinned end to end before its run moved into the engine: what it prints, how it exits, every
// request it sends and every file it leaves, for the choices the command line itself makes — its arguments (each flag, a missing or
// unknown one, a missing or unreadable spec, an --env that is not an environment), the confirmation --apply needs
// (--allow-destructive), --clear-workspace, a --workspace that is not there yet, a spec the validation refuses, a workspace holding
// configuration create evidence, a clean run and the same run again, and a run interrupted between two
// table deletes and then resumed; a spec value JSON.parse reads as Infinity (`1e400`) and its controls, a 31 MiB spec under an
// 80 MB heap, a delete failing midway, nothing to delete, another build holding the app's lock, and a preview (no --apply). The route oracle's recordings and helpers/teardown-socket-scenarios.js hold the environment's
// answers (failures midway, throttling, holds); this golden holds the command line around them. Regenerate (only for an intended
// change) with UPDATE_GOLDENS=1; the comparison ignores how git checked the golden out (LF or CRLF).
//
// A run on the network (helpers/teardown-socket-run.js runOn: its own process over an in-memory socket) is written compactly: each
// request as its method and URL with a digest of its header lines and body, each call above the socket as a digest, each file as a
// digest, stdout and stderr in full — so one byte changed anywhere fails, and the golden stays readable. A command line refused
// before it opens a client is run as the plugin's own script, with no socket at all.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { assertGolden, GOLDEN_DIR } = require('./helpers/golden.js');
const { readGoldenText } = require('./helpers/golden-text.js');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { runOn } = require('./helpers/teardown-socket-run.js');
const { scenarios, ENVIRONMENT } = require('./helpers/teardown-entry-scenarios.js');

const NAME = 'teardown-entry-vectors.json';
const ENTRY_SCENARIOS = require.resolve('./helpers/teardown-entry-scenarios.js');
const ROLLBACK = require.resolve('./helpers/teardown-rollback-scenarios.js');
const SCRIPT = path.join(__dirname, '..', 'teardown-model-app.js');

const digest = (value) => crypto.createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex').slice(0, 16);
// runOn's folders are nested (`{ 'name/': { … } }`, null for a folder that is not there); argumentCases' are flat. Both are written
// flat, each file's path with forward slashes and its bytes as a digest, a folder as itself.
function files(tree, prefix = '', out = {}) {
  if (tree === null) return '(none)';
  for (const name of Object.keys(tree).sort()) {
    const value = tree[name];
    const key = prefix + name.split(path.sep).join('/');
    if (name.endsWith('/')) {
      out[key] = '(folder)';
      if (value !== null) files(value, key, out);
    } else {
      out[key] = value === '(folder)' ? value : digest(Buffer.isBuffer(value) ? value.toString('base64') : value);
    }
  }
  return out;
}

// A run as the golden holds it: runOn's normalised observation, its bulky parts as digests. A run resumed after a cut names the
// cut run's child — its pid, and the random suffix of the temporary workspace it left (`teardown-47908-4L0LaW (pid 47908)`) — and
// a path under the run's folder in the platform's separators (`<run>\temp\…`); those are written as `<pid>`, `<random>` and `/`.
function said(text) {
  return String(text)
    .replace(/\b(teardown-)\d+-[A-Za-z0-9]{6}\b/g, '$1<pid>-<random>')
    .replace(/\(pid \d+/g, '(pid <pid>')
    .replace(/<run>(?:\\\\|\\|\/)[^\s"'`)]*/g, (p) => p.replace(/\\\\|\\/g, '/'));
}

function compact(run) {
  return {
    status: run.status,
    signal: run.signal,
    stdout: said(run.stdout),
    stderr: said(run.stderr),
    requests: run.requests.map((req) => `${req.method} ${req.url} #${digest({ rawHeaders: req.rawHeaders, body: req.body })}`),
    calls: run.calls.map((call) => `${call.ev} #${digest(call)}`),
    workspace: files(run.workspace),
    temp: files(run.temp),
    home: files(run.home),
    refused: run.refused,
  };
}

// The folder a command line ran in, in its output, as `<run>` — and a path under it written with forward slashes, so a Windows run
// (backslashes, doubled inside JSON) reads as a POSIX one.
function portable(text, dir) {
  const real = fs.realpathSync(dir);
  let out = String(text);
  for (const d of [...new Set([dir, real])]) {
    out = out.split(JSON.stringify(d).slice(1, -1)).join('<run>').split(d).join('<run>');
  }
  return out.replace(/<run>(?:\\\\|\\|\/)[^\s"'`)]*/g, (p) => p.replace(/\\\\|\\/g, '/'));
}

function treeOf(dir) {
  const out = {};
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const full = path.join(entry.parentPath || entry.path, entry.name);
    out[path.relative(dir, full)] = entry.isFile() ? fs.readFileSync(full) : '(folder)';
  }
  return out;
}

const SPEC = (root) => JSON.parse(fs.readFileSync(path.join(root, 'app', 'app-spec.json'), 'utf8'));

// The command lines refused before a client exists: each in its own folder holding the recorded app, no socket, no `az`.
function argumentCases(start) {
  const E = ENVIRONMENT;
  const cases = {
    'no arguments': { argv: [] },
    'only --env': { argv: ['--env', E] },
    'only --spec': { argv: ['--spec', '@app-spec.json', '--apply'] },
    '--env with no value': { argv: ['--spec', '@app-spec.json', '--apply', '--env'] },
    'a mistyped safety flag': { argv: ['--env', E, '--spec', '@app-spec.json', '--apply', '--allow-destructiv'] },
    'an unknown flag': { argv: ['--env', E, '--spec', '@app-spec.json', '--apply', '--force'] },
    '--workspace with no value': { argv: ['--env', E, '--spec', '@app-spec.json', '--apply', '--workspace'] },
    'a spec file that is not there': { argv: ['--env', E, '--spec', '@missing.json', '--apply', '--allow-destructive'] },
    'a spec that is not JSON': { argv: ['--env', E, '--spec', '@broken.json', '--apply', '--allow-destructive'], write: { 'broken.json': '{ not json' } },
    'a positional spec and an --env that is not https': { argv: ['--env', 'http://contoso.crm.dynamics.com', '@app-spec.json', '--apply', '--allow-destructive'] },
    'an --env with a path': { argv: ['--env', `${E}/main.aspx`, '--spec', '@app-spec.json', '--apply', '--allow-destructive'] },
    'configuration create evidence in the workspace': {
      argv: ['--env', E, '--spec', '@app-spec.json', '--apply', '--allow-destructive'],
      write: { '.maker-workspace/configuration-create-state.unknown.json': '{}' },
    },
    'configuration create evidence in a named workspace, without --allow-destructive': {
      argv: ['--env', E, '--spec', '@app-spec.json', '--apply', '--workspace', 'ws'],
      write: { 'ws/configuration-create-state.unknown.json': '{}' },
    },
  };
  return Object.entries(cases).map(([name, c]) => {
    const dir = fs.mkdtempSync(path.join(start.root, 'argv-'));
    fs.cpSync(start.dir, dir, { recursive: true });
    for (const [file, text] of Object.entries(c.write || {})) {
      fs.mkdirSync(path.dirname(path.join(dir, 'app', file)), { recursive: true });
      fs.writeFileSync(path.join(dir, 'app', file), text);
    }
    for (const sub of ['temp', 'home']) fs.mkdirSync(path.join(dir, sub), { recursive: true });
    const temp = path.join(dir, 'temp');
    const ran = spawnSync(process.execPath, [SCRIPT, ...c.argv], {
      cwd: path.join(dir, 'app'),
      env: { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp, HOME: path.join(dir, 'home'), USERPROFILE: path.join(dir, 'home'), PATH: '', POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
      encoding: 'utf8', windowsHide: true, timeout: 60000,
    });
    return [name, {
      status: ran.status,
      stdout: portable(ran.stdout, dir),
      stderr: portable(ran.stderr, dir),
      app: files(treeOf(path.join(dir, 'app'))),
      temp: Object.keys(treeOf(temp)).length,
    }];
  });
}

test('the teardown command line\'s apply matches the golden: its arguments, its confirmation, its workspace, a re-run and a resume', { timeout: 600000 }, async () => {
  const root = makeTempDir('teardown-entry-golden-');
  const start = fs.mkdtempSync(path.join(root, 'start-'));
  scenarios.apply.setup({ runDir: start, environment: ENVIRONMENT });
  const rollbackStart = fs.mkdtempSync(path.join(root, 'rollback-start-'));
  require(ROLLBACK).scenarios.complete.setup({ runDir: rollbackStart, environment: ENVIRONMENT });
  assert.ok(SPEC(start).app, 'the recorded app');

  const vectors = { arguments: Object.fromEntries(argumentCases({ root, dir: start })), runs: {} };
  // runOn copies a starting folder made once, so a scenario that starts elsewhere (its own `setup`) gets its own.
  for (const [name, scenario] of Object.entries(scenarios)) {
    let from = start;
    if (scenario.setup !== scenarios.apply.setup) {
      from = fs.mkdtempSync(path.join(root, 'start-'));
      scenario.setup({ runDir: from, environment: ENVIRONMENT });
    }
    vectors.runs[name] = compact(await runOn(ENTRY_SCENARIOS, name, from, { root }));
  }
  // The rollback scenarios keep the environment's state in the run's folder, so a run again in it finds what the first left.
  const done = await runOn(ROLLBACK, 'complete', rollbackStart, { root });
  vectors.runs['a clean run'] = compact(done);
  vectors.runs['the same run again, in the same folder'] = compact(await runOn(ROLLBACK, 'complete', rollbackStart, { root, reuse: done.runDir }));
  const cut = await runOn(ROLLBACK, 'between-table-deletes', rollbackStart, { root });
  vectors.runs['interrupted between two table deletes'] = compact(cut);
  vectors.runs['resumed'] = compact(await runOn(ROLLBACK, 'complete', rollbackStart, { root, reuse: cut.runDir }));
  assertGolden(NAME, `${JSON.stringify(vectors, null, 2)}\n`);
});

test('the golden compares the same under a CRLF checkout', () => {
  const lf = readGoldenText(path.join(GOLDEN_DIR, NAME));
  const crlfFile = path.join(makeTempDir('golden-crlf-'), NAME);
  fs.writeFileSync(crlfFile, lf.replace(/\n/g, '\r\n'));
  assert.notEqual(fs.readFileSync(crlfFile, 'utf8'), lf);
  assert.equal(readGoldenText(crlfFile), lf);
});
