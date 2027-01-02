'use strict'; // @test area=engine-core layer=entry kind=behaviour
// What a stopped data fix may do next, decided in one place (engine/data/fix-batch-settle.js reconcileSend) from the send's batch journal:
// which rows were written, which may be sent again, which may be reverted - and what a result written whole before the stop may claim.
// Every case here runs the REAL vendored SDK against the fake of helpers/data-fix-org.js, leaves the folder as a stop at some moment
// would have left it (the disk's bytes, nothing else), then runs the real resume or revert and reads what it physically sent - the row
// ids of each `$batch`, in order - and, when it refuses, that the folder's bytes are as they were.
//
//   the table      for each kind of batch evidence (never opened; an intent with no complete outcome; a refusal before dispatch; a batch
//                  answered `unknown`; an SDK `refused` or `done`, a throttled row among them), what is sent next, with and without a
//                  result written before the stop - and a record no SDK writes is refused before anything is sent or written;
//   the claims     a result written before the stop, each of its claims changed alone: never taken, nothing sent, nothing written;
//   the caller     a caller's own per-batch callback that throws after the batch's intent is on the disk;
//   waits          a throttle wait the journal cannot prove is reported as unavailable, never as none; one it proves is counted;
//   the inverse    a revert after a settled stop writes what the uninterrupted SDK's revert writes: the same columns and token;
//   the source     a later result left without its entry does not change which earlier result a send names as its plan's source.
// First, before a module can take the real timers: the throttle waits a data fix takes are skipped, not waited out (helpers/virtual-clock.js).
require('../helpers/virtual-clock.js').installVirtualClock({ maxSkippedMs: 110000 }); // the file waits 71 s in all
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const runner = require('../../../../../../plugins/model-apps/scripts/host/data-fix-runner.js');
const { json: answer, odataError } = require('../helpers/data-fix-org.js');
const { LOG, setup, filterFix, idsIn, journalLines, sentBy, nonGets } = require('../helpers/data-fix-journal-setup.js');

const BAD_GATEWAY = { statusCode: 502, headers: { 'content-type': 'text/html' }, body: '<html>bad gateway</html>' };
const FORBIDDEN = odataError(403, '0x80040220', 'Principal user is missing a privilege.');
const UNPROVEN = odataError(429, '0x80040216', 'An unexpected error occurred.');
const THROTTLED = { ...odataError(429, '0x80072322', 'Number of requests exceeded the limit.'), headers: { 'content-type': 'application/json', 'Retry-After': '0' } };
const unreadable = { code: 'DATA_FIX_JOURNAL_UNREADABLE' };
const readJsonFile = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const lines = (records) => `${records.map((r) => JSON.stringify(r)).join('\n')}\n`;
// Every file of the folder by its bytes' digest: a refusal leaves each byte where it was.
const bytesOf = (folder) => Object.fromEntries(fs.readdirSync(folder).sort().map((n) => [n, crypto.createHash('sha256').update(fs.readFileSync(path.join(folder, n))).digest('hex')]));

// A real apply of `rows` rows in batches of `batchSize`. `batches` answers each `$batch` in turn (null: the fake carries it out), `patch`
// each row's change set (by its place in the plan), `options` are the caller's own SDK options. The run's result entry is then removed
// - and its result file too unless `keepResult` - and the batch journal kept to its header and first `records` records (all when
// undefined), with `torn` characters of the next: the folder as a stop at that moment leaves it.
async function stopped({ rows = 3, batchSize = 1, batches = [], patch, options = {}, keepResult = false, records, torn = 0, edit, before } = {}) {
  const s = setup({ rows });
  const planned = await runner.planDataFix({ ...s.base, request: filterFix });
  const order = readJsonFile(path.join(planned.folder, 'plan.json')).plan.rows.map((r) => r.id.toLowerCase());
  if (before) before(s, order);
  const approve = { planId: planned.planId, approve: planned.planDigest };
  const queue = [...batches];
  s.org.onBatch = async () => (queue.length ? queue.shift() : null);
  if (patch) s.org.onPatch = (part) => patch(order.indexOf(part.id), part);
  const applied = await runner.applyApprovedPlan({ ...s.base, ...approve, options: { batchSize, ...options } }).catch((err) => ({ err }));
  s.org.onBatch = null;
  s.org.onPatch = null;
  const folder = planned.folder;
  const sdkResult = fs.existsSync(path.join(folder, 'result-002-apply.json')) ? fs.readFileSync(path.join(folder, 'result-002-apply.json'), 'utf8') : null;
  fs.rmSync(path.join(folder, 'journal-002-apply-result.json'));
  if (!keepResult && sdkResult !== null) fs.rmSync(path.join(folder, 'result-002-apply.json'));
  const text = fs.readFileSync(path.join(folder, LOG), 'utf8');
  if (records !== undefined) {
    const all = text.split('\n');
    fs.writeFileSync(path.join(folder, LOG), `${all.slice(0, 1 + records).join('\n')}\n${torn ? all[1 + records].slice(0, torn) : ''}`);
  }
  if (edit) {
    const [header, ...rest] = journalLines(folder);
    fs.writeFileSync(path.join(folder, LOG), lines([header, ...edit(rest, order)]));
  }
  return { ...s, folder, order, approve, applied, sdkResult };
}
// The row places each `$batch` of `run()` names, in the order sent.
async function placesSent(s, run) {
  const sent = sentBy(s.org);
  const result = await run();
  return { sent: sent.map((id) => s.order.indexOf(id)), result };
}
const resume = (s) => runner.resumeRemaining({ ...s.base, ...s.approve });
// A refusal: the code, nothing but reads sent, and every byte of the folder as it was.
async function refused(s, run = () => resume(s), code = unreadable) {
  const before = bytesOf(s.folder);
  const mark = s.org.requests.length;
  await assert.rejects(run(), code);
  assert.deepEqual(nonGets(s.org, mark), [], 'nothing is written to the service');
  assert.deepEqual(bytesOf(s.folder), before, 'nothing is written to the folder');
}

// --- the table -------------------------------------------------------------------------------------------------------------------------------

// Each row of the table, as disk fixtures a real run leaves. [what, how the folder is left, the row places a resume sends (in order) - or
// 'refused']. The places are the table's answer, written out here, not read from the code that decides them.
const ROWS_OF_THE_TABLE = [
  ['never opened: the stop came before the first intent', { records: 0 }, [0, 1, 2]],
  ['an intent with no outcome: its row is unknown and never sent again', { records: 1 }, [1, 2]],
  ['an intent whose outcome was cut short in its write: as no outcome', { records: 1, torn: 20 }, [1, 2]],
  ['an intent cut short in its write: that batch was never dispatched', { records: 2, torn: 20 }, [1, 2]],
  ['a refusal before dispatch, recorded whole: its row was not attempted', {
    records: 3,
    edit: (records) => [...records.slice(0, 3), { event: 'outcome', index: 1, outcome: 'refused', sent: false, ids: records[2].ids, rows: [{ id: records[2].ids[0], status: 'notAttempted' }] }],
  }, [1, 2]],
  ['a batch answered 502: its row is unknown, the rows after it were not attempted', { batches: [null, BAD_GATEWAY] }, [2]],
  ['the same, its result written before the stop', { batches: [null, BAD_GATEWAY], keepResult: true }, [2]],
  ['a batch the service refused (403): its row and the rows after it were not attempted', { batches: [null, { ...FORBIDDEN }] }, [1, 2]],
  ['the same, its result written before the stop', { batches: [null, { ...FORBIDDEN }], keepResult: true }, [1, 2]],
  // A row's own 429 that is not the service protection's, or its 408, may follow the write: an SDK says `failed` or `unknown` of it, and a resume sends it no more.
  ['a row answered 429 with no proof that it was refused: never sent again, the rows after it are', { patch: (at) => (at === 0 ? UNPROVEN : null), records: 2 }, [1, 2]],
  ['the same in a batch of two, whole: nothing is left', { rows: 2, batchSize: 2, patch: (at) => (at === 0 ? UNPROVEN : null) }, []],
  ['a row answered 408: never sent again, the rows after it are', { patch: (at) => (at === 0 ? { ...UNPROVEN, statusCode: 408 } : null), records: 2 }, [1, 2]],
  // A throttle of one row inside a batch the service answered (a mixed throttle): only that row is retried, in the next batch.
  ['a throttled row, stopped after its batch\'s outcome: it and the rows after it are sent', { batchSize: 2, patch: throttleOnce(1), records: 2 }, [1, 2]],
  ['a throttled row, stopped after its retry\'s intent: the retried rows are unknown', { batchSize: 2, patch: throttleOnce(1), records: 3 }, []],
  ['a throttled row, stopped after the retry\'s outcome: nothing is left', { batchSize: 2, patch: throttleOnce(1) }, []],
  ['the same, its result written before the stop', { batchSize: 2, patch: throttleOnce(1), keepResult: true }, []],
  // Records no SDK writes: each is refused before anything is sent or written.
  ['an unknown batch that names a row not attempted', {
    batchSize: 2, batches: [BAD_GATEWAY], records: 2,
    edit: (records) => [records[0], { ...records[1], rows: [records[1].rows[0], { id: records[1].rows[1].id, status: 'notAttempted' }] }],
  }, 'refused'],
  ['a refusal that names an applied row', {
    batchSize: 1, records: 2,
    edit: (records) => [records[0], { ...records[1], outcome: 'refused', sent: false }],
  }, 'refused'],
  ['a refusal of a batch of several rows answered with a status that retries only one', {
    batchSize: 2, records: 1,
    edit: (records) => [records[0], { event: 'outcome', index: 0, outcome: 'refused', httpStatus: 500, ids: records[0].ids, rows: records[0].ids.map((id) => ({ id, status: 'notAttempted' })) }],
  }, 'refused'],
];
function throttleOnce(place) {
  let done = false;
  return (at) => {
    if (at !== place || done) return null;
    done = true;
    return THROTTLED;
  };
}

for (const [what, how, expected] of ROWS_OF_THE_TABLE) {
  test(`the table: ${what}`, async () => {
    const s = await stopped(how);
    if (expected === 'refused') {
      await refused(s);
      return;
    }
    const { sent } = await placesSent(s, () => resume(s));
    assert.deepEqual(sent, expected);
  });
}

test('the table: a result written before the stop that says a row the journal shows as unknown was not attempted is refused - that row is never sent', async () => {
  const s = await stopped({ batches: [null, BAD_GATEWAY], keepResult: true });
  const file = path.join(s.folder, 'result-002-apply.json');
  const result = readJsonFile(file);
  assert.equal(result.outcomes[1].status, 'unknown');
  // Every other claim agrees with the flip - the counts, and the row put back at the front of the remaining rows as the SDK would - so
  // only the journal's evidence for that row (its batch answered unknown) can refuse it.
  const outcomes = result.outcomes.map((o, i) => (i === 1 ? { id: o.id, status: 'notAttempted' } : o));
  const planRow = readJsonFile(path.join(s.folder, 'plan.json')).plan.rows[1];
  const remaining = { ...result.remaining, rows: [planRow, ...result.remaining.rows] };
  fs.writeFileSync(file, `${JSON.stringify({ ...result, outcomes, counts: { ...result.counts, unknown: 0, notAttempted: result.counts.notAttempted + 1 }, remaining }, null, 2)}\n`);
  await refused(s);
});

// --- the claims of a result written before the stop ----------------------------------------------------------------------------------------

// A genuine result of a stopped apply holding every kind of claim: nine rows in batches of two. Row 1 is throttled once (so a wait is
// counted and it is retried with row 2), row 3 was edited by another maker after the plan (a conflict), the batch of rows 5 and 6 is
// answered 502 (both unknown), and rows 7 and 8 are left, in order, in `remaining`. Its revert holds rows 0, 1, 2 and 4.
function genuine() {
  return stopped({
    rows: 9,
    batchSize: 2,
    patch: throttleOnce(1),
    batches: [null, null, null, BAD_GATEWAY],
    keepResult: true,
    before: (s, order) => s.org.touch(order[3], 'edited by another maker'),
  });
}
const CLAIMS = {
  'the plan it is the result of': (r) => ({ ...r, planId: crypto.randomUUID() }),
  // Each change is the claim's alone: what else the result says agrees with it (the counts with a changed verification), so only the
  // comparison of that claim with the journal can tell. The two rows swapped are both not attempted: only their order differs.
  'the order of its outcomes': (r) => ({ ...r, outcomes: [...r.outcomes.slice(0, -2), r.outcomes[r.outcomes.length - 1], r.outcomes[r.outcomes.length - 2]] }),
  'a row\'s verification': (r) => ({
    ...r,
    outcomes: r.outcomes.map((o, i) => (i === 0 ? { ...o, verification: 'notAsPlanned' } : o)),
    verification: { ...r.verification, asPlanned: r.verification.asPlanned - 1, notAsPlanned: r.verification.notAsPlanned + 1 },
  }),
  'its counts': (r) => ({ ...r, counts: { ...r.counts, applied: r.counts.applied + 1, notAttempted: r.counts.notAttempted - 1 } }),
  'whether it is complete': (r) => ({ ...r, complete: !r.complete }),
  'its waits': (r) => ({ ...r, throttle: { ...r.throttle, waits: r.throttle.waits + 1 } }),
  'the plan of its remaining rows': (r) => ({ ...r, remaining: { ...r.remaining, table: { ...r.remaining.table, logicalName: 'contoso_other' } } }),
  'the order of its remaining rows': (r) => ({ ...r, remaining: { ...r.remaining, rows: [...r.remaining.rows].reverse() } }),
  'what a remaining row writes': (r) => ({ ...r, remaining: { ...r.remaining, rows: r.remaining.rows.map((row, i) => (i === 0 ? { ...row, after: { contoso_note: 'other' } } : row)) } }),
  'which rows its revert holds': (r) => ({ ...r, revert: { ...r.revert, rows: r.revert.rows.slice(1) } }),
  // The last inverse left out: the revert's rows are a prefix of the journal's, so only their number tells.
  'its revert\'s last row left out': (r) => ({ ...r, revert: { ...r.revert, rows: r.revert.rows.slice(0, -1) } }),
  'what its revert writes': (r) => ({ ...r, revert: { ...r.revert, rows: r.revert.rows.map((row, i) => (i === 0 ? { ...row, after: { contoso_note: 'other' } } : row)) } }),
  'a row\'s token, in its outcome and its revert alike': (r) => {
    const id = r.revert.rows[0].id;
    return {
      ...r,
      outcomes: r.outcomes.map((o) => (o.id === id ? { ...o, etag: 'W/"999999"' } : o)),
      revert: { ...r.revert, rows: r.revert.rows.map((row, i) => (i === 0 ? { ...row, etag: 'W/"999999"' } : row)) },
    };
  },
  'a remaining plan\'s id that is not an id': (r) => ({ ...r, remaining: { ...r.remaining, planId: 'not-an-id' } }),
  'a revert plan\'s time that is not text': (r) => ({ ...r, revert: { ...r.revert, createdAt: 5 } }),
  'a revert plan\'s time that is not a time the SDK writes': (r) => ({ ...r, revert: { ...r.revert, createdAt: 'any text' } }),
  'a revert plan\'s time that is no day': (r) => ({ ...r, revert: { ...r.revert, createdAt: '2026-02-30T00:00:00.000Z' } }),
  // Its stop: a code the SDK does not give, a code of the SDK's that is not how this run can have ended, the words of another code.
  'a stop the SDK does not give': (r) => ({ ...r, stoppedBy: { ...r.stoppedBy, code: 'DATA_FIX_MADE_UP' } }),
  'a stop that is not how the journal shows the run ended': (r) => ({ ...r, stoppedBy: { code: 'CONNECTION_DISPOSED', message: 'The connection was disposed: the rest was not sent. Apply `remaining` on a new connection.' } }),
  // The same status as the stop the journal shows, so only its code tells.
  'a stop of another code with the status the journal shows': (r) => ({ ...r, stoppedBy: { code: 'DATA_FIX_ACCESS_REFUSED', httpStatus: r.stoppedBy.httpStatus, message: 'The service refused the request before running it (authentication or authorization); the rest was not sent. Restore access and apply `remaining`.' } }),
  'the words of its stop': (r) => ({ ...r, stoppedBy: { ...r.stoppedBy, message: `${r.stoppedBy.message} ` } }),
  'how long it waited': (r) => ({ ...r, throttle: { ...r.throttle, waitedMs: r.throttle.waitedMs + 1 } }),
};

test('the claims: a genuine result written before the stop is taken as it is - nothing sent, its entry names it', async () => {
  const s = await genuine();
  const result = readJsonFile(path.join(s.folder, 'result-002-apply.json'));
  assert.deepEqual([result.counts.applied, result.counts.conflict, result.counts.unknown, result.counts.notAttempted], [4, 1, 2, 2]);
  assert.equal(result.throttle.waits, 1);
  assert.equal(result.remaining.rows.length, 2);
  assert.equal(result.revert.rows.length, 4);
  const before = fs.readFileSync(path.join(s.folder, 'result-002-apply.json'));
  // An apply settles the stopped send and then finds the plan applied: it sends nothing more.
  const mark = s.org.requests.length;
  await assert.rejects(runner.applyApprovedPlan({ ...s.base, ...s.approve }), { code: 'DATA_FIX_ALREADY_APPLIED' });
  assert.deepEqual(nonGets(s.org, mark), []);
  assert.deepEqual(fs.readFileSync(path.join(s.folder, 'result-002-apply.json')), before, 'the result is not written again');
  assert.equal(readJsonFile(path.join(s.folder, 'journal-002-apply-result.json')).reconciled.from, 'result-002-apply.json');
  // Its plan ids and times are names, not proof: another id of the same shape is taken as well.
  const t = await genuine();
  const file = path.join(t.folder, 'result-002-apply.json');
  const other = readJsonFile(file);
  fs.writeFileSync(file, `${JSON.stringify({ ...other, remaining: { ...other.remaining, planId: crypto.randomUUID() }, revert: { ...other.revert, planId: crypto.randomUUID(), createdAt: '2001-02-03T04:05:06.789Z' } }, null, 2)}\n`);
  await assert.rejects(runner.applyApprovedPlan({ ...t.base, ...t.approve }), { code: 'DATA_FIX_ALREADY_APPLIED' });
});

test('the claims: a result with anything after its last line end is not taken - the whole file is read before any of it is, and nothing is sent or written', async () => {
  for (const tail of ['{"planId": "', 'not json', ' ']) {
    // eslint-disable-next-line no-await-in-loop
    const s = await genuine();
    const file = path.join(s.folder, 'result-002-apply.json');
    fs.appendFileSync(file, tail);
    // eslint-disable-next-line no-await-in-loop
    await refused(s);
    assert.equal(fs.existsSync(path.join(s.folder, 'journal-002-apply-result.json')), false, `${JSON.stringify(tail)}: no entry names it`);
  }
});

// The same run with the field left out, as the SDK writes it, is taken: the table's 'a throttled row, ... its result written before the stop'.
test('the claims: a complete result that gives its stop as null, where the SDK gives none, is not taken - nothing sent or written', async () => {
  const s = await stopped({ batchSize: 2, patch: throttleOnce(1), keepResult: true });
  const file = path.join(s.folder, 'result-002-apply.json');
  const result = readJsonFile(file);
  assert.deepEqual([result.complete, Object.hasOwn(result, 'stoppedBy')], [true, false], 'fixture: the run ended complete, with no stop');
  fs.writeFileSync(file, `${JSON.stringify({ ...result, stoppedBy: null }, null, 2)}\n`);
  await refused(s);
});

for (const [claim, change] of Object.entries(CLAIMS)) {
  test(`the claims: a result written before the stop with ${claim} changed is not taken - nothing sent or written`, async () => {
    const s = await genuine();
    const file = path.join(s.folder, 'result-002-apply.json');
    fs.writeFileSync(file, `${JSON.stringify(change(readJsonFile(file)), null, 2)}\n`);
    await refused(s);
    await refused(s, () => runner.applyApprovedPlan({ ...s.base, ...s.approve }));
  });
}

// --- the caller's own callback ------------------------------------------------------------------------------------------------------------

// The caller's `beforeBatch` throws for the second batch, once its intent is on the disk: the SDK stops before dispatching it, and the
// batch journal records that batch as refused before dispatch - its row not attempted.
const callerRefuses = { options: { beforeBatch: (batch) => { if (batch.index === 1) throw new Error('the caller stops here'); } } };

test('the caller: a callback that throws after the intent is on the disk is recorded as a refusal before dispatch, and its afterBatch is not called', async () => {
  let after = 0;
  const s = await stopped({ options: { ...callerRefuses.options, afterBatch: () => { after += 1; } }, keepResult: true });
  assert.equal(after, 1, 'only the first batch, which was sent');
  const records = journalLines(s.folder).slice(1);
  assert.deepEqual(records.map((r) => `${r.event} ${r.index} ${r.outcome || ''}`.trim()), ['intent 0', 'outcome 0 done', 'intent 1', 'outcome 1 refused']);
  assert.deepEqual(records[3], { event: 'outcome', index: 1, outcome: 'refused', sent: false, ids: records[2].ids, rows: [{ id: records[2].ids[0], status: 'notAttempted' }] });
});

test('the caller: stopped before the refusal was on the disk, its row is never sent again', async () => {
  const s = await stopped({ ...callerRefuses, records: 3 });
  const { sent } = await placesSent(s, () => resume(s));
  assert.deepEqual(sent, [2]);
});

test('the caller: stopped once the refusal was on the disk, only the rows not attempted are sent', async () => {
  const s = await stopped({ ...callerRefuses });
  const { sent } = await placesSent(s, () => resume(s));
  assert.deepEqual(sent, [1, 2]);
});

test('the caller: stopped once the whole result was written but before its entry, the result is taken and only the rows not attempted are sent', async () => {
  const s = await stopped({ ...callerRefuses, keepResult: true });
  const before = s.sdkResult;
  const { sent } = await placesSent(s, () => resume(s));
  assert.deepEqual(sent, [1, 2]);
  assert.equal(fs.readFileSync(path.join(s.folder, 'result-002-apply.json'), 'utf8'), before);
  assert.equal(readJsonFile(path.join(s.folder, 'journal-002-apply-result.json')).reconciled.from, 'result-002-apply.json');
});

// --- waits --------------------------------------------------------------------------------------------------------------------------------

test('waits: stopped after a throttle wait but before its retry\'s intent, the waits and their time are unavailable - never zero', async () => {
  const s = await stopped({ batchSize: 2, patch: throttleOnce(1), records: 2 });
  await resume(s);
  const settled = readJsonFile(path.join(s.folder, 'result-002-apply.json'));
  assert.deepEqual(settled.throttle, { waits: null, waitedMs: null });
  assert.deepEqual(settled.unavailable, ['throttle.waits', 'throttle.waitedMs']);
});

test('waits: stopped after the retry\'s intent, the wait it proves is counted; its time is unavailable', async () => {
  const s = await stopped({ batchSize: 2, patch: throttleOnce(1), records: 3 });
  await resume(s);
  const settled = readJsonFile(path.join(s.folder, 'result-002-apply.json'));
  assert.deepEqual(settled.throttle, { waits: 1, waitedMs: null });
  assert.deepEqual(settled.unavailable, ['throttle.waitedMs']);
});

// At the SDK's most waits: every answer the service gives the first row, in its batch's response, is its service protection's (429,
// Retry-After 0: a one-second wait each), so the SDK waits ten times, retrying that row alone, and then stops with its budget spent - the
// journal proves those ten waits and no other count. A result built from it says 10; a result written before the stop that says another
// count is not taken, whatever its time says.
const AT_THE_MOST_WAITS = { rows: 2, batchSize: 2, patch: (at) => (at === 0 ? THROTTLED : null) };
test('waits: after the most waits the SDK takes, the waits are ten - a result built from the journal says ten, its time unavailable', { timeout: 60000 }, async () => {
  const s = await stopped(AT_THE_MOST_WAITS);
  const sdk = JSON.parse(s.sdkResult);
  assert.equal(sdk.stoppedBy.code, 'DATA_FIX_THROTTLE_BUDGET_EXHAUSTED');
  assert.equal(sdk.throttle.waits, 10);
  await resume(s);
  const settled = readJsonFile(path.join(s.folder, 'result-002-apply.json'));
  assert.deepEqual(settled.throttle, { waits: 10, waitedMs: null });
  assert.deepEqual(settled.unavailable, ['throttle.waitedMs']);
  assert.equal(settled.stoppedBy.code, 'DATA_FIX_INTERRUPTED', 'a result built from the journal names the stop it can prove');
  const same = (r) => ({ ...r, stoppedBy: null, throttle: null, unavailable: null, remaining: { ...r.remaining, planId: 'id' }, revert: { ...r.revert, planId: 'id', createdAt: 'at' } });
  assert.deepEqual(same(settled), same(sdk), 'the rest is the SDK\'s own result');
});

test('waits: after the most waits the SDK takes, a result written before the stop is taken only when it says ten', { timeout: 120000 }, async () => {
  const genuineAtMost = await stopped({ ...AT_THE_MOST_WAITS, keepResult: true });
  const mark = genuineAtMost.org.requests.length;
  await resume(genuineAtMost);
  assert.equal(readJsonFile(path.join(genuineAtMost.folder, 'journal-002-apply-result.json')).reconciled.from, 'result-002-apply.json');
  assert.ok(nonGets(genuineAtMost.org, mark).length > 0, 'the rows not attempted are sent');
  for (const delta of [1, -1]) {
    // eslint-disable-next-line no-await-in-loop
    const s = await stopped({ ...AT_THE_MOST_WAITS, keepResult: true });
    const file = path.join(s.folder, 'result-002-apply.json');
    const r = readJsonFile(file);
    fs.writeFileSync(file, `${JSON.stringify({ ...r, throttle: { waits: r.throttle.waits + delta, waitedMs: r.throttle.waitedMs + delta * 1000 } }, null, 2)}\n`);
    // eslint-disable-next-line no-await-in-loop
    await refused(s);
  }
});

// --- the inverse ---------------------------------------------------------------------------------------------------------------------------

// A fix of two columns where the service kept one original value (a plug-in, a rollup): the row's stored values differ from the plan's
// in that column, so the SDK's inverse puts back only the column the fix changed.
const TWO_COLUMNS = { ...filterFix, set: { contoso_note: 'fixed', contoso_status: 'closed' } };
async function twoColumnRevert(stop) {
  const s = setup({ rows: 1 });
  const planned = await runner.planDataFix({ ...s.base, request: TWO_COLUMNS });
  const approve = { planId: planned.planId, approve: planned.planDigest };
  s.org.onPatch = (part) => {
    const row = s.org.tickets.get(part.id);
    // The write is taken, but the service puts the status back as it was: the row's answer carries the kept value.
    const ifMatch = Object.entries(part.headers).find(([k]) => k.toLowerCase() === 'if-match');
    if (!ifMatch || ifMatch[1] !== row.etag) return null;
    Object.assign(row, part.body, { contoso_status: row.contoso_status });
    s.org.touch(part.id, row.contoso_note);
    const select = (/\$select=(.*)$/.exec(part.where) || [])[1].split(',');
    return answer(200, Object.fromEntries([['@odata.etag', row.etag], ...select.filter((k) => k in row).map((k) => [k, row[k]])]), { ETag: row.etag });
  };
  await runner.applyApprovedPlan({ ...s.base, ...approve });
  s.org.onPatch = null;
  if (stop) {
    fs.rmSync(path.join(planned.folder, 'journal-002-apply-result.json'));
    fs.rmSync(path.join(planned.folder, 'result-002-apply.json'));
  }
  const review = await runner.revertApplied({ ...s.base, planId: planned.planId });
  const bodies = [];
  s.org.onBatch = async ({ body }) => { bodies.push(String(body)); return null; };
  await runner.revertApplied({ ...s.base, planId: planned.planId, approve: review.revertDigest });
  // The revert's one change set: its If-Match header and its JSON body.
  const [part] = bodies;
  return { ifMatch: /If-Match: (\S+)/i.exec(part)[1], body: JSON.parse(/\r\n\r\n(\{.*\})\r\n--changeset_/s.exec(part)[1]), ids: idsIn(part) };
}

test('the inverse: a revert after a settled stop writes exactly what the uninterrupted SDK\'s revert writes - the one changed column, with the token the write answered', async () => {
  const whole = await twoColumnRevert(false);
  assert.deepEqual(Object.keys(whole.body), ['contoso_note'], 'the SDK puts back only the column the fix changed');
  const settled = await twoColumnRevert(true);
  assert.deepEqual(settled.body, whole.body);
  assert.equal(settled.ifMatch, whole.ifMatch, 'the same token: both runs read the same rows in the same order');
});

// --- the plan a send carried ---------------------------------------------------------------------------------------------------------------

test('the source: a later result left without its entry does not stop a resume that names an earlier one - it is taken, nothing sent', async () => {
  // Apply: row 0 written, row 1 unknown (502), rows 2 and 3 not attempted. Resume (send 003, from result 002's remaining): rows 2, 3.
  const s = await stopped({ rows: 4, batches: [null, BAD_GATEWAY], keepResult: true });
  // The apply's result entry was removed (`stopped`): the resume takes its result first, then sends 003 and records 004.
  const first = await placesSent(s, () => resume(s));
  assert.deepEqual(first.sent, [2, 3]);
  fs.rmSync(path.join(s.folder, 'journal-004-resume-result.json'));
  const header = journalLines(s.folder, 'batches-003-resume.jsonl')[0];
  assert.deepEqual(header.source, { file: 'result-002-apply.json', member: 'remaining' });
  const { sent, result } = await placesSent(s, () => resume(s));
  assert.deepEqual(sent, []);
  assert.equal(result.nothingRemaining, true);
  assert.equal(readJsonFile(path.join(s.folder, 'journal-004-resume-result.json')).reconciled.from, 'result-004-resume.json');
});
