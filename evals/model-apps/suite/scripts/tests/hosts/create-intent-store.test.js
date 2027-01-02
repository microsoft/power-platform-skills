'use strict'; // @test area=hosts layer=unit kind=behaviour
// scripts/host/create-intent-store.js: what a missing, unreadable or unwritable record store means for a create that keeps a record.
// The record path is read first: a path that does not exist proves there is no record; any other failure of that read proves nothing and
// stops the create. After a read that proved absence, a store that cannot be written leaves the create unrecorded - it goes on as it did
// before records existed - except that a record another run made first is never replaced, and a half-written file that cannot be removed
// stops the create. The file-system failures are injected at the `fs` calls the store makes, so each is the failure the platform raises.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { replaceFile } = require('../helpers/replace-file.js');

const store = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'create-intent-store.js'));

const RECORD = { request: { env: 'https://contoso.crm.dynamics.com', appId: '0f8fad5b-d9cb-469f-a165-70867728950e', title: 'account metrics' }, pageId: '7c9e6679-7425-40de-944b-e07fc1f90ae7' };
const failing = (code) => () => { throw Object.assign(new Error(`${code}: injected`), { code }); };

// The stats of the record's own descriptor answered by `answer(real, ...)`, every other descriptor's as they are: the lock-down of the record's
// folder asks for stats too (on Linux and macOS it does all its work through one), and a fault there is the folder's, not the record's.
function onRecordStats(t, answer) {
  const { openSync, fstatSync } = fs;
  let record = null;
  t.mock.method(fs, 'openSync', (file, flags, ...rest) => {
    const fd = openSync(file, flags, ...rest);
    if (flags === 'wx') record = fd;
    return fd;
  });
  t.mock.method(fs, 'fstatSync', (fd, options, ...rest) => (fd === record ? answer(fstatSync(fd, options, ...rest), options) : fstatSync(fd, options, ...rest)));
}

// A fresh config folder for each test, so a record one test makes is never another's.
test.beforeEach(() => { process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR = makeTempDir('intent-store-'); });

const OPT_OUTS = ['POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT', 'POWER_PLATFORM_SKILLS_TELEMETRY_PCF_OPTOUT'];
for (const setting of [undefined, '1']) {
  test(`the record of a request is one file under the config folder, named by the request, with both telemetry opt-outs ${setting ? 'set' : 'unset'}`, () => {
    const kept = OPT_OUTS.map((name) => process.env[name]);
    for (const name of OPT_OUTS) if (setting === undefined) delete process.env[name]; else process.env[name] = setting;
    try {
      const file = store.recordPath('page-create', RECORD.request);
      assert.equal(path.dirname(file), path.join(process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR, 'model-apps', 'page-create'));
      assert.match(path.basename(file), /^[0-9a-f]{64}\.json$/);
      assert.equal(store.recordPath('page-create', { ...RECORD.request }), file, 'the same request names the same file');
      for (const key of Object.keys(RECORD.request)) {
        assert.notEqual(store.recordPath('page-create', { ...RECORD.request, [key]: `${RECORD.request[key]}-other` }), file, `another ${key}, another file`);
      }
      assert.equal(store.createRecord(file, RECORD).state, 'created');
      assert.deepEqual(store.readRecord(file), { state: 'present', record: RECORD });
      assert.equal(fs.readFileSync(file, 'utf8'), `${JSON.stringify(RECORD, null, 2)}\n`, 'every byte of the record, and nothing else');
    } finally {
      OPT_OUTS.forEach((name, i) => { if (kept[i] === undefined) delete process.env[name]; else process.env[name] = kept[i]; });
    }
  });
}

test('a record path that does not exist - or runs through a file - proves there is no record', (t) => {
  const file = store.recordPath('page-create', RECORD.request);
  assert.deepEqual(store.readRecord(file), { state: 'absent' });
  // A config folder that is a file: no record can be under it.
  fs.writeFileSync(path.join(process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR, 'model-apps'), 'a file');
  assert.deepEqual(store.readRecord(store.recordPath('page-create', RECORD.request)), { state: 'absent' });
  t.mock.method(fs, 'readFileSync', failing('ENOENT'));
  assert.deepEqual(store.readRecord(file), { state: 'absent' });
});

for (const code of ['EACCES', 'EPERM', 'EISDIR', 'EIO']) {
  test(`a record path whose read fails with ${code} is not taken for absence: the record is unusable`, (t) => {
    const file = store.recordPath('page-create', RECORD.request);
    t.mock.method(fs, 'readFileSync', failing(code));
    const found = store.readRecord(file);
    assert.equal(found.state, 'unusable');
    assert.match(found.reason, new RegExp(code));
    assert.equal(found.known, 'unconfirmed', 'a read that failed does not show whether a record is there');
  });
}

test('a file that holds no record this tool wrote is unusable, not absent', () => {
  const file = store.recordPath('page-create', { env: 'x' });
  for (const text of ['', 'not json', '[1]', 'null', '"text"']) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    assert.deepEqual(store.readRecord(file), { state: 'unusable', reason: 'it does not hold a record this tool wrote', known: 'present' }, JSON.stringify(text));
  }
});

for (const [step, method] of [['the folder cannot be made', 'mkdirSync'], ['the file cannot be opened', 'openSync']]) {
  for (const code of ['EACCES', 'EPERM', 'EROFS', 'ENOSPC', 'ENOTDIR']) {
    test(`after absence, ${step} (${code}): the create goes on unrecorded and nothing is left`, (t) => {
      const file = store.recordPath('page-create', RECORD.request);
      t.mock.method(fs, method, failing(code));
      assert.equal(store.createRecord(file, RECORD).state, 'unrecorded');
      t.mock.restoreAll();
      assert.equal(fs.existsSync(file), false);
    });
  }
}

test('a record another run made first is found, never replaced', () => {
  const file = store.recordPath('page-create', RECORD.request);
  assert.equal(store.createRecord(file, RECORD).state, 'created');
  const before = fs.readFileSync(file, 'utf8');
  assert.deepEqual(store.createRecord(file, { ...RECORD, pageId: '1f8fad5b-d9cb-469f-a165-70867728950e' }), { state: 'contended' });
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});

test('a record that cannot be written in full is removed, and the create goes on unrecorded', (t) => {
  const file = store.recordPath('page-create', RECORD.request);
  t.mock.method(fs, 'writeSync', failing('ENOSPC'));
  assert.equal(store.createRecord(file, RECORD).state, 'unrecorded');
  t.mock.restoreAll();
  assert.equal(fs.existsSync(file), false, 'no half-written record is left for a rerun to read');
});

test('a record that a full disk cut short (its size is not what was written) is removed, and the create goes on unrecorded', (t) => {
  const file = store.recordPath('page-create', RECORD.request);
  onRecordStats(t, (st) => (typeof st.size === 'number' ? Object.assign(st, { size: 3 }) : st));
  const made = store.createRecord(file, RECORD);
  t.mock.restoreAll();
  assert.equal(made.state, 'unrecorded');
  assert.match(made.reason, /ESHORT/);
  assert.equal(fs.existsSync(file), false);
});

test('a record that cannot be written and cannot be removed stops the create, and says both', (t) => {
  const file = store.recordPath('page-create', RECORD.request);
  t.mock.method(fs, 'fsyncSync', failing('EIO'));
  t.mock.method(fs, 'unlinkSync', failing('EPERM'));
  const made = store.createRecord(file, RECORD);
  assert.equal(made.state, 'stuck');
  assert.match(made.reason, /EIO/);
  assert.match(made.reason, /EPERM/);
});

// ── A removal removes the file this run made, or nothing ──────────────────────────────────────────────────────────────────────────────
const BYTES = Buffer.from(`${JSON.stringify(RECORD, null, 2)}\n`, 'utf8');
const made = () => {
  const file = store.recordPath('page-create', RECORD.request);
  const result = store.createRecord(file, RECORD);
  assert.equal(result.state, 'created');
  return { file, owned: result.owned };
};
const kept = (file, bytes, what) => assert.deepEqual(fs.readFileSync(file), Buffer.from(bytes), `${what}: kept, byte for byte`);

test('the record this run made is named by its device, file id, size and times, and holds the bytes written', () => {
  const { file, owned } = made();
  const st = fs.lstatSync(file, { bigint: true });
  assert.deepEqual([owned.file, owned.dev, owned.ino, owned.size, owned.birthtimeNs, owned.mtimeNs], [file, st.dev, st.ino, st.size, st.birthtimeNs, st.mtimeNs]);
  assert.equal(typeof owned.ino, 'bigint');
  assert.deepEqual(owned.bytes, BYTES);
  assert.deepEqual(fs.readFileSync(file), BYTES);
  assert.equal(Object.isFrozen(owned), true, 'what a removal is handed cannot be changed on the way');
});

test('a record still the file this run made, with the bytes it wrote, is removed - once; a name already gone is removed', (t) => {
  const { file, owned } = made();
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [path.basename(file)], 'nothing beside the record');
  t.mock.method(fs, 'unlinkSync', failing('EPERM'));
  assert.deepEqual(store.removeOwned(owned), { removed: false, reason: 'EPERM' });
  t.mock.restoreAll();
  kept(file, BYTES, 'a removal the platform refused');
  assert.deepEqual(store.removeOwned(owned), { removed: true });
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(store.removeOwned(owned), { removed: true });
});

test('a file put in the record\'s place is kept, even one holding the same bytes', () => {
  for (const [what, bytes] of [['the same bytes', BYTES], ['other bytes', 'another run\'s record\n']]) {
    const { file, owned } = made();
    replaceFile(file, bytes);
    assert.deepEqual(store.removeOwned(owned), { removed: false, reason: 'EREPLACED' }, what);
    kept(file, bytes, what);
    fs.rmSync(file);
  }
});

// A POSIX file system may give a new file the number of one just removed (ext4 gives the lowest free number of the folder's group; APFS and
// NTFS give a new one each time), so a file put in the record's place can carry the record's own device and file id, and only its bytes are
// left to tell it apart. With other bytes it is kept; with the record's own bytes nothing tells it from the record, and it is removed as the
// record is. Off (the bytes not compared in removeOwned): the files with other bytes are removed.
// The number is brought back for real where the file system gives it back: files are made in the record's folder, each kept while the next is
// made, until one has the record's number. Where none has it in 256, the replacement's stats answer the record's number instead - the state is
// tested either way, on every platform.
function replaceUnderSameId(t, file, owned, bytes) {
  const { dev, ino } = owned;
  replaceFile(file, bytes);
  fs.unlinkSync(file);
  const tried = [];
  let reused = false;
  for (let n = 0; !reused && n < 256; n += 1) {
    const next = `${file}.${n}`;
    fs.writeFileSync(next, bytes);
    const st = fs.lstatSync(next, { bigint: true });
    reused = st.dev === dev && st.ino === ino;
    if (reused) fs.renameSync(next, file); else tried.push(next);
  }
  for (const other of tried) fs.unlinkSync(other);
  if (reused) return 'the file system gave the number again';
  fs.writeFileSync(file, bytes);
  const replacement = fs.lstatSync(file, { bigint: true });
  const { lstatSync, fstatSync } = fs;
  const answered = (st) => (st && st.dev === replacement.dev && st.ino === replacement.ino ? Object.assign(st, { dev, ino }) : st);
  t.mock.method(fs, 'lstatSync', (...args) => answered(lstatSync(...args)));
  t.mock.method(fs, 'fstatSync', (...args) => answered(fstatSync(...args)));
  return 'the number is answered by the stats';
}
for (const [what, bytes] of [
  ['other bytes', Buffer.from('another run\'s record\n')],
  ['one byte of the record changed', Buffer.concat([BYTES.subarray(0, -2), Buffer.from('x\n')])],
]) {
  test(`a file put in the record's place that has the record's file id and ${what} is kept`, (t) => {
    const { file, owned } = made();
    t.diagnostic(replaceUnderSameId(t, file, owned, bytes));
    const st = fs.lstatSync(file, { bigint: true });
    assert.deepEqual([st.dev, st.ino], [owned.dev, owned.ino], 'the replacement answers the record\'s identity');
    const result = store.removeOwned(owned);
    t.mock.restoreAll();
    assert.deepEqual(result, { removed: false, reason: 'ECHANGED' });
    kept(file, bytes, what);
  });
}

test('a file put in the record\'s place that has the record\'s file id and its bytes is removed as the record is', (t) => {
  const { file, owned } = made();
  t.diagnostic(replaceUnderSameId(t, file, owned, BYTES));
  const result = store.removeOwned(owned);
  t.mock.restoreAll();
  assert.deepEqual(result, { removed: true });
  assert.equal(fs.existsSync(file), false);
});

// Size and times a file nobody touched may answer: a network drive answers them from a cache or sets the write time as the file is closed, and
// Linux without statx answers the time of the last change as the time the file was made.
const DRIFTS = [['its size', { size: 0n }], ['the time it was last written', { mtimeNs: 1n }], ['the time it was made', { birthtimeNs: 1n }]];
const drifted = (t, ...changes) => {
  const { lstatSync, fstatSync } = fs;
  const answered = (st) => (st && typeof st.ino === 'bigint' && st.isFile() ? Object.assign(st, ...changes) : st);
  t.mock.method(fs, 'lstatSync', (...args) => answered(lstatSync(...args)));
  return { descriptors: () => t.mock.method(fs, 'fstatSync', (...args) => answered(fstatSync(...args))) };
};
for (const [what, change] of DRIFTS) {
  // Off (a size or time compared in notTheFile for a file that has an id): the run's own record is left, and said to be another's.
  test(`a finished record nobody touched that answers another value for ${what} is removed; where files have no id it is kept`, (t) => {
    const { file, owned } = made();
    drifted(t, change).descriptors();
    assert.deepEqual(store.removeOwned(owned), { removed: true });
    t.mock.restoreAll();
    assert.equal(fs.existsSync(file), false);

    const again = made();
    drifted(t, change, { ino: 0n }).descriptors();
    assert.equal(store.removeOwned({ ...again.owned, ino: 0n }).removed, false);
    t.mock.restoreAll();
    kept(again.file, BYTES, 'where files have no id');
  });

  // The name answers from the cache, the descriptor does not. Off (as above): the create stops, its record stuck.
  test(`a record that could not be written is removed though its name answers another value for ${what}, and the create goes on`, (t) => {
    const file = store.recordPath('page-create', RECORD.request);
    drifted(t, change);
    t.mock.method(fs, 'fsyncSync', failing('EIO'));
    const result = store.createRecord(file, RECORD);
    t.mock.restoreAll();
    assert.deepEqual(result, { state: 'unrecorded', reason: 'EIO' });
    assert.equal(fs.existsSync(file), false);
  });
}

test('the record changed where it is - its length kept or not - is kept', () => {
  for (const [what, bytes] of [['one byte changed', Buffer.concat([BYTES.subarray(0, -2), Buffer.from('x\n')])], ['written over', '{}\n']]) {
    const { file, owned } = made();
    fs.writeFileSync(file, bytes);
    assert.equal(fs.lstatSync(file, { bigint: true }).ino, owned.ino, `${what}: the same file`);
    assert.deepEqual(store.removeOwned(owned), { removed: false, reason: 'ECHANGED' }, what);
    kept(file, bytes, what);
    fs.rmSync(file);
  }
});

test('a record with a second name is kept under both', () => {
  const { file, owned } = made();
  const other = path.join(path.dirname(path.dirname(file)), 'second-name.json');
  fs.linkSync(file, other);
  assert.deepEqual(store.removeOwned(owned), { removed: false, reason: 'EREPLACED' });
  kept(file, BYTES, 'the record');
  kept(other, BYTES, 'its other name');
});

test('a link put at the record\'s name is kept, and so is what it points to', () => {
  const { file, owned } = made();
  const target = path.join(path.dirname(path.dirname(file)), 'elsewhere.json');
  fs.writeFileSync(target, BYTES);
  fs.unlinkSync(file);
  // A file symbolic link needs a privilege Windows does not give every user; a junction (a directory reparse point) needs none.
  try {
    fs.symlinkSync(target, file, 'file');
  } catch (e) {
    if (process.platform !== 'win32' || e.code !== 'EPERM') throw e;
    fs.mkdirSync(`${target}.d`);
    fs.symlinkSync(`${target}.d`, file, 'junction');
  }
  assert.deepEqual(store.removeOwned(owned), { removed: false, reason: 'EREPLACED' });
  assert.equal(fs.lstatSync(file).isSymbolicLink(), true, 'the link is kept');
  kept(target, BYTES, 'what it points to');
});

test('a name that answers this run\'s file id but is a link, or no plain file, is kept: the file id alone does not make it the record', (t) => {
  const { file, owned } = made();
  const lstatSync = fs.lstatSync;
  // A reparse point, or a file system that reports a link with its target's identity: the stat names this run's file and the same link count.
  for (const [what, shape] of [['a link', { isSymbolicLink: () => true }], ['not a plain file', { isFile: () => false }]]) {
    t.mock.method(fs, 'lstatSync', (p, o) => (p === file ? Object.assign(lstatSync(p, o), shape) : lstatSync(p, o)));
    assert.deepEqual(store.removeOwned(owned), { removed: false, reason: 'EREPLACED' }, what);
    t.mock.restoreAll();
    kept(file, BYTES, what);
  }
  assert.deepEqual(store.removeOwned(owned), { removed: true }, 'the same file, read as a plain file: removed');
});

test('a file whose identity cannot be read, or that names no one file, is never taken for this run\'s record', (t) => {
  const { file, owned } = made();
  // As handed in: no identity, an identity that is not bigint, or another file's.
  for (const [what, bad, reason] of [['none', { file, bytes: BYTES }, 'EIDENTITY'], ['numbers', { ...owned, dev: Number(owned.dev), ino: Number(owned.ino) }, 'EIDENTITY'], ['file id 0', { ...owned, ino: 0n }, 'EREPLACED']]) {
    assert.deepEqual(store.removeOwned(bad), { removed: false, reason }, what);
    kept(file, BYTES, what);
  }
  // As the name answers it: a stat that throws, that is not bigint, or that answers file id 0.
  const lstatSync = fs.lstatSync;
  for (const [what, answer, reason] of [
    ['a stat that throws', () => { throw Object.assign(new Error('EIO: injected'), { code: 'EIO' }); }, 'EIO'],
    ['a stat that is not bigint', (p) => lstatSync(p), 'EIDENTITY'],
    ['a stat of file id 0', (p, o) => Object.assign(lstatSync(p, o), { ino: 0n }), 'EREPLACED'],
  ]) {
    t.mock.method(fs, 'lstatSync', (p, o) => (p === file ? answer(p, o) : lstatSync(p, o)));
    assert.deepEqual(store.removeOwned(owned), { removed: false, reason }, what);
    t.mock.restoreAll();
    kept(file, BYTES, what);
  }
  assert.deepEqual(store.removeOwned(owned), { removed: true }, 'the same file, unchanged: removed');
});

// Another file with the same bytes beside the record, alive for the whole test: its own identity, never the record's.
const twin = (file) => {
  const other = path.join(path.dirname(path.dirname(file)), `twin-${path.basename(file)}`);
  fs.writeFileSync(other, BYTES);
  return { other, ino: fs.lstatSync(other, { bigint: true }).ino };
};

test('a descriptor the record\'s name opens onto another file is refused before it is read, while the name itself still answers the record', (t) => {
  const { file, owned } = made();
  const { other, ino } = twin(file);
  const openSync = fs.openSync;
  const closeSync = fs.closeSync;
  const readFileSync = fs.readFileSync;
  const opened = [];
  const closed = [];
  const read = [];
  t.mock.method(fs, 'openSync', (p, flags, ...rest) => {
    if (p !== file || flags !== 'r') return openSync(p, flags, ...rest);
    const fd = openSync(other, 'r');
    opened.push(fd);
    return fd;
  });
  t.mock.method(fs, 'closeSync', (fd) => { closed.push(fd); return closeSync(fd); });
  t.mock.method(fs, 'readFileSync', (p, ...rest) => { read.push(p); return readFileSync(p, ...rest); });
  const result = store.removeOwned(owned);
  t.mock.restoreAll();
  assert.deepEqual(result, { removed: false, reason: 'EREPLACED' });
  assert.equal(opened.length, 1, 'the name was opened once, onto the other file');
  assert.deepEqual(closed, opened, 'and that descriptor was closed');
  assert.deepEqual(read.filter((p) => p === opened[0]), [], 'and never read as the record');
  kept(file, BYTES, 'the record');
  kept(other, BYTES, 'the other file');
  assert.equal(fs.lstatSync(other, { bigint: true }).ino, ino, 'the other file is the same file');
  process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR = makeTempDir('intent-store-');
  const control = made();
  assert.deepEqual(store.removeOwned(control.owned), { removed: true }, 'an unchanged record: removed');
});

test('a name that holds another file once the record was read and closed is refused at the last check, and that file is left', (t) => {
  const { file, owned } = made();
  const { other, ino } = twin(file);
  const openSync = fs.openSync;
  const closeSync = fs.closeSync;
  let target = null;
  t.mock.method(fs, 'openSync', (p, flags, ...rest) => {
    const fd = openSync(p, flags, ...rest);
    if (p === file && flags === 'r') target = fd;
    return fd;
  });
  // The swap waits for the real close: older Windows file layers refuse to reuse the name of a file that is still open.
  t.mock.method(fs, 'closeSync', (fd) => {
    closeSync(fd);
    if (fd === target) { target = null; fs.renameSync(other, file); }
  });
  const result = store.removeOwned(owned);
  t.mock.restoreAll();
  assert.deepEqual(result, { removed: false, reason: 'EREPLACED' });
  kept(file, BYTES, 'the file that took the name');
  assert.equal(fs.lstatSync(file, { bigint: true }).ino, ino, 'it is that file, not removed');
  process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR = makeTempDir('intent-store-');
  const control = made();
  assert.deepEqual(store.removeOwned(control.owned), { removed: true }, 'an unchanged record: removed');
});

for (const [what, answer] of [
  ['throws', () => { throw Object.assign(new Error('EIO: injected'), { code: 'EIO' }); }],
  ['is missing', () => undefined],
  ['is not bigint', (st) => Object.assign(st, { dev: Number(st.dev), ino: Number(st.ino) })],
]) {
  test(`a record whose identity, read as it is opened, ${what} is not written and stops the create: no run can tell that file from another`, (t) => {
    const file = store.recordPath('page-create', RECORD.request);
    onRecordStats(t, (st, options) => (options && options.bigint ? answer(st) : st));
    const result = store.createRecord(file, RECORD);
    t.mock.restoreAll();
    assert.deepEqual(result, { state: 'stuck', reason: 'it could not be written (EIDENTITY) and could not be removed (EIDENTITY)' });
    kept(file, '', 'the empty file it opened');
  });
}

// Some network drives answer file id 0 for every file. A create keeps its record there as anywhere, and tells its file from another by the rest.
// Off (a file id of 0 taken for no identity): the create stops with its record stuck.
test('where every file has file id 0 the record is made and removed, and a file put in its place is kept', (t) => {
  const { lstatSync, fstatSync } = fs;
  const none = (st) => (st && typeof st.ino === 'bigint' ? Object.assign(st, { ino: 0n }) : st);
  t.mock.method(fs, 'lstatSync', (...args) => none(lstatSync(...args)));
  t.mock.method(fs, 'fstatSync', (...args) => none(fstatSync(...args)));
  const first = made();
  assert.equal(first.owned.ino, 0n);
  assert.deepEqual(store.removeOwned(first.owned), { removed: true });
  assert.equal(fs.existsSync(first.file), false);
  for (const [what, bytes] of [['the same bytes', BYTES], ['other bytes', 'another run\'s record\n']]) {
    const { file, owned } = made();
    replaceFile(file, bytes);
    assert.equal(store.removeOwned(owned).removed, false, what);
    kept(file, bytes, what);
    fs.unlinkSync(file);
  }
});

// Off (the record closed before it is looked at, and only its number compared): on Linux the other file has that number, and is removed.
test('a record cut short whose name now holds another file keeps that file and stops the create', (t) => {
  const file = store.recordPath('page-create', RECORD.request);
  // The other file takes the name while the store still holds its own open, whose name is moved away: Windows refuses to reuse the name of a
  // file that is removed and still open.
  t.mock.method(fs, 'fsyncSync', () => {
    fs.renameSync(file, `${file}.moved`);
    fs.writeFileSync(file, 'another run\'s record\n');
    throw Object.assign(new Error('EIO: injected'), { code: 'EIO' });
  });
  const result = store.createRecord(file, RECORD);
  t.mock.restoreAll();
  assert.deepEqual(result, { state: 'stuck', reason: 'it could not be written (EIO) and could not be removed (EREPLACED)' });
  kept(file, 'another run\'s record\n', 'the other file');
});

test('the record\'s folder is the user\'s alone, and so is the record', () => {
  const file = store.recordPath('page-create', RECORD.request);
  const { store: kept } = store.openStore(file);
  kept.create(RECORD);
  if (process.platform === 'win32') {
    // The folder's access list names only the user (and the system accounts that own every profile), never a group of other users.
    const listed = require('node:child_process').spawnSync('icacls', [path.dirname(file)], { encoding: 'utf8' }).stdout;
    assert.doesNotMatch(listed, /Everyone|BUILTIN\\Users|Authenticated Users/i, listed);
    assert.doesNotMatch(listed, /\(I\)/, `nothing inherited: ${listed}`);
  } else {
    assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  }
});

// Each lock-down starts system programs on Windows, a second or more on a slow machine. Off (the folder locked down again for the file in
// openStore create): the count doubles.
test('a record makes its folder private once, whatever the platform takes for it', (t) => {
  const file = store.recordPath('page-create', RECORD.request);
  if (process.platform === 'win32') {
    const { spawnResultSync } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'process-runner.js'));
    const programs = [];
    const run = (name, ...rest) => { programs.push(name); return spawnResultSync(name, ...rest); };
    const helper = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'windows-access-helper.js'));
    try {
      assert.equal(store.createRecord(file, RECORD, { run, helper }).state, 'created');
    } finally {
      helper.end();
    }
    assert.deepEqual([programs.filter((p) => p === 'whoami').length, programs.filter((p) => p === 'icacls').length], [1, 1], programs.join());
  } else {
    const { fchmodSync } = fs;
    const modes = [];
    t.mock.method(fs, 'fchmodSync', (fd, mode) => { modes.push(mode); return fchmodSync(fd, mode); });
    assert.equal(store.createRecord(file, RECORD).state, 'created');
    assert.deepEqual(modes, [0o700, 0o600], 'the folder, then the file in it');
  }
});

test('the records are not telemetry: the telemetry code never names their folders, and the store never loads it', () => {
  const lib = path.join(PLUGIN_ROOT, 'scripts', 'lib', 'telemetry');
  const files = fs.readdirSync(lib, { recursive: true }).filter((name) => name.endsWith('.js'));
  assert.ok(files.length > 0);
  for (const name of files) assert.doesNotMatch(fs.readFileSync(path.join(lib, name), 'utf8'), /page-create|create-intent-store/, name);
  const source = fs.readFileSync(path.join(PLUGIN_ROOT, 'scripts', 'host', 'create-intent-store.js'), 'utf8');
  assert.doesNotMatch(source, /require\([^)]*telemetry/);
});

test('every stop names the record and leaves clearing it to the user, claiming the record is there only when it was seen', () => {
  assert.equal(store.checkBeforeClearing('/home/maker/r.json', 'present'), 'The record of the earlier run is /home/maker/r.json. Check the environment before clearing this record.');
  assert.equal(store.checkBeforeClearing('/home/maker/r.json', 'unconfirmed'), 'The expected record path is /home/maker/r.json. Check the environment before clearing this record.');
  // The state is always given: a stop that does not say what it saw must not fall back to claiming a record.
  for (const known of [undefined, true, 'absent']) assert.throws(() => store.checkBeforeClearing('/home/maker/r.json', known), TypeError, String(known));
});
