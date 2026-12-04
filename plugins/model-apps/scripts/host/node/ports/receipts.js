'use strict';
// The `receipts` key of the Node ports: the file operations of the configuration create receipt's quarantine protocol that the
// `files` key does not offer (engine/features/configuration/configuration-create-state.js says why each is needed). Not composed in
// ports.js, though it reaches nothing ports.js does not: a set's keys are enumerable getters, so every caller that spreads a set
// (host/build-journal.js, host/deployed-baseline.js) would make this port, loading lib/apply-snapshot-store.js at the spread, and a set
// made beside a caller's own `fs` would hand a port that does not read through it. The two bindings that hand it —
// lib/configuration-create-state.js and lib/configuration-create-recovery.js — require this module.
//
// Every node:fs call is looked up on the module object when it runs, so a test that replaces `fs.linkSync` or `fs.openSync` sees its
// replacement. The safe-fs and apply-snapshot-store helpers are taken when the port is made, as the receipt module took them when it
// loaded before its logic moved.
const fs = require('node:fs');

function receiptsPort() {
  const { assertPlainFileTarget, unlinkWithRetry } = require('../../../lib/safe-fs.js');
  const { invalidateSnapshot } = require('../../../lib/apply-snapshot-store.js');
  return Object.freeze({
    // The device and file id with `bigint`: a Windows file id is 64 bits and does not fit a double.
    identity: (file) => fs.lstatSync(file, { bigint: true }),
    // A name in a listing is not evidence: open it, check the OPEN file is still a plain file, and read one byte. Answers false for a
    // file that is not plain once open; an open or read that fails throws.
    probe(file) {
      let fd;
      try {
        fd = fs.openSync(file, 'r');
        if (!fs.fstatSync(fd).isFile()) return false;
        fs.readSync(fd, Buffer.alloc(1), 0, 1, 0);
        return true;
      } finally {
        if (fd !== undefined) try { fs.closeSync(fd); } catch { /* the check already has its answer */ }
      }
    },
    // A hard link fails with EEXIST when the name is taken (NTFS and POSIX alike): the no-replace is the operation itself.
    // See: https://nodejs.org/api/fs.html#fslinksyncexistingpath-newpath
    link: (existing, name) => fs.linkSync(existing, name),
    // Retried as a Windows lock needs (a scanner holds a file it has just seen written).
    unlinkRetry: (file) => unlinkWithRetry(fs, file),
    copyExclusive: (from, to) => fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL),
    fsync(file) {
      const fd = fs.openSync(file, 'r+');
      try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    },
    assertPlainFile: (file) => assertPlainFileTarget(file),
    invalidateSnapshot: (workspaceDir) => invalidateSnapshot(workspaceDir),
    // `<file>.<pid>.<ms>.<random>.tmp`, the shape apply-snapshot-store.js gives the temporary file of an atomic write.
    stagedName: (file) => `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`,
  });
}

module.exports = { receiptsPort };
