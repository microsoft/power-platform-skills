'use strict'; // @test area=hosts layer=entry kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The one Windows PowerShell helper a process has (host/windows-access-helper.js), with the real program: what it answers, that an answer is taken only whole, and ITS BOUNDS — a start that never
// comes, a request that is never answered and an answer that is none each end it; it ends with its process; and it does not outlive a process that is killed.
// How the lock-down USES what it answers is private-folder-lockdown.test.js. Windows only: there is no helper anywhere else.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir, ownConfigDir } = require('../helpers/temp-dirs.js');
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { untilPidGone } = require('../helpers/pid-gone.js');
const { PARENT_KINDS } = require('../helpers/windows-parent-kinds.js');

const CONFIG = ownConfigDir(); // the program's temporary folder is made under it, when the lock-down uses the helper
const HELPER = path.join(PLUGIN_ROOT, 'scripts', 'host', 'windows-access-helper.js');
const helper = require(HELPER);
const NOT_WINDOWS = process.platform !== 'win32' && 'Windows PowerShell is a Windows program';
const literal = (target) => path.toNamespacedPath(target);
// A test that locks a folder of the temporary folder down with the real programs names it to `cacls`, which takes a name only when the whole path is ASCII.
const ASCII_TEMP = !/[^\x20-\x7e]/.test(require('node:os').tmpdir());
const NOT_REAL = NOT_WINDOWS || (!ASCII_TEMP && 'the temporary folder\'s path is not ASCII: the lock-down reads such a path through its helper, which other tests pin');
const system32 = () => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const mySid = () => /"(S-1-\d+(?:-\d+)+)"/.exec(spawnSync(path.join(system32(), 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true }).stdout)[1];
const mine = () => `D:PAI(A;OICI;FA;;;${mySid()})`;
// What a folder's list is, read WITHOUT the helper under test: `icacls <dir> /save <file> /L` writes the folder's name and its list, each on a line, in UTF-16LE with no byte-order mark:
//   plan\r\nD:(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;S-1-5-21-…-1001)\r\n
function savedList(dir) {
  const saved = `${dir}.acl`;
  const done = spawnSync(path.join(system32(), 'icacls.exe'), [dir, '/save', saved, '/L'], { encoding: 'utf8', windowsHide: true });
  assert.strictEqual(done.status, 0, `fixture: icacls saves the list: ${done.stdout}${done.stderr}`);
  try {
    const [name, list, rest] = fs.readFileSync(saved).toString('utf16le').split('\r\n');
    assert.deepStrictEqual([name, rest], [path.basename(dir), ''], 'fixture: icacls saved one folder\'s list');
    return list;
  } finally {
    fs.rmSync(saved);
  }
}
// What a folder holds, read by .NET as the helper reads (`GetSecurityDescriptorSddlForm` of the access section) but in a Windows PowerShell of its own, started for this read alone — not
// through the helper under test. icacls is not the reader for this: in a list NOT marked auto-inherited (`D:(…)`) it prints the entries a folder holds from its parent WITHOUT the inherited mark
// on NTFS and with it on ReFS, where .NET marks them on both — `(A;OICI;FA;;;SY)` against `(A;OICIID;FA;;;SY)` — so the two readers could only be compared by dropping the mark, which would also
// hide one entry read wrongly. The path is handed over in the environment, so that no name is quoted into the command.
function dotNetList(dir) {
  const read = '[IO.Directory]::GetAccessControl($env:ACCESS_HELPER_TEST_DIR,[Security.AccessControl.AccessControlSections]::Access).GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access)';
  const done = spawnSync(path.join(system32(), 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', read],
    { encoding: 'utf8', windowsHide: true, env: { ...process.env, ACCESS_HELPER_TEST_DIR: dir } });
  assert.strictEqual(done.status, 0, `fixture: .NET reads the list: ${done.stdout}${done.stderr}`);
  return done.stdout.trim();
}
// Whether what the helper read for a folder just made is what its parent hands down, as read for a folder made beside it: EXACTLY — every entry, in order, with its inherited mark.
const asHanded = (read, handed) => read === handed;
// How this machine writes a folder that is the current user's alone, read without the helper: a folder of `root` given the user's grant alone by icacls, and read by icacls — the SID in full, or
// the two-letter name the system gives a few accounts (the machine's own Administrator, `LA`).
function spelledHere(root) {
  const dir = path.join(root, 'spelling');
  fs.mkdirSync(dir);
  for (const step of [['/reset'], ['/inheritance:r'], ['/grant:r', `*${mySid()}:(OI)(CI)F`]]) {
    const done = spawnSync(path.join(system32(), 'icacls.exe'), [dir, ...step, '/L'], { encoding: 'utf8', windowsHide: true });
    assert.strictEqual(done.status, 0, `fixture: icacls ${step[0]}: ${done.stdout}${done.stderr}`);
  }
  const spelled = savedList(dir);
  const names = { 'S-1-5-18': 'SY', 'S-1-5-19': 'LS', 'S-1-5-20': 'NS' };
  const named = names[mySid()] || { 500: 'LA', 501: 'LG' }[/^S-1-5-21-\d+-\d+-\d+-(\d+)$/.exec(mySid())?.[1]];
  assert.ok(spelled === mine() || (named && spelled === `D:PAI(A;OICI;FA;;;${named})`), `fixture: the user's grant alone, as this machine writes it: ${spelled}`);
  return spelled;
}
const real = { ...helper.limits };
// More output than a helper has is an ERROR of the request, which whoever asked cannot take for "no answer".
const overflowed = (error) => error.code === 'HELPER_OVERFLOW';
// No listener is left on the process by a helper that is ended: a file that starts and ends this many helpers would be warned about otherwise.
const warnings = [];
process.on('warning', (warning) => warnings.push(warning.name));
test.after(() => assert.deepStrictEqual(warnings.filter((name) => name === 'MaxListenersExceededWarning'), []));
test.afterEach(() => { Object.assign(helper.limits, real); helper.end(); });

// Windows PowerShell writes two files into its temporary folder as it starts and removes them milliseconds later. Ended in between, as our process ends, it leaves them - in the user's temporary folder,
// before it was given one of ours.
test('the program\'s temporary folder is the plugin\'s own, and a start removes there only what an earlier start left', { skip: NOT_WINDOWS }, () => {
  const temp = path.join(CONFIG, 'model-apps', 'powershell-temp');
  require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'private-folder.js')).makePrivateFolder(path.join(CONFIG, 'private')); // it says where
  fs.mkdirSync(temp, { recursive: true });
  const old = new Date(Date.now() - 60 * 60 * 1000);
  const file = (name, when) => { fs.writeFileSync(path.join(temp, name), '1'); if (when) fs.utimesSync(path.join(temp, name), when, when); };
  file('__PSScriptPolicyTest_3gooxfhb.cvu.ps1', old);
  file('__PSScriptPolicyTest_gnbvcywm.aha.psm1', old);
  file('__PSScriptPolicyTest_q5owdnht.diz.ps1'); // of a start that is under way
  file('notes.ps1', old);
  // The program answers with its temporary folder, as .NET gives it.
  Object.assign(helper.limits, { script: "[Console]::Out.WriteLine('ready');while(($l=[Console]::In.ReadLine()) -ne $null){[Console]::Out.WriteLine($l.Split(' ')[0]+' ok '+[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes([IO.Path]::GetTempPath()+$env:TMP)))}" });
  assert.strictEqual(helper.spell('D:').toLowerCase(), `${temp}\\${temp}`.toLowerCase());
  assert.deepStrictEqual(fs.readdirSync(temp).sort(), ['__PSScriptPolicyTest_q5owdnht.diz.ps1', 'notes.ps1']);
});

test('the helper reads a path\'s access section by its literal name, replaces a folder\'s list in one write, and says how the machine writes an account — one program for all of it, and nothing kept about a path', { skip: NOT_WINDOWS }, () => {
  // Under each kind of parent: one whose list is auto-inherited, and one whose list is not (helpers/windows-parent-kinds.js).
  const roots = PARENT_KINDS.map(([kind, makeParent]) => [kind, makeParent('access-helper-')]);
  let spelled = null;
  for (const [kind, root] of roots) {
    // What a folder made in this parent holds, read without the helper: a folder made beside each named one, read by `dotNetList` (in a parent whose list is auto-inherited, `D:AI(…)`; in one
    // whose list is not, `D:(…)`). Either parent hands entries down, so the list holds inherited ones, and a read that drops one entry's mark is not it (the control below).
    const sibling = path.join(root, 'sibling');
    fs.mkdirSync(sibling);
    const handed = dotNetList(sibling);
    assert.match(handed, /^D:(?:AI)?(?:\([A-Z]+;[A-Z]*ID;[^)]*\))+$/, `${kind}: a folder made here holds only entries handed down to it: ${handed}`);
    const alone = spelledHere(root);
    spelled = spelled || alone;
    // A name outside ASCII, and one Win32 would spell another way: each comes back as it went in.
    for (const name of ['plan', 'caf\u00e9', '\u8cc7\u6599', 'plan.']) {
      const dir = path.join(root, name);
      const what = `${kind}, ${JSON.stringify(name)}`;
      fs.mkdirSync(dir);
      const before = helper.read(literal(dir));
      assert.strictEqual(before.name, literal(dir), what);
      assert.ok(asHanded(before.access, handed), `${what}: what its parent hands down, as read for a folder made beside it: ${before.access} against ${handed}`);
      assert.strictEqual(helper.replace(literal(dir), mine()), true, what);
      const after = helper.read(literal(dir));
      assert.strictEqual(after.name, literal(dir), what);
      assert.notStrictEqual(after.access, before.access, `${what}: read again, not remembered`);
      assert.strictEqual(after.access, alone, `${what}: the user's alone, EXACTLY as icacls reads a folder given the user's grant alone`);
    }
  }
  const root = roots[0][1];
  const pid = helper.pid();
  assert.ok(Number.isInteger(pid), 'one program, started by the first request');
  assert.strictEqual(helper.spell('D:PAI(A;OICI;FA;;;S-1-5-18)'), 'D:PAI(A;OICI;FA;;;SY)', 'the system writes its own account by a two-letter name');
  assert.strictEqual(helper.spell('D:PAI(A;OICI;FA;;;S-1-5-21-1111111111-2222222222-3333333333-500)'), 'D:PAI(A;OICI;FA;;;S-1-5-21-1111111111-2222222222-3333333333-500)', 'and another domain\'s Administrator in full');
  // A request that cannot be done has no answer, and the helper is as it was.
  assert.strictEqual(helper.read(literal(path.join(root, 'not-there'))), null);
  assert.strictEqual(helper.spell('not a list'), null);
  const file = path.join(root, 'plan', 'file.txt');
  fs.writeFileSync(file, '');
  const fileBefore = helper.read(literal(file));
  assert.strictEqual(helper.replace(literal(file), 'D:PAI(A;;FA;;;WD)'), false, 'a file is not given a list');
  fs.symlinkSync(path.join(root, 'caf\u00e9'), path.join(root, 'link'), 'junction');
  assert.strictEqual(helper.replace(literal(path.join(root, 'link')), 'D:PAI(A;OICI;FA;;;WD)'), false, 'and a link is left alone');
  assert.deepStrictEqual(helper.read(literal(file)), fileBefore);
  assert.strictEqual(helper.read(literal(path.join(root, 'caf\u00e9'))).access, spelled, 'as is what it points at');
  assert.strictEqual(helper.pid(), pid, 'the same program answered every request');
});

// Windows PowerShell finds a cmdlet's module by reading every module installed, unless the user has a list of them: in a new profile that outlasted the bound of a request. With the loading of
// modules off - the program can find no module at all - every request is still answered, so none needs that search.
test('no request of the helper needs a module of Windows PowerShell — a new profile has no list of them, and finding one reads them all', { skip: NOT_WINDOWS }, () => {
  const root = makeTempDir('access-helper-');
  const dir = path.join(root, 'caf\u00e9');
  const file = path.join(root, 'file.txt');
  fs.mkdirSync(dir);
  fs.writeFileSync(file, '');
  const usual = [helper.read(literal(dir)), helper.read(literal(file)), helper.spell('D:PAI(A;OICI;FA;;;S-1-5-18)')];
  helper.end();
  // The control: with the loading off a cmdlet is not found, so the program ends before it is ready.
  Object.assign(helper.limits, { script: `$PSModuleAutoLoadingPreference='None';$ErrorActionPreference='Stop';$null=Get-Item .;${real.script}` });
  assert.strictEqual(helper.read(literal(dir)), null);
  assert.strictEqual(helper.failure(), 'ended');
  Object.assign(helper.limits, { script: `$PSModuleAutoLoadingPreference='None';${real.script}` });
  assert.deepStrictEqual([helper.read(literal(dir)), helper.read(literal(file)), helper.spell('D:PAI(A;OICI;FA;;;S-1-5-18)')], usual);
  assert.strictEqual(helper.replace(literal(dir), mine()), true);
  assert.notStrictEqual(helper.read(literal(dir)).access, usual[0].access);
});

// The initial comparison is exact about which entries are inherited: one entry read WITHOUT the inherited mark (`ID`) is not what the parent hands down, whichever kind of list it is in.
test('a read that is what a parent hands down but for ONE entry\'s inherited mark is not what that parent hands down', () => {
  const sid = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
  for (const head of ['D:', 'D:AI']) {
    const handed = `${head}(A;OICIID;FA;;;SY)(A;OICIID;FA;;;BA)(A;OICIID;FA;;;${sid})`;
    assert.ok(asHanded(handed, handed), `${head}: the same list, as it is`);
    assert.ok(!asHanded(handed.replace('(A;OICIID;FA;;;BA)', '(A;OICI;FA;;;BA)'), handed), `${head}: Administrators' entry read as the folder's own`);
  }
});

// A program in the helper's place, for the bounds. It writes its process id to a file first, so that the test can see that process go.
const pidOf = (file) => Number(fs.readFileSync(file, 'utf8').trim());
const NOTED = (file) => `Set-Content -LiteralPath '${file}' -Value $PID`;
async function goneAfter(file) {
  assert.strictEqual(helper.pid(), null, 'the helper is ended');
  await untilPidGone(pidOf(file));
}

test('a helper that does not say it is ready within the bound of its start is ended, and the request has no answer', { skip: NOT_WINDOWS }, async () => {
  const noted = path.join(makeTempDir('access-helper-'), 'pid');
  Object.assign(helper.limits, { startMs: 15000, script: `${NOTED(noted)};Start-Sleep -Seconds 120` });
  const from = Date.now();
  assert.strictEqual(helper.read(literal(SORTED_TESTS_DIR)), null);
  assert.ok(Date.now() - from < 60000, 'within its bound, not the program\'s two minutes');
  await goneAfter(noted);
});

test('a request that is not answered within its bound has no answer, the helper is ended — and the next request starts another, which answers', { skip: NOT_WINDOWS }, async () => {
  const noted = path.join(makeTempDir('access-helper-'), 'pid');
  Object.assign(helper.limits, { requestMs: 2000, script: `${NOTED(noted)};[Console]::Out.WriteLine('ready');Start-Sleep -Seconds 120` });
  const from = Date.now();
  assert.strictEqual(helper.read(literal(SORTED_TESTS_DIR)), null);
  assert.ok(Date.now() - from < 20000, 'within its bound');
  await goneAfter(noted);
  Object.assign(helper.limits, real);
  assert.strictEqual(helper.read(literal(SORTED_TESTS_DIR)).name, literal(SORTED_TESTS_DIR));
});

test('an answer is taken only WHOLE — the request\'s own number, `ok`, as many values as were asked for, each one base64 of whole UTF-16 units — and anything else ends the helper', { skip: NOT_WINDOWS }, async () => {
  const value = (text) => Buffer.from(text, 'utf16le').toString('base64');
  const path64 = value(literal(SORTED_TESTS_DIR));
  // `#` is the request's number, as the program read it.
  const answers = {
    'another request\'s number': `0 ok ${path64} ${value(mine())}`,
    'a value too few': `# ok ${path64}`,
    'a value too many': `# ok ${path64} ${value(mine())} ${value('x')}`,
    'a value that is not base64': `# ok ${path64} D:PAI`,
    'a value of half a UTF-16 unit': `# ok ${path64} ${Buffer.from('abc').toString('base64')}`,
    'base64 with text after it': `# ok ${path64} ${value(mine())}=`,
    'another word': `# yes ${path64} ${value(mine())}`,
    'a line that is no answer': 'ready',
    'an empty line': '',
  };
  for (const [what, answer] of Object.entries(answers)) {
    const noted = path.join(makeTempDir('access-helper-'), 'pid');
    Object.assign(helper.limits, { script: `${NOTED(noted)};[Console]::Out.WriteLine('ready');while(($l=[Console]::In.ReadLine()) -ne $null){[Console]::Out.WriteLine($env:HELPER_TEST_ANSWER.Replace('#',$l.Split(' ')[0]))}` });
    assert.strictEqual(helper.read(literal(SORTED_TESTS_DIR), { ...process.env, HELPER_TEST_ANSWER: answer }), null, what);
    await goneAfter(noted);
  }
  // The control: the same program with the answer that IS one is believed, and stays.
  const noted = path.join(makeTempDir('access-helper-'), 'pid');
  Object.assign(helper.limits, { script: `${NOTED(noted)};[Console]::Out.WriteLine('ready');while(($l=[Console]::In.ReadLine()) -ne $null){[Console]::Out.WriteLine($env:HELPER_TEST_ANSWER.Replace('#',$l.Split(' ')[0]))}` });
  const env = { ...process.env, HELPER_TEST_ANSWER: `# ok ${path64} ${value(mine())}` };
  assert.deepStrictEqual(helper.read(literal(SORTED_TESTS_DIR), env), { name: literal(SORTED_TESTS_DIR), access: mine() });
  assert.strictEqual(helper.pid(), pidOf(noted));
});

test('the helper\'s output is bounded before it is kept: a line that does not end is cut off at the limit of a line, the helper is ended, and the request has no answer — at once, not at the request\'s time-out', { skip: NOT_WINDOWS }, async () => {
  const noted = path.join(makeTempDir('access-helper-'), 'pid');
  Object.assign(helper.limits, { lineBytes: 4096, requestMs: 60000, script: `${NOTED(noted)};[Console]::Out.WriteLine('ready');$l=[Console]::In.ReadLine();[Console]::Out.Write('x' * 20000);[Console]::Out.Flush();Start-Sleep -Seconds 120` });
  const from = Date.now();
  assert.throws(() => helper.read(literal(SORTED_TESTS_DIR)), overflowed);
  assert.ok(Date.now() - from < 30000, 'ended by the limit');
  await goneAfter(noted);
});

test('lines nobody asked for are bounded before they are handed over: past the limit of lines not yet taken the helper is ended by its own thread, while the asking thread is elsewhere', { skip: NOT_WINDOWS }, async () => {
  const noted = path.join(makeTempDir('access-helper-'), 'pid');
  const value = (text) => Buffer.from(text, 'utf16le').toString('base64');
  // It answers its first request as it should and, once that answer has been taken, prints lines without end.
  Object.assign(helper.limits, { queued: 8, script: `${NOTED(noted)};[Console]::Out.WriteLine('ready');$l=[Console]::In.ReadLine();[Console]::Out.WriteLine($l.Split(' ')[0]+' ok ${value(literal(SORTED_TESTS_DIR))} ${value(mine())}');Start-Sleep -Seconds 3;while($true){[Console]::Out.WriteLine('x')}` });
  assert.deepStrictEqual(helper.read(literal(SORTED_TESTS_DIR)), { name: literal(SORTED_TESTS_DIR), access: mine() });
  // This thread takes nothing now; the program must go all the same.
  await untilPidGone(pidOf(noted));
  assert.ok(helper.queued() <= 9, `at most the limit and the one message that says it is over are waiting: ${helper.queued()}`);
  Object.assign(helper.limits, real);
  // The request that finds it so fails — the overflow is seen before any of the lines that are waiting — and the one after starts another helper, which answers.
  assert.throws(() => helper.read(literal(SORTED_TESTS_DIR)), overflowed);
  assert.strictEqual(helper.pid(), null);
  assert.strictEqual(helper.read(literal(SORTED_TESTS_DIR)).name, literal(SORTED_TESTS_DIR));
});

test('a helper that overflows while its queued reply is being taken refuses the lock-down without changing the folder or creating a file', { skip: NOT_REAL }, (t) => {
  const { createPrivateFile } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'private-folder.js'));
  const workerThreads = require('node:worker_threads');
  const receive = workerThreads.receiveMessageOnPort;
  const root = makeTempDir('access-helper-');
  const dir = path.join(root, 'plan.');
  fs.mkdirSync(dir);
  const before = helper.read(literal(dir));
  helper.end();
  const go = path.join(root, 'go');
  const value = (text) => Buffer.from(text, 'utf16le').toString('base64');
  const script = `[Console]::Out.WriteLine('ready');$l=[Console]::In.ReadLine();[Console]::Out.WriteLine($l.Split(' ')[0]+' ok ${value(before.name)} ${value(before.access)}');while(![IO.File]::Exists($env:HELPER_GO)){Start-Sleep -Milliseconds 50};[Console]::Out.WriteLine('x');[Console]::Out.WriteLine('x' * 8192)`;
  Object.assign(helper.limits, { lineBytes: 4096, script });
  assert.deepStrictEqual(helper.read(literal(dir), { ...process.env, HELPER_GO: go }), before);
  Object.assign(helper.limits, real);
  const gate = t.mock.method(workerThreads, 'receiveMessageOnPort', (port) => {
    gate.mock.restore();
    // The calling thread has entered the dequeue. Let the worker post one stray line and then overflow before it returns.
    fs.writeFileSync(go, '');
    const wait = new Int32Array(new SharedArrayBuffer(4));
    const until = Date.now() + 20000;
    while (helper.queued() < 2) {
      assert.ok(Date.now() < until, 'the stray line and the overflow acknowledgment are waiting');
      Atomics.wait(wait, 0, 0, 25);
    }
    return receive(port);
  });
  assert.throws(() => createPrivateFile(dir, 'plan.json', 'data'), { code: 'PRIVATE_FOLDER', reason: 'the access helper printed more than an answer can be' });
  assert.strictEqual(helper.pid(), null);
  assert.deepStrictEqual(helper.read(literal(dir)), before);
  assert.deepStrictEqual(fs.readdirSync(dir), []);
});

test('a helper is ended through the program\'s own handle, never by signalling a process number that was noted — and ending helpers leaves no listener on the process', { skip: NOT_WINDOWS }, async () => {
  const signalled = [];
  const kill = process.kill;
  const listeners = process.listenerCount('exit');
  process.kill = (pid, signal) => { if (signal !== 0) signalled.push(pid); return kill.call(process, pid, signal); };
  try {
    for (let i = 0; i < 12; i += 1) {
      assert.strictEqual(helper.read(literal(SORTED_TESTS_DIR)).name, literal(SORTED_TESTS_DIR));
      const pid = helper.pid();
      helper.end();
      assert.strictEqual(helper.pid(), null);
      // The program is gone all the same (waited for once: the rest go the same way).
      if (i === 0) await untilPidGone(pid);
    }
  } finally {
    process.kill = kill;
  }
  assert.deepStrictEqual(signalled, []);
  assert.strictEqual(process.listenerCount('exit'), listeners, 'no exit listener was left behind');
});

// ONE HELPER PER THREAD THAT USES IT. A thread of its own that asks the helper has a helper of its own, which ends when that thread does.
const IN_A_THREAD = `
const { parentPort, workerData } = require('node:worker_threads');
const helper = require(workerData.helper);
const read = helper.read(require('node:path').toNamespacedPath(workerData.dir));
parentPort.postMessage({ pid: helper.pid(), read: Boolean(read) });
`;
test('one helper per thread that uses it: two threads have two, and a thread\'s helper ends when the thread does — the process, and its own helper, go on', { skip: NOT_WINDOWS }, async () => {
  const { Worker } = require('node:worker_threads');
  assert.strictEqual(helper.read(literal(SORTED_TESTS_DIR)).name, literal(SORTED_TESTS_DIR));
  const own = helper.pid();
  const said = await new Promise((resolve, reject) => {
    const thread = new Worker(IN_A_THREAD, { eval: true, workerData: { helper: HELPER, dir: SORTED_TESTS_DIR } });
    let message = null;
    thread.on('message', (value) => { message = value; });
    thread.on('error', reject);
    thread.on('exit', () => resolve(message));
  });
  assert.ok(said && said.read && Number.isInteger(said.pid), 'the thread asked a helper and was answered');
  assert.notStrictEqual(said.pid, own, 'its own, not this thread\'s');
  await untilPidGone(said.pid);
  assert.strictEqual(helper.pid(), own, 'this thread\'s helper is as it was');
  assert.strictEqual(helper.read(literal(SORTED_TESTS_DIR)).name, literal(SORTED_TESTS_DIR));
});

// A process that is KILLED while its helper is starting, and while a request of its lock-down is blocked: the test waits for the helper's program to say which process it is, kills the
// process that is waiting for it, and then sees that program go.
const KILLED_WHILE_WAITING = `
const [, helperFile, privateFolder, noted, dir, when] = process.argv;
const helper = require(helperFile);
const note = "Set-Content -LiteralPath '" + noted + "' -Value $PID;Start-Sleep -Seconds 4;";
if (when === 'start') helper.limits.script = note + helper.limits.script;
else helper.limits.script = helper.limits.script.replace("elseif($f[1] -eq 'replace'){", "elseif($f[1] -eq 'replace'){" + note);
if (!helper.limits.script.includes(note)) throw new Error('the script was not changed');
require(privateFolder).lockDownFolder(dir);
process.stdout.write('done');
`;
test('a process killed WHILE its helper is starting, or WHILE a request of its lock-down is blocked, leaves no helper behind — and the folder as it was or the user\'s alone, never between', { skip: NOT_REAL }, async () => {
  const { spawn } = require('node:child_process');
  const PRIVATE_FOLDER = path.join(PLUGIN_ROOT, 'scripts', 'host', 'private-folder.js');
  const cacls = (target) => /"(D:.*)"\s*$/s.exec(spawnSync(path.join(system32(), 'cacls.exe'), [target, '/S', '/L'], { encoding: 'utf8', windowsHide: true }).stdout)[1];
  // The user's alone, as this machine writes the user.
  const alone = helper.spell(mine()) || mine();
  for (const when of ['start', 'request']) {
    const root = makeTempDir('access-helper-');
    const dir = path.join(root, 'plan');
    fs.mkdirSync(dir);
    assert.strictEqual(spawnSync(path.join(system32(), 'icacls.exe'), [dir, '/grant', '*S-1-5-4:(OI)(CI)RX'], { windowsHide: true }).status, 0);
    const made = cacls(dir);
    const noted = path.join(root, 'pid');
    const child = spawn(process.execPath, ['-e', KILLED_WHILE_WAITING, HELPER, PRIVATE_FOLDER, noted, dir, when], { stdio: 'ignore', windowsHide: true });
    const ended = new Promise((resolve) => child.once('exit', resolve));
    // The file is being written by the program while it is looked for: one that cannot be read yet (it is held, or not there) has not said anything yet.
    const said = () => { try { return fs.readFileSync(noted, 'utf8').trim(); } catch { return ''; } };
    for (const until = Date.now() + 60000; !said();) {
      assert.ok(Date.now() < until, `${when}: the helper's program said which process it is`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const program = Number(said());
    child.kill('SIGKILL');
    await ended;
    await untilPidGone(program);
    const after = cacls(dir);
    assert.ok(after === made || after === alone, `${when}: the folder is as it was made, or the user's alone`);
  }
});

// A process of its own that asks the helper once, says which process its helper is, and ends the way the test says.
const ASK_AND_END = `
const helper = require(process.argv[1]);
const read = helper.read(require('node:path').toNamespacedPath(process.argv[2]));
require('node:fs').writeSync(1, 'helper ' + helper.pid() + ' ' + Boolean(read) + '\\n');
if (process.argv[3] === 'killed') process.kill(process.pid, 'SIGKILL');
if (process.argv[3] === 'exit') process.exit(3);
if (process.argv[3] === 'throws') throw new Error('an uncaught error');
`;
test('no helper outlives its process — one that returns, one that calls process.exit, one that ends on an uncaught error, and one that is KILLED, which runs nothing on its way out', { skip: NOT_WINDOWS }, async () => {
  for (const how of ['returns', 'exit', 'throws', 'killed']) {
    const child = spawnSync(process.execPath, ['-e', ASK_AND_END, HELPER, SORTED_TESTS_DIR, how], { encoding: 'utf8', windowsHide: true, timeout: 120000 });
    const said = /^helper (\d+) true$/m.exec(child.stdout);
    assert.ok(said, `${how}: the process asked its helper and was answered: ${child.stdout}${child.stderr}`);
    if (how === 'returns') assert.strictEqual(child.status, 0, 'a helper does not keep its process from ending');
    await untilPidGone(Number(said[1]));
  }
});
