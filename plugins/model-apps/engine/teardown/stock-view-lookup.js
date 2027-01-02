'use strict';
const odataGuid = (value) => require('../contract/odata-guid.js').odataGuid(value);
// A lookup this run deletes that stands on views that came with their table. A build by 2.4.0 wrote it there on a table it only added the lookup to: four
// stock views of `contact` then showed the name and the lookup alone (measured live; 2.6.0 and 2.31.1 leave them as they are). Such a view can not be deleted,
// and while the column is on it Dataverse refuses the relationship, and with it the table that is looked up, on every run:
//   HTTP 400 { "error": { "code": "0x8004f01f", "message": "The EntityRelationship(...) component cannot be deleted because it is referenced by 4 other components. ..." } }
//
// So that one column is taken out of them, and nothing else is written: not when anything but such a view holds the lookup (the delete would be refused all
// the same), nor when the view also sorts or filters by it, nor when the table has anything saved and not published: a publish of the table would put that live
// with it, and it may be a colleague's - in the very view that would be written, too. Which columns a view had before is not recorded anywhere, so none is put back: the view is named.
// Asked only after such a refusal.
const { rowsOf, low } = require('./preflight.js');
const { requestClientOf } = require('../transport/dataverse-requests.js');
const { familiesOf } = require('../support/sdk-families.js');
const { odataFilterLiteral } = require('../contract/odata.js');
const { errMsg } = require('../support/err-msg.js');

const VIEW = 26; // https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/dependency#componenttype-choicesoptions
// What of a table says that it is saved and not published, by `componentstate` in the saved layer: 1 changed (all three), 3 deleted (views and charts).
// A change undone by hand, or saved without one, reads 1 as well (measured live): it counts, as nothing tells it apart without reading both layers.
const MARKED = [
  { set: 'systemforms', id: 'formid', of: 'objecttypecode', what: 'form' },
  { set: 'savedqueries', id: 'savedqueryid', of: 'returnedtypecode', what: 'view' },
  { set: 'savedqueryvisualizations', id: 'savedqueryvisualizationid', of: 'primaryentitytypecode', what: 'chart' },
];
const COLUMNS = ['name', 'description', 'fetchxml', 'layoutxml', 'returnedtypecode', 'ismanaged', 'canbedeleted'];

// `<attribute name="contoso_clientid" />` of the fetch and `<cell name="contoso_clientid" width="150" />` of the layout, each an empty element.
const withoutColumn = (xml, element, column) => String(xml).replace(new RegExp(`<${element}\\s[^<>]*?\\bname=(["'])${column}\\1[^<>]*?(?:/>|>\\s*</${element}>)`, 'gi'), '');
const named = (xml, column) => new RegExp(`(["'])${column}\\1`, 'i').test(xml);
const cellsOf = (layoutxml) => [...String(layoutxml).matchAll(/<cell\s[^<>]*?\bname=["']([^"']+)["']/gi)].map((cell) => cell[1]);

/**
 * Takes the lookup of a relationship out of the stock views that hold it, and publishes their table. Answers whether it did, with a
 * warning for each view; when the relationship is not to be had that way, nothing was written.
 * @param {object} sdk
 * @param {string} schemaName the relationship's
 * @param {object} publishes the run's owed publishes (reset-publishes.js), and `settle`, which pays them
 */
async function takeLookupOffStockViews(sdk, schemaName, publishes, settle) {
  const client = requestClientOf(sdk);
  if (!client || typeof client.patch !== 'function' || !publishes) return false;
  const plan = await viewsToWrite(client, schemaName).catch((error) => { if (error && error.unread === true) return null; throw error; });
  if (!plan) return false;
  // The SDK publishes the table of a view that its workspace holds; without that nothing is written, as an unpublished view would hold the lookup still.
  try { await familiesOf(sdk).session.fetchArtifact('view', plan.views[0].id, { overwrite: true }); } catch { return false; }
  const held = await unpublishedOf(client, plan.table, publishes.deleted).then((found) => (found.length ? `${plan.table} has changes that are saved and not published, which publishing it would put live: ${found.join(', ')}. Publish or undo them in Power Apps` : null),
    (error) => `whether ${plan.table} has changes that are saved and not published, which publishing it would put live, could not be read (${errMsg(error)})`);
  if (held) {
    say(publishes, `${plan.column} was not taken out of ${plan.views.map(({ view }) => `view "${view.name}"`).join(', ')} of ${plan.table}, and nothing was changed there: ${held}. Then run the teardown again`);
    return false;
  }
  const written = [];
  for (const { id, view, fetchxml, layoutxml } of plan.views) {
    const { status } = await client.patch(`/savedqueries(${odataGuid(id)})`, { fetchxml, layoutxml }, { headers: { 'If-Match': view['@odata.etag'] } }).catch(() => ({ status: 0 }));
    if (!(status >= 200 && status < 300)) break; // changed by somebody meanwhile, not allowed, or no answer: the next delete says that the lookup is still held
    (publishes.resetSaved || (publishes.resetSaved = new Map())).set(low(id), { name: view.name, fetchxml, layoutxml });
    written.push(id);
    say(publishes, `${plan.column} was taken out of view "${view.name}" of ${plan.table}, which came with the table, so that the lookup can be deleted. It now shows: ${cellsOf(layoutxml).join(', ') || 'no column'}. `
      + 'If columns are missing there, an early version of this tool replaced them when it built the app; what they were is not known here. Add them in Power Apps. ' + `The publish of ${plan.table} also puts live what else was changed and not published on the table itself, its columns for example`);
  }
  if (!written.length) return false;
  publishes.owedByTable.set(plan.table, { table: plan.table, type: 'view', id: written[0], views: written, what: `the views of ${plan.table} without ${plan.column}` });
  await settle(sdk, publishes);
  return true;
}

function say(publishes, message) {
  publishes.warnings.push(message);
  if (typeof publishes.warn === 'function') publishes.warn(message);
}

// What is saved and not published on a table, but for what this run itself deleted there (`deleted`: kind -> ids), e.g. `view "Active Contacts"`.
async function unpublishedOf(client, table, deleted) {
  const own = new Set(Object.values(deleted || {}).flat().map(low));
  const found = [];
  for (const { set, id, of, what } of MARKED) {
    const rows = await rowsOf(client, `/${set}/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=${id},name,componentstate&$filter=${of} eq ${odataFilterLiteral(table)} and componentstate ne 0`, `what is not published of ${table}`, (row) => Boolean(row[id]) && Number.isInteger(row.componentstate));
    for (const row of rows) if (row.componentstate !== 0 && !own.has(low(row[id]))) found.push(`${what} "${row.name}"${row.componentstate === 1 ? '' : ' (deleted)'}`);
  }
  return [...new Set(found)];
}

// The steps that wait because a table has something saved and not published: the reset of its stock views writes them and publishes the table, which would write over such a change or put
// it live (measured live: a colleague's form went live, and his view was overwritten). It may be the maker's own, which nothing tells apart. Asked before the first write on the table;
// then nothing is written or published there. A lookup on it goes with the table when that goes. When the table stays its delete is sent all the same, as its views may not hold it.
function resetHolds({ sdk, plan, facts, publishes, tablesGone }) {
  const held = new Map(); // a table -> what is not published there, or that it could not be read
  return async function whyStays(step) {
    if (step.kind === 'resetDefaultViews') {
      const table = low(step.target.entityLogical);
      const why = await unpublishedOf(requestClientOf(sdk), table, publishes.deleted).then((found) => (found.length ? `${table} has changes that are saved and not published: ${found.join(', ')}` : null),
        (error) => (error && error.service === '0x80041102' ? null : `whether ${table} has changes that are saved and not published could not be read (${errMsg(error)})`)); // the table is not there
      if (why) held.set(table, why);
      return why && `kept as they are \u2014 ${why}. Resetting them would write over such changes or publish them`;
    }
    const { rel, ends } = facts.relationshipOf(step.target.schemaName);
    const table = rel && rel.type !== 'ManyToMany' ? ends[1] : '';
    const own = plan.find((one) => one.kind === 'table' && one.target.logical === table);
    if (!held.has(table) || step.target.existing || tablesGone.has(table) || !own || own.target.existing || facts.kept.has(own) || plan.indexOf(own) < plan.indexOf(step)) return null;
    return `kept for now \u2014 it goes with table ${table}. Should that stay: ${held.get(table)}. Publish or undo them in Power Apps, then run the teardown again`;
  };
}

// { table, column, views: [{ id, view, fetchxml, layoutxml }] } when stock views are all that holds the relationship, or null.
async function viewsToWrite(client, schemaName) {
  const [rel] = await rowsOf(client, `/RelationshipDefinitions/Microsoft.Dynamics.CRM.OneToManyRelationshipMetadata?$select=MetadataId,ReferencingEntity,ReferencingAttribute&$filter=SchemaName eq ${odataFilterLiteral(schemaName, { preserveSpelling: true })}`, `relationship ${schemaName}`, (row) => Boolean(row.MetadataId && row.ReferencingEntity && row.ReferencingAttribute));
  if (!rel || !/^[a-z][a-z0-9_]*$/.test(low(rel.ReferencingAttribute))) return null;
  const table = low(rel.ReferencingEntity);
  const column = low(rel.ReferencingAttribute);
  const users = await rowsOf(client, `/RetrieveDependenciesForDelete(ObjectId=${odataGuid(rel.MetadataId)},ComponentType=10)`, `what uses relationship ${schemaName}`, (row) => Number.isInteger(row.dependentcomponenttype) && Boolean(row.dependentcomponentobjectid));
  if (!users.length || users.some((row) => row.dependentcomponenttype !== VIEW)) return null;
  const views = [];
  for (const id of new Set(users.map((row) => low(row.dependentcomponentobjectid)))) {
    const answer = await client.get(`/savedqueries(${odataGuid(id)})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=${COLUMNS.join(',')}`);
    const view = answer && answer.status === 200 ? answer.body : null;
    const stock = Boolean(view) && (view.ismanaged === true || (view.canbedeleted && view.canbedeleted.Value === false));
    if (!stock || low(view.returnedtypecode) !== table || !view['@odata.etag'] || !view.fetchxml || !view.layoutxml) return null;
    const fetchxml = withoutColumn(view.fetchxml, 'attribute', column);
    const layoutxml = withoutColumn(view.layoutxml, 'cell', column);
    if (named(fetchxml, column) || named(layoutxml, column)) return null;
    views.push({ id, view, fetchxml, layoutxml });
  }
  return { table, column, views };
}

module.exports = { takeLookupOffStockViews, unpublishedOf, resetHolds };
