'use strict';
// Sample rows whose status reason belongs to the Inactive state (contract/sample-row-values.js inactiveStatusRows). Dataverse refuses to add one, and its
// refusal came only after the rows ahead of it were written. So a run that adds sample rows looks whether it has to add such a row, and stops there if it does:
// before its first write where that is known then, and otherwise right before the first sample row. It stops only for what was read:
//   - the run has to add the row: it made the table itself; or the rows have a key, and the lookup the seeding step makes, answered whole, does not find it; or
//     they have none, and that step's own rule adds them (one that has rows is left as it is: unkeyed-sample-rows.js);
//   - and the table's status options, as Dataverse lists them now, put the row's code under the Inactive state. The spec's own word for a reason is not read for
//     that: a deployed one can differ, and keeps its state.
// That a table is not there is never concluded before the first write: for some seconds after it is made, every answer about one can say so (live), and its rows are
// then found a moment later. A row that is there already is never sent, whatever its status reason. A look that does not say stops nothing: the run goes on, and if
// it does have to add the row, Dataverse refuses it then - as for rows found by a key on a column the spec does not declare, in a table that is there.
// The look decides only whether to stop: the seeding step makes its own lookup, whatever was found here.
// Up to three reads a table with such a row and a stage: the table, its rows, and its status options where it has one to add. None for any other spec, and it is
// loaded only for a spec that has one.
const { BuildHalt } = require('../../transport/halt.js');
const { RETRY } = require('../../transport/retry-policy.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js');
const { inactiveStatusRows, inactiveRowStop } = require('../../contract/sample-row-values.js');
const { sampleRowWrites } = require('../../contract/sample-row-key.js');
const { ownValue } = require('../../support/own-keys.js');
const { sampleKeyTables, sampleRowsDecider } = require('./unkeyed-sample-rows.js');
const { readStatusOptions } = require('./schema-metadata.js');
const { presentIds, goesOn, ok, runEnded } = require('./sample-row-reads.js');

/** The tables that have such rows, parents first: sampleKeyTables' entries, with `inactive`, the indexes of the rows. */
const inactiveSampleTables = (spec) => sampleKeyTables(spec).flatMap((t) => {
  const inactive = inactiveStatusRows(spec, t.e, t.records);
  return inactive.length ? [{ ...t, inactive }] : [];
});

// A page that is not all there and names no next one - HTTP 206, or @Microsoft.Dynamics.CRM.morerecords without a link - is handed on as an answer that is no list.
const whole = (answer) => (ok(answer) && (answer.status !== 200 || (goesOn(answer.body) && !answer.body['@odata.nextLink'])) ? { status: 200 } : answer);

// The rows of `t.inactive` this run has to add, or null where the look does not say. Rows without a key are decided by the seeding step's own rule
// (sampleRowsDecider), so a table that step would leave as it is - one with rows, or whose answer does not show it empty - stops nothing here.
async function toAdd(provision, spec, t) {
  const client = requestClientOf(provision);
  if (!client) return null;
  const heard = { dataverse: { get: async (...args) => whole(await client.get(...args)), getAbsolute: async (...args) => whole(await client.getAbsolute(...args)) } };
  try {
    if (t.column && !t.ask && !t.problem) {
      const there = await presentIds(heard, t, t.inactive.map((i) => t.records[i]), spec, t.column);
      if (!there || there.unread) return null;
      if (there.ids) return [];
      return there.named ? t.inactive.filter((_, n) => !there.found[n]) : null; // a row without its id or its key: which rows are there is not said
    }
    if (!t.ask && t.problem && t.problem.kind === 'unkeyed') {
      const entry = await sampleRowsDecider({ spec, provision: heard, stage: 'rows' }).decide(t.e);
      return !entry ? null : entry.state === 'add' ? t.inactive : [];
    }
  } catch (thrown) { if (runEnded(thrown)) throw thrown; }
  return null; // a key on a column the spec does not declare: how its rows are found is not known here
}

// Those of `rows` whose code Dataverse lists under the Inactive state now (schema-metadata.js readStatusOptions: { Value, State }).
async function inactiveNow(provision, spec, t, rows, captured) {
  const { statusOf } = sampleRowWrites(spec, t.e, t.records);
  const { options = [] } = await readStatusOptions(requestClientOf(provision), t.logical);
  const states = new Map(options.map((option) => [option && option.Value, option && option.State]));
  return rows.filter((i) => {
    const reason = statusOf(i);
    const made = reason && ownValue(captured[t.logical], reason.label);
    return states.get(made ? made.value : reason ? reason.statuscode : t.records[i].statuscode) === 1;
  });
}

// Why the run has to add row `i`, for the words of the stop: it made the table, the table has no rows, or the lookup by the rows' key did not find it.
function reasonToAdd(t, i, madeNow) {
  if (madeNow) return {};
  if (!t.column) return { empty: true };
  const is = (name) => String(name).toLowerCase() === t.column.toLowerCase();
  const [, value] = Object.entries(t.records[i]).find(([name]) => is(name)) || [];
  return { missing: { column: t.column, value, name: is((t.e.primaryAttribute || {}).schemaName) } };
}

/**
 * Stops on a row to add in an inactive status.
 * @param {{ spec: object, provision: object, made?: (logical: string) => boolean, settled?: Set<string>, seeding?: boolean, captured?: object }} run `made`: whether this
 *   invocation made the table; `settled`: the tables an earlier look of the run showed to have every such row, which are not read again (filled here); `seeding`: the
 *   look right before the rows, with the values `captured` for the status reasons (the data model's statusReasonValues)
 */
async function refuseInactiveSampleRows({ spec, provision, made = () => false, settled = new Set(), seeding = false, captured = {} }) {
  for (const t of inactiveSampleTables(spec)) {
    if (settled.has(t.logical)) continue;
    const rows = made(t.logical) ? t.inactive : await toAdd(provision, spec, t);
    if (rows && !rows.length) settled.add(t.logical);
    const refused = rows && rows.length ? await inactiveNow(provision, spec, t, rows, captured) : [];
    if (refused.length) {
      throw new BuildHalt(`sample-data failed: ${inactiveRowStop(t.table, t.records, refused, reasonToAdd(t, refused[0], made(t.logical)))} ${seeding ? 'No sample row was written.' : 'Nothing was written.'}`, { phase: 'sample-data', code: 'SAMPLE_DATA_INACTIVE_STATUS', recoverable: false, retry: RETRY.NEVER });
    }
  }
}

module.exports = { inactiveSampleTables, refuseInactiveSampleRows };
