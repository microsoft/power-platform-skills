"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn, spawnSync } = require("node:child_process");

const {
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
} = require("../lib/local-log");

const DAY_MS = 24 * 60 * 60 * 1000;

// With a test context, the folder is removed when the test ends.
function mkTmp(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ppskills-local-log-"));
  if (t) t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

// Path where an event for (plugin, session) should land under the new layout.
function sessionLog(root, plugin, session) {
  return path.join(root, "telemetry", plugin, "sessions", session, LOG_FILE_NAME);
}

// A session dir whose events.jsonl was last written `ageMs` ago.
function makeSession(root, plugin, session, ageMs) {
  const log = sessionLog(root, plugin, session);
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.writeFileSync(log, "{}\n");
  const when = new Date(Date.now() - ageMs);
  fs.utimesSync(log, when, when);
  return path.dirname(log);
}

// Make the next new session's sweep due by ageing the "last sweep" marker.
function makeSweepDue(root, plugin) {
  const marker = path.join(pluginLogDir(root, plugin), PRUNE_STATE_FILE);
  const when = new Date(Date.now() - PRUNE_INTERVAL_MS - 1000);
  fs.utimesSync(marker, when, when);
}

test("exports filename, rotate threshold, and retention window", () => {
  assert.equal(LOG_FILE_NAME, "events.jsonl");
  assert.equal(typeof ROTATE_BYTES, "number");
  assert.ok(ROTATE_BYTES >= 1024 * 1024);
  assert.equal(MAX_LOG_AGE_DAYS, 14);
});

test("appendLocal writes to telemetry/<plugin>/sessions/<session>/events.jsonl", () => {
  const root = mkTmp();
  const record = {
    name: "X",
    data: { eventName: "hello", pluginName: "power-pages", sessionId: "sess-1" },
  };
  appendLocal(record, { configDir: root });

  const logFile = sessionLog(root, "power-pages", "sess-1");
  assert.ok(fs.existsSync(logFile), "expected per-session events.jsonl");
  const lines = fs.readFileSync(logFile, "utf8").trim().split("\n");
  assert.equal(lines.length, 1);
  const parsed = JSON.parse(lines[0]);
  assert.equal(parsed.name, "X");
  assert.equal(parsed.data.eventName, "hello");
});

test("appendLocal appends multiple events for the same session in order", () => {
  const root = mkTmp();
  const base = { pluginName: "power-pages", sessionId: "sess-1" };
  appendLocal({ name: "A", data: { ...base } }, { configDir: root });
  appendLocal({ name: "B", data: { ...base } }, { configDir: root });
  appendLocal({ name: "C", data: { ...base } }, { configDir: root });

  const contents = fs.readFileSync(sessionLog(root, "power-pages", "sess-1"), "utf8");
  const names = contents.trim().split("\n").map((l) => JSON.parse(l).name);
  assert.deepEqual(names, ["A", "B", "C"]);
});

test("different sessions and plugins land in distinct directories", () => {
  const root = mkTmp();
  appendLocal({ name: "A", data: { pluginName: "power-pages", sessionId: "s1" } }, { configDir: root });
  appendLocal({ name: "B", data: { pluginName: "power-pages", sessionId: "s2" } }, { configDir: root });
  appendLocal({ name: "C", data: { pluginName: "model-apps", sessionId: "s1" } }, { configDir: root });

  assert.ok(fs.existsSync(sessionLog(root, "power-pages", "s1")));
  assert.ok(fs.existsSync(sessionLog(root, "power-pages", "s2")));
  assert.ok(fs.existsSync(sessionLog(root, "model-apps", "s1")));
});

test("missing pluginName/sessionId fall back to unknown/nosession", () => {
  const root = mkTmp();
  appendLocal({ name: "A", data: { eventName: "x" } }, { configDir: root });
  assert.ok(fs.existsSync(sessionLog(root, "unknown", "nosession")));
});

test("filesystem-unsafe plugin/session are sanitized to one safe segment", () => {
  const root = mkTmp();
  appendLocal(
    { name: "A", data: { pluginName: "../evil", sessionId: "a/b c" } },
    { configDir: root }
  );
  // "../evil" -> "___evil" (each of ".", ".", "/" collapses to "_"); "a/b c"
  // -> "a_b_c" — the point is that nothing escapes outside telemetry/.
  assert.ok(fs.existsSync(sessionLog(root, "___evil", "a_b_c")));
  // nothing was written outside the telemetry tree
  assert.ok(!fs.existsSync(path.join(root, "evil")));
});

test("sanitizeSegment collapses unsafe chars and rejects dot segments", () => {
  assert.equal(sanitizeSegment("power-pages", "fb"), "power-pages");
  assert.equal(sanitizeSegment("a/b", "fb"), "a_b");
  assert.equal(sanitizeSegment("..", "fb"), "fb");
  assert.equal(sanitizeSegment(".", "fb"), "fb");
  assert.equal(sanitizeSegment("", "fb"), "fb");
  assert.equal(sanitizeSegment(undefined, "fb"), "fb");
});

test("appendLocal never throws when the target is not writable", () => {
  const root = mkTmp();
  // A file where the plugin directory needs to be — mkdir of a subpath fails.
  fs.mkdirSync(path.join(root, "telemetry"), { recursive: true });
  fs.writeFileSync(path.join(root, "telemetry", "power-pages"), "i am a file");
  appendLocal(
    { name: "X", data: { pluginName: "power-pages", sessionId: "s1" } },
    { configDir: root }
  );
});

test("appendLocal is a no-op when configDir is missing", () => {
  // Must not throw; nothing to assert beyond that.
  appendLocal({ name: "X", data: { pluginName: "p", sessionId: "s" } }, {});
});

test("appendLocal rotates a session log that exceeds ROTATE_BYTES", () => {
  const root = mkTmp();
  const dir = path.join(root, "telemetry", "power-pages", "sessions", "s1");
  fs.mkdirSync(dir, { recursive: true });
  const logFile = path.join(dir, LOG_FILE_NAME);

  // Pre-fill the session log with > ROTATE_BYTES of data.
  const filler = "x".repeat(1024);
  const lines = Math.ceil(ROTATE_BYTES / filler.length) + 1;
  fs.writeFileSync(logFile, Array(lines).fill(filler).join("\n") + "\n");
  assert.ok(fs.statSync(logFile).size > ROTATE_BYTES);

  appendLocal(
    { name: "AFTER-ROTATE", data: { pluginName: "power-pages", sessionId: "s1" } },
    { configDir: root }
  );

  // The oversized file was renamed to events.<stamp>.old in the SAME session dir.
  const olds = fs
    .readdirSync(dir)
    .filter((f) => f.startsWith("events.") && f.endsWith(".old"));
  assert.equal(olds.length, 1, `expected one rotated file, found ${olds.length}`);

  const fresh = fs.readFileSync(logFile, "utf8").trim().split("\n");
  assert.equal(fresh.length, 1);
  assert.equal(JSON.parse(fresh[0]).name, "AFTER-ROTATE");
});

test("appendLocal prunes session dirs older than 14 days, keeps recent ones", () => {
  const root = mkTmp();
  // An OLD session: write it, then backdate its events.jsonl 15 days.
  appendLocal({ name: "old", data: { pluginName: "power-pages", sessionId: "old" } }, { configDir: root });
  const oldLog = sessionLog(root, "power-pages", "old");
  const fifteenDaysAgo = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);
  fs.utimesSync(oldLog, fifteenDaysAgo, fifteenDaysAgo);

  // A NEW session triggers the prune sweep once one is due.
  makeSweepDue(root, "power-pages");
  appendLocal({ name: "new", data: { pluginName: "power-pages", sessionId: "new" } }, { configDir: root });

  assert.ok(!fs.existsSync(path.dirname(oldLog)), "old session dir should be pruned");
  assert.ok(fs.existsSync(sessionLog(root, "power-pages", "new")), "new session kept");
});

test("appendLocal does NOT prune on a repeat append to an existing session", () => {
  const root = mkTmp();
  // Establish an existing session, then age a second session's log past the window.
  appendLocal({ name: "keep", data: { pluginName: "power-pages", sessionId: "keep" } }, { configDir: root });
  appendLocal({ name: "old", data: { pluginName: "power-pages", sessionId: "old" } }, { configDir: root });
  const oldLog = sessionLog(root, "power-pages", "old");
  const fifteenDaysAgo = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);
  fs.utimesSync(oldLog, fifteenDaysAgo, fifteenDaysAgo);

  // A second append to the EXISTING "keep" session must not create a dir, so the
  // sweep is skipped and the aged "old" session survives until a new session starts.
  appendLocal({ name: "keep2", data: { pluginName: "power-pages", sessionId: "keep" } }, { configDir: root });

  assert.ok(fs.existsSync(path.dirname(oldLog)), "old session dir kept — no sweep on repeat append");
});

test("pruneOldSessions removes an orphan dir only when its own mtime is past the window", () => {
  const root = mkTmp();
  const sessionsRoot = pluginLogDir(root, "power-pages");
  // Orphan dir (no events.jsonl) backdated 15 days -> removed.
  const stale = path.join(sessionsRoot, "stale-orphan");
  fs.mkdirSync(stale, { recursive: true });
  const fifteenDaysAgo = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);
  fs.utimesSync(stale, fifteenDaysAgo, fifteenDaysAgo);
  // Fresh orphan dir (no events.jsonl, just created) -> kept (race guard).
  const fresh = path.join(sessionsRoot, "fresh-orphan");
  fs.mkdirSync(fresh, { recursive: true });

  pruneOldSessions(root, "power-pages");

  assert.ok(!fs.existsSync(stale), "stale orphan dir pruned");
  assert.ok(fs.existsSync(fresh), "fresh orphan dir kept");
});

test("pruneOldSessions never throws when the sessions dir does not exist", () => {
  const root = mkTmp();
  pruneOldSessions(root, "never-used-plugin"); // must be a silent no-op
});

test("pruneOldSessions is a silent no-op when configDir is missing", () => {
  // Documented contract is "never throws"; a falsy configDir must not reach path.join.
  pruneOldSessions(undefined, "power-pages");
});

test("latestSessionLog returns null when no sessions exist", () => {
  const root = mkTmp();
  assert.equal(latestSessionLog(root, "power-pages"), null);
});

test("latestSessionLog returns null when configDir is missing", () => {
  // User-facing status path must fail closed rather than throw from path.join.
  assert.equal(latestSessionLog(undefined, "power-pages"), null);
});

test("latestSessionLog returns the most-recently-written session's log", () => {
  const root = mkTmp();
  appendLocal({ name: "A", data: { pluginName: "power-pages", sessionId: "old" } }, { configDir: root });
  appendLocal({ name: "B", data: { pluginName: "power-pages", sessionId: "new" } }, { configDir: root });

  // Make "old" clearly older so mtime ordering is deterministic.
  const tenMinAgo = new Date(Date.now() - 10 * 60 * 1000);
  fs.utimesSync(sessionLog(root, "power-pages", "old"), tenMinAgo, tenMinAgo);

  assert.equal(latestSessionLog(root, "power-pages"), sessionLog(root, "power-pages", "new"));
});

test("latestSessionLog skips session dirs that have no events.jsonl", () => {
  const root = mkTmp();
  // A real session that actually wrote a log.
  appendLocal({ name: "A", data: { pluginName: "power-pages", sessionId: "real" } }, { configDir: root });

  // An orphaned session dir with no events.jsonl (e.g. mkdir succeeded but the
  // process died before the first append). Make it NEWER than the real one so a
  // naive dir-mtime scan would wrongly prefer it — the returned path must still
  // be the real log, because status surfaces this path for the user to share.
  const orphanDir = path.join(pluginLogDir(root, "power-pages"), "orphan");
  fs.mkdirSync(orphanDir, { recursive: true });

  assert.equal(latestSessionLog(root, "power-pages"), sessionLog(root, "power-pages", "real"));
});

test("latestSessionLog returns null when every session dir lacks a log", () => {
  const root = mkTmp();
  fs.mkdirSync(path.join(pluginLogDir(root, "power-pages"), "orphan"), { recursive: true });
  assert.equal(latestSessionLog(root, "power-pages"), null);
});

test("appendLocal does not rotate a session log of exactly ROTATE_BYTES", () => {
  const root = mkTmp();
  const dir = path.join(root, "telemetry", "power-pages", "sessions", "s1");
  fs.mkdirSync(dir, { recursive: true });
  const logFile = path.join(dir, LOG_FILE_NAME);
  // The cap is exclusive: a file of exactly ROTATE_BYTES must keep growing.
  // Changing `>` to `>=` would rotate this file and fail the assertion.
  fs.writeFileSync(logFile, Buffer.alloc(ROTATE_BYTES, 0x78));
  assert.equal(fs.statSync(logFile).size, ROTATE_BYTES);

  appendLocal(
    { name: "STILL", data: { pluginName: "power-pages", sessionId: "s1" } },
    { configDir: root }
  );

  const olds = fs.readdirSync(dir).filter((f) => f.endsWith(".old"));
  assert.equal(olds.length, 0);
  assert.match(fs.readFileSync(logFile, "utf8"), /STILL/);
});

test("appendLocal swallows a failure to append the session log", () => {
  const root = mkTmp();
  const dir = path.join(root, "telemetry", "power-pages", "sessions", "s1");
  // events.jsonl is a directory, so appendFileSync throws. The catch must
  // swallow that — telemetry must not break the caller.
  fs.mkdirSync(path.join(dir, LOG_FILE_NAME), { recursive: true });
  assert.doesNotThrow(() => {
    appendLocal(
      { name: "X", data: { pluginName: "power-pages", sessionId: "s1" } },
      { configDir: root }
    );
  });
  assert.ok(fs.statSync(path.join(dir, LOG_FILE_NAME)).isDirectory());
});

test("pruneOldSessions keeps a session at exactly the retention boundary", () => {
  const root = mkTmp();
  appendLocal(
    { name: "edge", data: { pluginName: "power-pages", sessionId: "edge" } },
    { configDir: root }
  );
  const log = sessionLog(root, "power-pages", "edge");
  const mtime = fs.statSync(log).mtimeMs;
  const windowMs = MAX_LOG_AGE_DAYS * 24 * 60 * 60 * 1000;
  // Strict greater-than: an event last written exactly one window ago is kept.
  pruneOldSessions(root, "power-pages", mtime + windowMs);
  assert.ok(fs.existsSync(log), "exactly the retention window must be kept");
  pruneOldSessions(root, "power-pages", mtime + windowMs + 1);
  assert.equal(fs.existsSync(path.dirname(log)), false, "one millisecond past the window must be pruned");
});

test("pruneOldSessions leaves the session in place when removal throws", () => {
  const root = mkTmp();
  appendLocal(
    { name: "old", data: { pluginName: "power-pages", sessionId: "old" } },
    { configDir: root }
  );
  const oldLog = sessionLog(root, "power-pages", "old");
  const oldDir = path.dirname(oldLog);
  const fifteenDaysAgo = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);
  fs.utimesSync(oldLog, fifteenDaysAgo, fifteenDaysAgo);
  // A locked file makes rmSync throw on some platforms and not others. Force the
  // throw in a child so the best-effort catch is what this test actually hits,
  // without patching fs in the test process.
  const script = path.join(root, "prune-throws.js");
  fs.writeFileSync(
    script,
    [
      '"use strict";',
      'const fs = require("node:fs");',
      "const { pruneOldSessions } = require(" + JSON.stringify(path.join(__dirname, "../lib/local-log")) + ");",
      "let called = false;",
      'fs.rmSync = () => { called = true; throw new Error("locked"); };',
      "pruneOldSessions(" + JSON.stringify(root) + ", \"power-pages\");",
      "if (!called) process.exit(2);",
      "",
    ].join("\n")
  );
  const result = spawnSync(process.execPath, [script], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.ok(fs.existsSync(oldDir), "a failed removal must not delete the session or escape");
});

test("appendLocal tolerates a missing record and still does not throw", () => {
  const root = mkTmp();
  assert.doesNotThrow(() => appendLocal(null, { configDir: root }));
  assert.doesNotThrow(() => appendLocal({}, { configDir: root }));
  assert.ok(fs.existsSync(sessionLog(root, "unknown", "nosession")));
});

test("retention and newest-log selection ignore non-directory entries", () => {
  const root = mkTmp();
  appendLocal(
    { name: "real", data: { pluginName: "power-pages", sessionId: "real" } },
    { configDir: root }
  );
  const sessionsRoot = pluginLogDir(root, "power-pages");
  const stray = path.join(sessionsRoot, "notes.txt");
  fs.writeFileSync(stray, "not a session");
  const fifteenDaysAgo = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);
  fs.utimesSync(stray, fifteenDaysAgo, fifteenDaysAgo);
  pruneOldSessions(root, "power-pages");
  assert.ok(fs.existsSync(stray), "a file in the sessions root is not a session dir");
  assert.equal(latestSessionLog(root, "power-pages"), sessionLog(root, "power-pages", "real"));
});


// --- Bounded retention sweep -------------------------------------------------
// The dispatcher makes a new session per script run, and a machine can hold tens
// of thousands of session dirs. These tests pin the cost model: a new session does
// O(1) file-system work unless a sweep is due, a sweep is due at most once per
// PRUNE_INTERVAL_MS, one sweep is bounded, and a later sweep resumes where it stopped.

test("a new session does not touch existing session dirs when no sweep is due", (t) => {
  const root = mkTmp(t);
  // First session ever: the sweep runs and stamps the "last sweep" marker.
  appendLocal({ name: "first", data: { pluginName: "power-pages", sessionId: "first" } }, { configDir: root });
  const N = 60;
  for (let i = 0; i < N; i++) {
    makeSession(root, "power-pages", `s-${i}`, i % 2 ? 20 * DAY_MS : 0);
  }
  const statSync = t.mock.method(fs, "statSync");
  const lstatSync = t.mock.method(fs, "lstatSync");
  const readdirSync = t.mock.method(fs, "readdirSync");
  const opendirSync = t.mock.method(fs, "opendirSync");

  appendLocal({ name: "next", data: { pluginName: "power-pages", sessionId: "next" } }, { configDir: root });
  const stats = statSync.mock.callCount() + lstatSync.mock.callCount();
  t.mock.restoreAll();

  assert.ok(fs.existsSync(sessionLog(root, "power-pages", "next")), "the new session is still written");
  assert.ok(stats <= 3, `expected O(1) stat calls, saw ${stats} with ${N} sessions on disk`);
  assert.equal(readdirSync.mock.callCount() + opendirSync.mock.callCount(), 0, "no directory listing");
  assert.ok(fs.existsSync(path.join(pluginLogDir(root, "power-pages"), "s-1")), "an expired dir waits for the next due sweep");
});

test("a due sweep removes expired sessions, keeps fresh ones, then waits an interval", (t) => {
  const root = mkTmp(t);
  const old = [1, 2, 3].map((i) => makeSession(root, "power-pages", `old-${i}`, 15 * DAY_MS));
  const fresh = [1, 2].map((i) => makeSession(root, "power-pages", `fresh-${i}`, DAY_MS));
  const orphan = path.join(pluginLogDir(root, "power-pages"), "orphan");
  fs.mkdirSync(orphan);
  const longAgo = new Date(Date.now() - 15 * DAY_MS);
  fs.utimesSync(orphan, longAgo, longAgo);

  // No marker yet: the first new session's sweep is due.
  appendLocal({ name: "new", data: { pluginName: "power-pages", sessionId: "new" } }, { configDir: root });
  for (const dir of [...old, orphan]) assert.equal(fs.existsSync(dir), false, `${dir} should be pruned`);
  for (const dir of fresh) assert.ok(fs.existsSync(dir), `${dir} should be kept`);
  assert.ok(fs.existsSync(path.join(pluginLogDir(root, "power-pages"), PRUNE_STATE_FILE)), "sweep stamps its marker");
  assert.equal(fs.existsSync(path.join(pluginLogDir(root, "power-pages"), PRUNE_LOCK_FILE)), false, "lock released");

  // Within the interval another new session leaves a newly expired dir alone...
  const late = makeSession(root, "power-pages", "late", 15 * DAY_MS);
  appendLocal({ name: "new2", data: { pluginName: "power-pages", sessionId: "new2" } }, { configDir: root });
  assert.ok(fs.existsSync(late), "no sweep before the interval has passed");
  // ...and the first new session after it removes the dir.
  makeSweepDue(root, "power-pages");
  appendLocal({ name: "new3", data: { pluginName: "power-pages", sessionId: "new3" } }, { configDir: root });
  assert.equal(fs.existsSync(late), false, "the next due sweep prunes it");
});

test("a sweep stops at its budget and later sweeps finish the job", (t) => {
  const root = mkTmp(t);
  // Fresh names sort first on file systems that list in name order, so a sweep
  // that restarted from the top each time would never reach the expired dirs.
  const fresh = [0, 1, 2, 3, 4, 5].map((i) => makeSession(root, "power-pages", `a-fresh-${i}`, 0));
  const old = [0, 1, 2, 3, 4, 5].map((i) => makeSession(root, "power-pages", `z-old-${i}`, 15 * DAY_MS));
  const remaining = () => old.filter((dir) => fs.existsSync(dir)).length;

  pruneOldSessions(root, "power-pages", Date.now(), { _maxEntries: 4 });
  assert.ok(remaining() > 0, "one sweep examines at most its entry budget");
  for (let i = 0; i < 5 && remaining() > 0; i++) {
    pruneOldSessions(root, "power-pages", Date.now(), { _maxEntries: 4 });
  }
  assert.equal(remaining(), 0, "later sweeps resume and reach every expired dir");
  for (const dir of fresh) assert.ok(fs.existsSync(dir), `${dir} should be kept`);

  // A spent time budget still examines one queued entry, so every sweep makes
  // progress. Start a new pass with the default budget, then continue it on a zero
  // budget.
  const more = [0, 1, 2].map((i) => makeSession(root, "power-pages", `y-old-${i}`, 15 * DAY_MS));
  pruneOldSessions(root, "power-pages", Date.now(), { _maxEntries: 1 });
  pruneOldSessions(root, "power-pages", Date.now(), { _timeBudgetMs: 0 });
  assert.ok(more.some((dir) => fs.existsSync(dir)), "a zero time budget stops after one entry");
  for (let i = 0; i < 12 && more.some((dir) => fs.existsSync(dir)); i++) {
    pruneOldSessions(root, "power-pages", Date.now(), { _timeBudgetMs: 0 });
  }
  assert.equal(more.filter((dir) => fs.existsSync(dir)).length, 0);
});

test("a sweep that loses the race to another holder skips quietly", (t) => {
  const root = mkTmp(t);
  const old = makeSession(root, "power-pages", "old", 15 * DAY_MS);
  const lock = path.join(pluginLogDir(root, "power-pages"), PRUNE_LOCK_FILE);
  fs.writeFileSync(lock, "");

  assert.doesNotThrow(() =>
    appendLocal({ name: "a", data: { pluginName: "power-pages", sessionId: "a" } }, { configDir: root })
  );
  assert.ok(fs.existsSync(old), "the sweep is left to the lock holder");
  assert.ok(fs.existsSync(lock), "another process's lock is not removed");

  // A holder that died leaves a stale lock: the next due sweep takes it over.
  const staleTime = new Date(Date.now() - PRUNE_STALE_LOCK_MS - 60 * 1000);
  fs.utimesSync(lock, staleTime, staleTime);
  assert.doesNotThrow(() =>
    appendLocal({ name: "b", data: { pluginName: "power-pages", sessionId: "b" } }, { configDir: root })
  );
  assert.equal(fs.existsSync(old), false, "the sweep takes over a stale lock");
  assert.equal(fs.existsSync(lock), false, "and releases it");
});

// A clock that was ahead when a file was stamped, then corrected, leaves the file
// dated in the future. Read naively ("now - mtime"), such a file never ages, and
// clean-up would wait until the clock caught up — hours or, with a bad timestamp, never.
test("a lock dated in the future does not stall clean-up", (t) => {
  const root = mkTmp(t);
  const old = makeSession(root, "power-pages", "old", 15 * DAY_MS);
  const lock = path.join(pluginLogDir(root, "power-pages"), PRUNE_LOCK_FILE);
  fs.writeFileSync(lock, "");
  const ahead = new Date(Date.now() + 2 * 60 * 60 * 1000);
  fs.utimesSync(lock, ahead, ahead);

  assert.doesNotThrow(() =>
    appendLocal({ name: "a", data: { pluginName: "power-pages", sessionId: "a" } }, { configDir: root })
  );
  assert.equal(fs.existsSync(old), false, "the future-dated lock is treated as stale and taken over");
  assert.equal(fs.existsSync(lock), false);
});

test("a sweep marker dated in the future makes a sweep due", (t) => {
  const root = mkTmp(t);
  appendLocal({ name: "first", data: { pluginName: "power-pages", sessionId: "first" } }, { configDir: root });
  const marker = path.join(pluginLogDir(root, "power-pages"), PRUNE_STATE_FILE);
  // Ahead by less than one interval: only a check that tolerates no more than a
  // small skew catches it.
  const ahead = new Date(Date.now() + PRUNE_INTERVAL_MS / 2);
  fs.utimesSync(marker, ahead, ahead);
  const old = makeSession(root, "power-pages", "old", 15 * DAY_MS);

  appendLocal({ name: "next", data: { pluginName: "power-pages", sessionId: "next" } }, { configDir: root });
  assert.equal(fs.existsSync(old), false, "the clock moved back, so the sweep runs");
  assert.ok(fs.statSync(marker).mtimeMs <= Date.now() + 1000, "and the marker is re-stamped with the current time");
});

test("a malformed sweep marker makes a sweep due and restarts from the top; a non-file one blocks clean-up untouched", (t) => {
  const root = mkTmp(t);
  appendLocal({ name: "first", data: { pluginName: "power-pages", sessionId: "first" } }, { configDir: root });
  const marker = path.join(pluginLogDir(root, "power-pages"), PRUNE_STATE_FILE);
  // A sweep killed mid-write leaves a fresh but truncated marker.
  fs.writeFileSync(marker, '{"offs');
  const old = makeSession(root, "power-pages", "old", 15 * DAY_MS);
  appendLocal({ name: "a", data: { pluginName: "power-pages", sessionId: "a" } }, { configDir: root });
  assert.equal(fs.existsSync(old), false, "a malformed marker does not block the sweep");
  assertReadableMarker(marker, "and is rewritten");

  // A folder in the marker's place cannot be replaced by a rename and is not ours to
  // remove: clean-up is skipped, quietly, and the folder is left as it is.
  fs.rmSync(marker, { force: true });
  fs.mkdirSync(marker);
  fs.writeFileSync(path.join(marker, "keep.txt"), "x");
  const old2 = makeSession(root, "power-pages", "old2", 15 * DAY_MS);
  assert.doesNotThrow(() =>
    appendLocal({ name: "b", data: { pluginName: "power-pages", sessionId: "b" } }, { configDir: root })
  );
  assert.ok(fs.existsSync(path.join(marker, "keep.txt")), "the folder is not removed");
  assert.ok(fs.existsSync(old2), "clean-up is skipped");
  assert.equal(fs.existsSync(path.join(pluginLogDir(root, "power-pages"), PRUNE_LOCK_FILE)), false, "lock released");
});

// The marker records a finished pass: no queue in use, pos == queue.
function assertReadableMarker(marker, message) {
  const { gen, queue, pos } = JSON.parse(fs.readFileSync(marker, "utf8"));
  assert.ok(gen === null && Number.isSafeInteger(queue) && pos === queue, message);
}

test("two processes sweeping the same plugin at once neither throw nor leave a lock", { timeout: 60000 }, async (t) => {
  const root = mkTmp(t);
  const old = [];
  for (let i = 0; i < 150; i++) old.push(makeSession(root, "power-pages", `old-${i}`, 15 * DAY_MS));
  const fresh = [0, 1, 2, 3, 4].map((i) => makeSession(root, "power-pages", `fresh-${i}`, 0));
  const script = path.join(root, "race.js");
  fs.writeFileSync(
    script,
    [
      '"use strict";',
      "const { pruneOldSessions } = require(" + JSON.stringify(path.join(__dirname, "../lib/local-log")) + ");",
      "for (let i = 0; i < 20; i++) {",
      "  pruneOldSessions(" + JSON.stringify(root) + ', "power-pages", Date.now(), { _maxEntries: Infinity, _timeBudgetMs: Infinity });',
      "}",
      'process.stdout.write("done");',
      "",
    ].join("\n")
  );
  const run = () =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [script], { cwd: root });
      let out = "";
      let err = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (err += d));
      child.on("close", (code) => resolve({ code, out, err }));
    });
  const results = await Promise.all([run(), run()]);
  for (const r of results) {
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out, "done");
  }
  assert.equal(old.filter((dir) => fs.existsSync(dir)).length, 0, "expired dirs pruned");
  for (const dir of fresh) assert.ok(fs.existsSync(dir), `${dir} should be kept`);
  assert.equal(fs.existsSync(path.join(pluginLogDir(root, "power-pages"), PRUNE_LOCK_FILE)), false);
});

// --- Listing order and size ------------------------------------------------------
// A directory listing can only be read from its start, in whatever order the
// platform yields. These tests serve the listing through fs.opendirSync in an order
// they choose and count what a sweep reads, so they do not depend on the file system.

// Serve every listing of a sessions root in the order `arrange(entries, listing)`
// returns (`listing` counts the listings served so far) and count entries read.
function forceListingOrder(t, arrange) {
  const realReaddir = fs.readdirSync;
  const stats = { listings: 0, read: 0 };
  t.mock.method(fs, "opendirSync", (dir) => {
    const entries = arrange(realReaddir(dir, { withFileTypes: true }), stats.listings++);
    let next = 0;
    return {
      readSync: () => {
        if (next >= entries.length) return null;
        stats.read++;
        return entries[next++];
      },
      closeSync() {},
    };
  });
  return stats;
}

// Small deterministic generator, so a shuffled order is the same on every run.
function seededRandom(seed) {
  return () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
}

const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const LISTING_ORDERS = {
  sorted: (entries) => entries.sort(byName),
  reverse: (entries) => entries.sort(byName).reverse(),
  "shuffled anew on every listing": (entries, listing) => {
    const random = seededRandom(listing + 1);
    entries.sort(byName);
    for (let i = entries.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [entries[i], entries[j]] = [entries[j], entries[i]];
    }
    return entries;
  },
};

for (const [label, arrange] of Object.entries(LISTING_ORDERS)) {
  test(`every expired dir is removed and the listing is not re-read per sweep (${label})`, (t) => {
    const root = mkTmp(t);
    const fresh = [];
    const old = [];
    // Fresh dirs list before the expired ones both in name order and in reverse.
    for (let i = 0; i < 20; i++) {
      fresh.push(makeSession(root, "power-pages", `${i < 10 ? "f" : "z"}-${String(i).padStart(2, "0")}`, 0));
      old.push(makeSession(root, "power-pages", `o-${String(i).padStart(2, "0")}`, 15 * DAY_MS));
    }
    for (let i = 0; i < 3; i++) fs.writeFileSync(path.join(pluginLogDir(root, "power-pages"), `note-${i}.txt`), "");
    const entries = fs.readdirSync(pluginLogDir(root, "power-pages")).length;
    const stats = forceListingOrder(t, arrange);

    let sweeps = 0;
    while (sweeps < 40 && old.some((dir) => fs.existsSync(dir))) {
      pruneOldSessions(root, "power-pages", Date.now(), { _maxEntries: 4 });
      sweeps++;
    }
    assert.equal(old.filter((dir) => fs.existsSync(dir)).length, 0, `expired dirs left after ${sweeps} sweeps`);
    for (const dir of fresh) assert.ok(fs.existsSync(dir), `${dir} should be kept`);
    // A cursor into the listing re-reads everything before it on every sweep: a
    // hundred entries or more here. Reading the listing once per pass costs one listing (plus
    // the sweep's own lock, marker and queue files).
    assert.ok(stats.read <= entries + 3, `${sweeps} sweeps read ${stats.read} listing entries for ${entries} entries`);
  });
}

test("a resumed sweep on a large, slow directory lists nothing and examines exactly the next names", (t) => {
  const root = mkTmp(t);
  const sessionsRoot = pluginLogDir(root, "power-pages");
  fs.mkdirSync(sessionsRoot, { recursive: true });
  // 50,000 entries that exist only in the listing: examining one finds nothing to
  // remove, so every sweep stays within its entry cap rather than its time budget.
  const N = 50000;
  const names = [];
  for (let i = 0; i < N; i++) names.push(`s-${String(i).padStart(6, "0")}`);
  let slow = false;
  let listings = 0;
  let read = 0;
  t.mock.method(fs, "opendirSync", () => {
    listings++;
    let next = 0;
    return {
      readSync: () => {
        if (next >= N) return null;
        // A slow disk or network share: 0.2 ms per entry once `slow` is set, so
        // listing up to a resumed sweep's place would take seconds.
        if (slow) for (const until = performance.now() + 0.2; performance.now() < until; );
        read++;
        const name = names[next++];
        return { name, isDirectory: () => true };
      },
      closeSync() {},
    };
  });
  const examined = recordExaminations(t, sessionsRoot);
  const queueBytes = countQueueReads(t);
  // A budget far above a resumed sweep's real cost (a few ms) keeps the timing check
  // stable on a busy machine, and far below what listing 50,000 slow entries takes.
  const opts = { _maxEntries: 500, _timeBudgetMs: 1000 };

  pruneOldSessions(root, "power-pages", Date.now(), opts); // a new pass lists the directory
  assert.deepEqual(examined.names, names.slice(0, 500));
  slow = true;
  for (let sweep = 1; sweep <= 3; sweep++) {
    listings = 0;
    read = 0;
    examined.names = [];
    examined.firstAt = null;
    queueBytes.total = 0;
    const start = performance.now();
    pruneOldSessions(root, "power-pages", Date.now(), opts);
    assert.equal(listings, 0, "a resumed sweep does not list the directory");
    assert.equal(read, 0);
    // Which names, not just how many: a resume that restarted at the top of the
    // queue, or anywhere but its saved offset, examines other names.
    assert.deepEqual(examined.names, names.slice(500 * sweep, 500 * (sweep + 1)), `sweep ${sweep} resumes at its offset`);
    assert.ok(examined.firstAt - start < opts._timeBudgetMs, `first entry examined after ${examined.firstAt - start} ms`);
    // Each queued name is "s-000000\n" (9 bytes); a sweep reads its 500 names plus
    // at most one chunk of read-ahead and the queue's one-line header.
    assert.ok(queueBytes.total <= 500 * 9 + 4096 + 64, `read ${queueBytes.total} queue bytes for 500 names`);
  }
});

test("dirs added or removed between sweeps neither stall a pass nor break it", (t) => {
  const root = mkTmp(t);
  const middle = [];
  const old = [];
  for (let i = 0; i < 8; i++) {
    middle.push(makeSession(root, "power-pages", `m-${i}`, 0));
    old.push(makeSession(root, "power-pages", `x-${i}`, 15 * DAY_MS));
  }
  forceListingOrder(t, LISTING_ORDERS.sorted);
  const added = [];
  for (let sweep = 0; sweep < 20 && old.some((dir) => fs.existsSync(dir)); sweep++) {
    pruneOldSessions(root, "power-pages", Date.now(), { _maxEntries: 4 });
    // New sessions that list before everything else: a position cursor would land
    // on the same dirs every sweep and never reach x-*.
    for (let i = 0; i < 4; i++) {
      added.push(makeSession(root, "power-pages", `a-${sweep}-${i}`, i === 0 ? 15 * DAY_MS : 0));
    }
    // A dir already listed for this pass is removed by someone else.
    if (sweep === 0) fs.rmSync(middle.pop(), { recursive: true, force: true });
  }
  assert.equal(old.filter((dir) => fs.existsSync(dir)).length, 0, "the pass reached every expired dir");

  // Dirs added mid-pass are listed by the next pass.
  const addedOld = added.filter((dir) => /-0$/.test(dir));
  for (let sweep = 0; sweep < 40 && addedOld.some((dir) => fs.existsSync(dir)); sweep++) {
    pruneOldSessions(root, "power-pages", Date.now(), { _maxEntries: 4 });
  }
  assert.equal(addedOld.filter((dir) => fs.existsSync(dir)).length, 0, "expired dirs added mid-pass are removed later");
  for (const dir of [...middle, ...added.filter((dir) => !/-0$/.test(dir))]) {
    assert.ok(fs.existsSync(dir), `${dir} should be kept`);
  }
});

test("non-session entries count towards the listing cap, and gone dirs towards the entry cap", (t) => {
  const root = mkTmp(t);
  const sessionsRoot = pluginLogDir(root, "power-pages");
  fs.mkdirSync(sessionsRoot, { recursive: true });
  for (let i = 0; i < 10; i++) fs.writeFileSync(path.join(sessionsRoot, `a-note-${i}.txt`), "");
  const gone = [0, 1, 2].map((i) => makeSession(root, "power-pages", `b-${i}`, 0));
  const expired = [0, 1, 2].map((i) => makeSession(root, "power-pages", `c-${i}`, 15 * DAY_MS));
  const stats = forceListingOrder(t, LISTING_ORDERS.sorted);

  // The sweep's lock and the files list first: a listing capped at 5 entries reads
  // no session dir at all.
  pruneOldSessions(root, "power-pages", Date.now(), { _maxEntries: 1, _maxListed: 5 });
  assert.equal(stats.read, 5, "skipped files count towards the listing cap");

  // That pass found nothing to queue; the next lists every entry, then two of its
  // queued dirs disappear.
  pruneOldSessions(root, "power-pages", Date.now(), { _maxEntries: 1 }); // examines b-0
  for (const dir of gone.slice(1)) fs.rmSync(dir, { recursive: true, force: true });
  pruneOldSessions(root, "power-pages", Date.now(), { _maxEntries: 2 });
  assert.ok(fs.existsSync(expired[0]), "checking the two gone dirs used up this sweep's cap");
  pruneOldSessions(root, "power-pages", Date.now(), { _maxEntries: 3 });
  assert.equal(expired.filter((dir) => fs.existsSync(dir)).length, 0);
});

// --- Listing continuation, control files and the lock ------------------------------

// Record which session entries a sweep examines (each examination starts with an
// lstat of the entry), in order, and when the first one happened.
function recordExaminations(t, sessionsRoot) {
  const realLstat = fs.lstatSync;
  const record = { names: [], firstAt: null };
  t.mock.method(fs, "lstatSync", (p, ...rest) => {
    const name = path.basename(String(p));
    if (path.dirname(String(p)) === sessionsRoot && !name.startsWith(".")) {
      record.names.push(name);
      if (record.firstAt === null) record.firstAt = performance.now();
    }
    return realLstat(p, ...rest);
  });
  return record;
}

// Count the bytes read from the queue file.
function countQueueReads(t) {
  const realOpen = fs.openSync;
  const realRead = fs.readSync;
  const realClose = fs.closeSync;
  const fds = new Set();
  const stats = { total: 0 };
  t.mock.method(fs, "openSync", (p, ...rest) => {
    const fd = realOpen(p, ...rest);
    if (path.basename(String(p)) === PRUNE_QUEUE_FILE) fds.add(fd);
    return fd;
  });
  t.mock.method(fs, "readSync", (fd, ...rest) => {
    const read = realRead(fd, ...rest);
    if (fds.has(fd)) stats.total += read;
    return read;
  });
  t.mock.method(fs, "closeSync", (fd) => {
    fds.delete(fd);
    return realClose(fd);
  });
  return stats;
}

const isLink = (p) => fs.lstatSync(p).isSymbolicLink();

for (const label of ["sorted", "reverse"]) {
  test(`a listing cut short continues where it stopped: one round reaches every dir once (${label})`, (t) => {
    const root = mkTmp(t);
    const sessionsRoot = pluginLogDir(root, "power-pages");
    const fresh = [];
    const old = [];
    for (let i = 0; i < 30; i++) {
      const dir = makeSession(root, "power-pages", `d-${String(i).padStart(2, "0")}`, i % 3 === 0 ? 15 * DAY_MS : 0);
      (i % 3 === 0 ? old : fresh).push(dir);
    }
    for (let i = 0; i < 3; i++) fs.writeFileSync(path.join(sessionsRoot, `note-${i}.txt`), "");
    const entries = fs.readdirSync(sessionsRoot).length;
    const stats = forceListingOrder(t, LISTING_ORDERS[label]);
    const examined = recordExaminations(t, sessionsRoot);
    // Each listing reads at most 7 entries, far fewer than the directory holds: a
    // pass that restarted at the top would never get past the first few dirs.
    const opts = { _maxEntries: 3, _maxListed: 7 };

    let sweeps = 0;
    while (sweeps < 100 && old.some((dir) => fs.existsSync(dir))) {
      const before = examined.names.length;
      pruneOldSessions(root, "power-pages", Date.now(), opts);
      assert.ok(examined.names.length - before <= opts._maxEntries, "skipped entries are not examined");
      sweeps++;
    }
    assert.equal(old.filter((dir) => fs.existsSync(dir)).length, 0, `expired dirs left after ${sweeps} sweeps`);
    for (const dir of fresh) assert.ok(fs.existsSync(dir), `${dir} should be kept`);
    // Removing a dir moves every later entry one place up the listing; without
    // allowing for that, the dir on a segment boundary would be skipped this round
    // and another examined twice.
    assert.equal(new Set(examined.names).size, examined.names.length, "no dir examined twice in one round");
    // The sweep's own three files may take listing slots too.
    assert.ok(stats.listings <= Math.ceil((entries + 3) / opts._maxListed) + 1, `${stats.listings} listings`);
  });
}

test("files that always list first cannot starve the dirs after them", (t) => {
  const root = mkTmp(t);
  const sessionsRoot = pluginLogDir(root, "power-pages");
  fs.mkdirSync(sessionsRoot, { recursive: true });
  for (let i = 0; i < 5; i++) fs.writeFileSync(path.join(sessionsRoot, `a-${i}.txt`), "");
  const old = makeSession(root, "power-pages", "z-old", 15 * DAY_MS);
  forceListingOrder(t, LISTING_ORDERS.sorted);
  for (let sweep = 0; sweep < 3 && fs.existsSync(old); sweep++) {
    pruneOldSessions(root, "power-pages", Date.now(), { _maxListed: 5 });
  }
  assert.equal(fs.existsSync(old), false, "the next pass continues after the files the first one read");
});

const CHANGING_ORDERS = {
  "sorted and reverse in turn": (entries, listing) =>
    listing % 2 ? LISTING_ORDERS.reverse(entries) : LISTING_ORDERS.sorted(entries),
  "shuffled anew on every listing": LISTING_ORDERS["shuffled anew on every listing"],
};

// Coverage is guaranteed only for a listing order that is stable between passes; for
// one that changes it is best-effort. These tests pin that the orders below, as it
// happens, still reach every expired dir — not that every changing order would.
for (const [label, arrange] of Object.entries(CHANGING_ORDERS)) {
  test(`best-effort: these changing listing orders still reach every expired dir (${label})`, (t) => {
    const root = mkTmp(t);
    const fresh = [];
    const old = [];
    for (let i = 0; i < 40; i++) {
      const dir = makeSession(root, "power-pages", `d-${String(i).padStart(2, "0")}`, i % 4 === 1 ? 15 * DAY_MS : 0);
      (i % 4 === 1 ? old : fresh).push(dir);
    }
    forceListingOrder(t, arrange);
    let sweeps = 0;
    while (sweeps < 200 && old.some((dir) => fs.existsSync(dir))) {
      pruneOldSessions(root, "power-pages", Date.now(), { _maxListed: 7 });
      sweeps++;
    }
    assert.equal(old.filter((dir) => fs.existsSync(dir)).length, 0, `expired dirs left after ${sweeps} sweeps`);
    for (const dir of fresh) assert.ok(fs.existsSync(dir), `${dir} should be kept`);
  });
}

test("the queue file exists only while a pass is in progress", (t) => {
  const root = mkTmp(t);
  const queue = path.join(pluginLogDir(root, "power-pages"), PRUNE_QUEUE_FILE);
  [0, 1, 2].map((i) => makeSession(root, "power-pages", `a-${i}`, 15 * DAY_MS));
  pruneOldSessions(root, "power-pages");
  assert.equal(fs.existsSync(queue), false, "a pass finished in one sweep writes no queue");

  const old = [0, 1, 2, 3, 4, 5].map((i) => makeSession(root, "power-pages", `b-${i}`, 15 * DAY_MS));
  pruneOldSessions(root, "power-pages", Date.now(), { _maxEntries: 2 });
  assert.ok(fs.existsSync(queue), "a pass left unfinished saves the rest");
  for (let i = 0; i < 5 && old.some((dir) => fs.existsSync(dir)); i++) {
    pruneOldSessions(root, "power-pages", Date.now(), { _maxEntries: 2 });
  }
  assert.equal(old.filter((dir) => fs.existsSync(dir)).length, 0);
  assert.equal(fs.existsSync(queue), false, "the finished queue is deleted");
});

test("a queue path holding a folder or a link is never read, replaced or removed, and the interval advances", (t) => {
  for (const kind of ["folder", "link"]) {
    const root = mkTmp(t);
    const sessionsRoot = pluginLogDir(root, "power-pages");
    makeSession(root, "power-pages", "old", 15 * DAY_MS);
    const queue = path.join(sessionsRoot, PRUNE_QUEUE_FILE);
    const outside = path.join(root, "outside");
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, "keep.txt"), "x");
    if (kind === "folder") {
      fs.mkdirSync(queue);
      fs.writeFileSync(path.join(queue, "keep.txt"), "x");
    } else {
      fs.symlinkSync(outside, queue, "junction");
    }

    assert.doesNotThrow(() => pruneOldSessions(root, "power-pages"));
    assert.ok(fs.existsSync(path.join(queue, "keep.txt")), `${kind}: left as it was`);
    assert.equal(isLink(queue), kind === "link", `${kind}: not replaced`);
    assert.deepEqual(fs.readdirSync(outside), ["keep.txt"], `${kind}: nothing written through it`);
    const marker = path.join(sessionsRoot, PRUNE_STATE_FILE);
    assert.ok(Math.abs(fs.statSync(marker).mtimeMs - Date.now()) < 60 * 1000, `${kind}: the sweep is recorded`);

    // ...so a new session within the interval does not sweep again.
    const opendirSync = t.mock.method(fs, "opendirSync");
    appendLocal({ name: "next", data: { pluginName: "power-pages", sessionId: "next" } }, { configDir: root });
    assert.equal(opendirSync.mock.callCount(), 0, `${kind}: the interval advanced`);
    t.mock.restoreAll();
  }
});

test("an unreadable queue never throws out of the sweep: it relists and the interval advances", (t) => {
  const root = mkTmp(t);
  const old = [0, 1, 2, 3, 4, 5].map((i) => makeSession(root, "power-pages", `s-${i}`, 15 * DAY_MS));
  pruneOldSessions(root, "power-pages", Date.now(), { _maxEntries: 1 });
  makeSweepDue(root, "power-pages");
  const realOpen = fs.openSync;
  t.mock.method(fs, "openSync", (p, ...rest) => {
    if (path.basename(String(p)) === PRUNE_QUEUE_FILE) {
      throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    }
    return realOpen(p, ...rest);
  });
  assert.doesNotThrow(() => pruneOldSessions(root, "power-pages", Date.now(), { _maxEntries: 2 }));
  t.mock.restoreAll();

  const sessionsRoot = pluginLogDir(root, "power-pages");
  const marker = path.join(sessionsRoot, PRUNE_STATE_FILE);
  assert.ok(Math.abs(fs.statSync(marker).mtimeMs - Date.now()) < 60 * 1000, "the sweep is recorded");
  assert.equal(old.filter((dir) => fs.existsSync(dir)).length, 3, "a new pass examined two more dirs");
  assert.equal(fs.existsSync(path.join(sessionsRoot, PRUNE_LOCK_FILE)), false, "lock released");
});

test("a session entry that has become a link is skipped, never judged or removed through", (t) => {
  const root = mkTmp(t);
  const sessionsRoot = pluginLogDir(root, "power-pages");
  const old = [0, 1, 2, 3].map((i) => makeSession(root, "power-pages", `s-${i}`, 15 * DAY_MS));
  forceListingOrder(t, LISTING_ORDERS.sorted);
  pruneOldSessions(root, "power-pages", Date.now(), { _maxEntries: 1 }); // queues s-1..s-3

  // An expired-looking folder elsewhere, linked in place of a queued session.
  const outside = path.join(root, "outside");
  fs.mkdirSync(outside);
  const outsideLog = path.join(outside, LOG_FILE_NAME);
  fs.writeFileSync(outsideLog, "{}\n");
  const longAgo = new Date(Date.now() - 15 * DAY_MS);
  fs.utimesSync(outsideLog, longAgo, longAgo);
  fs.rmSync(old[2], { recursive: true, force: true });
  fs.symlinkSync(outside, old[2], "junction");

  for (let i = 0; i < 4; i++) pruneOldSessions(root, "power-pages", Date.now(), { _maxEntries: 1 });
  assert.equal(fs.existsSync(old[1]) || fs.existsSync(old[3]), false, "the real expired dirs are removed");
  assert.ok(isLink(old[2]), "the link is not removed");
  assert.ok(fs.existsSync(outsideLog), "nor anything it points to");
  assert.ok(fs.readdirSync(sessionsRoot).includes("s-2"));
});

test("a marker that is a link is never followed, written through or removed", (t) => {
  const root = mkTmp(t);
  const sessionsRoot = pluginLogDir(root, "power-pages");
  const old = makeSession(root, "power-pages", "old", 15 * DAY_MS);
  const outside = path.join(root, "outside");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "keep.txt"), "x");
  const marker = path.join(sessionsRoot, PRUNE_STATE_FILE);
  fs.symlinkSync(outside, marker, "junction");

  assert.doesNotThrow(() => pruneOldSessions(root, "power-pages"));
  assert.ok(isLink(marker), "the link stays");
  assert.deepEqual(fs.readdirSync(outside), ["keep.txt"], "nothing written through it");
  assert.ok(fs.existsSync(old), "clean-up is skipped");
});

test("a queue replaced by another of the same size is not resumed, and an oversized marker is not trusted", (t) => {
  const root = mkTmp(t);
  const sessionsRoot = pluginLogDir(root, "power-pages");
  for (let i = 0; i < 8; i++) makeSession(root, "power-pages", `s-${i}`, 0);
  const stats = forceListingOrder(t, LISTING_ORDERS.sorted);
  pruneOldSessions(root, "power-pages", Date.now(), { _maxEntries: 1 });
  assert.equal(stats.listings, 1);

  // Same bytes in another order: same size, different file.
  const queue = path.join(sessionsRoot, PRUNE_QUEUE_FILE);
  const before = fs.readFileSync(queue, "latin1");
  const after = before.split("\n").slice(0, -1).reverse().join("\n") + "\n";
  assert.equal(after.length, before.length);
  fs.writeFileSync(queue, after, "latin1");
  pruneOldSessions(root, "power-pages", Date.now(), { _maxEntries: 1 });
  assert.equal(stats.listings, 2, "a queue the marker does not describe starts a new pass");

  // A fresh marker padded far past any real one: valid JSON, but not read.
  const marker = path.join(sessionsRoot, PRUNE_STATE_FILE);
  fs.writeFileSync(marker, JSON.stringify({ gen: null, queue: 0, pos: 0, listed: 0 }) + " ".repeat(1 << 20));
  appendLocal({ name: "next", data: { pluginName: "power-pages", sessionId: "next" } }, { configDir: root });
  assert.equal(stats.listings, 3, "an oversized marker counts as malformed, so the sweep is due");
  assert.ok(fs.statSync(marker).size < 512, "and is rewritten");
});

test("a stale-lock takeover never removes a lock another process has just re-created", (t) => {
  const root = mkTmp(t);
  const sessionsRoot = pluginLogDir(root, "power-pages");
  const old = makeSession(root, "power-pages", "old", 15 * DAY_MS);
  const lock = path.join(sessionsRoot, PRUNE_LOCK_FILE);
  fs.writeFileSync(lock, "dead");
  const staleTime = new Date(Date.now() - PRUNE_STALE_LOCK_MS - 60 * 1000);
  fs.utimesSync(lock, staleTime, staleTime);
  // Right after this process judges the lock stale, another process removes it and
  // creates its own.
  let replaced = false;
  const replaceAfter = (real) => (p, ...rest) => {
    const result = real(p, ...rest);
    if (!replaced && String(p) === lock) {
      replaced = true;
      fs.unlinkSync(lock);
      fs.writeFileSync(lock, "other");
    }
    return result;
  };
  t.mock.method(fs, "lstatSync", replaceAfter(fs.lstatSync));
  t.mock.method(fs, "statSync", replaceAfter(fs.statSync));
  pruneOldSessions(root, "power-pages");
  t.mock.restoreAll();

  assert.ok(replaced);
  assert.equal(fs.readFileSync(lock, "utf8"), "other", "the other process's lock is in place");
  assert.ok(fs.existsSync(old), "and this process left the sweep to it");
  assert.deepEqual(fs.readdirSync(sessionsRoot).filter((name) => name.endsWith(".tmp")), []);
});

test("a sweep releases only the lock it created", (t) => {
  const root = mkTmp(t);
  makeSession(root, "power-pages", "old", 15 * DAY_MS);
  const lock = path.join(pluginLogDir(root, "power-pages"), PRUNE_LOCK_FILE);
  // Mid-sweep another process takes the lock over (as it would a stale one).
  const realOpendir = fs.opendirSync;
  t.mock.method(fs, "opendirSync", (...args) => {
    fs.unlinkSync(lock);
    fs.writeFileSync(lock, "other");
    return realOpendir(...args);
  });
  pruneOldSessions(root, "power-pages");
  t.mock.restoreAll();
  assert.equal(fs.readFileSync(lock, "utf8"), "other", "another process's lock is not released");
});

// --- Eligibility, stray files, queue bounds, stale queues, overlapping sweeps -------

test("an old dir whose events.jsonl is not a regular file is kept, not judged by the dir's own date", (t) => {
  const root = mkTmp(t);
  const sessionsRoot = pluginLogDir(root, "power-pages");
  const longAgo = new Date(Date.now() - 15 * DAY_MS);
  const freshFile = path.join(root, "fresh.jsonl");
  fs.writeFileSync(freshFile, "{}\n");
  const kept = {};
  for (const kind of ["link", "folder"]) {
    const dir = path.join(sessionsRoot, `s-${kind}`);
    fs.mkdirSync(dir, { recursive: true });
    const log = path.join(dir, LOG_FILE_NAME);
    if (kind === "folder") {
      fs.mkdirSync(log);
    } else {
      try {
        fs.symlinkSync(freshFile, log, "file");
      } catch {
        // No file-symlink privilege (Windows without Developer Mode): a junction to a
        // fresh folder is a link too.
        const freshDir = path.join(root, "fresh-dir");
        fs.mkdirSync(freshDir, { recursive: true });
        fs.symlinkSync(freshDir, log, "junction");
      }
    }
    fs.utimesSync(dir, longAgo, longAgo);
    kept[kind] = dir;
  }
  const expired = makeSession(root, "power-pages", "s-expired", 15 * DAY_MS);
  pruneOldSessions(root, "power-pages");
  assert.equal(fs.existsSync(expired), false, "a real expired dir is removed");
  for (const [kind, dir] of Object.entries(kept)) assert.ok(fs.existsSync(dir), `the dir whose log is a ${kind} is kept`);
  assert.ok(fs.existsSync(freshFile), "nothing outside is touched");
});

test("stray clean-up removes only this code's own temporary control files", (t) => {
  const root = mkTmp(t);
  const sessionsRoot = pluginLogDir(root, "power-pages");
  makeSession(root, "power-pages", "s-0", 0);
  const hex = "0123456789abcdef";
  const own = [`.prune-state.json.${hex}.tmp`, `.prune-queue.${hex}.tmp`, `.prune.lock.${hex}.tmp`];
  const foreign = [`.prune-other.${hex}.tmp`, `.prune-state.jsonx.${hex}.tmp`, `.prunes.${hex}.tmp`];
  const longAgo = new Date(Date.now() - PRUNE_STALE_LOCK_MS - 60 * 1000);
  for (const name of [...own, ...foreign]) {
    fs.writeFileSync(path.join(sessionsRoot, name), "x");
    fs.utimesSync(path.join(sessionsRoot, name), longAgo, longAgo);
  }
  pruneOldSessions(root, "power-pages");
  const left = fs.readdirSync(sessionsRoot);
  for (const name of own) assert.ok(!left.includes(name), `${name} is removed`);
  for (const name of foreign) assert.ok(left.includes(name), `${name} is not this code's and is kept`);
});

test("stray clean-up stops at the sweep's deadline and finishes on later sweeps", (t) => {
  const root = mkTmp(t);
  const sessionsRoot = pluginLogDir(root, "power-pages");
  makeSession(root, "power-pages", "s-0", 0);
  const strays = Array.from({ length: 6 }, (_, i) => `${PRUNE_STATE_FILE}.${String(i).repeat(16)}.tmp`);
  const longAgo = new Date(Date.now() - PRUNE_STALE_LOCK_MS - 60 * 1000);
  for (const name of strays) {
    fs.writeFileSync(path.join(sessionsRoot, name), "x");
    fs.utimesSync(path.join(sessionsRoot, name), longAgo, longAgo);
  }
  // The sweep's clock is driven by the test, not by real time: it stands still until
  // the first check of a stray, and each stray's first check costs 40 ms, as on a slow
  // share. With a 100 ms budget the strays checked start at 0, 40 and 80 ms; the
  // fourth would start at 120 ms, past the deadline, so exactly three are handled.
  let clock = 0;
  t.mock.method(performance, "now", () => clock);
  const checked = new Set();
  const realLstat = fs.lstatSync;
  t.mock.method(fs, "lstatSync", (p, ...rest) => {
    const name = path.basename(String(p));
    if (strays.includes(name) && !checked.has(name)) {
      checked.add(name);
      clock += 40;
    }
    return realLstat(p, ...rest);
  });
  pruneOldSessions(root, "power-pages", Date.now(), { _timeBudgetMs: 100 });
  t.mock.restoreAll();
  const left = () => fs.readdirSync(sessionsRoot).filter((name) => strays.includes(name));
  assert.equal(checked.size, 3, "strays are started only before the deadline");
  assert.equal(left().length, 3, "each stray started is removed; the rest wait for a later sweep");
  pruneOldSessions(root, "power-pages", Date.now(), { _timeBudgetMs: Number.MAX_SAFE_INTEGER });
  assert.deepEqual(left(), [], "a sweep with budget left removes the rest");
});

test("a failed exclusive create never removes a temporary file this sweep did not create", (t) => {
  const root = mkTmp(t);
  const sessionsRoot = pluginLogDir(root, "power-pages");
  makeSession(root, "power-pages", "old", 15 * DAY_MS);
  // Every random id this process draws is the same, so the marker's temporary name is
  // known in advance; another writer already holds it.
  t.mock.method(crypto, "randomBytes", (n) => Buffer.alloc(n, 0xab));
  const theirs = path.join(sessionsRoot, `${PRUNE_STATE_FILE}.${"ab".repeat(8)}.tmp`);
  fs.writeFileSync(theirs, "theirs");
  assert.doesNotThrow(() => pruneOldSessions(root, "power-pages"));
  t.mock.restoreAll();
  assert.equal(fs.readFileSync(theirs, "utf8"), "theirs", "the other writer's file is left alone");
  assert.equal(fs.existsSync(path.join(sessionsRoot, PRUNE_LOCK_FILE)), false, "the lock is still released");
});

test("a lock is published with its token, and still works where hard links do not", (t) => {
  const root = mkTmp(t);
  const sessionsRoot = pluginLogDir(root, "power-pages");
  const lock = path.join(sessionsRoot, PRUNE_LOCK_FILE);
  const seen = [];
  const realOpendir = fs.opendirSync;
  t.mock.method(fs, "opendirSync", (...args) => {
    seen.push(fs.readFileSync(lock, "utf8"));
    return realOpendir(...args);
  });
  const old = makeSession(root, "power-pages", "old", 15 * DAY_MS);
  pruneOldSessions(root, "power-pages");
  assert.match(seen[0], /^[0-9a-f]{16}$/, "the lock held its token while the sweep ran");
  assert.equal(fs.existsSync(old), false);

  const old2 = makeSession(root, "power-pages", "old2", 15 * DAY_MS);
  t.mock.method(fs, "linkSync", () => {
    throw Object.assign(new Error("EPERM: operation not permitted, link"), { code: "EPERM" });
  });
  pruneOldSessions(root, "power-pages");
  t.mock.restoreAll();
  assert.match(seen[1], /^[0-9a-f]{16}$/, "the fallback lock holds its token too");
  assert.equal(fs.existsSync(old2), false, "the fallback sweep ran");
  assert.deepEqual(fs.readdirSync(sessionsRoot).filter((name) => name.startsWith(".prune.lock")), []);
});

test("a resumed sweep reads each queued byte once: long names cost no re-reads", (t) => {
  const root = mkTmp(t);
  const sessionsRoot = pluginLogDir(root, "power-pages");
  fs.mkdirSync(sessionsRoot, { recursive: true });
  // 240-character names: a 4 KiB read ends mid-line every 17 names or so. Names need
  // not exist; a missing dir still counts as examined.
  const names = Array.from({ length: 3000 }, (_, i) => "x".repeat(234) + String(i).padStart(6, "0"));
  const gen = "0123456789abcdef";
  const header = `prune-queue ${gen}\n`;
  const body = header + names.join("\n") + "\n";
  fs.writeFileSync(path.join(sessionsRoot, PRUNE_QUEUE_FILE), body, "latin1");
  const marker = path.join(sessionsRoot, PRUNE_STATE_FILE);
  fs.writeFileSync(marker, JSON.stringify({ gen, queue: body.length, pos: header.length, listed: 0 }));
  const reads = countQueueReads(t);
  pruneOldSessions(root, "power-pages", Date.now(), { _maxEntries: 2000, _timeBudgetMs: 60 * 1000 });
  t.mock.restoreAll();
  const consumed = 2000 * 241;
  assert.equal(JSON.parse(fs.readFileSync(marker, "utf8")).pos, header.length + consumed, "2,000 names examined");
  // The header check, the 2,000 lines, and at most one chunk of read-ahead.
  assert.ok(reads.total <= header.length + consumed + 4096, `${reads.total} bytes read for ${consumed} bytes of names`);
});

test("a queue that could not be deleted when its pass finished is removed by the next sweep", (t) => {
  const root = mkTmp(t);
  const sessionsRoot = pluginLogDir(root, "power-pages");
  const queue = path.join(sessionsRoot, PRUNE_QUEUE_FILE);
  const marker = path.join(sessionsRoot, PRUNE_STATE_FILE);
  for (let i = 0; i < 6; i++) makeSession(root, "power-pages", `a-${i}`, 15 * DAY_MS);
  pruneOldSessions(root, "power-pages", Date.now(), { _maxEntries: 2 });
  assert.ok(fs.existsSync(queue));

  // The pass finishes, but its queue cannot be deleted (held open elsewhere, say).
  const realUnlink = fs.unlinkSync;
  t.mock.method(fs, "unlinkSync", (p, ...rest) => {
    if (String(p) === queue) throw Object.assign(new Error("EBUSY: resource busy"), { code: "EBUSY" });
    return realUnlink(p, ...rest);
  });
  pruneOldSessions(root, "power-pages", Date.now(), { _maxEntries: 10 });
  t.mock.restoreAll();
  assert.ok(fs.existsSync(queue), "left behind");
  assert.equal(JSON.parse(fs.readFileSync(marker, "utf8")).gen, null, "and recorded as not in use");

  // The next sweep deletes it first, even though its own pass needs a queue it
  // cannot write.
  for (let i = 0; i < 6; i++) makeSession(root, "power-pages", `b-${i}`, 0);
  const realOpen = fs.openSync;
  t.mock.method(fs, "openSync", (p, ...rest) => {
    if (path.basename(String(p)).startsWith(`${PRUNE_QUEUE_FILE}.`)) {
      throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    }
    return realOpen(p, ...rest);
  });
  pruneOldSessions(root, "power-pages", Date.now(), { _maxEntries: 1 });
  t.mock.restoreAll();
  assert.equal(fs.existsSync(queue), false, "the stale queue is gone");
});

test("two sweeps that overlap neither throw, remove a dir one sweep would keep, nor leave a mismatched queue", (t) => {
  const root = mkTmp(t);
  const sessionsRoot = pluginLogDir(root, "power-pages");
  const lock = path.join(sessionsRoot, PRUNE_LOCK_FILE);
  const marker = path.join(sessionsRoot, PRUNE_STATE_FILE);
  const queue = path.join(sessionsRoot, PRUNE_QUEUE_FILE);
  const fresh = [];
  const old = [];
  for (let i = 0; i < 16; i++) {
    fresh.push(makeSession(root, "power-pages", `f-${String(i).padStart(2, "0")}`, 0));
    old.push(makeSession(root, "power-pages", `o-${String(i).padStart(2, "0")}`, 15 * DAY_MS));
  }
  fs.writeFileSync(path.join(sessionsRoot, "notes.txt"), "keep");
  forceListingOrder(t, LISTING_ORDERS.sorted);
  // Part-way through a sweep, its lock is lost (an owner paused past the stale age and
  // taken over, or released by mistake) and a second sweep runs to completion before
  // the first one goes on.
  const realLstat = fs.lstatSync;
  let nested = false;
  let overlaps = 0;
  t.mock.method(fs, "lstatSync", (p, ...rest) => {
    if (!nested && overlaps < 8 && path.basename(String(p)) === LOG_FILE_NAME) {
      nested = true;
      overlaps++;
      try {
        try {
          fs.unlinkSync(lock);
        } catch {
          // already gone
        }
        assert.doesNotThrow(() => pruneOldSessions(root, "power-pages", Date.now(), { _maxEntries: 3 }));
      } finally {
        nested = false;
      }
    }
    return realLstat(p, ...rest);
  });
  let sweeps = 0;
  while (sweeps < 40 && old.some((dir) => fs.existsSync(dir))) {
    assert.doesNotThrow(() => pruneOldSessions(root, "power-pages", Date.now(), { _maxEntries: 3 }));
    sweeps++;
    for (const dir of fresh) assert.ok(fs.existsSync(dir), `${dir} should be kept (sweep ${sweeps})`);
    // A queue in use is exactly the one the marker names; any other is stale and is
    // deleted by the next sweep.
    const { gen, queue: size, pos } = JSON.parse(fs.readFileSync(marker, "utf8"));
    if (gen !== null) {
      const body = fs.readFileSync(queue, "latin1");
      assert.ok(body.startsWith(`prune-queue ${gen}\n`) && body.length === size && pos <= size, `queue matches marker (sweep ${sweeps})`);
    }
  }
  t.mock.restoreAll();
  assert.ok(overlaps > 0);
  assert.equal(old.filter((dir) => fs.existsSync(dir)).length, 0, `expired dirs left after ${sweeps} sweeps`);
  assert.equal(fs.readFileSync(path.join(sessionsRoot, "notes.txt"), "utf8"), "keep");
  assert.deepEqual(fs.readdirSync(sessionsRoot).filter((name) => name.endsWith(".tmp") || name === PRUNE_LOCK_FILE), []);
});
