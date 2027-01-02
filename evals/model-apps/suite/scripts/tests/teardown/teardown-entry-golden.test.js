'use strict'; // @test area=teardown layer=entry kind=golden
// The teardown command line's apply, pinned end to end before its run moved into the engine: what it prints, how it exits, every
// request it sends and every file it leaves, for the choices the command line itself makes — its arguments (each flag, a missing or
// unknown one, a missing or unreadable spec, an --env that is not an environment), the confirmation --apply needs
// (--allow-destructive), --clear-workspace, a --workspace that is not there yet, a spec the validation refuses, a workspace holding
// configuration create evidence, a clean run and the same run again, and a run interrupted between two
// table deletes and then resumed; a spec value JSON.parse reads as Infinity (`1e400`) and its controls, a 31 MiB spec under an
// 80 MB heap, a delete failing midway, nothing to delete, another build holding the app's lock, and a preview (no --apply). The route oracle's recordings and helpers/teardown-socket-scenarios.js hold the environment's
// answers (failures midway, throttling, holds); this golden holds the command line around them. A spec of many sample rows under a
// small heap is a measurement whose ending varies with the Node version and the platform: it is held by teardown-row-heavy.test.js,
// not here. Regenerate (only for an intended
// change) with UPDATE_GOLDENS=1; the comparison ignores how git checked the golden out (LF or CRLF).
//
// A run on the network (helpers/teardown-socket-run.js runOn: its own process over an in-memory socket) is written compactly: each
// request as its method and URL with a digest of its header lines and body, each call above the socket as a digest, each file as a
// digest, stdout and stderr in full — so one byte changed anywhere fails, and the golden stays readable. A command line refused
// before it opens a client is run as the plugin's own script, with no socket at all.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { assertGolden, GOLDEN_DIR, UPDATE } = require('../helpers/golden.js');
const { readGoldenText } = require('../helpers/golden-text.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { runOn } = require('../helpers/teardown-socket-run.js');
const { workspaceParent } = require('../../../../../../plugins/model-apps/scripts/host/temp-workspace.js');
const { scenarios, ENVIRONMENT } = require('../helpers/teardown-entry-scenarios.js');

const NAME = 'teardown-entry-vectors.json';
const ENTRY_SCENARIOS = require.resolve('../helpers/teardown-entry-scenarios.js');
const ROLLBACK = require.resolve('../helpers/teardown-rollback-scenarios.js');
const SCRIPT = path.join(PLUGIN_ROOT, 'scripts', 'teardown-model-app.js');

const digest = (value) => crypto.createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex').slice(0, 16);
// runOn's folders are nested (`{ 'name/': { … } }`, null for a folder that is not there); argumentCases' are flat. Both are written
// flat, each file's path with forward slashes (the temp workspaces' folder as `<temp-workspaces>`, below) and its bytes as a digest
// (a process stamp's platform set aside, below), a folder as itself; in the order of the paths as written.
function files(tree, prefix = '', out = {}) {
  if (tree === null) return '(none)';
  const named = Object.keys(tree).map((name) => [prefix + name.split(path.sep).join('/').split(TEMP_PARENT).join('<temp-workspaces>'), name]);
  for (const [key, name] of named.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const value = tree[name];
    if (name.endsWith('/')) {
      out[key] = '(folder)';
      if (value !== null) files(value, key, out);
    } else {
      out[key] = value === '(folder)' ? value : digest(Buffer.isBuffer(value) ? value.toString('base64') : stamped(value));
    }
  }
  return out;
}

// A run as the golden holds it: runOn's normalised observation, its bulky parts as digests. A run resumed after a cut names the
// cut run's child — its pid, and the random suffix of the temporary workspace it left (`teardown-47908-4L0LaW (pid 47908)`) — and
// a path under the run's folder in the platform's separators (`<run>\temp\…`); those are written as `<pid>`, `<random>` and `/`.
// The folder the temp workspaces are made in is named by the platform: Windows `power-platform-skills-model-apps`, POSIX adds the
// user's id (`…-1001`; host/temp-workspace.js workspaceParent) — this machine's name for it is written as `<temp-workspaces>`.
const TEMP_PARENT = path.basename(workspaceParent());
function said(text) {
  return String(text)
    .split(TEMP_PARENT).join('<temp-workspaces>')
    .replace(/\b(teardown-)\d+-[A-Za-z0-9]{6}\b/g, '$1<pid>-<random>')
    .replace(/\(pid \d+/g, '(pid <pid>')
    .replace(/<run>(?:\\\\|\\|\/)[^\s"'`)]*/g, (p) => p.replace(/\\\\|\\/g, '/'));
}

// What the platform adds to a run's folders and files, set aside (as teardown-socket-scenarios.test.js does):
//   - an empty folder in home: Windows makes AppData/Roaming under a home it is handed, and nothing is written in it (temp is kept as it
//     is: the empty folders of a workspace a cut run left there are that run's own);
//   - the temp workspaces' folder name (above), in a file's path;
//   - a process stamp's `"platform"` (host/process-owner.js ownerStamp: a lease lock, a temp workspace's owner file), which runOn keeps
//     and which is process.platform — its pid, and Linux's `ns`/`start`, runOn already sets aside.
function pruned(tree) {
  if (!tree) return tree;
  const out = {};
  for (const [name, value] of Object.entries(tree)) {
    if (!name.endsWith('/') || value === null) { out[name] = value; continue; }
    const inner = pruned(value);
    if (Object.keys(inner).length) out[name] = inner;
  }
  return out;
}
const stamped = (value) => (typeof value === 'string' ? value.replace(/"platform":\s*"[a-z0-9]+"/g, '"platform":"<platform>"') : value);

// A run cut by its scenario (fixtures/route-oracle/teardown/scenarios.js `cancel`) is sent SIGINT with no listener for it, so the platform's
// default ends it (teardown-socket-child.js cancel): POSIX reports the signal (status null, signal SIGINT); Windows — where Node
// delivers a signal to itself by terminating the process — exit status 1 and no signal. Either pair, on its own platform, is
// written as the one fact both mean; any other ending is written as it is.
function ending(run) {
  const bySigint = process.platform === 'win32' ? run.status === 1 && run.signal === null : run.status === null && run.signal === 'SIGINT';
  const unhandled = run.cancel.length === 1 && run.cancel[0].handled === false;
  return unhandled && bySigint ? { status: '<ended by SIGINT>', signal: '<ended by SIGINT>' } : { status: run.status, signal: run.signal };
}

function compact(run) {
  return {
    ...ending(run),
    stdout: said(run.stdout),
    stderr: said(run.stderr),
    requests: run.requests.map((req) => `${req.method} ${req.url} #${digest({ rawHeaders: req.rawHeaders, body: req.body })}`),
    calls: run.calls.map((call) => `${call.ev} #${digest(call)}`),
    workspace: files(run.workspace),
    temp: files(run.temp),
    home: files(pruned(run.home)),
    refused: run.refused,
  };
}

// The folder a command line ran in, in its output, as `<run>` — and a path under it written with forward slashes, so a Windows run
// (backslashes, doubled inside JSON) reads as a POSIX one. The longer of the folder's two names goes first: on macOS the folder
// handed out (/var/…) is a part of its real path (/private/var/…), so the shorter first would leave `/private<run>`.
// The words JSON.parse gives a spec that is not JSON are the running Node's own (Node 22 adds "(line 1 column 3)" to Node 20's
// "… at position 2"): they are written as `<JSON.parse: …>` when they are exactly what this Node says for that file's text.
const NOT_JSON = '{ not json';
const NOT_JSON_SAID = (() => { try { JSON.parse(NOT_JSON); } catch (e) { return e.message; } return null; })();
function portable(text, dir) {
  const real = fs.realpathSync(dir);
  let out = String(text);
  for (const d of [...new Set([dir, real])].sort((a, b) => b.length - a.length)) {
    out = out.split(JSON.stringify(d).slice(1, -1)).join('<run>').split(d).join('<run>');
  }
  out = out.split(NOT_JSON_SAID).join(`<JSON.parse: ${JSON.stringify(NOT_JSON)}>`);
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
    'a spec that is not JSON': { argv: ['--env', E, '--spec', '@broken.json', '--apply', '--allow-destructive'], write: { 'broken.json': NOT_JSON } },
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

// Where the run and the golden part, each place by its keys with the two values. The golden is some 240,000 characters and a failed
// assertGolden shows its first 10,000, so a difference past them would otherwise go unnamed — in a CI log that is all there is to read.
function differences(want, got, at = [], out = []) {
  const place = at.join(' › ') || '(the whole)';
  if (want && got && typeof want === 'object' && typeof got === 'object' && Array.isArray(want) === Array.isArray(got)) {
    for (const key of [...new Set([...Object.keys(want), ...Object.keys(got)])]) {
      if (!(key in got)) out.push(`${place} › ${key}: in the golden only`);
      else if (!(key in want)) out.push(`${place} › ${key}: in this run only: ${JSON.stringify(got[key]).slice(0, 2000)}`);
      else differences(want[key], got[key], [...at, key], out);
    }
  } else if (JSON.stringify(want) !== JSON.stringify(got)) {
    const [a, b] = [String(JSON.stringify(want)), String(JSON.stringify(got))];
    let i = 0;
    while (i < a.length && a[i] === b[i]) i += 1;
    out.push(`${place}: from character ${i}\n  golden:   …${a.slice(Math.max(0, i - 80), i + 400)}\n  this run: …${b.slice(Math.max(0, i - 80), i + 400)}`);
  }
  return out;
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
  if (!UPDATE) {
    const found = differences(JSON.parse(readGoldenText(path.join(GOLDEN_DIR, NAME))), JSON.parse(JSON.stringify(vectors)));
    assert.equal(found.length, 0, `golden mismatch: ${NAME}, at ${found.length} place(s):\n${found.join('\n')}`);
  }
  assertGolden(NAME, `${JSON.stringify(vectors, null, 2)}\n`);
});

test('the golden compares the same under a CRLF checkout', () => {
  const lf = readGoldenText(path.join(GOLDEN_DIR, NAME));
  const crlfFile = path.join(makeTempDir('golden-crlf-'), NAME);
  fs.writeFileSync(crlfFile, lf.replace(/\n/g, '\r\n'));
  assert.notEqual(fs.readFileSync(crlfFile, 'utf8'), lf);
  assert.equal(readGoldenText(crlfFile), lf);
});
