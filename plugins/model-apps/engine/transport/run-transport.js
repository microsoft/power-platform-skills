'use strict';
// The Dataverse transport of ONE run, composed from the invocation's ports with no host API: what the command line builds from
// Node (scripts/host/node-transport.js for the socket, scripts/host/sdk-http-client.js for the client), built here from
//   http      the `http` port (engine/ports/http.js), in the 'engine' credential shape and serving the 'dataverse' audience: the
//             engine signs each send with the token `getToken` gives it. A port in the 'host' shape signs each send itself; a READ
//             transport takes one that carries an issuance (HOST-SIGNED READS, host-signed-run.js), and every other is refused by name
//             (SESSION_HOST_SIGNING_UNSUPPORTED): a write transport, and a host port with no issuance. A port that
//             does not serve 'dataverse' is refused by name (SESSION_AUDIENCE_UNSERVED);
//   clock     `now()` for the policy, `sleep(ms, { cancel })` for its waits;
//   entropy   `bytes(4)` read as a number in [0, 1) for the backoff's jitter;
//   url       the url port, for the policy's same-origin checks;
//   cancel    the invocation's ONE cancel signal;
// and what the engine's root composes and hands in, because no folder may reach it itself: `getToken(origin, {fresh})`
// (synchronous, as the policy asks; engine/tokens.js over the tokens port), `dataverseOrigin(text)` (the check of an environment
// URL), `target` (the ONE environment the run is pinned to, checked by `dataverseOrigin` here, before anything opens) and
// `deadlineMs`, the invocation's one absolute deadline in the clock's domain.
//
// Shared by every session of the run: the deadline, the cancel signal, the throttle budget (throttle-budget.js: one run waits out
// a throttled service inside ONE budget, however many clients it has; `throttle` when the root gives one, else a budget of the
// default size whose lines go to `warn`), the dispatch observers (`onDispatch`, told of every attempt as it leaves) and the list of
// tokens to redact. NOT shared: each session (`openSession`) gets an HTTP client of its own, so the token it holds, its 401 refresh
// and its memory of ambiguous sends are per client, and one binding's history never reaches another's.
//
// `openSession({ admitSend, report })` answers `{ client, close() }`. Every attempt the client makes - the first, each retry, the one after a
// 401 refresh - passes ONE fence before it reaches the port, synchronously and in this order:
//   1. a closed session refuses (SESSION_CLOSED): close() also cancels the session's own cancel signal, so a retry waiting out its
//      backoff wakes at once, reaches this fence, and settles as refused - nothing leaves after close, and no timer is left behind;
//   2. the request is snapshot (url, method, a frozen copy of its headers, its body) and the snapshot is what is checked and sent;
//   3. the Authorization is the one the engine just signed with - the bearer the client noted for this attempt (in a gated session,
//      the one it was issued for this request, by its scope) - so a caller's own
//      Authorization header, which the client's spread of caller headers would put on the wire, is refused (SESSION_SIGNATURE_FOREIGN);
//   4. `admitSend(scope, { method, url, headers, body })` - the session's policy (read-policy.js for a read session) - and
//   5. the run's dispatch observers; one that throws stops the send (fail-closed: an attempt nobody could record is not made);
//   6. closure, again: an observer may have closed the session or cancelled the run; nothing is awaited between it and the port.
// A GATED session (`openSession({ admitSend, report, admitCall, gate })`, `gate` a gate run's connection, engine/gates/gate-run.js)
// is made with the gate's decisions, decided HERE at client construction (the read policy's `admitCall` composed before the gate's
// admission, a workflow screen over a store that holds no effect, and the theme judges). After step 3 its send is ordered so the
// request is checked where it is PHYSICALLY handed to the port, not only decided:
//   4. the gate's decision (`handoffCheck`: ticket, attempt, scope lineage, the screened request), with the port call the gate
//      expects made from its own copy;
//   5. the port call prepared from the copy it hands out (legacy-request.js `prepare`: body encoded, headers in Node's form,
//      fragment cut), nothing sent - both forms exist before any callback of the hand-off runs;
//   6. the physical hand-off, run BY the gate (final-leave.js `commit`) in one stack: the callbacks - `admitSend` over a copy of
//      the gate's, the dispatch observers, for a write `admitSend` again (its final decision, after every observer), then
//      the gate's workflow recheck and create pins (a pin's reply is the answer and nothing leaves) - then ONE block of
//      checks over owned data - closure, the prepared call's signature, the gate's last
//      checks, the derived headers, the prepared call compared with the expected one - the books, and the send of the
//      prepared call the gate captured when the session took it (legacy-request.js `sendPrepared`), which enters the port in
//      that turn. A session observer that closes only a child scope stops that child's send, retries included.
// The gate never holds the port: the send it captured is this session's own, and is all it can call.
// This is the final-send point the HTTP client's per-send scope admission occupies (see read-policy.js): the read policy is one
// predicate there, not a second layer above the client.
//
// Every token a client sends is noted for the run (`noteToken`), and `redact(text)` takes each one out of a text (token-scrub.js
// `scrub`: the token and each of its long parts). That is the run's list only, and only those spellings - the command line's
// process-wide guard (scripts/host/output-redaction.js) also reads escaped, folded and re-encoded spellings; a host that writes
// stored text to a medium a person reads must not rely on this list alone.
//
// An HTTP date in a Retry-After is read with engine/support/time.js parseHttpDate against the clock. A date it will not vouch for
// ('unreadable') is read as no date - the policy then waits its own backoff, as it does for an absent header - which is NOT
// what Date.parse (the command line's reader) does for every text: the differences are listed in time.js.
// That is one of the differences scripts/tests/run-transport-node-parity.test.js pins between this transport as a HOSTING host
// composes it (no reading) and the download's older one (nodeTransport under createAzHttpClient), on the same answers from a
// loopback socket: the throttle budget, the date reader, a repeated singleton header, the hosted answer limits and
// maxResponseBytes, a reset read not resent (no host words, so a failure the port decided alone), a local failure's words, and a
// file's bytes as a Uint8Array. A LOCAL host hands in its `reading` (legacy-request.js takeReading), and then there is none: the same test
// holds the download's run, as scripts/host/app-read-download.js composes it, to the older transport case for case.

const { takeHttp } = require('../ports/http.js');
const { takeUrl } = require('../ports/url.js');
const { createCancelController, takeCancel } = require('../ports/cancel.js');
const { runTeardown } = require('../support/teardown.js');
const { scopeOf, transferRequestScope } = require('../context/request-scope.js');
const { parseHttpDate } = require('../support/time.js');
const { pathOnly } = require('../support/readonly-operations.js');
const { scrub, MIN_SCRUBBED_TOKEN_LENGTH } = require('../support/token-scrub.js');
const { createLegacyRequest, takeReading, READING_ANSWER } = require('./legacy-request.js');
const { createWorkflowEffectKit } = require('../context/workflow-effect-gate.js');
const { sha256Hex } = require('../support/sha256.js');
const { decodeUtf8, UTF8_MODES } = require('../support/utf8.js');
const { uuidV4FromBytes } = require('../ports/entropy.js');
const { createHttpClient } = require('./http-client.js');
const { markParsed } = require('../support/clone.js');
const { composeAdmission } = require('./send-hooks.js');
const { makeThrottleBudget } = require('./throttle-budget.js');
const { createGateBinding } = require('./gate-binding.js');

const HOST_SIGNING_UNSUPPORTED = 'SESSION_HOST_SIGNING_UNSUPPORTED';
const AUDIENCE_UNSERVED = 'SESSION_AUDIENCE_UNSERVED';
const TARGET_UNPINNED = 'SESSION_TARGET_UNPINNED';
const SIGNATURE_FOREIGN = 'SESSION_SIGNATURE_FOREIGN';
const DISPATCH_UNOBSERVED = 'SESSION_DISPATCH_UNOBSERVED';
const SESSION_CLOSED = 'SESSION_CLOSED';
const CANCEL_LISTENER_FAILED = 'SESSION_CANCEL_LISTENER_FAILED';
const UNSUBSCRIBE_FAILED = 'SESSION_UNSUBSCRIBE_FAILED';
const SIGNER_BINDING_MISMATCH = 'SESSION_SIGNER_BINDING_MISMATCH';
const REAUTH_REQUIRED = 'SESSION_REAUTH_REQUIRED';
// 2^32: four random bytes read as an unsigned integer, divided by this, is a number in [0, 1).
const UINT32_RANGE = 0x100000000;
const THROTTLE_MEMBERS = ['fits', 'spend', 'announce', 'decline', 'note'];

// The two lists of a table's columns the SDK reads for itself alone and never hands out: the text columns' lengths and the lookup
// columns' targets, of every column, the platform's own included. It takes a number or a target list from each row and lets the page
// go, so no copy of such a row is ever made for a mark to shorten, while marking costs a walk of every page. The hook that marks is
// told a body and not its URL, so the list is recognised by the end of the context the service names it with, which carries what was
// selected:
//   "@odata.context": "https://contoso.crm.dynamics.com/api/data/v9.0/$metadata#EntityDefinitions('contoso_item')/Attributes/Microsoft.Dynamics.CRM.StringAttributeMetadata(LogicalName,MaxLength)"
// A body with no context, or another one, is marked as any other. A mark only spares a later copy its slot probes (support/clone.js,
// PARSED HERE), so a page wrongly left out would be copied to the same result by the full checks: it costs time, never safety.
// See: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query-metadata-web-api
const NEVER_HANDED_OUT = Object.freeze([
  ')/Attributes/Microsoft.Dynamics.CRM.StringAttributeMetadata(LogicalName,MaxLength)',
  ')/Attributes/Microsoft.Dynamics.CRM.LookupAttributeMetadata(LogicalName,Targets)',
]);
// Taken when this module loads, as the marking walk takes its own primitives: nothing replaced since runs on an answer here.
const [ownKey, endsWith, apply] = [Object.hasOwn, String.prototype.endsWith, Reflect.apply];
function neverHandedOut(body) {
  if (body === null || typeof body !== 'object' || !ownKey(body, '@odata.context')) return false;
  const context = body['@odata.context'];
  if (typeof context !== 'string') return false;
  return apply(endsWith, context, [NEVER_HANDED_OUT[0]]) || apply(endsWith, context, [NEVER_HANDED_OUT[1]]);
}

// The request as it leaves, as frozen own data. The HTTP client builds a fresh headers object per attempt
// ({ Authorization, Accept, OData-*, ...the caller's }); only own text values are kept, so nothing read later can differ from
// what was checked. The request scope (request-scope.js) is carried over before the copy is frozen.
function snapshotSend(req) {
  const headers = {};
  const source = req && req.headers && typeof req.headers === 'object' ? req.headers : {};
  for (const name of Object.getOwnPropertyNames(source)) {
    const descriptor = Object.getOwnPropertyDescriptor(source, name);
    if (!('value' in descriptor) || typeof descriptor.value !== 'string') return null;
    headers[name] = descriptor.value;
  }
  const copy = {
    url: req.url, method: req.method, headers: Object.freeze(headers), body: req.body, includeHeaders: req.includeHeaders,
    ...(req.timeout !== undefined ? { timeout: req.timeout } : {}), ...(req.binary ? { binary: true } : {}),
  };
  return Object.freeze(transferRequestScope(req, copy));
}

// The hooks a gate's decisions may give a client (gate-run.js `connection(role).decisions`), and the theme three, which come
// together or not at all. Anything else is refused: a hook this file does not know would be one the client is made with unread.
const GATE_HOOKS = Object.freeze(['admitScope', 'sendOnce', 'workflowEffectGate', 'noteIssued', 'judgeAnswer', 'judgeFailure', 'judgeUrls']);
const THEME_HOOKS = Object.freeze(['judgeAnswer', 'judgeFailure', 'judgeUrls']);
// A workflow effect store that holds none: a read session declares no workflow effect, so the gate's universal screen judges
// every request against no effect (a store's `snapshot()` envelope, engine/managed/managed-bindings.js).
const NO_EFFECTS = Object.freeze({ snapshot: () => ({ envelope: { workflowEffects: [], attempts: [] } }) });
// A gated read session's write settings: own, frozen values, never defaults destructured from an empty object (whose missing
// keys are looked up on Object.prototype, where a planted getter would stop a read session opening, as it never did).
const READ_SESSION = Object.freeze({ role: 'dataverse', store: NO_EFFECTS, sendOnce: null });

// An own data property that is an object, or a TypeError: no getter is run.
function ownData(value, name, what) {
  const descriptor = value !== null && typeof value === 'object' ? Object.getOwnPropertyDescriptor(value, name) : undefined;
  if (!descriptor || !('value' in descriptor) || descriptor.value === null || typeof descriptor.value !== 'object') {
    throw new TypeError(`openSession: ${what} has no own ${String(name)} object`);
  }
  return descriptor.value;
}
// An own data property of `value` that is a function, or a TypeError naming it: an accessor or an inherited member is code the
// caller could make answer differently on a second read, so it is never read at all.
function ownHook(value, name, what) {
  const descriptor = value !== null && typeof value === 'object' ? Object.getOwnPropertyDescriptor(value, name) : undefined;
  if (!descriptor || !('value' in descriptor) || typeof descriptor.value !== 'function') {
    throw new TypeError(`openSession: ${what} has no own ${name} function`);
  }
  return descriptor.value;
}

// The one Authorization of a request, and how many spellings it has.
function authorizationOf(headers) {
  const names = Object.keys(headers).filter((name) => name.toLowerCase() === 'authorization');
  return { count: names.length, value: names.length === 1 ? headers[names[0]] : undefined };
}

// A run host's ONE workflow effect kit (engine/build/run-settlements.js `effectGates`), when it hands it: its store gate maker read
// once, as own data or not, and called on the holder it was read from. Without one, the transport makes a kit of its own, as before.
function takeEffectGates(effectGates) {
  if (effectGates === undefined) return null;
  let make;
  try { make = effectGates !== null && typeof effectGates === 'object' ? effectGates.createRunWorkflowEffectGate : undefined; } catch { make = undefined; }
  if (typeof make !== 'function') throw new TypeError('createRunTransport: effectGates.createRunWorkflowEffectGate is a function');
  return (options) => Reflect.apply(make, effectGates, [options]);
}

// A caller's backoff wait, ended early by `signal`: it resolves once the wait does or the signal is cancelled, whichever is first.
function backoffUntilClosed(sleep, ms, signal) {
  return new Promise((resolve, reject) => {
    let unsubscribe = null;
    let done = false;
    const end = (settle) => (value) => {
      if (done) return;
      done = true;
      if (unsubscribe) unsubscribe();
      settle(value);
    };
    unsubscribe = signal.subscribe(end(resolve));
    if (done) { unsubscribe(); return; }
    Promise.resolve().then(() => sleep(ms)).then(end(resolve), end(reject));
  });
}

/**
 * @param {object} parts
 * @param {object} parts.http       the `http` port, 'engine' credentials, serving the 'dataverse' audience (or HOST-SIGNED READS)
 * @param {object} parts.clock      the clock port
 * @param {object} parts.entropy    the entropy port
 * @param {object} parts.url        the url port
 * @param {object} parts.cancel     the invocation's cancel signal
 * @param {(origin: string, options?: { fresh?: boolean }) => string | null} [parts.getToken] none if the host signs
 * @param {(origin: string) => string | null} [parts.tokenFailure] the kind of the last failure to get a token for the origin, which
 *   a reading's describeTokenFailure words
 * @param {(text: string) => string | null} parts.dataverseOrigin
 * @param {string} parts.target     the environment URL the run is pinned to
 * @param {(code: string, message: string) => Error} parts.makeError the error of a refusal
 * @param {number} parts.deadlineMs
 * @param {number} parts.maxResponseBytes
 * @param {object} [parts.answerLimits] the limits the port answers under (the hosted ones when absent)
 * @param {object} [parts.throttle] the run's throttle budget (throttle-budget.js); one of the default size when absent
 * @param {object} [parts.reading] a local host's reading of its older socket (see takeReading): the run's client then reads, waits
 *   and resends as that socket's client did
 * @param {(message: string) => void} [parts.warn] where the default budget's lines go
 * @param {{ createRunWorkflowEffectGate(options: { store: object }): object }} [parts.effectGates] the run host's one workflow effect
 *   kit's store gates (engine/build/run-settlements.js), which screen this transport's workflow writes in place of a kit of its own
 * @param {ReadonlyArray<(attempt: { session: number, method: string, path: string }) => void>} [parts.onDispatch] the run's observers
 * @returns {{ origin: string, throttle: object,
 *   openSession(options: { admitSend: Function, report: (entry: { step: string, code: string, because: string }) => void }):
 *     { client: object, close(): Promise<void> },
 *   redact(text: string): string, tokenCount(): number }}
 */
// `writeSettings`: the gated settings of every write session of this transport, or undefined (createTeardownWriteTransport). `parts.hosted`: only an own data `true` (a hosted run, native-views.js; read by descriptor, so no getter runs) makes each client with http-client.js `ownKeyCopies`.
function makeRunTransport(parts, writes, writeSettings = undefined, deferGate = undefined) {
  const { clock, entropy, getToken, dataverseOrigin, makeError, deadlineMs, maxResponseBytes, answerLimits } = parts || {}; const hostedOwn = Object.getOwnPropertyDescriptor(parts || {}, 'hosted'), hosted = Boolean(hostedOwn && Object.hasOwn(hostedOwn, 'value') && hostedOwn.value === true);
  if (typeof makeError !== 'function') throw new TypeError('createRunTransport: makeError is required');
  // The host's services are taken ONCE, here, before the root opens anything: each method is read and bound now, and every session
  // is made from these captures. A port a session re-read later could have changed under the run, and a service missing a method
  // would only fail inside openSession - after the root opened storage and the session subscribed to the run's cancel signal.
  const taken = takeHttp(parts && parts.http);
  // A host port of a READ transport carrying its own issuance is a run its host signs (host-signed-run.js, loaded only for one); every
  // other host port is refused as it always was, before anything else.
  const hostSigns = Boolean(taken.port && taken.port.credentials === 'host' && !writes && Object.hasOwn(taken.port, 'issuance'));
  const signer = hostSigns ? require('./host-signed-run.js') : null;
  if (taken.port && taken.port.credentials === 'host' && !hostSigns) {
    throw makeError(HOST_SIGNING_UNSUPPORTED, 'This host signs its own requests, which the engine\'s Dataverse transport does not support yet; nothing was sent.');
  }
  if (!taken.port) throw new TypeError(`createRunTransport: http is not an http port (${taken.problems.map((p) => `${p.code} ${p.at}`).join(', ')})`);
  const http = taken.port;
  const tokenOf = hostSigns ? signer.hostTokenGetter(http.issuance, getToken) : getToken;
  const urlTaken = takeUrl(parts.url);
  if (!urlTaken.port || urlTaken.problems.length) throw new TypeError(`createRunTransport: url is not a url port (${urlTaken.problems.map((p) => `${p.code} ${p.at}`).join(', ')})`);
  const url = urlTaken.port;
  const cancelTaken = takeCancel(parts.cancel);
  if (!cancelTaken.port || cancelTaken.problems.length) throw new TypeError('createRunTransport: cancel is required');
  const cancel = cancelTaken.port;
  for (const [name, ok] of [['clock', clock && typeof clock.now === 'function' && typeof clock.sleep === 'function'], ['entropy', entropy && typeof entropy.bytes === 'function'],
    ['getToken', typeof tokenOf === 'function'], ['dataverseOrigin', typeof dataverseOrigin === 'function']]) {
    if (!ok) throw new TypeError(`createRunTransport: ${name} is required`);
  }
  if (!http.audiences.includes('dataverse')) {
    throw makeError(AUDIENCE_UNSERVED, 'This host\'s http port does not serve Dataverse; nothing was sent.');
  }
  const origin = typeof parts.target === 'string' ? dataverseOrigin(parts.target) : null;
  if (typeof origin !== 'string' || !origin) throw makeError(TARGET_UNPINNED, 'The run is not pinned to a Dataverse environment; nothing was opened.');
  const host = hostSigns ? signer.bindHostSigning(http.issuance, origin, makeError, { foreign: SIGNATURE_FOREIGN, mismatch: SIGNER_BINDING_MISMATCH, reauth: REAUTH_REQUIRED }) : null;
  // Checked now, so a broken port fails the run here and not inside a session.
  const reading = takeReading(parts.reading);
  if (reading && reading.answerLimits !== undefined && answerLimits !== undefined) throw new TypeError('createRunTransport: answerLimits is given once, as a part or in the reading');
  const answerOptions = { ...(answerLimits ? { answerLimits } : {}) };
  for (const name of READING_ANSWER) if (reading && reading[name] !== undefined) answerOptions[name] = reading[name];
  const readings = new WeakMap(); // each attempt's ONE reading, the drain's and its request's alike (legacy-request.js readingOf)
  const reader = createLegacyRequest({ http, deadlineMs, maxResponseBytes, cancel, ...answerOptions, ...(hostSigns ? { signing: host.refusal } : {}) }, readings);
  const throttle = parts.throttle === undefined ? makeThrottleBudget({ warn: parts.warn }) : parts.throttle;
  if (!THROTTLE_MEMBERS.every((name) => throttle && typeof throttle[name] === 'function')) throw new TypeError('createRunTransport: throttle is a throttle budget (throttle-budget.js)');
  const observers = Object.freeze([...(parts.onDispatch || [])]);
  if (!observers.every((fn) => typeof fn === 'function')) throw new TypeError('createRunTransport: onDispatch is a list of functions');

  const tokens = new Set();
  const noteRunToken = (token) => {
    if (typeof token === 'string' && token.length >= MIN_SCRUBBED_TOKEN_LENGTH) tokens.add(token);
  };
  const random = () => {
    const b = entropy.bytes(4);
    return (((b[0] << 24) >>> 0) + (b[1] << 16) + (b[2] << 8) + b[3]) / UINT32_RANGE;
  };
  const parseDate = reading && reading.parseDate ? (text) => reading.parseDate(String(text)) : (text) => {
    const read = parseHttpDate(String(text), { now: clock.now() });
    return read.kind === 'time' ? read.ms : NaN;
  };
  let sessions = 0;
  // The binding of this run's gate connections (gate-binding.js): its issuer is claimed once, by the root that composes the run.
  const gateBinding = createGateBinding();
  // The store gates of the gated sessions' no-effect screen: the run host's one kit's when it handed them (run-settlements.js, whose
  // kit answers as this one does: only a path's pathname is read, the same against any origin), else those of a kit of this
  // transport's own over the engine's hashing, text, entropy and url ports (no Node, no URL). A dispatch token is a lowercase v4
  // UUID as today's route mints it: the binding store charges its serialized length. Either way the tokens are this transport's own,
  // sixteen bytes of its entropy port each: a handed kit's gate is asked to mint with them, so sharing the kit moves no draw from
  // the kit's token source to this port's, or back (record-download-oracle.js --check pins the draws of both).
  const mintToken = () => uuidV4FromBytes(entropy.bytes(16));
  const handedGates = takeEffectGates(parts.effectGates);
  const effectGateOf = handedGates !== null ? (options) => handedGates({ ...options, newToken: mintToken }) : (() => {
    const effectKit = createWorkflowEffectKit({
      sha256Hex,
      newToken: mintToken,
      decodeText: (raw) => (typeof raw === 'string' ? raw : raw === null || raw === undefined ? '' : decodeUtf8(raw, UTF8_MODES.REPLACE) || ''),
      pathnameOf: (text) => { const facts = url.parse(String(text), origin); return facts ? facts.pathname : null; },
    });
    return (options) => effectKit.createWorkflowEffectGate(options);
  })();
  // A build's transport (createBuildWriteTransport) screens every Dataverse connection it opens, whatever its role, with ONE
  // workflow effect gate, made here once from the store gate of this kit: a bind of that gate reaches every connection, and no
  // connection mints a gate of its own (takeGate). Every other transport has none, and mints its sessions' store gates as before.
  const shared = deferGate === undefined ? null : deferGate((store) => effectGateOf({ store }));

  // The HTTP client of one session, over its fence (`request`), its backoff wait (`sleep`), its note of each bearer and, for a
  // gated session, the hooks its gate decided. The re-send of safe reads goes as the client's own option, never among the host's
  // dependencies, and only when it is on: a session without it makes its client exactly as before. `throttleBudget` false makes
  // the client without the run's budget, so it waits a throttle out as a client given none always did (http-client.js).
  // A token the run could not get is worded as the older socket's client worded it, when the host's reading says how: that client
  // read why the Azure CLI failed (a slow one, a missing one) and told the maker what to do about it, where the engine's client
  // would only say to sign in. Without such a reading (a hosted run) the engine's own words stand.
  const tokenFailure = typeof parts.tokenFailure === 'function' ? parts.tokenFailure : () => null;
  const tokenFailureMessage = reading && reading.describeTokenFailure
    ? (failedOrigin, fallback) => {
      const words = reading.describeTokenFailure(failedOrigin, tokenFailure(failedOrigin));
      return typeof words === 'string' && words ? words : fallback;
    }
    : null;
  const clientOver = ({ request, sleep, noteToken, hooks = {}, resendSafeReads = false, throttleBudget = true }, noteParsed = null) => createHttpClient(origin, {
    request, getToken: tokenOf, now: () => clock.now(), random, sleep, parseDate, dataverseOrigin, url, noteToken,
    ...(throttleBudget ? { throttle } : {}), ...(reading && reading.toHostBytes ? { toHostBytes: reading.toHostBytes } : {}),
    ...(tokenFailureMessage ? { tokenFailureMessage } : {}), ...hooks,
  }, ...(resendSafeReads || noteParsed || hosted === true || hostSigns ? [{ resendSafeReads, ...(noteParsed ? { noteParsed } : {}), ...(hosted === true ? { ownKeyCopies: true } : {}), ...(hostSigns ? { hostSigned: true } : {}) }] : []));

  // A session's gate (a gate run's connection of role 'dataverse', engine/gates/gate-run.js), taken before anything of the session
  // is opened: its two members read once as own data, its decisions made here with the no-effect screen and the session's
  // `makeError` for a theme read that cannot be placed, and only the hooks this file knows kept. The client is made with them, so
  // no caller hands the client decisions or a wrapper of its own. `admitCall` (the read policy) is composed BEFORE the gate's
  // admission (send-hooks.js `composeAdmission`): a request the policy refuses spends no ticket.
  // A write session (gates/write-root.js) names its client `role`, the workflow effect `store` its operation records in (the
  // screen judges every request against it: no ambient fallback) and its role's `sendOnce`; a read session gives none of them,
  // and is the 'dataverse' client screened against no effect, as before. Only the dataverse client judges theme reads.
  function takeGate(gate, admitCall, sink, send, writing) {
    const { role, store, sendOnce } = writing === undefined ? READ_SESSION : writing;
    if (admitCall !== undefined && typeof admitCall !== 'function') throw new TypeError('openSession: admitCall is a function');
    // A connection issued for this run only, taken once for this transport's role (gate-binding.js): its decisions and handoff check are the
    // issuing run's own, never members read off the object handed here.
    const { decisions, handoffCheck, front } = gateBinding.take(gate, role);
    const asked = { workflowEffectGate: shared !== null ? shared : effectGateOf({ store }), ...(sendOnce ? { sendOnce } : {}), ...(role === 'dataverse' ? { themeReads: { makeError } } : {}), ...(hostSigns ? { signing: 'host' } : {}) };
    const decided = Reflect.apply(decisions, gate, [asked]);
    if (decided === null || typeof decided !== 'object') throw new TypeError('openSession: the gate decided no hooks');
    // Every own key, enumerable or not: a hidden or symbol-keyed extra is a hook this transport does not know.
    const names = Reflect.ownKeys(decided);
    const unknown = names.find((name) => !GATE_HOOKS.includes(name));
    if (unknown !== undefined) throw new TypeError(`openSession: the gate decided a hook this transport does not know (${String(unknown)})`);
    const themed = THEME_HOOKS.filter((name) => names.includes(name)).length;
    if (themed !== 0 && themed !== THEME_HOOKS.length) throw new TypeError('openSession: the gate decided some theme hooks but not all');
    const hooks = {};
    for (const name of names) hooks[name] = name === 'workflowEffectGate' ? ownData(decided, name, 'the gate\'s decisions') : ownHook(decided, name, 'the gate\'s decisions');
    const screen = hooks.workflowEffectGate && Object.getOwnPropertyDescriptor(hooks.workflowEffectGate, 'screen');
    if (!screen || typeof screen.value !== 'function') throw new TypeError('openSession: the gate decided no workflow screen');
    hooks.workflowEffectGate = Object.freeze({ screen: screen.value });
    const admit = composeAdmission({ policies: admitCall ? [admitCall] : [], admission: hooks.admitScope });
    // A refusal here (the read policy, the gate's ticket admission) is the engine's: the session's fault sink hears it as it throws.
    hooks.admitScope = sink ? (scope, ...rest) => { try { return admit(scope, ...rest); } catch (error) { sink(scope, error); throw error; } } : admit;
    // The session's single-attempt send of a prepared call, captured by the gate now: the only send its decisions make.
    const check = Reflect.apply(handoffCheck, gate, [send]);
    if (typeof check !== 'function') throw new TypeError('openSession: the gate answered no handoff check');
    // The gate's note of each attempt's bearer with the scope of the request it signs (the credential its fence holds that
    // request's Authorization to) is called by the session's own note of it: the client is made with one noteIssued.
    const note = hooks.noteIssued;
    if (typeof note !== 'function') throw new TypeError('openSession: the gate decided no note of the token');
    delete hooks.noteIssued;
    return { hooks: Object.freeze(hooks), check, front, note };
  }
  // Made once now and thrown away, so a client that cannot be made fails the run here - before the root opens storage - rather
  // than in openSession. It sends nothing: its request is never called.
  clientOver({ request: () => Promise.reject(new Error('never sent')), sleep: () => Promise.resolve(), noteToken: () => {} });

  // `refused(scope, error)`, when given, is told each request this session refuses, as it refuses it (gates/session-fault.js).
  // `settings`, the second argument, holds the settings only the gated root (gates/session-root.js) gives, read only when it is given:
  // the options object of every other caller is read exactly as it was before these settings existed (same keys, same order).
  // `resendSafeReads`, for a session whose read policy admits only bodyless GETs, re-sends a read the port failed after dispatch
  // was possible by its words, as the command line's socket did (http-client.js, answer-evidence.js mayResendSafeRead). Only a
  // gated session may ask: the read policy that makes a re-send harmless is composed with the gate's admission (`admitCall`), so an
  // ungated session has no policy holding its sends to bodyless GETs, and asking without a gate is refused rather than ignored.
  // `throttleBudget` (true unless a session says otherwise) draws the client's waits for a throttled answer from the run's budget;
  // false only for a gated session, whose operation's read policy says its reads wait as the command line's do (read-policy.js).
  function openSession({ admitSend, report: reportTo, admitCall, gate, refused: sink = null } = {}, settings = undefined, writing = undefined) {
    if (typeof admitSend !== 'function') throw new TypeError('openSession: admitSend (the session\'s send policy) is required');
    if (typeof reportTo !== 'function') throw new TypeError('openSession: report (where the session\'s failed clean-up steps go) is required');
    if (gate === undefined && admitCall !== undefined) throw new TypeError('openSession: admitCall is composed with a gate\'s admission; give the gate too');
    if (sink !== null && typeof sink !== 'function') throw new TypeError('openSession: refused is a function');
    if (settings !== undefined && (settings === null || typeof settings !== 'object')) throw new TypeError('openSession: the gated settings are an object');
    // Absent, the defaults are taken with no lookup at all, and of a given object only its OWN keys count: what Object.prototype
    // carries (a planted value, a getter that throws) must not refuse or break an ordinary one-argument open.
    const own = (key, fallback) => (settings !== undefined && Object.hasOwn(settings, key) ? settings[key] : fallback);
    const [resendSafeReads, throttleBudget] = [own('resendSafeReads', false), own('throttleBudget', true)];
    if (typeof resendSafeReads !== 'boolean') throw new TypeError('openSession: resendSafeReads is a boolean');
    if (resendSafeReads && gate === undefined) throw new TypeError('openSession: resendSafeReads is for a gated session whose read policy admits only bodyless GETs; give the gate too');
    if (typeof throttleBudget !== 'boolean') throw new TypeError('openSession: throttleBudget is a boolean');
    if (!throttleBudget && gate === undefined) throw new TypeError('openSession: a session outside the run\'s throttle budget is a gated one; give the gate too');
    // A write connection's settings count only as minted by openWriteSession (below): no object a caller hands is one.
    const write = writings.has(writing) ? writing : undefined;
    if (write !== undefined && gate === undefined) throw new TypeError('openWriteSession: a write connection is a gated session; give the gate too');
    const admitImage = hostSigns ? signer.admitImageOf(settings, gate) : null;
    // The session's own cancel signal: cancelled by the run's, and by close(). The port and every backoff wait listen to it, so a
    // closed session has nothing left waiting to send. Made (with the session's request over the port) before the gate is
    // taken, which captures the request's send of a prepared call; neither sends, subscribes or reads anything until used.
    const life = createCancelController();
    const legacy = createLegacyRequest({ http, deadlineMs, maxResponseBytes, cancel: life.signal, ...answerOptions, ...(hostSigns ? { signing: host.refusal } : {}) }, readings);
    const gated = gate === undefined ? null : takeGate(gate, admitCall, sink, legacy.sendPrepared, write);
    // A gated read session's record of what its client's JSON.parse made (support/clone.js, PARSED HERE), for its facade's raw reads
    // (gates/session-root.js); its marker goes to `clientOver` by position, never as a field one could inherit. Writes mark nothing.
    const parsed = gated && write === undefined ? new WeakSet() : null;
    const session = ++sessions;
    // Cancelling the session's signal is a teardown step (engine/support/teardown.js), whoever does it first - the run's cancel
    // notification or close() - and runs once: a host listener on the signal (the http port's send, the clock's sleep) that
    // throws is reported by name to the caller's `report` as it happens; the cancellation itself is done all the same (cancel.js
    // calls every listener). The report is how a failed step is known - close() answers nothing, so there is no answer to read.
    const ran = new Set();
    const report = (entry) => reportTo(Object.freeze({ step: entry.step, code: entry.code, because: entry.because }));
    const cancelStep = { name: 'session.cancel', code: CANCEL_LISTENER_FAILED, run: () => life.cancel() };
    const cancelLife = () => { runTeardown([cancelStep], { ran, report }); };
    let closed = false;
    let signedWith = null;
    // A gated session's bearers, by the scope of the request each signs (the client's `noteIssued`): an attempt is held to the
    // one issued for ITS request, never to the session's last - a call held between its signing and the fence while another
    // call of the session is re-signed after a 401 still carries its own. An ungated session keeps the one bearer it noted.
    const issuedTo = new WeakMap();
    const bearerOf = (req) => {
      if (!gated) return signedWith;
      const scope = scopeOf(req);
      return scope !== null && typeof scope === 'object' && issuedTo.has(scope) ? issuedTo.get(scope) : null;
    };
    const tell = (req, error) => { if (sink) sink(scopeOf(req), error); return Promise.reject(error); };
    const refused = (req, code, message) => tell(req, makeError(code, message));
    // One named arrow, so the path to the port reads it as the session's own pure code (hand-off-path.test.js `holds`).
    const unsigned = (auth, bearer) => (hostSigns ? auth.count !== 0 : auth.count !== 1 || bearer === null || auth.value !== `Bearer ${bearer}`);
    const FOREIGN = hostSigns ? signer.FOREIGN_MESSAGE : 'The request did not carry exactly the engine\'s own signature; nothing was sent.';

    function request(req) {
      if (closed) return refused(req, SESSION_CLOSED, 'This session was closed; nothing was sent.');
      if (hostSigns && host.ended) return refused(req, SESSION_CLOSED, signer.ENDED_MESSAGE);
      const snap = snapshotSend(req);
      if (!snap) return refused(req, SIGNATURE_FOREIGN, 'A request header was not plain text; nothing was sent.');
      const auth = authorizationOf(snap.headers);
      if (unsigned(auth, bearerOf(req))) return refused(req, SIGNATURE_FOREIGN, FOREIGN);
      if (gated) return gatedSend(req, snap);
      try {
        admitSend(scopeOf(req), { method: snap.method, url: snap.url, headers: snap.headers, body: snap.body });
      } catch (error) {
        return tell(req, error);
      }
      const attempt = Object.freeze({ session, method: String(snap.method), path: pathOnly(snap.url) });
      try {
        for (const observe of observers) observe(attempt);
      } catch {
        return refused(req, DISPATCH_UNOBSERVED, 'A dispatch observer failed, so the request was not sent.');
      }
      // Checked AGAIN, after the observers (which are the run's own code and may close this session or cancel the run while they
      // run) and immediately before the port: legacy() enters http.send with no await before it, so nothing can close the
      // session between this check and the send.
      if (closed || life.signal.isCancelled()) return refused(req, SESSION_CLOSED, 'This session was closed; nothing was sent.');
      return legacy(snap);
    }

    // The session's final word on a gated send, asked BY the gate inside its physical hand-off (final-leave.js `commit`), in two
    // parts. `asks(facts)`, over a copy of the gate's own (`facts`), is its callbacks: the send policy, then the dispatch
    // observers (one that throws stops the send) - the order of an ungated send. `decides(facts)`, asked by the gate after
    // them for a write only, over a fresh copy, is the write's final decision: the send policy again, so a policy an observer
    // changed refuses the write it was told of (a read is not asked again: its order is app.read's). `holds(prepared)`, asked in the gate's block
    // of checks after every callback (the gate's rechecks included), is its pure reads: the session open, and the prepared
    // call signed exactly with the bearer the client was issued for this request's attempt. Each throws its refusal; the gate books nothing.
    // A run its host signs: `asks` ends by judging the IMAGE its port is handed for `prepared` (host-signed-run.js: why not `holds`).
    function finalWord(req, prepared) {
      // The bearer issued for this request, read now, before any callback: `holds` reads nothing but owned data.
      const bearer = bearerOf(req);
      const asks = (facts) => {
        admitSend(scopeOf(req), facts);
        const attempt = Object.freeze({ session, method: String(facts.method), path: pathOnly(facts.url) });
        try {
          for (const observe of observers) observe(attempt);
        } catch {
          throw makeError(DISPATCH_UNOBSERVED, 'A dispatch observer failed, so the request was not sent.');
        }
        if (hostSigns) host.judge(legacy.imageFor(prepared), (image) => admitImage(scopeOf(req), image));
      };
      const decides = (facts) => { admitSend(scopeOf(req), facts); };
      const holds = (prepared) => {
        if (closed || life.signal.isCancelled()) throw makeError(SESSION_CLOSED, 'This session was closed; nothing was sent.');
        if (hostSigns && host.ended) throw makeError(SESSION_CLOSED, signer.ENDED_MESSAGE);
        if (unsigned(authorizationOf(prepared.headers), bearer)) throw makeError(SIGNATURE_FOREIGN, FOREIGN);
      };
      return Object.freeze({ asks, decides, holds });
    }

    // 4-8 of a GATED send. The gate decides first (gate-run.js `handoffCheck`: the ticket, its attempt, its scope's lineage,
    // that it is the request the gate screened; the port call it expects made from its own copy). The port call is then
    // PREPARED from the copy it hands out (legacy-request.js `prepare`: encoded, its headers in Node's form, its fragment cut;
    // nothing sent), and the gate's one-use `leave` runs the physical hand-off: the callbacks (this session's policy and
    // observers, `finalWord` `asks`; the gate's rechecks and create pins, whose reply is the answer), then one block of checks
    // over owned data (`holds`: closure, signature; the gate's last checks; the prepared call compared with the expected one),
    // the books - and the send it captured, entering the port in this turn. Nothing runs between the last check and the port.
    function gatedSend(req, snap) {
      let decided;
      try {
        decided = gated.check(snap);
      } catch (error) {
        return tell(req, error);
      }
      let prepared;
      try {
        prepared = legacy.prepare(decided.request);
      } catch (error) {
        // A body that is neither text nor bytes: the transport cannot frame it, as on the command line. Nothing was booked.
        return Promise.reject(error);
      }
      try {
        const left = decided.leave(prepared, finalWord(req, prepared));
        return hostSigns ? host.leave(left, (error) => tell(req, error)) : left;
      } catch (error) {
        return tell(req, error);
      }
    }

    let client;
    let unsubscribe;
    try {
      client = clientOver({
        request,
        // The policy's `sleep(ms)` is a promise that resolves; the clock's ends early, and resolves all the same, when the session is
        // cancelled or closed - the next attempt then meets the fence. A reading's own `sleep` (a caller's transport) is raced
        // with the same signal, so a closed session has no backoff left waiting either way.
        sleep: (ms) => (reading && reading.sleep ? backoffUntilClosed(reading.sleep, ms, life.signal) : clock.sleep(ms, { cancel: life.signal })).then(() => undefined),
        // The client notes the bearer of each attempt just before it builds that attempt's headers: the fence holds the
        // Authorization to it. A gated client then tells the same bearer with the request's scope (`noteIssued`): the session
        // keeps it for that request (`issuedTo`), and its gate as that admission's credential.
        noteToken: (token) => { signedWith = typeof token === 'string' ? token : null; noteRunToken(token); },
        resendSafeReads,
        throttleBudget,
        ...(gated ? { hooks: { ...gated.hooks, noteIssued: (token, scope) => { if (scope !== null && typeof scope === 'object') issuedTo.set(scope, typeof token === 'string' ? token : null); gated.note(token, scope); } } } : {}),
      }, parsed ? (value) => { if (!neverHandedOut(value)) markParsed(parsed, value); } : null);
      // A gated session's client is handed out behind its run's entry check (scope-lineage.js `frontClient`): only a call a
      // view of the run stamped, its claim held, enters it - one with no claim is refused before its URL is parsed, a policy
      // is asked or its body is read, and an SDK made over it unbound opens no call. An ungated client is handed out as made.
      if (gated) client = gated.front(client);
      // Subscribed LAST, once everything that can fail has been made: a session that could not be made leaves no listener on the
      // run's signal. Subscribing to an already-cancelled signal calls cancelLife at once (cancel.js), so the session starts closed
      // to sends.
      unsubscribe = cancel.subscribe(cancelLife);
    } catch (error) {
      // Nothing to tear down: no send was made, so nothing listens on the session's signal, and no subscription was returned. A
      // closed session refuses every request, and the session is never handed out.
      closed = true;
      throw error;
    }

    return Object.freeze({
      client,
      session, parsed,
      isClosed: () => closed,
      // Closed at once (the fence refuses from now on) and torn down by the teardown runner: the session's signal is cancelled
      // first (unless the run's cancel did it already), so every backoff wait and send listening on it ends now, then the run's
      // subscription is removed. Each step that fails goes to `report`; the promise it answers, never rejected, settles with nothing
      // once the teardown is done. A second close does nothing.
      close() {
        if (closed) return Promise.resolve();
        closed = true;
        return runTeardown([cancelStep, { name: 'run.unsubscribe', code: UNSUBSCRIBE_FAILED, run: () => unsubscribe() }], { ran, report });
      },
    });
  }

  // A write connection's session (gates/write-root.js `connect`), opened only through a write transport (createWriteTransport):
  // its client `role`, the workflow effect store its operation records in (`effects`: required - a write connection is never
  // screened against no effect, as a read session is) and its role's `sendOnce`, each read once. The settings are minted here
  // and known to openSession by identity, so the read root's settings object is never asked for any of them.
  // It takes two arguments and reads no third: the gated settings of a write connection are the transport's, fixed when it was
  // made (`writeSettings`) - none for every write transport but a teardown's (createTeardownWriteTransport), whose sessions wait a
  // throttled answer out as the command line's client always did. No caller hands a write connection a setting.
  const writings = new WeakSet();
  function openWriteSession(options, { role, effects, sendOnce = null } = {}) {
    if (typeof role !== 'string' || !role) throw new TypeError('openWriteSession: role is a client role\'s name');
    if (effects === null || typeof effects !== 'object' || typeof effects.snapshot !== 'function') throw new TypeError('openWriteSession: a write connection is screened against its operation\'s workflow effect store; none was given');
    if (sendOnce !== null && typeof sendOnce !== 'function') throw new TypeError('openWriteSession: sendOnce is a function');
    const write = Object.freeze({ role, store: effects, sendOnce });
    writings.add(write);
    return openSession(options, writeSettings, write);
  }

  // A build connection's session (gates/write-root.js createBuildWriteRoot): its `role` and the role's `sendOnce`, and no store -
  // it is screened by the transport's one gate (`shared`). A store handed in is refused by its key alone, never read.
  function openBuildSession(options, write) {
    const has = (key) => write !== null && typeof write === 'object' && Object.hasOwn(write, key);
    if (has('effects')) throw new TypeError('openWriteSession: a build connection takes no effects: it is screened by its transport\'s one workflow effect gate');
    const role = has('role') ? write.role : undefined;
    const sendOnce = has('sendOnce') ? write.sendOnce : null;
    if (typeof role !== 'string' || !role) throw new TypeError('openWriteSession: role is a client role\'s name');
    if (sendOnce !== null && typeof sendOnce !== 'function') throw new TypeError('openWriteSession: sendOnce is a function');
    const built = Object.freeze({ role, store: null, sendOnce });
    writings.add(built);
    return openSession(options, writeSettings, built);
  }

  function redact(text) {
    let out = String(text);
    for (const token of tokens) out = scrub(out, token);
    return out;
  }

  // A write transport opens write connections only: no ordinary session, which could send a write with no gate and no store.
  const claimGateIssuer = () => gateBinding.claimIssuer();
  const tokenCount = () => tokens.size;
  // `settledOf(outcome, call)`: how the attempt `call` settled, by the ONE reading its session's request reads too (legacy-request.js
  // readingOf) - a write root's drain judges a send it found in flight by it, never otherwise than its consumer did.
  return Object.freeze(writes ? { origin, throttle, claimGateIssuer, redact, tokenCount, openWriteSession: deferGate === undefined ? openWriteSession : openBuildSession, settledOf: reader.settledOf } : { origin, throttle, openSession, claimGateIssuer, redact, tokenCount, ...(hostSigns ? { signing: host.signing } : {}) });
}

// The run transport of a read operation (its sessions are opened by openSession alone), and of a write operation's root
// (gates/write-root.js), which opens only gated write connections.
const createRunTransport = (parts) => makeRunTransport(parts, false);
const createWriteTransport = (parts) => makeRunTransport(parts, true);

const TEARDOWN_WRITE_SETTINGS = Object.freeze({ throttleBudget: false });
// The run transport of a teardown's write root (gates/write-root.js createTeardownRoot). Its session waits a throttled answer out
// past the run's budget (TEARDOWN_WRITE_SETTINGS), which no other write connection may, so what it serves is fixed here: ONE
// connection, the Dataverse client, screened against an empty workflow effect store of this transport's own - a teardown sends
// the delete of a workflow whose change is unconfirmed, as the command line does (every other root refuses it:
// workflow-effect-gate.js `refuseUncertain`). A second open, another role, a store or a send-once rule handed in is refused (the
// Dataverse role sends nothing once, roles.js), each told by its key alone - never read; a refused open is spent.
function createTeardownWriteTransport(parts) {
  const made = makeRunTransport(parts, true, TEARDOWN_WRITE_SETTINGS);
  const snapshot = Object.freeze({ envelope: Object.freeze({ workflowEffects: Object.freeze([]), attempts: Object.freeze([]) }) });
  const effects = Object.freeze({ snapshot: () => snapshot });
  let opened = false;
  function openWriteSession(options, write) {
    const has = (key) => write !== null && typeof write === 'object' && Object.hasOwn(write, key);
    if (opened) throw new TypeError('openWriteSession: a teardown transport opens one write connection; it is open already');
    opened = true;
    const handed = ['effects', 'sendOnce'].filter(has);
    if (handed.length) throw new TypeError(`openWriteSession: a teardown connection takes no ${handed.join(' or ')}: its store is its transport's own, and it sends nothing once`);
    const role = has('role') ? write.role : undefined;
    if (role !== 'dataverse') throw new TypeError(`openWriteSession: a teardown transport serves the dataverse client alone, not ${String(role)}`);
    return made.openWriteSession(options, { role, effects });
  }
  return Object.freeze({ ...made, openWriteSession });
}

// The run transport of a build's write root (gates/write-root.js createBuildWriteRoot). `deferGate(makeGate)` is called once, now,
// with the store gate maker of this transport's kit, and answers the ONE workflow effect gate every connection of the build is
// screened by (gates/build-workflow-gate.js, which this layer does not require): the build binds it to its store later, once.
// What it answers is checked now, by its shape: a gate missing (or not a gate) would leave the build's connections screened by
// nothing shared, and the opener is the build's by this construction path, never by what the factory answered.
const GATE_METHODS = Object.freeze(['screen', 'recheck', 'effectRecord']);
function createBuildWriteTransport(parts, deferGate) {
  if (typeof deferGate !== 'function') throw new TypeError('createBuildWriteTransport: deferGate(makeGate) is required');
  return makeRunTransport(parts, true, undefined, (makeGate) => {
    const gate = deferGate(makeGate);
    if (gate !== null && typeof gate === 'object' && GATE_METHODS.every((name) => typeof gate[name] === 'function')) return gate;
    throw new TypeError(`createBuildWriteTransport: deferGate must answer the build's workflow effect gate (${GATE_METHODS.join(', ')})`);
  });
}

module.exports = {
  createRunTransport, createWriteTransport, createTeardownWriteTransport, createBuildWriteTransport, HOST_SIGNING_UNSUPPORTED, AUDIENCE_UNSERVED, TARGET_UNPINNED, SIGNATURE_FOREIGN, DISPATCH_UNOBSERVED, SESSION_CLOSED,
  CANCEL_LISTENER_FAILED, UNSUBSCRIBE_FAILED, SIGNER_BINDING_MISMATCH, REAUTH_REQUIRED,
};
