'use strict';
// What is saved in the environment and not published, and what of it goes live with this run. others-work.js asks once, before the run's first write, and stops where any of it is somebody's.
//
// WHAT GOES LIVE WITH A RUN. Every form, view and chart of each table the run publishes and, in a run that publishes the app, of each table in the app, and every dashboard of the app; those the spec does
// not name as well. Measured in an environment: a publish of a table ships everything saved on it; one that names only the app ships the forms, views, charts and dashboards the app HOLDS, whoever saved
// them (all but the captions of a form or dashboard, which it leaves behind for good); one that names one dashboard ships that one alone. A build with --publish publishes the app's tables too. Without it, a
// row of a table of the app that the app does not hold would stay as it is; it is asked about all the same, as one that MAY go live: an app holds some rows of a table by name and another table whole, and
// which of the two is not told by its components for certain. An earlier measurement said that an app's publish ships none of these: it had changed captions.
//
// WHAT IS SAVED is one list for each kind, which names no table:
//   GET /savedqueries/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=savedqueryid,name,returnedtypecode,componentstate,versionnumber,_modifiedby_value&$filter=componentstate eq 1
//   { "value": [ { "savedqueryid": "11111111-...", "name": "Open Orders", "returnedtypecode": "contoso_order", "componentstate": 1, "versionnumber": 5884976, "_modifiedby_value": "22222222-..." } ] }
// So it costs the same for an app of two tables and one of fifty, a table that is not there yet cannot make the service refuse it, and it is short: a publish takes a row off it. In an environment with many
// such rows of other apps only the lists grow (5,000 rows to a page, each page followed), and the app is read once to tell which are its own (scopeOf). Measured: it holds each row with a saved change, a
// managed one too, and one that was saved without a change; not a new row, which is live at once, and not a deleted one, of which nothing is left to publish. `versionnumber` is the saved row's, and moves with
// every save. `_modifiedby_value` names who saved a view or a chart; a form and a dashboard name nobody.
const { collectionRows, currentAppLayer } = require('../../managed/app-components.js');
const { odataFilterLiteral } = require('../../contract/odata.js');
const { odataGuid } = require('../../contract/odata-guid.js');
const { refusal, serviceFailure } = require('../../transport/retry-policy.js');

const lower = (value) => String(value === undefined || value === null ? '' : value).replace(/[{}]/g, '').trim().toLowerCase();
const LISTS = Object.freeze([
  { kind: 'form', label: 'the saved forms and dashboards', set: 'systemforms', id: 'formid', table: 'objecttypecode', more: 'type' },
  { kind: 'view', label: 'the saved views', set: 'savedqueries', id: 'savedqueryid', table: 'returnedtypecode', more: '_modifiedby_value' },
  { kind: 'chart', label: 'the saved charts', set: 'savedqueryvisualizations', id: 'savedqueryvisualizationid', table: 'primaryentitytypecode', more: '_modifiedby_value' },
]);
const SET_OF = Object.freeze({ form: LISTS[0], dashboard: LISTS[0], view: LISTS[1], chart: LISTS[2] });
const DASHBOARD = 0; // systemform type

const TABLE_COMPONENT = 1;
// Tables one request names: a clause is some 40 characters, so 60 are far below the 32 KB a GET may be long.
const TABLES_PER_READ = 60;

// A row's version as its approval names it: `versionnumber`, or the number in its entity tag (`W/"5884976"`), which is the same. null when the answer has neither.
function versionOf(row) {
  const given = row.versionnumber === undefined || row.versionnumber === null ? (/^(?:W\/)?"(\d+)"$/.exec(String(row['@odata.etag'])) || [])[1] : String(row.versionnumber);
  return given && /^\d+$/.test(given) ? given : null;
}

/** Everything saved and not published, `{ kind, id, name, table, version, by }`. Throws when a list cannot be read whole. */
async function savedNotPublished(client) {
  const lists = await Promise.all(LISTS.map(async (list) => {
    const rows = await collectionRows(client, `/${list.set}/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=${list.id},name,${list.table},componentstate,versionnumber,${list.more}&$filter=componentstate eq 1`, list.label);
    return rows.map((row) => {
      const id = lower(Object(row)[list.id]);
      // A row that cannot be told from another, or placed, may be the one this run puts live.
      if (!id || typeof row[list.table] !== 'string') throw refusal(`${list.label}: a row names no id or no table`);
      return { kind: list.kind === 'form' && Number(row.type) === DASHBOARD ? 'dashboard' : list.kind, id, name: String(row.name || id), table: lower(row[list.table]), version: versionOf(row), by: lower(row._modifiedby_value) || null };
    });
  }));
  return lists.flat();
}

/**
 * Where a row stands with the app, as a function of it: 'held' for a component of the app, 'table' for anything else on a table that is one, else null. Three requests, however many rows there are, and one more for
 * each 60 tables.
 *   GET /appmodulecomponents?$select=objectid,componenttype&$filter=_appmoduleidunique_value eq <layer>
 *   { "value": [ { "objectid": "<MetadataId of a table>", "componenttype": 1 }, { "objectid": "<id of a form>", "componenttype": 60 } ] }
 */
async function scopeOf(client, appId, rows) {
  const layer = await currentAppLayer(client, appId);
  if (!layer.ok) throw serviceFailure(`the app's components: ${layer.reason}`, { status: layer.status });
  const components = await collectionRows(client, `/appmodulecomponents?$select=objectid,componenttype&$filter=_appmoduleidunique_value eq ${odataGuid(layer.appModuleIdUnique)}`, "the app's components");
  const held = new Set(components.map((row) => lower(row.objectid)));
  const inApp = new Set(components.filter((row) => Number(row.componenttype) === TABLE_COMPONENT).map((row) => lower(row.objectid)));
  const tables = [...new Set(rows.filter((row) => row.kind !== 'dashboard').map((row) => row.table))];
  const names = new Set();
  for (let at = 0; inApp.size && at < tables.length; at += TABLES_PER_READ) {
    const clause = tables.slice(at, at + TABLES_PER_READ).map((table) => `LogicalName eq ${odataFilterLiteral(table)}`).join(' or ');
    for (const row of await collectionRows(client, `/EntityDefinitions?$select=LogicalName,MetadataId&$filter=${clause}`, 'the tables of the saved rows')) if (inApp.has(lower(row.MetadataId))) names.add(lower(row.LogicalName));
  }
  return (row) => (held.has(row.id) ? 'held' : row.kind !== 'dashboard' && names.has(row.table) ? 'table' : null);
}

// The name and the description of one row in every language, as they are saved or as they are live:
//   GET /RetrieveLocLabels(EntityMoniker=@e,AttributeName=@a,IncludeUnpublished=false)?@e={'@odata.id':'savedqueries(<id>)'}&@a='description'
//   { "Label": { "LocalizedLabels": [{ "Label": "Open items", "LanguageCode": 1033 }] } }      an empty list where there is none
// https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/retrieveloclabels
async function labelsOf(client, { kind, id }, column, saved) {
  const answer = await client.get(`/RetrieveLocLabels(EntityMoniker=@e,AttributeName=@a,IncludeUnpublished=${saved})?@e={'@odata.id':'${SET_OF[kind].set}(${odataGuid(id)})'}&@a='${column}'`);
  const labels = answer && answer.status === 200 && answer.body && answer.body.Label && answer.body.Label.LocalizedLabels;
  if (!Array.isArray(labels)) throw refusal(`its ${column}: HTTP ${answer && answer.status}`);
  return new Map(labels.map((one) => [Number(one.LanguageCode), String(one.Label)]));
}
/**
 * The published name and description of a row whose saved one is `saved`, or null when another language than the one the rows are read in has a change of its own. A plain read says neither for certain: it
 * answers the caller's language alone, and the SAVED description where none is published (both measured). Throws when a label cannot be read.
 */
async function publishedWords(client, row, saved) {
  const words = {};
  for (const column of ['name', 'description']) {
    const [now, live] = await Promise.all([labelsOf(client, row, column, true), labelsOf(client, row, column, false)]);
    const changed = [...new Set([...now.keys(), ...live.keys()])].filter((language) => now.get(language) !== live.get(language));
    if (changed.length > 1 || (changed.length && (now.get(changed[0]) || '') !== String(saved[column] || ''))) return null;
    if (changed.length) words[column] = live.get(changed[0]) || null;
    else words[column] = saved[column] === undefined ? null : saved[column];
  }
  return words;
}

module.exports = { savedNotPublished, scopeOf, publishedWords, versionOf };
