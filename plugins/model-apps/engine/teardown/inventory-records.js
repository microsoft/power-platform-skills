'use strict';
// The rows of a hosted teardown preview's lists as records, and whether the solution and the app are the ones the host named: what is asked before
// anything else is read (inventory-discover.js). What becomes of each thing is inventory.js.

const { currentLayerRows } = require('../managed/app-components.js');
const { isRestrictedSolution } = require('../managed/system-solutions.js');

const UNREAD = Object.freeze({ rows: Object.freeze([]), complete: false, why: 'failed' });
const low = (value) => (typeof value === 'string' ? value.toLowerCase() : '');
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// The records of a list by id, in the order of their ids, each by its current row: { byId, complete, why }. A record whose rows do not say which is
// the current one leaves the list incomplete: it could be the one that was asked about.
function recordsOf(list, column) {
  const read = list || UNREAD;
  const groups = new Map();
  for (const row of read.rows) groups.set(low(row[column]), [...(groups.get(low(row[column])) || []), row]);
  const byId = new Map();
  let known = true;
  for (const [id, rows] of [...groups].sort(([a], [b]) => byText(a, b))) {
    const current = currentLayerRows(rows);
    if (current.length === 1) byId.set(id, current[0]); else known = false;
  }
  return { byId, complete: read.complete && known, why: read.why || (known ? null : 'partial') };
}

/** Null when the spec's solution is the one the host named, else { status: 'not-ours' | 'undecided', why }. Asked before anything else is read. */
function solutionRefusal(spec, facts, solutionId) {
  if (isRestrictedSolution(spec.solution.uniqueName)) return { status: 'not-ours', why: 'built-in-solution' };
  const read = recordsOf(facts.solution, 'solutionid');
  if (!read.complete || read.byId.size > 1) return { status: 'undecided', why: read.why || 'ambiguous' };
  const [found] = read.byId;
  if (found === undefined) return { status: 'not-ours', why: 'solution-missing' };
  if (found[0] !== low(solutionId)) return { status: 'not-ours', why: 'other-solution' };
  return found[1].ismanaged ? { status: 'not-ours', why: 'managed' } : null;
}

/**
 * The same for the app: null too when there is none. The lookups are by the unique name and by the id the host named together, so another app under
 * the name, and the host's app under another name, are both seen.
 */
function appRefusal(facts, { appId, uniqueName }) {
  const [saved, published] = [recordsOf(facts.appSaved, 'appmoduleid'), recordsOf(facts.appPublished, 'appmoduleid')];
  const short = [saved, published].find((read) => !read.complete);
  if (short) return { status: 'undecided', why: short.why };
  const rows = [...facts.appSaved.rows, ...facts.appPublished.rows];
  if (rows.some((row) => low(row.appmoduleid) !== low(appId) || low(row.uniquename) !== low(uniqueName))) return { status: 'not-ours', why: 'other-app' };
  if (published.byId.size > saved.byId.size) return { status: 'undecided', why: 'partial' }; // the saved layer holds every app
  return rows.some((row) => row.ismanaged) ? { status: 'not-ours', why: 'managed' } : null;
}

module.exports = { recordsOf, solutionRefusal, appRefusal, low, byText, UNREAD };
