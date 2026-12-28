'use strict';
// The MetadataId of each table in an invocation's createdTables, by logical name, kept on that set (which outlives the attempt:
// apply-body.js) under a non-enumerable symbol, so a later attempt still holds it and nothing is written where a later run reads it;
// not a build option (a build that grants nothing reads no new option) nor a module-level registry (which would outlive the engine).
// Written by the table create (entity-provision.js) and read by the grant boundary (build/writer/security.js, writer/grant-boundary.js),
// both only for a spec that grants: a build that grants nothing does not load this module.
const TABLE_IDENTITIES = Symbol('created table identities');
// The table each process flow was first read back with, kept the same way: a build that is run again whole may not take another one.
const FLOW_TABLES = Symbol('flow backing tables');

function keptOn(set, key) {
  if (!Object.prototype.hasOwnProperty.call(set, key)) Object.defineProperty(set, key, { value: new Map() });
  return set[key];
}
const createdTableIdentities = (set) => keptOn(set, TABLE_IDENTITIES);
const flowBackingTables = (set) => keptOn(set, FLOW_TABLES);

module.exports = { createdTableIdentities, flowBackingTables };
