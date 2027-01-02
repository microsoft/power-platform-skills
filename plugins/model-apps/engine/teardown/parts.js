'use strict';
// The parts of an app that carry something only this app's own delete may take away - its app, tables, relationships on tables that stay, process flows, and what
// uses one of its tables from outside it - by exact id, each with what goes along with it and who uses it. Read only. ownership.js decides over them.
//
// A table that is not in the spec is never a part, whatever holds it: an app can contain a table of another team (Dataverse added it once when two tables had one
// collection name). It is not read, not offered and not deleted.
//
// What one table costs: its definition (with its own columns and relationships) and its users; what it has on it is read once for all tables.
const { odataFilterLiteral } = require('../contract/odata.js');
const { odataGuid } = require('../contract/odata-guid.js');
const { FORM_TYPE_CODE } = require('../contract/app-spec.js');
const { answerTo, Unread, rowsOf, definitionOf, usersOf, low, isId, isYesNo } = require('./reads.js');

const SAVED = '/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()';

// solutioncomponent.componenttype: https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/solutioncomponent
// A command button and a column visualization have numbers of their own in every environment, so they are told by their ids.
const TYPE = Object.freeze({ table: 1, column: 2, relationship: 10, view: 26, process: 29, chart: 59, form: 60, navigation: 62, app: 80 });
const RULE = 2; // workflow.category
const AT_ONCE = 15; // names or ids in one filter
const PRODUCT = 'is part of an installed product here (its solution is managed)';

const COLUMNS = 'Attributes($select=LogicalName,SchemaName,AttributeOf,IsPrimaryId;$filter=IsCustomAttribute eq true)';
const LOOKUPS = 'ManyToOneRelationships($select=MetadataId,SchemaName,ReferencedEntity,ReferencingAttribute,IsCustomRelationship)';
const LINKS = 'ManyToManyRelationships($select=MetadataId,SchemaName,IntersectEntityName)';

// What is on a table, by kind: where it is read, its id, and the column that names its table.
const ON_A_TABLE = Object.freeze([
  { kind: 'view', set: `savedqueries${SAVED}`, id: 'savedqueryid', of: 'returnedtypecode', more: ['createdon', 'canbedeleted'] },
  { kind: 'form', set: `systemforms${SAVED}`, id: 'formid', of: 'objecttypecode', more: ['type'] },
  { kind: 'chart', set: `savedqueryvisualizations${SAVED}`, id: 'savedqueryvisualizationid', of: 'primaryentitytypecode', more: [] },
  { kind: 'rule', set: 'workflows', id: 'workflowid', of: 'primaryentity', more: [], and: ` and category eq ${RULE} and (type eq 1 or type eq 2)` }, // a definition, and the copy the platform activates
]);

/**
 * @param {{ plan: ReadonlyArray<object>, client: object, settled: Function, apps: Map<string, { createdOn: unknown }>, flows: Map<object, object[]>, appName: string, relationshipOf: Function }} of
 *   `apps` and `flows`: what preflight.js read of the app and of each process flow step; `settled`: asks again while answers disagree
 * @returns {Promise<{ refusal: { step, message } } | { parts: object[], tables: Map<string, object>, gone: Set<string>, strangers: Map<string, object> }>}
 *   a part as closure.js takes it, with { step, createdOn, name }; `tables` the own tables that are there: { step, id, createdOn, on: what is on it }; `strangers` the
 *   users that are no part of this app, by id: { kind, name, table, app }
 */
async function partsOf({ plan, client, settled, apps, flows, appName, relationshipOf }) {
  const parts = [];
  const tables = new Map();
  const gone = new Set();
  const part = (one) => { parts.push({ users: [], along: new Set(), on: [], ...one }); return parts[parts.length - 1]; };

  for (const [id, { createdOn }] of apps) part({ kind: 'app', id, createdOn, name: appName, step: plan.find((step) => step.kind === 'app') });

  for (const step of plan.filter((one) => one.kind === 'table' && !one.target.existing)) {
    const table = step.target.logical;
    const row = await settled(() => definitionOf(client, table, ['MetadataId', 'CreatedOn', 'IsCustomEntity', 'IsManaged'], [COLUMNS, LOOKUPS, LINKS].join(',')));
    if (row === null) { gone.add(table); continue; }
    if (!isYesNo(row.IsCustomEntity) || !isYesNo(row.IsManaged) || !isId(row.MetadataId)) throw new Unread(`table ${table}`, 'the answer does not say whether it is custom and managed');
    if (!row.IsCustomEntity) continue; // a table of the platform: its own step leaves it
    if (row.IsManaged) return { refusal: { step, message: `Table ${step.target.schemaName} ${PRODUCT}. A teardown removes what a build made, not an installed product. Nothing was deleted.` } };
    const one = part({ kind: 'table', id: low(row.MetadataId), createdOn: row.CreatedOn, name: step.target.schemaName, step, table });
    tables.set(table, { step, part: one, columns: whole(row, 'Attributes', table), lookups: whole(row, 'ManyToOneRelationships', table), links: whole(row, 'ManyToManyRelationships', table), on: [] });
  }

  for (const [step, rows] of flows) {
    for (const { id, table, createdOn, hasTable } of rows) {
      const primary = low(step.target.entity);
      const one = part({ kind: 'flow', id, createdOn, name: step.target.name, step, table: primary, on: tables.has(primary) ? [tables.get(primary).part.id] : [] });
      const row = hasTable ? await settled(() => definitionOf(client, table, ['MetadataId'], LOOKUPS)) : null;
      if (row === null) continue;
      if (!isId(row.MetadataId)) throw new Unread(`table ${table}`, 'the answer does not say its id');
      for (const made of [row, ...whole(row, 'ManyToOneRelationships', table)]) one.along.add(low(made.MetadataId));
      one.ownTable = table;
      one.users.push(...await usersOf(client, low(row.MetadataId), TYPE.table, `the table of process flow "${step.target.name}"`));
    }
  }

  for (const { part: one, lookups, links } of tables.values()) {
    for (const { MetadataId } of [...lookups, ...links]) one.along.add(low(MetadataId));
    one.users.push(...await usersOf(client, one.id, TYPE.table, `table ${one.name}`));
  }
  // A view or a chart that only joins the link table of an N:N is in no other answer (measured): the link table is asked itself.
  const linkTables = new Map();
  for (const own of tables.values()) for (const link of own.links) linkTables.set(low(link.IntersectEntityName), [...(linkTables.get(low(link.IntersectEntityName)) || []), own.part]);
  for (const [table, ends] of linkTables) {
    const row = await settled(() => definitionOf(client, table, ['MetadataId']));
    if (row === null) continue;
    const users = await usersOf(client, low(row.MetadataId), TYPE.table, `link table ${table}`);
    for (const one of ends) { one.along.add(low(row.MetadataId)); one.users.push(...users); }
  }

  const onThem = new Map([...[...tables].map(([table, own]) => [table, own.part]), ...parts.filter((one) => one.ownTable).map((one) => [one.ownTable, one])]);
  // A business rule that the spec does not name keeps its table: it is somebody's, so it is not deleted first, and the SDK deletes no table with a rule on it, as a copy the platform
  // made of the rule can then never be deleted.
  const ruleNames = new Map([...tables].map(([table]) => [table, new Set(plan.filter((step) => step.kind === 'businessRules' && low(step.target.entity) === table).map((step) => step.target.name))]));
  const rules = new Map();
  for (const { kind, set, id, of, more, and = '' } of onThem.size ? ON_A_TABLE : []) {
    for (const names of chunks([...onThem.keys()])) {
      const rows = await rowsOf(client, `/${set}?$select=${[id, 'name', of, ...more].join(',')}&$filter=(${names.map((name) => `${of} eq ${odataFilterLiteral(name)}`).join(' or ')})${and}`, `the ${kind}s of ${names.join(', ')}`, (row) => isId(row[id]) && onThem.has(low(row[of])));
      for (const row of rows) {
        const own = tables.get(low(row[of]));
        const one = onThem.get(low(row[of]));
        if (own && kind === 'rule') {
          if (ruleNames.get(low(row[of])).has(row.name)) continue;
          rules.set(low(row[id]), { kind, name: row.name, table: low(row[of]) });
          one.users.push({ type: TYPE.process, id: low(row[id]), parent: '' });
          continue;
        }
        if (own && !one.along.has(low(row[id]))) own.on.push({ kind, id: low(row[id]), name: row.name, type: row.type, row });
        one.along.add(low(row[id]));
      }
    }
  }

  for (const step of plan.filter((one) => one.kind === 'relationship' && !one.target.existing)) {
    const { rel, ends } = relationshipOf(step.target.schemaName);
    if (!rel) continue;
    // One that goes with its table - the one that has the lookup, or either end of an N:N - needs no proof of its own.
    const holders = rel.type === 'ManyToMany' ? ends : [ends[1]];
    if (holders.some((table) => tables.has(table) || gone.has(table))) continue;
    const found = rel.type === 'ManyToMany' ? await linkOf(client, step.target.schemaName, settled) : await lookupOf(client, step.target.schemaName);
    if (found) part({ ...found, step, name: step.target.schemaName, on: [] });
  }

  const strangers = await namesOf(client, parts, { appName, plan, known: rules });
  return { parts, tables, gone, strangers };
}

const chunks = (list) => Array.from({ length: Math.ceil(list.length / AT_ONCE) }, (_, i) => list.slice(i * AT_ONCE, (i + 1) * AT_ONCE));

// A collection that came inside a definition, whole or Unread: a list cut short has a link beside it (`Attributes@odata.nextLink`).
function whole(row, name, table) {
  if (!Array.isArray(row[name]) || row[`${name}@odata.nextLink`] !== undefined) throw new Unread(`table ${table}`, `the answer does not hold all of its ${name}`);
  return row[name];
}

// A 1:N whose lookup is on a table that stays: { kind, id, createdOn: the lookup's, users, table, column }. Its own answer names the forms and views that show the lookup.
async function lookupOf(client, schemaName) {
  const what = `relationship ${schemaName}`;
  const [rel] = await rowsOf(client, `/RelationshipDefinitions/Microsoft.Dynamics.CRM.OneToManyRelationshipMetadata?$select=MetadataId,ReferencingEntity,ReferencingAttribute,IsManaged&$filter=SchemaName eq ${odataFilterLiteral(schemaName, { metadata: true })}`, what, (row) => isId(row.MetadataId) && isYesNo(row.IsManaged));
  if (!rel) return null;
  const [table, column] = [low(rel.ReferencingEntity), low(rel.ReferencingAttribute)];
  const answer = await answerTo(client, `/EntityDefinitions(LogicalName='${table}')/Attributes(LogicalName='${column}')?$select=MetadataId,CreatedOn`, `column ${table}.${column}`);
  if (answer.status !== 200 || !isId(answer.body && answer.body.MetadataId)) throw new Unread(`column ${table}.${column}`, `HTTP ${answer.status}`);
  return { kind: 'lookup', id: low(rel.MetadataId), createdOn: answer.body.CreatedOn, managed: rel.IsManaged, table, column, along: new Set([low(answer.body.MetadataId)]), users: await usersOf(client, low(rel.MetadataId), TYPE.relationship, what) };
}

// An N:N between two tables that stay, made when its link table was.
async function linkOf(client, schemaName, settled) {
  const what = `relationship ${schemaName}`;
  const [rel] = await rowsOf(client, `/RelationshipDefinitions/Microsoft.Dynamics.CRM.ManyToManyRelationshipMetadata?$select=MetadataId,IntersectEntityName,IsManaged&$filter=SchemaName eq ${odataFilterLiteral(schemaName, { metadata: true })}`, what, (row) => isId(row.MetadataId) && isYesNo(row.IsManaged));
  if (!rel) return null;
  const row = await settled(() => definitionOf(client, low(rel.IntersectEntityName), ['MetadataId', 'CreatedOn']));
  if (row === null) return null;
  const users = [...await usersOf(client, low(rel.MetadataId), TYPE.relationship, what), ...await usersOf(client, low(row.MetadataId), TYPE.table, `link table ${low(rel.IntersectEntityName)}`)];
  return { kind: 'many-to-many', id: low(rel.MetadataId), createdOn: row.CreatedOn, managed: rel.IsManaged, along: new Set([low(row.MetadataId)]), users };
}

// How a user of a part is read by its id, by what it can be.
const READ_BY = Object.freeze([
  { kind: 'form', type: TYPE.form, set: `systemforms${SAVED}`, id: 'formid', more: ['name', 'objecttypecode', 'type'] },
  { kind: 'view', type: TYPE.view, set: `savedqueries${SAVED}`, id: 'savedqueryid', more: ['name', 'returnedtypecode', 'canbedeleted', 'ismanaged'] },
  { kind: 'chart', type: TYPE.chart, set: `savedqueryvisualizations${SAVED}`, id: 'savedqueryvisualizationid', more: ['name', 'primaryentitytypecode'] },
  { kind: 'process', type: TYPE.process, set: 'workflows', id: 'workflowid', more: ['name', 'category', 'primaryentity'] },
  { kind: 'app', type: TYPE.app, set: `appmodules${SAVED}`, id: 'appmoduleid', more: ['name', 'uniquename'] },
  { kind: 'navigation', type: TYPE.navigation, set: `sitemaps${SAVED}`, id: 'sitemapid', more: ['sitemapname', 'sitemapnameunique', 'componentstate', 'modifiedon', '_modifiedby_value'] },
  { kind: 'button', type: null, set: 'appactions', id: 'appactionid', more: ['name', 'buttonlabeltext', 'contextvalue'] },
  { kind: 'visualization', type: null, set: 'controlconfigurations', id: 'controlconfigurationid', more: ['uniquename', 'entitylogicalname'] },
]);

// Reads what each user is that is no part yet and goes along with none, and sorts it: the app's own navigation goes with the app; a form, view, chart, dashboard,
// command button or column visualization that the spec names becomes a part itself (whether it is this app's is for the record or the maker to say), with its own users;
// a view that came with the table that holds a lookup is no user of it, as the run takes the lookup out of it (stock-view-lookup.js). The rest are strangers, by name.
async function namesOf(client, parts, { appName, plan, known }) {
  const strangers = new Map(known);
  const isKnown = (user) => strangers.has(user.id) || parts.some((one) => one.id === user.id || one.along.has(user.id) || (user.type === TYPE.column && one.id === user.parent));
  for (;;) {
    const open = new Map(parts.flatMap((one) => one.users).filter((user) => !isKnown(user)).map((user) => [user.id, user]));
    if (open.size === 0) return strangers;
    for (const reader of READ_BY) {
      const ids = [...open.values()].filter((user) => !isKnown(user) && (reader.type === null ? !Object.values(TYPE).includes(user.type) : user.type === reader.type)).map((user) => user.id);
      for (const some of chunks(ids)) {
        const what = `what uses the app's parts (${reader.kind})`;
        const rows = await rowsOf(client, `/${reader.set}?$select=${[reader.id, ...reader.more].join(',')}&$filter=${some.map((id) => `${reader.id} eq ${odataGuid(id)}`).join(' or ')}`, what, (row) => isId(row[reader.id]));
        for (const row of rows) {
          const user = open.get(low(row[reader.id]));
          if (!user || isKnown(user)) continue;
          const seen = describe(reader.kind, row);
          if (seen.kind === 'navigation' && low(row.sitemapnameunique) === low(appName) && parts.some((one) => one.kind === 'app')) { const app = parts.find((one) => one.kind === 'app'); app.along.add(user.id); app.navigation = row; continue; }
          if (seen.kind === 'view' && (row.ismanaged === true || (row.canbedeleted && row.canbedeleted.Value === false))) {
            for (const one of parts) if (one.kind === 'lookup' && one.table === seen.table) one.along.add(user.id);
            if (isKnown(user)) continue;
          }
          const step = plan.find((one) => isStepOf(one, seen));
          if (!step) { strangers.set(user.id, seen); continue; }
          parts.push({ kind: seen.kind, id: user.id, name: seen.name, table: seen.table, step, on: [], along: new Set(), users: reader.type === null ? [] : await usersOf(client, user.id, user.type, `${seen.kind} "${seen.name}"`) });
        }
      }
    }
    // What no reader knows, or that is gone since: still somebody's, by its number.
    for (const user of open.values()) if (!isKnown(user)) strangers.set(user.id, await otherOf(client, user));
  }
}

function describe(kind, row) {
  if (kind === 'form') return { kind: row.type === 0 ? 'dashboard' : 'form', name: row.name, table: low(row.objecttypecode), type: row.type };
  if (kind === 'view') return { kind, name: row.name, table: low(row.returnedtypecode) };
  if (kind === 'chart') return { kind, name: row.name, table: low(row.primaryentitytypecode) };
  if (kind === 'process') return { kind: row.category === RULE ? 'rule' : 'flow', name: row.name, table: low(row.primaryentity) };
  if (kind === 'navigation') return { kind, name: row.sitemapname || row.sitemapnameunique };
  if (kind === 'button') return { kind, name: row.buttonlabeltext || row.name, table: low(row.contextvalue) };
  if (kind === 'visualization') return { kind, name: row.uniquename, table: low(row.entitylogicalname) };
  return { kind, name: row.name };
}

// Whether a step of the spec deletes what was read: by the name and the table the step goes by.
function isStepOf({ kind, target }, seen) {
  if (kind === 'commands') return seen.kind === 'button' && target.ownsTable === true && low(target.entity) === seen.table;
  if (kind === 'columnVisualization') return seen.kind === 'visualization' && low(target.entityLogical) === seen.table && low(seen.name) === `msdyn_${low(target.entityLogical)}_${low(target.columnLogical)}_customrenderers`;
  if (kind !== seen.kind || target.name !== seen.name) return false;
  if (kind === 'dashboard') return true;
  return low(target.entity) === seen.table && (kind !== 'form' || seen.type === FORM_TYPE_CODE[target.formType || 'Main']);
}

// A lookup or a column of somebody else, by its name; anything else by its number.
async function otherOf(client, { type, id, parent }) {
  const what = 'what uses the app\'s parts';
  const bodyOf = ({ status, body }) => (status === 200 && body) || {};
  if (type === TYPE.relationship) {
    const row = bodyOf(await answerTo(client, `/RelationshipDefinitions(${odataGuid(id)})/Microsoft.Dynamics.CRM.OneToManyRelationshipMetadata?$select=SchemaName,ReferencingEntity,ReferencingAttribute`, what));
    return { kind: 'lookup', name: low(row.ReferencingAttribute) || id, table: low(row.ReferencingEntity) || null };
  }
  if (type === TYPE.column && isId(parent)) {
    const row = bodyOf(await answerTo(client, `/EntityDefinitions(${odataGuid(parent)})?$select=LogicalName`, what));
    return { kind: 'column', name: id, table: low(row.LogicalName) || null };
  }
  return { kind: 'other', name: id, number: type };
}

module.exports = { partsOf, TYPE };
