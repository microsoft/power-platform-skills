'use strict'; // @test area=hosts layer=entry kind=behaviour
// host/windows-folder-acl.js ASKED EARLY: a command that will make a throwaway workspace asks Windows who its user is as it starts, and whoever makes the workspace waits for that answer. It
// is the question that was always asked - one start of `whoami`, found the same way, with the same arguments - put sooner; what is done with the answer is where it was. An early question
// that fails, is slow, or answers anything but one whole SID counts for nothing: the user is asked as ever.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const HOST = path.join(PLUGIN_ROOT, 'scripts', 'host');
const ACL = path.join(HOST, 'windows-folder-acl.js');
const USER = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
const OTHER = 'S-1-5-21-1111111111-2222222222-3333333333-1002';
const WHOLE = `"CONTOSO\\maker","${USER}"\r\n`;
const ASK = ['/user', '/fo', 'csv', '/nh'];

// The module over stand-ins for the two ways it starts a program. `sync` records every program started and waited for: whoami answers the user, `icacls /save` the list the folder has.
// `child` is the one started early: what it prints and how it ends is the test's to say.
// `noPipe`: the child Node hands back when the system is out of file handles, without a `stdout`. `killFails`: ending it throws.
function windows({ noPipe = false, killFails = false, sddl = `D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${USER})`, refuses = false } = {}) {
  const runner = require(path.join(HOST, 'process-runner.js'));
  const real = { spawnProcess: runner.spawnProcess, spawnResultSync: runner.spawnResultSync };
  const cached = require.cache[ACL];
  const sync = [];
  const early = [];
  const child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, kills: 0, kill() { child.kills += 1; if (killFails) throw Object.assign(new Error('kill EINVAL'), { code: 'EINVAL' }); return true; } });
  if (!noPipe) child.stdout = Object.assign(new EventEmitter(), { destroyed: 0, setEncoding() {}, destroy() { this.destroyed += 1; } });
  runner.spawnProcess = (...args) => {
    early.push(args);
    if (refuses) throw Object.assign(new Error('spawn whoami ENOENT'), { code: 'ENOENT' });
    return child;
  };
  runner.spawnResultSync = (name, args, options, lookup) => {
    sync.push([name, args, lookup]);
    if (name === 'whoami') return { status: 0, stdout: WHOLE, stderr: '' };
    if (name === 'powershell') return { status: 0, stdout: `${USER}\r\n`, stderr: '' };
    fs.writeFileSync(args[args.indexOf('/save') + 1], Buffer.from(`parent\r\n${sddl}\r\n\r\n`, 'utf16le'));
    return { status: 0, stdout: '', stderr: '' };
  };
  delete require.cache[ACL];
  let acl;
  try { acl = require(ACL); } finally {
    Object.assign(runner, real);
    if (cached) require.cache[ACL] = cached; else delete require.cache[ACL];
  }
  const ends = (status, ...printed) => {
    for (const text of printed) child.stdout.emit('data', text);
    child.exitCode = status;
    child.emit('close', status, null);
  };
  const folder = path.join(makeTempDir('early-user-'), 'parent');
  const names = () => sync.map(([name]) => name);
  return { acl, child, early, sync, names, ends, verdict: () => acl.windowsFolderIsPrivate(folder), ask: (deps) => acl.askUserEarly({ platform: 'win32', ...deps }) };
}
const exits = () => process.listeners('exit').length;

test('the answer that came early is the one used: whoami is started once, as it always was, and the folder is judged as it always was', async () => {
  const before = exits();
  const now = windows();
  const usual = now.verdict();
  assert.equal(usual.ok, true, usual.reason);
  assert.deepEqual(now.names(), ['whoami', 'icacls', 'powershell']);

  const w = windows();
  w.ask();
  assert.equal(w.acl.userAnswer() instanceof Promise, true, 'there is something to wait for');
  // In the pieces a pipe gives them in; the answer is whole only when the child has closed it.
  setImmediate(() => w.ends(0, WHOLE.slice(0, 30), WHOLE.slice(30)));
  await w.acl.userAnswer();
  assert.deepEqual(w.verdict(), usual);
  assert.deepEqual(w.names(), ['icacls', 'powershell'], 'nobody is asked again');
  const [[name, args, options, lookup]] = w.early;
  const [, usualArgs, usualLookup] = now.sync[0];
  assert.deepEqual([w.early.length, name, args, lookup], [1, 'whoami', usualArgs, usualLookup], 'the same program, looked up in the same place, with the same arguments');
  assert.deepEqual(args, ASK);
  assert.deepEqual(options, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  assert.deepEqual([w.child.kills, exits(), w.acl.userAnswer()], [0, before, null], 'a child that ended is not ended again, and nothing is left behind');
  w.ask();
  assert.equal(w.early.length, 1, 'known: not asked again');
  // The folder is judged against the user, not trusted for having been asked about early.
  const foreign = windows({ sddl: `D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;${USER})(A;OICI;FA;;;${OTHER})` });
  foreign.ask();
  setImmediate(() => foreign.ends(0, WHOLE));
  await foreign.acl.userAnswer();
  const refused = foreign.verdict();
  assert.equal(refused.ok, false);
  assert.match(refused.reason, new RegExp(OTHER));
});

test('an early question that fails, prints anything else, is slow or could not be put counts for nothing: the user is asked as ever, once', async () => {
  const FAILURES = {
    'whoami exits 1': (w) => w.ends(1, WHOLE),
    'whoami was ended by somebody': (w) => w.ends(null, WHOLE),
    'it prints nothing': (w) => w.ends(0),
    'it prints no SID': (w) => w.ends(0, '"CONTOSO\\maker"\r\n'),
    'its answer is cut short': (w) => w.ends(0, WHOLE.slice(0, 40)),
    'it prints far too much': (w) => { w.child.stdout.emit('data', 'x'.repeat(5000)); w.ends(0, WHOLE); },
    'it reports an error': (w) => w.child.emit('error', new Error('spawn whoami EPERM')),
    'its pipe breaks': (w) => w.child.stdout.emit('error', new Error('read EPIPE')),
    'it does not end in time': () => {},
  };
  for (const [what, fail] of Object.entries(FAILURES)) {
    const before = exits();
    const w = windows();
    w.ask({ patience: 40 });
    setImmediate(() => fail(w));
    await w.acl.userAnswer();
    const verdict = w.verdict();
    assert.equal(verdict.ok, true, `${what}: ${verdict.reason}`);
    assert.deepEqual(w.names(), ['whoami', 'icacls', 'powershell'], what);
    assert.equal(w.child.exitCode === null ? w.child.kills : 0, w.child.exitCode === null ? 1 : 0, `${what}: a child still running is ended`);
    assert.deepEqual([exits(), w.acl.userAnswer()], [before, null], what);
    // What it says after that is not listened to.
    w.ends(0, `"CONTOSO\\other","${OTHER}"\r\n`);
    assert.equal(w.verdict().ok, true, what);
  }
  const unstarted = windows({ refuses: true });
  unstarted.ask();
  assert.equal(unstarted.acl.userAnswer(), null);
  assert.equal(unstarted.verdict().ok, true);
  assert.deepEqual(unstarted.names(), ['whoami', 'icacls', 'powershell']);
});

test('out of file handles, the child has no pipe: the early question is dropped, its error is heard, and the user is asked as ever', () => {
  const before = exits();
  const w = windows({ noPipe: true });
  w.ask();
  assert.deepEqual([w.child.kills, exits(), w.acl.userAnswer()], [1, before, null], 'nothing is being asked, and a child that lives is ended');
  // Node says why on the next turn; an 'error' nobody listens to is thrown where it is emitted.
  w.child.emit('error', Object.assign(new Error('spawn EMFILE'), { code: 'EMFILE' }));
  const verdict = w.verdict();
  assert.equal(verdict.ok, true, verdict.reason);
  assert.deepEqual(w.names(), ['whoami', 'icacls', 'powershell']);
  const ended = windows({ noPipe: true });
  ended.child.exitCode = 1;
  ended.ask();
  assert.equal(ended.child.kills, 0, 'a child that is over is not ended again');
});

test('a child that cannot be ended does not keep anyone waiting, nor the process open', { timeout: 60000 }, async () => {
  const before = exits();
  const w = windows({ killFails: true });
  w.ask({ patience: 40 });
  await w.acl.userAnswer();
  assert.deepEqual([w.child.kills, w.child.stdout.destroyed, exits(), w.acl.userAnswer()], [1, 1, before, null]);
  assert.equal(w.verdict().ok, true);
  assert.deepEqual(w.names(), ['whoami', 'icacls', 'powershell']);
  // Nor where nobody waited: asking as ever drops the early question first.
  const dropped = windows({ killFails: true });
  dropped.ask();
  assert.equal(dropped.verdict().ok, true);
  assert.deepEqual([dropped.child.kills, dropped.child.stdout.destroyed, exits()], [1, 1, before]);
});

test('a question nobody waited for is dropped when the user is needed, and ended with the process', () => {
  const before = exits();
  const w = windows();
  w.ask();
  w.ask();
  assert.equal(w.early.length, 1, 'asked once');
  assert.equal(w.verdict().ok, true);
  assert.deepEqual(w.names(), ['whoami', 'icacls', 'powershell']);
  assert.deepEqual([w.child.kills, exits()], [1, before]);

  const open = windows();
  open.ask();
  assert.equal(exits(), before + 1);
  process.listeners('exit').at(-1).call(process, 0);
  assert.deepEqual([open.child.kills, exits()], [1, before], 'the process ends: so does the child');
});

test('a workspace store opened meanwhile waits for the answer, and still counts what is open when it makes the folder', async (t) => {
  const { createNodeStorage } = require(path.join(HOST, 'node', 'storage.js'));
  let answer;
  t.mock.method(require(path.join(HOST, 'temp-workspace.js')), 'userAnswer', () => new Promise((resolve) => { answer = resolve; }));
  const made = [];
  const storage = createNodeStorage({
    maxTemporary: 1,
    deps: { makeTempWorkspace: () => { const dir = makeTempDir('early-user-store-'); made.push(dir); return dir; } },
  });
  const open = () => storage.port.open({ role: 'scratch', purpose: 'scratch' });
  const first = open();
  await new Promise((resolve) => { setImmediate(resolve); });
  assert.deepEqual(made, []);
  const answered = answer;
  const second = open();
  second.catch(() => {});
  answered();
  answer();
  const opened = await first;
  await assert.rejects(second, /at most 1 temporary workspaces/);
  assert.equal(made.length, 1);
  await opened.release();
});

test('nothing is started where there is no access list to set', () => {
  for (const platform of ['linux', 'darwin']) {
    const w = windows();
    w.ask({ platform });
    assert.deepEqual([w.early, w.acl.userAnswer()], [[], null], platform);
  }
});

// ---- The commands ----------------------------------------------------------------------------------------------------------------
// Every program a real command starts, by how it was started, in order. No Azure CLI or pac is on PATH, so a command that reads the environment fails at its sign-in.
const RECORDER = path.join(makeTempDir('early-user-recorder-'), 'recorder.js');
fs.writeFileSync(RECORDER, `'use strict';
const cp = require('node:child_process');
const started = [];
const note = (how, file, args) => started.push([how, require('node:path').win32.basename(String(file)).toLowerCase(), args.filter((a) => /^\\/(user|save|inheritance:r)$/.test(a)).join(' ')].join(' ').trim());
const spawnSync = cp.spawnSync;
cp.spawnSync = function (file, args, options) { note('sync', file, Array.isArray(args) ? args : []); return spawnSync.call(this, file, args, options); };
const spawn = cp.ChildProcess.prototype.spawn;
cp.ChildProcess.prototype.spawn = function (options) { note('beside', options.file, (options.args || []).slice(1)); return spawn.call(this, options); };
process.on('exit', () => require('node:fs').writeFileSync(process.env.STARTED_OUT, JSON.stringify(started)));
`);
function startedBy(script, args) {
  const dir = makeTempDir('early-user-command-');
  const out = path.join(dir, 'started.json');
  fs.mkdirSync(path.join(dir, 'tmp'));
  fs.mkdirSync(path.join(dir, 'bin'));
  fs.copyFileSync(path.join(PLUGIN_ROOT, 'samples', 'app-spec.project-tracker.json'), path.join(dir, 'app-spec.json'));
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
  const temp = path.join(dir, 'tmp');
  const r = spawnSync(process.execPath, ['--require', RECORDER, path.join(PLUGIN_ROOT, 'scripts', script), ...args], {
    cwd: dir, encoding: 'utf8', timeout: 120000, env: { ...env, PATH: path.join(dir, 'bin'), TEMP: temp, TMP: temp, TMPDIR: temp, STARTED_OUT: out, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
  });
  return { status: r.status, stderr: r.stderr, started: JSON.parse(fs.readFileSync(out, 'utf8')) };
}
const ENV = ['--env', 'https://contoso.crm.dynamics.com'];

test('help, a usage error and a spec that cannot be read start no program', () => {
  for (const [script, usage] of [['build-model-app.js', ENV], ['verify-model-app.js', ENV], ['download-model-app.js', ENV]]) {
    for (const args of [['--help'], [], usage, [...ENV, '--bogus'], ...(script === 'download-model-app.js' ? [] : [[...ENV, '--spec', '@nowhere.json'], [...ENV, '--spec', '@nowhere.json', '--no-live-plan']])]) {
      const ran = startedBy(script, args);
      assert.equal(ran.status, 1, `${script} ${args.join(' ')}`);
      assert.deepEqual(ran.started, [], `${script} ${args.join(' ')}`);
    }
  }
});

test('an offline plan starts the three programs it always did, the first beside its own work', { skip: process.platform !== 'win32' && 'Windows alone has access lists to set' }, () => {
  for (const spec of [['--spec', '@app-spec.json'], ['--spec=@app-spec.json']]) {
    const ran = startedBy('build-model-app.js', [...ENV, ...spec, '--no-live-plan']);
    assert.equal(ran.status, 0, ran.stderr);
    assert.deepEqual(ran.started, ['beside whoami.exe /user', 'sync icacls.exe /inheritance:r', 'sync icacls.exe /save'], spec[0]);
  }
});