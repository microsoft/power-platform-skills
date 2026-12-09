'use strict';
// A private file whose content comes in PARTS (host/private-folder.js makes the folder private and checks the file; this writes it as the parts come and gives it its name once it is whole).
// A data fix's result is written this way (host/node/ports/operations.js): it names every row of its plan.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { lockDownFolder, privateError, writeExclusive } = require('./private-folder.js');

// Every byte to the descriptor: one write may take only some of them.
function writeWhole(fsx, fd, bytes) {
  for (let written = 0; written < bytes.length;) written += fsx.writeSync(fd, bytes, written, bytes.length - written);
}

// The parts, written as they come, as the bytes of the text they join to. A text part that ends in the first half of a character outside the basic plane (U+D800–U+DBFF, whose second half is the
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

module.exports = { createPrivateFileInParts };
