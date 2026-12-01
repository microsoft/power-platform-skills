'use strict';
// The Node file port the workspace-state modules take (scripts/lib/state/*.js, bound for engine/state/): today's exact file calls on
// the workspace folder, behind one object, so the logic that decides what to read and write runs without Node and a host that keeps
// those records elsewhere hands its own object with the same members.
//
// WHY A FORWARDER, NOT THE `records` PORT. The engine's `records` port (engine/ports/records.js, with its Node adapter in records.js
// beside this file) is the target, but no caller is switched to it yet: switching a record family needs its own parity, mixed-writer
// and killed-write proofs on every platform (docs/architecture/guardrails.md, "Nothing is switched"). Until then the state modules keep
// today's behaviour exactly, so each member here is the one Node call the module made before it was split — same arguments, same
// order, same thrown errors (an `ENOENT` still arrives as an error with that `code`, and the callers still branch on it).
//
// Every member reaches `fs` (and the helpers) through the module object AT CALL TIME, never a reference taken at load: tests replace
// `fs.renameSync`, `fs.readFileSync`, … with `t.mock.method(fs, …)` to simulate a sharing violation or a torn write, and a forwarder
// that captured the function at load would bypass them. The helpers are required lazily for the same reason, and because
// apply-snapshot-store.js is itself bound through these ports, so a load-time require would be a cycle.
//
// A CALLER'S OWN `fs` (page-turn-store.js and build-journal.js accept one, for tests) replaces `node:fs` for EVERY member that touches
// a file, and is taken whenever it is given at all — `null` included, which then fails as the modules failed before the split
// (`Cannot read properties of null`), instead of quietly falling back to the real disk. One operation never inspects one store and
// writes another: a member whose Node helper cannot take a caller's `fs` (the atomic write and its compare-and-set, which rename
// through `node:fs`; the app-source resolver) refuses, rather than reaching the real disk for that one step.
const nodeFs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// What the modules' `version` is: the SHA-256 of the record's bytes, as the engine's `records` port spells a version (an opaque string).
// Two equal texts are one version, which is all a read-merge-write needs: a merge onto the same text gives the same result.
const versionOf = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

function createNodeStateFiles({ fs: customFs } = {}) {
  const own = customFs !== undefined;
  const fs = () => (own ? customFs : nodeFs);
  // safe-fs.js reads `opts.fs` with `||`, so a `null` handed on would write to the real disk; it fails here instead, as a read does.
  const ownFs = () => {
    if (customFs === null || typeof customFs !== 'object') throw new TypeError(`Cannot read properties of ${customFs} (the files port was given ${customFs} as its fs)`);
    return customFs;
  };
  const withFs = (options) => (own ? { ...options, fs: ownFs() } : options);
  const refuse = (member) => () => {
    throw Object.assign(new TypeError(`files.${member} cannot run on a caller's own fs: its Node helper writes through node:fs, so the operation would reach two stores`), { code: 'PORT_UNSUPPORTED' });
  };
  function readVersioned(file) {
    let bytes;
    try {
      bytes = fs().readFileSync(file);
    } catch (e) {
      if (e && e.code === 'ENOENT') return null;
      throw e;
    }
    return { text: bytes.toString('utf8'), version: versionOf(bytes) };
  }
  return Object.freeze({
    // Path math is the host's: a Windows host joins with '\\' and resolves a drive, a POSIX one does not, and the messages the
    // modules print name the path exactly as today.
    join: (...parts) => path.join(...parts),
    resolve: (...parts) => path.resolve(...parts),
    basename: (p, ext) => (ext === undefined ? path.basename(p) : path.basename(p, ext)),
    dirname: (p) => path.dirname(p),
    readText: (file) => fs().readFileSync(file, 'utf8'),
    readBytes: (file) => fs().readFileSync(file),
    lstat: (file) => fs().lstatSync(file),
    readdir: (dir) => fs().readdirSync(dir),
    readdirEntries: (dir) => fs().readdirSync(dir, { withFileTypes: true }),
    unlink: (file) => fs().unlinkSync(file),
    mkdirp: (dir) => fs().mkdirSync(dir, { recursive: true }),
    writeAtomic: own ? refuse('writeAtomic') : (file, text, options) => require('../../lib/apply-snapshot-store.js').writeFileAtomic(file, text, options),
    appendSafe: (file, text) => require('../../lib/safe-fs.js').appendFileSafe(file, text, ...(own ? [withFs(undefined)] : [])),
    removeSafe: (file) => require('../../lib/safe-fs.js').removeFileSafe(file, ...(own ? [withFs(undefined)] : [])),
    writeSafe: (file, text, options) => require('../../lib/safe-fs.js').writeFileSafe(file, text, withFs(options)),
    safeDir: (dir, options) => require('../../lib/safe-fs.js').assertSafeOutputDir(dir, withFs(options)),
    appSource: own ? refuse('appSource') : (rootDir, file) => require('../../lib/app-source-path.js').resolveAppSource(rootDir, file),
    // A compare-and-set of one record, for a read-merge-write that two builds may run at once (lib/state/default-view-holds.js):
    // readVersioned answers { text, version } or null (absent); writeIfVersion writes `text` only if the record is still at
    // `ifVersion` (null: still absent), and answers { kind: 'done', version } | { kind: 'conflict' } | { kind: 'busy' }, as the
    // engine's `records` port spells its outcomes (engine/ports/records.js). The compare and the write are made one step by the
    // record's own lock, `<record>.lock`, taken and judged as lib/state/record-lease.js takes it (a holder is taken over only once
    // PROVEN gone) — so an atomic rename alone is no longer what decides between two writers, and neither one's merge is lost.
    readVersioned,
    writeIfVersion: own ? refuse('writeIfVersion') : (file, text, { ifVersion = null } = {}) => {
      const { acquireLease, releaseLease, writeFileAtomic } = require('../../lib/apply-snapshot-store.js');
      const { ownerStamp } = require('../../lib/process-owner.js');
      const lease = acquireLease(path.dirname(file), { file: `${path.basename(file)}.lock`, stamp: ownerStamp({}), create: publishLockWhole, isStale: lockAbandoned });
      if (!lease.ok) {
        if (lease.error) throw lease.error;
        return { kind: 'busy' };
      }
      try {
        const current = readVersioned(file);
        if ((current ? current.version : null) !== ifVersion) return { kind: 'conflict' };
        writeFileAtomic(file, text);
        return { kind: 'done', version: versionOf(Buffer.from(String(text), 'utf8')) };
      } finally {
        releaseLease(lease);
      }
    },
  });
}

// The record lock of writeIfVersion is published WHOLE: its owner stamp is written to a sibling nobody else knows and then given the
// lock's name in one step that refuses a name already taken (lib/safe-fs.js writeFileSafe, exclusive — a hard link). A writer that dies
// while taking it leaves either no lock or a lock that names it, which is taken over once that owner is proven gone. The 'wx' write it
// replaces made the name first and wrote the stamp second, so a writer killed between the two left an empty lock that named nobody —
// and no rule that waits for an owner proven gone could ever take it over: every later hold was refused for good.
function publishLockWhole(file, token) {
  const { writeFileSafe } = require('../../lib/safe-fs.js');
  try {
    writeFileSafe(file, token, { exclusive: true });
  } catch (e) {
    if (e && e.reason === 'exists') throw Object.assign(new Error(`${file} exists`), { code: 'EEXIST', cause: e });
    // A file system without hard links cannot publish a file whole; the plain exclusive create is what the lock was before, and its
    // one crash window (an empty lock) is closed by the age rule of lockAbandoned.
    if (e && e.reason === 'no-hard-links') { nodeFs.writeFileSync(file, token, { flag: 'wx' }); return; }
    throw e;
  }
}

// How long a lock that names no owner (empty, or not JSON) must be left alone before it is taken over. Such a lock is never a live
// holder's mid-create (the stamp is published whole, above): it is one left by a crash inside the 'wx' fallback or a takeover's rewrite.
// The bound is short because a holder keeps the lock for one read and one write, and long enough that a slow disk's takeover — which
// rewrites the lock, and so refreshes the time it is judged by — is not judged by it mid-write.
const UNNAMED_LOCK_ABANDONED_MS = 10 * 1000;

// A lock that names its owner is abandoned only once that owner is PROVEN gone (lib/process-owner.js), however old — as record-lease.js
// judges its locks; a live holder paused mid-write is never taken over. One that names nobody is abandoned once it is old enough.
function lockAbandoned(held, heldRaw, age) {
  const { ownerState } = require('../../lib/process-owner.js');
  if (held && typeof held === 'object' && typeof held.pid === 'number') return ownerState(held, {}).state === 'gone';
  return age > UNNAMED_LOCK_ABANDONED_MS;
}

module.exports = { createNodeStateFiles };
