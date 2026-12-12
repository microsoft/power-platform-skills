'use strict';
// The gate's own reading of a dashboard receipt's create and of a reply's evidence (engine/gates/dispatch-facets.js): which
// request is the receipt's create, whether a reply acknowledges it as made, and whether a refusal shows that the request was
// not started. The rules are those of the ambient readers (host/managed-feature-contract.js receiptOwns, createAnswered and
// notStartedAnswer), stricter only where each says. They are read here, by the gate, on its own copies: a kit's reader is
// asked only after them (dispatch-facets.js), so a reader that answers true for anything credits nothing the gate cannot
// read for itself.
//
// Dataverse create answers: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/create-entity-web-api
// (204 with an `OData-EntityId` header naming the new row; 201 with the row under `Prefer: return=representation`).
// Dataverse error answers: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/compose-http-requests-handle-errors
//   { "error": { "code": "0x80040217", "message": "..." } }

const P = require('./publish-request.js');
const { canonicalJson, normalizeGuid } = require('../contract/canonical.js');
const { sha256Hex } = require('../support/sha256.js');

// A reply that arrived whole: an object with an integer status, no transport error and not cut off (makeRequest's
// { statusCode, headers, body }, with `error` / `incompleteResponse` on a failed or cut-off one).
const complete = (res) => res !== null && typeof res === 'object' && !res.error && !res.incompleteResponse && Number.isInteger(res.statusCode);
const CREATED = [200, 201, 204];
// The refusals a Dataverse error code shows were not started (host/managed-feature-contract.js NOT_STARTED_WITH_CODE), and
// the shape of that code.
const NOT_STARTED_WITH_CODE = [400, 403, 404, 412];
const DATAVERSE_ERROR_CODE = /^0x[0-9a-f]{8}$/i;
// The Web API's systemforms collection itself: an approved API root, and the collection - no navigation path and no prefix
// before the root. The roots are exactly the ones the engine's own clients send under: the SDK's `/api/data/v9.0` and the
// command line's and the session's `/api/data/v9.2` (engine/transport/dataverse-shim.js, engine/gates/session-root.js). Any
// other version is no target the engine would make the receipt's create through, so it is not read as one: the receipt's
// body sent there is refused (ownsReceipt answers null), rather than owned by a version pattern the service may route anywhere.
// Then any path that ends in the collection, as the ambient reader reads one (a navigation path, a prefixed root, a slash
// after), and the body's id column; VIEW_CREATE is the same for a declared view's witnessed create (view-create-refusal.js).
const FORM_CREATE = [/^\/api\/data\/v9\.[02]\/systemforms$/i, /\/systemforms\/?$/i, 'formid'];
const VIEW_CREATE = [/^\/api\/data\/v9\.[02]\/savedqueries$/i, /\/savedqueries\/?$/i, 'savedqueryid'];
// An `OData-EntityId` naming a systemforms row, e.g.
//   OData-EntityId: https://contoso.crm.dynamics.com/api/data/v9.2/systemforms(0b7c...)
const ENTITY_ID = /\/systemforms\((\{?[0-9a-f-]{36}\}?)\)\/?$/i;

// A header of a request or a reply by its name in any case, read from own enumerable names only; undefined when absent.
function headerOf(headers, name) {
  if (headers === null || typeof headers !== 'object') return undefined;
  for (const key of Object.keys(headers)) if (key.toLowerCase() === name) return headers[key];
  return undefined;
}

// A body (text, or bytes read as UTF-8) as a JSON object; null for anything else (no body, an array, a scalar, not JSON).
function objectOf(body) {
  const text = P.textOf(body);
  if (text === null || text === '') return null;
  let value;
  try { value = JSON.parse(text); } catch { return null; }
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

/**
 * Is `o` (the gate's own copy of a request, as it would leave) the exact create of a receipt's root `spec`? A POST whose
 * path publish-request.js `pathOf` reads as one canonical path, the Web API's collection itself (FORM_CREATE's systemforms,
 * or VIEW_CREATE's savedqueries for a spec with `view: true`; the query is not the path, so the SDK's `?$select=formid` is
 * allowed), whose body (text, or bytes read as UTF-8) is a JSON object naming `spec.rootId` in its id column (`formid`,
 * `savedqueryid`) and hashing, as canonical JSON, to `spec.bodySha256`, e.g.
 *   POST https://contoso.crm.dynamics.com/api/data/v9.2/systemforms?$select=formid
 *   {"formid":"0b7c...","name":"Declared Dashboard","type":0,"objecttypecode":"none","formxml":"<form ...>",...}
 * Answers true, false, or null when the gate cannot tell, so the caller refuses it rather than send it unrecorded: a POST
 * whose path it cannot read as one (a percent escape, a dot segment), or the receipt's own body through a path that only
 * ends in the collection (`.../solutions(<id>)/systemforms`, `/x/api/data/v9.2/systemforms`, a slash after it) - the
 * ambient reader owns those by their ending; the service may make the row there too.
 */
function ownsReceipt(spec, method, o) {
  if (method !== 'POST') return false;
  const [collection, endsIn, idKey] = spec.view === true ? VIEW_CREATE : FORM_CREATE;
  const path = P.pathOf(o.url);
  if (path === null) return null;
  if (/\$batch/i.test(path) || !endsIn.test(path)) return false;
  const body = objectOf(o.body);
  if (body === null || normalizeGuid(body[idKey]) !== spec.rootId) return false;
  if (sha256Hex(canonicalJson(body)) !== spec.bodySha256) return false;
  return collection.test(path) ? true : null;
}

/**
 * Does `res` acknowledge the create of `rootId` as made? A complete 200, 201 or 204 that NAMES the root: a JSON object body
 * with no `error` whose `formid` is the root, or an `OData-EntityId` that is text naming the root's systemforms row - and
 * nothing in it naming another row. A reply that names another row, or no row at all (a 200 or 201 answering `{}`, or
 * nothing, without the header), a cut-off or failed reply, and any other status acknowledge nothing: the absence of a
 * contradiction is not evidence that this root was made. The one exception is the ambient reader's own case, kept so the
 * two routes agree on the common create answer: an empty 204 with no `OData-EntityId` is acknowledged.
 */
function acknowledges(res, rootId) {
  if (!complete(res) || !CREATED.includes(res.statusCode)) return false;
  const text = P.textOf(res.body);
  if (text === null) return false;
  let named = false;
  if (text !== '') {
    const body = objectOf(text);
    if (body === null || body.error !== undefined) return false;
    if (body.formid !== undefined && normalizeGuid(body.formid) !== rootId) return false;
    named = body.formid !== undefined;
  }
  const entityId = headerOf(res.headers, 'odata-entityid');
  if (entityId === undefined) return named || (text === '' && res.statusCode === 204);
  const m = typeof entityId === 'string' ? ENTITY_ID.exec(entityId.trim()) : null;
  return m !== null && normalizeGuid(m[1]) === rootId;
}

/**
 * Does `res` show that the request `o` (the gate's copy) was not started? A complete refusal of one operation (a path the
 * gate reads as one, no `$batch`): a 412 to a request with `If-Match`, or a 400, 403, 404 or 412 carrying a Dataverse error
 * code. A 5xx, a refusal with no code, and a cut-off or failed reply show nothing. Stricter than the ambient reader for a
 * percent-spelled path, which it decodes once: the gate shows nothing for it, so the request stays possibly applied. With
 * `spec` (the receipt `o` is the create of), a service protection 429 (answer-evidence.js) to it, sent unconditionally, too.
 */
function notStartedEvidence(o, res, spec = null) {
  if (!complete(res) || res.statusCode < 400) return false;
  const path = P.pathOf(o.url);
  if (path === null || /\$batch/i.test(path)) return false;
  // The 429 reader is loaded only for a receipt's own 429, so a build that meets none loads no module it did not load before.
  if (spec && res.statusCode === 429) return ownsReceipt(spec, o.method, o) === true && headerOf(o.headers, 'if-match') === undefined
    && headerOf(o.headers, 'if-none-match') === undefined && require('../transport/answer-evidence.js').isServiceProtectionRefusal({ statusCode: 429, body: objectOf(res.body) });
  if (res.statusCode === 412 && headerOf(o.headers, 'if-match') !== undefined) return true;
  if (!NOT_STARTED_WITH_CODE.includes(res.statusCode)) return false;
  const body = objectOf(res.body);
  const error = body !== null && body.error !== null && typeof body.error === 'object' ? body.error : null;
  return error !== null && typeof error.code === 'string' && DATAVERSE_ERROR_CODE.test(error.code);
}

/**
 * What the owner of a dashboard create that LEFT is told when its reply came once the run no longer held it (final-leave.js
 * `still` refused it then, `lost`): the request was sent and its outcome is unknown - never the hand-off's pre-send words
 * ("not handed off"), which are false here and would invite sending the create again, making the dashboard twice. The
 * reason names what ended first, in `still`'s order: a new attempt of the run (`rolled`), its scope (`live` false), or
 * another of the run's checks (kept as the cause). The code is the refusal's own, so a rule keyed on it is unchanged.
 */
function unrecordedReply(lost, rolled, live) {
  const why = rolled ? 'a new attempt of the run began' : !live ? 'its scope closed' : 'the run no longer held it';
  return Object.assign(new Error(`a request was sent; ${why} before its reply could be recorded; the outcome is unknown`, { cause: lost }), { code: lost.code });
}

module.exports = { ownsReceipt, acknowledges, notStartedEvidence, unrecordedReply };
