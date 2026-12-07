"use strict";

const fs = require("node:fs");
const path = require("node:path");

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
//   * a new session pays O(1): one stat of the marker below decides whether a sweep
//     is due, and a sweep is due at most once per PRUNE_INTERVAL_MS per plugin;
//   * everything one sweep does is bounded: listing the directory (PRUNE_MAX_LISTED
//     entries), examining dirs (PRUNE_MAX_ENTRIES) and both together in time
//     (PRUNE_TIME_BUDGET_MS); the next sweep resumes where it stopped without
//     re-reading what came before (see "Pass" below), so every dir is eventually
//     visited — expired dirs can therefore outlive the 14-day window on a machine
//     with very many sessions, until the sweep reaches them;
//   * a lock file makes concurrent dispatchers sweep one at a time; losing the race
//     only skips a sweep;
//   * a marker or lock dated in the future (the clock was ahead when it was stamped,
//     then corrected; or a bad timestamp) counts as old, and a marker that cannot be
//     read counts as missing, so neither can hold clean-up off indefinitely.
//
// Pass. A directory listing cannot be resumed: Node (like the OS APIs under it) can
// only read a listing from its start, and no platform promises an order. A cursor
// into the listing — a position or a name — therefore has to re-read every entry
// before it on each sweep, a prefix that grows with the directory. So the listing is
// read once per PASS and saved, one name per line, to the queue file; sweeps then
// consume the queue by byte offset, which a file (unlike a directory) can seek to:
//   .prune-queue        "3f2c…-9e1a\n0b7d…-44c2\n…"     (names in listing order)
//   .prune-state.json   {"queue":1849260,"pos":74000}  (mtime = last sweep)
// "queue" is the queue file's size when it was written and "pos" the byte offset of
// the next unexamined line. A sweep resumes there only when the file still has that
// size and pos lies inside it; otherwise — no queue, the pass finished, a sweep died
// between writing the two files, a corrupt marker — it starts a new pass by listing
// the directory again. The queue is a snapshot, so the listing order never matters,
// and dirs added or removed mid-pass cannot shift it: a removed dir fails its stat
// and is skipped, an added one is listed by the next pass. Every dir present at the
// start of a pass is examined during that pass, so an expired dir waits at most two
// passes. The one limit: reaching an entry means reading every entry the listing
// yields before it in ONE process, so a directory that cannot be listed within a
// sweep's budget (more than PRUNE_MAX_LISTED entries, or a disk too slow to list it
// in PRUNE_TIME_BUDGET_MS) is covered only as far as one sweep can list it. Bounding
// the sweep's cost is the point, so that is the side this trades.
//
// The three files live in the sessions root and are plain files, so sweeps and
// latestSessionLog (which only look at directories) ignore them. Session dir names
// are sanitized to [A-Za-z0-9_-], so they cannot collide with these dot-names, and
// a queued name is used only if it still has that shape — a damaged queue can never
// name a path outside the sessions root.
const PRUNE_STATE_FILE = ".prune-state.json"; // mtime = last sweep; body = queue size and offset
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
// Queue lines one sweep examines (each costs a stat and maybe a removal). A line
// counts whether it names a live, missing or malformed entry.
const PRUNE_MAX_ENTRIES = 2000;
// Directory entries one listing reads, files and other non-session entries
// included. Reading an entry is a buffered read with no stat, so this is far above
// PRUNE_MAX_ENTRIES: 100,000 entries list in about 70 ms on a warm local disk, and
// their names make a queue of about 4 MB.
const PRUNE_MAX_LISTED = 100000;
const PRUNE_TIME_BUDGET_MS = 250;
// Sweep-built queues only ever hold sanitized session names (see sanitizeSegment).
const SESSION_NAME = /^[A-Za-z0-9_-]+$/;
// Session names are at most 255 bytes, so a 64 KiB read always holds a whole line
// unless the queue is damaged.
const QUEUE_CHUNK_BYTES = 64 * 1024;

// True when a file stamped at mtimeMs is older than maxAgeMs, or dated in the
// future by more than the skew margin. Read naively ("now - mtime"), a file dated
// in the future never ages, and clean-up would wait until the clock caught up.
function agedOrFuture(mtimeMs, now, maxAgeMs) {
  return now - mtimeMs >= maxAgeMs || mtimeMs - now > PRUNE_CLOCK_SKEW_MS;
}

// The marker: its mtime is the last sweep, its body {"queue":<bytes>,"pos":<bytes>}
// where the pass stands (see "Pass" above). Returns null when it is missing,
// unreadable or malformed (a sweep killed mid-write leaves a truncated body; a
// marker from an older version has another shape), so callers treat all of these
// as "never swept": due, and a new pass.
function readState(statePath) {
  try {
    const mtimeMs = fs.statSync(statePath).mtimeMs;
    const { queue, pos } = JSON.parse(fs.readFileSync(statePath, "utf8"));
    if (!Number.isSafeInteger(queue) || !Number.isSafeInteger(pos)) return null;
    if (pos < 0 || pos > queue) return null;
    return { mtimeMs, queue, pos };
  } catch {
    return null;
  }
}

function sweepDue(state, now) {
  return !state || agedOrFuture(state.mtimeMs, now, PRUNE_INTERVAL_MS);
}

// Write a whole file. If that fails because something unwritable is in its place
// (say a folder), remove that and write once more; any remaining failure is left to
// the caller.
function writeReplacing(filePath, body) {
  try {
    fs.writeFileSync(filePath, body, "utf8");
  } catch {
    fs.rmSync(filePath, { recursive: true, force: true });
    fs.writeFileSync(filePath, body, "utf8");
  }
}

// Stamp the marker with the sweep's own clock so `now` stays one time source. An
// unwritable marker is replaced — otherwise every new session would find it
// unreadable and sweep again.
function writeState(statePath, state, now) {
  writeReplacing(statePath, JSON.stringify(state));
  fs.utimesSync(statePath, new Date(now), new Date(now));
}

// Exclusive create ("wx" = O_CREAT|O_EXCL) is atomic on every platform Node
// supports, so exactly one racing dispatcher gets the lock and every loser returns
// false and skips. A stale lock (left by a dispatcher that died mid-sweep, or dated
// in the future) is removed and the exclusive create tried once more, so the
// process that finds it takes the sweep over; if another process got there first,
// that second create fails and this one skips. Two processes that judge the same
// lock stale within microseconds can still both sweep — harmless, since a sweep only
// removes expired dirs and swallows every error, and far rarer than the stall
// this avoids.
function acquireSweepLock(lockPath, now) {
  const create = () => {
    fs.closeSync(fs.openSync(lockPath, "wx"));
    return true;
  };
  try {
    return create();
  } catch (err) {
    if (!err || err.code !== "EEXIST") return false; // e.g. ENOENT: no sessions dir yet
  }
  try {
    if (!agedOrFuture(fs.statSync(lockPath).mtimeMs, now, PRUNE_STALE_LOCK_MS)) return false;
    fs.unlinkSync(lockPath);
    return create();
  } catch {
    return false; // another process removed, replaced or re-took it first
  }
}

// Remove one session dir when its events.jsonl was last written more than
// MAX_LOG_AGE_DAYS ago; a dir with no readable log is judged by its OWN mtime, so a
// just-created dir from a concurrent dispatcher isn't deleted out from under it.
// Returns whether the dir was removed.
function removeIfExpired(dir, now) {
  try {
    let mtimeMs;
    try {
      mtimeMs = fs.statSync(path.join(dir, LOG_FILE_NAME)).mtimeMs;
    } catch {
      mtimeMs = fs.statSync(dir).mtimeMs;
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

// Start a pass: read the sessions root once, up to maxListed entries or the
// deadline, keeping directories with a session-shaped name. Every entry read counts,
// files and dot-files included. At least one entry is read even on a spent budget.
// The listing is closed before anything is removed, so removals never race the open
// directory handle. A listing that fails part-way keeps what it read; the next pass
// lists again.
function listSessions(sessionsRoot, maxListed, deadline) {
  const names = [];
  let handle;
  try {
    handle = fs.opendirSync(sessionsRoot, { bufferSize: 256 });
    for (let listed = 0; listed < maxListed; listed++) {
      if (listed > 0 && monotonicMs() >= deadline) break;
      const entry = handle.readSync();
      if (entry === null) break;
      if (entry.isDirectory() && SESSION_NAME.test(entry.name)) names.push(entry.name);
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
  return names;
}

// Examine queued names in order; `pos` is the queue byte offset of lines[0]. Each
// line counts towards the entry cap whatever it names — a dir removed since it was
// listed, or a malformed line, costs a check too. At least one line is examined per
// sweep, so even a spent budget makes progress. Returns the offset of the first line
// left unexamined; sweep.stopped tells the caller the budget, not the input, ran out.
function examineLines(lines, pos, sweep) {
  for (const name of lines) {
    if (sweep.examined > 0 && (sweep.examined >= sweep.maxEntries || monotonicMs() >= sweep.deadline)) {
      sweep.stopped = true;
      return pos;
    }
    sweep.examined++;
    pos += name.length + 1;
    if (SESSION_NAME.test(name)) removeIfExpired(path.join(sweep.root, name), sweep.now);
  }
  return pos;
}

// Continue a pass from byte offset `pos` of a queue that is `end` bytes long, reading
// it in chunks so only what this sweep examines is read. Returns the next offset.
function examineQueue(queuePath, pos, end, sweep) {
  const fd = fs.openSync(queuePath, "r");
  try {
    const buf = Buffer.alloc(QUEUE_CHUNK_BYTES);
    while (pos < end && !sweep.stopped) {
      const read = fs.readSync(fd, buf, 0, Math.min(buf.length, end - pos), pos);
      // latin1 maps each byte to one character, so line lengths stay byte counts
      // even if a damaged queue holds non-ASCII bytes.
      const text = buf.toString("latin1", 0, read);
      const lastNewline = text.lastIndexOf("\n");
      // No whole line in a full chunk (or the file shrank): damaged. End the pass;
      // the next sweep lists the directory again.
      if (lastNewline < 0) return end;
      pos = examineLines(text.slice(0, lastNewline).split("\n"), pos, sweep);
    }
    return pos;
  } finally {
    fs.closeSync(fd);
  }
}

function fileSize(filePath) {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return -1;
  }
}

// One bounded sweep: continue the pass the marker describes, or start a new one.
// Returns the marker body to record.
function sweepOnce(sessionsRoot, state, now, limits) {
  const sweep = {
    root: sessionsRoot,
    now,
    maxEntries: limits.maxEntries,
    deadline: monotonicMs() + limits.timeBudgetMs,
    examined: 0,
    stopped: false,
  };
  const queuePath = path.join(sessionsRoot, PRUNE_QUEUE_FILE);
  if (state && state.pos < state.queue && fileSize(queuePath) === state.queue) {
    return { queue: state.queue, pos: examineQueue(queuePath, state.pos, state.queue, sweep) };
  }
  const names = listSessions(sessionsRoot, limits.maxListed, sweep.deadline);
  const body = names.length ? names.join("\n") + "\n" : "";
  let queued = true;
  try {
    writeReplacing(queuePath, body);
  } catch {
    queued = false;
  }
  // The names are already in memory, so this sweep examines them from there rather
  // than reading back the file it just wrote.
  const pos = examineLines(names, 0, sweep);
  // Without a queue on disk the pass cannot be continued: {0,0} makes the next due
  // sweep list again, so a queue that cannot be written still costs one bounded
  // sweep per interval and clears what that sweep reaches.
  return queued ? { queue: body.length, pos } : { queue: 0, pos: 0 };
}

// Run one bounded sweep now, unless another process holds the lock. `now` and
// opts._maxEntries / opts._maxListed / opts._timeBudgetMs are test seams. Never throws.
function pruneOldSessions(configDir, pluginName, now = Date.now(), opts = {}) {
  sweepIfAllowed(configDir, pluginName, now, opts, false);
}

// Run a sweep only when one is due. The common case — a new session, no sweep due —
// costs a single stat.
function maybePruneOldSessions(configDir, pluginName, now = Date.now(), opts = {}) {
  sweepIfAllowed(configDir, pluginName, now, opts, true);
}

function sweepIfAllowed(configDir, pluginName, now, opts, onlyIfDue) {
  if (!configDir) return; // fail closed: pluginLogDir -> path.join would throw on undefined
  try {
    const sessionsRoot = pluginLogDir(configDir, pluginName);
    const statePath = path.join(sessionsRoot, PRUNE_STATE_FILE);
    if (onlyIfDue && !sweepDue(readState(statePath), now)) return;
    const lockPath = path.join(sessionsRoot, PRUNE_LOCK_FILE);
    if (!acquireSweepLock(lockPath, now)) return;
    try {
      // Check again under the lock: a dispatcher that saw "due" just before another
      // finished its sweep must not run a second one in the same interval.
      const state = readState(statePath);
      if (onlyIfDue && !sweepDue(state, now)) return;
      const limits = {
        maxEntries: opts._maxEntries > 0 ? opts._maxEntries : PRUNE_MAX_ENTRIES,
        maxListed: opts._maxListed > 0 ? opts._maxListed : PRUNE_MAX_LISTED,
        timeBudgetMs: opts._timeBudgetMs >= 0 ? opts._timeBudgetMs : PRUNE_TIME_BUDGET_MS,
      };
      writeState(statePath, sweepOnce(sessionsRoot, state, now, limits), now);
    } finally {
      try {
        fs.unlinkSync(lockPath);
      } catch {
        // already gone (a stale-lock cleanup elsewhere) — nothing to release
      }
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
