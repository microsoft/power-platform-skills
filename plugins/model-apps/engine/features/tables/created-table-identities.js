'use strict';
// The MetadataId of each table in an invocation's createdTables, by logical name, kept on that set (which outlives the attempt:
// apply-body.js) under a non-enumerable symbol, so a later attempt still holds it and nothing is written where a later run reads it;
// not a build option (a build that grants nothing reads no new option) nor a module-level registry (which would outlive the engine).
// Written by the table create (entity-provision.js) and read by the grant boundary (build/writer/security.js, writer/grant-boundary.js),
// both only for a spec that grants: a build that grants nothing does not load this module.
const TABLE_IDENTITIES = Symbol('created table identities');

function createdTableIdentities(set) {
  if (!Object.prototype.hasOwnProperty.call(set, TABLE_IDENTITIES)) Object.defineProperty(set, TABLE_IDENTITIES, { value: new Map() });
  return set[TABLE_IDENTITIES];
}

module.exports = { createdTableIdentities };
