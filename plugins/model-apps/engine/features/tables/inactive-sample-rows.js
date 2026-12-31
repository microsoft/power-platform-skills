'use strict';
// Sample rows whose status reason belongs to the Inactive state (contract/sample-row-values.js inactiveStatusRows). Dataverse refuses to add one, and said
// so only after the solution, the tables and the rows ahead of it were written. So a run that adds sample rows looks before its first write whether it has to
// add such a row, and stops there if it does. It stops only for what the look proves:
//   - there is no such table yet, so the run makes it and adds every row;
//   - the rows have a key, and the lookup the seeding step makes does not find one of them;
//   - the rows have no key, and the table is empty (one that has rows is left as it is: unkeyed-sample-rows.js).
// A row that is there already is never sent, whatever its status reason. A look that is not answered stops nothing: the run goes on, as it did before.
// One read a table with such a row, and one more of its rows when the table is there; none for any other spec. Loaded only for a spec that has one.
const { BuildHalt } = require('../../transport/halt.js');
const { RETRY } = require('../../transport/retry-policy.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js');
const { inactiveStatusRows, inactiveStatusFinding } = require('../../contract/sample-row-values.js');
const { sampleKeyTables } = require('./unkeyed-sample-rows.js');
const { presentIds, tableOf, goesOn, ok, runEnded } = require('./sample-row-reads.js');

/** The tables that have such rows, parents first: sampleKeyTables' entries, with `inactive`, the indexes of the rows. */
const inactiveSampleTables = (spec) => sampleKeyTables(spec).flatMap((t) => {
  const inactive = inactiveStatusRows(spec, t.e, t.records);
  return inactive.length ? [{ ...t, inactive }] : [];
});

// The rows of `t.inactive` this run has to add, as far as the look proves it.
async function toAdd(provision, spec, t) {
  if (t.column && !t.ask && !t.problem) {
    const rows = t.inactive.map((i) => t.records[i]);
    const there = await presentIds(provision, t, rows, spec, t.column);
    if (there === null) return t.inactive;
    if (there.unread) return [];
    return there.ids ? [] : t.inactive; // null when one of the rows is not there
  }
  const client = requestClientOf(provision);
  const table = await tableOf(client, t.logical);
  if (table === null) return t.inactive;
  // A key on a column the spec does not declare (`ask`): how its rows are found is not known here.
  if (table.unread || t.ask || !t.problem || t.problem.kind !== 'unkeyed') return [];
  const page = await client.get(`/${table.set}?$select=${table.id}&$top=1`);
  return ok(page) && Array.isArray(page.body.value) && !page.body.value.length && !goesOn(page.body) ? t.inactive : [];
}

async function refuseInactiveSampleRows({ spec, provision }) {
  for (const t of inactiveSampleTables(spec)) {
    let rows = [];
    try { rows = await toAdd(provision, spec, t); } catch (thrown) { if (runEnded(thrown)) throw thrown; }
    if (rows.length) {
      throw new BuildHalt(`sample-data failed: ${inactiveStatusFinding(t.table, t.records, rows)} Nothing was written.`, { phase: 'sample-data', code: 'SAMPLE_DATA_INACTIVE_STATUS', recoverable: false, retry: RETRY.NEVER });
    }
  }
}

module.exports = { inactiveSampleTables, refuseInactiveSampleRows };
