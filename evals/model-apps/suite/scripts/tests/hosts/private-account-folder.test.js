'use strict'; // @test area=hosts layer=unit kind=behaviour
// The private folder of this user's accounts and the journal of what their builds made (scripts/host/private-account-folder.js, made-here-account.js): one file and one check for all a run
// notes, made ready in a thread where that starts programs (Windows), and as private as a file made for each note was.
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');

const HOST = path.join(PLUGIN_ROOT, 'scripts', 'host');
const WINDOWS = process.platform === 'win32';
const note = (id) => ({ environment: 'e'.repeat(64), app: 'contoso_orders', id });
// A process of its own each time: what is known of the folder is known for the life of one. `started` is every program its main thread started.
function inProcess(config, body) {
  const script = `const cp = require('node:child_process'); const started = []; const real = cp.spawnSync;
    cp.spawnSync = function (file, ...rest) { started.push(require('node:path').basename(String(file)).toLowerCase()); return real.call(this, file, ...rest); };
    const account = require(${JSON.stringify(path.join(HOST, 'made-here-account.js'))}); const folder = require(${JSON.stringify(path.join(HOST, 'private-account-folder.js'))}); const fs = require('node:fs'); const path = require('node:path');
    const note = (id) => ({ environment: 'e'.repeat(64), app: 'contoso_orders', id });
    const answer = (() => { ${body} })(); process.stdout.write(JSON.stringify({ answer, started }));`;
  const done = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', env: { ...process.env, POWER_PLATFORM_SKILLS_CONFIG_DIR: config } });
  assert.equal(done.status, 0, done.stderr);
  return JSON.parse(done.stdout);
}
const folderIn = (config) => path.join(config, 'model-apps', 'first-build');
// The programs Windows has, by their place: a build agent's PATH can name another `whoami` first. A list is read by one `cacls`, or by two where Windows writes this user's account by a short name (`LA`, the
// machine's own Administrator, as a build agent's user is) and is asked how it does: so programs are compared with those of one note, never with a fixed number.
const system = (program) => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', `${program}.exe`);
const MANY = 'for (let i = 0; i < 11; i += 1) account.keep(note(`page-${i}`));';

test('everything a run notes is in one file, a line each, and a later run reads it and adds a file of its own; what is noted stays as it is', () => {
  const config = makeTempDir('notes-');
  const { started } = inProcess(config, MANY);
  assert.deepEqual(fs.readdirSync(folderIn(config)), ['made-here.1.jsonl']);
  const lines = fs.readFileSync(path.join(folderIn(config), 'made-here.1.jsonl'), 'utf8').split('\n');
  assert.deepEqual([lines.length, lines.pop(), JSON.parse(lines[10])], [12, '', note('page-10')]);
  // Off (a file and its check for each note): ten more.
  if (WINDOWS) assert.deepEqual(started, inProcess(makeTempDir('notes-'), 'account.keep(note("page-0"));').started, 'as many programs for eleven notes as for one');
  const later = inProcess(config, 'account.keep(note("page-3")); const before = fs.readdirSync(folder.folderPath()).length; account.keep(note("another")); return [before, !!account.read(note("page-10")), account.read(note("nobody")), fs.readdirSync(folder.folderPath())];');
  assert.deepEqual(later.answer, [1, true, null, ['made-here.1.jsonl', 'made-here.2.jsonl']]);
});

test('a note whose file is removed is gone, in a process that had read it too', () => {
  const config = makeTempDir('notes-');
  assert.deepEqual(inProcess(config, 'account.keep(note("a")); const before = !!account.read(note("a")); fs.rmSync(folder.folderPath(), { recursive: true }); return [before, account.read(note("a"))];').answer, [true, null]);
});

test('a line a stopped run left half written, and one that is no note, vouch for nothing; the lines beside them do', () => {
  const config = makeTempDir('notes-');
  fs.mkdirSync(folderIn(config), { recursive: true });
  fs.writeFileSync(path.join(folderIn(config), 'made-here.1.jsonl'), `${JSON.stringify(note('whole'))}\n{"app":1}\nnull\nx\n${JSON.stringify(note('half'))}`);
  assert.deepEqual(inProcess(config, 'return ["whole", "half"].map((id) => !!account.read(note(id)));').answer, [true, false]);
});

test('made ready by a thread: the run starts no program itself, its notes are in the file the thread checked, and that is the user\'s alone', { skip: !WINDOWS }, () => {
  const config = makeTempDir('notes-');
  const { started } = inProcess(config, `account.expect(); account.expect(); ${MANY}`);
  assert.deepEqual(started, []);
  assert.deepEqual(fs.readdirSync(folderIn(config)), ['made-here.1.jsonl']);
  const file = path.join(folderIn(config), 'made-here.1.jsonl');
  assert.equal(fs.readFileSync(file, 'utf8').split('\n').length, 12);
  const list = (at) => /"(.*)"/.exec(spawnSync(system('cacls'), [at, '/S', '/L'], { encoding: 'utf8' }).stdout)[1];
  const user = /"(S-1-[\d-]+)"/.exec(spawnSync(system('whoami'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' }).stdout)[1];
  const named = (text) => text.replace(/;(?:LA|LG|SY|LS|NS)\)/, `;${user})`); // the accounts Windows writes by a name
  assert.deepEqual([named(list(folderIn(config))), named(list(file))], [`D:PAI(A;OICI;FA;;;${user})`, `D:AI(A;ID;FA;;;${user})`]);
});

test('the account of first builds makes its records in the folder the thread locked down, each still checked on its own', { skip: !WINDOWS }, () => {
  const config = makeTempDir('notes-');
  const { started } = inProcess(config, `account.expect(); const first = require(${JSON.stringify(path.join(HOST, 'first-build-account.js'))}); const before = first.any(); first.keep(['table', 'a'], { version: 1 }); ${MANY} return [before, first.any()];`);
  assert.ok([1, 2].includes(started.length) && started.every((name) => name === 'cacls.exe'), `the one record's own list is read, and nothing else: ${started.join(' ')}`);
  assert.deepEqual(fs.readdirSync(folderIn(config)).map((name) => path.extname(name)).sort(), ['.json', '.jsonl']);
});

test('a run that noted nothing leaves no journal, and no sign of a first build', () => {
  const config = makeTempDir('notes-');
  const { answer } = inProcess(config, `account.expect(); return require(${JSON.stringify(path.join(HOST, 'first-build-account.js'))}).any();`);
  assert.equal(answer, false);
  assert.deepEqual(fs.existsSync(folderIn(config)) ? fs.readdirSync(folderIn(config)) : [], []);
});

test('another file, or another folder, under the name is never written to', () => {
  for (const swap of ['const { file } = folder.journal(); fs.renameSync(file, `${file}.old`); fs.writeFileSync(file, "");', 'const { file } = folder.journal(); fs.rmSync(file);']) {
    const config = makeTempDir('notes-');
    const { answer } = inProcess(config, `${swap} try { account.keep(note("a")); return "kept"; } catch (error) { return [error.code || error.message, !!account.read(note("a"))]; }`);
    assert.match(JSON.stringify(answer), /not the file that was made.*false|ENOENT.*false/);
  }
  if (!WINDOWS) return;
  const config = makeTempDir('notes-');
  const { answer } = inProcess(config, `account.expect(); folder.journal(); const made = folder.folder().folder; fs.renameSync(made.dir, made.dir + '.old'); fs.mkdirSync(made.dir); fs.writeFileSync(path.join(made.dir, 'x'), ''); try { made.verifyFile(path.join(made.dir, 'x')); return 'taken'; } catch (error) { return error.reason; }`);
  assert.equal(answer, 'the folder is not the folder that was looked at');
});

test('where no thread can be had, or the thread ends before it begins, the run does it itself, also while the computer\'s clock stands still', { skip: !WINDOWS }, () => {
  for (const broken of ["throw new Error('no thread');", "super('throw new Error(`a preload that fails in a thread`);', { eval: true });"]) {
    const config = makeTempDir('notes-');
    const { started } = inProcess(config, `const threads = require('node:worker_threads'); threads.Worker = class extends threads.Worker { constructor() { ${broken} } }; Date.now = () => 1735689600000; account.expect(); ${MANY}`);
    assert.ok(started.includes('cacls.exe'), broken);
    assert.deepEqual(fs.readdirSync(folderIn(config)), ['made-here.1.jsonl']);
  }
});

// A thread of the process ended before it began: `ends` of them do, and the rest begin. What the access helper then does, and how long it takes.
function afterADeadThread(ends, body) {
  const script = `const threads = require('node:worker_threads'); let made = 0; const Real = threads.Worker;
    threads.Worker = class extends Real { constructor(file, options) { made += 1; if (made <= ${ends}) super('throw new Error(1);', { eval: true, stderr: true }); else super(file, options); } };
    const account = require(${JSON.stringify(path.join(HOST, 'made-here-account.js'))}); const helper = require(${JSON.stringify(path.join(HOST, 'windows-access-helper.js'))});
    account.expect(); setTimeout(() => { account.keep(${JSON.stringify(note('a'))}); const before = performance.now(); const spelled = () => { const answer = helper.spell('D:PAI(A;OICI;FA;;;SY)'); return [answer, helper.failure()]; };
      const answer = (() => { ${body} })(); helper.end(); process.stdout.write(JSON.stringify({ answer, made, ms: performance.now() - before })); }, 1500);`;
  const done = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', env: { ...process.env, POWER_PLATFORM_SKILLS_CONFIG_DIR: makeTempDir('notes-') } });
  assert.equal(done.status, 0, done.stderr);
  return JSON.parse(done.stdout);
}
test('where every thread ends before it begins, the access helper finds that out once, in seconds, and starts no other', { skip: !WINDOWS }, () => {
  const { answer, made, ms } = afterADeadThread(99, 'return [spelled(), spelled(), spelled()];');
  assert.deepEqual([answer, made], [Array(3).fill([null, 'unavailable']), 2]);
  assert.ok(ms < 10000, `${ms} ms`);
});
test('where one thread ended before it began and the next begins, the access helper works as ever', { skip: !WINDOWS }, () => {
  const { answer, made } = afterADeadThread(1, 'return [spelled(), spelled()];');
  assert.deepEqual([answer, made], [Array(2).fill(['D:PAI(A;OICI;FA;;;SY)', null]), 2]);
});
