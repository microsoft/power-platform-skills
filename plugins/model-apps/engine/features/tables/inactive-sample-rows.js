'use strict';
// Sample rows whose status reason belongs to the Inactive state (contract/sample-row-values.js inactiveStatusRows). Dataverse refuses to add one, and said
// so only after the solution, the tables and the rows ahead of it were written. So a run that adds sample rows looks before its first write whether it has to
// add such a row, and stops there if it does. It stops only for what the look proves:
//   - the list of tables, filtered to its name, is whole and empty (sample-row-reads.js listedTable), and the list of its views is refused with 0x80041102:
//     there is no such table yet, so the run makes it and adds every row. One of the two proves nothing: they go back and forth for some seconds after a
//     table is made or deleted (live). Nor do both for a table this invocation made;
//   - the rows have a key, and the lookup the seeding step makes does not find one of them;
//   - the rows have no key, and the table is empty (one that has rows is left as it is: unkeyed-sample-rows.js).
// A row that is there already is never sent, whatever its status reason. A look that does not say stops nothing: the run goes on, as it did before, and if it does
// have to add the row, Dataverse refuses it then. So it is for rows found by a key on a column the spec does not declare, in a table that is there.
// Two reads a table with such a row, of the table and of its rows or its views; none for any other spec. Loaded only for a spec that has one.
const { BuildHalt } = require('../../transport/halt.js');
const { RETRY } = require('../../transport/retry-policy.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js');
const { odataFilterLiteral } = require('../../contract/odata.js');
const { inactiveStatusRows, inactiveStatusFinding } = require('../../contract/sample-row-values.js');
const { sampleKeyTables, sampleRowsDecider } = require('./unkeyed-sample-rows.js');
const { presentIds, tableOf, tableListPath, listedTable, runEnded } = require('./sample-row-reads.js');

/** The tables that have such rows, parents first: sampleKeyTables' entries, with `inactive`, the indexes of the rows. */
const inactiveSampleTables = (spec) => sampleKeyTables(spec).flatMap((t) => {
  const inactive = inactiveStatusRows(spec, t.e, t.records);
  return inactive.length ? [{ ...t, inactive }] : [];
});

// The rows of `t.inactive` this run has to add, as far as the look proves it. Rows without a key are decided by the seeding step's own rule
// (sampleRowsDecider), so a table that step would leave as it is - one with rows, or whose answer does not show it empty - stops nothing here.
async function toAdd(provision, spec, t, made) {
  const client = requestClientOf(provision);
  if (!client) return [];
  // The looks below read the table's own definition first. It is asked for as the list filtered to its name, with the same columns, since only that list
  // proves a table absent, and handed on as the answer they know: the one row, a 404, or an answer that says nothing.
  let absent = false;
  const get = async (path, ...rest) => {
    const [, logical, select] = /^\/EntityDefinitions\(LogicalName='(\w+)'\)\?\$select=([\w,]+)$/.exec(path) || [];
    if (!logical) return client.get(path, ...rest);
    const answer = await client.get(tableListPath(logical, select), ...rest);
    const listed = listedTable(answer, logical);
    if (listed.absent) { absent = true; return { status: 404 }; }
    return listed.row ? { status: 200, body: listed.row } : answer && answer.status >= 400 ? answer : { status: 200 };
  };
  const heard = { dataverse: { get, getAbsolute: (...args) => client.getAbsolute(...args) } };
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
  if (!missing && absent && !made(t.logical)) {
    // 400 { "error": { "code": "0x80041102", ... } }: Dataverse cannot resolve the type code of a table it does not have.
    try {
      const views = await client.get(`/savedqueries?$select=savedqueryid&$filter=returnedtypecode eq ${odataFilterLiteral(t.logical)}&$top=1`);
      missing = Boolean(views) && views.status === 400 && String(views.body && views.body.error && views.body.error.code).toLowerCase() === '0x80041102';
    } catch (thrown) { if (runEnded(thrown)) throw thrown; }
  }
  return missing ? t.inactive : [];
}
/** `made(logical)`: whether this invocation made the table, in an earlier attempt. */
async function refuseInactiveSampleRows({ spec, provision, made = () => false }) {
  for (const t of inactiveSampleTables(spec)) {
    const rows = await toAdd(provision, spec, t, made);
    if (rows.length) {
      throw new BuildHalt(`sample-data failed: ${inactiveStatusFinding(t.table, t.records, rows)} Nothing was written.`, { phase: 'sample-data', code: 'SAMPLE_DATA_INACTIVE_STATUS', recoverable: false, retry: RETRY.NEVER });
    }
  }
}

module.exports = { inactiveSampleTables, refuseInactiveSampleRows };
