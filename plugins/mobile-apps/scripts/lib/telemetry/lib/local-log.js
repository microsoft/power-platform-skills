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
//   * one sweep is bounded (PRUNE_MAX_ENTRIES dirs or PRUNE_TIME_BUDGET_MS) and
//     records where it stopped, so the next sweep resumes there and every dir is
//     eventually visited — expired dirs can therefore outlive the 14-day window on
//     a machine with very many sessions, until the sweep reaches them;
//   * a lock file makes concurrent dispatchers sweep one at a time; losing the race
//     only skips a sweep;
//   * a marker or lock dated in the future (the clock was ahead when it was stamped,
//     then corrected; or a bad timestamp) counts as old, and a marker that cannot be
//     read counts as missing, so neither can hold clean-up off indefinitely.
// Both files live in the sessions root and are plain files, so sweeps and
// latestSessionLog (which only look at directories) ignore them. Session dir names
// are sanitized to [A-Za-z0-9_-], so they cannot collide with these dot-names.
const PRUNE_STATE_FILE = ".prune-state.json"; // mtime = last sweep; body = resume offset
const PRUNE_LOCK_FILE = ".prune.lock";
const PRUNE_INTERVAL_MS = 15 * 60 * 1000;
// A sweep holds the lock for well under a second; a lock this old was left by a
// dispatcher that died mid-sweep, and must not block retention forever.
const PRUNE_STALE_LOCK_MS = 5 * 60 * 1000;
// How far in the future a marker or lock may be dated before it is distrusted.
// Files stamped by this machine's clock are never ahead of it unless the clock
// moved back; the margin only absorbs coarse file-system timestamps.
const PRUNE_CLOCK_SKEW_MS = 60 * 1000;
const PRUNE_MAX_ENTRIES = 2000;
const PRUNE_TIME_BUDGET_MS = 250;

// True when a file stamped at mtimeMs is older than maxAgeMs, or dated in the
// future by more than the skew margin. Read naively ("now - mtime"), a file dated
// in the future never ages, and clean-up would wait until the clock caught up.
function agedOrFuture(mtimeMs, now, maxAgeMs) {
  return now - mtimeMs >= maxAgeMs || mtimeMs - now > PRUNE_CLOCK_SKEW_MS;
}

// The marker: its mtime is the last sweep, its body {"offset":<n>} is how many
// entries of the directory listing that sweep left behind it. Returns null when it
// is missing, unreadable or malformed (a sweep killed mid-write leaves a truncated
// body), so callers treat all of these as "never swept": due, from the top.
function readState(statePath) {
  try {
    const mtimeMs = fs.statSync(statePath).mtimeMs;
    const offset = JSON.parse(fs.readFileSync(statePath, "utf8")).offset;
    if (!Number.isSafeInteger(offset) || offset < 0) return null;
    return { mtimeMs, offset };
  } catch {
    return null;
  }
}

function sweepDue(state, now) {
  return !state || agedOrFuture(state.mtimeMs, now, PRUNE_INTERVAL_MS);
}

// Stamp the marker with the sweep's own clock so `now` stays one time source. If
// it cannot be written (something unreadable is in its place), remove that and
// write once more — otherwise every new session would find the marker unreadable
// and sweep again. Any remaining failure is left to the caller's catch.
function writeState(statePath, offset, now) {
  const write = () => {
    fs.writeFileSync(statePath, JSON.stringify({ offset }), "utf8");
    fs.utimesSync(statePath, new Date(now), new Date(now));
  };
  try {
    write();
  } catch {
    fs.rmSync(statePath, { recursive: true, force: true });
    write();
  }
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

// One bounded pass over the sessions root, resuming at `offset`. Directory
// listings come back in a stable order for an unchanged directory (name order on
// NTFS/APFS, hash order on ext4), but no order is guaranteed, so the cursor is a
// position, not a name. Entries this pass removed vanish from the next listing,
// so the next offset is the position reached minus the removals. A concurrent
// insert or delete before the cursor shifts it by one entry: that entry is re-checked
// or left to the next full pass — retention is best-effort, not exact.
// Returns the next offset (0 once the listing was read to its end).
function sweepFrom(sessionsRoot, offset, now, maxEntries, timeBudgetMs) {
  const deadline = Date.now() + timeBudgetMs;
  // Collect the batch first and close the listing before deleting anything, so
  // removals never race the open directory handle.
  const batch = [];
  let position = 0;
  let reachedEnd = false;
  let handle;
  try {
    // Larger buffer: skipping to `offset` reads dirents only (no stat), and a
    // bigger buffer means fewer syscalls for a long skip.
    handle = fs.opendirSync(sessionsRoot, { bufferSize: 256 });
    for (;;) {
      const entry = handle.readSync();
      if (entry === null) {
        reachedEnd = true;
        break;
      }
      const at = position++;
      if (at < offset || !entry.isDirectory()) continue;
      batch.push({ name: entry.name, at });
      if (batch.length >= maxEntries) break;
    }
  } catch {
    return 0; // unreadable root: restart from the top next time
  } finally {
    try {
      if (handle) handle.closeSync();
    } catch {
      // already closed
    }
  }
  let removed = 0;
  for (let i = 0; i < batch.length; i++) {
    if (removeIfExpired(path.join(sessionsRoot, batch[i].name), now)) removed++;
    // Always examine at least one entry, so even a spent budget makes progress.
    if (i < batch.length - 1 && Date.now() >= deadline) return batch[i].at + 1 - removed;
  }
  return reachedEnd ? 0 : position - removed;
}

// Run one bounded sweep now, unless another process holds the lock. `now` and
// opts._maxEntries / opts._timeBudgetMs are test seams. Never throws.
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
      const maxEntries = opts._maxEntries > 0 ? opts._maxEntries : PRUNE_MAX_ENTRIES;
      const timeBudgetMs = opts._timeBudgetMs >= 0 ? opts._timeBudgetMs : PRUNE_TIME_BUDGET_MS;
      const next = sweepFrom(sessionsRoot, state ? state.offset : 0, now, maxEntries, timeBudgetMs);
      writeState(statePath, next, now);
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
  PRUNE_LOCK_FILE,
  PRUNE_INTERVAL_MS,
  PRUNE_STALE_LOCK_MS,
};
