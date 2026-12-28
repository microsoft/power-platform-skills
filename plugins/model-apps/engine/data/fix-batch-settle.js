'use strict';
// What a data fix's batch journal proves about a send its process did not live to record a result for, and the ONE place that decides it
// (reconcileSend): which rows were written, which may be sent again and which may be reverted. data/fix-batch-reader.js reads the
// journal (its framing, the plan it names, its closed list of the SDK's outcomes); this decides from what it read. A result the SDK wrote
// whole before the stop (an "orphan": a result file with no journal entry for it) is never permission on its own: it is a set of claims,
// each checked against the journal, and taken only when every one agrees. Nothing here reads the clock, but for the result entry's time,
// or draws a random value, so the same journal settles the same way every time it is read.
//
// Memory: a settled result names every row of its plan (for 50,000 rows its text is tens of MB), so nothing here holds it whole. The
// journal is read in passes (createLogReader keeps, a row, its state, where its outcome is and - only when an orphan is to be checked - a
// digest: at most 39 bytes, in typed arrays); the result is written a block of rows at a time, each block's outcomes read again from the
// journal; an orphan is read a line at a time, each value checked as it is read and then let go of.
const { sha256 } = require('../support/hash.js');
const { ROW_STATUSES, DataFixRunnerError, canonical, pad, resultSummary, zeroVerification } = require('./fix-outcomes.js');
const { NONE, NOTATT, OPENED, FINAL, FINAL_PROV, STATE, HAS_INVERSE, VERIFICATIONS, STOP_MESSAGES, runEnds, waitsOf, isStatus, isRecord, exactKeys, own, unreadableLog, hexBytes, createLogReader } = require('./fix-batch-reader.js');
const { createJsonLines, indented } = require('./fix-result-lines.js');

// The id a settled plan carries: a version-4-shaped GUID derived from the sent plan, the send and the plan's role, so a second reading of
// the same journal names it alike (the SDK draws its own; nothing random is available to the engine). `remaining` keeps the form it had.
function derivedPlanId(planId, seq, role) {
  const h = sha256(canonical(role === undefined ? { reconciled: String(planId).toLowerCase(), seq } : { reconciled: String(planId).toLowerCase(), seq, role }));
  const variant = ((parseInt(h[16], 16) & 3) | 8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const STOPPED = Object.freeze({ code: 'DATA_FIX_INTERRUPTED', message: 'The run stopped before its result was recorded; it was settled from its batch journal. A row whose batch was opened with no recorded outcome is unknown and is never sent again.' });
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// The time the SDK gives a revert plan (yt: Date's toISOString of its clock), or - when its clock cannot give one - the plan's own.
const ISO_TIME = /^(\d{4}|[+-]\d{6})-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const isIsoTime = (value) => typeof value === 'string' && ISO_TIME.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
// The most the SDK waits in one run, all waits together (vJ, the largest maxThrottleWaitMs it takes), and the unit of a wait: it waits a
// Retry-After's whole seconds, at least one, or five (Dh).
const MAX_WAITED_MS = 3600000;
const WAIT_UNIT_MS = 1000;
// The rows a block of the settled result holds at once (each block's outcomes read again from the journal): a block's rows are in memory,
// never the result's.
const BLOCK_ROWS = 4096;
// The rows a written part holds: each part is written as one Buffer (host/private-file-parts.js), so a part of a whole block would put a
// megabyte outside the heap at every write, and another while the last one waits to be freed.
const PART_ROWS = 256;

// ---- The SDK's comparison of the value a column holds after a write with the row's before-image (_g in
// scripts/vendor/cds-maker-sdk.core.cjs, SDK commit c46595334094), ported exactly: an inverse leaves out a column the write did not change
// by the column's own comparison. A column is compared by its kind and date-time behaviour as the PLAN records them (its `columns`, by
// logicalName), a decimal at the precision the row was written at.
const sortedIntegers = (value) => {
  if (value === null) return [];
  if (Array.isArray(value) && value.every((v) => Number.isInteger(v))) return [...value].sort((a, b) => a - b);
  return undefined;
};
const isLookupValue = (value) => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 2 && typeof value.table === 'string' && typeof value.id === 'string';
// The largest magnitude a decimal written at a precision of 0..10 places may have (the SDK's own table).
const DECIMAL_LIMITS = [1e15, 1e14, 1e13, 1e12, 1e11, 1e10, 1e9, 1e8, 1e7, 1e6, 1e5];
const fitsPrecision = (value, precision) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(precision) || precision < 0 || precision > 10) return false;
  const size = Math.abs(value);
  if (size >= DECIMAL_LIMITS[precision] || (value !== 0 && size < 1e-6)) return false;
  return Number(value.toFixed(precision)) === value;
};
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(|:\d{2}|:\d{2}\.\d{1,7})(Z|[+-]\d{2}:\d{2})$/;
const isDate = (text) => {
  const m = DATE_ONLY.exec(text);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
};
const isDateTime = (text) => isDate(text) || (DATE_TIME.test(text) && Number.isFinite(Date.parse(text)) && isDate(text.slice(0, 10)));
const secondsOf = (text) => Math.floor(Date.parse(DATE_ONLY.test(text) ? `${text}T00:00:00Z` : text) / 1000);
function sameValue(column, stored, before, precision) {
  switch (column.kind) {
    case 'multiSelect': {
      const a = sortedIntegers(stored);
      const b = sortedIntegers(before);
      return a !== undefined && b !== undefined && a.length === b.length && a.every((v, i) => v === b[i]);
    }
    case 'lookup':
      if (stored === null || before === null) return stored === null && before === null;
      return isLookupValue(stored) && isLookupValue(before) && stored.table === before.table && stored.id.toLowerCase() === before.id.toLowerCase();
    case 'decimal':
    case 'double':
    case 'money':
      if (stored === null || before === null) return stored === null && before === null;
      return precision !== undefined && fitsPrecision(stored, precision) && fitsPrecision(before, precision) && stored.toFixed(precision) === before.toFixed(precision);
    case 'dateTime':
      if (stored === null || before === null) return stored === null && before === null;
      if (typeof stored !== 'string' || typeof before !== 'string') return false;
      if (column.dateTimeBehavior === 'DateOnly') return stored === before;
      if (column.dateTimeBehavior === 'UserLocal' || column.dateTimeBehavior === 'TimeZoneIndependent') return isDateTime(stored) && isDateTime(before) && secondsOf(stored) === secondsOf(before);
      return false;
    default:
      return stored === before;
  }
}

const pick = (value, keys) => Object.fromEntries(keys.map((key) => [key, value[key]]));
// The inverse of an applied row, as the SDK builds it (gJ): only for a row the SDK marked revertible, with the value it holds after the
// write (`stored`, read back in the same request) and the token that write produced (`etag`). It writes the plan's `before` back to each
// column the write changed - by sameValue, so never a column the service kept at its old value - conditional on that token; a row whose
// write changed no column still has one (the SDK keeps it). Null when the row has none. `refuse` is called for a row whose inverse
// cannot be built as the SDK would (a column the plan does not describe).
function inverseOf(row, outcome, columns, refuse) {
  if (outcome.status !== 'applied' || !outcome.revertible || !outcome.stored || !outcome.etag) return null;
  if (!isRecord(row) || !isRecord(row.after) || !isRecord(row.before) || (row.numericPrecision !== undefined && !isRecord(row.numericPrecision))) refuse();
  const { stored } = outcome;
  const changed = Object.keys(row.after).filter((key) => {
    const column = columns.get(key);
    if (!isRecord(column)) refuse();
    return !sameValue(column, stored[key], row.before[key], row.numericPrecision ? row.numericPrecision[key] : undefined);
  });
  const precision = row.numericPrecision ? pick(row.numericPrecision, changed.filter((key) => key in row.numericPrecision)) : {};
  return { id: row.id, etag: outcome.etag, name: row.name, ...(Object.keys(precision).length > 0 ? { numericPrecision: precision } : {}), before: pick(stored, changed), after: pick(row.before, changed) };
}

// The SDK's plan of some of a plan's rows (its `remaining` and `revert`: mJ), without its rows: the plan's own members in their order,
// the columns those rows write, and the extra members given.
const subPlanHead = (plan, planId, columns, extra) => ({ ...plan, planId, columns: plan.columns.filter((c) => columns.has(c.logicalName)), rows: [], unchanged: [], excluded: [], missing: [], staleSinceRead: [], ...extra });
const sameBytes = (digests, position, hex) => {
  const bytes = hexBytes(hex);
  for (let b = 0; b < 32; b += 1) if (digests[position * 32 + b] !== bytes[b]) return false;
  return true;
};

// A result's `stoppedBy` as the SDK makes one (qg): { code, httpStatus?, message }, in that order, a code of the SDK's with its own words.
const isSdkStop = (stop) => isRecord(stop) && Object.keys(stop).join(',') === (own(stop, 'httpStatus') ? 'code,httpStatus,message' : 'code,message')
  && typeof stop.code === 'string' && own(STOP_MESSAGES, stop.code) && stop.message === STOP_MESSAGES[stop.code] && (!own(stop, 'httpStatus') || isStatus(stop.httpStatus));
const isWaited = (ms, waits) => Number.isSafeInteger(ms) && (waits === 0 ? ms === 0 : ms % WAIT_UNIT_MS === 0 && ms >= WAIT_UNIT_MS * waits && ms <= MAX_WAITED_MS);
// The throttle a settled result reports: the waits when every way the run can have ended took as many (runEnds), else null; how long they
// were is never in the journal. Each unknown is named in `unavailable`.
function settledThrottle(ends, waits) {
  const can = waitsOf(ends, waits);
  return can.length === 1
    ? { throttle: { waits: can[0], waitedMs: null }, unavailable: ['throttle.waitedMs'] }
    : { throttle: { waits: null, waitedMs: null }, unavailable: ['throttle.waits', 'throttle.waitedMs'] };
}

const TOP_KEYS = ['planId', 'complete', 'counts', 'verification', 'outcomes', 'remaining', 'revert', 'throttle'];
const STREAMED = new Set(['outcomes', 'remaining', 'revert', 'remaining.rows', 'revert.rows']);
const EMPTY_MEMBERS = new Set(['unchanged', 'excluded', 'missing', 'staleSinceRead']);

/**
 * The one decision owner for a send its process did not live to record a result for. Ports: the runner's `files` and `operations`, its
 * private JSON writer and its clock. reconcileSend(dir, journal, send, body, planOf) reads the send's batch journal (named in the folder's
 * listing: the caller checked) and either checks a result written whole before the stop against it, or writes the result the journal
 * proves; then it writes the result entry the run would have written, saying what it was settled from (`reconciled`). Everything is read
 * and checked before the first file is written, so a journal or result this build cannot account for leaves the folder as it was
 * (DATA_FIX_JOURNAL_UNREADABLE: nothing was sent; plan again). Nothing is ever sent from here.
 *
 * The closed table, a row (the reader's states; the "orphan" is the result written whole before the stop):
 *   NONE (no batch opened for it) or NOTATT (its batch's outcome listed it as not attempted) - notAttempted: it may be sent again (it is
 *     in `remaining`, unchanged); the orphan must say exactly { id, status: 'notAttempted' }.
 *   OPENED (its batch opened with no outcome) - unknown: it may have been written, so it is never sent again and has no inverse; the
 *     orphan must say `unknown` (with at most the status of the answer). An orphan that says anything else claims what the journal cannot
 *     show, and is refused.
 *   FINAL (the SDK's outcome for it is in the journal) - that outcome; the orphan must say it byte for byte.
 *   FINAL_PROV (failed as not found, which the SDK reads again at the end of a run) - failed, `diagnostic: 'absenceNotConfirmed'` (the
 *     read was never made); the orphan may say what that read found (`gone`, or failed with that diagnostic), otherwise the same.
 *   an inverse - only for an applied row the SDK marked revertible, with its stored values and token, built as the SDK builds it
 *     (inverseOf); the orphan's `revert` must hold exactly those, in the plan's order, and `remaining` exactly the notAttempted rows.
 * And of the run: the counts, verification and `complete` those rows give. How the run can have ended - its stop and its waits - is
 * fix-batch-reader.js runEnds's, from how the journal ends: the waits are the count when every such way took as many (a journal that ends
 * just after a throttle, below the SDK's most waits, cannot tell whether the SDK waited once more before it stopped: the count is null
 * and named in `unavailable`), and an orphan's stop and waits must be one of those ways, its stop in the SDK's own words. How long the
 * waits were is never in the journal: null, and in `unavailable` (an orphan's is a whole number of the SDK's wait units, 0 when there
 * was no wait). Each row's outcome is a cell of the reader's OUTCOME_TABLE: that table alone says which rows may be sent again.
 */
function createReconciler({ files, operations, writePrivateJson, isoNow }) {
  // The port's readLines, which hands over every line before it returns (engine/operations/data-fix.js): one that answers a promise
  // would let a decision be made on lines not yet read, so it is refused (and its rejection, if any, caught, so it is not unhandled).
  // Answers what the port answered: true when the file ended with a whole line.
  function readLines(file, name, onLine) {
    let answer;
    try {
      answer = operations.readLines(file, onLine);
    } catch (err) {
      if (err instanceof DataFixRunnerError) throw err;
      throw unreadableLog(name, 'it cannot be read');
    }
    if (answer !== null && (typeof answer === 'object' || typeof answer === 'function')) {
      let then;
      try {
        then = answer.then;
      } catch {
        then = null;
      }
      if (typeof then === 'function') {
        try {
          then.call(answer, undefined, () => {});
        } catch {
          // A thenable whose `then` throws is refused all the same.
        }
        throw unreadableLog(name, 'it was not read whole before the reader went on');
      }
    }
    return answer;
  }

  // The text of each row of plan positions [from, to) that `want` names, rendered by `render(position, outcome)` from the outcome the
  // journal gave it, by position less `from` (null elsewhere). The journal is read once, a line at a time, each row found where the reader
  // saw it (lineOf, slotOf: packed, a row): a line is parsed only when a wanted row is on it, each wanted row on it is rendered there and
  // then, and the line is let go of before the next is read - so at most ONE batch's outcome is held at a time, however many batches the
  // block's rows came in. The read stops past the last such line.
  function journalTexts({ logFile, logName, log, idAt, refuse }, from, to, want, render) {
    const texts = new Array(to - from).fill(null);
    let total = 0;
    for (let p = from; p < to; p += 1) if (want(log.state[p])) total += 1;
    if (total === 0) return texts;
    // The wanted positions in the order their lines come in the file (a row sent again after a wait is on a later line than its
    // neighbours), in a typed array: nothing is kept a line.
    const order = new Uint32Array(total);
    let k = 0;
    for (let p = from; p < to; p += 1) if (want(log.state[p])) order[k++] = p;
    order.sort((x, y) => log.lineOf[x] - log.lineOf[y] || x - y);
    const last = log.lineOf[order[total - 1]];
    let next = 0;
    let lineNo = -1;
    readLines(logFile, logName, (text) => {
      lineNo += 1;
      if (lineNo > last) return false;
      if (log.lineOf[order[next]] !== lineNo) return undefined;
      let record;
      try {
        record = JSON.parse(text);
      } catch {
        refuse();
      }
      const rows = isRecord(record) && Array.isArray(record.rows) ? record.rows : null;
      for (; next < total && log.lineOf[order[next]] === lineNo; next += 1) {
        const p = order[next];
        const row = rows ? rows[log.slotOf[p]] : undefined;
        if (!isRecord(row) || row.id !== idAt(p)) refuse();
        texts[p - from] = render(p, row);
      }
      return next < total ? undefined : false;
    });
    if (next !== total) refuse();
    return texts;
  }

  // A block's rows rendered as the parts written, PART_ROWS rows a part: `rowAt(p)` is the text of plan position p's row, or null when
  // the member has no row there. Rendered by a plain function and handed over whole, so a generator holds nothing of a block once its
  // last part is taken: a suspended generator keeps what it held at its last yield until its next one, and once the generator is
  // optimised that included the block's outcomes read back from the journal - held beside the next block's as they were read.
  function partsOf(from, to, rowAt) {
    const parts = [];
    let text = '';
    let rows = 0;
    for (let p = from; p < to; p += 1) {
      const row = rowAt(p);
      if (row === null) continue;
      text += row;
      rows += 1;
      if (rows % PART_ROWS === 0) {
        parts.push(text);
        text = '';
      }
    }
    if (text) parts.push(text);
    return parts;
  }

  // The `outcomes` of positions [from, to): each row's outcome as the journal gave it (journalTexts), or the status the journal proves
  // for a row with no outcome.
  function outcomeParts(ctx, from, to) {
    const { log, idAt } = ctx;
    const count = log.state.length;
    const texts = journalTexts(ctx, from, to, (s) => (s & STATE) === FINAL || (s & STATE) === FINAL_PROV, (p, row) => indented((log.state[p] & STATE) === FINAL_PROV ? { ...row, status: 'failed', diagnostic: 'absenceNotConfirmed' } : row, 4));
    return partsOf(from, to, (p) => {
      const s = log.state[p] & STATE;
      let text = texts[p - from];
      if (s === NONE || s === NOTATT) text = indented({ id: idAt(p), status: 'notAttempted' }, 4);
      else if (s === OPENED) text = indented({ id: idAt(p), status: 'unknown' }, 4);
      return `    ${text}${p < count - 1 ? ',' : ''}\n`;
    });
  }

  // The rows of positions [from, to) still to send: the plan's own rows.
  function remainingParts({ plan, log }, from, to, render) {
    return partsOf(from, to, (p) => {
      const s = log.state[p] & STATE;
      return s === NONE || s === NOTATT ? render(indented(plan.rows[p], 6)) : null;
    });
  }

  // The revert rows of positions [from, to): each applied row's inverse, built from its outcome read again from the journal.
  function revertParts(ctx, from, to, render) {
    const { plan, log, columns, refuse } = ctx;
    const texts = journalTexts(ctx, from, to, (s) => (s & HAS_INVERSE) !== 0, (p, row) => indented(inverseOf(plan.rows[p], row, columns, refuse), 6));
    return partsOf(from, to, (p) => (log.state[p] & HAS_INVERSE ? render(texts[p - from]) : null));
  }

  // A `remaining` or `revert` member, its rows a block at a time (`partsAt(from, to, render)`: the member's rows among plan positions
  // [from, to), each handed to `render` as its text at the rows' indent): its head rendered whole with no rows, and the rows put in place of its empty `rows`.
  function* subPlanParts(member, head, total, count, partsAt) {
    const lines = `  ${JSON.stringify(member)}: ${indented(head, 2)},`.split('\n');
    const at = lines.indexOf('    "rows": [],');
    yield `${lines.slice(0, at).join('\n')}\n    "rows": [\n`;
    let written = 0;
    const render = (text) => {
      written += 1;
      return `      ${text}${written < total ? ',' : ''}\n`;
    };
    for (let from = 0; from < count; from += BLOCK_ROWS) {
      const parts = partsAt(from, Math.min(count, from + BLOCK_ROWS), render);
      while (parts.length) yield parts.shift();
    }
    yield `    ],\n${lines.slice(at + 1).join('\n')}\n`;
  }

  // The settled result's text, a part at a time (createPrivate writes each as it comes): JSON.stringify(result, null, 2) and a line end,
  // for the result with the SDK's members (DataFixResult in scripts/vendor/cds-maker-sdk.d.ts), `unavailable` and, when it is not complete,
  // `stoppedBy`.
  function* settledParts(ctx) {
    const { plan, log, seq, counts, verification, complete, pending, inverses, remainingColumns, revertColumns, throttle, unavailable } = ctx;
    const count = log.state.length;
    const top = (key, value) => `  ${JSON.stringify(key)}: ${indented(value, 2)}`;
    yield `{\n${top('planId', plan.planId)},\n${top('complete', complete)},\n${top('counts', counts)},\n${top('verification', verification)},\n  "outcomes": [\n`;
    for (let from = 0; from < count; from += BLOCK_ROWS) {
      const parts = outcomeParts(ctx, from, Math.min(count, from + BLOCK_ROWS));
      while (parts.length) yield parts.shift();
    }
    yield '  ],\n';
    if (pending === 0) {
      yield '  "remaining": null,\n';
    } else {
      yield* subPlanParts('remaining', subPlanHead(plan, derivedPlanId(plan.planId, seq), remainingColumns, {}), pending, count, (from, to, render) => remainingParts(ctx, from, to, render));
    }
    if (inverses === 0) {
      yield '  "revert": null,\n';
    } else {
      const extra = { createdAt: plan.createdAt, selection: { by: 'revert', ofPlanId: plan.planId } };
      yield* subPlanParts('revert', subPlanHead(plan, derivedPlanId(plan.planId, seq, 'revert'), revertColumns, extra), inverses, count, (from, to, render) => revertParts(ctx, from, to, render));
    }
    yield `${top('throttle', throttle)},\n${top('unavailable', unavailable)}${complete ? '' : `,\n${top('stoppedBy', STOPPED)}`}\n}\n`;
  }

  // The orphan's claims, each checked against the journal as it is read (createJsonLines; the table is reconcileSend's). Answers what the
  // result entry's summary is made of.
  function checkOrphan({ file, name, log, plan, columns, remainingColumns, revertColumns, pending, inverses, refuse, idAt }) {
    const { state, digests } = log;
    const count = state.length;
    const counts = Object.fromEntries(ROW_STATUSES.map((s) => [s, 0]));
    const verification = zeroVerification();
    const top = {};
    let outcomes = 0;
    const sub = {};
    const startSub = (member) => {
      const expected = member === 'remaining'
        ? subPlanHead(plan, '', remainingColumns, {})
        : subPlanHead(plan, '', revertColumns, { createdAt: '', selection: { by: 'revert', ofPlanId: plan.planId } });
      sub[member] = { keys: Object.keys(expected).filter((k) => expected[k] !== undefined), expected, rows: 0, next: 0 };
    };
    const nextPosition = (s, test) => {
      while (s.next < count && !test(state[s.next])) s.next += 1;
      if (s.next >= count) refuse();
      s.next += 1;
      return s.next - 1;
    };
    const subMember = (member, key, value) => {
      const { expected } = sub[member];
      if (key === 'planId') {
        if (typeof value !== 'string' || !(GUID.test(value) || value === plan.planId)) refuse();
      } else if (key === 'createdAt' && member === 'revert') {
        if (!isIsoTime(value) && value !== plan.createdAt) refuse();
      } else if (EMPTY_MEMBERS.has(key)) {
        if (!Array.isArray(value) || value.length !== 0) refuse();
      } else if (key === 'rows' || !own(expected, key) || JSON.stringify(value) !== JSON.stringify(expected[key])) {
        refuse();
      }
    };
    const subRow = (member, value) => {
      const s = sub[member];
      s.rows += 1;
      if (member === 'remaining') {
        const p = nextPosition(s, (st) => (st & STATE) === NONE || (st & STATE) === NOTATT);
        if (JSON.stringify(value) !== JSON.stringify(plan.rows[p])) refuse();
      } else {
        const p = nextPosition(s, (st) => (st & HAS_INVERSE) !== 0);
        if (!sameBytes(digests, p, sha256(JSON.stringify(value)))) refuse();
      }
    };
    const outcome = (value) => {
      const p = outcomes;
      outcomes += 1;
      if (p >= count || !isRecord(value) || value.id !== idAt(p) || !ROW_STATUSES.includes(value.status)) refuse();
      const s = state[p] & STATE;
      if (s === NONE || s === NOTATT) {
        if (!exactKeys(value, ['id', 'status']) || value.status !== 'notAttempted') refuse();
      } else if (s === OPENED) {
        if (value.status !== 'unknown' || !exactKeys(value, ['id', 'status'], ['httpStatus']) || (own(value, 'httpStatus') && !isStatus(value.httpStatus))) refuse();
      } else {
        let journalForm = value;
        if (s === FINAL_PROV) {
          const keys = Object.keys(value);
          if (value.status === 'gone') journalForm = { ...value, status: 'failed' };
          else if (keys[keys.length - 1] === 'diagnostic' && value.diagnostic === 'absenceNotConfirmed') journalForm = pick(value, keys.slice(0, -1));
        }
        if (!sameBytes(digests, p, sha256(JSON.stringify(journalForm)))) refuse();
      }
      counts[value.status] += 1;
      if (value.verification) {
        if (!VERIFICATIONS.includes(value.verification)) refuse();
        verification[value.verification] += 1;
      }
      // The row's own digest has been checked and is not needed again: its place holds its inverse's from here on.
      if (state[p] & HAS_INVERSE) {
        const inverse = inverseOf(plan.rows[p], value, columns, refuse);
        if (!inverse) refuse();
        digests.set(hexBytes(sha256(JSON.stringify(inverse))), p * 32);
      }
    };
    const parser = createJsonLines({
      streamed: STREAMED,
      refuse,
      onValue({ path, key, value, open, end, keys, count: members }) {
        if (path === '') {
          const expected = [...TOP_KEYS, ...(own(top, 'unavailable') ? ['unavailable'] : []), ...(own(top, 'stoppedBy') ? ['stoppedBy'] : [])];
          if (keys.join('\n') !== expected.join('\n')) refuse();
          return;
        }
        if (path === 'outcomes') {
          if (!open && !end) refuse();
          if (open && (open !== '[' || own(top, path))) refuse();
          if (open) top.outcomes = true;
          if (end && members !== count) refuse();
          return;
        }
        if (path === 'outcomes[]') {
          outcome(value);
          return;
        }
        if (path === 'remaining' || path === 'revert') {
          if (end) {
            const s = sub[path];
            if (keys.join('\n') !== s.keys.join('\n') || s.rows !== (path === 'remaining' ? pending : inverses)) refuse();
            return;
          }
          if (own(top, path)) refuse();
          if (open) {
            if (open !== '{') refuse();
            top[path] = true;
            startSub(path);
            return;
          }
          if (value !== null) refuse();
          top[path] = null;
          return;
        }
        if (path === 'remaining.rows' || path === 'revert.rows') {
          if (!open && !end) refuse();
          if (open && open !== '[') refuse();
          return;
        }
        if (path === 'remaining.rows[]' || path === 'revert.rows[]') {
          subRow(path === 'remaining.rows[]' ? 'remaining' : 'revert', value);
          return;
        }
        if (path.startsWith('remaining.') || path.startsWith('revert.')) {
          subMember(path.startsWith('remaining.') ? 'remaining' : 'revert', key, value);
          return;
        }
        if (own(top, path)) refuse();
        top[path] = value;
      },
    });
    // The whole file, to its last byte, before any claim of it is taken: a result is written whole, so a last line cut short (or anything
    // after its last line end) is not a result the SDK wrote. Only the journal may end in a record cut short.
    if (readLines(file, name, (text) => { parser.line(text); }) !== true) refuse();
    parser.finish();

    // The whole result's claims.
    if (outcomes !== count || top.planId !== plan.planId) refuse();
    const complete = counts.notAttempted === 0 && counts.unknown === 0;
    if (top.complete !== complete || JSON.stringify(top.counts) !== JSON.stringify(counts) || JSON.stringify(top.verification) !== JSON.stringify(verification)) refuse();
    if ((top.remaining === null) !== (pending === 0) || (top.revert === null) !== (inverses === 0)) refuse();
    const { throttle } = top;
    if (!isRecord(throttle) || Object.keys(throttle).join('\n') !== 'waits\nwaitedMs') refuse();
    const ends = runEnds(log, pending);
    if (own(top, 'unavailable')) {
      // A result this build settled and wrote whole, the stop coming before its entry: exactly what it would write now.
      const settled = settledThrottle(ends, log.waits);
      if (JSON.stringify(throttle) !== JSON.stringify(settled.throttle) || JSON.stringify(top.unavailable) !== JSON.stringify(settled.unavailable)) refuse();
      if (own(top, 'stoppedBy') === complete || (own(top, 'stoppedBy') && JSON.stringify(top.stoppedBy) !== JSON.stringify(STOPPED))) refuse();
    } else {
      // The SDK's: its stop (or none) and its waits must be a way the run can have ended (runEnds), its stop in the SDK's own form and
      // words, and the time it waited a whole number of the SDK's wait units within its budget. A run that ends complete leaves
      // `stoppedBy` out: the SDK never writes `"stoppedBy": null`, so a null here is an edited file, not a run with no stop.
      if (own(top, 'stoppedBy') && !isSdkStop(top.stoppedBy)) refuse();
      const stop = own(top, 'stoppedBy') ? top.stoppedBy : null;
      const status = stop && own(stop, 'httpStatus') ? stop.httpStatus : undefined;
      const fits = (e) => e.code === (stop ? stop.code : null) && e.waits === throttle.waits && (e.status === 'any' || (e.status === 'none' ? status === undefined : status === e.status));
      if (!ends.some(fits) || !isWaited(throttle.waitedMs, throttle.waits)) refuse();
    }
    return {
      complete,
      counts,
      verification,
      remaining: pending ? { rows: { length: pending } } : null,
      revert: inverses ? { rows: { length: inverses } } : null,
      throttle,
      ...(own(top, 'unavailable') ? { unavailable: top.unavailable } : {}),
      ...(own(top, 'stoppedBy') ? { stoppedBy: top.stoppedBy } : {}),
    };
  }

  function reconcileSend(dir, journal, send, body, planOf) {
    const seq = send.seq + 1;
    const logName = `batches-${pad(send.seq)}-${send.phase}.jsonl`;
    const logFile = files.join(dir, logName);
    const resultName = `result-${pad(seq)}-${send.phase}.json`;
    // An orphan is told from the folder's listing (journalOf), as every other file of the operation is: no file is probed for.
    const orphan = journal.results.some((r) => r.name === resultName);
    const refuse = () => { throw unreadableLog(logName, 'what it shows was sent cannot be settled'); };
    const refuseClaim = () => { throw unreadableLog(logName, 'the result written before the stop is not the result of what it shows was sent'); };

    // Pass 1: the journal, through the one reader. What each outcome adds to the counts, and whether its row has an inverse, is taken as
    // its line is read (the row is not kept).
    let plan = null;
    let columns = null;
    const counts = Object.fromEntries(ROW_STATUSES.map((s) => [s, 0]));
    const verification = zeroVerification();
    const revertColumns = new Set();
    const planOfSend = (source) => {
      plan = planOf(source);
      if (plan && typeof plan === 'object' && Array.isArray(plan.columns) && plan.columns.every(isRecord)) columns = new Map(plan.columns.map((c) => [c.logicalName, c]));
      return plan;
    };
    const onFinal = (position, row) => {
      counts[row.status] += 1;
      if (row.verification) verification[row.verification] += 1;
      if (!columns) refuse();
      const inverse = inverseOf(plan.rows[position], row, columns, refuse);
      if (!inverse) return false;
      for (const key of Object.keys(inverse.after)) revertColumns.add(key);
      return true;
    };
    const facts = { seq: send.seq, phase: send.phase, planId: body.planId, rows: body.rows, at: body.at };
    const reader = createLogReader({ name: logName, send: facts, planOf: planOfSend, keepDigests: orphan, onFinal });
    readLines(logFile, logName, (text) => { reader.line(text); });
    const log = reader.finish();
    const { state } = log;
    const count = state.length;
    const idAt = (position) => plan.rows[position].id;
    let pending = 0;
    let inverses = 0;
    const remainingColumns = new Set();
    for (let p = 0; p < count; p += 1) {
      const s = state[p] & STATE;
      if (s === NONE || s === NOTATT) {
        pending += 1;
        counts.notAttempted += 1;
        for (const key of Object.keys(plan.rows[p].after || {})) remainingColumns.add(key);
      } else if (s === OPENED) {
        counts.unknown += 1;
      }
      if (state[p] & HAS_INVERSE) inverses += 1;
    }
    const complete = counts.notAttempted === 0 && counts.unknown === 0;

    let from;
    let lite;
    if (orphan) {
      lite = checkOrphan({ file: files.join(dir, resultName), name: resultName, log, plan, columns, remainingColumns, revertColumns, pending, inverses, refuse: refuseClaim, idAt });
      from = resultName;
    } else {
      const { throttle, unavailable } = settledThrottle(runEnds(log, pending), log.waits);
      const ctx = { logFile, logName, log, plan, columns, refuse, idAt, seq, counts, verification, complete, pending, inverses, remainingColumns, revertColumns, throttle, unavailable };
      operations.createPrivate(dir, resultName, settledParts(ctx));
      lite = { complete, counts, verification, remaining: pending ? { rows: { length: pending } } : null, revert: inverses ? { rows: { length: inverses } } : null, throttle, unavailable, ...(complete ? {} : { stoppedBy: STOPPED }) };
      from = logName;
    }
    // The next free number: the one after the send, unless an empty entry has it.
    writePrivateJson(dir, `journal-${pad(journal.next)}-${send.phase}-result.json`, { seq: journal.next, phase: send.phase, result: resultName, summary: resultSummary(lite), reconciled: { from }, at: isoNow() });
  }

  return { reconcileSend };
}

module.exports = { derivedPlanId, sameValue, inverseOf, createReconciler, STOPPED };
