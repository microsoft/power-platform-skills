'use strict';
// The answer rules of a managed attempt's send observer and of a dashboard create receipt (managed-feature-contract.js
// createAttemptSendObserver, which re-exports them): which answers say the service did not carry a request out, which
// request is a receipt's own create and which answer acknowledges it. Plain functions of a request and its answer, made over
// what a host hands in for the bodies and URLs they read:
//   sha256Hex(text)         the lowercase hex SHA-256 of `text` as UTF-8;
//   bytesText(bytes)        a Uint8Array's bytes as UTF-8 text;
//   absolutePathname(url)   the pathname of an absolute URL; throws for anything that is not one.
// Which bodies are bytes is decided here, the same on every host: any Uint8Array (a Node Buffer is one), whatever realm made it.
// A host's own test (Buffer.isBuffer on Node) would let the same bytes be read as bytes on one host and as a bare object on the
// other — owning a receipt's create on one and not the other, or acknowledging an answer whose body names another row because
// nothing in it was read. A body that is neither text nor bytes is taken as the object it is.

const { canonicalJson, normalizeGuid } = require('../contract/declared-reconcile.js');
const { PORT_MISSING } = require('../support/required-ports.js');

// %TypedArray%.prototype[@@toStringTag] answers the kind of a typed array from its internal slot, and undefined for anything else:
// unlike `instanceof`, it holds across realms, and a plain object cannot pass for bytes by naming itself.
const typedArrayKind = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag).get;
const isBytes = (value) => value !== null && typeof value === 'object' && typedArrayKind.call(value) === 'Uint8Array';

// The answers that say the service did not carry the request out, so a mutation answered with one is not counted as
// possibly applied (createAttemptSendObserver). Narrow on purpose: everything else — a success, a 5xx or 429 (a gateway
// or a lock may answer in front of a write that ran; the client's publish rule measured exactly that), a 408, a lost or
// cut-off answer, any answer to a `$batch` — leaves the mutation possibly applied. So does an answer the client itself
// answers by sending again (host/sdk-http-client.js: a 401 is re-sent with a fresh token, 429/500/502/503/504 on its
// transient schedule): that answer ends nothing, because the logical operation it belongs to is still dispatching.
//   412 to an `If-Match` request  the precondition was false, so the method was not applied (RFC 9110 §13.1.1, §15.5.13;
//                                https://learn.microsoft.com/power-apps/developer/data-platform/webapi/perform-conditional-operations-using-web-api);
//   400, 403, 404, 412           only with a Dataverse error in the body, `{ "error": { "code": "0x80040203", … } }`, so
//                                the platform itself refused the one operation (an intermediary answers no Dataverse
//                                code), and a single Dataverse operation that fails is rolled back whole
//                                (https://learn.microsoft.com/power-apps/developer/data-platform/event-framework).
// None of these is re-sent by the client or by the retry policy (engine/transport/retry-policy.js: a 400, 403, 404 or 412 is a
// verdict); a layer that sends again anyway is counted again (createAttemptSendObserver).
const NOT_STARTED_WITH_CODE = new Set([400, 403, 404, 412]);
const DATAVERSE_ERROR_CODE = /^0x[0-9a-f]{8}$/i;

function headerOf(headers, name) {
  for (const [k, v] of Object.entries(headers || {})) if (k.toLowerCase() === name) return v;
  return undefined;
}

const plainGuid = (value) => normalizeGuid(value) || null;

// The local answer to a receipt's create that is not sent: a final status (engine/transport/retry-policy.js), so the client
// does not send it again, in the barrier's refusal shape (host/publication-barrier.js).
function receiptRefused(message) {
  return {
    statusCode: 409,
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ error: { code: 'dashboard-create-receipt-refused', message: `the dashboard create was not sent: ${message}` } }),
  };
}

// Each port is read once, here, and called bare as the host handed it; a port that is missing, not a function or whose read throws
// is refused by name before any rule exists (engine/support/required-ports.js, the same refusal).
function createDashboardCreateAnswers(host) {
  const taken = {};
  const missing = [];
  for (const name of ['sha256Hex', 'bytesText', 'absolutePathname']) {
    let port;
    try { port = host === null || host === undefined ? undefined : host[name]; } catch { port = undefined; }
    if (typeof port === 'function') taken[name] = port;
    else missing.push(name);
  }
  if (missing.length) throw Object.assign(new TypeError(`createDashboardCreateAnswers: the host must supply ${missing.join(', ')}`), { code: PORT_MISSING, ports: Object.freeze(missing) });
  const { sha256Hex, bytesText, absolutePathname } = taken;

  function dataverseErrorCode(body) {
    let parsed = body;
    try {
      if (isBytes(body)) parsed = JSON.parse(bytesText(body));
      else if (typeof body === 'string') parsed = JSON.parse(body);
    } catch {
      return null;
    }
    const code = parsed && typeof parsed === 'object' && parsed.error && typeof parsed.error === 'object' ? parsed.error.code : null;
    return typeof code === 'string' && DATAVERSE_ERROR_CODE.test(code) ? code : null;
  }

  // The operation path a request names, as the service resolves it: the URL's path percent-decoded once. `/%24batch` is
  // `/$batch` there (a URL parser or proxy in front of the service may decode it), so the spelling of the URL must not decide
  // whether an answer is one operation's. Answers null — so no answer of it ends anything — for a URL that does not parse,
  // a malformed escape (`%zz`, a lone `%`), or a `%` still left after the decoding (`%2524batch`: whether another layer
  // decodes it again is not known here).
  function canonicalOperationPath(url) {
    let raw;
    try { raw = absolutePathname(url); } catch { return null; }
    let decoded;
    try { decoded = decodeURIComponent(raw); } catch { return null; }
    return decoded.includes('%') ? null : decoded;
  }

  // `receipt` ({ rootId, bodySha256 }): given only for a dashboard create receipt's own unconditional create (or a view refusal
  // witness's), which a service protection 429 (engine/transport/answer-evidence.js) did not start; a two-argument caller never credits a 429.
  function notStartedAnswer(req, res, receipt) {
    if (!res || res.error || res.incompleteResponse || !Number.isInteger(res.statusCode)) return false;
    const path = canonicalOperationPath(req && req.url);
    // A `$batch` anywhere in the path: its answer is not one rolled-back operation's.
    if (path === null || /\$batch/i.test(path)) return false;
    if (receipt && res.statusCode === 429) return req.method === 'POST' && receiptOwns(receipt, req) && headerOf(req.headers, 'if-match') === undefined
      && headerOf(req.headers, 'if-none-match') === undefined && require('../transport/answer-evidence.js').isServiceProtectionRefusal({ statusCode: 429, body: jsonObjectOf(res.body) });
    if (res.statusCode === 412 && headerOf(req.headers, 'if-match') !== undefined) return true;
    return NOT_STARTED_WITH_CODE.has(res.statusCode) && dataverseErrorCode(res.body) !== null;
  }

  // A request or answer body as a JSON object, or null: makeRequest carries text (a string or a Buffer), a host's transport may carry any Uint8Array; an object is taken
  // as it is. An array, a scalar or text that does not parse is null.
  function jsonObjectOf(body) {
    let value = body;
    try {
      if (isBytes(body)) value = JSON.parse(bytesText(body));
      else if (typeof body === 'string') value = JSON.parse(body);
    } catch {
      return null;
    }
    return value && typeof value === 'object' && !Array.isArray(value) && !isBytes(value) ? value : null;
  }

  // Is `req` the receipt's own create? Only a direct POST to the systemforms collection (a view witness's: savedqueries; no `$batch`, the path
  // read as the service reads it: canonicalOperationPath) whose body names the root in `formid` (`savedqueryid`) and hashes to the recorded body, e.g.
  //   POST https://contoso.crm.dynamics.com/api/data/v9.2/systemforms
  //   {"formid":"0b7c…","name":"Declared Dashboard","type":0,"objecttypecode":"none","formxml":"<form …>",…}
  function receiptOwns(scope, req) {
    const path = canonicalOperationPath(req && req.url);
    if (path === null || /\$batch/i.test(path) || !(scope.view ? /\/savedqueries\/?$/i : /\/systemforms\/?$/i).test(path)) return false;
    const body = jsonObjectOf(req.body);
    if (!body || plainGuid(scope.view ? body.savedqueryid : body.formid) !== scope.rootId) return false;
    return sha256Hex(canonicalJson(body)) === scope.bodySha256;
  }

  // Did the service answer the create as made? The raw transport's answer (makeRequest: { statusCode, headers, body }, with
  // `error` / `incompleteResponse` on a cut-off one): 200, 201 or 204, complete; an empty body, or a JSON object with no
  // `error` whose `formid`, if any, is the root; an `OData-EntityId` header, if any, naming the root, e.g.
  //   OData-EntityId: https://contoso.crm.dynamics.com/api/data/v9.2/systemforms(0b7c…)
  // Anything else — a 202, a duplicate key, a timeout, another row's id — acknowledges nothing.
  function createAnswered(res, rootId) {
    if (!res || res.error || res.incompleteResponse || ![200, 201, 204].includes(res.statusCode)) return false;
    const raw = res.body;
    const empty = raw === undefined || raw === null || raw === '' || (isBytes(raw) && raw.length === 0);
    if (!empty) {
      const body = jsonObjectOf(raw);
      if (!body || body.error !== undefined) return false;
      if (body.formid !== undefined && plainGuid(body.formid) !== rootId) return false;
    }
    const entityId = headerOf(res.headers, 'odata-entityid');
    if (entityId !== undefined) {
      const m = /\/systemforms\((\{?[0-9a-f-]{36}\}?)\)\/?$/i.exec(String(entityId).trim());
      if (!m || plainGuid(m[1]) !== rootId) return false;
    }
    return true;
  }

  return Object.freeze({ notStartedAnswer, dataverseErrorCode, receiptOwns, createAnswered, receiptRefused, plainGuid, headerOf, jsonObjectOf, canonicalOperationPath });
}

module.exports = { createDashboardCreateAnswers, receiptRefused, plainGuid, headerOf };
