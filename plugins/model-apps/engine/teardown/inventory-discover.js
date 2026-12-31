'use strict';
// The reads a hosted engine's teardown preview decides from (inventory.js), all made before it decides: `discoverInventory` answers its `facts`.
// Every read is a plain GET of transport/teardown-inventory-reads.js. A read that is refused, fails, is cut off or malformed is a fact too, never an
// empty list; only a cancellation ends the reading.
//
// What another app uses is read as pages of one list, whatever the number of apps. What still needs a component is one request for each component
// that would be removed, by far the most of them, so those are read last, only for what is still to be removed by then, and a few at a time.

const { pagesOf, rowOf } = require('../features/tables/list-pages.js');
const { listPath, roleUsePath, choicePath, dependentsPath, CALLER_PATH, TYPE, summaryName, modelName, GUID } = require('../transport/teardown-inventory-reads.js');
const { decideInventory, solutionRefusal, recordsOf } = require('./inventory.js');

const MAX_REQUESTS = 1000;
const NAMES_A_REQUEST = 20; // so that a URL stays well below what the service takes
const AT_A_TIME = 4;
const NONE = Object.freeze({ rows: Object.freeze([]), complete: true, why: null });
const low = (value) => (typeof value === 'string' ? value.toLowerCase() : '');
const unique = (values) => [...new Set(values.filter((value) => typeof value === 'string' && value !== ''))];

// `work` over `values`, at most AT_A_TIME at once. All of them settle before a cancellation is passed on: no read outlives its session.
async function inTurns(values, work) {
  let next = 0;
  const lane = async () => { while (next < values.length) { const value = values[next]; next += 1; await work(value); } };
  const lanes = await Promise.allSettled(Array.from({ length: Math.min(AT_A_TIME, values.length) }, lane));
  const failed = lanes.find((one) => one.status === 'rejected');
  if (failed) throw failed.reason;
}

/**
 * @param {ReadonlyArray<object>} plan the steps (plan.js planTeardown)
 * @param {object} spec the migrated spec, with its app and solution
 * @param {object} dataverse the read session's client
 * @param {{ solutionId: string, covers: ReadonlyArray<string> }} options the solution the host named; TABLE_ANSWER_COVERS (inventory-coverage.js)
 * @returns {Promise<{ refusal: object } | { facts: object, decided: object }>} `refusal`: solutionRefusal's, and then only the solution was read;
 *   `decided`: decideInventory's, over all of it
 */
async function discoverInventory(plan, spec, dataverse, { solutionId, covers }) {
  const budget = { left: MAX_REQUESTS };
  // One list over any number of values: whole only when every request of it was.
  const list = async (name, values, unit) => {
    const all = { rows: [], complete: true, why: null };
    const asked = unique(values);
    for (let at = 0; at < asked.length && all.complete; at += NAMES_A_REQUEST) {
      const read = await pagesOf(dataverse, listPath(name, asked.slice(at, at + NAMES_A_REQUEST), unit), budget);
      all.rows.push(...read.rows);
      Object.assign(all, { complete: read.complete, why: read.why });
    }
    return all;
  };
  const whole = (name) => pagesOf(dataverse, listPath(name), budget);
  const targets = (kind) => plan.filter((step) => step.kind === kind).map((step) => step.target);
  const named = (kind, member = 'name') => targets(kind).map((target) => target[member]);

  const facts = { solution: await list('solution', named('solution', 'uniqueName')) };
  const refusal = solutionRefusal(spec, facts, solutionId);
  if (refusal) return { refusal };
  facts.components = await list('components', [solutionId]);

  // --- the app, what apps hold, the navigation
  const app = named('app', 'uniqueName');
  facts.appSaved = await list('appSaved', app);
  facts.appPublished = await list('appPublished', app);
  facts.usage = await whole('usage');
  const layers = new Set([...facts.appSaved.rows, ...facts.appPublished.rows].map((row) => low(row && row.appmoduleidunique)).filter(Boolean));
  const maps = facts.usage.rows.filter((row) => row && row.componenttype === TYPE.sitemap && layers.has(low(row._appmoduleidunique_value)) && GUID.test(row.objectid)).map((row) => low(row.objectid));
  // An app that names no navigation among its components may still have one, of its own name.
  facts.sitemaps = maps.length
    ? { saved: await list('sitemapSaved', maps), published: await list('sitemapPublished', maps) }
    : { saved: await list('sitemapNamedSaved', app), published: await list('sitemapNamedPublished', app) };

  // --- the tables, and what is on those that are there
  const own = targets('table').filter((target) => target.existing !== true).map((target) => target.logical);
  const onTables = ['form', 'view', 'chart', 'businessRules', 'businessProcessFlows'].flatMap((kind) => named(kind, 'entity'));
  facts.tables = await list('tables', [...named('table', 'logical'), ...onTables]);
  const there = new Set(facts.tables.rows.map((row) => low(row && row.LogicalName)));
  const looked = unique([...own, ...onTables]).filter((table) => there.has(table));
  for (const name of ['forms', 'views', 'charts', 'workflows']) facts[name] = await list(name, looked);
  facts.buttons = await list('buttons', own.filter((table) => there.has(table)));
  const summaries = named('aiSummary', 'entityLogicalName').filter((table) => there.has(table));
  facts.summaries = await list('summaries', summaries.map(summaryName));
  facts.models = await list('models', summaries.map(modelName));
  // A process flow's rows are in a table named by the flow.
  const flows = targets('businessProcessFlows').length ? facts.workflows.rows.filter((row) => row && row.category === 4 && row.type === 1).map((row) => low(row.uniquename)) : [];
  const backing = await list('tables', flows.filter((table) => !there.has(table)));
  facts.tables = { rows: [...facts.tables.rows, ...backing.rows], complete: facts.tables.complete && backing.complete, why: facts.tables.why || backing.why };

  // --- the rest by name
  facts.relationships = await list('relationships', targets('relationship').filter((target) => target.existing !== true).map((target) => target.schemaName));
  facts.webResources = await list('webResources', named('webResource'));
  facts.dashboards = await list('dashboards', named('dashboard'));
  facts.pinned = await list('pinned', [...named('dashboard', 'dashboardId'), ...named('form', 'formId')].map((id) => low(id).replace(/[{}]/g, '')).filter((id) => GUID.test(id)));
  facts.choices = new Map();
  for (const target of targets('globalChoice')) if (target.existing !== true) facts.choices.set(target.name, await rowOf(dataverse, choicePath(target.name), budget));
  await discoverRoles();

  // --- what still needs each thing that would be removed
  const { asks } = decideInventory(plan, spec, facts, { covers });
  const dependents = new Map();
  await inTurns(asks, async ({ id, type }) => {
    const read = await rowOf(dataverse, dependentsPath(id, type), budget);
    // One page answers it. A link would say that there are more, and an answer that is no list says nothing.
    const whole = !read.why && read.row !== null && Array.isArray(read.row.value) && read.row['@odata.nextLink'] === undefined;
    dependents.set(id, { rows: whole ? read.row.value : [], complete: whole, why: whole ? null : read.why || 'partial' });
  });
  facts.dependents = dependents;

  // The names of the other apps, only of those that hold something found here. One that cannot be read is an app without a name.
  const decided = decideInventory(plan, spec, facts, { covers });
  const others = unique(decided.items.flatMap((item) => [...item.usedBy])).filter((id) => GUID.test(id));
  facts.layerNames = new Map();
  for (const name of ['layersPublished', 'layersSaved']) {
    for (const row of (await list(name, others)).rows) if (row && GUID.test(row.appmoduleidunique) && GUID.test(row.appmoduleid)) facts.layerNames.set(low(row.appmoduleidunique), { id: low(row.appmoduleid), name: typeof row.name === 'string' ? row.name : undefined });
  }
  return { facts, decided };

  // Roles by name in the business unit of their persona, or the root one; then, for each that carries the marker, the apps it is linked to.
  async function discoverRoles() {
    const roles = targets('role');
    facts.roles = new Map();
    facts.roleUse = new Map();
    if (roles.length === 0) return;
    facts.caller = await rowOf(dataverse, CALLER_PATH, budget);
    for (const unit of new Set(roles.map((target) => low(target.businessUnitId)))) {
      let id = GUID.test(unit) ? unit : null;
      let failed = { ...NONE, complete: false, why: 'partial' };
      if (unit === '') {
        const root = await whole('rootUnit');
        const units = recordsOf(root, 'businessunitid');
        if (root.complete && units.complete && units.byId.size === 1) [id] = units.byId.keys(); else failed = { ...failed, why: units.why || 'partial' };
      }
      const read = id === null ? failed : await list('roles', roles.filter((target) => low(target.businessUnitId) === unit).map((target) => target.name), id);
      facts.roles.set(unit, read);
      for (const role of unique(read.rows.map((row) => low(row && row.roleid))).filter((one) => GUID.test(one))) {
        facts.roleUse.set(role, { saved: await pagesOf(dataverse, roleUsePath('saved', role), budget), published: await pagesOf(dataverse, roleUsePath('published', role), budget) });
      }
    }
  }
}

module.exports = { discoverInventory, MAX_REQUESTS, AT_A_TIME };
