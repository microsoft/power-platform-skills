'use strict';
// What the tables a grant names are now: the part of the facts of grant admission (grant-admission.js) and of the write boundary
// (writer/grant-boundary.js) that is read from table definitions. Which access a role already holds (grant-standing.js) is decided on the
// privileges answered here, so a table of the read that several share counts only when it is as whole as its own definition must be;
// anything else is read by name.
const { query } = require('./grant-standing.js');
const { lazyFunctions } = require('../support/lazy-functions.js');
const { readTableDefinitions, rowPrivileges } = lazyFunctions(() => require('./privilege-map.js')); // loaded only when a table is read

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
 * answer that is not a complete definition, else `{ presence: 'present', metadataId, privileges }`. Which tables each of those
 * privileges applies to is read separately (privilege-map.js). Admission makes one combined map read if it has privilege IDs to
 * check. The boundary reads the map afresh for each nonempty privilege action; an empty action makes no map read.
 * `{ bpf: true }` also reads `IsBPFEntity` in the same answer (`bpfEntity`), so a flow's backing table is identified as a
 * process-flow table by the same definition from which its privileges are compiled.
 */
async function readTableFacts(read, table, { bpf = false } = {}) {
  return tableFactsOf(await read(`EntityDefinitions(LogicalName='${odataString(table)}')${query([['$select', `LogicalName,MetadataId,Privileges${bpf ? ',IsBPFEntity' : ''}`]])}`), table, bpf);
}

/**
 * The facts of several tables, each as readTableFacts answers it, from one read of their definitions (privilege-map.js
 * readTableDefinitions). A table that read does not show whole is read by name, so what is wrong with it is said as it always was, and a
 * table counts as absent only on its own 404: a list that left out a table that is there would drop its approved grant. Whole takes in each
 * privilege and each depth flag it gives: entityPrivilegesOf reads only `false` as "not at this depth", so "false" would allow it.
 */
async function readTablesFacts(read, tables) {
  const facts = new Map();
  const rows = await readTableDefinitions(read, tables);
  for (const table of tables) {
    const row = rows.get(lower(table));
    const fact = row && rowPrivileges(row) && row.Privileges.every((p) => Object.values(CAN_BE).every((flag) => ['undefined', 'boolean'].includes(typeof p[flag]))) && tableFactsOf({ status: 200, data: row }, table);
    facts.set(table, fact && fact.presence === 'present' ? fact : await readTableFacts(read, table));
  }
  return facts;
}

function tableFactsOf(answer, table, bpf = false) {
  if (answer && answer.status === 404) return { presence: 'absent' };
  const body = answer && answer.status === 200 ? answer.data : null;
  // A definition that answers for another table, or without its id, does not show what this table is: 'invalid', refused whatever keys
  // are given (an approval names a table; it cannot stand for an answer about a different one). A success that carries no definition
  // at all (no body, or one that is not an object) is the same: the table answered, but not with what it is, so it is not left to be
  // decided later as a table that merely could not be read.
  if (answer && answer.status === 200 && (body === null || typeof body !== 'object' || Array.isArray(body))) return { presence: 'invalid' };
  if (body && (typeof body.LogicalName !== 'string' || lower(body.LogicalName) !== lower(table) || typeof body.MetadataId !== 'string' || !GUID_RE.test(body.MetadataId))) return { presence: 'invalid' };
  if (!body || !Array.isArray(body.Privileges) || !body.Privileges.length) return { presence: 'unknown' };
  const metadataId = lower(body.MetadataId);
  const privileges = entityPrivilegesOf(body.Privileges);
  return { presence: 'present', metadataId, privileges, ...(bpf ? { bpfEntity: body.IsBPFEntity === true } : {}) };
}

module.exports = { readTableFacts, readTablesFacts, entityPrivilegesOf };
