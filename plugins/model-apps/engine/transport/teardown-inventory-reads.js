'use strict';
// What a hosted engine's teardown preview (teardown/inventory-discover.js) may send, and how each of its reads is written: the list the reads are
// made from and the rule they are held to are one table, so neither can drift from the other. The rest of a read (its method, origin, headers
// and signature) is judged by read-policy.js, which is handed what this makes. Only the public entry reaches this file (hosted-reads.js).
//
// A read is a whole collection with exactly its columns and a filter of `<column> eq <value>` joined by `or`. A text value must be one the App Spec
// names; an id must be one an answer of this session told of, or one the host named. So the session cannot ask for a table, a role or a row that the
// spec has nothing to do with, and what other apps hold is asked for by the ids found here, never listed for the environment.
//
// The same table says what a row of each list must carry (`rowIsWhole`): a row that lacks one of the columns it was asked for says less than it seems
// to, so the list counts as not read whole (features/tables/list-pages.js).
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
const TYPE = Object.freeze({ table: 1, choice: 9, relationship: 10, role: 20, view: 26, workflow: 29, chart: 59, form: 60, webResource: 61, sitemap: 62, app: 80, column: 2 });
const FLOW = 4; // workflow.category of a process flow
const HELD_BY_APPS = [TYPE.table, TYPE.view, TYPE.workflow, TYPE.chart, TYPE.form, TYPE.sitemap];

// What a column of a row must be: a `?` lets it be null too. `name` is a text that is not blank.
const id = (value) => typeof value === 'string' && GUID.test(value);
const HOLDS = Object.freeze({ id, text: (value) => typeof value === 'string', name: (value) => typeof value === 'string' && value.trim() !== '', whole: Number.isInteger, yes: (value) => typeof value === 'boolean',
  keys: (value) => Array.isArray(value) && value.every((key) => isRow(key) && HOLDS.name(key.SchemaName) && HOLDS.yes(key.IsManaged)),
  links: (value) => Array.isArray(value) && value.every((one) => isRow(one) && id(one.MetadataId) && HOLDS.yes(one.IsManaged) && ['SchemaName', 'Entity1LogicalName', 'Entity2LogicalName', 'IntersectEntityName'].every((column) => HOLDS.name(one[column]))),
});
const isRow = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const holds = (kind, value) => (kind.endsWith('?') && value === null) || HOLDS[kind.replace('?', '')](value);

const FORM = { formid: 'id', name: 'text', objecttypecode: 'name', type: 'whole', formactivationstate: 'whole', isdefault: 'yes', ismanaged: 'yes', componentstate: 'whole' };
const SITEMAP = { sitemapid: 'id', sitemapnameunique: 'text?', sitemapxml: 'name', componentstate: 'whole' };
const APP = { appmoduleid: 'id', appmoduleidunique: 'id', name: 'text', uniquename: 'name', ismanaged: 'yes', componentstate: 'whole' };
const HELD = { objectid: 'id', componenttype: 'whole', _appmoduleidunique_value: 'id' };
const LAYER = { appmoduleid: 'id', appmoduleidunique: 'id', name: 'text' };
// Each list: its `path`; its `columns`, asked for and held to what each must be; its filter, `fixed`, then `column` compared to values of a `group` of the
// spec's names or, with `ids`, to ids the session was told of; `within` and `beside`, a column that must have one such id: before them, or instead of
// them. `tells`: the columns whose ids later reads may name. `also`: what a row must say beside its columns.
const LISTS = Object.freeze({
  solution: { path: 'solutions', columns: { solutionid: 'id', uniquename: 'name', ismanaged: 'yes' }, column: 'uniquename', group: 'solution', tells: [] },
  components: { path: 'solutioncomponents', columns: { objectid: 'id', componenttype: 'whole', rootcomponentbehavior: 'whole?' }, column: '_solutionid_value', ids: true, tells: [] },
  // Which solutions hold a component, and what they are called.
  holders: { path: 'solutioncomponents', columns: { objectid: 'id', componenttype: 'whole', _solutionid_value: 'id' }, column: 'objectid', ids: true, tells: ['_solutionid_value'] },
  solutionNames: { path: 'solutions', columns: { solutionid: 'id', uniquename: 'name' }, column: 'solutionid', ids: true, tells: [] },
  // By name and by the id the host named, so that an app of either is seen.
  appSaved: { path: `appmodules${SAVED}`, columns: APP, beside: 'appmoduleid', column: 'uniquename', group: 'app', tells: ['appmoduleidunique'] },
  appPublished: { path: 'appmodules', columns: APP, beside: 'appmoduleid', column: 'uniquename', group: 'app', tells: ['appmoduleidunique'] },
  links: { path: 'appmodulecomponents', columns: HELD, fixed: `componenttype eq ${TYPE.sitemap}`, column: '_appmoduleidunique_value', ids: true, tells: ['objectid'] },
  usage: { path: 'appmodulecomponents', columns: HELD, column: 'objectid', ids: true, tells: ['_appmoduleidunique_value'] },
  layersSaved: { path: `appmodules${SAVED}`, columns: LAYER, column: 'appmoduleidunique', ids: true, tells: [] },
  layersPublished: { path: 'appmodules', columns: LAYER, column: 'appmoduleidunique', ids: true, tells: [] },
  sitemapSaved: { path: `sitemaps${SAVED}`, columns: SITEMAP, column: 'sitemapid', ids: true, tells: [] },
  sitemapPublished: { path: 'sitemaps', columns: SITEMAP, column: 'sitemapid', ids: true, tells: [] },
  sitemapNamedSaved: { path: `sitemaps${SAVED}`, columns: SITEMAP, column: 'sitemapnameunique', group: 'app', tells: ['sitemapid'] },
  sitemapNamedPublished: { path: 'sitemaps', columns: SITEMAP, column: 'sitemapnameunique', group: 'app', tells: ['sitemapid'] },
  tables: { path: 'EntityDefinitions', columns: { MetadataId: 'id', LogicalName: 'name', IsManaged: 'yes', IsCustomEntity: 'yes' }, column: 'LogicalName', group: 'tables', tells: ['MetadataId'] },
  // The link tables of N:N relationships, each a table of its own, by the names that a table or relationship of this session gave them (`observe`).
  linkTables: { path: 'EntityDefinitions', columns: { MetadataId: 'id', LogicalName: 'name', IsIntersect: 'yes' }, column: 'LogicalName', group: 'linkTables', tells: ['MetadataId'] },
  // Without $select: the tables at the ends are properties of the two derived types, which a select on the base type cannot name.
  relationships: {
    path: 'RelationshipDefinitions', select: null, columns: { MetadataId: 'id', SchemaName: 'name', IsManaged: 'yes' }, column: 'SchemaName', group: 'relationships', tells: ['MetadataId'],
    also: (row) => (HOLDS.name(row.ReferencedEntity) && HOLDS.name(row.ReferencingEntity) && HOLDS.name(row.ReferencingAttribute)) || (HOLDS.name(row.Entity1LogicalName) && HOLDS.name(row.Entity2LogicalName) && HOLDS.name(row.IntersectEntityName)),
  },
  forms: { path: `systemforms${SAVED}`, columns: FORM, column: 'objecttypecode', group: 'tables', tells: ['formid'] },
  views: { path: `savedqueries${SAVED}`, columns: { savedqueryid: 'id', name: 'text', returnedtypecode: 'name', isdefault: 'yes', ismanaged: 'yes', componentstate: 'whole' }, column: 'returnedtypecode', group: 'tables', tells: ['savedqueryid'] },
  charts: { path: `savedqueryvisualizations${SAVED}`, columns: { savedqueryvisualizationid: 'id', name: 'text', primaryentitytypecode: 'name', ismanaged: 'yes', componentstate: 'whole' }, column: 'primaryentitytypecode', group: 'tables', tells: ['savedqueryvisualizationid'] },
  workflows: {
    path: 'workflows', columns: { workflowid: 'id', name: 'text', category: 'whole', type: 'whole', statecode: 'whole', primaryentity: 'name', uniquename: 'text?', businessprocesstype: 'whole?', ismanaged: 'yes', _parentworkflowid_value: 'id?' },
    fixed: '(type eq 1 or type eq 2)', column: 'primaryentity', group: 'tables', tells: ['workflowid'], also: (row) => row.category !== FLOW || HOLDS.name(row.uniquename),
  },
  dashboards: { path: `systemforms${SAVED}`, columns: FORM, fixed: 'type eq 0', column: 'name', group: 'dashboards', tells: ['formid'] },
  pinned: { path: `systemforms${SAVED}`, columns: FORM, column: 'formid', ids: true, tells: [] },
  webResources: { path: `webresourceset${SAVED}`, columns: { webresourceid: 'id', name: 'name', ismanaged: 'yes', componentstate: 'whole' }, column: 'name', group: 'webResources', tells: ['webresourceid'] },
  rootUnit: { path: 'businessunits', columns: { businessunitid: 'id' }, fixed: '_parentbusinessunitid_value eq null', tells: ['businessunitid'] },
  roles: { path: 'roles', columns: { roleid: 'id', name: 'name', description: 'text?', ismanaged: 'yes', _createdby_value: 'id', _modifiedby_value: 'id', _businessunitid_value: 'id' }, within: '_businessunitid_value', column: 'name', group: 'roles', tells: ['roleid'] },
  buttons: { path: 'appactions', columns: { appactionid: 'id', contextvalue: 'name' }, column: 'contextvalue', group: 'tables', tells: [] },
  summaries: { path: 'aiskillconfigs', columns: { aiskillconfigid: 'id', uniquename: 'name' }, column: 'uniquename', group: 'summaries', tells: [] },
  models: { path: 'msdyn_aimodels', columns: { msdyn_aimodelid: 'id', msdyn_name: 'name' }, column: 'msdyn_name', group: 'models', tells: [] },
});
// The reads that are no list of the table above, by what a row of each must be.
const OTHER_ROWS = Object.freeze({
  roleUse: { appmoduleid: 'id' },
  dependents: { dependentcomponentobjectid: 'id', dependentcomponenttype: 'whole' },
  choice: { MetadataId: 'id', Name: 'name', IsManaged: 'yes' },
  lookup: { MetadataId: 'id', LogicalName: 'name' },
  columns: { MetadataId: 'id', LogicalName: 'name', AttributeType: 'name', AttributeOf: 'text?', IsCustomAttribute: 'yes', IsPrimaryId: 'yes', IsManaged: 'yes' },
  inside: { LogicalName: 'name', Keys: 'keys', ManyToManyRelationships: 'links' },
  caller: { UserId: 'id' },
});
const selectOf = (list) => (list.select === null ? null : Object.keys(list.columns).join(','));
// Whether the lists expanded in a row are whole. A list inside a row is cut and counted in annotations of its own, which stand beside it:
//   { "Keys": [], "Keys@odata.count": 1, "ManyToManyRelationships": [], "ManyToManyRelationships@odata.nextLink": "https://..." }
// One that is not known may say the same in another way.
const LINKS_ONLY = ['odata.context', 'odata.associationLink', 'odata.navigationLink'];
function expandedWhole(row) {
  return Object.keys(row).every((key) => {
    const [list, said] = key.split(/@(.*)/s);
    if (list === '' || said === undefined || !Array.isArray(row[list])) return true;
    if (said === 'odata.count') return row[key] === row[list].length;
    return LINKS_ONLY.includes(said) || (said === 'Microsoft.Dynamics.CRM.morerecords' && row[key] === false);
  });
}
/** Whether a row carries what the read `name` asked for, its own lists whole. */
function rowIsWhole(name, row) {
  const list = LISTS[name];
  if (!isRow(row)) return false;
  if (!expandedWhole(row)) return false;
  return Object.entries(list ? list.columns : OTHER_ROWS[name]).every(([column, kind]) => holds(kind, row[column])) && (!list || !list.also || list.also(row));
}
const ROLE_USE_COLUMNS = 'appmoduleid,name';
const CHOICE_COLUMNS = Object.keys(OTHER_ROWS.choice).join(',');
const LOOKUP_COLUMNS = Object.keys(OTHER_ROWS.lookup).join(',');
const COLUMN_COLUMNS = Object.keys(OTHER_ROWS.columns).join(',');
const INSIDE_EXPAND = 'Keys($select=SchemaName,IsManaged),ManyToManyRelationships($select=SchemaName,IsManaged,Entity1LogicalName,Entity2LogicalName,IntersectEntityName)';
const ROLE_USE = 'appmoduleroles_association/any(x:x/roleid eq ';

const literal = (value, ids) => (ids ? odataGuid(value) : `'${odataLit(value)}'`);
function filterOf({ fixed, within, beside, column, ids }, values, one) {
  const by = column ? values.map((value) => `${column} eq ${literal(value, ids)}`).join(' or ') : '';
  if (beside) return `${beside} eq ${odataGuid(one)} or ${by}`;
  const before = fixed || (within && `${within} eq ${odataGuid(one)}`);
  return before && by ? `${before} and (${by})` : before || by;
}

/** The path of a list's first page. `values`: what its column is compared to; `one`: the id its `within` or `beside` column must have. */
function listPath(name, values = [], one = undefined) {
  const list = LISTS[name];
  const select = selectOf(list);
  return `/${list.path}?${select ? `$select=${select}&` : ''}$filter=${encodeURIComponent(filterOf(list, values, one))}`;
}
/** The apps a role is linked to, in a layer ('saved' or 'published'). */
const roleUsePath = (layer, id) => `/appmodules${layer === 'saved' ? SAVED : ''}?$select=${ROLE_USE_COLUMNS}&$filter=${encodeURIComponent(`${ROLE_USE}${odataGuid(id)})`)}`;
const choicePath = (name) => `/GlobalOptionSetDefinitions(Name='${encodeURIComponent(odataLit(name))}')?$select=${CHOICE_COLUMNS}`;
const dependentsPath = (id, type) => `/RetrieveDependenciesForDelete(ObjectId=${odataGuid(id)},ComponentType=${type})`;
/** The lookup column a relationship put on a table. */
const lookupPath = (table, column) => `/EntityDefinitions(LogicalName='${encodeURIComponent(odataLit(table))}')/Attributes(LogicalName='${encodeURIComponent(odataLit(column))}')?$select=${LOOKUP_COLUMNS}`;
/** A table's alternate keys and N:N relationships. */
const insidePath = (table) => `/EntityDefinitions(LogicalName='${encodeURIComponent(odataLit(table))}')?$select=LogicalName&$expand=${encodeURIComponent(INSIDE_EXPAND)}`;
/** A table's columns. */
const columnsPath = (table) => `/EntityDefinitions(LogicalName='${encodeURIComponent(odataLit(table))}')/Attributes?$select=${COLUMN_COLUMNS}`;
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
function namesIn(spec, { solutionId, appId }) {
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
    ids: [solutionId, appId, ...list(spec.dashboards).map((d) => d.dashboardId), ...list(spec.forms).map((f) => f.formId), ...list(spec.personas).map((p) => p.businessUnitId)].map((id) => String(id).replace(/[{}]/g, '')),
  };
}

/**
 * One session's reads (the shape read-policy.js takes: data-plan-reads.js createDataPlanReads).
 * @param {Record<string, Iterable<string>>} names the spec's names by group (`tables`, `roles`, ...)
 * @param {unknown[]} ids the ids the host and the spec name
 */
function createTeardownInventoryReads(names, ids) {
  const groups = { ...Object.fromEntries(Object.entries(names).map(([group, values]) => [group, new Set(values)])), linkTables: new Set() };
  const told = new Set(ids.filter((id) => typeof id === 'string' && GUID.test(id)).map((id) => id.toLowerCase()));
  const lookups = new Set(); // the lookup columns that relationships of the spec put on tables, as `table|column`
  const isTold = (id) => told.has(String(id).toLowerCase());
  const sets = [...new Set(Object.values(LISTS).map((list) => list.path.split('/')[0]).filter((set) => !set.endsWith('Definitions')))];
  // Whether a filter is one of a list's (filterOf), over names and ids of this session.
  const asks = (list, filter) => {
    if (!list.column) return filter === list.fixed;
    let by = filter;
    if (list.beside) {
      const head = new RegExp(`^${list.beside} eq (${GUID_TEXT}) or `, 'i').exec(filter);
      if (head === null || !isTold(head[1])) return false;
      by = filter.slice(head[0].length);
    } else if (list.fixed || list.within) {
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
    if (options === null || ![...options.keys()].every((name) => ['$select', '$filter', '$skiptoken', ...(path.startsWith('EntityDefinitions(') ? ['$expand'] : [])].includes(name)) || options.get('$skiptoken') === '') return null;
    const choice = /^GlobalOptionSetDefinitions\(Name='(.*)'\)$/.exec(path);
    if (choice !== null) {
      let name = null;
      try { name = decodeURIComponent(choice[1]).replace(/''/g, "'"); } catch { /* not percent-encoded text */ }
      return options.size === 1 && options.get('$select') === CHOICE_COLUMNS && groups.choices !== undefined && groups.choices.has(name) ? { list: 'choice' } : null;
    }
    const lookup = /^EntityDefinitions\(LogicalName='([a-z0-9_]+)'\)\/Attributes\(LogicalName='([a-z0-9_]+)'\)$/.exec(path);
    if (lookup !== null) return options.size === 1 && options.get('$select') === LOOKUP_COLUMNS && lookups.has(`${lookup[1]}|${lookup[2]}`) ? { list: 'lookup' } : null;
    const inside = /^EntityDefinitions\(LogicalName='([a-z0-9_]+)'\)$/.exec(path);
    if (inside !== null) return options.size === 2 && options.get('$select') === 'LogicalName' && options.get('$expand') === INSIDE_EXPAND && groups.tables !== undefined && groups.tables.has(inside[1]) ? { list: 'inside' } : null;
    const columns = /^EntityDefinitions\(LogicalName='([a-z0-9_]+)'\)\/Attributes$/.exec(path);
    if (columns !== null) return options.get('$select') === COLUMN_COLUMNS && !options.has('$filter') && !options.has('$expand') && groups.tables !== undefined && groups.tables.has(columns[1]) ? { other: true } : null;
    const [set, ...rest] = path.split('/');
    const canonical = [sets.find((known) => known === set.toLowerCase()) || set, ...rest].join('/');
    const [select, filter = ''] = [options.get('$select'), options.get('$filter')];
    if (select === ROLE_USE_COLUMNS && (canonical === 'appmodules' || canonical === `appmodules${SAVED}`)) return filter.startsWith(ROLE_USE) && filter.endsWith(')') && isTold(filter.slice(ROLE_USE.length, -1)) ? { other: true } : null;
    const name = Object.keys(LISTS).find((key) => LISTS[key].path === canonical && (selectOf(LISTS[key]) === null ? select === undefined : select === selectOf(LISTS[key])) && asks(LISTS[key], filter));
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
      const tellLink = (one) => { if (isRow(one) && HOLDS.name(one.IntersectEntityName)) groups.linkTables.add(lowerOf(one.IntersectEntityName)); };
      if (read.list === 'choice' || read.list === 'lookup') return void tell(answer.body.MetadataId);
      if (read.list === 'inside') return void list(answer.body.ManyToManyRelationships).forEach(tellLink);
      if (!Array.isArray(answer.body.value)) return;
      for (const row of answer.body.value) {
        if (row === null || typeof row !== 'object') continue;
        for (const column of LISTS[read.list].tells) tell(row[column]);
        if (read.list === 'relationships') tellLink(row);
        if (read.list === 'relationships' && typeof row.ReferencingEntity === 'string' && typeof row.ReferencingAttribute === 'string') lookups.add(`${row.ReferencingEntity.toLowerCase()}|${row.ReferencingAttribute.toLowerCase()}`);
      }
    },
    refusal: (root, path, query) => (root === HOSTED_READ_ROOT && readOf(path, query) !== null ? null : `'${path}' is not a read the teardown preview sends`),
  });
}

module.exports = {
  createTeardownInventoryReads, namesIn, rowIsWhole, READS: Object.freeze([...Object.keys(LISTS), ...Object.keys(OTHER_ROWS)]), summaryName, modelName,
  listPath, roleUsePath, choicePath, lookupPath, insidePath, columnsPath, dependentsPath, CALLER_PATH, TYPE, FLOW, HELD_BY_APPS, GUID,
};
