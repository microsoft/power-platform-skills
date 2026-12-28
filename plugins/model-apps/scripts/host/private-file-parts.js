'use strict';
// A private file whose content comes in PARTS (host/private-folder.js makes the folder private and checks the file; this writes it as the parts come and gives it its name once it is whole).
// A data fix's result is written this way (host/node/ports/operations.js): it names every row of its plan. Its batch journal, whose records come one at a time over the run, is made and added to here too
// (appendPrivateFile), and read back a line at a time (readLinesFile).
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { StringDecoder } = require('node:string_decoder');
const { lockDownFolder, privateError, writeExclusive } = require('./private-folder.js');

// Every byte to the descriptor: one write may take only some of them.
function writeWhole(fsx, fd, bytes) {
  for (let written = 0; written < bytes.length;) written += fsx.writeSync(fd, bytes, written, bytes.length - written);
}

// The parts, written as they come, as the bytes of the text they join to. A text part that ends in the first half of a character outside the basic plane (U+D800-U+DBFF, whose second half is the
// next part's first unit) is not encoded on its own, which would write a replacement character for each half: that half is kept for the part that follows. A half that nothing follows is written
// as one write of the whole text would write it.
const endsInFirstHalf = (text) => text.length > 0 && text.charCodeAt(text.length - 1) >= 0xd800 && text.charCodeAt(text.length - 1) <= 0xdbff;
function writeParts(fsx, fd, parts) {
  let kept = '';
  for (const part of parts) {
    if (typeof part !== 'string') {
      if (kept) writeWhole(fsx, fd, Buffer.from(kept, 'utf8'));
      kept = '';
      writeWhole(fsx, fd, part);
      continue;
    }
    let text = kept + part;
    kept = endsInFirstHalf(text) ? text.slice(-1) : '';
    if (kept) text = text.slice(0, -1);
    if (text) writeWhole(fsx, fd, Buffer.from(text, 'utf8'));
  }
  if (kept) writeWhole(fsx, fd, Buffer.from(kept, 'utf8'));
}

// What giving a file a second name answers where it cannot be done at all: a file system with no hard links (FAT, exFAT, some network shares), or two names that are not on one volume.
// https://man7.org/linux/man-pages/man2/link.2.html - https://learn.microsoft.com/windows/win32/api/winbase/nf-winbase-createhardlinka
const NO_SECOND_NAME = new Set(['EPERM', 'ENOSYS', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'EMLINK']);

/**
 * createPrivateFile for a content that comes in PARTS (an iterable of strings, or of Buffers), each written as it comes, so a large file is never encoded whole: a data fix's result names every row of
 * its plan. Returns the file's path. The file's bytes are those of the text the parts join to.
 *
 * The parts go to an UNFINISHED file, `<name>.<12 random hex digits>.partial`, created exclusively and checked like any private file before its first byte. Once every part is written and on the disk
 * (fsync) the file is given its name by a LINK - a second name for the same file - and the unfinished name is removed. A link never replaces: a file that is at the name by then, whoever made it and
 * whenever, is refused with the code an exclusive create answers (EEXIST), as it was when the file was created under its name. So a file with that name is always the whole content, and never somebody
 * else's overwritten. A process stopped part-way leaves the unfinished file, which nothing reads and whose name no later attempt uses; an attempt that fails - parts that throw, a publication the file
 * system refuses - removes its own. Where the file system cannot give a file a second name (NO_SECOND_NAME), the file is made as createPrivateFile makes it: created exclusively under its name and
 * written in one go, from the unfinished file - whole content in memory once, as before there were parts, and a file of that name only while it is being written, as before.
 * @param {string} dir - a folder the caller has just made
 * @param {string} name - a plain file name
 * @param {Iterable<string|Buffer>} parts
 * @param {object} [deps] - test seams: see lockDownFolder
 */
function createPrivateFileInParts(dir, name, parts, deps = {}) {
  if (typeof name !== 'string' || !/^[^\\/\u0000]+$/.test(name) || name === '.' || name === '..') throw privateError('the file name is not a plain file name');
  const fsx = deps.fs || fs;
  const folder = lockDownFolder(dir, deps);
  const file = path.join(folder.dir, name);
  return publishParts(fsx, folder, file, parts);
}

// createPrivateFileInParts once the folder is locked down.
function publishParts(fsx, folder, file, parts) {
  // Refused before anything is written, which spares the work; the link below is what cannot be raced.
  let taken = true;
  try {
    fsx.lstatSync(file);
  } catch (error) {
    if (!error || error.code !== 'ENOENT') throw error;
    taken = false;
  }
  if (taken) throw Object.assign(new Error(`EEXIST: file already exists, open '${file}'`), { code: 'EEXIST', syscall: 'open', path: file });
  const partial = `${file}.${crypto.randomBytes(6).toString('hex')}.partial`;
  try {
    const fd = fsx.openSync(partial, 'wx', 0o600);
    try {
      folder.verifyFile(partial, fd);
      writeParts(fsx, fd, parts);
      fsx.fsyncSync(fd);
    } finally {
      fsx.closeSync(fd);
    }
    try {
      fsx.linkSync(partial, file);
    } catch (error) {
      if (!error || !NO_SECOND_NAME.has(error.code)) throw error;
      writeExclusive(fsx, folder, file, fsx.readFileSync(partial));
    }
  } finally {
    // The unfinished name goes however this ended: after the link the content has its name, and after a failure nothing of this attempt is to stay.
    try {
      fsx.rmSync(partial, { force: true });
    } catch {
      // It is in the private folder, holds part of the content at most, and has a name nothing reads.
    }
  }
  return file;
}

// The identity a file is bound to: its device and file number, read as bigints (a file number on NTFS or ReFS can pass 2^53).
const identityOf = (stat) => `${stat.dev}:${stat.ino}`;

/**
 * Appends `text` to `file`, a data fix's batch journal (engine/data/fix-batch-log.js), and has it on the disk (fsync) before it returns: the journal records each batch's intent this way BEFORE the
 * batch is sent, so the record must survive the process being killed the moment this returns.
 *
 * The FIRST append to a file (one `deps.made` holds no identity for) makes it: its folder is locked down (host/private-folder.js lockDownFolder), the file is created exclusively in it (a name that is
 * there already is an EEXIST, whoever made it), checked like any private file before its first byte, and its identity - device and file number - is kept in `deps.made`. Every LATER append opens the
 * name again and writes only if what is open is that same file: a plain file with that identity and one name only (no second name made for it since), and on POSIX still 0600 and the current user's.
 * Anything else - the file replaced, a link or reparse point (a Windows junction or symbolic link) put at its name or in its folder's place, a second name given to it - is refused before a byte is
 * written. On POSIX the open itself refuses a link at the name (O_NOFOLLOW); Windows has no such flag, so a link at the name is refused by a look at the name first (lstat), and a link put there
 * after that look is caught by the identity, which is read from what was opened. On Windows the file's access list is read back only when it is made (each read starts a program); the identity binds
 * every later append to that file, whose list only its owner can change.
 * See: https://man7.org/linux/man-pages/man2/open.2.html (O_APPEND, O_NOFOLLOW) - https://man7.org/linux/man-pages/man2/fsync.2.html -
 * https://learn.microsoft.com/windows/win32/api/fileapi/ns-fileapi-by_handle_file_information (the volume serial number and file index Node reports as dev and ino)
 * @param {string} file
 * @param {string} text
 * @param {object} deps - `made`: a Map this keeps each made file's identity in, by its resolved path (host/node/ports/operations.js holds one per port); test seams: those of lockDownFolder
 */
function appendPrivateFile(file, text, deps) {
  const fsx = deps.fs || fs;
  const key = path.resolve(file);
  const bytes = Buffer.from(text, 'utf8');
  if (!deps.made.has(key)) {
    const folder = lockDownFolder(path.dirname(file), deps);
    const target = path.join(folder.dir, path.basename(file));
    const fd = fsx.openSync(target, 'wx', 0o600);
    try {
      folder.verifyFile(target, fd, true);
      deps.made.set(key, identityOf(fsx.fstatSync(fd, { bigint: true })));
      writeWhole(fsx, fd, bytes);
      fsx.fsyncSync(fd);
    } finally {
      fsx.closeSync(fd);
    }
    return;
  }
  const { O_WRONLY, O_APPEND, O_NOFOLLOW } = fsx.constants;
  const noFollow = Number.isInteger(O_NOFOLLOW) ? O_NOFOLLOW : 0;
  if (!noFollow && !fsx.lstatSync(key).isFile()) throw privateError('the file to append to is not a plain file');
  const fd = fsx.openSync(key, O_WRONLY | O_APPEND | noFollow);
  try {
    const stat = fsx.fstatSync(fd, { bigint: true });
    if (!stat.isFile()) throw privateError('the file to append to is not a plain file');
    if (identityOf(stat) !== deps.made.get(key)) throw privateError('the file to append to is not the file that was made');
    if (stat.nlink !== 1n) throw privateError('the file has another name');
    if (noFollow) {
      if ((Number(stat.mode) & 0o7777) !== 0o600) throw privateError("the file's permissions are not 0600");
      const getuid = Object.prototype.hasOwnProperty.call(deps, 'getuid') ? deps.getuid : process.getuid;
      const uid = typeof getuid === 'function' ? getuid() : undefined;
      if (Number(stat.uid) !== uid) throw privateError("the file is not the current user's");
    }
    writeWhole(fsx, fd, bytes);
    fsx.fsyncSync(fd);
  } finally {
    fsx.closeSync(fd);
  }
}

/**
 * Calls `onLine` with each whole line of `file` (UTF-8, `\n` ends a line), in order, reading a chunk at a time so the file is never held whole: a data fix's batch journal names every row of its
 * plan. Stops when `onLine` answers false. A last line with no line end - a record a stopped process left part-written - is not given. The file must be a plain file, never opened through a link
 * where the system can refuse one (O_NOFOLLOW); on Windows a link at the name is refused by a look at it first. Answers true when every byte of the file was in a line given, false when a last
 * line with no line end was left out (a reader of a file written whole - a result - refuses it: only a journal's last record may be cut short), and nothing when `onLine` stopped the read.
 * @param {string} file
 * @param {(line: string) => (boolean|void)} onLine
 * @param {object} [deps] - test seams: `fs`, `chunk` (bytes per read)
 * @returns {boolean|undefined}
 */
function readLinesFile(file, onLine, deps = {}) {
  const fsx = deps.fs || fs;
  const { O_RDONLY, O_NOFOLLOW } = fsx.constants;
  const noFollow = Number.isInteger(O_NOFOLLOW) ? O_NOFOLLOW : 0;
  if (!noFollow && !fsx.lstatSync(file).isFile()) throw privateError('the file to read is not a plain file');
  const fd = fsx.openSync(file, O_RDONLY | noFollow);
  try {
    if (!fsx.fstatSync(fd).isFile()) throw privateError('the file to read is not a plain file');
    // A character split across two chunks is joined by the decoder, which keeps its first bytes for the next chunk.
    const decoder = new StringDecoder('utf8');
    const buffer = Buffer.alloc(deps.chunk || 64 * 1024);
    let carried = '';
    for (;;) {
      const read = fsx.readSync(fd, buffer, 0, buffer.length, null);
      if (read === 0) return carried === '' && decoder.end() === '';
      const text = carried + decoder.write(buffer.subarray(0, read));
      let start = 0;
      // Only the new text is searched for a line end: `carried` holds none.
      for (let end = text.indexOf('\n', carried.length); end !== -1; end = text.indexOf('\n', start)) {
        if (onLine(text.slice(start, end)) === false) return undefined;
        start = end + 1;
      }
      carried = text.slice(start);
    }
  } finally {
    fsx.closeSync(fd);
  }
}
module.exports = { appendPrivateFile, createPrivateFileInParts, readLinesFile, writeWhole };
