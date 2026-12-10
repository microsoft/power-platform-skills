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

/** Whether a failure answer may be sent again, by its evidence (see the header); true for an answer that carries none. */
function mayResend(answer) {
  const evidence = EvidenceMark.read(answer);
  if (evidence === null || evidence.diagnosed) return true;
  return evidence.kind === 'not-sent' && evidence.cause !== 'cancelled' && evidence.cause !== 'timeout';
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

// The codes of Dataverse's service protection limits, the only 429s it documents as a refusal to START a request, asking the caller to wait for `Retry-After` and send
// it again (https://learn.microsoft.com/power-apps/developer/data-platform/api-limits): 0x80072322 number of requests ("Number of requests exceeded the limit of 6000 over
// time window of 300 seconds."), 0x80072321 execution time, 0x80072326 concurrent requests. By `error.code`, never its words; another code (the customization lock's 0x80071151) or none is not one.
const SERVICE_PROTECTION_CODES = Object.freeze(new Set(['0x80072322', '0x80072321', '0x80072326']));
function isServiceProtectionRefusal(res) {
  let body = res && res.statusCode === 429 ? res.body : undefined;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { return false; } }
  const code = body && typeof body === 'object' && body.error && typeof body.error === 'object' ? body.error.code : undefined;
  return typeof code === 'string' && SERVICE_PROTECTION_CODES.has(code.toLowerCase());
}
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
// the write sent again, as any request is); and a send proved never to have left (provedNotDispatched). Every other answer - lost, 408, 5xx (a
// deadlock victim's included), the customization lock's 429 - is handed back as it came. The vendored bundle answers no typed outcome, so
// nothing is marked and the client sends exactly as it always did.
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
  } catch {
    return false;
  }
}

module.exports = {
  stampAnswerEvidence, answerEvidence, mayResend, mayResendSafeRead, isRowCreate, isBulkCreate, provedNotDispatched, createAnswerLost, markRowCreateFailure, markBulkCreateFailure, createNotDispatched, markWriteNotSent, writeNotDispatched, createAnswerBegun, markWriteAnswerLost, writeAnswerLost, SERVICE_PROTECTION_CODES, isServiceProtectionRefusal, rateLimitedCreate,
  WRITE_ONCE, writesOnce, refusedUnstarted, GRANT_ONCE, grantsOnce,
};
