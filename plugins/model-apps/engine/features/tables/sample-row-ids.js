'use strict';
// The primary ids the rows of a keyless group are sent with (unkeyed-sample-rows.js, THE ROWS' IDS, says what they are for; keyed-sample-rows.js makes those of rows with a key below them): how each is made, and what finding some of them says of the
// group. Nothing here reads or sends anything but the organization's id, by the reader it is handed.
const { sampleRecordsFor, sampleRowKeyResolved, sampleRowsResolved } = require('../../contract/app-spec.js');
const { sampleRowWrites } = require('../../contract/sample-row-key.js');
const { idText } = require('../../transport/insert-outcome.js');

const lower = (name) => String(name).toLowerCase();
// The texts the ids are the hashes of: a line that names the kind of id, then the organization's id, the table's MetadataId and its logical name, each on a line of its own, ids bare, all in
// lower case; for a row but the first, the group's digest and the row's place follow. Two versions of the plugin exclude each other only while both write the anchor alike, so it never changes
// (sample-rows-once.test.js holds the values). A change to the other makes a group of the version before not certain, never added twice.
const ANCHOR = 'model-apps/sample-rows/anchor/v1';
const ROW = 'model-apps/sample-rows/row/v1';
const sha256 = (text) => require('../../support/sha256.js').sha256Hex(text);
/** A version 8 UUID, the hash's first 16 bytes but for the version and variant bits, or null when a fact is no id. */
function hashedId(line, { organizationId, metadataId, table }, ...more) {
  const facts = [idText(organizationId), idText(metadataId)];
  if (facts.includes(null)) return null;
  const hex = sha256([line, ...facts, table, ...more].join('\n').toLowerCase());
  // See https://www.rfc-editor.org/rfc/rfc9562#name-uuid-version-8
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${((parseInt(hex[16], 16) & 3) | 8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
/** The primary id of the first keyless sample row of a table, the same for every spec. */
const anchorIdOf = (facts) => hashedId(ANCHOR, facts);
/** That of the row at `index` of the group whose digest is `group`. */
const rowIdOf = (facts, group, index) => hashedId(ROW, facts, group, index);
/**
 * A reader of the digest of a table's sample rows as the spec says them, by logical name: every row in order, its values with choices as the numbers they are sent as, its status reason with the state
 * and the value the spec declares for the label (sampleRowWrites), and each lookup by its name, the parent's table and place, and the digest of the parent's own group. The place alone would not say WHICH
 * parent: two specs with other parents and the same rows below them would give those rows one id, and each would take the other's for its own. For the same reason a group's digest holds the columns its
 * rows are found by: equal rows found by another column can be other rows of the table, once one was renamed. Nothing the service answered is in it, so every run of a spec makes the same one.
 * `bindsOf(e)` answers each row's binds (entity-provision.js parentBinds). Null for a group that cannot be read so: its own step says why.
 */
function sampleGroupDigests(spec, bindsOf) {
  const { stableStringify } = require('../../contract/phase-diff.js');
  const done = new Map();
  const digestOf = (logical) => {
    if (done.has(logical)) return done.get(logical);
    done.set(logical, 'own'); // what a row that binds to its own table finds here
    const e = spec.entities.find((x) => lower(x.schemaName) === logical);
    const records = sampleRecordsFor(spec, e);
    const binds = bindsOf(e);
    const { statusOf } = sampleRowWrites(spec, e, records);
    // A reason is one value in whatever language a row names it: written as its label, so that the digest is that of the row that names it by that one.
    const rows = sampleRowsResolved(e, records, spec).map(({ $parent, $parents, ...values }, i) => ({ values: statusOf(i) ? { ...values, statusReason: statusOf(i).label } : values, status: statusOf(i), binds: binds[i].map((b) => [b.navProperty, b.parentEntity, b.parentIndex, digestOf(b.parentEntity)]) }));
    const { column, ask = [] } = sampleRowKeyResolved(e, records, spec);
    done.set(logical, sha256(stableStringify({ foundBy: [column, ask], rows })));
    return done.get(logical);
  };
  // Nothing is kept of a failure: a table left at 'own' would no longer say which parent the next group's rows bind to.
  return (logical) => { try { return digestOf(logical); } catch { done.clear(); return null; } };
}
/**
 * The ids a table's keyless rows are sent with, put on the rows that state none (`records`, the group's): `{ column, ids, anchor, ofGroup }`, the ids in the rows' order and in lower case (null for one a row
 * states that is no id), the place of the one with the anchor, if any, and those of the rows with an id of this group alone; or null when the rows are sent as they are. `first` is the place of the first row sent, `table` what is known of the
 * table (`{ id, metadataId, tableType }`), `who` a reader of WhoAmI's answer (identityReader), asked last, and `digestOf` one of sampleGroupDigests.
 */
async function sampleRowIds({ logical, records, first, table, who, digestOf }) {
  const own = records.map(({ body }) => Object.keys(body).find((column) => lower(column) === lower(table.id)));
  const stated = own.every((column) => column !== undefined); // each is the row it says, and nothing else has to be known
  if (table.tableType !== 'Standard' || (!stated && !idText(table.metadataId))) return null;
  const facts = stated ? null : { organizationId: (await who()).OrganizationId, metadataId: table.metadataId, table: logical };
  if (!stated && anchorIdOf(facts) === null) return null;
  const group = !stated && records.length > 1 ? digestOf(logical) : null;
  const ofGroup = [];
  const ids = records.map(({ body }, i) => {
    if (own[i] !== undefined) return idText(body[own[i]]) && lower(idText(body[own[i]]));
    if (i !== first && group === null) return null;
    if (i !== first) ofGroup.push(i);
    return (body[table.id] = i === first ? anchorIdOf(facts) : rowIdOf(facts, group, i));
  });
  return { column: table.id, ids, anchor: own[first] === undefined ? first : null, ofGroup };
}
/**
 * What is wrong with rows of one table that state one id for two of them, in words, or null: Dataverse refuses the insert that needs the id a second time, so a run that would send it says so before it adds any row of the
 * table. `there`: the id each row has in the table, where a run has looked them up by their key, undefined for a row that is not there; without it none is. A row that is there is not sent, and needs the id only when it
 * has it: two rows there under ids of their own are no fault, as they were none before 2.32.0. A row of an elastic table is its id AND its partition: rows that state one id and other values of
 * `partitionid` are two rows there (https://learn.microsoft.com/power-apps/developer/data-platform/use-elastic-tables). `table` is the sampleData key as written. The column is `<table>id`, as statesOwnIds reads it.
 */
function idStatedTwice(e, records, table, there = []) {
  const twice = rowsOfOneId(e, records, there, (row, column) => row[Object.keys(row).find((name) => lower(name) === column)]);
  return twice && `State an id for one row only: sampleData['${table}'] rows [${twice.rows[0]}] and [${twice.rows[1]}] state the same one (${twice.id}), and Dataverse refuses the second.`;
}
function rowsOfOneId(e, records, there, valueOf) {
  const groups = new Map();
  for (const [i, row] of records.entries()) {
    const stated = (column) => valueOf(row || {}, column);
    const id = idText(stated(`${lower(e.schemaName)}id`));
    if (id === null || (there[i] && lower(idText(there[i])) !== lower(id))) continue;
    const one = JSON.stringify([lower(id), String(stated('partitionid') ?? '')]);
    const rows = groups.get(one) || groups.set(one, []).get(one);
    rows.push(i);
    if (rows.length === 2 && rows.some((row) => !there[row])) return { rows, id };
  }
  return null;
}
/** What a plan's line says of such rows: it reads nothing, so it does not know which of them are there. The rows are read in place, since a plan can have very many: an id column in another letter case, which Dataverse does not take, is not seen. */
function idTwiceNote(e, records) {
  const twice = rowsOfOneId(e, records, [], (row, column) => row[column]);
  return twice ? ` (rows [${twice.rows[0]}] and [${twice.rows[1]}] state the same id: the run stops if it needs it for both)` : '';
}
/** What the ids take of a table this run made, of which nothing was read: the id its create was answered with (`entities`, the data model's; else `claimed()`), and what every table a build makes is. */
function madeTableFacts(logical, entities, claimed) {
  const own = Object.values(entities).find((t) => t && t.metadataId && t.logicalName === logical);
  return { id: `${logical}id`, tableType: 'Standard', metadataId: own ? own.metadataId : claimed() };
}
/** What reading them back (`{ there }`, one Boolean a row; none when it could not be told) says of the group (`rowIds`, sampleRowIds): the places `missing`; `shared`, that the only row known is the one whose id every spec's first row has; and `all`, that every one is there and they are this group's. */
function groupThere({ there = null }, { ids, anchor, ofGroup }) {
  if (!there) return { missing: [], shared: false, all: false };
  // One row is there under one id, so of two rows that state the same one the second is not.
  const seen = new Set();
  const missing = there.flatMap((is, i) => (is && !seen.has(ids[i]) && seen.add(ids[i]) ? [] : [i]));
  const shared = there[anchor] === true && !ofGroup.some((i) => there[i]);
  return { missing, shared, all: !missing.length && !shared };
}

module.exports = { idStatedTwice, idTwiceNote, madeTableFacts, hashedId, anchorIdOf, rowIdOf, sampleGroupDigests, sampleRowIds, groupThere };
