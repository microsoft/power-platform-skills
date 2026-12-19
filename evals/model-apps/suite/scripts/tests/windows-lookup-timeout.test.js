'use strict'; // @test area=hosts layer=entry kind=behaviour
// Two Windows lookups that go through Windows PowerShell, and a machine that is slow to start it: who owns the plugin's own temporary folder (host/windows-folder-acl.js, which
// host/temp-workspace.js asks before it trusts that folder) and how the machine writes the current user's account (`spell`, host/windows-access-helper.js, which host/private-folder.js asks
// before it locks a data fix's or an import's folder down for a user the system may write by a two-letter name).
//
// Both refuse when they get no answer - that stays so. What is pinned here is what a TIME-OUT is: PowerShell that did not answer within its bound says nothing about the folder or the account,
// so it is told apart from every other failure, it is never remembered as a verdict, and the lookup is made ONCE more, with the same bounds and every comparison made again. Every other
// failure refuses at once, as before. Nothing here starts a real program or waits for a real one to be slow: the programs and the helper's thread are stood in for, and a time-out is a
// thread that never answers, against a bound made short for that one start or request.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const workerThreads = require('node:worker_threads');
const { PLUGIN_ROOT } = require('./helpers/plugin-root.js');
const { machine, E } = require('./helpers/windows-access-stand-in.js');

const HOST = path.join(PLUGIN_ROOT, 'scripts', 'host');
const { windowsFolderIsPrivate } = require(path.join(HOST, 'windows-folder-acl.js'));
const { makeTempWorkspace, workspaceParent } = require(path.join(HOST, 'temp-workspace.js'));
const { lockDownFolder } = require(path.join(HOST, 'private-folder.js'));
const helper = require(path.join(HOST, 'windows-access-helper.js'));
const FAKE_THREAD = path.join(__dirname, 'helpers', 'fake-access-helper-thread.js');

const USER = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
const OTHER = 'S-1-5-21-1111111111-2222222222-3333333333-1002';
const PRIVATE_LIST = `D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;FA;;;${USER})`;
const OWNER_NOT_READ = 'its owner could not be read (PowerShell)';

function scratch(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

// --- the owner of a folder (host/windows-folder-acl.js) ------------------------------------------------------------------------------------------------------------------------

// What spawnSync answers for a program it stopped at its `timeout` (https://nodejs.org/api/child_process.html#child_processspawnsynccommand-args-options): no status, the signal it was
// stopped with, and an error whose code is ETIMEDOUT. ENOBUFS is the same shape for output past `maxBuffer`: the program ran, and printed too much - that is not slow.
const spawnError = (code, signal = null) => () => ({ status: null, signal, stdout: '', stderr: '', error: Object.assign(new Error(`spawnSync powershell ${code}`), { code }) });
const TIMED_OUT = spawnError('ETIMEDOUT', 'SIGTERM');
const owned = (sid) => () => ({ status: 0, stdout: `${sid}\r\n`, stderr: '' });
const NON_TIMEOUTS = [
  ['PowerShell could not be started', spawnError('ENOENT'), 'error'],
  ['PowerShell printed more than is kept', spawnError('ENOBUFS', 'SIGTERM'), 'error'],
  ['PowerShell exited 1', () => ({ status: 1, stdout: '', stderr: 'Cannot invoke method. Method invocation is supported only on core types in this language mode.' }), 'exited'],
  ['PowerShell printed nothing', () => ({ status: 0, stdout: '', stderr: '' }), 'malformed'],
  ['PowerShell printed a name, not a SID', () => ({ status: 0, stdout: 'CONTOSO\\maker\r\n', stderr: '' }), 'malformed'],
];

// The programs the owner lookup starts, stood in for: `whoami` answers the user; each `icacls /save` writes the next of `lists` (the last one again once they run out) as icacls writes it - UTF-16,
// to the file it is given; each PowerShell start answers the next of `owners`, and a start for which the test gave no answer is noted as one too many.
function windows({ lists = [PRIVATE_LIST], owners, saveStatus = () => 0, onOwner = () => {} }) {
  const calls = [];
  let saves = 0;
  let asked = 0;
  const run = (name, args, options) => {
    calls.push({ name, args, options });
    if (name === 'whoami') return { status: 0, stdout: `"CONTOSO\\maker","${USER}"\r\n`, stderr: '' };
    if (name === 'icacls') {
      const status = saveStatus(saves);
      const list = lists[Math.min(saves, lists.length - 1)];
      saves += 1;
      if (status !== 0) return { status, stdout: '', stderr: '' };
      fs.writeFileSync(args[2], Buffer.from(`parent\r\n${list}\r\n\r\n`, 'utf16le'));
      return { status: 0, stdout: 'Successfully processed 1 files; Failed processing 0 files\r\n', stderr: '' };
    }
    if (name === 'powershell') {
      asked += 1;
      onOwner(asked);
      if (asked > owners.length) return { status: 0, stdout: 'asked one time too many\r\n', stderr: '' };
      return owners[asked - 1]();
    }
    throw new Error(`unexpected program ${name}`);
  };
  return { run, calls, names: () => calls.map((c) => c.name) };
}

test('the owner lookup tells a time-out apart: PowerShell stopped at its bound is `timeout`; could not be started or printed past what is kept (ENOBUFS) is `error`; a status is `exited`; nothing or not a SID is `malformed` — the reason a maker reads is the same, and holds nothing PowerShell printed', (t) => {
  const saveIn = scratch(t, 'owner-timeout-');
  const twice = windows({ owners: [TIMED_OUT, TIMED_OUT] });
  const timedOut = windowsFolderIsPrivate('C:\\Temp\\p', { run: twice.run, saveIn });
  assert.deepStrictEqual([timedOut.ok, timedOut.lookup, timedOut.reason], [false, 'timeout', OWNER_NOT_READ]);
  for (const [what, answer, category] of NON_TIMEOUTS) {
    const faked = windows({ owners: [answer] });
    const verdict = windowsFolderIsPrivate('C:\\Temp\\p', { run: faked.run, saveIn });
    assert.deepStrictEqual([what, verdict.ok, verdict.lookup, verdict.reason, verdict.unreadable], [what, false, category, OWNER_NOT_READ, undefined]);
  }
  assert.deepStrictEqual(fs.readdirSync(saveIn), [], 'every saved list is removed');
});

test('the owner lookup that timed out is made once more — the WHOLE judgement, the access list and then the owner, with the same commands and bounds — and a valid answer to it is taken', (t) => {
  const saveIn = scratch(t, 'owner-timeout-');
  const faked = windows({ owners: [TIMED_OUT, owned(USER)] });
  const verdict = windowsFolderIsPrivate('C:\\Temp\\p', { run: faked.run, saveIn });
  assert.deepStrictEqual([verdict.ok, verdict.owner, verdict.lookup], [true, USER, undefined], verdict.reason);
  assert.deepStrictEqual(faked.names(), ['whoami', 'icacls', 'powershell', 'icacls', 'powershell'], 'the user is asked once; the list is read again before the owner is');
  const [first, again] = faked.calls.filter((c) => c.name === 'powershell');
  assert.deepStrictEqual(again.args, first.args, 'the same command');
  assert.deepStrictEqual(again.options, first.options, 'the same bound and the same environment');
  assert.strictEqual(first.options.timeout, 30000, 'the bound is the one it always had');
  const saves = faked.calls.filter((c) => c.name === 'icacls');
  assert.deepStrictEqual(saves.map((c) => [c.args[0], c.args[1]]), [['C:\\Temp\\p', '/save'], ['C:\\Temp\\p', '/save']]);
  assert.notStrictEqual(saves[0].args[2], saves[1].args[2], 'each save is a file of its own');
  assert.deepStrictEqual(fs.readdirSync(saveIn), [], 'and both are removed');
});

test('after a time-out every comparison is made again on what is read again: a list changed in the meantime refuses without asking the owner, a foreign owner refuses, a list that cannot be saved is the "not now" it always was', (t) => {
  const saveIn = scratch(t, 'owner-timeout-');
  const widened = windows({ lists: [PRIVATE_LIST, `${PRIVATE_LIST}(A;OICI;0x1301bf;;;WD)`], owners: [TIMED_OUT] });
  const changed = windowsFolderIsPrivate('C:\\Temp\\p', { run: widened.run, saveIn });
  assert.strictEqual(changed.ok, false);
  assert.match(changed.reason, /S-1-1-0/, 'the list read again names who may now change the folder');
  assert.deepStrictEqual(widened.names(), ['whoami', 'icacls', 'powershell', 'icacls'], 'the owner is not asked about a list that has refused');

  const foreign = windows({ owners: [TIMED_OUT, owned(OTHER)] });
  const theirs = windowsFolderIsPrivate('C:\\Temp\\p', { run: foreign.run, saveIn });
  assert.deepStrictEqual([theirs.ok, theirs.owner, theirs.lookup], [false, OTHER, undefined]);
  assert.match(theirs.reason, new RegExp(`its owner is ${OTHER}`));

  const going = windows({ owners: [TIMED_OUT], saveStatus: (n) => (n === 1 ? 5 : 0) });
  const unreadable = windowsFolderIsPrivate('C:\\Temp\\p', { run: going.run, saveIn });
  assert.deepStrictEqual([unreadable.ok, unreadable.unreadable, unreadable.lookup], [false, true, undefined], unreadable.reason);
  assert.deepStrictEqual(fs.readdirSync(saveIn), []);
});

test('the owner lookup is made at most twice: a second time-out refuses, as `timeout`, and there is no third', (t) => {
  const saveIn = scratch(t, 'owner-timeout-');
  const faked = windows({ owners: [TIMED_OUT, TIMED_OUT] });
  const verdict = windowsFolderIsPrivate('C:\\Temp\\p', { run: faked.run, saveIn });
  assert.deepStrictEqual([verdict.ok, verdict.lookup], [false, 'timeout']);
  assert.deepStrictEqual(faked.names(), ['whoami', 'icacls', 'powershell', 'icacls', 'powershell']);
});

test('any other failure of the owner lookup refuses at once, without asking again', (t) => {
  const saveIn = scratch(t, 'owner-timeout-');
  for (const [what, answer] of NON_TIMEOUTS) {
    const faked = windows({ owners: [answer] });
    const verdict = windowsFolderIsPrivate('C:\\Temp\\p', { run: faked.run, saveIn });
    assert.deepStrictEqual([what, verdict.ok, verdict.reason], [what, false, OWNER_NOT_READ]);
    assert.deepStrictEqual(faked.names(), ['whoami', 'icacls', 'powershell'], `${what}: asked once`);
  }
});

test('a time-out followed by any other failure of the owner lookup refuses with that failure, and asks no third time', (t) => {
  const saveIn = scratch(t, 'owner-timeout-');
  for (const [what, answer, category] of NON_TIMEOUTS) {
    const faked = windows({ owners: [TIMED_OUT, answer] });
    const verdict = windowsFolderIsPrivate('C:\\Temp\\p', { run: faked.run, saveIn });
    assert.deepStrictEqual([what, verdict.ok, verdict.lookup], [what, false, category]);
    assert.deepStrictEqual(faked.names(), ['whoami', 'icacls', 'powershell', 'icacls', 'powershell'], `a time-out, then: ${what}`);
  }
});

// --- what the plugin's temporary folder remembers (host/temp-workspace.js) ----------------------------------------------------------------------------------------------------

// A temp folder of the test's own, the plugin's folder already in it (as another run left it), and the real owner lookup on the stood-in programs. `uid: null` takes the Windows route on
// every platform; a folder this process makes would be given a list of its own (`folderProtect`), which is not what is asked here.
function existingParent(t, faked, extra = {}) {
  const root = scratch(t, 'owner-timeout-ws-');
  const saveIn = fs.mkdtempSync(path.join(root, 'acl-'));
  const slept = [];
  const deps = {
    os: { tmpdir: () => root }, uid: null, pause: (ms) => slept.push(ms),
    folderProtect: () => ({ ok: true, reason: 'stood in for' }),
    folderPrivacy: (folder) => windowsFolderIsPrivate(folder, { run: faked.run, saveIn }),
    ...extra,
  };
  const parent = workspaceParent(deps);
  fs.mkdirSync(parent);
  return { root, parent, deps, slept };
}
const ownerReads = (faked) => faked.names().filter((name) => name === 'powershell').length;

test('a folder whose owner lookup timed out twice is not used, and that is NOT remembered: the next workspace asks Windows again — with no pause and no attempt loop between', (t) => {
  const faked = windows({ owners: [TIMED_OUT, TIMED_OUT, owned(USER)] });
  const { root, parent, deps, slept } = existingParent(t, faked);
  const first = makeTempWorkspace('genpage-', deps);
  assert.strictEqual(path.dirname(first), root, 'the plain temp folder, as for any refusal');
  assert.deepStrictEqual([ownerReads(faked), slept], [2, []], 'two lookups, and no wait');
  const second = makeTempWorkspace('genpage-', deps);
  assert.strictEqual(path.dirname(second), parent, 'asked again, and private');
  assert.strictEqual(ownerReads(faked), 3);
  makeTempWorkspace('genpage-', deps);
  assert.strictEqual(ownerReads(faked), 3, 'and the answer that came is remembered, as it always was');
});

test('a strict workspace refused for a timed-out owner lookup throws the refusal it always threw — no code, so no attempt loop — and the next one asks again', (t) => {
  const faked = windows({ owners: [TIMED_OUT, TIMED_OUT, owned(USER)] });
  const { parent, deps, slept } = existingParent(t, faked, { strict: true });
  assert.throws(() => makeTempWorkspace('genpage-', deps), (error) => error.code === undefined && error.message === `${parent} can be changed by others: ${OWNER_NOT_READ}`);
  assert.deepStrictEqual([ownerReads(faked), slept], [2, []]);
  assert.strictEqual(path.dirname(makeTempWorkspace('genpage-', deps)), parent);
  assert.strictEqual(ownerReads(faked), 3);
});

test('a definitive refusal is remembered as before — a foreign owner, and any other failure of the lookup: the folder is not asked about again', (t) => {
  for (const [what, owners] of [
    ['a foreign owner', [owned(OTHER)]],
    ['PowerShell exited 1', [NON_TIMEOUTS[2][1]]],
    ['PowerShell printed past what is kept', [NON_TIMEOUTS[1][1]]],
    ['PowerShell printed nothing', [NON_TIMEOUTS[3][1]]],
  ]) {
    const faked = windows({ owners });
    const { root, deps, slept } = existingParent(t, faked);
    assert.strictEqual(path.dirname(makeTempWorkspace('genpage-', deps)), root, what);
    assert.strictEqual(path.dirname(makeTempWorkspace('genpage-', deps)), root, what);
    assert.deepStrictEqual([what, ownerReads(faked), slept], [what, 1, []], `${what}: not asked again`);
  }
});

test('a definitive answer found by the lookup made again after a time-out is remembered as any is: a foreign owner, and a valid owner', (t) => {
  for (const [what, owners, used] of [['a foreign owner', [TIMED_OUT, owned(OTHER)], false], ['the user', [TIMED_OUT, owned(USER)], true]]) {
    const faked = windows({ owners });
    const { root, parent, deps, slept } = existingParent(t, faked);
    assert.strictEqual(path.dirname(makeTempWorkspace('genpage-', deps)), used ? parent : root, what);
    assert.strictEqual(path.dirname(makeTempWorkspace('genpage-', deps)), used ? parent : root, what);
    assert.deepStrictEqual([what, ownerReads(faked), slept], [what, 2, []], `${what}: asked twice once, and not again`);
  }
});

test('the folder is the same folder after the lookup made again: a folder replaced while its owner lookup timed out is judged afresh, and the answer about the folder that was there does not count', (t) => {
  let identity = 1;
  let parentPath = null;
  const identified = { ...fs, lstatSync: (target, ...rest) => {
    const st = fs.lstatSync(target, ...rest);
    return target === parentPath ? Object.assign(Object.create(Object.getPrototypeOf(st)), st, { ino: identity }) : st;
  } };
  // The first lookup times out while the folder is replaced; the one made again answers for the folder that was looked at - which is not there any more; the folder now there is another's.
  const faked = windows({ owners: [TIMED_OUT, owned(USER), owned(OTHER)], onOwner: (n) => { if (n === 1) identity = 2; } });
  const { root, parent, deps } = existingParent(t, faked, { fs: identified });
  parentPath = parent;
  assert.strictEqual(path.dirname(makeTempWorkspace('genpage-', deps)), root, 'the folder that is there now is another\'s: not used');
  assert.strictEqual(ownerReads(faked), 3, 'a time-out, the lookup made again (about a folder that was replaced), and the folder now there');
});

// --- the helper, and how the machine writes an account (host/windows-access-helper.js, host/private-folder.js) ---------------------------------------------------------------------

const DEFAULT_LIMITS = { ...helper.limits };
// The helper's thread, stood in for (helpers/fake-access-helper-thread.js): `plans[n]` is what the n-th thread started does ('unavailable': no thread can be had). `bounds[n]` are the bounds in force
// from the n-th start on - a short start or request bound for a thread that never answers, the real ones back for the next. Every thread started, and each one ended, is noted.
function helperThreads(t, plans, bounds = []) {
  const RealWorker = workerThreads.Worker;
  const log = [];
  let started = 0;
  const apply = (n) => Object.assign(helper.limits, DEFAULT_LIMITS, bounds[Math.min(n, bounds.length - 1)] || {});
  apply(0);
  t.mock.method(workerThreads, 'Worker', function HelperThread(file, options) {
    const n = started;
    started += 1;
    log.push(`start ${n + 1}`);
    apply(n);
    assert.strictEqual(path.basename(file), 'windows-access-helper-worker.js');
    const plan = plans[Math.min(n, plans.length - 1)];
    if (plan === 'unavailable') throw new Error('no thread can be had');
    const thread = new RealWorker(FAKE_THREAD, { ...options, workerData: { ...options.workerData, plan } });
    const terminate = thread.terminate.bind(thread);
    thread.terminate = () => { log.push(`end ${n + 1}`); return terminate(); };
    return thread;
  });
  t.after(() => {
    helper.end();
    Object.assign(helper.limits, DEFAULT_LIMITS);
  });
  return { starts: () => started, log };
}
const SHORT_START = { startMs: 60 };
const SHORT_REQUEST = { requestMs: 60 };
const LIST = `D:PAI(A;OICI;FA;;;${USER})`;

// Every way a request of the helper can end without an answer, and what the helper says of it (`failure()`): its start or the request outlasted its bound (`timeout`); the program could not be
// started, or ended before it was ready or before it answered (`ended` - never a time-out: a program that has gone was not slow); `no` (`refused`); a start or an answer that is none (`malformed`);
// no thread to be had (`unavailable`); an answer that is in the protocol but says nothing - an empty spelling (`invalid-answer`). And in which phase (`phase()`): the helper's start (`startup`) or the
// request made of a helper that had started (`request`) - so a slow start is told apart from a slow answer.
const NO_ANSWER = [
  ['a start that never comes', { start: 'silent' }, SHORT_START, 'timeout', 'startup'],
  ['a start that is never ready', { start: 'no-ready' }, SHORT_START, 'timeout', 'startup'],
  ['a request never answered', { answers: ['silent'] }, SHORT_REQUEST, 'timeout', 'request'],
  ['a program that ends before it is ready', { start: 'ended' }, {}, 'ended', 'startup'],
  ['a program that could not be started', { start: 'not-started' }, {}, 'ended', 'startup'],
  ['a program that ends before it answers', { answers: ['ended'] }, {}, 'ended', 'request'],
  ['a start that is not `ready`', { start: 'not-ready' }, {}, 'malformed', 'startup'],
  ['an answer that is none', { answers: ['garbage'] }, {}, 'malformed', 'request'],
  ['`no`', { answers: ['no'] }, {}, 'refused', 'request'],
  ['no thread', 'unavailable', {}, 'unavailable', 'startup'],
  ['an empty spelling', { answers: [{ value: '' }] }, {}, 'invalid-answer', 'request'],
];

test('a request of the helper that has no answer is asked once: the helper itself asks nothing again, whatever the reason — a time-out included', async (t) => {
  for (const [what, plan, bounds] of NO_ANSWER) {
    await t.test(what, (st) => {
      const threads = helperThreads(st, [plan], [bounds]);
      assert.strictEqual(helper.spell(LIST), null);
      assert.strictEqual(threads.starts(), 1, 'no second helper: a request is asked once');
    });
  }
  await t.test('`no` keeps the helper', (st) => {
    const threads = helperThreads(st, [{ answers: ['no'] }]);
    assert.strictEqual(helper.spell(LIST), null);
    assert.strictEqual(helper.pid(), 424242);
    assert.strictEqual(helper.spell(LIST), LIST);
    assert.strictEqual(threads.starts(), 1);
  });
});

test('the helper tells why a request had no answer — a time-out apart from a program that ended, a `no`, an answer that is none, an empty spelling and no thread — and in which phase, its start or the request; an answer clears both', async (t) => {
  for (const [what, plan, bounds, category, phase] of NO_ANSWER) {
    await t.test(what, (st) => {
      helperThreads(st, [plan], [bounds]);
      assert.strictEqual(helper.spell(LIST), null);
      assert.strictEqual(helper.failure(), category);
      assert.strictEqual(helper.phase(), phase);
    });
  }
  await t.test('an answer', (st) => {
    const threads = helperThreads(st, [{ answers: ['no'] }]);
    assert.strictEqual(helper.spell(LIST), null);
    assert.strictEqual(helper.failure(), 'refused');
    assert.strictEqual(helper.phase(), 'request');
    assert.strictEqual(helper.spell(LIST), LIST);
    assert.strictEqual(helper.failure(), null, 'an answer clears what the request before it was');
    assert.strictEqual(helper.phase(), null);
    assert.strictEqual(threads.starts(), 1, 'and the helper is kept: one for every request');
  });
  await t.test('a replacement and a read that time out', (st) => {
    helperThreads(st, [{ answers: ['silent'] }, { start: 'silent' }], [SHORT_REQUEST, SHORT_START]);
    assert.strictEqual(helper.replace('\\\\?\\C:\\work\\plan', LIST), false);
    assert.deepStrictEqual([helper.failure(), helper.phase()], ['timeout', 'request']);
    assert.strictEqual(helper.read('\\\\?\\C:\\work\\plan'), null);
    assert.deepStrictEqual([helper.failure(), helper.phase()], ['timeout', 'startup']);
  });
  await t.test('an empty spelling keeps the helper: it is an answer the program gave, and not one that can be used', (st) => {
    const threads = helperThreads(st, [{ answers: [{ value: '' }] }]);
    assert.strictEqual(helper.spell(LIST), null);
    assert.strictEqual(helper.pid(), 424242);
    assert.strictEqual(helper.spell(LIST), LIST);
    assert.strictEqual(threads.starts(), 1);
  });
});

test('a request to REPLACE a list, or to read one, that times out is not made again — by the helper or by anyone: the change is never repeated', (t) => {
  const threads = helperThreads(t, [{ answers: ['silent'] }, { answers: ['silent'] }], [SHORT_REQUEST]);
  assert.strictEqual(helper.replace('\\\\?\\C:\\work\\plan', LIST), false);
  assert.strictEqual(threads.starts(), 1);
  assert.strictEqual(helper.read('\\\\?\\C:\\work\\plan'), null);
  assert.strictEqual(threads.starts(), 2, 'the next request is a new helper\'s, as before — and is asked once');
});

test('a helper that overflows while it is ended after a time-out fails the request at once: no second helper is started', (t) => {
  const threads = helperThreads(t, [{ answers: ['overflow-at-end'] }, {}], [SHORT_REQUEST]);
  assert.throws(() => helper.spell(LIST), (error) => error.code === 'HELPER_OVERFLOW');
  assert.strictEqual(threads.starts(), 1);
});

// The lock-down of a folder for a user the system may write by a two-letter name: the machine's own Administrator (`LA`). The folder holds the list the machine writes for that user, so the
// lock-down asks the helper how the machine writes the user (`spell`) and then reads the folder again - and changes nothing. The programs are the stand-in's; the helper is the real one, on
// the stood-in thread.
const ADMIN = 'S-1-5-21-8888888888-7777777777-6666666666-500';
const AS_LA = { value: E('LA') };
const NOT_ASKED = 'how this machine writes the current user\'s account could not be asked';
const ASCII_TEMP = !/[^\x20-\x7e]/.test(os.tmpdir());
const NEEDS_ASCII = !ASCII_TEMP && 'the temporary folder\'s path is not ASCII: the lock-down reads such a path through its helper, which other tests pin';
function adminFolder(t) {
  const dir = path.join(scratch(t, 'spell-timeout-'), 'plan');
  fs.mkdirSync(dir);
  const m = machine({ sid: ADMIN, writes: () => 'LA', lists: { [dir]: E('LA') } });
  const deps = m.deps({ helper: { read: m.helper.read, replace: m.helper.replace, spell: helper.spell, failure: helper.failure } });
  return { dir, m, deps };
}
const changedNothing = ({ dir, m }) => {
  assert.ok(!m.calls.some((call) => call[0] === 'icacls' || call[0] === 'helper.replace'), JSON.stringify(m.calls));
  assert.strictEqual(m.state.get(dir), E('LA'));
};

test('a `spell` request that timed out is asked once more, of a NEW helper — the one that timed out is ended first — and its answer is held to the same two texts', { skip: NEEDS_ASCII }, async (t) => {
  for (const [what, plans, bounds] of [
    ['the request', [{ answers: ['silent'] }, { answers: [AS_LA] }], [SHORT_REQUEST, {}]],
    ['the start', [{ start: 'silent' }, { answers: [AS_LA] }], [SHORT_START, {}]],
  ]) {
    await t.test(what, (st) => {
      const threads = helperThreads(st, plans, bounds);
      const folder = adminFolder(st);
      lockDownFolder(folder.dir, folder.deps);
      changedNothing(folder);
      assert.deepStrictEqual(threads.log, ['start 1', 'end 1', 'start 2'], 'the helper that timed out is ended before another is started');
      assert.deepStrictEqual(folder.m.calls.map((call) => call[0]), ['whoami', 'cacls', 'cacls'], 'the folder is read again with the name the machine gave');
    });
  }
});

test('`spell` is asked at most twice: a second time-out refuses, with no third helper — and nothing is remembered, so the next lock-down asks again', { skip: NEEDS_ASCII }, (t) => {
  const threads = helperThreads(t, [{ answers: ['silent'] }, { answers: ['silent'] }, { answers: [AS_LA] }], [SHORT_REQUEST, SHORT_REQUEST, {}]);
  const folder = adminFolder(t);
  assert.throws(() => lockDownFolder(folder.dir, folder.deps), (error) => error.code === 'PRIVATE_FOLDER' && error.reason === NOT_ASKED);
  assert.strictEqual(threads.starts(), 2);
  changedNothing(folder);
  lockDownFolder(folder.dir, folder.deps);
  assert.strictEqual(threads.starts(), 3);
  changedNothing(folder);
});

test('any other failure of `spell` refuses at once, without asking again — and a time-out followed by one, or by an answer that is neither text, refuses', { skip: NEEDS_ASCII }, async (t) => {
  for (const [what, plan] of [
    ['`no`', { answers: ['no'] }],
    ['a program that ends before it answers', { answers: ['ended'] }],
    ['a program that ends before it is ready', { start: 'ended' }],
    ['an answer that is none', { answers: ['garbage'] }],
    ['another account\'s name', { answers: [{ value: E('ZZ') }] }],
    ['an empty spelling', { answers: [{ value: '' }] }],
    ['no thread', 'unavailable'],
  ]) {
    await t.test(what, (st) => {
      const threads = helperThreads(st, [plan, { answers: [AS_LA] }]);
      const folder = adminFolder(st);
      assert.throws(() => lockDownFolder(folder.dir, folder.deps), (error) => error.code === 'PRIVATE_FOLDER' && error.reason === NOT_ASKED);
      assert.strictEqual(threads.starts(), 1, 'asked once');
      changedNothing(folder);
    });
    await t.test(`a time-out, then: ${what}`, (st) => {
      const threads = helperThreads(st, [{ answers: ['silent'] }, plan, { answers: [AS_LA] }], [SHORT_REQUEST, {}]);
      const folder = adminFolder(st);
      assert.throws(() => lockDownFolder(folder.dir, folder.deps), (error) => error.code === 'PRIVATE_FOLDER' && error.reason === NOT_ASKED);
      assert.strictEqual(threads.starts(), 2, 'asked twice, not three times');
      changedNothing(folder);
    });
  }
});

test('a helper that overflows while it is ended after a `spell` time-out ends the lock-down at once: no second helper, nothing changed', { skip: NEEDS_ASCII }, (t) => {
  const threads = helperThreads(t, [{ answers: ['overflow-at-end'] }, { answers: [AS_LA] }], [SHORT_REQUEST, {}]);
  const folder = adminFolder(t);
  assert.throws(() => lockDownFolder(folder.dir, folder.deps), (error) => error.code === 'PRIVATE_FOLDER' && error.reason === 'the access helper printed more than an answer can be');
  assert.strictEqual(threads.starts(), 1);
  changedNothing(folder);
});

test('a helper that says nothing of why it had no answer — a test\'s stand-in — is asked once, as before', { skip: NEEDS_ASCII }, (t) => {
  const dir = path.join(scratch(t, 'spell-timeout-'), 'plan');
  fs.mkdirSync(dir);
  const m = machine({ sid: ADMIN, writes: () => 'LA', lists: { [dir]: E('LA') }, fail: (program) => (program === 'helper.spell' ? null : undefined) });
  assert.throws(() => lockDownFolder(dir, m.deps()), (error) => error.code === 'PRIVATE_FOLDER' && error.reason === NOT_ASKED);
  assert.strictEqual(m.calls.filter((call) => call[0] === 'helper.spell').length, 1);
});

test('the lock-down\'s REPLACEMENT of a list, timed out, is not made again by the lock-down either: one helper, and the folder is refused', { skip: NEEDS_ASCII }, (t) => {
  const threads = helperThreads(t, [{ answers: ['silent'] }, { answers: ['echo'] }], [SHORT_REQUEST, {}]);
  const dir = path.join(scratch(t, 'replace-timeout-'), 'plan');
  fs.mkdirSync(dir);
  const m = machine({ lists: { [dir]: 'D:(A;OICI;FA;;;WD)' } });
  assert.throws(() => lockDownFolder(dir, m.deps({ helper: { read: m.helper.read, replace: helper.replace, spell: helper.spell, failure: helper.failure } })),
    (error) => error.code === 'PRIVATE_FOLDER' && error.reason === 'the folder\'s access list could not be replaced');
  assert.deepStrictEqual(threads.log, ['start 1', 'end 1'], 'the replacement is asked of one helper, once: the one that timed out is ended, and no other is started');
});
