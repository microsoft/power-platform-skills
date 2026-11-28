'use strict';
// The journal's rows in the environment, over the plugin's HTTP client port (`get`, `post`, `patch`, `delete`,
// `postRaw`: a non-2xx answer is RETURNED as `{ status, headers, body }`, a failed transport THROWS).
//
// Every journal table has the same four columns, named by the host (`tables.<kind>.cols`):
//   key    text 100, the table's alternate key: sha256 hex of the lower-cased canonical tuple. Keys compare
//          case-insensitively on the service (measured), so the tuple is lower-cased before it is hashed.
//   tuple  the canonical tuple itself, compared on every read: a row whose tuple is not the one asked for holds.
//   group  text 100, what a row is listed by: the run row's lease stamp, a coordinator's holder, an entry's run, a
//          receipt's, a permit's or a lane's run.
//   body   the record as JSON with a version (`v`) and a schema; run-rows.js decides what it means.
// The service's conditional writes (If-Match, and a create that a duplicate key refuses with 412 / 0x80060892) are the
// only compare-and-set used. See:
// https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/perform-conditional-operations-using-web-api
// https://learn.microsoft.com/en-us/power-apps/developer/data-platform/define-alternate-keys-entity

const { sha256Hex } = require('../support/sha256.js');
const { canonicalJson } = require('../contract/canonical.js');
const { buildChangeSetBatch, parseBatch, boundaryOf, sniffBoundary, header } = require('./batch-wire.js');

const ROW_CODES = Object.freeze({
  KEY_VIOLATION: '0x80060892',
  STALE_VERSION: '0x80060882',
  NO_ROW: '0x80040217',
});
const ROWS_DUPLICATE = 'ROWS_DUPLICATE';
const ROWS_TUPLE_MISMATCH = 'ROWS_TUPLE_MISMATCH';
const ROWS_READ_FAILED = 'ROWS_READ_FAILED';

const rowsError = (code, message, extra = {}) => Object.assign(new Error(message), { code }, extra);

/** The OData error code of an answer body (`{ error: { code } }`), or undefined. */
const errorCodeOf = (body) => (body && typeof body === 'object' && (body.error || body.Error) ? (body.error || body.Error).code : undefined);

const keyOfTuple = (tuple) => sha256Hex(canonicalJson(tuple).toLowerCase());

/** A source of batch boundary ids for `seed` (see createDataverseRows): `b_<16 hex>`, a counter hashed with the seed. */
function batchIdsFrom(seed) {
  let n = 0;
  return () => { n += 1; return `b_${sha256Hex(`${seed}\n${n}`).slice(0, 16)}`; };
}

/**
 * @param {{ http: object, apiUrl: string, tables: Record<string, { set: string, id: string, cols: { key: string, tuple: string, group: string, body: string } }>, batchIds: () => string }} o
 *   `batchIds` answers a fresh boundary id per batch. The engine has no random source, so the default is a counter of
 *   this client hashed with its API root: a boundary only has to differ from every other line of its own batch, and a
 *   64-bit hash prefix does not occur in the JSON it frames.
 */
function createDataverseRows({ http, apiUrl, tables, batchIds = batchIdsFrom(apiUrl) }) {
  if (!http || typeof http.get !== 'function' || typeof http.postRaw !== 'function') throw new TypeError('rows need an http client with get and postRaw');
  const api = String(apiUrl).replace(/\/+$/, '');
  const cfg = (kind) => {
    const t = tables[kind];
    if (!t) throw new TypeError(`no journal table for ${kind}`);
    return t;
  };
  const rowUrl = (kind, id) => `${api}/${cfg(kind).set}(${id})`;
  const select = (kind) => {
    const t = cfg(kind);
    return `$select=${[t.id, t.cols.key, t.cols.tuple, t.cols.group, t.cols.body].join(',')}`;
  };

  function toRow(kind, rec) {
    const t = cfg(kind);
    let body = rec[t.cols.body];
    try { body = body ? JSON.parse(body) : null; } catch { body = { unreadable: String(body) }; }
    return { id: rec[t.id], etag: rec['@odata.etag'], key: rec[t.cols.key], tuple: rec[t.cols.tuple], group: rec[t.cols.group] || '', body };
  }

  function fields(kind, { tuple, group, body }) {
    const t = cfg(kind);
    const out = {};
    if (tuple !== undefined) { out[t.cols.key] = keyOfTuple(tuple); out[t.cols.tuple] = canonicalJson(tuple); }
    if (group !== undefined) out[t.cols.group] = group;
    if (body !== undefined) out[t.cols.body] = JSON.stringify(body);
    return out;
  }

  // ---- requests (for change sets) ----
  // `rec.id`: a client-chosen row id (a lane's, so a takeover can delete it by id without reading it first).
  const createRequest = (kind, rec) => ({ method: 'POST', url: `${api}/${cfg(kind).set}`, headers: { Prefer: 'return=representation' }, body: { ...(rec.id ? { [cfg(kind).id]: rec.id } : {}), ...fields(kind, rec) } });
  const updateRequest = (kind, id, etag, rec) => ({
    method: 'PATCH', url: rowUrl(kind, id), headers: { 'If-Match': etag, Prefer: 'return=representation' }, body: fields(kind, rec),
  });
  const deleteRequest = (kind, id) => ({ method: 'DELETE', url: rowUrl(kind, id), headers: {} });

  async function readOne(kind, id) {
    const res = await http.get(`${rowUrl(kind, id)}?${select(kind)}`);
    if (res.status === 404) return null;
    if (res.status !== 200) throw rowsError(ROWS_READ_FAILED, `reading ${kind} ${id} answered ${res.status}`, { status: res.status, body: res.body });
    if (!res.body || typeof res.body !== 'object' || res.body[cfg(kind).id] !== id) throw rowsError(ROWS_READ_FAILED, `reading ${kind} ${id} answered 200 without that row`, { status: res.status, body: res.body });
    return checkTuple(kind, toRow(kind, res.body), `${id}`);
  }

  /**
   * Every row of `kind` whose `column` is `value`. The service pages a collection (`@odata.nextLink` while more rows
   * remain, e.g. `{ "value": [ ... ], "@odata.nextLink": "<api>/<set>?$select=...&$skiptoken=..." }`), so every link is
   * followed before anything is concluded from what is absent; an answer that is not a collection fails closed.
   * See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query/page-results
   */
  async function list(kind, column, value) {
    // The literal is OData-quoted (`'` doubled) and then URL-encoded: a group such as `run-a#admission` would otherwise
    // end the URL at its `#` (a fragment never reaches the service, which answers 400 for the unterminated literal).
    const v = encodeURIComponent(`'${String(value).replace(/'/g, "''")}'`);
    const out = [];
    // `column` null: every row of the table (the environment coordinator's complete read of every coordinator).
    let url = column === null ? `${api}/${cfg(kind).set}?${select(kind)}` : `${api}/${cfg(kind).set}?${select(kind)}&$filter=${column} eq ${v}`;
    while (url) {
      const res = await http.get(url);
      if (res.status !== 200) throw rowsError(ROWS_READ_FAILED, `listing ${kind} answered ${res.status}`, { status: res.status, body: res.body });
      const page = res.body && Array.isArray(res.body.value) ? res.body.value : null;
      if (!page) throw rowsError(ROWS_READ_FAILED, `listing ${kind} answered 200 without a collection`, { status: res.status, body: res.body });
      out.push(...page.map((r) => toRow(kind, r)));
      const next = res.body['@odata.nextLink'];
      if (next !== undefined && (typeof next !== 'string' || !next)) throw rowsError(ROWS_READ_FAILED, `listing ${kind} answered a malformed next link`, { body: res.body });
      url = next || null;
    }
    return out;
  }

  /** The one row of `tuple`, or null. More than one, or a stored tuple that is not this one, holds (throws). */
  async function readByTuple(kind, tuple) {
    const key = keyOfTuple(tuple);
    const found = await list(kind, cfg(kind).cols.key, key);
    if (found.length > 1) throw rowsError(ROWS_DUPLICATE, `${found.length} ${kind} rows share one key that should make that impossible; they are quarantined and the run holds`, { kind, key, ids: found.map((r) => r.id) });
    if (!found.length) return null;
    // The key is the hash of the lower-cased tuple, so the stored tuple is compared the same way.
    if (String(found[0].tuple).toLowerCase() !== canonicalJson(tuple).toLowerCase()) throw rowsError(ROWS_TUPLE_MISMATCH, `the ${kind} row of key ${key} holds another tuple; the run holds`, { kind, key });
    return found[0];
  }

  /**
   * Every row of a group, each checked as a read by key is: its key is the hash of the tuple stored beside it, and no
   * two rows share a key. A grouped read is how a run's entries, receipts and permits are read, so a row whose tuple
   * does not hash to its key, or two rows of one key (a key that was not yet active when they were written), hold the
   * run here exactly as they would on a read by tuple — they are quarantined, never counted.
   */
  async function listByGroup(kind, group) {
    return checkRows(kind, await list(kind, cfg(kind).cols.group, group), `of group ${group}`);
  }
  /** Every row of a table (the complete read of every coordinator), under the same checks as a grouped read. */
  async function listAll(kind) {
    return checkRows(kind, await list(kind, null, null), 'of the table');
  }
  function checkTuple(kind, r, where) {
    let tuple;
    try { tuple = JSON.parse(r.tuple); } catch { tuple = undefined; }
    if (!Array.isArray(tuple) || keyOfTuple(tuple) !== String(r.key).toLowerCase()) throw rowsError(ROWS_TUPLE_MISMATCH, `a ${kind} row ${where} holds a tuple that is not its key; the run holds`, { kind, id: r.id });
    return r;
  }
  function checkRows(kind, found, where) {
    const seen = new Map();
    for (const r of found) {
      checkTuple(kind, r, where);
      if (seen.has(String(r.key).toLowerCase())) throw rowsError(ROWS_DUPLICATE, `two ${kind} rows ${where} share one key that should make that impossible; they are quarantined and the run holds`, { kind, key: r.key, ids: [seen.get(String(r.key).toLowerCase()).id, r.id] });
      seen.set(String(r.key).toLowerCase(), r);
    }
    return found;
  }

  /**
   * One change set. Answers `{ ok: true, parts }` (one part per request, in order) or `{ ok: false, status, failed }`
   * where `failed` is the one part the service answers for a failed set (with its `contentId`), or null when the
   * answer is not multipart (the set was refused as a whole). A failed transport rejects, as the client does.
   */
  async function changeSet(requests, { batchId, timeoutMs } = {}) {
    const id = batchId || batchIds();
    const { contentType, body } = buildChangeSetBatch({ batchId: id, changeSetId: id, requests });
    const res = await http.postRaw(`${api}/$batch`, body, { headers: { 'Content-Type': contentType, Accept: 'application/json' }, ...(timeoutMs ? { timeoutMs } : {}) });
    return readBatchAnswer(res, requests.map((r, i) => r.contentId || i + 1));
  }

  /** A single conditional update outside a set (the barrier). Answers `{ ok, status, row?, code? }`. */
  /** `timeoutMs`: how long the host waits for the answer (a barrier waits for a set that holds the row). */
  async function update(kind, id, etag, rec, { timeoutMs } = {}) {
    const r = updateRequest(kind, id, etag, rec);
    const res = await http.patch(r.url, r.body, { headers: r.headers, ...(timeoutMs ? { timeoutMs } : {}) });
    if (res.status === 200) return { ok: true, status: 200, row: toRow(kind, res.body) };
    if (res.status === 204) return { ok: true, status: 204, row: null };
    return { ok: false, status: res.status, code: errorCodeOf(res.body), body: res.body };
  }

  async function create(kind, rec) {
    const r = createRequest(kind, rec);
    const res = await http.post(r.url, r.body, { headers: r.headers });
    if (res.status === 201 || res.status === 200) return { ok: true, status: res.status, row: toRow(kind, res.body) };
    return { ok: false, status: res.status, code: errorCodeOf(res.body), body: res.body };
  }

  async function remove(kind, id, etag) {
    const res = await http.delete(rowUrl(kind, id), { headers: etag ? { 'If-Match': etag } : {} });
    if (res.status === 204 || res.status === 200) return { ok: true, status: res.status };
    return { ok: false, status: res.status, code: errorCodeOf(res.body), body: res.body };
  }

  /**
   * The `rows` port of journal/row.js, one table, keyed by scope: `get`, `create`, `update`, `remove`. The scope is
   * the tuple `[scope]`; the record's text is the body column. Lets the existing journal port run on these rows.
   */
  function scopePort(kind) {
    const tupleOf = (scope) => ['scope', scope];
    const failed = (r, what) => {
      if (r.status === 412 && (r.code === ROW_CODES.STALE_VERSION || r.code === ROW_CODES.KEY_VIOLATION)) {
        return rowsError(r.code === ROW_CODES.KEY_VIOLATION ? 'ROW_EXISTS' : 'ROW_PRECONDITION', `${what}: ${r.status} ${r.code}`);
      }
      return rowsError('ROW_WRITE_FAILED', `${what}: ${r.status} ${r.code || ''}`);
    };
    const t = cfg(kind);
    const textOf = (rec) => rec[t.cols.body];
    return {
      async get(scope) {
        const row = await readByTuple(kind, tupleOf(scope));
        if (!row) return null;
        const raw = await http.get(`${rowUrl(kind, row.id)}?$select=${t.cols.body}`);
        return { etag: raw.body['@odata.etag'], text: textOf(raw.body) };
      },
      async create(scope, text) {
        const res = await http.post(`${api}/${t.set}`, { ...fields(kind, { tuple: tupleOf(scope), group: '' }), [t.cols.body]: text }, { headers: { Prefer: 'return=representation' } });
        if (res.status === 201 || res.status === 200) return { etag: res.body['@odata.etag'] };
        throw failed({ status: res.status, code: errorCodeOf(res.body) }, 'create');
      },
      async update(scope, text, etag) {
        const row = await readByTuple(kind, tupleOf(scope));
        if (!row) throw rowsError('ROW_PRECONDITION', 'the row is gone');
        const res = await http.patch(rowUrl(kind, row.id), { [t.cols.body]: text }, { headers: { 'If-Match': etag, Prefer: 'return=representation' } });
        if (res.status === 200) return { etag: res.body['@odata.etag'] };
        throw failed({ status: res.status, code: errorCodeOf(res.body) }, 'update');
      },
      async remove(scope, etag) {
        const row = await readByTuple(kind, tupleOf(scope));
        if (!row) throw rowsError('ROW_PRECONDITION', 'the row is gone');
        const r = await remove(kind, row.id, etag);
        if (!r.ok) throw failed(r, 'remove');
      },
    };
  }

  return { keyOf: keyOfTuple, fields, createRequest, updateRequest, deleteRequest, readOne, readByTuple, listByGroup, listAll, changeSet,
    // A read of the environment outside the journal's tables (an entry's owning table, at admission).
    get: (path) => http.get(`${api}${path}`), update, create, remove, scopePort, apiUrl: api, table: cfg };
}

/**
 * Read a `$batch` answer to a change set whose requests carried the Content-IDs `sentIds`. Parts are tied to requests
 * by Content-ID, never by position (the protocol does not promise answer order). The body is read whatever the outer
 * status is: a failed set answers the failing part's status outside and that one part inside (measured). Answers one of:
 *   { ok: true, status, parts }        every sent id answered once, all 2xx; `parts` in the order of `sentIds`
 *   { ok: false, status, failed }      a failed set: one non-2xx part of a sent id, the same status outside
 *   { ok: false, refused: true, ... }  not multipart and not 2xx: the service refused the set as a whole
 *   { ok: false, unreadable: true }    anything else — an empty or cut 2xx, a part of an id never sent, a malformed body.
 *                                      Whether the set committed is NOT known: the caller treats it as a lost answer.
 */
function readBatchAnswer(res, sentIds) {
  const ids = sentIds.map(String);
  const text = typeof res.body === 'string' ? res.body : '';
  const boundary = boundaryOf(header(res.headers, 'content-type')) || sniffBoundary(text);
  let parts = null;
  if (boundary && text.includes(`--${boundary}`)) {
    try { parts = parseBatch(text, boundary); } catch { parts = null; }
  }
  const status = res.status;
  const unreadable = { ok: false, unreadable: true, status, failed: null, parts: parts || [], body: res.body };
  if (!parts) return status >= 200 && status < 300 ? unreadable : { ok: false, refused: true, status, failed: null, parts: [], body: res.body, headers: res.headers || {} };
  const byId = new Map();
  for (const p of parts) {
    if (p.contentId === undefined || byId.has(p.contentId) || !ids.includes(p.contentId)) return unreadable;
    byId.set(p.contentId, p);
  }
  const failedParts = parts.filter((p) => p.status >= 300);
  if (status === 200 && !failedParts.length && ids.every((id) => byId.has(id))) return { ok: true, status, parts: ids.map((id) => byId.get(id)) };
  if (status >= 300 && parts.length === 1 && failedParts.length === 1) return { ok: false, status, failed: failedParts[0], parts };
  return unreadable;
}

module.exports = { batchIdsFrom, createDataverseRows, readBatchAnswer, keyOfTuple, errorCodeOf, ROW_CODES, ROWS_DUPLICATE, ROWS_TUPLE_MISMATCH, ROWS_READ_FAILED };
