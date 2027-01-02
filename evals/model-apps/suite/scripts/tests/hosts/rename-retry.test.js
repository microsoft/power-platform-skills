'use strict'; // @test area=hosts layer=entry kind=behaviour
// A rename that Windows refuses for a moment (EPERM, EACCES or EBUSY while a scanner, an indexer or a second
// process holds the file) must not stop a build (host/rename-retry.js). These tests hold the helper to its contract
// and the callers that atomically replace a workspace file to their own messages and codes on a lock that stays.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { renameWithRetry, renameWhileStill, RENAME_RETRY_BUDGET_MS, PROCESS_WAIT_TOTAL_MS } = require('../../../../../../plugins/model-apps/scripts/host/rename-retry.js');
const { shortRenameWait, freshRenameWaitTotal } = require('../helpers/short-rename-wait.js');
const { writeFileSafe } = require('../../../../../../plugins/model-apps/scripts/host/safe-fs.js');
const { openJournal } = require('../../../../../../plugins/model-apps/scripts/host/build-journal.js');
const records = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');
const baseline = require('../../../../../../plugins/model-apps/scripts/host/deployed-baseline.js');
const store = require('../../../../../../plugins/model-apps/scripts/host/apply-snapshot-store.js');
const S = require('../../../../../../plugins/model-apps/scripts/host/apply-snapshot.js');
const { openManagedBindings, CODES } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');

const refusal = (code) => Object.assign(new Error(`${code}: resource busy or locked, rename 'a' -> 'b'`), { code, syscall: 'rename', path: 'a', dest: 'b' });

// Every refusal the code under test meets here is injected, and the tests count them. A file scanner or an indexer on the
// machine that runs the tests can refuse a REAL file operation for a moment too (a folder whose file it reads, a file it has
// open, a junction it opens as it is made), which would add an attempt or a failure nobody injected. So every real rename,
// link and delete in this file, the code's and the tests' own, goes through steady(), which waits such a refusal out beneath
// the code under test: the code sees only the injected faults, and no count or outcome depends on what else runs on the
// machine. Its pause is the real one, taken before any test replaces Atomics.wait, so a test's recorded pauses never include
// it. Only on a real Windows (captured here, before a test sets process.platform), and never for a folder moved onto a
// folder, which Windows refuses for good.
const REAL_WINDOWS = process.platform === 'win32';
const trueWait = Atomics.wait;
const trueFs = { renameSync: fs.renameSync, symlinkSync: fs.symlinkSync, rmSync: fs.rmSync };
const steady = (name, codes) => function (...args) {
  for (let tries = 0; ; tries += 1) {
    try { return trueFs[name].apply(fs, args); } catch (e) {
      let ontoFolder = false;
      if (name === 'renameSync') { try { ontoFolder = fs.lstatSync(args[1]).isDirectory(); } catch { /* nothing there */ } }
      if (!REAL_WINDOWS || ontoFolder || tries >= 2000 || !e || !codes.includes(e.code)) throw e;
      trueWait.call(Atomics, new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
};
const LOCK = ['EPERM', 'EACCES', 'EBUSY'];
Object.assign(fs, { renameSync: steady('renameSync', LOCK), symlinkSync: steady('symlinkSync', LOCK), rmSync: steady('rmSync', [...LOCK, 'ENOTEMPTY']) });
test.after(() => Object.assign(fs, trueFs));
const real = fs.renameSync;

// The tests run as the platform they name: a refusal is waited out on Windows only.
const asPlatform = (t, host) => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  t.after(() => Object.defineProperty(process, 'platform', platform));
  Object.defineProperty(process, 'platform', { ...platform, value: host });
};
// A short wait for the tests that keep a lock for good: the default is 5 s a rename and 30 s a process.
const shortBudget = (t, ms = 60) => shortRenameWait(t, ms);

// An fs whose rename of a file in `names` (every rename when empty) answers `code` for its first `times` calls
// (all of them when `times` is Infinity), and counts them.
function locked(times, code = 'EPERM', names = null) {
  const state = { renames: 0, refused: 0 };
  const stand = {
    ...fs,
    renameSync: (from, to) => {
      state.renames += 1;
      const mine = !names || names.some((n) => path.basename(String(from)).includes(n) || path.basename(String(to)).includes(n));
      if (mine && state.refused < times) { state.refused += 1; throw refusal(code); }
      return fs.renameSync(from, to);
    },
  };
  return { state, stand };
}

test('on Windows a rename refused with EPERM, EACCES or EBUSY is repeated after growing pauses until it goes through', () => {
  for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
    const calls = [];
    const pauses = [];
    let refused = 0;
    const stand = { renameSync: (from, to) => { calls.push([from, to]); if ((refused += 1) <= 3) throw refusal(code); } };
    renameWithRetry(stand, 'from', 'to', { platform: 'win32', pause: (ms) => pauses.push(ms) });
    assert.equal(calls.length, 4, `${code}: three refusals, then the rename`);
    assert.deepEqual(calls.map((c) => c.join('>')), Array(4).fill('from>to'), 'the same rename each time');
    assert.deepEqual(pauses, [25, 50, 100], `${code}: the pauses grow`);
  }
  const pauses = [];
  renameWithRetry({ renameSync: () => {} }, 'a', 'b', { platform: 'win32', pause: (ms) => pauses.push(ms) });
  assert.deepEqual(pauses, [], 'a rename that goes through the first time never waits');
});

test('a lock that outlasts the per-call budget is the original error, untouched, after pauses that add up to 5 s — and the pauses are capped', (t) => {
  freshRenameWaitTotal(t);
  const original = refusal('EPERM');
  let attempts = 0;
  const pauses = [];
  const stand = { renameSync: () => { attempts += 1; throw original; } };
  assert.throws(() => renameWithRetry(stand, 'a', 'b', { platform: 'win32', budgetMs: 100, pause: (ms) => pauses.push(ms) }), (e) => e === original && e.code === 'EPERM' && e.syscall === 'rename' && e.path === 'a');
  assert.deepEqual(pauses, [25, 50, 25], 'the last pause is cut to what is left');
  assert.equal(attempts, 4);

  const full = [];
  assert.throws(() => renameWithRetry(stand, 'a', 'b', { platform: 'win32', pause: (ms) => full.push(ms) }), (e) => e === original);
  assert.equal(RENAME_RETRY_BUDGET_MS, 5000);
  assert.equal(full.reduce((a, b) => a + b, 0), RENAME_RETRY_BUDGET_MS, 'five seconds in all for one rename');
  assert.ok(Math.max(...full) <= 1000, 'no single pause is longer than a second');
  assert.deepEqual(full.slice(0, 7), [25, 50, 100, 200, 400, 800, 1000]);
  const lower = [];
  assert.throws(() => renameWithRetry(stand, 'a', 'b', { platform: 'win32', budgetMs: 1000, pause: (ms) => lower.push(ms) }), (e) => e === original);
  assert.equal(lower.reduce((a, b) => a + b, 0), 1000, 'a caller may ask for less than the default');
  const over = [];
  assert.throws(() => renameWithRetry(stand, 'a', 'b', { platform: 'win32', budgetMs: 10 * RENAME_RETRY_BUDGET_MS, pause: (ms) => over.push(ms) }), (e) => e === original);
  assert.equal(over.reduce((a, b) => a + b, 0), RENAME_RETRY_BUDGET_MS, 'and never for more');
});

test('a process that has waited out 30 s of locks makes every later refused rename one attempt, as before the retry; a new process starts fresh', (t) => {
  freshRenameWaitTotal(t);
  const original = refusal('EBUSY');
  const stand = { renameSync: () => { throw original; } };
  let spent = 0;
  let calls = 0;
  // Six renames of 5 s each use up the 30 s total exactly: none waits for more than what is left.
  for (; spent < PROCESS_WAIT_TOTAL_MS; calls += 1) {
    const pauses = [];
    assert.throws(() => renameWithRetry(stand, 'a', 'b', { platform: 'win32', pause: (ms) => pauses.push(ms) }), (e) => e === original);
    const waited = pauses.reduce((a, b) => a + b, 0);
    assert.ok(waited > 0 && waited <= RENAME_RETRY_BUDGET_MS);
    spent += waited;
    assert.ok(calls < 20, 'the total must end the waiting');
  }
  assert.equal(PROCESS_WAIT_TOTAL_MS, 30000);
  assert.equal(spent, 30000, 'never more than 30 s in all');
  assert.equal(calls, 6);

  let attempts = 0;
  const pauses = [];
  const counting = { renameSync: () => { attempts += 1; throw original; } };
  assert.throws(() => renameWithRetry(counting, 'a', 'b', { platform: 'win32', pause: (ms) => pauses.push(ms) }), (e) => e === original);
  assert.deepEqual([attempts, pauses], [1, []], 'the next refused rename is ONE attempt');
  // A rename that goes through is unaffected.
  renameWithRetry({ renameSync: () => {} }, 'a', 'b', { platform: 'win32', pause: () => assert.fail('no wait') });

  const script = [
    "const { renameWithRetry } = require(process.argv[1]);",
    "let attempts = 0; const pauses = [];",
    "try { renameWithRetry({ renameSync: () => { attempts += 1; throw Object.assign(new Error('x'), { code: 'EBUSY' }); } }, 'a', 'b', { platform: 'win32', pause: (ms) => pauses.push(ms) }); } catch {}",
    "console.log(JSON.stringify({ attempts, waited: pauses.reduce((a, b) => a + b, 0) }));",
  ].join('\n');
  const fresh = JSON.parse(execFileSync(process.execPath, ['-e', script, path.join(PLUGIN_ROOT, 'scripts', 'host', 'rename-retry.js')], { encoding: 'utf8' }));
  assert.equal(fresh.waited, RENAME_RETRY_BUDGET_MS, 'a new process has its whole budget');
  assert.ok(fresh.attempts > 2);
});

test('the test seam puts the budget and the process total back when its test ends', async (t) => {
  freshRenameWaitTotal(t);
  const original = refusal('EPERM');
  const stand = { renameSync: () => { throw original; } };
  const wait = () => { const pauses = []; assert.throws(() => renameWithRetry(stand, 'a', 'b', { platform: 'win32', pause: (ms) => pauses.push(ms) })); return pauses.reduce((a, b) => a + b, 0); };
  assert.equal(wait(), RENAME_RETRY_BUDGET_MS);
  await t.test('inside', (inner) => {
    shortRenameWait(inner, 60);
    assert.equal(wait(), 60, 'a short budget, from a fresh total');
  });
  assert.equal(wait(), RENAME_RETRY_BUDGET_MS, 'the full budget is back after it');
});

test('any other code, and any other platform, is one attempt exactly as before', () => {
  for (const code of ['ENOENT', 'EXDEV', 'ENOSPC', 'EEXIST', 'EIO']) {
    let attempts = 0;
    const pauses = [];
    const stand = { renameSync: () => { attempts += 1; throw refusal(code); } };
    assert.throws(() => renameWithRetry(stand, 'a', 'b', { platform: 'win32', pause: (ms) => pauses.push(ms) }), { code });
    assert.deepEqual([attempts, pauses], [1, []], `${code} on Windows`);
  }
  for (const host of ['linux', 'darwin']) {
    for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
      let attempts = 0;
      const pauses = [];
      const stand = { renameSync: () => { attempts += 1; throw refusal(code); } };
      assert.throws(() => renameWithRetry(stand, 'a', 'b', { platform: host, pause: (ms) => pauses.push(ms) }), { code });
      assert.deepEqual([attempts, pauses], [1, []], `${code} on ${host}`);
    }
  }
  let attempts = 0;
  assert.throws(() => renameWithRetry({ renameSync: () => { attempts += 1; throw new Error('no code'); } }, 'a', 'b', { platform: 'win32', pause: () => {} }), /no code/);
  assert.equal(attempts, 1, 'an error without a code is not a lock');
});

// safe-fs keeps the short waits it had (25, 50, 100, 200, 400 ms): it writes a maker's files and the build's own diagnostic
// output, which a long synchronous wait would hold up, and a maker can change a file meanwhile. These pin that behaviour.
const BASE_SAFE_FS_WAIT_MS = 25 + 50 + 100 + 200 + 400;
const fakeWaits = (t) => {
  const waits = [];
  t.mock.method(Atomics, 'wait', (_a, _i, _v, ms) => { waits.push(ms); return 'timed-out'; });
  return waits;
};

test('safe-fs writeFileSafe: a replace refused for a moment completes with the new content and no temp; a lock that stays keeps its message after the same short waits', (t) => {
  asPlatform(t, 'win32');
  const waits = fakeWaits(t);
  const dir = makeTempDir('rename-retry-safe-');
  const file = path.join(dir, 'page.tsx');
  fs.writeFileSync(file, 'old');
  const transient = locked(2, 'EBUSY');
  writeFileSafe(file, 'new', { fs: transient.stand });
  assert.equal(transient.state.renames, 3, 'refused twice, then done');
  assert.equal(fs.readFileSync(file, 'utf8'), 'new');
  assert.deepEqual(fs.readdirSync(dir), ['page.tsx'], 'no temp is left');
  assert.deepEqual(waits, [25, 50]);

  waits.length = 0;
  const stays = locked(Infinity, 'EPERM');
  assert.throws(() => writeFileSafe(file, 'never', { fs: stays.stand }), (e) => e.code === 'IO_ERROR' && e.message === `failed to write ${file}: it could not be replaced (EPERM) — another program may have it open. Close it and retry.`);
  assert.deepEqual(waits, [25, 50, 100, 200, 400], 'the same short schedule, no longer');
  assert.equal(stays.state.renames, 6);
  assert.equal(fs.readFileSync(file, 'utf8'), 'new', 'the file is as it was');
  assert.deepEqual(fs.readdirSync(dir), ['page.tsx']);
  const missing = locked(Infinity, 'ENOENT');
  assert.throws(() => writeFileSafe(file, 'never', { fs: missing.stand }), (e) => e.code === 'IO_ERROR');
  assert.equal(missing.state.renames, 1, 'a code that is not a lock: one attempt');
});

test('safe-fs writeFileSafe keeps a maker edit that lands while its replace is refused: the write fails as it always did', (t) => {
  asPlatform(t, 'win32');
  fakeWaits(t);
  const dir = makeTempDir('rename-retry-edit-');
  const file = path.join(dir, 'page.tsx');
  fs.writeFileSync(file, 'old');
  let calls = 0;
  const stand = {
    ...fs,
    renameSync: (from, to) => {
      // The maker saves the file from an editor after the sixth refusal, which is where the short schedule ends.
      if ((calls += 1) <= 6) { if (calls === 6) fs.writeFileSync(file, 'newer maker edit'); throw refusal('EPERM'); }
      return fs.renameSync(from, to);
    },
  };
  assert.throws(() => writeFileSafe(file, 'stale writer bytes', { fs: stand }), (e) => e.code === 'IO_ERROR');
  assert.equal(calls, 6, 'no seventh attempt');
  assert.equal(fs.readFileSync(file, 'utf8'), 'newer maker edit');
});

test('the build journal\'s diagnostic build-status.json waits no longer than before on a permanent refusal', (t) => {
  asPlatform(t, 'win32');
  const waits = fakeWaits(t);
  const dir = makeTempDir('rename-retry-journal-');
  t.mock.method(fs, 'renameSync', (from, to, ...rest) => {
    if (path.basename(String(to)) === 'build-status.json') throw refusal('EPERM');
    return real(from, to, ...rest);
  });
  const j = openJournal(dir);
  for (let i = 0; i < 10; i += 1) j.record({ phase: 'data', label: `step ${i}`, status: 'ok' });
  j.close({ status: 'ok' });
  assert.ok(waits.length > 0, 'the writes did wait');
  assert.ok(Math.max(...waits) <= 400, 'the short schedule');
  assert.equal(waits.reduce((a, b) => a + b, 0) % BASE_SAFE_FS_WAIT_MS, 0, 'a whole short schedule per refused write, as before');
  assert.ok(waits.reduce((a, b) => a + b, 0) <= 12 * BASE_SAFE_FS_WAIT_MS, 'about nine seconds for twelve writes, not twelve minutes');
});

test('a folder where the file is to go is not waited for: its refusal is for good, on Windows as anywhere', () => {
  const dir = makeTempDir('rename-retry-folder-');
  const from = path.join(dir, 'new.tmp');
  const to = path.join(dir, 'record.json');
  fs.writeFileSync(from, 'x');
  fs.mkdirSync(to);
  const original = refusal('EPERM');
  const pauses = [];
  const stand = { ...fs, renameSync: () => { throw original; } };
  assert.throws(() => renameWithRetry(stand, from, to, { platform: 'win32', pause: (ms) => pauses.push(ms) }), (e) => e === original);
  assert.deepEqual(pauses, [], 'no pause');
  // A folder moved to a name nobody has is a lock like any other.
  const moved = [];
  assert.throws(() => renameWithRetry(stand, to, path.join(dir, 'aside'), { platform: 'win32', budgetMs: 50, pause: (ms) => moved.push(ms) }), (e) => e === original);
  assert.deepEqual(moved, [25, 25]);
});

const LIVE = { orgId: 'org-1', envUrl: 'https://e', appUniqueName: 'new_app', appId: 'app-1' };
const eligible = (gen) => { const e = S.makeEnvelope(LIVE, { generation: gen }); S.markEligible(e); return e; };

test('the changed-only snapshot: a write refused for a moment lands whole; a lock that stays throws the original error and keeps the previous snapshot', (t) => {
  asPlatform(t, 'win32');
  const dir = makeTempDir('rename-retry-snap-');
  store.writeSnapshotAtomic(dir, eligible('g1'));
  let refused = 0;
  const flaky = t.mock.method(fs, 'renameSync', (from, to, ...rest) => {
    if (String(from).endsWith('.tmp') && (refused += 1) <= 3) throw refusal(refused === 2 ? 'EBUSY' : 'EPERM');
    return real(from, to, ...rest);
  });
  store.writeSnapshotAtomic(dir, eligible('g2'));
  flaky.mock.restore();
  assert.equal(refused, 4);
  assert.equal(store.readSnapshot(dir).generation, 'g2');
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp')), []);

  shortBudget(t);
  const original = refusal('EPERM');
  const forever = t.mock.method(fs, 'renameSync', () => { throw original; });
  assert.throws(() => store.writeSnapshotAtomic(dir, eligible('g3')), (e) => e === original);
  forever.mock.restore();
  assert.equal(store.readSnapshot(dir).generation, 'g2', 'the previous snapshot is untouched');
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp')), [], 'and no temp is left');
});

test('a distrust marker is written after a refusal for a moment; one that cannot be written keeps its { ok: false, reason }', (t) => {
  asPlatform(t, 'win32');
  const dir = makeTempDir('rename-retry-mark-');
  let refused = 0;
  const flaky = t.mock.method(fs, 'renameSync', (from, to, ...rest) => {
    if (String(from).endsWith('.json.tmp') && (refused += 1) <= 2) throw refusal('EPERM');
    return real(from, to, ...rest);
  });
  assert.deepEqual(store.markDistrusted(dir, { reason: 'moved' }), { ok: true });
  flaky.mock.restore();
  assert.equal(refused, 3);
  assert.equal(fs.readdirSync(dir).filter((n) => n.endsWith('.json')).length, 1);

  shortBudget(t);
  const forever = t.mock.method(fs, 'renameSync', () => { throw refusal('EPERM'); });
  const answer = store.markDistrusted(dir, { reason: 'moved' });
  forever.mock.restore();
  assert.equal(answer.ok, false);
  assert.match(answer.reason, /^EPERM: resource busy or locked/);
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp')), []);
});

// The clear moves the workspace folder aside, and on Windows a folder cannot be renamed while any process holds a file in it open:
// a scanner or an indexer reading the manifest or the lock the clear itself just wrote is enough. The move is waited out like any
// rename the plugin owns, but each attempt after the first is made only while the folder is still the one this clear holds.
const clearable = (prefix) => {
  const parent = makeTempDir(prefix);
  const target = path.join(parent, 'workspace');
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, 'keep.txt'), 'x');
  return { parent, target };
};
// Answers `code` to the first `times` moves of `target` (all of them when Infinity), counting them. `before(n)`, when given, runs at
// the start of the n-th move: after the clear has checked the folder and before the move is tried, which is what another program can
// do between the two, since the check and the move are two steps on a path.
const refuseMove = (t, target, code, times, before = null) => {
  const state = { moves: 0 };
  const mock = t.mock.method(fs, 'renameSync', (from, to, ...rest) => {
    if (from !== target) return real(from, to, ...rest);
    state.moves += 1;
    if (before) before(state.moves);
    if (state.moves <= times) throw refusal(code);
    return real(from, to, ...rest);
  });
  return { state, restore: () => mock.mock.restore() };
};

test('clearWorkspace on Windows waits out a refusal for a moment (EPERM, EACCES, EBUSY): the folder is moved aside on a later attempt and cleared', (t) => {
  asPlatform(t, 'win32');
  freshRenameWaitTotal(t);
  const waits = fakeWaits(t);
  for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
    waits.length = 0;
    const { parent, target } = clearable(`rename-retry-clear-${code}-`);
    const move = refuseMove(t, target, code, 2);
    let checked = 0;
    const removed = [];
    const answer = store.clearWorkspace(target, { beforeRename: () => { checked += 1; }, beforeRemove: (aside) => removed.push(aside) });
    move.restore();
    assert.deepEqual(answer, { ok: true }, code);
    assert.equal(move.state.moves, 3, `${code}: two refusals, then the move`);
    assert.deepEqual(waits, [25, 50], `${code}: the same growing pauses as every rename the plugin waits out`);
    assert.equal(checked, 1, `${code}: the check before the move runs once`);
    assert.equal(removed.length, 1, `${code}: the folder moved aside is checked before it is deleted`);
    assert.match(removed[0], /[\\/]workspace\.cleared-\d+-[0-9a-z]+$/);
    assert.deepEqual(fs.readdirSync(parent), [], `${code}: cleared`);
  }
});

test('clearWorkspace under a lock that stays keeps its reason after a bounded wait, clears nothing and releases its lease and claim', (t) => {
  asPlatform(t, 'win32');
  shortBudget(t);
  const waits = fakeWaits(t);
  for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
    waits.length = 0;
    const { parent, target } = clearable(`rename-retry-clear-held-${code}-`);
    const move = refuseMove(t, target, code, Infinity);
    const held = store.clearWorkspace(target);
    move.restore();
    assert.deepEqual(held, { ok: false, reason: `it could not be moved aside (${code})` });
    assert.ok(move.state.moves > 1, `${code}: waited`);
    assert.equal(waits.reduce((a, b) => a + b, 0), 60, `${code}: for the budget and no longer`);
    assert.ok(fs.existsSync(path.join(target, 'keep.txt')), 'nothing was cleared');
    assert.ok(!fs.existsSync(path.join(target, store.LEASE_FILE)), 'the lease is released');
    assert.ok(!fs.existsSync(path.join(target, `${store.LEASE_FILE}.reclaim`)), 'and its claim');
    assert.deepEqual(store.clearWorkspace(target), { ok: true }, 'and the next clear goes through');
    assert.deepEqual(fs.readdirSync(parent), [], `${code}: and leaves nothing behind`);
  }
});

test('clearWorkspace makes one attempt for any other code, and on any other platform, exactly as before', (t) => {
  asPlatform(t, 'win32');
  freshRenameWaitTotal(t);
  const waits = fakeWaits(t);
  for (const code of ['ENOENT', 'EXDEV', 'EIO']) {
    const { target } = clearable(`rename-retry-clear-${code}-`);
    const move = refuseMove(t, target, code, Infinity);
    const held = store.clearWorkspace(target);
    move.restore();
    assert.deepEqual(held, { ok: false, reason: `it could not be moved aside (${code})` });
    assert.equal(move.state.moves, 1, `${code}: one attempt`);
    assert.ok(fs.existsSync(path.join(target, 'keep.txt')));
  }
  assert.deepEqual(waits, [], 'it did not wait');
});

for (const host of ['linux', 'darwin']) {
  test(`clearWorkspace on ${host} makes one attempt whatever the code`, (t) => {
    asPlatform(t, host);
    freshRenameWaitTotal(t);
    const waits = fakeWaits(t);
    for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
      const { target } = clearable(`rename-retry-clear-${host}-${code}-`);
      const move = refuseMove(t, target, code, Infinity);
      const held = store.clearWorkspace(target);
      move.restore();
      assert.deepEqual(held, { ok: false, reason: `it could not be moved aside (${code})` });
      assert.equal(move.state.moves, 1, `${code}: one attempt`);
    }
    assert.deepEqual(waits, [], 'it did not wait');
  });
}
test('clearWorkspace never deletes a folder that took the place of the one it was asked to clear', (t) => {
  asPlatform(t, 'win32');
  freshRenameWaitTotal(t);
  const parent = makeTempDir('rename-retry-replaced-');
  const target = path.join(parent, 'workspace');
  const original = path.join(parent, 'original-moved-by-maker');
  fs.mkdirSync(target);
  fs.writeFileSync(path.join(target, 'original.txt'), 'original cache');
  // A sync client moves the folder and another takes its name while the refused move is waited out. The next attempt is not made:
  // the folder at the path no longer holds this clear's lease.
  let waited = 0;
  t.mock.method(Atomics, 'wait', () => {
    waited += 1;
    real(target, original);
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, 'foreign.txt'), 'new owner content');
    return 'timed-out';
  });
  const move = refuseMove(t, target, 'EPERM', 1);
  const disposable = (d) => { const r = records.checkPageOwnershipClearable(d); if (!r.ok) throw new Error(r.reason); };
  const result = store.clearWorkspace(target, { beforeRename: () => disposable(target), beforeRemove: disposable });
  move.restore();
  assert.equal(waited, 1, 'it waited once');
  assert.equal(move.state.moves, 1, 'and made no second attempt');
  assert.deepEqual(result, { ok: false, reason: 'it could not be moved aside (EPERM)' });
  assert.ok(fs.existsSync(path.join(target, 'foreign.txt')), 'the replacement folder is intact');
  assert.ok(fs.existsSync(path.join(original, 'original.txt')));
});

// What another program can do to the folder while the clear waits, and what must be found afterwards, folder by folder ('' is the path
// the clear was given, 'moved' where the program moved the original folder; null: no folder there): each file with the text it must
// hold, true for "still there, whatever it holds", null for "gone". Whatever the program wrote survives: the clear releases only its
// own lock and claim, and only in the folder it locked. Presence is read with lstat: a link to nothing is there.
const LEASE = store.LEASE_FILE;
const CLAIM = `${store.LEASE_FILE}.reclaim`;
const OTHER = JSON.stringify({ pid: 1, at: 1, rnd: 'another-writer' });
const othersLocks = (dir) => { fs.writeFileSync(path.join(dir, LEASE), OTHER); fs.writeFileSync(path.join(dir, CLAIM), OTHER); };
const putInItsPlace = (target, make) => { real(target, `${target}-moved`); make(target); };
const ours = { 'keep.txt': 'x', [LEASE]: true, [CLAIM]: true };
const present = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };
const changes = {
  'its lease taken over by another writer': { change: (d) => fs.writeFileSync(path.join(d, LEASE), OTHER), at: { '': { 'keep.txt': 'x', [LEASE]: OTHER, [CLAIM]: null } } },
  'its claim changed by another writer': { change: (d) => fs.writeFileSync(path.join(d, CLAIM), OTHER), at: { '': { 'keep.txt': 'x', [LEASE]: null, [CLAIM]: OTHER } } },
  'its claim removed': { change: (d) => fs.rmSync(path.join(d, CLAIM)), at: { '': { 'keep.txt': 'x', [LEASE]: null, [CLAIM]: null } } },
  'its lease and claim both taken by another writer': { change: othersLocks, at: { '': { 'keep.txt': 'x', [LEASE]: OTHER, [CLAIM]: OTHER } } },
  // A sync client restoring the snapshot changes neither the folder nor its lock or claim.
  'its snapshot restored by a sync client': { change: (d) => fs.writeFileSync(path.join(d, store.SNAPSHOT_FILE), '{}'), at: { '': { 'keep.txt': 'x', [store.SNAPSHOT_FILE]: '{}', [LEASE]: null, [CLAIM]: null } } },
  // An entry at the snapshot's name that cannot be read through (a link to nothing) does not prove the snapshot absent.
  'a link to nothing where its snapshot goes': {
    change: (d) => fs.symlinkSync(path.join(path.dirname(d), 'nowhere'), path.join(d, store.SNAPSHOT_FILE), 'junction'),
    at: { '': { 'keep.txt': 'x', [store.SNAPSHOT_FILE]: true, [LEASE]: null, [CLAIM]: null } },
  },
  'another folder with its own lock and claim in its place': {
    change: (d) => putInItsPlace(d, (n) => { fs.mkdirSync(n); fs.writeFileSync(path.join(n, 'foreign.txt'), 'y'); othersLocks(n); }),
    at: { '': { 'foreign.txt': 'y', [LEASE]: OTHER, [CLAIM]: OTHER }, moved: ours },
  },
  // A sync client that moves the folder and restores a copy of it: the copy holds the same lock and claim, but is another folder.
  'a copy of it in its place': { change: (d) => putInItsPlace(d, (n) => fs.cpSync(`${n}-moved`, n, { recursive: true })), at: { '': ours, moved: ours } },
  'a link to it in its place': { change: (d) => putInItsPlace(d, (n) => fs.symlinkSync(`${n}-moved`, n, 'junction')), at: { moved: ours } },
  'the folder deleted': { change: (d) => fs.rmSync(d, { recursive: true }), at: { '': null } },
};
// When the change is made: after the clear's own checks and before its first attempt (its deps.beforeRename seam, the last step
// before the move), while it waits after its first refusal, after a later one, or between the check it makes after a pause and the
// move that follows (which then moves whatever is at the path, and must find out before it deletes anything).
const moments = {
  'before its first attempt': { times: 1, early: true, pauses: 1, moves: 1 },
  'during the first pause': { times: 1, pause: 1, pauses: 1, moves: 1 },
  'during a later pause': { times: 3, pause: 2, pauses: 2, moves: 2 },
  'between its check and its next attempt': { times: 1, move: 2, pauses: 1, moves: 2 },
};

test('clearWorkspace stops when the folder stops being the one it locked, keeps its refusal, and touches only its own lock and claim in its own folder', (t) => {
  asPlatform(t, 'win32');
  freshRenameWaitTotal(t);
  for (const [name, c] of Object.entries(changes)) {
    for (const [when, m] of Object.entries(moments)) {
      const label = `${name}, ${when}`;
      const { parent, target } = clearable('rename-retry-clear-changed-');
      let pauses = 0;
      const wait = t.mock.method(Atomics, 'wait', () => { if ((pauses += 1) === m.pause) c.change(target); return 'timed-out'; });
      const move = refuseMove(t, target, 'EBUSY', m.times, (n) => { if (n === m.move) c.change(target); });
      const result = store.clearWorkspace(target, m.early ? { beforeRename: () => c.change(target) } : {});
      move.restore();
      wait.mock.restore();
      assert.deepEqual([pauses, move.state.moves], [m.pauses, m.moves], `${label}: no attempt after the change is seen`);
      // The refusal is the one the command printed before it waited, the first, also when the folder is deleted just before an
      // attempt (that attempt answers ENOENT).
      assert.deepEqual(result, { ok: false, reason: 'it could not be moved aside (EBUSY)' }, label);
      assert.deepEqual(fs.readdirSync(parent).filter((n) => n.includes('.cleared-')), [], `${label}: nothing is left moved aside`);
      for (const [where, files] of Object.entries(c.at)) {
        const dir = where ? `${target}-${where}` : target;
        if (files === null) { assert.ok(!present(dir), `${label}: no folder at ${where || 'the path'}`); continue; }
        for (const [file, want] of Object.entries(files)) {
          const at = path.join(dir, file);
          const said = `${label}: ${where || 'the path'}/${file}`;
          if (want === null) assert.ok(!present(at), `${said} is released`);
          else if (want === true) assert.ok(present(at), `${said} is untouched`);
          else assert.equal(fs.readFileSync(at, 'utf8'), want, `${said} is untouched`);
        }
      }
    }
  }
});

const leftLine = (target, left) => `the folder found at '${target}' after the wait was moved to '${left}' and could not be put back; it is there, whole`;
test('clearWorkspace leaves a folder it moved by mistake where it is when the path has been taken again, names it, and deletes nothing', (t) => {
  asPlatform(t, 'win32');
  freshRenameWaitTotal(t);
  fakeWaits(t);
  const { parent, target } = clearable('rename-retry-clear-left-');
  const original = `${target}-moved`;
  let moves = 0;
  // Refused once. Before the next attempt another program moves the folder and puts its own in its place, so that attempt moves
  // the other folder; right after, something takes the path again, so the other folder cannot be put back.
  t.mock.method(fs, 'renameSync', (from, to, ...rest) => {
    if (from !== target) return real(from, to, ...rest);
    if ((moves += 1) === 1) throw refusal('EPERM');
    putInItsPlace(target, (n) => { fs.mkdirSync(n); fs.writeFileSync(path.join(n, 'foreign.txt'), 'y'); othersLocks(n); });
    real(from, to, ...rest);
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, 'newer.txt'), 'z');
    return undefined;
  });
  const result = store.clearWorkspace(target, { beforeRemove: () => assert.fail('nothing is checked for deletion') });
  const left = fs.readdirSync(parent).filter((n) => n.includes('.cleared-')).map((n) => path.join(parent, n));
  assert.equal(left.length, 1, 'the other folder stays where the attempt moved it');
  // The refusal the command printed before it waited, and one line that says where the folder it moved was left.
  assert.deepEqual(result, { ok: false, reason: `it could not be moved aside (EPERM)\n${leftLine(target, left[0])}` });
  assert.deepEqual(fs.readdirSync(left[0]).sort(), [LEASE, CLAIM, 'foreign.txt'].sort(), 'whole, with its lock and claim');
  assert.equal(fs.readFileSync(path.join(left[0], CLAIM), 'utf8'), OTHER);
  assert.equal(fs.readFileSync(path.join(target, 'newer.txt'), 'utf8'), 'z', 'what took the path is untouched');
  for (const [file, want] of Object.entries(ours)) assert.ok(want === true ? fs.existsSync(path.join(original, file)) : fs.readFileSync(path.join(original, file), 'utf8') === want, `the original keeps ${file}`);
});

// The identity a wait relies on is the folder's as the lock was taken in it. A program that puts a copy in its place right after the
// lock is created (the copy holds the same lock) leaves no folder that can be told to be the one locked, so the clear does not wait:
// one attempt, refused as it was before the wait existed, and nothing is deleted.
test('clearWorkspace does not wait when a copy took the folder\'s place while its lock was being taken', (t) => {
  asPlatform(t, 'win32');
  freshRenameWaitTotal(t);
  const waits = fakeWaits(t);
  const { target } = clearable('rename-retry-clear-bound-');
  const original = `${target}-moved`;
  const write = fs.writeFileSync;
  t.mock.method(fs, 'writeFileSync', function (file, ...rest) {
    const out = write.call(this, file, ...rest);
    if (file === path.join(target, LEASE) && !present(original)) putInItsPlace(target, (n) => fs.cpSync(original, n, { recursive: true }));
    return out;
  });
  const move = refuseMove(t, target, 'EPERM', 1);
  const result = store.clearWorkspace(target, { beforeRemove: () => assert.fail('nothing is checked for deletion') });
  move.restore();
  assert.deepEqual(result, { ok: false, reason: 'it could not be moved aside (EPERM)' });
  assert.deepEqual([move.state.moves, waits], [1, []], 'one attempt, no wait');
  assert.equal(fs.readFileSync(path.join(target, 'keep.txt'), 'utf8'), 'x', 'the copy is there');
  assert.equal(fs.readFileSync(path.join(original, 'keep.txt'), 'utf8'), 'x', 'and the original');
});

// After a wait, the folder moved aside is deleted only while it is still the one locked, read again right before the delete: one that
// was replaced or taken away while deps.beforeRemove looked at it, or just before the delete, is a refusal (the one printed before the
// wait), never a clear.
test('clearWorkspace after a wait deletes the folder it moved aside only while that is still the folder it locked', (t) => {
  asPlatform(t, 'win32');
  freshRenameWaitTotal(t);
  fakeWaits(t);
  const swaps = {
    'another folder put where it was moved': (aside) => { real(aside, `${aside}-elsewhere`); fs.mkdirSync(aside); fs.writeFileSync(path.join(aside, 'foreign.txt'), 'y'); },
    'it was moved away from there': (aside) => real(aside, `${aside}-elsewhere`),
  };
  for (const [name, swap] of Object.entries(swaps)) {
    const { target } = clearable('rename-retry-clear-remove-');
    const move = refuseMove(t, target, 'EACCES', 1);
    let aside = null;
    const result = store.clearWorkspace(target, { beforeRemove: (d) => { aside = d; swap(d); } });
    move.restore();
    assert.equal(move.state.moves, 2, `${name}: moved on the second attempt`);
    assert.deepEqual(result, { ok: false, reason: 'it could not be moved aside (EACCES)' }, name);
    assert.equal(fs.readFileSync(path.join(`${aside}-elsewhere`, 'keep.txt'), 'utf8'), 'x', `${name}: the folder it moved is whole`);
    assert.equal(present(aside), name.startsWith('another'), `${name}: nothing was put at, or removed from, where it was moved`);
    if (present(aside)) assert.equal(fs.readFileSync(path.join(aside, 'foreign.txt'), 'utf8'), 'y', `${name}: the other folder is untouched`);
    assert.ok(!present(target), `${name}: nothing was put at the path`);
  }
  // Taken away between that check and the delete: the delete has no force, so it answers ENOENT, and that is a refusal too.
  const { target } = clearable('rename-retry-clear-remove-');
  const move = refuseMove(t, target, 'EACCES', 1);
  let aside = null;
  const rm = fs.rmSync;
  const away = t.mock.method(fs, 'rmSync', function (p, ...rest) { if (p === aside && !present(`${aside}-elsewhere`)) real(aside, `${aside}-elsewhere`); return rm.call(this, p, ...rest); });
  const result = store.clearWorkspace(target, { beforeRemove: (d) => { aside = d; } });
  away.mock.restore();
  move.restore();
  assert.deepEqual(result, { ok: false, reason: 'it could not be moved aside (EACCES)' }, 'taken away right before the delete');
  assert.equal(fs.readFileSync(path.join(`${aside}-elsewhere`, 'keep.txt'), 'utf8'), 'x', 'the folder it moved is whole');
});

test('renameWhileStill: a check that throws ends the wait with the first refusal; a move made after a refusal is checked where it landed, put back only onto an empty path, else left and named', (t) => {
  freshRenameWaitTotal(t);
  const absent = () => { throw Object.assign(new Error('no such file'), { code: 'ENOENT' }); };
  const first = refusal('EPERM');
  let attempts = 0;
  const pauses = [];
  const refusing = { lstatSync: absent, renameSync: () => { attempts += 1; throw first; } };
  assert.deepEqual(renameWhileStill(refusing, 'a', 'b', () => { throw refusal('EBUSY'); }, { platform: 'win32', pause: (ms) => pauses.push(ms) }), { moved: false, waited: true, refused: first, left: null });
  assert.deepEqual([attempts, pauses], [1, [25]], 'one attempt, one pause, and the thrown check is not taken for a lock');

  // Later attempts answer another lock code, then ENOENT (the folder deleted): the refusal reported is the first, as printed before.
  const codes = [first, refusal('EBUSY'), refusal('ENOENT')];
  let n = 0;
  const changing = { lstatSync: absent, renameSync: () => { throw codes[Math.min(n++, 2)]; } };
  assert.deepEqual(renameWhileStill(changing, 'a', 'b', () => true, { platform: 'win32', pause: () => {} }), { moved: false, waited: true, refused: first, left: null });
  assert.equal(n, 3, 'the wait ends at the attempt that is not refused by a lock');

  // [what is at 'a' after the mistaken move, whether the put-back is refused, the moves made, where the moved folder is left]
  const occupied = () => ({});
  for (const [at, putBackFails, moves, left] of [[absent, false, ['a>b', 'a>b', 'b>a'], null], [occupied, false, ['a>b', 'a>b'], 'b'], [absent, true, ['a>b', 'a>b', 'b>a'], 'b']]) {
    const made = [];
    const asked = [];
    const once = { lstatSync: (p) => (p === 'a' ? at() : absent()), renameSync: (f, to) => { made.push(`${f}>${to}`); if (made.length === 1 || (putBackFails && made.length === 3)) throw first; } };
    assert.deepEqual(renameWhileStill(once, 'a', 'b', (p) => { asked.push(p); return p === 'a'; }, { platform: 'win32', pause: () => {} }), { moved: false, waited: true, refused: first, left });
    assert.deepEqual(asked, ['a', 'b'], 'checked before the second attempt, then where it landed');
    assert.deepEqual(made, moves);
  }
  const asked = [];
  assert.deepEqual(renameWhileStill({ lstatSync: absent, renameSync: () => {} }, 'a', 'b', (p) => { asked.push(p); return false; }, { platform: 'win32' }), { moved: true, waited: false, refused: null, left: null });
  assert.deepEqual(asked, [], 'a first attempt that goes through is the one the caller always made: not checked');
  let tried = 0;
  assert.deepEqual(renameWhileStill({ lstatSync: absent, renameSync: () => { tried += 1; throw first; } }, 'a', 'b', () => true, { platform: 'win32', budgetMs: 0, pause: () => assert.fail('no wait') }), { moved: false, waited: false, refused: first, left: null });
  assert.equal(tried, 1, 'a caller that cannot vouch for its path asks for no wait: one attempt, as before');
});

test('a teardown that records several page receipts under a lock that stays waits 30 s at most and keeps its fence against a concurrent release', (t) => {
  asPlatform(t, 'win32');
  freshRenameWaitTotal(t);
  const d = makeTempDir('rename-retry-teardown-');
  let now = 1700000000000;
  t.mock.method(Date, 'now', () => now);
  const started = now;
  const mine = store.tombstoneSnapshot(d);
  const other = store.tombstoneSnapshot(d);
  assert.ok(mine.ok && other.ok);
  let beats = 0;
  const timer = setInterval(() => { beats += 1; store.beatTeardown(d, mine.teardownId); }, store.TEARDOWN_BEAT_MS);
  t.after(() => clearInterval(timer));
  let release;
  t.mock.method(Atomics, 'wait', (_a, _i, _v, ms) => {
    now += ms;
    if (!release && now - started > store.TEARDOWN_STALE_MS) {
      // Another process finishes its own teardown once this one has gone five minutes without a beat.
      assert.equal(store.beatTeardown(d, other.teardownId).ok, true);
      release = store.releaseTombstone(d, other.teardownId);
    }
    return 'timed-out';
  });
  const refused = new Map();
  t.mock.method(fs, 'renameSync', (from, to, ...rest) => {
    if (path.basename(String(to)).startsWith('page-ownership.teardown.')) {
      const count = (refused.get(to) || 0) + 1;
      refused.set(to, count);
      if (count < 66) throw refusal('EPERM');
    }
    return real(from, to, ...rest);
  });
  const items = Array.from({ length: 6 }, (_v, i) => ({ key: `page${i}`, name: `Page ${i}`, id: `11111111-1111-4111-8111-${String(i + 1).padStart(12, '0')}` }));
  assert.throws(() => records.recordPageTeardown(d, 'contoso_app', items, 'https://contoso.crm.dynamics.com'));
  assert.ok(now - started <= PROCESS_WAIT_TOTAL_MS, `the writes blocked for ${now - started} ms`);
  if (!release) release = store.releaseTombstone(d, other.teardownId);
  assert.equal(release.deleted, false, 'another teardown must not delete the fence of one that is still running');
  assert.equal(release.left, true);
  assert.ok(fs.existsSync(store.snapshotPath(d)), 'the snapshot is still there');
});

test('the managed binding store: a write refused for a moment is committed; a lock that stays is still managed-binding-write-failed and the file is as it was', (t) => {
  asPlatform(t, 'win32');
  const dir = makeTempDir('rename-retry-mb-');
  const open = ({ dir: where = dir } = {}) => openManagedBindings({ workspaceDir: where, environment: 'https://contoso.crm.dynamics.com', appUniqueName: 'contoso_app', solutionUniqueName: 'contoso_solution' });
  const attempt = (s) => s.prepareAttempt({
    family: 'form', key: 'account/main', baseGeneration: null, root: { kind: 'form', key: 'account/main', id: '11111111-1111-4111-8111-111111111111' },
    knownScopes: [{ type: 'table', table: 'account' }], declarationSha256: 'e'.repeat(64), publication: { scope: { type: 'table', table: 'account' }, state: 'owed' },
  });
  let refused = 0;
  const flaky = t.mock.method(fs, 'renameSync', (from, to, ...rest) => {
    if (String(from).endsWith('.tmp') && (refused += 1) <= 2) throw refusal('EBUSY');
    return real(from, to, ...rest);
  });
  const first = open();
  assert.ok(attempt(first), 'the attempt is recorded');
  flaky.mock.restore();
  assert.equal(refused, 3);
  const before = fs.readFileSync(first.file, 'utf8');

  shortBudget(t);
  const forever = t.mock.method(fs, 'renameSync', (from, to, ...rest) => { if (String(from).endsWith('.tmp')) throw refusal('EPERM'); return real(from, to, ...rest); });
  let thrown = null;
  try { attempt(open({ dir: makeTempDir('rename-retry-mb-lock-') })); } catch (e) { thrown = e; }
  forever.mock.restore();
  assert.equal(thrown && thrown.code, CODES.writeFailed);
  assert.match(thrown.message, /could not be written \(EPERM\)/);
  assert.equal(fs.readFileSync(first.file, 'utf8'), before, 'the first store is as it was');
});

// The download writes the deployed baseline WITHOUT the build lease, so it renames once: a write that was refused and
// retried could land after a newer build's write and put the older baseline back.
test('the deployed baseline: an older unleased write that is refused once does not replace the newer baseline a build wrote meanwhile', (t) => {
  asPlatform(t, 'win32');
  const dir = makeTempDir('rename-retry-baseline-');
  const identity = { environment: 'https://contoso.crm.dynamics.com', appUniqueName: 'contoso_app' };
  const spec = (name) => ({
    solution: { uniqueName: 'contoso_solution', publisherPrefix: 'contoso' },
    app: { name, uniqueName: 'contoso_app' }, pages: [],
    appShell: { areas: [{ groups: [{ subAreas: [{ entity: 'account', title: name }] }] }] },
  });
  baseline.writeBaseline(dir, spec('Initial'), identity);
  const waits = fakeWaits(t);
  let refused = false;
  let calls = 0;
  let newer = false;
  t.mock.method(fs, 'renameSync', (from, to, ...rest) => {
    if (to === baseline.baselinePath(dir)) {
      calls += 1;
      if (!refused) { refused = true; throw refusal('EPERM'); }
    }
    return real(from, to, ...rest);
  });
  const buildFinishes = () => { newer = true; baseline.writeBaseline(dir, spec('Newer completed build'), identity); };
  // The build (under its lease) finishes at whatever moment the download waits, or right after it returns.
  t.mock.method(Atomics, 'wait', (_a, _i, _v, ms) => { waits.push(ms); if (!newer) buildFinishes(); return 'timed-out'; });
  let caught = null;
  try { baseline.writeBaseline(dir, spec('Older download'), { ...identity, fromSpec: true }); } catch (e) { caught = e; }
  if (!newer) buildFinishes();
  assert.equal(caught && caught.code, 'EPERM', 'the refused write fails with its original error, as before');
  assert.equal(calls, 2, 'one attempt for the download, and the build\'s own write');
  assert.deepEqual(waits, [], 'it did not wait');
  assert.equal(baseline.readBaseline(dir, identity).app.name, 'Newer completed build');
});

test('the retried state files still retry: the snapshot, the managed binding store and the distrust marker are covered above, and a write that opts out is the only single attempt', (t) => {
  asPlatform(t, 'win32');
  const dir = makeTempDir('rename-retry-optout-');
  const file = path.join(dir, 'record.json');
  for (const [opts, renames] of [[undefined, 3], [{ retryLock: true }, 3], [{ retryLock: false }, 1]]) {
    let calls = 0;
    const flaky = t.mock.method(fs, 'renameSync', (from, to, ...rest) => { calls += 1; if (calls <= 2) throw refusal('EBUSY'); return real(from, to, ...rest); });
    const run = () => store.writeFileAtomic(file, 'text', opts);
    if (renames === 1) assert.throws(run, { code: 'EBUSY' }); else run();
    flaky.mock.restore();
    assert.equal(calls, renames);
    assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp')), [], 'no temp is left');
  }
});
