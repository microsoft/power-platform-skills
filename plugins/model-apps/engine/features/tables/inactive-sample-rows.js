'use strict';
// Sample rows whose status reason belongs to the Inactive state (contract/sample-row-values.js inactiveStatusRows). Dataverse refuses to add one, and said
// so only after the solution, the tables and the rows ahead of it were written. So a run that adds sample rows looks before its first write whether it has to
// add such a row, and stops there if it does. It stops only for what the look proves:
//   - Dataverse says itself that there is no such table yet (saysNoTable), so the run makes it and adds every row;
//   - the rows have a key, and the lookup the seeding step makes does not find one of them;
//   - the rows have no key, and the table is empty (one that has rows is left as it is: unkeyed-sample-rows.js).
// A row that is there already is never sent, whatever its status reason. A look that does not say stops nothing: the run goes on, as it did before, and if it does
// have to add the row, Dataverse refuses it then. So it is for rows found by a key on a column the spec does not declare, in a table that is there.
// One read a table with such a row, and one more of its rows when the table is there; none for any other spec. Loaded only for a spec that has one.
const { BuildHalt } = require('../../transport/halt.js');
const { RETRY } = require('../../transport/retry-policy.js');
const { requestClientOf, saysNoTable } = require('../../transport/dataverse-requests.js');
const { inactiveStatusRows, inactiveStatusFinding } = require('../../contract/sample-row-values.js');
const { sampleKeyTables, sampleRowsDecider } = require('./unkeyed-sample-rows.js');
const { presentIds, tableOf, runEnded } = require('./sample-row-reads.js');

/** The tables that have such rows, parents first: sampleKeyTables' entries, with `inactive`, the indexes of the rows. */
const inactiveSampleTables = (spec) => sampleKeyTables(spec).flatMap((t) => {
  const inactive = inactiveStatusRows(spec, t.e, t.records);
  return inactive.length ? [{ ...t, inactive }] : [];
});

// The rows of `t.inactive` this run has to add, as far as the look proves it. Rows without a key are decided by the seeding step's own rule
// (sampleRowsDecider), so a table that step would leave as it is - one with rows, or whose answer does not show it empty - stops nothing here.
async function toAdd(provision, spec, t) {
  const client = requestClientOf(provision);
  if (!client) return [];
  let first; // the answer to the first read, which each of the looks below makes of the table's own definition
  const heard = { dataverse: {
    get: async (...args) => { const answer = await client.get(...args); if (first === undefined) first = answer; return answer; },
    getAbsolute: (...args) => client.getAbsolute(...args),
  } };
  let missing = false;
  try {
    if (t.column && !t.ask && !t.problem) {
      const there = await presentIds(heard, t, t.inactive.map((i) => t.records[i]), spec, t.column);
      missing = Boolean(there) && !there.unread && there.ids === null;
    } else if (!t.ask && t.problem && t.problem.kind === 'unkeyed') {
      const entry = await sampleRowsDecider({ spec, provision: heard, stage: 'rows' }).decide(t.e);
      missing = Boolean(entry) && entry.state === 'add';
    } else await tableOf(heard.dataverse, t.logical); // a key on a column the spec does not declare: how its rows are found is not known here
  } catch (thrown) { if (runEnded(thrown)) throw thrown; }
  return missing || saysNoTable(first, t.logical) ? t.inactive : [];
}
async function refuseInactiveSampleRows({ spec, provision }) {
  for (const t of inactiveSampleTables(spec)) {
    const rows = await toAdd(provision, spec, t);
    if (rows.length) {
      throw new BuildHalt(`sample-data failed: ${inactiveStatusFinding(t.table, t.records, rows)} Nothing was written.`, { phase: 'sample-data', code: 'SAMPLE_DATA_INACTIVE_STATUS', recoverable: false, retry: RETRY.NEVER });
    }
  }
}

module.exports = { inactiveSampleTables, refuseInactiveSampleRows };
