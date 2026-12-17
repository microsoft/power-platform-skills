'use strict';
// The records a create keeps on this machine so that the same command, run again after the first run was killed or lost its answer, finds what
// the first run made instead of making it a second time (host/page-create-record.js, for a page upload placed in an app without --page-id or
// --turn-id).
//
// One file per request, named by the SHA-256 of what identifies the request, under the same root the plugin's other local state uses:
//   <POWER_PLATFORM_SKILLS_CONFIG_DIR, or ~/.power-platform-skills>/model-apps/<kind>/<sha256>.json
// The root is read at each call, as telemetry-config.js reads it, so a process (or a test) that sets the variable gets its own records. The
// telemetry opt-out does not touch these records, and the telemetry code never reads this folder: they are not telemetry, they are the only
// thing that can tell a second run of a create from a new create once the first run's answer is gone.
//
// What a missing or unusable store means is decided here, once, for every kind of record:
//   * The record path is READ FIRST. ENOENT (or ENOTDIR: a part of the path is a file, so no record can be under it) proves there is no record.
//     Any other failure of that read (EACCES, EPERM, EISDIR, ...) proves nothing - a record may be there and unreadable - so it is
//     `unusable`, and the caller stops rather than create a second time.
//   * The `<kind>` folder is the user's alone: made by host/private-folder.js makePrivateFolder, or, when it is there already, locked down by
//     lockDownFolder - ONCE per invocation (openStore); every file made in it is then checked against that folder (verifyFile) before its
//     first byte. On Windows that is one `cacls` read per file; the folder's own lock-down runs `whoami`, `icacls` and `cacls` once.
//   * After a read that proved absence, a store that cannot be set up (the folder cannot be made or locked down, the file cannot be opened or
//     checked: a read-only home, a full disk, an access list that cannot be made private) leaves the create UNRECORDED: it goes on exactly as it
//     did before these records existed, and says nothing. That fallback is for a FRESH record only: a record that is there, contention, and
//     any later update that fails stop instead.
//   * A file is opened with `wx` (exclusive), so a record another run made between the read and the open (EEXIST) is found, not replaced.
//   * Every byte is written (private-file-parts.js writeWhole), the size read back, and the file flushed before it is closed. A record that
//     was opened and could not be written in full is removed, so no half-written file is ever read as a record; when even that removal fails,
//     the caller is told (`stuck`) and stops: the file left there would stop the next run with a record it cannot read.
//   * A removal (removeOwned) removes the file THIS run made, identified by its device and file id read from the descriptor right after the
//     exclusive open, and - once written - only while it holds the bytes written: a file put in its place, changed or linked is kept, and
//     so is one whose identity could not be read. Nothing is ever removed by its name alone.
// Records are never expired: a record is removed when its create is confirmed finished, or proved to have written nothing, and kept otherwise.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { makePrivateFolder, lockDownFolder } = require('./private-folder.js');
const { writeWhole } = require('./private-file-parts.js');

const rootDir = () => process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR || path.join(os.homedir(), '.power-platform-skills');

/** The path of the record of `kind` (today 'page-create') whose request is `identity` (plain JSON data, compared by its JSON text). */
function recordPath(kind, identity) {
  const key = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
  return path.join(rootDir(), 'model-apps', kind, `${key}.json`);
}

/**
 * The record at `file`: `{ state: 'absent' }`, `{ state: 'present', record }`, or `{ state: 'unusable', reason, known }` - a file that could not
 * be read (`known: 'unconfirmed'`: whether a record is there is not known), or that was read and holds no JSON object (`known: 'present'`).
 */
function readRecord(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return { state: 'absent' };
    const failure = (e && e.code) || (e && e.message) || String(e);
    return { state: 'unusable', reason: `it could not be read (${failure})`, known: 'unconfirmed', failure };
  }
  try {
    const record = JSON.parse(text);
    if (record && typeof record === 'object' && !Array.isArray(record)) return { state: 'present', record };
  } catch { /* reported below */ }
  return { state: 'unusable', reason: 'it does not hold a record this tool wrote', known: 'present' };
}

const codeOf = (e) => (e && (e.code === 'PRIVATE_FOLDER' ? e.reason : e.code)) || (e && e.message) || String(e);

// A file's identity from a bigint stat - { dev, ino } - or null when it cannot be read or names no one file: a stat that throws, is missing, is
// not bigint, or answers file id 0 (a file system that has no file ids).
function identityOf(stat) {
  try {
    const st = stat();
    return st && typeof st.dev === 'bigint' && typeof st.ino === 'bigint' && st.ino !== 0n ? { dev: st.dev, ino: st.ino } : null;
  } catch {
    return null;
  }
}

// Every byte of `text` into the exclusively opened `fd`, checked against the folder first and read back after: a write the disk cut short
// is never taken for the record.
function writeChecked(folder, target, fd, bytes) {
  folder.verifyFile(target, fd);
  writeWhole(fs, fd, bytes);
  if (fs.fstatSync(fd).size !== bytes.length) throw Object.assign(new Error('the record was not written in full'), { code: 'ESHORT' });
  fs.fsyncSync(fd);
}

const recordText = (record) => `${JSON.stringify(record, null, 2)}\n`;

/** The `<kind>` folder `dir`, made the user's alone (once per invocation): `{ folder }` (host/private-folder.js), or `{ unavailable: reason }`. */
function privateFolder(dir, deps = {}) {
  try {
    // The containers above the private folder are ordinary ones (the config root may hold other plugins' state); only `<kind>` is private.
    fs.mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 });
    try {
      return { folder: makePrivateFolder(dir, deps) };
    } catch (e) {
      if (!e || e.code !== 'EEXIST') throw e;
      return { folder: lockDownFolder(dir, deps) };
    }
  } catch (e) {
    return { unavailable: `its folder could not be made private (${codeOf(e)})` };
  }
}

/**
 * The store of the record at `file`, its folder locked down once for this invocation: `{ store }`, or `{ unavailable: reason }` when the
 * folder cannot be made or made private. The caller decides what unavailable means (a fresh create goes on unrecorded; a recovery stops).
 * @param {string} file
 * @param {object} [deps] test seams handed to host/private-folder.js (platform, run, helper)
 */
function openStore(file, deps = {}) {
  const made = privateFolder(path.dirname(file), deps);
  if (made.unavailable) return made;
  const { folder } = made;
  const target = path.join(folder.dir, path.basename(file));
  return {
    store: {
      file: target,
      /**
       * Makes the record, exclusively: 'created' with `owned` (what removeOwned needs to remove THIS file), 'unrecorded' (nothing is left),
       * 'contended' (a record is there), or 'stuck' (a file this run made stays).
       */
      create(record) {
        let fd;
        try {
          fd = fs.openSync(target, 'wx', 0o600);
        } catch (e) {
          return e && e.code === 'EEXIST' ? { state: 'contended' } : { state: 'unrecorded', reason: codeOf(e) };
        }
        // Which file this run made, read from the descriptor before anything else: a later removal removes that file or nothing, never whatever
        // has the name by then. A file whose identity cannot be read is one this run cannot tell from another, so it is never removed.
        const identity = identityOf(() => fs.fstatSync(fd, { bigint: true }));
        const bytes = Buffer.from(recordText(record), 'utf8');
        try {
          if (!identity) throw Object.assign(new Error('the record\'s file identity could not be read'), { code: 'EIDENTITY' });
          writeChecked(folder, target, fd, bytes);
          fs.closeSync(fd);
          return { state: 'created', owned: Object.freeze({ file: target, ...identity, bytes }) };
        } catch (e) {
          try { fs.closeSync(fd); } catch { /* already closed, or never usable */ }
          const removal = identity ? removeOwned({ file: target, ...identity }) : { removed: false, reason: 'EIDENTITY' };
          if (removal.removed) return { state: 'unrecorded', reason: codeOf(e) };
          return { state: 'stuck', reason: `it could not be written (${codeOf(e)}) and could not be removed (${removal.reason})` };
        }
      },
    },
  };
}

/** Makes the record at `file` in a store opened for it: openStore then create, with an unavailable store read as 'unrecorded'. */
function createRecord(file, record, deps) {
  const opened = openStore(file, deps);
  return opened.store ? opened.store.create(record) : { state: 'unrecorded', reason: opened.unavailable };
}

/**
 * Removes the record file `owned` names (store.create's `owned`, or { file, dev, ino } of a file this run made and has not finished): only
 * while the name is still that file - a plain file, not a link, with one name, of the same device and file id - and, when `owned.bytes` is
 * given, still holding exactly those bytes, read through a descriptor that is itself checked to be that file, with the name checked again
 * after. A file that is not that one (replaced, changed, linked) or whose identity cannot be read is left where it is. Answers
 * `{ removed: true }` (also when the name is gone already) or `{ removed: false, reason }`. Between the last check and the removal the folder
 * is the user's alone (private-folder.js), so nothing but the user's own processes can swap the file there.
 */
function removeOwned(owned) {
  const same = (st) => st.isFile() && !st.isSymbolicLink() && st.nlink === 1n && st.dev === owned.dev && st.ino === owned.ino;
  const nameIsOwned = () => {
    const st = fs.lstatSync(owned.file, { bigint: true });
    if (!identityOf(() => st)) return 'EIDENTITY';
    return same(st) ? null : 'EREPLACED';
  };
  try {
    if (typeof owned.dev !== 'bigint' || typeof owned.ino !== 'bigint' || owned.ino === 0n) return { removed: false, reason: 'EIDENTITY' };
    const before = nameIsOwned();
    if (before) return { removed: false, reason: before };
    if (owned.bytes) {
      const fd = fs.openSync(owned.file, 'r');
      try {
        const st = fs.fstatSync(fd, { bigint: true });
        if (!identityOf(() => st) || !same(st)) return { removed: false, reason: 'EREPLACED' };
        if (!fs.readFileSync(fd).equals(owned.bytes)) return { removed: false, reason: 'ECHANGED' };
      } finally {
        fs.closeSync(fd);
      }
      const again = nameIsOwned();
      if (again) return { removed: false, reason: again };
    }
    fs.unlinkSync(owned.file);
    return { removed: true };
  } catch (e) {
    return e && e.code === 'ENOENT' ? { removed: true } : { removed: false, reason: codeOf(e) };
  }
}

// The two sentences every stop on a record ends with. Clearing the record is the user's decision, made after looking: it is never done here,
// and never advised as a matter of course, because a record that is cleared too early is exactly the second create it exists to prevent.
// `known` says what this run saw, and is always given: 'present' when it read the record, 'unconfirmed' when it could not read it, saw it
// go, or failed to remove a file it made - a stop then claims neither that the record is there nor that it is gone.
function checkBeforeClearing(file, known) {
  if (known === 'present') return `The record of the earlier run is ${file}. Check the environment before clearing this record.`;
  if (known === 'unconfirmed') return `The expected record path is ${file}. Check the environment before clearing this record.`;
  throw new TypeError(`checkBeforeClearing: known must be 'present' or 'unconfirmed', not ${String(known)}`);
}

module.exports = { recordPath, readRecord, privateFolder, openStore, createRecord, removeOwned, checkBeforeClearing };
