'use strict';
// What a hosted engine's search for one app (read/saved-app.js) may send: exactly the reads it makes, on the SDK's one API root. The rest of a
// read (its method, origin, headers and signature) is judged by read-policy.js, which is handed what this makes. Only the public entry reaches
// this file (hosted-reads.js), so the command line cannot load it.
//
//   appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=...&$filter=uniquename eq '<reference>'     and its next pages
//   the same with `name eq '<reference>'`, or `appmoduleid eq <id>` for a reference that is an id
//   appmodules?$select=...&$filter=...                                   the same lookups in the published layer
//   appmodules?$select=appmoduleid&$filter=appmoduleid eq <id>           whether an app is published that a saved lookup above has answered
//
// The reference is the caller's one word for an app, so nothing else of the environment's apps can be asked for through this session: no list of
// them, no other column, no row by key. The filters are made here, once, for the search and for the rule it is held to.
// See https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/retrieveunpublishedmultiple

const { odataLit } = require('../contract/odata.js');
const { dashboardNameKey } = require('../contract/app-spec.js');
const { odataGuid } = require('../contract/odata-guid.js');
const { optionsOf, HOSTED_READ_ROOT } = require('./data-plan-reads.js');

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SET = 'appmodules';
const SAVED_LAYER = 'Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()';
const COLUMNS = 'appmoduleid,name,uniquename,componentstate';
const ID_COLUMN = 'appmoduleid';

// What each lookup asks, as it is sent. The reference goes as it is spelled, and is compared as it is spelled: in a display name a space before the
// first letter counts, and contract/odata.js odataFilterLiteral, which is for names that hold none, would take it off.
const spelled = (reference) => `'${encodeURIComponent(odataLit(reference))}'`;
const FILTERS = Object.freeze({
  id: (reference) => `$filter=appmoduleid eq ${odataGuid(reference)}`,
  uniqueName: (reference) => `$filter=uniquename eq ${spelled(reference)}`,
  displayName: (reference) => `$filter=name eq ${spelled(reference)}`,
});
// Whether a row is what was asked for. The service compares names by its collation (letter case, most accents and trailing spaces aside), which
// the fold follows.
const CARRIES = Object.freeze({
  id: (row, reference) => String(row.appmoduleid).toLowerCase() === reference.toLowerCase(),
  uniqueName: (row, reference) => typeof row.uniquename === 'string' && dashboardNameKey(row.uniquename) === dashboardNameKey(reference),
  displayName: (row, reference) => typeof row.name === 'string' && dashboardNameKey(row.name) === dashboardNameKey(reference),
});
/** Whether `row` names an app, by its id, and is one the lookup asked for. */
const answersLookup = (row, by, reference) => row !== null && typeof row === 'object' && typeof row.appmoduleid === 'string' && GUID.test(row.appmoduleid) && CARRIES[by](row, reference);
/** The lookups of a reference, in order: an id is only an id; any other is a unique name first, then a display name. */
const lookupsOf = (reference) => (GUID.test(reference) ? ['id'] : ['uniqueName', 'displayName']);
/** A lookup's first page in a layer: 'saved', which holds every app, or 'published'. */
const lookupPath = (layer, by, reference) => `/${SET}${layer === 'saved' ? `/${SAVED_LAYER}` : ''}?$select=${COLUMNS}&${FILTERS[by](reference)}`;
const publishedPath = (id) => `/${SET}?$select=${ID_COLUMN}&${FILTERS.id(id)}`;

/**
 * One session's reads, for one reference (the shape read-policy.js takes: data-plan-reads.js createDataPlanReads).
 * @param {string} reference
 */
function createAppFindReads(reference) {
  if (typeof reference !== 'string') throw new TypeError('createAppFindReads: reference is the text the app is looked for by');
  const lookups = new Map(); // a lookup's filter, decoded -> what it looks for
  const answered = new Set(); // the ids a saved lookup of this session answered: the only apps whose published row may be asked for
  try {
    for (const by of lookupsOf(reference)) lookups.set(optionsOf(FILTERS[by](reference)).get('$filter'), by);
  } catch { /* text no URL can carry (half of a surrogate pair): nothing is admitted, and the operation refuses it (app-list-hosted.js) */ }
  // The read a path and query ask for: { layer: 'saved' | 'published', by } of a lookup, { id } of a published row, or null.
  const readOf = (path, query) => {
    const options = optionsOf(query);
    const [set, layer, ...beyond] = path.split('/');
    if (options === null || set.toLowerCase() !== SET || beyond.length > 0 || (layer !== undefined && layer !== SAVED_LAYER)) return null;
    const names = [...options.keys()].sort().join();
    const by = lookups.get(options.get('$filter'));
    if (options.get('$select') === COLUMNS && by !== undefined && (names === '$filter,$select' || (names === '$filter,$select,$skiptoken' && options.get('$skiptoken') !== ''))) return { layer: layer === undefined ? 'published' : 'saved', by };
    const id = layer === undefined && names === '$filter,$select' && options.get('$select') === ID_COLUMN ? /^appmoduleid eq (.*)$/.exec(options.get('$filter')) : null;
    return id ? { id: id[1].toLowerCase() } : null;
  };
  return Object.freeze({
    entitySets: Object.freeze([SET]), // a next page's link may name it in another case (continuation-chain.js)
    observe(url, answer) {
      const at = url.indexOf(HOSTED_READ_ROOT);
      const [path, query = ''] = at < 0 ? [''] : url.slice(at + HOSTED_READ_ROOT.length).split(/\?(.*)/s);
      const read = readOf(path, query);
      const rows = read && read.layer === 'saved' && answer && answer.status === 200 && answer.body ? answer.body.value : null;
      if (Array.isArray(rows)) for (const row of rows) if (answersLookup(row, read.by, reference)) answered.add(row.appmoduleid.toLowerCase());
    },
    refusal(root, path, query) {
      const read = root === HOSTED_READ_ROOT ? readOf(path, query) : null;
      return read !== null && (read.by !== undefined || answered.has(read.id)) ? null : `'${path}' is not a read the search for an app sends`;
    },
  });
}

module.exports = { createAppFindReads, lookupsOf, lookupPath, publishedPath, answersLookup };
