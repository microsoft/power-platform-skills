'use strict';
// The core of a WRITE operation's composition root: one run transport, one gate run and the connections of the client roles the
// operation names (roles.js), each made with its role's credential audience, methods and send-once rule over the operation's
// own workflow effect store, publication barrier, dispatch kit and managed create kit - and closed again in one order whatever happened.
//
//   made     the run transport is made HERE over the host's http port, and only over a port the host's adapter evidence covers
//            (`evidence.covers(http)`): a write is sent only where each physical attempt's acceptance and delivery, as far as the
//            adapter knows it (flushed, proved unsent, or unknown), are recorded (scripts/host/node-transport.js
//            `evidencedEngineHttp`), each beside the logical send it is one of (`evidence.offers`, bound once to this root).
//            An adapter that does not report, or does not take that binding, is refused for writes
//            (WRITE_EVIDENCE_UNREPORTED); nothing falls back to a send outside the root. The workflow effect store is required
//            (WRITE_STORE_REQUIRED): a write connection is never screened against no effect, as a read session is.
//   sources  each credential audience has its own source, which names the audience it serves (`sources.dataverse`:
//            `{ audience: 'dataverse', getToken(origin, options) }`; `sources.powerapps`: `{ audience: 'powerapps', get(url) }`,
//            the host's Power Apps client, which signs with its own credential). A source in the wrong slot, or one that names
//            no audience, is misbound (WRITE_AUDIENCE_MISBOUND) and refused when the root is made, before anything is sent; a
//            token is never a transport part (the root's source is the only one), and the Dataverse source is asked only for
//            the ONE origin the run is pinned to - any other origin is answered with no token, so nothing is signed for it.
//   connect  `connect(role)`, once per role (WRITE_ROLE_TAKEN): a Dataverse-audience role is a session of the run transport,
//            gated by the run's one connection of that role, its method rule composed before the gate's admission (a method
//            the role does not send spends no ticket) and its send-once rule added to the gate's own. The compat role is the
//            host's Power Apps source (its own credential, never the Dataverse token) behind the role's GET-only rule and host
//            allow-list, checked before the host client is called; with no such client its audience is unserved
//            (WRITE_AUDIENCE_UNSERVED). A role the table does not have is refused (WRITE_ROLE_UNKNOWN).
//   command  `command(view, fn)`: the operation's command in a configuration write scope beneath `view`; its outcome is the
//            command's own failure, or else a failure kept beneath it that no later proof superseded.
//   end      `end(primary)`: one claim, taken by the first call (every caller gets the same end; nothing is spawned or
//            connected after it) -> the spawned work and metadata joined, each failure kept -> every view of the run revoked and
//            every session closed (nothing new is admitted, a retry waiting out its backoff is refused) -> drained until the
//            run has nothing under way (a request held in a mark, a receipt's answer note) and no send is in flight (a send the
//            work left in flight that the close cut with no answer fails the end) -> the storage retired, once. Nothing leaves
//            once the run is revoked: the final leave asks the run's last checks (its scope open) again inside the stores' holds,
//            before the books, so the port itself checks nothing (a check there would follow the books). The primary failure is
//            the outcome's; the clean-up failures (a spawned failure among them, and a failure the run kept that no later proof
//            superseded, read once drained) are attached to it, never replace it, and are the failure only when there was none.
//            A failure with no reason (a rejection with nothing) is still one.
// Its producers are an apply's hosts: scripts/host/build-root.js (a build) and scripts/host/teardown-apply.js (a teardown).

const { createWriteTransport, createTeardownWriteTransport, createBuildWriteTransport } = require('../transport/run-transport.js');
const { createGateRun } = require('./gate-run.js');
const { createDeferredBuildGate, WORKFLOW_CODES } = require('./build-workflow-gate.js');
const { roleOf, rolePolicy, sendOnceOf, compatRead } = require('./roles.js');
const { bindMethod } = require('../ports/shape.js');
const { takeHttp } = require('../ports/http.js');
const { takeUrl } = require('../ports/url.js');

const WRITE_ROOT_CODES = Object.freeze({
  EVIDENCE_UNREPORTED: 'WRITE_EVIDENCE_UNREPORTED',
  STORE_REQUIRED: 'WRITE_STORE_REQUIRED',
  ROLE_UNKNOWN: 'WRITE_ROLE_UNKNOWN',
  ROLE_TAKEN: 'WRITE_ROLE_TAKEN',
  AUDIENCE_UNSERVED: 'WRITE_AUDIENCE_UNSERVED',
  AUDIENCE_MISBOUND: 'WRITE_AUDIENCE_MISBOUND',
  METHOD_REFUSED: 'WRITE_METHOD_REFUSED',
  TARGET_REFUSED: 'WRITE_TARGET_REFUSED',
  CLOSED: 'WRITE_ROOT_CLOSED',
  CLEANUP_FAILED: 'WRITE_CLEANUP_FAILED',
});
const C = WRITE_ROOT_CODES;
const COMPAT_METHODS = Object.freeze(['post', 'patch', 'put', 'delete', 'postRaw', 'patchRaw']);

/**
 * @param {object} parts
 * @param {object} parts.transport   the run transport's parts (run-transport.js `createRunTransport`), its `http` included
 * @param {{ covers(http: object): boolean, attempts(): ReadonlyArray<object>, offers(take: Function): Function }} parts.evidence the
 *   adapter's per-attempt record, and `offers`, keeping once the reader of each attempt's logical send and answering with it (see
 *   `framed` and the binding below)
 * @param {{ snapshot(): object }} parts.effects the operation's workflow effect store
 * @param {object} [parts.dispatch]  the dispatch kit (attempt windows, receipts, permits) the gate run is made with
 * @param {object} [parts.managedCreate] the managed create set's content kit the gate run is made with (gate-run.js)
 * @param {object} [parts.barrier]   the operation's publication barrier
 * @param {{ dataverse: { audience: 'dataverse', getToken: Function }, powerapps?: { audience: 'powerapps', get(url: string): Promise<object> } }} parts.sources
 *   the credential source of each audience (see "sources" above)
 * @param {{ release(): unknown }} [parts.storage] what the operation's workspace holds, retired last
 * @param {Function} [parts.admitSend] each session's send policy (none refuses by default)
 * @param {(error: Error) => void} [parts.onRefused] told each refusal of the gate run
 */
function createWriteRoot(parts) {
  return composeWriteRoot(parts, false);
}

const TEARDOWN_PARTS = Object.freeze(['transport', 'evidence', 'source', 'barrier']);
const TEARDOWN_ROOT_CODES = Object.freeze({ OWNED: 'TEARDOWN_ROOT_OWNED' });

/**
 * The composition root of a teardown's apply (engine/gates/teardown-root.js describes it): ONE owner of ONE Dataverse client
 * over a write root on its own fixed construction path. What is exported is the owner alone - `own(fn)` and `attempts()` -
 * never the write root under it, its `connect`, `views`, `run`, a second role or a permit. Its write root:
 *   - is made over a teardown write transport (run-transport.js createTeardownWriteTransport), whose sessions wait a long
 *     Retry-After out as the command line's client did, where an ordinary write root's would hand the 429 back. That policy is
 *     the transport's, fixed when it is made: no part, option or argument of any caller sets it;
 *   - opens its one Dataverse connection over that transport, which screens it against a workflow effect store the transport
 *     makes for itself, empty (`{ envelope: { workflowEffects: [], attempts: [] } }`, frozen): a teardown is how a maker removes
 *     a workflow whose earlier change is unconfirmed, so its delete of that row is sent, as the command line sends it today -
 *     every other write root is screened against its operation's own store and refuses that row (workflow-effect-gate.js
 *     `refuseUncertain`). No store is handed to it, and none is exported;
 *   - takes exactly its four parts, each an own property read once (TEARDOWN_PARTS; the transport's own members copied once):
 *     any other part - an effect store, a dispatch or create kit, storage, a second source - is a wiring fault, refused, and
 *     nothing on a prototype is read. The source is the Dataverse credential's; a Power Apps source is misbound.
 * @param {{ transport: object, evidence: object, source: { audience: 'dataverse', getToken: Function }, barrier: object }} parts
 * @returns {Readonly<{ own(fn: (arg: { client: object, settle: Function }) => unknown): Promise<object>, attempts(): ReadonlyArray<object> }>}
 */
function createTeardownRoot(parts) {
  if (parts === null || typeof parts !== 'object') throw new TypeError('createTeardownRoot: parts are required');
  const stray = Reflect.ownKeys(parts).find((key) => !TEARDOWN_PARTS.includes(key));
  if (stray !== undefined) throw new TypeError(`createTeardownRoot: a teardown root makes its own ${stray === 'effects' ? 'workflow effect store' : 'parts'}; ${String(stray)} is not one of its parts`);
  const [given, evidence, source, barrier] = TEARDOWN_PARTS.map((key) => (Object.hasOwn(parts, key) ? parts[key] : undefined));
  if (!barrier) throw new TypeError('createTeardownRoot: the teardown\'s publication barrier is required');
  if (given === null || typeof given !== 'object') throw new TypeError('createTeardownRoot: transport is required');
  const transport = Object.assign(Object.create(null), given);
  const makeError = typeof transport.makeError === 'function' ? transport.makeError : null;
  const sources = Object.assign(Object.create(null), { dataverse: source });
  // Its owner is the root's facade, made and frozen inside the composition BEFORE the evidence is bound (composeWriteRoot), as
  // every write root's facade is: an owner that could not be made leaves the evidence unbound.
  return composeWriteRoot(Object.assign(Object.create(null), { transport, evidence, barrier, sources }), true, (root) => {
    let taken = false;
    // A throw of nothing is still the work's failure, kept as an Error whose cause is what was thrown, so the end (which tells a
    // primary failure by `!== null`) never reads it as none. The box is read once; a box that cannot be read is a failure too.
    const primaryOf = (box) => {
      if (box === undefined || box === null) return null;
      let thrown;
      try { thrown = box.thrown; } catch (e) { thrown = e; }
      return thrown || new Error('The teardown failed without giving a reason.', { cause: thrown });
    };
    let claim = null;
    const settle = (box) => {
      if (claim === null) claim = root.end(primaryOf(box));
      return claim;
    };

    async function own(fn) {
      if (typeof fn !== 'function') throw new TypeError('createTeardownRoot: own(fn) takes the teardown as a function');
      if (taken) throw (makeError ? makeError(TEARDOWN_ROOT_CODES.OWNED, 'This teardown root has one owner; nothing was sent.') : new Error('This teardown root has one owner.'));
      taken = true;
      let thrown = null;
      let value;
      try {
        root.connect('dataverse');
        const client = root.views().dataverse;
        value = await fn(Object.freeze({ client, settle }));
      } catch (e) {
        thrown = { thrown: e };
      }
      let outcome;
      try {
        outcome = await settle(thrown === null ? undefined : thrown);
      } catch (e) {
        // The end itself failed (a wiring fault under it): still an answer, failed, the work's own failure kept first.
        const error = e || new Error('The teardown\'s end failed without giving a reason.', { cause: e });
        outcome = Object.freeze({ status: 'failed', error: thrown === null ? error : thrown.thrown, cleanup: Object.freeze([Object.freeze({ step: 'end', error })]) });
      }
      return Object.freeze({ value, failed: thrown !== null, error: thrown === null ? null : thrown.thrown, outcome });
    }

    return Object.freeze({ own, attempts: () => root.attempts() });
  });
}

/**
 * The write root a build runs under: an ordinary write root's parts WITHOUT an effect store, composed over a build write
 * transport (run-transport.js createBuildWriteTransport) whose ONE deferred workflow effect gate (build-workflow-gate.js)
 * screens every Dataverse connection, and the latch of that gate, held by the build's owner beside the root:
 *   - an own `effects` key is refused by its presence, before anything is read: the build's store is latched by its owner once
 *     it is open (`workflow.latch(groups)`), and bound by `workflow.bind()` - never handed in. Nothing on a prototype is read;
 *   - `workflow.mode('off'|'deferred')` is fixed once, before the root's first connection: a later mode is refused, and a
 *     connection made with none sends nothing (the gate refuses every request until it has a mode);
 *   - the facade, `{ root, workflow }`, is made and frozen before the evidence is bound (composeWriteRoot), and the root carries
 *     nothing of the latch: what is handed the root (a producer, a lease) cannot bind or unbind its screen.
 * @param {object} parts createWriteRoot's parts, but `effects`
 * @returns {Readonly<{ root: object, workflow: Readonly<{ mode: Function, latch: Function, bind: () => boolean, state: () => string }> }>}
 */
function createBuildWriteRoot(parts) {
  if (parts === null || typeof parts !== 'object') throw new TypeError('createBuildWriteRoot: parts are required');
  if (Reflect.ownKeys(parts).includes('effects')) throw new TypeError('createBuildWriteRoot: a build write root is screened against the store its owner latches; effects is not one of its parts');
  const given = Object.assign(Object.create(null), parts);
  let deferred = null;
  const deferGate = (makeGate) => {
    deferred = createDeferredBuildGate({ makeGate });
    return deferred.gate;
  };
  let connecting = false;
  return composeWriteRoot(given, deferGate, (root) => {
    const { latch } = deferred;
    const workflow = Object.freeze({
      mode(next) {
        if (connecting) throw Object.assign(new Error('The build\'s workflow mode is fixed before its first connection; nothing was changed.'), { code: WORKFLOW_CODES.modeFixed });
        latch.mode(next);
      },
      latch: (groups) => latch.latch(groups),
      bind: () => latch.bind(),
      state: () => latch.state(),
    });
    const connect = (role) => {
      connecting = true;
      return root.connect(role);
    };
    return Object.freeze({ root: Object.freeze({ ...root, connect }), workflow });
  });
}

// The one implementation of both construction paths. `teardown` is true only for createTeardownRoot's, whose transport is a
// teardown write transport and whose facade (`face`, made from the root before the binding) is its owner alone; it is the
// function a build makes its one deferred gate with for createBuildWriteRoot's (this function is private, so none of its callers
// but that one hands a function), whose transport holds the gate its sessions are screened by and so is handed no store; every
// ordinary write root's is made as before, its facade the root itself.
function composeWriteRoot(parts, teardown, face = (root) => root) {
  const { transport: given, evidence, effects, dispatch, managedCreate, barrier = null, sources = {}, storage = null, admitSend = () => {}, onRefused } = parts;
  const makeError = given.makeError;
  if (typeof makeError !== 'function') throw new TypeError('createWriteRoot: transport.makeError is required');
  const hostHttp = given.http;
  if (!evidence || typeof evidence.covers !== 'function' || typeof evidence.attempts !== 'function' || evidence.covers(hostHttp) !== true) {
    throw makeError(C.EVIDENCE_UNREPORTED, 'This host\'s http adapter does not report each attempt\'s acceptance and delivery; no write is sent through it.');
  }
  // A teardown's transport screens its one connection against a store of its own (createTeardownWriteTransport); every other
  // write operation hands in its own.
  if (!teardown && (!effects || typeof effects.snapshot !== 'function')) throw makeError(C.STORE_REQUIRED, 'A write operation is screened against its own workflow effect store; none was given.');
  if (Object.hasOwn(given, 'getToken')) throw new TypeError('createWriteRoot: the Dataverse credential is sources.dataverse, never a transport part');
  // Each source's audience and method are read once, here: what is asked later is the method read now, on its own source.
  const served = (slot, member) => {
    const source = sources !== null && typeof sources === 'object' && Object.hasOwn(sources, slot) ? sources[slot] : undefined;
    if (source === undefined) return null;
    const fn = source !== null && typeof source === 'object' ? source[member] : undefined;
    if (source === null || typeof source !== 'object' || source.audience !== slot || typeof fn !== 'function') {
      throw makeError(C.AUDIENCE_MISBOUND, `The ${slot} credential source does not name the ${slot} audience; nothing was made and nothing was sent.`);
    }
    return bindMethod(fn, source);
  };
  const dataverse = served('dataverse', 'getToken');
  const compat = served('powerapps', 'get');
  if (dataverse === null) throw makeError(C.AUDIENCE_UNSERVED, 'This host has no Dataverse credential source; nothing was made and nothing was sent.');

  // THE IDENTITY OF EACH LOGICAL SEND, beside the adapter's record of each physical attempt (scripts/host/node-transport.js
  // `evidencedEngineHttp`). The gate run mints one opaque token per admission - one call of a client, whatever attempts it
  // makes (a retry, a 401 re-send) - and its final leave puts it in `pending` for the send alone (final-leave.js `heldLeave`).
  // The slot is the root's own, handed to the gate run positionally, so no option a read root is made with can carry one. The
  // port's send moves it, at entry, into a frame for that exact call (`framed`), and the evidence is given only `take(call)`:
  // the frame's token for the very call the frame was made for, once; null for any other call, a call already taken, or once
  // the frame is gone - never a neighbour's. Covered: each physical send through a Dataverse client this root connected. Not
  // covered: a send through a gate connection's fence (`connection.fence`), which this root never makes, and the compat GET,
  // which no gate admits.
  const pending = Object.seal(Object.assign(Object.create(null), { offer: null }));
  let frame = null;
  const framed = (call, go) => {
    const offer = pending.offer;
    pending.offer = null;
    const prior = frame;
    frame = offer === null ? null : { call, offer };
    try {
      return go();
    } finally {
      frame = prior;
    }
  };
  const take = (call) => {
    if (frame === null || frame.call !== call) return null;
    const { offer } = frame;
    frame = null;
    return offer;
  };

  // The host port is taken ONCE, here, as the port contract takes it (ports/http.js `takeHttp`): its `send` read once wherever
  // it is declared (an own member or a method of a class-backed port's prototype) and bound to the host's port, its declared
  // members copied. A getter of the host's runs now and never again, so no host code runs between the books and the send
  // (engine/tests/hand-off-path.test.js derives the path through this wrapper). The wrapper checks nothing: a check here would
  // follow the books and refuse a request already counted as left. What may not leave once the end began is refused before
  // the books instead - `end` revokes the run's scopes and closes its sessions before it drains, and the final leave asks both
  // again inside the stores' holds (final-leave.js `heldLeave`). Every port call is counted while in flight, once the host's
  // method was entered, so the drain waits for it.
  const takenHttp = takeHttp(hostHttp);
  if (!takenHttp.port) throw new TypeError(`createWriteRoot: transport.http is not an http port (${takenHttp.problems.map((p) => `${p.code} ${p.at}`).join(', ')})`);
  const http = takenHttp.port;
  const own = { ...http };
  const hostSend = own.send;
  // The url port likewise, once, its `parse` bound to the host's port: the transport, every role's target rule and the compat
  // client all use this one capture, never the host's method read again.
  const takenUrl = takeUrl(given.url);
  if (!takenUrl.port || takenUrl.problems.length) throw new TypeError(`createWriteRoot: transport.url is not a url port (${takenUrl.problems.map((p) => `${p.code} ${p.at}`).join(', ')})`);
  const url = takenUrl.port;
  const inFlight = new Set();
  const leaks = [];
  // The host's answer is adopted ONCE, here, into a promise of the root's own, and that one promise is what the gate is handed
  // and what the drain joins. Never the host's promise itself (`Promise.resolve` would hand a native one back as it is): its own
  // `then` could forward the settlement yet return an unrelated value, and a join of that value would wait on the wrong thing.
  // Adopting reads the answer's `then` once; a second read (one to track it, one by the gate) could answer each reader
  // differently, and the gate must settle the effect by the very settlement the drain waited for (effect-handle.js
  // `attemptReply` adopts a reply through to its final settlement).
  const adopted = (value) => new Promise((resolve) => { resolve(value); });
  // How a send settled, read for the sends the end watches (`ending`): 'reply' - an answer, as its consumer reads it; 'not-sent'
  // - proven never to have left; 'unknown' - anything else: no answer, a rejection, an outcome its consumer cannot read (a
  // malformed reply), a reading that throws. A Dataverse send is read by the transport's own reading (run-transport.js
  // `settledOf`), set once the transport is made: the attempt's ONE reading, its port call's, which the session's request reads
  // too - an outcome that answers differently when read again cannot be a reply to one and unknown to the other. A compat GET answers
  // `{ status, headers, body }` (power-apps-service-client.js `get`) and is a reply when its `status` is an own integer, read by
  // descriptor so no getter of the host's runs.
  let settledOf = () => 'unknown';
  const compatSettled = (answer) => {
    const d = answer !== null && typeof answer === 'object' ? Reflect.getOwnPropertyDescriptor(answer, 'status') : undefined;
    return d !== undefined && 'value' in d && Number.isInteger(d.value) ? 'reply' : 'unknown';
  };
  // The sends the end watches: null until `end()` is claimed, then every send in flight at the claim and every one begun after it
  // - by work the operation did not await, or a spawned task still running while the end joins it - so none is lost to a
  // snapshot taken late.
  // `call` is the port call of a Dataverse send (made by the transport's request, legacy-request.js `portCall`), whose method
  // tells a read (GET, HEAD: no effect to be unsure of) from a write; null for the compat client's GET. A read that is not
  // answered settles as 'read', whatever kept its answer: nothing it did needs checking, but what it was for is not done.
  let watched = null;
  const tracked = (sent, call = null) => {
    const reply = adopted(sent);
    let read = call === null;
    try {
      const d = read ? undefined : Reflect.getOwnPropertyDescriptor(call, 'method');
      read = read || (d !== undefined && 'value' in d && (d.value === 'GET' || d.value === 'HEAD'));
    } catch { /* a write */ }
    const readOf = call === null ? compatSettled : (outcome) => settledOf(outcome, call);
    const settled = reply.then((outcome) => {
      try { return readOf(outcome); } catch { return 'unknown'; }
    }, () => 'unknown').then((how) => (read && how !== 'reply' ? 'read' : how));
    inFlight.add(settled);
    if (watched !== null) watched.push(settled);
    settled.then(() => inFlight.delete(settled));
    return reply;
  };
  // `hostSend` is the taken port's send, already bound to the host's port (shape.js `bindMethod`), so the receiver given here is
  // only the taken port it was read from: one invocation of the host's method, on the host's port.
  const port = Object.freeze({ ...own, send: (call) => tracked(framed(call, () => Reflect.apply(hostSend, http, [call])), call) });
  // Asked only for the origin the run is pinned to (set once the transport pinned it): a token for any other origin is none.
  let pinned = null;
  const getToken = (origin, options) => (pinned !== null && origin === pinned ? dataverse(origin, options) : null);
  const transportParts = { ...given, url, getToken };
  const build = typeof teardown === 'function' ? teardown : null;
  const transport = (build !== null ? (p) => createBuildWriteTransport(p, build) : teardown ? createTeardownWriteTransport : createWriteTransport)({ ...transportParts, http: port });
  pinned = transport.origin;
  settledOf = transport.settledOf;
  const issue = transport.claimGateIssuer();
  // Its options hold only what was given here: nothing a prototype carries reaches the gate run as a kit. Only a build's run
  // types its refusals (refusal-count.js): every other root's callers see them as they always did.
  const run = createGateRun(Object.assign(Object.create(null), { issue }, dispatch ? { dispatch } : {}, managedCreate ? { managedCreate } : {}, onRefused ? { onRefused } : {}, build !== null ? { typedRefusals: true } : {}), pending);
  if (barrier) run.bindPublicationBarrier(barrier);
  const connected = new Map();
  const sessions = [];
  const spawned = new Set();
  const spawnFailures = [];
  // `claim` is the end's one promise, taken synchronously by the first `end()`: from then on nothing is spawned or connected,
  // and every caller of `end()` is answered by it - the storage is released by one end only. `ended` is the revocation, set
  // once the spawned work was joined: from then on the compat client refuses too.
  let claim = null;
  let ended = false;
  const refuse = (code) => (message) => makeError(code, message);
  const closedError = () => makeError(C.CLOSED, 'This write operation has ended; nothing was sent.');
  // A failure the end itself words: the host's error when its `makeError` gives one, else a plain Error of the same code and
  // words - a `makeError` that throws or answers nothing must not skip the steps after it or take the primary's place.
  const diagnostic = (code, message) => {
    try {
      const error = makeError(code, message);
      if (error) return error;
    } catch { /* below */ }
    return Object.assign(new Error(message), { code });
  };
  // A rejection or a throw with no reason (`Promise.reject()`, `throw null`, a value that reads false) is still a failure, so it
  // is kept as an Error of the engine's words whose `cause` is the value itself - never as a value a caller reads as "none".
  const reasoned = (value, what) => {
    if (value) return value;
    const message = `${what} failed without giving a reason.`;
    const error = diagnostic(C.CLEANUP_FAILED, message);
    if (error !== null && typeof error === 'object' && Object.isExtensible(error) && !Object.hasOwn(error, 'cause')) {
      Object.defineProperty(error, 'cause', { value, writable: true, configurable: true, enumerable: false });
      return error;
    }
    return new Error(message, { cause: value });
  };

  function compatClient() {
    if (!compat) throw makeError(C.AUDIENCE_UNSERVED, 'This host has no Power Apps credential source; the compat connection is not made, and nothing falls back to the Dataverse credential.');
    const client = {
      get(target) {
        if (ended) return Promise.reject(closedError());
        const facts = typeof target === 'string' ? url.parse(target) : null;
        if (!compatRead(facts)) return Promise.reject(makeError(C.TARGET_REFUSED, 'The compat client sends only its reads on the Power Apps service hosts, over https with no port or credentials; nothing was sent.'));
        return Promise.resolve(tracked(compat(facts.href)));
      },
    };
    for (const name of COMPAT_METHODS) client[name] = () => Promise.reject(makeError(C.METHOD_REFUSED, `The compat client sends GET requests only (${name} was refused); nothing was sent.`));
    return Object.freeze(client);
  }

  function connect(role) {
    if (claim !== null) throw closedError();
    const row = roleOf(role);
    if (!row) throw makeError(C.ROLE_UNKNOWN, `A write operation has no ${String(role)} client; nothing was made.`);
    if (connected.has(role)) throw makeError(C.ROLE_TAKEN, `A write operation has one ${role} client.`);
    if (row.audience === 'powerapps') {
      const client = compatClient();
      connected.set(role, client);
      return client;
    }
    const session = transport.openWriteSession({
      admitSend, report: (entry) => leaks.push(makeError(entry.code || C.CLEANUP_FAILED, `${role} session: ${entry.step} failed`)),
      admitCall: rolePolicy(role, { method: refuse(C.METHOD_REFUSED), target: refuse(C.TARGET_REFUSED) }, url.parse), gate: run.connection(role),
    }, { role, ...(teardown ? {} : { effects }), ...(row.once.length ? { sendOnce: sendOnceOf(role) } : {}) });
    sessions.push(session);
    connected.set(role, session.client);
    return session.client;
  }

  /** The run's root view over every Dataverse-audience client connected so far (the compat client is no view's). */
  function views(derive = null) {
    const clients = {};
    for (const [role, client] of connected) if (roleOf(role).audience === 'dataverse') clients[role] = client;
    return run.views({ clients, derive });
  }

  /** Work the operation started and does not await itself (a metadata read, a spawned task): joined first at the end. */
  function spawn(work) {
    if (claim !== null) throw closedError();
    // Its failure is kept for the end, in the order the work failed: joined work that failed is a failure of the operation,
    // never dropped because nobody awaited it.
    const settled = adopted(work).then(() => {}, (e) => { spawnFailures.push(reasoned(e, 'Work the write operation started')); });
    spawned.add(settled);
    return work;
  }

  /**
   * The command `fn`, run in a configuration write scope opened beneath `view` (a view of this run), as its outcome: when
   * `fn` failed, its own failure - it carries what the command acted on (a kept failure it wrapped, its own refusal); when
   * it did not, a failure kept beneath the scope that no later proof superseded (scope-lineage.js), as the scope answers it.
   */
  async function command(view, fn) {
    let own = null;
    try {
      return await view.withScope(run.configurationWrite(), (v) => Promise.resolve().then(() => fn(v)).catch((e) => { own = { e }; throw e; }));
    } catch (e) {
      throw own ? own.e : e;
    }
  }

  /** The end, claimed by the first call - synchronously, so a second caller (or a racing one) is answered by the same end. */
  function end(primary = null) {
    if (claim === null) {
      watched = [...inFlight];
      claim = Promise.resolve().then(() => ending(primary));
    }
    return claim;
  }

  async function ending(primary) {
    const cleanup = [];
    const step = async (name, fn) => {
      try { await fn(); } catch (e) { cleanup.push(Object.freeze({ step: name, error: reasoned(e, `The write operation's ${name} step`) })); }
    };
    // Registration closed with the claim, so the spawned set is final: each joined, and each failure kept.
    await Promise.all(spawned);
    for (const e of spawnFailures) cleanup.push(Object.freeze({ step: 'spawned', error: e }));
    ended = true;
    await step('revoke', () => { run.cancel(); });
    const closing = sessions.map((s) => s.close());
    // Drained until nothing of the run is under way: the logical calls the run's views handed to a client (a request held
    // in a mark, a receipt's answer note - the run's own `pending`, which the revocation refuses at their next check) and
    // the physical sends the port entered. Each settling may start the other's last step, so both are asked again.
    await step('drain', async () => {
      await Promise.all(closing);
      for (;;) {
        await run.drain();
        if (inFlight.size === 0 && run.pending() === 0) break;
        await Promise.all([...inFlight]);
      }
    });
    // The sends the end watched (`watched`: in flight at the claim, or begun after it). Closing the sessions above cancelled
    // their signal, which a host's port listens to (the Node adapter abandons the request: host/node/http.js), so such a send may
    // be cut. Only a reply leaves it clean. A write with no answer may have been applied, and nobody is left to hear it; a write
    // proven never sent, or a read left unanswered, changed nothing, but the work it was for is not done either - the end is not
    // clean after any of them, and none is ever sent again from here.
    const ends = { unknown: 0, 'not-sent': 0, read: 0, reply: 0 };
    for (let i = 0; i < watched.length; i += 1) ends[await watched[i]] += 1;
    // `maybeApplied` marks the one entry whose writes may have taken effect, so a host's recovery advice can say so without
    // reading these words.
    const told = (n, what, rest, maybeApplied = false) => {
      const words = `${n === 1 ? `a ${what}` : `${n} ${what}s`} ${rest(n === 1)}`;
      cleanup.push(Object.freeze({ step: 'drain', error: diagnostic(C.CLEANUP_FAILED, words), ...(maybeApplied ? { maybeApplied } : {}) }));
    };
    if (ends.unknown > 0) told(ends.unknown, 'write', (one) => `still in flight when the write operation ended had no answer: ${one ? 'it' : 'they'} may have been applied \u2014 check before retrying`, true);
    if (ends['not-sent'] > 0) told(ends['not-sent'], 'write', (one) => `still waiting to be sent when the write operation ended ${one ? 'was' : 'were'} not sent: the work ${one ? 'it was' : 'they were'} for is not done`);
    if (ends.read > 0) told(ends.read, 'read', (one) => `still in flight when the write operation ended had no answer: the work ${one ? 'it was' : 'they were'} for is not done`);
    // A failure the run kept that no later proof superseded - a mark's, or a receipt's answer note that rejected while it was
    // drained above - is the operation's even when nobody awaited it: read once, after the drain joined every writer. It is
    // the outcome when there is no primary, and attached beside a primary that is not it.
    let kept = null;
    await step('run', () => { kept = run.failure(); });
    if (kept !== null && kept !== primary && !cleanup.some((c) => c.error === kept)) cleanup.push(Object.freeze({ step: 'run', error: kept }));
    if (storage) await step('retire', () => storage.release());
    for (const leak of leaks) cleanup.push(Object.freeze({ step: 'leak', error: leak }));
    // A failure is told by its presence (a primary given, a clean-up entry), never by its value.
    const failed = primary !== null || cleanup.length > 0;
    const failure = primary !== null ? primary : (cleanup.length ? cleanup[0].error : null);
    // Attached beside a primary that takes it; a frozen primary, or a proxy whose traps throw, keeps its own shape - the outcome's
    // `cleanup` carries the same list either way, and asking must not turn the end into a throw.
    if (failure !== null && typeof failure === 'object' && cleanup.length) {
      try {
        if (Object.isExtensible(failure) && !Object.hasOwn(failure, 'cleanup')) Object.defineProperty(failure, 'cleanup', { value: Object.freeze(cleanup.slice()), enumerable: false });
      } catch { /* the outcome's cleanup holds it */ }
    }
    return Object.freeze({ status: failed ? 'failed' : 'ok', error: failure, cleanup: Object.freeze(cleanup) });
  }

  const root = face(Object.freeze({ run, connect, views, spawn, command, end, attempts: () => evidence.attempts(), origin: transport.origin }));
  // The evidence takes the root's reader LAST, as the final fallible step of making the root - after the facade above is made and
  // frozen (a teardown root's owner included), with nothing but the return after it: a root refused for any other of its parts
  // (its http or url port, its transport, its dispatch kit or barrier, its facade) leaves the evidence unbound, so a root made
  // over it after, its parts corrected, binds it. The binding is one call, by contract atomic and one-shot: a trusted host adapter registers the reader, acknowledges the
  // registration by answering with that very reader, and refuses any later one, so a second root over the same evidence is
  // refused. The root checks the acknowledgement, not the storage: no binder, a binder whose lookup or call throws, or one that
  // answers anything but the reader it was handed (it did not acknowledge it) is refused; that an acknowledging adapter keeps the
  // reader and refuses a second registration is its own word (scripts/host/node-transport.js keeps it).
  let bound = false;
  try {
    const offersOf = evidence.offers;
    bound = typeof offersOf === 'function' && bindMethod(offersOf, evidence)(take) === take;
  } catch {
    bound = false;
  }
  if (!bound) throw makeError(C.EVIDENCE_UNREPORTED, 'This host\'s http adapter does not name the logical send of each attempt; no write is sent through it.');
  return root;
}

module.exports = { createWriteRoot, createTeardownRoot, createBuildWriteRoot, TEARDOWN_ROOT_CODES, WRITE_ROOT_CODES };
