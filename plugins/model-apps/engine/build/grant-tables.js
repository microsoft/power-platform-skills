'use strict';
// What the tables a grant names are now: the part of the facts of grant admission (grant-admission.js) and of the write boundary
// (writer/grant-boundary.js) that is read from table definitions. Which access a role already holds (grant-standing.js) is decided on the
// privileges answered here. A read that several tables share only saves requests: a table of it counts when it is whole and consistent,
// and a refusal that rests on one is decided again on the tables' own definitions (readTablesAlone). Anything else is read by name.
const { query } = require('./grant-standing.js');
const { exposesNoPrivileges } = require('../features/security/grant-approval.js');
const { lazyFunctions } = require('../support/lazy-functions.js');
const { readTableDefinitions, readTableDefinition, rowPrivileges } = lazyFunctions(() => require('./privilege-map.js')); // loaded only when a table is read

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const lower = (v) => String(v).trim().toLowerCase();

const odataString = (v) => String(v).replace(/'/g, "''");
// The SDK's scope -> CanBe* flag of a privilege.
const CAN_BE = Object.freeze({ user: 'CanBeBasic', businessUnit: 'CanBeLocal', parentChild: 'CanBeDeep', organization: 'CanBeGlobal' });

// The privilege metadata of a present table, in the shape compileRolePrivileges reads (the SDK's getEntityPrivileges answer):
// [{ name, privilegeId, privilegeType, scopes }], `scopes` the App Spec scopes its CanBe* flags allow (a flag that is absent allows).
const entityPrivilegesOf = (privileges) => privileges.map((p) => ({ name: p.Name, privilegeId: p.PrivilegeId, privilegeType: p.PrivilegeType, scopes: Object.keys(CAN_BE).filter((s) => p[CAN_BE[s]] !== false) }));

/**
 * One table's facts over `read` (a GET of a Web API path): `{ presence: 'absent' }` on a 404, `{ presence: 'invalid' }` on a success
 * that does not carry this table's definition with its id, `{ presence: 'unknown' }` on any other
 * answer that is not a complete definition, with `exposesNone` when it is a whole one that lists no privilege, else
 * `{ presence: 'present', metadataId, privileges }`. Which tables each of those
 * privileges applies to is read separately (privilege-map.js). Admission makes one combined map read if it has privilege IDs to
 * check. The boundary reads the map afresh for each nonempty privilege action; an empty action makes no map read.
 * `{ bpf: true }` also reads `IsBPFEntity` in the same answer (`bpfEntity`), so a flow's backing table is identified as a
 * process-flow table by the same definition from which its privileges are compiled. `{ rows: true }` also reads there which entity set holds
 * the table's rows and what can own them (`entitySet`, `ownership`), for grant-first-build.js.
 */
async function readTableFacts(read, table, { bpf = false, rows = false } = {}) {
  return tableFactsOf(await readTableDefinition(read, `EntityDefinitions(LogicalName='${odataString(table)}')${query([['$select', `LogicalName,MetadataId,Privileges${bpf ? ',IsBPFEntity' : ''}${rows ? ',EntitySetName,OwnershipType' : ''}`]])}`), table, { bpf, rows });
}

// Whether a row of the shared read shows one table's privileges beyond doubt: each depth flag a boolean (entityPrivilegesOf reads only
// `false` as "not at this depth", so "false" would allow it), one privilege per type (the compile takes the first of a type), and each
// named for this table, as Dataverse names a table's own: "prv" + type + schema name, e.g. prvReadcontoso_Task of contoso_task. A table that
// lists another's privilege, as an activity lists prvReadActivity, may be right; its own definition says so.
function isOwnRow(row, table) {
  return !!rowPrivileges(row) && new Set(row.Privileges.map((p) => p.PrivilegeType)).size === row.Privileges.length
    && row.Privileges.every((p) => typeof p.Name === 'string' && lower(p.Name) === lower(`prv${p.PrivilegeType}${table}`) && Object.values(CAN_BE).every((flag) => ['undefined', 'boolean'].includes(typeof p[flag])));
}
// Whether a table has the id of another table, or one of its privileges the id of another table's under another name.
function clashes(table, facts) {
  const mine = facts.get(table);
  const names = new Map(mine.privileges.map((p) => [lower(p.privilegeId), lower(p.name)]));
  return [...facts].some(([t, f]) => t !== table && f.presence === 'present' && (f.metadataId === mine.metadataId || f.privileges.some((p) => names.has(lower(p.privilegeId)) && names.get(lower(p.privilegeId)) !== lower(p.name))));
}

/**
 * The facts of several tables, each as readTableFacts answers it, from one read of their definitions (privilege-map.js
 * readTableDefinitions); `shared` of the map names those that rest on it. A table that read does not show whole (isOwnRow), or that clashes
 * with another, is read by name, so what is wrong with it is said as it always was, and a table counts as absent only on its own 404: a
 * list that left out a table that is there would drop its approved grant. `{ each: true }` asks for no shared read.
 */
async function readTablesFacts(read, tables, { each = false, rows: withRows = false } = {}) {
  const facts = new Map();
  facts.shared = new Set();
  const rows = each ? new Map() : await readTableDefinitions(read, tables, withRows);
  for (const table of tables) {
    const row = rows.get(lower(table));
    const fact = row && isOwnRow(row, table) ? tableFactsOf({ status: 200, data: row }, table, { rows: withRows }) : null;
    if (fact && fact.presence === 'present') facts.shared.add(table);
    facts.set(table, facts.shared.has(table) ? fact : await readTableFacts(read, table, { rows: withRows }));
  }
  for (let clash; (clash = [...facts.shared].filter((t) => clashes(t, facts))).length;) {
    for (const table of clash) { facts.shared.delete(table); facts.set(table, await readTableFacts(read, table, { rows: withRows })); }
  }
  return facts;
}

/**
 * The same facts with each table that rests on the shared read read by name, or null when that says nothing else. Asked before anything is
 * refused on them. A table whose own read does not answer keeps what the shared read showed whole.
 */
async function readTablesAlone(read, facts, required) {
  const alone = new Map(facts);
  alone.shared = new Set(facts.shared);
  const said = (f) => JSON.stringify([f.presence, f.metadataId, f.privileges]);
  let differs = false;
  for (const table of facts.shared || []) {
    if (required && !required.has(table)) continue;
    let fact;
    try { fact = await readTableFacts(read, table); } catch { fact = { presence: 'unknown' }; }
    if (!required && fact.presence === 'unknown') continue;
    alone.shared.delete(table);
    if (said(fact) === said(facts.get(table))) continue;
    alone.set(table, fact);
    differs = true;
  }
  return differs ? alone : null;
}

function tableFactsOf(answer, table, { bpf = false, rows = false } = {}) {
  if (answer && answer.status === 404) return { presence: 'absent' };
  const body = answer && answer.status === 200 ? answer.data : null;
  // A definition that answers for another table, or without its id, does not show what this table is: 'invalid', refused whatever keys
  // are given (an approval names a table; it cannot stand for an answer about a different one). A success that carries no definition
  // at all (no body, or one that is not an object) is the same: the table answered, but not with what it is, so it is not left to be
  // decided later as a table that merely could not be read.
  if (answer && answer.status === 200 && (body === null || typeof body !== 'object' || Array.isArray(body))) return { presence: 'invalid' };
  if (body && (typeof body.LogicalName !== 'string' || lower(body.LogicalName) !== lower(table) || typeof body.MetadataId !== 'string' || !GUID_RE.test(body.MetadataId))) return { presence: 'invalid' };
  if (!body || !Array.isArray(body.Privileges) || !body.Privileges.length) return { presence: 'unknown', ...(body && rowPrivileges(body) ? { exposesNone: true } : {}) };
  const metadataId = lower(body.MetadataId);
  const privileges = entityPrivilegesOf(body.Privileges);
  return { presence: 'present', metadataId, privileges, ...(bpf ? { bpfEntity: body.IsBPFEntity === true } : {}), ...(rows ? { entitySet: body.EntitySetName, ownership: body.OwnershipType } : {}) };
}

// Whether this run is the one that makes a table: declared without `existing: true`, and confirmed absent now.
function makesTable(spec, facts) {
  const declared = new Map((spec.entities || []).filter((e) => e && typeof e.schemaName === 'string').map((e) => [lower(e.schemaName), e]));
  return (table) => declared.has(table) && declared.get(table).existing !== true && (facts.tables.get(table) || {}).presence === 'absent';
}

// One table's privileges as its definition gives them, made again from its facts (entityPrivilegesOf): what the SDK reads of a table to work
// out a role, e.g. { "LogicalName": "contoso_task", "Privileges": [ { "Name": "prvReadcontoso_Task", "PrivilegeId": "<id>", "PrivilegeType": "Read", "CanBeBasic": true, ... } ] }
const definitionOf = (table, privileges) => ({
  LogicalName: table,
  Privileges: privileges.map((p) => ({ Name: p.name, PrivilegeId: p.privilegeId, PrivilegeType: p.privilegeType, ...Object.fromEntries(Object.entries(CAN_BE).map(([scope, flag]) => [flag, p.scopes.includes(scope)])) })),
});

module.exports = { exposesNoPrivileges, definitionOf, readTableFacts, readTablesFacts, readTablesAlone, makesTable, entityPrivilegesOf };
