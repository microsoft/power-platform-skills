'use strict'; // @test area=build layer=unit kind=behaviour
// A lock left by a run that is gone, when another run that was taking it over is gone too (host/apply-snapshot-store.js acquireLease, `passDeadClaims`).
//
// A stale lock is taken over under a claim file, `<lock>.reclaim`, that only its maker removes, so that of several writers taking it over one wins. A writer stopped between making its claim and removing
// it — a kill, a crash, a process that ran out of memory — leaves the claim behind, and every later writer was then refused for good: the lock stayed until a person deleted the claim. The data fix's lease
// (host/node/ports/operations.js) now goes PAST a claim whose maker is gone, with a claim of its own beside it (`<lock>.reclaim.1`, made by the same exclusive create), and removes the dead writers' claims
// once the lock is its own. A claim whose maker runs, or cannot be judged, is refused as it always was, and so is every claim for a lock that does not ask for this (a build's).
//
// The kill tests stop real processes: one that holds the lease, one that is taking it over, each by a kill and by running out of memory, and several that race to take the lock past a dead claim.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { deadPid } = require('../helpers/kill-target-client.js');
const { onceOwnerGone, pinDeadLeases, reuseNote } = require('../helpers/pid-gone.js');

const STORE = path.join(PLUGIN_ROOT, 'scripts', 'host', 'apply-snapshot-store.js');
const APP_LEASE = path.join(PLUGIN_ROOT, 'scripts', 'host', 'app-operation-lease.js');
const OPERATIONS = path.join(PLUGIN_ROOT, 'scripts', 'host', 'node', 'ports', 'operations.js');
const { acquireLease, releaseLease } = require(STORE);
const { operationsPort } = require(OPERATIONS);
const { ownerStamp, isOwnerStamp } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'process-owner.js'));

const FILE = 'data-fix.0123456789abcdef.lock';
const LIVE = 4242;
const DEAD = 4343;
const DEAD_TOO = 4444;
const token = (pid, rnd = 'r') => JSON.stringify({ pid, at: 1700000000000, rnd });
// The lease's own seams: which pids run, and the pid and the time of the writer taking it.
const deps = (extra = {}) => ({ file: FILE, pid: 5000, now: () => 1700000100000, processAlive: (pid) => pid === LIVE, ...extra });
const past = (extra = {}) => deps({ passDeadClaims: true, ...extra });

function workspace(files) {
  const dir = makeTempDir('lease-dead-claim-');
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  return dir;
}
const names = (dir) => fs.readdirSync(dir).sort();
const text = (dir, name) => fs.readFileSync(path.join(dir, name), 'utf8');

test('a lock whose holder is gone is taken past the claim of a writer that is gone too: the lock is the new writer\'s, and neither claim is left', () => {
  const dir = workspace({ [FILE]: token(DEAD), [`${FILE}.reclaim`]: token(DEAD_TOO) });
  const lease = acquireLease(dir, past());
  assert.strictEqual(lease.ok, true, lease.reason);
  assert.strictEqual(lease.reclaimed, true);
  assert.deepStrictEqual(lease.previous, JSON.parse(token(DEAD)), 'it says whose lock it replaced, as any take-over does');
  assert.strictEqual(text(dir, FILE), lease.token);
  assert.deepStrictEqual(names(dir), [FILE], 'the dead writer\'s claim and the new writer\'s own are both gone');
  releaseLease(lease);
  assert.deepStrictEqual(names(dir), []);
});

test('a claim whose maker runs, or cannot be judged, is never gone past: the take is refused and nothing is touched', () => {
  for (const [what, claim] of [
    ['a writer that runs', token(LIVE)],
    ['a claim that holds nothing yet', ''],
    ['a claim that is not a token', 'another writer'],
    ['a claim that names no time', JSON.stringify({ pid: DEAD_TOO })],
  ]) {
    const dir = workspace({ [FILE]: token(DEAD), [`${FILE}.reclaim`]: claim });
    const lease = acquireLease(dir, past());
    assert.strictEqual(lease.ok, false, what);
    assert.strictEqual(lease.stale, true, what);
    assert.match(lease.reason, /^lease being reclaimed by another writer/, what);
    assert.deepStrictEqual(names(dir), [FILE, `${FILE}.reclaim`], `${what}: no claim was added or removed`);
    assert.strictEqual(text(dir, `${FILE}.reclaim`), claim, what);
    assert.strictEqual(text(dir, FILE), token(DEAD), `${what}: the lock is as it was`);
  }
});

test('a writer that died going past a dead claim is gone past in turn, by the next claim in line; a live one there is waited for', () => {
  const dir = workspace({ [FILE]: token(DEAD), [`${FILE}.reclaim`]: token(DEAD_TOO, 'a'), [`${FILE}.reclaim.1`]: token(DEAD_TOO, 'b') });
  const lease = acquireLease(dir, past());
  assert.strictEqual(lease.ok, true, lease.reason);
  assert.deepStrictEqual(names(dir), [FILE], 'every claim in the line is gone');

  const held = workspace({ [FILE]: token(DEAD), [`${FILE}.reclaim`]: token(DEAD_TOO), [`${FILE}.reclaim.1`]: token(LIVE) });
  const refused = acquireLease(held, past());
  assert.strictEqual(refused.ok, false);
  assert.match(refused.reason, /^lease being reclaimed by another writer/);
  assert.deepStrictEqual(names(held), [FILE, `${FILE}.reclaim`, `${FILE}.reclaim.1`], 'the dead writer\'s claim stays while a live writer is past it');
  assert.strictEqual(text(held, FILE), token(DEAD));
});

test('the line of dead claims has an end: past the last one the take is refused and names the file to delete', () => {
  const files = { [FILE]: token(DEAD), [`${FILE}.reclaim`]: token(DEAD_TOO, '0') };
  for (let level = 1; level <= 3; level += 1) files[`${FILE}.reclaim.${level}`] = token(DEAD_TOO, String(level));
  const dir = workspace(files);
  const before = names(dir);
  const lease = acquireLease(dir, past());
  assert.strictEqual(lease.ok, false);
  assert.match(lease.reason, /the reclaim was abandoned \(its claimer, pid 4444, is gone\); if no build or teardown of this workspace is running, delete .*\.lock\.reclaim\.3 and re-run$/);
  assert.deepStrictEqual(names(dir), before);
});

test('a lock that changed while the claims were gone past is not taken, and only the writer\'s own claim is removed', () => {
  const dir = workspace({ [FILE]: token(DEAD), [`${FILE}.reclaim`]: token(DEAD_TOO) });
  let reads = 0;
  // Another writer finishes its own take-over between this writer's look at the lock and its claim: the liveness check is the last thing before the claims, so the lock is changed there.
  const lease = acquireLease(dir, past({ processAlive: (pid) => { if (pid === DEAD && (reads += 1) === 1) fs.writeFileSync(path.join(dir, FILE), token(LIVE)); return pid === LIVE; } }));
  assert.strictEqual(lease.ok, false);
  assert.strictEqual(lease.reason, 'lease changed while it was being reclaimed');
  assert.strictEqual(text(dir, FILE), token(LIVE), 'the other writer\'s lock is untouched');
  assert.deepStrictEqual(names(dir), [FILE, `${FILE}.reclaim`], 'the dead claim stays for the writer that does take the lock');
});

test('a lock that does not ask for it keeps a dead writer\'s claim for a person to delete, as before', () => {
  const dir = workspace({ [FILE]: token(DEAD), [`${FILE}.reclaim`]: token(DEAD_TOO) });
  const lease = acquireLease(dir, deps());
  assert.strictEqual(lease.ok, false);
  assert.match(lease.reason, /the reclaim was abandoned \(its claimer, pid 4444, is gone\)/);
  assert.deepStrictEqual(names(dir), [FILE, `${FILE}.reclaim`]);
});

test('a rule of the caller\'s own for "gone" judges the claims too: only a claim it proves abandoned is gone past', () => {
  const gone = (held) => !!held && held.pid === DEAD_TOO;
  const dir = workspace({ [FILE]: token(DEAD_TOO, 'lock'), [`${FILE}.reclaim`]: token(DEAD_TOO, 'claim') });
  assert.strictEqual(acquireLease(dir, past({ isStale: gone })).ok, true);
  // A pid that does not run is not proof under a stricter rule: the claim of DEAD is one this rule does not call gone.
  const kept = workspace({ [FILE]: token(DEAD_TOO, 'lock'), [`${FILE}.reclaim`]: token(DEAD, 'claim') });
  assert.strictEqual(acquireLease(kept, past({ isStale: gone })).ok, false);
  assert.deepStrictEqual(names(kept), [FILE, `${FILE}.reclaim`]);
});

// --- who holds the data fix's lock ----------------------------------------------------------------------------------------------------------------------------

// The lock as the data fix's own port takes it (host/node/ports/operations.js): stamped with the owner record of host/process-owner.js, which says on which machine and in which pid space the pid is one.
const port = () => operationsPort();
const stamp = (extra = {}) => JSON.stringify({ ...ownerStamp(), rnd: 'r', ...extra });

test('the data fix\'s lock holds an owner record — the machine and the kind of system beside the pid — and a release leaves nothing', () => {
  const dir = makeTempDir('lease-dead-claim-');
  const lease = port().acquireLease(dir, { file: FILE });
  assert.strictEqual(lease.ok, true, lease.reason);
  const held = JSON.parse(text(dir, FILE));
  assert.strictEqual(isOwnerStamp(held), true, text(dir, FILE));
  assert.deepStrictEqual([held.pid, held.host, held.platform, typeof held.rnd], [process.pid, os.hostname(), process.platform, 'string']);
  port().releaseLease(lease);
  assert.deepStrictEqual(names(dir), []);
});

test('a lock or a claim whose maker cannot be judged from here — another machine\'s, whose pid means nothing on this one — is kept: the lock is not taken, the claim is not gone past', () => {
  const elsewhere = stamp({ pid: deadPid(), host: `${os.hostname()}-elsewhere` });
  const held = workspace({ [FILE]: elsewhere });
  const refused = port().acquireLease(held, { file: FILE });
  assert.strictEqual(refused.ok, false, 'a lock of another machine is held, though no process here has its pid');
  assert.strictEqual(text(held, FILE), elsewhere);
  const claimed = workspace({ [FILE]: stamp({ pid: deadPid() }), [`${FILE}.reclaim`]: elsewhere });
  const waiting = port().acquireLease(claimed, { file: FILE });
  assert.strictEqual(waiting.ok, false, 'a writer of another machine may be taking the lock over right now');
  assert.strictEqual(waiting.reason, 'lease being reclaimed by another writer', 'and the refusal does not call a claim abandoned that it cannot judge');
  assert.deepStrictEqual(names(claimed), [FILE, `${FILE}.reclaim`]);
  assert.strictEqual(text(claimed, `${FILE}.reclaim`), elsewhere);
});

test('a lock or a claim of this machine whose process is gone is taken over and gone past; one in the form an earlier version wrote — a pid and a time — is judged as that version judged it', () => {
  for (const [what, lock, claim] of [
    ['owner records', stamp({ pid: deadPid() }), stamp({ pid: deadPid(), rnd: 'c' })],
    ['an earlier version\'s lock and claim', JSON.stringify({ pid: deadPid(), at: 1, rnd: 'a' }), JSON.stringify({ pid: deadPid(), at: 2, rnd: 'b' })],
  ]) {
    const dir = workspace({ [FILE]: lock, [`${FILE}.reclaim`]: claim });
    const lease = port().acquireLease(dir, { file: FILE });
    assert.strictEqual(lease.ok, true, `${what}: ${lease.reason}`);
    assert.deepStrictEqual(names(dir), [FILE], what);
    port().releaseLease(lease);
  }
  // … and one of them whose process runs is held, in either form.
  // (No start time in the record: on Linux a record's start is compared with the process's own, and this one is made up.)
  for (const lock of [stamp({ pid: process.ppid, start: undefined }), JSON.stringify({ pid: process.ppid, at: 1, rnd: 'a' })]) {
    const dir = workspace({ [FILE]: lock });
    assert.strictEqual(port().acquireLease(dir, { file: FILE }).ok, false);
    assert.strictEqual(text(dir, FILE), lock);
  }
});

// The file-system calls a take makes about the lock and its claims, in order, as `call name`: the names are the lock's, with the random part of a staged name as <id>.
function watchingFs(dir, during, on = {}) {
  const calls = [];
  const real = {};
  // Only the calls the plugin makes: on some versions of Node a write of a whole file opens it through the same module object.
  let depth = 0;
  for (const name of ['writeFileSync', 'openSync', 'linkSync', 'renameSync', 'rmSync', 'unlinkSync']) {
    real[name] = fs[name];
    fs[name] = function watched(...args) {
      const about = typeof args[0] === 'string' && path.dirname(args[0]) === dir ? path.basename(name === 'linkSync' || name === 'renameSync' ? args[1] : args[0]).replace(/\.[0-9a-f]{12}\.tmp$/, '.<id>.tmp') : null;
      const outermost = depth === 0;
      if (about && outermost) calls.push(`${name.replace('Sync', '')} ${about}`);
      depth += 1;
      try {
        return on[name] && about && outermost ? on[name](args, () => real[name].apply(fs, args), about) : real[name].apply(fs, args);
      } finally {
        depth -= 1;
      }
    };
  }
  try {
    return { answer: during(), calls };
  } finally {
    Object.assign(fs, real);
  }
}

test('a lock and a claim never exist without their token: each is written under a staged name and given its name by a link, which makes it whole or not at all', () => {
  const dir = workspace({});
  const fresh = watchingFs(dir, () => port().acquireLease(dir, { file: FILE }));
  assert.strictEqual(fresh.answer.ok, true, fresh.answer.reason);
  assert.deepStrictEqual(fresh.calls, [`writeFile ${FILE}.<id>.tmp`, `link ${FILE}`, `rm ${FILE}.<id>.tmp`], 'the lock');
  port().releaseLease(fresh.answer);
  const stale = workspace({ [FILE]: stamp({ pid: deadPid() }) });
  const taken = watchingFs(stale, () => port().acquireLease(stale, { file: FILE }));
  assert.strictEqual(taken.answer.ok, true, taken.answer.reason);
  assert.deepStrictEqual(taken.calls.slice(0, 6), [`writeFile ${FILE}.<id>.tmp`, `link ${FILE}`, `rm ${FILE}.<id>.tmp`, `writeFile ${FILE}.reclaim.<id>.tmp`, `link ${FILE}.reclaim`, `rm ${FILE}.reclaim.<id>.tmp`], 'the refused create of the lock, then the claim');
  assert.deepStrictEqual(names(stale), [FILE]);
});

test('where a file cannot be given a second name the lock is created as it always was, and a lock that holds no token — an earlier version\'s, or such a create stopped half-way — is taken over by its age alone, as before', () => {
  const noLinks = { linkSync: () => { throw Object.assign(new Error('EPERM: operation not permitted, link'), { code: 'EPERM' }); } };
  const dir = workspace({});
  const made = watchingFs(dir, () => port().acquireLease(dir, { file: FILE }), noLinks);
  assert.strictEqual(made.answer.ok, true, made.answer.reason);
  assert.deepStrictEqual(made.calls, [`writeFile ${FILE}.<id>.tmp`, `link ${FILE}`, `rm ${FILE}.<id>.tmp`, `writeFile ${FILE}`]);
  assert.strictEqual(isOwnerStamp(JSON.parse(text(dir, FILE))), true);
  port().releaseLease(made.answer);
  // An empty lock: young, it is a creator caught between making it and writing it; older than the staleness window, it was abandoned.
  const young = workspace({ [FILE]: '' });
  assert.strictEqual(port().acquireLease(young, { file: FILE }).ok, false);
  const old = workspace({ [FILE]: '' });
  const longAgo = new Date(Date.now() - 6 * 60 * 1000);
  fs.utimesSync(path.join(old, FILE), longAgo, longAgo);
  const lease = port().acquireLease(old, { file: FILE });
  assert.strictEqual(lease.ok, true, lease.reason);
  // An empty CLAIM is never gone past, whatever its age: nothing shows whose it is.
  const claimed = workspace({ [FILE]: stamp({ pid: deadPid() }), [`${FILE}.reclaim`]: '' });
  fs.utimesSync(path.join(claimed, `${FILE}.reclaim`), longAgo, longAgo);
  assert.strictEqual(port().acquireLease(claimed, { file: FILE }).ok, false);
  assert.deepStrictEqual(names(claimed), [FILE, `${FILE}.reclaim`]);
});

test('the claims go from the last in line down — the writer\'s own first — so a writer stopped while removing them leaves a line that starts at the first name, which the next writer goes past', () => {
  const files = { [FILE]: stamp({ pid: deadPid() }), [`${FILE}.reclaim`]: stamp({ pid: deadPid(), rnd: '0' }), [`${FILE}.reclaim.1`]: stamp({ pid: deadPid(), rnd: '1' }) };
  const dir = workspace(files);
  const taken = watchingFs(dir, () => port().acquireLease(dir, { file: FILE }));
  assert.strictEqual(taken.answer.ok, true, taken.answer.reason);
  assert.deepStrictEqual(taken.calls.filter((call) => /^rm .*\.reclaim(\.\d)?$/.test(call)), [`rm ${FILE}.reclaim.2`, `rm ${FILE}.reclaim.1`, `rm ${FILE}.reclaim`]);
  // Stopped after its own claim went: what is left is the two dead claims, in line from the first name.
  const cut = workspace(files);
  let stopped = false;
  const last = watchingFs(cut, () => port().acquireLease(cut, { file: FILE }), { rmSync: (args, pass, about) => { if (stopped) throw new Error('stopped'); pass(); if (about === `${FILE}.reclaim.2`) stopped = true; } });
  assert.strictEqual(last.answer.ok, true, last.answer.reason);
  assert.deepStrictEqual(names(cut), [FILE, `${FILE}.reclaim`, `${FILE}.reclaim.1`]);
});

// --- real processes ---------------------------------------------------------------------------------------------------------------------------------------

// A child that takes the lease through the data fix's port, says so, and then stops as asked: `kill` waits to be killed, `memory` fills its heap until Node aborts it. `takeover` is a child that
// is stopped INSIDE its take-over of a stale lock: right after its claim got its name, before it writes the lock — the real call, stopped where a kill or an exhausted heap can stop it.
const HOLDER = `
const fs = require('node:fs');
const [, operations, appLease, dir, file, what, how] = process.argv;
const stop = () => {
  process.stdout.write('ready\\n');
  if (how === 'memory') { const hold = []; for (;;) hold.push(new Array(100000).fill('x' + hold.length)); }
  setInterval(() => {}, 1000);
};
if (what.startsWith('takeover')) {
  const halt = () => {
    process.stdout.write('ready\\n');
    if (how === 'memory') { const hold = []; for (;;) hold.push(new Array(100000).fill('x' + hold.length)); }
    process.kill(process.pid, 'SIGKILL');
    for (;;) { /* until the kill lands */ }
  };
  const link = fs.linkSync;
  fs.linkSync = function (from, to) {
    const answer = link.call(this, from, to);
    if (what === 'takeover' && String(to).endsWith('.reclaim')) halt();
    return answer;
  };
  const rename = fs.renameSync;
  fs.renameSync = function (from, to) {
    const lock = String(to).endsWith('.lock');
    if (lock && what === 'takeover-before-rename') halt();
    const answer = rename.call(this, from, to);
    if (lock && what === 'takeover-after-rename') halt();
    return answer;
  };
  require(operations).operationsPort().acquireLease(dir, { file });
  throw new Error('the take-over was not stopped');
} else if (what === 'lease') {
  const lease = require(operations).operationsPort().acquireLease(dir, { file });
  if (!lease.ok) throw new Error(lease.reason);
  stop();
} else {
  require(appLease).withAppBuildLease({ workspaceDir: dir, appUniqueName: 'contoso_app' }, () => new Promise(stop));
}
`;
// Runs the child until it is ready, stops it, and answers its pid once it is gone.
function stoppedChild(dir, what, how) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--max-old-space-size=32', '-e', HOLDER, OPERATIONS, APP_LEASE, dir, FILE, what, how], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    let err = '';
    child.stderr.on('data', (chunk) => { err += chunk; });
    child.stdout.on('data', (chunk) => {
      out += chunk;
      if (how === 'kill' && !what.startsWith('takeover') && out.includes('ready')) child.kill('SIGKILL');
    });
    child.on('error', reject);
    child.on('exit', (status, signal) => {
      if (!out.includes('ready')) return reject(new Error(`the child stopped before it was ready (${status}, ${signal}): ${err.slice(-600)}`));
      if (how === 'memory' && !/heap out of memory/.test(err)) return reject(new Error(`the child did not run out of memory (${status}, ${signal}): ${err.slice(-600)}`));
      if (/the take-over was not stopped/.test(err)) return reject(new Error('the take-over ran to its end'));
      return resolve(child.pid);
    });
  });
}
// What is in the folder but the staged files of a writer that was stopped between giving a file its name and removing the staged one (nothing reads them).
const settled = (dir) => names(dir).filter((name) => !name.endsWith('.tmp'));

for (const how of ['kill', 'memory']) {
  const ended = how === 'kill' ? 'is killed' : 'runs out of memory';
  test(`kill test: a data fix that ${ended} holding its lease leaves a lock the next one takes over`, async () => {
    const dir = makeTempDir('lease-dead-claim-');
    const pid = await stoppedChild(dir, 'lease', how);
    assert.strictEqual(JSON.parse(text(dir, FILE)).pid, pid, 'fixture: the dead run\'s lock is there');
    // Keep the SIGKILL case on the real PID; the OOM case tests the files the crash left.
    const gone = how === 'kill' ? pid : pinDeadLeases(dir, pid).gone;
    const lease = await onceOwnerGone(gone, () => port().acquireLease(dir, { file: FILE }));
    assert.strictEqual(lease.ok, true, `${lease.reason}${reuseNote(pid)}`);
    assert.strictEqual(lease.previous.pid, gone);
    port().releaseLease(lease);
    assert.deepStrictEqual(names(dir), []);
  });

  test(`kill test: a data fix that ${ended} inside its take-over of a dead run's lock — its claim made, the lock not yet written — does not block the next one`, async () => {
    const dir = makeTempDir('lease-dead-claim-');
    const holder = pinDeadLeases(dir, await stoppedChild(dir, 'lease', 'kill')).gone;
    const claimer = await stoppedChild(dir, 'takeover', how);
    assert.deepStrictEqual(settled(dir), [FILE, `${FILE}.reclaim`], 'fixture: a dead holder\'s lock and the claim of a writer stopped in its take-over');
    assert.strictEqual(JSON.parse(text(dir, `${FILE}.reclaim`)).pid, claimer);
    assert.strictEqual(JSON.parse(text(dir, FILE)).pid, holder, 'fixture: the lock is still the dead holder\'s');
    const claim = path.join(dir, FILE + '.reclaim');
    if (how === 'memory') assert.ok(pinDeadLeases(dir, claimer).files.includes(claim));
    const lease = how === 'kill'
      ? await onceOwnerGone(claimer, () => port().acquireLease(dir, { file: FILE }))
      : port().acquireLease(dir, { file: FILE });
    assert.strictEqual(lease.ok, true, lease.reason + reuseNote(claimer));
    assert.strictEqual(lease.previous.pid, holder);
    assert.deepStrictEqual(settled(dir), [FILE]);
    port().releaseLease(lease);
  });

  test(`kill test: a build that ${ended} holding an app's build lock leaves one the next build takes over, and says whose it was`, async () => {
    const dir = makeTempDir('lease-dead-claim-');
    const pid = await stoppedChild(dir, 'build', how);
    assert.strictEqual(names(dir).filter((name) => /^app-build\.[0-9a-f]{64}\.lock$/.test(name)).length, 1, 'fixture: the dead build\'s lock is there');
    const gone = how === 'kill' ? pid : pinDeadLeases(dir, pid).gone;
    const warnings = [];
    const answer = await onceOwnerGone(gone, () => require(APP_LEASE).withAppBuildLease({
      workspaceDir: dir, appUniqueName: 'contoso_app', warn: (message) => warnings.push(message),
    }, async () => 'built')).catch((error) => { throw new Error(`${error.message}${reuseNote(pid)}`, { cause: error }); });
    assert.strictEqual(answer, 'built');
    assert.strictEqual(warnings.length, 1);
    assert.match(warnings[0], new RegExp(`^released the build lock for 'contoso_app': the build that held it \\(pid ${gone} on `));
    assert.deepStrictEqual(names(dir), []);
  });
}

// Several writers at once, each a process of its own. Each loads what it needs, says it is ready, and waits — reading, not spinning — for a line on its standard input; the test sends that line to
// all of them once every one has said it is ready. Each then prints what its take answered and, when it won, holds the lease until it is stopped.
const RACER = `
const [, operations, dir, file] = process.argv;
const port = require(operations).operationsPort();
process.stdin.once('data', () => {
  const lease = port.acquireLease(dir, { file });
  if (lease.ok) setInterval(() => {}, 1000);
  process.stdout.write(JSON.stringify({ ok: lease.ok, token: lease.token, reason: lease.reason }) + '\\n', () => { if (!lease.ok) process.exit(0); });
});
process.stdout.write('ready\\n');
`;
const READY_MS = 30000;
test('kill test: of several data fixes that find a dead run\'s lock and the claim of a writer stopped in its take-over at the same moment, exactly one takes the lock', async () => {
  for (let round = 0; round < 3; round += 1) {
    const dir = makeTempDir('lease-dead-claim-');
    assert.deepStrictEqual(pinDeadLeases(dir, await stoppedChild(dir, 'lease', 'kill')).files, [path.join(dir, FILE)]);
    assert.deepStrictEqual(pinDeadLeases(dir, await stoppedChild(dir, 'takeover', 'kill')).files, [path.join(dir, FILE + '.reclaim')]);
    const racers = [];
    try {
      for (let i = 0; i < 6; i += 1) {
        const child = spawn(process.execPath, ['-e', RACER, OPERATIONS, dir, FILE], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
        const racer = { child, out: '' };
        // Two lines, in order: `ready`, then the answer. Each is waited for, with a bound, and a racer that ends without one fails the wait.
        racer.line = (n) => new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(`a racer did not print line ${n} in ${READY_MS} ms`)), READY_MS);
          const look = () => {
            const lines = racer.out.split('\n');
            if (lines.length > n) { clearTimeout(timer); resolve(lines[n - 1]); return true; }
            return false;
          };
          child.stdout.on('data', (chunk) => { racer.out += chunk; look(); });
          child.on('error', (error) => { clearTimeout(timer); reject(error); });
          child.on('exit', (status) => { if (!look()) { clearTimeout(timer); reject(new Error(`a racer ended without line ${n} (${status})`)); } });
          look();
        });
        racers.push(racer);
      }
      await Promise.all(racers.map((racer) => racer.line(1)));
      const answered = racers.map((racer) => racer.line(2));
      for (const racer of racers) racer.child.stdin.write('go\n');
      const answers = (await Promise.all(answered)).map((line) => JSON.parse(line));
      const winners = answers.filter((answer) => answer.ok);
      assert.strictEqual(winners.length, 1, `round ${round}: ${JSON.stringify(answers.map((answer) => answer.ok || answer.reason))}`);
      assert.strictEqual(text(dir, FILE), winners[0].token, 'and the lock holds the winner\'s token');
      assert.deepStrictEqual(settled(dir), [FILE], 'no claim is left');
    } finally {
      // Every child is stopped and waited for, however the round ended.
      await Promise.all(racers.map((racer) => new Promise((resolve) => {
        if (racer.child.exitCode !== null || racer.child.signalCode) return resolve();
        racer.child.on('exit', resolve);
        racer.child.kill('SIGKILL');
        return undefined;
      })));
    }
  }
});

// --- a take-over gives the lock its token whole -------------------------------------------------------------------------------------------------------------------

test('a take-over never leaves the lock without an owner record: the new token is written under a staged name and renamed over the stale lock, under the claim', () => {
  const dir = workspace({ [FILE]: stamp({ pid: deadPid() }) });
  const looks = [];
  const taken = watchingFs(dir, () => port().acquireLease(dir, { file: FILE }), { renameSync: (args, pass) => { looks.push(text(dir, FILE)); const answer = pass(); looks.push(text(dir, FILE)); return answer; } });
  assert.strictEqual(taken.answer.ok, true, taken.answer.reason);
  const after = taken.calls.slice(taken.calls.indexOf(`link ${FILE}.reclaim`) + 1);
  assert.deepStrictEqual(after.filter((call) => !call.startsWith('rm ')), [`writeFile ${FILE}.<id>.tmp`, `rename ${FILE}`], 'staged, then renamed into place');
  assert.ok(!taken.calls.includes(`writeFile ${FILE}`), 'the lock is never opened to be written in place');
  assert.strictEqual(looks.length, 2);
  for (const held of looks) assert.strictEqual(isOwnerStamp(JSON.parse(held)), true, 'before the rename and after it the lock holds a whole owner record');
  assert.strictEqual(looks[1], taken.answer.token);
  assert.deepStrictEqual(names(dir), [FILE]);
});

for (const [when, what] of [['right before the new token is renamed over the stale lock', 'takeover-before-rename'], ['right after it', 'takeover-after-rename']]) {
  test(`kill test: a data fix killed in its take-over ${when} leaves a lock that names a process — never an empty one — and the next data fix takes it over at once`, async () => {
    const dir = makeTempDir('lease-dead-claim-');
    const holder = pinDeadLeases(dir, await stoppedChild(dir, 'lease', 'kill')).gone;
    const claimer = await stoppedChild(dir, what, 'kill');
    const held = JSON.parse(text(dir, FILE));
    assert.strictEqual(isOwnerStamp(held), true, 'the lock holds a whole owner record');
    assert.strictEqual(held.pid, what === 'takeover-before-rename' ? holder : claimer);
    assert.deepStrictEqual(settled(dir), [FILE, `${FILE}.reclaim`], 'fixture: the stopped writer\'s claim is still there');
    const { files } = pinDeadLeases(dir, claimer);
    assert.ok(files.includes(path.join(dir, FILE + '.reclaim')));
    assert.strictEqual(files.includes(path.join(dir, FILE)), held.pid === claimer);
    const lease = port().acquireLease(dir, { file: FILE });
    assert.strictEqual(lease.ok, true, lease.reason);
    assert.deepStrictEqual(settled(dir), [FILE]);
    port().releaseLease(lease);
    assert.deepStrictEqual(names(dir), []);
  });
}
