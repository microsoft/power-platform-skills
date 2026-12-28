'use strict'; // @test area=engine-core layer=entry kind=behaviour
// What a command says when Windows PowerShell gave no answer in time while a folder or a file was made private (host/private-folder.js: that module says what it could not check, and nothing more).
// What became of the rows, the import or the app, and what to do next, is the caller's to say, and depends on WHEN it happened: each phase of each command has its test, over the real runner and the
// real lock-down with a stand-in for the machine's programs - and where the words name a next step, that step is taken and works.
const { PLUGIN_ROOT } = require('./helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { machine, E, EF, notStarted } = require('./helpers/windows-access-stand-in.js');
const { setup, nonGets, filterFix, runnerWith, realPort, interrupted } = require('./helpers/data-fix-journal-setup.js');
const HOST = path.join(PLUGIN_ROOT, 'scripts', 'host');
// The modules that keep a create's record take the lock-down when they load, so what they are given is put in its place first: the real one, unless a test says it had no answer in time.
const privateFolders = require(path.join(HOST, 'private-folder.js'));
let recordFolder = null;
for (const name of ['lockDownFolder', 'makePrivateFolder']) {
  const real = privateFolders[name];
  privateFolders[name] = (...args) => (recordFolder ? recordFolder(() => real(...args)) : real(...args));
}
const { createJournal } = require(path.join(HOST, 'app-create-journal.js'));
const { recover } = require(path.join(HOST, 'app-create-record.js'));
const { recordedPageCreate } = require(path.join(HOST, 'page-create-record.js'));
const { createPrivateFile, lockDownFolder } = privateFolders;
const { createPrivateFileInParts, appendPrivateFile } = require(path.join(HOST, 'private-file-parts.js'));
const { findingOf } = require(path.join(PLUGIN_ROOT, 'engine', 'support', 'readonly-operations.js'));
const runner = require(path.join(HOST, 'data-fix-runner.js'));

// A machine whose helper has no answer in time when a new file's list is read back. 'cacls' cannot be started for a file, so that read is the helper's.
function lateMachine(dir) {
  const m = machine({ lists: { [dir]: E() }, fail: (name, args) => {
    if (name === 'cacls' && args[0] !== dir) return notStarted('cacls');
    return name === 'helper.read' ? null : undefined;
  } });
  return m.deps({ helper: { ...m.helper, failure: () => 'timeout' } });
}
const ASCII_TEMP = !/[^\x20-\x7e]/.test(require('node:os').tmpdir());
const SKIP = { skip: !ASCII_TEMP && 'the temporary folder\'s path is not ASCII: the lock-down reads such a path through its helper, which other tests pin' };
const FILE_LATE = 'A private folder could not be checked: Windows PowerShell did not answer in time when the new file\'s access list was read back.';
const SLOW = 'If this keeps happening, find out what slows Windows PowerShell down, such as antivirus or a busy machine.';
// The runner whose file named by 'late' is made on that machine; every other one is made as usual.
const lateRunner = (late) => runnerWith({
  createPrivate(dir, name, value) {
    if (!late.test(name)) return realPort.createPrivate(dir, name, value);
    return (typeof value === 'string' ? createPrivateFile : createPrivateFileInParts)(dir, name, value, lateMachine(dir));
  },
  appendPrivate(file, text) {
    if (!late.test(path.basename(file))) return realPort.appendPrivate(file, text);
    return appendPrivateFile(file, text, { ...lateMachine(path.dirname(file)), made: new Map() });
  },
});
async function said(promise, code = 'PRIVATE_FOLDER') {
  let error;
  await assert.rejects(promise, (e) => { error = e; return true; });
  assert.equal(error.code, code, error.stack);
  return findingOf(error, 'FALLBACK').message;
}
async function planned(rows = 2) {
  const s = setup({ rows });
  const plan = await runner.planDataFix({ ...s.base, request: filterFix });
  return { ...s, plan, approve: { ...s.base, planId: plan.planId, approve: plan.planDigest }, revert: { ...s.base, planId: plan.planId } };
}
const AGAIN = 'No row was sent. Run the same command again. ' + SLOW;

test('data fix, plan: no row was changed and the plan is not finished — and the same command makes another', SKIP, async () => {
  for (const late of [/^plan\.json$/, /^review\.txt$/]) {
    const s = setup({ rows: 2 });
    const message = await said(lateRunner(late).planDataFix({ ...s.base, request: { ...filterFix } }));
    assert.equal(message, FILE_LATE + ' No row was changed, and this plan was not finished. Run the same command again. ' + SLOW);
    assert.ok(fs.statSync((await runner.planDataFix({ ...s.base, request: { ...filterFix } })).review).size > 0);
  }
});

test('data fix, apply before its send: the approval, the send entry, the batch journal — nothing was sent, and the same command goes on', SKIP, async () => {
  for (const [late, before, code] of [
    [/^approval\.json$/, '', 'PRIVATE_FOLDER'],
    [/^journal-001-apply-send\.json$/, '', 'PRIVATE_FOLDER'],
    [/^batches-001-/, 'The SDK refused the apply before writing anything: DATA_FIX_HOST_CALLBACK_FAILED. ', 'DATA_FIX_HOST_CALLBACK_FAILED'],
  ]) {
    const s = await planned();
    const mark = s.org.requests.length;
    assert.equal(await said(lateRunner(late).applyApprovedPlan(s.approve), code), before + FILE_LATE + ' ' + AGAIN);
    assert.deepEqual(nonGets(s.org, mark), []);
    assert.deepEqual(fs.readdirSync(s.plan.folder).filter((name) => fs.statSync(path.join(s.plan.folder, name)).size === 0), [], 'no empty file is left to stand in the way');
    assert.equal((await runner.applyApprovedPlan(s.approve)).operation.status, 'repaired', String(late));
  }
});

test('data fix, apply refused before its send, and that could not be recorded: no row was sent, and only a new plan goes on', SKIP, async () => {
  const s = await planned();
  const failing = lateRunner(/^(?:batches-001-|journal-002-)/);
  assert.equal(await said(failing.applyApprovedPlan(s.approve)), FILE_LATE + ' This apply sent no row, but that could not be recorded. Plan again.');
  assert.deepEqual(nonGets(s.org), []);
  await assert.rejects(runner.applyApprovedPlan(s.approve), { code: 'DATA_FIX_OUTCOME_UNKNOWN' });
});

test('data fix, apply after its send: the rows were sent and their outcomes are recorded — resume, never the same command', SKIP, async () => {
  for (const late of [/^result-002-/, /^journal-002-/]) {
    const s = await planned();
    const message = await said(lateRunner(late).applyApprovedPlan(s.approve));
    assert.equal(message, FILE_LATE + ' The apply was sent, and the outcome of each batch is recorded; only the result of the run is not. '
      + 'Run `resume` with the same options: it reads the recorded outcomes and never sends a row twice. ' + SLOW);
    const mark = s.org.requests.length;
    const resumed = await runner.resumeRemaining(s.approve);
    assert.equal(resumed.operation.status, 'repaired');
    assert.deepEqual(nonGets(s.org, mark), [], 'no row is sent twice');
    await assert.rejects(runner.applyApprovedPlan(s.approve), { code: 'DATA_FIX_ALREADY_APPLIED' }, 'the same command would not have gone on');
  }
});

test('data fix, after a send with no batch journal: nothing says how the rows came out — plan again', SKIP, async () => {
  const s = await planned();
  const makeSdk = () => ({ records: { applyDataFix: async () => ({ outcomes: [] }) }, applyDataFix: async () => ({ outcomes: [] }) });
  const message = await said(lateRunner(/^result-002-/).applyApprovedPlan({ ...s.approve, makeSdk }));
  assert.match(message, /The apply was sent and its outcome is not recorded: its rows may or may not have been written\. Plan again/);
});

test('data fix, resume: before its send the same command goes on; after it, resume reads what was recorded', SKIP, async () => {
  const half = async () => {
    const s = await planned(3);
    const stopping = runnerWith({ appendPrivate: (file, text) => { if (/"event":"intent","index":1/.test(text)) throw new Error('the disk is full'); return realPort.appendPrivate(file, text); } });
    await stopping.applyApprovedPlan({ ...s.approve, options: { batchSize: 1 } });
    return s;
  };
  const a = await half();
  assert.equal(await said(lateRunner(/^journal-003-resume-send/).resumeRemaining(a.approve)), FILE_LATE + ' ' + AGAIN);
  assert.equal((await runner.resumeRemaining(a.approve)).operation.status, 'repaired');
  const b = await half();
  assert.match(await said(lateRunner(/^result-004-resume/).resumeRemaining(b.approve)), /The resume was sent, and the outcome of each batch is recorded; .* Run `resume` with the same options/);
  assert.equal((await runner.resumeRemaining(b.approve)).operation.status, 'repaired');
});

test('data fix, an earlier run is being settled: this run sent nothing, and the way on is the one that earlier run left', SKIP, async () => {
  for (const [verb, way] of [['applyApprovedPlan', 'Run `resume` with the same options'], ['resumeRemaining', 'Run the same command again.']]) {
    const s = await interrupted(2);
    const mark = s.org.requests.length;
    const message = await said(lateRunner(/^result-002-/)[verb]({ ...s.base, ...s.approve }));
    assert.ok(message.startsWith(FILE_LATE + ' This run sent no row. An earlier run did, and the outcomes it recorded could not be put into its result. ' + way), message);
    assert.deepEqual(nonGets(s.org, mark), []);
    assert.equal((await runner.resumeRemaining({ ...s.base, ...s.approve })).operation.status, 'repaired');
  }
});

test('data fix, revert: its review and its send entry before anything is sent; the batch journal, whose refusal needs a new approval; and after the send', SKIP, async () => {
  const applied = async () => { const s = await planned(); await runner.applyApprovedPlan(s.approve); return s; };
  const reviewed = async () => { const s = await applied(); const { revertDigest } = await runner.revertApplied(s.revert); return { ...s, go: { ...s.revert, approve: revertDigest } }; };
  const anew = async (s) => { const { revertDigest } = await runner.revertApplied(s.revert); return runner.revertApplied({ ...s.revert, approve: revertDigest }); };

  const a = await applied();
  assert.equal(await said(lateRunner(/^revert-review-/).revertApplied(a.revert)), FILE_LATE + ' ' + AGAIN);
  assert.ok(fs.statSync((await runner.revertApplied(a.revert)).review).size > 0, 'the same command writes the review: no empty one is handed out');

  const b = await reviewed();
  assert.equal(await said(lateRunner(/^journal-003-revert-send/).revertApplied(b.go)), FILE_LATE + ' ' + AGAIN);
  assert.equal((await runner.revertApplied(b.go)).operation.status, 'reverted');

  const c = await reviewed();
  const refused = await said(lateRunner(/^batches-003-/).revertApplied(c.go), 'DATA_FIX_HOST_CALLBACK_FAILED');
  assert.match(refused, /No row was sent\. Run `revert` with the same options but without --approve/);
  await assert.rejects(runner.revertApplied(c.go), { code: 'DATA_FIX_APPROVAL_MISMATCH' }, 'the same command would not have gone on');
  assert.equal((await anew(c)).operation.status, 'reverted');

  const d = await reviewed();
  const mark = d.org.requests.length;
  const after = await said(lateRunner(/^result-004-revert/).revertApplied(d.go));
  assert.match(after, /The revert was sent, and the outcome of each batch is recorded; .* Run `revert` with the same options but without --approve: it reads the recorded outcomes and says what is left\./);
  const sent = nonGets(d.org, mark).length;
  await assert.rejects(runner.revertApplied(d.revert), { code: 'DATA_FIX_ALREADY_REVERTED' }, 'nothing is left');
  assert.equal(nonGets(d.org, mark).length, sent);
});

test('data fix, a later part of a revert: the words never say that nothing was sent', SKIP, async () => {
  const s = await planned(3);
  const stopping = runnerWith({ appendPrivate: (file, text) => { if (/"event":"intent","index":1/.test(text)) throw new Error('the disk is full'); return realPort.appendPrivate(file, text); } });
  await stopping.applyApprovedPlan({ ...s.approve, options: { batchSize: 1 } });
  await runner.resumeRemaining(s.approve);
  const { revertDigest } = await runner.revertApplied(s.revert);
  const message = await said(lateRunner(/^journal-007-revert-send/).revertApplied({ ...s.revert, approve: revertDigest }));
  assert.match(message, /An earlier part of this revert was sent and recorded; this part was not sent\. Run `revert` with the same options but without --approve/);
  const next = await runner.revertApplied(s.revert);
  assert.ok(next.approvalNeeded && next.continuation, 'the next review covers what is left');
  assert.equal((await runner.revertApplied({ ...s.revert, approve: next.revertDigest })).operation.status, 'reverted');
});

test('an empty file that cannot be taken away again is named: it would stand in the way of the same command', SKIP, async () => {
  const s = await planned();
  const failing = runnerWith({ createPrivate(dir, name, value) {
    if (name !== 'approval.json') return realPort.createPrivate(dir, name, value);
    const unlinkSync = () => { throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); };
    return createPrivateFile(dir, name, value, { ...lateMachine(dir), fs: { ...fs, unlinkSync } });
  } });
  assert.match(await said(failing.applyApprovedPlan(s.approve)), /No row was sent\. Remove the empty file approval\.json from the plan's folder, then run the same command again\./);
  fs.rmSync(path.join(s.plan.folder, 'approval.json'));
  assert.equal((await runner.applyApprovedPlan(s.approve)).operation.status, 'repaired');
});

test('the lock-down says which check had no answer: the read-back after a replacement, and a new file\'s — never that the list is wrong or that nothing was written', SKIP, () => {
  const parent = makeTempDir('late-');
  const dir = path.join(parent, 'caf\u00e9');
  fs.mkdirSync(dir);
  let reads = 0;
  const m = machine({ lists: { [dir]: 'D:(A;OICI;FA;;;WD)' }, fail: (name) => (name === 'helper.read' && (reads += 1) > 1 ? null : undefined) });
  const deps = m.deps({ helper: { ...m.helper, failure: () => (reads > 1 ? 'timeout' : null) } });
  assert.throws(() => lockDownFolder(dir, deps), { code: 'PRIVATE_FOLDER', late: true, reason: 'Windows PowerShell did not answer in time when the folder\'s access list was read back' });
  assert.equal(m.calls.filter(([name]) => name === 'helper.replace').length, 1, 'the list was replaced');

  const file = path.join(parent, 'plan');
  fs.mkdirSync(file);
  assert.throws(() => createPrivateFile(file, 'plan.json', 'data', lateMachine(file)), { late: true, reason: 'Windows PowerShell did not answer in time when the new file\'s access list was read back' });
  assert.deepEqual(fs.readdirSync(file), [], 'and the empty file is gone');
  // A list that WAS read and is wrong is said to be wrong, and its file stays, empty.
  const wrong = machine({ lists: { [file]: E(), [path.join(file, 'plan.json')]: EF() + '(A;;FA;;;WD)' } });
  assert.throws(() => createPrivateFile(file, 'plan.json', 'data', wrong.deps()), { reason: 'the file\'s access list is not the current user\'s alone' });
  assert.equal(fs.statSync(path.join(file, 'plan.json')).size, 0);
});

// --- the record of a create ---------------------------------------------------------------------------------------------------------------------------------

const lateError = (reason) => Object.assign(privateFolders.privateError(reason), { late: true });
const folderLate = () => { throw lateError('Windows PowerShell did not answer in time when the folder\'s access list was read back'); };
const fileLate = (real) => ({ ...real(), verifyFile: () => { throw lateError('Windows PowerShell did not answer in time when the new file\'s access list was read back'); } });
async function withRecordFolder(way, run) {
  recordFolder = way;
  try { return await run(); } finally { recordFolder = null; }
}

test('app create, first run: a record that could not be checked in time leaves nothing behind and the create goes on without one, as before', async () => {
  for (const way of [folderLate, fileLate]) {
    const file = path.join(makeTempDir('late-app-'), 'model-apps', 'app-create', `${'a'.repeat(64)}.json`);
    const made = await withRecordFolder(way, () => createJournal(file, { kind: 'open' }));
    assert.deepEqual(Object.keys(made), ['unrecorded']);
    assert.ok(!fs.existsSync(file));
  }
});

test('app create, a rerun with a record: nothing is wrong with the record, so nobody is sent to clear it — the same command goes on', async () => {
  for (const [way, stop] of [
    [folderLate, 'its folder could not be made private (Windows PowerShell did not answer in time when the folder\'s access list was read back)'],
    [fileLate, 'whether it is a private file of this user\'s could not be checked (Windows PowerShell did not answer in time when the new file\'s access list was read back)'],
  ]) {
    const file = path.join(makeTempDir('late-app-'), 'model-apps', 'app-create', `${'a'.repeat(64)}.json`);
    (await createJournal(file, { kind: 'open' })).journal.close();
    const before = fs.readFileSync(file);
    const answer = await withRecordFolder(way, () => recover(() => { throw new Error('nothing is sent'); }, file, 'https://contoso.crm.dynamics.com', {}));
    assert.deepEqual(answer, { ok: false, code: 'APP_CREATE_UNRESOLVED', record: file, error: `The record of an earlier run of this create could not be used: ${stop}. This run sent nothing and kept the record (${file}). Run the same command again.` });
    assert.deepEqual(fs.readFileSync(file), before);
  }
});

test('page create: a record that could not be checked in time leaves nothing behind and the page is sent without one, as before', async () => {
  const kept = process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR;
  try {
    for (const way of [folderLate, fileLate]) {
      process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR = makeTempDir('late-page-');
      let sent = 0;
      const pageId = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
      const genpage = { create: async ({ beforeSend }) => { await beforeSend(pageId, { sourceSha256: 'a'.repeat(64) }); sent += 1; return { pageId }; } };
      const flags = { env: 'https://contoso.crm.dynamics.com', 'app-id': '0f8fad5b-d9cb-469f-a165-70867728950e', 'code-file': 'page.tsx' };
      assert.deepEqual(await withRecordFolder(way, () => recordedPageCreate(genpage, flags, { name: 'Account Metrics' })), { pageId });
      assert.equal(sent, 1);
      const dir = path.join(process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR, 'model-apps', 'page-create');
      assert.deepEqual(fs.existsSync(dir) ? fs.readdirSync(dir) : [], []);
    }
  } finally {
    if (kept === undefined) delete process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR; else process.env.POWER_PLATFORM_SKILLS_CONFIG_DIR = kept;
  }
});
