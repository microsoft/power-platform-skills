'use strict';
// The identity rule of one answer to a send-once create request (answerOf), cut from managed-create-batch.js, whose kit
// (createManagedCreateBatch) makes it over its own host: `take` is that kit's taker (engine/support/required-ports.js portsOnUse),
// so an answer takes apiPath and bytesText when it first reads them, exactly as it did inside the kit. The gate
// (managed-create-transport.js) judges a request on its own with it, and the change-set reader each constituent.

const { normalizeGuid } = require('../contract/declared-reconcile.js');
const { memberNameRepeats } = require('./managed-create-batch-text.js');

const isPlain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// The identity evidence of one answer to a create, in the three places the Web API may put it:
//   OData-EntityId: https://contoso.crm.dynamics.com/api/data/v9.2/customapis(5e4a0b1c-0000-4000-8000-000000000001)
//   Location:       the same URL (some gateways send it instead, or as well)
//   the body, under Prefer: return=representation: { "customapiid": "5e4a...", "CustomAPIRequestParameters": [{ ... }] }
// EVERY value supplied must agree with the row the request prepared, never just the first one found. A header is read
// from any spelling of its name; Node folds a repeated header into one value joined by ", ", and some transports hand
// an array instead, so a comma or a second value is two identities, which cannot be told apart: unknown. An alternate-key
// URL - customapis(uniquename='contoso_api') - names no GUID, so it proves nothing about the id that was saved: unknown.
// A body is read only for the expected primary-key field and the children the descriptor names (never for any GUID in
// it: a lookup carries another row's id). A body that is not JSON, not an object or an OData error envelope is unknown,
// and so is one in which an object the identity is read from - the body itself, or an element of a child array the
// descriptor names - has two members of one name (see memberNameRepeats).
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/create-entity-web-api
const IDENTITY_HEADERS = Object.freeze(['odata-entityid', 'location']);
const KEYED_URL = /^([A-Za-z_][A-Za-z0-9_]*)\(([^()]*)\)$/;

/**
 * The answer rule over `take` (the kit's portsOnUse taker of { apiPath, bytesText }): answerOf below.
 * @param {Function} take
 * @returns {Function} answerOf(res, expect)
 */
function answerRule(take) {
  function headerIdentities(headers) {
    const out = [];
    let ambiguous = false;
    for (const name of IDENTITY_HEADERS) {
      const values = [];
      for (const [k, v] of Object.entries(headers || {})) {
        if (k.toLowerCase() !== name || v === null || v === undefined) continue;
        for (const one of Array.isArray(v) ? v : [v]) values.push(String(one));
      }
      if (values.length > 1) ambiguous = true;
      for (const raw of values) {
        if (raw.includes(',')) { ambiguous = true; continue; }
        const m = KEYED_URL.exec(take('apiPath').apiPath(raw) || '');
        out.push(m ? { table: m[1].toLowerCase(), inner: m[2] } : { table: null, inner: null });
      }
    }
    return { ids: out, ambiguous };
  }

  function bodyOf(raw) {
    if (raw === undefined || raw === null) return { empty: true };
    const bytes = take('bytesText').bytesText(raw);
    if (typeof raw === 'object' && bytes === undefined) return { empty: false, json: raw, text: null };
    const text = bytes !== undefined ? bytes : String(raw);
    if (!text.trim()) return { empty: true };
    try { return { empty: false, json: JSON.parse(text), text }; } catch { return { empty: false, json: undefined, text }; }
  }

  /**
   * What one answer says about a send-once request, kept in memory only:
   *   acknowledged  a 2xx (never a 202, which only says the request was queued) whose every identity agrees with the
   *                 request: each OData-EntityId and Location header names the expected table and row, the body's
   *                 primary key is the expected one, and each child the descriptor names is found once in the body under
   *                 its own expected id. An answer with no identity at all acknowledges only as the empty 204 the Web API
   *                 documents for a create without return=representation;
   *   conflict      a 2xx whose well-formed identity names ANOTHER row or table: the service did not save the row the
   *                 request prepared, and it is never taken as a receipt. It wins over anything unknown in the same answer;
   *   unknown       no status, a transport error (the request may still have been applied), any non-2xx or 202 answer, or
   *                 identity evidence that is malformed, duplicated, ambiguous or incomplete.
   * `expect`: null for a completion effect (only its status is read); otherwise { id, table?, key?, children? } - the
   * row the request prepared, its entity set and primary-key field, and [{ id, at, key, match }] for each deep-insert
   * child to find in the body's `at` array by its `match` fields. A string is taken as { id }.
   * A non-2xx answer is never an outcome but `unknown` here. Only one kind of rejection is used at all, and not as an
   * outcome: an answer that says a create request was never carried out (managed-feature-contract.js notStartedAnswer)
   * un-seals the rows of that one request in the store (rowHandle, refusedUnstarted); everything else waits for a fresh read.
   */
  function answerOf(res, expect) {
    const status = res && Number.isInteger(res.statusCode) ? res.statusCode : res && Number.isInteger(res.status) ? res.status : null;
    if (!res || res.error || status === null) return { outcome: 'unknown', status };
    if (status < 200 || status >= 300) return { outcome: 'unknown', status };
    if (expect === null || expect === undefined) return { outcome: 'acknowledged', status };
    const want = typeof expect === 'string' ? { id: expect } : expect;
    const wantId = want.id ? normalizeGuid(want.id) : null;
    const table = typeof want.table === 'string' ? want.table.toLowerCase() : null;
    let conflict = false;
    let unknown = status === 202;
    let seen = 0;
    let answeredId;
    const compare = (id) => {
      seen += 1;
      if (!id) { unknown = true; return; }
      if (answeredId === undefined || id !== wantId) answeredId = id;
      if (wantId && id !== wantId) conflict = true;
    };
    const headers = headerIdentities(res.headers);
    if (headers.ambiguous) unknown = true;
    for (const h of headers.ids) {
      if (h.table === null) { seen += 1; unknown = true; continue; }
      if (table && h.table !== table) { seen += 1; conflict = true; continue; }
      // customapis(<guid>) or, as some answers spell it, customapis(customapiid=<guid>); any other name=value is an
      // alternate key and names no id.
      const named = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(h.inner);
      if (named && !(want.key && named[1].toLowerCase() === String(want.key).toLowerCase())) { seen += 1; unknown = true; continue; }
      compare(normalizeGuid(named ? named[2] : h.inner));
    }
    const body = bodyOf(res.body);
    if (!body.empty) {
      if (!isPlain(body.json) || body.json.error !== undefined) {
        unknown = true;
      } else if (want.key) {
        const key = String(want.key);
        if (body.text !== null && memberNameRepeats(body.text, (want.children || []).map((c) => c.at))) unknown = true;
        if (Object.prototype.hasOwnProperty.call(body.json, key)) compare(typeof body.json[key] === 'string' ? normalizeGuid(body.json[key]) : null);
        for (const c of want.children || []) {
          const list = body.json[c.at];
          if (list === undefined) continue;
          if (!Array.isArray(list)) { unknown = true; continue; }
          const found = list.filter((x) => isPlain(x) && Object.entries(c.match).every(([f, v]) => x[f] === v));
          if (found.length !== 1) { unknown = true; continue; }
          const raw = found[0][c.key];
          const id = typeof raw === 'string' ? normalizeGuid(raw) : null;
          if (!id) unknown = true;
          else if (id !== normalizeGuid(c.id)) conflict = true;
        }
      }
    }
    if (seen === 0 && !(status === 204 && body.empty)) unknown = true;
    const extra = answeredId ? { answeredId } : {};
    if (conflict) return { outcome: 'conflict', status, ...extra };
    if (unknown) return { outcome: 'unknown', status, ...extra };
    return { outcome: 'acknowledged', status, ...extra };
  }

  return answerOf;
}

module.exports = { answerRule };
