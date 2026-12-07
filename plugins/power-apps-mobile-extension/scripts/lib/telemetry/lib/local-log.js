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
//     (PRUNE_TIME_BUDGET_MS). The budget is checked between file operations, not
//     inside them: one slow operation (a stat on a stalled share, removing a large
//     expired dir, writing the queue) can overrun it by its own duration;
//   * a lock file makes concurrent dispatchers sweep one at a time; losing the race
//     only skips a sweep;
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
//      writes no queue, and a finished queue is deleted.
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
// What this guarantees: with a stable listing order, a round visits every entry in
// ceil(entries / PRUNE_MAX_LISTED) passes (fewer entries per pass if the budget cuts
// a listing short), and an expired dir is removed within about two rounds. With an
// order that changes between listings, or entries added or removed by others mid-round,
// a segment boundary can shift and an entry can be missed in one round — but each
// round lists the directory afresh, so nothing is missed forever unless the order
// keeps conspiring against it. The residual limit: skipping is still reading, and
// reaching an entry means reading every entry the listing yields before it in ONE
// process. A directory so large or slow that skipping to the continuation point does
// not finish within the budget starts the next round from the top instead (so its
// front is still cleaned) and is covered only as far as one sweep can read it.
//
// Control files. The marker, queue and lock live in the sessions root, are plain
// files, and their names start with ".prune", which no session name can (session
// names are sanitized to [A-Za-z0-9_-]); sweeps and latestSessionLog only look at
// directories. Every check is no-follow (lstat): a sweep never reads, writes, stats
// or removes through a link. Files are written under a fresh name opened exclusively
// and then renamed into place, so an existing link at the name is replaced, never
// written through. Anything at a control path that is not a regular file of this user
// (a folder, a link, a device) is never read, replaced or removed — clean-up is
// skipped instead. A queued name is used only if it still has a session's shape, so
// a damaged queue can never name a path outside the sessions root.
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
const STRAY_TEMP = /^\.prune.*\.[0-9a-f]{16}\.tmp$/;
const MAX_STRAYS_PER_PASS = 16;
// One queue line is at most a 255-byte name and its newline, so a read of
// min(QUEUE_CHUNK_BYTES, 256 x names still allowed) always holds a whole line unless
// the queue is damaged, and a sweep reads at most one chunk past its last examined
// name — about 110 names of read-ahead, not thousands.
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
// not a regular file, or larger than maxBytes.
function readSmallFile(filePath, maxBytes) {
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

// Write a whole control file: create a fresh temporary name exclusively ("wx" never
// opens an existing file or link), write and date it, then rename it over the target.
// The rename replaces whatever directory entry is at the target — an old file, or a
// link, which is replaced rather than written through; a folder makes it fail. Any
// failure removes the temporary file and is left to the caller.
function writeAtomic(filePath, body, now) {
  const temp = `${filePath}.${randomId()}.tmp`;
  let done = false;
  try {
    const fd = fs.openSync(temp, "wx");
    try {
      fs.writeFileSync(fd, body, "utf8");
      if (now !== undefined) fs.futimesSync(fd, new Date(now), new Date(now));
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(temp, filePath);
    done = true;
  } finally {
    if (!done) {
      try {
        fs.unlinkSync(temp);
      } catch {
        // never created
      }
    }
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

function createLock(lockPath, token) {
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

// Exclusive create ("wx" = O_CREAT|O_EXCL) is atomic on every platform Node
// supports, so exactly one racing dispatcher gets the lock and every loser skips.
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
// error — but neither ever removes the other's lock.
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

// Release only the lock this process created. The read and the unlink are two
// steps, but another process takes a lock over only once it is PRUNE_STALE_LOCK_MS
// old, and a sweep lasts well under a second.
function releaseSweepLock(lockPath, token) {
  if (readSmallFile(lockPath, 64) === token) removeOwnFile(lockPath);
}

// Remove one session dir when its events.jsonl was last written more than
// MAX_LOG_AGE_DAYS ago; a dir with no log file is judged by its OWN mtime, so a
// just-created dir from a concurrent dispatcher isn't deleted out from under it.
// Both checks are lstat: a session entry that is now a link or junction is skipped,
// never judged or removed through, and an events.jsonl that is not a regular file is
// not followed (the dir's own date decides). rmSync removes links inside the dir
// without following them.
// Returns whether the dir was removed.
function removeIfExpired(dir, now) {
  try {
    const dirStat = fs.lstatSync(dir);
    if (!dirStat.isDirectory()) return false;
    let mtimeMs = dirStat.mtimeMs;
    const log = lstatOrNull(path.join(dir, LOG_FILE_NAME));
    if (log && log.isFile()) mtimeMs = log.mtimeMs;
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
function removeStrayTemps(sessionsRoot, strays, now) {
  for (const name of strays) {
    const filePath = path.join(sessionsRoot, name);
    const stat = lstatOrNull(filePath);
    if (stat && ownedFile(stat) && agedOrFuture(stat.mtimeMs, now, PRUNE_STALE_LOCK_MS)) removeOwnFile(filePath);
  }
}

function queueHeader(gen) {
  return `prune-queue ${gen}\n`;
}

// Continue a pass from byte offset `pos` of the queue open on `fd`, `end` bytes long.
// Reads only what this sweep may still examine (see MAX_QUEUE_LINE). Returns the
// offset of the first line left unexamined.
function examineQueue(fd, pos, end, sweep) {
  const buf = Buffer.alloc(QUEUE_CHUNK_BYTES);
  while (pos < end && examineAllowed(sweep)) {
    const allowed = Math.max(1, sweep.maxEntries - sweep.examined);
    const want = Math.min(buf.length, end - pos, allowed * MAX_QUEUE_LINE);
    const read = fs.readSync(fd, buf, 0, want, pos);
    // latin1 maps each byte to one character, so line lengths stay byte counts even
    // if a damaged queue holds non-ASCII bytes.
    const text = buf.toString("latin1", 0, read);
    // No whole line where one must be (or the file shrank): damaged. End the pass;
    // the next sweep lists the directory again.
    if (text.lastIndexOf("\n") < 0) return end;
    for (let start = 0, newline; (newline = text.indexOf("\n", start)) >= 0; start = newline + 1) {
      if (start > 0 && !examineAllowed(sweep)) return pos;
      examineOne(text.slice(start, newline), sweep);
      pos += newline - start + 1;
    }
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
  removeStrayTemps(sessionsRoot, seg.strays, now);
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
  if (state && state.gen && state.pos < state.queue && queueStat) {
    const pos = resumeQueue(queuePath, state, sweep);
    if (pos >= 0) {
      listed = Math.max(0, listed - sweep.removed);
      if (pos < state.queue) return { gen: state.gen, queue: state.queue, pos, listed };
      removeOwnFile(queuePath);
      return { gen: null, queue: 0, pos: 0, listed };
    }
    // Unreadable, or not the queue the marker describes: start a new pass, which
    // replaces the file. What a failed resume removed still moves the listing.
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
