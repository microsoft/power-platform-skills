'use strict';
// Names the ids a fake organisation hands out by the rows they belong to, so a test can compare what a command line sent with
// what it should have sent without renumbering ids in the order they happen to appear (which would make a write to the WRONG row
// read the same as a write to the right one). The fakes' ids are random per run; their rows' names are not.
//
// helpers/fake-lifecycle-org.js contents() labels a row `<set> <id> "<name>"` (the name only when the set has a name column) and
// keeps relationship definitions apart, addressed by MetadataId, e.g.
//   savedqueries 90ab1bbe-68d8-49d6-9a5c-47a3dd6e4bbe "Active Task Items"
//   solutioncomponents 2eb1cbcd-4cf7-452a-9733-c7f66794fea0                     (no name: not named here)

const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const ROW_LABEL = /^(\S+) ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?: "(.*)")?$/i;

/**
 * Every named row of a lifecycle org, and its relationships, as id -> `savedqueries "Active Task Items"` /
 * `relationship <schema>`; `extra` ({ name: id }) adds ids the test seeded itself.
 */
function seededNames(org, extra = {}) {
  const names = new Map();
  for (const { label } of Object.values(org.contents())) {
    const row = ROW_LABEL.exec(label);
    if (row && row[3]) names.set(row[2].toLowerCase(), `${row[1]} "${row[3]}"`);
  }
  for (const r of org.metadata.relationships.values()) names.set(String(r.MetadataId).toLowerCase(), `relationship ${r.SchemaName}`);
  for (const [name, id] of Object.entries(extra)) names.set(String(id).toLowerCase(), name);
  return names;
}

// Every GUID in `value` (strings, keys, nested arrays and objects) replaced by `<its name>`, or `<unseeded id>` for one that is
// none of them; undefined properties are dropped, as JSON would drop them.
function named(names, value) {
  if (typeof value === 'string') return value.replace(GUID, (id) => `<${names.get(id.toLowerCase()) || 'unseeded id'}>`);
  if (Array.isArray(value)) return value.map((item) => named(names, item));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).map(([key, item]) => [named(names, key), named(names, item)]));
  }
  return value;
}

module.exports = { seededNames, named };
