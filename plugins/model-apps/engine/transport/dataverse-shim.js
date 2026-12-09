'use strict';
// THE RAW `dataverse` CLIENT OF THE SDK SESSION (engine/transport/sdk-session.js openSdkSession), and the wording of the
// host's transport it shares with the session's connection: a transport failure worded as the retired SDK worded it, a gate
// run's refusal typed, a missing required verb refused where the call reads it, so the request is not sent. Its own module so
// the session stays one responsibility: the session composes the bundle's pieces, this reproduces the retired client's requests. It also holds the table
// the session binds its members from, their label language fill and the check of what opening a session needs (at the end).
// Engine rules: no Node API and no module state; the SDK bundle and the URL parser are injected.
const { transferRequestScope } = require('../context/request-scope.js'); // each copy of a request's options keeps its scope: a private stamp a spread drops
const { sameOriginCheck, missingVerb, rawApiUrl, HTTP_VERBS, dispatchVerb, verbRefusal } = require('./request-port.js'); // the raw client's URL, origin check and words, shared with its request port; the refusal of a missing verb
const { bindWriteOutcome, bundleOutcomeReader } = require('./write-outcome.js');

// The `dataverse` field: the retired SDK's private DataverseClient, rebuilt over the host's HttpClient.
//
// The plugin reads `sdk.dataverse` (get, getAbsolute, post, postBatch, apiUrl, httpClient) about 140 times. The SDK exposes no client on
// its connection (a handle is opaque by design), and the migration map leaves raw POST/PATCH/$batch and host-owned GETs on the
// host's transport. So this reproduces the retired client's observable request semantics exactly, from the retired source at the vendored
// commit:
//   - URLs are `<instanceUrl>/api/data/v9.0<path>` (the retired client took the version from a shared constant: 'api/data/v9.0');
//   - a METADATA read (EntityDefinitions, RelationshipDefinitions, GlobalOptionSetDefinitions, relative or absolute) carries
//     `Consistency: Strong` unless the caller set that header - the platform serves stale metadata after a write otherwise;
//   - every write carries `MSCRM.SolutionUniqueName` when a solution is configured, merged over the caller's headers;
//   - a read that lost a SQL deadlock is NOT re-sent here: the retired client re-sent it 1 s, 2 s and 4 s apart, but the host's transport already
//     re-sends every 5xx read, so this layer would only multiply its attempts (the connection below is made with
//     `deadlockResend: false` for the same reason - one layer, the host's, owns the re-send of a deadlock victim);
//   - an absolute GET (an @odata.nextLink) must be same-origin, because the transport attaches the bearer token to every request;
//   - a transport rejection becomes the SDK's ConnectionError (status 0), an SdkError passes through unchanged.
const METADATA_COLLECTIONS = new Set(['entitydefinitions', 'relationshipdefinitions', 'globaloptionsetdefinitions']);

// Whether a Web API path's first resource segment is a metadata collection: `/EntityDefinitions(...)` or, from an absolute URL,
// `/api/data/v9.0/EntityDefinitions?...`. The name must be the whole segment up to its key - `EntityDefinitionsX` is not one.
function isMetadataPath(path) {
  const segments = String(path).split('?')[0].split('/').filter((s) => s !== '');
  const versioned = (segments[0] || '').toLowerCase() === 'api' && (segments[1] || '').toLowerCase() === 'data' && /^v\d/i.test(segments[2] || '');
  const head = (segments[versioned ? 3 : 0] || '').split('(')[0].toLowerCase();
  return METADATA_COLLECTIONS.has(head);
}

// The path of an absolute URL, read from the string (not `new URL().pathname`, which normalizes): `https://h/api/x?y` -> `/api/x`.
function pathOf(absoluteUrl) {
  const scheme = absoluteUrl.indexOf('://');
  const afterScheme = scheme === -1 ? '' : absoluteUrl.slice(scheme + 3);
  const authorityEnd = afterScheme.search(/[/?#]/);
  const rest = authorityEnd === -1 ? '' : afterScheme.slice(authorityEnd);
  const end = rest.search(/[?#]/);
  return end === -1 ? rest : rest.slice(0, end);
}

function withMetadataConsistency(path, options) {
  if (!isMetadataPath(path)) return options;
  const headers = (options && options.headers) || {};
  if (Object.keys(headers).some((name) => name.toLowerCase() === 'consistency')) return options;
  return transferRequestScope(options, { ...options, headers: { ...headers, Consistency: 'Strong' } });
}

// The retired SDK's ConnectionError for a transport rejection read `Transport failure reaching <url>: <the transport's text>`. The SDK keeps that text
// out of `message` and puts it only in the non-enumerable `diagnosticMessage`:
//   retired  message            Transport failure reaching https://contoso.crm.dynamics.com/api/data/v9.0/organizations: Failed to get Azure CLI token for https://contoso.crm.dynamics.com. Run 'az login' first.
//   SDK      message            Transport failure reaching https://contoso.crm.dynamics.com/api/data/v9.0/organizations.
//            diagnosticMessage  (the retired message)
// The SDK does that because a host's transport text can carry request details. The plugin's transport (scripts/host/sdk-http-client.js)
// words its own failures for the maker - "Run 'az login' first", "this conditional PATCH was not re-sent ... Re-run to reconcile" -
// scrubs what it quotes, and the plugin prints `message`: hidden, a maker who must sign in would see a bare URL. So the SDK's error is made
// with the retired message (class, code, status 0, url and `cause` as the SDK sets them - what the plugin's retry policy reads).
//
// The cause is attached AFTER construction, as the same non-enumerable, read-only property the SDK's constructor gives it: handed to the
// constructor, the SDK reads the cause's `message` a second time to decide whether to hide it, and the transport's text is read here once,
// as the retired SDK read it (a host error whose `message` is an accessor - one that can compute a token-bearing text - runs it once).
function transportFailure(core, url, err) {
  const text = err instanceof Error ? err.message : String(err);
  const error = new core.ConnectionError(url, 0, text);
  Object.defineProperty(error, 'cause', { value: err, enumerable: false, writable: false, configurable: true });
  // The SDK attaches its typed outcome of the write to this very error after it is thrown; the engine reads it through the
  // bundle's readers, bound here, where the bundle is in hand (write-outcome.js).
  return bindWriteOutcome(error, bundleOutcomeReader(core));
}

// A gate run's refusal of a call before the socket (engine/gates/refusal-count.js): a plain Error the run marked, under this
// registered key, with `{ sentBefore }` - how many mutations the refusing scope had handed on. It is final and nothing of it
// left, so it is re-typed as the SDK's own `GATE_SCOPE_REFUSED` (today's bundle's push hands it through; a typed one's as an
// `unknown` push the adapter hands on as itself, push-result.js outcomeUnknown; the retry policy never re-runs it), marker kept for
// the configuration classifier, instead of being worded as a lost answer. Recognised by the marker alone, never by a code or a word
// of the message: an unmarked rejection is worded as before. Answers the typed refusal, or null; the message is read once.
const GATE_REFUSAL = Symbol.for('power-platform-skills.gate-refusal');
// The mark on every answer a gate run's view gives (engine/context/gate-view.js), read as an own data property of it only.
const GATE_VIEW = Symbol.for('power-platform-skills.model-apps.gate-view');
function gateRefusal(core, err) {
  if (err === null || typeof err !== 'object' || err instanceof core.SdkError) return null;
  let marker;
  try { marker = err[GATE_REFUSAL]; } catch { return null; }
  if (marker === null || typeof marker !== 'object') return null;
  // An unknown count (null: the run could not name the refusing scope) is still a typed refusal, classed as unknown, never as
  // one that sent nothing.
  if (marker.sentBefore !== null && (!Number.isSafeInteger(marker.sentBefore) || marker.sentBefore < 0)) return null;
  const typed = new core.SdkError('GATE_SCOPE_REFUSED', err instanceof Error ? err.message : String(err));
  Object.defineProperty(typed, GATE_REFUSAL, { value: marker });
  Object.defineProperty(typed, 'cause', { value: err, enumerable: false, writable: false, configurable: true });
  return typed;
}

// The host's HttpClient as the SDK is given it: each verb it has, with a transport rejection turned into that retired-worded ConnectionError
// here - the SDK passes an SdkError from the transport through unchanged and wraps anything else itself. Only the verbs are carried: the
// SDK's binding reads nothing else from the client. An optional verb the host lacks stays absent (the SDK checks put/postRaw/patchRaw only
// when present). A REQUIRED verb the host lacks is the SDK's refusal at construction, where the retired SDK took any client and failed only the call
// that needed the missing verb: such a verb is given here as one that refuses that call, so a host that reads through a client with `get` alone
// (a throwaway reader, a test double) is still made. The refusal is the typed CLIENT_VERB_MISSING with the outcome `nothing`, never a
// transport failure: the request was not sent, and a transport failure on a write tells the maker its outcome is unknown and sends them
// to check what happened to a request that never left. The SDK hands an SdkError from its transport on unchanged, so the code and the outcome reach
// the caller as they are made here. The connectivity family's service clients (Power Apps, Power Platform API, connector runtime) are worded
// the same way, with only the verbs they have: the SDK asks nothing more of them, and the retired SDK quoted their transport's text as it did
// the Dataverse client's.
const REQUIRED_HTTP_VERBS = new Set(['get', 'post', 'patch', 'delete']);
// A required verb, called as the expression `httpClient.verb(...args)` calls it - the one form every call site used: the method is read
// once, then the arguments are made (`args()`: the caller's options are read there), then a method that is not a function fails, and
// one that is is called on the client itself. Only that failure is different: the typed refusal instead of the TypeError
// (transport/request-port.js verbRefusal). Nothing is read earlier, later or more often, so a getter, a Proxy and the caller's options
// see what they always saw; a transport beneath that reads the verb again (request-port.js dispatchVerb) refuses there in the same words.
function callVerb(core, httpClient, verb, args) {
  return dispatchVerb(httpClient, verb, args, () => verbRefusal(core, verb));
}
function wordedClient(core, httpClient, { fillRequired = true } = {}) {
  if (!httpClient || typeof httpClient !== 'object') return httpClient;
  const client = {};
  for (const verb of HTTP_VERBS) {
    const required = fillRequired && REQUIRED_HTTP_VERBS.has(verb);
    const worded = async (url, ...rest) => {
      try {
        // The verb is read twice, as it always was: to check it, then to call it (`httpClient[verb](...)`). A required one that is not a
        // function on either read is the typed refusal.
        if (typeof httpClient[verb] !== 'function') throw required ? verbRefusal(core, verb) : new TypeError(`httpClient.${verb} is not a function`);
        return await (required ? callVerb(core, httpClient, verb, () => [url, ...rest]) : httpClient[verb](url, ...rest));
      } catch (err) {
        if (err instanceof core.SdkError) throw err;
        throw gateRefusal(core, err) || transportFailure(core, url, err);
      }
    };
    // The retired SDK looked each verb up on the host's client when a call needed it, so an optional verb the host gains or drops later (a test
    // double that removes `postRaw` to stand for a client that cannot send a change set) is seen as the retired SDK saw it: present only while the
    // host has it, read whenever the SDK reads it.
    Object.defineProperty(client, verb, {
      get: () => (required || typeof httpClient[verb] === 'function' ? worded : undefined),
      enumerable: true,
      configurable: false,
    });
  }
  return client;
}

function createDataverseShim(core, { instanceUrl, httpClient, solutionUniqueName, readConcurrency, parseUrl, callEntryOf }) {
  const apiUrl = rawApiUrl(instanceUrl);
  const withSolutionHeader = (options) => (solutionUniqueName
    ? transferRequestScope(options, { ...options, headers: { ...(options && options.headers), 'MSCRM.SolutionUniqueName': solutionUniqueName } })
    : options);
  const send = async (url, dispatch) => {
    try {
      return await dispatch();
    } catch (err) {
      if (err instanceof core.SdkError) throw err;
      throw gateRefusal(core, err) || transportFailure(core, url, err);
    }
  };
  const assertSameOrigin = sameOriginCheck(core, parseUrl, instanceUrl);
  const missing = missingVerb(core);
  const shim = {
    // The retired DataverseClient kept both as public fields; the plugin reads them to rebuild a dry-run SDK on the same connection.
    instanceUrl,
    solutionUniqueName,
    httpClient,
    readConcurrency,
    apiUrl,
    get solutionName() { return solutionUniqueName; },
    get supportsAtomicBatch() { return typeof httpClient.postRaw === 'function'; },
    get supportsPut() { return typeof httpClient.put === 'function'; },
    get supportsBinaryPatch() { return typeof httpClient.patchRaw === 'function'; },
    withoutSolution: () => (solutionUniqueName === undefined ? shim : createDataverseShim(core, { instanceUrl, httpClient, solutionUniqueName: undefined, readConcurrency, parseUrl, callEntryOf })),
    get(relativePath, options) {
      const url = apiUrl(relativePath);
      const sent = withMetadataConsistency(relativePath, options);
      return send(url, () => callVerb(core, httpClient, 'get', () => [url, sent]));
    },
    getAbsolute(absoluteUrl, options) {
      assertSameOrigin(absoluteUrl);
      const sent = withMetadataConsistency(pathOf(absoluteUrl), options);
      return send(absoluteUrl, () => callVerb(core, httpClient, 'get', () => [absoluteUrl, sent]));
    },
    post(relativePath, body, options) {
      const url = apiUrl(relativePath);
      return send(url, () => callVerb(core, httpClient, 'post', () => [url, body, withSolutionHeader(options)]));
    },
    postBatch(body, boundary, options) {
      if (!httpClient.postRaw) throw missing('postRaw', 'for atomic $batch change sets');
      const url = apiUrl('/$batch');
      const merged = transferRequestScope(options, { ...options, headers: { ...(options && options.headers), 'Content-Type': `multipart/mixed;boundary=${boundary}` } });
      return send(url, () => httpClient.postRaw(url, body, merged));
    },
    patch(relativePath, body, options) {
      const url = apiUrl(relativePath);
      return send(url, () => callVerb(core, httpClient, 'patch', () => [url, body, withSolutionHeader(options)]));
    },
    patchRaw(relativePath, body, options) {
      if (!httpClient.patchRaw) throw missing('patchRaw', 'to upload file content');
      const url = apiUrl(relativePath);
      return send(url, () => httpClient.patchRaw(url, body, withSolutionHeader(options)));
    },
    put(relativePath, body, options) {
      if (!httpClient.put) throw missing('put', 'for metadata replace operations (e.g. updateColumn)');
      const url = apiUrl(relativePath);
      return send(url, () => httpClient.put(url, body, withSolutionHeader(options)));
    },
    delete(relativePath, options) {
      const url = apiUrl(relativePath);
      return send(url, () => callVerb(core, httpClient, 'delete', () => [url, withSolutionHeader(options)]));
    },
  };
  // The members above are the ones every client is called through, exactly as before there was a gate: each resolves the
  // client's method before it reads the caller's options (`httpClient.post(url, body, withSolutionHeader(options))` names the
  // method first), so a client whose methods are getters, or a Proxy, sees what it always saw.
  //
  // A client only a gate run's calls may enter - a transport view (engine/context/scope-lineage.js bindView), or a client behind
  // the run's entry check - has a call entry. Only the gated composition knows that, and says so: it makes the SDK with
  // `callEntryOf`, its own reader of a client's entry. Without it nothing is looked up here at all - an ordinary client (every one
  // the command line makes, any host's) is touched by the SDK exactly as before there was a gate, a Proxy that answers only its
  // verbs included. With an entry, the members are made over it instead (gatedMembers): each opens its call there FIRST, before
  // it reads anything of the caller's (its options' headers, its URL through the URL port), so the call is claimed while that
  // code runs - or, when the entry refuses the call (its scope closed, its attempt over, no claim of the run to give), answers
  // that refusal at once, having read nothing.
  const entry = callEntryOf ? callEntryOf(httpClient) : undefined;
  if (entry !== undefined) Object.assign(shim, gatedMembers(entry, { core, httpClient, apiUrl, send, missing, assertSameOrigin, withSolutionHeader }));
  return shim;
}

// The `dataverse` members of a client that carries a call entry (createDataverseShim): the same requests, each opened at the entry
// first. `entry.open(verb)` answers a door - `send(fn)` runs `fn` (which calls the client's `verb` first thing) as the call it
// opened, `close()` ends it when the member returns or throws - or a refusal, `refuse(target)`, which answers the call's rejected
// promise and is told the request's target for its words (the URL as given, or the API URL made of it: no URL port, no option is
// read). An entry that answers neither refuses the call too. A missing optional verb is the same InvalidArgumentError as above.
function gatedMembers(entry, { core, httpClient, apiUrl, send, missing, assertSameOrigin, withSolutionHeader }) {
  const required = (verb) => REQUIRED_HTTP_VERBS.has(verb);
  const through = (verb, target, body) => {
    const door = entry !== null && typeof entry === 'object' && typeof entry.open === 'function' ? entry.open(verb) : null;
    if (!door || typeof door.send !== 'function' || typeof door.close !== 'function') {
      const at = target();
      const refusal = door && typeof door.refuse === 'function'
        ? door.refuse(at)
        : Promise.reject(Object.assign(new Error(`a ${verb.toUpperCase()} was not sent: its client's call entry opened no call`), { code: 'gate-scope-refused' }));
      return send(at, () => refusal);
    }
    try {
      // The verb is read inside the door's send, as it always was; a required one that is not a function is refused there (callVerb).
      return body((...args) => door.send(() => (required(verb) ? callVerb(core, httpClient, verb, () => args) : httpClient[verb](...args))));
    } finally {
      door.close();
    }
  };
  // An optional verb (postRaw, patchRaw, put) is looked up inside the opened call, never before it: a call its entry refuses reads
  // nothing of the client's, a getter included. The ungated members (createDataverseShim) keep their own order: the check first.
  const optional = (verb, why) => { if (!httpClient[verb]) throw missing(verb, why); };
  return {
    get: (relativePath, options) => through('get', () => apiUrl(relativePath), (go) => {
      const url = apiUrl(relativePath);
      const sent = withMetadataConsistency(relativePath, options);
      return send(url, () => go(url, sent));
    }),
    getAbsolute: (absoluteUrl, options) => through('get', () => absoluteUrl, (go) => {
      assertSameOrigin(absoluteUrl);
      const sent = withMetadataConsistency(pathOf(absoluteUrl), options);
      return send(absoluteUrl, () => go(absoluteUrl, sent));
    }),
    post: (relativePath, body, options) => through('post', () => apiUrl(relativePath), (go) => {
      const url = apiUrl(relativePath);
      return send(url, () => go(url, body, withSolutionHeader(options)));
    }),
    postBatch: (body, boundary, options) => through('postRaw', () => apiUrl('/$batch'), (go) => {
      optional('postRaw', 'for atomic $batch change sets');
      const url = apiUrl('/$batch');
      const merged = transferRequestScope(options, { ...options, headers: { ...(options && options.headers), 'Content-Type': `multipart/mixed;boundary=${boundary}` } });
      return send(url, () => go(url, body, merged));
    }),
    patch: (relativePath, body, options) => through('patch', () => apiUrl(relativePath), (go) => {
      const url = apiUrl(relativePath);
      return send(url, () => go(url, body, withSolutionHeader(options)));
    }),
    patchRaw: (relativePath, body, options) => through('patchRaw', () => apiUrl(relativePath), (go) => {
      optional('patchRaw', 'to upload file content');
      const url = apiUrl(relativePath);
      return send(url, () => go(url, body, withSolutionHeader(options)));
    }),
    put: (relativePath, body, options) => through('put', () => apiUrl(relativePath), (go) => {
      optional('put', 'for metadata replace operations (e.g. updateColumn)');
      const url = apiUrl(relativePath);
      return send(url, () => go(url, body, withSolutionHeader(options)));
    }),
    delete: (relativePath, options) => through('delete', () => apiUrl(relativePath), (go) => {
      const url = apiUrl(relativePath);
      return send(url, () => go(url, withSolutionHeader(options)));
    }),
  };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// THE SESSION'S MEMBER TABLE, ITS LABEL LANGUAGE FILL AND WHAT OPENING ONE NEEDS. The session (engine/transport/sdk-session.js
// openSdkSession) binds its members from these, and the facade (engine/transport/sdk-facade.js) names them; they are here, beside
// the raw client, so the facade can name them without loading the session's module and its decorations, whose load order is pinned
// (evals/model-apps/suite/scripts/tests/fixtures/entry-load-order.json).

// Where each retired-SDK method the plugin calls lives in the SDK, as the SDK's migration map places it (every one keeps its name).
const PLACEMENT = {
  session: [
    'addElement', 'cleanWorkspace', 'createArtifact', 'deleteAppCascade', 'deleteArtifact', 'deleteRemoteArtifact', 'diffArtifact',
    'enrichDefaultViews', 'fetchArtifact', 'fetchArtifactList', 'fetchEntityMetadata', 'fetchSolution', 'findElements',
    'generateGenPageRuntimeTypes', 'getArtifact', 'getDirtyArtifacts', 'getEntityMetadata', 'getFieldMetadata', 'getFormSecurityRoles',
    'getManifest', 'initWorkspace', 'listArtifacts', 'moveElement', 'preparePush', 'previewPush', 'previewPushAll', 'publishArtifact',
    'publishArtifacts', 'pushAll', 'pushArtifact', 'pushPrepared', 'queryTree', 'removeElement', 'setAppTheme', 'setFormSecurityRoles', 'updateElement',
  ],
  schema: [
    'createAlternateKey', 'createColumn', 'createColumns', 'createCustomerColumn', 'createGlobalOptionSet', 'createRelationship',
    'createTable', 'deleteAlternateKey', 'deleteColumn', 'deleteGlobalOptionSet', 'deleteRelationship', 'deleteTable',
    'getColumnVisualization', 'insertStatusValue', 'setColumnVisualization', 'setEntityIcon', 'updateColumn', 'updateTable',
  ],
  records: [
    'applyDataFix', 'associateRecords', 'createRecord', 'createRecordsBulk', 'deleteRecord', 'disassociateRecords', 'getRecord',
    'planDataFix', 'queryRecords', 'seedRecordGraph', 'updateRecord', 'upsertRecord',
  ],
  security: ['addEntityPrivilegesToRole', 'createPersonaRole', 'createSecurityRole', 'deleteSecurityRole', 'getEntityPrivileges'],
  webResources: ['createWebResource', 'deleteWebResource', 'getWebResource', 'updateWebResource'],
  appSettings: [
    'configureRowSummary', 'getAiReadiness', 'getAppSettings', 'getAppTheme', 'removeRowSummary', 'retrieveSetting', 'saveSettingValue',
    'setAppAiFeatures', 'setAppSetting', 'setHeaderAndNavigationRefresh',
  ],
  solutions: [
    'addSolutionComponent', 'createPublisher', 'createSolution', 'deleteSolution', 'exportSolution', 'getDeploymentSettingsTemplate',
    'getSolution', 'importSolution', 'removeSolutionComponent', 'setSolutionVersion',
  ],
  discovery: ['findArtifact', 'findColumns', 'findTables', 'getEnvironmentLanguages', 'getSearchSettings', 'resolveArtifact'],
  connectivity: ['getConnectorOperationSchema', 'getConnectorTableSchema', 'listConnections', 'listConnectorOperations', 'listConnectorTables'],
  inspection: ['inspectArtifact'],
  promotion: ['planPromotion'],
};

// The retired SDK wrote a plain-string label in LCID 1033 when a schema call named no language. The SDK refuses such a call before sending anything
// (INVALID_ARGUMENT: "writes a plain-string label, so it needs a languageCode"). This entry does NOT restore the hard-coded 1033:
// on an organization whose base language is not English that stamps labels in a language the maker did not choose (or one the
// organization has not provisioned). The language a call leaves out is the SDK's own `languageCode` - the language the caller
// resolved for this SDK (the organization's base language, or the one the maker asked for) - and when the caller gave the SDK
// none, the call goes to the SDK as it is, which refuses a label with no language. Only the OUTER record of createTable is filled: its
// inline columns inherit the table's language in the SDK, as they did in the retired one. Every plugin write that carries a label already names its
// language (entity-provision.js resolves it once and passes it on each call), so the fill only reaches label-free updates.
const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
function labelledFor(lcid) {
  const withLanguage = (options) => (lcid !== undefined && isRecord(options) && options.languageCode === undefined ? { ...options, languageCode: lcid } : options);
  return {
    createTable: (args) => [withLanguage(args[0]), ...args.slice(1)],
    createGlobalOptionSet: (args) => [withLanguage(args[0]), ...args.slice(1)],
    createRelationship: (args) => [withLanguage(args[0]), ...args.slice(1)],
    createColumn: (args) => [args[0], withLanguage(args[1]), ...args.slice(2)],
    createCustomerColumn: (args) => [args[0], withLanguage(args[1]), ...args.slice(2)],
    createAlternateKey: (args) => [args[0], withLanguage(args[1]), ...args.slice(2)],
    insertStatusValue: (args) => [args[0], withLanguage(args[1]), ...args.slice(2)],
    updateTable: (args) => [args[0], withLanguage(args[1]), ...args.slice(2)],
    createColumns: (args) => [args[0], Array.isArray(args[1]) ? args[1].map(withLanguage) : args[1], ...args.slice(2)],
    // updateColumn(entity, column, options) - the retired shape; the SDK's by-identity overload (column, options) is passed through untouched.
    updateColumn: (args) => (typeof args[0] === 'string' ? [args[0], args[1], withLanguage(args[2]), ...args.slice(3)] : args),
  };
}
// The operations whose label language is filled, by name.
const LABELLED_OPERATIONS = Object.keys(labelledFor(undefined));

// What opening a session needs, checked before anything is made, in the words the facade's factory always used: the SDK bundle's two
// constructors and the host's URL parser. The parser is required, not optional: without it the same-origin check on a server-supplied
// link could not be made, and skipping it would send the caller's token wherever the link points.
function assertSessionDeps(core, parseUrl) {
  if (!core || typeof core.createDataverseConnection !== 'function' || typeof core.createAuthoringSession !== 'function') {
    throw new TypeError('createMakerSdkFactory needs the SDK bundle (createDataverseConnection, createAuthoringSession)');
  }
  if (typeof parseUrl !== 'function') throw new TypeError('createMakerSdkFactory needs the host parseUrl(text)');
}

module.exports = {
  createDataverseShim, wordedClient, gateRefusal, GATE_VIEW, isMetadataPath, PLACEMENT, labelledFor, LABELLED_OPERATIONS, assertSessionDeps,
};
