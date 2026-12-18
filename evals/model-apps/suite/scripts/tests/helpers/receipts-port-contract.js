'use strict';
// The contract of the `receipts` port: the file operations of the configuration create receipt's quarantine protocol
// (engine/features/configuration/configuration-create-state.js) that the `files` port does not offer. It is written once and run
// against every implementation — the Node one (scripts/host/node/ports/receipts.js) and an in-memory one (helpers/memory-receipts.js).
//
// Only what the receipt branches on is asserted: a hard link that never replaces a taken name (EEXIST) and that two names then share
// one identity (`dev`, `ino`, `nlink` 2n), an atomic replace or a delete that takes a name out of it, an exclusive copy (both keep the
// file's bytes as they are), an fsync that
// fails on a missing name, the plain-file check that takes an absent name and refuses a folder or a second name, a probe that reads a
// plain file, a snapshot invalidation that answers `ok`, and a staged name beside the file. Error messages are each host's own.
//
// `make()` answers `{ files, receipts, root }`: a `files` port, the `receipts` port over the same files, and an empty folder of their own.
const assert = require('node:assert/strict');

const codeOf = (fn) => {
  try {
    fn();
  } catch (e) {
    return e && e.code;
  }
  return 'no error';
};

function receiptsContract(test, label, make) {
  test(`${label}: a link never replaces a name, and the two names share one identity until one is replaced or deleted`, () => {
    const { files, receipts, root } = make();
    const a = files.join(root, 'a.json');
    const b = files.join(root, 'b.json');
    const c = files.join(root, 'c.json');
    files.writeAtomic(a, 'one');
    files.writeAtomic(c, 'taken');
    const alone = receipts.identity(a);
    assert.equal(alone.isFile(), true);
    assert.equal(alone.nlink, 1n);
    assert.notEqual(alone.ino, 0n);

    assert.equal(codeOf(() => receipts.link(a, c)), 'EEXIST');
    assert.equal(files.readText(c), 'taken');

    receipts.link(a, b);
    const [x, y] = [receipts.identity(a), receipts.identity(b)];
    assert.equal(x.nlink, 2n);
    assert.equal(y.nlink, 2n);
    assert.equal(x.dev, y.dev);
    assert.equal(x.ino, y.ino);
    assert.equal(files.readText(b), 'one');
    assert.notEqual(receipts.identity(c).ino, x.ino);

    files.writeAtomic(b, 'two');
    assert.equal(receipts.identity(a).nlink, 1n);
    assert.equal(files.readText(a), 'one');

    receipts.link(a, files.join(root, 'd.json'));
    receipts.unlinkRetry(files.join(root, 'd.json'));
    assert.equal(receipts.identity(a).nlink, 1n);
    assert.equal(codeOf(() => receipts.identity(files.join(root, 'd.json'))), 'ENOENT');
  });

  test(`${label}: an exclusive copy refuses a taken name; fsync answers for a file and fails on a missing one`, () => {
    const { files, receipts, root } = make();
    const a = files.join(root, 'a.json');
    const b = files.join(root, 'b.json');
    files.writeAtomic(a, 'one');
    receipts.copyExclusive(a, b);
    assert.equal(files.readText(b), 'one');
    assert.equal(receipts.identity(b).nlink, 1n);
    assert.equal(codeOf(() => receipts.copyExclusive(a, b)), 'EEXIST');
    receipts.fsync(b);
    assert.equal(codeOf(() => receipts.fsync(files.join(root, 'missing.json'))), 'ENOENT');
  });

  // A copy or a link carries the file's bytes as they are, not as text: a byte that is not UTF-8 survives both.
  test(`${label}: an exclusive copy and a link keep bytes that are not UTF-8`, () => {
    const { files, receipts, root } = make();
    const a = files.join(root, 'a.bin');
    const bytes = Uint8Array.from([0xff, 0xfe, 0x00, 0x80, 0x81, 0xfe, 0xff]);
    files.writeAtomic(a, bytes);
    receipts.copyExclusive(a, files.join(root, 'copy.bin'));
    receipts.link(a, files.join(root, 'link.bin'));
    assert.deepEqual([...files.readBytes(files.join(root, 'copy.bin'))], [...bytes]);
    assert.deepEqual([...files.readBytes(files.join(root, 'link.bin'))], [...bytes]);
  });

  test(`${label}: the plain-file check takes an absent name or a plain file and refuses a folder or a second name`, () => {
    const { files, receipts, root } = make();
    const a = files.join(root, 'a.json');
    receipts.assertPlainFile(a);
    files.writeAtomic(a, 'one');
    receipts.assertPlainFile(a);
    assert.equal(receipts.probe(a), true);
    assert.notEqual(codeOf(() => receipts.probe(files.join(root, 'missing.json'))), 'no error');
    const folder = files.join(root, 'folder');
    files.safeDir(folder, { create: true });
    assert.notEqual(codeOf(() => receipts.assertPlainFile(folder)), 'no error');
    receipts.link(a, files.join(root, 'b.json'));
    assert.notEqual(codeOf(() => receipts.assertPlainFile(a)), 'no error');
  });

  test(`${label}: a staged name sits beside its file; invalidating a workspace with no snapshot answers ok`, () => {
    const { files, receipts, root } = make();
    const a = files.join(root, 'a.json');
    const staged = receipts.stagedName(a);
    assert.ok(staged.startsWith(`${a}.`) && staged.endsWith('.tmp'), staged);
    assert.notEqual(receipts.stagedName(a), staged);
    assert.equal(receipts.invalidateSnapshot(root).ok, true);
  });
}

module.exports = { receiptsContract };
