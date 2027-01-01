'use strict';
// What a read-only session may send to Dataverse. A request is admitted when it is a READ of a TARGET its operation lists:
//   - method GET, no body, addressed to the session's pinned origin under a Web API root this engine speaks (API_VERSIONS: the
//     SDK's v9.0, the engine's own v9.2; another version is another API and is refused);
//   - not a batch (`$batch`, or any other `$` resource) and no method tunnelling (X-HTTP-Method and its common spellings);
//   - its PATH one of the operation's targets (READ_TARGETS): a listed entity set's collection or one row, a listed property's value
//     of a row, a bound function listed by name for the sets it is bound to, an unbound function listed by name with its parameters,
//     or a metadata read (a table's definition, its listed navigations and attribute casts, the global choices);
//   - its QUERY made of read options only ($select, $filter, $orderby, $expand, $top and the paging $skiptoken), each at most once;
//   - its HEADERS those a read sends, by name; and signed as the check asks (below).
// A GET is not a read by being a GET: CalculateRollupField and IncrementKnowledgeArticleViewCount are Web API Functions (GETs) that
// change data (engine/contract/dataverse-operations.js), and an unbound Function with no parameters is addressed like a collection
// (`GET /WhoAmI`). So a function is admitted only by its NAME, each listed one by one - never by a pattern - and a first segment
// that is not a listed set, metadata set or function is refused.
// See https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query-data-web-api for the query options and
// https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/retrieveunpublished and
// https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/retrievesetting for the functions.
//
// GRANULARITY, and why it is the target and not the request's shape. The list names what may be read, not how: the values of the
// query options and of the headers are not pinned. A policy admitted shape by shape from recordings refused a real download the
// first time a legitimate read was not in them (a business rule's processes, read only for a solution that holds one), and every
// SDK change to a `$select` would do it again - with no safety gain, since every admitted request is a bodyless same-origin GET of a
// listed target, which an option can only narrow or shape. The list is DERIVED from the code, not collected from recordings:
// engine/tests/read-policy-inventory.test.js extracts every target in the source forms its walk recognises - literal and resolvable
// URL arguments at recognised read calls in the engine modules the operation reaches, and a literal walk of the SDK members its read
// facade exposes - and fails when one is not listed here, or when one listed here is requested by nothing. So a new read written in
// those forms fails CI, not a maker's download. CI may miss a read written in a form the walk does not recognise (an aliased receiver,
// an element access, a computed target with no path text); at run time any UNLISTED TARGET such a read sends is refused by this
// policy, which is the guarantee - it judges the requests a session sends, not the source syntax that built them, so the form itself
// is not refused and a read of a listed target in it is admitted. Each operation lists its own targets; only app.read reads through a session today.
//
// The URL is judged as the SDK frames it, which is not uniform: its query builder percent-encodes each value
// (`$filter=name%20eq%20'x'`), while some reads concatenate the query text as is (`$filter=appmoduleid eq <id>`, a literal space),
// and the port sends either as given. So the PATH must be literal (no percent-encoding, no whitespace) and is matched exactly but for
// a listed entity set's name, which is matched in any case (the Web API resolves an entity set's name ignoring case, and the service
// may frame a continuation link in another case than the request it continues); the QUERY may carry a literal space but no other
// whitespace or control character, and its option NAMES are matched exactly (a percent-encoded `%24select` is refused).
//
// A continuation (@odata.nextLink) is judged as any other request - the service builds it on the same API root with the same options
// and a $skiptoken - and, besides, must be one the session's answers issued (continuation-chain.js, which folds the case of exactly
// the entity sets this policy lists).
//
// The two checks it offers share one rule and differ only in who signs:
//   admitCall(scope, request)  the caller's request, before the HTTP client signs it: a caller-supplied Authorization (or any
//                              credential or impersonation header) is refused here, so the engine's own signature is the only one;
//   admitSend(scope, request)  the request as it leaves, at the final send of EVERY attempt (retries and the 401 refresh included):
//                              exactly one Authorization, the engine's.
// Both have the signature of the per-send admission check the HTTP client takes (`admitScope(scope, { method, url, body, headers })`),
// and both ignore the scope: read-only is a property of the session and nothing a request carries can widen it.
//
// A session its HOST signs (a hosting service's read run bound to an issuance: ports/credentials.js, ports/http.js) is made with
// `signing: { mode: 'host', issuanceId }`. Its admitSend then requires NO Authorization, in any letter case - the host adds the
// signature outside JavaScript - and it gains
//   admitImage(scope, image)   the immutable image the http port is handed, at the hand-off of every attempt: frozen plain data of
//                              exactly the image's members, naming the run's issuance, for the Dataverse audience, its headers frozen
//                              [name, value] pairs - each judged as a header is, so a name given twice is refused as in an object -
//                              and then held to the same read rule.
// Without `signing` the policy is the engine-signed one above, unchanged.
//
// The policy is the OPERATION's: `app.read` is held to the download's shapes above, `app.teardown.plan` to the preview's own closed
// list of targets, on the SDK's one API root, with the read options and headers its code sends (teardown-read-shapes.js), and a hosted
// engine's `data.plan` and `app.list` to the reads made for the one run (hosted-reads.js). They
// share the checks before the path - the method, the body, the origin, the characters, the API root - and the header rule's
// refusals of a credential, a tunnelled method and a framing header. A session is made for one operation, and nothing a request
// carries can move it to the other's.

const { FORBIDDEN_REQUEST_HEADERS, FRAMING_REQUEST_HEADERS, METHOD_OVERRIDE_HEADERS, BOUND_READ_RULES, takeBoundRead } = require('../ports/http.js');
const { teardownReadOf, TEARDOWN_PLAN_TARGETS, TEARDOWN_PLAN_HEADERS, TEARDOWN_PLAN_API_ROOT, TEARDOWN_PLAN_SURFACE } = require('./teardown-read-shapes.js');

const WRITE_REFUSED = 'READ_ONLY_SESSION_WRITE_REFUSED';

const freezeAll = (object) => Object.freeze(Object.fromEntries(Object.entries(object).map(([k, v]) => [k, Object.freeze(v)])));

// app.read's targets: the model-app download (engine/operations/app-read.js) - the app and its components, the solutions that hold
// it, the artifacts it references, its settings, actions, page projects and theme, and the metadata of its tables. Where each comes
// from is the inventory test's to say; a hole the source computes (a set picked from a table, a cast from a list) is accounted
// there by name.
const APP_READ_TARGETS = Object.freeze({
  // <set> or <set>(<id>), any read query options.
  entitySets: Object.freeze([
    'agentconversationmessages', 'appactions', 'appmodulecomponents', 'appmodules', 'appsettings', 'fieldpermissions',
    'fieldsecurityprofiles', 'organizations', 'publishers', 'savedqueries', 'savedqueryvisualizations', 'settingdefinitions', 'sitemaps',
    'solutioncomponents', 'solutions', 'systemforms', 'uxagentprojectfiles', 'uxagentprojects',
    'webresourceset', 'workflows',
  ]),
  // <set>(<id>)/<property>/$value: a file column's content.
  rowValues: freezeAll({ uxagentprojectfiles: ['filecontent'] }),
  // <set>/<function>() or <set>(<id>)/<function>(), without parameters: bound functions, each with its binding and its sets.
  boundFunctions: Object.freeze({
    'Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple': freezeAll({
      binding: 'collection',
      sets: ['appmodules', 'appsettings', 'savedqueries', 'savedqueryvisualizations', 'sitemaps', 'systemforms'],
    }),
    'Microsoft.Dynamics.CRM.RetrieveUnpublished': freezeAll({ binding: 'row', sets: ['systemforms'] }),
  }),
  // <function>(<Name>='<value>',...): unbound functions, each with its parameters in order, inline, each a quoted name; the first
  // `required` are always given. RetrieveSetting is the theme capture's (with --include-capabilities):
  // `RetrieveSetting(SettingName='CustomThemeDefinition',AppUniqueName='contoso_app')`.
  unboundFunctions: Object.freeze({
    RetrieveSetting: Object.freeze({ parameters: Object.freeze(['SettingName', 'AppUniqueName']), required: 1 }),
  }),
  // EntityDefinitions(<id>) | EntityDefinitions(LogicalName='<name>') [/<navigation>[(LogicalName='<name>')][/<cast>]], and
  // GlobalOptionSetDefinitions: a navigation's key and a cast only under Attributes.
  metadata: Object.freeze({
    entityNavigations: Object.freeze(['Attributes', 'ManyToManyRelationships', 'ManyToOneRelationships', 'OneToManyRelationships']),
    attributeCasts: Object.freeze([
      'Boolean', 'DateTime', 'Decimal', 'Double', 'File', 'Image', 'Integer', 'Lookup', 'Memo', 'Money', 'MultiSelectPicklist', 'Picklist',
      'State', 'Status', 'String',
    ].map((kind) => `Microsoft.Dynamics.CRM.${kind}AttributeMetadata`)),
    globalOptionSets: true,
  }),
});

const API_VERSIONS = Object.freeze(['v9.0', 'v9.2']);
const READ_QUERY_OPTIONS = Object.freeze(['$select', '$filter', '$orderby', '$expand', '$top', '$skiptoken']);
// The headers a read sends besides the engine's Authorization, by name (in any casing): the HTTP client's Accept and OData
// versions, Consistency on the metadata and configuration reads, MSCRM.IncludeUnpublished on the unpublished-customization reads.
// Their values are not pinned (see GRANULARITY above): none of them can make a GET write.
const READ_HEADERS = Object.freeze(['accept', 'consistency', 'mscrm.includeunpublished', 'odata-maxversion', 'odata-version']);
// Every name the Web API reads as "use this other method": X-HTTP-Method is Dataverse's own; the other two are the common
// spellings a proxy or framework in front of it may honour. The port's own list (ports/http.js), so a bound read refuses the same.
const TUNNEL_HEADERS = METHOD_OVERRIDE_HEADERS;
// The code of a host-signed read whose image is not the one its session admitted (run-transport.js has the same): it ends the run.
const SIGNER_BINDING_MISMATCH = 'SESSION_SIGNER_BINDING_MISMATCH';

const GUID = '[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}';
const ENTITY_SEGMENT = new RegExp(`^([A-Za-z][A-Za-z0-9_]*)(?:\\((${GUID})\\))?$`);
const ENTITY_BY_ID = new RegExp(`^EntityDefinitions\\(${GUID}\\)$`);
const BY_LOGICAL_NAME = /^\(LogicalName='[a-z][a-z0-9_]*'\)$/;
// A function call segment: its name, then its parameter text between the parentheses.
const FUNCTION_SEGMENT = /^([A-Za-z][A-Za-z0-9_.]*)\((.*)\)$/;
const PARAMETER = /^([A-Za-z]+)='([A-Za-z][A-Za-z0-9_]*)'$/;
const API_ROOT = new RegExp(`^/api/data/(${API_VERSIONS.map((v) => v.replace('.', '\\.')).join('|')})/`);
// Characters no admitted URL carries anywhere: controls and every whitespace but the plain space (a request line cannot hold
// them), a fragment, a backslash (some stacks read it as '/').
const NEVER_IN_URL = /[\0-\x1f\x7f#\\]|[^\S ]/;
// What a PATH never carries besides: a space or a percent-encoding - the path is matched as the literal text of the targets.
const NEVER_IN_PATH = /[ %]/;
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
// What the explicit managed download (--include-managed) reads beyond app.read's own targets: its restore proves each declaration
// the binding store names against the environment (scripts/lib/declared-*-io.js) through the run's own read-only session. Kept
// apart from APP_READ_TARGETS and out of OPERATION_READS, so a plain download is held to exactly its own list, and a session is
// widened only when it is made for a managed LOCAL app.read (createReadPolicy `managed`). Each one is a target a managed download
// golden requests (scripts/tests/download-oracle-managed.test.js holds the list to them both ways):
//   connectionreferences, environmentvariabledefinitions, environmentvariablevalues   managed-configuration
//   customapis, customapirequestparameters, customapiresponseproperties              managed-custom-api
//   RetrieveProvisionedLanguages() (unbound, no parameters; the Custom API label proof) managed-custom-api
//     https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/retrieveprovisionedlanguages
//   RetrieveUnpublished bound to a view or a chart row   managed-views-charts, managed-stale-view, managed-store-changed
//   RetrieveProcessWithWfomJson bound to a workflow row  managed-rule
//   businessunits, roles, roleprivilegescollection       managed-persona (a flow's securityRoles persona, proved from its role)
//   privileges (a held privilege's name, for the reason a persona is left out)  managed-persona-refused
//   appmodules(<id>)/appmoduleroles_association          managed-persona (whether the app is associated with the role)
//   EntityDefinitions, no key (every table's privileges)  managed-persona
// A duplicate-detection rule is never restored, so its restore reads none. RetrieveProcessWithWfomJson is sent with no parentheses
// (`workflows(<id>)/Microsoft.Dynamics.CRM.RetrieveProcessWithWfomJson`), so it is listed `bare`, and admitted only in that form.
const MANAGED_READ_ADDITIONS = Object.freeze({
  entitySets: Object.freeze([
    'businessunits', 'connectionreferences', 'customapirequestparameters', 'customapiresponseproperties', 'customapis',
    'environmentvariabledefinitions', 'environmentvariablevalues', 'privileges', 'roleprivilegescollection', 'roles',
  ]),
  // <set>(<id>)/<navigation>: a collection-valued navigation of one row, any read query options. app.read reads none.
  rowNavigations: freezeAll({ appmodules: ['appmoduleroles_association'] }),
  // EntityDefinitions with no key and nothing after it: every table's definition, as the query options select.
  metadata: Object.freeze({ entityDefinitions: true }),
  boundFunctions: Object.freeze({
    'Microsoft.Dynamics.CRM.RetrieveUnpublished': freezeAll({ binding: 'row', sets: ['savedqueries', 'savedqueryvisualizations'] }),
    'Microsoft.Dynamics.CRM.RetrieveProcessWithWfomJson': freezeAll({ binding: 'row', sets: ['workflows'], bare: true }),
  }),
  unboundFunctions: Object.freeze({
    RetrieveProvisionedLanguages: Object.freeze({ parameters: Object.freeze([]), required: 0 }),
  }),
});
const MANAGED_READ_TARGETS = Object.freeze({
  ...APP_READ_TARGETS,
  entitySets: Object.freeze([...APP_READ_TARGETS.entitySets, ...MANAGED_READ_ADDITIONS.entitySets].sort()),
  rowNavigations: MANAGED_READ_ADDITIONS.rowNavigations,
  metadata: Object.freeze({ ...APP_READ_TARGETS.metadata, ...MANAGED_READ_ADDITIONS.metadata }),
  unboundFunctions: Object.freeze({ ...APP_READ_TARGETS.unboundFunctions, ...MANAGED_READ_ADDITIONS.unboundFunctions }),
  boundFunctions: Object.freeze({
    ...APP_READ_TARGETS.boundFunctions,
    ...Object.fromEntries(Object.entries(MANAGED_READ_ADDITIONS.boundFunctions).map(([name, added]) => [name, own(APP_READ_TARGETS.boundFunctions, name)
      ? freezeAll({ ...APP_READ_TARGETS.boundFunctions[name], sets: [...APP_READ_TARGETS.boundFunctions[name].sets, ...added.sets].sort() })
      : added])),
  }),
});
const MANAGED_READS = Object.freeze({
  targets: MANAGED_READ_TARGETS,
  refusal: (root, path, query, headers, signed) => pathRefusal(path, MANAGED_READ_TARGETS) || queryRefusal(query) || headersRefusal(headers, signed, READ_HEADERS),
});
// The hosted sample-data plan's (build/live-data-plan.js), the hosted search for an app's (read/saved-app.js) and the hosted teardown preview's
// (teardown/inventory-discover.js). Their reads are judged by what is
// made for each run (hosted-reads.js, native-views.js), so there is no list of targets here, nor of entity sets.
const DATA_PLAN_TARGETS = Object.freeze({ entitySets: Object.freeze([]) });
const DATA_PLAN_HEADERS = Object.freeze(READ_HEADERS.filter((name) => name !== 'mscrm.includeunpublished'));
// What each is handed of the SDK (read-only-session.js): the Dataverse client's reads alone. Each reads a delivered failure by its
// status, as the teardown preview does, so the client's marks on one are left out alike.
const DATA_PLAN_SURFACE = Object.freeze({
  members: Object.freeze([]),
  dataverse: Object.freeze(['apiUrl', 'get', 'getAbsolute']),
  answerMarks: TEARDOWN_PLAN_SURFACE.answerMarks,
});
// Each operation a read-only session is made for, with its own rule for what is left of a read once the checks every read shares
// have passed (the method, the body, the origin, the characters, a Web API root): `targets` its list (the entity sets of which a
// continuation folds the case: continuation-chain.js), `refusal(root, path, query, headers, signed)` why the rest is not a read of
// them. app.read's list is above; app.teardown.plan's, with its query and header rules, is teardown-read-shapes.js's.
const OWN_READS = Object.freeze({
  targets: DATA_PLAN_TARGETS, ownReads: true,
  refusal: (root, path, query, headers, signed, reads) => reads.refusal(root, path, query) || headersRefusal(headers, signed, DATA_PLAN_HEADERS),
});
const OPERATION_READS = Object.freeze({
  'app.read': Object.freeze({
    targets: APP_READ_TARGETS,
    refusal: (root, path, query, headers, signed) => pathRefusal(path, APP_READ_TARGETS) || queryRefusal(query) || headersRefusal(headers, signed, READ_HEADERS),
  }),
  'app.teardown.plan': Object.freeze({
    targets: TEARDOWN_PLAN_TARGETS,
    refusal: (root, path, query, headers, signed) => {
      if (root !== TEARDOWN_PLAN_API_ROOT) return `it is not under the API root the preview reads (${TEARDOWN_PLAN_API_ROOT})`;
      if (NEVER_IN_PATH.test(path)) return 'its path is percent-encoded or carries a space';
      return teardownReadOf(path, query).refusal || headersRefusal(headers, signed, TEARDOWN_PLAN_HEADERS);
    },
  }),
  'data.plan': OWN_READS,
  'app.list': OWN_READS,
});
// The teardown preview has two forms: the command line's, held to the list above, and a hosted engine's, held to the reads made for its run.
const readsOf = (operation, reads) => (operation === 'app.teardown.plan' && reads !== null ? OWN_READS : OPERATION_READS[operation]);
const OPERATIONS = Object.freeze(Object.keys(OPERATION_READS));
const READ_TARGETS = Object.freeze(Object.fromEntries(OPERATIONS.map((operation) => [operation, OPERATION_READS[operation].targets])));

// How each operation's sessions retry and wait, by the host's profile: run-transport.js openSession's gated settings, the one place
// a session is told to re-send a safe read or to wait outside the run's throttle budget. On the LOCAL profile each operation
// retries and waits as the command it stands for did, so the maker sees no new wait, line or refusal:
//   - app.read is the download (scripts/download-model-app.js), whose older client had no throttle budget: a Retry-After capped at
//     a minute an attempt, a long ask waited at that cap and the read tried again, no budget line said. Its re-sends need no
//     setting here: the host's reading gives each failure the older socket's words (legacy-request.js takeReading), and the client
//     re-sends a diagnosed failure by them (scripts/tests/run-transport-node-parity.test.js, download-retry-parity.test.js).
//   - app.teardown.plan is the teardown's dry run, whose client had no budget either (scripts/teardown-model-app.js makeSdk), and
//     whose reads retried a reset read too (answer-evidence.js mayResendSafeRead): this policy admits only bodyless GETs, so a
//     repeat cannot apply anything.
// A HOSTING host stands for no older command: app.read draws its waits from the run's budget, the engine's own rule; the preview
// keeps the command line's waits wherever it runs, its plan being the same plan. data.plan, app.list and the hosted teardown preview read
// through a session on a hosted engine only, so they have the one rule: a reset read is tried again, and its waits come out of the run's budget.
const OWN_READS_SETTINGS = Object.freeze({ resendSafeReads: true, throttleBudget: true });
const SESSION_SETTINGS = Object.freeze({
  'app.read': freezeAll({ local: { resendSafeReads: false, throttleBudget: false }, hosting: { resendSafeReads: false, throttleBudget: true } }),
  'app.teardown.plan': freezeAll({ local: { resendSafeReads: true, throttleBudget: false }, hosting: { resendSafeReads: true, throttleBudget: false } }),
  'data.plan': freezeAll({ hosting: OWN_READS_SETTINGS }),
  'app.list': freezeAll({ hosting: OWN_READS_SETTINGS }),
});

// Why the metadata path is not a listed metadata read, or null.
function metadataRefusal(first, rest, path, { metadata }) {
  const refusal = `'${path}' is not a metadata read this operation sends`;
  if (first === 'GlobalOptionSetDefinitions') return metadata.globalOptionSets && rest.length === 0 ? null : refusal;
  if (first === 'EntityDefinitions') return metadata.entityDefinitions === true && rest.length === 0 ? null : refusal;
  const byName = first.startsWith('EntityDefinitions(') && BY_LOGICAL_NAME.test(first.slice('EntityDefinitions'.length));
  if (!byName && !ENTITY_BY_ID.test(first)) return refusal;
  if (rest.length === 0) return null;
  const [navigationSegment, cast, ...beyond] = rest;
  const open = navigationSegment.indexOf('(');
  const navigation = open < 0 ? navigationSegment : navigationSegment.slice(0, open);
  const key = open < 0 ? '' : navigationSegment.slice(open);
  if (!metadata.entityNavigations.includes(navigation) || beyond.length) return refusal;
  if (navigation !== 'Attributes') return key === '' && cast === undefined ? null : refusal;
  if (key !== '' && !BY_LOGICAL_NAME.test(key)) return refusal;
  return cast === undefined || metadata.attributeCasts.includes(cast) ? null : refusal;
}

// Why an unbound function call is not a listed one with its parameters, or null.
function unboundRefusal(name, text, { unboundFunctions }) {
  if (!own(unboundFunctions, name)) return `'${name}' is not a resource or function this operation reads`;
  const { parameters, required } = unboundFunctions[name];
  const given = text === '' ? [] : text.split(',');
  let next = 0;
  for (const part of given) {
    const m = PARAMETER.exec(part);
    if (!m) return `the parameters of ${name} are not quoted names`;
    const at = parameters.indexOf(m[1], next);
    if (at < 0) return `${name} is not read with ${m[1]} there`;
    next = at + 1;
  }
  return given.length >= required && parameters.slice(0, required).every((p, i) => given[i] && given[i].startsWith(`${p}=`))
    ? null
    : `${name} is read with ${parameters.slice(0, required).join(', ')}`;
}

// Why the path (after the API root) is not one of the operation's targets, or null.
function pathRefusal(path, targets) {
  if (NEVER_IN_PATH.test(path)) return 'its path is percent-encoded or carries a space';
  const [first, ...rest] = path.split('/');
  if (first === '$batch') return 'it is a batch; a read session sends one request at a time';
  if (first.startsWith('$')) return `'${first}' is not a resource this operation reads`;
  if (/^(EntityDefinitions|GlobalOptionSetDefinitions)\b/.test(first)) return metadataRefusal(first, rest, path, targets);
  const entity = ENTITY_SEGMENT.exec(first);
  const set = entity ? entity[1].toLowerCase() : null;
  if (entity && targets.entitySets.includes(set)) {
    const keyed = entity[2] !== undefined;
    if (rest.length === 0) return null;
    if (rest.length === 1) {
      const call = FUNCTION_SEGMENT.exec(rest[0]);
      if (!call && keyed && own(targets, 'rowNavigations') && own(targets.rowNavigations, set) && targets.rowNavigations[set].includes(rest[0])) return null;
      // A function listed `bare` is admitted only as sent with no parentheses, every other only with empty ones (MANAGED_READ_ADDITIONS).
      const name = call ? (call[2] === '' ? call[1] : null) : rest[0];
      const listed = name !== null && own(targets.boundFunctions, name) ? targets.boundFunctions[name] : null;
      const bound = listed && (listed.bare === true) === !call ? listed : null;
      if (bound && bound.sets.includes(set) && (bound.binding === 'row') === keyed) return null;
      return `'${path}' is not a read of ${set} this operation sends`;
    }
    if (rest.length === 2 && keyed && rest[1] === '$value' && own(targets.rowValues, set) && targets.rowValues[set].includes(rest[0])) return null;
    return `'${path}' is not a read of ${set} this operation sends`;
  }
  const call = FUNCTION_SEGMENT.exec(first);
  if (call && rest.length === 0) return unboundRefusal(call[1], call[2], targets);
  return `'${first.split('(')[0]}' is not a resource this operation reads`;
}

// Why the query is not made of read options, or null. Option NAMES are compared as the SDK writes them (`$select=...`, unencoded);
// a name that is percent-encoded, repeated or not a read option is refused. The values are left as framed (see the header).
function queryRefusal(query) {
  if (query === '') return null;
  const seen = new Set();
  for (const part of query.split('&')) {
    const at = part.indexOf('=');
    const name = at < 0 ? part : part.slice(0, at);
    if (!READ_QUERY_OPTIONS.includes(name)) return `'${name}' is not a read query option`;
    if (seen.has(name)) return `'${name}' is given twice`;
    seen.add(name);
  }
  return null;
}

// Why the headers are not a read's, or null. Only own, enumerable, string-valued data properties are read, once. `allowed` is
// what the operation's reads may send: a list of names whose values are not pinned (READ_HEADERS, the download's: see GRANULARITY),
// or a table of names each with the values it may carry (TEARDOWN_PLAN_HEADERS, the preview's closed list). `signed` is who signs:
// false the caller's request (no Authorization: the engine signs), true the engine's send (exactly one Authorization, its own),
// 'host-caller' the caller's request of a run its host signs (none: the host signs), or 'host' a read its host signs as it leaves
// (none in any letter case: the host adds it outside JavaScript). A host-signed read's image gives its headers as frozen [name,
// value] pairs in their wire order (ports/http-signed.js); each pair is judged as one header, and a name given twice in any letter
// case is refused as it is in an object (BOUND_READ_RULES.repeatable lists none), which the port takes the same way.
function headersRefusal(headers, signed, allowed = READ_HEADERS) {
  if (headers === undefined || headers === null) return signed === true ? 'it is not signed' : null;
  const listed = headerList(headers, signed);
  if (typeof listed === 'string') return listed;
  let authorization = 0;
  const named = new Set();
  const repeatable = signed === 'host' && Array.isArray(headers) ? BOUND_READ_RULES.repeatable : [];
  for (const entry of listed) {
    // An entry that could not be read is refused where it stands, after the ones before it were judged, as they always were.
    if (!Array.isArray(entry)) return entry.why;
    const [name, value] = entry;
    const lower = name.toLowerCase();
    if (TUNNEL_HEADERS.includes(lower)) return `it tunnels a method through ${name}`;
    if (FORBIDDEN_REQUEST_HEADERS.includes(lower)) return `it carries ${name}, a credential or impersonation header`;
    if (FRAMING_REQUEST_HEADERS.includes(lower)) return `it sets ${name}, which only the transport frames`;
    if (lower === 'authorization') {
      if (signed === 'host') return 'it carries an Authorization; its host signs';
      if (signed === 'host-caller') return 'it carries its own Authorization; its host signs';
      if (!signed) return 'it carries its own Authorization; only the engine signs';
      authorization += 1;
      continue;
    }
    const values = Array.isArray(allowed) ? (allowed.includes(lower) ? null : undefined) : own(allowed, lower) ? allowed[lower] : undefined;
    if (values === undefined) return `${name} is not a header a read sends`;
    if (named.has(lower) && !repeatable.includes(lower)) return `it sends ${name} twice`;
    named.add(lower);
    if (values !== null && !values.includes(value)) return `${name}: ${value} is not a value a read sends`;
  }
  if (signed === true && authorization !== 1) return authorization ? 'it is signed twice' : 'it is not signed';
  return null;
}

// The headers as [name, value] pairs in their order - the first that cannot be read ends the list as { why } - or why none can.
// An object's own enumerable string-valued data properties; in 'host' mode also a frozen list of frozen pairs (a host-signed
// read's image), each read by own descriptor - an accessor, a hole, an inherited or an extra member, or a pair that is not two
// strings, is refused, and no getter runs.
function headerList(headers, signed) {
  if (typeof headers !== 'object') return 'its headers are not an object';
  if (Array.isArray(headers)) return signed === 'host' ? pairList(headers) : 'its headers are not an object';
  if (Object.getOwnPropertySymbols(headers).length) return 'its headers carry a symbol key';
  const listed = [];
  for (const name of Object.getOwnPropertyNames(headers)) {
    const descriptor = Object.getOwnPropertyDescriptor(headers, name);
    if (!('value' in descriptor) || !descriptor.enumerable) return [...listed, { why: `its header ${name} is not a plain value` }];
    if (typeof descriptor.value !== 'string') return [...listed, { why: `its header ${name} is not text` }];
    listed.push([name, descriptor.value]);
  }
  return listed;
}

// A list's own items by descriptor, or null when it is not a frozen list of exactly its indexes and `length`.
function ownItems(list, size) {
  if (!Object.isFrozen(list)) return null;
  const keys = Reflect.ownKeys(list);
  const length = Object.getOwnPropertyDescriptor(list, 'length').value;
  if ((size !== undefined && length !== size) || keys.length !== length + 1) return null;
  const items = [];
  for (let i = 0; i < length; i += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(list, String(i));
    if (descriptor === undefined || !('value' in descriptor)) return null;
    items.push(descriptor.value);
  }
  return items;
}

function pairList(headers) {
  const items = ownItems(headers);
  if (items === null) return 'its header pairs are not a frozen list';
  const listed = [];
  for (const item of items) {
    const pair = Array.isArray(item) ? ownItems(item, 2) : null;
    if (pair === null || typeof pair[0] !== 'string' || typeof pair[1] !== 'string') return [...listed, { why: 'a header is not a frozen [name, value] pair of text' }];
    listed.push([pair[0], pair[1]]);
  }
  return listed;
}

/**
 * Why a request is not a read of one of the operation's targets, or null when it is. Pure; reads each field of `request` once.
 * @param {{ method: unknown, url: unknown, headers?: unknown, body?: unknown }} request
 * @param {{ origin: string, signed: boolean | 'host' | 'host-caller', operation: string }} at `origin` the pinned environment origin;
 *   `signed` whether the request is the one leaving (exactly one Authorization) or the caller's (none), or 'host' / 'host-caller'
 *   the same two of a read its host signs (none either way); `operation` whose targets (OPERATION_READS);
 *   one that is not listed, or none, is refused; `managed` (app.read only) adds a managed restore's targets (MANAGED_READ_ADDITIONS);
 *   `reads` (a row with `ownReads` only) is its session's own (hosted-reads.js)
 * @returns {string | null}
 */
function readShapeRefusal(request, { origin, signed, operation, managed = false, reads = null }) {
  if (typeof operation !== 'string' || !own(OPERATION_READS, operation)) return `no read policy is made for ${String(operation)}`;
  if (managed !== false && (managed !== true || operation !== 'app.read')) return `no managed read policy is made for ${operation}`;
  if (request === null || typeof request !== 'object') return 'it is not a request';
  const { method, url, headers, body } = request;
  if (method !== 'GET') return `${String(method)} is not a read`;
  if (!(body === undefined || body === null || body === '')) return 'a read carries no body';
  if (typeof url !== 'string' || !url.startsWith(`${origin}/`)) return 'it is not addressed to this session\'s environment';
  if (NEVER_IN_URL.test(url)) return 'its URL carries a character no read does';
  const rest = url.slice(origin.length);
  const root = API_ROOT.exec(rest);
  if (!root) return `it is not under a Web API root this session speaks (${API_VERSIONS.join(', ')})`;
  const target = rest.slice(root[0].length);
  const question = target.indexOf('?');
  const path = question < 0 ? target : target.slice(0, question);
  const query = question < 0 ? '' : target.slice(question + 1);
  return (managed ? MANAGED_READS : readsOf(operation, reads)).refusal(root[0], path, query, headers, signed, reads);
}

/**
 * The read-only policy of one session of `operation`, for the pinned `origin`.
 * @param {{ origin: string, operation: string, makeError: (code: string, message: string) => Error, profile?: 'local' | 'hosting' }}
 *   options `operation` the one operation whose targets the session is held to; one that is not listed, or none, is refused when
 *   the policy is made. `profile` the host's (default hosting), which picks how the session retries and waits (SESSION_SETTINGS).
 *   `managed` adds the managed restore's targets (MANAGED_READ_ADDITIONS), only to app.read on the local profile (the explicit
 *   managed download's): anything else asking for it is refused when the policy is made, so a hosting run is never widened.
 *   `reads` (a row with `ownReads` only, and always) its run's own (hosted-reads.js): the policy then has `observe(url, answer)`, told each answer.
 *   `signing` { mode: 'host', issuanceId } for a hosting run its host signs (see the header); none for the engine's own
 * @returns {Readonly<{ origin: string, operation: string, entitySets: ReadonlyArray<string>, resendSafeReads: boolean,
 *   throttleBudget: boolean, admitCall(scope: unknown, request: object): void, admitSend(scope: unknown, request: object): void,
 *   linkRefusal(url: string): (string | null), admitImage?(scope: unknown, image: object): void }>}
 */
function createReadPolicy({ origin, operation, makeError, profile = 'hosting', managed = false, signing = undefined, reads = null } = {}) {
  if (typeof origin !== 'string' || !/^https:\/\/[^/]+$/.test(origin)) throw new TypeError('createReadPolicy: origin is a pinned https origin');
  if (typeof operation !== 'string' || !own(OPERATION_READS, operation)) throw new TypeError(`createReadPolicy: operation is ${OPERATIONS.join(' or ')}`);
  if (typeof makeError !== 'function') throw new TypeError('createReadPolicy: makeError is required');
  if (profile !== 'local' && profile !== 'hosting') throw new TypeError('createReadPolicy: profile is local or hosting');
  if (!own(SESSION_SETTINGS[operation], profile)) throw new TypeError(`createReadPolicy: ${operation} has no read session under the ${profile} profile`);
  if (managed !== false && !(managed === true && operation === 'app.read' && profile === 'local')) {
    throw new TypeError('createReadPolicy: only a local app.read reads for a managed restore');
  }
  const hostSigned = hostSigning(signing, profile);
  if ((readsOf(operation, reads).ownReads === true) !== (reads !== null)) throw new TypeError(`createReadPolicy: ${operation} ${reads === null ? 'needs the reads made for its run' : 'takes no reads of its own'}`);
  const pinned = { origin, operation, managed, reads };
  const refuse = (why) => {
    const error = makeError(WRITE_REFUSED, `This operation only reads: a request was refused before it was sent (${why}).`);
    throw error;
  };
  const admit = (signed) => (scope, request) => {
    const why = readShapeRefusal(request, { ...pinned, signed });
    if (why !== null) refuse(why);
  };
  const { resendSafeReads, throttleBudget } = reads ? OWN_READS_SETTINGS : SESSION_SETTINGS[operation][profile];
  // `linkRefusal(url)`: why a GET of `url` would be refused here, or null - the URL rules admitCall applies, as a pure answer that
  // throws and records nothing. A pager asks it before it follows a response-controlled `@odata.nextLink` (managed/later-pages.js),
  // so a link this session would refuse ends that read as incomplete instead of faulting the session; the sends are judged as before.
  const linkRefusal = (url) => readShapeRefusal({ method: 'GET', url }, { ...pinned, signed: false });
  // `admitImage(scope, image)`, host signing only: the BOUND READ the http port is handed (ports/http-signed.js), judged at the
  // hand-off of every attempt by the port's own taker - one owned snapshot, every member read once by descriptor, its numbers and
  // cancel signal checked, naming the run's issuance, a GET for Dataverse with no body - and then that snapshot held to the same
  // read rule as every send. The session admitted the call it was made from (admitSend), so an image refused here is not what was
  // admitted: SIGNER_BINDING_MISMATCH, which ends the run (host-signed-run.js `judge`), never the caller's WRITE_REFUSED.
  const admitImage = (scope, image) => {
    const taken = takeBoundRead(image, { issuanceId: hostSigned.issuanceId });
    const why = taken.ok ? readShapeRefusal({ method: taken.read.method, url: taken.read.url, headers: taken.read.headers }, { ...pinned, signed: 'host' }) : taken.why;
    if (why !== null) throw makeError(SIGNER_BINDING_MISMATCH, `The read about to leave is not the one its session admitted (${why}); nothing was sent.`);
  };
  return Object.freeze({
    origin, operation, entitySets: reads ? reads.entitySets : (managed ? MANAGED_READS : OPERATION_READS[operation]).targets.entitySets, resendSafeReads, throttleBudget, admitCall: admit(hostSigned ? 'host-caller' : false),
    admitSend: admit(hostSigned ? 'host' : true),
    linkRefusal,
    ...(hostSigned ? { admitImage } : {}), ...(reads ? { observe: reads.observe } : {}),
  });
}

// The checked signing of a policy: null for the engine's own (none given), or { issuanceId } for a host that signs. Any other
// value is the wiring's mistake and throws. Only a hosting service's run is signed by its host: a local command-line run (a managed
// restore among them) always signs its own.
// Each member is read ONCE, by descriptor (no getter runs, nothing inherited counts), and judged as read; anything that cannot be
// read so - a Proxy whose trap throws among it - throws the same TypeError.
function hostSigning(signing, profile) {
  if (signing === undefined) return null;
  const values = Object.create(null);
  try {
    for (const key of Reflect.ownKeys(signing)) {
      const d = Object.getOwnPropertyDescriptor(signing, key);
      values[typeof key === 'string' ? key : '?'] = 'value' in d ? d.value : undefined;
    }
    if (Array.isArray(signing) || Object.keys(values).length !== 2) throw new TypeError();
  } catch {
    values.mode = undefined;
  }
  const { mode, issuanceId } = values;
  if (mode !== 'host' || typeof issuanceId !== 'string' || issuanceId === '') throw new TypeError('createReadPolicy: signing is { mode: \'host\', issuanceId }');
  if (profile !== 'hosting') throw new TypeError('createReadPolicy: only a hosting run is signed by its host');
  return Object.freeze({ issuanceId });
}

// The signing a transport its host signs shows (run-transport.js `signing`, its issuance's id), read by own descriptor - no getter
// runs, nothing inherited counts - or undefined for one with none, which makes the policy exactly as before. An accessor throws.
function signingOf(transport) {
  const d = Object.getOwnPropertyDescriptor(transport, 'signing');
  if (d !== undefined && !('value' in d)) throw new TypeError('createSessionRoot: transport.signing is plain data');
  return d === undefined ? undefined : d.value;
}

/** Whether `operation` lists read targets (a session of it may read). */
const readsThroughSession = (operation) => typeof operation === 'string' && own(OPERATION_READS, operation);

module.exports = {
  createReadPolicy, signingOf, readShapeRefusal, readsThroughSession, READ_TARGETS, API_VERSIONS, READ_QUERY_OPTIONS, READ_HEADERS, TUNNEL_HEADERS,
  READ_ONLY_SESSION_WRITE_REFUSED: WRITE_REFUSED, READ_POLICY_OPERATIONS: OPERATIONS, READ_SESSION_SETTINGS: SESSION_SETTINGS,
  MANAGED_READ_ADDITIONS, DATA_PLAN_SURFACE,
};
