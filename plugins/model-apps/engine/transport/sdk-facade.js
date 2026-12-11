'use strict';
// THE RETIRED SDK'S CALL SHAPE OVER THE SDK — the engine's SDK facade, the one call shape every engine caller uses.
//
// The retired SDK's facade, `createMakerSdk(options)`, was one object: every method on it, a solution header applied to every
// write, a default label language of 1033, and a private `dataverse` client the plugin reads through. The SDK splits that into
// a connection (`createDataverseConnection`), solution VIEWS of it (`withSolution`), ten API families (`create<Family>Api`) and an
// authoring session (`createAuthoringSession`) that owns the workspace and must be disposed. This module rebuilds the retired call shape
// over those pieces, so the plugin took the SDK WITHOUT changing what reaches Dataverse; the retired bundle is no longer vendored,
// and the features move to the SDK's families natively, one at a time.
//
// What it is NOT: the whole retired SDK. The retired facade's private members (executePrepared, prepareArtifactUnlocked, withArtifactLock,
// schemaWrite) are not exposed or faked: the plugin's callers now use the session's public prepared push (preparePush,
// pushPrepared) and the identity-bound updateColumn, so reaching for one of them is a TypeError, never a different behaviour.
// Engine rules: no Node API, no `process`, no clock, no random source and no module state. The SDK bundle and a `parseUrl` (a WHATWG URL parser, which a bare V8 host does not have as a global) are injected by
// the caller, so this file can be loaded in any host the SDK itself runs in.
const { createPushResultAdapter, markGuardedDeletes, sendsWritesOnce } = require('./push-result.js');
const { transferRequestScope } = require('../context/request-scope.js'); // each copy of a request's options keeps its scope: a private stamp a spread drops
const { REQUEST_PORT, createRequestPort, sameOriginCheck, missingVerb, rawApiUrl, HTTP_VERBS } = require('./request-port.js'); // the raw client's URL, origin check and words, shared with its request port
const { bindWriteOutcome, bundleOutcomeReader } = require('./write-outcome.js');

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

// The retired SDK's `planPromotion(source, input)` took the SOURCE as another SDK made by createMakerSdk and read it through that SDK's connection;
// the SDK's takes the source connection itself. Each compat SDK records its connection here, so a compat SDK given as the source is read
// through its own connection. Anything else goes to the SDK as it is, which refuses a source that is not a connection (INVALID_ARGUMENT,
// nothing sent) as the retired SDK refused one that was not an SDK. The connection rides on the SDK under a symbol (non-enumerable, so a caller
// listing the SDK's members does not see it) rather than in a module-level table, as this file holds no module state.
const CONNECTION = Symbol('compat connection');
const sourceConnection = (args) => [(args[0] && args[0][CONNECTION]) || args[0], ...args.slice(1)];

// The retired SDK's `schemaWrite(logicalNames, write)` is deliberately NOT exposed (nor faked): it ran a raw `dataverse` write under its schema
// lock and then dropped what it had cached of those tables. The plugin's one use (the identity-bound PUT of a name column's
// MaxLength) now calls the SDK's home for that write, the identity-bound
// `updateColumn({ tableId, columnId, entityLogicalName, columnLogicalName }, { maxLength })` (entity-provision.js
// updateTextColumnLengthById), which goes through the session's connection, so the session's metadata cache hears of it.

// The retired SDK wrote a plain-string label in LCID 1033 when a schema call named no language. The SDK refuses such a call before sending anything
// (INVALID_ARGUMENT: "writes a plain-string label, so it needs a languageCode"). This entry does NOT restore the hard-coded 1033:
// on an organization whose base language is not English that stamps labels in a language the maker did not choose (or one the
// organization has not provisioned). The language a call leaves out is the SDK's own `languageCode` — the language the caller
// resolved for this SDK (the organization's base language, or the one the maker asked for) — and when the caller gave the SDK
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
    // updateColumn(entity, column, options) — the retired shape; the SDK's by-identity overload (column, options) is passed through untouched.
    updateColumn: (args) => (typeof args[0] === 'string' ? [args[0], args[1], withLanguage(args[2]), ...args.slice(3)] : args),
  };
}
const LABELLED = labelledFor(undefined);
// The placed member the retired SDK ran synchronously, and still runs so (it validated and threw before any await); every other placed member was async there.
const SYNC_MEMBERS = new Set(['setHeaderAndNavigationRefresh']);
// The members whose answer is a push result, and how each is read back into the shape the plugin's callers know
// (engine/transport/push-result.js): a single or prepared push may throw, a batch item never does, and an enrichment's deferred record
// and the receipt on its error are mapped item by item. Wired only for a bundle that answers typed outcomes (`adapter.typed`):
// on the vendored bundle a push member is the same plain async member as every other, so it settles on the job it always did.
const PUSH_RESULTS = {
  pushArtifact: { value: (adapter, result) => adapter.single(result, 'pushArtifact') },
  pushPrepared: { value: (adapter, result) => adapter.single(result, 'pushPrepared') },
  pushAll: { value: (adapter, results) => adapter.batch(results), error: (adapter, error) => adapter.batchError(error) },
  enrichDefaultViews: {
    value: (adapter, answer, args) => adapter.enrichment(answer, args),
    error: (adapter, error) => adapter.enrichmentError(error),
  },
};
// A typed push member answers through ONE `then` on the SDK's own promise, not through an `await` in a second async function,
// which would add jobs before every answer. A synchronous throw still arrives as a rejection.
function settledPush(settle, adapter, live, args) {
  let answer;
  try {
    answer = live(...args);
  } catch (error) {
    return Promise.reject(settle.error ? settle.error(adapter, error) : error);
  }
  return Promise.resolve(answer).then(
    (value) => settle.value(adapter, value, args),
    settle.error ? (error) => { throw settle.error(adapter, error); } : undefined,
  );
}
// The retired facade reported 1033 as its `languageCode` when it was given none. This entry reports the language it was given, and
// nothing when it was given none: a reader that took the 1033 as the SDK's language would label (or read a label) in a language
// nobody resolved. The plugin's readers of the field take its absence as "no language" (a dry-run SDK is made with none, and a
// dashboard settle refuses before it sends anything: host/dashboard-reconcile.js dashboardAdapter).

// ---------------------------------------------------------------------------------------------------------------------------------
// The `dataverse` field: the retired SDK's private DataverseClient, rebuilt over the host's HttpClient.
//
// The plugin reads `sdk.dataverse` (get, getAbsolute, post, postBatch, apiUrl, httpClient) about 140 times. The SDK exposes no client on
// its connection (a handle is opaque by design), and the migration map leaves raw POST/PATCH/$batch and host-owned GETs on the
// host's transport. So this reproduces the retired client's observable request semantics exactly, from the retired source at the vendored
// commit:
//   - URLs are `<instanceUrl>/api/data/v9.0<path>` (the retired client took the version from a shared constant: 'api/data/v9.0');
//   - a METADATA read (EntityDefinitions, RelationshipDefinitions, GlobalOptionSetDefinitions, relative or absolute) carries
//     `Consistency: Strong` unless the caller set that header — the platform serves stale metadata after a write otherwise;
//   - every write carries `MSCRM.SolutionUniqueName` when a solution is configured, merged over the caller's headers;
//   - a read that lost a SQL deadlock is NOT re-sent here: the retired client re-sent it 1 s, 2 s and 4 s apart, but the host's transport already
//     re-sends every 5xx read, so this layer would only multiply its attempts (the connection below is made with
//     `deadlockResend: false` for the same reason — one layer, the host's, owns the re-send of a deadlock victim);
//   - an absolute GET (an @odata.nextLink) must be same-origin, because the transport attaches the bearer token to every request;
//   - a transport rejection becomes the SDK's ConnectionError (status 0), an SdkError passes through unchanged.
const METADATA_COLLECTIONS = new Set(['entitydefinitions', 'relationshipdefinitions', 'globaloptionsetdefinitions']);

// Whether a Web API path's first resource segment is a metadata collection: `/EntityDefinitions(…)` or, from an absolute URL,
// `/api/data/v9.0/EntityDefinitions?…`. The name must be the whole segment up to its key — `EntityDefinitionsX` is not one.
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
// words its own failures for the maker — "Run 'az login' first", "this conditional PATCH was not re-sent … Re-run to reconcile" —
// scrubs what it quotes, and the plugin prints `message`: hidden, a maker who must sign in would see a bare URL. So the SDK's error is made
// with the retired message (class, code, status 0, url and `cause` as the SDK sets them — what the plugin's retry policy reads).
//
// The cause is attached AFTER construction, as the same non-enumerable, read-only property the SDK's constructor gives it: handed to the
// constructor, the SDK reads the cause's `message` a second time to decide whether to hide it, and the transport's text is read here once,
// as the retired SDK read it (a host error whose `message` is an accessor — one that can compute a token-bearing text — runs it once).
function transportFailure(core, url, err) {
  const text = err instanceof Error ? err.message : String(err);
  const error = new core.ConnectionError(url, 0, text);
  Object.defineProperty(error, 'cause', { value: err, enumerable: false, writable: false, configurable: true });
  // The SDK attaches its typed outcome of the write to this very error after it is thrown; the engine reads it through the
  // bundle's readers, bound here, where the bundle is in hand (write-outcome.js).
  return bindWriteOutcome(error, bundleOutcomeReader(core));
}

// A gate run's refusal of a call before the socket (engine/gates/refusal-count.js): a plain Error the run marked, under this
// registered key, with `{ sentBefore }` — how many mutations the refusing scope had handed on. It is final and nothing of it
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
// here — the SDK passes an SdkError from the transport through unchanged and wraps anything else itself. Only the verbs are carried: the
// SDK's binding reads nothing else from the client. An optional verb the host lacks stays absent (the SDK checks put/postRaw/patchRaw only
// when present). A REQUIRED verb the host lacks is the SDK's refusal at construction, where the retired SDK took any client and failed only the call
// that needed the missing verb: such a verb is given here as one that fails that call, with the retired SDK's TypeError worded as a transport
// failure, so a host that reads through a client with `get` alone (a throwaway reader, a test double) is made as it was on the retired SDK. The
// connectivity family's service clients (Power Apps, Power Platform API, connector runtime) are worded the same way, with only the
// verbs they have: the SDK asks nothing more of them, and the retired SDK quoted their transport's text as it did the Dataverse client's.
const REQUIRED_HTTP_VERBS = new Set(['get', 'post', 'patch', 'delete']);
function wordedClient(core, httpClient, { fillRequired = true } = {}) {
  if (!httpClient || typeof httpClient !== 'object') return httpClient;
  const client = {};
  for (const verb of HTTP_VERBS) {
    const required = fillRequired && REQUIRED_HTTP_VERBS.has(verb);
    const worded = async (url, ...rest) => {
      try {
        if (typeof httpClient[verb] !== 'function') throw new TypeError(`httpClient.${verb} is not a function`);
        return await httpClient[verb](url, ...rest);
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
      return send(url, () => httpClient.get(url, sent));
    },
    getAbsolute(absoluteUrl, options) {
      assertSameOrigin(absoluteUrl);
      const sent = withMetadataConsistency(pathOf(absoluteUrl), options);
      return send(absoluteUrl, () => httpClient.get(absoluteUrl, sent));
    },
    post(relativePath, body, options) {
      const url = apiUrl(relativePath);
      return send(url, () => httpClient.post(url, body, withSolutionHeader(options)));
    },
    postBatch(body, boundary, options) {
      if (!httpClient.postRaw) throw missing('postRaw', 'for atomic $batch change sets');
      const url = apiUrl('/$batch');
      const merged = transferRequestScope(options, { ...options, headers: { ...(options && options.headers), 'Content-Type': `multipart/mixed;boundary=${boundary}` } });
      return send(url, () => httpClient.postRaw(url, body, merged));
    },
    patch(relativePath, body, options) {
      const url = apiUrl(relativePath);
      return send(url, () => httpClient.patch(url, body, withSolutionHeader(options)));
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
      return send(url, () => httpClient.delete(url, withSolutionHeader(options)));
    },
  };
  // The members above are the ones every client is called through, exactly as before there was a gate: each resolves the
  // client's method before it reads the caller's options (`httpClient.post(url, body, withSolutionHeader(options))` names the
  // method first), so a client whose methods are getters, or a Proxy, sees what it always saw.
  //
  // A client only a gate run's calls may enter — a transport view (engine/context/scope-lineage.js bindView), or a client behind
  // the run's entry check — has a call entry. Only the gated composition knows that, and says so: it makes the SDK with
  // `callEntryOf`, its own reader of a client's entry. Without it nothing is looked up here at all — an ordinary client (every one
  // the command line makes, any host's) is touched by the SDK exactly as before there was a gate, a Proxy that answers only its
  // verbs included. With an entry, the members are made over it instead (gatedMembers): each opens its call there FIRST, before
  // it reads anything of the caller's (its options' headers, its URL through the URL port), so the call is claimed while that
  // code runs — or, when the entry refuses the call (its scope closed, its attempt over, no claim of the run to give), answers
  // that refusal at once, having read nothing.
  const entry = callEntryOf ? callEntryOf(httpClient) : undefined;
  if (entry !== undefined) Object.assign(shim, gatedMembers(entry, { httpClient, apiUrl, send, missing, assertSameOrigin, withSolutionHeader }));
  return shim;
}

// The `dataverse` members of a client that carries a call entry (createDataverseShim): the same requests, each opened at the entry
// first. `entry.open(verb)` answers a door — `send(fn)` runs `fn` (which calls the client's `verb` first thing) as the call it
// opened, `close()` ends it when the member returns or throws — or a refusal, `refuse(target)`, which answers the call's rejected
// promise and is told the request's target for its words (the URL as given, or the API URL made of it: no URL port, no option is
// read). An entry that answers neither refuses the call too. A missing optional verb is the same InvalidArgumentError as above.
function gatedMembers(entry, { httpClient, apiUrl, send, missing, assertSameOrigin, withSolutionHeader }) {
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
      return body((...args) => door.send(() => httpClient[verb](...args)));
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

/**
 * `createMakerSdk` with the retired SDK's call shape, over the SDK bundle.
 *
 * @param {object} core   the SDK bundle's exports (createDataverseConnection, withSolution, create*Api, createAuthoringSession, errors)
 * @param {object} deps   `{ parseUrl(text) }` — the host's WHATWG URL parser (`(text) => new URL(text)` in Node), which decides whether a next-page link is same-origin
 * @returns {(options: object) => object} the factory of that call shape
 */
function createMakerSdkFactory(core, { parseUrl } = {}) {
  if (!core || typeof core.createDataverseConnection !== 'function' || typeof core.createAuthoringSession !== 'function') {
    throw new TypeError('createMakerSdkFactory needs the SDK bundle (createDataverseConnection, createAuthoringSession)');
  }
  // Required, not optional: without a parser the same-origin check on a server-supplied link could not be made, and skipping it
  // would send the caller's token wherever the link points.
  if (typeof parseUrl !== 'function') throw new TypeError('createMakerSdkFactory needs the host parseUrl(text)');
  const pushResults = createPushResultAdapter(core);
  return function createMakerSdk(options) {
    const {
      instanceUrl, httpClient, solutionUniqueName, readConcurrency, workspaceStorage, languageCode, cacheStalenessMs, createRecovery,
      genPageIteration, typescript, collectionLimits, powerAppsServiceClient, powerPlatformApiClient, connectorRuntimeClient, callEntryOf,
    } = options || {};
    // `callEntryOf(client)`: given only by a gate run's composition (engine/gates/session-root.js, theme-read-session.js), the
    // reader of the call entry of a client of that run (createDataverseShim) — for this SDK's own client and each view's.
    if (callEntryOf !== undefined && typeof callEntryOf !== 'function') throw new core.InvalidArgumentError('callEntryOf must be a function from a client to its call entry.');
    // ONE lifetime for everything this SDK hands out: the session, every family, the raw `dataverse` client and every view of
    // them. The SDK refuses a disposed session's own calls, but a family or a raw client holds only the transport, so without this a
    // view kept past `dispose` would still send. Families are refused on entry, and every transport (the Dataverse one and each
    // connectivity client) is guarded at the send, so a send the SDK defers or re-sends from a timer is refused too.
    let disposed = false;
    const disposedError = () => new core.SdkError('SESSION_DISPOSED', 'The authoring session was disposed; create a new session.');
    const assertLive = () => {
      if (disposed) throw disposedError();
    };
    // A Proxy rather than a copy of known methods: the client's optional members (postRaw, put, patchRaw) and any marker the host
    // put on it (a request scope) must stay visible exactly as they are, since the SDK and the shim decide what to send by them.
    // Guarding a view's transport (`withTransport`, `exit`) also makes it the transport's exit for an answer a gate run's view gave
    // (it carries GATE_VIEW, which only a build write root's views put on their answers): that view sits outside every worded client, so a
    // refusal it makes reaches the SDK here first — a marked one leaves typed (gateRefusal), or the SDK would word it as a lost answer. Only
    // such an answer is chained: the chain costs a turn of the event loop, and the mark is read on the answer, never on the
    // wrapper, so an ordinary wrapper is touched as it always was and its answer is the very promise it returned, in its turn.
    const gateAnswer = (sent) => { try { return sent instanceof Promise && Object.getOwnPropertyDescriptor(sent, GATE_VIEW)?.value === true; } catch { return false; } };
    const typedExit = (sent) => (gateAnswer(sent) ? sent.then(undefined, (err) => { throw gateRefusal(core, err) || err; }) : sent);
    const guarded = (client, exit = false) => ((client === null || typeof client !== 'object') ? client : new Proxy(client, {
      get(target, key) {
        const value = Reflect.get(target, key, target);
        if (typeof value !== 'function') return value;
        return exit ? (...args) => (assertLive(), typedExit(value.apply(target, args))) : (...args) => (assertLive(), value.apply(target, args));
      },
    }));
    const defined = (o) => Object.fromEntries(Object.entries(o).filter(([, value]) => value !== undefined));
    // Each table's collection name, kept for this SDK and its views (one environment): the SDK caches it per client, but each family call makes
    // a fresh client not linked to the connection's caches, so a scan of the other apps asked once per app; remove once the SDK keeps it.
    // Only a settled 2xx naming a valid OData identifier is kept (a failed, lost or malformed lookup is asked again); one in flight is not
    // shared. A view remembers ABOVE its wrap (`bare` hands the wrap the transport beneath), so its wrap never sees a lookup not sent.
    const setNames = new Map();
    const bare = new WeakMap();
    const remembered = (transport) => {
      const view = new Proxy(transport, { get(target, key) {
        const value = Reflect.get(target, key, target);
        return key !== 'get' || typeof value !== 'function' ? value : (url, ...rest) => {
          if (!/\/EntityDefinitions\(LogicalName='[^']*'\)\?\$select=EntitySetName$/.test(url)) return value.call(target, url, ...rest);
          const name = setNames.get(url); if (name) return Promise.resolve({ status: 200, headers: {}, body: { EntitySetName: name } });
          const sent = value.call(target, url, ...rest);
          Promise.resolve(sent).then((a) => a?.status >= 200 && a.status < 300 && /^[A-Za-z_]\w*$/.test(a.body?.EntitySetName ?? '')
            && setNames.set(url, a.body.EntitySetName), () => {});
          return sent;
        };
      } });
      bare.set(view, transport);
      return view;
    };
    const liveClient = guarded(httpClient);
    // The connectivity family's clients, one per audience. Each is the host's own and never goes through the Dataverse transport.
    const auxiliary = Object.fromEntries(Object.entries(defined({ powerAppsServiceClient, powerPlatformApiClient, connectorRuntimeClient }))
      .map(([name, client]) => [name, guarded(client)]));
    // The retired SDK took every option on one object; the SDK refuses a connection binding with any key it does not know, so each option goes to the
    // one piece that owns it.
    // The connection's transport is the guarded client worded as the retired SDK worded a transport failure (`wordedClient`); the lifetime
    // guard's own refusal is an SdkError, which the wording passes through unchanged.
    // `deadlockResend: false`: the host's transport is the one layer that re-sends a SQL deadlock victim (engine/transport/http-client.js), so
    // the SDK sends each request once and hands the answer back; with both on, a deadlock that never clears cost their product.
    const base = core.createDataverseConnection({ instanceUrl, httpClient: remembered(wordedClient(core, sendsWritesOnce(liveClient, pushResults.typed))), deadlockResend: false, ...(readConcurrency !== undefined ? { readConcurrency } : {}) });
    const connection = solutionUniqueName ? core.withSolution(base, solutionUniqueName) : base;
    const session = core.createAuthoringSession(connection, defined({
      workspaceStorage, languageCode, cacheStalenessMs, createRecovery, genPageIteration, typescript, collectionLimits,
    }));
    const settings = {
      // Read by the plugin from the retired facade's (TypeScript-private) fields.
      languageCode,
      readConcurrency: readConcurrency === undefined ? 1 : readConcurrency,
    };
    const labelled = labelledFor(languageCode);
    // Each connectivity client as the SDK is given it: worded as the retired SDK worded its transport failures, with only the verbs it has.
    const worded = (clients) => Object.fromEntries(Object.entries(clients)
      .map(([name, client]) => [name, wordedClient(core, client, { fillRequired: false })]));
    const familiesOver = (over, clients) => ({
      schema: core.createSchemaApi(over),
      records: core.createRecordsApi(over),
      security: core.createSecurityApi(over),
      webResources: core.createWebResourcesApi(over),
      appSettings: core.createAppSettingsApi(over),
      solutions: core.createSolutionsApi(over),
      discovery: core.createDiscoveryApi(over),
      // The retired SDK built its connectivity router from the same options; the SDK takes the clients when the family is made. An absent client
      // fails the call that needs it, as in the retired SDK. A view passes its own wrapped clients here (see `transportView`).
      connectivity: core.createConnectivityApi(over, worded(clients)),
      // The retired SDK inspected in its languageCode; the SDK takes it from the family's options.
      inspection: core.createInspectionApi(over, defined({ languageCode })),
      // The retired SDK planned a promotion with its own service clients as the target's connectivity and its collection limits as the
      // read budget; one promotion family per facade keeps the plans it issued on that facade, as the retired SDK kept them on its facade.
      promotion: core.createPromotionApi(over, defined({
        targetConnectivity: worded(defined({ powerAppsServiceClient: clients.powerAppsServiceClient, powerPlatformApiClient: clients.powerPlatformApiClient })),
        collectionLimits,
      })),
    });
    const facade = (sessionLike, over, client, clients) => {
      const families = { session: sessionLike, ...familiesOver(over, clients) };
      const dataverse = createDataverseShim(core, { instanceUrl, httpClient: client, solutionUniqueName, readConcurrency: settings.readConcurrency, parseUrl, callEntryOf });
      const sdk = {
        ...settings,
        dataverse,
        withTransport: (wrap) => transportView(sessionLike, over, client, clients, wrap),
      };
      Object.defineProperty(sdk, REQUEST_PORT, { value: createRequestPort(core, { instanceUrl, httpClient: client, solutionUniqueName, readConcurrency: settings.readConcurrency, callEntryOf, kept: dataverse, worded: (transport) => wordedClient(core, transport) }) });
      for (const [family, members] of Object.entries(PLACEMENT)) {
        const api = families[family];
        for (const member of members) {
          if (typeof api[member] !== 'function') continue;
          const adapt = member === 'planPromotion' ? sourceConnection : labelled[member];
          const call = adapt ? (...args) => api[member](...adapt(args)) : (...args) => api[member](...args);
          // The retired facade's methods were async functions, so a refused argument arrived as a REJECTED promise; several SDK families
          // check their arguments before they return one, and throw. A caller that chains `.catch` or collects promises would then
          // fail outside its handler, so the call is made inside an async function. The one retired member that threw synchronously
          // keeps doing so. The session refuses its own calls once disposed; every other family's member is refused the way it
          // would fail at the send: as a rejected promise.
          const live = (...args) => (family !== 'session' && disposed ? Promise.reject(disposedError()) : call(...args));
          const settle = pushResults.typed ? PUSH_RESULTS[member] : undefined;
          sdk[member] = SYNC_MEMBERS.has(member) ? live
            : settle ? (...args) => settledPush(settle, pushResults, live, args)
              : async (...args) => live(...args);
        }
      }
      Object.defineProperty(sdk, CONNECTION, { value: over }); markGuardedDeletes(sdk, pushResults.typed); // push-result.js guardedDeletesOf
      return sdk;
    };
    // `sdk.withTransport(wrap)`: the same SDK, every request of which goes through `wrap(transport)` — the session's (the SDK's
    // `withSessionTransport`: same workspace, locks, caches and lifetime), every family's (the SDK's `withTransport`: same connection owner
    // and write notices), the `dataverse` client's and each connectivity client's. This is how a caller gives ONE operation a context, such as a write
    // permit, by holding the view rather than by ambient state: a request sent through the view carries it, one sent through the
    // SDK it came from does not, however the two interleave. `wrap` is called once per piece, so it must build a fresh wrapper each
    // time and keep no state of its own. A view has no `dispose`: it shares the lifetime of the SDK it came from, and is refused with
    // it.
    const transportView = (sessionLike, over, client, clients, wrap) => {
      assertLive();
      if (typeof core.withTransport !== 'function' || typeof core.withSessionTransport !== 'function') {
        throw new core.SdkError('SDK_NO_TRANSPORT_VIEW', 'withTransport needs an SDK bundle that exports withTransport and withSessionTransport.');
      }
      if (typeof wrap !== 'function') throw new core.InvalidArgumentError('withTransport needs a function from a transport to a transport.');
      // The lifetime guard goes OUTSIDE every wrapper too: a wrapper may unwrap what it is handed (`scopedClient` re-bases on the
      // client under a scope it finds), so a guard left only underneath it could be skipped.
      const live = (transport) => guarded(wrap(bare.get(transport) || transport), true);
      const liveRemembered = (transport) => remembered(live(transport));
      // The SDK checks what `wrap` returns for its own two pieces; the `dataverse` client's is checked here, before anything is sent.
      const wrapped = live(client);
      if (!wrapped || typeof wrapped.get !== 'function' || typeof wrapped.post !== 'function') {
        throw new core.InvalidArgumentError('withTransport: wrap must return a transport (get, post, patch, delete).');
      }
      // Each connectivity client is wrapped on its own, never merged into one: each serves its own audience (and token), so a request
      // must still reach the client of the audience it was made for.
      const wrappedClients = {};
      for (const [name, auxClient] of Object.entries(clients)) {
        const own = live(auxClient);
        if (!own || typeof own.get !== 'function') throw new core.InvalidArgumentError(`withTransport: wrap must return a transport for ${name}.`);
        wrappedClients[name] = own;
      }
      return facade(core.withSessionTransport(sessionLike, liveRemembered), core.withTransport(over, liveRemembered), wrapped, wrappedClients);
    };
    // The root facade itself, not a spread copy of it: the source connection rides on it under a non-enumerable symbol.
    const root = facade(session, connection, liveClient, auxiliary);
    // The retired SDK had no lifecycle; an SDK session holds its storage until disposed (a second session on the same storage object is refused
    // with SESSION_STORAGE_IN_USE). A caller that drops a compat SDK without disposing keeps that storage object claimed.
    root.dispose = () => {
      disposed = true;
      return session.dispose();
    };
    return root;
  };
}

module.exports = { createMakerSdkFactory, PLACEMENT, LABELLED_OPERATIONS: Object.keys(LABELLED), isMetadataPath };
