"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const LOG_FILE_NAME = "events.jsonl";
const ROTATE_BYTES = 10 * 1024 * 1024; // 10 MB per-session size safety cap
const MAX_LOG_AGE_DAYS = 14;
const MAX_LOG_AGE_MS = MAX_LOG_AGE_DAYS * 24 * 60 * 60 * 1000;

// pluginName and sessionId become DIRECTORY names, so each is reduced to one safe
// path segment — a malformed record must never write outside telemetry/. Reject
// "." / ".." outright, then collapse anything outside [A-Za-z0-9_-] to "_". Dots
// are excluded so "../evil" can't leave a ".." fragment (it becomes "___evil");
// an empty result falls back to the sentinel.
function sanitizeSegment(value, fallback) {
  if (typeof value !== "string") return fallback;
  if (value === "." || value === "..") return fallback;
  const cleaned = value.replace(/[^A-Za-z0-9_-]/g, "_");
  if (!cleaned) return fallback;
  return cleaned;
}

// <configDir>/telemetry/<plugin>/sessions — the directory that holds one
// subdirectory per session. Pure path helper, no I/O.
function pluginLogDir(configDir, pluginName) {
  const plugin = sanitizeSegment(pluginName, "unknown");
  return path.join(configDir, "telemetry", plugin, "sessions");
}

function sessionDir(configDir, pluginName, sessionId) {
  const session = sanitizeSegment(sessionId, "nosession");
  return path.join(pluginLogDir(configDir, pluginName), session);
}

// events.YYYYMMDDHHMMSS.old — UTC stamp so rolled files sort chronologically.
function rotationName(now = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  const stamp =
    now.getUTCFullYear().toString() +
    pad(now.getUTCMonth() + 1) +
    pad(now.getUTCDate()) +
    pad(now.getUTCHours()) +
    pad(now.getUTCMinutes()) +
    pad(now.getUTCSeconds());
  return `events.${stamp}.old`;
}

// Per-session size cap. A single session almost never reaches 10 MB; this is a
// safety valve against a pathological runaway session, not the primary
// retention mechanism (that is age-based pruning of whole session dirs).
function rotateIfNeeded(dir, logFile) {
  try {
    const stat = fs.statSync(logFile);
    if (stat.size > ROTATE_BYTES) {
      try {
        fs.renameSync(logFile, path.join(dir, rotationName()));
      } catch {
        // best effort: if rename fails (file locked, etc.), keep appending.
      }
    }
  } catch {
    // no existing log — nothing to rotate
  }
}

function appendLocal(record, { configDir } = {}) {
  if (!configDir) return;
  const data = (record && record.data) || {};
  // Deterministic path — derived purely from the record. No directory scan, so
  // the many short-lived dispatcher processes that may write the same session
  // concurrently cannot race on "find this session's file".
  const dir = sessionDir(configDir, data.pluginName, data.sessionId);
  let created;
  try {
    // mkdirSync(recursive) returns the first path it created, or undefined if the
    // dir already existed — a free "is this a brand-new session?" signal.
    created = fs.mkdirSync(dir, { recursive: true });
  } catch {
    return;
  }
  const logFile = path.join(dir, LOG_FILE_NAME);
  rotateIfNeeded(dir, logFile);
  try {
    fs.appendFileSync(logFile, JSON.stringify(record) + "\n", "utf8");
  } catch {
    // swallow — fail closed; telemetry must never break a skill run
  }
  // Only a session's first event (when we just created its dir) may start a
  // retention sweep, and even then only when one is due — see maybePruneOldSessions.
  if (created) maybePruneOldSessions(configDir, data.pluginName);
}

// --- Retention sweep -------------------------------------------------------------
// The mirror is a local diagnostic copy that never leaves the machine; retention
// only keeps it from growing without bound. Scripts start a new session on every
// run, so a machine can hold tens of thousands of session dirs, and visiting all of
// them inside the detached dispatcher on every run cost seconds. So:
//   * a new session pays O(1): one small marker read decides whether a sweep is due,
//     and a sweep is due at most once per PRUNE_INTERVAL_MS per plugin;
//   * one sweep's work is bounded: directory entries it lists (PRUNE_MAX_LISTED,
//     plus the entries it skips to reach its continuation point, see "Pass" below),
//     dirs it examines (PRUNE_MAX_ENTRIES), queue bytes it reads (about one 4 KiB
//     chunk beyond what it examines), and all of it together in time
//     (PRUNE_TIME_BUDGET_MS). The budget limits STARTING more work: it is checked
//     before the sweep starts on another entry or file, not inside that work, so the
//     one in progress (a stat on a stalled share, removing a large expired dir,
//     writing the queue, a leftover temporary file's two stats and unlink) can
//     overrun it by its own duration;
//   * a lock file makes concurrent dispatchers sweep one at a time; losing the race
//     only skips a sweep. The lock is ADVISORY — it only avoids duplicate work (see
//     acquireSweepLock): two sweeps that do overlap are harmless;
//   * a marker or lock dated in the future (the clock was ahead when it was stamped,
//     then corrected; or a bad timestamp) counts as old, and a marker that cannot be
//     parsed counts as missing, so neither can hold clean-up off indefinitely.
// Expired dirs can outlive the 14-day window on a machine with very many sessions,
// until a sweep reaches them.
//
// Pass. A directory listing cannot be resumed: Node (like the OS APIs under it) can
// only read a listing from its start, and no platform promises an order. So:
//   1. A pass lists a SEGMENT of the directory once: it skips the entries earlier
//      passes of this round consumed (reading names only — skipped entries are not
//      examined and do not count towards PRUNE_MAX_ENTRIES), then lists up to
//      PRUNE_MAX_LISTED more. When the listing reaches its end, the next pass starts
//      a new round from the top.
//   2. The pass examines its segment's session dirs. Whatever one sweep does not get
//      to is saved, one name per line, to the queue file; later sweeps consume it by
//      byte offset — a file, unlike a directory, can be read from the middle — so a
//      resumed sweep never lists the directory. A pass that finishes in one sweep
//      writes no queue, and a finished queue is deleted. A queue that could not be
//      deleted is stale — the marker then names no queue ("gen" null) or another
//      one — and the next sweep deletes it before anything else.
//   .prune-queue       "prune-queue 9f86d081884c7d65\n3f2c…-9e1a\n0b7d…-44c2\n…"
//   .prune-state.json  {"gen":"9f86d081884c7d65","queue":1849289,"pos":74029,"listed":100000}
//                      {"gen":null,"queue":0,"pos":0,"listed":4000}   (no queue in use)
//                      (mtime = last sweep)
// "gen" is a random id written into both the queue's first line and the marker, so a
// queue resumes only when it is the one this marker describes (a same-size file left
// by a sweep that died between its two writes does not); "queue" is its size and
// "pos" the byte offset of its next unexamined line. Anything else — no queue, a
// finished or damaged one, a corrupt marker — starts the next pass instead.
// "listed" is how many directory entries this round has consumed. It does not count
// the sweep's own ".prune*" files (they come and go between passes), and every dir a
// sweep removes lowers it by one: a removed dir was listed earlier in the round, so
// without that every later entry would sit one place nearer the top, and the entry
// on the segment boundary would be skipped unseen.
// Coverage. Guaranteed only for a listing order that is stable between passes: a
// round then visits every entry in ceil(entries / PRUNE_MAX_LISTED) passes (fewer
// entries per pass if the budget cuts a listing short), and an expired dir is removed
// within about two rounds. For an order that changes between passes (or entries
// added or removed by others mid-round) coverage is best-effort: a segment boundary
// can shift, and an entry can be missed in one round or, in principle, in many.
// Limit: skipping is still reading, and reaching an entry means reading every entry
// the listing yields before it in ONE process. A directory so large or slow that
// skipping to the continuation point does not finish within the budget starts the
// next round from the top instead (so its front is still cleaned) and is cleaned only
// as far as one sweep reads.
//
// Control files. The marker, queue and lock live in the sessions root, are plain
// files, and their names start with ".prune", which no session name can (session
// names are sanitized to [A-Za-z0-9_-]); sweeps and latestSessionLog only look at
// directories. Every check is no-follow (lstat) and made just before the operation it
// guards, so a sweep does not read, write, stat or remove through a link that was in
// place when it looked. That is best-effort, not a guarantee: between the check and
// the operation a same-user process could swap the entry. This sweep prunes the
// user's own local diagnostic folders, and a same-user process racing it on purpose
// is outside what it defends against; Node offers no handle-relative (openat-style)
// operations that would close the window. Files are written under a fresh name opened
// exclusively and then renamed into place (the lock is linked into place, see
// createLock), so an existing link at the name is replaced, never written through.
// Anything at a control path that is not a regular file of this user (a folder, a
// link, a device) is never read, replaced or removed — clean-up is skipped instead.
// A queued name is used only if it still has a session's shape, so a damaged queue
// can never name a path outside the sessions root. Overlapping sweeps (see the lock)
// stay consistent: every removal tolerates an entry that is already gone, each
// control file is replaced whole by rename, and a queue is used only when the
// marker's "gen" names it.
const PRUNE_STATE_FILE = ".prune-state.json"; // mtime = last sweep; body = pass position
const PRUNE_QUEUE_FILE = ".prune-queue";
const PRUNE_LOCK_FILE = ".prune.lock";
const PRUNE_INTERVAL_MS = 15 * 60 * 1000;
// A sweep holds the lock for well under a second; a lock this old was left by a
// dispatcher that died mid-sweep, and must not block retention forever.
const PRUNE_STALE_LOCK_MS = 5 * 60 * 1000;
// How far in the future a marker or lock may be dated before it is distrusted.
// Files stamped by this machine's clock are never ahead of it unless the clock
// moved back; the margin only absorbs coarse file-system timestamps.
const PRUNE_CLOCK_SKEW_MS = 60 * 1000;
// Session dirs one sweep examines (each costs a stat and maybe a removal). A queued
// name counts whether it names a live, missing or malformed entry.
const PRUNE_MAX_ENTRIES = 2000;
// Directory entries one pass lists after its skip, files and other non-session
// entries included. Reading an entry is a buffered read with no stat, so this is far
// above PRUNE_MAX_ENTRIES: 100,000 entries list in about 90 ms on a warm local disk,
// and their names make a queue of about 4 MB when they are 36-character session ids
// (at most about 25 MB if every name had the 255-byte maximum).
const PRUNE_MAX_LISTED = 100000;
const PRUNE_TIME_BUDGET_MS = 250;
// Sweep-built queues only ever hold sanitized session names (see sanitizeSegment);
// a file-system name is at most 255 bytes.
const SESSION_NAME = /^[A-Za-z0-9_-]{1,255}$/;
const CONTROL_PREFIX = ".prune";
// `<control file>.<16 hex>.tmp`: a write or lock takeover that died before its rename.
// Only this code's own control-file names, so no other dot-file is ever touched.
const STRAY_TEMP = /^(?:\.prune-state\.json|\.prune-queue|\.prune\.lock)\.[0-9a-f]{16}\.tmp$/;
const MAX_STRAYS_PER_PASS = 16;
// One queue line is at most a 255-byte name and its newline. A sweep carries a
// partial line over to its next read, and asks for no more than the lines it may
// still examine (256 x names still allowed, at most QUEUE_CHUNK_BYTES): it reads
// each queued byte once and at most one chunk past its last examined name — about
// 110 names of read-ahead, not thousands.
const MAX_QUEUE_LINE = 256;
const QUEUE_CHUNK_BYTES = 4096;
// The marker is under 100 bytes; anything much larger is not one of ours.
const MAX_MARKER_BYTES = 512;
// Open for reading without following a final link where the platform supports it
// (O_NOFOLLOW is POSIX; Windows has no such flag, and the lstat before and fstat
// after each open cover it there).
const READ_NO_FOLLOW = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);

// True when a file stamped at mtimeMs is older than maxAgeMs, or dated in the
// future by more than the skew margin. Read naively ("now - mtime"), a file dated
// in the future never ages, and clean-up would wait until the clock caught up.
function agedOrFuture(mtimeMs, now, maxAgeMs) {
  return now - mtimeMs >= maxAgeMs || mtimeMs - now > PRUNE_CLOCK_SKEW_MS;
}

function randomId() {
  return crypto.randomBytes(8).toString("hex");
}

function lstatOrNull(filePath) {
  try {
    return fs.lstatSync(filePath);
  } catch {
    return null;
  }
}

// A regular file (not a link, folder or device) owned by this user. Ownership is a
// POSIX notion; on Windows (no getuid) the file type alone decides.
function ownedFile(stat) {
  return stat.isFile() && (typeof process.getuid !== "function" || stat.uid === process.getuid());
}

// Read a small control file without following a link, or null when it is missing,
// not a regular file of ours, or larger than maxBytes. The lstat comes first because
// Windows has no O_NOFOLLOW: opening a link there would open its target (and a
// device or pipe could block the open); the fstat then checks what was opened.
function readSmallFile(filePath, maxBytes) {
  const before = lstatOrNull(filePath);
  if (!before || !ownedFile(before) || before.size > maxBytes) return null;
  let fd;
  try {
    fd = fs.openSync(filePath, READ_NO_FOLLOW);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes) return null;
    const buf = Buffer.alloc(maxBytes + 1);
    const read = fs.readSync(fd, buf, 0, buf.length, 0);
    return read > maxBytes ? null : buf.toString("utf8", 0, read);
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeQuietly(fd);
  }
}

function closeQuietly(fd) {
  try {
    fs.closeSync(fd);
  } catch {
    // already closed
  }
}

// Remove a control file only if it is still a regular file of ours — never a folder
// or a link someone put in its place, and never recursively.
function removeOwnFile(filePath) {
  const stat = lstatOrNull(filePath);
  if (!stat || !ownedFile(stat)) return;
  try {
    fs.unlinkSync(filePath);
  } catch {
    // gone already
  }
}

// Create a fresh temporary file next to `filePath` exclusively ("wx" never opens an
// existing file or link), write and date it, and return its name. Removes only a
// temporary file this call created: if the exclusive create itself fails, the name
// belongs to someone else and is left alone.
function writeTemp(filePath, body, now) {
  const temp = `${filePath}.${randomId()}.tmp`;
  const fd = fs.openSync(temp, "wx");
  let done = false;
  try {
    try {
      fs.writeFileSync(fd, body, "utf8");
      if (now !== undefined) fs.futimesSync(fd, new Date(now), new Date(now));
    } finally {
      fs.closeSync(fd);
    }
    done = true;
    return temp;
  } finally {
    if (!done) unlinkQuietly(temp);
  }
}

function unlinkQuietly(filePath) {
  try {
    fs.unlinkSync(filePath);
  } catch {
    // gone already
  }
}

// Write a whole control file: write a temporary file (writeTemp), then rename it over
// the target. The rename replaces whatever directory entry is at the target — an old
// file, or a link, which is replaced rather than written through; a folder makes it
// fail. Any failure removes the temporary file and is left to the caller.
function writeAtomic(filePath, body, now) {
  const temp = writeTemp(filePath, body, now);
  try {
    fs.renameSync(temp, filePath);
  } catch (err) {
    unlinkQuietly(temp);
    throw err;
  }
}

// The marker (see "Pass" above). Returns null when it is missing or its body is not
// a marker this version wrote (a sweep killed mid-write leaves a truncated body; a
// marker from another version has another shape) — callers treat both as "never
// swept": due, and a new round. Returns BLOCKED when something other than a regular
// file of ours is at the marker's path: it cannot be replaced safely, so clean-up is
// skipped rather than the object removed.
const BLOCKED = Object.freeze({ blocked: true });
const GEN = /^[0-9a-f]{16}$/;
function readState(statePath) {
  const stat = lstatOrNull(statePath);
  if (!stat) return null;
  if (!ownedFile(stat)) return BLOCKED;
  try {
    const { gen, queue, pos, listed } = JSON.parse(readSmallFile(statePath, MAX_MARKER_BYTES));
    if (!(gen === null || (typeof gen === "string" && GEN.test(gen)))) return null;
    if (![queue, pos, listed].every((n) => Number.isSafeInteger(n) && n >= 0)) return null;
    if (pos > queue) return null;
    return { mtimeMs: stat.mtimeMs, gen, queue, pos, listed };
  } catch {
    return null;
  }
}

function sweepDue(state, now) {
  return !state || agedOrFuture(state.mtimeMs, now, PRUNE_INTERVAL_MS);
}

// Stamp the marker with the sweep's own clock so `now` stays one time source.
function writeState(statePath, state, now) {
  writeAtomic(statePath, JSON.stringify(state), now);
}

// Publish the lock with its token already in it: write the token to a temporary file,
// then hard-link that file to the lock name. A hard link, like "wx", fails with
// EEXIST when the name exists, so creation stays exclusive, and no other process ever
// sees a lock without its token (a rename would be atomic too, but replaces an
// existing lock). A file system without hard links falls back to an exclusive create
// followed by the write; a lock left empty there by a crash only goes stale.
function createLock(lockPath, token) {
  const temp = writeTemp(lockPath, token);
  try {
    fs.linkSync(temp, lockPath);
    return;
  } catch (err) {
    // EEXIST: the lock is held. Anything else (no hard links on this file system —
    // Windows reports FAT's refusal as EISDIR, others as EPERM or ENOTSUP) falls back.
    if (!err || err.code === "EEXIST") throw err;
  } finally {
    unlinkQuietly(temp);
  }
  const fd = fs.openSync(lockPath, "wx");
  let written = false;
  try {
    fs.writeFileSync(fd, token, "utf8");
    written = true;
  } finally {
    fs.closeSync(fd);
    // A lock without its token could never be released by its owner; drop it now
    // rather than leave it to go stale. Nobody else can have taken it over yet: it
    // is not stale.
    if (!written) removeOwnFile(lockPath);
  }
}

// Creating the lock is exclusive (a hard link or "wx" = O_CREAT|O_EXCL, see createLock;
// atomic on every platform Node supports), so exactly one racing dispatcher gets the
// lock and every loser skips.
// The lock holds a random token, so a process releases only the lock it created.
// Returns the token, or null when the lock is held.
// A stale lock (left by a dispatcher that died mid-sweep, or dated in the future) is
// taken over without ever deleting a lock by path: it is first renamed aside, which
// moves exactly one file atomically, and only then judged. If what was moved turns
// out to be fresh — another process replaced the stale lock between this process's
// check and its rename — it is linked back (a hard link, like "wx", never replaces an
// existing lock) and this process skips. On a file system without hard links, or if
// a third process locked in that instant, the moved lock stays aside; its owner's
// sweep finishes and its release finds no token of its own. Two sweeps may then
// overlap — harmless, since a sweep only removes expired dirs and swallows every
// error. A takeover never removes a fresh lock; a release can, only in the window
// releaseSweepLock describes.
function acquireSweepLock(lockPath, now) {
  const token = randomId();
  try {
    createLock(lockPath, token);
    return token;
  } catch (err) {
    if (!err || err.code !== "EEXIST") return null; // e.g. ENOENT: no sessions dir yet
  }
  try {
    const stale = (stat) => ownedFile(stat) && agedOrFuture(stat.mtimeMs, now, PRUNE_STALE_LOCK_MS);
    if (!stale(fs.lstatSync(lockPath))) return null;
    const aside = `${lockPath}.${token}.tmp`;
    fs.renameSync(lockPath, aside);
    if (!stale(fs.lstatSync(aside))) {
      try {
        fs.linkSync(aside, lockPath);
        fs.unlinkSync(aside);
      } catch {
        // left aside; see above
      }
      return null;
    }
    fs.unlinkSync(aside);
    createLock(lockPath, token);
    return token;
  } catch {
    return null; // another process removed, replaced or re-took it first
  }
}

// Release only the lock this process created. The token check and the unlink are two
// steps, so an owner paused between them (for longer than PRUNE_STALE_LOCK_MS, after
// which another process may take the lock over) can remove its successor's lock.
// That is accepted: the lock is advisory, and the worst outcome is two sweeps
// overlapping, which is harmless (see "Control files" above).
function releaseSweepLock(lockPath, token) {
  if (readSmallFile(lockPath, 64) === token) removeOwnFile(lockPath);
}

// Remove one session dir when its events.jsonl was last written more than
// MAX_LOG_AGE_DAYS ago; a dir with no log file is judged by its OWN mtime, so a
// just-created dir from a concurrent dispatcher isn't deleted out from under it.
// Both checks are lstat: a session entry that is now a link or junction is skipped,
// never judged or removed through. So is a dir whose events.jsonl exists but is not
// a regular file (a link, a folder, a device): its age is unknown, and the dir's own
// date must not stand in for it. rmSync removes links inside the dir without
// following them.
// Returns whether the dir was removed.
function removeIfExpired(dir, now) {
  try {
    const dirStat = fs.lstatSync(dir);
    if (!dirStat.isDirectory()) return false;
    let mtimeMs = dirStat.mtimeMs;
    let log = null;
    try {
      log = fs.lstatSync(path.join(dir, LOG_FILE_NAME));
    } catch (err) {
      if (!err || err.code !== "ENOENT") return false;
    }
    if (log) {
      if (!log.isFile()) return false;
      mtimeMs = log.mtimeMs;
    }
    if (now - mtimeMs > MAX_LOG_AGE_MS) {
      fs.rmSync(dir, { recursive: true, force: true });
      return true;
    }
  } catch {
    // best effort per dir; skip on any error
  }
  return false;
}

// Wall-clock jumps (NTP, a user setting the clock) must neither stretch nor cut a
// sweep's time budget, so the deadline uses the monotonic clock; `now` (wall clock)
// is only for judging file ages.
function monotonicMs() {
  return performance.now();
}

// True while the sweep may examine another entry. The first is always allowed, so
// even a spent budget makes progress.
function examineAllowed(sweep) {
  if (sweep.examined === 0) return true;
  if (sweep.examined < sweep.maxEntries && monotonicMs() < sweep.deadline) return true;
  sweep.stopped = true;
  return false;
}

function examineOne(name, sweep) {
  sweep.examined++;
  if (SESSION_NAME.test(name) && removeIfExpired(path.join(sweep.root, name), sweep.now)) sweep.removed++;
}

// List one segment of the sessions root: skip `skip` non-control entries (names
// only), then read up to maxListed entries, keeping directories with a session's
// shape and their position in the round ("ordinal"). Every entry read after the skip
// counts towards maxListed, control files included; at least one is read even on a
// spent budget. The skip is bounded by the deadline alone: a lower count would stop
// short of the continuation point. The listing is closed before anything is
// removed, so removals never race the open directory handle. A listing that fails
// part-way keeps what it read.
//   skipCut   the deadline came before the skip finished;
//   skipEnded the directory ended before the skip finished (it shrank);
//   ended     the listing reached the directory's end.
function listSegment(sessionsRoot, skip, maxListed, deadline) {
  const seg = { names: [], ordinals: [], strays: [], consumed: 0, skipCut: false, skipEnded: false, ended: false };
  let handle;
  try {
    handle = fs.opendirSync(sessionsRoot, { bufferSize: 256 });
    while (seg.consumed < skip) {
      if (monotonicMs() >= deadline) {
        seg.skipCut = true;
        return seg;
      }
      const entry = handle.readSync();
      if (entry === null) {
        seg.skipEnded = true;
        return seg;
      }
      if (!entry.name.startsWith(CONTROL_PREFIX)) seg.consumed++;
    }
    for (let listed = 0; listed < maxListed; listed++) {
      if (listed > 0 && monotonicMs() >= deadline) break;
      const entry = handle.readSync();
      if (entry === null) {
        seg.ended = true;
        break;
      }
      if (entry.name.startsWith(CONTROL_PREFIX)) {
        if (STRAY_TEMP.test(entry.name) && seg.strays.length < MAX_STRAYS_PER_PASS) seg.strays.push(entry.name);
        continue;
      }
      if (entry.isDirectory() && SESSION_NAME.test(entry.name)) {
        seg.names.push(entry.name);
        seg.ordinals.push(seg.consumed);
      }
      seg.consumed++;
    }
  } catch {
    // keep what was read
  } finally {
    try {
      if (handle) handle.closeSync();
    } catch {
      // already closed
    }
  }
  return seg;
}

// Remove temporary files left by a sweep that died between creating and renaming
// one. Only old regular files of ours: a fresh one may belong to a sweep in progress.
// Same deadline as the rest of the sweep, checked before each file, with no first-file
// allowance: a leftover is never read, and the next pass lists it again. No state
// carries them over, so in a folder so large that every sweep spends its budget
// listing, a leftover stays, taking its disk space, until a sweep has budget left.
function removeStrayTemps(sessionsRoot, strays, now, deadline) {
  for (const name of strays) {
    if (monotonicMs() >= deadline) return;
    const filePath = path.join(sessionsRoot, name);
    const stat = lstatOrNull(filePath);
    if (stat && ownedFile(stat) && agedOrFuture(stat.mtimeMs, now, PRUNE_STALE_LOCK_MS)) removeOwnFile(filePath);
  }
}

function queueHeader(gen) {
  return `prune-queue ${gen}\n`;
}

// Continue a pass from byte offset `pos` of the queue open on `fd`, `end` bytes long.
// Reads only what this sweep may still examine (see MAX_QUEUE_LINE), each byte once:
// a line split across two reads is carried over, not read again. Returns the offset
// of the first line left unexamined.
function examineQueue(fd, pos, end, sweep) {
  const buf = Buffer.alloc(QUEUE_CHUNK_BYTES);
  // Bytes read but not yet examined start at file offset `pos`; `at` indexes the
  // first of them in `text`, and `readPos` is the file offset of the next read.
  // latin1 maps each byte to one character, so lengths stay byte counts even if a
  // damaged queue holds non-ASCII bytes.
  let text = "";
  let at = 0;
  let readPos = pos;
  while (pos < end && examineAllowed(sweep)) {
    const newline = text.indexOf("\n", at);
    if (newline >= 0) {
      examineOne(text.slice(at, newline), sweep);
      pos += newline - at + 1;
      at = newline + 1;
      continue;
    }
    text = text.slice(at);
    at = 0;
    // A line longer than any name, or one the file ends (or shrank) inside: damaged.
    // End the pass; the next sweep lists the directory again.
    if (text.length >= MAX_QUEUE_LINE || readPos >= end) return end;
    const allowed = Math.max(1, sweep.maxEntries - sweep.examined);
    // At least the rest of the current line: allowed x 256 > text.length here.
    const want = Math.min(buf.length, end - readPos, allowed * MAX_QUEUE_LINE - text.length);
    const read = fs.readSync(fd, buf, 0, want, readPos);
    if (read <= 0) return end;
    readPos += read;
    text += buf.toString("latin1", 0, read);
  }
  return pos;
}

// Continue the pass the marker describes. Returns the next offset, or -1 when the
// queue is not the one the marker describes or cannot be read — the caller then
// starts a new pass. Never throws.
function resumeQueue(queuePath, state, sweep) {
  let fd;
  try {
    fd = fs.openSync(queuePath, READ_NO_FOLLOW);
    const stat = fs.fstatSync(fd);
    const header = queueHeader(state.gen);
    if (!ownedFile(stat) || stat.size !== state.queue || state.pos < header.length) return -1;
    const buf = Buffer.alloc(header.length);
    if (fs.readSync(fd, buf, 0, buf.length, 0) !== buf.length || buf.toString("latin1") !== header) return -1;
    return examineQueue(fd, state.pos, state.queue, sweep);
  } catch {
    return -1;
  } finally {
    if (fd !== undefined) closeQuietly(fd);
  }
}

// Start a pass at entry `listed` of the round: list a segment, examine what this
// sweep can, queue the rest. Returns the marker body.
function startPass(sessionsRoot, queuePath, hadQueue, listed, now, limits, sweep) {
  let seg = listSegment(sessionsRoot, listed, limits.maxListed, sweep.deadline);
  // The directory shrank below the continuation point: begin the next round now.
  if (seg.skipEnded) seg = listSegment(sessionsRoot, 0, limits.maxListed, sweep.deadline);
  removeStrayTemps(sessionsRoot, seg.strays, now, sweep.deadline);
  let next = 0;
  while (next < seg.names.length && examineAllowed(sweep)) examineOne(seg.names[next++], sweep);
  // Every dir this round removed was listed before the continuation point; see "Pass".
  const continueAt = (consumed) => Math.max(0, consumed - sweep.removed);
  // A skip the budget cut short starts the next round from the top (see "Pass");
  // a listing that reached the end does too.
  const roundEnd = seg.skipCut || seg.ended ? 0 : continueAt(seg.consumed);
  if (next >= seg.names.length) {
    if (hadQueue) removeOwnFile(queuePath);
    return { gen: null, queue: 0, pos: 0, listed: roundEnd };
  }
  const gen = randomId();
  const header = queueHeader(gen);
  const body = header + seg.names.slice(next).join("\n") + "\n";
  try {
    writeAtomic(queuePath, body);
  } catch {
    // No queue: continue the listing at the first unexamined dir instead, so the
    // next pass lists it again rather than skipping what this one could not save.
    return { gen: null, queue: 0, pos: 0, listed: continueAt(seg.ordinals[next]) };
  }
  return { gen, queue: body.length, pos: header.length, listed: roundEnd };
}

// One bounded sweep: continue the pass the marker describes, or start a new one.
// Returns the marker body to record. Never throws.
function sweepOnce(sessionsRoot, state, now, limits) {
  const sweep = {
    root: sessionsRoot,
    now,
    maxEntries: limits.maxEntries,
    deadline: monotonicMs() + limits.timeBudgetMs,
    examined: 0,
    removed: 0,
    stopped: false,
  };
  const queuePath = path.join(sessionsRoot, PRUNE_QUEUE_FILE);
  const queueStat = lstatOrNull(queuePath);
  let listed = state ? state.listed : 0;
  // Something other than our own regular file sits at the queue path: never read,
  // replace or remove it. Skip clean-up; the marker still records this sweep, so the
  // next one waits its interval rather than running on every new session.
  if (queueStat && !ownedFile(queueStat)) return { gen: null, queue: 0, pos: 0, listed };
  const resuming = Boolean(state && state.gen && state.pos < state.queue);
  // A queue the marker does not name is stale — one a finished pass could not
  // delete, or one whose sweep died before its marker write. Delete it first, so a
  // failure later in this sweep cannot leave it behind for good.
  if (queueStat && !resuming) removeOwnFile(queuePath);
  if (queueStat && resuming) {
    const pos = resumeQueue(queuePath, state, sweep);
    if (pos >= 0) {
      listed = Math.max(0, listed - sweep.removed);
      if (pos < state.queue) return { gen: state.gen, queue: state.queue, pos, listed };
      removeOwnFile(queuePath);
      return { gen: null, queue: 0, pos: 0, listed };
    }
    // Unreadable, or not the queue the marker describes: stale too. Start a new pass.
    // What a failed resume removed still moves the listing.
    removeOwnFile(queuePath);
    listed = Math.max(0, listed - sweep.removed);
    sweep.removed = 0;
  }
  return startPass(sessionsRoot, queuePath, Boolean(queueStat), listed, now, limits, sweep);
}

// Run one bounded sweep now, unless another process holds the lock. `now` and
// opts._maxEntries / opts._maxListed / opts._timeBudgetMs are test seams. Never throws.
function pruneOldSessions(configDir, pluginName, now = Date.now(), opts = {}) {
  sweepIfAllowed(configDir, pluginName, now, opts, false);
}

// Run a sweep only when one is due. The common case — a new session, no sweep due —
// costs one small marker read.
function maybePruneOldSessions(configDir, pluginName, now = Date.now(), opts = {}) {
  sweepIfAllowed(configDir, pluginName, now, opts, true);
}

function sweepIfAllowed(configDir, pluginName, now, opts, onlyIfDue) {
  if (!configDir) return; // fail closed: pluginLogDir -> path.join would throw on undefined
  try {
    const sessionsRoot = pluginLogDir(configDir, pluginName);
    const statePath = path.join(sessionsRoot, PRUNE_STATE_FILE);
    const seen = readState(statePath);
    if (seen === BLOCKED || (onlyIfDue && !sweepDue(seen, now))) return;
    const lockPath = path.join(sessionsRoot, PRUNE_LOCK_FILE);
    const token = acquireSweepLock(lockPath, now);
    if (!token) return;
    try {
      // Check again under the lock: a dispatcher that saw "due" just before another
      // finished its sweep must not run a second one in the same interval.
      const state = readState(statePath);
      if (state === BLOCKED || (onlyIfDue && !sweepDue(state, now))) return;
      const limits = {
        maxEntries: opts._maxEntries > 0 ? opts._maxEntries : PRUNE_MAX_ENTRIES,
        maxListed: opts._maxListed > 0 ? opts._maxListed : PRUNE_MAX_LISTED,
        timeBudgetMs: opts._timeBudgetMs >= 0 ? opts._timeBudgetMs : PRUNE_TIME_BUDGET_MS,
      };
      writeState(statePath, sweepOnce(sessionsRoot, state, now, limits), now);
    } finally {
      releaseSweepLock(lockPath, token);
    }
  } catch {
    // swallow — fail closed; retention must never break the dispatcher it runs in
  }
}

// Absolute path to the most-recently-written session's events.jsonl for a plugin,
// or null when there are none ("most recent" = highest events.jsonl mtime). Dirs
// without a readable events.jsonl are skipped so the returned path always exists —
// status surfaces it for the user to share, and a phantom path would point them at
// a file that isn't there. Read-only.
function latestSessionLog(configDir, pluginName) {
  if (!configDir) return null; // fail closed: pluginLogDir -> path.join would throw on undefined
  const sessionsRoot = pluginLogDir(configDir, pluginName);
  let entries;
  try {
    entries = fs.readdirSync(sessionsRoot, { withFileTypes: true });
  } catch {
    return null;
  }
  let best = null;
  let bestMtime = -Infinity;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const logFile = path.join(sessionsRoot, entry.name, LOG_FILE_NAME);
    let mtimeMs;
    try {
      // Skip dirs without a readable events.jsonl so `best` can't point at a missing file.
      mtimeMs = fs.statSync(logFile).mtimeMs;
    } catch {
      continue;
    }
    if (mtimeMs > bestMtime) {
      bestMtime = mtimeMs;
      best = logFile;
    }
  }
  return best;
}

module.exports = {
  appendLocal,
  pluginLogDir,
  latestSessionLog,
  pruneOldSessions,
  sanitizeSegment,
  LOG_FILE_NAME,
  ROTATE_BYTES,
  MAX_LOG_AGE_DAYS,
  PRUNE_STATE_FILE,
  PRUNE_QUEUE_FILE,
  PRUNE_LOCK_FILE,
  PRUNE_INTERVAL_MS,
  PRUNE_STALE_LOCK_MS,
};
