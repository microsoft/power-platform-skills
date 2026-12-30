'use strict';
// The record of one `apps.js create` without --unique-name, on this machine: ONE private file that is only ever appended to, held open by the run
// that owns it (host/app-create-record.js says when it is made and what it is for; host/app-create-ledger.js what its lines say).
//
//   <POWER_PLATFORM_SKILLS_CONFIG_DIR, or ~/.power-platform-skills>/model-apps/app-create/<sha256 of the request>.json
//
// One JSON object a line, each with its sequence number (from 1) and a SHA-256 over the line without its own sum, so a line cut short, changed,
// lost or moved is seen. What a line SAYS is engine/features/app/create-reconcile.js's (its kinds and their fields); this file only frames it:
//   {"seq":1,"kind":"open","manifest":{...},"sha256":"<hex>"}
//   {"seq":2,"kind":"settle","key":"app","disposition":"A","sha256":"<hex>"}
// `sha256` is over JSON.stringify of the line's object without it, keys in the order they were written. A line is at most 64 KiB, a record at most
// 4096 lines. Every line is written whole, its size read back, and flushed (fsyncSync) before the write it announces is sent or anything else is
// done; a line that could not be is the end of every later send. A first line that cannot be read makes the record unusable; any later line that
// cannot be read makes it unresolved - it is never read as "nothing more was sent".
//
// THE FOLDER is made the user's alone once per invocation (host/create-intent-store.js privateFolder, the page records' folder rule), and
// the file is checked against it (verifyFile) through the descriptor that made or opened it, before its first byte is written or read. The
// descriptor is held for the whole invocation; Node opens it non-inheritable, so no child process holds it. Before each line, and before the file
// is removed, the name must still be that file (same device and file number, one name): a file put in its place is never written, read or removed.
// While the descriptor is held the system gives its number to no other file. A file system without file numbers (some network drives) answers 0
// for every file: there the size, the times and the content of the two are compared instead (host/create-intent-store.js says why).
//
// OWNERSHIP: two runs of the same command must never act on one record at once, and exclusive creation alone does not stop two later runs from
// both reading it. So a run takes the record's lock before it reads the record or makes it, and keeps it until the record is closed or removed.
// The system frees the lock when the process dies, so a run that was killed never blocks the next; a lock that is held stops the run (there is no
// waiting and no taking over after a time):
//   Windows        <sha256>.lock opened with UV_FS_O_EXLOCK (an exclusive share mode): a second open fails EBUSY
//   macOS / BSD    <sha256>.lock opened with O_EXLOCK | O_NONBLOCK, never through a link: a second open fails EWOULDBLOCK
//   Linux          an abstract-namespace socket named after the record (no file): a second listen fails EADDRINUSE
// The lock's file is made in the record's folder, so the folder is made the user's alone first. Anywhere else there is no lock to take: a first run goes on unrecorded, and a record that is there is not acted on.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { privateFolder, marksOf, notTheFile } = require('./create-intent-store.js');
const { writeWhole } = require('./private-file-parts.js');

const MAX_LINE_BYTES = 64 * 1024;
const MAX_LINES = 4096;
// libuv's flag for an exclusive share mode on Windows (uv.h UV_FS_O_EXLOCK); the BSD open(2) flag of the same name.
const WINDOWS_EXLOCK = 0x10000000;
const BSD_EXLOCK = 0x20;

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const codeOf = (e) => (e && (e.code === 'PRIVATE_FOLDER' ? e.reason : e.code)) || (e && e.message) || String(e);
const failed = (message, code) => Object.assign(new Error(message), { code });

function lineOf(seq, payload) {
  const body = { seq, ...payload };
  return `${JSON.stringify({ ...body, sha256: sha256(JSON.stringify(body)) })}\n`;
}

/**
 * Whether there is a record at `file`, WITHOUT reading it: `{ state: 'absent' }` (ENOENT, or ENOTDIR: a part of the path is a file), `{ state:
 * 'present' }`, or `{ state: 'indeterminate', reason }` - a look that failed any other way proves nothing, so the caller stops.
 */
function lookup(file) {
  try {
    fs.lstatSync(file);
    return { state: 'present' };
  } catch (e) {
    if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return { state: 'absent' };
    return { state: 'indeterminate', reason: codeOf(e) };
  }
}

/** Takes the record's lock: `{ release }`, `{ contended: true }`, or `{ unavailable: reason }`. */
async function takeOwnership(file, platform = process.platform) {
  const lockFile = file.replace(/\.json$/, '.lock');
  if (platform === 'linux') {
    const net = require('node:net');
    const server = net.createServer();
    return new Promise((resolve) => {
      server.once('error', (e) => resolve(e && e.code === 'EADDRINUSE' ? { contended: true } : { unavailable: codeOf(e) }));
      server.listen({ path: `\0power-platform-skills-model-apps-${sha256(file)}`, exclusive: true }, () => {
        server.unref();
        resolve({ release: () => { try { server.close(); } catch { /* the process ends with it */ } } });
      });
    });
  }
  const { O_RDWR, O_CREAT, O_NONBLOCK, O_NOFOLLOW } = fs.constants;
  const flags = platform === 'win32' ? O_RDWR | O_CREAT | WINDOWS_EXLOCK
    : ['darwin', 'freebsd', 'openbsd'].includes(platform) ? O_RDWR | O_CREAT | BSD_EXLOCK | O_NONBLOCK | (O_NOFOLLOW || 0) : null;
  if (flags === null) return { unavailable: `no lock can be taken on ${platform}` };
  let fd;
  try {
    fd = fs.openSync(lockFile, flags, 0o600);
  } catch (e) {
    return e && ['EBUSY', 'EWOULDBLOCK', 'EAGAIN'].includes(e.code) ? { contended: true } : { unavailable: codeOf(e) };
  }
  return {
    release: () => {
      try { fs.closeSync(fd); } catch { /* the process ends with it */ }
      // On Windows nobody else can have it open now (an open while it was held failed), so the name goes too; elsewhere it stays, as
      // removing a lock file another run has just opened would let a third run take a second lock.
      if (platform === 'win32') try { fs.unlinkSync(lockFile); } catch { /* opened by another run meanwhile: it is that run's now */ }
    },
  };
}

// Whether two descriptors hold the same bytes, for files no number tells apart. A record is small (MAX_LINES short lines).
function sameContent(a, b, size) {
  const [x, y] = [a, b].map((fd) => {
    const bytes = Buffer.alloc(size);
    for (let at = 0; at < size;) {
      const n = fs.readSync(fd, bytes, at, size - at, at);
      if (n === 0) return null;
      at += n;
    }
    return bytes;
  });
  return x !== null && y !== null && x.equals(y);
}

// Whether the plain file at `file`, looked at as `byPath`, is the one held as `fd`, looked at as `byFd`.
function isHeldFile(file, fd, byPath, byFd) {
  if (!byPath.isFile() || byPath.dev !== byFd.dev || byPath.ino !== byFd.ino || byFd.nlink !== 1n) return false;
  if (byFd.ino !== 0n) return true;
  const held = marksOf(() => byFd);
  if (!held || notTheFile(byPath, held)) return false;
  const named = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    return sameContent(named, fd, Number(byFd.size));
  } finally {
    fs.closeSync(named);
  }
}

// The journal over a held descriptor. `size` is what is in the file, `seq` the next line's number (the first is 1).
function journalOver({ file, fd, owner, size, seq }) {
  let open = true;
  const check = () => {
    if (!open) throw failed('the record is closed', 'RECORD_CLOSED');
    let held;
    try {
      held = isHeldFile(file, fd, fs.lstatSync(file, { bigint: true }), fs.fstatSync(fd, { bigint: true }));
    } catch (e) {
      throw failed(`the record could not be looked at (${codeOf(e)})`, 'RECORD_IDENTITY');
    }
    if (!held) throw failed('the record is not the file this run holds', 'RECORD_IDENTITY');
  };
  const close = () => {
    if (!open) return;
    open = false;
    try { fs.closeSync(fd); } catch { /* the process ends with it */ }
    owner.release();
  };
  return {
    file,
    check,
    /** Writes one line, whole and flushed; throws when it could not (the caller then sends nothing more). */
    append(payload) {
      check();
      const bytes = Buffer.from(lineOf(seq, payload), 'utf8');
      if (bytes.length > MAX_LINE_BYTES || seq > MAX_LINES) throw failed('the record is full', 'RECORD_FULL');
      writeWhole(fs, fd, bytes);
      size += bytes.length;
      if (fs.fstatSync(fd).size !== size) throw failed('the record was not written in full', 'ESHORT');
      fs.fsyncSync(fd);
      seq += 1;
    },
    /**
     * Removes the record, under the lock: the name is checked to still be this file immediately before it is removed, and it is removed while the
     * descriptor is still held, so a file put in its place is never removed. -> { ok: true }, or { ok: false, why } when it could not be confirmed
     * gone: the check failed (a replacement, or a file that went), or the removal failed.
     */
    retire() {
      let why = null;
      try {
        check();
        fs.unlinkSync(file);
      } catch (e) {
        why = e && e.code === 'RECORD_IDENTITY' ? e.message : `the record could not be removed (${codeOf(e)})`;
      }
      close();
      return why ? { ok: false, why } : { ok: true };
    },
    close,
  };
}

/**
 * A FIRST run's record, made at its app's POST with `header` as its first line (the lock taken first). `{ journal }`; `{ unrecorded: reason }` when
 * the store cannot be set up (nothing is left behind, and the create goes on as it ran before records existed); `{ stop: reason }` when another run
 * holds or made the record, or a file that could not be written could not be removed either.
 */
async function createJournal(file, header) {
  const made = privateFolder(path.dirname(file));
  if (made.unavailable) return { unrecorded: made.unavailable };
  const owner = await takeOwnership(file);
  if (owner.contended) return { stop: 'another run of this create holds its record' };
  if (owner.unavailable) return { unrecorded: owner.unavailable };
  const { O_RDWR, O_CREAT, O_EXCL, O_APPEND, O_NOFOLLOW } = fs.constants;
  let fd;
  try {
    fd = fs.openSync(file, O_RDWR | O_CREAT | O_EXCL | O_APPEND | (O_NOFOLLOW || 0), 0o600);
  } catch (e) {
    owner.release();
    return e && e.code === 'EEXIST' ? { stop: 'another run of this create made its record while this one was starting' } : { unrecorded: codeOf(e) };
  }
  const journal = journalOver({ file, fd, owner, size: 0, seq: 1 });
  try {
    made.folder.verifyFile(file, fd);
    journal.append(header);
    return { journal };
  } catch (e) {
    // The file this run made could not take its first line: it goes, as retire() removes a record - only while the name is still that file. A
    // file it cannot confirm it removed is a store that failed after this run made something in it, never a reason to go on unrecorded.
    const removed = journal.retire();
    return removed.ok ? { unrecorded: codeOf(e) } : { stop: `its record could not be written (${codeOf(e)}), and ${removed.why}` };
  }
}

// The lines of a record, read through `fd` (positional reads: the descriptor is opened to append). -> { lines } | { unusable } | { unresolved }
function readLines(fd) {
  const size = fs.fstatSync(fd).size;
  if (size > MAX_LINE_BYTES * MAX_LINES) return { unresolved: 'it is longer than a record can be' };
  const bytes = Buffer.alloc(size);
  for (let at = 0; at < size;) {
    const n = fs.readSync(fd, bytes, at, size - at, at);
    if (n === 0) return { unresolved: 'it ended while it was being read' };
    at += n;
  }
  const text = bytes.toString('utf8');
  const parts = text.split('\n');
  const tail = parts.pop();
  const lines = [];
  for (const [i, part] of parts.entries()) {
    let line = null;
    try { line = Buffer.byteLength(part) < MAX_LINE_BYTES ? JSON.parse(part) : null; } catch { /* judged below */ }
    const { sha256: sum, ...body } = line && typeof line === 'object' && !Array.isArray(line) ? line : {};
    if (!line || body.seq !== i + 1 || typeof sum !== 'string' || sha256(JSON.stringify(body)) !== sum) {
      return i === 0 ? { unusable: 'its first line is not one this tool wrote' } : { unresolved: `its line ${i + 1} is damaged, out of order or missing` };
    }
    lines.push(body);
  }
  if (!lines.length) return { unusable: 'its first line is not one this tool wrote' };
  if (tail !== '') return { unresolved: 'its last line was cut short' };
  return { lines, size, seq: lines.length + 1 };
}

/**
 * A LATER run's record, which lookup() found: the folder made private, the lock taken, the file opened without following a link, checked against
 * the folder and against the name, and read. `{ journal, lines }`, or `{ stop: reason }` - another run holds it, or it cannot be trusted -
 * with `unusable: true` when its first line cannot be read, and `late: true` when only a check of it ran out of time.
 */
async function openJournal(file) {
  const made = privateFolder(path.dirname(file));
  if (made.unavailable) return { stop: made.unavailable, ...(made.late ? { late: true } : {}) };
  const owner = await takeOwnership(file);
  if (owner.contended) return { stop: 'another run of this create holds its record' };
  if (owner.unavailable) return { stop: `its lock could not be taken (${owner.unavailable})` };
  const { O_RDWR, O_APPEND, O_NOFOLLOW } = fs.constants;
  let fd;
  try {
    fd = fs.openSync(file, O_RDWR | O_APPEND | (O_NOFOLLOW || 0));
  } catch (e) {
    owner.release();
    return { stop: `it could not be opened (${codeOf(e)})` };
  }
  const journal = journalOver({ file, fd, owner, size: 0, seq: 1 });
  try {
    made.folder.verifyFile(file, fd);
    journal.check();
  } catch (e) {
    journal.close();
    // No answer in time says nothing about the file.
    if (e && e.late) return { stop: `whether it is a private file of this user's could not be checked (${codeOf(e)})`, late: true };
    return { stop: `it is not a private file of this user's (${codeOf(e)})` };
  }
  const read = readLines(fd);
  if (!read.lines) {
    journal.close();
    return { stop: read.unusable || read.unresolved, unusable: Boolean(read.unusable) };
  }
  return { journal: journalOver({ file, fd, owner, size: read.size, seq: read.seq }), lines: read.lines };
}

module.exports = { lookup, createJournal, openJournal, takeOwnership, lineOf };
