'use strict';
// What a teardown of one app would remove, keep, or cannot tell: ONE decision, over rows that were all read before it (inventory-discover.js), for
// a hosted engine's teardown preview and for the removal that will replay it. Pure: no read, no clock. The command line's teardown (apply.js)
// looks each thing up as it goes and lets the platform refuse what is still in use; this one must know before anything is sent, so it is
// stricter. It shares with it the plan of the steps (plan.js) and the rules for a role (delete-outcomes.js).
//
// An item is REMOVED only when it is proven to be the app's, and proven to be used by nothing that stays. Every item starts from the most that
// could go; then what stays protects what it needs, again and again until nothing changes, so two items that need each other both go or both stay.
// An item only ever moves one way: removed, not decided, kept. What was not read whole is never "nothing there": the item is not decided.
//
//   facts    name -> { rows, complete, why } of each list (transport/teardown-inventory-reads.js), and `sitemaps`, `choices`, `caller`, `roles`,
//            `roleUse` and `dependents` as inventory-discover.js answers them. Without `dependents`, `asks` says whose to read.
//   covers   TABLE_ANSWER_COVERS (inventory-coverage.js)

const { SDK_ROLE_MARKER, dashboardNameKey } = require('../contract/app-spec.js');
const { concreteVersion } = require('../contract/row-version.js');
const { appUniqueName } = require('../contract/app-unique-name.js');
const { currentLayerRows } = require('../managed/app-components.js');
const { isRestrictedSolution } = require('../managed/system-solutions.js');
const { navigationGenPageIds } = require('../features/app/sitemap-pages.js');
const { manifestResourceName } = require('../features/pages/manifest.js');
const { settleRoleRows, roleDeleteVerdict } = require('./delete-outcomes.js');
const { TYPE, GUID, HELD_BY_APPS, summaryName, modelName } = require('../transport/teardown-inventory-reads.js');

const RANK = Object.freeze({ absent: 0, remove: 0, goes: 0, undecided: 1, keep: 2 });
const NOTHING = Object.freeze({ rows: Object.freeze([]), complete: true, why: null });
const UNREAD = Object.freeze({ rows: Object.freeze([]), complete: false, why: 'failed' });
// What a table holds beside its rows, which the platform deletes with it.
const INSIDE_A_TABLE = Object.freeze(['columns', 'keys', 'relationships', 'forms', 'views', 'charts']);
// The three of them that are listed: their list, its id and table columns, and the component's type.
const LISTED_INSIDE = Object.freeze([
  { part: 'forms', kind: 'form', id: 'formid', on: 'objecttypecode', type: TYPE.form },
  { part: 'views', kind: 'view', id: 'savedqueryid', on: 'returnedtypecode', type: TYPE.view },
  { part: 'charts', kind: 'chart', id: 'savedqueryvisualizationid', on: 'primaryentitytypecode', type: TYPE.chart },
]);
// systemform.type: https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/systemform
const FORM_TYPES = Object.freeze({ dashboard: 0, main: 2, quickview: 6, quickviewform: 6, quickcreate: 7, card: 11 });
const formType = (name) => FORM_TYPES[String(name || 'Main').toLowerCase().replace(/[^a-z]/g, '')];
const RULE = 2; // workflow.category of a business rule, and of a process flow
const FLOW = 4;
const ROLE_REASONS = Object.freeze({ shared: 'used-by-app', 'ownership-unreadable': 'ownership-unread', 'association-unreadable': 'app-use-unread', 'version-unknown': 'version-unread' });
const KINDS = Object.freeze({ genpage: 'pages', businessRules: 'business-rule', businessProcessFlows: 'process-flow', commands: 'buttons', resetDefaultViews: 'default-views', columnVisualization: 'visualization', aiSummary: 'row-summary', globalChoice: 'global-choice', webResource: 'web-resource' });

const low = (value) => (typeof value === 'string' ? value.toLowerCase() : '');
const idOf = (value) => (typeof value === 'string' && GUID.test(value) ? value.toLowerCase() : null);
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && dashboardNameKey(a) === dashboardNameKey(b); // as the service compares names
const versionOf = (row) => concreteVersion(row['@odata.etag']);
const kindOf = (step) => KINDS[step.kind] || step.kind;
const nameOf = ({ target: t }) => t.columnLogical || t.logical || t.name || t.schemaName || t.uniqueName || t.entity || t.entityLogical || t.entityLogicalName || 'pages';
const tableOf = ({ target: t }) => low(t.entity || t.entityLogical || t.entityLogicalName) || undefined;

// The records of a list by id, each by its current row: { byId, complete, why }. A row without an id, and a record whose rows do not say which is
// the current one, leave the list incomplete: it could be the one that was asked about.
function recordsOf(list, column) {
  const read = list || UNREAD;
  const groups = new Map();
  let known = true;
  for (const row of read.rows) {
    const id = row ? idOf(row[column]) : null;
    if (id === null) known = false; else groups.set(id, [...(groups.get(id) || []), row]);
  }
  const byId = new Map();
  for (const [id, rows] of groups) {
    const current = currentLayerRows(rows);
    if (current.length === 1) byId.set(id, current[0]); else known = false;
  }
  return { byId, complete: read.complete && known, why: read.why || (known ? null : 'partial') };
}

// A list that is read by more than an id: whole only when each of its rows says what is asked of it.
const wholeList = (list, says) => {
  const read = list || UNREAD;
  const rows = read.rows.filter((row) => row && says(row));
  return rows.length === read.rows.length ? read : { rows, complete: false, why: read.why || 'partial' };
};

/**
 * Null when the spec's solution is the one the host named, else { status: 'not-ours' | 'undecided', why }. Asked before anything else is read.
 */
function solutionRefusal(spec, facts, solutionId) {
  if (isRestrictedSolution(spec.solution.uniqueName)) return { status: 'not-ours', why: 'built-in-solution' };
  const read = recordsOf(facts.solution, 'solutionid');
  if (!read.complete || read.byId.size > 1) return { status: 'undecided', why: read.why || 'ambiguous' };
  const [found] = read.byId;
  if (found === undefined) return { status: 'not-ours', why: 'solution-missing' };
  if (found[0] !== low(solutionId)) return { status: 'not-ours', why: 'other-solution' };
  if (typeof found[1].ismanaged !== 'boolean') return { status: 'undecided', why: 'partial' };
  return found[1].ismanaged ? { status: 'not-ours', why: 'managed' } : null;
}

/** The decision (see the header): { items, asks, other, layers }, the items in the order of `plan` (plan.js planTeardown). */
function decideInventory(plan, spec, facts, { covers }) {
  const cache = {};
  const records = (name, column) => (cache[name] = cache[name] || recordsOf(facts[name] || NOTHING, column));
  const components = wholeList(facts.components, (row) => idOf(row.objectid) !== null && Number.isInteger(row.componenttype));
  const held = new Map(components.rows.map((row) => [`${row.componenttype}|${low(row.objectid)}`, row]));
  const memberOf = (type, id) => held.get(`${type}|${id}`) || null;
  const items = [];

  // `things`: what is removed with the item, each { type, id, ask }, `ask` when its dependents are to be read; `also`: ids that go with it and are
  // not asked about; `holders`: the tables it goes with, or is on; `effects`: what the removal does, in order.
  const add = (step, state, reason = null, more = {}) => {
    const item = { step, kind: kindOf(step), name: nameOf(step), table: tableOf(step), state, reason, things: [], also: [], effects: [], usedBy: new Set(), neededBy: new Map(), holders: [], ...more };
    item.ours = state === 'remove' || state === 'goes';
    items.push(item);
    return item;
  };
  const raise = (item, state, reason) => {
    if (RANK[state] <= RANK[item.state]) return false;
    Object.assign(item, { state, reason });
    return true;
  };
  const unread = (step, read, more) => add(step, 'undecided', read.why || 'partial', more);
  const missing = (step, read) => (read.complete ? add(step, 'absent') : unread(step, read));
  // A component that was found: nobody else's product, and the solution's own - or on a table of the app's, and then it needs no entry in the
  // solution, which lists a table once and not what is in it. `deletes`: the kind of its own delete, which a versioned row needs its version for.
  const found = (step, type, id, row, { holders = [], ask = true, deletes = null, versioned = true, ...more } = {}) => {
    const version = versioned ? versionOf(row) : null;
    const base = { id, version, holders, things: [{ type, id, ask }], ...more };
    if (typeof row.ismanaged !== 'boolean') return add(step, 'undecided', 'partial', base);
    if (row.ismanaged) return add(step, 'keep', 'managed', base);
    if (holders.length === 0 && memberOf(type, id) === null) return components.complete ? add(step, 'keep', 'not-in-solution', base) : unread(step, components, base);
    if (deletes === null) return add(step, 'goes', null, base);
    if (versioned && version === null) return add(step, 'undecided', 'version-unread', base);
    return add(step, 'remove', null, { ...base, effects: [{ action: 'delete', kind: deletes, id, ...(versioned ? { version } : {}) }] });
  };

  // --- the tables first: what is on one goes with it
  const tables = records('tables', 'MetadataId');
  const rowsOfTable = (logical) => [...tables.byId].filter(([, row]) => low(row.LogicalName) === logical);
  const workflows = records('workflows', 'workflowid');
  const buttons = wholeList(facts.buttons, (row) => typeof row.contextvalue === 'string');
  const buttonsOf = (logical) => buttons.rows.filter((row) => low(row.contextvalue) === logical);
  const byTable = new Map();
  const findTable = (step) => {
    const { logical, existing } = step.target;
    const [[id, row] = [], ...more] = rowsOfTable(logical);
    if (existing) return add(step, 'keep', 'existing', { id });
    if (more.length) return add(step, 'undecided', 'ambiguous');
    if (id === undefined) return missing(step, tables);
    const base = { id };
    if (typeof row.IsManaged !== 'boolean' || typeof row.IsCustomEntity !== 'boolean') return add(step, 'undecided', 'partial', base);
    if (row.IsManaged) return add(step, 'keep', 'managed', base);
    if (!row.IsCustomEntity) return add(step, 'keep', 'not-custom', base);
    if (!logical.startsWith(`${low(spec.solution.publisherPrefix)}_`)) return add(step, 'keep', 'other-publisher', base);
    const whole = memberOf(TYPE.table, id);
    if (whole === null) return components.complete ? add(step, 'keep', 'not-in-solution', base) : unread(step, components, base);
    // rootcomponentbehavior 0: the table with all it holds; 1 and 2 say that only parts of it are the solution's.
    if (whole.rootcomponentbehavior !== 0) return add(step, 'keep', 'part-of-table', base);
    const item = add(step, 'remove', null, { id, things: [{ type: TYPE.table, id, ask: true }], effects: [{ action: 'delete', kind: 'table', id }] });
    for (const { part, kind, id: column, on, type } of LISTED_INSIDE) {
      const read = records(part, column);
      if (!read.complete) raise(item, 'undecided', read.why || 'partial');
      for (const [child, value] of read.byId) {
        if (low(value[on]) !== logical) continue;
        item.things.push({ type, id: child, ask: !covers.includes(part), child: { kind, name: value.name } });
        if (value.ismanaged !== false) raise(item, 'keep', 'holds-kept');
      }
    }
    if (buttonsOf(logical).length) raise(item, 'undecided', 'buttons');
    if (!buttons.complete) raise(item, 'undecided', buttons.why || 'partial');
    if (!workflows.complete) raise(item, 'undecided', workflows.why || 'partial');
    if (['columns', 'keys', 'relationships'].some((part) => !covers.includes(part))) raise(item, 'undecided', 'contents-unproven');
    return item;
  };
  for (const step of plan) if (step.kind === 'table') byTable.set(step.target.logical, findTable(step));
  // The table's item when it goes, or may go, with everything on it.
  const goingTable = (logical) => { const item = byTable.get(logical); return item && item.ours ? [item] : []; };
  // Why nothing can be on a table: { complete: true } when it is not there, or its reading when that is not known; null when it is there.
  const tableRead = (logical) => (rowsOfTable(logical).length ? null : tables.complete ? NOTHING : { complete: false, why: tables.why });

  // --- the app and its navigation
  const appReads = [records('appSaved', 'appmoduleid'), records('appPublished', 'appmoduleid')];
  const layers = new Set(['appSaved', 'appPublished'].flatMap((name) => (facts[name] || NOTHING).rows.map((row) => idOf(row && row.appmoduleidunique))).filter(Boolean));
  const usage = wholeList(facts.usage, (row) => idOf(row.objectid) !== null && idOf(row._appmoduleidunique_value) !== null && Number.isInteger(row.componenttype));
  let appItem = null;
  // The app's navigation: { id, version, xml: one for each layer it is in }, or { why }. An app may have none.
  const sitemapOf = () => {
    const { saved, published } = facts.sitemaps || {};
    const reads = [recordsOf(saved, 'sitemapid'), recordsOf(published, 'sitemapid')];
    const short = [...reads, usage].find((read) => !read.complete);
    if (short) return { why: short.why || 'partial' };
    const ids = new Set(reads.flatMap((read) => [...read.byId.keys()]));
    if (ids.size > 1) return { why: 'two-sitemaps' };
    const [id] = ids;
    // One the app names and no layer answered was not read; it is not missing.
    if (id === undefined) return usage.rows.some((row) => row.componenttype === TYPE.sitemap && layers.has(low(row._appmoduleidunique_value))) ? { why: 'partial' } : { id: null, xml: [] };
    const rows = reads.map((read) => read.byId.get(id)).filter(Boolean);
    return { id, version: versionOf(rows[0]), xml: rows.map((row) => row.sitemapxml) };
  };
  const findApp = (step) => {
    const ids = [...new Set(appReads.flatMap((read) => [...read.byId.keys()]))];
    const short = appReads.find((read) => !read.complete);
    if (short) return unread(step, short);
    if (ids.length === 0) return add(step, 'absent');
    const [id] = ids;
    const row = appReads[0].byId.get(id) || appReads[1].byId.get(id);
    if (ids.length > 1 || low(row.uniquename) !== low(step.target.uniqueName)) return add(step, 'undecided', 'ambiguous');
    const item = found(step, TYPE.app, id, { ...row, ismanaged: false }, { ask: false, deletes: 'app' });
    const map = sitemapOf();
    if (map.why) raise(item, 'undecided', map.why);
    if (map.id) {
      item.things.push({ type: TYPE.sitemap, id: map.id, ask: false });
      if (map.version === null) raise(item, 'undecided', 'version-unread');
      item.effects.push({ action: 'delete', kind: 'sitemap', id: map.id, version: map.version });
    }
    return item;
  };
  // Generative pages are not removed by this preview yet: any sign of one leaves it undecided.
  const findPages = (step) => {
    if (Array.isArray(spec.pages) && spec.pages.length) return add(step, 'undecided', 'pages');
    if (appItem.state === 'absent') return add(step, 'absent');
    const map = sitemapOf();
    if (map.why) return add(step, 'undecided', map.why);
    const reads = map.xml.map((xml) => navigationGenPageIds(typeof xml === 'string' ? xml : ''));
    if (reads.some((read) => !read.ok)) return add(step, 'undecided', 'navigation-unreadable');
    return reads.some((read) => read.ids.length) ? add(step, 'undecided', 'pages') : add(step, 'absent');
  };

  // --- what has a name, or an id the spec pins. A pinned id that is another thing is not looked for by its name instead: which was meant is not known.
  const findNamed = (step, read, type, fits, { pinned, many = false, ...how }) => {
    const pin = pinned ? low(String(pinned).replace(/[{}]/g, '')) : null;
    if (pin) {
      const pins = records('pinned', 'formid');
      const row = pins.byId.get(pin);
      if (row) return fits(row, true) ? found(step, type, pin, row, { ...how, row }) : add(step, 'undecided', 'other-item');
      if (!pins.complete) return unread(step, pins);
    }
    const hits = [...read.byId].filter(([, row]) => fits(row, false));
    if (!read.complete || hits.length === 0) return missing(step, read);
    if (hits.length > 1 && !many) return add(step, 'undecided', 'ambiguous');
    for (const [id, row] of hits) found(step, type, id, row, { ...how, row });
    return undefined;
  };
  // A form, view or chart: with its table, or on its own from one that stays.
  const findOnTable = (step, { part, kind, id, on, type }, fits = () => true) => {
    const { entity, name, formId } = step.target;
    const none = tableRead(entity);
    if (none) return missing(step, none);
    const holders = goingTable(entity);
    return findNamed(step, records(part, id), type, (row, pinned) => low(row[on]) === entity && (pinned || same(row.name, name)) && fits(row), {
      pinned: formId, holders, ask: holders.length === 0 || !covers.includes(part), deletes: holders.length ? null : kind,
    });
  };
  // A business rule or a process flow, by its definition. It never goes with its table: it has effects of its own, sent before the table's. A rule's
  // activated copy stays behind when its definition is deleted, so it has one too; a flow's is the platform's, and goes with it.
  const findProcess = (step, category) => {
    const { entity, name } = step.target;
    const none = tableRead(entity);
    if (none) return missing(step, none);
    const hits = [...workflows.byId].filter(([, row]) => row.category === category && row.type === 1 && low(row.primaryentity) === entity && same(row.name, name) && (category === RULE || row.businessprocesstype === 0));
    if (!workflows.complete || hits.length === 0) return missing(step, workflows);
    if (hits.length > 1) return add(step, 'undecided', 'ambiguous');
    const [[id, row]] = hits;
    const copies = [...workflows.byId].filter(([, copy]) => copy.type === 2 && low(copy._parentworkflowid_value) === id);
    const item = found(step, TYPE.workflow, id, row, { holders: goingTable(entity), deletes: 'workflow', also: copies.map(([copy]) => copy) });
    if (item.state !== 'remove') return item;
    if (row.statecode === 1) item.effects.unshift({ action: 'deactivate', kind: 'workflow', id, version: item.version });
    if (category === RULE) {
      for (const [copy, value] of copies) item.effects.push({ action: 'delete', kind: 'workflow', id: copy, version: versionOf(value) });
      if (item.effects.some((effect) => effect.version === null)) raise(item, 'undecided', 'version-unread');
      return item;
    }
    // The rows of a flow are in a table of its own, which goes with it, so it is held to what a table is.
    const [[backing] = [], ...more] = rowsOfTable(low(row.uniquename));
    if (backing === undefined || more.length) { raise(item, 'undecided', 'backing-table-unread'); return item; }
    item.things.push({ type: TYPE.table, id: backing, ask: true });
    if (INSIDE_A_TABLE.some((part) => !covers.includes(part))) raise(item, 'undecided', 'contents-unproven');
    return item;
  };
  const findRoles = (step) => {
    const read = (facts.roles || new Map()).get(low(step.target.businessUnitId)) || UNREAD;
    if (!read.complete || read.rows.some((row) => !row || typeof row.name !== 'string')) return unread(step, read);
    const rows = read.rows.filter((row) => same(row.name, step.target.name));
    if (rows.length === 0) return add(step, 'absent');
    let settled;
    try { settled = settleRoleRows(rows, SDK_ROLE_MARKER); } catch { return add(step, 'undecided', 'partial'); }
    for (const { id, cause } of settled.foreign) add(step, 'keep', cause, { id: low(id) });
    for (const { id } of settled.conflicting) add(step, 'undecided', 'ambiguous', { id: low(id) });
    for (const id of settled.owned.map(low)) {
      const role = rows.find((row) => low(row.roleid) === id);
      found(step, TYPE.role, id, role, { deletes: 'role', role });
    }
    return undefined;
  };
  const findRelationship = (step) => {
    if (step.target.existing) return add(step, 'keep', 'existing');
    const read = records('relationships', 'MetadataId');
    const hits = [...read.byId].filter(([, row]) => low(row.SchemaName) === low(step.target.schemaName));
    if (!read.complete || hits.length === 0) return missing(step, read);
    if (hits.length > 1) return add(step, 'undecided', 'ambiguous');
    const [[id, row]] = hits;
    const ends = [row.ReferencedEntity, row.ReferencingEntity, row.Entity1LogicalName, row.Entity2LogicalName].filter((end) => typeof end === 'string').map(low);
    if (ends.length !== 2) return add(step, 'undecided', 'partial', { id });
    const holders = [...new Set(ends.flatMap(goingTable))];
    const item = found(step, TYPE.relationship, id, { ismanaged: row.IsManaged }, { holders, ask: holders.length === 0, versioned: false, deletes: holders.length ? null : 'relationship' });
    item.ends = ends;
    return item;
  };
  const findChoice = (step) => {
    if (step.target.existing) return add(step, 'keep', 'existing');
    const read = (facts.choices || new Map()).get(step.target.name) || UNREAD;
    if (read.why) return unread(step, read);
    if (read.row === null) return add(step, 'absent');
    const id = idOf(read.row.MetadataId);
    return id === null ? add(step, 'undecided', 'partial') : found(step, TYPE.choice, id, { ismanaged: read.row.IsManaged }, { versioned: false, deletes: 'global-choice' });
  };
  const findWebResource = (step) => {
    const read = records('webResources', 'webresourceid');
    const manifest = spec.app && low(step.target.name) === low(manifestResourceName(appUniqueName(spec)));
    if (manifest && [...read.byId.values()].some((row) => same(row.name, step.target.name))) return add(step, 'undecided', 'pages');
    return findNamed(step, read, TYPE.webResource, (row) => same(row.name, step.target.name), { deletes: 'web-resource' });
  };
  const findSummary = (step) => {
    const logical = step.target.entityLogicalName;
    const none = tableRead(logical);
    if (none) return missing(step, none);
    const [skills, models] = [wholeList(facts.summaries, (row) => typeof row.uniquename === 'string'), wholeList(facts.models, (row) => typeof row.msdyn_name === 'string')];
    if (skills.rows.some((row) => low(row.uniquename) === low(summaryName(logical))) || models.rows.some((row) => low(row.msdyn_name) === modelName(logical))) return add(step, 'undecided', 'row-summary');
    return missing(step, skills.complete ? models : skills);
  };
  // What has no row that could be decided on: it goes with its table, or stays with it.
  const findWithTable = (step) => {
    const logical = tableOf(step);
    const holders = goingTable(logical);
    const item = byTable.get(logical);
    if (holders.length) return add(step, 'goes', null, { holders });
    if (item && item.state === 'absent') return add(step, 'absent');
    return item && item.state === 'undecided' ? add(step, 'undecided', 'table-undecided') : add(step, 'keep', 'table-stays');
  };
  const FIND = {
    app: (step) => { appItem = findApp(step); },
    genpage: findPages,
    dashboard: (step) => findNamed(step, records('dashboards', 'formid'), TYPE.form, (row, pinned) => Number(row.type) === FORM_TYPES.dashboard && (pinned || same(row.name, step.target.name)), { pinned: step.target.dashboardId, many: true, deletes: 'dashboard' }),
    // Buttons are kept in rows that outlive their table, and may be another maker's: any one leaves its table undecided (findTable).
    commands: (step) => {
      const logical = tableOf(step);
      if (goingTable(logical).length === 0) return findWithTable(step);
      return buttonsOf(logical).length ? add(step, 'undecided', 'buttons') : missing(step, buttons);
    },
    businessRules: (step) => findProcess(step, RULE),
    businessProcessFlows: (step) => findProcess(step, FLOW),
    form: (step) => findOnTable(step, LISTED_INSIDE[0], (row) => Number(row.type) === formType(step.target.formType)),
    view: (step) => findOnTable(step, LISTED_INSIDE[1]),
    chart: (step) => findOnTable(step, LISTED_INSIDE[2]),
    role: findRoles,
    relationship: findRelationship,
    resetDefaultViews: findWithTable,
    columnVisualization: findWithTable,
    aiSummary: findSummary,
    webResource: findWebResource,
    globalChoice: findChoice,
    solution: (step) => {
      const [[id, row]] = recordsOf(facts.solution, 'solutionid').byId;
      const version = versionOf(row);
      add(step, version === null ? 'undecided' : 'remove', version === null ? 'version-unread' : null, { id, version, effects: [{ action: 'delete', kind: 'solution', id, version }] });
    },
  };
  for (const step of plan) if (step.kind !== 'table') FIND[step.kind](step);
  const order = new Map(plan.map((step, at) => [step, at]));
  items.sort((a, b) => order.get(a.step) - order.get(b.step));

  // --- what stays protects what it needs
  const usersOf = new Map();
  for (const row of usage.rows) {
    const key = `${row.componenttype}|${low(row.objectid)}`;
    if (!usersOf.has(key)) usersOf.set(key, new Set());
    usersOf.get(key).add(low(row._appmoduleidunique_value));
  }
  const going = (item) => item.state === 'remove' || item.state === 'goes';
  const idsOf = (item) => [item.id, ...item.things.map((thing) => thing.id), ...item.also, ...(item === appItem ? layers : [])].filter(Boolean);
  const asks = new Map();
  let removed = new Set();
  let open = new Set();
  // What another app uses is kept, and what this one uses stays with it.
  const judgeUse = (item, thing) => {
    if (!HELD_BY_APPS.includes(thing.type)) return false;
    const users = [...(usersOf.get(`${thing.type}|${thing.id}`) || [])];
    const state = appItem ? appItem.state : 'absent';
    const others = users.filter((layer) => !layers.has(layer) || (state === 'keep' && item !== appItem));
    for (const layer of others) item.usedBy.add(layer);
    if (others.length) return raise(item, 'keep', 'used-by-app');
    if (!usage.complete) return raise(item, 'undecided', 'app-use-unread');
    return users.length > 0 && state === 'undecided' && raise(item, 'undecided', 'needed-by-undecided');
  };
  // `RetrieveDependenciesForDelete` answers what still needs a component, one row each, e.g.
  //   { "dependentcomponentobjectid": "...", "dependentcomponenttype": 26, "dependentcomponentparentid": "<the table it is on>", ... }
  // https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/retrievedependenciesfordelete
  const judgeDependents = (item, thing) => {
    if (!thing.ask) return false;
    if (going(item)) asks.set(thing.id, thing.type);
    const read = facts.dependents && facts.dependents.get(thing.id);
    if (!read) return Boolean(facts.dependents) && raise(item, 'undecided', 'dependents-unread');
    let changed = false;
    let whole = read.complete;
    for (const row of read.rows) {
      const [id, parent] = [idOf(row && row.dependentcomponentobjectid), idOf(row && row.dependentcomponentparentid)];
      if (id === null) { whole = false; continue; }
      if (id === thing.id || removed.has(id) || removed.has(parent)) continue;
      if (open.has(id) || open.has(parent)) { changed = raise(item, 'undecided', 'needed-by-undecided') || changed; continue; }
      item.neededBy.set(id, { type: Number(row.dependentcomponenttype), id });
      changed = raise(item, 'keep', 'needed-by') || changed;
    }
    return whole ? changed : raise(item, 'undecided', 'dependents-unread') || changed;
  };
  const judgeRole = (item) => {
    const use = (facts.roleUse || new Map()).get(item.id);
    const users = use ? [...use.saved.rows, ...use.published.rows].map((row) => idOf(row && row.appmoduleid)) : [];
    const [app, state] = appItem ? [appItem.id, appItem.state] : [undefined, 'absent'];
    const shared = users.some((id) => id !== null && (id !== app || state === 'keep'));
    const whole = Boolean(use) && use.saved.complete && use.published.complete && !users.includes(null);
    const { row: caller } = facts.caller || {};
    const verdict = roleDeleteVerdict({ caller: caller ? caller.UserId : null, createdBy: item.role._createdby_value, modifiedBy: item.role._modifiedby_value, marker: true, managed: false, usedByOtherApp: shared || (whole ? false : null), version: item.version });
    if (verdict.outcome === 'delete') return users.length > 0 && state === 'undecided' && raise(item, 'undecided', 'needed-by-undecided');
    return raise(item, verdict.outcome === 'unresolved' ? 'undecided' : 'keep', ROLE_REASONS[verdict.cause] || verdict.cause);
  };
  const mainFormsLeft = (item) => [...records('forms', 'formid').byId].filter(([id, row]) => id !== item.id && Number(row.type) === FORM_TYPES.main && low(row.objecttypecode) === item.table && !removed.has(id));
  const leavesMainForm = (item) => item.kind === 'form' && item.holders.length === 0 && Number(item.row.type) === FORM_TYPES.main;
  const judge = (item) => {
    let changed = item.role ? judgeRole(item) : false;
    for (const thing of item.things) for (const rule of [judgeUse, judgeDependents]) changed = rule(item, thing) || changed;
    if (leavesMainForm(item) && mainFormsLeft(item).length === 0) changed = raise(item, 'keep', 'last-main-form') || changed;
    if (item.kind === 'table') {
      for (const [id, row] of workflows.byId) {
        if (low(row.primaryentity) !== item.name || removed.has(id)) continue;
        changed = (open.has(id) ? raise(item, 'undecided', 'holds-undecided') : raise(item, 'keep', 'has-own-process')) || changed;
      }
    }
    return changed;
  };
  // On a table that stays after all, an item stays too; and one that must stay keeps the table it is in.
  const judgeHolders = (item) => {
    if (item.holders.length === 0) return false;
    if (['table-stays', 'table-undecided'].includes(item.reason)) return false;
    let changed = false;
    if (RANK[item.state] > 0) for (const table of item.holders) changed = raise(table, item.state, item.state === 'keep' ? 'holds-kept' : 'holds-undecided') || changed;
    if (item.holders.some((table) => table.state === 'remove')) return changed;
    return (item.holders.some((table) => table.state === 'undecided') ? raise(item, 'undecided', 'table-undecided') : raise(item, 'keep', 'table-stays')) || changed;
  };
  const parts = items.filter((item) => item.kind !== 'solution');
  for (let changed = true; changed;) {
    removed = new Set(parts.filter(going).flatMap(idsOf));
    open = new Set(parts.filter((item) => item.state === 'undecided').flatMap(idsOf));
    changed = false;
    for (const item of parts) if (item.ours && item.state !== 'keep') changed = judge(item) || changed;
    for (const item of parts) changed = judgeHolders(item) || changed;
  }

  // A main form that goes from a table that stays leaves the others switched on, one of them the default, as the build found the table.
  const switchedOn = new Set();
  for (const item of parts) {
    if (item.state !== 'remove' || !leavesMainForm(item)) continue;
    const left = mainFormsLeft(item).sort(([a, x], [b, y]) => Number(y.formactivationstate) - Number(x.formactivationstate) || (a < b ? -1 : 1));
    const off = left.filter(([id, row]) => Number(row.formactivationstate) !== 1 && !switchedOn.has(id));
    for (const [id] of off) switchedOn.add(id);
    const effect = (action, [id, row]) => ({ action, kind: 'form', id, version: versionOf(row) });
    item.effects.unshift(...off.map((form) => effect('activate', form)), ...(item.row.isdefault === true ? [effect('make-default', left[0])] : []));
    if (item.effects.some((one) => one.version === null)) raise(item, 'undecided', 'version-unread');
  }
  const solution = items.find((item) => item.kind === 'solution');
  // A list that was not read whole may hold something about any of it, also where everything that was looked for is in it: nothing is approved then.
  const short = [components, usage, buttons, ...Object.values(cache), ...Object.values(facts)].find((read) => read && read.complete === false);
  if (short) raise(solution, 'undecided', short.why || 'partial');
  else if (parts.some((item) => item.ours && item.state === 'keep')) raise(solution, 'keep', 'still-holds');
  else if (parts.some((item) => item.state === 'undecided')) raise(solution, 'undecided', 'needed-by-undecided');

  const named = new Set([solution.id, ...parts.flatMap(idsOf)]);
  const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  // What the decision for an item rests on, for the approval: sorted, so that the order the service answered in changes nothing.
  const evidenceOf = (item) => item.things.map(({ type, id }) => {
    const component = memberOf(type, id);
    const read = facts.dependents && facts.dependents.get(id);
    return {
      type,
      id,
      component: component ? Number(component.rootcomponentbehavior) : null,
      apps: [...(usersOf.get(`${type}|${id}`) || [])].sort(),
      dependents: read ? read.rows.map((row) => [low(row.dependentcomponentobjectid), Number(row.dependentcomponenttype), low(row.dependentcomponentparentid)].join('|')).sort() : null,
    };
  }).sort((a, b) => byText(a.id, b.id));
  return {
    items,
    asks: [...asks].map(([id, type]) => ({ id, type })),
    other: components.rows.filter((row) => !named.has(low(row.objectid))).map((row) => ({ type: Number(row.componenttype), id: low(row.objectid) })).sort((a, b) => byText(a.id, b.id)),
    layers: [...layers].sort(),
    evidenceOf,
  };
}

module.exports = { decideInventory, solutionRefusal, recordsOf, kindOf, nameOf, tableOf, INSIDE_A_TABLE };
