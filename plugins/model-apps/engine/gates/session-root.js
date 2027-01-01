'use strict';
// The SDK sessions of ONE read-only operation, made from the invocation's ports and closed again, whatever happens in between.
//
// An operation declares the session families it needs; the root admits the declaration, opens each family, hands the operation
// what it may use, and closes everything once the operation is done, failed or cancelled, or once opening failed halfway.
//
//   admit     before ANY I/O: the declaration is snapshot once into frozen own data (an accessor, an inherited or symbol
//             key, an unknown key or a non-plain object is refused, and nothing is read twice), and judged from the admission
//             table (engine/ports/requirements.js): the operation is a known one, its facts are its admission facts, its profile is
//             the host's, every capability it needs is offered (SESSION_CAPABILITY_UNAVAILABLE), each family's storage purpose is
//             one the operation needs and the storage port serves (SESSION_STORAGE_UNAVAILABLE). What it cannot hand is refused by
//             name: a write family (SESSION_WRITE_UNDECLARED when the operation declares no mutation, else
//             SESSION_WRITE_UNSUPPORTED - writes come with the write scopes, not through this root), a child view (`of`, SESSION_CHILD_VIEW_UNSUPPORTED:
//             a declared view of another family), a custom surface, SDK options or read-POST recognisers (SESSION_SURFACE_UNAPPROVED)
//             and a target of its own (`orgUrl`: the target is the run transport's, pinned before anything opens). A family may ask
//             for theme capture (`theme: true`, nothing else). A root is made for ONE operation (`parts.operation`): its read policy
//             and facade surface are that operation's, and a declaration of any other is refused (SESSION_DECLARATION_INVALID).
//   open      per family, in the order declared: storage.open({ role, purpose }) -> the storage guarded (workspace-storage-guard.js)
//             -> ONE gate run (gate-run.js) -> a session of the run transport (run-transport.js `openSession`) gated by that run's
//             one connection, whose client is made with the gate's decisions and whose final send of every attempt checks the
//             read policy (read-policy.js `admitSend`) and then the gate's handoff -> that session's client checked
//             (read-only-session.js, the same policy's `admitCall`) -> the run's root view -> for the first family, the run's
//             `prepare(get)` (its reads before any SDK, under the root's ticket: the navigation language) -> the SDK made ONCE over
//             the checked client unbound, with the language `prepare` answered
//             (`createSession`; a request it sends itself carries no ticket and is refused) -> the SDK as the run's root view sees
//             it (`withTransport`) -> its workspace initialised through that view -> the read-only facade over the view, which is
//             all the operation is handed (never the SDK, its client or anything that reaches them). A theme family also gets
//             its theme reads port (`themeReadsOf`): each capture a child scope of the run, judged and counted at the send, with
//             a facade of the theme surface only, made for that scope and revoked with it.
//   use       `use(sessions, themes)`, awaited - never called once the invocation is cancelled. `themes` holds the theme reads
//             port of each theme family by name, apart from the facades.
//   Per request, in order: the checked transport's snapshot and `policy.admitCall` (with the continuation chain's claim) -> the
//             client's admission (`policy.admitCall`, then the gate's: the ticket spent) -> per attempt, the session's fence
//             (closed, snapshot, signature, `admitSend`, the run's dispatch observers, closed/cancelled) -> the gate's handoff
//             (ticket, attempt, lineage, the screened request, rechecks) -> closed/cancelled, a last time -> the http port.
//   close     always, in a `finally`: every facade and checked transport is revoked, every storage guard and transport session
//             closed (a retry waiting out its backoff wakes and is refused: nothing leaves after close); the work still in flight
//             is awaited, at most `drainMs` (SESSION_WORK_OUTLIVED_USE, with whether it then drained). Then, in reverse, per
//             family whose work drained: its SDK disposed, then its storage released - the release ONLY after a disposal that
//             succeeded. A family whose work had NOT drained is neither disposed nor released under that work: its storage is
//             RETAINED and the outcome hands the caller its cleanup owner (`retained`: `settled()` and a once-only `release()`
//             that never rejects, and itself awaits the drain, then the disposal, then the release, answering
//             { released: true } or { released: false, quarantined }).
//   quarantine  When the disposal or the release stays uncertain - the SDK would not dispose (or none that could be was made),
//             the release threw or rejected, the host answered an open with no release - the storage is QUARANTINED
//             (SESSION_STORAGE_QUARANTINED, listed in `quarantined` by family with what it retains and why): never released, never
//             handed back as releasable, and never to be reused. What holds it may still be live; only the host can reclaim it.
//
// Cancellation is observed from the first open to the end of close: the root subscribes once, and on the notification revokes
// everything already open at once; it checks again after every await of the open phase and after the final open. A storage.open
// takes no cancel handle, so an open in progress is awaited and then closed (bounding a stalled host call is the host supervisor's).
//
// Host failures are cleaned up, not swallowed: an open, a dispose or a release that throws or rejects, a second open failing after a
// first succeeded, a cancel subscription that throws. An open answer that is not { storage, release } is released when it carries an
// own `release` function, and quarantined when it does not.
//
// Teardown is TOTAL by construction: every clean-up step (each revoke, transport close, dispose, release, the drain's timer and the
// unsubscribe) is a step of ONE runner (engine/support/teardown.js) that runs it once whatever another step did; a step that throws,
// rejects, answers what cannot be read or a thenable (never assimilated) is a leak naming its family and step, and the runner goes on.
// A host's failure is read only as far as it can be read safely (its `code` through a guarded read, else the step's own code), and
// nothing the host answered is kept. A drain clock that fails is reported (SESSION_DRAIN_CLOCK_FAILED, transport/bounded-wait.js).
// What cannot be read is uncertain: an SDK whose `dispose` cannot be read, or an open answer that cannot be, is quarantined; a cancel
// signal that cannot be asked fails the run before anything opens (SESSION_CANCEL_UNREADABLE), and one whose subscription answers no
// unsubscribe too (SESSION_CANCEL_UNSUBSCRIBE_FAILED).
//
// `run` never throws for what happens to the operation; it answers a frozen outcome. The status is the first that applies of refused,
// cancelled, failed (the session's fault: a read the engine refused, whoever caught it, session-fault.js; the open or `use` failed;
// a leak, SESSION_LEAKED; a release failure, SESSION_RELEASE_FAILED; a fault raised after close), ok. Leaks, release failures, retained and quarantined storage
// are listed whatever the status. The root keeps one thing past a run: the invocation's fault (`fault()`), which the publication asks.

const { takeStorage, takeStorageOpened } = require('../ports/storage.js');
const { takeCancel } = require('../ports/cancel.js');
const { takeClock } = require('../ports/clock.js');
const { missingAtAdmission } = require('../ports/requirements.js');
const { guardWorkspaceStorage } = require('../transport/workspace-storage-guard.js');
const { createReadPolicy, signingOf } = require('../transport/read-policy.js');
const { createCheckedTransport, readOnlyFacade, DATA_PLAN_SURFACE, OPERATION_SURFACES, THEMED_READ_SURFACE, MANAGED_READ_SURFACE, SESSION_CLOSED, recordOf } = require('../transport/read-only-session.js');
const { admitDeclaration, SESSION_ROOT_CODES: CODES } = require('./session-admission.js');
const { createGateRun } = require('./gate-run.js');
const { callEntryOf } = require('../context/scope-lineage.js'); // given to the SDK below: its clients are this run's
const { runTeardown, codeOf } = require('../support/teardown.js');
const { boundedWait } = require('../transport/bounded-wait.js');
const { readCallsOf, chainFaultOf } = require('./read-calls.js');
const { createSessionFault } = require('./session-fault.js');

const PROFILES = Object.freeze(['local', 'hosting']);
const RETAINED_STORAGE = 'workspace storage';
const NOT_DISPOSED = 'its SDK was not disposed';
const RELEASE_FAILED = 'its release failed';

// The value of an own data property that is a function, or null (read from a host's answer that already failed its check).
function ownFunction(value, name) {
  if (value === null || typeof value !== 'object') return null;
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, name);
    return descriptor && typeof descriptor.value === 'function' ? descriptor.value : null;
  } catch {
    return null;
  }
}

// A member of what the host's factory made, read once and guarded: an SDK whose member cannot be read lacks it.
function memberOf(value, name) {
  try { return value[name]; } catch { return undefined; }
}

// The Web API root a run's own reads go under, the one the SDK and the command line read under.
const WEB_API_ROOT = '/api/data/v9.2/';
const PREPARED_KEYS = Object.freeze(['languageCode']);

// The run's options: none, or { prepare } with `prepare` a function. Undefined for anything else.
function readRunOptions(options) {
  if (options === undefined) return null;
  if (options === null || typeof options !== 'object' || Object.getPrototypeOf(options) !== Object.prototype) return undefined;
  const keys = Reflect.ownKeys(options);
  if (!keys.every((key) => key === 'prepare')) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(options, 'prepare');
  if (!descriptor) return null;
  return 'value' in descriptor && typeof descriptor.value === 'function' ? descriptor.value : undefined;
}

// What `prepare` answered, as the SDK options it sets: nothing, or { languageCode } (a whole LCID); else the run fails, no SDK made.
function readPrepared(answer) {
  if (answer === undefined || answer === null) return Object.freeze({});
  const fail = (why) => new TypeError(`prepare answered what a run cannot use: ${why}`);
  if (typeof answer !== 'object' || Object.getPrototypeOf(answer) !== Object.prototype) throw fail('not a plain object');
  const out = {};
  for (const key of Reflect.ownKeys(answer)) {
    const descriptor = Object.getOwnPropertyDescriptor(answer, key);
    if (typeof key !== 'string' || !PREPARED_KEYS.includes(key) || !('value' in descriptor)) throw fail(`an unknown or accessor member ${String(key)}`);
    out[key] = descriptor.value;
  }
  if ('languageCode' in out && !(Number.isSafeInteger(out.languageCode) && out.languageCode > 0 && out.languageCode <= 65535)) throw fail('languageCode is not an LCID');
  return Object.freeze(out);
}

/**
 * @param {object} parts
 * @param {object} parts.storage     the storage port
 * @param {{ origin: string, openSession(options: { admitSend: Function }): object }} parts.transport the run's transport (run-transport.js)
 * @param {(options: object) => object | Promise<object>} parts.createSession the decorated SDK factory (sdk-session.js `decorate`)
 * @param {object} parts.cancel      the invocation's cancel signal
 * @param {object} parts.clock       the clock port, for the bounded waits
 * @param {(code: string, message: string) => Error} parts.makeError the error of a refusal; the SDK's own error type, so a refusal
 *   inside the SDK reaches the caller by name
 * @param {number} parts.drainMs     how long a drain may wait, per wait
 * @param {'local' | 'hosting'} parts.profile the host's profile
 * @param {ReadonlyArray<object>} parts.offers what the host offers (capabilities.js `composeHost(ports).offers`, and the sdk)
 * @param {'app.read' | 'app.teardown.plan' | 'data.plan' | 'app.list'} [parts.operation] the one operation it runs (default app.read): its policy and surface; `parts.reads`, what a hosted form's (transport/hosted-reads.js) may read
 * @param {string} [parts.boundApp]  the app the host opened the run for: read only by a surface that measures a lookup of it (teardown preview)
 * @returns {{ run(declaration: object, use: (sessions: object, themes: object) => unknown, options?: { prepare?: (get: Function) => unknown }): Promise<object>, fault(): (Error|null), refuse(error: Error): Error }} `refuse`: a refused credential (native-views.js): faults the run and stops its sends
 */
function createSessionRoot(parts) {
  const { transport, createSession, makeError, drainMs, profile, operation = 'app.read', boundApp = null, managed = false } = parts || {};
  if (typeof makeError !== 'function') throw new TypeError('createSessionRoot: makeError is required');
  if (!transport || typeof transport.openSession !== 'function' || typeof transport.origin !== 'string' || typeof transport.claimGateIssuer !== 'function') {
    throw new TypeError('createSessionRoot: transport is a run transport (run-transport.js), with origin, openSession and claimGateIssuer');
  }
  // The transport's one gate issuer, claimed now: its sessions take only a connection issued through it (gate-binding.js).
  const issueGate = transport.claimGateIssuer();
  if (typeof createSession !== 'function') throw new TypeError('createSessionRoot: createSession is required');
  if (!Number.isSafeInteger(drainMs) || drainMs < 0) throw new TypeError('createSessionRoot: drainMs is a whole number of milliseconds');
  if (!PROFILES.includes(profile)) throw new TypeError('createSessionRoot: profile is local or hosting');
  const offers = Object.freeze([...(Array.isArray(parts.offers) ? parts.offers : [])]);
  // The host's offers, checked once (an operation that needs nothing judges every offer): a malformed one is the composition's defect.
  try {
    missingAtAdmission('spec.validate', { input: 'none', profile, localRecordFeatures: false }, offers);
  } catch (error) {
    throw new TypeError(`createSessionRoot: offers are capability offers (${error.message})`);
  }
  const ports = { storage: takeStorage(parts.storage), cancel: takeCancel(parts.cancel), clock: takeClock(parts.clock) };
  for (const [name, taken] of Object.entries(ports)) {
    if (taken.problems.length) throw new TypeError(`createSessionRoot: ${name} is not a ${name} port (${taken.problems.map((p) => p.at).join(', ')})`);
  }
  const storage = ports.storage.port;
  const cancel = ports.cancel.port;
  const clock = ports.clock.port;
  const policy = createReadPolicy({ origin: transport.origin, makeError, operation, profile, managed, signing: signingOf(transport), reads: parts.reads });
  const surface = managed ? MANAGED_READ_SURFACE : parts.reads ? DATA_PLAN_SURFACE : OPERATION_SURFACES[operation]; // managed: a local app.read's only (the policy throws else)
  // Kept past `run`: a call after close still faults what is published. Sealed by the cancel (session-fault.js).
  const fault = createSessionFault({ sealed: () => cancel.isCancelled() === true });

  const settlesWithin = (promise, ms, report, what) => boundedWait({ clock, promise, ms, report, what, code: CODES.DRAIN_CLOCK_FAILED });

  async function run(declaration, use, options) {
    const leaks = [];
    const releaseFailures = [];
    const retained = [];
    const quarantined = [];
    const records = [];
    const answer = (status, value, error) => Object.freeze({
      ok: status === 'ok',
      status,
      value: status === 'ok' ? value : undefined,
      error: error || null,
      leaks: Object.freeze(leaks.map((leak) => Object.freeze(leak))),
      releaseFailures: Object.freeze(releaseFailures.map((failure) => Object.freeze(failure))),
      retained: Object.freeze([...retained]),
      quarantined: Object.freeze([...quarantined]),
    });
    // A failed release is already reported as one (SESSION_RELEASE_FAILED); every other quarantine is reported as a leak too.
    const quarantine = (family, because, { asLeak = true } = {}) => {
      const entry = Object.freeze({ family, retained: RETAINED_STORAGE, because });
      if (asLeak) leaks.push({ family, code: CODES.STORAGE_QUARANTINED, retained: RETAINED_STORAGE, because });
      quarantined.push(entry);
      return entry;
    };
    const refused = (code, why) => answer('refused', undefined, makeError(code, `The session declaration was refused: ${why}; nothing was opened.`));
    const cancelledError = () => makeError(CODES.CANCELLED, 'The operation was cancelled.');

    if (typeof use !== 'function') return refused(CODES.DECLARATION_INVALID, 'use is not a function');
    const prepare = readRunOptions(options);
    if (prepare === undefined) return refused(CODES.DECLARATION_INVALID, 'the run options are { prepare? }, prepare a function');
    let prepared = null;
    // `prepare(get)`: the reads a run makes before any SDK is made - the navigation language the SDK is constructed with - through
    // the FIRST family's root view (so each carries the root's ticket and passes every check a read of the SDK passes). `get(query)`
    // reads `query` under the environment's Web API root and answers { status, headers, body }; it refuses once `prepare` settled.
    // What `prepare` answers is read once, as own data: `{ languageCode? }`, a whole LCID, handed to every family's SDK.
    async function prepareWith(root) {
      let open = true;
      const get = (query) => {
        if (!open) return Promise.reject(fault.raise(makeError(SESSION_CLOSED, 'The run\'s preparation is over; nothing was sent.')));
        if (typeof query !== 'string') return Promise.reject(fault.raise(new TypeError('prepare: get(query) takes the query text under the Web API root')));
        return root.dataverse.get(`${transport.origin}${WEB_API_ROOT}${query}`);
      };
      let answer;
      try {
        answer = await prepare(get);
      } finally {
        open = false;
      }
      return readPrepared(answer);
    }
    const admission = admitDeclaration(declaration, { profile, offers, storagePurposes: storage.purposes });
    if (admission.refusal) return refused(admission.refusal.code, admission.refusal.why);
    if (admission.admitted.operation !== operation) return refused(CODES.DECLARATION_INVALID, `this root runs ${operation}, not ${admission.admitted.operation}`);
    let cancelledAlready;
    try {
      cancelledAlready = cancel.isCancelled() === true;
    } catch {
      return answer('failed', undefined, makeError(CODES.CANCEL_UNREADABLE, 'The cancel signal could not be asked; nothing was opened.'));
    }
    if (cancelledAlready) return answer('cancelled', undefined, cancelledError());

    // EVERY clean-up step of the run goes through the teardown runner (engine/support/teardown.js), with one `ran` set: a step runs
    // at most once whoever asks for it (the cancel notification, a part made after it, close), a step that fails in any way is a
    // named leak, and the next step runs regardless. A step is keyed by its record's index, so two families never share one.
    const ran = new Set();
    const leak = (entry) => leaks.push({ ...entry });
    const revoking = [];
    const teardown = (steps) => runTeardown(steps, { ran, report: leak });
    const stepOf = (record, name, code, fields) => ({ key: `${record.index}:${name}`, family: record.name, name, code, ...fields });

    // Revoking takes effect at once, from inside the cancel notification: the revocations are synchronous, and every transport
    // session is closed (its fence refuses from then on) before any of their close promises is waited on - `wait: false`.
    const revokeSteps = (list) => [
      ...list.flatMap((record) => [['facade', 'revoke'], ['checked', 'revoke'], ['guard', 'close']].map(([part, end]) => stepOf(
        record, `${part}.${end}`, CODES.CLEANUP_FAILED, { skip: () => !record[part], run: () => record[part][end]() },
      ))),
      // Every theme scope's facade, and the family's gate run: each of its scopes closes now, the root's too, so a request of any
      // view of it is refused at the view, and one already admitted is refused at its handoff.
      ...list.flatMap((record) => [
        stepOf(record, 'themed.revoke', CODES.CLEANUP_FAILED, { skip: () => record.themed.length === 0, run: () => { for (const themed of record.themed) themed.revoke(); } }),
        stepOf(record, 'gate.cancel', CODES.CLEANUP_FAILED, { skip: () => !record.gateRun, run: () => { record.gateRun.cancel(); } }),
      ]),
      ...list.map((record) => stepOf(record, 'transport.close', CODES.TRANSPORT_CLOSE_FAILED, {
        wait: false,
        skip: () => !record.session,
        // It answers a promise of nothing: its own failed teardown steps reach the leaks through the session's `report`.
        run: () => record.session.close(),
      })),
    ];
    const revoke = (list) => { revoking.push(teardown(revokeSteps(list))); };

    let cancelSeen = false;
    let wake;
    const cancelling = new Promise((resolve) => { wake = resolve; });
    let unsubscribe = null;
    let status = 'ok';
    let value;
    let error = null;

    async function openFamily(family) {
      const record = {
        index: records.length, name: family.name, opened: null, guard: null, session: null, checked: null, sdk: null, dispose: null, sdkOwned: true, facade: null,
        disposed: undefined, gateRun: null, themes: null, themed: [], withTransport: null,
      };
      records.push(record);
      // A part made after the cancel notification is revoked as soon as it exists; the caller stops after the step.
      const stopIfCancelled = () => { if (cancelSeen) revoke([record]); return cancelSeen; };
      const raw = await storage.open({ role: family.role, purpose: family.purpose });
      const taken = takeStorageOpened(raw);
      if (taken.problems.length) {
        // Read guarded: an answer whose descriptors cannot be read has no release the root can reach, so it is quarantined.
        const release = ownFunction(raw, 'release');
        if (release) record.opened = Object.freeze({ release: () => Reflect.apply(release, raw, []) });
        else quarantine(family.name, 'the host answered an open with no release');
        throw new TypeError(`storage.open answered no { storage, release } (${taken.problems.map((p) => p.at).join(', ')})`);
      }
      record.opened = taken.value;
      record.guard = guardWorkspaceStorage(taken.value.storage, () => makeError(SESSION_CLOSED, 'This session was closed; its workspace is no longer open.'));
      if (stopIfCancelled()) return;
      // ONE gate run per family, its ONE connection the session's gate: every request is handed off under a ticket of this run only.
      record.gateRun = createGateRun({ issue: issueGate, onRefused: fault.raise });
      // Every refusal faults the session, a theme read scope's too (session-fault.js): the theme latch serves the capture's verdict only.
      const sink = (scope, error) => fault.raise(error);
      record.session = transport.openSession({
        admitSend: fault.fence(policy.admitSend, () => makeError(SESSION_CLOSED, 'This session was stopped by a refused credential; nothing was sent.')),
        admitCall: policy.admitCall, gate: record.gateRun.connection('dataverse'),
        refused: sink,
        report: (entry) => leak({ family: record.name, step: `transport.${entry.step}`, code: entry.code, because: entry.because }),
      }, { resendSafeReads: policy.resendSafeReads, throttleBudget: policy.throttleBudget, ...(policy.admitImage ? { admitImage: policy.admitImage } : {}) });
      record.checked = createCheckedTransport(record.session.client, { makeError, policy, refusedRead: record.gateRun.refusedRead, refused: sink, entry: record.gateRun.entryRefusal });
      if (stopIfCancelled()) return;
      // The run's root view, made before the SDK it will see: a read the run makes before there is an SDK (`prepare`) goes out
      // under the root's ticket too. `seen` reaches the SDK's `withTransport` only once it has been made and read.
      const root = record.gateRun.views({
        clients: { dataverse: record.checked.client },
        derive: (_clients, bind) => ({ seen: (sdk) => Reflect.apply(record.withTransport, sdk, [(t) => bind(t, 'dataverse')]) }),
      });
      if (record.index === 0 && prepare) {
        prepared = await prepareWith(root);
        if (stopIfCancelled()) return;
      }
      // The SDK is made ONCE, over the checked client unbound (a request it sends itself carries no ticket and is refused unsent), and
      // used only as each view sees it (`withTransport`), so a request carries the ticket of its view: the root's, or a theme scope's.
      const made = await createSession({
        instanceUrl: transport.origin, httpClient: record.checked.client, workspaceStorage: record.guard.storage, callEntryOf,
        // The SDK's App, Form and Dashboard adapters bake the navigation language in at construction.
        ...(prepared && prepared.languageCode !== undefined ? { languageCode: prepared.languageCode } : {}),
      });
      if (made === null || made === undefined) throw new TypeError(`createSession made no SDK for family '${family.name}'`);
      // Until its dispose is in hand, what it holds is unknown (its storage is not released under it); members are read ONCE, guarded.
      record.sdkOwned = false;
      const dispose = memberOf(made, 'dispose');
      if (typeof dispose !== 'function') throw new TypeError(`createSession made no SDK with dispose for family '${family.name}'`);
      record.sdk = made;
      record.dispose = () => Reflect.apply(dispose, made, []);
      record.sdkOwned = true;
      const withTransport = memberOf(made, 'withTransport');
      if (typeof withTransport !== 'function') throw new TypeError(`createSession made no SDK with withTransport for family '${family.name}'`);
      record.withTransport = withTransport;
      const seen = root.seen(made);
      const initWorkspace = memberOf(seen, 'initWorkspace');
      if (typeof initWorkspace !== 'function') throw new TypeError(`createSession made no SDK with initWorkspace for family '${family.name}'`);
      if (stopIfCancelled()) return;
      await Reflect.apply(initWorkspace, seen, []);
      if (stopIfCancelled()) return;
      record.facade = readOnlyFacade(seen, { makeError, surface, calls: readCallsOf({ record, base: root, made, makeError, optional: transport.optionalReads === true }), refused: fault.raise, boundApp, linkRefusal: policy.linkRefusal, parsed: recordOf(record.session) });
      if (family.theme) record.themes = themeReadsOf(record, root, made);
      stopIfCancelled();
    }

    // The theme reads port of a theme family (the shape engine/features/app/app-theme.js `createAppThemeRun` takes, as
    // theme-read-session.js gives it): `guarded(sdk)` recognises the family's handed facade, and `open(sdk, descriptor, work)` opens
    // `themeRead(descriptor)` beneath the family's root view and runs `work(scope, themed)` - `themed` the THEMED_READ_SURFACE of
    // the SDK seen through that child scope, made for it and revoked when its work settles (and with the family), so a captured
    // method of it is refused after the scope ends. The facade the operation holds has no theme capability of its own.
    function themeReadsOf(record, root, made) {
      const foreign = () => makeError(CODES.THEME_SCOPE_FOREIGN, 'app.theme: this SDK is not the one this theme read session guards; nothing was read or written.');
      return Object.freeze({
        guarded: (candidate) => record.facade !== null && candidate === record.facade.facade,
        open(candidate, descriptor, work) {
          if (record.facade === null || candidate !== record.facade.facade) return Promise.reject(fault.raise(foreign()));
          if (typeof work !== 'function') return Promise.reject(fault.raise(new TypeError('themeReads.open: work is a function')));
          const run = record.gateRun;
          return root.withScope(run.themeRead(descriptor), (child) => {
            const themed = readOnlyFacade(child.seen(made), { makeError, surface: THEMED_READ_SURFACE, calls: readCallsOf({ record, base: child, made, makeError }), refused: fault.raise, linkRefusal: policy.linkRefusal, parsed: recordOf(record.session) });
            record.themed.push(themed);
            const reader = child.themeRead;
            const scope = Object.freeze({
              get writes() { return reader.writes; },
              get reads() { return reader.reads; },
              get incomplete() { return reader.incomplete; },
              get failedRead() { return reader.failedRead; },
              definitions: reader.definitions,
              join: () => run.drain(child),
              // The themed facade is revoked AT the seal, before the gate drains: a method captured from it is refused from here
              // on (SESSION_CLOSED), not left to answer while the work goes on.
              seal: () => {
                themed.revoke();
                return run.seal(child, () => Object.freeze({
                  writes: reader.writes, reads: reader.reads, incomplete: reader.incomplete, failedRead: reader.failedRead,
                }));
              },
            });
            let out;
            try {
              out = work(scope, themed.facade);
            } catch (failure) {
              themed.revoke();
              throw failure;
            }
            return Promise.resolve(out).finally(() => themed.revoke());
          });
        },
      });
    }

    async function openAndUse() {
      for (const family of admission.admitted.families) {
        if (cancelSeen) return;
        await openFamily(family);
      }
      // Checked after the FINAL open too: a cancel that arrived while it was in flight hands nothing out.
      if (cancelSeen) return;
      const sessions = Object.create(null);
      for (const record of records) sessions[record.name] = record.facade.facade;
      Object.freeze(sessions);
      // The theme reads port of each theme family, apart from the facades: holding a facade gives no theme capability.
      const themes = Object.create(null);
      for (const record of records) if (record.themes) themes[record.name] = record.themes;
      Object.freeze(themes);
      let settled = null;
      const using = Promise.resolve().then(() => {
        if (cancelSeen) throw cancelledError();
        return use(sessions, themes);
      });
      const watched = using.then((result) => { settled = { ok: true, result }; }, (failure) => { settled = { ok: false, failure }; });
      await Promise.race([watched, cancelling]);
      if (settled === null) {
        // Cancelled while `use` runs: everything is revoked already; give it `drainMs` to notice, then close regardless.
        if (!(await settlesWithin(watched, drainMs, leak, 'use'))) leaks.push({ family: null, code: CODES.USE_UNSETTLED });
        return;
      }
      // A refusal (the session's fault), or a page chain handed a page it never read, leaves the read incomplete however `use`
      // answered: its caller may have caught the refusal and gone on with fewer rows, which is never a successful read.
      // It faults the session too, so a producer that goes on past the failed session cannot publish either; what the session
      // answers stays the first fault, else the use's own failure, else the unfinished chain.
      const incomplete = records.map((record) => chainFaultOf(record.checked, makeError)).find((one) => one !== null) || null;
      const faulted = fault.fault();
      if (incomplete !== null) fault.raise(incomplete);
      if (faulted || !settled.ok || incomplete !== null) {
        status = 'failed';
        error = faulted || (settled.ok ? incomplete : settled.failure);
      } else value = settled.result;
    }

    const busyOf = (record) => (record.checked ? record.checked.busy() : 0) + (record.facade ? record.facade.busy() : 0)
      + record.themed.reduce((n, themed) => n + themed.busy(), 0) + (record.guard && record.guard.busy ? 1 : 0);
    const settledOf = (record) => Promise.all([
      ...(record.checked ? [record.checked.settled()] : []),
      ...(record.facade ? [record.facade.settled()] : []),
      ...record.themed.map((themed) => themed.settled()),
      ...(record.guard ? [record.guard.settled()] : []),
    ]).then(() => undefined);

    const idleOf = (record) => drained.get(record) === true && !(record.guard && record.guard.busy);

    // The steps that end one family once its work is accounted for, in order: quarantine what has no disposable SDK, dispose the
    // SDK, release the storage - the release ONLY after a disposal that succeeded (or when no SDK was made at all). `due` says
    // whether the family's work is done (close: it drained; the retained owner: it settled); `ends` where the outcome goes.
    const endSteps = (record, due, ends) => [
      stepOf(record, 'storage.quarantine', CODES.STORAGE_QUARANTINED, {
        skip: () => !(record.opened && !record.sdkOwned && due()),
        run: () => { ends.quarantine(NOT_DISPOSED); },
      }),
      stepOf(record, 'sdk.dispose', CODES.DISPOSE_FAILED, {
        skip: () => !record.sdk || (record.opened !== null && !due()),
        run: () => record.dispose(),
        after: (ok) => {
          record.disposed = ok;
          if (!ok && record.opened) ends.quarantine(NOT_DISPOSED);
        },
      }),
      stepOf(record, 'storage.release', CODES.RELEASE_FAILED, {
        skip: () => !(record.opened && due() && record.sdkOwned && (!record.sdk || record.disposed === true)),
        run: () => record.opened.release(),
        report: (entry) => ends.releaseFailed(entry),
        after: (ok) => { if (ok) ends.released(); },
      }),
    ];

    // The whole close, as one ordered list: revoke and close every family's parts, drain, then, in reverse, per family: retain what
    // is still owned by live work, else end it (endSteps); last, the cancel subscription. Nothing is cleaned up outside it.
    function closeSteps() {
      const reversed = [...records].reverse();
      return [
        ...revokeSteps(records),
        { family: null, name: 'drain', code: CODES.CLEANUP_FAILED, run: () => drain() },
        ...reversed.flatMap((record) => [
          // Still owned by live work (or its drain could not be judged): neither disposed nor released under it, and never dropped.
          stepOf(record, 'storage.retain', CODES.CLEANUP_FAILED, {
            skip: () => !(record.opened && !idleOf(record)),
            run: () => {
              leaks.push({ family: record.name, code: CODES.STORAGE_RETAINED, retained: RETAINED_STORAGE, because: 'its work had not drained' });
              retained.push(retainedOwner(record));
            },
          }),
          ...endSteps(record, () => idleOf(record), {
            quarantine: (because) => quarantine(record.name, because),
            releaseFailed: (entry) => {
              releaseFailures.push({ family: record.name, step: entry.step, code: entry.code });
              quarantine(record.name, RELEASE_FAILED, { asLeak: false });
            },
            released: () => {},
          }),
        ]),
        {
          family: null, name: 'cancel.unsubscribe', code: CODES.CANCEL_UNSUBSCRIBE_FAILED,
          skip: () => typeof unsubscribe !== 'function',
          run: () => unsubscribe(),
        },
      ];
    }

    // Waits, at most drainMs, for the work still under way; records whether each record drained.
    const drained = new Map();
    async function drain() {
      const busy = records.filter((record) => busyOf(record) > 0);
      const counted = new Map(busy.map((record) => [record, busyOf(record)]));
      if (busy.length) await settlesWithin(Promise.all(busy.map(settledOf)), drainMs, leak, 'drain');
      for (const record of records) drained.set(record, busyOf(record) === 0);
      for (const record of busy) leaks.push({ family: record.name, code: CODES.WORK_OUTLIVED_USE, inFlight: counted.get(record), drained: drained.get(record) });
    }

    // The cleanup owner of storage whose work outlived close. Its release is memoised and never rejects: it awaits the drain, then
    // runs the same end steps as close (the same `ran` set, so nothing is disposed twice) - the disposal, then the release, in that
    // order, because a release under live work, or under an SDK that would not dispose, hands the storage to a new owner while the
    // old one may still write it. What stays uncertain is quarantined, never handed back as releasable.
    function retainedOwner(record) {
      let releasing = null;
      const finish = async () => {
        await settledOf(record).then(() => undefined, () => undefined);
        let because = null;
        let released = false;
        const failures = [];
        await runTeardown(endSteps(record, () => true, {
          quarantine: (why) => { because = because || why; },
          releaseFailed: (entry) => { failures.push(entry); because = because || RELEASE_FAILED; },
          released: () => { released = true; },
        }), { ran, report: (entry) => failures.push(entry) });
        if (released && because === null) return { released: true };
        return {
          released: false,
          quarantined: Object.freeze({ family: record.name, retained: RETAINED_STORAGE, because: because || NOT_DISPOSED }),
          failures: Object.freeze(failures.map((entry) => Object.freeze({ step: entry.step, code: entry.code }))),
        };
      };
      return Object.freeze({
        family: record.name,
        retained: RETAINED_STORAGE,
        because: 'its work had not drained',
        settled: () => settledOf(record),
        release: () => {
          if (releasing === null) {
            releasing = finish().then(Object.freeze, () => Object.freeze({ released: false, quarantined: Object.freeze({ family: record.name, retained: RETAINED_STORAGE, because: RELEASE_FAILED }) }));
          }
          return releasing;
        },
      });
    }

    try {
      try {
        unsubscribe = cancel.subscribe(() => {
          cancelSeen = true;
          revoke(records);
          wake();
        });
      } catch (failure) {
        status = 'failed';
        error = failure;
      }
      if (status === 'ok' && typeof unsubscribe !== 'function') {
        // The listener cannot be taken off again: reported as left behind, and nothing is opened under a signal that leaks.
        leaks.push({ family: null, code: CODES.CANCEL_UNSUBSCRIBE_FAILED });
        status = 'failed';
        error = makeError(CODES.CANCEL_UNSUBSCRIBE_FAILED, 'The cancel subscription answered no way to end it; nothing was opened.');
      }
      if (status === 'ok') await openAndUse();
    } catch (failure) {
      status = 'failed';
      error = failure;
    } finally {
      // Neither wait can reject: the runner's promise never does.
      await Promise.all(revoking);
      await teardown(closeSteps());
    }

    // The first fault wins (session-fault.js): over a later cancel, and over leaks and release failures found as the sessions
    // closed, which stay reported in their lists. A use that failed on its own before any fault keeps its failure.
    const first = fault.fault();
    if (first !== null && (status === 'ok' || error === first)) return answer('failed', undefined, first);
    if (cancelSeen) return answer('cancelled', undefined, cancelledError());
    if (status === 'ok' && leaks.length) {
      status = 'failed';
      error = makeError(CODES.LEAKED, `Work of this operation was still under way when its sessions closed (${leaks.map((leak) => leak.code).join(', ')}).`);
    }
    if (status === 'ok' && releaseFailures.length) {
      status = 'failed';
      error = makeError(CODES.RELEASE_FAILED, `The storage of ${releaseFailures.map((failure) => `'${failure.family}'`).join(', ')} could not be released.`);
    }
    return answer(status, value, error);
  }

  return Object.freeze({ run, fault: fault.fault, refuse: fault.stop });
}

module.exports = { createSessionRoot, admitDeclaration, SESSION_ROOT_CODES: CODES };
