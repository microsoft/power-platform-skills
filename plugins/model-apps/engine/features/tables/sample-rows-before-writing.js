'use strict';
// The sample rows the sample-data step (entity-provision.js provisionSampleData) is certain to stop at, said before the build writes anything. Certain by what the App
// Spec says and by the lookup of their table, which the data-model phase makes anyway and is handed (`tablesThere`): no table that is there is asked about more often.
//
//   - a status reason the table does not declare, by its very label: the step takes its number from the data-model phase, which makes the declared ones alone;
//   - a parent of a table whose rows are added LATER: two tables that refer to each other, of which the App Spec lists this one first. The SDK makes the binds of a
//     table's rows before it looks for them, so it stops also where every row is there ("Cannot resolve bind ...: parent ... has no created id").
//
// Not every row comes so far. The step leaves out rows without a key where their table has rows, and the rows below those that are there, as the look before the first
// write decided (unkeyed-sample-rows.js). That look takes one 404 for a table still to be made, and a table just made can answer one; so before anything is
// refused on that word the table is asked about again (marked-tables.js), and where it is there after all its rows and those below them are not judged here: the
// step looks again, and may well have nothing to do. Nothing that 2.31.1 finished is stopped.

const { sampleRecordsFor } = require('../../contract/app-spec.js');
const { statusReasonTargets } = require('../../contract/sample-row-key.js');
const { BuildHalt } = require('../../transport/halt.js');
const { RETRY } = require('../../transport/retry-policy.js');
const { sampleKeyTables } = require('./unkeyed-sample-rows.js');
const { parentsOf } = require('./sample-row-reads.js');
const { sampleBinds } = require('./entity-provision.js');

const ROWS_NAMED = 10;
const quoted = (names) => names.map((name) => `'${name}'`).join(', ');
const also = (rows) => (rows.length ? ` The same goes for row${rows.length > 1 ? 's' : ''} ${rows.slice(0, ROWS_NAMED).join(', ')}${rows.length > ROWS_NAMED ? ` and ${rows.length - ROWS_NAMED} more` : ''}.` : '');
// One text for each thing that is wrong, with the first row it is of and the others: `problems` is [{ what, row, say(where) }].
function worded(table, problems) {
  const found = new Map();
  for (const { what, row, say } of problems) { if (!found.has(what)) found.set(what, { row, say, others: [] }); else if (!found.get(what).others.includes(row) && found.get(what).row !== row) found.get(what).others.push(row); }
  return [...found.values()].map(({ row, say, others }) => `${say(`sampleData['${table}'][${row}]`)}${also(others)}`);
}

/**
 * The texts of the rows the step would stop at, a list a table: [{ logical, problems }]. `comesTo(logical, keyless)`: whether the step looks at these rows at all.
 */
function rowsThatStop(spec, comesTo) {
  const tables = sampleKeyTables(spec);
  const order = new Map(tables.map(({ logical }, i) => [logical, i]));
  // A parent no sample row matches is refused by validation; where that was skipped, the step says it in its own words.
  const bindsOf = (e) => { try { return sampleBinds(spec)(e); } catch { return []; } };
  return tables.flatMap(({ e, logical, records, problem, table }, at) => {
    if (!comesTo(logical, Boolean(problem) && problem.kind === 'unkeyed')) return [];
    const declared = statusReasonTargets(e).map((t) => t.statusReason.label);
    const status = records.flatMap(({ statusReason }, row) => {
      if (!statusReason || declared.includes(String(statusReason))) return [];
      return [{ what: `undeclared ${statusReason}`, row, say: (where) => `${where}: '${statusReason}' is none of the status reasons ${e.schemaName} declares${declared.length ? ` (${quoted(declared)})` : ''}, and the build knows the number of no other. Write one of them as it is there, or add it to statusReasons[].` }];
    });
    const binds = bindsOf(e).flatMap((of, row) => of.filter((b) => order.get(b.parentEntity) > at).map((b) => ({ what: `parent ${b.parentEntity}`, row, say: (where) => `${where}: its parent is a sample row of ${b.parentEntity}, whose rows are added after those of ${e.schemaName}, since each of the two tables refers to the other. A row cannot be bound to one that is not added yet. Take $parent out of these rows and set the lookup after the build, or list ${b.parentEntity} first in entities[] if its own rows do not need ${e.schemaName}.` })));
    const problems = worded(table || sampleRecordsFor(spec, e), [...status, ...binds]);
    return problems.length ? [{ logical, problems }] : [];
  });
}

// These tables and all whose sample rows are below theirs, directly or through another table.
function withRowsBelow(spec, tables) {
  const found = new Set(tables);
  const above = new Map(sampleKeyTables(spec).map(({ logical, records }) => [logical, parentsOf(records).map((parent) => String(parent.entity).toLowerCase())]));
  for (let size = -1; size !== found.size;) {
    size = found.size;
    for (const [logical, parents] of above) if (parents.some((parent) => found.has(parent))) found.add(logical);
  }
  return found;
}

/**
 * Stops the build at them. `decided`: what the look before decided for the rows without a key and those below them (unkeyed-sample-rows.js); `notThere(entities)`:
 * the logical names of those of these tables that are not there, asked about more than once.
 */
async function checkRowsBeforeWriting({ spec, decided, notThere }) {
  const stateOf = (logical) => { const entry = decided && decided.get(logical); return entry ? entry.state : null; };
  const isAdded = (logical) => ['new', 'add'].includes(stateOf(logical));
  const undecided = (logical) => stateOf(logical) === null;
  // If the step came to every row not decided otherwise.
  const possible = rowsThatStop(spec, (logical) => undecided(logical) || isAdded(logical));
  if (!possible.length) return;
  const keyless = new Set(sampleKeyTables(spec).filter((t) => t.problem && t.problem.kind === 'unkeyed').map((t) => t.logical));
  const taken = [...(decided || new Map())].filter(([, entry]) => entry.state === 'new').map(([logical]) => logical);
  const ask = new Set([...taken, ...possible.filter((t) => undecided(t.logical) && keyless.has(t.logical)).map((t) => t.logical)]);
  const absent = ask.size ? await notThere(spec.entities.filter((e) => ask.has(e.schemaName.toLowerCase()))) : new Set();
  // What was decided for one of these on a wrong answer may be otherwise when the step looks again, and with it what becomes of the rows below it. Only they are left out.
  const unsure = withRowsBelow(spec, taken.filter((logical) => !absent.has(logical)));
  const found = rowsThatStop(spec, (logical, isKeyless) => !unsure.has(logical) && (undecided(logical) ? !isKeyless || absent.has(logical) : isAdded(logical))).flatMap((t) => t.problems);
  if (found.length) throw new BuildHalt(`sample-data cannot be finished: ${found.join(' ')} Nothing was written. Correct the App Spec, or run the command without --sample-data.`, { phase: 'preflight', code: 'sample-rows-refused', recoverable: false, retry: RETRY.NEVER });
}

/**
 * The dry run's share, on the lines of those tables' rows ("2 sample record(s) -> contoso_Log", and what is said of their key). It looked at no row, so it does not
 * know whether an apply comes to them, and says that.
 */
function markRowsThatStop(plan, spec) {
  const entity = new Map(spec.entities.map((e) => [e.schemaName.toLowerCase(), e.schemaName]));
  for (const { logical, problems } of rowsThatStop(spec, () => true)) {
    const item = plan.find((p) => p.phase === 'sample-data' && /record\(s\) -> (\w+)/.exec(p.label)?.[1] === entity.get(logical));
    if (item) Object.assign(item, { state: 'unknown', stateWhy: `an apply that has to add these rows stops at them, and this plan did not look whether they are there: ${problems.join(' ')}` });
  }
}

module.exports = { checkRowsBeforeWriting, markRowsThatStop };
