'use strict';
// The SDK's typed outcome of a write, as the engine reads it. The vendored SDK attaches to the error of a failed or unknown write
// a record it keeps privately and answers only through its own readers
// (`readSchemaWriteOutcome`, `readRecordWriteOutcome`, `readRemoteDeleteOutcome`), for example, for a table create whose answer
// was lost:
//   { outcome: 'unknown', operation: 'create', component: 'table', names: ['contoso_ticket'], code: 'SCHEMA_WRITE_UNKNOWN',
//     status: 0, retryable: false }
// The thrown error itself stays the transport's ConnectionError (code CONNECTION_ERROR, status 0), so a decision that reads only
// the error's own code sees a transport blip. The engine does not load the bundle, so the SDK facade, which holds it, binds the
// readers to the error it makes (dataverse-shim.js transportFailure) and this module answers what they say. The binding is a private
// field: the error prints, serializes and compares exactly as before, and nothing outside the facade can forge it.
// Engine rules: no Node API and no module state.
const { writeAnswerLost } = require('./answer-evidence.js');

// The SDK's errors for a write it SENT and whose answer it lost: the write may have committed, and the SDK never sends it again. Each keeps the
// failure the write met — a 503, a 429, a reset — as its `cause` (and a status of its own), which rule 2 or 4 would read as "run the build again":
// that is the re-send the SDK refuses to make, so the retry policy treats these as NEVER, as an explicit `transient: false` is (retry-policy.js rule 1). Typed by the bundled SDK:
//   UPSERT_OUTCOME_UNKNOWN       upsertRecord: "the row MAY have been written; never re-read or re-sent"
//   APP_UPDATE_OUTCOME_UNKNOWN   an app update whose change set's answer proves nothing
//   BPF_CREATE_ROLLBACK_OUTCOME_UNKNOWN / BPF_DEACTIVATE_OUTCOME_UNKNOWN / BPF_REACTIVATE_OUTCOME_UNKNOWN
//                                a process step whose effect could not be confirmed; inspect it, do not replay it
//   ARTIFACT_CREATE_OUTCOME_UNKNOWN
//                                a form or view create whose answer was lost (its cause the transport's reset): the row may exist at the
//                                id the create sent, so a rerun must compare that id first — a whole-build retry would mint a new one. The build
//                                raises the same code itself for an ordinary create answered 502/503/504 or ended by a timeout or a reset
//                                that the SDK cannot see as lost (managed/push-outcome.js unansweredCreateHalt; unanswered-create.js unansweredCreateOf)
//   PUSH_SAVED_NOT_RECORDED      a push the service SAVED whose workspace record could not be written: the write committed, so a run again
//                                would send it a second time over a stale baseline; fetch the artifact again instead
//   WORKSPACE_MANIFEST_NOT_RECORDED
//                                the workspace's files changed after a write but its manifest update could not be confirmed: what the
//                                workspace says was sent is not known, so the write is not sent again
//   SCHEMA_WRITE_UNKNOWN / RECORD_WRITE_UNKNOWN / ARTIFACT_DELETE_UNKNOWN / CHANGE_SET_OUTCOME_UNKNOWN
//                                a schema write, record write, remote delete or change set the SDK sent and whose answer does not prove
//                                it applied ("whether it was applied is not known"; the SDK marks each `retryable: false`). Raised
//                                where the older bundle resolved, or kept the answer's own error, so a run again would re-send it
const OUTCOME_UNKNOWN_CODES = Object.freeze(new Set(['UPSERT_OUTCOME_UNKNOWN', 'APP_UPDATE_OUTCOME_UNKNOWN',
  'BPF_CREATE_ROLLBACK_OUTCOME_UNKNOWN', 'BPF_DEACTIVATE_OUTCOME_UNKNOWN', 'BPF_REACTIVATE_OUTCOME_UNKNOWN', 'ARTIFACT_CREATE_OUTCOME_UNKNOWN',
  'PUSH_SAVED_NOT_RECORDED', 'WORKSPACE_MANIFEST_NOT_RECORDED',
  'SCHEMA_WRITE_UNKNOWN', 'RECORD_WRITE_UNKNOWN', 'ARTIFACT_DELETE_UNKNOWN', 'CHANGE_SET_OUTCOME_UNKNOWN']));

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

// The bundle's own readers of a failed write's typed outcome, one per write family, tried in turn: the first that recognises the
// error answers. A bundle with none of them (an older one) gives null, so nothing is bound and the error reads as untyped.
const OUTCOME_READERS = ['readSchemaWriteOutcome', 'readRecordWriteOutcome', 'readRemoteDeleteOutcome'];
function bundleOutcomeReader(core) {
  const readers = OUTCOME_READERS.map((name) => core[name]).filter((read) => typeof read === 'function');
  return readers.length === 0 ? null : (error) => {
    for (const read of readers) {
      const outcome = read(error);
      if (outcome) return outcome;
    }
    return undefined;
  };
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

// How far down a failure's chain of causes a decision looks. Deeper than any failure the build raises (a halt, a step's wrapper, the SDK's error, the system error under it).
const MAX_CHAIN = 8;

/**
 * The errors of a failure, outermost first: the error and its causes. A cause that is not an object (a response body held as a string)
 * ends it; so does an SDK ConnectionError that carries an HTTP status, whose `cause` is the response body and not an error - and a body
 * is never read as one. The one walk the retry policy (retry-policy.js) and the lost-write readings below share, so both look exactly as deep.
 */
function causeChain(error) {
  const chain = [];
  const seen = new Set();
  let current = error;
  while (current !== null && typeof current === 'object' && !seen.has(current) && chain.length < MAX_CHAIN) {
    seen.add(current);
    chain.push(current);
    current = current.code === 'CONNECTION_ERROR' && current.statusCode > 0 ? null : current.cause;
  }
  return chain;
}

/**
 * Whether `error`, or an error of its `cause` chain, is a write whose answer was LOST (answer-evidence.js writeAnswerLost: the transport
 * Error the client threw, which the SDK keeps as the cause of its ConnectionError) that the SDK calls unknown and not to be sent again
 * (mustNotResend: on the SDK's own error). Both are needed: a timeout or a 5xx the SDK also calls unknown is no lost answer.
 */
function lostUnknownWrite(error) {
  const chain = causeChain(error);
  return chain.some(writeAnswerLost) && chain.some(mustNotResend);
}

// A lost write (lostUnknownWrite) whose caller read back what it would have produced, did not find it, and decided to stop: a run again
// of the build would send it a second time while the service may still be showing the first. Only that caller's decision stops the run
// again (retry-policy.js judgeFailure); a lost write no caller read back keeps the verdict it always had, so its step is run again and
// reads first. Held in a private field on the error the caller throws: it prints, serializes and compares as before, and nothing else can forge it.
class LostWriteStopMark extends Stamp {
  #stopped;
  constructor(target) { super(target); this.#stopped = true; }
  static has(target) { return target !== null && typeof target === 'object' && #stopped in target; }
}
/** Mark `error`, the failure of a lost write its caller read back and stopped on (above). Answers `error`. */
function markLostWriteStopped(error) {
  if (error !== null && typeof error === 'object' && !LostWriteStopMark.has(error)) new LostWriteStopMark(error);
  return error;
}
/** Whether the error `e` itself is a lost write its caller stopped on (markLostWriteStopped). */
const lostWriteStopped = (e) => LostWriteStopMark.has(e);

/** Whether the error `e` itself (not its causes) carries an outcome of 'unknown': the SDK's typed outcome, or the plain `outcome` field. */
function outcomeUnknown(e) {
  if (e === null || typeof e !== 'object') return false;
  if (e.outcome === 'unknown') return true;
  const typed = writeOutcomeOf(e);
  return typed !== null && typed.outcome === 'unknown';
}

// The codes that name a write whose outcome is unknown form one family, made by the SDK (UPSERT_OUTCOME_UNKNOWN,
// ARTIFACT_CREATE_OUTCOME_UNKNOWN, CHANGE_SET_OUTCOME_UNKNOWN, ...) and by the plugin (PUSH_OUTCOME_UNKNOWN, create-outcome-unknown,
// DATA_FIX_OUTCOME_UNKNOWN, ...). A code is an identifier the SDK or the plugin chose, never the service's words, so the family is
// matched on the code; codes the service sends (0x8004...) never match.
const UNKNOWN_OUTCOME_CODE = /outcome[-_ ]?unknown/i;

/**
 * Whether the error `e` itself says the write it failed may have applied: its outcome is unknown (outcomeUnknown) or its code names an
 * unknown outcome. The one reading the rule and flow guards ask of each link of a cause chain.
 */
const outcomeLeftOpen = (e) => outcomeUnknown(e) || (e !== null && typeof e === 'object' && UNKNOWN_OUTCOME_CODE.test(String(e.code || '')));

module.exports = { bindWriteOutcome, bundleOutcomeReader, writeOutcomeOf, mustNotResend, causeChain, lostUnknownWrite, markLostWriteStopped, lostWriteStopped, outcomeUnknown, outcomeLeftOpen, OUTCOME_UNKNOWN_CODES };
