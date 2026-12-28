'use strict';
// What becomes of a file that was just made, exclusively and still empty, when the check of its access list had no answer in time (host/private-folder.js verifyFile). It is taken away again: running
// the command again is what helps then, and an empty file of that name would be read as the record it was to be, or stand in its way. Only the very file that is open goes - the same device and file
// number, one name, no byte. (A file whose list was READ and is wrong never comes here: it stays as it is, empty.) Loaded only then.
const path = require('node:path');

/** Removes `file`, open as `fd`, and answers `error` - with `left`, the file's name, when it could not be removed. */
function takenBack(error, fsx, file, fd) {
  try {
    const [at, opened] = [fsx.lstatSync(file, { bigint: true }), fsx.fstatSync(fd, { bigint: true })];
    if (!at.isFile() || at.dev !== opened.dev || at.ino !== opened.ino || at.nlink !== 1n || at.size !== 0n) throw new Error('not the file that was made');
    fsx.unlinkSync(file);
  } catch {
    error.left = path.basename(file);
  }
  return error;
}

module.exports = { takenBack };
