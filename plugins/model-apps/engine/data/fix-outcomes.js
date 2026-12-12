'use strict';
// How a data fix's rows came out, folded from the SDK's results (engine/data/fix-runner.js journals them): a run's summary, each row's
// outcome across an operation's runs, the operation's one-word status, the forward writes a revert cannot undo, and a text cut into the parts its file is written in. Pure: no I/O, no
// port - the runner reads the journal and hands the results in.

const ROW_STATUSES = ['applied', 'conflict', 'gone', 'failed', 'unknown', 'notAttempted'];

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

module.exports = { ROW_STATUSES, resultSummary, textInParts, operationStatus, isVerifiedUnchanged, foldRows, zeroCounts, zeroVerification, operationOf, unrevertibleOf, withUnrevertible, unrevertibleText };
