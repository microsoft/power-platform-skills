'use strict';
// What a failed send proves about its dispatch, kept on the answer the HTTP client policy reads, so the policy's retry loops
// (http-client.js, and the command line's raw loop, host/dataverse-auth.js dataverseRequest) decide on the evidence and not on
// words alone.
//
// The answer shape (legacy-request.js) carries a failure as words: `{ error, code?, incompleteResponse?, statusCode? }`. Those
// words are what the older socket (host/dataverse-auth.js makeRequest) said, and the loops re-send by them: the raw loop re-sends
// every failure but a POST cut off after its status, the policy every failure its words call transient. That was right for the
// older socket, whose every failure was one Node reported. The port can also end a send on a verdict of its own - an answer it
// cannot read under its limits, an outcome that broke the port's contract, a deadline - and words alone cannot tell such a
// failure from one Node reported. So legacy-request.js stamps every failure it answers with the port's evidence:
//   { kind: 'not-sent' | 'no-answer', cause, phase?, status?, diagnosed }
// `diagnosed` is true when the words are the ones the host's socket gave the failure (describeFailure), so the older socket
// would have said the same and its retry rule still holds; false when the port decided it alone.
//
// mayResend is the rule both loops apply on top of their own: a failure may be sent again only when nothing was dispatched
// (not-sent), or when Node reported it (diagnosed) - then exactly as before. A not-sent the port decided alone because the
// invocation itself ended - cancelled, or past its one deadline - is not sent again either: every later send would end the same
// way, so the loops stop there instead of spending their attempts. A failure the port alone decided after dispatch was
// possible is never re-sent, whatever its words: the request may have been applied, and the older socket never gave that failure,
// so no rule of its own covers it. An answer with no evidence (the older socket's, or a test's) is judged as it always was.
//
// The evidence is held in a private class field stamped on the answer, never as a property (see context/request-scope.js for the
// idiom and why): no socket, observer or wrapper can read it, forge it or carry it to another answer by copying, and the field
// lives on the answer, so this module keeps no table (the engine's no-module-state rule). A copy of an answer carries none, so it
// is judged as an older socket's answer was.

class Stamp {
  constructor(target) { return target; }
}
// failure answer -> frozen evidence
class EvidenceMark extends Stamp {
  #evidence;
  constructor(target, evidence) { super(target); this.#evidence = evidence; }
  static read(target) { return target !== null && typeof target === 'object' && #evidence in target ? target.#evidence : null; }
}

/**
 * Stamp a failure answer that legacy-request.js made with what the port's outcome proves. The answer is a fresh object of its own.
 * @param {object} answer
 * @param {{ kind: 'not-sent' | 'no-answer', cause: string, phase?: string, status?: number, diagnosed: boolean }} evidence
 * @returns {object} `answer`
 */
function stampAnswerEvidence(answer, evidence) {
  new EvidenceMark(answer, Object.freeze({
    kind: evidence.kind,
    cause: evidence.cause,
    ...(evidence.phase !== undefined ? { phase: evidence.phase } : {}),
    ...(evidence.status !== undefined ? { status: evidence.status } : {}),
    diagnosed: evidence.diagnosed === true,
  }));
  return answer;
}

/** The evidence stamped on a failure answer, or null for an answer that carries none. */
function answerEvidence(answer) {
  return EvidenceMark.read(answer);
}

// 429 answer -> the Retry-After values its socket read from the reply. The headers a caller is handed are the view the older socket saw (Node's
// request client kept the first 1000 lines, legacy-request.js answerHeaderView), so a Retry-After past them was not seen; the raw
// request's send rule (rawRequestRules) still reads it, from this field, without the caller's view growing by a line.
class RetryAfterMark extends Stamp {
  #values;
  constructor(target, values) { super(target); this.#values = values; }
  static read(target) { return target !== null && typeof target === 'object' && #values in target ? target.#values : null; }
}

/** Stamp a 429 answer that legacy-request.js made with the Retry-After values its socket read from the reply (an empty list for none). */
function stampRetryAfter(answer, values) { new RetryAfterMark(answer, Object.freeze([...values])); return answer; }
/** The Retry-After values stamped on a 429 answer, or null for an answer that carries none. */
function answerRetryAfter(answer) { return RetryAfterMark.read(answer); }

// a raw POST's attempt headers (a fresh object of its own) -> the capture its socket runs for it (host/raw-post-send.js); null for
// unmarked headers. Any request made with that headers object carries the mark - through a seam that hands the options on or copies
// them ({ ...options } keeps it), or a caller that reuses it - and nothing that lists, prints or compares them sees it: no property is added.
class CaptureMark extends Stamp {
  #capture;
  constructor(target, capture) { super(target); this.#capture = capture; }
  static read(target) { return target !== null && typeof target === 'object' && #capture in target ? target.#capture : null; }
}
function markRawPostCapture(headers, capture) { new CaptureMark(headers, capture); return headers; }
function rawPostCapture(headers) { return CaptureMark.read(headers); }

/** Whether a failure answer may be sent again, by its evidence (see the header); true for an answer that carries none. */
function mayResend(answer) {
  return RAW_REQUEST.resendableBy(EvidenceMark.read(answer));
}

/**
 * Whether a failed SAFE read may be sent again: a bodyless GET, whose repeat cannot apply anything (RFC 9110 section 9.2.1,
 * https://www.rfc-editor.org/rfc/rfc9110#section-9.2.1; an OData function has no side effects either, OData 4.01 Part 1 section
 * 11.5.1). Whether it was dispatched does not matter then, so a failure the port decided alone after dispatch was possible is
 * judged by its words, as the older socket's always were - but a failure that ended the invocation itself (cancelled, or past its
 * one deadline) is still not sent again: every later send would end the same way.
 */
function mayResendSafeRead(answer) {
  const evidence = EvidenceMark.read(answer);
  if (evidence === null || evidence.diagnosed) return true;
  return evidence.cause !== 'cancelled' && evidence.cause !== 'timeout';
}

// A ROW CREATE at one of the two collections whose rows a build mints an id for before it sends: an unconditional POST of a new view
// or of a new form or dashboard, to the collection at the organisation's API root. Read from the request's method and the PATHNAME
// the host's URL parser gives (so the query never takes part, and no body, id or error text is read):
//   POST /api/data/v9.2/savedqueries                            a create
//   POST /api/data/v9.0/savedqueries?$select=savedqueryid       a create (the SDK asks for the new id back; the query is not the path)
//   POST /api/data/v9.0/systemforms/                            a create: a trailing slash names the same collection
// and none of these, which keep their own rules:
//   PATCH /api/data/v9.2/savedqueries(<id>)                     a keyed row (an update or an upsert)
//   POST  /api/data/v9.2/savedqueries(<id>)/Microsoft.Dynamics.CRM.<action>    a bound action
//   POST  /api/data/v9.2/systemforms(<id>)/<navigation>/$ref    a navigation property
//   POST  /api/data/v9.2/$batch                                 a batch (sent once already, whatever it carries)
//   POST  /api/data/v9.2/savedqueryvisualizations               another collection: no general guess at what else creates a row
//   POST  /contoso/api/data/v9.2/savedqueries                   not at the organisation's API root
// Such a create carries the id the build reserved, but that id is no proof the first send failed and no licence to send it
// again: a POST the service may have applied, sent a second time, either makes the row twice or is refused against the row the
// first one made - and that refusal then reads as if nothing was written. Matched without regard to case, the safe side: a
// spelling the service might route to the collection is never re-sent on an answer that does not prove it was refused.
// See https://learn.microsoft.com/power-apps/developer/data-platform/webapi/create-entity-web-api
const ROW_CREATE_PATH = /^\/api\/data\/v\d+\.\d+\/(?:savedqueries|systemforms)\/?$/i;

// The conditional headers that make a POST something other than the plain create this rule is about (an upsert's If-Match, a
// create-only If-None-Match): such a POST keeps the rules every other request has.
const CONDITIONAL_HEADER = /^if-(?:none-)?match$/i;

/** Whether `method` at `pathname` (a URL's path, without its query), with the request's `headers` (an object, or the list of its names the client already took), is an unconditional row create at those collections (see above). */
function isRowCreate(method, pathname, headers) {
  return method === 'POST' && typeof pathname === 'string' && ROW_CREATE_PATH.test(pathname) && !(Array.isArray(headers) ? headers : Object.keys(headers || {})).some((name) => CONDITIONAL_HEADER.test(name));
}

// A BULK CREATE: the bound action `CreateMultiple` on a table's collection, which inserts every row of its `Targets` in one request - the
// SDK's createRecordsBulk, which the build's sample data is seeded through (seedRecordGraph). Read from the method and the PATHNAME only:
//   POST /api/data/v9.0/contoso_projects/Microsoft.Dynamics.CRM.CreateMultiple     a bulk create (the SDK's spelling)
//   POST /api/data/v9.2/contoso_projects/CreateMultiple                            matched too: the safe side, whatever the service routes
// The rows carry no id the build reserved, so nothing tells a replay from a first insert: a 502/503/504 from a gateway, a timeout or a reset
// can sit in front of an insert that COMMITTED, and the same request sent again inserts every row a second time. Measured offline with the
// pinned SDK: a 504 then a 200 left two rows named A and handed back only the second id, as a clean seed. So it is sent once on such an answer
// whatever the SDK says of its writes (writesOnce), and its failure goes back to the caller as it came. Unlike a row create it is never
// marked as a lost create answer (CREATE_ANSWER_LOST): that convention is for a create that keeps an id it sent, and this one sends none.
// Unlike a row create, a condition header (If-Match, If-None-Match) does not take it out of the rule: a condition on a collection action
// names no row a replay could be told apart by, so `If-Match: *` in front of a committed insert makes the replay insert every row again too.
// See https://learn.microsoft.com/power-apps/developer/data-platform/bulk-operations
const BULK_CREATE_PATH = /^\/api\/data\/v\d+\.\d+\/[A-Za-z_][A-Za-z0-9_]*\/(?:Microsoft\.Dynamics\.CRM\.)?CreateMultiple\/?$/i;

/** Whether `method` at `pathname` is a bulk create (see above), whatever headers the request carries. */
function isBulkCreate(method, pathname) {
  return method === 'POST' && typeof pathname === 'string' && BULK_CREATE_PATH.test(pathname);
}

/**
 * Whether a failed ROW CREATE may be sent again: only when the port's own evidence proves nothing was dispatched (not-sent - a
 * name that did not resolve, a connection never opened; Node's words for it change nothing), and not because the invocation itself
 * ended (cancelled, or past its one deadline). Stricter than mayResend: a failure with no evidence (the older socket's reset, which
 * cannot say whether the request left) and a no-answer whose words are Node's (`diagnosed`) are not proof that the service never
 * saw the create, so neither is sent again; the caller reports the outcome as unknown instead.
 */
function provedNotDispatched(answer) {
  const evidence = EvidenceMark.read(answer);
  return evidence !== null && evidence.kind === 'not-sent' && evidence.cause !== 'cancelled' && evidence.cause !== 'timeout';
}

// The SDK's trusted-host convention for a create whose answer was lost (read by the bundled SDK under the symbol below; the
// real bundle's handling of it is pinned by model-apps' scripts/tests/lost-create-resend.test.js and sdk-http-client.test.js):
// an own, non-enumerable, non-writable, non-configurable data property under this registered symbol, value exactly `true`, on the
// transport Error the client throws for a row create. The SDK then stops that create with a typed "outcome unknown" error that
// keeps the sent id, instead of a bare connection failure, and may (for a view, only when the push grants it) read that id once
// to prove the row is the one sent. The mark carries nothing - no id, body, header or credential - and claims no delivery or
// ownership; it is never consent. A host that does not mark keeps today's behaviour.
const CREATE_ANSWER_LOST = Symbol.for('cds-maker-sdk.createAnswerLost');
const SUCCESS = (status) => Number.isInteger(status) && status >= 200 && status <= 299;

/**
 * Whether a failed ROW CREATE's answer was LOST, so its outcome is unknown: the request may have been handed off and applied, and
 * no answer says whether it was. Only two shapes qualify:
 *   - a reset before any of the answer was read (the connection that may have carried the request was dropped), and
 *   - a successful (2xx) answer whose status line arrived and whose body was then cut off.
 * Never a no-start (not-sent), a cancelled or expired invocation, a port verdict before headers ('other', 'tls', a DNS cause), or an
 * interrupted refusal (a 4xx/5xx status seen): each of those either proves nothing left or already says how it ended.
 * With the port's evidence (stampAnswerEvidence) it decides; an answer without it (the older socket's) is read by its words:
 *   { error: 'socket hang up' }                                    reset before headers (Node's words, no code)
 *   { error: 'read ECONNRESET', code: 'ECONNRESET' }                reset before headers
 *   { error: 'aborted', incompleteResponse: true, statusCode: 204 } a 2xx cut off
 *   { error: 'Request timed out after 300000ms', code: 'ETIMEDOUT' } NOT a loss: a local timeout ended it
 *   { error: 'Client network socket disconnected before secure TLS connection was established', code: 'ECONNRESET' }
 *                                                                  NOT a loss: the TLS handshake never finished, so nothing was sent
 *   { error: 'connect ECONNRESET 203.0.113.10:443', code: 'ECONNRESET' } NOT a loss: the TCP connect was reset
 */
function createAnswerLost(answer) {
  if (answer === null || typeof answer !== 'object') return false;
  const evidence = EvidenceMark.read(answer);
  if (evidence !== null) {
    if (evidence.kind !== 'no-answer' || evidence.cause === 'cancelled' || evidence.cause === 'timeout') return false;
    return answer.incompleteResponse === true ? SUCCESS(answer.statusCode) : evidence.cause === 'reset';
  }
  if (answer.code === 'ETIMEDOUT' || answer.code === 'ABORT_ERR' || /^Request timed out/.test(String(answer.error))) return false;
  if (answer.incompleteResponse === true) return SUCCESS(answer.statusCode);
  if (PRE_CONNECT_RESET.test(String(answer.error))) return false;
  return answer.code === 'ECONNRESET' || (answer.code === undefined && answer.error === 'socket hang up');
}
// Node's words for a reset before the connection could carry the request: in the TLS handshake, or of the TCP connect itself.
const PRE_CONNECT_RESET = /before secure TLS connection was established|^connect E/;

// A row create's transport Error whose answer the port's evidence proves was never dispatched (not-sent, whatever ended it: a name
// that did not resolve, a connection never opened, an invocation cancelled or past its deadline before the hand-over). The build
// reads it (transport/unanswered-create.js unansweredCreateOf) so that such a create, which cannot have been applied, keeps the ordinary retry
// rules, while a create that may have been applied is final. Held, like the evidence, in a private field: nothing can forge it.
class NotSentMark extends Stamp {
  #notSent;
  constructor(target) { super(target); this.#notSent = true; }
  static has(target) { return target !== null && typeof target === 'object' && #notSent in target; }
}

/**
 * Mark the freshly constructed transport Error `error` of a failed ROW CREATE by what its `answer` proves: a lost create answer
 * (CREATE_ANSWER_LOST, for the SDK) or a create never dispatched (NotSentMark, for the build). `answer` is falsy for any other
 * request, which is never marked. Answers `error`.
 */
function markRowCreateFailure(error, answer) {
  if (answer === null || typeof answer !== 'object') return error;
  if (createAnswerLost(answer)) Object.defineProperty(error, CREATE_ANSWER_LOST, { value: true });
  else if ((EvidenceMark.read(answer) || {}).kind === 'not-sent') new NotSentMark(error);
  return error;
}

// A failed bulk create whose answer had BEGUN: its status line arrived, so the request was dispatched and may have been applied, whatever words or
// code the failure then carries - a connection can break, and be described as a reset or even as a name that did not resolve, after the headers.
// Read from the structure the client was handed, never from words: the older socket's `{ error, code?, incompleteResponse: true, statusCode: 200 }`
// (host/dataverse-auth.js makeRequest, a body cut off), or the port's evidence of a no-answer during the body, or one that names a status:
//   { kind: 'no-answer', cause: 'dns-temporary', phase: 'during-body', status: 200, diagnosed: true }
// The mark holds that phase and status, frozen, so the build (transport/unanswered-create.js createProvedUnsent) lets evidence of dispatch dominate:
// no code or words then prove the insert never left. Held in a private field, like the other marks: nothing can forge it.
class AnswerBegunMark extends Stamp {
  #begun;
  constructor(target, begun) { super(target); this.#begun = begun; }
  static read(target) { return target !== null && typeof target === 'object' && #begun in target ? target.#begun : null; }
}
const begunStatus = (answer, evidence) => (Number.isInteger(answer.statusCode) && answer.statusCode > 0 ? answer.statusCode : evidence.status);

/** Mark the transport Error `error` of a failed BULK CREATE (isBulkCreate) as one whose `answer` had begun (above), or else one it proves was never dispatched, as markRowCreateFailure does for a row create; nothing else. Answers `error`. */
function markBulkCreateFailure(error, answer) {
  if (answer === null || typeof answer !== 'object') return error;
  const evidence = EvidenceMark.read(answer) || {};
  const status = begunStatus(answer, evidence);
  if (answer.incompleteResponse === true || evidence.phase === 'during-body' || status !== undefined) new AnswerBegunMark(error, Object.freeze({ phase: 'during-body', ...(status !== undefined ? { status } : {}) }));
  else if (evidence.kind === 'not-sent') new NotSentMark(error);
  return error;
}
/** The `{ phase: 'during-body', status? }` of a bulk create's transport Error whose answer had begun (markBulkCreateFailure), or null. */
const createAnswerBegun = (error) => AnswerBegunMark.read(error);

/** Whether `error` is the transport Error of a row create (or a bulk create) the port proved was never dispatched (markRowCreateFailure, markBulkCreateFailure). */
const createNotDispatched = (error) => NotSentMark.has(error);

// A failed write other than a create whose answer the port's evidence proves was never dispatched (not-sent, whatever ended it). Its
// own mark, apart from NotSentMark, because the build reads that one only for creates (transport/unanswered-create.js) and decides
// their retry by it; this one only lets a caller say that a write which did not complete was not sent (writer/grant-boundary.js), and is
// never a licence to send again. Held in a private field, like the other marks: nothing can forge it.
class WriteNotSentMark extends Stamp {
  #notSent;
  constructor(target) { super(target); this.#notSent = true; }
  static has(target) { return target !== null && typeof target === 'object' && #notSent in target; }
}
/** Mark the transport Error `error` of a failed write other than a create whose `answer` proves it was never dispatched; `answer` is falsy for a read or a create, which is never marked. Answers `error`. */
function markWriteNotSent(error, answer) {
  if (answer !== null && typeof answer === 'object' && (EvidenceMark.read(answer) || {}).kind === 'not-sent') new WriteNotSentMark(error);
  return error;
}
/** Whether `error` is the transport Error of a write other than a create the port proved was never dispatched (markWriteNotSent). */
const writeNotDispatched = (error) => WriteNotSentMark.has(error);
// A failed write the transport itself proved never left this process, as the error its caller is handed: the SDK session's error over a transport
// Error marked by markWriteNotSent (dataverse-shim.js transportFailure), or a build lease's refusal of a call before it reached the transport
// (gates/build-ports.js), with the lease's write permission (transport/write-outcome.js; none from the session's error). TAKEN once
// (takeRefusedUnsent: `{ authority }`, else false), by the recorder of the call that made the write: a private field, so taking it runs no getter
// and no Proxy trap, and the same error handed back by another call later proves nothing.
class RefusedUnsentMark extends Stamp {
  #open = true; #authority;
  constructor(target, authority) { super(target); this.#authority = authority === undefined ? null : authority; }
  static mark(t, authority) { if (t !== null && typeof t === 'object' && !(#open in t)) new RefusedUnsentMark(t, authority); return t; }
  static take(t) { if (t === null || typeof t !== 'object' || !(#open in t) || !t.#open) return false; t.#open = false; return Object.freeze({ authority: t.#authority }); }
}
const [markRefusedUnsent, takeRefusedUnsent] = [(error, authority) => RefusedUnsentMark.mark(error, authority), (error) => RefusedUnsentMark.take(error)];
const RAW_ANSWER = Symbol('raw answer'); // the port's answer as received (legacy-request.js), read only by a change set's recorder (dataverse-requests.js toldOf)
// A failed WRITE (any method but GET) whose answer was LOST: the request may have been applied and no answer says whether. Held in a
// private field on the transport Error the client throws, so a caller that can read back what the write would have produced
// (configuration-create-writer.js) decides on this mark, never on the error's words; it carries nothing but the fact, and is never a
// licence to send again on its own. Narrower than createAnswerLost (the SDK's row-create convention): only a reset before any of the
// answer arrived. An answer whose status line arrived and whose body was then cut off - a 2xx included - is left unmarked, so every
// caller meets it exactly as before this mark existed (most of them run the step again, which reads first).
class WriteAnswerLostMark extends Stamp {
  #lost;
  constructor(target) { super(target); this.#lost = true; }
  static has(target) { return target !== null && typeof target === 'object' && #lost in target; }
}
/**
 * Whether a failed write's `answer` was lost before any of it arrived: with the port's evidence, a no-answer whose cause is a reset
 * in the before-headers phase; without it (the older socket's), Node's words for a reset that came with no status:
 *   { error: 'socket hang up' }                                       lost (Node's words, no code)
 *   { error: 'read ECONNRESET', code: 'ECONNRESET' }                  lost
 *   { error: 'aborted', code: 'ECONNRESET', incompleteResponse: true, statusCode: 201 }  NOT lost: its status arrived
 *   { error: 'Request timed out after 300000ms', code: 'ETIMEDOUT' }  NOT lost: a local timeout ended it
 *   { error: 'connect ECONNRESET 203.0.113.10:443', code: 'ECONNRESET' }  NOT lost: the connection was never made
 * An incomplete response is never lost, whatever its evidence says, and neither is a timeout, a cancellation, an answer too large to
 * read, a port verdict ('other', 'tls', a DNS cause) or a request never sent.
 */
function writeAnswerLostBeforeHeaders(answer) {
  if (answer === null || typeof answer !== 'object' || answer.incompleteResponse === true) return false;
  const evidence = EvidenceMark.read(answer);
  if (evidence !== null) return evidence.kind === 'no-answer' && evidence.cause === 'reset' && evidence.phase === 'before-headers';
  if (answer.code === 'ETIMEDOUT' || answer.code === 'ABORT_ERR' || /^Request timed out/.test(String(answer.error))) return false;
  if (PRE_CONNECT_RESET.test(String(answer.error))) return false;
  if (Number.isInteger(answer.statusCode) && answer.statusCode > 0) return false;
  return answer.code === 'ECONNRESET' || (answer.code === undefined && answer.error === 'socket hang up');
}
/** Mark the transport Error `error` of a failed write whose `answer` was lost before its headers (above); `answer` is falsy for a read, which is never marked. Answers `error`. */
function markWriteAnswerLost(error, answer) {
  if (writeAnswerLostBeforeHeaders(answer)) new WriteAnswerLostMark(error);
  return error;
}
/** Whether `error` is the transport Error of a write whose answer was lost (markWriteAnswerLost). */
const writeAnswerLost = (error) => WriteAnswerLostMark.has(error);

// THE RAW REQUEST'S SEND RULE: what one attempt of a raw request leads to (host/dataverse-auth.js dataverseRequest, the command line's
// dataverse-request.js and solution.addPage's port). Which answers send a POST again, which stop it as an unknown outcome, the exempt
// AddSolutionComponent action and the 401 token refresh are described in docs/architecture.md, "Raw POST retries". Both ports use the same decision function. It caches each fact path it requests.
// The in-memory port (evals/model-apps/suite/engine/tests/helpers/memory-environment.js) also evaluates this function's source in a
// bare V8 realm, so it is one function with no outer reference: nothing in it may be a Node global or a binding of this module.
//   https://learn.microsoft.com/power-apps/developer/data-platform/api-limits#retry-operations
function rawRequestRules() {
  // The codes of Dataverse's service protection limits, the only 429s it documents as a refusal to START a request, asking the caller to wait for `Retry-After` and send
  // it again (https://learn.microsoft.com/power-apps/developer/data-platform/api-limits): 0x80072322 number of requests ("Number of requests exceeded the limit of 6000 over
  // time window of 300 seconds."), 0x80072321 execution time, 0x80072326 concurrent requests. By `error.code`, never its words; another code (the customization lock's 0x80071151) or none is not one.
  const SERVICE_PROTECTION_CODES = Object.freeze(new Set(['0x80072322', '0x80072321', '0x80072326']));
  // A SQL deadlock victim, as the service answers it - live-captured, an HTTP 500 whose body is
  //   {"error":{"code":"0x80044150","message":" Sql error: Generic SQL error. CRM ErrorCode: -2147204784 Sql ErrorCode: -2146232060 Sql Number: 1205"}}
  // The code is the generic SQL error's, so it proves nothing alone; the service's own diagnostic trailer that ENDS its message (at
  // the start, or after a space) proves the rollback. The SQL text in front of it can quote what a maker named, so a `Sql Number: 1205`
  // anywhere else is not one. See https://learn.microsoft.com/power-apps/developer/data-platform/reference/web-service-error-codes
  const GENERIC_SQL_ERROR_CODE = '0x80044150';
  const DEADLOCK_TRAILER = /(?:^|\s)CRM ErrorCode: -?\d+ Sql ErrorCode: -?\d+ Sql Number: 1205\s*$/;
  // The exempt action, matched on the path AS SENT after the Web API root (the port's own reading of the URL it sends, its query left
  // out): the whole root segment, ASCII case-insensitive (without the `u` flag `i` folds no other letter onto ASCII), at most one
  // trailing slash. An extra leading slash, an encoded separator or letter, a bound action or a lookalike is still on the wire, and
  // whether the service would read it as the action is not established, so it is governed. The URL sent is never rewritten.
  const EXEMPT = /^AddSolutionComponent\/?$/i;
  const NO_READ = 'No single settling read can be determined; verify the action\'s effect before resending.';
  // The entity sets whose row read a POST's guidance may name: standard Dataverse tables, each set name as the Web API
  // serves it (https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/entitytypes). Anything else - another
  // table's set, an action, a custom API - is not told apart by its spelling, so it names no read.
  const KNOWN_COLLECTIONS = Object.freeze(new Set(['accounts', 'annotations', 'appmodules', 'appointments', 'connectionreferences', 'contacts', 'emails',
    'environmentvariabledefinitions', 'environmentvariablevalues', 'phonecalls', 'publishers', 'savedqueries', 'sitemaps', 'solutions', 'systemforms', 'tasks', 'teams', 'userqueries', 'webresourceset', 'workflows']));
  // A fact the port could not read (its read threw): never proof of anything.
  const UNREADABLE = Object.freeze({ unreadable: true });

  /** The older rule for a failure's evidence (the header of answer-evidence.js): true for none, or for words Node gave the failure. */
  function resendableBy(evidence) {
    if (evidence === null || evidence === undefined || evidence.diagnosed) return true;
    return evidence.kind === 'not-sent' && evidence.cause !== 'cancelled' && evidence.cause !== 'timeout';
  }
  /** Whether `rest` - the path sent after the Web API root (host/dataverse-origin.js webApiRest), null when not under it - is the exempt root action. */
  const isExempt = (rest) => typeof rest === 'string' && EXEMPT.test(rest);

  function isProtectionRefusal(res) {
    let body = res && res.statusCode === 429 ? res.body : undefined;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch { return false; } }
    const code = body && typeof body === 'object' && body.error && typeof body.error === 'object' ? body.error.code : undefined;
    return typeof code === 'string' && SERVICE_PROTECTION_CODES.has(code.toLowerCase());
  }

  // RETRY-AFTER, as RFC 9110 defines it (https://www.rfc-editor.org/rfc/rfc9110#field.retry-after): delay-seconds, or an HTTP-date in one of
  // its three forms. The forms read, with examples, are in docs/architecture.md. The clock is asked only for a date that can be one.
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const LONG_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const MONTH = MONTH_NAMES.join('|');
  const IMF_FIXDATE = new RegExp(`^(${DAYS.join('|')}), (\\d{2}) (${MONTH}) (\\d{4}) (\\d{2}):(\\d{2}):(\\d{2}) GMT$`);
  const RFC850_DATE = new RegExp(`^(${LONG_DAYS.join('|')}), (\\d{2})-(${MONTH})-(\\d{2}) (\\d{2}):(\\d{2}):(\\d{2}) GMT$`);
  const ASCTIME_DATE = new RegExp(`^(${DAYS.join('|')}) (${MONTH}) (\\d{2}| \\d) (\\d{2}):(\\d{2}):(\\d{2}) (\\d{4})$`);
  const MS_PER_DAY = 86400000;
  const daysInMonth = (y, m) => (m === 2 ? ((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28) : [4, 6, 9, 11].includes(m) ? 30 : 31);
  // Days from 1970-01-01 to the civil date y-m-d (m 1-12), and back: engine/support/time.js's arithmetic, which this self-contained
  // rule cannot require.
  function daysFromCivil(y, m, d) {
    const year = m <= 2 ? y - 1 : y, era = Math.floor(year / 400), yoe = year - era * 400, doy = Math.floor((153 * (m > 2 ? m - 3 : m + 9) + 2) / 5) + d - 1;
    return era * 146097 + yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy - 719468;
  }
  function civilFromDays(days) {
    const z = days + 719468, era = Math.floor(z / 146097), doe = z - era * 146097;
    const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
    const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100)), mp = Math.floor((5 * doy + 2) / 153), m = mp < 10 ? mp + 3 : mp - 9;
    return [yoe + era * 400 + (m <= 2 ? 1 : 0), m, doy - Math.floor((153 * mp + 2) / 5) + 1];
  }
  // The instant of a civil date and time, or null when it is no real one or falls on another weekday (`day`, 0 Sunday; -1 unchecked; 1970-01-01 was a Thursday, 4).
  function instant([y, m, d, hh, mm, ss], day) {
    if (d < 1 || d > daysInMonth(y, m) || hh > 23 || mm > 59 || ss > 60 || (ss === 60 && (hh !== 23 || mm !== 59))) return null;
    const days = daysFromCivil(y, m, d);
    if (day >= 0 && (((days % 7) + 11) % 7) !== day) return null;
    return days * MS_PER_DAY + hh * 3600000 + mm * 60000 + ss * 1000;
  }
  // The wait the Retry-After `value` (its first field value) asks for, in ms, 0 for none; `now()` answers the host's time, called at most once here.
  function waitOf(value, now) {
    if (typeof value !== 'string') return 0;
    const raw = value.replace(/^[ \t]+|[ \t]+$/g, '');
    if (/^[0-9]+$/.test(raw)) return Number(raw) * 1000;
    const month = (name) => MONTH_NAMES.indexOf(name) + 1;
    // The clock is read only for a date that is a real one (`at` not null).
    const ahead = (at, t = at === null ? undefined : now()) => (typeof t === 'number' && Number.isFinite(t) && at > t ? at - t : 0);
    let f = IMF_FIXDATE.exec(raw);
    if (f) return ahead(instant([Number(f[4]), month(f[3]), Number(f[2]), Number(f[5]), Number(f[6]), Number(f[7])], DAYS.indexOf(f[1])));
    f = ASCTIME_DATE.exec(raw);
    if (f) return ahead(instant([Number(f[7]), month(f[2]), Number(f[3].trim()), Number(f[4]), Number(f[5]), Number(f[6])], DAYS.indexOf(f[1])));
    f = RFC850_DATE.exec(raw);
    if (!f) return 0;
    const [yy, rest] = [Number(f[4]), [month(f[3]), Number(f[2]), Number(f[5]), Number(f[6]), Number(f[7])]];
    // The century needs the time; it is asked only when some century makes the date a real one on its weekday. The calendar repeats
    // every 400 years, so the four centuries a two-digit year can name decide that without a clock.
    if (![2000, 2100, 2200, 2300].some((c) => instant([c + yy, ...rest], LONG_DAYS.indexOf(f[1])) !== null)) return 0;
    const t = now();
    if (typeof t !== 'number' || !Number.isFinite(t)) return 0;
    const nowDays = Math.floor(t / MS_PER_DAY);
    const [nowYear, nowMonth, nowDay] = civilFromDays(nowDays);
    const upcoming = nowYear + ((((yy - nowYear) % 100) + 100) % 100);
    const fiftyOn = daysFromCivil(nowYear + 50, nowMonth, Math.min(nowDay, daysInMonth(nowYear + 50, nowMonth))) * MS_PER_DAY + (t - nowDays * MS_PER_DAY);
    const unchecked = instant([upcoming, ...rest], -1);
    const year = unchecked !== null && unchecked > fiftyOn ? upcoming - 100 : upcoming;
    const at = instant([year, ...rest], LONG_DAYS.indexOf(f[1]));
    return at !== null && at > t ? at - t : 0;
  }
  const asksWait = (value, now) => waitOf(value, now) > 0;
  const obsoleteDateWait = (value, now) => (ASCTIME_DATE.test(value) || RFC850_DATE.test(value) ? waitOf(value, now) : null); // null for any other text: a host's own date reader takes an asctime date, which names no zone, as local time

  // The read that settles a POST whose outcome is unknown, named by the shape of the path sent (`rest`, after the Web API root) alone.
  // A metadata create names its definition read; a known collection (KNOWN_COLLECTIONS) names its row read; anything else - another
  // set, an action, a navigation, `$batch`, a path not under the root - has no one read that says what it did.
  function settlingRead(rest) {
    if (typeof rest !== 'string') return NO_READ;
    const at = rest.endsWith('/') ? rest.slice(0, -1) : rest;
    if (/^\$batch$/i.test(at)) return 'No single settling read can be determined; verify each batch operation before resending.';
    if (/^EntityDefinitions$/i.test(at)) return 'Settle it with GET EntityDefinitions(LogicalName=\'<table>\') before resending.';
    if (/^EntityDefinitions\([^()/]*\)\/Attributes$/i.test(at)) return 'Settle it with GET EntityDefinitions(LogicalName=\'<table>\')/Attributes(LogicalName=\'<column>\') before resending.';
    if (/^RelationshipDefinitions$/i.test(at)) return 'Settle it with GET RelationshipDefinitions(SchemaName=\'<schema>\') before resending.';
    if (KNOWN_COLLECTIONS.has(at)) return `Settle it with GET ${at}(<primary-key>) before resending.`;
    return NO_READ;
  }
  /** The one line a POST whose outcome is unknown stops with; `what` is `HTTP <status>`, `incomplete response` or `transport failure`. */
  function unknownOutcomeWords(what, rest) {
    return `POST outcome unknown (${what}); this attempt was not retried. ${settlingRead(rest)}`;
  }

  /** One port's facts of one attempt (a throw kept as UNREADABLE). Both ports use the same decision function. It caches each fact path it requests.
   * What `fact.at`, `fact.keysOf`, `fact.kept` and `fact.copy` answer is in docs/architecture.md, "Raw POST retries". */
  function factsOf(supply) {
    const kept = new Map();
    const read = (key, get) => {
      if (!kept.has(key)) { try { kept.set(key, { value: get() }); } catch (error) { kept.set(key, { error }); } }
      return kept.get(key);
    };
    const isObject = (value) => value !== null && typeof value === 'object';
    const at = (path) => read(`=${JSON.stringify(path)}`, () => {
      if (path.length === 1) return supply(path[0]);
      const parent = at(path.slice(0, -1));
      if ('error' in parent) throw parent.error;
      return isObject(parent.value) ? parent.value[path[path.length - 1]] : undefined;
    });
    const keysAt = (path) => read(`#${JSON.stringify(path)}`, () => {
      const parent = at(path);
      if ('error' in parent) throw parent.error;
      return isObject(parent.value) ? Object.keys(parent.value) : [];
    });
    const answer = (got) => ('error' in got ? UNREADABLE : got.value);
    const thrown = (got) => { if ('error' in got) throw got.error; return got.value; };
    const fact = (name) => answer(at([name]));
    Object.assign(fact, { at: (...path) => answer(at(path)), keysOf: (...path) => answer(keysAt(path)), kept: (name) => thrown(at([name])) });
    fact.copy = (...path) => {
      const value = thrown(at(path));
      if (!isObject(value)) return value;
      if (Array.isArray(value)) return Array.from({ length: thrown(at([...path, 'length'])) }, (_, i) => fact.copy(...path, String(i)));
      return Object.fromEntries(thrown(keysAt(path)).map((key) => [key, fact.copy(...path, key)]));
    };
    return fact;
  }

  /** What attempt `attempt` (0-based) of `attempts` of a governed raw POST leads to, on facts alone, each asked of `fact` (factsOf, which caches each
   * fact path it requests), in a fixed order and only while it can still change the outcome (the order and the answers: docs/architecture.md). `rest` is for
   * the words only. Answers `{ act: 'retry', waitMs, refresh }` (only while an attempt remains), `{ act: 'return' }`, `{ act: 'fail' }` or `{ act: 'unknown', words }`, `sent` false only if never sent. */
  function judgeAttempt({ attempt, attempts, refreshOn401 = true, rest, fact }) {
    const last = attempt + 1 >= attempts;
    const isObject = (value) => value !== null && typeof value === 'object' && value !== UNREADABLE;
    const codeAt = (...envelope) => { const code = fact.at(...envelope, 'code'); return typeof code === 'string' ? code.toLowerCase() : undefined; };
    const retry = (waitMs, refresh = false, sent = true) => ({ act: 'retry', waitMs, refresh, sent });
    const handBack = { act: 'return', sent: true };
    const unknown = (what) => ({ act: 'unknown', words: unknownOutcomeWords(what, rest), sent: true });
    const stamped = fact('evidence');
    if (stamped === UNREADABLE) return unknown('transport failure');
    let kind;
    let cause;
    if (stamped) {
      // A status, or a body that had begun, proves the request was dispatched - not that it completed - whatever else is stamped.
      if (fact('evidence.status') !== undefined) return unknown('incomplete response');
      const phase = fact('evidence.phase');
      if (phase === 'during-body' || phase === UNREADABLE) return unknown('incomplete response');
      kind = fact('evidence.kind');
      if (kind === 'not-sent') cause = fact('evidence.cause');
    }
    const failed = fact('error') !== undefined;
    const cut = fact('incompleteResponse');
    if (cut === UNREADABLE || Boolean(cut)) return unknown('incomplete response');
    const status = fact('statusCode');
    if (failed || stamped) {
      if (status !== undefined && status !== null) return unknown('incomplete response');
      if (kind === 'not-sent') {
        // Never sent, but the invocation itself ended (cancelled, or past its one deadline): every later send would end the same way.
        if (typeof cause !== 'string' || cause === 'cancelled' || cause === 'timeout' || last) return { act: 'fail', sent: false };
        return retry(0, false, false);
      }
      // A failure with no evidence, or one after the request may have left: Node's words for it do not say whether it was applied.
      return unknown('transport failure');
    }
    if (status === UNREADABLE) return unknown('transport failure');
    if (status === 401) return refreshOn401 && !last ? retry(0, true) : handBack;
    if (status === 429) {
      if (last || !isObject(fact.at('data', 'error')) || !SERVICE_PROTECTION_CODES.has(codeAt('data', 'error'))) return handBack;
      const kept = fact('retryAfter');
      let value = Array.isArray(kept) ? kept[0] : undefined;
      // The public headers' field, its name in any case (a test double's may not be lowercased), the first of a list.
      const name = kept === undefined && isObject(fact('headers')) ? [].concat(fact.keysOf('headers')).find((key) => typeof key === 'string' && key.toLowerCase() === 'retry-after') : undefined;
      if (name !== undefined) value = Array.isArray(fact.at('headers', name)) ? fact.at('headers', name, '0') : fact.at('headers', name);
      return asksWait(value === UNREADABLE ? undefined : value, () => fact('now')) ? retry(2000 * (attempt + 1)) : handBack;
    }
    if (status === 500) {
      // The deadlock victim's body (above). OData's envelope is `error`; some surfaces capitalise it as `Error`.
      const envelope = isObject(fact.at('data', 'error')) ? ['data', 'error'] : ['data', 'Error'];
      const message = isObject(fact.at(...envelope)) && codeAt(...envelope) === GENERIC_SQL_ERROR_CODE ? fact.at(...envelope, 'message') : undefined;
      if (typeof message !== 'string' || !DEADLOCK_TRAILER.test(message)) return unknown('HTTP 500');
      return last ? handBack : retry(2000 * (attempt + 1));
    }
    if (Number.isInteger(status) && status >= 500 && status <= 599) return unknown(`HTTP ${status}`);
    return handBack;
  }

  return Object.freeze({ SERVICE_PROTECTION_CODES, UNREADABLE, resendableBy, isExempt, isProtectionRefusal, asksWait, obsoleteDateWait, settlingRead, unknownOutcomeWords, factsOf, judgeAttempt });
}
const RAW_REQUEST = rawRequestRules();

const { SERVICE_PROTECTION_CODES } = RAW_REQUEST;
const isServiceProtectionRefusal = RAW_REQUEST.isProtectionRefusal;

// A row create (isRowCreate) the SDK raised as HTTP 429 (its ConnectionError: the full `url`, the body as `cause`, no method - so the create is told by its query, a single selected column, e.g. the id `?$select=savedqueryid` (which column is not checked);
// a read of the collection asks for more), in the maker's words, or null. Only the service protection limits' 429 with no earlier send of it left in doubt (`earlierAmbiguous`, http-client.js HTTP_SEND_HISTORY) says no attempt created the row; any other is a rate limit, not a rollback (RFC 6585 section 4).
function rateLimitedCreate(error, kind, name, id) {
  const path = error && error.statusCode === 429 && typeof error.url === 'string' ? /^[a-z][\w+.-]*:\/\/[^/?#]*([^?#]*)(\?[^#]*)?/i.exec(error.url) : null;
  if (!path || !/^\?\$select=\w+$/.test(path[2] || '') || !isRowCreate('POST', path[1], [])) return null;
  const history = error.cause !== null && typeof error.cause === 'object' ? error.cause[Symbol.for('power-platform-skills.http-send-history')] : null;
  if (isServiceProtectionRefusal({ statusCode: 429, body: error.cause }) && history && history.earlierAmbiguous === false) return { refused: true, words: 'Dataverse rate-limited this create (HTTP 429). No attempt created the row. Wait before running the build again.' };
  return { refused: false, words: `The create of ${kind} '${name}' returned HTTP 429 (Too Many Requests). That answer does not confirm whether the row at ${id} was created. The build stopped rather than sending the create again. Keep the workspace.` };
}

// THE SEND RULE OF A TYPED SDK'S WRITE. An SDK that answers typed push outcomes (engine/transport/push-result.js answersTypedOutcomes) reports a
// write whose answer it could not read as `unknown`, never re-sends it, and the plugin then stops on it rather than adopting whatever landed. A
// re-send underneath it, by this client, would defeat that: the SDK would read the answer of a SECOND send as the answer to its one write, and a
// write that ran twice (a 5xx in front of a write that committed; a lock 429, which measured live does not prove the request did not run) would
// be reported as one clean write. So the compat facade marks every write such an SDK sends (push-result.js sendsWritesOnce), and the client
// (http-client.js `call`) sends a marked write ONCE, but for: the service protection refusal that asked for a wait (refusedUnstarted: HTTP 429,
// one of SERVICE_PROTECTION_CODES, and a positive `Retry-After` - the documented answer to a request the service did not run, see the link
// above; a 429 asking no wait is not that answer, so nothing proves it did not start); a 401, refused before it ran (the token is refreshed and
// the write sent again, as any request is); a send proved never to have left (provedNotDispatched); and a publish or an app delete that SQL chose as
// a deadlock victim, which were measured to be safe to send again (http-client.js DEADLOCK_WAITS_MS). Every other answer - lost, 408, 5xx (another
// write's deadlock victim included), the customization lock's 429 - is handed back as it came.
// A registered symbol: the facade and the client are loaded from different files (and the client's tests load it in a bare context), so the
// mark must be the same key in each. Read as an own DATA property only, so an accessor runs no caller code.
const WRITE_ONCE = Symbol.for('power-platform-skills.model-apps.typed-write-once');
function writesOnce(options) {
  if (options === null || typeof options !== 'object') return false;
  try {
    const own = Object.getOwnPropertyDescriptor(options, WRITE_ONCE);
    return own !== undefined && own.value === true;
  } catch {
    return false;
  }
}
const refusedUnstarted = (res, askedMs) => res.statusCode === 429 && askedMs > 0 && isServiceProtectionRefusal(res);

// A privilege or membership write the grant boundary checked (engine/build/writer/grant-boundary.js) is sent ONCE, whatever answers it -
// no resend on a transport failure, a 5xx or a 429, and no token refresh on a 401: what was checked is one dispatch. The mark is an own
// enumerable data property under a registered symbol, as WRITE_ONCE is, because the layers between the boundary and the client (the
// scope views of engine/context/scope-lineage.js) hand on a spread copy of the options, which keeps such a key and drops the request
// scope the boundary's object carried. A mark anyone else sets can only make a request be sent fewer times.
const GRANT_ONCE = Symbol.for('power-platform-skills.model-apps.grant-write-once');
function grantsOnce(options) {
  if (options === null || typeof options !== 'object') return false;
  try {
    const own = Object.getOwnPropertyDescriptor(options, GRANT_ONCE);
    return own !== undefined && own.value === true;
  } catch { return false; }
}

module.exports = {
  stampAnswerEvidence, answerEvidence, stampRetryAfter, answerRetryAfter, markRawPostCapture, rawPostCapture, mayResend, mayResendSafeRead, isRowCreate, isBulkCreate, provedNotDispatched, createAnswerLost, markRowCreateFailure, markBulkCreateFailure, createNotDispatched, markWriteNotSent, writeNotDispatched, markRefusedUnsent, takeRefusedUnsent, RAW_ANSWER, createAnswerBegun, markWriteAnswerLost, writeAnswerLost, SERVICE_PROTECTION_CODES, isServiceProtectionRefusal, rateLimitedCreate,
  WRITE_ONCE, writesOnce, refusedUnstarted, GRANT_ONCE, grantsOnce, rawRequestRules, RAW_REQUEST,
};
