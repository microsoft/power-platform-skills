'use strict';
// The FORMAT of a data fix's batch journal (`batches-NNN-<phase>.jsonl`, written by data/fix-batch-log.js over the SDK's per-batch seam)
// and the ONE reader of it. What a reader of this file decides is whether a row may be sent again, so it gives that permission only on
// positive evidence: a row is "not attempted" only when the journal shows no batch was opened for it, or when the SDK's own outcome for its
// batch said so - in a journal whose header binds it to the exact send (sequence, phase, plan, row count, time) and to the plan that send
// carried (its `source`: the plan file, or the result whose `remaining` or `revert` it was). Anything this build cannot account for is
// refused (DATA_FIX_JOURNAL_UNREADABLE) in fixed words: no value read from the file is ever put in an error, since what the file holds
// is the maker's private data and an error is printed.
//
// The file, a line each, every line written whole and flushed before the run went on:
//   {"kind":"dataFixBatchLog","version":1,"seq":1,"phase":"apply","planId":"<guid>","rows":3,"source":{"file":"plan.json","member":"plan"},"at":"<iso>"}
//   {"event":"intent","index":0,"ids":["<guid>"],"bytes":628,"digest":"<sha256>"}                       before batch 0 was sent
//   {"event":"outcome","index":0,"outcome":"done","httpStatus":200,"ids":["<guid>"],"rows":[{"id":"<guid>","status":"applied",...}]}
//   {"event":"outcome","index":1,"outcome":"refused","sent":false,"ids":[...],"rows":[...]}               a batch the SDK never sent
// A last line with no line end is a record the stop cut short, so it was never written: for an intent, the batch it would have opened
// was never sent (the SDK sends a batch only once its intent's write has returned). That is read so only once the header - a whole line
// - has been recognised: an empty file, or one whose header was cut short, is not a journal this build can read.
//
// Which rows the SDK sends next is known from the plan alone (applyDataFix in scripts/vendor/cds-maker-sdk.core.cjs, SDK commit
// c46595334094): it sends the plan's rows in order, a batch at a time, and puts a throttled batch's rows - those its outcome lists as
// notAttempted - back at the FRONT of what is left once the wait is over (`p.unshift(...N)`). So each intent must name exactly the next
// rows of that order (createCursor), every intent is followed by the outcome of the same batch before the next one opens, and an
// outcome names each row of its batch once, in the batch's order, with a status the SDK gives. Its digest is recomputed from the plan's
// rows, so an intent says which writes - values, tokens - its batch carried, not only which rows.
const { DataFixRunnerError, canonical, PLAN_SOURCE } = require('./fix-outcomes.js');
const { sha256 } = require('../support/hash.js');

const digestOf = (value) => sha256(canonical(value));

const BATCH_LOG_VERSION = 1;
const BATCH_LOG_KIND = 'dataFixBatchLog';
const HEADER_KEYS = ['kind', 'version', 'seq', 'phase', 'planId', 'rows', 'source', 'at'];
const INTENT_KEYS = ['event', 'index', 'ids', 'bytes', 'digest'];
const OUTCOME_KEYS = ['event', 'index', 'outcome', 'ids', 'rows'];
const OUTCOME_OPTIONAL = ['httpStatus', 'sent'];
// The SDK's batch outcomes (ApplyDataFixBatchOutcome in scripts/vendor/cds-maker-sdk.d.ts) and its largest batch (batchSize 1..1000).
const BATCH_OUTCOMES = ['done', 'refused', 'unknown'];
const MAX_BATCH_ROWS = 1000;
// The plan a send carried, by phase: an apply sends the recorded plan; a resume, the latest forward result's `remaining`; a revert, a
// forward result's `revert` or a revert result's `remaining`.
const SOURCE_MEMBERS = Object.freeze({ apply: ['plan'], resume: ['remaining'], revert: ['revert', 'remaining'] });

// A row's state as the journal leaves it, one byte a row (createLogReader): NONE (no batch was opened for it), NOTATT (its batch's outcome
// listed it as not attempted - the SDK's own word that it was not sent), OPENED (its batch was opened and has no outcome: it may have been
// sent), FINAL (its batch's outcome gave it an outcome the SDK sent it for), FINAL_PROV (a FINAL row the SDK holds as failed only until
// its end-of-run read: fix-batch-settle.js says which). HAS_INVERSE is a flag fix-batch-settle.js sets on a row whose write has an inverse.
const NONE = 0;
const NOTATT = 1;
const OPENED = 2;
const FINAL = 3;
const FINAL_PROV = 4;
const STATE = 7;
const HAS_INVERSE = 8;
// The most throttle waits the SDK takes in one run (DTe in scripts/vendor/cds-maker-sdk.core.cjs: its count of waits is never reset).
const MAX_WAITS = 10;
const VERIFICATIONS = ['asPlanned', 'notAsPlanned', 'unverified'];

// A row the SDK answered as failed because the row was not found (a 400 with 0x80040216, a 404 with 0x80040217) is only PROVISIONALLY
// failed: at the end of a run the SDK reads such rows again and calls one that is not there `gone`, and keeps one it cannot read as
// failed with `diagnostic: 'absenceNotConfirmed'` (applyDataFix in scripts/vendor/cds-maker-sdk.core.cjs, SDK commit c46595334094).
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/web-service-error-codes
const NOT_FOUND = Object.freeze({ 400: '0x80040216', 404: '0x80040217' });
const provisional = (row) => row.status === 'failed' && typeof row.code === 'string' && Object.prototype.hasOwnProperty.call(NOT_FOUND, row.httpStatus) && row.code.toLowerCase() === NOT_FOUND[row.httpStatus];

const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
// A record as JSON.parse makes one: a plain object. Its fields are read only when they are its OWN (exactKeys), so nothing a prototype
// carries can stand in for a field the line does not have.
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const exactKeys = (record, required, optional = []) => required.every((key) => own(record, key)) && Object.keys(record).every((key) => required.includes(key) || optional.includes(key));
const isCount = (value, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(value) && value >= 0 && value <= max;

const unreadableLog = (name, why) => new DataFixRunnerError('DATA_FIX_JOURNAL_UNREADABLE', `The batch journal ${name} cannot be read by this build (${why}); nothing was sent. Plan again.`);

// What each of a plan's rows writes, held for a send in place of the plan (the SDK copies the plan it is handed, so holding the plan
// itself would keep a second copy of every row for the length of the send): each row's id, and the digest of its write - the row, the
// token its PATCH is conditional on (If-Match), the values it writes and the precision a decimal is written at - as its 32 bytes, in one
// Uint8Array. A typed array's bytes are kept outside the JavaScript heap, so a 50,000-row send holds 1.6 MB there and no string a row: a
// string of 64 hex digits a row (3.2 MB, and an array of 50,000 strings while it was built) cost a 50,000-row apply 4 MiB more of the
// heap limit than the build before the journal. `target` is the digest of what every write of the plan goes through: its environment,
// table and columns. Never throws: a plan the SDK will refuse is still handed to the SDK, which refuses it as it always did.
function writesOf(plan) {
  const rows = plan && Array.isArray(plan.rows) ? plan.rows : [];
  const ids = new Array(rows.length);
  const digests = new Uint8Array(rows.length * 32);
  rows.forEach((row, i) => {
    ids[i] = rowOf(row).id;
    const hex = rowWriteHex(row);
    for (let b = 0; b < 32; b += 1) digests[i * 32 + b] = parseInt(hex.slice(b * 2, b * 2 + 2), 16);
  });
  return { target: targetOf(plan), ids, digests };
}
const rowOf = (row) => (row !== null && typeof row === 'object' ? row : {});
// What one row writes: the row, the token its PATCH is conditional on (If-Match), the values it writes and the precision a decimal is
// written at. A reader recomputes it from the plan's row as it reads each intent, rather than holding it for every row.
const rowWriteHex = (row) => {
  const r = rowOf(row);
  return sha256(canonical({ id: r.id, etag: r.etag, after: r.after, numericPrecision: r.numericPrecision }));
};
const targetOf = (plan) => (plan && typeof plan === 'object' ? digestOf({ planId: plan.planId, instanceUrl: plan.instanceUrl, table: plan.table, columns: plan.columns }) : digestOf(null));
// A row's write digest, as the 64 lower-case hex digits sha256 gave.
function rowDigest(digests, position) {
  let hex = '';
  for (let b = position * 32; b < (position + 1) * 32; b += 1) hex += (digests[b] < 16 ? '0' : '') + digests[b].toString(16);
  return hex;
}
const batchDigestOf = (target, index, bytes, rows) => digestOf({ target, index, bytes, rows });
const batchDigest = (writes, index, bytes, positions) => batchDigestOf(writes.target, index, bytes, positions.map((p) => rowDigest(writes.digests, p)));

// The order the SDK sends a plan's `count` rows in (`idAt(position)` is a row's id): `take(ids)` answers the plan positions of a batch's
// ids when they are the rows it sends next (and moves past them), or null; `retry(positions)` puts a batch's not-attempted rows back at
// the front, as the SDK does after a wait. It holds no row: only the next position and the rows waiting to be sent again (one batch's).
function createCursor(count, idAt) {
  let next = 0;
  let queue = [];
  return {
    take(batch) {
      if (!Array.isArray(batch) || batch.length === 0 || batch.length > MAX_BATCH_ROWS) return null;
      const waiting = queue.slice();
      let at = next;
      const positions = [];
      for (const id of batch) {
        const position = waiting.length ? waiting.shift() : at++;
        if (typeof id !== 'string' || position >= count || idAt(position) !== id) return null;
        positions.push(position);
      }
      queue = waiting;
      next = at;
      return positions;
    },
    retry(positions) {
      if (positions.length) queue = [...positions, ...queue];
    },
  };
}

// ---- The SDK's batch outcomes, a closed table. What applyDataFix hands afterBatch for a batch (pJ, ETe, KTe, zTe, dJ, A_ and RTe in
// scripts/vendor/cds-maker-sdk.core.cjs, SDK commit c46595334094) is four facts: the transport outcome, its HTTP status, each row's
// disposition and each row's shape. A row's shape is its keys IN THE SDK's ORDER (RTe copies a row key by key, dropping an httpStatus that
// is not a non-zero number), so a row says which of the SDK's paths made it:
//   notAttempted     { id, status }                                         a row the SDK did not send (its default in afterBatch)
//   applied          { id, status, verification: 'unverified', revertible: false, diagnostic }      a 2xx the SDK could not read back
//                    { id, status, verification, revertible, etag, stored }  a 2xx read back: `stored` holds the plan row's `after` columns
//   conflict         { id, httpStatus: 412, code?, message?, status }       the row's own answer (KTe)
//   failed           { id, httpStatus: 400..499 but 412, code?, message?, status }
//   unknownAnswered  { id, httpStatus?, code?, message?, status }           the row's own answer, a status outside 200..499 (KTe)
//   unknown          { id, status } or { id, status, httpStatus }           no answer for the row (dJ), or one the SDK could not read (A_)
// Each cell below is a combination the SDK emits; every combination not listed is refused (DATA_FIX_JOURNAL_UNREADABLE) before anything
// is published or sent. The SDK also writes outcomes not listed here - a row answered 3xx inside a $batch, a $batch answered with a
// status above 599 - and recovery from those is deferred to the same refusal (data-fix-batch-journal-deferred.test.js). `next` is
// what may follow the batch: 'stop' (no batch opens after it), 'on', or 'directOn' (on only in the SDK's direct mode, which sends a row
// at a time); a cell that goes on and leaves rows not attempted is a throttle: those rows are sent again, first, after a wait. `mode`
// is the kind of send that writes it: 'batch' ($batch), 'direct' (a PATCH a row) or 'any'. `stops` are the SDK's stop codes when the
// run ended right after a cell that stops ([code, httpStatus: 'same' as the batch's, or absent]).
const DIRECT_REFUSALS = [401, 403, 429];
// The statuses of an answer that names no outcome of the row it answers: the SDK writes the row `unknown` with them. A 408, and a 429 that is not the service
// protection's (that one is waited out, or leaves its rows not attempted), are among them: the write may have run. An SDK that takes such a 429 for a refusal writes `failed`.
const leavesUnknown = (status) => status < 200 || status > 499 || status === 408 || status === 429;
const isStatus = (value) => Number.isSafeInteger(value) && value >= 100 && value <= 599;
const absent = (status) => status === undefined;
const rowsAll = (shape) => (b) => b.shapes.every((s, i) => s === shape && b.rowStatus[i] === (shape === 'unknown' ? b.status : undefined));
const rowAlone = (shape) => (b) => b.shapes.length === 1 && b.shapes[0] === shape && b.rowStatus[0] === b.status;
const OUTCOME_TABLE = Object.freeze([
  // The SDK could not build the batch, or a caller's own beforeBatch refused it (fix-outcomes.js withBatchJournal, fix-batch-log.js batchJournal's refuse).
  { cell: 'not sent, refused before dispatch', outcome: 'refused', sent: false, status: absent, rows: rowsAll('notAttempted'), mode: 'any', next: 'stop', stops: [['DATA_FIX_REQUEST_NOT_SENT'], ['SDK_OPERATION_STOPPED'], ['CONNECTION_DISPOSED'], ['COLLECTION_READ_LIMIT_EXCEEDED'], ['DATA_FIX_HOST_CALLBACK_FAILED']] },
  { cell: 'not sent, the request could not be made', outcome: 'refused', status: absent, rows: rowsAll('notAttempted'), mode: 'any', next: 'stop', stops: [['DATA_FIX_REQUEST_NOT_SENT'], ['SDK_OPERATION_STOPPED'], ['CONNECTION_DISPOSED'], ['COLLECTION_READ_LIMIT_EXCEEDED']] },
  { cell: 'access refused for the whole batch', outcome: 'refused', status: (s) => s === 401 || s === 403, rows: rowsAll('notAttempted'), mode: 'batch', next: 'stop', stops: [['DATA_FIX_ACCESS_REFUSED', 'same']] },
  { cell: 'throttled', outcome: 'refused', status: (s) => s === 429, rows: rowsAll('notAttempted'), mode: 'any', next: 'on' },
  { cell: 'one row refused, sent alone', outcome: 'refused', status: (s) => DIRECT_REFUSALS.includes(s), rows: rowAlone('failed'), mode: 'direct', next: 'on' },
  { cell: 'answered row by row', outcome: 'done', status: absent, rows: (b) => b.shapes.every((s, i) => ['applied', 'conflict', 'failed', 'unknownAnswered', 'notAttempted'].includes(s) || (s === 'unknown' && b.rowStatus[i] === undefined)), mode: 'batch', next: 'on' },
  { cell: 'one row written, sent alone', outcome: 'done', status: (s) => s >= 200 && s <= 299, rows: (b) => b.shapes.length === 1 && b.shapes[0] === 'applied', mode: 'direct', next: 'on' },
  { cell: 'one row in conflict, sent alone', outcome: 'done', status: (s) => s === 412, rows: rowAlone('conflict'), mode: 'direct', next: 'on' },
  { cell: 'one row failed, sent alone', outcome: 'done', status: (s) => s >= 400 && s <= 499 && s !== 412 && !DIRECT_REFUSALS.includes(s), rows: rowAlone('failed'), mode: 'direct', next: 'on' },
  // No readable answer (dJ), or a row's answer the SDK could not read (A_): every row unknown with the batch's status. One row with no
  // status may also be a row's own answer with no readable status, sent alone - which goes on.
  { cell: 'no readable answer', outcome: 'unknown', status: (s) => absent(s) || isStatus(s), rows: rowsAll('unknown'), mode: 'any', next: (b) => (b.shapes.length === 1 && absent(b.status) ? 'directOn' : 'stop'), stops: [['DATA_FIX_REQUEST_UNKNOWN_OUTCOME', 'same']] },
  { cell: 'one row answered without a readable outcome, sent alone', outcome: 'unknown', status: (s) => absent(s) || leavesUnknown(s), rows: rowAlone('unknownAnswered'), mode: 'direct', next: 'on' },
].map((c) => Object.freeze(c)));

const APPLIED_DIAGNOSTICS = ['echoMissing', 'echoIdentityMismatch', 'echoFieldMissing', 'echoValueUnsafe', 'echoTokenMissing'];
const textOrAbsent = (row, key) => !own(row, key) || typeof row[key] === 'string';
// A row's shape (above), or null for a row no path of the SDK makes. `after` is the plan row's `after`: a read-back row stores its columns.
function rowShape(row, after) {
  if (!isRecord(row)) return null;
  const keys = Object.keys(row).join(',');
  const status = row.httpStatus;
  const answered = keys === ['id', ...['httpStatus', 'code', 'message'].filter((k) => own(row, k)), 'status'].join(',')
    && textOrAbsent(row, 'code') && textOrAbsent(row, 'message') && (!own(row, 'httpStatus') || isStatus(status));
  switch (row.status) {
    case 'notAttempted':
      return keys === 'id,status' ? 'notAttempted' : null;
    case 'applied':
      if (keys === 'id,status,verification,revertible,diagnostic') return row.verification === 'unverified' && row.revertible === false && APPLIED_DIAGNOSTICS.includes(row.diagnostic) ? 'applied' : null;
      return keys === 'id,status,verification,revertible,etag,stored' && (row.verification === 'asPlanned' || row.verification === 'notAsPlanned')
        && typeof row.revertible === 'boolean' && typeof row.etag === 'string' && row.etag !== '' && !/[\u0000-\u001F\u007F]/.test(row.etag)
        && isRecord(row.stored) && isRecord(after) && Object.keys(row.stored).join('\n') === Object.keys(after).join('\n') ? 'applied' : null;
    case 'conflict':
      return answered && status === 412 ? 'conflict' : null;
    case 'failed':
      return answered && isStatus(status) && status >= 400 && status <= 499 && status !== 412 ? 'failed' : null;
    case 'unknown':
      if (keys === 'id,status' || (keys === 'id,status,httpStatus' && isStatus(status))) return 'unknown';
      return answered && (!own(row, 'httpStatus') || leavesUnknown(status)) ? 'unknownAnswered' : null;
    default:
      return null;
  }
}

// The cell of OUTCOME_TABLE an outcome record is, or null. `afterOf(i)` is the plan row's `after` for the batch's i-th row. The record's
// framing (its keys, index and ids) is the reader's to check first.
function classifyOutcome(record, afterOf) {
  if (!BATCH_OUTCOMES.includes(record.outcome) || !Array.isArray(record.rows)) return null;
  if (own(record, 'sent') && record.sent !== false) return null;
  const status = own(record, 'httpStatus') ? record.httpStatus : undefined;
  if (!absent(status) && !isStatus(status)) return null;
  const shapes = record.rows.map((row, i) => rowShape(row, afterOf(i)));
  if (shapes.length === 0 || shapes.includes(null)) return null;
  const batch = { status, shapes, rowStatus: record.rows.map((row) => (own(row, 'httpStatus') ? row.httpStatus : undefined)) };
  const cell = OUTCOME_TABLE.find((c) => c.outcome === record.outcome && own(record, 'sent') === own(c, 'sent') && c.status(status) && c.rows(batch));
  if (!cell) return null;
  const next = typeof cell.next === 'function' ? cell.next(batch) : cell.next;
  return { cell, next, status, retry: next !== 'stop' && shapes.includes('notAttempted'), bareUnknown: shapes.some((s, i) => s === 'unknown' && absent(batch.rowStatus[i])) };
}

// The SDK's stop codes and their messages (vTe in scripts/vendor/cds-maker-sdk.core.cjs): a result's `stoppedBy` is { code, httpStatus?,
// message } with the message of its code, word for word.
const STOP_MESSAGES = Object.freeze({
  DATA_FIX_REQUEST_UNKNOWN_OUTCOME: 'A request ended without a readable answer, so whether its rows were written is unknown; the rest was not sent. Plan again: rows that did apply read back at their target values.',
  DATA_FIX_ACCESS_REFUSED: 'The service refused the request before running it (authentication or authorization); the rest was not sent. Restore access and apply `remaining`.',
  DATA_FIX_THROTTLE_BUDGET_EXHAUSTED: 'Service protection kept refusing the requests and the next wait would exceed the throttle budget; the rest was not sent. Apply `remaining` later.',
  DATA_FIX_THROTTLE_WAIT_FAILED: 'The wait before retrying the throttled rows failed. The apply issued no further write requests.',
  DATA_FIX_REQUEST_NOT_SENT: 'A request could not be built, so it and the rest were not sent.',
  SDK_OPERATION_STOPPED: 'Stopped by the host: the rest was not sent. Apply `remaining` on a new connection.',
  CONNECTION_DISPOSED: 'The connection was disposed: the rest was not sent. Apply `remaining` on a new connection.',
  COLLECTION_READ_LIMIT_EXCEEDED: 'The answer to the next request would exceed the configured collection limit, so it and the rest were not sent. Apply `remaining` with a smaller `batchSize`.',
  DATA_FIX_HOST_CALLBACK_FAILED: 'The apply issued no further write requests.',
});

// How a run whose journal is `log` (createLogReader's finish) can have ended, as the SDK ends one (PJ): each { code, status, waits } is
// a stop it can give (`code` null: none, the run done) with its httpStatus ('none': absent, 'any': absent or any, or that number) and
// the waits it had taken. `pending` is the rows the journal leaves not attempted. The ONE source of the waits a settled send may report
// and of the stop a result written whole before the stop may claim (fix-batch-settle.js).
//   no batch opened  - none: the SDK writes no result before the first write is on its way.
//   a batch open     - its outcome's record was not written: the SDK's own stop, unknown (any status), or the record's failed write.
//   after a stop     - the cell's own stops; DATA_FIX_HOST_CALLBACK_FAILED after a refused, unsent batch only when a batch before it
//                      was sent (before that, the SDK throws instead of writing a result).
//   after an outcome the run went on from - a failed record (this batch's, or the next batch's intent: after a wait, if it was a throttle);
//                      unknown with no status when a row was not readable; and, after a throttle, the budget spent, or, below the most
//                      waits, the wait's own failure or stop; with nothing pending, no stop at all.
const HOST = 'DATA_FIX_HOST_CALLBACK_FAILED';
const UNKNOWN = 'DATA_FIX_REQUEST_UNKNOWN_OUTCOME';
function runEnds(log, pending) {
  const { end, waits } = log;
  const ends = [];
  const add = (code, status, w = waits) => ends.push({ code, status, waits: w });
  if (end === null) return ends;
  if (end === 'open') {
    add(HOST, 'none');
    add(UNKNOWN, 'any');
    return ends;
  }
  if (end.next === 'stop') {
    for (const [code, same] of end.cell.stops) if (code !== HOST || end.index > 0) add(code, same && !absent(end.status) ? end.status : 'none');
    return ends;
  }
  add(HOST, 'none');
  if (end.bareUnknown) add(UNKNOWN, 'none');
  if (end.retry) {
    add('DATA_FIX_THROTTLE_BUDGET_EXHAUSTED', 'none');
    if (waits < MAX_WAITS) {
      add(HOST, 'none', waits + 1);
      for (const code of ['DATA_FIX_THROTTLE_WAIT_FAILED', 'SDK_OPERATION_STOPPED', 'CONNECTION_DISPOSED']) add(code, 'none');
    }
  } else if (pending === 0) {
    add(null, 'none');
  }
  return ends;
}
// The waits a run can have taken (runEnds), smallest first.
const waitsOf = (ends, waits) => (ends.length ? [...new Set(ends.map((e) => e.waits))].sort((a, b) => a - b) : [waits]);
// The one reader. `send` is what the send entry recorded ({ seq, phase, planId, rows, at }); `planOf(source)` answers the plan a header's
// source names (data/fix-batch-log.js resolves and checks it against the journal), or null. Feed it the file's whole lines, in order
// (`line`); `finish()` answers what they proved, or throws. A line that cannot be accounted for throws at once, so a caller streaming the
// file stops there.
//
// What it keeps is the plan the send carried and, a row, its state (one byte) and where its outcome is in the file (the line, four bytes,
// and its place in that line's rows, two): fix-batch-settle.js reads a row's outcome again from the file when it needs it, so no batch
// is kept once its line is read. With `keepDigests` (a result was written whole before the stop, and is to be checked against the
// journal) it keeps the digest of each outcome as well, 32 bytes a row, in one typed array. onFinal(position, row) sees each row's outcome
// once, as its line is read (fix-batch-settle.js counts it and tells whether it has an inverse: HAS_INVERSE when it answers true).
//
// Each outcome must be a cell of OUTCOME_TABLE (classifyOutcome): anything else is refused. That table is the one source of the permission to
// send a row again - a row is NOTATT only as a row of a listed cell - and of what may follow the batch. Across the file, besides: no batch
// opens after a stop; at most MAX_WAITS waits; and a run never holds both a record only the SDK's direct mode writes and one only its
// batch mode writes (a batch of several rows is the batch mode's).
function createLogReader({ name, send, planOf, keepDigests = false, onFinal = null }) {
  let header = null;
  let plan = null;
  let target = null;
  let cursor = null;
  let state = null;
  let lineOf = null;
  let slotOf = null;
  let digests = null;
  let lineNo = -1;
  let expected = 0;
  let open = null;
  let waits = 0;
  // The last outcome's cell of OUTCOME_TABLE, as classifyOutcome answered it (and the batch's index), or null before the first.
  let last = null;
  // The kinds of send ('batch', 'direct') the records show: one run is of one kind.
  const modes = new Set();
  const refuse = (why) => { throw unreadableLog(name, why); };

  function readHeader(record) {
    if (!isRecord(record) || !own(record, 'kind') || record.kind !== BATCH_LOG_KIND) refuse('it is not a batch journal');
    if (!own(record, 'version')) refuse('its header names no version');
    if (record.version !== BATCH_LOG_VERSION) refuse(isCount(record.version, 999999) ? `version ${record.version}` : 'its version is not one this build reads');
    if (!exactKeys(record, HEADER_KEYS)) refuse('its header is not the header of this version');
    const { seq, phase, planId, rows, source, at } = record;
    if (!isCount(seq) || seq !== send.seq || !own(SOURCE_MEMBERS, phase) || phase !== send.phase) refuse('it is not this send\'s');
    if (typeof planId !== 'string' || planId !== send.planId || !isCount(rows) || rows !== send.rows || typeof at !== 'string' || at !== send.at) refuse('it is not this send\'s');
    if (!isRecord(source) || !exactKeys(source, ['file', 'member']) || typeof source.file !== 'string' || !SOURCE_MEMBERS[phase].includes(source.member)) refuse('it names no plan this send could have carried');
    plan = planOf(source);
    if (!plan || typeof plan !== 'object' || !Array.isArray(plan.rows) || plan.planId !== planId || plan.rows.length !== rows) refuse('it names no plan this send could have carried');
    const count = plan.rows.length;
    target = targetOf(plan);
    cursor = createCursor(count, (position) => rowOf(plan.rows[position]).id);
    state = new Uint8Array(count);
    lineOf = new Uint32Array(count);
    slotOf = new Uint16Array(count);
    if (keepDigests) digests = new Uint8Array(count * 32);
    header = record;
  }

  function readIntent(record) {
    if (!exactKeys(record, INTENT_KEYS)) refuse('an intent is not an intent of this version');
    if (open) refuse('a batch opens before the last one has its outcome');
    if (last && last.next === 'stop') refuse('a batch opens after the run stopped');
    if (record.index !== expected) refuse('a batch opens out of order');
    if (!isCount(record.bytes)) refuse('an intent gives no size');
    const positions = cursor.take(record.ids);
    if (!positions) refuse('an intent names rows the plan does not send next');
    if (typeof record.digest !== 'string' || record.digest !== batchDigestOf(target, record.index, record.bytes, positions.map((p) => rowWriteHex(plan.rows[p])))) refuse('an intent does not match the plan\'s writes');
    if (last && last.next === 'directOn') modes.add('direct');
    if (positions.length > 1) modes.add('batch');
    if (modes.size > 1) refuse('its batches are not those of one kind of send');
    // The SDK opens a batch after a throttle wait only once the wait is over: an intent after an outcome that left rows to retry is a wait taken.
    if (last && last.retry) waits += 1;
    if (waits > MAX_WAITS) refuse('it shows more throttle waits than the SDK takes');
    last = null;
    for (const position of positions) state[position] = OPENED;
    open = { index: record.index, ids: record.ids, positions };
    expected += 1;
  }

  function readOutcome(record) {
    if (!exactKeys(record, OUTCOME_KEYS, OUTCOME_OPTIONAL)) refuse('an outcome is not an outcome of this version');
    if (!open || record.index !== open.index) refuse('an outcome is not the open batch\'s');
    const { ids, rows } = record;
    if (!Array.isArray(ids) || ids.length !== open.ids.length || !ids.every((id, i) => id === open.ids[i])) refuse('an outcome is not the open batch\'s');
    if (!Array.isArray(rows) || rows.length !== ids.length || !rows.every((row, i) => isRecord(row) && own(row, 'id') && row.id === ids[i])) refuse('an outcome does not give every row of its batch');
    const sorted = classifyOutcome(record, (i) => rowOf(plan.rows[open.positions[i]]).after);
    if (!sorted) refuse('an outcome is not supported by this build');
    if (sorted.cell.mode !== 'any') modes.add(sorted.cell.mode);
    if (modes.size > 1) refuse('its batches are not those of one kind of send');
    const again = [];
    rows.forEach((row, i) => {
      const position = open.positions[i];
      if (row.status === 'notAttempted') {
        state[position] = NOTATT;
        again.push(position);
        return;
      }
      state[position] = provisional(row) ? FINAL_PROV : FINAL;
      if (onFinal && onFinal(position, row)) state[position] |= HAS_INVERSE;
      lineOf[position] = lineNo;
      slotOf[position] = i;
      if (digests) digests.set(hexBytes(sha256(JSON.stringify(row))), position * 32);
    });
    if (sorted.next !== 'stop') cursor.retry(again);
    last = { index: open.index, ...sorted };
    open = null;
  }
  return {
    line(text) {
      lineNo += 1;
      let record;
      try {
        record = JSON.parse(text);
      } catch {
        refuse(header ? 'a line is not JSON' : 'it is not a batch journal');
      }
      if (!header) return readHeader(record);
      if (!isRecord(record) || !own(record, 'event')) refuse('a record is neither an intent nor an outcome');
      if (record.event === 'intent') return readIntent(record);
      if (record.event === 'outcome') return readOutcome(record);
      return refuse('a record is neither an intent nor an outcome');
    },
    // What the journal proves: the plan, each row's state and where its outcome is, the waits it shows, and how it ends (`end`: null when
    // no batch was opened, 'open' when the last batch has no outcome, else the last outcome's cell) - runEnds says from it how the run
    // can have ended.
    finish() {
      if (!header) refuse('it has no whole header');
      return { plan, source: header.source, state, lineOf, slotOf, digests, waits, end: open ? 'open' : last, lines: lineNo + 1 };
    },
  };
}

const hexBytes = (hex) => {
  const bytes = new Uint8Array(32);
  for (let b = 0; b < 32; b += 1) bytes[b] = parseInt(hex.slice(b * 2, b * 2 + 2), 16);
  return bytes;
};
// The header's source, read alone (a revert send's, to tell which pending revert plan it sent): the same checks as createLogReader's
// header up to the source, or null when the line is not a header this build reads.
function headerSource(text, send) {
  let record;
  try {
    record = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(record) || !exactKeys(record, HEADER_KEYS) || record.kind !== BATCH_LOG_KIND || record.version !== BATCH_LOG_VERSION) return null;
  if (record.seq !== send.seq || record.phase !== send.phase || record.planId !== send.planId || record.rows !== send.rows || record.at !== send.at) return null;
  const { source } = record;
  if (!isRecord(source) || !exactKeys(source, ['file', 'member']) || typeof source.file !== 'string' || !SOURCE_MEMBERS[send.phase].includes(source.member)) return null;
  return { file: source.file, member: source.member };
}

module.exports = { BATCH_LOG_VERSION, BATCH_LOG_KIND, PLAN_SOURCE, NONE, NOTATT, OPENED, FINAL, FINAL_PROV, STATE, HAS_INVERSE, VERIFICATIONS, MAX_WAITS, OUTCOME_TABLE, STOP_MESSAGES, rowShape, classifyOutcome, runEnds, waitsOf, isStatus, isRecord, exactKeys, own, unreadableLog, hexBytes, writesOf, batchDigest, createCursor, createLogReader, headerSource };
