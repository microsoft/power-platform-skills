'use strict';
// The contract of the two ports the workspace-state modules take (scripts/lib/state/*.js): `files` and `locks`. It is written once and
// run against every implementation — the Node adapters (scripts/host/node/state-files.js, state-locks.js) and an in-memory one
// (helpers/memory-state-ports.js) — so a host that keeps these records elsewhere can prove its object behaves as the modules rely on.
//
// Only what the modules branch on is asserted: a missing name is an error whose `code` is 'ENOENT' (they read "no record" from it), an
// exclusive write over a taken name is an error whose `reason` is 'exists' and leaves the name as it was (page-turn-store binds a turn
// at most once from it), an atomic write replaces the whole text, and a record's lock has one holder at a time. Error messages, the
// errors' other fields and path spellings are each host's own and are not compared.
//
// `make()` answers `{ files, locks, root }`: fresh ports and a folder of their own that exists and is empty.
const assert = require('node:assert/strict');

const codeOf = (fn) => {
  try {
    fn();
  } catch (e) {
    return e && e.code;
  }
  return 'no error';
};

function stateFilesContract(test, label, make) {
  test(`${label}: a name that is not there is ENOENT to every read, and to a delete`, () => {
    const { files, root } = make();
    const missing = files.join(root, 'missing.json');
    assert.equal(codeOf(() => files.readText(missing)), 'ENOENT');
    assert.equal(codeOf(() => files.readBytes(missing)), 'ENOENT');
    assert.equal(codeOf(() => files.lstat(missing)), 'ENOENT');
    assert.equal(codeOf(() => files.unlink(missing)), 'ENOENT');
    assert.equal(codeOf(() => files.readdir(files.join(root, 'no-folder'))), 'ENOENT');
  });

  test(`${label}: an atomic write is read back whole, and a second one replaces it`, () => {
    const { files, root } = make();
    const file = files.join(root, 'record.json');
    files.writeAtomic(file, '{"a":1}');
    assert.equal(files.readText(file), '{"a":1}');
    files.writeAtomic(file, '{"b":2}', { retryLock: false });
    assert.equal(files.readText(file), '{"b":2}');
    assert.equal(Buffer.from(files.readBytes(file)).toString('utf8'), '{"b":2}', 'the bytes are the text');
    assert.ok(files.lstat(file).isFile());
    assert.deepEqual(files.readdir(root), ['record.json'], 'nothing else is left beside it');
  });

  test(`${label}: an exclusive write never replaces a taken name: it fails with reason 'exists', the first text stays`, () => {
    const { files, root } = make();
    const file = files.join(root, 'turn.json');
    files.writeSafe(file, 'first\n', { exclusive: true });
    let error = null;
    try { files.writeSafe(file, 'second\n', { exclusive: true }); } catch (e) { error = e; }
    assert.ok(error, 'the second exclusive write fails');
    assert.equal(error.reason, 'exists');
    assert.equal(files.readText(file), 'first\n');
    files.writeSafe(file, 'third\n');
    assert.equal(files.readText(file), 'third\n', 'a plain safe write replaces it');
  });

  test(`${label}: an append adds to the end; a safe remove and a delete take the name away`, () => {
    const { files, root } = make();
    const log = files.join(root, 'build-log.jsonl');
    files.appendSafe(log, 'one\n');
    files.appendSafe(log, 'two\n');
    assert.equal(files.readText(log), 'one\ntwo\n');
    files.removeSafe(log);
    assert.equal(codeOf(() => files.readText(log)), 'ENOENT');
    const other = files.join(root, 'other.json');
    files.writeAtomic(other, 'x');
    files.unlink(other);
    assert.deepEqual(files.readdir(root), []);
  });

  test(`${label}: a folder made twice is one folder, listed by name and by kind`, () => {
    const { files, root } = make();
    const folder = files.join(root, 'a', 'b');
    files.mkdirp(folder);
    files.mkdirp(folder);
    files.writeAtomic(files.join(folder, 'f.json'), '{}');
    assert.deepEqual(files.readdir(files.join(root, 'a')), ['b']);
    const entries = files.readdirEntries(folder).map((e) => [e.name, e.isFile(), e.isDirectory()]);
    assert.deepEqual(entries, [['f.json', true, false]]);
    assert.ok(files.lstat(folder).isDirectory());
  });

  test(`${label}: path math is consistent: a join's dirname and basename are its parts`, () => {
    const { files, root } = make();
    const file = files.join(root, 'sub', 'name.json');
    assert.equal(files.basename(file), 'name.json');
    assert.equal(files.basename(file, '.json'), 'name');
    assert.equal(files.dirname(file), files.join(root, 'sub'));
    assert.equal(files.resolve(file), file, 'a joined path under the root is already resolved');
  });
}

function stateLocksContract(test, label, make) {
  test(`${label}: a record's lock has one holder: a second take fails while it is held, and succeeds once it is released`, () => {
    const { locks, root } = make();
    const owner = { purpose: 'contract' };
    const first = locks.takeRecordLock(root, 'record.json.lock', owner);
    assert.equal(first.ok, true);
    const second = locks.takeRecordLock(root, 'record.json.lock', owner);
    assert.equal(second.ok, false, 'held: refused');
    const another = locks.takeRecordLock(root, 'other.json.lock', owner);
    assert.equal(another.ok, true, 'another record has its own lock');
    locks.release(first);
    const third = locks.takeRecordLock(root, 'record.json.lock', owner);
    assert.equal(third.ok, true, 'released: taken again');
    locks.release(third);
    locks.release(another);
  });

  test(`${label}: a synchronous pause returns`, () => {
    const { locks } = make();
    assert.equal(locks.pauseSync(1), undefined);
  });
}

module.exports = { stateFilesContract, stateLocksContract };
