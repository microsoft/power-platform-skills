'use strict';
// How a data fix's rows came out, folded from the SDK's results (engine/data/fix-runner.js journals them): a run's summary, each row's
// outcome across an operation's runs, the operation's one-word status, the forward writes a revert cannot undo, and a text cut into the parts its file is written in. Pure: no I/O, no
// port - the runner reads the journal and hands the results in (or, for where a revert stands in a folder with no batch journal, its reader).
// What the runner reads of a folder with no batch journal is decided here too (the refusal of a send with no result, the revert's state):
// this module is always loaded, so such a folder is read with the modules it was read with before the batch journal existed.

const ROW_STATUSES = ['applied', 'conflict', 'gone', 'failed', 'unknown', 'notAttempted'];

// The data fix's error, shared by the runner (data/fix-runner.js) and the batch journal's modules (data/fix-batch-*.js). It is here, in a
// module the runner always loads, so a run that neither writes nor reads a batch journal loads no module it did not load before the
// journal existed.
class DataFixRunnerError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'DataFixRunnerError';
    this.code = code;
    // Every message here is the data fix's own words (codes, counts, the maker's own folder) - never a service's text
    // or a row value - so it may be printed (engine/support/readonly-operations.js findingOf).
    this.publicMessage = message;
    if (details !== undefined) this.details = details;
  }
}

// A JSON rendering with sorted keys, so a digest depends on the content only - never on the order a reader
// happened to build an object in.
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().filter((k) => value[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value === undefined ? null : value);
}

// The width of a journal file's sequence number.
const pad = (n) => String(n).padStart(3, '0');
// Where an apply's batch journal says its plan came from: the recorded plan (fix-batch-reader.js reads it back).
const PLAN_SOURCE = Object.freeze({ file: 'plan.json', member: 'plan' });

function resultSummary(result) {
  const counts = {};
  for (const status of ROW_STATUSES) counts[status] = (result.counts && result.counts[status]) || 0;
  return {
    complete: result.complete === true,
    counts,
    verification: result.verification,
    remaining: result.remaining ? result.remaining.rows.length : 0,
    revertible: result.revert ? result.revert.rows.length : 0,
    throttle: result.throttle,
    // A result settled from a batch journal names the facts it cannot give (fix-batch-settle.js), rather than giving them as none.
    ...(Array.isArray(result.unavailable) ? { unavailable: result.unavailable.filter((fact) => typeof fact === 'string') } : {}),
    ...(result.stoppedBy ? { stoppedBy: { code: result.stoppedBy.code, ...(result.stoppedBy.httpStatus !== undefined ? { httpStatus: result.stoppedBy.httpStatus } : {}) } } : {}),
  };
}

// The status of what an operation has done so far, from its rows' folded outcomes. The worst row decides: an unknown
// row (it may or may not have been written) outranks a failed one, that a conflict or a deleted row (another maker's
// change kept), that a row not yet attempted, and that a written row whose read-back did not show the planned value
// (the SDK's verification "notAsPlanned", or "unverified" when the read-back itself failed).
function operationStatus(kind, counts, verification) {
  if (counts.unknown) return 'unknown';
  if (counts.failed) return 'failed';
  if (counts.conflict || counts.gone) return 'conflicted';
  if (counts.notAttempted) return 'partial';
  if (verification.notAsPlanned || verification.unverified) return 'unverified';
  return kind === 'revert' ? 'reverted' : 'repaired';
}

// A row the SDK proved already holds its before-image: the write was acknowledged with a complete, trustworthy echo (the
// row's identity, its stored values and the post-write version token) and no stored value differs from the original - for
// example a synchronous service rule put the old value back while the update was processed. The SDK then reports
// verification "notAsPlanned" with revertible:false and omits the row from the revert plan, because nothing is left to
// undo. An acknowledgement WITHOUT that echo is "unverified", has no token or stored values, and is not this.
function isVerifiedUnchanged(outcome) {
  return outcome.status === 'applied' && outcome.verification === 'notAsPlanned' && outcome.revertible === false
    && typeof outcome.etag === 'string' && outcome.etag !== '' && Boolean(outcome.stored) && typeof outcome.stored === 'object';
}

// Folds per-row outcomes across an operation's results, in order. Every planned row starts notAttempted; a result's
// outcome replaces only a row still notAttempted, so a later run never overwrites an earlier unknown, conflict or
// failure (the SDK's remaining plans hold only notAttempted rows, so a well-formed journal never asks it to).
function foldRows(planRows, results) {
  const rows = new Map(planRows.map((r) => [(typeof r === 'string' ? r : String(r.id)).toLowerCase(), { status: 'notAttempted' }]));
  for (const result of results) {
    for (const o of result.outcomes || []) {
      const id = String(o.id).toLowerCase();
      const prior = rows.get(id);
      if (!prior || prior.status === 'notAttempted') rows.set(id, { status: o.status, verification: o.verification, verifiedUnchanged: isVerifiedUnchanged(o) });
    }
  }
  return rows;
}

const zeroCounts = () => Object.fromEntries(ROW_STATUSES.map((s) => [s, 0]));
const zeroVerification = () => ({ asPlanned: 0, notAsPlanned: 0, unverified: 0 });

function operationOf(kind, rows) {
  const counts = zeroCounts();
  const verification = zeroVerification();
  for (const row of rows.values()) {
    counts[row.status] = (counts[row.status] || 0) + 1;
    if (row.status === 'applied' && Object.prototype.hasOwnProperty.call(verification, row.verification)) verification[row.verification] += 1;
  }
  return { status: operationStatus(kind, counts, verification), counts, verification, rows: rows.size };
}

// The forward writes no revert plan can undo. The SDK's `revert` holds only `applied` rows whose write it can prove
// (`revertible`), so it gives no inverse for a row whose outcome is `unknown` (the answer was lost: it may or may not
// have been written) nor for an `applied` row acknowledged without the echo that proves the token our write produced.
// The absence of an inverse is therefore NOT proof that nothing was written: these rows are counted so a revert is
// never reported as `reverted` or `nothingToRevert` while one remains. Nothing is ever sent for them - an inverse
// cannot be invented, and an unknown row is never re-sent. Ids go only to the private review file.
// The one exception is a row the SDK verified to hold its before-image already (isVerifiedUnchanged): it has no inverse
// because there is no change to undo, so it is not counted - the SDK's own evidence is used, not the mere absence of an
// inverse.
function unrevertibleOf(planRows, forward, plans) {
  const inverse = new Set(plans.flatMap((p) => p.rows.map((r) => String(r.id).toLowerCase())));
  const counts = { rows: 0, unknown: 0, noInverse: 0 };
  const rows = [];
  for (const [id, row] of foldRows(planRows, forward)) {
    let reason = null;
    if (row.status === 'unknown') reason = 'unknown';
    else if (row.status === 'applied' && !inverse.has(id) && !row.verifiedUnchanged) reason = 'noInverse';
    if (!reason) continue;
    counts.rows += 1;
    counts[reason] += 1;
    rows.push({ id, reason });
  }
  return { counts, rows };
}

// A revert's operation, with the forward writes it cannot undo: while one remains, a revert that otherwise finished
// (`reverted`, or `unverified`) is `unrevertible` - not a success. A worse status (unknown, failed, conflicted,
// partial) is kept; the counts say both.
function withUnrevertible(operation, unrevertible) {
  const finished = operation.status === 'reverted' || operation.status === 'unverified';
  return { ...operation, status: unrevertible.rows && finished ? 'unrevertible' : operation.status, unrevertible };
}

function unrevertibleText(rows) {
  if (!rows.length) return '';
  return ['', `cannot be undone by this revert: ${rows.length} row(s) (unknown: the answer to the write was lost, so it may have been written; noInverse: written, but acknowledged without the token the revert would need) \u2014 they are left as they are:`,
    ...rows.map((r) => `  ${r.id}  ${r.reason}`), ''].join('\n');
}

// A text handed over a PART at a time, for a file that is written as the parts come (the result of a data fix: a result names every row of its plan, so for 50,000 rows its text is tens of MB, and
// written in one go it is encoded into one buffer of that size beside it). The parts are slices of the one text, so they join to it and nothing is rendered twice; none is longer than
// TEXT_PART_CHARS, and none ends between the two halves of a character outside the basic plane (a surrogate pair, U+D800-U+DBFF then U+DC00-U+DFFF), which a part encoded on its own would turn into
// two replacement characters: such a cut is made one place earlier.
const TEXT_PART_CHARS = 64 * 1024;
function* textInParts(text) {
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + TEXT_PART_CHARS, text.length);
    if (end < text.length && end - start > 1) {
      const last = text.charCodeAt(end - 1);
      const next = text.charCodeAt(end);
      if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end -= 1;
    }
    yield text.slice(start, end);
    start = end;
  }
}

// The SDK documents that applyDataFix throws only BEFORE its first write (invalid options, an invalid or foreign plan,
// a table that lost optimistic concurrency, or that read failing) - those errors carry a DATA_FIX_* code or are its
// InvalidArgumentError. Only they are recorded as "nothing written"; any other error leaves the send without a result,
// so the operation reads as outcome-unknown, which is the safe reading of an error nobody classified.
const refusedBeforeWrite = (err) => !!err && ((typeof err.code === 'string' && /^DATA_FIX_/.test(err.code)) || err.name === 'InvalidArgumentError');

// What the fold of a recorded plan's outcomes reads of its rows (foldRows reads only `id`): the row's own id string, which the plan in
// the SDK's hands keeps alive anyway, rather than a copy of the row. A row that is not an object with a string id is kept as it is, so the
// fold reads it - and fails on it - as it always did.
function rowIdsOf(record) {
  return record.plan.rows.map((row) => (row !== null && typeof row === 'object' && typeof row.id === 'string' ? row.id : row));
}

// A batch journal is made only after its send entry is on the disk. One without it shows that a send was made and its record is gone: nothing of the folder can say what may be sent again.
function refuseLostSend(entries, batches) {
  const sends = new Set(entries.filter((e) => e.event === 'send').map(batchLogNameOf));
  const lost = [...batches].find((name) => !sends.has(name));
  if (lost) throw new DataFixRunnerError('DATA_FIX_OUTCOME_UNKNOWN', `The batch journal ${lost} has no send entry beside it: its rows may or may not have been written, and nothing was sent now. Plan again \u2014 a fresh plan reads the rows as they are now.`);
}

// The journal's first send with no result after it. (Only an empty result entry can leave one that is not the last.)
const interruptedSend = (journal) => journal.entries.find((e, i) => e.event === 'send' && (journal.entries[i + 1] || {}).event !== 'result') || null;

// A send with no result after it, and no batch journal to settle it from (one written before the batch journal existed, or a process
// that ended between the send entry and the batch journal's first byte): the process ended while a write was in flight, so its rows may
// or may not have been written, and nothing recorded here can say which. Nothing more is sent from this plan.
function refuseUnknownOutcome(journal) {
  const last = interruptedSend(journal);
  if (last) {
    throw new DataFixRunnerError('DATA_FIX_OUTCOME_UNKNOWN', `The ${last.phase} recorded as ${last.name} has no recorded result: its rows may or may not have been written. Plan again \u2014 a fresh plan reads the rows as they are now \u2014 and do not resume this one.`);
  }
}

// Where a revert stands in a folder that holds no batch journal, read exactly as it was before the batch journal existed (a folder that
// holds one is read by data/fix-revert-state.js). `read(name, code)` is the runner's reader of a file of the operation's folder. The forward
// results' revert plans start pending. Each revert send entry names the plan it sent by its id; a result for it (not a refusal) settles
// that plan - its rows' outcomes are folded in - and the result's own `remaining` (the rows the SDK stopped before: a 403, a throttle
// limit) becomes pending in its place. A refusal before the first write settles nothing, so its plan stays pending. An unknown row is
// never pending again: only `remaining`, which holds notAttempted rows alone, is. Each pending plan is carried with the source it is
// recorded at, so a send of it writes that source into its batch journal's header; what is pending, and in which order, is what the build
// before the batch journal held - two plans of one id included.
function unjournaledRevertState(entries, reverts, read) {
  const pending = new Map(reverts.map((e) => [String(e.plan.planId).toLowerCase(), e]));
  const results = [];
  let sent = false;
  let lastSeq = 0;
  let current = null;
  for (const entry of entries.filter((e) => e.phase === 'revert')) {
    const body = read(entry.name, 'DATA_FIX_JOURNAL_UNREADABLE');
    lastSeq = entry.seq;
    if (entry.event === 'send') {
      sent = true;
      current = String(body.planId).toLowerCase();
      continue;
    }
    if (body.refusedBeforeWrite) continue;
    const result = read(body.result, 'DATA_FIX_RESULT_UNREADABLE');
    pending.delete(current);
    results.push(result);
    if (result.remaining && result.remaining.rows.length) {
      const notAttempted = new Set((result.outcomes || []).filter((o) => o.status === 'notAttempted').map((o) => String(o.id).toLowerCase()));
      if (!result.remaining.rows.every((row) => notAttempted.has(String(row.id).toLowerCase()))) {
        throw new DataFixRunnerError('DATA_FIX_REMAINING_INVALID', 'A recorded revert result\'s remaining rows include a row that was attempted; nothing was sent.');
      }
      pending.set(String(result.remaining.planId).toLowerCase(), { source: { file: body.result, member: 'remaining' }, plan: result.remaining });
    }
  }
  const operation = operationOf('revert', foldRows(reverts.flatMap((e) => e.plan.rows), results));
  return { pending: [...pending.values()], sent, lastSeq, operation };
}

// The apply's options with a send's batch journal on the SDK's per-batch seam (fix-batch-log.js batchJournal says what each callback
// writes). The journal is made - and its modules loaded - by `open(plan)`, at the SDK's first batch callback, never before: a send the
// SDK refuses before it calls one (an option it refuses: INVALID_ARGUMENT) loads, probes and writes exactly what it did before the batch
// journal existed. The plan is held for open() until then - the SDK holds that same plan meanwhile, so nothing is copied - and let go of
// there. release() lets go of the plan and the journal.
//
// The caller's options are handed on as the SDK would have read them. The caller's options object is not copied - a copy would read
// every field, getters included, that the SDK never reads - but seen through a Proxy that answers only `beforeBatch` and `afterBatch` otherwise, and only when the SDK reads them (its own check reads each once, in its own order). A
// callback of the caller's is still called, with the same batch, after the journal's record of it (so a record is on the disk before the
// caller's code runs); any other value it gave is answered untouched, so the SDK refuses it before it sends anything (INVALID_ARGUMENT,
// "applyDataFix `beforeBatch` must be a function, not string"), exactly as before. When the caller's beforeBatch throws or rejects, the
// journal records the batch as refused and not sent (batchJournal's refuse) before the caller's error goes on to the SDK unchanged.
// Options that are not an object the SDK reads (an array, null, a text) are handed on untouched, for the SDK to refuse as it always did;
// no options at all are the journal's alone.
// The Proxy's target is an empty object of its own, not the caller's: a Proxy must answer a frozen target's own value for a property
// (ECMAScript [[Get]] invariants), so a frozen options object would make the journal's answer a TypeError. Each read is made of the
// caller's object itself (Reflect.get with it as the receiver), so a getter of the caller's sees the object it always saw.
function withBatchJournal(options, plan, open, run = {}) {
  let held = plan;
  let made = null;
  const opened = () => {
    if (!made) {
      made = open(held);
      held = null;
    }
    return made;
  };
  const journal = {
    // The SDK sends a batch once this has returned, and not before (sayingLate).
    beforeBatch: async (batch) => {
      await opened().beforeBatch(batch);
      run.sent = true;
    },
    afterBatch: async (batch) => opened().afterBatch(batch),
    refuse: async () => (made ? made.refuse() : undefined),
  };
  const release = () => {
    held = null;
    if (made) made.release();
  };
  return { options: onSeam(options, journal), release };
}
function onSeam(options, journal) {
  if (options === undefined) return { beforeBatch: journal.beforeBatch, afterBatch: journal.afterBatch };
  if (options === null || typeof options !== 'object' || Array.isArray(options)) return options;
  return new Proxy(Object.create(null), {
    has: (_, key) => Reflect.has(options, key),
    get(_, key) {
      const value = Reflect.get(options, key, options);
      if (key !== 'beforeBatch' && key !== 'afterBatch') return value;
      if (value === undefined) return journal[key];
      if (typeof value !== 'function') return value;
      if (key === 'afterBatch') {
        return async (batch) => {
          await journal.afterBatch(batch);
          return value(batch);
        };
      }
      return async (batch) => {
        await journal.beforeBatch(batch);
        try {
          return await value(batch);
        } catch (err) {
          await journal.refuse();
          throw err;
        }
      };
    },
  });
}

const batchLogNameOf = (entry) => `batches-${pad(entry.seq)}-${entry.phase}.jsonl`;
// AN EMPTY RECORD IS NO RECORD. A private file is made empty and checked before its first byte, so a check with no answer in time leaves an empty one. It proves nothing - no result, and no refusal -
// and is never removed or written into: its name stays used. A send whose result entry is empty is an interrupted send like any other.
// Where a record is, or is to be made: `base`, then base-2, base-3, ... while the one before is there and unwritten.
function usableName(base, isThere, isUnwritten, n = 1) {
  const name = n === 1 ? base : base.replace(/(\.[a-z]+)$/, `-${n}$1`);
  const there = isThere(name);
  return there && isUnwritten(name) ? usableName(base, isThere, isUnwritten, n + 1) : { name, there };
}

// A journal's entries without the empty result entries. One is looked into where the listing does not show it whole: with no result file of its number, or with another result entry after it. Every one is
// (`all`) once a reader met one it could not read. A folder whose runs all ended is read as it always was. An entry that names a result which is not there is refused by `read`: the rows of that
// send would otherwise read as never attempted.
const resultEntriesWritten = (entries, results, isEmpty, read, all) => entries.filter((e, i) => {
  if (e.event !== 'result' || !(all || !results.some((r) => r.seq === e.seq) || (entries[i + 1] || {}).event === 'result')) return true;
  if (isEmpty(e.name)) return false;
  const { result } = read(e.name, 'DATA_FIX_JOURNAL_UNREADABLE');
  if (result && !results.some((r) => r.name === result)) read(result, 'DATA_FIX_RESULT_UNREADABLE');
  return true;
});

// WHERE A CHECK OF A PRIVATE FILE HAD NO ANSWER IN TIME (host/private-folder.js: `late`). That module says which check it was; what it means for the rows is said here, once for every verb and phase, and
// only from what this run has seen: `run.sent` is false until a batch was handed to the SDK to send, or an earlier run's send was met (`run.verb` is then `revert` where that send was a revert's: no other verb goes on from it). The one command named finds out the rest: it reads what is
// recorded, and never sends a row twice. Any other failure keeps its own words.
const nextCommand = ({ verb, sent }) => {
  if (verb === 'revert') return '`revert` with the same options but without --approve';
  return sent ? '`resume` with the same options' : 'the same command again';
};
const sayingLate = (verb, work) => async (args) => {
  const run = { sent: false, verb };
  try {
    return await work(args, run);
  } catch (err) {
    if (err && err.late) err.publicMessage = `${err.publicMessage} ${run.sent ? 'Some rows may have been sent.' : 'This run sent no row.'} Run ${nextCommand(run)}.`;
    throw err;
  }
};
// `error`, for a refusal of the SDK's whose cause was such a check: the batch journal's first record.
const lateFrom = (cause, error) => (cause && cause.late ? Object.assign(error, { late: true, publicMessage: cause.publicMessage }) : error);

module.exports = { refuseLostSend, sayingLate, lateFrom, batchLogNameOf, usableName, resultEntriesWritten, ROW_STATUSES, PLAN_SOURCE, withBatchJournal, DataFixRunnerError, canonical, pad, resultSummary, textInParts, operationStatus, isVerifiedUnchanged, foldRows, zeroCounts, zeroVerification, operationOf, unrevertibleOf, withUnrevertible, unrevertibleText, refusedBeforeWrite, rowIdsOf, interruptedSend, refuseUnknownOutcome, unjournaledRevertState };
