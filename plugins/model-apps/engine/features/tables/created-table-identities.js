'use strict';
// The MetadataId of each table in an invocation's createdTables, by logical name, kept on that set (which outlives the attempt:
// apply-body.js) under a non-enumerable symbol, so a later attempt still holds it and nothing is written where a later run reads it;
// not a build option (a build that grants nothing reads no new option) nor a module-level registry (which would outlive the engine).
// Written by the table create and the N:N create (entity-provision.js) and the flow phase (build/writer/business-process-flows.js), and read by the grant boundary (build/writer/security.js, writer/grant-boundary.js),
// both only for a spec that grants: a build that grants nothing does not load this module.
const TABLE_IDENTITIES = Symbol('created table identities');
// The table each process flow was first read back with, kept the same way: a build that is run again whole may not take another one.
const FLOW_TABLES = Symbol('flow backing tables');

function keptOn(set, key) {
  if (!Object.prototype.hasOwnProperty.call(set, key)) Object.defineProperty(set, key, { value: new Map() });
  return set[key];
}
const createdTableIdentities = (set) => keptOn(set, TABLE_IDENTITIES);

// Whether a grant names `table` and it was not there when the grants were decided (`verdict`, the admission's).
const grantedUnseen = (verdict, table) => ((verdict && verdict.tables && verdict.tables.get(String(table).toLowerCase())) || {}).presence === 'absent';

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * The identity of a table the platform makes with something this invocation just made: a process flow's backing table with its activation
 * (`flag` IsBPFEntity), an N:N relationship's table with the relationship (IsIntersect). Its id is in no answer to that write, so it is read
 * once, right after it, and only where it is needed: when a grant names the table and it was not there when the grants were decided
 * (`verdict`, the admission's). Only the place that sent that write may call this, once the service answered it as made by this very request:
 * never for something found, adopted, recovered or already active, nor after an answer that was lost.
 *   GET EntityDefinitions(LogicalName='new_ticketflow')?$select=LogicalName,MetadataId,IsBPFEntity
 *   -> { "LogicalName": "new_ticketflow", "MetadataId": "<guid>", "IsBPFEntity": true }
 * A table made a moment ago can still be missing from the metadata cache, so it is asked for again twice. One that does not read back is not
 * recorded, and a grant on it then stops as one on any table this run did not confirm.
 */
async function rememberMadeWith({ createdTables, verdict, sdk, table, flag, sleep }) {
  const name = String(table).toLowerCase();
  if (!(createdTables instanceof Set) || !grantedUnseen(verdict, name) || createdTableIdentities(createdTables).has(name)) return;
  const { requestClientOf } = require('../../transport/dataverse-requests.js');
  for (const wait of [0, 2000, 4000]) {
    if (wait) await sleep(wait);
    let row;
    try { row = (await requestClientOf(sdk).get(`/EntityDefinitions(LogicalName='${name}')?$select=LogicalName,MetadataId,${flag}`)).body; } catch { continue; }
    if (!row || String(row.LogicalName).toLowerCase() !== name || row[flag] !== true || !GUID_RE.test(row.MetadataId)) continue;
    createdTableIdentities(createdTables).set(name, row.MetadataId.toLowerCase());
    return;
  }
}
const flowBackingTables = (set) => keptOn(set, FLOW_TABLES);

module.exports = { createdTableIdentities, grantedUnseen, rememberMadeWith, flowBackingTables };
