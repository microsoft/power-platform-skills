'use strict';
// The answers by which an environment says that it cannot host business rules (./rule-settlement.js). Ported from sdk-build (isConfirmedBusinessRuleRefusal, isBusinessRuleMemberUrl), which
// does not export them; the comments there explain each condition. The SDK throws the answer as
//   Error 'HTTP 400 from <url>: ...' { code: 'CONNECTION_ERROR', statusCode: 400, url, cause: <the response body> }
// and the plugin's client marks that body with HTTP_SEND_HISTORY ({ sends, earlierAmbiguous }).

const { HTTP_SEND_HISTORY } = require('../../transport/http-client.js');
const { causeChain, leavesOutcomeOpen, isTypedFinal } = require('./workflow-drive.js');

const BUSINESS_RULE_MEMBER = 'Microsoft.Dynamics.CRM.CreateProcessWithWfomJson';
const SWITCHED_OFF_CODE = '0x80040216';

// `url` is the host's URL port (engine/ports/url.js): null where `new URL(text, base)` threw before. The `try` covers the string
// conversion as the released one did: a `url` no conversion reads (no prototype, a throwing toString) answers false, and on a failed
// create that keeps the create's own failure rather than replacing it with the conversion's.
function isBusinessRuleMemberUrl(url, { parse }) {
  let parsed;
  try { parsed = parse(String(url), 'https://placeholder.invalid'); } catch { return false; }
  if (!parsed) return false;
  return parsed.pathname.endsWith(`/${BUSINESS_RULE_MEMBER}`);
}

function isConfirmedBusinessRuleRefusal(err, url) {
  const chain = causeChain(err);
  if (leavesOutcomeOpen(chain)) return false;
  const answered = chain.find((e) => (e.statusCode != null ? e.statusCode : e.status) === 400 && isBusinessRuleMemberUrl(e.url, url));
  const body = answered && answered.cause;
  if (!body || typeof body !== 'object') return false;
  const code = body.error && body.error.code;
  if (typeof code !== 'string' || code.toLowerCase() !== SWITCHED_OFF_CODE) return false;
  const history = body[HTTP_SEND_HISTORY];
  return Boolean(history) && history.earlierAmbiguous === false;
}

/** The missing-member answer (BUSINESS_RULE_API_UNAVAILABLE), or the confirmed switched-off 400 - never on a typed final error (isTypedFinal: the rule may stand). */
function isRefusedAvailability(err, url) {
  const chain = causeChain(err);
  if (chain.some((e) => e.code === 'BUSINESS_RULE_LEFT_DEACTIVATED') || isTypedFinal(chain)) return false;
  return chain.some((e) => e.code === 'BUSINESS_RULE_API_UNAVAILABLE') || isConfirmedBusinessRuleRefusal(err, url);
}

module.exports = { isRefusedAvailability };
