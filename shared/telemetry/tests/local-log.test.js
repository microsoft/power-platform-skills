"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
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

  // A spent time budget still examines one entry, so every sweep makes progress.
  const more = [0, 1, 2].map((i) => makeSession(root, "power-pages", `y-old-${i}`, 15 * DAY_MS));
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

test("a malformed or unreadable sweep marker makes a sweep due and restarts from the top", (t) => {
  const root = mkTmp(t);
  appendLocal({ name: "first", data: { pluginName: "power-pages", sessionId: "first" } }, { configDir: root });
  const marker = path.join(pluginLogDir(root, "power-pages"), PRUNE_STATE_FILE);
  // A sweep killed mid-write leaves a fresh but truncated marker.
  fs.writeFileSync(marker, '{"offs');
  const old = makeSession(root, "power-pages", "old", 15 * DAY_MS);
  appendLocal({ name: "a", data: { pluginName: "power-pages", sessionId: "a" } }, { configDir: root });
  assert.equal(fs.existsSync(old), false, "a malformed marker does not block the sweep");
  assert.deepEqual(JSON.parse(fs.readFileSync(marker, "utf8")), { offset: 0 }, "and is rewritten");

  // A marker that cannot be read as a file at all (here: a folder in its place).
  fs.rmSync(marker, { force: true });
  fs.mkdirSync(marker);
  const old2 = makeSession(root, "power-pages", "old2", 15 * DAY_MS);
  assert.doesNotThrow(() =>
    appendLocal({ name: "b", data: { pluginName: "power-pages", sessionId: "b" } }, { configDir: root })
  );
  assert.equal(fs.existsSync(old2), false, "an unreadable marker does not block the sweep");
  assert.deepEqual(JSON.parse(fs.readFileSync(marker, "utf8")), { offset: 0 }, "and is replaced by a readable one");
});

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
