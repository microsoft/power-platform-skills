'use strict';
// Which tables each privilege applies to, for grant admission (engine/build/grant-admission.js) and the write boundary
// (engine/build/writer/grant-boundary.js). A privilege can apply to multiple tables; for example, account and customeraddress can
// list the same Read privilege. Check the grant against the tables listed for its privileges.
//
// The map is read from the documented metadata: every table's `Privileges`, in one request.
//   GET EntityDefinitions?$select=LogicalName%2CPrivileges      (sent with `Consistency: Strong`)
//   -> { "value": [ { "LogicalName": "account", "MetadataId": "<guid>",
//                     "Privileges": [ { "PrivilegeId": "<guid>", "PrivilegeType": "Read", "Name": "prvReadAccount", "CanBeBasic": true, ... }, ... ] },
//                   { "LogicalName": "customeraddress", "MetadataId": "<guid>",
//                     "Privileges": [ { "PrivilegeId": "<the same guid>", "PrivilegeType": "Read", "Name": "prvReadAccount", ... }, ... ] },
//                   { "LogicalName": "<a table no role can be granted>", "MetadataId": "<guid>", "Privileges": [] }, ... ] }
// A read filtered to the granted tables could omit other tables that list the same privilege. This unfiltered projection requests the
// metadata used by the map. Dataverse documents that the first metadata query response returns all matching resources
// (https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query-metadata-web-api); the parser rejects
// continuations instead of following them. The build does not depend on the private reverse collection. The previously requested
// spelling returned 404 in live verification.
//
// `Consistency: Strong` requests the most recent cached metadata for this GET. It does not lock metadata through the subsequent role write.
// (https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/compose-http-requests-handle-errors#other-headers).

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// A table's logical name: an ASCII letter, then ASCII letters, digits and underscores, as the whole string (no surrounding space).
const LOGICAL_NAME_RE = /^[A-Za-z][A-Za-z0-9_]*$/;
// The documented members of PrivilegeType, exactly as written
// (https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/privilegetype).
const PRIVILEGE_TYPES = new Set(['None', 'Create', 'Read', 'Write', 'Delete', 'Assign', 'Share', 'Append', 'AppendTo']);
// ASCII-only case folding: `toLowerCase` also folds some non-ASCII letters onto ASCII ones (the Kelvin sign U+212A onto `k`), which would
// let a key no service writes stand for a recognized term.
const fold = (v) => String(v).replace(/[A-Z]/g, (c) => c.toLowerCase());
const lower = (v) => String(v).toLowerCase();
// A source's key, as its callers compile it: a table's own definition (grant-tables.js readTableFacts) is not held to the map's grammar,
// and every privilege id the build compiles from it is trimmed and lower-cased (`lower` there), e.g. "  8437B585-...-B708CFC5985C " is
// compiled as "8437b585-...-b708cfc5985c". The source is keyed the same way, so it is compared with its row of the map rather than set
// aside as unknown under a key no compiled id has. Only the source side is trimmed: the map's own fields are still held to their grammar.
const sourceKey = (v) => String(v).trim().toLowerCase();
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// The comma is percent-encoded as every other admission read encodes its query (grant-admission.js `query`).
const PRIVILEGE_MAP_PATH = `EntityDefinitions?$select=${encodeURIComponent('LogicalName,Privileges')}`;

// The parser uses the terms below to decide whether it can use the response as a whole list. It ignores other annotations such as
// `@odata.context` and `@Contoso.RowCount`.
// - a next link identifies another page; a delta link identifies a change-tracking feed. This request expects neither and rejects both
//   (https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query/page-results);
// - `odata.count` is of every matching row whatever was supplied, so it must equal what was supplied; `totalrecordcount` is that count
//   or -1 when not counted, and `totalrecordcountlimitexceeded: true` says the count stopped short
//   (https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query/count-rows);
// - `morerecords` says whether more rows exist, and is whole only when it is `false`; a paging cookie is a position to continue from,
//   accepted beside `morerecords: false` on the same list without following the cookie
//   (https://learn.microsoft.com/en-us/power-apps/developer/data-platform/fetchxml/page-results).
// This parser requires numeric counts. The request does not ask for the `IEEE754Compatible=true` representation.
const count = (v) => typeof v === 'number' && Number.isSafeInteger(v);
const TERMS = new Map([
  ['odata.nextlink', () => false],
  ['odata.deltalink', () => false],
  ['odata.count', (v, length) => count(v) && v >= 0 && v === length],
  ['microsoft.dynamics.crm.morerecords', (v) => v === false],
  ['microsoft.dynamics.crm.fetchxmlpagingcookie', (v, length, seen) => seen.has('microsoft.dynamics.crm.morerecords') && (typeof v === 'string' || v === null)],
  ['microsoft.dynamics.crm.totalrecordcount', (v, length) => count(v) && (v === length || v === -1)],
  ['microsoft.dynamics.crm.totalrecordcountlimitexceeded', (v) => v === false],
]);

// The same validator checks `value` and each row's `Privileges`. It checks annotation (`@term`) and property-annotation
// (`<list>@term`) forms and defensively recognizes bare terms such as `odata.count`.
// See https://docs.oasis-open.org/odata/odata-json-format/v4.01/odata-json-format-v4.01.html#sec_ControlInformation, e.g.
//   { "@odata.context": "...", "@odata.count": 3, "@Microsoft.Dynamics.CRM.morerecords": false, "value": [ ... ] }
//   { "LogicalName": "...", "Privileges": [ ... ], "Privileges@odata.nextLink": "<url of the rest of this row's list>" }
// Match the whole term, ASCII case-insensitively. Reject invalid or conflicting occurrences regardless of order.
function listIsWhole(holder, list, length) {
  const qualified = `${fold(list)}@`;
  const seen = new Map();
  for (const key of Object.keys(holder)) {
    const k = fold(key);
    const term = k.startsWith('@') ? k.slice(1) : k.startsWith(qualified) ? k.slice(qualified.length) : k;
    if (!TERMS.has(term)) continue;
    if (!seen.has(term)) seen.set(term, []);
    seen.get(term).push(holder[key]);
  }
  for (const [term, values] of seen) {
    if (values.some((v) => v !== values[0])) return false;
    if (!TERMS.get(term)(values[0], length, seen)) return false;
  }
  return true;
}
/**
 * Admission makes one combined map read if it has privilege IDs to check. The boundary reads the map afresh for each nonempty
 * privilege action; an empty action makes no map read.
 * @param {string[]} ids the privilege ids about to be checked
 */
const privilegeMapReadNeeded = (ids) => ids.length > 0;

// One GET over the caller's read-only port (`read(apiPath, options)` answering `{ status, data }`). Give the port fresh options for
// each request so mutations to them do not carry over.
const readPrivilegeMap = (read) => read(PRIVILEGE_MAP_PATH, { headers: { Consistency: 'Strong' } });

// Several tables' own definitions in one GET, with the fields a definition read by name asks for:
//   GET EntityDefinitions?$select=LogicalName%2CMetadataId%2CPrivileges&$filter=LogicalName%20eq%20'contoso_a'%20or%20LogicalName%20eq%20'contoso_b'
//   -> { "value": [ { "LogicalName": "contoso_a", "MetadataId": "<guid>", "Privileges": [ ... ] }, ... ] }     (a table that is not there has no row)
// It is the source the map is compared with, never the map: a filtered list cannot show which other tables share a privilege.
// `Consistency: Strong`, so a table made moments ago in this run is in the answer.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/query-metadata-web-api
const DEFINITIONS_PATH = `EntityDefinitions?$select=${encodeURIComponent('LogicalName,MetadataId,Privileges')}&$filter=`;
// The same with where a table's rows are and who can own them, for tables an earlier run of a first build may have made (grant-first-build.js).
const DEFINITIONS_WITH_ROWS_PATH = DEFINITIONS_PATH.replace('&$filter=', `${encodeURIComponent(',EntitySetName,OwnershipType')}&$filter=`);
// The SDK puts the same number of names in one metadata filter, which keeps the URL far under the service's limit.
const TABLES_PER_READ = 40;

/**
 * The definitions of `tables`, up to TABLES_PER_READ in one request: each table's row as the service answered it, by its name (lower case).
 * A table with no row is one these reads settled nothing about, and the caller asks for it by name: only a definition asked for by name and
 * answered 404 shows that a table is not there. So a list that leaves a table out never does, nor does a refused or partial answer, or one
 * that names a table nobody asked for or one table twice. A table that would be asked for alone is not asked for here (one request either way).
 * @returns {Promise<Map<string, object>>}
 */
async function readTableDefinitions(read, tables, withRows = false) {
  const rows = new Map();
  for (let at = 0; at < tables.length; at += TABLES_PER_READ) {
    const group = tables.slice(at, at + TABLES_PER_READ);
    if (group.length < 2 || !group.every((t) => LOGICAL_NAME_RE.test(t))) continue;
    let answer;
    const { odataLit } = require('../contract/odata.js');
    try { answer = await read(`${withRows ? DEFINITIONS_WITH_ROWS_PATH : DEFINITIONS_PATH}${encodeURIComponent(group.map((t) => `LogicalName eq '${odataLit(t)}'`).join(' or '))}`, { headers: { Consistency: 'Strong' } }); } catch { continue; } // no answer settles nothing either
    const data = answer && answer.status === 200 ? answer.data : null;
    if (!isObject(data) || !own(data, 'value') || !Array.isArray(data.value) || !data.value.length || !listIsWhole(data, 'value', data.value.length)) continue;
    const wanted = new Set(group.map(lower));
    const found = new Map();
    const whole = data.value.every((row) => {
      if (!isObject(row) || !own(row, 'LogicalName') || typeof row.LogicalName !== 'string') return false;
      const name = lower(row.LogicalName);
      if (!wanted.has(name) || found.has(name) || !own(row, 'Privileges') || !Array.isArray(row.Privileges) || !listIsWhole(row, 'Privileges', row.Privileges.length)) return false;
      found.set(name, row);
      return true;
    });
    if (!whole) continue;
    for (const [name, row] of found) rows.set(name, row);
  }
  return rows;
}

// The ids of tables as they are now, in one GET: those named, or of every table when they are more than one filter takes.
//   GET EntityDefinitions?$select=LogicalName%2CMetadataId&$filter=LogicalName%20eq%20'contoso_a'%20or%20LogicalName%20eq%20'contoso_b'
//   -> { "value": [ { "LogicalName": "contoso_a", "MetadataId": "<guid>" }, ... ] }
// A table made again under the same name has another MetadataId.
const IDS_PATH = `EntityDefinitions?$select=${encodeURIComponent('LogicalName,MetadataId')}`;
/**
 * The ids of the `tables` that are there, by name (lower case), or null when the answer says nothing: refused, partial or malformed, or one
 * that names a table or an id twice.
 * @returns {Promise<Map<string, string>|null>}
 */
async function readTableIds(read, tables) {
  if (!tables.every((t) => LOGICAL_NAME_RE.test(t))) return null;
  const { odataLit } = require('../contract/odata.js');
  const filter = tables.length <= TABLES_PER_READ ? `&$filter=${encodeURIComponent(tables.map((t) => `LogicalName eq '${odataLit(t)}'`).join(' or '))}` : '';
  let answer;
  try { answer = await read(`${IDS_PATH}${filter}`, { headers: { Consistency: 'Strong' } }); } catch { return null; }
  const data = answer && answer.status === 200 ? answer.data : null;
  if (!isObject(data) || !Array.isArray(data.value) || !listIsWhole(data, 'value', data.value.length)) return null;
  if (!data.value.every((r) => isObject(r) && typeof r.LogicalName === 'string' && typeof r.MetadataId === 'string' && GUID_RE.test(r.MetadataId))) return null;
  const ids = new Map(data.value.map((r) => [lower(r.LogicalName), lower(r.MetadataId)]));
  return ids.size === data.value.length && new Set(ids.values()).size === ids.size ? ids : null;
}

/**
 * One table's own definition, read by its name (grant-tables.js readTableFacts), as the service has it now: a cached one can still be the
 * definition of a table deleted since.
 */
const NAMED_PATH = /^EntityDefinitions\(LogicalName='[^']+'\)\?\$select=LogicalName%2CMetadataId%2CPrivileges(?:%2CIsBPFEntity)?(?:%2CEntitySetName%2COwnershipType)?$/;
const readTableDefinition = (read, path) => read(path, { headers: { Consistency: 'Strong' } });

/**
 * Filter caller-supplied extra headers for the admission, live-plan, and write-boundary readers. Return a fresh
 * `{ Consistency: 'Strong' }` when requested on the map path or on a read of tables' definitions or ids, and the one-row page size on a count of a role's
 * holders (features/security/role-holders.js); return `undefined` otherwise.
 * @param {string} apiPath
 * @param {unknown} options what the read was handed beside its path
 * @returns {{ Consistency: 'Strong' }|{ Prefer: string }|undefined}
 */
function forwardedHeaders(apiPath, options) {
  const asked = options !== null && typeof options === 'object' && options.headers !== null && typeof options.headers === 'object' ? options.headers : undefined;
  const metadata = apiPath === PRIVILEGE_MAP_PATH || (typeof apiPath === 'string' && (apiPath.startsWith(DEFINITIONS_PATH) || apiPath.startsWith(DEFINITIONS_WITH_ROWS_PATH) || apiPath === IDS_PATH || apiPath.startsWith(`${IDS_PATH}&`) || NAMED_PATH.test(apiPath)));
  if (metadata) return asked && asked.Consistency === 'Strong' ? { Consistency: 'Strong' } : undefined;
  if (!asked || asked.Prefer === undefined) return undefined; // the module below is loaded only for a count
  const { isHoldersPath, ONE_ROW } = require('../features/security/role-holders.js');
  return isHoldersPath(apiPath) && asked.Prefer === ONE_ROW.Prefer ? { ...ONE_ROW } : undefined;
}

// The privilege types one row lists, by privilege id (lower case), or null unless its list is whole and every privilege in it is well formed.
function rowPrivileges(row) {
  if (!own(row, 'Privileges') || !Array.isArray(row.Privileges) || !listIsWhole(row, 'Privileges', row.Privileges.length)) return null;
  const types = new Map();
  for (const p of row.Privileges) {
    if (!isObject(p) || !own(p, 'PrivilegeId') || typeof p.PrivilegeId !== 'string' || !GUID_RE.test(p.PrivilegeId)) return null;
    if (!own(p, 'PrivilegeType') || !PRIVILEGE_TYPES.has(p.PrivilegeType)) return null;
    const id = lower(p.PrivilegeId);
    if (types.has(id)) return null;
    types.set(id, p.PrivilegeType);
  }
  return types;
}

// The rows of a whole, valid answer, or null. Every row and every privilege is held to its grammar before any of it is used, whichever
// table it describes: one malformed row could be the one that names another table a granted privilege reaches, so an answer with any is
// not a map at all. Only the fields the map is built from are read (`LogicalName`, `MetadataId`, and each privilege's `PrivilegeId` and
// `PrivilegeType`); a privilege's `Name` and its depth flags (`CanBeBasic`, ...) are not inputs to it.
function validRows(answer) {
  const data = answer && answer.status === 200 ? answer.data : null;
  if (!isObject(data) || !own(data, 'value') || !Array.isArray(data.value) || !data.value.length || !listIsWhole(data, 'value', data.value.length)) return null;
  const names = new Set();
  const metadataIds = new Set();
  const typeOf = new Map();
  const rows = [];
  for (const row of data.value) {
    if (!isObject(row) || !own(row, 'LogicalName') || typeof row.LogicalName !== 'string' || !LOGICAL_NAME_RE.test(row.LogicalName)) return null;
    if (!own(row, 'MetadataId') || typeof row.MetadataId !== 'string' || !GUID_RE.test(row.MetadataId)) return null;
    const types = rowPrivileges(row);
    if (!types) return null;
    const name = lower(row.LogicalName);
    const metadataId = lower(row.MetadataId);
    if (names.has(name) || metadataIds.has(metadataId)) return null;
    names.add(name);
    metadataIds.add(metadataId);
    for (const [id, type] of types) {
      if (typeOf.has(id) && typeOf.get(id) !== type) return null;
      typeOf.set(id, type);
    }
    rows.push({ name, metadataId, types });
  }
  return rows;
}
/**
 * The tables each of `ids` applies to, from one answer of readPrivilegeMap (pure; nothing of the answer is kept): `tables`, a Map of
 * id -> Set of table logical names (lower case, sorted), or null for an id the answer does not show completely; and `disagreeing`, the
 * Set of `sources` whose row does not describe them.
 *
 * - An answer that is not whole and valid (validRows) maps every id to null.
 * - An id no row lists maps to null: a privilege the build compiled from a table must be listed by that table.
 * - Each Set includes the rows that list the id, including any disagreeing table.
 * - `sources` (table -> { metadataId, privileges }, each table the ids were compiled from, as its own definition read it) must agree with
 *   its row. A missing row, different MetadataId, or different privilege ID/type mapping means the two reads do not agree.
 *   The caller refuses the affected grant without dropping the disagreeing table (grant-admission.js `checkPrivilegeScope`).
 *   A source whose own privilege ids are not valid and distinct maps each of its ids to null.
 * @param {{ status: number, data: any }} answer
 * @param {Iterable<string>} ids privilege ids, lower case
 * @param {Map<string, { metadataId: string, privileges: Array<{ privilegeId: string, privilegeType: string }> }>} sources
 * @returns {{ tables: Map<string, Set<string>|null>, disagreeing: Set<string> }}
 */
function privilegeTablesOf(answer, ids, sources) {
  const wanted = [...ids];
  const tables = new Map(wanted.map((id) => [id, null]));
  const disagreeing = new Set();
  const rows = validRows(answer);
  if (!rows) return { tables, disagreeing };
  const byName = new Map(rows.map((r) => [r.name, r]));
  const unknown = new Set();
  for (const [table, source] of sources || []) {
    const own = new Map();
    let valid = true;
    for (const p of source.privileges || []) {
      const id = sourceKey(p.privilegeId);
      if (!GUID_RE.test(id) || own.has(id)) valid = false;
      else own.set(id, p.privilegeType);
    }
    if (!valid) { for (const p of source.privileges || []) unknown.add(sourceKey(p.privilegeId)); continue; }
    const row = byName.get(sourceKey(table));
    const agrees = !!row && row.metadataId === sourceKey(source.metadataId) && row.types.size === own.size && [...own].every(([id, type]) => row.types.get(id) === type);
    if (!agrees) disagreeing.add(sourceKey(table));
  }
  for (const id of wanted) {
    if (unknown.has(id)) continue;
    const listing = rows.filter((r) => r.types.has(id)).map((r) => r.name);
    if (!listing.length) continue;
    tables.set(id, new Set(listing.sort()));
  }
  return { tables, disagreeing };
}

module.exports = { privilegeMapReadNeeded, readPrivilegeMap, privilegeTablesOf, readTableDefinitions, readTableDefinition, readTableIds, forwardedHeaders, listIsWhole, rowPrivileges, PRIVILEGE_MAP_PATH };
