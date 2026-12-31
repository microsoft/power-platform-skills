'use strict';
// What a hosted engine's teardown preview (teardown/inventory-discover.js) may send, and how each of its reads is written: the list the reads are
// made from and the rule they are held to are one table, so neither can drift from the other. The rest of a read (its method, origin, headers
// and signature) is judged by read-policy.js, which is handed what this makes. Only the public entry reaches this file (hosted-reads.js).
//
// A read is a whole collection with exactly its columns and a filter of `<column> eq <value>` joined by `or`. A text value must be one the App Spec
// names; an id must be one an answer of this session told of, or the solution the host named. So the session cannot ask for a table, a role or a
// row that the spec has nothing to do with - with one exception, on purpose: `usage` lists which apps hold which components in the whole
// environment, by id, because only that says what another app uses.
// See https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query-data-web-api

const { odataLit } = require('../contract/odata.js');
const { odataGuid } = require('../contract/odata-guid.js');
const { relationshipSchemaName, manyToManySchemaName, canonicalPersonaName } = require('../contract/app-spec.js');
const { appUniqueName } = require('../contract/app-unique-name.js');
const { HOSTED_READ_ROOT, optionsOf } = require('./data-plan-reads.js');

const SAVED = '/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()';
const GUID_TEXT = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const GUID = new RegExp(`^${GUID_TEXT}$`, 'i');

// Solution component types: https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/solutioncomponent
const TYPE = Object.freeze({ table: 1, choice: 9, relationship: 10, role: 20, view: 26, workflow: 29, chart: 59, form: 60, webResource: 61, sitemap: 62, app: 80 });
const HELD_BY_APPS = [TYPE.table, TYPE.view, TYPE.workflow, TYPE.chart, TYPE.form, TYPE.sitemap];

const FORM_COLUMNS = 'formid,name,objecttypecode,type,formactivationstate,isdefault,ismanaged,componentstate';
const SITEMAP_COLUMNS = 'sitemapid,sitemapnameunique,sitemapxml,componentstate';
const APP_COLUMNS = 'appmoduleid,appmoduleidunique,name,uniquename,componentstate';
// Each list: its `path` and `select`; its filter, `fixed`, then `column` compared to values of a `group` of the spec's names or, with `ids`, to ids
// the session was told of; `within`, a column that must have one such id, before them. `tells`: the columns whose ids later reads may name.
const LISTS = Object.freeze({
  solution: { path: 'solutions', select: 'solutionid,uniquename,ismanaged', column: 'uniquename', group: 'solution', tells: [] },
  components: { path: 'solutioncomponents', select: 'objectid,componenttype,rootcomponentbehavior', column: '_solutionid_value', ids: true, tells: [] },
  appSaved: { path: `appmodules${SAVED}`, select: APP_COLUMNS, column: 'uniquename', group: 'app', tells: ['appmoduleid'] },
  appPublished: { path: 'appmodules', select: APP_COLUMNS, column: 'uniquename', group: 'app', tells: ['appmoduleid'] },
  usage: { path: 'appmodulecomponents', select: 'objectid,componenttype,_appmoduleidunique_value', fixed: HELD_BY_APPS.map((type) => `componenttype eq ${type}`).join(' or '), tells: ['_appmoduleidunique_value'] },
  layersSaved: { path: `appmodules${SAVED}`, select: 'appmoduleid,appmoduleidunique,name', column: 'appmoduleidunique', ids: true, tells: [] },
  layersPublished: { path: 'appmodules', select: 'appmoduleid,appmoduleidunique,name', column: 'appmoduleidunique', ids: true, tells: [] },
  sitemapSaved: { path: `sitemaps${SAVED}`, select: SITEMAP_COLUMNS, column: 'sitemapid', ids: true, tells: [] },
  sitemapPublished: { path: 'sitemaps', select: SITEMAP_COLUMNS, column: 'sitemapid', ids: true, tells: [] },
  sitemapNamedSaved: { path: `sitemaps${SAVED}`, select: SITEMAP_COLUMNS, column: 'sitemapnameunique', group: 'app', tells: [] },
  sitemapNamedPublished: { path: 'sitemaps', select: SITEMAP_COLUMNS, column: 'sitemapnameunique', group: 'app', tells: [] },
  tables: { path: 'EntityDefinitions', select: 'MetadataId,LogicalName,IsManaged,IsCustomEntity', column: 'LogicalName', group: 'tables', tells: ['MetadataId'] },
  // No $select: the tables at the ends are properties of the two derived types, which a select on the base type cannot name.
  relationships: { path: 'RelationshipDefinitions', select: null, column: 'SchemaName', group: 'relationships', tells: ['MetadataId'] },
  forms: { path: `systemforms${SAVED}`, select: FORM_COLUMNS, column: 'objecttypecode', group: 'tables', tells: ['formid'] },
  views: { path: `savedqueries${SAVED}`, select: 'savedqueryid,name,returnedtypecode,ismanaged,componentstate', column: 'returnedtypecode', group: 'tables', tells: ['savedqueryid'] },
  charts: { path: `savedqueryvisualizations${SAVED}`, select: 'savedqueryvisualizationid,name,primaryentitytypecode,ismanaged,componentstate', column: 'primaryentitytypecode', group: 'tables', tells: ['savedqueryvisualizationid'] },
  workflows: { path: 'workflows', select: 'workflowid,name,category,type,statecode,primaryentity,uniquename,businessprocesstype,ismanaged,_parentworkflowid_value', fixed: '(type eq 1 or type eq 2)', column: 'primaryentity', group: 'tables', tells: ['workflowid'] },
  dashboards: { path: `systemforms${SAVED}`, select: FORM_COLUMNS, fixed: 'type eq 0', column: 'name', group: 'dashboards', tells: ['formid'] },
  pinned: { path: `systemforms${SAVED}`, select: FORM_COLUMNS, column: 'formid', ids: true, tells: [] },
  webResources: { path: `webresourceset${SAVED}`, select: 'webresourceid,name,ismanaged,componentstate', column: 'name', group: 'webResources', tells: ['webresourceid'] },
  rootUnit: { path: 'businessunits', select: 'businessunitid', fixed: '_parentbusinessunitid_value eq null', tells: ['businessunitid'] },
  roles: { path: 'roles', select: 'roleid,name,description,ismanaged,_createdby_value,_modifiedby_value,_businessunitid_value', within: '_businessunitid_value', column: 'name', group: 'roles', tells: ['roleid'] },
  buttons: { path: 'appactions', select: 'appactionid,contextvalue', column: 'contextvalue', group: 'tables', tells: [] },
  summaries: { path: 'aiskillconfigs', select: 'aiskillconfigid,uniquename', column: 'uniquename', group: 'summaries', tells: [] },
  models: { path: 'msdyn_aimodels', select: 'msdyn_aimodelid,msdyn_name', column: 'msdyn_name', group: 'models', tells: [] },
});
const ROLE_USE_COLUMNS = 'appmoduleid,name';
const CHOICE_COLUMNS = 'MetadataId,Name,IsManaged';
const ROLE_USE = 'appmoduleroles_association/any(x:x/roleid eq ';

const literal = (value, ids) => (ids ? odataGuid(value) : `'${odataLit(value)}'`);
function filterOf({ fixed, within, column, ids }, values, unit) {
  const by = column ? values.map((value) => `${column} eq ${literal(value, ids)}`).join(' or ') : '';
  return [fixed, within && `${within} eq ${odataGuid(unit)}`, by && (fixed || within) ? `(${by})` : by].filter(Boolean).join(' and ');
}

/** The path of a list's first page. `values`: what its column is compared to; `unit`: the id its `within` column must have. */
function listPath(name, values = [], unit = undefined) {
  const list = LISTS[name];
  return `/${list.path}?${list.select ? `$select=${list.select}&` : ''}$filter=${encodeURIComponent(filterOf(list, values, unit))}`;
}
/** The apps a role is linked to, in a layer ('saved' or 'published'). */
const roleUsePath = (layer, id) => `/appmodules${layer === 'saved' ? SAVED : ''}?$select=${ROLE_USE_COLUMNS}&$filter=${encodeURIComponent(`${ROLE_USE}${odataGuid(id)})`)}`;
const choicePath = (name) => `/GlobalOptionSetDefinitions(Name='${encodeURIComponent(odataLit(name))}')?$select=${CHOICE_COLUMNS}`;
const dependentsPath = (id, type) => `/RetrieveDependenciesForDelete(ObjectId=${odataGuid(id)},ComponentType=${type})`;
const CALLER_PATH = '/WhoAmI()';

// The values of `<column> eq <value> or <column> eq <value> ...`, or null for any other text.
function valuesOf(text, { column, ids }) {
  const one = new RegExp(`${column} eq (?:${ids ? `(${GUID_TEXT})` : "'((?:[^']|'')*)'"})(?: or |$)`, 'iy');
  const values = [];
  while (one.lastIndex < text.length) {
    const at = one.lastIndex;
    const match = one.exec(text);
    if (match === null || one.lastIndex === at) return null;
    values.push(ids ? match[1].toLowerCase() : match[1].replace(/''/g, "'"));
    if (one.lastIndex === text.length && / or $/i.test(match[0])) return null;
  }
  return values.length ? values : null;
}

const list = (value) => (Array.isArray(value) ? value.filter((entry) => entry !== null && typeof entry === 'object') : []);
const texts = (values) => new Set(values.filter((value) => typeof value === 'string' && value !== ''));
const lowerOf = (value) => (typeof value === 'string' ? value.toLowerCase() : '');
// The two rows of a table's row summary, as the SDK names them (build/writer/ai-features.js, teardown/apply.js aiSummary).
const summaryName = (table) => `ais_RowSummary_${table}`;
const modelName = (table) => `${table} row summary`;

/**
 * What a preview of `spec` may name, by group, and the ids it may start from. Read off the spec alone, apart from the plan of the steps
 * (teardown/plan.js), which decides what is asked: a name that only one of the two knows is refused, not sent.
 */
function namesIn(spec, solutionId) {
  const [app, solution] = [spec.app ? appUniqueName(spec) : '', spec.solution || {}];
  const tables = texts([...list(spec.entities).map((e) => lowerOf(e.schemaName)), ...['forms', 'views', 'charts', 'businessRules', 'businessProcessFlows'].flatMap((part) => list(spec[part]).map((entry) => lowerOf(entry.entity)))]);
  return {
    names: {
      solution: texts([solution.uniqueName]),
      app: texts([app]),
      tables,
      relationships: texts(list(spec.relationships).map((r) => (r.type === 'ManyToMany' ? manyToManySchemaName : relationshipSchemaName)(r, solution.publisherPrefix))),
      choices: texts(list(spec.globalChoices).map((c) => c.name)),
      dashboards: texts(list(spec.dashboards).map((d) => d.name)),
      webResources: texts([...list(spec.webResources).map((w) => w.name), ...(app ? [`${app}_icon`, `${app}_pagemanifest`] : [])]),
      roles: texts(list(spec.personas).map(canonicalPersonaName)),
      summaries: new Set([...tables].map(summaryName)),
      models: new Set([...tables].map(modelName)),
    },
    ids: [solutionId, ...list(spec.dashboards).map((d) => d.dashboardId), ...list(spec.forms).map((f) => f.formId), ...list(spec.personas).map((p) => p.businessUnitId)].map((id) => String(id).replace(/[{}]/g, '')),
  };
}

/**
 * One session's reads (the shape read-policy.js takes: data-plan-reads.js createDataPlanReads).
 * @param {Record<string, Iterable<string>>} names the spec's names by group (`tables`, `roles`, ...)
 * @param {unknown[]} ids the ids the host and the spec name
 */
function createTeardownInventoryReads(names, ids) {
  const groups = Object.fromEntries(Object.entries(names).map(([group, values]) => [group, new Set(values)]));
  const told = new Set(ids.filter((id) => typeof id === 'string' && GUID.test(id)).map((id) => id.toLowerCase()));
  const layers = new Set(); // the app's own layers, whose navigation may be asked for
  const isTold = (id) => told.has(String(id).toLowerCase());
  const sets = [...new Set(Object.values(LISTS).map((list) => list.path.split('/')[0]).filter((set) => !set.endsWith('Definitions')))];
  // Whether a filter is one of a list's (filterOf), over names and ids of this session.
  const asks = (list, filter) => {
    if (!list.column) return filter === list.fixed;
    let by = filter;
    if (list.fixed || list.within) {
      const head = list.fixed ? [`${list.fixed} and (`] : new RegExp(`^${list.within} eq (${GUID_TEXT}) and \\(`, 'i').exec(filter);
      if (head === null || (list.within && !isTold(head[1])) || !filter.startsWith(head[0]) || !filter.endsWith(')')) return false;
      by = filter.slice(head[0].length, -1);
    }
    const values = valuesOf(by, list);
    return values !== null && values.every((value) => (list.ids ? told.has(value) : groups[list.group] !== undefined && groups[list.group].has(value)));
  };
  // The read a path and query are: { list: its name }, { other: true } for one that tells nothing, or null.
  const readOf = (path, query) => {
    const dependents = /^RetrieveDependenciesForDelete\(ObjectId=([^,()]+),ComponentType=(\d+)\)$/.exec(path);
    if (query === '') return path === CALLER_PATH.slice(1) || (dependents !== null && isTold(dependents[1]) && Object.values(TYPE).includes(Number(dependents[2]))) ? { other: true } : null;
    const options = optionsOf(query);
    if (options === null || ![...options.keys()].every((name) => ['$select', '$filter', '$skiptoken'].includes(name)) || options.get('$skiptoken') === '') return null;
    const choice = /^GlobalOptionSetDefinitions\(Name='(.*)'\)$/.exec(path);
    if (choice !== null) {
      let name = null;
      try { name = decodeURIComponent(choice[1]).replace(/''/g, "'"); } catch { /* not percent-encoded text */ }
      return options.size === 1 && options.get('$select') === CHOICE_COLUMNS && groups.choices !== undefined && groups.choices.has(name) ? { list: 'choice' } : null;
    }
    const [set, ...rest] = path.split('/');
    const canonical = [sets.find((known) => known === set.toLowerCase()) || set, ...rest].join('/');
    const [select, filter = ''] = [options.get('$select'), options.get('$filter')];
    if (select === ROLE_USE_COLUMNS && (canonical === 'appmodules' || canonical === `appmodules${SAVED}`)) return filter.startsWith(ROLE_USE) && filter.endsWith(')') && isTold(filter.slice(ROLE_USE.length, -1)) ? { other: true } : null;
    const name = Object.keys(LISTS).find((key) => LISTS[key].path === canonical && (LISTS[key].select === null ? select === undefined : select === LISTS[key].select) && asks(LISTS[key], filter));
    return name === undefined ? null : { list: name };
  };
  return Object.freeze({
    entitySets: Object.freeze(sets),
    observe(url, answer) {
      const at = url.indexOf(HOSTED_READ_ROOT);
      const [path, query = ''] = at < 0 ? [''] : url.slice(at + HOSTED_READ_ROOT.length).split(/\?(.*)/s);
      const read = readOf(path, query);
      if (!read || !read.list || !answer || answer.status !== 200 || !answer.body || typeof answer.body !== 'object') return;
      const tell = (value) => { if (typeof value === 'string' && GUID.test(value)) told.add(value.toLowerCase()); };
      if (read.list === 'choice') return void tell(answer.body.MetadataId);
      if (!Array.isArray(answer.body.value)) return;
      for (const row of answer.body.value) {
        if (row === null || typeof row !== 'object') continue;
        for (const column of LISTS[read.list].tells) tell(row[column]);
        if (LISTS[read.list].select === APP_COLUMNS && typeof row.appmoduleidunique === 'string') layers.add(row.appmoduleidunique.toLowerCase());
        if (read.list === 'usage' && row.componenttype === TYPE.sitemap && layers.has(String(row._appmoduleidunique_value).toLowerCase())) tell(row.objectid);
        // A process flow keeps its rows in a table of its own, named by the flow, which goes with it.
        if (read.list === 'workflows' && row.category === 4 && typeof row.uniquename === 'string' && row.uniquename && groups.tables) groups.tables.add(row.uniquename.toLowerCase());
      }
    },
    refusal: (root, path, query) => (root === HOSTED_READ_ROOT && readOf(path, query) !== null ? null : `'${path}' is not a read the teardown preview sends`),
  });
}

module.exports = { createTeardownInventoryReads, namesIn, summaryName, modelName, listPath, roleUsePath, choicePath, dependentsPath, CALLER_PATH, TYPE, HELD_BY_APPS, GUID };
