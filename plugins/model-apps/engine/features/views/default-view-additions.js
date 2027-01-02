'use strict';
// What a build may add to the default views ("Active ..." and "Inactive ...") of a table that was there before this run. A table this run made gets its whole column set, as ever
// (default-view-enrich-step.js); in any other the views are people's by now, so a column is only ever added, and only one that nobody can have taken out:
//   - one the last build gave these views, by its App Spec: if it is missing, somebody took it out. An unchanged spec therefore asks for nothing, and nothing is read;
//   - one that spec had and the last build left out, as it shows six columns besides the name, was in no view: the spec has moved it up since;
//   - one this run made itself was in no view, and neither was one that an earlier run of this folder made and stopped before it had seen to the view (default-view-holds.js);
//   - a table the last build left alone ("enrichDefaultViews": false then, or a reused table not marked true) got none from a build, and neither did a reused one of an app no build has made yet;
//   - a view that still holds exactly what the platform made - the primary column, 300 wide, and Created On, 125 - was never reached: the first build stopped before it. It gets the whole set.
// Of any other missing column nothing can tell, so the view is left and the build says so: there is no record of a last build of this app here (another folder, a build that stopped), or the
// column is new in the spec and older than this run (a co-maker's build added it, or this folder's stopped after it made the column).
const { defaultViewColumns, enrichesDefaultViews } = require('./default-view-enrichment.js');
const { collectionRows } = require('../../managed/app-components.js');
const { odataFilterLiteral } = require('../../contract/odata.js');
const { readXmlElements } = require('../../codec/strict-xml.js');
const { serviceFailure, RETRY } = require('../../transport/retry-policy.js');
const { BuildHalt } = require('../../transport/halt.js');

const lower = (value) => String(value === undefined || value === null ? '' : value).toLowerCase();
const words = (name) => lower(name).trim().split(/\s+/);
const SAME_CREATE_MS = 60 * 1000;

// What the last build did for the table, by its spec: `{ enriched, shown, declared }` - whether it gave its default views columns, which, and every column that spec had; null when no record of a
// last build of this app names the table, or its name column.
function lastDeclared(last, logical) {
  const entity = ((last && last.entities) || []).find((e) => e && lower(e.schemaName) === logical);
  if (!entity || !entity.primaryAttribute || !entity.primaryAttribute.schemaName) return null;
  return { enriched: enrichesDefaultViews(last, entity), shown: new Set(defaultViewColumns(last, entity).map((c) => c.name)), declared: new Set((entity.columns || []).map((c) => lower(c.schemaName))) };
}

/** The columns of `cols` the last build cannot have given the table's default views: none for an unchanged spec. */
function newColumns(last, logical, cols) {
  const had = lastDeclared(last, logical);
  return had && had.enriched ? cols.filter((c) => !had.shown.has(c.name)) : cols;
}

// The pair, by the rule the SDK finds it with (its findDefaultViews, which it does not hand out): two views that cannot be deleted, each filtered on the row state of its own table and on nothing
// else, a joined table only by an outer join, made together, with names that differ in one word. As the platform makes one:
//   <fetch version="1.0" mapping="logical"><entity name="contoso_item"><attribute name="contoso_name" /><filter type="and"><condition attribute="statecode" operator="eq" value="0" /></filter></entity></fetch>
const localName = (name) => lower(name).split(':').pop();
function stateOf(row) {
  const read = (row.canbedeleted || {}).Value === false ? readXmlElements(row.fetchxml, (name) => ['condition', 'link-entity'].includes(localName(name))) : { ok: false };
  if (!read.ok || read.elements.some((e) => localName(e.name) === 'link-entity' && lower(e.attrs['link-type']) !== 'outer')) return null;
  const [only, ...more] = read.elements.filter((e) => localName(e.name) === 'condition');
  // Below the table itself and its filters, never below a joined table: there the row state is that table's.
  if (!only || more.length || !/^fetch\/entity(?:\/filter)+$/.test(only.path) || Object.keys(only.attrs).some((name) => lower(name) === 'entityname')) return null;
  return lower(only.attrs.attribute) === 'statecode' && lower(only.attrs.operator) === 'eq' ? only.attrs.value : null;
}
function pairOf(rows) {
  const [active, inactive] = ['0', '1'].map((state) => rows.filter((row) => stateOf(row) === state));
  const pairs = active.flatMap((a) => inactive.map((i) => [a, i])).filter(([a, i]) => {
    const [one, other] = [words(a.name), words(i.name)];
    return Math.abs(Date.parse(a.createdon) - Date.parse(i.createdon)) <= SAME_CREATE_MS && one.length === other.length && one.filter((word, at) => word !== other[at]).length === 1;
  });
  return pairs.length === 1 ? pairs[0] : [];
}

// The pair as it is saved. An answer that is no list keeps its status and the service's own code, by which the build decides whether to run again (a 429, a lock), as for the SDK's read of them.
async function savedViews(client, logical) {
  if (!client) return []; // a test double with no raw client: nothing can be read, so nothing is added
  const label = `the default views of ${logical}`;
  const answered = (answer) => {
    if (answer && answer.status >= 400) throw serviceFailure(`${label} could not be read (HTTP ${answer.status})`, { status: answer.status, answered: require('../../transport/governed-answer.js').envelopeOf(answer.body) });
    return answer;
  };
  const reader = { get: async (path) => answered(await client.get(path)), getAbsolute: async (link) => answered(await (client.getAbsolute ? client.getAbsolute(link) : client.get(link))) };
  return collectionRows(reader, `/savedqueries/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=savedqueryid,name,canbedeleted,fetchxml,layoutxml,createdon,componentstate&$filter=returnedtypecode eq ${odataFilterLiteral(logical)} and querytype eq 0`, label);
}

/**
 * What this build may do to the default views of `logical`, from one read of their saved layer: `{ whole, add, left, pending, untouched, unknown }` - the ids of the views that get the whole set, the
 * columns each other one gets (`{ id, columns }`), those nothing can tell of (`{ name, columns }`), the ids of the views that hold all of it and are not published, and those of
 * every view that gets nothing; `unknown`: the table has views, and the pair is not among them.
 * `last`: the last build's record; `made(column)`: whether this run made it; `except`: the ids of the spec's own views; `reused`: for a table marked "existing": true, whether the app is
 * there already, asked only when no record names the table. `unsaved(id)`: the columns an earlier build of this folder meant to give the view and did not; `stopped(ids)`: those that are in a copy
 * of one of the two with an edit that was never saved - all an earlier version leaves of a build that stopped there -, asked only for a column nothing else tells of.
 * `unpublished`: the ids of the table's views with a saved change that is not published, and `pair` those of the two.
 */
async function defaultViewAdditions(client, { logical, cols, last, made, except, reused, unsaved = () => [], stopped = async () => [] }) {
  const had = lastDeclared(last, logical);
  const fresh = newColumns(last, logical, cols);
  const neverEnriched = had ? !had.enriched : Boolean(reused && (last || !await reused()));
  const plan = { whole: [], add: [], left: [], pending: [], untouched: [], pair: [], unpublished: [] };
  let inCopies = null;
  const own = new Set(except.map(lower));
  const rows = await savedViews(client, logical);
  const pair = pairOf(rows);
  plan.unknown = rows.length > 0 && !pair.length;
  plan.unpublished = rows.filter((row) => Number(row.componentstate) === 1).map((row) => lower(row.savedqueryid));
  plan.pair = pair.map((row) => lower(row.savedqueryid)).filter((id) => !own.has(id));
  for (const row of pair) {
    const id = lower(row.savedqueryid);
    if (own.has(id)) continue;
    const read = readXmlElements(row.layoutxml, (name) => name === 'cell');
    const shown = read.ok ? read.elements.map((cell) => lower(cell.attrs.name)) : [];
    const layout = read.ok ? read.elements.map((cell, at) => `${shown[at]} ${cell.attrs.width}`).join() : null;
    if (!(had && had.enriched) && layout === `${cols[0].name} 300,createdon 125`) {
      plan.whole.push(id);
      continue;
    }
    const missing = fresh.filter((c) => !shown.includes(c.name));
    const never = missing.length ? unsaved(id) : [];
    const isNew = (c) => neverEnriched || made(c.name) || never.includes(c.name) || (had && had.declared.has(c.name));
    if (read.ok && !inCopies && !missing.every(isNew)) inCopies = await stopped(plan.pair);
    const add = read.ok ? missing.filter((c) => isNew(c) || inCopies.includes(c.name)) : [];
    if (add.length) plan.add.push({ id, columns: add });
    else if (!missing.length && Number(row.componentstate) === 1) plan.pending.push(id);
    if (!add.length) plan.untouched.push(id);
    const left = missing.filter((c) => !add.includes(c));
    if (left.length) plan.left.push({ name: row.name, columns: left.map((c) => c.name) });
  }
  return plan;
}

// What a build adds to a view: columns at the end, each with its attribute in the query, or its whole set.
//   <grid name="resultset" ...><row name="result" id="contoso_itemid"><cell name="contoso_name" width="300" /></row></grid>
const cellsOf = (row) => readXmlElements(row.layoutxml, (name) => name === 'cell');
const queryOf = (row) => readXmlElements(row.fetchxml, () => true, { spans: true });
const isColumn = (element) => localName(element.name) === 'attribute' && lower(element.path) === 'fetch/entity';
const wordsOf = (element) => [element.path, element.name, ...Object.keys(element.attrs).sort().map((name) => `${name}=${element.attrs[name]}`)].join(' ');
const shownValue = (value) => (value === null || value === undefined || value === '' ? 'nothing' : JSON.stringify(value));

/**
 * What of a default view's saved change is none of a build's own (`cols`: what this build gives the table's views), in lines, where `live` is the view as it is published: it would go live with the
 * table. What cannot be read for certain is somebody's.
 * @param {{ name: string, description: string | null, layoutxml: string, fetchxml: string }} saved
 */
function changesNotPublished(saved, live, cols) {
  const lines = ['name', 'description'].filter((key) => (saved[key] || '') !== (live[key] || '')).map((key) => `${key}: ${shownValue(live[key])}, saved as ${shownValue(saved[key])}`);
  const [now, before, query, was] = [cellsOf(saved), cellsOf(live), queryOf(saved), queryOf(live)];
  if (![now, before, query, was].every((read) => read.ok)) return saved.layoutxml === live.layoutxml && saved.fetchxml === live.fetchxml ? lines : [...lines, 'its columns or its filter, which could not be read here'];
  const [there, published] = [now, before].map(({ elements }) => elements.map((cell) => ({ name: lower(cell.attrs.name), width: Number(cell.attrs.width), rest: wordsOf({ path: '', name: '', attrs: { ...cell.attrs, name: '', width: '' } }) })));
  const isOwn = (cell, at, list) => Number((cols[at] || {}).width) === cell.width && cols[at].name === cell.name && list.length === cols.length;
  const whole = there.length > 0 && there.every(isOwn);
  const added = (cell) => !published.some((one) => one.name === cell.name) && cols.some((c) => c.name === cell.name && Number(c.width) === cell.width);
  if (!whole) {
    for (const cell of published) {
      const at = there.find((one) => one.name === cell.name);
      if (!at) lines.push(`${cell.name}: taken out`);
      else if (at.width !== cell.width) lines.push(`${cell.name}: ${cell.width} wide, saved as ${at.width}`);
      else if (at.rest !== cell.rest) lines.push(`${cell.name}: how the column is shown`);
    }
    for (const cell of there) if (!published.some((one) => one.name === cell.name) && !added(cell)) lines.push(`${cell.name}: added, ${cell.width} wide`);
    const order = (list, other) => list.map((cell) => cell.name).filter((name) => other.some((one) => one.name === name)).join(', ');
    if (order(there, published) !== order(published, there)) lines.push(`the order of the columns: ${order(published, there)}, saved as ${order(there, published)}`);
  }
  // Of an element its attributes, and of <value>1</value> the text.
  const rest = (read, xml) => read.elements.filter((element) => !isColumn(element)).map((element) => wordsOf(element) + (localName(element.name) === 'value' ? xml.slice(element.start, element.end) : '')).join('\n');
  if (rest(query, saved.fetchxml) !== rest(was, live.fetchxml)) lines.push('its filter, its sort order or the tables it is joined to');
  return lines;
}

/** The stop before somebody's saved and unpublished change goes live; `approval`: the flags that let it, where the host can take one. */
const unpublishedHalt = (label, { lines }, approval) => new BuildHalt(`${approval ? `To let what is listed here go live, run the same command with ${approval}. To keep it from going live, take it back in Power Apps and run the same command again` : 'Publish what is listed here, or take it back, in Power Apps and run the same command again'}. Somebody else, or another build, saved a change on ${label.replace(/^The/, 'the')} and did not publish it, and this build publishes the table. The view was not changed.${lines.map((one) => `\n  - ${one}`).join('')}`,
  { phase: 'push', code: 'save-conflict', recoverable: true, retry: RETRY.NEVER });

/** The one line of a build that left views as they are. */
function leftWords(logical, left) {
  const columns = [...new Set(left.flatMap((view) => view.columns))];
  return `${left.map((view) => `view "${view.name}"`).join(' and ')} of ${logical} ${left.length > 1 ? 'do' : 'does'} not show ${columns.join(', ')}. Whether somebody took ${columns.length > 1 ? 'them' : 'it'} out or no build ever added ${columns.length > 1 ? 'them' : 'it'} cannot be told here, so ${left.length > 1 ? 'the views were' : 'the view was'} left as ${left.length > 1 ? 'they are' : 'it is'}. To show ${columns.length > 1 ? 'them' : 'it'}, add ${columns.length > 1 ? 'them' : 'it'} in Power Apps.`;
}

/** The one line of a build that could not tell which views are the pair, by the rule of `pairOf`. `columns`: what they would have been given. */
const unknownWords = (logical, columns) => `no column was added to the default views of ${logical}: they could not be told from its other views. Somebody may have added a filter to one of them, renamed it or removed it. To show ${columns.map((c) => c.name).join(', ')} there, add ${columns.length > 1 ? 'them' : 'it'} in Power Apps.`;

module.exports = { defaultViewAdditions, newColumns, changesNotPublished, unpublishedHalt, leftWords, unknownWords };
