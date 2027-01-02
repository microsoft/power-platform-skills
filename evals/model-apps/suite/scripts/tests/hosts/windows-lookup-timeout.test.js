'use strict'; // @test area=hosts layer=entry kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// Two Windows lookups that go through Windows PowerShell, and a machine that is slow to start it: who owns the plugin's own temporary folder (host/windows-folder-acl.js, which
// host/temp-workspace.js asks before it trusts that folder) and how the machine writes the current user's account (`spell`, host/windows-access-helper.js, which host/private-folder.js asks
// before it locks a data fix's or an import's folder down for a user the system may write by a two-letter name).
//
// Both refuse when they get no answer - that stays so. What is pinned here is what a TIME-OUT is: PowerShell that did not answer within its bound says nothing about the folder or the account,
// so it is told apart from every other failure, it is never remembered as a verdict, and the lookup is made ONCE more, with the same bounds and every comparison made again. Every other
// owner failure refuses at once. An unusable spelling uses one bounded icacls probe. The timed-out helper is stood in for: its thread never answers against a short bound.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const workerThreads = require('node:worker_threads');
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { machine, E, EF, notStarted, spellingProbe, spellingProbeSteps: probeSteps } = require('../helpers/windows-access-stand-in.js');

const HOST = path.join(PLUGIN_ROOT, 'scripts', 'host');
const { windowsFolderIsPrivate } = require(path.join(HOST, 'windows-folder-acl.js'));
const { makeTempWorkspace, workspaceParent } = require(path.join(HOST, 'temp-workspace.js'));
const { lockDownFolder } = require(path.join(HOST, 'private-folder.js'));
const helper = require(path.join(HOST, 'windows-access-helper.js'));
const FAKE_THREAD = path.join(SORTED_TESTS_DIR, 'helpers', 'fake-access-helper-thread.js');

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

test('a strict workspace says the owner could not be verified — no code, so no attempt loop — and the next one asks again', (t) => {
  const faked = windows({ owners: [TIMED_OUT, TIMED_OUT, owned(USER)] });
  const { parent, deps, slept } = existingParent(t, faked, { strict: true });
  assert.throws(() => makeTempWorkspace('genpage-', deps), (error) => error.code === undefined && error.message === `${parent}: its owner could not be verified (PowerShell)`);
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
// What the lock-down says when the time was up: what was asked, and that it had no answer - never what to do, which only the command knows (private-folder-late.test.js).
const noAnswer = (asked) => `Windows PowerShell did not answer in time when ${asked}`;
const ASCII_TEMP = !/[^\x20-\x7e]/.test(os.tmpdir());
const NEEDS_ASCII = !ASCII_TEMP && 'the temporary folder\'s path is not ASCII: the lock-down reads such a path through its helper, which other tests pin';
function adminFolder(t, { fail, sid = ADMIN, written = 'LA' } = {}) {
  const dir = path.join(scratch(t, 'spell-timeout-'), 'plan');
  fs.mkdirSync(dir);
  const m = machine({ sid, writes: () => written, lists: { [dir]: E('LA') }, fail });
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

const twiceSlow = [{ answers: ['silent'] }, { answers: ['silent'] }];

test('two spelling time-outs fall back once to icacls, then the exact live ACL is read back and only the proven spelling is remembered', { skip: NEEDS_ASCII }, (t) => {
  const threads = helperThreads(t, twiceSlow, [SHORT_REQUEST]);
  const probe = spellingProbe();
  const { dir, m, deps } = adminFolder(t, { fail: probe.run });
  lockDownFolder(dir, deps);
  lockDownFolder(dir, deps);
  assert.deepStrictEqual(threads.log, ['start 1', 'end 1', 'start 2', 'end 2']);
  assert.deepStrictEqual(m.calls.map(([name]) => name), ['whoami', 'cacls', 'icacls', 'icacls', 'cacls', 'icacls', 'cacls', 'whoami', 'cacls']);
  assert.deepStrictEqual(probe.calls.map((args) => args[1]), probeSteps);
  const [probeDir] = probe.calls[0];
  const probeFile = path.join(probeDir, 'account');
  assert.deepStrictEqual(probe.calls[1], [probeDir, '/inheritance:r', '/grant:r', `*${ADMIN}:(OI)(CI)F`, '/L']);
  assert.deepStrictEqual(probe.calls[3], [probeFile, '/save', probeFile, '/L']);
  assert.ok(m.lookups.filter(({ name }) => name === 'icacls').every(({ options }) => options.timeout > 0 && options.timeout <= 20_000));
  assert.ok(!fs.existsSync(probeDir), 'the probe and its folder were removed');
  assert.strictEqual(m.state.get(dir), E('LA'));
});

test('two spelling time-outs and a missing, slow or different icacls answer refuse without caching or changing the target ACL', { skip: NEEDS_ASCII }, async (t) => {
  for (const [what, options, steps] of [
    ['missing executable', { failAt: '/reset', error: notStarted('icacls') }, 1],
    ['timed-out grant', { failAt: '/inheritance:r', error: notStarted('icacls', 'ETIMEDOUT') }, 2],
    ['directory still shared', { folderAcl: `${E('LA')}(A;OICI;FA;;;WD)` }, 3],
    ['missing record', { record: '' }, 4],
    ['different trustee', { trustee: 'LG', folderAcl: E('LA') }, 4],
    ['extra grant', { record: `account\r\n${EF('LA')}(A;;FA;;;WD)\r\n` }, 4],
    ['explicit rather than inherited grant', { record: 'account\r\nD:PAI(A;;FA;;;LA)\r\n' }, 4],
  ]) {
    await t.test(what, (st) => {
      const threads = helperThreads(st, [...twiceSlow, { answers: [AS_LA] }], [SHORT_REQUEST, SHORT_REQUEST, {}]);
      const probe = spellingProbe(options);
      const { dir, m, deps } = adminFolder(st, { fail: probe.run });
      assert.throws(() => lockDownFolder(dir, deps), { code: 'PRIVATE_FOLDER', reason: noAnswer('it was asked how this machine writes the current user\'s account'), late: true });
      assert.strictEqual(threads.starts(), 2);
      assert.deepStrictEqual(probe.calls.map((args) => args[1]), probeSteps.slice(0, steps));
      assert.ok(!fs.existsSync(probe.calls[0][0]));
      assert.strictEqual(m.state.get(dir), E('LA'));
      assert.ok(!m.calls.some(([name]) => name === 'helper.replace'));
      lockDownFolder(dir, deps);
      assert.strictEqual(threads.starts(), 3, 'a failed probe was not remembered');
      assert.strictEqual(probe.calls.length, steps, 'the healthy retry did not probe');
    });
  }
});

test('an unusable answer from `spell` uses icacls without retrying PowerShell except for a time-out', { skip: NEEDS_ASCII }, async (t) => {
  for (const [what, plan] of [
    ['`no`', { answers: ['no'] }],
    ['a program that ends before it answers', { answers: ['ended'] }],
    ['a program that ends before it is ready', { start: 'ended' }],
    ['an answer that is none', { answers: ['garbage'] }],
    ['another account\'s name', { answers: [{ value: E('ZZ') }] }],
    ['an empty spelling', { answers: [{ value: '' }] }],
    ['no thread', 'unavailable'],
  ]) {
    for (const timedOut of [false, true]) {
      await t.test(`${timedOut ? 'after a time-out: ' : ''}${what}`, (st) => {
        const threads = helperThreads(st, timedOut ? [twiceSlow[0], plan] : [plan], timedOut ? [SHORT_REQUEST, {}] : []);
        const probe = spellingProbe();
        const { dir, m, deps } = adminFolder(st, { fail: probe.run });
        lockDownFolder(dir, deps);
        assert.strictEqual(threads.starts(), timedOut ? 2 : 1);
        assert.deepStrictEqual(probe.calls.map((args) => args[1]), probeSteps);
        assert.ok(!m.calls.some(([name]) => name === 'helper.replace'));
      });
    }
  }
});

test('a helper that overflows while it is ended after a `spell` time-out ends the lock-down at once: no second helper, nothing changed', { skip: NEEDS_ASCII }, (t) => {
  const threads = helperThreads(t, [{ answers: ['overflow-at-end'] }, { answers: [AS_LA] }], [SHORT_REQUEST, {}]);
  const folder = adminFolder(t);
  assert.throws(() => lockDownFolder(folder.dir, folder.deps), (error) => error.code === 'PRIVATE_FOLDER' && error.reason === 'the access helper printed more than an answer can be');
  assert.strictEqual(threads.starts(), 1);
  changedNothing(folder);
});

test('a helper that gives no reason is asked once; an altered saved spelling is refused and not cached', { skip: NEEDS_ASCII }, (t) => {
  const dir = path.join(scratch(t, 'spell-timeout-'), 'plan');
  fs.mkdirSync(dir);
  let alter = true;
  const probe = spellingProbe({ afterSave: (file) => {
    if (alter) fs.writeFileSync(file, `account\r\n${EF(ADMIN)}\r\n`, 'utf16le');
  } });
  const m = machine({ sid: ADMIN, writes: () => 'LA', lists: { [dir]: E('LA') }, fail: (program, args) => (program === 'helper.spell' ? null : probe.run(program, args)) });
  assert.throws(() => lockDownFolder(dir, m.deps()), (error) => error.code === 'PRIVATE_FOLDER' && error.reason === NOT_ASKED);
  assert.strictEqual(m.calls.filter((call) => call[0] === 'helper.spell').length, 1);
  assert.deepStrictEqual(probe.calls.map((args) => args[1]), probeSteps);
  alter = false;
  lockDownFolder(dir, m.deps());
  assert.deepStrictEqual(probe.calls.map((args) => args[1]), [...probeSteps, ...probeSteps]);
  assert.strictEqual(m.state.get(dir), E('LA'));
});

test('native icacls leaves no probe directory after a failed or timed-out combined grant', { skip: process.platform !== 'win32' }, async (t) => {
  const { spawnSync } = require('node:child_process');
  const { systemTool } = require('../helpers/windows-system-tools.js');
  const spawnResultSync = (name, args, options) => spawnSync(systemTool(name), args, options);
  const who = spawnResultSync('whoami', ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', timeout: 5000, windowsHide: true });
  assert.strictEqual(who.status, 0, who.stderr);
  const sid = /"(S-1-\d+(?:-\d+)+)"/.exec(who.stdout)[1];
  for (const timedOut of [false, true]) {
    await t.test(timedOut ? 'real process timeout' : 'real grant error', (st) => {
      const dir = path.join(scratch(st, 'native-spell-'), 'plan');
      fs.mkdirSync(dir);
      const m = machine({ sid: ADMIN, lists: { [dir]: E('LA') } });
      let native;
      let probeDir;
      const calls = [];
      const run = (program, args, options, lookup) => {
        if (program !== 'icacls') return m.run(program, args, options, lookup);
        const [target, flag] = args;
        probeDir ??= target;
        assert.strictEqual(target, probeDir, 'the grant is made on the disposable directory, never a file');
        assert.deepStrictEqual(fs.readdirSync(target), [], 'no probe exists before the grant');
        calls.push(flag);
        if (flag === '/reset') {
          const reset = spawnResultSync(program, args, options, lookup);
          assert.strictEqual(reset.status, 0, reset.stderr);
          return reset;
        }
        assert.deepStrictEqual(args, [target, '/inheritance:r', '/grant:r', `*${ADMIN}:(OI)(CI)F`, '/L']);
        const grant = timedOut ? `*${sid}:(OI)(CI)F` : `*${sid}:invalid-permission`;
        native = spawnResultSync(program, [target, flag, '/grant:r', grant, '/L'], timedOut ? { ...options, timeout: 1 } : options, lookup);
        return native;
      };
      assert.throws(() => lockDownFolder(dir, m.deps({ run, helper: { ...m.helper, spell: () => null, failure: () => 'ended' } })), { code: 'PRIVATE_FOLDER', reason: NOT_ASKED });
      assert.deepStrictEqual(calls, ['/reset', '/inheritance:r'], 'the combined operation was never retried');
      if (timedOut) assert.strictEqual(native.error?.code, 'ETIMEDOUT');
      else assert.ok(native.status > 0, 'icacls rejected the grant');
      assert.ok(!fs.existsSync(probeDir), 'no disposable directory or file was left behind');
    });
  }
});

test('the lock-down\'s REPLACEMENT of a list, timed out, is not made again by the lock-down either: one helper, and the folder is refused', { skip: NEEDS_ASCII }, (t) => {
  const threads = helperThreads(t, [{ answers: ['silent'] }, { answers: ['echo'] }], [SHORT_REQUEST, {}]);
  const dir = path.join(scratch(t, 'replace-timeout-'), 'plan');
  fs.mkdirSync(dir);
  const m = machine({ lists: { [dir]: 'D:(A;OICI;FA;;;WD)' } });
  assert.throws(() => lockDownFolder(dir, m.deps({ helper: { read: m.helper.read, replace: helper.replace, spell: helper.spell, failure: helper.failure } })),
    { code: 'PRIVATE_FOLDER', reason: noAnswer('it was asked to replace the folder\'s access list'), late: true });
  assert.deepStrictEqual(threads.log, ['start 1', 'end 1'], 'the replacement is asked of one helper, once: the one that timed out is ended, and no other is started');
});

test('only the request that ended the lock-down gives its reason: a time-out the spelling check made good is not named when a file\'s list is wrong later', { skip: NEEDS_ASCII }, (t) => {
  helperThreads(t, twiceSlow, [SHORT_REQUEST]);
  const probe = spellingProbe();
  const { dir, m, deps } = adminFolder(t, { fail: probe.run });
  const folder = lockDownFolder(dir, deps);
  const file = path.join(dir, 'plan.json');
  fs.writeFileSync(file, '');
  m.state.set(file, 'D:(A;;FA;;;WD)');
  assert.throws(() => folder.verifyFile(file), { code: 'PRIVATE_FOLDER', reason: 'the file\'s access list is not the current user\'s alone' });
});

test('a maker who is kept waiting for Windows PowerShell is told so, once, on stderr — and one who is not is told nothing', (t) => {
  const said = [];
  t.mock.method(process.stderr, 'write', (text) => { said.push(text); return true; });
  helperThreads(t, [{ answers: ['echo', 'echo', 'silent'] }, { answers: ['silent'] }], [{ requestMs: 2000, noticeMs: 60000 }, { requestMs: 60, noticeMs: 1 }]);
  // The thread is started first, and not timed: how long that takes is the machine's.
  assert.strictEqual(helper.spell(LIST), LIST);
  helper.limits.noticeMs = 1000;
  assert.strictEqual(helper.spell(LIST), LIST);
  assert.deepStrictEqual(said, [], 'an answer in time is no wait');
  assert.strictEqual(helper.spell(LIST), null);
  assert.strictEqual(helper.spell(LIST), null);
  assert.strictEqual(said.length, 1, 'once for a process, however long it goes on');
  assert.match(said[0], /^Still working: waiting for Windows PowerShell [^\n]+\n$/);
});

test('the word to a maker who waits is out while the command still waits: the thread that says it sleeps next', { skip: process.platform !== 'win32' && 'the helper is a Windows program' }, async (t) => {
  const { spawn } = require('node:child_process');
  const { withTempDir } = require('../../run-tests.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'access-notice-'));
  const release = path.join(dir, 'release');
  // Keep the probe alive until the notice is observed. Killing its Node parent at that point can interrupt PowerShell's
  // startup policy check and strand its __PSScriptPolicyTest files in the suite's temp directory.
  const waiting = `const helper = require(process.argv[1]);
const script = '[Console]::WriteLine("ready"); $null=[Console]::In.ReadLine(); while (-not [IO.File]::Exists($env:ACCESS_NOTICE_RELEASE)) { Start-Sleep -Milliseconds 50 }; [Console]::WriteLine("not a spelling"); $null=[Console]::In.ReadLine()';
Object.assign(helper.limits, { noticeMs: 200, startMs: 30000, requestMs: 30000, script });
helper.spell('D:');
helper.end();`;
  const env = withTempDir({ ...process.env, ACCESS_NOTICE_RELEASE: release }, dir);
  const child = spawn(process.execPath, ['-e', waiting, path.join(HOST, 'windows-access-helper.js')], { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const closed = new Promise((resolve, reject) => { child.once('close', resolve); child.once('error', reject); });
  t.after(async () => {
    try {
      fs.writeFileSync(release, '');
      await closed;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
  let answer = '';
  child.stdout.on('data', (chunk) => { answer += chunk; });
  const said = await new Promise((resolve, reject) => {
    child.stderr.once('data', (chunk) => resolve(String(chunk)));
    child.once('exit', () => reject(new Error('the command ended before it said anything')));
  });
  assert.match(said, /^Still working: waiting for Windows PowerShell /);
  assert.strictEqual(answer, '', 'nothing on stdout, which is the command\'s answer');
  assert.strictEqual(child.exitCode, null, 'the command is still waiting');
  fs.writeFileSync(release, '');
  assert.strictEqual(await closed, 0, 'the helper is allowed to finish and the command exits normally');
});
