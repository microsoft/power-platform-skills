'use strict';
// The SDK's typed outcome of a write, as the engine reads it. The vendored SDK attaches to the error of a failed or unknown write
// a record it keeps privately and answers only through its own readers
// (`readSchemaWriteOutcome`, `readRecordWriteOutcome`, `readRemoteDeleteOutcome`), for example, for a table create whose answer
// was lost:
//   { outcome: 'unknown', operation: 'create', component: 'table', names: ['contoso_ticket'], code: 'SCHEMA_WRITE_UNKNOWN',
//     status: 0, retryable: false }
// The thrown error itself stays the transport's ConnectionError (code CONNECTION_ERROR, status 0), so a decision that reads only
// the error's own code sees a transport blip. The engine does not load the bundle, so the SDK facade, which holds it, binds the
// readers to the error it makes (sdk-facade.js transportFailure) and this module answers what they say. The binding is a private
// field: the error prints, serializes and compares exactly as before, and nothing outside the facade can forge it.
// Engine rules: no Node API and no module state.
const { writeAnswerLost } = require('./answer-evidence.js');

class Stamp {
  constructor(target) { return target; }
}
class OutcomeReader extends Stamp {
  #read;
  constructor(target, read) { super(target); this.#read = read; }
  static read(target) { return target !== null && typeof target === 'object' && #read in target ? target.#read : null; }
}

/** Bind `read` (error -> the SDK's typed outcome, or undefined) to `error`, the facade's own ConnectionError. Answers `error`. */
function bindWriteOutcome(error, read) {
  if (error !== null && typeof error === 'object' && typeof read === 'function' && OutcomeReader.read(error) === null) new OutcomeReader(error, read);
  return error;
}

/** The SDK's typed outcome of the write `error` failed, when one is attached: { outcome, retryable, sent?, code, status, ... }, or null. */
function writeOutcomeOf(error) {
  const read = OutcomeReader.read(error);
  if (read === null) return null;
  let outcome;
  try { outcome = read(error); } catch { return null; }
  return outcome !== null && typeof outcome === 'object' && typeof outcome.outcome === 'string' ? outcome : null;
}

/** Whether the SDK says the write `error` failed must not be sent again: its outcome is not known and it is marked `retryable: false`. */
const mustNotResend = (error) => {
  const outcome = writeOutcomeOf(error);
  return outcome !== null && outcome.outcome === 'unknown' && outcome.retryable === false;
};

/**
 * Whether `error`, or an error of its `cause` chain, is a write whose answer was LOST (answer-evidence.js writeAnswerLost: the transport
 * Error the client threw, which the SDK keeps as the cause of its ConnectionError) that the SDK calls unknown and not to be sent again
 * (mustNotResend: on the SDK's own error). Both are needed: a timeout or a 5xx the SDK also calls unknown is no lost answer.
 */
function lostUnknownWrite(error) {
  let lost = false;
  let unknown = false;
  const seen = new Set();
  for (let e = error; e !== null && typeof e === 'object' && !seen.has(e) && seen.size < 16; e = e.cause) {
    seen.add(e);
    lost = lost || writeAnswerLost(e);
    unknown = unknown || mustNotResend(e);
  }
  return lost && unknown;
}

module.exports = { bindWriteOutcome, writeOutcomeOf, mustNotResend, lostUnknownWrite };
