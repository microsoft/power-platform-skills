'use strict';
// What a hosted engine's search for one app (read/saved-app.js) may send: exactly the reads it makes, on the SDK's one API root. The rest of a
// read (its method, origin, headers and signature) is judged by read-policy.js, which is handed what this makes. Only the public entry reaches
// this file (hosted-reads.js), so the command line cannot load it.
//
//   appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=...&$filter=uniquename eq '<reference>'     and its next pages
//   the same with `name eq '<reference>'`, or `appmoduleid eq <id>` for a reference that is an id
//   appmodules?$select=...&$filter=...                                   the same lookups in the published layer
//   appmodules?$select=appmoduleid&$filter=appmoduleid eq <id>           whether the app found is published
//
// The reference is the caller's one word for an app, so nothing else of the environment's apps can be asked for through this session: no list of
// them, no other column, no row by key. The filters are made here, once, for the search and for the rule it is held to.
// See https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/retrieveunpublishedmultiple

const { odataFilterLiteral } = require('../contract/odata.js');
const { odataGuid } = require('../contract/odata-guid.js');
const { optionsOf, HOSTED_READ_ROOT } = require('./data-plan-reads.js');

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SET = 'appmodules';
const SAVED_LAYER = 'Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()';
const COLUMNS = 'appmoduleid,name,uniquename,componentstate';
const ID_COLUMN = 'appmoduleid';
const ID_FILTER = /^appmoduleid eq [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// What each lookup asks, as it is sent: the reference is encoded by the one helper for a name in a URL (contract/odata.js).
const FILTERS = Object.freeze({
  id: (reference) => `$filter=appmoduleid eq ${odataGuid(reference)}`,
  uniqueName: (reference) => `$filter=uniquename eq ${odataFilterLiteral(reference)}`,
  displayName: (reference) => `$filter=name eq ${odataFilterLiteral(reference)}`,
});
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
  let filters = new Set();
  try {
    filters = new Set(lookupsOf(reference).map((by) => optionsOf(FILTERS[by](reference)).get('$filter')));
  } catch { /* text no URL can carry (half of a surrogate pair): nothing is admitted, and the operation refuses it (app-list-hosted.js) */ }
  return Object.freeze({
    entitySets: Object.freeze([SET]), // a next page's link may name it in another case (continuation-chain.js)
    observe() { /* nothing it is told widens what it may read */ },
    refusal(root, path, query) {
      const options = root === HOSTED_READ_ROOT ? optionsOf(query) : null;
      const [set, layer, ...beyond] = path.split('/');
      if (options !== null && set.toLowerCase() === SET && beyond.length === 0 && (layer === undefined || layer === SAVED_LAYER)) {
        const names = [...options.keys()].sort().join();
        if (options.get('$select') === COLUMNS && filters.has(options.get('$filter'))
          && (names === '$filter,$select' || (names === '$filter,$select,$skiptoken' && options.get('$skiptoken') !== ''))) return null;
        if (layer === undefined && names === '$filter,$select' && options.get('$select') === ID_COLUMN && ID_FILTER.test(options.get('$filter'))) return null;
      }
      return `'${path}' is not a read the search for an app sends`;
    },
  });
}

module.exports = { createAppFindReads, lookupsOf, lookupPath, publishedPath, GUID };
