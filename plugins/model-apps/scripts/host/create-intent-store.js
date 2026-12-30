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
//   * A removal removes the file THIS run made (or, for a run that finishes that create, the very file it read: recordsOf) and no other: a file put in its place, changed or linked is kept, and so is one whose identity
//     could not be read. Nothing is ever removed by its name alone, and the file id alone is no proof either: Linux gives a new file the id of
//     one just removed, so a file put in the record's place can have it. So a finished record is compared (removeOwned) on its device, its id
//     and every byte - the id of the page in it is drawn once per run, so a file with that id and those bytes is the record or a copy of it.
//     Its size and times prove nothing against it: a network drive may answer them from a cache, or set the time of the last write as the file
//     is closed, and Linux without statx answers the time of the last change as the time it was made. Only where the id says nothing - some
//     network drives answer 0 for every file - do they have to be the same too: a record there may be kept that could have been removed, never
//     the reverse. A file this run has not finished is compared with the descriptor it still holds (removeHeld), and while that is open the
//     system gives its id to no other file.
// Records are never expired: a record is removed when its create is confirmed finished, or proved to have written nothing, and kept otherwise.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { makePrivateFolder, lockDownFolder } = require('./private-folder.js');
const { writeWhole } = require('./private-file-parts.js');
const { configRoot: rootDir } = require('./config-root.js');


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

/**
 * Every record of `kind` on this machine: `{ file, record, owned }`, `owned` what removeOwned needs to remove the very file that was read. A file that cannot
 * be read as one, or told from another, is left out. For a run that finishes what a record's create began: it knows the page, not the name the record is filed under.
 */
function recordsOf(kind) {
  const dir = path.join(rootDir(), 'model-apps', kind);
  let names;
  try { names = fs.readdirSync(dir).filter((name) => name.endsWith('.json')); } catch { return []; }
  return names.flatMap((name) => {
    const file = path.join(dir, name);
    let fd;
    try {
      fd = fs.openSync(file, 'r');
      const marks = marksOf(() => fs.fstatSync(fd, { bigint: true }));
      const bytes = fs.readFileSync(fd);
      const record = JSON.parse(bytes.toString('utf8'));
      return marks && record && typeof record === 'object' && !Array.isArray(record) ? [{ file, record, owned: Object.freeze({ file, ...marks, bytes }) }] : [];
    } catch {
      return [];
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  });
}

const codeOf = (e) => (e && (e.code === 'PRIVATE_FOLDER' ? e.reason : e.code)) || (e && e.message) || String(e);

// What tells one file from another in a bigint stat, or null when it cannot be read: a stat that throws, is missing, or is not bigint. File id
// 0 is read as any other: a file system without file ids answers it for every file, and the size and times then tell them apart (notTheFile).
const MARKS = ['dev', 'ino', 'birthtimeNs', 'size', 'mtimeNs'];
function marksOf(stat) {
  try {
    const st = stat();
    return st && MARKS.every((name) => typeof st[name] === 'bigint') ? Object.fromEntries(MARKS.map((name) => [name, st[name]])) : null;
  } catch {
    return null;
  }
}
/**
 * Why the file a bigint stat `st` is of is not the one of `marks` - 'EREPLACED': a link, no plain file, a file with another name, or another file;
 * 'ECHANGED': that file, written since (told here only where files have no id) - or null when nothing in the stat says so: what the file holds
 * is the caller's to compare.
 */
function notTheFile(st, marks) {
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1n || st.dev !== marks.dev || st.ino !== marks.ino) return 'EREPLACED';
  if (st.ino !== 0n) return null;
  if (st.birthtimeNs !== marks.birthtimeNs) return 'EREPLACED';
  return st.size !== marks.size || st.mtimeNs !== marks.mtimeNs ? 'ECHANGED' : null;
}

// Every byte of `text` into the exclusively opened `fd`, checked against the folder first and read back after: a write the disk cut short
// is never taken for the record. Answers what tells the finished file from any other (marksOf), read once it is on the disk.
function writeChecked(folder, target, fd, bytes) {
  folder.verifyFile(target, fd);
  writeWhole(fs, fd, bytes);
  if (fs.fstatSync(fd).size !== bytes.length) throw Object.assign(new Error('the record was not written in full'), { code: 'ESHORT' });
  fs.fsyncSync(fd);
  const marks = marksOf(() => fs.fstatSync(fd, { bigint: true }));
  if (!marks) throw Object.assign(new Error('the record\'s file identity could not be read'), { code: 'EIDENTITY' });
  return marks;
}

const recordText = (record) => `${JSON.stringify(record, null, 2)}\n`;

/** The `<kind>` folder `dir`, made the user's alone (once per invocation): `{ folder }` (host/private-folder.js), or `{ unavailable: reason }`, with `late: true` when only time ran out. */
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
    return { unavailable: `its folder could not be made private (${codeOf(e)})`, ...(e && e.late ? { late: true } : {}) };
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
  return made.unavailable ? made : storeIn(made.folder, file);
}

/** The store of the record at `file` in `folder`, as privateFolder answered it: for several records in one folder, locked down once. */
function storeIn(folder, file) {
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
        // Whether this run can tell the file it made from another, asked of the descriptor before anything else: a later removal removes that
        // file or nothing, never whatever has the name by then. A file whose identity cannot be read is never removed.
        const readable = marksOf(() => fs.fstatSync(fd, { bigint: true })) !== null;
        const bytes = Buffer.from(recordText(record), 'utf8');
        try {
          if (!readable) throw Object.assign(new Error('the record\'s file identity could not be read'), { code: 'EIDENTITY' });
          const marks = writeChecked(folder, target, fd, bytes);
          fs.closeSync(fd);
          return { state: 'created', owned: Object.freeze({ file: target, ...marks, bytes }) };
        } catch (e) {
          const removal = readable ? removeHeld(target, fd) : { removed: false, reason: 'EIDENTITY' };
          try { fs.closeSync(fd); } catch { /* already closed, or never usable */ }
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
 * Removes the unfinished record at `file` that this run made and still holds open as `fd`: only while the name is the descriptor's own file.
 * Answers as removeOwned does.
 */
function removeHeld(file, fd) {
  try {
    const held = marksOf(() => fs.fstatSync(fd, { bigint: true }));
    if (!held) return { removed: false, reason: 'EIDENTITY' };
    const other = notTheFile(fs.lstatSync(file, { bigint: true }), held);
    if (other) return { removed: false, reason: other };
    fs.unlinkSync(file);
    return { removed: true };
  } catch (e) {
    return e && e.code === 'ENOENT' ? { removed: true } : { removed: false, reason: codeOf(e) };
  }
}

/**
 * Removes the record file `owned` names (store.create's `owned`): only while the name is still that file - a plain file, not a link, with one
 * name, on the same device with the same id (notTheFile) - holding exactly `owned.bytes`, read through a descriptor
 * that is itself checked to be that file, with the name checked again after. A file that is not that one (replaced, changed, linked) or whose
 * identity cannot be read is left where it is. Answers `{ removed: true }` (also when the name is gone already) or `{ removed: false, reason }`.
 * Between the last check and the removal the folder is the user's alone (private-folder.js), so nothing but the user's own processes can swap
 * the file there.
 */
function removeOwned(owned) {
  const nameIs = () => {
    const st = fs.lstatSync(owned.file, { bigint: true });
    return marksOf(() => st) ? notTheFile(st, owned) : 'EIDENTITY';
  };
  try {
    if (!marksOf(() => owned)) return { removed: false, reason: 'EIDENTITY' };
    const before = nameIs();
    if (before) return { removed: false, reason: before };
    const fd = fs.openSync(owned.file, 'r');
    try {
      const st = fs.fstatSync(fd, { bigint: true });
      const other = marksOf(() => st) ? notTheFile(st, owned) : 'EREPLACED';
      if (other) return { removed: false, reason: other };
      if (!fs.readFileSync(fd).equals(owned.bytes)) return { removed: false, reason: 'ECHANGED' };
    } finally {
      fs.closeSync(fd);
    }
    const again = nameIs();
    if (again) return { removed: false, reason: again };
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

module.exports = { recordPath, readRecord, recordsOf, privateFolder, openStore, storeIn, createRecord, removeOwned, marksOf, notTheFile, checkBeforeClearing };
