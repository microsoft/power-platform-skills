'use strict';
// A fake Dataverse for the hosted teardown preview's tests (engine/teardown/inventory-discover.js): one app with its solution, in lists of rows a test
// changes, answered to the filters it is sent as the service answers them (`eq`, `and`, `or`, any letter case of text). `spec` is what the app was
// built from; `org.lists` what the environment holds; `org.dependents` who still needs what, by component id.

const ORIGIN = 'https://contoso.crm.dynamics.com';
const ROOT = `${ORIGIN}/api/data/v9.0/`;
const SAVED = '/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()';
const MARKER = require('../../../../../../plugins/model-apps/engine/contract/app-spec.js').SDK_ROLE_MARKER;
const ME = '00000000-0000-4000-9000-000000000001';
const ROOT_UNIT = '00000000-0000-4000-9000-000000000002';
const XML = '<SiteMap><Area Id="a"><Group Id="g"><SubArea Id="s" Entity="contoso_ticket"/></Group></Area></SiteMap>';

// A filter as a function of a row: `eq` over text (any case), numbers, ids and null, with `and`, `or` and brackets; and the one role association.
function matcher(filter) {
  const link = /^appmoduleroles_association\/any\(x:x\/roleid eq ([0-9a-f-]+)\)$/.exec(filter);
  if (link) return (row) => (row.roles || []).includes(link[1]);
  // `contains(<column>,'<text>') or ...`: any letter case.
  if (filter.startsWith('contains(')) { const parts = [...filter.matchAll(/contains\((\w+),'((?:[^']|'')*)'\)/g)]; return (row) => parts.some(([, column, text]) => String(row[column] || '').toLowerCase().includes(text.toLowerCase())); }
  const tokens = filter.match(/'(?:[^']|'')*'|[()]|[^\s()]+/g);
  let at = 0;
  const value = (text) => (text.startsWith("'") ? text.slice(1, -1).replace(/''/g, "'").toLowerCase() : text === 'null' ? null : /^\d+$/.test(text) ? Number(text) : text.toLowerCase());
  const of = (cell) => (typeof cell === 'string' ? cell.toLowerCase() : cell === undefined ? null : cell);
  const one = () => {
    if (tokens[at] === '(') { at += 1; const inner = either(); at += 1; return inner; }
    const [column, , text] = tokens.slice(at, at + 3);
    at += 3;
    return (row) => of(row[column]) === value(text);
  };
  const both = () => { const parts = [one()]; while (tokens[at] === 'and') { at += 1; parts.push(one()); } return (row) => parts.every((part) => part(row)); };
  const either = () => { const parts = [both()]; while (tokens[at] === 'or') { at += 1; parts.push(both()); } return (row) => parts.some((part) => part(row)); };
  return either();
}

// Which list a set is, in each layer. A set asked for in one layer alone has one list.
const LISTS = Object.freeze({
  solutions: 'solutions', solutioncomponents: 'components', [`appmodules${SAVED}`]: 'apps', appmodules: 'publishedApps', appmodulecomponents: 'usage',
  [`sitemaps${SAVED}`]: 'sitemaps', sitemaps: 'publishedSitemaps', EntityDefinitions: 'tables', RelationshipDefinitions: 'relationships', [`systemforms${SAVED}`]: 'forms',
  [`savedqueries${SAVED}`]: 'views', savedqueries: 'publishedViews', [`savedqueryvisualizations${SAVED}`]: 'charts', workflows: 'workflows', [`webresourceset${SAVED}`]: 'webResources',
  businessunits: 'units', roles: 'roles', appactions: 'buttons', aiskillconfigs: 'summaries', msdyn_aimodels: 'models',
});

/**
 * @param {{ tables?: number, forms?: number, views?: number, charts?: number, choices?: number, webResources?: number, roles?: number, dashboards?: number,
 *   otherApps?: number, componentsOfOthers?: number }} size how much the app has, over the tables in turn, and how many other apps there are
 */
function teardownOrg(size = {}) {
  const { tables = 2, forms = 2, views = 1, charts = 1, choices = 1, webResources = 1, roles = 1, dashboards = 1, rules = 1, otherApps = 1, componentsOfOthers = 3 } = size;
  let next = 100;
  const id = () => { next += 1; return `00000000-0000-4000-8000-${String(next).padStart(12, '0')}`; };
  const org = { lists: Object.fromEntries(Object.values(LISTS).map((name) => [name, []])), choices: new Map(), columns: new Map(), keys: new Map(), dependents: new Map(), ids: {}, root: ROOT };
  const { lists, ids } = org;
  lists.attributes = [];
  org.columnOn = (table, LogicalName, more = {}) => { const made = id(); lists.attributes.push({ table, MetadataId: made, LogicalName, AttributeType: 'String', AttributeOf: null, IsCustomAttribute: true, IsPrimaryId: false, IsManaged: false, ...more }); return made; };
  let stamp = 0;
  const row = (list, value) => { stamp += 1; const made = { '@odata.etag': `W/"${stamp}"`, ...value }; list.push(made); return made; };
  const part = (type, objectid) => lists.components.push({ objectid, componenttype: type, rootcomponentbehavior: 0, _solutionid_value: ids.solution });
  const uses = (layer, type, objectid) => lists.usage.push({ objectid, componenttype: type, _appmoduleidunique_value: layer });
  const times = (n, make) => Array.from({ length: n }, (_, at) => make(at));

  ids.solution = id();
  row(lists.solutions, { solutionid: ids.solution, uniquename: 'SupportDesk', ismanaged: false });
  Object.assign(ids, { app: id(), layer: id(), sitemap: id() });
  const app = { appmoduleid: ids.app, appmoduleidunique: ids.layer, name: 'Support desk', uniquename: 'contoso_supportdesk', ismanaged: false, componentstate: 0, roles: [] };
  row(lists.apps, app);
  row(lists.publishedApps, app);
  part(80, ids.app);
  uses(ids.layer, 62, ids.sitemap);
  for (const list of [lists.sitemaps, lists.publishedSitemaps]) row(list, { sitemapid: ids.sitemap, sitemapnameunique: 'contoso_supportdesk', sitemapxml: XML, componentstate: 0 });

  const names = times(tables, (at) => ['contoso_ticket', 'contoso_customer'][at] || `contoso_table${at}`);
  const onTable = (at) => names[at % names.length];
  ids.tables = Object.fromEntries(names.map((logical) => {
    const table = id();
    row(lists.tables, { MetadataId: table, LogicalName: logical, IsManaged: false, IsCustomEntity: true });
    part(1, table);
    uses(ids.layer, 1, table);
    return [logical, table];
  }));
  const spec = {
    solution: { uniqueName: 'SupportDesk', displayName: 'Support desk', publisherPrefix: 'contoso' },
    app: { name: 'Support desk', uniqueName: 'contoso_supportdesk' },
    entities: names.map((schemaName) => ({ schemaName, displayName: schemaName, pluralName: `${schemaName}s`, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [{ schemaName: 'contoso_state', displayName: 'State', type: 'Choice', options: ['Open', 'Closed'] }] })),
    relationships: [], globalChoices: [], webResources: [], forms: [], views: [], charts: [], personas: [], dashboards: [], businessRules: [],
  };
  const child = (list, part_, type, idColumn, table, value) => { const made = id(); row(list, { [idColumn]: made, [table]: undefined, ismanaged: false, componentstate: 0, ...value }); uses(ids.layer, type, made); return made; };
  const formOn = (table, name, more = {}) => child(lists.forms, 'form', 60, 'formid', 'objecttypecode', { name, objecttypecode: table, type: 2, formactivationstate: 1, isdefault: false, ...more });
  const viewOn = (table, name, more = {}) => child(lists.views, 'view', 26, 'savedqueryid', 'returnedtypecode', { name, returnedtypecode: table, isdefault: false, ...more });
  org.formOn = formOn;
  org.viewOn = viewOn;
  ids.forms = times(forms, (at) => { const name = `Form ${at}`; spec.forms.push({ entity: onTable(at), name, formType: 'Main' }); return formOn(onTable(at), name); });
  ids.views = times(views, (at) => { const name = `View ${at}`; spec.views.push({ entity: onTable(at), name, columns: ['contoso_name'] }); return viewOn(onTable(at), name); });
  ids.charts = times(charts, (at) => {
    const name = `Chart ${at}`;
    spec.charts.push({ entity: onTable(at), name, chartType: 'Column', groupBy: 'contoso_state' });
    return child(lists.charts, 'chart', 59, 'savedqueryvisualizationid', 'primaryentitytypecode', { name, primaryentitytypecode: onTable(at) });
  });
  if (tables > 1) {
    spec.relationships.push(...times(tables - 1, (at) => ({ type: 'OneToMany', referenced: names[at + 1], referencing: names[at], lookupSchemaName: `contoso_Parent${at}`, lookupDisplayName: 'Parent' })));
    const { relationshipSchemaName } = require('../../../../../../plugins/model-apps/engine/contract/app-spec.js');
    ids.relationships = spec.relationships.map((relationship) => {
      const made = id();
      lists.relationships.push({ MetadataId: made, SchemaName: relationshipSchemaName(relationship, 'contoso'), IsManaged: false, ReferencedEntity: relationship.referenced, ReferencingEntity: relationship.referencing, ReferencingAttribute: relationship.lookupSchemaName.toLowerCase() });
      return made;
    });
  }
  for (const logical of names) {
    org.columnOn(logical, `${logical}id`, { AttributeType: 'Uniqueidentifier', IsPrimaryId: true });
    for (const name of ['contoso_name', 'contoso_state']) org.columnOn(logical, name);
  }
  for (const one of lists.relationships) org.columnOn(one.ReferencingEntity, one.ReferencingAttribute.toLowerCase(), { AttributeType: 'Lookup' });
  ids.choices = times(choices, (at) => { const [name, made] = [`contoso_choice${at}`, id()]; spec.globalChoices.push({ name, displayName: name, options: [{ value: 100000000, label: 'One' }] }); org.choices.set(name, { MetadataId: made, Name: name, IsManaged: false }); part(9, made); return made; });
  ids.webResources = times(webResources, (at) => { const [name, made] = [`contoso_icon${at}.svg`, id()]; spec.webResources.push({ name, displayName: name, type: 'svg', content: '<svg/>' }); row(lists.webResources, { webresourceid: made, name, ismanaged: false, componentstate: 0 }); part(61, made); return made; });
  row(lists.units, { businessunitid: ROOT_UNIT, _parentbusinessunitid_value: null });
  ids.roles = times(roles, (at) => {
    const [name, made] = [`Agent ${at}`, id()];
    spec.personas.push({ persona: name, jobs: [{ name: 'Answer tickets', privileges: [{ entity: names[0], access: ['read'], scope: 'organization' }] }] });
    row(lists.roles, { roleid: made, name, description: MARKER, ismanaged: false, _createdby_value: ME, _modifiedby_value: ME, _businessunitid_value: ROOT_UNIT });
    part(20, made);
    for (const list of [lists.apps, lists.publishedApps]) list[0].roles.push(made);
    return made;
  });
  ids.dashboards = times(dashboards, (at) => {
    const [name, made] = [`Dashboard ${at}`, id()];
    spec.dashboards.push({ name, tiles: [{ type: 'list', entity: names[0], view: 'View 0' }] });
    row(lists.forms, { formid: made, name, objecttypecode: 'none', type: 0, formactivationstate: 1, isdefault: false, ismanaged: false, componentstate: 0 });
    part(60, made);
    uses(ids.layer, 60, made);
    return made;
  });
  ids.rules = times(rules, (at) => {
    const [name, made, copy] = [`Rule ${at}`, id(), id()];
    spec.businessRules.push({ entity: onTable(at), name, conditions: [{ field: 'contoso_name', operator: 'ContainsData' }], actions: [{ type: 'SetBusinessRequired', field: 'contoso_name', required: true }] });
    const rule = { name, category: 2, primaryentity: onTable(at), uniquename: null, businessprocesstype: null, ismanaged: false };
    row(lists.workflows, { ...rule, workflowid: made, type: 1, statecode: 1, _parentworkflowid_value: null });
    row(lists.workflows, { ...rule, workflowid: copy, type: 2, statecode: 1, _parentworkflowid_value: made });
    return { id: made, copy };
  });
  // The rest of the environment: other apps, each with its own components.
  org.addApp = (name, components = []) => {
    const [other, layer] = [id(), id()];
    const value = { appmoduleid: other, appmoduleidunique: layer, name, uniquename: `contoso_${name.toLowerCase().replace(/\W/g, '')}`, ismanaged: false, componentstate: 0, roles: [] };
    row(lists.apps, value);
    row(lists.publishedApps, value);
    for (const [type, objectid] of components) uses(layer, type, objectid);
    return { id: other, layer };
  };
  for (let at = 0; at < otherApps; at += 1) org.addApp(`Other ${at}`, times(componentsOfOthers, () => [26, id()]));
  // An N:N between two tables: the relationship, and the link table that holds its rows, which is a table like another one (live-verified).
  org.linkOf = (name, one, other, IsManaged = false) => {
    const [relationship, link] = [id(), id()];
    lists.relationships.push({ MetadataId: relationship, SchemaName: name, IntersectEntityName: name, IsManaged, Entity1LogicalName: one, Entity2LogicalName: other });
    lists.tables.push({ MetadataId: link, LogicalName: name, IsManaged, IsCustomEntity: true, IsIntersect: true });
    return { relationship, link };
  };
  org.id = id;
  org.row = row;
  org.part = part;

  /** The answer to a GET, as { status, body }. `pageSize`: how many rows a page of a list holds. */
  org.answer = (url, { pageSize = 5000 } = {}) => {
    const at = url.slice(ROOT.length);
    const [path, query = ''] = at.split(/\?(.*)/s);
    const lookup = /^EntityDefinitions\(LogicalName='(\w+)'\)\/Attributes\(LogicalName='(\w+)'\)$/.exec(path);
    if (lookup) return org.columns.has(`${lookup[1]}.${lookup[2]}`) ? { status: 200, body: { MetadataId: org.columns.get(`${lookup[1]}.${lookup[2]}`), LogicalName: lookup[2] } } : { status: 404, body: { error: { code: '0x0', message: 'not found' } } };
    const columns = /^EntityDefinitions\(LogicalName='(\w+)'\)\/Attributes$/.exec(path);
    if (columns) return { status: 200, body: { value: org.lists.attributes.filter((one) => one.table === columns[1]).map(({ table, ...one }) => one) } };
    const inside = /^EntityDefinitions\(LogicalName='(\w+)'\)$/.exec(path);
    if (inside) {
      const links = org.lists.relationships.filter((one) => one.IntersectEntityName && [one.Entity1LogicalName, one.Entity2LogicalName].includes(inside[1]));
      return { status: 200, body: { LogicalName: inside[1], Keys: (org.keys.get(inside[1]) || []).map((SchemaName) => ({ SchemaName, IsManaged: false })), ManyToManyRelationships: links } };
    }
    if (path === 'WhoAmI()') return { status: 200, body: { UserId: ME } };
    const dependents = /^RetrieveDependenciesForDelete\(ObjectId=([^,]+),/.exec(path);
    if (dependents) return { status: 200, body: { value: (org.dependents.get(dependents[1]) || []).map(([type, objectid, parent = null]) => ({ dependentcomponentobjectid: objectid, dependentcomponenttype: type, dependentcomponentparentid: parent })) } };
    const choice = /^GlobalOptionSetDefinitions\(Name='(.*)'\)$/.exec(path);
    if (choice) return org.choices.has(decodeURIComponent(choice[1])) ? { status: 200, body: org.choices.get(decodeURIComponent(choice[1])) } : { status: 404, body: { error: { code: '0x80048403', message: 'not found' } } };
    if (!Object.prototype.hasOwnProperty.call(LISTS, path)) throw new Error(`the fake environment has no ${path}`);
    const options = Object.fromEntries(query.split('&').map((text) => [text.slice(0, text.indexOf('=')), decodeURIComponent(text.slice(text.indexOf('=') + 1))]));
    const rows = org.lists[LISTS[path]].filter(matcher(options.$filter));
    const from = Number(options.$skiptoken || 0);
    const more = rows.length > from + pageSize ? { '@odata.nextLink': `${url.replace(/&\$skiptoken=\d+$/, '')}&$skiptoken=${from + pageSize}` } : {};
    return { status: 200, body: { value: rows.slice(from, from + pageSize), ...more } };
  };
  return { spec, org };
}

module.exports = { teardownOrg, ORIGIN, ROOT, SAVED, ME };
