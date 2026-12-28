'use strict';
// The model-driven apps of an environment, drafts included, as `apps.js list` reports them, read through a Dataverse reader with the
// SDK dataverse client's shape (`get`, `getAbsolute`, `apiUrl`: managed/app-components.js collectionRows). The SDK's own
// `fetchArtifactList('app')` reads the same collection but keeps only each app's id and name, and the skill also needs the unique
// name and whether the app is published, so this reads the collection itself - the saved layer, then the published one. Shared by
// the app.list operation and `apps.js create`, which looks with the same reads for what a failed create left.
const { collectionRows, currentLayerRow } = require('../../managed/app-components.js');
const { odataFilterLiteral } = require('../../contract/odata.js');

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// A plain read of the platform's own collections, for what the SDK has no method for. A failed read is reported with the code the
// SDK reports its own reads under, CONNECTION_ERROR, whichever way it fails.
const readRows = (reader, firstPath, what) => collectionRows(reader, firstPath, what, { code: 'CONNECTION_ERROR' });

// The current layer of every app, a draft included: what an author sees. `componentstate` says which layer a row is (0 Published, 1 Unpublished:
// https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/appmodule). A row looks like
//   { "appmoduleid": "11111111-...", "name": "Contoso Sales", "uniquename": "contoso_sales", "description": null, "componentstate": 0 }
const APPS_PATH = '/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appmoduleid,name,uniquename,description,componentstate';
// The published layer: the apps users can open. An app never published has no row here, and an app with a saved edit that is not published yet still has its row.
const PUBLISHED_APPS_PATH = '/appmodules?$select=appmoduleid';

// Ids are compared without regard to letter case, whichever layer or caller they come from (a GUID is one id however it is spelled).
const lower = (value) => (typeof value === 'string' ? value.toLowerCase() : '');
const idOf = (row) => lower(row && row.appmoduleid);
// A real number or nothing: `Number(null)` is 0, which would read a row with no state as a published one.
const stateOf = (row) => (typeof row.componentstate === 'number' ? row.componentstate : null);
const text = (value) => (typeof value === 'string' ? value : '');
// Narrows a read of the apps to the one of that unique name (how a failed create looks for what it left); nothing without one.
const byUniqueName = (uniqueName) => (uniqueName === undefined ? '' : `&$filter=uniquename eq ${odataFilterLiteral(uniqueName, { preserveSpelling: true })}`);

// The saved layer's rows, by app: id (lower-case) -> its rows. A row with no id fails the read: an app that cannot be told from another can neither be listed
// nor be said to be, or not to be, the one a create made.
async function readSavedApps(reader, { uniqueName } = {}) {
  const rows = await readRows(reader, `${APPS_PATH}${byUniqueName(uniqueName)}`, 'the model-driven apps');
  const byId = new Map();
  for (const row of rows) {
    const id = idOf(row);
    if (!GUID.test(id)) throw new Error('the platform answered an app with no id, so the list cannot be trusted');
    if (!byId.has(id)) byId.set(id, []);
    byId.get(id).push(row);
  }
  return byId;
}

// The ids (lower-case) of the apps that have a row in the published layer.
async function readPublishedIds(reader, { uniqueName } = {}) {
  const rows = await readRows(reader, `${PUBLISHED_APPS_PATH}${byUniqueName(uniqueName)}`, 'the published model-driven apps');
  if (rows.some((row) => !GUID.test(idOf(row)))) throw new Error('the platform answered a published app with no id, so the list cannot be trusted');
  return new Set(rows.map(idOf));
}

/**
 * One app as `list` shows it, from its rows in the saved layer and the ids of the published one. Two facts are reported for it, apart, because neither is
 * the other's reverse:
 *   published           the app has a row in the published layer: users can open it
 *   unpublishedChanges  it has a saved row that is not published: componentstate 1 in RetrieveUnpublishedMultiple; null when its rows name no state
 * Measured on a real environment (RetrieveUnpublishedMultiple's rows, and whether a published row exists):
 *   a draft app                                  one row, componentstate 1; no published row      -> published false, unpublishedChanges true
 *   a published app with a saved edit            one row, componentstate 1; the published row stays -> published true,  unpublishedChanges true
 *   a published app                              one row, componentstate 0; a published row       -> published true,  unpublishedChanges false
 *   a managed app that a solution import brought in   one row, 0; a published row with no `publishedon`  -> published true,  unpublishedChanges false
 * A pending edit may also answer two rows, one per layer; the authored one (1) is the app, whichever comes first.
 */
function describeApp(id, appRows, publishedIds) {
  const row = currentLayerRow(appRows);
  const states = appRows.map(stateOf);
  return {
    id,
    name: text(row.name),
    uniqueName: text(row.uniquename),
    description: text(row.description),
    published: publishedIds.has(id),
    unpublishedChanges: states.includes(1) ? true : states.every((state) => state === 0) ? false : null,
  };
}

// An app that is neither published nor holds a saved change does not exist: the saved layer says it is published (componentstate 0, which is a published row) and the
// published layer has no row for it. It was deleted between the two reads, which are made one after the other.
const deletedBetweenReads = (app) => !app.published && app.unpublishedChanges === false;

/**
 * The apps of the environment, drafts included, sorted by name (any letter case) and then id.
 */
async function readApps(reader) {
  const saved = await readSavedApps(reader);
  // The published layer is read second. An app published between the two reads then shows its saved row AND its published one - published, with changes,
  // a combination real apps have (a published app with a saved edit) - where the other order could show it with neither (published false,
  // unpublishedChanges false), which no app ever is.
  const published = await readPublishedIds(reader);
  // The same order has one cost: an app DELETED between the reads is still in the first answer and no longer in the second, so it comes out as that pair. It
  // is left out. The app no longer exists, so leaving it out is what a read made a moment later would say; a re-read would add a request to every list for an
  // event that needs a delete inside the window between two requests, and a mark would give the boolean `published` a third state for an app that is gone.
  // (A draft deleted in that window cannot be told from one still there, so it is listed, as it was a moment ago.)
  return [...saved].map(([id, appRows]) => describeApp(id, appRows, published))
    .filter((app) => !deletedBetweenReads(app))
    .sort((a, b) => {
      const [x, y] = [a.name.toLowerCase(), b.name.toLowerCase()];
      return x < y ? -1 : x > y ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
}

/** What `list` answers: every app, or those whose name or unique name holds `search` (any case), with the search echoed. */
async function listApps(reader, { search } = {}) {
  const apps = await readApps(reader);
  const needle = typeof search === 'string' ? search.toLowerCase() : '';
  const kept = needle ? apps.filter((app) => app.name.toLowerCase().includes(needle) || app.uniqueName.toLowerCase().includes(needle)) : apps;
  return { ...(needle ? { search } : {}), count: kept.length, apps: kept };
}

module.exports = { GUID, lower, readSavedApps, readPublishedIds, describeApp, deletedBetweenReads, readApps, listApps };
