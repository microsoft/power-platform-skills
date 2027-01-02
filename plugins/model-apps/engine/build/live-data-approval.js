'use strict';
// Whether what an approval would hold is the plan it was made from, part for part (operations/data-plan-live.js asks before it answers).
//
// A person approves by that answer and a host binds its receipt to it, and neither can see that a part is missing: a list that lost an entry is
// a right list of fewer, and a value that became null is a right value. So the planner also keeps, apart from both, a copy of what it planned
// (`frozen`, live-data-plan.js), and the three are compared: the same tables in the same order with their owner, key, id, set and status reasons; each row once, in the
// same state and whole - the values to be sent with their types, its parents, or the id of the row there; and every option a row to add sends, with its
// label. What both the preview and the approval are to say of a table has to be there in both and the same. Pure.

// Every value compared came from JSON or goes into it, so its text is the value with its type: 1 is not "1", and null is not a value left out.
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const stateOf = (rows) => rows.map(({ row, state }) => [row, state]);
// What only one of the two says of a table; anything else is said by both.
const PREVIEW_ONLY = ['table', 'exists', 'stops', 'undecided', 'rows'];
const APPROVAL_ONLY = ['table', 'tableId', 'entitySet', 'options', 'rows'];
const others = (table, own) => Object.entries(table).filter(([name]) => !own.includes(name)).sort(([a], [b]) => (a < b ? -1 : 1));

function tableGap(planned, shown, bound, at) {
  if (shown.exists !== true || shown.stops.length || shown.undecided.length) return 'what is known of the table';
  const { tableId, entitySet, owner, key, statusReasons } = bound;
  if (!same({ tableId, entitySet, owner, key, statusReasons }, planned.about)) return 'the table, its owner, its key or its status reasons';
  if (!same(others(shown, PREVIEW_ONLY), others(bound, APPROVAL_ONLY))) return 'what is shown of the table';
  if (!same(stateOf(shown.rows), stateOf(planned.rows))) return 'the rows shown';
  if (!same(bound.rows, planned.rows)) return 'the rows approved';
  const parents = bound.rows.flatMap((row) => row.parents || []);
  if (!parents.every((p) => at.has(p.table) && at.get(p.table).rows.some((r) => r.row === p.row))) return 'a parent that is not in the plan';
  return same(bound.options.map((o) => JSON.stringify(o)).sort(), [...new Set(planned.options.map((o) => JSON.stringify(o)))].sort()) ? null : 'the options used';
}

/**
 * The first thing in which the approval of a plan (planSampleData) is not the plan, as words for a log; null when it is, whole.
 * @param {{ status: string, tables: object[], bound: object[]|null, frozen: object[] }} plan
 */
function approvalGap({ status, tables, bound, frozen }) {
  if (!same(tables.map((t) => t.table), frozen.map((t) => t.table))) return 'the tables shown';
  const adds = frozen.some((t) => t.rows.some((r) => r.state === 'missing'));
  const decided = tables.every((t) => !t.undecided.length && !t.stops.length);
  if ((status === 'ready') !== (adds && decided) || (status === 'ready') !== (bound !== null)) return 'the status';
  if (bound === null) return null;
  if (!same(bound.map((t) => t.table), frozen.map((t) => t.logical))) return 'the tables approved';
  const at = new Map(bound.map((t) => [t.table, t]));
  for (let i = 0; i < frozen.length; i += 1) {
    const gap = tableGap(frozen[i], tables[i], bound[i], at);
    if (gap) return `${gap}, ${frozen[i].logical}`;
  }
  return null;
}

module.exports = { approvalGap };
