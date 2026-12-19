'use strict';
// The Node half of the `files.createNew(file, text)` port member (scripts/host/node/state-files.js and host/managed-fragments.js; the
// managed download's fragments file, engine/managed/managed-fragments.js, is what calls it): make `file` with an EXCLUSIVE create and
// write `text` into it, never over anything that holds the name. It answers
//   'taken'          the name holds something (a file, a folder, a link, a dangling link): nothing there is touched;
//   'moved'          the file was made, but the name no longer holds what was opened (a link put there between the look and the open),
//                    so nothing was written to it;
//   { partial: e }   the file was made but writing it failed (it is the caller's own, half-written);
//   null             made and written.
// Any other failure to make it (the look or the open), and a write failure already tagged `managed-fragments-unwritable`, is thrown
// as it is, for the caller to word or let through.
//
// WHY the lstat before and the identity check after the open: on Windows an exclusive create (CREATE_NEW) FOLLOWS a symbolic link
// whose target does not exist and creates the target, where POSIX O_EXCL refuses any link. So a name holding anything, a dangling
// link included, is passed over first; and a link put there between that look and the open (it would have to guess the random name)
// is caught by comparing what was opened with what the name holds, before a byte is written.
//
// `fs` is the module object and each member is looked up AT CALL (tests replace `fs.openSync`, ... with `t.mock.method`); `redact` is
// the output guard every guarded writer writes through (host/output-redaction.js redactFileData), handed in by the caller, so the
// caller decides when it was taken. The calls and their order are the ones host/managed-fragments.js made before it moved:
// lstat, open 'wx', fstat (bigint), lstat (bigint), write, fsync, close.
function createExclusiveFile(fs, file, text, redact) {
  try {
    fs.lstatSync(file);
    return 'taken';
  } catch (e) {
    if (!e || e.code !== 'ENOENT') throw e;
  }
  let fd;
  try {
    fd = fs.openSync(file, 'wx');
  } catch (e) {
    if (e && e.code === 'EEXIST') return 'taken';
    throw e;
  }
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    const named = fs.lstatSync(file, { bigint: true });
    // ino only: on Windows lstat reports dev 0 while fstat reports the volume serial, and both names are in one folder (one volume).
    // Answered from inside the `try`, so the `finally` closes the descriptor before the caller words the refusal.
    if (!named.isFile() || named.ino !== opened.ino) return 'moved';
    // Written raw through its descriptor, so the output guard is applied here (a declaration holds no token, but every guarded
    // writer, host/safe-fs.js writeFileSafe included, writes through it).
    fs.writeFileSync(fd, redact(text));
    fs.fsyncSync(fd);
  } catch (e) {
    // A failure the caller has already worded (the managed-fragments-unwritable refusal a write may raise) keeps its identity and its
    // words; `code` is read here, once and before the close, as the writer read it before it moved.
    if (e && e.code === 'managed-fragments-unwritable') throw e;
    return { partial: e };
  } finally {
    try { fs.closeSync(fd); } catch { /* the write's own outcome is what is reported */ }
  }
  return null;
}

module.exports = { createExclusiveFile };
