'use strict';
// The reads a hosted engine's teardown preview decides from (inventory.js), all made before it decides: `discoverInventory` answers its `facts`.
// Every read is a plain GET of transport/teardown-inventory-reads.js, held to one check of whether it is whole (features/tables/list-pages.js). One that
// is refused, fails, is cut off, malformed or contradicts itself is a fact too, never an empty list, and is kept in `facts.gaps`, where no later
// decision takes it away. Only a cancellation ends the reading.
//
// What other apps hold is asked for by the ids found here, so its cost follows the app and not the environment. What still needs a component is one
// request for each component that would be removed, by far the most of them, so those are read last, only for what is still to be removed by then,
// a few at a time, and not at all when they are more than the preview may send.

const { pagesOf, rowOf } = require('../features/tables/list-pages.js');
const { listPath, roleUsePath, choicePath, lookupPath, insidePath, columnsPath, dependentsPath, rowIsWhole, CALLER_PATH, FLOW, summaryName, modelName, GUID } = require('../transport/teardown-inventory-reads.js');
const { dashboardNameKey } = require('../contract/app-spec.js');
const { decideInventory } = require('./inventory.js');
const { solutionRefusal, appRefusal } = require('./inventory-records.js');

// Logical requests: one the transport sends again after a throttled or lost answer is not counted twice.
const MAX_REQUESTS = 1000;
const NAMES_A_REQUEST = 20; // so that a URL stays well below what the service takes; a name may have a hundred characters and more, an id has 36
const IDS_A_REQUEST = 50;
const AT_A_TIME = 4;
const UNKNOWN = Object.freeze({ rows: Object.freeze([]), complete: false, why: 'partial' });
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
const batches = (values, size) => Array.from({ length: Math.ceil(values.length / size) }, (_, at) => values.slice(at * size, (at + 1) * size));

/**
 * @param {ReadonlyArray<object>} plan the steps (plan.js planTeardown)
 * @param {object} spec the migrated spec, with its app and solution
 * @param {object} dataverse the read session's client
 * @param {{ solutionId: string, appId: string, covers: ReadonlyArray<string>, provesOrigin: (kind: string, id: string) => boolean }} options the solution and
 *   app the host named; and inventory-coverage.js's
 * @returns {Promise<{ refusal: object } | { facts: object, decided: object }>} `refusal`: solutionRefusal's or appRefusal's, and then nothing more was
 *   read; `decided`: decideInventory's, over all of it
 */
async function discoverInventory(plan, spec, dataverse, { solutionId, appId, covers, provesOrigin }) {
  const budget = { left: MAX_REQUESTS, maximum: MAX_REQUESTS };
  const gaps = [];
  // Each read passes here: what was not read whole is a gap from then on.
  const told = (name, read) => { if (read.why) gaps.push({ read: name, why: read.why, ...(read.limit ? { limit: read.limit } : {}) }); return read; };
  const how = (name) => ({ budget, whole: (row) => rowIsWhole(name, row) });
  const pages = async (name, path) => told(name, await pagesOf(dataverse, path, how(name)));
  const row = async (name, path) => told(name, await rowOf(dataverse, path, how(name)));
  // One list over any number of values: whole only when every request of it was.
  const list = async (name, values, one) => {
    const ids = values.every((value) => GUID.test(value));
    const all = { rows: [], complete: true, why: null };
    const answers = [];
    await inTurns(batches(unique(values), ids ? IDS_A_REQUEST : NAMES_A_REQUEST), async (some) => { if (!answers.some((read) => read.why)) answers.push(await pages(name, listPath(name, some, one))); });
    for (const read of answers) { all.rows.push(...read.rows); if (read.why) Object.assign(all, { complete: false, why: read.why }); }
    return all;
  };
  const targets = (kind) => plan.filter((step) => step.kind === kind).map((step) => step.target);
  const named = (kind, member = 'name') => targets(kind).map((target) => target[member]);

  // --- the solution and the app, each by the id the host named
  const facts = { gaps, solution: await list('solution', named('solution', 'uniqueName')) };
  let refusal = solutionRefusal(spec, facts, solutionId);
  if (refusal) return { refusal: { ...refusal, gaps } };
  const app = named('app', 'uniqueName');
  facts.appSaved = await list('appSaved', app, appId);
  facts.appPublished = await list('appPublished', app, appId);
  refusal = appRefusal(facts, { appId, uniqueName: app[0] });
  if (refusal) return { refusal: { ...refusal, gaps } };
  facts.components = await list('components', [solutionId]);

  // --- the app's navigation: what each of its layers names, then those rows; one of its own name only when no layer names any
  facts.links = await list('links', [...facts.appSaved.rows, ...facts.appPublished.rows].map((one) => low(one.appmoduleidunique)));
  const maps = facts.links.rows.map((one) => low(one.objectid));
  facts.sitemaps = maps.length || !facts.links.complete
    ? { saved: await list('sitemapSaved', maps), published: await list('sitemapPublished', maps) }
    : { saved: await list('sitemapNamedSaved', app), published: await list('sitemapNamedPublished', app) };

  // --- the tables, the processes on them, and what else is on them
  const own = targets('table').filter((target) => target.existing !== true).map((target) => target.logical);
  const onTables = ['form', 'view', 'chart', 'businessRules', 'businessProcessFlows'].flatMap((kind) => named(kind, 'entity'));
  facts.tables = await list('tables', [...named('table', 'logical'), ...onTables]);
  const there = new Set(facts.tables.rows.map((one) => low(one.LogicalName)));
  const looked = unique([...own, ...onTables]).filter((table) => there.has(table));
  facts.workflows = await list('workflows', looked);
  // The keys and N:N relationships of each table that would go.
  facts.inside = new Map();
  await inTurns(own.filter((table) => there.has(table)), async (table) => { facts.inside.set(table, await row('inside', insidePath(table))); });
  // Their columns, only to name those that are not the app's: they decide nothing, so a list that cannot be read is no gap, and the answer says so.
  facts.columns = new Map();
  await inTurns(own.filter((table) => there.has(table)), async (table) => { facts.columns.set(table, await pagesOf(dataverse, columnsPath(table), how('columns'))); });
  // Which solutions hold a process flow of the spec, by name: one of somebody's own says that it is not the app's (inventory.js).
  const flowNames = new Set(targets('businessProcessFlows').map((target) => dashboardNameKey(target.name)));
  facts.holders = await list('holders', facts.workflows.rows.filter((one) => one.category === FLOW && one.type === 1 && flowNames.has(dashboardNameKey(one.name))).map((one) => low(one.workflowid)));
  facts.solutionNames = await list('solutionNames', facts.holders.rows.map((one) => low(one._solutionid_value)).filter((id) => id !== low(solutionId)));
  for (const name of ['forms', 'views', 'charts']) facts[name] = await list(name, looked);
  facts.buttons = await list('buttons', own.filter((table) => there.has(table)));
  const summaries = named('aiSummary', 'entityLogicalName').filter((table) => there.has(table));
  facts.summaries = await list('summaries', summaries.map(summaryName));
  facts.models = await list('models', summaries.map(modelName));

  // --- the rest by name
  facts.relationships = await list('relationships', named('relationship', 'schemaName'));
  // The lookup column of one that is on a table which stays is removed from it, so it is asked about like anything else.
  facts.lookups = new Map();
  await inTurns(facts.relationships.rows.filter((one) => one.ReferencingAttribute && !own.includes(low(one.ReferencingEntity))), async (one) => {
    const read = await row('lookup', lookupPath(low(one.ReferencingEntity), low(one.ReferencingAttribute)));
    facts.lookups.set(low(one.MetadataId), read);
  });
  // The views, of any table, that join the link table of an N:N that would go.
  const linkTables = [...facts.relationships.rows, ...[...facts.inside.values()].flatMap((read) => (read.row ? read.row.ManyToManyRelationships : []))].map((one) => low(one.IntersectEntityName));
  facts.linkViews = [await list('linkViewsSaved', linkTables), await list('linkViewsPublished', linkTables)];
  facts.webResources = await list('webResources', named('webResource'));
  facts.dashboards = await list('dashboards', named('dashboard'));
  facts.pinned = await list('pinned', [...named('dashboard', 'dashboardId'), ...named('form', 'formId')].map((id) => low(id).replace(/[{}]/g, '')).filter((id) => GUID.test(id)));
  facts.choices = new Map();
  await inTurns(targets('globalChoice').filter((target) => target.existing !== true), async ({ name }) => { facts.choices.set(name, await row('choice', choicePath(name))); });
  await discoverRoles();

  // --- which apps hold what would be removed, or changed; then what still needs it
  const proven = { covers, provesOrigin };
  const { uses } = decideInventory(plan, spec, facts, proven);
  facts.usage = { ...(await list('usage', uses)), asked: new Set(uses) };
  // The other apps whose layers hold something found here. `appmodulecomponents` keeps the rows of every earlier layer of an app, for good, also once the
  // app is gone, so a row is a user only when an app has that layer now. A layer that no app is answered for is such an old one, or that of an app
  // this account cannot open, and the two look alike: what it holds is then asked about by itself (inventory.js), and the platform's answer about
  // dependents names an app either way. So a read of this that fails is no gap.
  const ours = new Set([...facts.appSaved.rows, ...facts.appPublished.rows].map((one) => low(one.appmoduleidunique)));
  const others = unique(facts.usage.rows.map((one) => low(one._appmoduleidunique_value))).filter((id) => !ours.has(id) && GUID.test(id));
  facts.layerNames = new Map();
  for (const name of ['layersPublished', 'layersSaved']) {
    for (const some of batches(others, IDS_A_REQUEST)) {
      for (const one of (await pagesOf(dataverse, listPath(name, some), how(name))).rows) facts.layerNames.set(low(one.appmoduleidunique), { id: low(one.appmoduleid), name: one.name });
    }
  }
  const { asks } = decideInventory(plan, spec, facts, proven);
  facts.dependents = new Map();
  if (asks.length > budget.left) told('dependents', { why: 'limit', limit: { kind: 'requests', maximum: MAX_REQUESTS, observed: MAX_REQUESTS - budget.left + asks.length } });
  else await inTurns(asks, async ({ id, type }) => { facts.dependents.set(id, await pages('dependents', dependentsPath(id, type))); });

  return { facts, decided: decideInventory(plan, spec, facts, proven) };

  // Roles by name in the business unit of their persona, or the root one; then the apps each is linked to, in both layers.
  async function discoverRoles() {
    const roles = targets('role');
    facts.roles = new Map();
    facts.roleUse = new Map();
    if (roles.length === 0) return;
    facts.caller = await row('caller', CALLER_PATH);
    for (const unit of new Set(roles.map((target) => low(target.businessUnitId).replace(/[{}]/g, '')))) {
      let id = GUID.test(unit) ? unit : null;
      let read = UNKNOWN;
      if (unit === '') {
        const root = await pages('rootUnit', listPath('rootUnit'));
        if (root.complete && root.rows.length === 1) id = low(root.rows[0].businessunitid);
        else read = root.why ? { ...UNKNOWN, why: root.why } : told('rootUnit', { ...UNKNOWN, why: 'ambiguous' });
      }
      if (id !== null) read = await list('roles', roles.filter((target) => low(target.businessUnitId).replace(/[{}]/g, '') === unit).map((target) => target.name), id);
      facts.roles.set(unit, read);
      await inTurns(unique(read.rows.map((one) => low(one.roleid))), async (role) => {
        facts.roleUse.set(role, { saved: await pages('roleUse', roleUsePath('saved', role)), published: await pages('roleUse', roleUsePath('published', role)) });
      });
    }
  }
}

module.exports = { discoverInventory, MAX_REQUESTS, AT_A_TIME };
