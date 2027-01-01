'use strict';
// What an operation that declares no mutation is handed: a session it can only READ through, by construction rather than by promise.
//
// Two layers, each closed on its own:
//   the transport  `createCheckedTransport(client, { policy })` is the HttpClient the SDK is made over. Its `get` snapshots the
//                  request (the options become frozen own data, read once; an accessor, a symbol key or an option other than
//                  `headers` is refused), asks the session's read policy (read-policy.js `admitCall`) whether that snapshot is one
//                  of the admitted read shapes, and hands the client the SNAPSHOT - so what the client signs and sends, on every
//                  attempt, is what was screened. `post`, `patch` and `delete` stay present (the SDK refuses a client without them)
//                  and refuse by name; `put`, `postRaw` and `patchRaw` are absent, so the SDK never plans a write it could only
//                  attempt. The same policy is checked again on every attempt at the final send (run-transport.js `openSession`):
//                  this layer gives the early, named refusal; that one is the authority. A continuation is followed only when the
//                  page before it, of the same chain and logical call, issued it (continuation-chain.js), once.
//   the facade     `readOnlyFacade(sdk)` is what the operation holds: a frozen, null-prototype object with exactly the approved
//                  read surface (READ_MODEL_APP_SURFACE), each member bound at construction to the SDK's OWN data property -
//                  never an inherited one, never a getter. No `dataverse.post`, no `withTransport`, no `dispose`, no `then`. What a
//                  member answers is handed over only as an OWNED COPY of plain data (objects, arrays, text, numbers, booleans,
//                  null, bytes as a fresh Uint8Array): a function, an accessor, a Date, a class instance or any other object
//                  anywhere in it is refused (SESSION_RESULT_UNAPPROVED), and a failure is handed over as an error made here with
//                  the failure's primitive fields only - so no client, SDK or view can ride out on a result or an error. A surface
//                  other than the approved one is refused by name (SESSION_SURFACE_UNAPPROVED): a declaration cannot widen what it
//                  is handed.
//                  What a member is called WITH is admitted the same way, per member (ARGUMENT_SHAPES): text where it takes text,
//                  and options only as an owned, frozen copy of this realm's plain data - no argument list is forwarded as it
//                  came, and one of another shape is refused before the SDK is called (SESSION_ARGUMENT_UNAPPROVED).
// The realm rule for the sdk port (ports/sdk.js) is what makes the owned copy possible: a member's answer is data of the engine's
// realm, from an SDK in this realm or a host adapter that marshalled it. It is ENFORCED here, not assumed: the copy is made with
// the clone's `ownRealm` (support/clone.js), so an object, an array or bytes of another realm, handed over live, is refused by
// identity before any member of it is read (SESSION_RESULT_UNAPPROVED). The general clone, used where a host's plain data of
// another realm is meant to be copied, is unchanged.
// What this module assumes of an sdk-port object's identity, and why each holds under that rule: a member's answer is waited on
// only when its prototype IS this realm's Promise.prototype (support/teardown.js isNativePromise) - a promise of another realm is
// not awaited but copied, and so refused; a result's prototypes are compared with this realm's Object, Array and Uint8Array
// prototypes, as above; nothing else (no `instanceof`, no `constructor`) is read of what the SDK answers. A failure is read
// through its own descriptors only, whatever its realm, and only its primitive fields are kept.
// Both count the work under way, so the session root (gates/session-root.js) can drain it before it disposes the SDK, and both refuse every
// call once revoked (SESSION_CLOSED).

const { scopeOf, transferRequestScope } = require('../context/request-scope.js');
const { recarry, refusingEntry, CALL_ENTRY, LAYER, mintLayer, forwardFrom } = require('../context/scope-lineage.js');
const { pathOnly } = require('../support/readonly-operations.js');
const { READ_ONLY_SESSION_WRITE_REFUSED: WRITE_REFUSED, DATA_PLAN_SURFACE } = require('./read-policy.js');
const { clonePlain, recordOf, READ_RESULT_LIMITS } = require('../support/clone.js');
const { withoutClientMarks } = require('./client-marks.js');
const { isNativePromise } = require('../support/teardown.js');
const { createContinuationChains } = require('./continuation-chain.js');
const { TEARDOWN_PLAN_SURFACE, withoutMarks } = require('./teardown-read-shapes.js');
const { ownRequestClientOf } = require('./dataverse-requests.js'); const { memberAt } = require('../support/sdk-families.js'); // the engine's Dataverse requests, as the SDK's own request call; the SDK's members where it places them

const SESSION_CLOSED = 'SESSION_CLOSED';
const SURFACE_INCOMPLETE = 'READ_ONLY_SURFACE_INCOMPLETE';
const SURFACE_UNAPPROVED = 'SESSION_SURFACE_UNAPPROVED';
const RESULT_UNAPPROVED = 'SESSION_RESULT_UNAPPROVED';
const READ_FAILED = 'SESSION_READ_FAILED';
const ARGUMENT_UNAPPROVED = 'SESSION_ARGUMENT_UNAPPROVED';

// What readModelApp (app.read) uses of the SDK it is handed, measured over every read the suite drives
// (scripts/tests/read-only-surface.test.js holds it to that): five members, and the Dataverse client's two reads and its URL builder.
// `getAbsolute` follows an @odata.nextLink (the next link of its own chain only, continuation-chain.js, and an admitted read shape at the
// send); `apiUrl` only builds a URL.
const READ_MODEL_APP_SURFACE = Object.freeze({
  members: Object.freeze(['fetchArtifact', 'fetchArtifactList', 'fetchEntityMetadata', 'getSolution', 'queryRecords']),
  dataverse: Object.freeze(['apiUrl', 'get', 'getAbsolute']),
});
// What a theme capture's child scope is handed (engine/features/app/app-theme.js downloadAppTheme): the SDK's one theme read and
// the strict logo lookup through the Dataverse client's `get` - seen through that scope, issued and revoked by it, and nothing else.
const THEMED_READ_SURFACE = Object.freeze({
  members: Object.freeze(['getAppTheme']),
  dataverse: Object.freeze(['get']),
});
// The teardown preview's surface (TEARDOWN_PLAN_SURFACE) is defined with its reads, in teardown-read-shapes.js; the data plan's in read-policy.js.
// What the explicit managed download's restore (scripts/lib/declared-*-io.js) uses besides app.read's own: `getArtifact`, the
// workspace copy of a declaration it has just fetched, which it proves against the store, and `getEntityPrivileges`, a table's
// privileges, which a persona's role proof reads (engine/features/app/persona-restore.js; the managed-persona golden). Handed only to a session made
// for a managed LOCAL app.read (gates/session-root.js `managed`); the reads they send are held to read-policy.js's managed targets.
const MANAGED_READ_SURFACE = Object.freeze({
  members: Object.freeze([...READ_MODEL_APP_SURFACE.members, 'getArtifact', 'getEntityPrivileges']),
  dataverse: READ_MODEL_APP_SURFACE.dataverse,
});
const APPROVED_SURFACES = Object.freeze([READ_MODEL_APP_SURFACE, THEMED_READ_SURFACE, TEARDOWN_PLAN_SURFACE, MANAGED_READ_SURFACE, DATA_PLAN_SURFACE]);
// The surface each read-only operation's root session hands out; a theme capture's child scope is THEMED_READ_SURFACE's.
const OPERATION_SURFACES = Object.freeze(Object.assign(Object.create(null), {
  'app.read': READ_MODEL_APP_SURFACE,
  'app.teardown.plan': TEARDOWN_PLAN_SURFACE, 'data.plan': DATA_PLAN_SURFACE, 'app.list': DATA_PLAN_SURFACE,
}));

// What each member of the surfaces is called with, in order: `text` a string, required; `options` absent (undefined) or a plain
// object of this realm's data - the query options of queryRecords, a list's filter, a page read's `{ overwrite }`, a Web API read's
// `{ headers }` - copied, frozen and bounded (no bytes), so the SDK is handed the engine's own copy, read once. More arguments, a
// missing text or one of another shape is refused before the member is called.
const TEXT = 'text';
const OPTIONS = 'options';
const ARGUMENT_SHAPES = Object.freeze({
  fetchArtifact: Object.freeze([TEXT, TEXT, OPTIONS]),
  fetchArtifactList: Object.freeze([TEXT, OPTIONS]),
  fetchEntityMetadata: Object.freeze([TEXT, OPTIONS]),
  getSolution: Object.freeze([TEXT]),
  queryRecords: Object.freeze([TEXT, OPTIONS]),
  resolveArtifact: Object.freeze([TEXT, OPTIONS]),
  getAppTheme: Object.freeze([TEXT]),
  getArtifact: Object.freeze([TEXT, TEXT]),
  getEntityPrivileges: Object.freeze([TEXT]),
  apiUrl: Object.freeze([TEXT]),
  get: Object.freeze([TEXT, OPTIONS]),
  getAbsolute: Object.freeze([TEXT, OPTIONS]),
});
const OPTIONS_BOUND = Object.freeze({ maxDepth: 8, maxNodes: 10_000, bytes: false, freeze: true, ownRealm: true });

// The arguments `name` is called with, as admitted (a fresh list), or the refusal.
function admitArguments(name, args, makeError) {
  const shape = ARGUMENT_SHAPES[name];
  const refused = (why) => makeError(ARGUMENT_UNAPPROVED, `A read's ${name} was called with ${why}; nothing was read.`);
  if (args.length > shape.length) return { error: refused(`more than ${shape.length} argument(s)`) };
  const admitted = [];
  for (let i = 0; i < shape.length; i += 1) {
    const value = args[i];
    if (shape[i] === TEXT) {
      if (typeof value !== 'string') return { error: refused(`argument ${i + 1} not text`) };
      admitted.push(value);
    } else if (i < args.length && value !== undefined) {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return { error: refused(`argument ${i + 1} not an options object`) };
      try {
        admitted.push(clonePlain(value, OPTIONS_BOUND));
      } catch {
        return { error: refused(`options that are not plain data of this realm`) };
      }
    } else if (i < args.length) {
      admitted.push(undefined);
    }
  }
  return { args: admitted };
}

// The admitted arguments (admitArguments' frozen copies: what the SDK is handed) held to the surface's measured `calledWith` rule
// for `name`, or the refusal. A surface with no rule for `name` (app.read's) admits what admitArguments admitted, as before.
function admitMeasured(rule, name, args, boundApp, makeError) {
  if (!rule) return null;
  const refused = (why) => makeError(ARGUMENT_UNAPPROVED, `A read's ${name} was called with ${why}; nothing was read.`);
  if (!rule.text.includes(args[0])) return refused(`'${args[0]}', which this operation does not read through it`);
  const options = args[1];
  // Absent options are refused too: no measured call omits them, and the SDK's default reads every column of every row.
  if (options === undefined) return refused('no options');
  const unknown = Object.keys(options).filter((key) => !rule.options.includes(key));
  if (unknown.length) return refused(`the option(s) ${unknown.join(', ')}, which this operation does not use`);
  const value = rule.boundApp ? options[rule.boundApp] : null;
  // Fail closed: with no app bound there is no app it may look up.
  if (rule.boundApp && (typeof boundApp !== 'string' || typeof value !== 'string' || value.toLowerCase() !== boundApp.toLowerCase())) {
    return refused('an app other than the one this run was opened for');
  }
  return null;
}

// The value of an own data property, or undefined - never a getter's answer, never an inherited value.
function ownValue(owner, name) {
  if (owner === null || (typeof owner !== 'object' && typeof owner !== 'function')) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(owner, name);
  return descriptor && 'value' in descriptor ? descriptor.value : undefined;
}

// The request options as frozen own data, or the reason they are not. The SDK passes `{ headers }` (or nothing); a request scope
// rides on the options object as a private mark (request-scope.js), which is carried to the copy before it is frozen.
function snapshotOptions(options) {
  if (options === undefined || options === null) return { value: Object.freeze({}) };
  if (typeof options !== 'object' || Array.isArray(options)) return { why: 'its options are not an object' };
  if (Object.getOwnPropertySymbols(options).length) return { why: 'its options carry a symbol key' };
  const copy = {};
  for (const name of Object.getOwnPropertyNames(options)) {
    const descriptor = Object.getOwnPropertyDescriptor(options, name);
    if (name !== 'headers') return { why: `'${name}' is not an option a read takes` };
    if (!('value' in descriptor)) return { why: 'its headers are behind an accessor' };
    const headers = descriptor.value;
    if (headers === undefined) continue;
    if (headers === null || typeof headers !== 'object' || Array.isArray(headers)) return { why: 'its headers are not an object' };
    if (Object.getOwnPropertySymbols(headers).length) return { why: 'its headers carry a symbol key' };
    const own = {};
    for (const header of Object.getOwnPropertyNames(headers)) {
      const value = Object.getOwnPropertyDescriptor(headers, header);
      if (!('value' in value) || typeof value.value !== 'string') return { why: `its header ${header} is not plain text` };
      own[header] = value.value;
    }
    copy.headers = Object.freeze(own);
  }
  return { value: Object.freeze(transferRequestScope(options, copy)) };
}

// Calls under way, and their settlement. A call that throws synchronously is a rejected one.
function createTracker() {
  const inFlight = new Set();
  return {
    run(fn) {
      let call;
      try {
        call = Promise.resolve(fn());
      } catch (error) {
        call = Promise.reject(error);
      }
      inFlight.add(call);
      const done = () => inFlight.delete(call);
      call.then(done, done);
      return call;
    },
    busy: () => inFlight.size,
    settled: () => Promise.allSettled([...inFlight]).then(() => undefined),
  };
}

/**
 * The HttpClient a read session's SDK is made over. A `get` whose snapshot the policy admits goes to `client`; every other request
 * is refused before it is sent, by name, and recorded (method, path without its query, why). Every call after `revoke()` is refused.
 * @param {object} client the session's HttpClient (http-client.js, made by run-transport.js openSession)
 * A GET refused here (its options, the policy, its page chain; never one refused because the transport was revoked) is told to
 * `refusedRead(scope, url)` when given: it reached neither the gate's view refusal nor the client's failure judgement, yet it is
 * a logical read that failed, and the caller (or an SDK that swallows the rejection) must not leave a capture looking complete.
 * Every request refused here (revoked included) is told to `refused(scope, error)` when given, in the turn it is refused: the session's
 * fault (gates/session-fault.js), which a caller that swallows the rejection cannot undo.
 * `entry(options, layer)`, when given, is a gate run's entry check (gates/gate-run.js `entryRefusal`): the refusal (an Error) of a call
 * whose options carry no held ticket of the run on its own call's carrier, handed to this client (`layer`, its identity), or null
 * - the edge then taken, so nothing read before the GET is handed to `client` can hand the carrier on; asked first, and refused
 * as a GET refused here.
 * @param {{ makeError: (code: string, message: string) => Error, policy: { admitCall(scope: unknown, request: object): void },
 *   refusedRead?: (scope: unknown, url: string) => void, refused?: (scope: unknown, error: Error) => void }} options
 * @returns {{ client: object, revoke(): void, busy(): number, settled(): Promise<void>, refusals(): ReadonlyArray<object>,
 *   endCall(call: object, verdict: string): void, outstanding(call?: object): number, fault(): (Error|null) }}
 */
function createCheckedTransport(client, { makeError, policy, refusedRead, refused: sink, entry, ...rest } = {}) {
  if (!client || typeof client.get !== 'function') throw new TypeError('createCheckedTransport: an HttpClient with get() is required');
  if (typeof makeError !== 'function') throw new TypeError('createCheckedTransport: makeError is required');
  if (!policy || typeof policy.admitCall !== 'function') throw new TypeError('createCheckedTransport: a read policy (read-policy.js) is required');
  if (refusedRead !== undefined && typeof refusedRead !== 'function') throw new TypeError('createCheckedTransport: refusedRead must be a function');
  if (sink !== undefined && typeof sink !== 'function') throw new TypeError('createCheckedTransport: refused must be a function');
  if (entry !== undefined && typeof entry !== 'function') throw new TypeError('createCheckedTransport: entry must be a function');
  // A write mode and caller-chosen read-POST recognisers were options once; neither is offered: a session that writes is not this one.
  const unknown = Object.keys(rest);
  if (unknown.length) throw new TypeError(`createCheckedTransport: '${unknown[0]}' is not an option (a checked transport only reads)`);
  const get = client.get;
  // Behind a gate run's entry check, the client's identity on an edge (scope-lineage.js LAYER): the carrier is handed to it, it
  // takes it, and it hands it on to `client`.
  const layer = entry ? mintLayer() : null;
  const tracker = createTracker();
  // Every GET is placed on a continuation chain (continuation-chain.js): a follow of a link no page of its chain issued is refused
  // here, unsent, and each answer issues the next link of its chain only.
  const chains = createContinuationChains({ origin: policy.origin, entitySets: policy.entitySets, makeError });
  const refused = [];
  let revoked = false;
  const tell = (options, error) => { if (sink) sink(scopeOf(options), error); return Promise.reject(error); };
  const closed = (options) => tell(options, makeError(SESSION_CLOSED, 'This session was closed; nothing was sent.'));
  const refuse = (method, url, why, error, options) => {
    refused.push(Object.freeze({ method, path: pathOnly(url), why }));
    return tell(options, error || makeError(WRITE_REFUSED, `This operation only reads: a ${method} request was refused before it was sent.`));
  };

  // A refused GET is told once, here, with the scope its caller sent (read from the options as given: a refusal of the options
  // has no snapshot); the rejection its caller is handed is the refusal itself, its code and reason unchanged.
  const refuseRead = (url, options, why, error) => {
    if (refusedRead) refusedRead(scopeOf(options), url);
    return refuse('GET', url, why, error, options);
  };
  const checked = {
    get(url, options) {
      if (revoked) return closed(options);
      // A gate run's entry check, first: a call that carries no held ticket of the run on its own options is refused before
      // its options are read, its policy is asked or its URL is parsed.
      const barred = entry ? entry(options, layer) : null;
      if (barred) return refuseRead(url, options, barred.message, barred);
      const snapshot = snapshotOptions(options);
      if (snapshot.why) return refuseRead(url, options, snapshot.why);
      // The copy is what the call hands on: its ticket rides on it from here (scope-lineage.js recarry).
      recarry(options, snapshot.value);
      try {
        policy.admitCall(scopeOf(snapshot.value), { method: 'GET', url, headers: snapshot.value.headers, body: undefined });
      } catch (error) {
        return refuseRead(url, snapshot.value, String((error && error.message) || error), error);
      }
      const claimed = chains.claim(scopeOf(snapshot.value), url);
      if (claimed.error) return refuseRead(url, snapshot.value, claimed.error.message, claimed.error);
      const send = () => Reflect.apply(get, client, [url, snapshot.value]);
      return tracker.run(() => Promise.resolve(layer ? forwardFrom(layer, snapshot.value, client, send, { method: 'GET', url }) : send()).then((answer) => {
        chains.settle(claimed, url, answer); if (typeof policy.observe === 'function') policy.observe(url, answer); // what a later read of the session is held to (read-policy.js)
        return withoutClientMarks(answer);
      }, (failure) => {
        chains.failed(claimed);
        throw failure;
      }));
    },
    post: (url, _body, options) => (revoked ? closed(options) : refuse('POST', url, 'POST is not a read', undefined, options)),
    patch: (url, _body, options) => (revoked ? closed(options) : refuse('PATCH', url, 'PATCH is not a read', undefined, options)),
    delete: (url, options) => (revoked ? closed(options) : refuse('DELETE', url, 'DELETE is not a read', undefined, options)),
  };
  // Behind a gate run's entry check, the client opens no call of its own for an SDK made over it unbound: each is refused by
  // its own method, before the SDK reads anything of the call's (scope-lineage.js `refusingEntry`).
  if (entry) Object.defineProperty(checked, CALL_ENTRY, { value: refusingEntry(checked, (error) => { if (sink) sink(undefined, error); return error; }), enumerable: true });
  if (entry) Object.defineProperty(checked, LAYER, { value: layer });
  Object.freeze(checked);
  return Object.freeze({
    client: checked,
    revoke() { revoked = true; },
    busy: tracker.busy,
    settled: tracker.settled,
    refusals: () => Object.freeze([...refused]),
    /** Ends the logical call `call` (its scope's `readCall` token) as `verdict` says (continuation-chain.js `end`). */
    endCall: (call, verdict) => chains.end(call, verdict),
    /** The pages handed to a logical call and not read yet: of `call`, or of every call still open. */
    outstanding: (call) => chains.outstanding(call),
    /** The follows claimed and not answered yet (continuation-chain.js `following`). */
    following: () => chains.following(),
    /** The first refused or unfinished page chain of the session, or null: a read that has one is not complete. */
    fault: () => chains.fault(),
  });
}

// What a read hands out: an OWNED copy of plain data (support/clone.js `clonePlain`), never the object the SDK answered. A copy
// rather than a check, because a check passes the SDK's own object through, and anything it can reach comes with it: a Date or a
// typed array can carry extra own properties, a view's bytes share their buffer with whatever else the SDK holds, a Proxy answers
// differently on a second read, and a prototype can be poisoned after the check. So the copy holds only plain objects and arrays,
// text, numbers, booleans and null, and bytes as a fresh plain Uint8Array of exactly the viewed range; a function, an accessor, a
// Date (no read of the download answers one: the service's dates are ISO text), undefined, a symbol, a class instance or any other
// object is refused (SESSION_RESULT_UNAPPROVED), and so is anything a Proxy's trap throws while it is copied. Bounded, so a
// result that never ends cannot hold the operation: no read of a model app comes near either bound. An object with NO prototype is
// refused too (`nullPrototype: false`): nothing about it names its realm, so it cannot be proven to be data of this realm, which
// the sdk port's realm rule requires (ports/sdk.js) - the SDK's results are JSON-shaped, and an adapter marshals into ordinary
// objects. Only here: the clone keeps a null-prototype object everywhere else.
const RESULT_BOUND = Object.freeze({ ...READ_RESULT_LIMITS, ownRealm: true, nullPrototype: false });
// The one own property besides its items a read's array carries: queryRecords marks a page that stopped before the last row with a non-enumerable boolean `hasMore` (the SDK's query helper; support/query-completeness.js reads it), which a plain copy would drop.
const PAGE_MARK = 'hasMore';
// The Dataverse client's raw reads: the only answers `answerMarks` are left out of (a delivered HTTP failure), and copied by `parsed`.
const [RAW_GETS, NOT_RAW] = [Object.freeze(['get', 'getAbsolute']), Object.freeze({ marks: Object.freeze([]), bound: RESULT_BOUND })];

function ownedResult(value, { marks, bound } = NOT_RAW) {
  if (bound !== RESULT_BOUND) clonePlain(null, bound); // a raw read's record is checked first, before its answer is looked at
  if (!Array.isArray(value) || !Object.hasOwn(value, PAGE_MARK)) return clonePlain(withoutMarks(value, marks), bound);
  const mark = Object.getOwnPropertyDescriptor(value, PAGE_MARK);
  if (!('value' in mark) || mark.enumerable || typeof mark.value !== 'boolean') throw new TypeError('the page mark is not a plain boolean');
  if (Object.getPrototypeOf(value) !== Array.prototype) throw new TypeError('an Array subclass, or an array of another realm, is not plain data');
  const keys = Reflect.ownKeys(value);
  const { length } = value;
  // Its indices, 'length' and the mark - and nothing else; the length is checked against the bound before anything is made of it.
  if (!Number.isSafeInteger(length) || length > RESULT_BOUND.maxNodes || keys.length !== length + 2) throw new TypeError('an array with a hole or another property');
  const items = new Array(length);
  for (let i = 0; i < length; i += 1) {
    const item = Object.getOwnPropertyDescriptor(value, String(i));
    if (!item || !('value' in item) || !item.enumerable) throw new TypeError('an array item is not plain data');
    items[i] = item.value;
  }
  const copy = clonePlain(items, RESULT_BOUND);
  Object.defineProperty(copy, PAGE_MARK, { value: mark.value, enumerable: false, writable: true, configurable: true });
  return copy;
}

// What a failed read hands out: a fresh error made here, with the failure's code and message and its other own PRIMITIVE data
// properties (the HTTP status, the Dataverse error code ...) - never the error the SDK threw, whose `cause`, response or request
// may reach the client. Read through descriptors only (no getter runs, no toString is called); an error that cannot be read so,
// a Proxy whose trap throws included, becomes a bare failure.
const FAILURE_SKIPPED = new Set(['code', 'message', 'stack', 'cause']);
function ownedFailure(error, makeError) {
  const text = (key) => {
    const descriptor = Object.getOwnPropertyDescriptor(error, key);
    return descriptor && 'value' in descriptor && typeof descriptor.value === 'string' ? descriptor.value : null;
  };
  try {
    if (typeof error === 'string') return makeError(READ_FAILED, error);
    if (error === null || typeof error !== 'object') return makeError(READ_FAILED, 'A read failed.');
    const out = makeError(text('code') || READ_FAILED, text('message') || 'A read failed.');
    for (const key of Object.getOwnPropertyNames(error)) {
      if (FAILURE_SKIPPED.has(key) || Object.hasOwn(out, key)) continue;
      const descriptor = Object.getOwnPropertyDescriptor(error, key);
      const value = 'value' in descriptor ? descriptor.value : undefined;
      if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) out[key] = value;
    }
    return out;
  } catch {
    return makeError(READ_FAILED, 'A read failed.');
  }
}

// Calls an SDK member and answers a promise the session made, settled only with an owned copy or an owned error. Nothing the SDK
// answered is assimilated: a promise's resolution reads `then` (a getter, a Proxy trap) and calls it, so an answer is waited on only
// when it is a native promise of this realm - its prototype Promise.prototype, no own `then` or `constructor` (the two members
// Promise.prototype.then would otherwise look up on it), and Promise.prototype.then applied to it by reference, which also checks it
// is a real promise - and every other answer, a thenable included, is copied as it is (and so refused). Own symbol keys are allowed:
// the runtime marks promises with its own when async hooks are on. The copy is made before it is resolved, so what resolution
// reads is the engine's own plain data. A synchronous throw is a failed read.
//
// `onSettle(failed, copy)`, when given, is told how the call ended IN THE TURN it settles, before the caller can see it: the facade
// ends the call's logical scope there (what its page chains left behind is judged then), with no turn added to the caller's chain
// and the SDK's own promise never wrapped. A throw from it is a failed read.
function ownedCall(invoke, makeError, onSettle = null, refused = (error) => error, raw = NOT_RAW) {
  return new Promise((resolve, reject) => {
    const told = (failed, copy) => {
      if (onSettle === null) return null;
      try {
        onSettle(failed, copy);
        return null;
      } catch (error) {
        return ownedFailure(error, makeError);
      }
    };
    const fail = (error) => {
      const owned = ownedFailure(error, makeError);
      reject(told(true, undefined) || owned);
    };
    const handOver = (value) => {
      let copy;
      try {
        copy = ownedResult(value, raw);
      } catch {
        const unapproved = refused(makeError(RESULT_UNAPPROVED, 'A read answered something other than plain data, which a read-only session does not hand out.'));
        reject(told(true, undefined) || unapproved);
        return;
      }
      const broken = told(false, copy);
      if (broken) reject(broken);
      else resolve(copy);
    };
    let out;
    try {
      out = invoke();
    } catch (error) {
      fail(error);
      return;
    }
    if (isNativePromise(out)) {
      try {
        Reflect.apply(Promise.prototype.then, out, [handOver, fail]);
        return;
      } catch {
        // Not a real promise after all (its brand check failed): copied as it is, and so refused.
      }
    }
    handOver(out);
  });
}

// Whether a member's answer says it stopped before the last row: queryRecords' page mark (support/query-completeness.js). A call that says so may leave a link it was handed unread; one that does not, may not.
const saysMore = (copy) => Array.isArray(copy) && copy.hasMore === true;
const answersLink = (copy) => { // whether a page a raw pager read answers a continuation link (the pager decides whether to follow it)
  const body = copy !== null && typeof copy === 'object' ? copy.body : undefined;
  const link = body !== null && typeof body === 'object' ? body['@odata.nextLink'] : undefined;
  return typeof link === 'string' && link !== '';
};

/**
 * What a read-only operation holds of its SDK: exactly the approved read surface, bound now, counted while it runs, refused after
 * `revoke()`, and answering owned plain data only.
 *
 * With `calls` (the session root's logical calls of the run: `open()` answers `{ sdk, end(verdict) }`, the SDK as one new child
 * scope of the run sees it), every call is made in a LOGICAL CALL of its own - the identity its page chains belong to
 * (continuation-chain.js): a member call is one (the SDK's own pager runs inside it), and so is each raw `dataverse.get` /
 * `getAbsolute`. A raw pager that follows links itself declares its chain: `dataverse.chain()` answers a reader (`apiUrl`, `get`,
 * `getAbsolute`) whose calls share ONE logical call until a page answers no link or a call fails (collectionRows takes it when it is
 * offered). The call ends in the turn it settles: a failure, or a member's answer that says it stopped early (`hasMore`), releases
 * what it holds; any other member's answer completes it (a link it was handed and never read is then the session's fault); a raw
 * single read releases it (its caller reads the link itself, or stops on it). Without `calls`, every call is made through `sdk`
 * itself, as before (a stand-in SDK, a test). Every call it refuses (revoked, an argument or a result it does not approve, a call it
 * cannot open) is told to `refused(error)` when given, as it is refused: the session's fault (gates/session-fault.js).
 * @param {object} sdk
 * @param {{ makeError: Function, surface?: typeof READ_MODEL_APP_SURFACE, calls?: { open(): { sdk: object, end(verdict: string): void } },
 *   refused?: (error: Error) => void, boundApp?: string | null, parsed?: WeakSet<object> | null }} options
 *   `surface` may only be an approved one (READ_MODEL_APP_SURFACE, or THEMED_READ_SURFACE for a theme capture's child scope);
 *   `boundApp` is the app the host opened the run for, read only by a surface whose `calledWith` names a lookup of it; `parsed`, the session's record of what its client's JSON.parse made (run-transport.js), by which a raw read is copied without the slot probes - read (support/clone.js recordOf) only as an own property of the options as given (arguments[1], which the pattern takes apart), never inherited and no getter run; absent or null, no record; anything but a WeakSet, an own accessor included, refuses every raw read
 * @returns {{ facade: object, revoke(): void, busy(): number, settled(): Promise<void> }}
 */
function readOnlyFacade(sdk, { makeError, surface = READ_MODEL_APP_SURFACE, calls = null, refused = null, boundApp = null, linkRefusal = null } = {}) {
  if (typeof makeError !== 'function') throw new TypeError('readOnlyFacade: makeError is required');
  if (!APPROVED_SURFACES.includes(surface)) throw makeError(SURFACE_UNAPPROVED, 'Only an approved read surface can be handed to a read-only operation.');
  if (calls !== null && (typeof calls !== 'object' || typeof calls.open !== 'function')) throw new TypeError('readOnlyFacade: calls opens the logical calls of a run');
  if (refused !== null && typeof refused !== 'function') throw new TypeError('readOnlyFacade: refused is a function');
  const tracker = createTracker();
  let revoked = false;
  const no = (error) => { if (refused) refused(error); return error; };
  const closed = () => no(makeError(SESSION_CLOSED, 'This session was closed; nothing was sent.'));
  const missing = (name) => makeError(SURFACE_INCOMPLETE, `The SDK has no ${name}, which this read-only session must offer.`);
  const bind = (owner, name, label) => {
    const fn = ownValue(owner, name);
    if (typeof fn !== 'function') throw missing(label);
    return fn;
  };
  // Each member as the SDK `of` offers it: [function, receiver]. Read at construction from `sdk` (a member it lacks is refused now,
  // and what is read then is what a call with no logical calls uses - a later swap changes nothing), and from each call's own SDK.
  const memberOf = (name) => (of) => { const found = memberAt(of, name); if (found === undefined) throw missing(name); return found; }; // where the SDK DECLARES it (sdk-families.js memberAt): own data read once, called on its owner
  // Bound from an OWN request port's client (dataverse-requests.js), else from its own `dataverse`; the raw member is checked first.
  const readerOf = (name) => (of) => {
    const raw = ownValue(of, 'dataverse');
    const checked = bind(raw, name, `dataverse.${name}`);
    const requests = ownRequestClientOf(of);
    return requests === undefined ? [checked, raw] : [bind(requests, name, `dataverse.${name}`), requests];
  };
  // The preview's settings are the surface's OWN data, never inherited: a value planted on Object.prototype must not hand app.read's
  // surface, which declares neither, marks to leave out or argument rules. The marks are left out of a raw GET's answer only
  // (RAW_GETS): a member such as queryRecords hands rows to its caller, which would read a failure seen as data as "no rows".
  const [rawRead, calledWith] = [Object.freeze({ marks: ownValue(surface, 'answerMarks') || NOT_RAW.marks, bound: Object.freeze({ ...RESULT_BOUND, parsed: recordOf(arguments[1]) }) }), ownValue(surface, 'calledWith')];
  const run = (target, args, onSettle, how, refusal = no) => tracker.run(() => ownedCall(() => Reflect.apply(target[0], target[1], args), makeError, onSettle, refusal, how));
  // One call in a logical call of its own, ended as `verdictOf(copy)` says when it succeeds.
  const inCall = ([pick, bound], name, given, verdictOf) => {
    if (revoked) return Promise.reject(closed());
    const { args, error } = admitArguments(name, given, makeError);
    if (error) return Promise.reject(no(error));
    const unmeasured = admitMeasured(ownValue(calledWith, name), name, args, boundApp, makeError);
    if (unmeasured) return Promise.reject(no(unmeasured));
    const how = RAW_GETS.includes(name) ? rawRead : NOT_RAW;
    if (calls === null) return run(bound, args, null, how);
    let opened;
    let target;
    try {
      opened = calls.open();
      target = pick(opened.sdk);
    } catch (error) {
      if (opened) opened.end('release');
      return Promise.reject(no(ownedFailure(error, makeError)));
    }
    return run(target, args, (failed, copy) => opened.end(failed ? 'release' : verdictOf(copy)), how);
  };
  const facade = Object.create(null);
  for (const name of surface.members) {
    const picked = [memberOf(name), memberOf(name)(sdk)];
    facade[name] = (...given) => inCall(picked, name, given, (copy) => (saysMore(copy) ? 'release' : 'complete'));
  }
  const reader = Object.create(null);
  let apiUrl = null;
  for (const name of surface.dataverse) {
    const pick = readerOf(name);
    const bound = pick(sdk);
    const [fn, dataverse] = bound;
    if (name !== 'apiUrl') {
      reader[name] = (...given) => inCall([pick, bound], name, given, () => 'release');
      continue;
    }
    // `apiUrl` builds a URL and sends nothing, so it answers at once, as the SDK's does; it is refused after revoke all the same.
    apiUrl = (...given) => {
      if (revoked) throw closed();
      const { args, error } = admitArguments(name, given, makeError);
      if (error) throw no(error);
      let out;
      try {
        out = Reflect.apply(fn, dataverse, args);
      } catch (error) {
        throw ownedFailure(error, makeError);
      }
      if (typeof out !== 'string') throw no(makeError(RESULT_UNAPPROVED, 'apiUrl answered something other than a URL.'));
      return out;
    };
    reader.apiUrl = apiUrl;
  }
  // A raw pager's declared chain (surfaces that can follow a link only): its reads share one logical call while the pages it reads
  // answer links; the call ends with the first page that answers none, or the first read that fails, and a read after that starts a new one. Not a member of the SDK: the facade makes it.
  // `chain({ optional: true })`: for a read its caller can do without (features/tables/download-column-options.js), so nothing about its answer may change the run. Its requests are sent once: no resend,
  // no wait and no fresh token, which could be another account's (gates/read-calls.js). An answer that is no plain data is refused to it as to any other, but is not the session's fault. Null where that
  // cannot be promised: a run its host signs, one with a deadline (run-transport.js `optionalReads`), and a facade with no logical calls, which cannot mark one.
  if (surface.dataverse.includes('getAbsolute')) {
    reader.chain = (options = {}) => {
      if (revoked) throw closed();
      const optional = options.optional === true; if (optional && (calls === null || calls.optional !== true)) return null;
      let opened = null;
      const follow = (name) => {
        const pick = readerOf(name);
        const bound = pick(sdk);
        return (...given) => {
          if (revoked) return Promise.reject(closed());
          const { args, error } = admitArguments(name, given, makeError);
          if (error) return Promise.reject(no(error));
          if (calls === null) return run(bound, args, null, rawRead);
          let target;
          let mine = opened;
          try {
            if (mine === null) mine = calls.open(optional);
            opened = mine;
            target = pick(mine.sdk);
          } catch (error) {
            if (mine) mine.end('release');
            opened = null;
            return Promise.reject(no(ownedFailure(error, makeError)));
          }
          return run(target, args, (failed, copy) => {
            const verdict = failed ? 'release' : answersLink(copy) ? 'open' : 'complete';
            if (verdict !== 'open' && opened === mine) opened = null;
            mine.end(verdict);
          }, rawRead, optional ? (error) => error : no);
        };
      };
      // `release()`: the pager stopped before the end and says so (managed/later-pages.js); its open call ends as one that did.
      // `refusalOf(url)`: the session policy's pure answer for a link (read-policy.js linkRefusal), asked before a follow; sends nothing.
      return Object.freeze(Object.assign(Object.create(null), {
        apiUrl, get: follow('get'), getAbsolute: follow('getAbsolute'), ...(typeof linkRefusal === 'function' ? { refusalOf: linkRefusal } : {}),
        release() { if (opened) opened.end('release'); opened = null; },
      }));
    };
  }
  facade.dataverse = Object.freeze(reader);
  return Object.freeze({
    facade: Object.freeze(facade),
    revoke() { revoked = true; },
    busy: tracker.busy,
    settled: tracker.settled,
  });
}
module.exports = {
  createCheckedTransport, readOnlyFacade, READ_MODEL_APP_SURFACE, THEMED_READ_SURFACE, TEARDOWN_PLAN_SURFACE, OPERATION_SURFACES,
  MANAGED_READ_SURFACE, DATA_PLAN_SURFACE, READ_ONLY_SESSION_WRITE_REFUSED: WRITE_REFUSED, SESSION_CLOSED, READ_ONLY_SURFACE_INCOMPLETE: SURFACE_INCOMPLETE,
  SESSION_SURFACE_UNAPPROVED: SURFACE_UNAPPROVED, SESSION_RESULT_UNAPPROVED: RESULT_UNAPPROVED, SESSION_READ_FAILED: READ_FAILED,
  SESSION_ARGUMENT_UNAPPROVED: ARGUMENT_UNAPPROVED, ARGUMENT_SHAPES, recordOf,
};
