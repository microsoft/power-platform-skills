'use strict'; // @test area=engine-core layer=entry kind=behaviour
// What the data fix's batch journal (engine/data/fix-batch-reader.js) lets a later run send, over the REAL vendored SDK and the plugin's
// HTTP client against the fake of helpers/data-fix-org.js. A row may be sent again only on positive evidence that it was not attempted,
// from a journal bound to the exact plan, phase and step of the send it records: never by a plan id alone (the SDK gives a plan's
// `remaining` or `revert` the plan's own id when it cannot draw a fresh one), never from a record that is not one this build writes,
// never by default for evidence that is missing. Anything else is refused in fixed words that hold nothing read from the file. And a
// send recorded before the batch journal existed is refused exactly as it always was. data-fix-batch-journal.test.js pins what a send
// writes and how a stopped run is settled; data-fix-batch-journal-port.test.js, how the journal reaches the disk and the SDK.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const runner = require('../../../../../../plugins/model-apps/scripts/host/data-fix-runner.js');
const { filesPort } = require('../../../../../../plugins/model-apps/scripts/host/node/ports/files.js');
const { SENTINEL, createDataFixOrg } = require('../helpers/data-fix-org.js');
const { dataFixCli, planArgs } = require('../helpers/data-fix-cli.js');
const { LOG, setup, nonGets, filterFix, journalLines, shape, runnerWith, realAppend, interrupted, cutJournal, sentBy } = require('../helpers/data-fix-journal-setup.js');

// A `$batch` whose answer is lost (a 502 with no multipart body): the SDK calls its rows unknown and sends nothing more.
const BAD_GATEWAY = { statusCode: 502, headers: { 'content-type': 'text/html' }, body: '<html>bad gateway</html>' };
const loseFirstAnswer = (org) => {
  let batches = 0;
  org.onBatch = async () => ((batches += 1) === 1 ? BAD_GATEWAY : null);
};
const readJsonFile = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const writeJsonFile = (file, value) => fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
const unreadable = { code: 'DATA_FIX_JOURNAL_UNREADABLE' };

// --- a plan id names more than one plan ------------------------------------------------------------------------------------------------------

test('a resume whose plan carries the applied plan\'s own id, stopped after its intent, is settled from ITS plan: the unknown row is never sent', async () => {
  const s = setup({ rows: 2 });
  const planned = await runner.planDataFix({ ...s.base, request: filterFix });
  const approve = { planId: planned.planId, approve: planned.planDigest };
  loseFirstAnswer(s.org);
  const applied = await runner.applyApprovedPlan({ ...s.base, ...approve, options: { batchSize: 1 } });
  assert.deepEqual([applied.summary.counts.unknown, applied.summary.counts.notAttempted], [1, 1]);
  // The SDK names a plan's `remaining` with the plan's own id when its id source fails: the two plans then share one id.
  const first = path.join(planned.folder, 'result-002-apply.json');
  const result = readJsonFile(first);
  const [unknownRow] = result.outcomes.filter((o) => o.status === 'unknown').map((o) => o.id.toLowerCase());
  writeJsonFile(first, { ...result, remaining: { ...result.remaining, planId: planned.planId } });
  const sent = sentBy(s.org);
  await runner.resumeRemaining({ ...s.base, ...approve });
  assert.equal(sent.length, 1);
  // The resume is made to look stopped once its one batch's intent was on the disk.
  fs.rmSync(path.join(planned.folder, 'journal-004-resume-result.json'));
  fs.rmSync(path.join(planned.folder, 'result-004-resume.json'));
  cutJournal(planned.folder, 1, '', 'batches-003-resume.jsonl');
  sent.length = 0;
  const again = await runner.resumeRemaining({ ...s.base, ...approve });
  assert.deepEqual(sent, [], 'nothing is sent: the resumed row is unknown, the other was unknown before');
  assert.equal(again.nothingRemaining, true);
  const settled = readJsonFile(path.join(planned.folder, 'result-004-resume.json'));
  assert.deepEqual(settled.outcomes.map((o) => o.status), ['unknown']);
  assert.notEqual(settled.outcomes[0].id.toLowerCase(), unknownRow);
});

test('a revert whose plan carries the applied plan\'s own id, stopped between its batches, is continued in the revert\'s direction', async () => {
  const s = setup({ rows: 2 });
  const planned = await runner.planDataFix({ ...s.base, request: filterFix });
  await runner.applyApprovedPlan({ ...s.base, planId: planned.planId, approve: planned.planDigest, options: { batchSize: 1 } });
  const first = path.join(planned.folder, 'result-002-apply.json');
  const result = readJsonFile(first);
  writeJsonFile(first, { ...result, revert: { ...result.revert, planId: planned.planId } });
  const review = await runner.revertApplied({ ...s.base, planId: planned.planId });
  await runner.revertApplied({ ...s.base, planId: planned.planId, approve: review.revertDigest, options: { batchSize: 1 } });
  fs.rmSync(path.join(planned.folder, 'journal-004-revert-result.json'));
  fs.rmSync(path.join(planned.folder, 'result-004-revert.json'));
  cutJournal(planned.folder, 2, '', 'batches-003-revert.jsonl'); // its first batch's intent and outcome
  const bodies = [];
  s.org.onBatch = async ({ body }) => { bodies.push(String(body)); return null; };
  const next = await runner.revertApplied({ ...s.base, planId: planned.planId });
  assert.equal(next.continuation, true);
  assert.equal(next.rows, 1);
  await runner.revertApplied({ ...s.base, planId: planned.planId, approve: next.revertDigest });
  assert.equal(bodies.length, 1);
  assert.match(bodies[0], new RegExp(`${SENTINEL}-\\d`), 'the row is written back to its value before the fix');
  assert.doesNotMatch(bodies[0], /"fixed"/, 'never the fix\'s own value');
});

// --- only what this build writes is read -----------------------------------------------------------------------------------------------------

test('an outcome added after an unknown batch\'s outcome - one that names no rows - is refused, and the unknown row is never sent', async () => {
  const s = setup({ rows: 2 });
  const planned = await runner.planDataFix({ ...s.base, request: filterFix });
  loseFirstAnswer(s.org);
  await runner.applyApprovedPlan({ ...s.base, planId: planned.planId, approve: planned.planDigest, options: { batchSize: 1 } });
  fs.rmSync(path.join(planned.folder, 'journal-002-apply-result.json'));
  fs.rmSync(path.join(planned.folder, 'result-002-apply.json'));
  const [, intent, outcome] = journalLines(planned.folder);
  assert.deepEqual(shape([intent, outcome]), ['intent 0', 'outcome 0']);
  assert.equal(outcome.rows[0].status, 'unknown');
  fs.appendFileSync(path.join(planned.folder, LOG), `${JSON.stringify({ event: 'outcome', index: 0, outcome: 'done', ids: intent.ids, rows: [] })}\n`);
  const sent = sentBy(s.org);
  await assert.rejects(runner.resumeRemaining({ ...s.base, planId: planned.planId, approve: planned.planDigest }), unreadable);
  assert.deepEqual(sent, []);
});

// Each case edits the journal of a stopped two-batch apply (its header, then intent 0, outcome 0, intent 1, outcome 1): a resume is then
// refused, sends nothing and writes nothing. Each case is [why, edit]: the refusal gives its reason in fixed words, and a case breaks one
// rule only, so the words name the check that refused it - a case another check would also refuse still fails when its own is gone.
// `edit(records)` answers the file's new text, or FOLDER for a folder in the file's place.
const json = (records) => `${records.map((r) => JSON.stringify(r)).join('\n')}\n`;
const FOLDER = Symbol('a folder');
const NOT_THIS_SEND = 'it is not this send\'s';
const NO_PLAN = 'it names no plan this send could have carried';
const NOT_OPEN = 'an outcome is not the open batch\'s';
const UNSUPPORTED = 'an outcome is not supported by this build';
const NOT_EVERY_ROW = 'an outcome does not give every row of its batch';
const MALFORMED = {
  'an empty file': ['it has no whole header', () => ''],
  'a newer header cut short': ['it has no whole header', () => '{"kind":"dataFixBatchLog","version":2,"seq":1,"pha'],
  'a header that names no version': ['its header names no version', ([{ version: _version, ...h }, ...r]) => json([h, ...r])],
  'a header whose plan id is a list': [NOT_THIS_SEND, ([h, ...r]) => json([{ ...h, planId: [h.planId] }, ...r])],
  'a header of another step': [NOT_THIS_SEND, ([h, ...r]) => json([{ ...h, seq: h.seq + 2 }, ...r])],
  'a header of another time': [NOT_THIS_SEND, ([h, ...r]) => json([{ ...h, at: '2000-01-01T00:00:00.000Z' }, ...r])],
  'a header with a field of its own this version does not have': ['its header is not the header of this version', ([h, ...r]) => json([{ ...h, extra: 1 }, ...r])],
  'a header whose source has a field of its own this version does not have': [NO_PLAN, ([h, ...r]) => json([{ ...h, source: { ...h.source, extra: 1 } }, ...r])],
  'a header whose source names another file': [NO_PLAN, ([h, ...r]) => json([{ ...h, source: { ...h.source, file: 'other.json' } }, ...r])],
  'an intent with a field of its own this version does not have': ['an intent is not an intent of this version', ([h, i0, ...r]) => json([h, { ...i0, extra: 1 }, ...r])],
  'an intent while the last batch has no outcome': ['a batch opens before the last one has its outcome', ([h, i0, , i1, o1]) => json([h, i0, i1, o1])],
  'an intent of a negative, fractional size': ['an intent gives no size', ([h, i0, ...r]) => json([h, { ...i0, bytes: -1.5 }, ...r])],
  'an intent of a fractional index': ['a batch opens out of order', ([h, i0, ...r]) => json([h, { ...i0, index: 0.5 }, ...r])],
  'an intent naming a row the plan does not send next': ['an intent names rows the plan does not send next', ([h, i0, o0, i1, o1]) => json([h, { ...i0, ids: i1.ids }, o0, i1, o1])],
  'an outcome with no intent before it': [NOT_OPEN, ([h, i0, o0, ...r]) => json([h, o0, i0, ...r])],
  'an outcome of another batch': [NOT_OPEN, ([h, i0, o0, ...r]) => json([h, i0, { ...o0, index: 1 }, ...r])],
  'an outcome naming another batch\'s rows': [NOT_OPEN, ([h, i0, o0, i1, o1]) => json([h, i0, { ...o0, ids: i1.ids }, i1, o1])],
  'an outcome with a field of its own this version does not have': ['an outcome is not an outcome of this version', ([h, i0, o0, ...r]) => json([h, i0, { ...o0, extra: 1 }, ...r])],
  'an outcome the SDK does not give': [UNSUPPORTED, ([h, i0, o0, ...r]) => json([h, i0, { ...o0, outcome: 'maybe' }, ...r])],
  'an outcome of an HTTP status there is none of': [UNSUPPORTED, ([h, i0, o0, ...r]) => json([h, i0, { ...o0, httpStatus: 99 }, ...r])],
  'an outcome that says its batch was sent in a field only an unsent batch has': [UNSUPPORTED, ([h, i0, o0, ...r]) => json([h, i0, { ...o0, sent: true }, ...r])],
  'an outcome of a batch never sent that gives its row applied': [UNSUPPORTED, ([h, i0, o0, ...r]) => json([h, i0, { ...o0, sent: false }, ...r])],
  'an outcome that leaves out its row': [NOT_EVERY_ROW, ([h, i0, o0, ...r]) => json([h, i0, { ...o0, rows: [] }, ...r])],
  'an outcome with a row status the SDK does not give': [UNSUPPORTED, ([h, i0, o0, ...r]) => json([h, i0, { ...o0, rows: [{ ...o0.rows[0], status: 'maybe' }] }, ...r])],
  'an outcome given twice': [NOT_OPEN, ([h, i0, o0, ...r]) => json([h, i0, o0, o0, ...r])],
  'a line between records that is not JSON': ['a line is not JSON', ([h, i0, ...r]) => `${json([h, i0])}not json\n${json(r)}`],
  'a header of version 999, beside the result written before the stop': ['version 999', ([h, ...r]) => json([{ ...h, version: 999 }, ...r])],
  'a record whose event is not its own': ['a record is neither an intent nor an outcome', (records) => {
    const { event: _event, ...last } = records[records.length - 1];
    return json([...records.slice(0, -1), last]);
  }],
  'a folder in the journal\'s place': ['it cannot be read', () => FOLDER],
};
// The record with no `event` of its own is read while every object inherits one: a field a record does not have is never read from its prototype.
const AROUND = {
  'a record whose event is not its own': async (body) => {
    Object.defineProperty(Object.prototype, 'event', { value: 'outcome', configurable: true, writable: true, enumerable: false });
    try { return await body(); } finally { delete Object.prototype.event; }
  },
};

test('a batch journal that is not one this build writes - empty, cut in its header, a field of the wrong type or range, an outcome out of its place - is refused: nothing is sent or written', async () => {
  // One stopped apply serves every case: a refusal writes nothing, so each case starts from the same folder with only its journal (and
  // the result file, kept for the one case that needs it) put back.
  const s = await interrupted(2, { keepResult: true });
  const resultFile = path.join(s.folder, 'result-002-apply.json');
  const resultText = fs.readFileSync(resultFile, 'utf8');
  const records = journalLines(s.folder);
  const log = path.join(s.folder, LOG);
  for (const [what, [why, edit]] of Object.entries(MALFORMED)) {
    if (/beside the result/.test(what)) fs.writeFileSync(resultFile, resultText);
    else fs.rmSync(resultFile, { force: true });
    fs.rmSync(log, { recursive: true, force: true });
    const text = edit(records.map((r) => JSON.parse(JSON.stringify(r))));
    if (text === FOLDER) fs.mkdirSync(log);
    else fs.writeFileSync(log, text);
    const left = fs.readdirSync(s.folder).sort();
    const mark = s.org.requests.length;
    const resume = () => runner.resumeRemaining({ ...s.base, ...s.approve }).then(() => null, (err) => err);
    // eslint-disable-next-line no-await-in-loop
    const err = await (AROUND[what] ? AROUND[what](resume) : resume());
    assert.ok(err, `${what}: refused`);
    assert.equal(err.code, unreadable.code, `${what}: ${err.message}`);
    assert.ok(err.message.includes(`(${why})`), `${what}: ${err.message}`);
    assert.deepEqual(nonGets(s.org, mark), [], what);
    assert.deepEqual(fs.readdirSync(s.folder).sort(), left, `${what}: nothing is written`);
  }
});

// --- a result the SDK wrote whole before the stop ----------------------------------------------------------------------------------------------

test('a result written whole before the stop is taken only when it is the result of what the journal shows was sent: each part that is not is refused, nothing sent or written', async () => {
  const WHOLE = '(the result written before the stop is not the result of what it shows was sent)';
  const OTHER_ID = '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e';
  // Both rows applied, one batch each: the journal holds both outcomes, the result both rows, no `remaining` and a `revert` of two rows.
  const applied = await interrupted(2, { keepResult: true });
  // The first batch's answer lost: the journal holds its outcome (unknown), the result that row unknown and the other in `remaining`.
  const lost = await interrupted(2, { keepResult: true, before: (x) => loseFirstAnswer(x.org) });
  const planRows = (s) => readJsonFile(path.join(s.folder, 'plan.json')).plan.rows;
  // Each case is [run, journal records kept (all when undefined), edit of the result as written].
  const CASES = {
    'another plan\'s result': [applied, undefined, (r) => { r.planId = OTHER_ID; }],
    'a row no batch was opened for, given applied': [applied, 2, () => {}],
    'a row its batch\'s outcome gives applied, given failed': [applied, undefined, (r) => {
      r.outcomes[0].status = 'failed';
      r.counts.applied -= 1;
      r.counts.failed += 1;
      r.revert.rows = r.revert.rows.filter((b) => b.id !== r.outcomes[0].id);
    }],
    'counts that are not its outcomes\'': [applied, undefined, (r) => { r.counts.applied += 1; }],
    'a remaining when no row is left': [applied, undefined, (r) => { r.remaining = { rows: [] }; }],
    'a revert of another plan': [applied, undefined, (r) => { r.revert.selection.ofPlanId = OTHER_ID; }],
    'a revert row conditional on a token the write did not give': [applied, undefined, (r) => { r.revert.rows[0].etag = 'W/"1"'; }],
    'a revert row that writes back another value': [applied, undefined, (r) => {
      const back = r.revert.rows[0];
      back.after[Object.keys(back.after)[0]] = 'another value';
    }],
    'a row whose batch has no outcome, given not attempted': [lost, 1, (r, s) => {
      r.outcomes[0].status = 'notAttempted';
      r.counts.unknown -= 1;
      r.counts.notAttempted += 1;
      r.remaining.rows = [planRows(s).find((row) => row.id === r.outcomes[0].id), ...r.remaining.rows];
    }],
    'a remaining of another table': [lost, undefined, (r) => { r.remaining.table = 'contoso_other'; }],
    'a remaining row that writes another value': [lost, undefined, (r) => {
      const row = r.remaining.rows[0];
      row.after[Object.keys(row.after)[0]] = 'another value';
    }],
  };
  const kept = new Map([applied, lost].map((s) => [s, { records: journalLines(s.folder), result: fs.readFileSync(path.join(s.folder, 'result-002-apply.json'), 'utf8') }]));
  for (const [what, [s, records, edit]] of Object.entries(CASES)) {
    const was = kept.get(s);
    fs.writeFileSync(path.join(s.folder, LOG), json(records === undefined ? was.records : was.records.slice(0, 1 + records)));
    const result = JSON.parse(was.result);
    edit(result, s);
    writeJsonFile(path.join(s.folder, 'result-002-apply.json'), result);
    const left = fs.readdirSync(s.folder).sort();
    const mark = s.org.requests.length;
    // eslint-disable-next-line no-await-in-loop
    const err = await runner.resumeRemaining({ ...s.base, ...s.approve }).then(() => null, (e) => e);
    assert.ok(err, `${what}: refused`);
    assert.equal(err.code, unreadable.code, `${what}: ${err.message}`);
    assert.ok(err.message.includes(WHOLE), `${what}: ${err.message}`);
    assert.deepEqual(nonGets(s.org, mark), [], what);
    assert.deepEqual(fs.readdirSync(s.folder).sort(), left, `${what}: nothing is written`);
  }
  // The results as written are taken.
  for (const s of [applied, lost]) {
    const was = kept.get(s);
    fs.writeFileSync(path.join(s.folder, LOG), json(was.records));
    fs.writeFileSync(path.join(s.folder, 'result-002-apply.json'), was.result);
    // eslint-disable-next-line no-await-in-loop
    await runner.resumeRemaining({ ...s.base, ...s.approve });
    assert.equal(readJsonFile(path.join(s.folder, 'journal-002-apply-result.json')).reconciled.from, 'result-002-apply.json');
  }
});

test('two journal entries of one step are refused whichever the folder lists first', async () => {
  const s = await interrupted(2);
  fs.copyFileSync(path.join(s.folder, 'journal-001-apply-send.json'), path.join(s.folder, 'journal-001-resume-send.json'));
  const left = fs.readdirSync(s.folder).sort();
  const real = filesPort();
  for (const [order, list] of [['as listed', (dir) => real.readdir(dir)], ['the other way round', (dir) => real.readdir(dir).slice().reverse()]]) {
    const mark = s.org.requests.length;
    // eslint-disable-next-line no-await-in-loop
    await assert.rejects(runnerWith({}, { readdir: list }).resumeRemaining({ ...s.base, ...s.approve }), unreadable, order);
    assert.deepEqual(nonGets(s.org, mark), [], order);
    assert.deepEqual(fs.readdirSync(s.folder).sort(), left, order);
  }
});

// --- which plan a send carried, from its journal's header ----------------------------------------------------------------------------------------

// A run whose outcome records cannot be written stops after its first batch with a result: that row applied, the rest in `remaining`.
const outcomeLost = () => runnerWith({ appendPrivate: (file, text) => { if (/"event":"outcome"/.test(text)) throw new Error('the disk is full'); return realAppend(file, text); } });
const setHeader = (folder, name, edit) => {
  const [header, ...records] = journalLines(folder, name);
  fs.writeFileSync(path.join(folder, name), json([edit(header), ...records]));
};
const toldApart = { code: 'DATA_FIX_JOURNAL_UNREADABLE', message: /cannot be told apart from another plan/ };

test('a revert sent is told by the source its batch journal names: a header this build does not read, of another send, or naming no pending plan is refused - never taken as no revert sent', async () => {
  const s = setup({ rows: 2 });
  const planned = await runner.planDataFix({ ...s.base, request: filterFix });
  s.approve = { planId: planned.planId, approve: planned.planDigest };
  s.folder = planned.folder;
  await runner.applyApprovedPlan({ ...s.base, ...s.approve, options: { batchSize: 1 } });
  const review = await runner.revertApplied({ ...s.base, planId: s.approve.planId });
  await runner.revertApplied({ ...s.base, planId: s.approve.planId, approve: review.revertDigest });
  const name = fs.readdirSync(s.folder).find((n) => /^batches-\d+-revert\.jsonl$/.test(n));
  const text = fs.readFileSync(path.join(s.folder, name), 'utf8');
  // Sent whole, it is reverted: nothing is left to send.
  await assert.rejects(runner.revertApplied({ ...s.base, planId: s.approve.planId }), { code: 'DATA_FIX_ALREADY_REVERTED' });
  const CASES = {
    'a header of another version': (h) => ({ ...h, version: 2 }),
    'a header of another send': (h) => ({ ...h, at: '2000-01-01T00:00:00.000Z' }),
    'a header whose source has a field of its own this version does not have': (h) => ({ ...h, source: { ...h.source, extra: 1 } }),
    'a header naming a plan that is not pending': (h) => ({ ...h, source: { file: 'result-002-apply.json', member: 'remaining' } }),
  };
  for (const [what, edit] of Object.entries(CASES)) {
    fs.writeFileSync(path.join(s.folder, name), text);
    setHeader(s.folder, name, edit);
    const mark = s.org.requests.length;
    // eslint-disable-next-line no-await-in-loop
    await assert.rejects(runner.revertApplied({ ...s.base, planId: s.approve.planId }), toldApart, what);
    assert.deepEqual(nonGets(s.org, mark), [], what);
  }
});

test('two pending revert plans of one id: a revert send is told apart by its batch journal, and one recorded with none is refused rather than matched by its id', async () => {
  const s = setup({ rows: 2 });
  const planned = await runner.planDataFix({ ...s.base, request: filterFix });
  const approve = { planId: planned.planId, approve: planned.planDigest };
  await outcomeLost().applyApprovedPlan({ ...s.base, ...approve, options: { batchSize: 1 } });
  await runner.resumeRemaining({ ...s.base, ...approve });
  // Each forward result has a revert plan of one row; the SDK names a plan by the plan's own id when it cannot draw a fresh one.
  const first = readJsonFile(path.join(planned.folder, 'result-002-apply.json'));
  const second = path.join(planned.folder, 'result-004-resume.json');
  writeJsonFile(second, { ...readJsonFile(second), revert: { ...readJsonFile(second).revert, planId: first.revert.planId } });
  const review = await runner.revertApplied({ ...s.base, planId: planned.planId });
  assert.equal(review.rows, 2);
  await runner.revertApplied({ ...s.base, planId: planned.planId, approve: review.revertDigest });
  const logs = fs.readdirSync(planned.folder).filter((n) => /^batches-\d+-revert\.jsonl$/.test(n)).sort();
  assert.equal(logs.length, 2);
  // Each send's journal names its plan: both are sent, nothing is left.
  await assert.rejects(runner.revertApplied({ ...s.base, planId: planned.planId }), { code: 'DATA_FIX_ALREADY_REVERTED' });
  // The first send as one recorded before the batch journal: its id names both plans.
  fs.rmSync(path.join(planned.folder, logs[0]));
  await assert.rejects(runner.revertApplied({ ...s.base, planId: planned.planId }), toldApart);
});

test('a stopped revert whose header names a forward result\'s remaining - not a revert plan - is refused, even when that plan carries the revert\'s id', async () => {
  const s = setup({ rows: 2 });
  const planned = await runner.planDataFix({ ...s.base, request: filterFix });
  await outcomeLost().applyApprovedPlan({ ...s.base, planId: planned.planId, approve: planned.planDigest, options: { batchSize: 1 } });
  const review = await runner.revertApplied({ ...s.base, planId: planned.planId });
  await runner.revertApplied({ ...s.base, planId: planned.planId, approve: review.revertDigest });
  fs.rmSync(path.join(planned.folder, 'result-004-revert.json'));
  fs.rmSync(path.join(planned.folder, 'journal-004-revert-result.json'));
  let revertId;
  setHeader(planned.folder, 'batches-003-revert.jsonl', (h) => { revertId = h.planId; return { ...h, source: { file: 'result-002-apply.json', member: 'remaining' } }; });
  const forward = path.join(planned.folder, 'result-002-apply.json');
  writeJsonFile(forward, { ...readJsonFile(forward), remaining: { ...readJsonFile(forward).remaining, planId: revertId } });
  const mark = s.org.requests.length;
  await assert.rejects(runner.revertApplied({ ...s.base, planId: planned.planId }), { code: 'DATA_FIX_JOURNAL_UNREADABLE', message: /\(it names no plan this send could have carried\)/ });
  assert.deepEqual(nonGets(s.org, mark), []);
});

test('a stopped resume whose header names an earlier forward result than the latest is refused, even when that result\'s remaining is the same plan', async () => {
  const s = setup({ rows: 3 });
  const planned = await runner.planDataFix({ ...s.base, request: filterFix });
  const approve = { planId: planned.planId, approve: planned.planDigest };
  await outcomeLost().applyApprovedPlan({ ...s.base, ...approve, options: { batchSize: 1 } });
  await outcomeLost().resumeRemaining({ ...s.base, ...approve, options: { batchSize: 1 } });
  await runner.resumeRemaining({ ...s.base, ...approve });
  fs.rmSync(path.join(planned.folder, 'result-006-resume.json'));
  fs.rmSync(path.join(planned.folder, 'journal-006-resume-result.json'));
  // The earlier result's remaining made the same plan as the latest's, so only the result it names differs.
  const earlier = path.join(planned.folder, 'result-002-apply.json');
  writeJsonFile(earlier, { ...readJsonFile(earlier), remaining: readJsonFile(path.join(planned.folder, 'result-004-resume.json')).remaining });
  setHeader(planned.folder, 'batches-005-resume.jsonl', (h) => ({ ...h, source: { file: 'result-002-apply.json', member: 'remaining' } }));
  const mark = s.org.requests.length;
  await assert.rejects(runner.resumeRemaining({ ...s.base, ...approve }), { code: 'DATA_FIX_JOURNAL_UNREADABLE', message: /\(it names no plan this send could have carried\)/ });
  assert.deepEqual(nonGets(s.org, mark), []);
});
// --- an intent names the writes, not only the rows ---------------------------------------------------------------------------------------------

test('two plans of one id writing different values to one row record different intents, and an intent of the other plan is refused', async () => {
  // Both plans read the same row with the same token, and draw the same plan id: only the values they write differ.
  const seed = createDataFixOrg({ rows: 1 }).snapshot();
  const ID = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';
  const intentOf = async (value) => {
    const s = setup(undefined, createDataFixOrg({ seed: JSON.parse(JSON.stringify(seed)) }));
    Object.defineProperty(globalThis.crypto, 'randomUUID', { value: () => ID, configurable: true, writable: true });
    let planned;
    try {
      planned = await runner.planDataFix({ ...s.base, request: { ...filterFix, set: { contoso_note: value } } });
    } finally {
      delete globalThis.crypto.randomUUID;
    }
    await runner.applyApprovedPlan({ ...s.base, planId: planned.planId, approve: planned.planDigest });
    return { s, planned, intent: journalLines(planned.folder)[1] };
  };
  const apple = await intentOf('apple');
  const peach = await intentOf('peach');
  assert.equal(apple.planned.planId, peach.planned.planId);
  assert.deepEqual([apple.intent.index, apple.intent.ids, apple.intent.bytes], [peach.intent.index, peach.intent.ids, peach.intent.bytes]);
  assert.notEqual(apple.intent.digest, peach.intent.digest);
  // The apple run, stopped before its result, with the peach run's intent in place of its own: not what the apple plan writes.
  const { folder } = apple.planned;
  fs.rmSync(path.join(folder, 'journal-002-apply-result.json'));
  fs.rmSync(path.join(folder, 'result-002-apply.json'));
  const [header, , outcome] = journalLines(folder);
  fs.writeFileSync(path.join(folder, LOG), json([header, peach.intent, outcome]));
  const mark = apple.s.org.requests.length;
  await assert.rejects(runner.resumeRemaining({ ...apple.s.base, planId: apple.planned.planId, approve: apple.planned.planDigest }), unreadable);
  assert.deepEqual(nonGets(apple.s.org, mark), []);
});

// --- the command line ------------------------------------------------------------------------------------------------------------------------------

const folderOf = (cli, planId) => path.join(cli.appDir, '.data-fix', planId);

test('CLI: a send recorded before the batch journal existed, with a result file and no result entry, is refused as it always was (exit 1)', () => {
  const cli = dataFixCli(createDataFixOrg({ rows: 2 }));
  const planned = cli.run('plan', planArgs);
  const approve = ['--plan-id', planned.out.planId, '--approve', planned.out.planDigest];
  assert.equal(cli.run('apply', [...approve, '--batch-size', '1']).status, 0);
  const folder = folderOf(cli, planned.out.planId);
  fs.rmSync(path.join(folder, LOG));
  fs.rmSync(path.join(folder, 'journal-002-apply-result.json'));
  const left = fs.readdirSync(folder).sort();
  for (const verb of ['resume', 'apply']) {
    const r = cli.run(verb, approve);
    assert.equal(r.status, 1, `${verb}: ${r.text}`);
    assert.match(r.text, /DATA_FIX_OUTCOME_UNKNOWN/, verb);
    assert.deepEqual(fs.readdirSync(folder).sort(), left, `${verb}: nothing is written`);
  }
});

test('CLI: a journal\'s version that is not a number this build reads is never printed - only fixed words are (stdout and stderr)', () => {
  const LABEL = 'private-label-0451';
  const cli = dataFixCli(createDataFixOrg({ rows: 2 }));
  const planned = cli.run('plan', planArgs);
  const approve = ['--plan-id', planned.out.planId, '--approve', planned.out.planDigest];
  cli.run('apply', [...approve, '--batch-size', '1']);
  const folder = folderOf(cli, planned.out.planId);
  fs.rmSync(path.join(folder, 'journal-002-apply-result.json'));
  fs.rmSync(path.join(folder, 'result-002-apply.json'));
  const [header, ...records] = journalLines(folder);
  for (const version of [{ note: LABEL }, [LABEL], LABEL, 1.5]) {
    fs.writeFileSync(path.join(folder, LOG), json([{ ...header, version }, ...records]));
    const r = cli.run('resume', approve);
    assert.equal(r.status, 1);
    assert.match(r.text, /DATA_FIX_JOURNAL_UNREADABLE/);
    assert.equal(r.text.includes(LABEL), false, 'the label is not printed');
    assert.equal(/\[object Object\]|"note"/.test(r.text), false, 'nor the value it sits in');
  }
});
