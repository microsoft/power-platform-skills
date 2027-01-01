'use strict';
// What a teardown of one app would remove, keep, or cannot tell: ONE decision, over rows that were all read before it (inventory-discover.js), for
// a hosted engine's teardown preview and for the removal that will replay it. Pure: no read, no clock. The command line's teardown (apply.js)
// looks each thing up as it goes and lets the platform refuse what is still in use; this one must know before anything is sent, so it is
// stricter. It shares with it the plan of the steps (plan.js) and the rules for a role (delete-outcomes.js).
//
// An item is REMOVED only when it is proven to be the app's, and proven to be used by nothing that stays. Every item starts from the most that
// could go; then what stays protects what it needs, again and again until nothing changes, so two items that need each other both go or both stay.
// An item only ever moves one way: removed, not decided, kept. Whatever a removal changes on something that stays - a lookup column on another
// table, which main form is on or the default - is an effect of its own, held to the same rules.
//
// WHAT SOMEBODY ELSE PUT INTO A TABLE of the app - a column, form, view, chart or business rule - goes with it, and is named beside it: only what is
// outside the table, and a part of a product, keeps it. A rule takes effects of its own for that (inventory-parts.js).
//
// WHAT WAS NOT READ WHOLE is never "nothing there", and is not forgotten: every read that was not is in `gaps`, beside the items, so that no item
// that is kept for another reason hides it. With a gap nothing is approved (operations/app-teardown-plan-hosted.js).
//
//   facts    name -> { rows, complete, why } of each list (transport/teardown-inventory-reads.js), every row with the columns asked for, and `gaps`,
//            `sitemaps`, `inside`, `columns`, `lookups`, `choices`, `caller`, `roles`, `roleUse` and `layerNames` as inventory-discover.js answers them. Without `usage`, `uses` says
//            whose use to read; without `dependents`, `asks` says whose dependents.
//   covers, provesOrigin   inventory-coverage.js

const { SDK_ROLE_MARKER, dashboardNameKey } = require('../contract/app-spec.js');
const { concreteVersion } = require('../contract/row-version.js');
const { appUniqueName } = require('../contract/app-unique-name.js');
const { isRestrictedSolution } = require('../managed/system-solutions.js');
const { navigationGenPageIds } = require('../features/app/sitemap-pages.js');
const { manifestResourceName } = require('../features/pages/manifest.js');
const { pinProblem } = require('../features/forms/form-lookup.js');
const { recordsOf, low, byText, UNREAD } = require('./inventory-records.js');
const { insideOf, linkTableOf, columnsOf, copiesOf, ruleEffects, otherRulesOf, RULE, AS_LEFT } = require('./inventory-parts.js');
const { settleRoleRows, roleDeleteVerdict } = require('./delete-outcomes.js');
const { TYPE, FLOW, HELD_BY_APPS, summaryName, modelName } = require('../transport/teardown-inventory-reads.js');

const RANK = Object.freeze({ absent: 0, remove: 0, goes: 0, undecided: 1, keep: 2 });
// What of a table is listed: their list, its id and table columns, and the component's type.
const LISTED_INSIDE = Object.freeze([
  { part: 'forms', kind: 'form', id: 'formid', on: 'objecttypecode', type: TYPE.form },
  { part: 'views', kind: 'view', id: 'savedqueryid', on: 'returnedtypecode', type: TYPE.view },
  { part: 'charts', kind: 'chart', id: 'savedqueryvisualizationid', on: 'primaryentitytypecode', type: TYPE.chart },
]);
// systemform.type: https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/systemform
const FORM_TYPES = Object.freeze({ dashboard: 0, main: 2, quickview: 6, quickviewform: 6, quickcreate: 7, card: 11 });
const formType = (name) => FORM_TYPES[String(name || 'Main').toLowerCase().replace(/[^a-z]/g, '')];
const ROLE_REASONS = Object.freeze({ shared: 'used-by-app', 'ownership-unreadable': 'ownership-unread', 'association-unreadable': 'app-use-unread', 'version-unknown': 'version-unread' });
const KINDS = Object.freeze({ genpage: 'pages', businessRules: 'business-rule', businessProcessFlows: 'process-flow', commands: 'buttons', resetDefaultViews: 'default-views', columnVisualization: 'visualization', aiSummary: 'row-summary', globalChoice: 'global-choice', webResource: 'web-resource' });

const bare = (value) => low(value).replace(/[{}]/g, '');
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && dashboardNameKey(a) === dashboardNameKey(b); // as the service compares names
const versionOf = (row) => concreteVersion(row['@odata.etag']);
const kindOf = (step) => KINDS[step.kind] || step.kind;
const nameOf = ({ target: t }) => t.columnLogical || t.logical || t.name || t.schemaName || t.uniqueName || t.entity || t.entityLogical || t.entityLogicalName || 'pages';
const tableOf = ({ target: t }) => low(t.entity || t.entityLogical || t.entityLogicalName) || undefined;

/** The decision (see the header): { items, uses, asks, gaps, other, layers, evidenceOf }, the items in the order of `plan` (plan.js planTeardown). */
function decideInventory(plan, spec, facts, { covers, provesOrigin }) {
  const gaps = [...(facts.gaps || [])];
  const cache = {};
  const records = (name, column) => {
    if (!cache[name]) {
      cache[name] = recordsOf(facts[name], column);
      if (!cache[name].complete && facts[name] && facts[name].complete) gaps.push({ read: name, why: cache[name].why });
    }
    return cache[name];
  };
  const components = facts.components || UNREAD;
  const held = new Map(components.rows.map((row) => [`${row.componenttype}|${low(row.objectid)}`, row]));
  const memberOf = (type, id) => held.get(`${type}|${id}`) || null;
  const items = [];

  // `things`: what is removed with the item, each { type, id, ask }, `ask` when its dependents are to be read; `also`: ids that go with it and are
  // not asked about; `holders`: the tables it goes with, or is on; `effects`: what the removal does, in order; `ours`: it is the app's, so the
  // solution stays when it does.
  const add = (step, state, reason = null, more = {}) => {
    const item = { step, kind: kindOf(step), name: nameOf(step), table: tableOf(step), state, reason, things: [], also: [], effects: [], usedBy: new Set(), neededBy: new Map(), holders: [], tables: [], links: [], ours: state === 'remove' || state === 'goes', ...more };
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
  // solution, which lists a table once and not what is in it (one on a table that stays for a reason of its own says that reason). `deletes`: the kind of its own delete, which a versioned row needs its version for.
  const found = (step, type, id, row, { holders = [], ask = true, deletes = null, versioned = true, member = memberOf(type, id) !== null, ...more } = {}) => {
    const version = versioned ? versionOf(row) : null;
    const base = { id, version, holders, things: [{ type, id, ask }], ...more };
    if (row.ismanaged) return add(step, 'keep', 'managed', base);
    if (holders.length === 0 && !member) return components.complete ? add(step, 'keep', wholeTable(tableOf(step)) || 'not-in-solution', base) : unread(step, components, base);
    if (deletes === null) return add(step, 'goes', null, base);
    if (versioned && version === null) return add(step, 'undecided', 'version-unread', base);
    return add(step, 'remove', null, { ...base, effects: [{ action: 'delete', kind: deletes, id, ...(versioned ? { version } : {}) }] });
  };

  // --- the tables first: what is on one goes with it
  const tables = records('tables', 'MetadataId');
  const rowsOfTable = (logical) => [...tables.byId].filter(([, row]) => low(row.LogicalName) === logical);
  const workflows = records('workflows', 'workflowid');
  const buttons = facts.buttons || UNREAD;
  const buttonsOf = (logical) => buttons.rows.filter((row) => low(row.contextvalue) === logical);
  const isPublishers = (logical) => logical.startsWith(`${low(spec.solution.publisherPrefix)}_`);
  // What an item that removes a table answers for: the table and all that is on it, as far as the platform's answer about it is proven to cover that.
  const takeTable = (item, logical, id) => {
    item.things.push({ type: TYPE.table, id, ask: true });
    item.tables.push(logical);
    for (const { part, kind, id: column, on, type } of LISTED_INSIDE) {
      const read = records(part, column);
      if (!read.complete) raise(item, 'undecided', read.why);
      for (const [child, value] of read.byId) {
        if (low(value[on]) !== logical) continue;
        item.things.push({ type, id: child, ask: !covers.includes(part), child: { kind, name: value.name } });
        if (value.ismanaged) raise(item, 'keep', 'holds-kept');
      }
    }
    // The platform refuses to delete a table while a command button is on it (live-verified), whoever made that, and this preview removes none. A column
    // visualization does the same: the table's own answer names it, as something that needs the table.
    if (buttonsOf(logical).length) raise(item, 'keep', 'holds-button');
    if (!buttons.complete) raise(item, 'undecided', buttons.why);
    if (!workflows.complete) raise(item, 'undecided', workflows.why);
    const [inside, columns] = [insideOf(facts, logical), columnsOf(spec, facts, logical)];
    for (const [name, read] of [['inside', inside], ['columns', columns]]) {
      if (read.why) raise(item, 'undecided', read.why);
      if (read.contradicts) gaps.push({ read: name, why: read.why });
      if (read.managed) raise(item, 'keep', 'holds-kept');
    }
    if (!covers.includes('columns') || ((inside.keys || []).length && !covers.includes('keys'))) raise(item, 'undecided', 'contents-unproven');
    item.links = inside.links || [];
    for (const link of item.links) takeLinkTable(item, link.table);
    Object.assign(item, { columns: columns.others || [], implied: [...(columns.ids || []), ...item.links.map((one) => one.id)] });
  };
  // The link table of an N:N goes with the relationship. A view or chart that joins only that one breaks then, and nothing but the link table's own answer
  // names it (inventory-coverage.js), so it is asked about like anything else that goes. `untold`: the item has uses that no answer names.
  const takeLinkTable = (item, logical) => {
    const link = linkTableOf(records('linkTables', 'MetadataId'), logical);
    item.untold = true;
    if (link.contradicts && !gaps.some((gap) => gap.read === 'linkTables')) gaps.push({ read: 'linkTables', why: link.why });
    if (link.id) item.things.push({ type: TYPE.table, id: link.id, ask: true }); else raise(item, 'undecided', link.why);
  };
  const byTable = new Map();
  const wholeTable = (logical) => { const on = byTable.get(logical); return on && on.state === 'keep' && (memberOf(TYPE.table, on.id) || {}).rootcomponentbehavior === 0 ? on.reason : null; };
  const findTable = (step) => {
    const { logical, existing } = step.target;
    const [[id, row] = [], ...more] = rowsOfTable(logical);
    if (existing) return add(step, 'keep', 'existing', { id });
    if (more.length) return add(step, 'undecided', 'ambiguous');
    if (id === undefined) return missing(step, tables);
    if (row.IsManaged) return add(step, 'keep', 'managed', { id });
    if (!row.IsCustomEntity) return add(step, 'keep', 'not-custom', { id });
    if (!isPublishers(logical)) return add(step, 'keep', 'other-publisher', { id });
    const whole = memberOf(TYPE.table, id);
    if (whole === null) return components.complete ? add(step, 'keep', 'not-in-solution', { id }) : unread(step, components, { id });
    // rootcomponentbehavior 0: the table with all it holds; 1 and 2 say that only parts of it are the solution's.
    if (whole.rootcomponentbehavior !== 0) return add(step, 'keep', 'part-of-table', { id });
    const item = add(step, 'remove', null, { id, effects: [{ action: 'delete', kind: 'table', id }] });
    if (!provesOrigin('table', id)) raise(item, 'undecided', 'origin-unproven');
    takeTable(item, logical, id);
    return item;
  };
  for (const step of plan) if (step.kind === 'table') byTable.set(step.target.logical, findTable(step));
  // The table's item when it goes, or may go, with everything on it.
  const goingTable = (logical) => { const item = byTable.get(logical); return item && item.ours ? [item] : []; };
  // Why nothing can be on a table: { complete: true } when it is not there, or its reading when that is not known; null when it is there.
  const tableRead = (logical) => (rowsOfTable(logical).length ? null : tables);

  // --- the app and its navigation
  const appReads = [records('appSaved', 'appmoduleid'), records('appPublished', 'appmoduleid')];
  const layerOf = (read) => [...read.byId.values()].map((row) => low(row.appmoduleidunique))[0];
  const appLayers = [...new Set(appReads.map(layerOf).filter(Boolean))];
  const layers = new Set([...facts.appSaved.rows, ...facts.appPublished.rows].map((row) => low(row.appmoduleidunique)));
  const isPublished = appReads[1].byId.size > 0;
  let appItem = null;
  // The app's navigation: { id, version, xml: as saved and, for a published app, as published }, or { why }. An app may have none.
  // Each of its layers names it once, or none does and it is found by the app's own name: one layer that names it and one that does not, two of them,
  // and one that is named and not answered are no evidence of what the navigation holds.
  const sitemapOf = () => {
    const { saved, published } = facts.sitemaps;
    const reads = [recordsOf(saved, 'sitemapid'), recordsOf(published, 'sitemapid')];
    const short = [facts.links, ...reads].find((read) => !read.complete);
    if (short) return { why: short.why };
    const linked = appLayers.map((layer) => new Set(facts.links.rows.filter((row) => low(row._appmoduleidunique_value) === layer).map((row) => low(row.objectid))));
    const ids = new Set([...linked.flatMap((one) => [...one]), ...reads.flatMap((read) => [...read.byId.keys()])]);
    if (ids.size > 1) return { why: 'two-sitemaps' };
    if (linked.some((one) => one.size) && linked.some((one) => !one.size)) return { why: 'navigation-unclear' };
    const [id] = ids;
    if (id === undefined) return { id: null, xml: [] };
    const [asSaved, asPublished] = reads.map((read) => read.byId.get(id));
    if (!asSaved || (isPublished && !asPublished)) return { why: 'navigation-unclear' };
    return { id, version: versionOf(asSaved), xml: [asSaved, asPublished].filter(Boolean).map((row) => row.sitemapxml) };
  };
  const findApp = (step) => {
    const short = appReads.find((read) => !read.complete);
    if (short) return unread(step, short);
    const [[id, row] = []] = appReads[0].byId;
    // Gone, although the solution still lists an app: one of the two answers is not true.
    if (id === undefined) return components.rows.some((one) => one.componenttype === TYPE.app) ? add(step, 'undecided', 'partial') : missing(step, components);
    const item = found(step, TYPE.app, id, row, { ask: false, deletes: 'app' });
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
    const reads = map.xml.map(navigationGenPageIds);
    if (reads.some((read) => !read.ok)) return add(step, 'undecided', 'navigation-unreadable');
    return reads.some((read) => read.ids.length) ? add(step, 'undecided', 'pages') : add(step, 'absent');
  };

  // --- what has a name, or an id the spec pins. A pinned id that is another thing is not looked for by its name instead: which was meant is not known.
  // `isPin`: whether the row a pin names is the one that is meant; a pin with such a rule is not looked for by name when it is gone either.
  const findNamed = (step, read, type, fits, { pinned, isPin = null, many = false, ...how }) => {
    if (pinned) {
      const pins = records('pinned', 'formid');
      const row = pins.byId.get(bare(pinned));
      if (row) return (isPin || fits)(row) ? found(step, type, bare(pinned), row, { ...how, row }) : add(step, 'undecided', 'other-item');
      if (!pins.complete || isPin) return add(step, 'undecided', pins.why || 'pin-missing');
    }
    const hits = [...read.byId].filter(([, row]) => fits(row));
    if (!read.complete || hits.length === 0) return missing(step, read);
    if (hits.length > 1 && !many) return add(step, 'undecided', 'ambiguous');
    for (const [id, row] of hits) found(step, type, id, row, { ...how, row });
    return undefined;
  };
  // A form, view or chart: with its table, or on its own from one that stays - where the default view stays as well: people open the table with it.
  const findOnTable = (step, { part, kind, id, on, type }, fits = () => true) => {
    const { entity, name, formId } = step.target;
    const none = tableRead(entity);
    if (none) return missing(step, none);
    const holders = goingTable(entity);
    const from = items.length;
    findNamed(step, records(part, id), type, (row) => low(row[on]) === entity && same(row.name, name) && fits(row), {
      pinned: formId, isPin: (row) => pinProblem(row, { ...step.target, entityLogicalName: entity }) === null, holders, ask: holders.length === 0 || !covers.includes(part), deletes: holders.length ? null : kind,
    });
    if (part === 'views' && holders.length === 0) for (const item of items.slice(from)) if (item.row && item.row.isdefault) raise(item, 'keep', 'default-view');
    return undefined;
  };
  // A business rule or a process flow, by its definition. It never goes with its table: a rule has effects of its own, sent before the table's, and its
  // activated copy, which stays behind when the definition is deleted, has one too.
  //
  // WHOSE A PROCESS FLOW IS. Nothing that can be read proves that a build made one: the `new_` of its unique name is the tool's and not the publisher's, a
  // build that finds a flow of the spec's name - one made in the Default solution, say - takes it over and adds it to its own solution, and a table of the
  // app may carry anybody's flow. So membership in the app's solution is no proof, and a flow is not decided, wherever it is. It is kept when it is shown
  // to be somebody else's: a product's, or held by another solution too (Active, Default and Basic hold everything and say nothing). The command
  // line's teardown is to settle what counts as proof; this takes that rule over then, and does not have one of its own.
  // Its deletion takes the table along that holds where every record stands in the flow, which is named (`backing`).
  const otherSolutionsOf = (id) => {
    const { holders = UNREAD, solutionNames = UNREAD } = facts;
    const named = new Map(solutionNames.rows.map((row) => [low(row.solutionid), row.uniquename]));
    const [own] = recordsOf(facts.solution, 'solutionid').byId.keys();
    const ids = [...new Set(holders.rows.filter((row) => low(row.objectid) === id).map((row) => low(row._solutionid_value)))].filter((one) => one !== own);
    const names = ids.map((one) => named.get(one)).filter((name) => name !== undefined && !isRestrictedSolution(name)).sort(byText);
    // A solution that cannot be named could be one that says nothing, or somebody's.
    return { names, why: !holders.complete ? holders.why : !solutionNames.complete ? solutionNames.why : ids.some((one) => !named.has(one)) ? 'partial' : null };
  };
  const findProcess = (step, category) => {
    const { entity, name } = step.target;
    const none = tableRead(entity);
    if (none) return missing(step, none);
    const hits = [...workflows.byId].filter(([, row]) => row.category === category && row.type === 1 && low(row.primaryentity) === entity && same(row.name, name) && (category === RULE || row.businessprocesstype === 0));
    if (!workflows.complete || hits.length === 0) return missing(step, workflows);
    if (hits.length > 1) return add(step, 'undecided', 'ambiguous');
    const [[id, row]] = hits;
    const copies = copiesOf(workflows, id);
    const how = { holders: goingTable(entity), also: copies.map(([copy]) => copy) };
    if (category === FLOW) {
      const flow = { ...how, id, version: versionOf(row), things: [{ type: TYPE.workflow, id, ask: false }], backing: { name: low(row.uniquename) }, ours: memberOf(TYPE.workflow, id) !== null };
      if (row.ismanaged) return add(step, 'keep', 'managed', flow);
      const others = otherSolutionsOf(id);
      if (others.names.length) return add(step, 'keep', 'in-other-solution', { ...flow, alsoIn: others.names });
      return add(step, 'undecided', others.why || 'origin-unproven', flow);
    }
    const item = found(step, TYPE.workflow, id, row, { ...how, deletes: 'workflow' });
    if (item.state !== 'remove') return item;
    const { why, effects, versions } = ruleEffects(id, row, copies);
    Object.assign(item, { effects, versions });
    if (why) raise(item, 'undecided', why);
    return item;
  };
  const findRoles = (step) => {
    const read = (facts.roles || new Map()).get(bare(step.target.businessUnitId)) || UNREAD;
    if (!read.complete) return unread(step, read);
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
  // A relationship is where its column is: 1:N has a lookup on the REFERENCING table, N:N belongs to both. It goes with those tables only when all of
  // them go. Where one stays, removing it takes a column off a table that stays, with what every row holds in it. That it is in the app's solution does
  // not show that a build made it - a maker's own lookup between the same tables is there too - so, as for a process flow, it is not decided until
  // something proves who made it. One that is not removed keeps every table whose removal would remove it, at either end (`ends`).
  const findRelationship = (step) => {
    const read = records('relationships', 'MetadataId');
    const hits = [...read.byId].filter(([, row]) => low(row.SchemaName) === low(step.target.schemaName));
    if (!read.complete || hits.length === 0) return missing(step, read);
    if (hits.length > 1) return add(step, 'undecided', 'ambiguous');
    const [[id, row]] = hits;
    const isLookup = typeof row.ReferencingEntity === 'string';
    const on = isLookup ? [low(row.ReferencingEntity)] : [low(row.Entity1LogicalName), low(row.Entity2LogicalName)];
    const ends = [...new Set([...on, ...(isLookup ? [low(row.ReferencedEntity)] : [])])].flatMap(goingTable);
    const owners = [...new Set(on)].map((logical) => byTable.get(logical));
    if (step.target.existing) return add(step, 'keep', 'existing', { id, ends });
    if (owners.every((table) => table && table.ours)) {
      const item = found(step, TYPE.relationship, id, { ismanaged: row.IsManaged }, { holders: owners, versioned: false, ends, every: true });
      item.things = []; // the tables' own answers speak for it (inventory-coverage.js `relationships`)
      return item;
    }
    // A table of the spec that turned out not to be the app's: nor is a column on it.
    if (owners.some((table) => table && table.state === 'keep' && table.reason !== 'existing')) return add(step, 'keep', 'table-stays', { id, ends });
    const lookup = isLookup ? (facts.lookups.get(id) || { why: 'failed' }) : null;
    if (lookup && !lookup.row) return add(step, 'undecided', lookup.why || 'partial', { id, ends });
    const column = lookup ? low(lookup.row.MetadataId) : null;
    const item = found(step, TYPE.relationship, id, { ismanaged: row.IsManaged }, {
      ends, versioned: false, deletes: 'relationship', member: memberOf(TYPE.relationship, id) !== null || (column !== null && memberOf(TYPE.column, column) !== null),
    });
    if (column) item.things.push({ type: TYPE.column, id: column, ask: true });
    if (owners.some((table) => table && table.state === 'undecided' && !table.ours)) raise(item, 'undecided', 'table-undecided');
    if (!provesOrigin('relationship', id)) raise(item, 'undecided', 'origin-unproven');
    if (!isLookup) takeLinkTable(item, low(row.IntersectEntityName));
    item.changes = on.filter((logical) => goingTable(logical).length === 0);
    item.watches = owners.filter((table) => table && table.ours);
    return item;
  };
  const findChoice = (step) => {
    if (step.target.existing) return add(step, 'keep', 'existing');
    const read = facts.choices.get(step.target.name) || UNREAD;
    if (read.why) return unread(step, read);
    return read.row === null ? add(step, 'absent') : found(step, TYPE.choice, low(read.row.MetadataId), { ismanaged: read.row.IsManaged }, { versioned: false, deletes: 'global-choice' });
  };
  const findWebResource = (step) => {
    const read = records('webResources', 'webresourceid');
    const manifest = low(step.target.name) === low(manifestResourceName(appUniqueName(spec)));
    if (manifest && [...read.byId.values()].some((row) => same(row.name, step.target.name))) return add(step, 'undecided', 'pages');
    return findNamed(step, read, TYPE.webResource, (row) => same(row.name, step.target.name), { deletes: 'web-resource' });
  };
  const findSummary = (step) => {
    const logical = step.target.entityLogicalName;
    const none = tableRead(logical);
    if (none) return missing(step, none);
    const { summaries, models } = facts;
    if (summaries.rows.some((row) => low(row.uniquename) === low(summaryName(logical))) || models.rows.some((row) => low(row.msdyn_name) === modelName(logical))) return add(step, 'undecided', 'row-summary');
    return missing(step, summaries.complete ? models : summaries);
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
    dashboard: (step) => findNamed(step, records('dashboards', 'formid'), TYPE.form, (row) => row.type === FORM_TYPES.dashboard && same(row.name, step.target.name), { pinned: step.target.dashboardId, many: true, deletes: 'dashboard' }),
    // Buttons are kept in rows that block the removal of their table, and may be another maker's: any one keeps its table (takeTable), and stays with it.
    commands: (step) => {
      const logical = tableOf(step);
      if (goingTable(logical).length === 0) return findWithTable(step);
      return buttonsOf(logical).length ? add(step, 'keep', 'table-stays') : missing(step, buttons);
    },
    businessRules: (step) => findProcess(step, RULE),
    businessProcessFlows: (step) => findProcess(step, FLOW),
    form: (step) => findOnTable(step, LISTED_INSIDE[0], (row) => row.type === formType(step.target.formType)),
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
  // In the order of the plan, and within a step by id: the order the service answers in changes nothing.
  const order = new Map(plan.map((step, at) => [step, at]));
  items.sort((a, b) => order.get(a.step) - order.get(b.step) || byText(a.id || '', b.id || ''));

  // The business rules that somebody else made on a table that goes, each with its activated copies: removed right before it, under its approval. Any other
  // process keeps the table (judge).
  const known = new Set(items.flatMap((item) => [item.id, ...item.also]));
  for (const item of [...byTable.values()].filter((one) => one.tables.length)) {
    const { rules, managed, why } = otherRulesOf(workflows, item.tables[0], known);
    if (managed) raise(item, 'keep', 'holds-kept');
    if (why) raise(item, 'undecided', why);
    item.effects.unshift(...rules.flatMap((rule) => rule.effects));
    item.versions = rules.flatMap((rule) => rule.versions);
    for (const rule of rules) item.things.push({ type: TYPE.workflow, id: rule.id, ask: true, child: { kind: 'business-rule', name: rule.name } }, ...rule.copies.map((id) => ({ type: TYPE.workflow, id, ask: false })));
  }

  // --- what stays protects what it needs
  const parts = items.filter((item) => item.kind !== 'solution');
  const usersOf = new Map();
  for (const row of facts.usage ? facts.usage.rows : []) {
    const key = `${row.componenttype}|${low(row.objectid)}`;
    if (!usersOf.has(key)) usersOf.set(key, new Set());
    usersOf.get(key).add(low(row._appmoduleidunique_value));
  }
  const going = (item) => item.state === 'remove' || item.state === 'goes';
  const idsOf = (item) => [item.id, ...item.things.map((thing) => thing.id), ...item.also, ...(item === appItem ? layers : [])].filter(Boolean);
  const [uses, asks] = [new Set(), new Map()];
  let removed = new Set();
  let open = new Set();
  // Who holds a component among the apps that stay, and what among the things that stay needs it: { apps, needs, state }, `state` 'free', 'held', 'open'
  // (it hangs on an item that is not decided), 'unread', or 'later': it is still to be read.
  const useOf = ({ type, id }, item) => {
    if (!HELD_BY_APPS.includes(type)) return { state: 'free', apps: [] };
    if (!facts.usage) { uses.add(id); return { state: 'later', apps: [] }; }
    const users = [...(usersOf.get(`${type}|${id}`) || [])];
    const app = appItem.state;
    const apps = users.filter((layer) => (layers.has(layer) ? app === 'keep' && item !== appItem : facts.layerNames.has(layer)));
    const unknown = !facts.usage.complete || !facts.usage.asked.has(id);
    return { apps, unnamed: users.some((layer) => !layers.has(layer) && !facts.layerNames.has(layer)), state: apps.length ? 'held' : unknown ? 'unread' : users.length && app === 'undecided' && item !== appItem ? 'open' : 'free' };
  };
  // `RetrieveDependenciesForDelete` answers what still needs a component, one row each, e.g.
  //   { "dependentcomponentobjectid": "...", "dependentcomponenttype": 26, "dependentcomponentparentid": "<the table it is on>", ... }
  // https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/retrievedependenciesfordelete
  const needsOf = ({ type, id }) => {
    if (!facts.usage) return { state: 'later', needs: [] };
    if (!facts.dependents) { asks.set(id, type); return { state: 'later', needs: [] }; }
    const read = facts.dependents.get(id);
    return outsideOf((read ? read.rows : []).map((row) => ({ type: row.dependentcomponenttype, id: low(row.dependentcomponentobjectid), parent: low(row.dependentcomponentparentid) })), id, Boolean(read) && read.complete);
  };
  // Of `users` of the thing `id`, those that do not go as well. `whole`: whether all of its users are known.
  const outsideOf = (users, id, whole) => {
    const outside = users.filter((one) => one.id !== id && !removed.has(one.id) && !removed.has(one.parent));
    const needs = outside.filter((one) => !open.has(one.id) && !open.has(one.parent));
    return { needs, state: needs.length ? 'held' : !whole ? 'unread' : outside.length ? 'open' : 'free' };
  };
  // An N:N that the spec does not have is somebody's: it keeps the table while the table at its other end stays, whose links would go without a refusal.
  const usersOfLink = ({ id, other }) => {
    const end = byTable.get(other);
    return outsideOf([{ type: TYPE.relationship, id, parent: end && end.ours ? end.id : null }], null, true);
  };
  const judgeThing = (item, thing) => {
    const use = useOf(thing, item);
    for (const layer of use.apps) item.usedBy.add(layer);
    // Held by a layer that no app is answered for: whether that is an app, only its own dependents say (inventory-discover.js).
    const need = thing.ask || use.unnamed ? needsOf(thing) : { state: 'free', needs: [] };
    for (const { type, id } of need.needs) item.neededBy.set(id, { type, id });
    if (use.state === 'held') return raise(item, 'keep', 'used-by-app');
    if (need.state === 'held') return raise(item, 'keep', need.needs.some(({ type }) => type === TYPE.app) ? 'used-by-app' : 'needed-by');
    if (use.state === 'unread' || need.state === 'unread') return raise(item, 'undecided', use.state === 'unread' ? 'app-use-unread' : 'dependents-unread');
    return (use.state === 'open' || need.state === 'open') && raise(item, 'undecided', 'needed-by-undecided');
  };
  // The apps a role is linked to are cut, without a word, to those this account can open (live-verified). Its dependents are not, and are asked as those of
  // any other thing (judgeThing): an app named only there keeps the role.
  const judgeRole = (item) => {
    const use = facts.roleUse.get(item.id);
    const users = use ? [...use.saved.rows, ...use.published.rows].map((row) => low(row.appmoduleid)) : [];
    const shared = users.some((id) => id !== appItem.id || appItem.state === 'keep');
    const whole = Boolean(use) && use.saved.complete && use.published.complete;
    const { row: caller } = facts.caller || {};
    const verdict = roleDeleteVerdict({ caller: caller ? caller.UserId : null, createdBy: item.role._createdby_value, modifiedBy: item.role._modifiedby_value, marker: true, managed: false, usedByOtherApp: shared || (whole ? false : null), version: item.version });
    if (verdict.outcome === 'delete') return users.length > 0 && appItem.state === 'undecided' && raise(item, 'undecided', 'needed-by-undecided');
    return raise(item, verdict.outcome === 'unresolved' ? 'undecided' : 'keep', ROLE_REASONS[verdict.cause] || verdict.cause);
  };
  // The main forms that go from a table that stays, together: the table needs one main form that is on, and a default one. While one that stays is on and
  // the default does not go, nothing else changes. Otherwise ONE other takes the place, once for all that go, and that changes a form that stays: only
  // one of the solution's own that nothing else uses. Without one, the form that needs a successor stays - the default, or else one that is on - and
  // the others can go beside it. { state, needs, effects?, touched? }: `state` as useOf, or 'none' and 'unsafe'; `needs` the item that needs it.
  const leavesMainForm = (item) => item.kind === 'form' && item.holders.length === 0 && item.row && item.row.type === FORM_TYPES.main;
  const successionOf = (table) => {
    const leaving = parts.filter((item) => item.table === table && item.state === 'remove' && leavesMainForm(item));
    const isOn = (row) => row.formactivationstate === 1;
    const left = [...records('forms', 'formid').byId].filter(([id, row]) => row.type === FORM_TYPES.main && low(row.objecttypecode) === table && !removed.has(id) && !leaving.some((item) => item.id === id));
    const byDefault = leaving.find((item) => item.row.isdefault);
    const needs = byDefault || leaving.find((item) => isOn(item.row)) || leaving[0];
    if (!needs) return { state: 'free', effects: [] };
    if (left.length === 0) return { state: 'none', needs };
    if (!byDefault && (left.some(([, row]) => isOn(row)) || !isOn(needs.row))) return { state: 'free', needs, effects: [] };
    const states = new Set();
    for (const [id, row] of [...left.filter(([, one]) => isOn(one)), ...left.filter(([, one]) => !isOn(one))]) {
      const version = versionOf(row);
      if (row.ismanaged || version === null || open.has(id) || memberOf(TYPE.form, id) === null) { states.add(open.has(id) ? 'open' : 'held'); continue; }
      const thing = { type: TYPE.form, id };
      const use = useOf(thing, needs);
      const need = use.state === 'held' ? use : needsOf(thing);
      const state = [use.state, need.state].find((one) => one !== 'free') || 'free';
      if (state !== 'free') { states.add(state); continue; }
      // Which forms are on is a saved change that only a publish of the table puts in force, with every other saved change of that table, whoever's it is
      // (`releases`); which one is the default is in force at once (both live-verified).
      const [[owner] = []] = rowsOfTable(table);
      const on = isOn(row) ? [] : [{ action: 'activate', kind: 'form', id, version }, { action: 'publish', kind: 'table', id: owner }];
      return { state, needs, touched: thing, ...(on.length ? { releases: pendingOn(table) } : {}), effects: [...on, ...(byDefault ? [{ action: 'make-default', kind: 'form', id, version: on.length ? AS_LEFT : version }] : [])] };
    }
    return { state: ['later', 'unread', 'open'].find((one) => states.has(one)) || 'unsafe', needs };
  };
  // The forms, views and charts of a table with a change that is saved and not published, the one that takes the place among them.
  const pendingOn = (table) => LISTED_INSIDE.flatMap(({ part, kind, id: column, on }) => [...records(part, column).byId].filter(([, row]) => low(row[on]) === table && row.componentstate !== 0)
    .map(([id, row]) => ({ kind, id, name: row.name, version: versionOf(row) })));
  const judgeMainForms = (table) => {
    const { state, needs } = successionOf(table);
    if (state === 'none' || state === 'unsafe') return raise(needs, 'keep', state === 'none' ? 'last-main-form' : 'no-other-form');
    return (state === 'unread' || state === 'open') && raise(needs, 'undecided', state === 'open' ? 'needed-by-undecided' : 'dependents-unread');
  };
  const judge = (item) => {
    let changed = item.role ? judgeRole(item) : false;
    for (const thing of item.things) changed = judgeThing(item, thing) || changed;
    for (const link of item.links) {
      const { needs, state } = usersOfLink(link);
      for (const { type, id } of needs) item.neededBy.set(id, { type, id });
      if (state === 'held') changed = raise(item, 'keep', 'needed-by') || changed;
    }
    for (const [id, row] of workflows.byId) {
      // A rule that is no item was settled with its table already, above.
      if (!item.tables.includes(low(row.primaryentity)) || removed.has(id) || (row.category === RULE && !known.has(id))) continue;
      changed = (open.has(id) ? raise(item, 'undecided', 'holds-undecided') : raise(item, 'keep', 'has-own-process')) || changed;
    }
    return changed;
  };
  const WITH_TABLE = ['table-stays', 'table-undecided'];
  // On a table that stays after all, an item stays too; and one that must stay keeps the table it is in, or at whose end it is.
  const judgeHolders = (item) => {
    let changed = false;
    const tablesOf = [...item.holders, ...(item.watches || [])];
    if (item.ours && tablesOf.length) {
      const states = tablesOf.map((table) => table.state);
      const stays = (state) => (item.every || item.watches ? states.includes(state) : !states.includes('remove') && states.includes(state));
      if (stays('keep')) changed = raise(item, 'keep', 'table-stays');
      else if (stays('undecided')) changed = raise(item, 'undecided', 'table-undecided');
    }
    if (RANK[item.state] === 0) return changed;
    for (const table of item.ends || (WITH_TABLE.includes(item.reason) ? [] : item.holders)) changed = raise(table, item.state, item.state === 'keep' ? 'holds-kept' : 'holds-undecided') || changed;
    return changed;
  };
  const formTables = [...new Set(parts.filter(leavesMainForm).map((item) => item.table))];
  for (let changed = true; changed;) {
    removed = new Set(parts.filter(going).flatMap(idsOf));
    open = new Set(parts.filter((item) => item.state === 'undecided').flatMap(idsOf));
    changed = false;
    for (const item of parts) if (item.ours && item.state !== 'keep') changed = judge(item) || changed;
    for (const item of parts) changed = judgeHolders(item) || changed;
    // Once the removals of this round are known: each table's forms are settled together.
    if (!changed) for (const table of formTables) changed = judgeMainForms(table) || changed;
  }
  // Before the first form of the table goes, whichever needs it: every one of them is deleted from a table that has its main form.
  for (const table of formTables) {
    const { effects = [], touched, releases } = successionOf(table); // none yet while its reads are still to be made
    const first = parts.find((item) => item.table === table && item.state === 'remove' && leavesMainForm(item));
    if (!first) continue;
    first.effects.unshift(...effects);
    Object.assign(first, { touched, releases });
  }
  const solution = items.find((item) => item.kind === 'solution');
  if (parts.some((item) => item.ours && item.state === 'keep')) raise(solution, 'keep', 'still-holds');
  else if (gaps.length || parts.some((item) => item.state === 'undecided')) raise(solution, 'undecided', gaps.length ? gaps[0].why : 'needed-by-undecided');

  const named = new Set([solution.id, ...parts.flatMap(idsOf), ...parts.filter(going).flatMap((item) => item.implied || [])]);
  // What the decision for an item rests on, for the approval: sorted, so that the order the service answered in changes nothing.
  const evidenceOf = (item) => [...item.things, ...(item.touched ? [item.touched] : [])].map(({ type, id }) => {
    const component = memberOf(type, id);
    const read = facts.dependents && facts.dependents.get(id);
    const role = type === TYPE.role ? facts.roleUse.get(id) : null;
    return {
      type,
      id,
      component: component ? component.rootcomponentbehavior : undefined,
      apps: [...(usersOf.get(`${type}|${id}`) || [])].sort(),
      ...(role ? { roleApps: [role.saved, role.published].map((layer) => layer.rows.map((row) => low(row.appmoduleid)).sort()) } : {}),
      ...(id === item.id && item.links.length ? { links: item.links.map((one) => [one.id, one.table].join('|')).sort() } : {}),
      dependents: read ? read.rows.map((row) => [low(row.dependentcomponentobjectid), row.dependentcomponenttype, low(row.dependentcomponentparentid)].join('|')).sort() : null,
    };
  }).sort((a, b) => byText(a.id, b.id));
  return {
    items,
    uses: [...uses].sort(),
    asks: [...asks].map(([id, type]) => ({ id, type })),
    gaps,
    other: components.rows.filter((row) => !named.has(low(row.objectid))).map((row) => ({ type: row.componenttype, id: low(row.objectid) })).sort((a, b) => byText(a.id, b.id) || a.type - b.type),
    layers: [...layers].sort(),
    evidenceOf,
  };
}

module.exports = { decideInventory, kindOf, nameOf, tableOf };
