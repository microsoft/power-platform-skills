'use strict';
// app.theme (Preview): the strict read policy for the SDK's app theme reads.
//
// The bundled SDK's theme reads are permissive in ways that lose evidence, and the bundle is vendored and never edited:
//   - its setting-definition read drops a row with no `uniquename` and lets a second row of one name overwrite the first;
//   - its setting-row read accepts a definition id the read did not ask for, and turns a value that is not text into '';
//   - its web resource lookup by name takes the FIRST matching row of the FIRST page and reads a match with no id as
//     "no such resource" — so a lookup that says "absent" can hide a real row.
// A build that turns such a read into a write (set the theme, keep a version, add a member) must never act on a row it
// could not place. So the answers are judged here, at the HTTP client the SDK is given, BEFORE the SDK filters them:
// every returned row is placed against what the read asked for, or the read fails with APP_THEME_READ_INCOMPLETE and the
// operation's outcome is unknown. Nothing is guessed, and a row is never dropped to make an answer fit.
//
// Callers. The build and verify; the download captures a theme through the explicit route instead (the read session's
// theme reads port, engine/gates/session-root.js, the gate run's `themeRead` facet over the same rules), and no caller may be added here (tests/ambient-theme-scope-users.test.js).
//
// Runs. A theme run's setting-key proof is shared by object identity of the client it is keyed on. The ambient route keys it on
// `sdk.dataverse`, so only wrappers of ONE SDK share it (two SDKs made over one HTTP client have different `.dataverse` objects).
// A build root's runs (themeRunsOver) key it on the `client` their binder answers: the root's Dataverse session, the one object
// scripts/host/build-root-bases.js makes both bases over. A binder that answers each base's own `.dataverse` shares nothing.
//
// Scope. The policy judges an answer only while a theme operation of THIS client is running: each operation sends through a
// theme read view (themeReadView, the command line's ambientThemeReads port) whose requests carry its scope, and a read made
// outside every scope — any other feature's read, through the same client — is passed through untouched. Inside a scope only
// the read shapes the SDK's theme code sends (listed at READ_SHAPES) are judged; every other request is the client's own.
//
// Pages. A judged collection is read to its end here, through the original client: every `@odata.nextLink` is followed
// (same origin and API root only, never a link seen before, at most MAX_PAGES pages), every page must carry a `value`
// list, and a page that says more rows exist without a link is incomplete. The SDK is handed ONE answer: the first
// page's status and headers with every row, and no continuation — so it never reads a partial set as a whole one. These
// continuation GETs are the only requests the policy adds; it never changes or adds a write.
//
// Writes. While a scope is open the policy also COUNTS the writes sent through the client (it never changes one). A
// failed operation with zero writes has authoritative no-write evidence; one with any write may have saved part of its
// work, so engine/features/app/app-theme.js reports it unknown rather than guessing which part.
//
// Collection answers: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query-data-web-api
// Paging: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query/page-results

const { scopedClient } = require('../../engine/context/request-scope.js');
const { Lifetime, ViewMark, requestFacet, refuseUnusable, coded, missingScope, runScoped } = require('../../engine/context/run-scope-gates.js');
// The command line's theme operations send through a view that carries their scope (ambientThemeReads: themeReadView). The
// ambient store is the compatibility path of withThemeReadScope, which no production caller enters any more
// (scripts/host/ambient-context.js). Precedence is strict (engine/context/run-scope-gates.js): a request that
// carries a scope is judged by its own theme scope alone (none: used as it is), and the ambient one only decides a
// request that carries no scope.
const { ambient } = require('../host/ambient-context.js');

// The rules — the read shapes, how each shape's rows are placed, the page checks, the failure's words — are the engine's
// (engine/gates/theme-read.js), shared with the explicit `themeRead` facet of the gate run; this module is the ambient
// route over them: the ambient scope, the delegating Proxy and the Node URL parser.
const T = require('../../engine/gates/theme-read.js');

const { READ_INCOMPLETE, MAX_PAGES, THEME_SETTING, HEADER_SETTING, MORE_RECORDS, NEXT_LINK, isGuid, lower } = T;
// The run-free reads and checks the theme rests on (the setting row's key, where the app's row is now) are the engine's
// (engine/features/app/app-theme-identity.js); re-exported here for the callers and tests that have always found them here.
const { isReadIncomplete, assertThemeIdentityConstraint, readThemeSettingIdentity, KEY_ATTRIBUTES, IDENTITY_UNPROVEN } = require('../../engine/features/app/app-theme-identity.js');
// Marks set by this module: on a guarded client (its guard token), on an SDK whose client is guarded.
const GUARD_TOKEN = Symbol.for('model-apps.app-theme-read-guard');
const SDK_GUARD = Symbol.for('model-apps.app-theme-read-guarded-sdk');
const WRITE_METHODS = new Set(['post', 'patch', 'put', 'delete', 'postRaw', 'patchRaw']);

const storage = new ambient.Store();
// The facet a run's view carries its theme read scope in (themeReadFacets).
const THEME_SCOPE_FACET = 'appThemeReadScope';
const defaultError = (code, message) => Object.assign(new Error(message), { code });

// A request of a scope whose verdict was taken (`seal`): refused unsent, so nothing it could answer arrives after the decision.
const sealedRefusal = (guard) => guard.makeError(READ_INCOMPLETE, 'app.theme: a request was not sent: its theme read scope was sealed when the operation decided; nothing was read or written.');
// Called on the guard, as this module always called it: a caller's factory may read its receiver (`this.client`).
const incomplete = (guard, scope, shape, reason) => T.incompleteRead(scope, shape, reason, (code, message) => guard.makeError(code, message));

// Split a full URL the SDK sends into its API root (`https://<host>/api/data/v9.2`), the path after it and its query.
function partsOf(url) {
  let parsed;
  try { parsed = new URL(url); } catch { return null; }
  return T.apiParts(parsed.origin, parsed.pathname, parsed.searchParams.get('$select'), parsed.searchParams.get('$filter'));
}

// Every row of a judged collection, all pages, or an `incomplete` failure. `first` is the SDK's own first answer.
async function allRows(guard, scope, shape, url, options, first) {
  const start = partsOf(url);
  const seen = new Set([url]);
  const rows = [];
  let response = first;
  for (let page = 1; ; page += 1) {
    const body = response && response.body;
    const noRows = T.pageRowsReason(body);
    if (noRows) throw incomplete(guard, scope, shape, noRows);
    rows.push(...body.value);
    const after = T.pageAfter(body, page, seen, start, partsOf);
    if (after.reason) throw incomplete(guard, scope, shape, after.reason);
    if (after.next === null) return rows;
    const link = after.next;
    seen.add(link);
    // A later page is a request of its own: not sent once the run's scope has ended (themeReadFacets' `end`).
    refuseUnusable(scope, () => true, 'app.theme: a later page of a read');
    response = await guard.client.get(link, options);
    if (!response || !(response.status >= 200 && response.status < 300)) throw incomplete(guard, scope, shape, T.LATER_PAGE_FAILED);
  }
}

const { shapeOf, judgeRows, judgeSetting } = T;

/**
 * `httpClient` with the theme read policy: while a scope of this guard is open (withThemeReadScope), each judged read's
 * answer is read to its end and every row placed, or `get` throws `makeError('APP_THEME_READ_INCOMPLETE', message)`;
 * writes are counted on the scope. Outside every scope the client is used as it is. Every other member runs on the
 * client itself (a delegating Proxy, as engine/transport/collection-answers.js's guard is), so a client with private state works.
 */
function guardAppThemeReads(httpClient, makeError = defaultError) {
  if (!httpClient || typeof httpClient.get !== 'function') return httpClient;
  if (httpClient[GUARD_TOKEN]) return httpClient;
  const token = { name: 'app-theme-read-guard' };
  const guard = { client: httpClient, makeError };
  // A scoped request: its own theme scope, which must be this guard's and still open, else it is refused unsent (a scope
  // of another guard would leave its reads unjudged, an ended one would count them on an operation that has decided).
  // An unscoped request: the ambient scope, answering only for THIS guard, as always.
  const active = (options) => {
    const open = storage.getStore();
    const { scoped, value, missing } = requestFacet(options, THEME_SCOPE_FACET, open);
    // A scoped request with no theme scope of its own inside this guard's ambient one would be read unjudged inside an
    // operation that judges every read: refused unsent (engine/context/run-scope-gates.js `missing`).
    if (missing && open.token === token) throw missingScope('app.theme: a request', 'theme read scope');
    if (scoped && value !== undefined) refuseUnusable(value, (s) => s.token === token, 'app.theme: a request');
    return value && value.token === token ? value : null;
  };
  // A read made inside a scope is tracked on it until it settles (the scope's `join`); outside every scope nothing is kept.
  const get = (url, options) => {
    let scope;
    try { scope = active(options); } catch (e) { return Promise.reject(e); }
    if (scope && scope.sealed) return Promise.reject(sealedRefusal(guard));
    const read = judged(scope, url, options);
    if (scope) {
      scope.pending.add(read);
      const settle = () => { scope.pending.delete(read); };
      read.then(settle, settle);
    }
    return read;
  };
  const judged = async (scope, url, options) => {
    const response = await httpClient.get(url, options);
    if (!scope) return response;
    // A run's scope (themeReadFacets) may end while its read is in flight: its answer is then not judged or counted on an
    // operation that has decided. An ambient scope has no end of its own and is judged as it always was.
    refuseUnusable(scope, () => true, 'app.theme: the answer of a read');
    const parts = partsOf(url);
    const shape = parts ? shapeOf(parts.path, parts.select) : null;
    // A status the SDK reports (a 403's words, a 404) stays the SDK's to report: only a 2xx answer is judged.
    if (!shape || !response || !(response.status >= 200 && response.status < 300)) return response;
    scope.reads += 1;
    if (shape === 'setting') {
      const reason = judgeSetting(response.body, parts.path);
      if (reason) throw incomplete(guard, scope, shape, reason);
      return response;
    }
    const rows = await allRows(guard, scope, shape, url, options, response);
    const reason = judgeRows(shape, rows, parts, scope);
    if (reason) throw incomplete(guard, scope, shape, reason);
    const body = { ...response.body, value: rows };
    delete body[NEXT_LINK];
    delete body[MORE_RECORDS];
    return { ...response, body };
  };
  // A write's options: (url, options) for a delete, (url, body, options) for the others.
  const counted = (key, method) => (...args) => {
    let scope;
    try { scope = active(args[key === 'delete' ? 1 : 2]); } catch (e) { return Promise.reject(e); }
    if (scope && scope.sealed) return Promise.reject(sealedRefusal(guard));
    if (scope) scope.writes += 1;
    return method.apply(httpClient, args);
  };
  return new Proxy({}, {
    get: (_, key) => {
      if (key === 'get') return get;
      if (key === GUARD_TOKEN) return token;
      const value = httpClient[key];
      if (typeof value !== 'function') return value;
      return WRITE_METHODS.has(key) ? counted(key, value) : value.bind(httpClient);
    },
    has: (_, key) => key === 'get' || key === GUARD_TOKEN || key in httpClient,
  });
}

/** Mark `sdk` as made over `guardedClient` (the client guardAppThemeReads returned), so a theme operation may run on it. */
function markThemeReadGuarded(sdk, guardedClient) {
  const token = guardedClient && guardedClient[GUARD_TOKEN];
  if (!token) throw new TypeError('markThemeReadGuarded: the client is not one guardAppThemeReads returned');
  Object.defineProperty(sdk, SDK_GUARD, { value: token, configurable: false, enumerable: false, writable: false });
  return sdk;
}

const isThemeReadGuarded = (sdk) => Boolean(sdk && sdk[SDK_GUARD]);

/** Refuse an SDK whose reads are not under this policy: a theme operation on it could act on a row it cannot place. */
function assertThemeReadGuard(sdk, makeError = defaultError) {
  if (isThemeReadGuarded(sdk)) return;
  throw makeError(READ_INCOMPLETE, 'app.theme: this SDK was not made with the strict theme reads (themeReads), so a theme read cannot be proven complete; nothing was read or written.');
}

/**
 * Run `work(scope)` with the theme read policy of `sdk`'s client active for it, and for nothing else. `descriptor.appId`
 * is the one app the operation's reads may name. A scope already open for the same guard is reused (an operation's
 * nested step), so writes are counted once. `scope.writes` counts writes sent while it is open; `scope.incomplete` is
 * set by the first read that could not be placed, even when the SDK turned that failure into a warning.
 */
function withThemeReadScope(sdk, descriptor, work) {
  const token = sdk && sdk[SDK_GUARD];
  if (!token) throw new TypeError('withThemeReadScope: the SDK is not marked as guarded (markThemeReadGuarded)');
  // A view of a run (themeReadView) sends every request in its own scope, so an operation on it is that scope's nested step.
  const own = ViewMark.read(sdk);
  if (own !== undefined) {
    if (Lifetime.ended(own)) throw coded('RUN_SCOPE_ENDED', 'app.theme: nothing was sent: the theme read scope of this view has ended');
    return work(own);
  }
  const open = storage.getStore();
  if (open && open.token === token) return work(open);
  const scope = openThemeScope(token, descriptor);
  return storage.run(scope, () => work(scope));
}

// A theme read scope of the guard `token` (withThemeReadScope, themeReadFacets).
function openThemeScope(token, descriptor) {
  const appId = descriptor && isGuid(descriptor.appId) ? lower(descriptor.appId) : null;
  const pending = new Set();
  // `join()`: wait until no judged read of this scope is still in flight, so an operation that finalizes on `scope.incomplete`
  // decides after every read it started, even one the SDK left unawaited. A read started while waiting is waited for too.
  const join = async () => { while (pending.size) await Promise.allSettled([...pending]); };
  // `seal()`: join, then refuse every later request of the scope in the same turn as the last empty check, and answer the
  // counters and the first incomplete read as they stood then — a final verdict's evidence, which no later read can change.
  // Only the download's capture seals; the build and verify never do, so their scopes behave as they always have.
  const seal = async () => {
    while (pending.size) await Promise.allSettled([...pending]);
    scope.sealed = true;
    return Object.freeze({ writes: scope.writes, reads: scope.reads, incomplete: scope.incomplete });
  };
  const scope = { token, appId, definitions: new Map(), plain: new Map(), writes: 0, reads: 0, incomplete: null, pending, join, seal, sealed: false };
  return scope;
}

/**
 * The explicit form of withThemeReadScope: a fresh theme read scope of `sdk`'s guard (`scope`, the object withThemeReadScope
 * hands its work) and the `facets` a run builds its view with — `maker.withTransport((t) => scopedClient(t, facets))` — so
 * every request sent through that view, the SDK's own included, is judged and counted on `scope`, and nothing else is.
 */
function themeReadFacets(sdk, descriptor) {
  const token = sdk && sdk[SDK_GUARD];
  if (!token) throw new TypeError('themeReadFacets: the SDK is not marked as guarded (markThemeReadGuarded)');
  // Fenced (engine/context/request-scope.js Lifetime): the client stops every attempt of a request of this scope once it has
  // ended, a retry scheduled inside the operation included, since the scope counts every request its view sends.
  const scope = Lifetime.open(openThemeScope(token, descriptor), { fenced: true });
  // `end()`: the operation is over (engine/context/run-scope-gates.js runScoped); a request sent later through its view is refused.
  return Object.freeze({ scope, facets: Object.freeze({ [THEME_SCOPE_FACET]: scope }), end: () => Lifetime.end(scope) });
}

/**
 * themeReadFacets with its view made: `{ sdk, scope, end }`, where `sdk` is `sdk.withTransport` over the facets. The view
 * keeps the guard's mark (a view of a guarded SDK sends through the same guarded client), so a theme operation accepts it,
 * and withThemeReadScope on it reuses `scope` rather than opening an ambient one its requests would never read.
 */
function themeReadView(sdk, descriptor) {
  // Asked again on a run's own view (a nested step of the same operation), it borrows that view's scope as withThemeReadScope
  // does: one scope per operation, ended by the operation that made it — never a second lifetime that would outlive it.
  const own = ViewMark.read(sdk);
  if (own !== undefined) {
    if (Lifetime.ended(own)) throw coded('RUN_SCOPE_ENDED', 'app.theme: nothing was sent: the theme read scope of this view has ended');
    return Object.freeze({ sdk, scope: own, end: () => {} });
  }
  const { scope, facets, end } = themeReadFacets(sdk, descriptor);
  const view = sdk.withTransport((t) => scopedClient(t, facets));
  Object.defineProperty(view, SDK_GUARD, { value: sdk[SDK_GUARD], configurable: false, enumerable: false, writable: false });
  new ViewMark(view, scope);
  return Object.freeze({ sdk: view, scope, end });
}

/**
 * The theme reads port of engine/features/app/app-theme.js over the command line route: `guarded(sdk)` — the SDK was made over a
 * guarded client; `open(sdk, descriptor, work)` — run `work(scope, view)` with `view` the SDK's theme read view (themeReadView):
 * every request the work sends through it is judged and counted on `scope`, and once the work settles the scope ends, so a
 * request sent later through the view is refused unsent. On a run's own view (a nested step) it is that view and its scope.
 */
const ambientThemeReads = Object.freeze({
  guarded: (sdk) => isThemeReadGuarded(sdk),
  open: (sdk, descriptor, work) => { const run = themeReadView(sdk, descriptor); return runScoped(run, work, run.scope, run.sdk); },
});

// The theme run state (engine/features/app/app-theme.js createAppThemeRun) of a build or a verify over this ambient route,
// kept for as long as that SDK lives — the lifetime this state has always had, when it was held in module WeakMaps keyed on
// the SDK (and the key proof on the SDK's client). It has to outlive one attempt: build-model-app.js retries a whole build
// with the same provision SDK, and a fresh run on the retry would forget the theme it left unknown (and set it again), re-read
// the setting row key (and halt the retry if that read now fails) and re-read memberships already proven. The build's own
// read-back of the theme it set goes through the same SDK, so it shares the run; the inline verify reads on a throwaway SDK
// (verify-model-app.js appTheme), so its run is its own and it proves after the apply what the apply proved.
// The key proof stays per client object, as before: wrappers of one SDK (one `.dataverse`) share it.
const ambientRuns = new WeakMap();
const provenKeyClients = new WeakSet();
const isHolder = (value) => Boolean(value) && (typeof value === 'object' || typeof value === 'function');
// The key proof of every run over one Dataverse client is one fact: `proven` holds the clients whose setting row key was read Active.
function shareKeyProof(run, client, proven) {
  Object.defineProperty(run, 'keyProven', {
    enumerable: true,
    get: () => proven.has(client),
    set: (value) => { if (value === true) proven.add(client); },
  });
}
function ambientThemeRunFor(sdk) {
  const { createAppThemeRun } = require('../../engine/features/app/app-theme.js');
  if (!isHolder(sdk)) return createAppThemeRun(ambientThemeReads);
  if (ambientRuns.has(sdk)) return ambientRuns.get(sdk);
  const run = createAppThemeRun(ambientThemeReads);
  const client = sdk.dataverse;
  if (isHolder(client)) shareKeyProof(run, client, provenKeyClients);
  ambientRuns.set(sdk, run);
  return run;
}

// The engine route's theme runs: one per base of ONE build root (the root's two SDK bases, scripts/host/build-root-bases.js:
// `provision`, the header-less one the theme is set and verified through, and the solution one, `sdk`), kept for the root's
// life, so a retry and the build's read-back of the theme it set find what an attempt left, as the ambient route's run per SDK
// does. The inline verify is handed none of them: its post lease makes a fresh state over the 'provision' run's reads port
// that carries over only the apps whose theme set was left unknown (scripts/host/build-root-leases.js themeRunFor), so it
// proves after the apply what the apply proved. A base is named, never handed: a name the root does not have is refused, and
// no run is made for it. What one base learned (a theme left unknown, the setting type, the memberships proven) stays its own;
// the key proof is shared by the bases answered with the SAME client object, which for a root is its one Dataverse session
// (makeBuildBases' `client`), never a base's own `.dataverse`.
const THEME_BASES = Object.freeze(['provision', 'sdk']);
const isThemeReadsPort = (reads) => isHolder(reads) && Object.isFrozen(reads) && typeof reads.guarded === 'function' && typeof reads.open === 'function';
/**
 * @param {(base: string) => { reads: { guarded: Function, open: Function }, client: object }} readsFor the base's theme reads port
 *   (frozen, the shape createAppThemeRun takes) and `client`, the root's Dataverse session the base reads through (one object per
 *   root, the same for both bases: bases answered with the same object share the key proof, with different objects nothing);
 *   asked once per base, at its first open; a throw from it passes through and nothing is kept
 * @returns {Readonly<{ open: (base: string) => object }>} `open(base)`: that base's run, the same one on every call
 */
function themeRunsOver(readsFor) {
  if (typeof readsFor !== 'function') throw new TypeError('themeRunsOver: readsFor(base) is required');
  const runs = new Map();
  const proven = new WeakSet();
  return Object.freeze({
    open(base) {
      if (typeof base !== 'string' || !THEME_BASES.includes(base)) throw new TypeError(`app.theme: no theme run is made for a name that is not one of this root's bases (${THEME_BASES.join(', ')})`);
      if (runs.has(base)) return runs.get(base);
      const answer = readsFor(base);
      // The binder may itself open this base while answering (a lazy port that reads through its own run); the run that open
      // made is the base's run, so this answer is dropped rather than making a second run no later open would return.
      if (runs.has(base)) return runs.get(base);
      const reads = isHolder(answer) ? answer.reads : undefined;
      const client = isHolder(answer) ? answer.client : undefined;
      if (!isThemeReadsPort(reads)) throw new TypeError(`app.theme: no theme run was made for base '${base}': its reads port is not a frozen { guarded(sdk), open(sdk, descriptor, work) }`);
      const { createAppThemeRun } = require('../../engine/features/app/app-theme.js');
      const run = createAppThemeRun(reads);
      if (isHolder(client)) shareKeyProof(run, client, proven);
      runs.set(base, run);
      return run;
    },
  });
}
module.exports = {
  guardAppThemeReads,
  markThemeReadGuarded,
  isThemeReadGuarded,
  assertThemeReadGuard,
  withThemeReadScope,
  themeReadFacets,
  themeReadView,
  ambientThemeReads,
  ambientThemeRunFor,
  themeRunsOver,
  THEME_BASES,
  isReadIncomplete,
  assertThemeIdentityConstraint,
  readThemeSettingIdentity,
  READ_INCOMPLETE,
  IDENTITY_UNPROVEN,
  MAX_PAGES,
  THEME_SETTING,
  HEADER_SETTING,
  KEY_ATTRIBUTES,
};
