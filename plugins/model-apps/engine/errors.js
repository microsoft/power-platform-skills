'use strict';
// The engine's typed errors. Every refusal and every failure a caller can see is one of these codes, so a host (a CLI shim, a
// hosted tool, an agent) can branch on `code` instead of matching message text.
//
// `outcome` says what is known about the target environment when the error was returned:
//   'nothing' - the operation changed nothing in the environment and nothing in the maker's sources or workspace records (every
//              refusal is this). Reads, transient lock files and an empty workspace folder made on the way do not count: a refusal
//              may come after a read, or under a lease, and still be 'nothing'. Through the engine a failure that says 'unknown'
//              (or nothing) answers 'nothing' when the run touched none of its host - no member read and no function called of its
//              ports, services, token source or SDK - decided once the run has ended (create-with-profile.js conclude;
//              docs/architecture/hosted-operations.md, "What a failure says it changed");
//   'partial' - some changes were made and some were not;
//   'unknown' - an answer was lost, so whether a change landed is not known.
// `retry` says whether the same request may succeed later without being changed.
// `publication`, on a failure of a run whose staging commit was dispatched (native-views.js), is what that publication is known to
// have done - { state, confirmed?, unknown?, baseline? } (read/staging-publish.js) - and the outcome is then never 'nothing'.

/** @typedef {'nothing'|'partial'|'unknown'} Outcome */
/**
 * @typedef {object} EngineError
 * @property {string} code
 * @property {string} message
 * @property {boolean} retry
 * @property {Outcome} outcome
 * @property {object} [details]
 * @property {{ state: string, confirmed?: string, unknown?: string, baseline?: string }} [publication]
 */

const CODES = Object.freeze({
  UNKNOWN_OPERATION: 'UNKNOWN_OPERATION',
  // A name the request policy decides that the engine does not run (contract/request-policy.js POLICY_ONLY_OPERATIONS): a host runs it
  // through a writer of its own, so a call here is refused whatever the profile's cell for it says. details: { operation, profile, cell }.
  // A registered operation a profile keeps policy only (request-policy.js policyOnlyIn: app.build under 'hosting') is refused the same way.
  OPERATION_NOT_CALLABLE: 'OPERATION_NOT_CALLABLE',
  INVALID_INPUT: 'INVALID_INPUT',
  CAPABILITY_UNAVAILABLE: 'CAPABILITY_UNAVAILABLE',
  // The run needs an engine service (services.js: the URL parser, the running plugin's version) that the host did not give at
  // construction: the host cannot judge the request, which is not a finding about the request itself.
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
  NOT_ENABLED_IN_PROFILE: 'NOT_ENABLED_IN_PROFILE',
  FEATURE_DISABLED: 'FEATURE_DISABLED',
  // The request breaks a finer rule the profile has on (contract/request-policy.js: a solution name, an existing table left as it
  // is, inline web resource content, keyed and bounded sample rows), or uses a kind the server answering this call has not enabled.
  // Every refusal is under details.refusals as { rule, code, message, details }, where `code` is the hosted builder's own (for
  // example HOSTED_SOLUTION_REQUIRED), so a host that answered with those codes before can keep answering with them.
  POLICY_REFUSED: 'POLICY_REFUSED',
  SPEC_INVALID: 'SPEC_INVALID',
  // The legacy plan answered { ok: false }: the build refused to plan this spec (its own checks failed). Under 'full' the command line
  // prints that answer itself, so it stays the result of an ok envelope, as before; under 'safe' it is this refusal, with the plan's
  // findings as structured findings (code and path only) rather than a successful answer carrying the build's own text.
  PLAN_REFUSED: 'PLAN_REFUSED',
  // The delegated implementation threw. By default (`diagnostics: 'safe'`) the error is the engine's projection: a message naming only
  // the operation, or the maker SDK's own safe projection when the host handed the SDK in (details.sdkCode and its other primitives),
  // and no cause. Under `diagnostics: 'full'` (the command line) the message is the thrown text and the thrown value rides along as a
  // non-enumerable `cause`, so a CLI shim reports it exactly as it did before; a serialised envelope still carries no cause.
  OPERATION_FAILED: 'OPERATION_FAILED',
  // Thrown (not returned) by createEngine: a profile that does not classify every operation and feature is a build-time defect.
  PROFILE_INCOMPLETE: 'PROFILE_INCOMPLETE',
  // The signed-in account changed while the operation ran (tokens.js): the operation stopped at its next token request, and nothing was
  // sent with the new account's token. `retry` is true: run it again and it runs as the account signed in then. `outcome` is that of
  // any stopped operation - 'nothing' for a read, 'unknown' for one that may have written before it stopped.
  IDENTITY_CHANGED: 'IDENTITY_CHANGED',
  // A run handed back a value that is not plain data - a Map, a typed array, a class instance, a cycle. An operation answers plain
  // JSON data in every run, token or not; once a run holds a token, the redaction scope (redaction.js) could not take it out of such a
  // value either. The value is refused, not handed back. `outcome` is 'nothing' for a read-only operation and 'unknown' for one that
  // mutates: whatever it changed did happen, but its answer was not handed back.
  NOT_PLAIN_DATA: 'NOT_PLAIN_DATA',
});

// The facts an engine error carries for the safe projection (safe-envelope.js) beside its message and details - for example the
// structured findings of an invalid input, whose full-mode message is free text. Held under a symbol, as a non-enumerable property, so
// it is never serialised, never spread into a copy, and never mistaken for a detail.
const SAFE = Symbol('engine.safe');

// The codes a read session's fault (gates/session-fault.js) is raised with, which a faulted run's failure names as `details.faultCode`
// (native-views.js faultFailure) and the safe projection keeps: a closed list, so the safe answer never carries a code it does not
// define. A fault with any other code, or none (a TypeError the session root raises), is named SESSION_FAULTED.
// engine/tests/refusal-fault-sink.test.js holds it to the codes the refusal sites raise.
const SESSION_FAULT_CODES = Object.freeze([
  'READ_CONTINUATION_UNISSUED', 'READ_CONTINUATION_UNFINISHED', 'READ_ONLY_SESSION_WRITE_REFUSED', 'SESSION_CLOSED',
  'SESSION_ARGUMENT_UNAPPROVED', 'SESSION_RESULT_UNAPPROVED', 'SESSION_SURFACE_UNAPPROVED', 'SESSION_READ_FAILED',
  'SESSION_SIGNATURE_FOREIGN', 'SESSION_DISPATCH_UNOBSERVED', 'SESSION_TARGET_UNPINNED', 'SESSION_AUDIENCE_UNSERVED',
  'SESSION_HOST_SIGNING_UNSUPPORTED', 'SESSION_SIGNER_BINDING_MISMATCH', 'SESSION_REAUTH_REQUIRED', 'READ_ONLY_SURFACE_INCOMPLETE', 'APP_THEME_READ_INCOMPLETE', 'gate-scope-refused', 'SESSION_FAULTED',
]);

/**
 * @param {string} code
 * @param {string} message
 * @param {{ retry?: boolean, outcome?: Outcome, details?: object, cause?: unknown, safe?: object }} [extra]
 * @returns {EngineError}
 */
function engineError(code, message, extra = {}) {
  const error = { code, message, retry: extra.retry === true, outcome: extra.outcome || 'nothing' };
  if (extra.details !== undefined) error.details = extra.details;
  if (extra.cause !== undefined) Object.defineProperty(error, 'cause', { value: extra.cause, enumerable: false });
  if (extra.safe !== undefined) Object.defineProperty(error, SAFE, { value: extra.safe, enumerable: false });
  return error;
}

module.exports = { CODES, SAFE, SESSION_FAULT_CODES, engineError };
