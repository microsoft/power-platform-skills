'use strict';
// The Custom APIs a generative page can bind to - Global ones plus those bound to the page's table(s) - with primitive declared
// kinds and separate lookup-authoring metadata (the customApi.list operation, engine/operations/custom-api-list.js; the command line
// is scripts/list-custom-apis.js). The genpage-customapi-builder agent turns this into actions.json entries ({ name, isFunction,
// boundEntityLogicalName?, displayName, parameterKinds }) that the SDK persists into config.json under `actionBindings`.
// `lookupParameters` is discovery-only: it keeps lookup input names available to the author without declaring a kind the runtime
// would reject or copying authoring hints into the wire binding.
//
// Custom API metadata IS in ordinary Dataverse tables, so discovery is one plain Web API query:
//   customapi                  - the API definitions (uniquename, isfunction, bindingtype, bound entity)
//   customapirequestparameter  - each API's request parameters and their declared `type` (pulled inline via $expand so discovery
//                                stays a single request - see customApiQueryPath)
//   customapiresponseproperty  - response types, used to exclude unsupported Entity/EntityCollection outputs
// See: https://learn.microsoft.com/power-apps/developer/data-platform/custom-api
//
// No ambient global is read here: a relationship link is parsed with the host's URL parser (the `url` service, handed in as
// `parseUrl`), its query read with the form parser the theme gate holds, the environment's origin is the host's, and the order of
// the names is the host's collation (`compareNames`), as the command line has always ordered them by its locale.

const { odataLit } = require('../contract/odata.js');
const { formParam } = require('../gates/theme-read.js');

// customapi.bindingtype is a Dataverse option set. Only the value->meaning mapping matters here;
// a page invokes a record-bound API via boundTo, so we surface Entity as bound and Global as unbound.
// See: https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/customapi
const BINDING_TYPE = { 0: 'Global', 1: 'Entity', 2: 'EntityCollection' };

// Only primitive customapirequestparameter.type values map to declared DataverseParameterKind strings.
// Types 3/4 (Entity/EntityCollection) are not supported; type 5 is recognized structurally at call time
// as { entityName, id }, never declared as EntityReference. An unsupported declared kind drops the
// WHOLE binding. The runtime reads primitive kinds from the page manifest (`parameterKinds`)
// and has no other source, so record them exactly - an Integer mis-recorded as Decimal (or a Guid as
// String) changes how the value is serialized on the wire.
// See: https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/customapirequestparameter
const { PARAMETER_KIND_BY_TYPE } = require('../contract/custom-api-kinds.js');

function bindingTypeLabel(bindingtype) {
  return BINDING_TYPE[bindingtype] || 'Global';
}

function mapParameterKind(typeValue) {
  // Unknown/absent type values are dropped rather than guessed: recording a wrong kind is worse than
  // recording none (the runtime then infers the OData type from the JS value at call time).
  return PARAMETER_KIND_BY_TYPE[typeValue];
}

// Builds the $filter for public customapis: Global APIs (bindingtype 0), plus the entity-bound
// APIs for the page's tables when `entities` is non-empty. When NO tables are supplied, return ONLY
// Global APIs - returning every entity-bound API in the environment can explode the result set (and
// make the follow-up request-parameter query URL, an OR of per-API ids, too long). A page that wants
// entity-bound operations always knows its own table(s) and passes them via --entities.
function buildCustomApiFilter(entities) {
  const list = (entities || []).map((e) => String(e).trim()).filter(Boolean);
  if (list.length === 0) {
    // No page tables supplied: Global only (see above). This matches the genpage-customapi-builder
    // contract - omit --entities for a mock/global-only page.
    return 'isprivate eq false and (bindingtype eq 0)';
  }
  const bound = list
    .map((e) => `boundentitylogicalname eq '${odataLit(e)}'`)
    .join(' or ');
  // Parenthesize the whole scope: otherwise the OR branch would admit private entity-bound APIs.
  return `isprivate eq false and (bindingtype eq 0 or (${bound}))`;
}

// The one GET discovery sends, relative to the Web API root. Each API's request parameters are pulled INLINE via $expand rather than
// by a second query that ORs every matched API id into one $filter. A real environment has hundreds of Global Custom APIs (system +
// custom - 800+ is normal), and an OR-of-ids filter over that many rows overruns the server's URL-length limit (HTTP 414). $expand
// keeps discovery to a single request whose URL length is independent of how many APIs match. Response types are expanded too:
// unsupported outputs must exclude an API just as unsupported inputs do.
function customApiQueryPath(entities) {
  const filter = encodeURIComponent(buildCustomApiFilter(entities));
  const expand = encodeURIComponent(
    'CustomAPIRequestParameters($select=uniquename,type,isoptional,logicalentityname),CustomAPIResponseProperties($select=type)'
  );
  return 'customapis?$select=customapiid,uniquename,name,displayname,isfunction,bindingtype,boundentitylogicalname,isprivate' +
    `&$filter=${filter}&$expand=${expand}`;
}

// Maps one API's request-parameter rows (returned inline via $expand of CustomAPIRequestParameters)
// into { [paramName]: DataverseParameterKind }, dropping any whose declared type is unknown (see
// mapParameterKind). Because the rows arrive nested under their parent API there is no parent id to
// group on - unlike the flat cross-API query this replaced.
function parameterKindsFromRows(rows) {
  // A null-prototype map, as a defence (engine/support/own-keys.js): a lookup of a name the API does not have reads as absent, never as a member of
  // Object.prototype (`constructor`, `toString`). It changes nothing a listing holds. A parameter's unique name carries no publisher prefix,
  // and Dataverse requires it to begin with a letter (measured live: HTTP 400 `0x800608ab` for one that does not), so no parameter is called
  // `__proto__` - the one name a plain object would have left out - while `constructor`, `toString` or `hasOwnProperty` were own entries of a
  // plain object too. JSON.stringify writes the map as it writes a plain object with the same entries.
  // See: https://learn.microsoft.com/power-apps/developer/data-platform/custom-api-tables#customapirequestparameter-table-columns
  const kinds = Object.create(null);
  for (const row of rows || []) {
    const name = row.uniquename;
    const kind = mapParameterKind(row.type);
    if (!name || !kind) continue;
    kinds[name] = kind;
  }
  return kinds;
}

// Lookup rows arrive as { uniquename: 'Ref', type: 5, isoptional: false, logicalentityname: 'account' }.
// The table hint is optional (a lookup can be unrestricted); never invent it. Keep optionalness and
// names outside parameterKinds so a required lookup does not disappear when its kind is omitted.
// See: https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/customapirequestparameter
function lookupParametersFromRows(rows) {
  // Null-prototype, as parameterKindsFromRows's map is, and as a defence too: no parameter is called `__proto__`, whose object a plain object
  // would have taken for its prototype.
  const lookups = Object.create(null);
  for (const row of rows || []) {
    if (Number(row.type) !== 5 || !row.uniquename) continue;
    const lookup = { isOptional: row.isoptional === true };
    if (typeof row.logicalentityname === 'string' && row.logicalentityname) {
      lookup.logicalEntityName = row.logicalentityname;
    }
    lookups[row.uniquename] = lookup;
  }
  return lookups;
}

// Projects discovery metadata, NOT an actions.json entry: the builder must explicitly omit
// bindingType and lookupParameters when writing the bare wire binding.
function toCustomApiEntry(api, parameterKinds) {
  const bindingType = bindingTypeLabel(api.bindingtype);
  const entry = {
    name: api.uniquename,
    displayName: api.displayname || api.name || api.uniquename,
    isFunction: Boolean(api.isfunction),
    bindingType,
    parameterKinds: parameterKinds || {},
  };
  if (bindingType !== 'Global' && api.boundentitylogicalname) {
    entry.boundEntityLogicalName = api.boundentitylogicalname;
  }
  const lookups = lookupParametersFromRows(api.CustomAPIRequestParameters);
  if (Object.keys(lookups).length) entry.lookupParameters = lookups;
  return entry;
}

// `host.parseUrl(text)` throws where the text is no URL (the url service's contract parser) and answers the URL facts otherwise
// (engine/support/url-facts.js); `host.origin()` is the environment's origin, asked only when a link is there to compare.
function requireCompleteExpansion(api, property, rows, host) {
  const context = `Custom API '${api.uniquename}' ${property} metadata`;
  // These are single-level expansions: their ordinary relationship links repeat the same related
  // rows, not a next page. At the documented 5,000-row cap, however, completeness is ambiguous even
  // without an annotation. Never follow a link or mistake token absence for a complete capped set.
  // See: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query/join-tables#single-expand-on-collection-valued-navigation-properties
  if (rows.length >= 5000) {
    throw new Error(`${context} reaches the 5000-row expansion limit; completeness is ambiguous.`);
  }
  const annotation = api[`${property}@odata.nextLink`];
  if (annotation === undefined) return;
  let link;
  try {
    if (typeof annotation !== 'string') throw new Error();
    link = host.parseUrl(annotation);
  } catch {
    throw new Error(`${context} has an unreadable relationship link; completeness is ambiguous.`);
  }
  const origin = host.origin();
  const expectedPath = `/api/data/v9.2/customapis(${api.customapiid})/${property}`;
  const expectedFields = property === 'CustomAPIRequestParameters'
    ? ['uniquename', 'type', 'isoptional', 'logicalentityname']
    : ['type'];
  // The link's query options, as URLSearchParams reads them (https://url.spec.whatwg.org/#concept-urlencoded-parser): the query
  // split on '&' with empty pieces skipped. Exactly one option named `$select` is the one shape accepted, so it is enough to know
  // that one piece is there and that the first `$select` is found (formParam decodes the names as URLSearchParams does).
  const pieces = link.search.replace(/^\?/, '').split('&').filter(Boolean);
  const select = formParam(link.search, '$select');
  const fields = (select || '').split(',').map((field) => field.trim()).sort();
  // Accept only the same related collection and the options in our known single-level query.
  // Paging, limiting, foreign-resource and otherwise unexplained links fail explicitly, without
  // sending another request or echoing a potentially sensitive URL into diagnostics.
  if (link.origin !== origin || link.username || link.password || link.hash
    || link.pathname.toLowerCase() !== expectedPath.toLowerCase()
    || pieces.length !== 1 || select === null
    || fields.join(',') !== expectedFields.sort().join(',')) {
    throw new Error(`${context} has an incomplete or ambiguous relationship link.`);
  }
}

function requireRequestMetadata(api, rows) {
  const names = new Set();
  for (const [index, row] of rows.entries()) {
    const context = `Custom API '${api.uniquename}' request parameter ${index + 1}`;
    const name = row.uniquename;
    // The existing projection maps use ordinary objects: __proto__ would invoke a setter instead
    // of retaining an own input name. Refuse it explicitly rather than lose a required parameter.
    if (typeof name !== 'string' || !name.trim() || name === '__proto__') {
      throw new Error(`${context} metadata is unreadable: uniquename must be a safely representable nonempty string.`);
    }
    if (names.has(name)) throw new Error(`${context} '${name}' has a duplicate uniquename.`);
    names.add(name);
    if (row.type !== 5) continue;
    // The projection helpers keep their permissive compatibility shape; the listing must establish
    // lookup authoring facts first, rather than invent requiredness or drop a malformed table hint.
    if (typeof row.isoptional !== 'boolean') {
      throw new Error(`${context} '${name}' metadata is unreadable: lookup isoptional must be boolean.`);
    }
    if (row.logicalentityname != null && (typeof row.logicalentityname !== 'string'
      || !row.logicalentityname.trim() || row.logicalentityname !== row.logicalentityname.trim())) {
      throw new Error(`${context} '${name}' metadata is unreadable: logicalentityname must be a table hint string or absent.`);
    }
  }
}

function supportsApiParameters(api, host) {
  const collections = ['CustomAPIRequestParameters', 'CustomAPIResponseProperties'];
  for (const property of collections) {
    const rows = api[property];
    // An omitted expansion is not an empty collection. Calling it supported would conceal an
    // unreadable type-3/4 parameter or output; fail explicitly instead of emitting unsafe bindings.
    if (!Array.isArray(rows) || rows.some((row) => !row || !Number.isInteger(row.type) || row.type < 0 || row.type > 12)) {
      throw new Error('Custom API request/response type metadata is unreadable or unsupported.');
    }
    requireCompleteExpansion(api, property, rows, host);
  }
  // Match authoring eligibility for both directions. A primitive input does not make an API whose
  // output is Entity/EntityCollection callable, and collection-bound APIs are excluded separately.
  if (collections.some((property) => api[property].some((row) => row.type === 3 || row.type === 4))) return false;
  requireRequestMetadata(api, api.CustomAPIRequestParameters);
  return true;
}

/**
 * The listing: one GET through `host.query(path)` (the answer's body, the host having refused a failed answer), then every row
 * judged and projected, sorted by name in the host's order. Throws the command line's own words on metadata it cannot trust.
 * @param {string[]} entities the page's tables (logical names); none = Global APIs only
 * @param {{ query(path: string): Promise<any>, origin(): string, parseUrl(text: string): object, compareNames(a: string, b: string): number }} host
 */
async function listCustomApis(entities, host) {
  const data = await host.query(customApiQueryPath(entities));
  if (!Array.isArray(data?.value)) {
    throw new Error('Custom API metadata is unreadable: expected an API value array.');
  }
  // Never claim a complete inventory or eligibility from a paged-away portion. Keep discovery's
  // bounded single-query contract explicit rather than following an unchecked continuation URL.
  if (data['@odata.nextLink'] !== undefined) {
    throw new Error('Custom API metadata is incomplete; the API query returned a continuation.');
  }
  const apis = data.value
    .filter((a) => a.uniquename)
    .filter((a) => {
      if (typeof a.isprivate !== 'boolean') throw new Error('Custom API privacy metadata is unreadable.');
      return !a.isprivate;
    })
    // Exclude EntityCollection-bound APIs (bindingtype 2). The generated-page runtime's boundTo is a
    // single record ({ entityName, id }); there is no collection-bound invocation shape, so surfacing
    // one would only let the builder emit a binding that fails. See genpage-customapi-builder.md.
    .filter((a) => Number(a.bindingtype) !== 2)
    .filter((api) => supportsApiParameters(api, host));

  return apis
    .map((api) => toCustomApiEntry(api, parameterKindsFromRows(api.CustomAPIRequestParameters)))
    .sort((a, b) => host.compareNames(String(a.name), String(b.name)));
}

module.exports = {
  BINDING_TYPE,
  PARAMETER_KIND_BY_TYPE,
  bindingTypeLabel,
  mapParameterKind,
  buildCustomApiFilter,
  customApiQueryPath,
  parameterKindsFromRows,
  toCustomApiEntry,
  listCustomApis,
};
