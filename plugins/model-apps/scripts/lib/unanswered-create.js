'use strict';

// The answer of a create sent once, read from the SDK's ConnectionError: whether it says nothing of whether the create ran (unansweredCreateOf,
// for the halt that makes it final, lib/push-outcome.js unansweredCreateHalt), and the positive proof that it never left (createProvedUnsent,
// for lib/sample-insert-outcome.js). Kept apart from lib/retry-policy.js, whose readers of a failure these use, so that each stays one concern.
const { isObject, isConnectionError, isTransportBlip, typedCode, answerOf } = require('../../engine/transport/retry-policy.js');

// What came back for a CREATE the caller knows was sent once and may have been applied, when that answer says nothing of whether it ran: `{ status }` for a 408 (the
// responder had no complete request, which proves nothing of what it passed on), a 425 (an early-data refusal, RFC 8470 section 5.2), any 429 (a rate limit is not a
// rollback, RFC 6585 section 4: the HTTP client re-sends the service protection limits' own 429 itself, engine/transport/answer-evidence.js isServiceProtectionRefusal,
// and what it hands back is the last refusal, whose words lib/push-outcome.js takes from rateLimitedCreate there), or a gateway's or the service's 502, 503 or 504 —
// whatever code or Retry-After any of them carries: a lock or a transient code says the service is busy, not that this create did not run —, `{ timedOut: true }` for the
// client's own timeout, `{ timedOut: false }` for a reset once the request could have left — or null for every other failure, which keeps the rules above. Read only
// from the SDK's ConnectionError, by its status and its transport's code or words, never by a sentence of its own. NOT such an answer, because each proves the create
// did not run, or is not the transport's:
//   - a failure before the request could leave: a name that did not resolve (EAI_AGAIN), a connect that timed out or was reset, a TLS handshake that did not finish
//       Request failed: getaddrinfo EAI_AGAIN contoso.crm.dynamics.com        Request failed: connect ECONNRESET 203.0.113.10:443
//       Request failed: Client network socket disconnected before secure TLS connection was established
//     or one the port's evidence proved never dispatched (engine/transport/answer-evidence.js createNotDispatched, on the transport's error, the ConnectionError's cause);
//   - a status that is not one of these (a 500, whose proved deadlock victim the client re-sends itself, any other refusal), and a status-0 failure that is not a reset
//     or a timeout (a certificate, a credential, a refused URL).
// The caller (lib/push-outcome.js) makes such a halt final as a TYPE: the whole-build retry drafts the artifact afresh under a new id, so a landed create is made twice.
const UNANSWERED_STATUSES = Object.freeze(new Set([408, 425, 429, 502, 503, 504]));
const PRE_CONNECT_CODES = Object.freeze(new Set(['EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT']));
const PRE_CONNECT_WORDS = /\bEAI_AGAIN\b|before secure TLS connection was established|\bconnect E[A-Z]+\b/;
const TIMEOUT_CODES = Object.freeze(new Set(['ETIMEDOUT', 'ESOCKETTIMEDOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']));
const { createNotDispatched, createAnswerBegun } = require('../../engine/transport/answer-evidence.js');
function unansweredCreateOf(error) {
  if (!isObject(error) || !isConnectionError(error)) return null;
  if (UNANSWERED_STATUSES.has(error.statusCode)) return { status: error.statusCode };
  if (error.statusCode !== 0 || !isTransportBlip(error) || createNotDispatched(error.cause)) return null;
  const raised = isObject(error.cause) ? typedCode(error.cause) : null;
  const words = answerOf(error);
  if (PRE_CONNECT_CODES.has(raised) || PRE_CONNECT_WORDS.test(words)) return null;
  return { timedOut: TIMEOUT_CODES.has(raised) || /timed out/i.test(words) };
}
// POSITIVE proof that a create's request never left, for a caller that sends a create again only on it (lib/sample-insert-outcome.js): a status-0 ConnectionError the port proved
// never dispatched (createNotDispatched), or one before the connection could carry it — "getaddrinfo EAI_AGAIN|ENOTFOUND <host>", "connect ECONNREFUSED 203.0.113.10:443", "… before
// secure TLS connection was established". Unlike unansweredCreateOf's null, a failure this does not recognise is NOT proof: a 200 cut off or too large to read, or a failure the
// transport could not name ("The request failed"), may each have followed an insert the service ran. And evidence of dispatch dominates: a failure after the answer's status
// arrived (createAnswerBegun — a 200 cut off, the port's no-answer during the body) is never proof, whatever code or words it carries ("getaddrinfo EAI_AGAIN" included).
const DNS_FAILURE = /\bgetaddrinfo (?:EAI_AGAIN|ENOTFOUND)\b/;
function createProvedUnsent(error) {
  if (!isObject(error) || !isConnectionError(error) || error.statusCode !== 0 || createAnswerBegun(error.cause)) return false;
  if (createNotDispatched(error.cause)) return true;
  const raised = isObject(error.cause) ? typedCode(error.cause) : null;
  const words = answerOf(error);
  return PRE_CONNECT_CODES.has(raised) || raised === 'ENOTFOUND' || PRE_CONNECT_WORDS.test(words) || DNS_FAILURE.test(words);
}

module.exports = { unansweredCreateOf, createProvedUnsent };
