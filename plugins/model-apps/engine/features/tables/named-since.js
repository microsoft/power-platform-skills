'use strict';
// Sample rows that a build added without a name or key, and that the App Spec names since. The rows in the table do not have that name, so none is found by it, and each was added a second time. Where a build of 2.32.0 or
// later added them, they have the ids of their group without a key (unkeyed-sample-rows.js, THE ROWS' IDS), which can be worked out again: the spec as it was is this one without the values of the key. A row found under such an
// id is that sample row. It says nothing of rows an earlier version added, whose ids the service made, nor of a group that was changed in another way too: of that one only the first row's id, the same for every spec, is known.
// Nothing here reads or sends anything.
const { sampleRecordsFor, sampleRowKeyResolved } = require('../../contract/app-spec.js');
const { idText } = require('../../transport/insert-outcome.js');
const { anchorIdOf, rowIdOf, sampleGroupDigests } = require('./sample-row-ids.js');
const { keyOf, parentsOf } = require('./sample-row-reads.js');

const lower = (name) => String(name).toLowerCase();

/** `spec` as it was before the rows of the tables `names` had a name or key: without the values of the column each of them is found by. */
function withoutKeys(spec, names) {
  const sampleData = { ...spec.sampleData };
  for (const e of spec.entities.filter((x) => names.has(lower(x.schemaName)))) {
    const records = sampleRecordsFor(spec, e);
    const { column } = sampleRowKeyResolved(e, records, spec);
    if (column) sampleData[keyOf(spec, lower(e.schemaName))] = records.map((row) => Object.fromEntries(Object.entries(row).filter(([name]) => lower(name) !== lower(column))));
  }
  return { ...spec, sampleData };
}

/**
 * The groups that the rows of table `e` can have been when they had no name or key: `{ ids, first, ofGroup }` each, the ids in the rows' order (null for a row that states its own), the place of the one with the id every spec's
 * first row has, and the places of those with an id of this group alone. A group's ids take in those of the rows it binds to, so it is worked out for the tables above it as this run found them (`unnamed`, the logical
 * names of those whose rows were found so) and with all of them named since. `facts`: { organizationId, metadataId, table }; `idColumn` the table's id column; `bindsOf(e)` each row's binds (entity-provision.js sampleBinds).
 */
function groupsWithoutKey({ spec, e, facts, idColumn, bindsOf, unnamed }) {
  const logical = lower(e.schemaName);
  const binds = bindsOf(e);
  const first = binds.findIndex((of) => !of.some((b) => b.parentEntity === logical)); // of the first wave (selfReferenceWaves); none in a circle
  if (first < 0) return [];
  const above = new Set();
  const climb = (name) => { for (const b of parentsOf(sampleRecordsFor(spec, spec.entities.find((x) => lower(x.schemaName) === name)))) if (!above.has(lower(b.entity))) { above.add(lower(b.entity)); climb(lower(b.entity)); } };
  climb(logical);
  const groups = new Map();
  for (const names of [new Set([...above].filter((name) => unnamed.has(name))), above]) {
    const before = withoutKeys(spec, new Set([logical, ...names]));
    const records = sampleRecordsFor(before, e);
    if (sampleRowKeyResolved(e, records, before).column) continue; // another key found them, and does so still
    const digest = sampleGroupDigests(before, bindsOf)(logical);
    if (digest === null || groups.has(digest)) continue;
    const states = (row) => Object.keys(row).some((name) => lower(name) === lower(idColumn));
    const ids = records.map((row, i) => (states(row) ? null : i === first ? anchorIdOf(facts) : rowIdOf(facts, digest, i)));
    groups.set(digest, { ids, first, ofGroup: ids.flatMap((id, i) => (i === first || id === null ? [] : [i])) });
  }
  return [...groups.values()];
}

/** The ids that tell whether a row of any of these groups is there, a few of each: asked for with the lookup of the rows by their key, which costs no request. A group of which just these were deleted is not noticed. */
const idsToAsk = (groups) => [...new Set(groups.flatMap(({ ids, first, ofGroup }) => [ids[first], ids[ofGroup[0]], ids[ofGroup[ofGroup.length - 1]]]).filter((id) => idText(id)))];

/**
 * Settles the rows of an insert, `sent` (keyed-sample-rows.js), that are there without their key: `held`, the key each row under one of the ids has now, by id. Such a row gets its id (`there`), and `by` 'unnamed', or 'renamed'
 * when it has another key now; one whose key is another sample row's is that row. Answers 'known' when the group is this spec's, 'first' when only a nameless row is there under the id every spec's first row has, else null.
 */
function settleUnnamed(groups, held, sent, { byFold, foldOf }) {
  const textOf = (id) => { const now = held.get(id); return now === null || now === undefined ? '' : String(now); };
  const own = groups.find(({ ids, ofGroup }) => ofGroup.some((i) => held.has(ids[i])));
  if (!own) return groups.some(({ ids, first }) => held.has(ids[first]) && textOf(ids[first]) === '') ? 'first' : null;
  for (const row of sent) {
    const id = row.n ? own.ids[row.i] : null;
    if (!held.has(id)) continue;
    const now = textOf(id);
    const named = now === '' ? undefined : byFold.get(foldOf(now));
    // A row that the lookup found for another sample row is that one. Where it did not find that one either, the language tells the two keys apart, and this row only has a like one now.
    if (named && named.row !== row.i && !sent.some((other) => other.i === named.row)) continue;
    row.there = id;
    row.by = now === '' ? 'unnamed' : 'renamed';
    row.now = now;
  }
  return 'known';
}

module.exports = { groupsWithoutKey, idsToAsk, settleUnnamed };
