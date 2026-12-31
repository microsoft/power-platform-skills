'use strict';
// What a hosted engine's sample-data plan (build/live-data-plan.js) may send: exactly the reads it makes, on the SDK's one API root. The rest
// of a read (its method, origin, headers and signature) is judged by read-policy.js, which is handed what this makes. Only the public entry reaches
// this file (hosted-reads.js), so the command line cannot load it.
//
//   solutions, solutioncomponents          the whole collection, with $select and $filter
//   EntityDefinitions(LogicalName='<t>')   and its Attributes, bare or by an option cast, for a table the spec has sample rows for
//   sdkmessagefilters                      whether one of those tables has the message CreateMultiple, and nothing else of it
//   <set>?$select=<id>,<key>&$filter=<key> eq '...' or ...      the lookup of sample rows, and its next pages
//
// No list can name the entity sets of a maker's tables, and a set, a metadata collection and a function without parameters all look alike in a
// URL. So the last read is admitted only where THIS session was told of it: the set and the id column that a 200 answer to the definition read
// of one of those tables gave (`observe`), and no other column beside the key.
// See https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query-data-web-api

const HOSTED_READ_ROOT = '/api/data/v9.0/';
const NAME = '[a-z][a-z0-9_]*';
const DEFINITION = `EntityDefinitions\\(LogicalName='(${NAME})'\\)`;
const READS = Object.freeze([
  { path: /^solution(?:component)?s$/, options: ['$filter,$select'] },
  { path: new RegExp(`^${DEFINITION}$`), options: ['$select'] },
  { path: new RegExp(`^${DEFINITION}/Attributes$`), options: ['$select', '$filter,$select'] },
  { path: new RegExp(`^${DEFINITION}/Attributes/Microsoft\\.Dynamics\\.CRM\\.(?:MultiSelectPicklist|Picklist|State|Status)AttributeMetadata$`), options: ['$expand,$select'] },
]);
const TAKES_BULK = new RegExp(`^sdkmessageid/name eq 'CreateMultiple' and primaryobjecttypecode eq '(${NAME})'$`);
const ENTITY_SET = /^[A-Za-z][A-Za-z0-9_]*$/;
const COLUMN = new RegExp(`^${NAME}$`);
const METADATA_SETS = Object.freeze(['entitydefinitions', 'globaloptionsetdefinitions', 'managedpropertydefinitions', 'relationshipdefinitions']);
// contoso_name eq 'A' or contoso_name eq 'it''s' ...: one column throughout
const EQUALITIES = /^([a-z][a-z0-9_]*) eq '[^']*(?:''[^']*)*'(?: or \1 eq '[^']*(?:''[^']*)*')*$/;
const DEFINITION_URL = new RegExp(`${HOSTED_READ_ROOT.replace(/\./g, '\\.')}${DEFINITION}\\?[^/]*$`);

/** Where a table's rows are read, by its definition: { set, id }, or null for names no rows are read by. */
function rowsAt(definition) {
  const { EntitySetName: set, PrimaryIdAttribute: id } = definition;
  return typeof set === 'string' && ENTITY_SET.test(set) && !METADATA_SETS.includes(set.toLowerCase()) && typeof id === 'string' && COLUMN.test(id) ? { set, id } : null;
}

// A query's options by name, decoded (a service may write a space as `+`), or null: one given twice, or not percent-encoded text.
function optionsOf(query) {
  const options = new Map();
  try {
    for (const part of query.split('&')) {
      const at = part.indexOf('=');
      if (at < 0 || options.has(part.slice(0, at))) return null;
      options.set(part.slice(0, at), decodeURIComponent(part.slice(at + 1).replace(/\+/g, ' ')));
    }
  } catch {
    return null;
  }
  return options;
}

function isLookup(options, id) {
  if ([...options.keys()].some((name) => !['$select', '$filter', '$skiptoken'].includes(name)) || options.get('$skiptoken') === '') return false;
  const filter = EQUALITIES.exec(options.get('$filter') || '');
  return filter !== null && options.get('$select') === `${id},${filter[1]}`;
}

/**
 * One session's reads. `tables`: the logical names of the tables whose sample rows are planned.
 * @returns {{ entitySets: string[], observe(url: string, answer: object): void, refusal(root: string, path: string, query: string): (string|null) }}
 *   `entitySets`, the lower-cased sets told so far: a continuation may name one in another case (continuation-chain.js)
 */
function createDataPlanReads(tables) {
  if (!Array.isArray(tables) || !tables.every((name) => typeof name === 'string')) throw new TypeError('createDataPlanReads: tables lists the logical names of the tables planned');
  const planned = new Set(tables); // its own: a caller that changes its list afterwards widens nothing
  const ids = new Map(); // lower-cased set -> id column
  const entitySets = [];
  return Object.freeze({
    entitySets,
    observe(url, answer) {
      const asked = DEFINITION_URL.exec(url);
      const body = answer && answer.status === 200 ? answer.body : null;
      if (!asked || !planned.has(asked[1]) || !body || body.LogicalName !== asked[1]) return;
      const at = rowsAt(body);
      if (at === null) return;
      ids.set(at.set.toLowerCase(), at.id);
      entitySets.push(at.set.toLowerCase());
    },
    refusal(root, path, query) {
      const options = root === HOSTED_READ_ROOT ? optionsOf(query) : null;
      if (options !== null) {
        const names = [...options.keys()].sort().join();
        for (const read of READS) {
          const at = read.path.exec(path);
          if (at && read.options.includes(names) && (at[1] === undefined || planned.has(at[1]))) return null;
        }
        const asked = path === 'sdkmessagefilters' && names === '$filter,$select' && options.get('$select') === 'sdkmessagefilterid' ? TAKES_BULK.exec(options.get('$filter')) : null;
        if (asked && planned.has(asked[1])) return null;
        const id = ENTITY_SET.test(path) ? ids.get(path.toLowerCase()) : undefined;
        if (id !== undefined && isLookup(options, id)) return null;
      }
      return `'${path}' is not a read the sample-data plan sends`;
    },
  });
}

/**
 * The `$skiptoken` of a next-page link that goes on with the lookup `first` started, or null for any other link: another set (whatever its
 * case), other columns or another filter, or no token (that is `first` itself). The caller refuses a token it has followed.
 * @param {string} first the URL of the lookup's first page
 * @param {unknown} link its page's `@odata.nextLink`
 */
function nextPageOf(first, link) {
  if (typeof link !== 'string') return null;
  const [from, to] = [first, link].map((url) => {
    const [at] = url.split('?', 1);
    const slash = at.lastIndexOf('/') + 1;
    return { root: at.slice(0, slash).toLowerCase(), set: at.slice(slash).toLowerCase(), options: optionsOf(url.slice(at.length + 1)) };
  });
  if (!from.options || !to.options || from.root !== to.root || from.set !== to.set || to.options.size !== 3) return null;
  return ['$select', '$filter'].every((name) => from.options.get(name) === to.options.get(name)) ? to.options.get('$skiptoken') || null : null;
}

module.exports = { createDataPlanReads, rowsAt, nextPageOf, optionsOf, HOSTED_READ_ROOT };
