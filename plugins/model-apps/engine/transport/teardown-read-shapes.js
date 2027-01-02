'use strict';
// What the teardown preview (app.teardown.plan) may send to Dataverse: a bodyless GET, on the session's pinned origin and the SDK's
// API root, to a TARGET in the preview's own closed list - an entity set, or a Function bound to one, each listed by name, never
// matched by a pattern. A recording holds the reads one environment happened to answer, not every read the code can send (a live run
// reached one the recordings never held, and a policy admitted read-by-read from them refused it), so the list is the code's: an
// inventory test (scripts/tests/teardown-plan-read-inventory.test.js) extracts every target the preview's read path can request -
// the planner's own code, the helpers it calls, and the SDK members its facade exposes - and fails when the code can request a target
// this list lacks, or the list holds one nothing requests. What a static reading cannot see (inside the vendored SDK) is listed
// there by hand with the reason.
//
// The download's policy (read-policy.js ENTITY_SET_SHAPES) is not widened for the preview, and the preview's list is not the
// download's: a session is made for one operation (read-policy.js), and nothing a request carries moves it to the other's list.
//
// What is judged here, on the path and query after the API root (read-policy.js has already refused another method, a body, another
// origin or root, a character no read carries and a percent-encoded or spaced path; it judges the headers after):
//   <set>  |  <set>(<GUID>)                                  a listed entity set, its collection or one row of it
//   <set>/Microsoft.Dynamics.CRM.<Function>()                a listed Function bound to that set's collection, without parameters
//   EntityDefinitions(LogicalName='<name>') | EntityDefinitions(<GUID>)   the table metadata the SDK reads an entity set's name from
//   EntityDefinitions(LogicalName='<name>')/Attributes(LogicalName='<name>')   one column
//   RelationshipDefinitions[(<GUID>)][/<the cast to one of the two kinds>]   relationships
//   WhoAmI()  |  RetrieveDependenciesForDelete(ObjectId=<GUID>,ComponentType=<n>)  |  RetrieveTotalRecordCount(EntityNames=['<name>',...])
//   appmodules(<GUID>)/Microsoft.Dynamics.CRM.RetrieveUnpublished()   one app as saved
//   EntityDefinitions                                        the list of tables, which alone proves that one is not there (teardown/preflight.js)
// The set's name is matched in any case (the Web API resolves it ignoring case, and the service may frame a continuation link in
// another case than the request it continues, as read-policy.js ENTITY_SEGMENT says); a Function's name, a metadata set and a key are
// matched exactly. Nothing else is a target: no `$batch`, no other unbound Function, no navigation past the set or Function, no
// `$value`. The query's option NAMES are the read options, each at most once and unencoded; their VALUES - the columns, filter,
// expansion and paging - are not pinned: an option only narrows or shapes what a GET of an admitted target answers. Continuation
// links are judged the same way, after the session's continuation chain (continuation-chain.js) has checked that each is the next
// link of a chain it issued.
// See https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query-data-web-api for the options and
// https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/retrieveunpublishedmultiple for the Function.

const deepFreeze = (value) => {
  for (const key of Reflect.ownKeys(value)) {
    const inner = value[key];
    if (inner !== null && typeof inner === 'object') deepFreeze(inner);
  }
  return Object.freeze(value);
};

// The SDK builds every Web API URL on this root (scripts/vendor/cds-maker-sdk.core.cjs), and the preview's own reads go through
// the SDK's Dataverse client (`apiUrl`, `get`), so it is the one root the preview's reads leave on.
const API_ROOT = '/api/data/v9.0/';
const UNPUBLISHED_MULTIPLE = 'Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()';
const UNPUBLISHED = 'Microsoft.Dynamics.CRM.RetrieveUnpublished()';
// The targets, derived from the code by the inventory test. Each list is closed and sorted; the metadata set is the SDK's.
const TEARDOWN_PLAN_TARGETS = deepFreeze({
  entitySets: ['appactions', 'appmodulecomponents', 'appmodules', 'controlconfigurations', 'roles', 'sitemaps', 'solutioncomponents', 'solutions', 'systemforms', 'systemusers', 'webresourceset', 'workflows'],
  functions: [
    `appmodules/${UNPUBLISHED_MULTIPLE}`,
    `savedqueries/${UNPUBLISHED_MULTIPLE}`,
    `savedqueryvisualizations/${UNPUBLISHED_MULTIPLE}`,
    `sitemaps/${UNPUBLISHED_MULTIPLE}`,
    `systemforms/${UNPUBLISHED_MULTIPLE}`,
    `uxagentprojects/${UNPUBLISHED_MULTIPLE}`,
  ],
  // One row as saved, by its id.
  rowFunctions: [`appmodules/${UNPUBLISHED}`],
  // Functions of their own, each with parameters of one shape only.
  unbound: ['RetrieveDependenciesForDelete', 'RetrieveTotalRecordCount', 'WhoAmI'],
  metadata: ['EntityDefinitions', 'RelationshipDefinitions'],
});
const READ_QUERY_OPTIONS = Object.freeze(['$select', '$filter', '$orderby', '$expand', '$top', '$skiptoken']);
// The headers a read of the preview sends besides the engine's Authorization, with their values: the HTTP client's Accept and OData
// versions, the SDK's Consistency: Strong on its metadata reads, MSCRM.IncludeUnpublished where the SDK reads a saved layer that way,
// and the form scan's page size (managed/systemform-inventory.js FORMS_PER_READ). Each a table in read-policy.js's
// READ_HEADERS shape (lower-case name -> the values admitted); a credential, a tunnelled method and a framing header are refused
// there before this table is read.
const TEARDOWN_PLAN_HEADERS = deepFreeze({
  accept: ['application/json', '*/*'],
  consistency: ['Strong'],
  'mscrm.includeunpublished': ['true'],
  'odata-maxversion': ['4.0'],
  'odata-version': ['4.0'],
  prefer: ['odata.maxpagesize=100'],
});

const GUID = '[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}';
const SET_SEGMENT = new RegExp(`^([A-Za-z]+)(?:\\((${GUID})\\))?$`);
const METADATA_SEGMENT = new RegExp(`^(EntityDefinitions)(?:\\((?:LogicalName='[a-z][a-z0-9_]*'|${GUID})\\))?$`);
const UNBOUND = new RegExp(`^(?:(WhoAmI)\\(\\)|(RetrieveDependenciesForDelete)\\(ObjectId=${GUID},ComponentType=\\d{1,6}\\)|(RetrieveTotalRecordCount)\\(EntityNames=\\['[a-z][a-z0-9_]*'(?:,'[a-z][a-z0-9_]*')*\\]\\))$`);
const RELATIONSHIPS = new RegExp(`^RelationshipDefinitions(?:\\(${GUID}\\))?(?:/Microsoft\\.Dynamics\\.CRM\\.(?:OneToMany|ManyToMany)RelationshipMetadata)?$`);
const COLUMN = /^EntityDefinitions\(LogicalName='[a-z][a-z0-9_]*'\)\/Attributes\(LogicalName='[a-z][a-z0-9_]*'\)$/;
const ROW_FUNCTIONS = new Set(TEARDOWN_PLAN_TARGETS.rowFunctions);
const SETS = new Set(TEARDOWN_PLAN_TARGETS.entitySets);
const FUNCTIONS = new Set(TEARDOWN_PLAN_TARGETS.functions);

// The target a path (after the API root) requests, or the refusal.
function targetOf(path) {
  const unbound = UNBOUND.exec(path);
  if (unbound) return { target: unbound.slice(1).find(Boolean) };
  if (RELATIONSHIPS.test(path)) return { target: 'RelationshipDefinitions' };
  if (COLUMN.test(path)) return { target: 'EntityDefinitions' };
  const [first, ...rest] = path.split('/');
  const metadata = METADATA_SEGMENT.exec(first);
  if (metadata) return rest.length === 0 && TEARDOWN_PLAN_TARGETS.metadata.includes(metadata[1]) ? { target: metadata[1] } : { refusal: `'${path}' is not a target the teardown preview reads` };
  const set = SET_SEGMENT.exec(first);
  const name = set ? set[1].toLowerCase() : '';
  if (set && rest.length === 0 && SETS.has(name)) return { target: name };
  // A Function is listed with the set it is bound to, so a set read only through one (the pages') is not a target on its own.
  const fn = `${name}/${rest.join('/')}`;
  if (set && rest.length === 1 && set[2] === undefined && FUNCTIONS.has(fn)) return { target: fn };
  if (set && rest.length === 1 && set[2] !== undefined && ROW_FUNCTIONS.has(fn)) return { target: fn };
  return { refusal: `'${rest.length ? path : first.split('(')[0]}' is not a target the teardown preview reads` };
}

/**
 * Why a request's path and query are not a read of the teardown preview, or the target it reads. `path` and `query` are as
 * read-policy.js splits them (after the API root; no percent-encoding or whitespace in the path).
 * @returns {{ refusal: string } | { target: string }}
 */
function teardownReadOf(path, query) {
  const judged = targetOf(path);
  if (judged.refusal) return judged;
  const seen = new Set();
  for (const part of query === '' ? [] : query.split('&')) {
    const at = part.indexOf('=');
    const name = at < 0 ? part : part.slice(0, at);
    if (!READ_QUERY_OPTIONS.includes(name)) return { refusal: `'${name}' is not a read query option` };
    if (seen.has(name)) return { refusal: `'${name}' is given twice` };
    seen.add(name);
  }
  return judged;
}

// What the teardown preview (app.teardown.plan, engine/teardown/page-preview.js) uses of the SDK: its table reads, its lookup of the
// app in the saved layer, and the Dataverse client's two reads and URL builder (the saved pages, layers and sitemaps, the form scan).
// `calledWith` is what it calls each SDK member WITH, measured from its code (teardown-plan-read-inventory.test.js holds it to every
// call the preview can reach, both ways): a member reads inside the SDK, where no wire target list can stop a table or option the
// preview never names, so anything else is refused unsent. resolveArtifact looks up ONE app, the run's (`boundApp`, case-insensitive).
//
// `answerMarks` are the HTTP client's two non-enumerable marks (http-client.js `deliver`: HTTP_SEND_HISTORY, HTTP_RETRY_AFTER) on
// the body of a delivered NON-success answer (a 429 it stopped waiting for, a 5xx it stopped re-sending). The preview, as the
// command line's does, reads only its status and fails the preview (it reads neither mark); a plain copy refuses any symbol key, so
// without this the whole operation would fail instead. Only these two, only as non-enumerable data properties of the `body` of a raw
// GET's answer (the Dataverse client's get and getAbsolute, never a member's) whose `status` is an integer HTTP status outside 2xx, are
// left out (withoutMarks below); any other symbol is refused as before. app.read's surface has none, and an inherited one never counts.
const TEARDOWN_PLAN_SURFACE = Object.freeze({
  members: Object.freeze(['queryRecords', 'resolveArtifact']),
  dataverse: Object.freeze(['apiUrl', 'get', 'getAbsolute']),
  calledWith: Object.freeze({
    queryRecords: Object.freeze({ text: Object.freeze(['appmodule', 'appmodulecomponent', 'sitemap', 'webresource']), options: Object.freeze(['filter', 'paginate', 'select', 'top']) }),
    resolveArtifact: Object.freeze({ text: Object.freeze(['app']), options: Object.freeze(['uniqueName']), boundApp: 'uniqueName' }),
  }),
  answerMarks: Object.freeze([Symbol.for('power-platform-skills.http-send-history'), Symbol.for('power-platform-skills.http-retry-after')]),
});

// The snapshot a raw GET's answer is handed on as (read-only-session.js ownedResult clones it): fresh objects with the same prototype
// and every own property copied by its descriptor (an accessor stays one, and the copy then refuses it), so nothing the SDK answered
// is mutated or let through. Each own property of the answer and of its body is read ONCE, by its descriptor, and the snapshot is
// built from those same descriptors WHATEVER the check decides: a Proxy that answers 429 or 204 to the check and 200, with a plain
// body, to a later read cannot turn what the check saw into a success. `marks` (a surface's own `answerMarks`) are left out of the
// body only when that snapshot is a real HTTP failure - an integer status from 100 to 599 outside 2xx - whose body's symbols are all
// approved marks held as non-enumerable data; otherwise every symbol is kept, and the copy refuses it as before. Without marks (app.read)
// the value is handed on as it always was. Nothing here throws on purpose; a Proxy whose trap throws ends in the caller's catch.
const isHttpFailure = (status) => Number.isInteger(status) && status >= 100 && status <= 599 && (status < 200 || status >= 300);
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value);
function withoutMarks(value, marks) {
  if (marks.length === 0 || !isRecord(value)) return value;
  const described = (owner) => new Map(Reflect.ownKeys(owner).map((key) => [key, Object.getOwnPropertyDescriptor(owner, key)]));
  const data = (map, key) => { const descriptor = map.get(key); return descriptor && 'value' in descriptor ? descriptor : null; };
  // `drop` are the keys left out; `body`, when given, is the body's own snapshot, put in place of the value read.
  const viewOf = (owner, map, drop, body) => {
    const view = Object.create(Object.getPrototypeOf(owner));
    for (const [key, descriptor] of map) {
      if (drop.includes(key)) continue;
      Object.defineProperty(view, key, key === 'body' && body ? { ...descriptor, value: body } : descriptor);
    }
    return view;
  };
  const outer = described(value);
  const [status, body] = [data(outer, 'status'), data(outer, 'body')];
  if (!body || !isRecord(body.value)) return viewOf(value, outer, [], null);
  const inner = described(body.value);
  const marked = [...inner.keys()].filter((key) => typeof key === 'symbol');
  const qualifies = Boolean(status) && isHttpFailure(status.value) && marked.length > 0
    && marked.every((key) => marks.includes(key) && data(inner, key) && !inner.get(key).enumerable);
  return viewOf(value, outer, [], viewOf(body.value, inner, qualifies ? marked : [], null));
}
module.exports = { teardownReadOf, TEARDOWN_PLAN_TARGETS, TEARDOWN_PLAN_HEADERS, TEARDOWN_PLAN_API_ROOT: API_ROOT, TEARDOWN_PLAN_SURFACE, withoutMarks };
