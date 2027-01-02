'use strict';
// What is known of a request the grant boundary (grant-boundary.js) screened that did not complete, and the words it is said in.
const { isServiceProtectionRefusal, createNotDispatched, writeNotDispatched } = require('../../transport/answer-evidence.js');

const is2xx = (res) => !!res && typeof res.status === 'number' && res.status >= 200 && res.status < 300;

const PARTIAL = 'The refused request was not sent. An earlier role create, privilege replacement or individual membership add may already have succeeded. Remaining operations were withheld; the run is incomplete.';
const LOST_CREATE = 'The role create was sent but could not be confirmed; replacement and assignments were withheld.';

// What is known about a screened request that did not complete, said from the evidence of its dispatch and its answer, never from its
// status class alone: `blocked` it was not sent (the view refused it, or the transport proved it never left); `rejected` the service
// answered a definitive refusal (a 4xx; a 429 only with the service protection limits' code, http-client.js isAmbiguousAnswer);
// `unconfirmed` it was answered but not in a way that says whether it ran (a 5xx, any other 429); `uncertain` whether it even left is
// unknown (a transport failure); `invalid` it succeeded with a result other than the one this build checked. The first outcome of a call
// is kept: a later write the SDK attempts after it (a fallback) is refused, and does not change what is said.
const TAIL = { persona: 'Remaining operations were withheld; the run is incomplete.', additive: 'Earlier changes may remain; the run is incomplete.' };
function outcomeText(outcome, call) {
  const tail = TAIL[call];
  switch (outcome && outcome.kind) {
    case 'rejected': return `The request was sent and the service rejected it (HTTP ${outcome.status}). Earlier changes may remain; ${call === 'persona' ? 'remaining operations were withheld; ' : ''}the run is incomplete.`;
    case 'unconfirmed': return `The request was sent but its result could not be confirmed; it may have been applied. ${tail}`;
    case 'uncertain': return `The request may have been sent; its result could not be confirmed. ${tail}`;
    case 'invalid': return `The request was sent, but its result did not match what this build checked; it may have been applied. ${tail}`;
    default: return call === 'persona' ? PARTIAL : 'The refused request was not sent. Changes already sent may remain; the run is incomplete.';
  }
}
const is4xx = (status) => typeof status === 'number' && status >= 400 && status < 500;
// The outcome of an answer the transport returned (`{ status, headers, body }`, http-client.js deliver), or null for a success.
function answerOutcome(res) {
  if (is2xx(res)) return null;
  const status = res && res.status;
  if (status === 429) return isServiceProtectionRefusal({ statusCode: 429, body: res.body }) ? { kind: 'rejected', status } : { kind: 'unconfirmed', status };
  if (is4xx(status)) return { kind: 'rejected', status, message: serviceMessage(res.body) };
  return { kind: 'unconfirmed', status };
}
// The service's own words for a rejection, so the author sees why (an OData error, `{ "error": { "code": "0x80040220", "message": "..." } }`).
const serviceMessage = (body) => {
  const e = body && typeof body === 'object' ? body.error || body.Error : undefined;
  return e && typeof e.message === 'string' && e.message.trim() ? e.message.trim().replace(/\.$/, '') : undefined;
};
// A thrown send is `blocked` only when the transport proved it never left (a create's mark, or any other write's); else whether it
// left is unknown. The view's transport is the SDK's own, which wraps whatever the HTTP client threw in its ConnectionError and keeps
// the client's Error as its `cause` (http-client.js transportError), so the mark is looked for on the error and on its causes. The
// marks are private fields (answer-evidence.js): a wrapper can carry one along, never make one.
const causes = (error) => { const out = []; for (let e = error, n = 0; e && typeof e === 'object' && n < 4; e = e.cause, n += 1) out.push(e); return out; };
const thrownOutcome = (error) => (causes(error).some((e) => createNotDispatched(e) || writeNotDispatched(e)) ? { kind: 'blocked' } : { kind: 'uncertain' });
// What a persona call says of its role create when the create's own result is not known: sent (an answer came that does not confirm
// it), or perhaps sent (the transport cannot say whether it left).
const createText = (outcome) => (outcome && outcome.kind === 'uncertain' ? UNCERTAIN_CREATE : LOST_CREATE);
const UNCERTAIN_CREATE = 'The role create may have been sent; its result could not be confirmed; replacement and assignments were withheld.';

// Why a grant admitted without a key, because its role held it, is not let through now.
const unheldReason = ({ unheld, unread }) => {
  const tables = unheld.map((g) => `'${g.table}'`).join(', ');
  return unread ? `what this role holds now could not be read completely, so its access to ${tables} needs approval`
    : `this role no longer holds the access to ${tables} it held when this build checked it, so granting it needs approval`;
};

class GrantBoundaryRefusal extends Error {
  constructor(message) {
    super(`the build withheld this request: ${message}`);
    this.name = 'GrantBoundaryRefusal';
    this.code = 'GRANT_BOUNDARY_REFUSED';
  }
}

module.exports = { GrantBoundaryRefusal, is2xx, PARTIAL, LOST_CREATE, outcomeText, answerOutcome, thrownOutcome, createText, unheldReason };
