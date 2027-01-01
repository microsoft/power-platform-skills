'use strict'; // @test area=hosts layer=unit kind=behaviour
// The record file of an unnamed `apps.js create` (scripts/host/app-create-journal.js): one private file, only ever appended to, held by one run.
// Each guard is shown by what it stops: a damaged or reordered line (integrity), a file put in the record's place (identity), a second run of the
// same create (ownership), a line that did not reach the disk (flush), a record that is not the user's alone (privacy), and a child process that
// would otherwise hold the record or its lock (inheritance).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { replaceFile } = require('../helpers/replace-file.js');

const JOURNAL = path.join(PLUGIN_ROOT, 'scripts', 'host', 'app-create-journal.js');
const { lookup, createJournal, openJournal, takeOwnership, lineOf } = require(JOURNAL);

// What a line says is not this module's to judge: any object is framed, so these carry only what the tests change.
const HEADER = { intent: { name: 'Account Metrics' }, set: { app: { state: 'U' } } };
const recordIn = (dir) => path.join(dir, 'model-apps', 'app-create', `${'a'.repeat(64)}.json`);
const fresh = () => recordIn(makeTempDir('app-journal-'));
const rawLines = (file) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));

async function madeWith(file, ...sets) {
  const made = await createJournal(file, HEADER);
  assert.ok(made.journal, JSON.stringify(made));
  for (const set of sets) made.journal.append({ set });
  made.journal.close();
  return file;
}

test('a record is made once, its lines numbered and summed, and read back as written by the next run', async () => {
  const file = await madeWith(fresh(), { app: { state: 'A' } }, { sitemap: { state: 'U' } });
  assert.deepEqual(lookup(file), { state: 'present' });
  assert.deepEqual(rawLines(file).map((line) => line.seq), [1, 2, 3]);
  const opened = await openJournal(file);
  assert.ok(opened.journal, JSON.stringify(opened));
  assert.deepEqual(opened.lines.map((line) => line.set), [{ app: { state: 'U' } }, { app: { state: 'A' } }, { sitemap: { state: 'U' } }]);
  opened.journal.append({ set: { sitemap: { state: 'A' } } });
  opened.journal.close();
  assert.deepEqual(rawLines(file).map((line) => line.seq), [1, 2, 3, 4], 'a later run goes on with the next number');
  const again = await createJournal(file, HEADER);
  assert.ok(again.stop, 'a record that is there is never made again');
  assert.deepEqual(rawLines(file).map((line) => line.seq), [1, 2, 3, 4]);
});

// Integrity: what is read is what this tool wrote, in order, whole - or the run stops.
const damage = [
  ['a first line cut short', (text) => text.slice(0, text.indexOf('\n') - 5), 'unusable'],
  ['a first line whose sum does not match', (text) => text.replace('"Account Metrics"', '"Account Metricz"'), 'unusable'],
  ['a later line cut short', (text) => text.slice(0, -4), 'unresolved'],
  ['a later line whose sum does not match', (text) => text.replace('"state":"A"', '"state":"N"'), 'unresolved'],
  ['a line missing (a gap in the numbers)', (text) => { const lines = text.split('\n'); lines.splice(1, 1); return lines.join('\n'); }, 'unresolved'],
  ['two lines swapped', (text) => { const lines = text.split('\n'); [lines[1], lines[2]] = [lines[2], lines[1]]; return lines.join('\n'); }, 'unresolved'],
];
for (const [what, edit, verdict] of damage) {
  test(`a record with ${what} is ${verdict}: the run stops and the record is left as it was`, async () => {
    const file = await madeWith(fresh(), { app: { state: 'A' } }, { sitemap: { state: 'U' } });
    fs.writeFileSync(file, edit(fs.readFileSync(file, 'utf8')));
    const before = fs.readFileSync(file);
    const opened = await openJournal(file);
    assert.equal(opened.journal, undefined, `${what}: the record is not acted on`);
    assert.ok(opened.stop, what);
    assert.equal(Boolean(opened.unusable), verdict === 'unusable', `${what}: ${opened.stop}`);
    assert.deepEqual(fs.readFileSync(file), before, `${what}: the record is unchanged`);
    assert.ok((await openJournal(file)).stop, `${what}: the lock was let go, and the next look stops the same way`);
  });
}

// Identity: a line is only added to, and the record only removed as, the file this run opened.
test('a file put in the record\'s place is never written to or removed, and neither is the record once it has another name', async () => {
  const file = fresh();
  const made = await createJournal(file, HEADER);
  fs.renameSync(file, `${file}.moved`);
  fs.writeFileSync(file, lineOf(1, HEADER));
  const placed = fs.readFileSync(file);
  assert.throws(() => made.journal.append({ set: { app: { state: 'A' } } }), { code: 'RECORD_IDENTITY' });
  assert.deepEqual(fs.readFileSync(file), placed, 'the file put in its place is not written to');
  assert.equal(made.journal.retire().ok, false);
  assert.ok(fs.existsSync(file), 'nor removed');
  assert.equal(rawLines(`${file}.moved`).length, 1, 'and the record itself got nothing');

  const linked = fresh();
  const other = await createJournal(linked, HEADER);
  fs.linkSync(linked, `${linked}.link`);
  assert.throws(() => other.journal.append({ set: { app: { state: 'A' } } }), { code: 'RECORD_IDENTITY' });
  assert.equal(other.journal.retire().ok, false);
  assert.ok(fs.existsSync(linked), 'a record with a second name is not removed');
});

// The record this run holds is moved aside, or replaced, and a file with the same bytes given its name: while the run holds its record, the
// system gives the record's number to no other file. Windows may refuse to give another file the name of one that is
// open, so there the record is moved aside only.
test('a copy put in the record\'s place is neither written to nor removed', async () => {
  for (const replaced of process.platform === 'win32' ? [false] : [false, true]) {
    const file = fresh();
    const made = await createJournal(file, HEADER);
    const bytes = fs.readFileSync(file);
    replaceFile(file, bytes, replaced ? {} : { aside: `${file}.aside` });
    assert.throws(() => made.journal.append({ set: { app: { state: 'A' } } }), { code: 'RECORD_IDENTITY' });
    assert.equal(made.journal.retire().ok, false);
    assert.deepEqual(fs.readFileSync(file), bytes);
  }
});

// A network drive may answer the size and times by name from a cache. Off (isHeldFile and notTheFile comparing them for a
// file that has a number too): the record can be neither added to nor removed, and the create stops.
test('a record whose name answers another size and other times than its descriptor is still the record', async (t) => {
  const { lstatSync } = fs;
  const file = fresh();
  t.mock.method(fs, 'lstatSync', (p, ...rest) => (p === file ? Object.assign(lstatSync(p, ...rest), { size: 0n, mtimeNs: 1n, birthtimeNs: 1n }) : lstatSync(p, ...rest)));
  const made = await createJournal(file, HEADER);
  assert.ok(made.journal, made.stop || made.unrecorded);
  made.journal.append({ set: { app: { state: 'A' } } });
  assert.deepEqual(made.journal.retire(), { ok: true });
  assert.deepEqual(lookup(file), { state: 'absent' });
});

// Some network drives answer file number 0 for every file. Off (the size and times, or the content, compared for a number of 0 in isHeldFile):
// the other file is taken for the record, written past and removed.
test('where every file has number 0 a record is made, added to and removed, and a file put in its place is not', async (t) => {
  const { lstatSync, fstatSync } = fs;
  const none = (st) => (st && typeof st.ino === 'bigint' ? Object.assign(st, { ino: 0n }) : Object.assign(st, { ino: 0 }));
  let alike = null;
  t.mock.method(fs, 'lstatSync', (...args) => none(alike && args[0] === alike.file ? alike.st : lstatSync(...args)));
  t.mock.method(fs, 'fstatSync', (...args) => none(fstatSync(...args)));
  const file = await madeWith(fresh(), { app: { state: 'A' } });
  const again = await openJournal(file);
  assert.ok(again.journal, again.stop);
  again.journal.append({ set: { sitemap: { state: 'U' } } });
  assert.deepEqual(again.journal.retire(), { ok: true });
  assert.deepEqual(lookup(file), { state: 'absent' });

  const changed = (b) => Buffer.from(b.toString('utf8').replace('Metrics', 'Metricz'));
  for (const [what, change, sameTimes] of [['the same bytes', (b) => b], ['other bytes of the same length', changed], ['other bytes, length and times the same', changed, true]]) {
    const other = fresh();
    const made = await createJournal(other, HEADER);
    const bytes = change(fs.readFileSync(other));
    // Moved aside, the record this run holds keeps its one name: only what the two files hold and when they were written tells them apart.
    const st = lstatSync(other, { bigint: true });
    replaceFile(other, bytes, { aside: `${other}.aside` });
    alike = sameTimes ? { file: other, st } : null;
    assert.throws(() => made.journal.append({ set: { app: { state: 'A' } } }), { code: 'RECORD_IDENTITY' }, what);
    assert.equal(made.journal.retire().ok, false, what);
    assert.deepEqual(fs.readFileSync(other), bytes, `${what}: left as it is`);
  }
});

// The lock's file is made in the record's folder: in a folder that is not the user's own it could be made through somebody's link. Off (the
// lock taken first in openJournal): a lock file is made where the link leads.
test('a record under a folder that is a link is not opened, and no lock is made there', async (t) => {
  const file = await madeWith(fresh());
  const folder = path.dirname(file);
  fs.renameSync(folder, `${folder}.moved`);
  fs.symlinkSync(`${folder}.moved`, folder, process.platform === 'win32' ? 'junction' : 'dir');
  const locks = [];
  const { openSync } = fs;
  t.mock.method(fs, 'openSync', (p, ...rest) => { if (/\.lock$/.test(String(p))) locks.push(p); return openSync(p, ...rest); });
  const opened = await openJournal(file);
  assert.match(opened.stop || '', /could not be made private/);
  assert.deepEqual(locks, []);
});

// The system refuses the link itself where it can be asked to (O_NOFOLLOW: not on Windows, whose folder check above stands alone).
if (fs.constants.O_NOFOLLOW) {
  test('a lock file that is a link is not opened, and what it points to is left alone', async () => {
    const file = fresh();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const target = `${file}.elsewhere`;
    fs.symlinkSync(target, file.replace(/\.json$/, '.lock'));
    // The way macOS takes its lock, asked for by name: the refusal of a link is the same call's on Linux.
    assert.deepEqual(await takeOwnership(file, 'darwin'), { unavailable: 'ELOOP' });
    assert.equal(fs.existsSync(target), false, 'nothing is made through the link');
  });
}

test('a record is removed only by the run that holds it, and once', async () => {
  const file = fresh();
  const made = await createJournal(file, HEADER);
  assert.deepEqual(made.journal.retire(), { ok: true });
  assert.deepEqual(lookup(file), { state: 'absent' });
  assert.throws(() => made.journal.append({ set: {} }), { code: 'RECORD_CLOSED' });
});

// Ownership: one run at a time, in this process or another; a run that dies lets go.
test('two runs that open one record at once: one holds it, the other stops; and a run cannot make a record another holds', async () => {
  const file = await madeWith(fresh());
  const both = await Promise.all([openJournal(file), openJournal(file)]);
  const held = both.find((r) => r.journal);
  try {
    assert.equal(both.filter((r) => r.journal).length, 1, JSON.stringify(both.map((r) => r.stop)));
    assert.match(both.find((r) => !r.journal).stop, /another run of this create holds its record/);
  } finally {
    if (held) held.journal.close();
  }
  const second = fresh();
  fs.mkdirSync(path.dirname(second), { recursive: true });
  const holder = await takeOwnership(second);
  assert.ok(holder.release);
  const made = await createJournal(second, HEADER);
  assert.match(made.stop || '', /holds its record/);
  assert.deepEqual(lookup(second), { state: 'absent' }, 'nothing is made under a lock another holds');
  holder.release();
});

function holdInChild(file, keep) {
  const child = spawn(process.execPath, ['-e', `
    const { createJournal } = require(${JSON.stringify(JOURNAL)});
    createJournal(${JSON.stringify(file)}, ${JSON.stringify(HEADER)}).then((made) => { process.stdout.write(made.journal ? 'held\\n' : 'not held\\n'); setInterval(() => {}, 1000); });
  `], { stdio: ['ignore', 'pipe', 'inherit'] });
  keep.push(child);
  return new Promise((resolve) => child.stdout.once('data', (chunk) => resolve({ child, said: String(chunk).trim() })));
}

test('a run killed while it holds the record lets go of it: the next run opens it, with no waiting and no time limit', async () => {
  const file = fresh();
  const children = [];
  try {
    const { child, said } = await holdInChild(file, children);
    assert.equal(said, 'held');
    assert.match((await openJournal(file)).stop || '', /another run of this create holds its record/, 'while the first run lives, the record is its');
    const gone = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGKILL');
    await gone;
    const opened = await openJournal(file);
    assert.ok(opened.journal, opened.stop);
    assert.deepEqual(opened.lines.map((line) => line.seq), [1]);
    opened.journal.close();
  } finally {
    for (const child of children) child.kill('SIGKILL');
  }
});

// Flush: a line is on the disk before append returns, so before the write it announces is sent.
test('each line is written whole and flushed before append returns; a flush that fails ends the run\'s writing', async () => {
  const file = fresh();
  const made = await createJournal(file, HEADER);
  const real = fs.fsyncSync;
  const flushed = [];
  fs.fsyncSync = function fsync(fd) { flushed.push(fs.fstatSync(fd).size); return real.apply(this, arguments); };
  try {
    made.journal.append({ set: { app: { state: 'A' } } });
    assert.deepEqual(flushed, [fs.statSync(file).size], 'the line was flushed, all of it, before append returned');
    fs.fsyncSync = () => { throw Object.assign(new Error('EIO: injected'), { code: 'EIO' }); };
    assert.throws(() => made.journal.append({ set: { sitemap: { state: 'U' } } }), { code: 'EIO' });
  } finally {
    fs.fsyncSync = real;
    made.journal.close();
  }
});

// Off (the size not read back after a line is written): a line the disk took only part of is announced as kept, and its write is sent.
test('a line the disk took only part of is not taken as kept', async () => {
  const file = fresh();
  const made = await createJournal(file, HEADER);
  const real = fs.fstatSync;
  // Only the plain size read back after a write; the descriptor's identity is read as bigint and is left as it is.
  fs.fstatSync = function fstat() {
    const stat = real.apply(this, arguments);
    return typeof stat.size === 'number' ? Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, { size: stat.size - 1 }) : stat;
  };
  try {
    assert.throws(() => made.journal.append({ set: { app: { state: 'A' } } }), { code: 'ESHORT' });
  } finally {
    fs.fstatSync = real;
    made.journal.close();
  }
});

// Privacy: the record is the user's alone before a byte of it is written or read.
test('a record that is not the user\'s alone is made so, or refused, before a byte of it is read', async () => {
  const file = await madeWith(fresh(), { app: { state: 'A' } });
  if (process.platform === 'win32') {
    const granted = spawnSync('icacls', [file, '/grant', '*S-1-1-0:(R)'], { encoding: 'utf8', windowsHide: true });
    assert.equal(granted.status, 0, granted.stdout + granted.stderr);
  } else {
    fs.chmodSync(file, 0o644);
  }
  const realRead = fs.readSync;
  const seenAtRead = [];
  fs.readSync = function read(fd) {
    seenAtRead.push(fs.fstatSync(fd).mode & 0o777);
    return realRead.apply(this, arguments);
  };
  let opened;
  try {
    opened = await openJournal(file);
  } finally {
    fs.readSync = realRead;
  }
  if (process.platform === 'win32') {
    assert.match(opened.stop || '', /not a private file of this user's/, 'a record anyone may read is refused');
    assert.deepEqual(seenAtRead, [], 'and nothing of it was read');
  } else {
    assert.ok(opened.journal, opened.stop);
    assert.ok(seenAtRead.length > 0 && seenAtRead.every((mode) => mode === 0o600), `the record was 0600 before its first read: ${seenAtRead}`);
    opened.journal.close();
  }
});

// Inheritance: a child process the run starts (a tool, a browser) holds neither the record nor its lock.
test('a child process started while the record is held holds neither the record nor its lock', async () => {
  const file = fresh();
  const made = await createJournal(file, HEADER);
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: 'ignore' });
  try {
    if (process.platform === 'linux') {
      const fds = fs.readdirSync(`/proc/${child.pid}/fd`).map((fd) => { try { return fs.readlinkSync(`/proc/${child.pid}/fd/${fd}`); } catch { return ''; } });
      assert.ok(!fds.includes(file), 'the child has no descriptor on the record');
    }
    made.journal.close();
    const next = await takeOwnership(file);
    assert.ok(next.release, `the lock is free once this run lets go, though the child lives: ${JSON.stringify(next)}`);
    next.release();
  } finally {
    child.kill('SIGKILL');
  }
});
