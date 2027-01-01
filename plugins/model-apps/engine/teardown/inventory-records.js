'use strict';
// The rows of a hosted teardown preview's lists as records, and whether the solution and the app are the ones the host named: what is asked before
// anything else is read (inventory-discover.js); and the columns of a table that are not the app's. What becomes of each thing is inventory.js.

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

// The columns of a table that the spec does not name: { unread } when they could not be listed. A column the platform keeps for another one (the name of
// a lookup or choice, the id of an image, the base value of an amount) is not named.
//   { "LogicalName": "contoso_ownername", "AttributeOf": "contoso_owner", "IsCustomAttribute": true, ... }
function columnsBeside(spec, facts, logical) {
  const read = facts.columns.get(logical) || UNREAD;
  if (!read.complete) return { unread: true, others: [] };
  const entity = spec.entities.find((one) => low(one.schemaName) === logical);
  const own = new Set([entity.primaryAttribute, ...(entity.columns || [])].filter(Boolean).map((column) => low(column.schemaName)));
  for (const row of (facts.relationships || UNREAD).rows) if (low(row.ReferencingEntity) === logical) own.add(low(row.ReferencingAttribute));
  const servesOwn = (name) => (name.endsWith('_base') && own.has(name.slice(0, -5))) || read.rows.some((row) => low(row.AttributeOf) === name && own.has(low(row.LogicalName)));
  const others = read.rows.filter((row) => row.IsCustomAttribute && !row.IsPrimaryId && !row.AttributeOf && !own.has(low(row.LogicalName)) && !servesOwn(low(row.LogicalName)));
  return { unread: false, others: others.map((row) => ({ kind: 'column', id: low(row.MetadataId), name: row.LogicalName })).sort((a, b) => byText(a.name, b.name)) };
}

module.exports = { recordsOf, columnsBeside, solutionRefusal, appRefusal, low, byText, UNREAD };
