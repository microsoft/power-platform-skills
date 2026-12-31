'use strict'; // @test area=hosts layer=unit kind=behaviour
// The Node host's READ-ONLY records port (scripts/host/node/records-reader.js): the folder is looked at lazily and never made; a
// folder positively missing reads as no records for that observation only; a folder that is there is bound, and once bound, its
// replacement or removal is refused rather than read as empty; a link, a junction or a file in its place is refused; and the port
// a host composes from it is a reader the engine can never take for a lock, a family, an owner or a write.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { createNodeRecordReader } = require('../../../../../plugins/model-apps/scripts/host/node/records-reader.js');
const { createNodeRecords } = require('../../../../../plugins/model-apps/scripts/host/node/records.js');
const { createNodeClock } = require('../../../../../plugins/model-apps/scripts/host/node/clock.js');
const { composeHost } = require('../../../../../plugins/model-apps/engine/ports/capabilities.js');
const { takeAnyRecords } = require('../../../../../plugins/model-apps/engine/ports/records-reader.js');

const BASE = makeTempDir('node-records-reader-');
const clock = createNodeClock();
const NAME = `page-ownership.created.${'a'.repeat(64)}.json`;
let n = 0;
const fresh = () => path.join(BASE, `case-${(n += 1)}`, '.maker-workspace');

// Every file-system call that can change something, counted while `run` runs.
async function mutationsDuring(run) {
  const names = ['mkdirSync', 'mkdir', 'writeFileSync', 'writeFile', 'openSync', 'open', 'renameSync', 'rename', 'rmSync', 'rm', 'unlinkSync', 'unlink', 'rmdirSync', 'rmdir', 'mkdtempSync', 'mkdtemp', 'symlinkSync', 'linkSync', 'copyFileSync', 'appendFileSync'];
  const seen = [];
  const saved = names.map((name) => [name, fs[name]]);
  const savedPromises = ['mkdir', 'writeFile', 'open', 'rename', 'rm', 'unlink', 'rmdir', 'mkdtemp'].map((name) => [name, fs.promises[name]]);
  for (const [name, real] of saved) fs[name] = function trap(...args) { if (name !== 'openSync' && name !== 'open' || /[wa+]/.test(String(args[1] || 'r'))) seen.push(`${name} ${args[0]}`); return real.apply(this, args); };
  for (const [name, real] of savedPromises) fs.promises[name] = function trap(...args) { if (name !== 'open' || /[wa+]/.test(String(args[1] || 'r'))) seen.push(`promises.${name} ${args[0]}`); return real.apply(this, args); };
  try { await run(); } finally {
    for (const [name, real] of saved) fs[name] = real;
    for (const [name, real] of savedPromises) fs.promises[name] = real;
  }
  return seen;
}

test('making the reader touches nothing, and a missing folder reads as no records, without being made', async () => {
  const root = fresh();
  let made;
  const lstats = [];
  const realLstat = fs.lstatSync;
  fs.lstatSync = function spy(...args) { lstats.push(args[0]); return realLstat.apply(this, args); };
  try { made = createNodeRecordReader({ root, clock }); } finally { fs.lstatSync = realLstat; }
  assert.deepEqual(lstats, [], 'construction looks at nothing');
  const { port } = made;
  assert.ok(Object.isFrozen(port));
  assert.deepEqual(Object.keys(port).sort(), ['coordination', 'list', 'persistent', 'read', 'readOnly']);
  const mutations = await mutationsDuring(async () => {
    assert.deepEqual(await port.list('page-ownership.'), { entries: [], complete: true });
    assert.equal(await port.read(NAME), null);
  });
  assert.deepEqual(mutations, []);
  assert.equal(fs.existsSync(root), false, 'the folder is never made');
  assert.equal(fs.existsSync(path.dirname(root)), false, 'nor its parent');
});

test('a folder that appears after a missing observation is bound and read', async () => {
  const root = fresh();
  const { port } = createNodeRecordReader({ root, clock });
  assert.deepEqual(await port.list('page-ownership.'), { entries: [], complete: true });
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, NAME), '{"x":1}\n');
  const listed = await port.list('page-ownership.');
  assert.equal(listed.complete, true);
  assert.deepEqual(listed.entries.map((entry) => entry.name), [NAME]);
  const read = await port.read(NAME);
  assert.equal(Buffer.from(read.bytes).toString('utf8'), '{"x":1}\n');
  assert.equal(read.version, listed.entries[0].version);
});

test('a bound folder that is removed or replaced is refused, never read as empty', async () => {
  const root = fresh();
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, NAME), '{}\n');
  const { port } = createNodeRecordReader({ root, clock });
  assert.equal((await port.list('page-ownership.')).entries.length, 1);
  // Moved away rather than deleted, so the folder keeps its inode: Linux hands a freed inode to the next folder made at once, and a
  // folder made again with the same (device, inode) is the reader's documented limit (host/node/records-reader.js), not this case.
  fs.renameSync(root, `${root}-moved`);
  await assert.rejects(port.list('page-ownership.'));
  await assert.rejects(port.read(NAME));
  fs.mkdirSync(root);
  await assert.rejects(port.list('page-ownership.'), 'a new folder at the same path is not the one bound');
});

test('a linked folder, a file in its place and a non-folder parent are refused', async (t) => {
  const real = path.join(BASE, `linked-real-${(n += 1)}`);
  fs.mkdirSync(real);
  const linked = fresh();
  fs.mkdirSync(path.dirname(linked), { recursive: true });
  try {
    fs.symlinkSync(real, linked, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (error && (error.code === 'EPERM' || error.code === 'EACCES')) t.diagnostic(`no link here (${error.code})`);
    else throw error;
  }
  if (fs.existsSync(linked)) await assert.rejects(createNodeRecordReader({ root: linked, clock }).port.list('page-ownership.'));

  const file = fresh();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'not a folder');
  await assert.rejects(createNodeRecordReader({ root: file, clock }).port.list('page-ownership.'));

  // A folder under a file: POSIX answers ENOTDIR, which is not absence and is refused; Windows answers ENOENT (the path is not
  // found), which is absence, as it is for today's reader (host/page-ownership-records.js workspaceRoot).
  const under = path.join(file, 'inner');
  let code;
  try { fs.lstatSync(under); } catch (error) { code = error.code; }
  const reading = createNodeRecordReader({ root: under, clock }).port.read(NAME);
  if (code === 'ENOENT') assert.equal(await reading, null);
  else await assert.rejects(reading, (error) => error.code === code);
});

// The answer is tied to the folder it was bound to AT RETURN, not only before the read: an entry that is gone because its folder
// went with it, or a listing that agreed with itself across a swapped folder, is refused rather than read as "no records".
test('a bound folder removed between its check and the read is refused, never answered "absent"', async (t) => {
  const root = fresh();
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, NAME), '{}\n');
  const { port } = createNodeRecordReader({ root, clock });
  assert.equal((await port.list('page-ownership.')).entries.length, 1, 'bound');
  const file = path.join(root, NAME);
  const real = fs.lstatSync;
  let removed = false;
  t.mock.method(fs, 'lstatSync', function removing(target, ...rest) {
    if (!removed && String(target) === file) { removed = true; fs.rmSync(root, { recursive: true }); }
    return real.call(this, target, ...rest);
  });
  await assert.rejects(port.read(NAME), (error) => error.code === 'RECORDS_ROOT');
  assert.equal(removed, true, 'the folder went between the root check and the entry');
});

test('ENOTDIR at an entry is the folder not being a folder: refused, with no path in the message, never "absent"', async (t) => {
  const root = fresh();
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, NAME), '{}\n');
  const { port } = createNodeRecordReader({ root, clock });
  assert.equal((await port.list('page-ownership.')).entries.length, 1, 'bound');
  const file = path.join(root, NAME);
  const real = fs.lstatSync;
  t.mock.method(fs, 'lstatSync', function notDir(target, ...rest) {
    if (String(target) === file) throw Object.assign(new Error(`ENOTDIR: not a directory, lstat '${file}'`), { code: 'ENOTDIR' });
    return real.call(this, target, ...rest);
  });
  const refused = (error) => error.code === 'RECORDS_ROOT' && !error.message.includes(root);
  await assert.rejects(port.read(NAME), refused);
  await assert.rejects(port.list('page-ownership.'), refused);
});

test('a bound folder replaced between the two enumerations of a listing is refused, never a complete listing', async (t) => {
  const root = fresh();
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'unrelated.json'), '{}\n');
  const { port } = createNodeRecordReader({ root, clock });
  assert.deepEqual(await port.list('page-ownership.'), { entries: [], complete: true }, 'bound, with no receipt');
  const real = fs.opendirSync;
  let calls = 0;
  t.mock.method(fs, 'opendirSync', function replacing(target, ...rest) {
    if (String(target) === root && (calls += 1) === 2) {
      fs.renameSync(root, `${root}.away`);
      fs.mkdirSync(root);
    }
    return real.call(this, target, ...rest);
  });
  await assert.rejects(port.list('page-ownership.'), (error) => error.code === 'RECORDS_ROOT');
  assert.equal(calls >= 2, true, 'the second enumeration ran over the new folder');
});

test('the opened record is checked again before it is read: a link or growth after the lstat is refused, and a non-file entry stays refused', async (t) => {
  const root = fresh();
  fs.mkdirSync(root, { recursive: true });
  const file = path.join(root, NAME);
  fs.writeFileSync(file, '{}\n');
  const { port } = createNodeRecordReader({ root, clock, limits: { maxRecordBytes: 64 } });
  assert.equal(Buffer.from((await port.read(NAME)).bytes).toString('utf8'), '{}\n', 'bound and readable');

  const real = fs.openSync;
  let change = null;
  t.mock.method(fs, 'openSync', function changing(target, ...rest) {
    if (change && String(target) === file) { const run = change; change = null; run(); }
    return real.call(this, target, ...rest);
  });
  // A second name for the record appears between the lstat (one link) and the open: the descriptor has two links.
  const other = path.join(root, 'linked-elsewhere');
  let linked = true;
  change = () => { try { fs.linkSync(file, other); } catch { linked = false; } };
  const afterLink = await port.read(NAME);
  if (linked) assert.deepEqual(afterLink, { unreadable: 'unsafe' }, 'a link added after the lstat');
  else t.diagnostic('no hard links on this volume');
  if (fs.existsSync(other)) fs.unlinkSync(other);

  // The record grows past the bound between the lstat and the open, and stays that size: nothing over the bound is allocated.
  change = () => { fs.writeFileSync(file, `{"x":"${'y'.repeat(200)}"}\n`); };
  // The adapter reads a record through `readSync` on its descriptor (records.js readBounded), so that is the call counted.
  const realRead = fs.readSync;
  const reads = [];
  t.mock.method(fs, 'readSync', function counting(target, ...rest) { reads.push(target); return realRead.call(this, target, ...rest); });
  assert.deepEqual(await port.read(NAME), { unreadable: 'too-large' }, 'grown past maxRecordBytes after the lstat');
  assert.deepEqual(reads.filter((target) => typeof target === 'number'), [], 'no descriptor read for an oversized record');
  fs.readSync.mock.restore();

  // An entry under the record's name that is not a regular file is refused, as it was.
  fs.rmSync(file);
  fs.mkdirSync(file);
  assert.deepEqual(await port.read(NAME), { unreadable: 'not-a-file' });
  assert.deepEqual((await port.list('page-ownership.')).entries, [{ name: NAME, problem: 'not-a-file' }]);
});

// An open descriptor with NO link is a file that was deleted (or renamed away and replaced) after the open: its bytes are not
// what the name holds now, so they are not current named evidence. Its link count is judged on the descriptor before a byte is
// allocated and again after the read; anything but exactly one link is refused — never content, and never "absent".
test('a record whose open descriptor has no link, before or after the read, is refused: never content, never absent', async (t) => {
  const root = fresh();
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, NAME), '{"kind":"page-ownership"}\n');
  const { port } = createNodeRecordReader({ root, clock });
  assert.equal(Buffer.from((await port.read(NAME)).bytes).toString('utf8'), '{"kind":"page-ownership"}\n', 'bound and readable');

  const realStat = fs.fstatSync;
  const realRead = fs.readSync;
  let unlinkedFrom = 0; // the 1-based fstat call from which the descriptor answers nlink 0
  let calls = 0;
  const reads = [];
  t.mock.method(fs, 'fstatSync', function unlinked(fd, ...rest) {
    const st = realStat.call(this, fd, ...rest);
    calls += 1;
    if (!unlinkedFrom || calls < unlinkedFrom) return st;
    return Object.assign(Object.create(Object.getPrototypeOf(st)), st, { nlink: typeof st.nlink === 'bigint' ? 0n : 0 });
  });
  t.mock.method(fs, 'readSync', function counting(fd, ...rest) { reads.push(fd); return realRead.call(this, fd, ...rest); });

  calls = 0; unlinkedFrom = 1; reads.length = 0;
  assert.deepEqual(await port.read(NAME), { unreadable: 'unsafe' }, 'no link when opened');
  assert.deepEqual(reads, [], 'nothing is read from an unlinked descriptor');
  calls = 0; unlinkedFrom = 2; reads.length = 0;
  assert.deepEqual(await port.read(NAME), { unreadable: 'unsafe' }, 'the link went during the read');
  assert.equal(reads.length > 0, true, 'this case did read, and its bytes are dropped');
  calls = 0; unlinkedFrom = 1;
  assert.deepEqual(await port.list('page-ownership.'), { unreadable: 'unsafe' }, 'a listing that met it refuses whole, never content');
});

// On Windows, Node can answer dev 0 from lstat (by path) and the volume serial from fstat (by descriptor) for the same file, so
// the two devs are never compared: the file id alone says whether the open file is the one the name held.
test('a record is read where lstat reports dev 0 and fstat the volume serial, and another file behind the descriptor is still refused', async (t) => {
  const root = fresh();
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, NAME), '{"kind":"page-ownership"}\n');
  const altered = (st, change) => Object.assign(Object.create(Object.getPrototypeOf(st)), st, change);
  for (const method of ['lstatSync', 'statSync']) {
    const real = fs[method];
    t.mock.method(fs, method, function noDevice(target, ...rest) {
      const st = real.call(this, target, ...rest);
      return st && altered(st, { dev: typeof st.dev === 'bigint' ? 0n : 0 });
    });
  }
  const realStat = fs.fstatSync;
  let otherFile = false;
  t.mock.method(fs, 'fstatSync', function volumeSerial(fd, ...rest) {
    const st = realStat.call(this, fd, ...rest);
    return typeof st.dev === 'bigint' ? altered(st, { dev: 1234n, ino: otherFile ? st.ino + 1n : st.ino }) : st;
  });
  const { port } = createNodeRecordReader({ root, clock });
  assert.equal(Buffer.from((await port.read(NAME)).bytes).toString('utf8'), '{"kind":"page-ownership"}\n');
  const listed = await port.list('page-ownership.');
  assert.equal(listed.complete, true);
  assert.deepEqual(listed.entries.map(({ name, problem }) => [name, problem]), [[NAME, undefined]]);

  otherFile = true;
  assert.deepEqual(await port.read(NAME), { unreadable: 'unsafe' }, 'another file id is another file');
});

test('arguments are checked even while the folder is missing', async () => {
  const { port } = createNodeRecordReader({ root: fresh(), clock });
  await assert.rejects(port.read(''), TypeError);
  await assert.rejects(port.list(7), TypeError);
  assert.throws(() => createNodeRecordReader({ root: 'relative', clock }), TypeError);
  assert.throws(() => createNodeRecordReader({ root: fresh() }), TypeError);
});

test('a host composes it as a read-only records offer, and the engine takes it as a reader only', () => {
  const { port } = createNodeRecordReader({ root: fresh(), clock });
  const { views, offers } = composeHost({ records: port });
  const offer = offers.find((o) => o.capability === 'records');
  assert.deepEqual(offer, { capability: 'records', persistent: true, coordination: 'workspace', families: {}, readOnly: true });
  assert.deepEqual(Object.keys(views.records).sort(), ['coordination', 'list', 'persistent', 'read', 'readOnly']);
  // The full adapter is NOT a reader: the dispatch sends it to the full taker, and a reader with a write method is refused.
  const fullRoot = fresh();
  fs.mkdirSync(fullRoot, { recursive: true });
  const full = createNodeRecords({ root: fullRoot, clock }).port;
  const takenFull = takeAnyRecords(full);
  assert.deepEqual(takenFull.problems, []);
  assert.equal(takenFull.port.readOnly, undefined);
  assert.ok(takeAnyRecords({ ...port, write: async () => {} }).problems.length > 0);
});

test('a denial — on the folder, or while listing it — is the port\'s "denied" answer, with no path in it; other failures still reject', async (t) => {
  const root = fresh();
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, NAME), '{}');
  const denied = (code) => { const error = new Error(`${code}: permission denied, ${root}`); error.code = code; return error; };
  for (const [method, code] of [['lstatSync', 'EACCES'], ['opendirSync', 'EPERM']]) {
    const real = fs[method];
    t.mock.method(fs, method, function denying(target, ...rest) { if (String(target) === root) throw denied(code); return real.call(this, target, ...rest); });
    assert.deepEqual(await createNodeRecordReader({ root, clock }).port.list('page-ownership.'), { unreadable: 'denied' }, `${method} ${code}`);
    fs[method].mock.restore();
  }
  const real = fs.opendirSync;
  t.mock.method(fs, 'opendirSync', function failing(target, ...rest) { if (String(target) === root) { const error = new Error('EIO'); error.code = 'EIO'; throw error; } return real.call(this, target, ...rest); });
  await assert.rejects(createNodeRecordReader({ root, clock }).port.list('page-ownership.'), (error) => error.code === 'EIO');
});

// NAMES, by the page-ownership receipts' ONE classifier (engine/contract/page-ownership-names.js), the function the engine's reader
// judges them by. Each variant is installed ALONE, and the listing is held to the spelling this volume actually enumerated: a volume
// that stored it under the canonical spelling is a record, any other spelling that may fold onto one is listed as unknown.
test('a receipt\'s name under another spelling, installed alone, is listed as unknown under the spelling the folder holds; never hidden', async (t) => {
  const { receiptNameKind } = require('../../../../../plugins/model-apps/engine/contract/page-ownership-names.js');
  const hash = NAME.slice('page-ownership.created.'.length, -'.json'.length);
  const variants = {
    'a zero-width non-joiner inside the prefix': NAME.replace('page-ownership', 'page-\u200cownership'),
    'a zero-width non-joiner inside the hash': NAME.replace(hash, `${hash.slice(0, 10)}\u200c${hash.slice(10)}`),
    'full-width letters': NAME.replace('page', '\uff50\uff41\uff47\uff45'),
    'a combining mark': NAME.replace('page', 'pa\u0301ge'),
    'a long s': NAME.replace('ownership', 'owner\u017fhip'),
    'another case': NAME.replace('page-ownership.created', 'PAGE-OWNERSHIP.CREATED'),
    'a dot at its end': `${NAME}.`,
    'a dotless i for the i of the prefix': NAME.replace('ownership', 'ownersh\u0131p'),
  };
  for (const [label, variant] of Object.entries(variants)) {
    const root = fresh();
    fs.mkdirSync(root, { recursive: true });
    try { fs.writeFileSync(path.join(root, variant), '{}\n'); } catch (error) { t.diagnostic(`${label}: this volume refused the name (${error.code})`); continue; }
    const stored = fs.readdirSync(root);
    assert.equal(stored.length, 1, label);
    const { port } = createNodeRecordReader({ root, clock });
    const listed = await port.list('page-ownership.');
    if (receiptNameKind(stored[0]) === 'record') {
      t.diagnostic(`${label}: this volume stored it under the canonical spelling`);
      assert.deepEqual(listed.entries.map((e) => e.name), [stored[0]], label);
    } else {
      if (stored[0] !== variant) t.diagnostic(`${label}: this volume stored another spelling of it`);
      assert.deepEqual(listed, { entries: [{ name: stored[0], problem: 'unknown' }], complete: true }, label);
    }
  }
});

test('a name that is no receipt\'s under any spelling is not listed: it counts against the folder scan only, never the match or bytes bound', async () => {
  const root = fresh();
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, NAME), '{}\n');
  const big = `{"x":"${'y'.repeat(200)}"}\n`;
  const others = ['page-ownership.backup.json', 'page-ownership.CREATED.backup.json', `${NAME}.bak`, `${NAME}~`, NAME.replace(/\.json$/, ' (1).json'), `${NAME}.4242.1700000000000.abcdef.tmp`, NAME.replace(/\.json$/, '.backup.json')];
  for (const other of others) fs.writeFileSync(path.join(root, other), big);
  const version = (await createNodeRecordReader({ root, clock }).port.read(NAME)).version;
  const only = { entries: [{ name: NAME, version }], complete: true };
  assert.deepEqual(await createNodeRecordReader({ root, clock, limits: { listMax: 1 } }).port.list('page-ownership.'), only, 'the match bound');
  assert.deepEqual(await createNodeRecordReader({ root, clock, limits: { maxListBytes: 64 } }).port.list('page-ownership.'), only, 'the bytes bound');
  assert.deepEqual(await createNodeRecordReader({ root, clock, limits: { maxScan: others.length } }).port.list('page-ownership.'), { overflow: true, bound: 'scanned' }, 'the scan bound still counts every name');
});
