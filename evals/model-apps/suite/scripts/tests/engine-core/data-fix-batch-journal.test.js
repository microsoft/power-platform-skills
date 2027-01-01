'use strict'; // @test area=engine-core layer=entry kind=behaviour
// The data fix's batch journal (engine/data/fix-runner.js, through the SDK's per-batch seam `beforeBatch` / `afterBatch` of
// applyDataFix), over the REAL vendored SDK and the plugin's HTTP client against the fake of helpers/data-fix-org.js. A send writes
// `batches-NNN-<phase>.jsonl` beside its journal entries: a header, then for each batch an INTENT record (the batch's index, row ids,
// encoded size and a digest of them), on the disk before the batch's request is sent, and an OUTCOME record (each row's outcome) after
// its answer. A run stopped between its send entry and its result is then settled from that journal - never by sending again: a row
// whose batch was opened and has no outcome is unknown; a row no batch was opened for is notAttempted, and only those are resumed.
// The kill tests (a real process stopped on either side of each dispatch) are in data-fix-batch-kill.test.js.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const runner = require('../../../../../../plugins/model-apps/scripts/host/data-fix-runner.js');
const { operationsPort } = require('../../../../../../plugins/model-apps/scripts/host/node/ports/operations.js');
const { memoryPorts } = require('../../../engine/tests/helpers/data-fix-port-vectors.js');
const { LOG, setup, nonGets, filterFix, idsIn, lower, journalLines, shape, runnerWith, realAppend, interrupted, cutJournal, sentBy } = require('../helpers/data-fix-journal-setup.js');

// --- what a send writes -----------------------------------------------------------------------------------------------------------------

test('each batch\'s intent is on the disk before its request is sent, and its outcome after its answer', async () => {
  const { org, base } = setup({ rows: 3 });
  const planned = await runner.planDataFix({ ...base, request: filterFix });
  const seen = [];
  org.onBatch = async ({ body }) => { seen.push({ sent: idsIn(body), journal: journalLines(planned.folder) }); return null; };
  const applied = await runner.applyApprovedPlan({ ...base, planId: planned.planId, approve: planned.planDigest, options: { batchSize: 1 } });
  assert.equal(applied.operation.status, 'repaired');
  assert.equal(seen.length, 3);
  seen.forEach(({ sent, journal }, k) => {
    const records = journal.slice(1);
    const expected = [];
    for (let i = 0; i < k; i += 1) expected.push(`intent ${i}`, `outcome ${i}`);
    expected.push(`intent ${k}`);
    assert.deepEqual(shape(records), expected, `batch ${k}: what the journal held as its request arrived`);
    assert.deepEqual(lower(records[records.length - 1].ids), sent, `batch ${k}: the intent names the rows the request writes`);
  });
  const [header, ...records] = journalLines(planned.folder);
  const sendEntry = JSON.parse(fs.readFileSync(path.join(planned.folder, 'journal-001-apply-send.json'), 'utf8'));
  assert.deepEqual(header, { kind: 'dataFixBatchLog', version: 1, seq: 1, phase: 'apply', planId: planned.planId, rows: 3, source: { file: 'plan.json', member: 'plan' }, at: sendEntry.at });
  assert.deepEqual(shape(records), ['intent 0', 'outcome 0', 'intent 1', 'outcome 1', 'intent 2', 'outcome 2']);
  for (const intent of records.filter((r) => r.event === 'intent')) {
    assert.match(intent.digest, /^[0-9a-f]{64}$/);
    assert.ok(Number.isInteger(intent.bytes) && intent.bytes > 0);
  }
  for (const outcome of records.filter((r) => r.event === 'outcome')) {
    assert.equal(outcome.outcome, 'done');
    assert.deepEqual(outcome.rows.map((r) => r.status), ['applied']);
  }
  // The send and result entries are what they were: the batch journal is a file of its own.
  const folder = fs.readdirSync(planned.folder).sort();
  assert.deepEqual(folder.filter((n) => /^(journal|result|batches)-/.test(n)), [LOG, 'journal-001-apply-send.json', 'journal-002-apply-result.json', 'result-002-apply.json']);
});

test('an outcome that cannot be recorded stops the run with a result - never as a refusal before writing - and resume sends only the rows not reached', async () => {
  const { org, base, ids } = setup({ rows: 3 });
  const planned = await runner.planDataFix({ ...base, request: filterFix });
  const failing = runnerWith({ appendPrivate: (file, text) => { if (/"event":"outcome"/.test(text)) throw new Error('the disk is full'); return realAppend(file, text); } });
  const sent = sentBy(org);
  const applied = await failing.applyApprovedPlan({ ...base, planId: planned.planId, approve: planned.planDigest, options: { batchSize: 1 } });
  assert.equal(applied.summary.stoppedBy.code, 'DATA_FIX_HOST_CALLBACK_FAILED');
  assert.deepEqual(applied.summary.counts, { applied: 1, conflict: 0, gone: 0, failed: 0, unknown: 0, notAttempted: 2 });
  assert.equal(sent.length, 1, 'no batch is sent after the outcome could not be recorded');
  const entry = JSON.parse(fs.readFileSync(path.join(planned.folder, 'journal-002-apply-result.json'), 'utf8'));
  assert.equal(entry.refusedBeforeWrite, undefined);
  assert.equal(entry.result, 'result-002-apply.json');
  const resumed = await runner.resumeRemaining({ ...base, planId: planned.planId, approve: planned.planDigest });
  assert.equal(resumed.operation.status, 'repaired');
  assert.deepEqual(sent.slice(1).sort(), ids.filter((id) => id !== sent[0]).sort());
});

test('an intent that cannot be recorded before the first batch is a refusal before writing: nothing is sent, and the apply can be made again', async () => {
  const { org, base } = setup({ rows: 2 });
  const planned = await runner.planDataFix({ ...base, request: filterFix });
  const failing = runnerWith({ appendPrivate: () => { throw new Error('the disk is full'); } });
  const mark = org.requests.length;
  await assert.rejects(failing.applyApprovedPlan({ ...base, planId: planned.planId, approve: planned.planDigest }), (err) => err.code === 'DATA_FIX_HOST_CALLBACK_FAILED' && err.details.refusedBeforeWrite === true);
  assert.deepEqual(nonGets(org, mark), []);
  const entry = JSON.parse(fs.readFileSync(path.join(planned.folder, 'journal-002-apply-result.json'), 'utf8'));
  assert.deepEqual(entry.refusedBeforeWrite, { code: 'DATA_FIX_HOST_CALLBACK_FAILED' });
  const applied = await runner.applyApprovedPlan({ ...base, planId: planned.planId, approve: planned.planDigest });
  assert.equal(applied.operation.status, 'repaired');
  assert.ok(fs.existsSync(path.join(planned.folder, 'batches-003-apply.jsonl')), 'the second apply journals its own batches');
});

test('an intent that cannot be recorded before a later batch stops the run there: that batch is never sent', async () => {
  const { org, base } = setup({ rows: 3 });
  const planned = await runner.planDataFix({ ...base, request: filterFix });
  const failing = runnerWith({ appendPrivate: (file, text) => { if (/^\{"event":"intent","index":1,/.test(text)) throw new Error('the disk is full'); return realAppend(file, text); } });
  const sent = sentBy(org);
  const applied = await failing.applyApprovedPlan({ ...base, planId: planned.planId, approve: planned.planDigest, options: { batchSize: 1 } });
  assert.equal(sent.length, 1);
  assert.equal(applied.summary.stoppedBy.code, 'DATA_FIX_HOST_CALLBACK_FAILED');
  assert.deepEqual(applied.summary.counts, { applied: 1, conflict: 0, gone: 0, failed: 0, unknown: 0, notAttempted: 2 });
  assert.deepEqual(shape(journalLines(planned.folder).slice(1)), ['intent 0', 'outcome 0'], 'the unsent batch was never opened, so a settlement would read its rows as not attempted');
});

// --- settling a run that was stopped -------------------------------------------------------------------------------------------------------

test('a run stopped after a batch\'s answer and before its outcome was recorded is settled from the journal: that batch is unknown and never sent again', async () => {
  const s = await interrupted(3);
  cutJournal(s.folder, 3, 25); // intent 0, outcome 0, intent 1, and the first characters of outcome 1
  const sent = sentBy(s.org);
  const resumed = await runner.resumeRemaining({ ...s.base, ...s.approve });
  assert.deepEqual(sent, [s.rowOrder[2]], 'only the row no batch was opened for');
  // The run made to look stopped had in fact written every row, so the resume's write of row 2 (conditional on the token the plan
  // read) is a conflict: the settlement never claims to know more than its journal says.
  assert.deepEqual(resumed.operation.counts, { applied: 1, conflict: 1, gone: 0, failed: 0, unknown: 1, notAttempted: 0 });
  assert.equal(resumed.operation.status, 'unknown');
  const settled = JSON.parse(fs.readFileSync(path.join(s.folder, 'result-002-apply.json'), 'utf8'));
  assert.deepEqual(settled.outcomes.map((o) => [o.id.toLowerCase(), o.status]), [[s.rowOrder[0], 'applied'], [s.rowOrder[1], 'unknown'], [s.rowOrder[2], 'notAttempted']]);
  assert.equal(settled.complete, false);
  // The acknowledged row's inverse is kept (its outcome carries the stored values and the token its write produced); none is made for the others.
  assert.deepEqual(lower(settled.revert.rows.map((r) => r.id)), [s.rowOrder[0]]);
  assert.deepEqual(settled.revert.selection, { by: 'revert', ofPlanId: s.planned.planId });
  assert.deepEqual(settled.throttle, { waits: 0, waitedMs: null });
  assert.deepEqual(settled.unavailable, ['throttle.waitedMs']);
  assert.equal(settled.stoppedBy.code, 'DATA_FIX_INTERRUPTED');
  assert.match(settled.remaining.planId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.deepEqual(lower(settled.remaining.rows.map((r) => r.id)), [s.rowOrder[2]]);
  const entry = JSON.parse(fs.readFileSync(path.join(s.folder, 'journal-002-apply-result.json'), 'utf8'));
  assert.deepEqual(entry.reconciled, { from: LOG });
  assert.equal(entry.result, 'result-002-apply.json');
  await assert.rejects(runner.applyApprovedPlan({ ...s.base, ...s.approve }), { code: 'DATA_FIX_ALREADY_APPLIED' });
});

test('a record cut short by the stop was never written: a cut intent leaves its rows not attempted', async () => {
  const s = await interrupted(3);
  cutJournal(s.folder, 2, 30); // intent 0, outcome 0, and the first characters of intent 1
  const sent = sentBy(s.org);
  await runner.resumeRemaining({ ...s.base, ...s.approve });
  assert.deepEqual(sent.sort(), [s.rowOrder[1], s.rowOrder[2]].sort());
});

test('a journal holding only its header: no batch was opened, every row is resumed', async () => {
  const s = await interrupted(2);
  cutJournal(s.folder, 0);
  const sent = sentBy(s.org);
  await runner.resumeRemaining({ ...s.base, ...s.approve });
  assert.deepEqual(sent.sort(), [...s.rowOrder].sort());
});

test('a result written whole before the stop, with no journal entry for it, is taken as written', async () => {
  const s = await interrupted(2, { keepResult: true });
  const before = fs.readFileSync(path.join(s.folder, 'result-002-apply.json'), 'utf8');
  const mark = s.org.requests.length;
  const resumed = await runner.resumeRemaining({ ...s.base, ...s.approve });
  assert.equal(resumed.nothingRemaining, true);
  assert.equal(resumed.operation.status, 'repaired');
  assert.deepEqual(nonGets(s.org, mark), []);
  assert.equal(fs.readFileSync(path.join(s.folder, 'result-002-apply.json'), 'utf8'), before);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(s.folder, 'journal-002-apply-result.json'), 'utf8')).reconciled, { from: 'result-002-apply.json' });
  const review = await runner.revertApplied({ ...s.base, planId: s.approve.planId });
  assert.equal(review.approvalNeeded, true);
  assert.equal(review.rows, 2);
});

test('a repair whose result fails the Windows spelling check recovers through icacls without sending another write', async () => {
  const { machine, spellingProbe, spellingProbeSteps, E } = require('../helpers/windows-access-stand-in.js');
  const { createPrivateFileInParts } = require('../../../../../../plugins/model-apps/scripts/host/private-file-parts.js');
  const { org, base } = setup({ rows: 2 });
  const planned = await runner.planDataFix({ ...base, request: filterFix });
  const approve = { ...base, planId: planned.planId, approve: planned.planDigest };
  const port = operationsPort();
  const sid = 'S-1-5-21-1111111111-2222222222-3333333333-500';
  const rejected = spellingProbe({ trustee: 'LG', folderAcl: E('LA') });
  const accepted = spellingProbe();
  let probe = rejected;
  let spells = 0;
  const m = machine({ sid, writes: () => 'LA', lists: { [planned.folder]: E('LA') }, fail: (...args) => probe.run(...args) });
  const deps = m.deps({ helper: { ...m.helper, spell: () => { spells += 1; return null; }, failure: () => 'timeout' } });
  const local = runnerWith({ createPrivate(dir, name, value) {
    return name === 'result-002-apply.json' ? createPrivateFileInParts(dir, name, value, deps) : port.createPrivate(dir, name, value);
  } });
  const sent = sentBy(org);
  await assert.rejects(local.applyApprovedPlan({ ...approve, options: { batchSize: 1 } }), { code: 'PRIVATE_FOLDER' });
  assert.equal(sent.length, 2);
  assert.ok(!fs.existsSync(path.join(planned.folder, 'result-002-apply.json')));
  const mark = org.requests.length;
  probe = accepted;
  const recovered = await local.resumeRemaining(approve);
  assert.equal(recovered.nothingRemaining, true);
  assert.equal(recovered.operation.status, 'repaired');
  assert.deepEqual(nonGets(org, mark), []);
  assert.equal(spells, 4, 'the failed spelling was not cached');
  for (const attempt of [rejected, accepted]) assert.deepEqual(attempt.calls.map((args) => args[1]), spellingProbeSteps);
  const entry = JSON.parse(fs.readFileSync(path.join(planned.folder, 'journal-002-apply-result.json'), 'utf8'));
  assert.deepEqual(entry.reconciled, { from: LOG });
});

// --- the format, and what is not guessed ---------------------------------------------------------------------------------------------------

test('a journal from before the batch journal (a send with no result, and no batch journal) is refused as it always was', async () => {
  const s = await interrupted(2);
  fs.rmSync(path.join(s.folder, LOG), { force: true });
  const left = fs.readdirSync(s.folder).sort();
  const mark = s.org.requests.length;
  for (const verb of [runner.resumeRemaining, runner.applyApprovedPlan, runner.revertApplied]) {
    // eslint-disable-next-line no-await-in-loop
    await assert.rejects(verb({ ...s.base, ...s.approve }), { code: 'DATA_FIX_OUTCOME_UNKNOWN' });
  }
  assert.deepEqual(nonGets(s.org, mark), []);
  assert.deepEqual(fs.readdirSync(s.folder).sort(), left);
});

test('a batch journal this build cannot read - another version, a record that does not match its digest, a row the plan does not name, a line that is not whole JSON - is refused, not guessed', async () => {
  const cases = {
    'a newer version': (lines) => { lines[0] = JSON.stringify({ ...JSON.parse(lines[0]), version: 2 }); },
    'another kind of file': (lines) => { lines[0] = JSON.stringify({ ...JSON.parse(lines[0]), kind: 'somethingElse' }); },
    'another plan': (lines) => { lines[0] = JSON.stringify({ ...JSON.parse(lines[0]), planId: '99999999-0000-4000-8000-000000000000' }); },
    'an intent changed after its digest': (lines) => { const r = JSON.parse(lines[1]); lines[1] = JSON.stringify({ ...r, bytes: r.bytes + 1 }); },
    'a row the plan does not name': (lines) => { lines[1] = JSON.stringify({ ...JSON.parse(lines[1]), ids: ['99999999-0000-4000-8000-000000000001'] }); },
    'a record in the middle that is not JSON': (lines) => { lines[2] = '{ not json'; },
  };
  for (const [what, edit] of Object.entries(cases)) {
    // eslint-disable-next-line no-await-in-loop
    const s = await interrupted(2);
    const lines = fs.readFileSync(path.join(s.folder, LOG), 'utf8').split('\n');
    edit(lines);
    fs.writeFileSync(path.join(s.folder, LOG), lines.join('\n'));
    const left = fs.readdirSync(s.folder).sort();
    const mark = s.org.requests.length;
    // eslint-disable-next-line no-await-in-loop
    await assert.rejects(runner.resumeRemaining({ ...s.base, ...s.approve }), { code: 'DATA_FIX_JOURNAL_UNREADABLE' }, what);
    assert.deepEqual(nonGets(s.org, mark), [], what);
    assert.deepEqual(fs.readdirSync(s.folder).sort(), left, `${what}: nothing is written`);
  }
});

// --- the port ---------------------------------------------------------------------------------------------------------------------------------

test('the journal port makes the file with its first record, exclusively, and adds each later record only to that same file', () => {
  const node = { make: () => ({ ops: operationsPort(), dir: makeTempDir('data-fix-append-'), read: (f) => fs.readFileSync(f, 'utf8'), has: (f) => fs.existsSync(f), join: path.join }) };
  const memory = {
    make: () => {
      const { ports } = memoryPorts([], { leaseHeld: false, buildHeld: false });
      ports.files.mkdirp('/work/app/.data-fix/plan');
      return { ops: ports.operations, dir: '/work/app/.data-fix/plan', read: (f) => ports.files.readText(f), has: (f) => ports.operations.exists(f), join: ports.files.join };
    },
  };
  for (const [name, port] of Object.entries({ node, memory })) {
    const { ops, dir, read, join } = port.make();
    const file = join(dir, LOG);
    assert.equal(ops.appendPrivate(file, 'head\n'), undefined, name);
    ops.appendPrivate(file, 'one\n');
    ops.appendPrivate(file, 'two\n');
    assert.equal(read(file), 'head\none\ntwo\n', name);
    const lines = [];
    ops.readLines(file, (line) => { lines.push(line); });
    assert.deepEqual(lines, ['head', 'one', 'two'], name);
    const first = [];
    ops.readLines(file, (line) => { first.push(line); return false; });
    assert.deepEqual(first, ['head'], `${name}: reading stops when the caller answers false`);
    // A file that is there already, whoever made it, is not one this port made: its first record is refused, and it is left as it was.
    const theirs = ops.createPrivate(dir, 'batches-009-apply.jsonl', 'theirs\n');
    assert.throws(() => ops.appendPrivate(theirs, 'x\n'), (err) => err.code === 'EEXIST', name);
    assert.equal(read(theirs), 'theirs\n', name);
  }
  const dir = makeTempDir('data-fix-append-');
  fs.mkdirSync(path.join(dir, 'folder.jsonl'));
  assert.throws(() => operationsPort().appendPrivate(path.join(dir, 'folder.jsonl'), 'x\n'));
});

// The Node port's append is the private-file-parts module's: the first makes the file (exclusively), each later one opens it again and
// checks it before writing; each record is flushed before it returns.
test('the Node append flushes each record before it returns', () => {
  const { appendPrivateFile } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'private-file-parts.js'));
  const dir = makeTempDir('data-fix-append-');
  const file = path.join(dir, LOG);
  const made = new Map();
  const calls = [];
  const watched = new Proxy(fs, { get: (target, key) => (typeof target[key] === 'function' && /Sync$/.test(String(key)) ? (...a) => { calls.push(String(key)); return target[key](...a); } : target[key]) });
  const io = () => calls.filter((c) => ['openSync', 'writeSync', 'fsyncSync', 'closeSync'].includes(c));
  appendPrivateFile(file, 'head\n', { fs: watched, made });
  assert.deepEqual(io().slice(-4), ['openSync', 'writeSync', 'fsyncSync', 'closeSync']);
  calls.length = 0;
  appendPrivateFile(file, 'one\n', { fs: watched, made });
  assert.deepEqual(io(), ['openSync', 'writeSync', 'fsyncSync', 'closeSync']);
  assert.equal(fs.readFileSync(file, 'utf8'), 'head\none\n');
});