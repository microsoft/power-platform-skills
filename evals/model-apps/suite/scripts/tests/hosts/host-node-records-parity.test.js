'use strict'; // @test area=hosts layer=unit kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The Node records adapter (scripts/host/node/records.js) against today's modules, on real folders: each write of today's record
// keeping (helpers/records-patterns.js) made both ways in two folders that start alike must change them alike — the same steps in
// the same order (helpers/records-trace.js), the same locks held while the record is staged, the same folder after, the same
// outcome. Then the two on ONE folder at once (in this process, and from another process), a lease held by another process (one
// that dies, one whose stamp is merely old), a write killed after each of its steps (a real kill, its status checked), with the
// folder compared to today's module killed at the same step, and the next run after the restart.
const test = require('node:test');
const { afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { treeOf, traceSteps } = require('../helpers/records-trace.js');
const patterns = require('../helpers/records-patterns.js');
const { takeReasons, assertReasons } = require('../helpers/records-reasons.js');
const { deadPid } = require('../helpers/kill-target-client.js');
const { pinDeadLeases } = require('../helpers/pid-gone.js');
const { createNodeRecords } = require('../../../../../../plugins/model-apps/scripts/host/node/records.js');
const { createNodeClock } = require('../../../../../../plugins/model-apps/scripts/host/node/clock.js');
const {
  writeFileAtomic, markDistrusted, readDistrust, readSnapshot, acquireLease, releaseLease, casWriteSnapshot,
} = require('../../../../../../plugins/model-apps/scripts/host/apply-snapshot-store.js');
const { makeEnvelope, serializeEnvelope, tombstone } = require('../../../../../../plugins/model-apps/scripts/host/apply-snapshot.js');
const { withRecordLease } = require('../../../../../../plugins/model-apps/scripts/host/record-lease.js');
const { ownerStamp } = require('../../../../../../plugins/model-apps/scripts/host/process-owner.js');

const BASE = makeTempDir('node-records-parity-');
const CHILD = path.join(SORTED_TESTS_DIR, 'helpers', 'records-child.js');
const isWin = process.platform === 'win32';
const RECORD = `web-resource-unconfirmed.${'ab'.repeat(32)}.json`;
const E1 = serializeEnvelope(makeEnvelope({}, { generation: 'g-one' }));
const E2 = serializeEnvelope(makeEnvelope({}, { generation: 'g-two' }));
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const text = (value) => Buffer.from(value).toString('utf8');
// One time for every teardown entry the tests write, so the snapshots of two folders that start alike are alike byte for byte.
const STARTED = Date.now();
let folders = 0;
const folder = (label) => { const dir = path.join(BASE, `${label}-${(folders += 1)}`); fs.mkdirSync(dir); return dir; };

// What a folder starts with, made the same in both folders by today's own functions.
const SETUPS = {
  empty() {},
  snapshot(root) { writeFileAtomic(path.join(root, 'apply-snapshot.json'), E1); },
  record(root) { writeFileAtomic(path.join(root, RECORD), 'one\n'); },
  // A millisecond apart, so the two names sort as they were made on both sides (a marker's id is pid.time.random).
  markers(root) { markDistrusted(root, { reason: 'first' }); const t = Date.now(); while (Date.now() === t); markDistrusted(root, { reason: 'second' }); },
  tombstone(root) {
    const envelope = makeEnvelope({}, { generation: 'g-tomb' });
    tombstone(envelope);
    envelope.teardowns = [{ id: 'teardown-1', pid: process.pid, at: STARTED }];
    writeFileAtomic(path.join(root, 'apply-snapshot.json'), serializeEnvelope(envelope));
    markDistrusted(root, { reason: 'torn down' });
  },
};
const plant = (root, file, content, ageMs = 0) => {
  fs.writeFileSync(path.join(root, file), content);
  if (ageMs) { const t = (Date.now() - ageMs) / 1000; fs.utimesSync(path.join(root, file), t, t); }
};

// Each side's outcome is held to the scenario's own, apart from the other's; `adapterPattern` replaces the adapter's write (the
// control below passes a wrong one through here, and it must fail).
async function runBoth({ setup, pattern, arg, plantLock, outcome: expected, reasons = {}, adapterPattern, legacyPattern }) {
  const roots = { legacy: folder('legacy'), adapter: folder('adapter') };
  const seen = {};
  for (const side of ['legacy', 'adapter']) {
    const root = roots[side];
    SETUPS[setup](root);
    if (plantLock) plantLock(root);
    const clock = createNodeClock();
    const port = side === 'adapter' ? createNodeRecords({ root, clock }).port : null;
    takeReasons();
    const trace = traceSteps(root);
    let outcome;
    try {
      outcome = side === 'legacy' ? (legacyPattern || patterns.legacy[pattern])(root, arg) : await (adapterPattern || patterns.adapter[pattern])({ port, clock }, arg);
    } finally {
      trace.stop();
    }
    seen[side] = { outcome, steps: trace.steps, locks: trace.locksAtWrite, tree: treeOf(root) };
    const noted = takeReasons();
    if (expected !== undefined) assert.equal(outcome, expected, `${side}: the outcome`);
    assertReasons(side, noted, reasons[side]);
  }
  assert.equal(seen.adapter.outcome, seen.legacy.outcome, 'the outcome');
  assert.deepEqual(seen.adapter.steps, seen.legacy.steps, 'the steps that changed the folder, in order');
  assert.deepEqual(seen.adapter.locks, seen.legacy.locks, 'the locks, with their contents, after each write');
  assert.deepEqual(seen.adapter.tree, seen.legacy.tree, 'the folder after');
  return seen.legacy;
}

const SCENARIOS = [
  { title: 'a first snapshot', setup: 'empty', pattern: 'snapshot-write', arg: { text: E2, expected: null }, outcome: 'done' },
  { title: 'a snapshot over the generation it expects', setup: 'snapshot', pattern: 'snapshot-write', arg: { text: E2, expected: 'g-one' }, outcome: 'done' },
  { title: 'a snapshot over another generation', setup: 'snapshot', pattern: 'snapshot-write', arg: { text: E2, expected: 'g-zero' }, outcome: 'conflict', reasons: { legacy: [['conflict', null, 'generation CAS failed (concurrent snapshot write)']] } },
  { title: 'a first snapshot when one exists', setup: 'snapshot', pattern: 'snapshot-write', arg: { text: E2, expected: null }, outcome: 'conflict', reasons: { legacy: [['conflict', null, 'expected no prior snapshot but one exists (concurrent create)']] } },
  {
    title: 'a snapshot under a lease a live process holds', setup: 'snapshot', pattern: 'snapshot-write', arg: { text: E2, expected: 'g-one' }, outcome: 'busy',
    plantLock: (root) => plant(root, 'apply-snapshot.lock', JSON.stringify({ pid: process.pid, at: Date.now() })),
    reasons: { legacy: [['busy', null, /^snapshot lease unavailable \(lease held by pid \d+ \(age -?[\d.]+ms\)\)$/]] },
  },
  {
    title: 'a snapshot under a lease a dead process held', setup: 'snapshot', pattern: 'snapshot-write', arg: { text: E2, expected: 'g-one' }, outcome: 'done',
    plantLock: (root) => plant(root, 'apply-snapshot.lock', JSON.stringify({ pid: deadPid(), at: Date.now() })),
  },
  {
    title: 'a snapshot under a tokenless lock past the staleness window', setup: 'snapshot', pattern: 'snapshot-write', arg: { text: E2, expected: 'g-one' }, outcome: 'done',
    plantLock: (root) => plant(root, 'apply-snapshot.lock', '', 10 * 60 * 1000),
  },
  {
    title: 'a snapshot under a fresh tokenless lock', setup: 'snapshot', pattern: 'snapshot-write', arg: { text: E2, expected: 'g-one' }, outcome: 'busy',
    plantLock: (root) => plant(root, 'apply-snapshot.lock', ''),
    reasons: { legacy: [['busy', null, /^snapshot lease unavailable \(lease held by pid null \(age -?[\d.]+ms\)\)$/]] },
  },
  { title: 'a record created', setup: 'empty', pattern: 'record-write', arg: { name: RECORD, text: 'two\n' }, outcome: 'done' },
  { title: 'a record replaced', setup: 'record', pattern: 'record-write', arg: { name: RECORD, text: 'two\n' }, outcome: 'done' },
  {
    title: 'a record whose lock a dead build held', setup: 'record', pattern: 'record-write', arg: { name: RECORD, text: 'two\n' }, outcome: 'done',
    plantLock: (root) => plant(root, `${RECORD}.lock`, JSON.stringify(ownerStamp({ pid: deadPid() }))),
  },
  {
    title: 'a record whose lock another machine holds (waited for, then busy)', setup: 'record', pattern: 'record-write', arg: { name: RECORD, text: 'two\n' }, outcome: 'busy',
    plantLock: (root) => plant(root, `${RECORD}.lock`, JSON.stringify(ownerStamp({ hostname: () => 'another-host' }))),
    reasons: { legacy: [['busy', null, /^its lock .+\.lock is held by another build of this workspace \(lease held by pid \d+ \(age -?\d+(?:\.\d+)?ms\)\)$/]] },
  },
  { title: 'a record removed', setup: 'record', pattern: 'record-remove', arg: { name: RECORD }, outcome: 'done' },
  { title: 'a distrust marker created', setup: 'empty', pattern: 'marker-create', arg: { reason: 'changed under the build' }, outcome: 'done' },
  { title: 'the distrust markers found, then cleared', setup: 'markers', pattern: 'marker-clear', arg: {}, outcome: 'done 2' },
  { title: 'no distrust marker to clear', setup: 'empty', pattern: 'marker-clear', arg: {}, outcome: 'gone' },
  { title: 'the last teardown released: the snapshot and its markers go', setup: 'tombstone', pattern: 'tombstone-release', arg: { teardownId: 'teardown-1' }, outcome: 'done' },
  { title: 'a release with no snapshot', setup: 'empty', pattern: 'tombstone-release', arg: { teardownId: 'teardown-1' }, outcome: 'gone' },
];

for (const scenario of SCENARIOS) {
  test(`PARITY ${scenario.pattern}: ${scenario.title}`, async () => {
    await runBoth(scenario);
  });
}

test('PARITY the comparison fails a wrong adapter: another marker reason, markers removed in the other order', async () => {
  const wrongReason = async ({ port, clock }) => patterns.adapter['marker-create']({ port, clock }, { reason: 'WRONG REASON' });
  await assert.rejects(runBoth({ setup: 'empty', pattern: 'marker-create', arg: { reason: 'changed under the build' }, outcome: 'done', adapterPattern: wrongReason }), /the folder after/);
  const reversed = async ({ port }) => {
    const listed = await port.list('apply-snapshot.distrust.');
    const names = listed.entries.map((e) => e.name).reverse();
    for (const name of names) assert.equal((await port.retire(name)).kind, 'done');
    return `done ${names.length}`;
  };
  await assert.rejects(runBoth({ setup: 'markers', pattern: 'marker-clear', arg: {}, outcome: 'done 2', adapterPattern: reversed }), /the steps that changed the folder/);
  // A marker's origin fields are set aside only where it writes them and of the type it writes: a pid that is no pid differs,
  // and so does a field named like one inside its reason. Each body keeps today's key order, so only that field differs.
  const markerOf = (fields) => async ({ port, clock }) => {
    const { name, id } = port.owner.uniqueName('distrust-marker');
    const body = { id, reason: 'changed under the build', pid: process.pid, at: new Date(clock.now()).toISOString(), ...fields };
    return (await port.publish(name, Buffer.from(JSON.stringify(body)), { action: 'create' })).kind;
  };
  const badPid = markerOf({ pid: 'not-a-pid' });
  await assert.rejects(runBoth({ setup: 'empty', pattern: 'marker-create', arg: { reason: 'changed under the build' }, outcome: 'done', adapterPattern: badPid }), /the folder after/);
  const otherHost = markerOf({ reason: { host: 'different' } });
  const same = markerOf({ reason: { host: 'expected' } });
  await runBoth({ setup: 'empty', pattern: 'marker-create', arg: { reason: { host: 'expected' } }, outcome: 'done', adapterPattern: same });
  await assert.rejects(runBoth({ setup: 'empty', pattern: 'marker-create', arg: { reason: { host: 'expected' } }, outcome: 'done', adapterPattern: otherHost }), /the folder after/);
});

test('PARITY a refusal is today\'s contention only by its exact reason: a lock that could not be created is no busy', async () => {
  const eio = () => patterns.snapshotWritten({ ok: false, reason: 'snapshot lease unavailable (lease create failed: EIO: i/o error, open)' });
  const fresh = SCENARIOS.find((s) => s.title === 'a snapshot under a fresh tokenless lock');
  await assert.rejects(runBoth({ ...fresh, legacyPattern: eio }), /legacy: the outcome/);
});

test('PARITY the comparison sees a difference: a write of other bytes, a missing step and a lock left are each caught', async () => {
  const a = folder('control');
  const b = folder('control');
  writeFileAtomic(path.join(a, RECORD), 'one\n');
  writeFileAtomic(path.join(b, RECORD), 'One\n');
  assert.notDeepEqual(treeOf(a), treeOf(b));
  const trace = traceSteps(b);
  try { withRecordLease(b, RECORD, () => {}); } finally { trace.stop(); }
  assert.deepEqual(trace.steps, [`write ${RECORD}.lock`, `remove ${RECORD}.lock`], 'a lease with no write is two steps, not a write');
  plant(a, `${RECORD}.lock`, JSON.stringify(ownerStamp()));
  assert.notDeepEqual(treeOf(a).map(([n]) => n), [RECORD]);
});

test('PARITY the comparison sets aside origin values only: a key given twice, other spacing, a nested origin field and a sub-folder are each seen', async () => {
  const pair = (name, one, other) => {
    const a = folder('origin');
    const b = folder('origin');
    for (const [dir, text] of [[a, one], [b, other]]) { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), text); }
    return [treeOf(a), treeOf(b)];
  };
  const same = (...args) => { const [a, b] = pair(...args); assert.deepEqual(a, b, args.slice(1).join(' vs ')); };
  const differ = (...args) => { const [a, b] = pair(...args); assert.notDeepEqual(a, b, args.slice(1).join(' vs ')); };
  same('sample.lock', '{"v":9,"pid":42,"at":1,"rnd":"a"}\n', '{"v":9,"pid":43,"at":2,"rnd":"b"}\n');
  differ('sample.lock', '{"v":9,"pid":42,"reason":"lost","reason":"kept"}\n', '{ "v":9,"pid":43,"reason":"kept" }');
  differ('sample.lock', '{"v":9,"pid":42}', '{"v":9, "pid":43}');
  differ('sample.lock', '{"v":9,"pid":42}', '{"pid":43,"v":9}');
  differ('sample.lock', '{"v":9,"pid":42}', '{"v":9,"pid":"43"}');
  differ('sample.lock', '{"v":9,"owner":{"pid":42}}', '{"v":9,"owner":{"pid":43}}');
  differ('sample.lock', '{"v":9,"pid":42}', Buffer.concat([Buffer.from('{"v":9,"pid":43,"x":"'), Buffer.from([0xff]), Buffer.from('"}')]));
  differ(path.join('nested', 'inner.json'), 'one', 'two');
  // A marker's origin is set aside only in a name today's reader counts as a marker (`apply-snapshot.distrust.<id>.json`,
  // host/apply-snapshot-store.js isDistrustMarker) or in its staging name; a look-alike under the prefix is compared by its bytes.
  const markerText = (pid) => `{"id":"x","reason":null,"pid":${pid},"at":"2026-01-01T00:00:00.000Z"}`;
  same('apply-snapshot.distrust.4242.1700000000000.k3j2h1.json', markerText(42), markerText(43));
  same('apply-snapshot.distrust.4242.1700000000000.k3j2h1.json.tmp', markerText(42), markerText(43));
  differ('apply-snapshot.distrust.arbitrary-not-record.txt', markerText(42), markerText(43));
  differ('apply-snapshot.distrust.4242.1700000000000.k3j2h1.json.bak', markerText(42), markerText(43));
});

// ---- both on one folder, in this process ---------------------------------------------------------------------------------------
test('MIXED in-process: today\'s record lease waits for the adapter\'s, and the adapter\'s for today\'s', async () => {
  const root = folder('mixed');
  const clock = createNodeClock();
  const { port } = createNodeRecords({ root, clock });
  const bytes = (value) => new Uint8Array(Buffer.from(value));
  let during;
  const held = await port.withLease(RECORD, { family: 'record' }, async (lease) => {
    // Today's lease is synchronous: its ten tries run here, while the adapter holds the lock, and it gives up.
    during = withRecordLease(root, RECORD, () => 'never');
    return port.replaceUnderLease(lease, RECORD, bytes('adapter\n'));
  });
  assert.equal(held.kind, 'held');
  assert.equal(during.ok, false, 'today\'s lease ran beside the adapter\'s');
  assert.match(during.reason, /held by another build/);
  let pending;
  const legacy = withRecordLease(root, RECORD, () => {
    // The adapter's first try is made synchronously, here, and refused; it waits, and takes the lock once today's lets it go.
    pending = port.withLease(RECORD, { family: 'record' }, async (lease) => {
      const disk = await port.read(RECORD);
      await port.replaceUnderLease(lease, RECORD, bytes(`${text(disk.bytes)}adapter\n`));
      return text(disk.bytes);
    });
    writeFileAtomic(path.join(root, RECORD), 'legacy\n');
  });
  assert.equal(legacy.ok, true);
  assert.deepEqual(await pending, { kind: 'held', value: 'legacy\n' }, 'the adapter read today\'s write, after it');
  assert.equal(fs.readFileSync(path.join(root, RECORD), 'utf8'), 'legacy\nadapter\n');
  assert.deepEqual(fs.readdirSync(root).sort(), [RECORD]);
});

test('MIXED in-process: the snapshot lease of either refuses the other, and markers written by either are read by both', async () => {
  const root = folder('mixed');
  const clock = createNodeClock();
  const { port } = createNodeRecords({ root, clock });
  SETUPS.snapshot(root);
  const r = await port.withLease('apply-snapshot.json', { family: 'snapshot' }, async () => casWriteSnapshot(root, JSON.parse(E2), 'g-one'));
  assert.equal(r.kind, 'held');
  assert.match(r.value.reason, /lease unavailable/);
  const lease = acquireLease(root);
  assert.equal(lease.ok, true);
  try {
    assert.deepEqual(await port.withLease('apply-snapshot.json', { family: 'snapshot' }, async () => 'never'), { kind: 'busy' });
  } finally { releaseLease(lease); }
  assert.equal(readSnapshot(root).generation, 'g-one');
  markDistrusted(root, { reason: 'today' });
  assert.equal(await patterns.adapter['marker-create']({ port, clock }, { reason: 'adapter' }), 'done');
  const legacySeen = readDistrust(root);
  const listed = await port.list('apply-snapshot.distrust.');
  assert.equal(listed.complete, true);
  assert.deepEqual(listed.entries.map((e) => e.name), legacySeen.names, 'both read the same markers');
});

// ---- other processes -------------------------------------------------------------------------------------------------------
// Runs records-child.js; `stopWhen(line)` true kills it there, as a crash would. `exited` is the one promise of its end, and the
// only thing `close` settles: once the process is gone and its output read, with its lines, exit status and signal — and it
// rejects when the child could not be started, reported an error, or ran past the time limit (killed, and that kill waited
// for). `line(pattern)` waits for a line it says, and rejects as soon as the child fails (`error`), times out, or exits (once
// what it wrote before it exited has been read) — none of those waits for `close`. Every child still running when a test ends is killed and
// waited for (the afterEach below), whether the test passed or not.
const LIVE = new Set();
function child(args, { stopWhen, timeoutMs = 30000, afterHeldMs } = {}) {
  const proc = spawn(process.execPath, [CHILD, ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const lines = [];
  const waiting = [];
  let buffered = '';
  let stderr = '';
  let killed = false;
  let ended = null;
  let failure = null;
  const said = () => `${lines.join(' | ')} ${stderr}`;
  // The first reason a wait can no longer be met is the one every wait, then and later, is refused with.
  const fail = (why) => {
    if (!ended) ended = why;
    for (const w of waiting.splice(0)) w.reject(new Error(`records-child ${ended} before a line matching ${w.pattern}: ${said()}`));
  };
  let timedOut = false;
  const deadline = (ms) => setTimeout(() => { timedOut = true; fail(`ran past ${ms} ms and was killed`); proc.kill('SIGKILL'); }, ms);
  let timer = deadline(timeoutMs);
  proc.stdout.on('data', (chunk) => {
    buffered += chunk;
    for (let at = buffered.indexOf('\n'); at >= 0; at = buffered.indexOf('\n')) {
      const line = buffered.slice(0, at);
      buffered = buffered.slice(at + 1);
      lines.push(line);
      if (afterHeldMs && line.startsWith('held ')) {
        clearTimeout(timer);
        timer = deadline(afterHeldMs);
      }
      for (const w of waiting.splice(0)) { if (w.pattern.test(line)) w.resolve(line); else waiting.push(w); }
      if (!killed && stopWhen && stopWhen(line)) { killed = true; proc.kill('SIGKILL'); }
    }
  });
  proc.stderr.on('data', (chunk) => { stderr += chunk; });
  // `error` comes for a child that could not be started (then `close`, with no process behind it), and for one that could not
  // be signalled or written to while it runs (its `close` comes when it ends): either way the waits fail now, and the end later.
  proc.on('error', (error) => {
    failure = failure || error;
    fail(proc.pid === undefined ? `could not be started (${error.message})` : `failed (${error.message})`);
  });
  // `exit` can come before the last of its output is read, so a wait for a line it did write is refused only after stdout ends.
  proc.on('exit', (status, signal) => {
    const why = `ended (status ${status}, signal ${signal})`;
    if (proc.stdout.readableEnded) fail(why); else proc.stdout.once('end', () => fail(why));
  });
  const exited = new Promise((resolve, reject) => {
    proc.on('close', (status, signal) => {
      clearTimeout(timer);
      fail(`ended (status ${status}, signal ${signal})`);
      if (failure) reject(failure);
      else if (timedOut) reject(new Error(`records-child ${ended}: ${said()}`));
      else resolve({ lines, status, signal, stderr, killed });
    });
  }).finally(() => LIVE.delete(handle));
  exited.catch(() => { /* the test that awaits it sees the rejection; the afterEach below must not see an unhandled one */ });
  const handle = {
    proc,
    exited,
    line: (pattern) => new Promise((resolve, reject) => {
      const found = lines.find((l) => pattern.test(l));
      if (found) resolve(found);
      else if (ended) reject(new Error(`records-child ${ended} before a line matching ${pattern}: ${said()}`));
      else waiting.push({ pattern, resolve, reject });
    }),
    kill: async () => { killed = true; if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL'); return exited; },
  };
  LIVE.add(handle);
  return handle;
}
afterEach(async () => {
  await Promise.allSettled([...LIVE].map((c) => c.kill()));
});
// Killed by this process (proc.kill('SIGKILL'); TerminateProcess on Windows): libuv reports the signal it was asked to send on every
// platform, so the status is null and the signal SIGKILL — a child that ended on its own (status 0, or 3 on an error) fails this.
function assertKilled(out) {
  assert.deepEqual([out.status, out.signal], [null, 'SIGKILL'], `${out.stderr} ${out.lines.join(' | ')}`);
}

test('PROCESS: a child that ends before it says what a test waits for fails that wait at once, with what it said; one past its time is killed and its end waited for', async () => {
  const early = await child(['hold', 'adapter', 'no-such-family', folder('early'), RECORD, '-1']);
  await assert.rejects(early.line(/^held /), /records-child ended .*before a line matching/);
  const out = await early.exited;
  assert.equal(out.status, 3, 'it ended on its own, with an error');
  await assert.rejects(early.line(/^released/), /ended/, 'a wait begun after the end fails too');
  // Time the blocked wait, not startup and lock acquisition on a busy runner.
  const stuck = child(['hold', 'adapter', 'record', folder('stuck'), RECORD, '-1'], { afterHeldMs: 1500 });
  await stuck.line(/^held /);
  await assert.rejects(stuck.line(/^released/), /ran past 1500 ms and was killed/);
  await assert.rejects(stuck.exited, /ran past 1500 ms/, 'the end rejects once the killed child is gone');
  assert.notEqual(stuck.proc.exitCode === null && stuck.proc.signalCode === null, true, 'and it is gone');
  // A child process object that reports an error while the child still runs: the wait fails at once, and the end is still the
  // one clean-up — the child killed and waited for.
  const failing = child(['hold', 'adapter', 'record', folder('error'), RECORD, '-1']);
  await failing.line(/^held /);
  const pending = failing.line(/^released/);
  failing.proc.emit('error', new Error('injected'));
  const late = new Promise((_resolve, reject) => { const t = setTimeout(() => reject(new Error('the wait was still pending')), 2000); t.unref(); });
  await assert.rejects(Promise.race([pending, late]), /records-child failed \(injected\) before a line matching/);
  await assert.rejects(failing.kill(), /injected/, 'its end reports the error, once the child is gone');
  assert.notEqual(failing.proc.exitCode === null && failing.proc.signalCode === null, true, 'and it is gone');
});

test('PROCESS: the adapter waits for another process\'s lease and takes it once it is let go — today\'s lease and the adapter\'s alike', async () => {
  for (const side of ['legacy', 'adapter']) {
    const root = folder('cross');
    const other = await child(['hold', side, 'record', root, RECORD, '300']);
    await other.line(/^held /);
    const { port } = createNodeRecords({ root, clock: createNodeClock() });
    const started = Date.now();
    const r = await port.withLease(RECORD, { family: 'record' }, async () => fs.readdirSync(root).sort());
    assert.equal(r.kind, 'held', side);
    assert.deepEqual(r.value, [`${RECORD}.lock`], 'the adapter holds the one lock, after the other let it go');
    assert.ok(Date.now() - started >= 100, 'it waited');
    const out = await other.exited;
    assert.equal(out.status, 0, out.stderr);
    assert.ok(out.lines.includes('released'), side);
  }
  // And today's lease waits for the adapter's in another process.
  const root = folder('cross');
  const other = await child(['hold', 'adapter', 'record', root, RECORD, '300']);
  await other.line(/^held /);
  assert.equal(withRecordLease(root, RECORD, () => true).ok, true);
  assert.equal((await other.exited).status, 0);
});

test('PROCESS: a holder that dies is taken over; a holder alive with an old stamp is waited for and never taken over', async () => {
  // The expired heartbeat: alive, its stamp two hours old.
  const root = folder('owner');
  const { port } = createNodeRecords({ root, clock: createNodeClock() });
  const old = await child(['hold', 'adapter', 'record', root, RECORD, '-1', String(2 * 60 * 60 * 1000)]);
  const stamp = JSON.parse((await old.line(/^held /)).slice(5));
  assert.equal(port.owner.judge(stamp), 'alive');
  assert.equal(port.owner.expired(stamp.at, Date.now()), true, 'the stamp is past the owner expiry');
  assert.deepEqual(await port.withLease(RECORD, { family: 'record' }, async () => 'never'), { kind: 'busy' }, 'an expired stamp of a live holder is no death');
  assertKilled(await old.kill());
  assert.equal(port.owner.judge(stamp), 'dead');
  assert.deepEqual(await port.withLease(RECORD, { family: 'record' }, async () => 'taken'), { kind: 'held', value: 'taken' });
  // The same with today's holders, record and snapshot, killed while they hold.
  for (const family of ['record', 'snapshot']) {
    const dir = folder('owner');
    const name = family === 'record' ? RECORD : 'apply-snapshot.json';
    const records = createNodeRecords({ root: dir, clock: createNodeClock() }).port;
    const holder = await child(['hold', 'legacy', family, dir, name, '-1']);
    await holder.line(/^held /);
    assert.deepEqual(await records.withLease(name, { family }, async () => 'never'), { kind: 'busy' }, family);
    assertKilled(await holder.kill());
    assert.deepEqual(await records.withLease(name, { family }, async () => 'taken'), { kind: 'held', value: 'taken' }, family);
  }
  // And today's snapshot write is refused while an adapter in another process holds the lease, and takes it once that one died.
  const dir = folder('owner');
  SETUPS.snapshot(dir);
  const holder = await child(['hold', 'adapter', 'snapshot', dir, 'apply-snapshot.json', '-1']);
  await holder.line(/^held /);
  assert.match(casWriteSnapshot(dir, JSON.parse(E2), 'g-one').reason, /lease unavailable/);
  assertKilled(await holder.kill());
  assert.deepEqual(casWriteSnapshot(dir, JSON.parse(E2), 'g-one'), { ok: true });
});

test('PROCESS: a listing beside another process that keeps replacing records is revalidated or refused: every entry a version that was written', async () => {
  const root = folder('churn');
  const names = ['dashboard-creation.a.json', 'dashboard-creation.b.json', 'dashboard-creation.c.json'];
  const ROUNDS = 20000;
  const written = new Set();
  for (const name of names) for (let i = 0; i <= ROUNDS; i += 1) written.add(sha256(`${name}:${i}`));
  for (const name of names) writeFileAtomic(path.join(root, name), `${name}:0`);
  const writer = await child(['churn', root, JSON.stringify({ names, rounds: ROUNDS })]);
  await writer.line(/^churning$/);
  const { port } = createNodeRecords({ root, clock: createNodeClock() });
  // `complete` is a bounded enumeration that a second one agreed with, not a snapshot: each entry's version was written at
  // some point, and no instant is claimed in which all of them stood together.
  const seen = { revalidated: 0, refused: 0, versions: new Set() };
  // At least 200 listings, and then on until one of them has seen a version the writer wrote: on a fast machine 200 listings end
  // before the other process has replaced its first record, and the last assertion below would then judge listings that never
  // ran beside the writer. The deadline only keeps a writer that died from hanging the test; the assertions still decide.
  const deadline = Date.now() + 20_000;
  for (let i = 0; i < 200 || (seen.versions.size <= names.length && Date.now() < deadline); i += 1) {
    const listed = await port.list('dashboard-creation.');
    if (listed.unreadable) { assert.equal(listed.unreadable, 'unsafe'); seen.refused += 1; continue; }
    assert.equal(listed.complete, true);
    assert.deepEqual(listed.entries.map((e) => e.name), names);
    for (const entry of listed.entries) {
      if (entry.problem) { assert.equal(entry.problem, 'unsafe', JSON.stringify(entry)); continue; }
      assert.ok(written.has(entry.version), `a version that was never written: ${JSON.stringify(entry)}`);
      seen.versions.add(entry.version);
    }
    seen.revalidated += 1;
  }
  const out = await writer.kill();
  if (!out.lines.includes('done churn')) assertKilled(out);
  assert.ok(!out.lines.some((l) => l.startsWith('error')), out.lines.join('\n'));
  assert.ok(seen.revalidated > 0, `no listing was revalidated (${seen.refused} refused)`);
  assert.ok(seen.versions.size > names.length, 'the listings saw the writer at work');
});

// ---- killed after each step ------------------------------------------------------------------------------------------------
// The write killed right after step n, by today's module and by the adapter, in two folders that started alike: the folders must
// be alike after the kill, the record must read back the same on both sides after the restart (this process is the new one), and
// the next run must do the same on both — the dead writer's lock taken over, its staging file left as today's leaves it.
const KILLED = [
  { setup: 'empty', pattern: 'snapshot-write', arg: { text: E2, expected: null }, next: (root) => ({ text: E1, expected: (readSnapshot(root) || {}).generation || null }) },
  { setup: 'snapshot', pattern: 'snapshot-write', arg: { text: E2, expected: 'g-one' }, next: (root) => ({ text: E1, expected: (readSnapshot(root) || {}).generation || null }) },
  { setup: 'record', pattern: 'record-write', arg: { name: RECORD, text: 'two\n' }, next: () => ({ name: RECORD, text: 'three\n' }) },
  { setup: 'record', pattern: 'record-remove', arg: { name: RECORD }, nextPattern: 'record-write', next: () => ({ name: RECORD, text: 'three\n' }) },
  { setup: 'empty', pattern: 'marker-create', arg: { reason: 'killed' }, nextPattern: 'marker-clear', next: () => ({}) },
  { setup: 'markers', pattern: 'marker-clear', arg: {}, next: () => ({}) },
  { setup: 'tombstone', pattern: 'tombstone-release', arg: { teardownId: 'teardown-1' }, next: () => ({ teardownId: 'teardown-1' }) },
];
async function readBack(side, root) {
  if (side === 'legacy') {
    const markers = readDistrust(root);
    let record = null;
    try { record = fs.readFileSync(path.join(root, RECORD), 'utf8'); } catch { /* absent */ }
    const snapshot = readSnapshot(root);
    return { snapshot: snapshot && snapshot.generation, record, markers: markers ? markers.names.length : 0 };
  }
  const { port } = createNodeRecords({ root, clock: createNodeClock() });
  const snap = await port.read('apply-snapshot.json');
  const record = await port.read(RECORD);
  const markers = await port.list('apply-snapshot.distrust.');
  assert.equal(markers.complete, true, 'a listing after the kill is complete (revalidated)');
  return { snapshot: snap && JSON.parse(text(snap.bytes)).generation, record: record && text(record.bytes), markers: markers.entries.length };
}

// What a restart must read after the first `steps` of a write ran, worked out from the steps alone — so each side is held to
// the write's commit points on its own, not only to the other side. A step is one traced call (records-trace.js), e.g.
//   rename apply-snapshot.json.<tmp> apply-snapshot.json      the snapshot now reads as written
//   remove web-resource-unconfirmed.<hash>.json                the record is gone
//   rename apply-snapshot.distrust.<marker-1>.json.tmp apply-snapshot.distrust.<marker-1>.json   one more marker
// Lock, staging and `.tmp` steps change nothing a reader sees.
function committedState(before, written, steps) {
  const state = { ...before };
  for (const step of steps) {
    const [verb, , to] = step.split(' ');
    const target = verb === 'remove' ? step.split(' ')[1] : to;
    if (verb !== 'rename' && verb !== 'remove') continue;
    if (target === 'apply-snapshot.json') state.snapshot = verb === 'rename' ? written.snapshot : null;
    else if (target === RECORD) state.record = verb === 'rename' ? written.record : null;
    else if (/^apply-snapshot\.distrust\.<marker-\d+>\.json$/.test(target)) state.markers += verb === 'rename' ? 1 : -1;
  }
  return state;
}

for (const k of KILLED) {
  test(`KILLED ${k.pattern} (${k.setup}) after each step, by today's module and by the adapter: each side reads what its commit points say, alike after the kill and after the next run`, async () => {
    const full = {};
    const written = {};
    const fresh = folder('before');
    SETUPS[k.setup](fresh);
    const before = await readBack('legacy', fresh);
    for (const side of ['legacy', 'adapter']) {
      const root = folder(`steps-${side}`);
      SETUPS[k.setup](root);
      const out = await (await child(['write', side, k.pattern, root, '0', JSON.stringify(k.arg)])).exited;
      assert.equal(out.status, 0, out.stderr + out.lines.join('\n'));
      full[side] = out.lines.filter((l) => l.startsWith('step ')).map((l) => l.replace(/^step \d+ /, ''));
      written[side] = await readBack(side, root);
    }
    assert.deepEqual(full.adapter, full.legacy, 'the same steps');
    assert.ok(full.legacy.length > 0);
    for (const side of ['legacy', 'adapter']) {
      assert.deepEqual(committedState(before, written.legacy, full.legacy), written[side], `${side}: every commit point is a traced step`);
    }
    for (let n = 1; n <= full.legacy.length; n += 1) {
      const roots = {};
      const pids = {};
      for (const side of ['legacy', 'adapter']) {
        const root = folder(`killed-${side}`);
        SETUPS[k.setup](root);
        const run = await child(['write', side, k.pattern, root, String(n), JSON.stringify(k.arg)], { stopWhen: (line) => line === `stopped ${n}` });
        const out = await run.exited;
        assert.ok(out.lines.includes(`stopped ${n}`), `${side} did not reach step ${n}: ${out.lines.join(' | ')} ${out.stderr}`);
        assertKilled(out);
        roots[side] = root;
        pids[side] = run.proc.pid;
      }
      const at = `killed after step ${n} (${full.legacy[n - 1]})`;
      const expected = committedState(before, written.legacy, full.legacy.slice(0, n));
      for (const side of ['legacy', 'adapter']) assert.deepEqual(await readBack(side, roots[side]), expected, `${side} reads its commit points ${at}`);
      assert.deepEqual(treeOf(roots.adapter), treeOf(roots.legacy), `the folder ${at}`);
      assert.deepEqual(await readBack('adapter', roots.adapter), await readBack('legacy', roots.legacy), `what reads back ${at}`);
      const nextPattern = k.nextPattern || k.pattern;
      for (const side of ['legacy', 'adapter']) pinDeadLeases(roots[side], pids[side]);
      const legacyNext = patterns.legacy[nextPattern](roots.legacy, k.next(roots.legacy));
      const clock = createNodeClock();
      const adapterNext = await patterns.adapter[nextPattern]({ port: createNodeRecords({ root: roots.adapter, clock }).port, clock }, k.next(roots.adapter));
      assert.equal(adapterNext, legacyNext, `the next run's outcome ${at}`);
      assert.notEqual(legacyNext, 'busy', `the dead writer's lock was taken over ${at}`);
      assert.deepEqual(treeOf(roots.adapter), treeOf(roots.legacy), `the folder after the next run ${at}`);
    }
  });
}

test('KILLED createExclusive after each step (the adapter alone: today\'s exclusive record writers come with the quarantine family)', async () => {
  const name = 'receipt/a/1';
  const probe = folder('exclusive');
  const out = await (await child(['write', 'adapter', 'exclusive-create', probe, '0', JSON.stringify({ name, text: 'whole' })])).exited;
  assert.equal(out.status, 0, out.stderr + out.lines.join('\n'));
  const stepNames = out.lines.filter((l) => l.startsWith('step ')).map((l) => l.replace(/^step \d+ /, ''));
  const steps = stepNames.length;
  assert.ok(steps >= 3, out.lines.join(' | '));
  // The commit point is the link; the staging name goes after it. Before the link the record is absent; from the link until
  // the staging name is removed the file has two names and reads 'unsafe'; after that it reads whole. A record lost after the
  // link fails here, before any clean-up or retry.
  const linkAt = stepNames.findIndex((s) => s.startsWith('link ')) + 1;
  const unstagedAt = stepNames.findIndex((s, i) => i >= linkAt && s.startsWith('remove ') && s.endsWith('.tmp')) + 1;
  assert.ok(linkAt > 0 && unstagedAt > linkAt, stepNames.join(' | '));
  for (let n = 1; n <= steps; n += 1) {
    const root = folder('exclusive');
    const run = await child(['write', 'adapter', 'exclusive-create', root, String(n), JSON.stringify({ name, text: 'whole' })], { stopWhen: (line) => line === `stopped ${n}` });
    assertKilled(await run.exited);
    const { port } = createNodeRecords({ root, clock: createNodeClock() });
    const got = await port.read(name);
    if (n < linkAt) assert.equal(got, null, `before the link, after step ${n}`);
    else if (n < unstagedAt) assert.equal(got && got.unreadable, 'unsafe', `two names, after step ${n}: ${JSON.stringify(got)}`);
    else assert.equal(got && !got.unreadable && text(got.bytes), 'whole', `after step ${n}: ${JSON.stringify(got)}`);
    const listed = await port.list('receipt/');
    assert.equal(listed.complete, true);
    for (const staged of fs.readdirSync(root).filter((f) => f.endsWith('.tmp'))) fs.rmSync(path.join(root, staged));
    const again = await port.createExclusive(name, new Uint8Array(Buffer.from('whole')));
    assert.ok(['done', 'conflict'].includes(again.kind), `after step ${n}: ${again.kind}`);
    assert.equal(text((await port.read(name)).bytes), 'whole', `after step ${n}, once its staging file is gone`);
  }
});

// ---- the one difference in bytes, on purpose ----------------------------------------------------------------------------------
// The adapter writes every record with the process's tokens taken out (host/output-redaction.js); today's markDistrusted writes
// its marker with fs.writeFileSync, as it is. A reason that holds a token is the one place the two differ, and it is kept: the
// adapter's marker holds no token. Last in this file, because noting a token is for the whole process.
test('DIFFERENCE a token in a marker reason: today\'s marker keeps it, the adapter\'s has it masked; the rest alike', async () => {
  const { noteToken } = require('../../../../../../plugins/model-apps/scripts/host/output-redaction.js');
  const { TOKEN, PARTS } = require('../helpers/synthetic-token.js');
  noteToken(TOKEN);
  const reason = `rejected bearer ${TOKEN}`;
  const roots = { legacy: folder('mask'), adapter: folder('mask') };
  assert.equal(patterns.legacy['marker-create'](roots.legacy, { reason }), 'done');
  const clock = createNodeClock();
  assert.equal(await patterns.adapter['marker-create']({ port: createNodeRecords({ root: roots.adapter, clock }).port, clock }, { reason }), 'done');
  const marker = (root) => JSON.parse(fs.readFileSync(path.join(root, fs.readdirSync(root)[0]), 'utf8'));
  const today = marker(roots.legacy);
  const masked = marker(roots.adapter);
  assert.equal(today.reason, reason, 'today\'s marker keeps the token');
  for (const secret of [TOKEN, ...PARTS]) assert.ok(!masked.reason.includes(secret), `the adapter's marker holds no token: ${masked.reason}`);
  assert.match(masked.reason, /^rejected bearer /);
  assert.deepEqual(Object.keys(masked), Object.keys(today));
  assert.notDeepEqual(treeOf(roots.adapter), treeOf(roots.legacy), 'the folders differ by the reason alone');
  for (const root of Object.values(roots)) {
    const file = path.join(root, fs.readdirSync(root)[0]);
    fs.writeFileSync(file, JSON.stringify({ ...marker(root), reason: null }));
  }
  assert.deepEqual(treeOf(roots.adapter), treeOf(roots.legacy), 'and alike once the reason is set aside');
});
