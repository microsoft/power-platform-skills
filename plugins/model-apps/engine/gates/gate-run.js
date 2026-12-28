'use strict';
// The per-run object of the explicit write gates: the scopes a run opens, the connections its clients are made with,
// and the check each physical handoff passes. It stands beside the ambient gates (host/configuration-transport.js,
// host/workflow-effect-context.js), which the build and verify still use. The download's theme capture constructs one
// (engine/gates/theme-read-session.js); the operation `run` the engine will grow takes this object over.
//
// The shape (engine/context/scope-lineage.js has the handle, lineage and ticket it is built on):
//   const run = createGateRun();
//   const connection = run.connection('dataverse');                  // one per client role
//   const request = connection.fence(socket);                        // innermost: under every socket wrapper
//   const client = createHttpClient(orgUrl, { ...host, request, ...connection.decisions({ workflowEffectGate }) });
//   const root = run.views({ clients: { dataverse: client }, derive: (c) => ({ sdk: sdkOver(c.dataverse) }) });
//   // or, over one SDK made before the run's scopes: derive: (c, bind) => ({ sdk: sdk.withTransport((t) => bind(t, 'dataverse')) })
//   await root.withScope(run.configurationWrite(), async (child) => writeConfiguration(child.sdk));
// A child is derived from the view it was opened from; it carries the same clients (bound to its lineage) and the views
// `derive` builds over them, and `withScope` to open a scope beneath it. It carries nothing else: no raw sender, no stamp,
// no way to wrap a client of the caller's choosing. When the function a scope was opened for settles, the scope closes:
// its views send nothing new and requests of it that have not left yet are not handed off.
//
// What a connection's client is given, and what its fence then holds every handoff to:
//   - the CLAIM (engine/gates/claim.js): a call's view mints it when it stamps the call's ticket, before anything of the
//     caller's is read (its options, the URL, the body's serializer, a policy), and a call of a method that may publish
//     reserves its lineage's publish permit for it then; it lapses when its call settles, its scope closes or its attempt
//     ends. The admission refuses a ticket that carries none;
//   - the ADMISSION (`admitScope`) spends the request's ticket (it must be this run's, for this role, unspent and open),
//     reads the caller's headers ONCE into a frozen canonical snapshot (one entry per name, whatever its spelling, a name
//     spelled twice with different values - a list and a value that prints alike included - refused unsent) that it answers
//     the client - the client builds every send of the request from it and never reads the caller's headers again - and
//     keeps what the request was admitted as: its connection, the run's attempt, its method and URL, its body (bytes copied -
//     the client hands on a view of the caller's own buffer), its headers, its If-Match, If-None-Match and Content-Type
//     included, and the mode the client sends it in (`binary`, its bytes mode, which the derived headers follow);
//   - the universal workflow screen: every client of a run is given a workflow effect gate (one over a store that holds
//     no effect, for a client that sends none), so a write of a workflow row is screened on every client, and a request
//     its client did not screen is not handed off;
//   - the FENCE hands a request on only when its own connection admitted its ticket in the current attempt, its lineage is
//     open, its call unsettled, it is not handed already (nor a second send of one sent once), it was screened and is still
//     what was admitted, and the workflow gate, asked again, lets it leave. Nothing is awaited between those checks and the
//     handoff, so a retry, a 401 re-send or a held batch is judged as it leaves. What leaves is built from the admission's
//     own facts (request-snapshot.js headersChange), and no callback is handed it (see `handoff`, and `commit` in
//     engine/gates/final-leave.js).
// A mark or an answer note that fails is kept by the request's lineage (and every lineage above it): the scope settles
// with that failure even when its function swallowed it, and `failure()` answers the run's first. A reply that is not
// for the record's current dispatch, or a 412 that arrives in a later attempt, changes nothing: it is kept as evidence
// (`lateEvidence()`), because it would otherwise settle a dispatch it was not sent for, or call unsent a write a newer
// attempt may depend on. An answer for a marked workflow effect whose request never reached the socket is noted as lost
// (unconfirmed), never as the service's, and kept as a fact of its own (`notHandedOff()`); every answer keeps its three
// facts apart (`effectAnswers()`: handed off, accepted by the port, dispatched - engine/gates/effect-handle.js).
// Revocation (`cancel`, a scope's close), draining (`drain`) and the end of a window (`openWindow().end()`) are three
// things: revocation stops what has not left, draining waits for what has, and a window only stops counting.
//
// The theme read facet (`themeRead(descriptor)`) is wired in by engine/gates/theme-facets.js, the managed create set facet
// and the create run handle by engine/gates/create-facets.js, and the dashboard create receipt, the publish permit and the
// attempt windows by engine/gates/dispatch-facets.js, which the fence hands each request to after its own last check (see
// the head of each).
//
// The run builds no SDK and no client: the composer hands it the clients and the view-deriving function (nothing above context).

const { scopeOf, transferRequestScope } = require('../context/request-scope.js');
const { CONFIGURATION_WRITE, configurationSendOnce } = require('../context/configuration-scope.js');
const { openWorkflowEffect, workflowEffectOf } = require('../context/workflow-effect-gate.js');
const L = require('../context/scope-lineage.js');
const { createThemeFacets } = require('./theme-facets.js');
const { createCreateFacets } = require('./create-facets.js');
const { createDispatchFacets } = require('./dispatch-facets.js');
const { createFinalLeave, decisionSigning, issuanceOf } = require('./final-leave.js');
const { createCallClaims } = require('./claim.js');
const { createEffectHandles, attemptReply } = require('./effect-handle.js');
const { readOnce, canonicalHeaders, normalizedHeaders, admittedHeaders, bodySnapshot, ownedBody, headerCopy, portCallOf } = require('./request-snapshot.js');

// The view methods whose request may be a publish (publish-request.js classify: a POST): a call of any other is known not to
// publish before anything of the caller's is read, so its claim reserves no permit.
const MAY_PUBLISH = new Set(['post', 'postRaw']);

const refused = (message) => Object.assign(new Error(message), { code: L.SCOPE_REFUSED });
const handoffRefused = (why) => refused(`a request was not handed off: ${why}`);
const sendRefused = (why) => refused(`a request was not sent: ${why}`);

/**
 * @param managedCreate the managed create set's content kit (engine/gates/managed-create-set.js checkCreateKit), or null:
 *   a run without it opens no create set.
 * @param dispatch the dispatch kit (engine/gates/dispatch-facets.js checkDispatchKit), or null: a run without it opens no
 *   attempt window and no dashboard create receipt.
 * @param issue a run transport's gate issuer (run-transport.js `claimGateIssuer()`), or null: with it, each connection is issued
 *   for that transport, whose sessions take only a connection issued so (transport/gate-binding.js).
 * @param onRefused told the error of each call a view refuses, in any scope, a theme read scope's too (gates/session-fault.js), or null.
 * @returns the run: `configurationWrite()`, `workflowEffect(record)`, `themeRead(descriptor)`, `managedCreateSet(set)` and
 * `createRun()` mint its handles; `bindManagedCreateStore(store)`, `managedCreateBoundTo(store)`,
 * `runManagedCreateSet(from, set, fn)`, `bindPinBarrier(barrier)`, `materialisedHook(deps)` and `draftRefusals()` serve those two facets;
 * `openAttemptWindow(store, token, epoch)`, `runDashboardReceipt(from, receipt, fn)`, `runPublishPermit(from, permit, fn)`
 * and `bindPublicationBarrier(barrier)` the dispatch facets;
 * `connection(role)` the connection its client of `role` is made with (`fence(socket)`, `decisions({ workflowEffectGate,
 * sendOnce, themeReads })`);
 * `views({clients, derive})` its root view; `newAttempt()` ends the admissions of the attempt before; `cancel()` closes
 * every scope it opened; `pending(of?)` and `drain(of?)` count and wait for the requests its views handed to a client
 * (all, a facet's, or a view's and its scopes'); `openWindow()` counts the mutations handed off while it is open;
 * `failure()`, `lateEvidence()`, `effectAnswers()` and `notHandedOff()` read what it kept.
 * `pending`, a second argument only the write root gives (never an option, so a read root inherits none), is its slot for the
 * identity of the send leaving (final-leave.js `heldLeave`).
 */
function createGateRun({ managedCreate = null, dispatch = null, issue = null, onRefused = null, typedRefusals = false } = {}, pending = null) {
  if (issue !== null && typeof issue !== 'function') throw new TypeError('createGateRun: issue is a run transport\'s gate issuer');
  // Every call or scope this run refuses, in any scope, is told to the session's fault sink before the refusal is handed back.
  const told = (error) => { if (onRefused) onRefused(error); return error; };
  // The run's identity: compared, never handed out, so only this closure mints its handles and recognizes its tickets.
  const owner = Object.freeze({});
  const root = L.rootLineage(owner);
  // ticket -> what it was admitted as. A WeakMap: a ticket is the scope object a request carries, private to the call.
  const admissions = new WeakMap();
  // view -> the lineage it was made in, so `pending(view)` counts that view's scope and every scope opened beneath it.
  const viewLineages = new WeakMap();
  const connections = new Map();
  const inflight = new Set();
  const windows = new Set();
  const late = [];
  const answers = [];
  // The current attempt: an identity, replaced by `newAttempt()`. Handles, child lineages and tickets keep the one they
  // were issued in (engine/context/scope-lineage.js), and an admission the one it was made in.
  let attempt = Object.freeze({});
  const currentAttempt = () => attempt;
  const effectHandle = createEffectHandles({ late: (e) => late.push(e), answers: (e) => answers.push(e), currentAttempt, mark: (e, l) => counts.mark(e, l) });
  const calls = createCallClaims({ currentAttempt });
  const holdsTicket = (ticket) => calls.holds(calls.of(ticket));
  const front = (client) => L.frontClient(client, owner, holdsTicket, told);
  let viewsMade = false;

  // Told by a view when a call's ticket is stamped, before anything of the caller's is read and before the view hands it to
  // its client (so a handoff the client makes in the same turn is already counted): mints the call's claim (claim.js), enters
  // its ingress, and reserves for it the publish permit of its lineage when its method may publish; answers the function the
  // view tells, once, when its call into the client returned - the ingress is left then - with what the client answered.
  // (A create run's own count passes no role: it is not a call, and is claimed nothing.) `finalise`, a door's end
  // (scope-lineage.js bindView), is the run's: told by `closing` when the door's scope closes before its holder ended it.
  const track = (scope, lineage, role, method, finalise = undefined) => {
    const claim = role === undefined ? null : calls.mint(scope, lineage, role);
    if (claim) calls.enter(claim);
    if (claim && MAY_PUBLISH.has(method)) dispatches.reserve(claim, lineage, role);
    let finished;
    const entry = { facets: Object.keys(scope), lineage, finalise, told: false, settled: new Promise((r) => { finished = r; }) };
    inflight.add(entry);
    let over = false;
    const finish = () => {
      if (over) return;
      over = true;
      inflight.delete(entry);
      if (claim) calls.settle(claim);
      const admission = admissions.get(scope);
      if (admission) admission.done = true;
      finished();
    };
    // Registered on the call's own promise, before its caller can await it: once the call has settled, its admission is
    // closed to any later handoff by the time the caller resumes. An answer whose `then` cannot be read or throws, or that
    // is no thenable, settles the call now: nothing of the answer's can keep a claim or a drain open.
    return (sent) => {
      entry.told = true;
      if (claim) calls.depart(claim);
      let then = null;
      try { then = sent !== null && (typeof sent === 'object' || typeof sent === 'function') ? sent.then : null; } catch { then = null; }
      if (typeof then !== 'function') return finish();
      try { Reflect.apply(then, sent, [finish, finish]); } catch { finish(); }
      return undefined;
    };
  };
  // Checked when the run is made (a kit missing a reader is a wiring fault now, not at a set's first request).
  // The count of the bound publication barrier's changes (its holds, blocks, routes and pins), kept by the run: the barrier
  // tells each one (publishScreen().watch, asked when it is bound for the pins; `open` from its 'changing' to its 'changed')
  // and only the gate's code writes or reads it, so no barrier code runs, and nothing re-enters, when a pass compares it.
  // `cell` is the barrier's own cell that a change is under way (barrier-changes.js), read too: a tell can come too late.
  // `bound`/`windows`: the publication barriers bound and attempt windows opened, a decision's own (final-leave.js handedOff).
  const changes = Object.seal({ count: 0, open: false, cell: null, windows: 0, bound: 0 });
  const creates = createCreateFacets({ managedCreate, owner, currentAttempt, viewLineages, effectHandle, handoffRefused, late: (e) => late.push(e), track, changes });
  const themes = createThemeFacets({ owner, admissions, connections, track, currentAttempt, handoffRefused });
  // The final leave (engine/gates/final-leave.js): the run's last checks, the facts held as a request leaves, the gate's
  // callbacks at a handoff, the books and the physical hand-off of a decided request.
  const { changedFact, still, commit, rechecked, heldLeave, counts } = createFinalLeave({ currentAttempt, creates, themes, windows, handoffRefused, changes, pending, typed: typedRefusals });
  // Checked when the run is made too. The facets bind the run's publication barrier for the create pins as well
  // (bindPublicationBarrier), so one barrier screens both.
  const dispatches = createDispatchFacets({ dispatch, owner, currentAttempt, viewLineages, handoffRefused, still, bindPin: creates.methods.bindPinBarrier, pinStop: creates.pinStop, claimLive: calls.holds, changes });
  // Closes `lineage`, then ends every door opened beneath it that its holder left open: its call settles with the scope.
  const closing = (lineage) => {
    L.closeLineage(lineage);
    for (const e of [...inflight]) if (e.finalise && !e.told && L.lineageDescends(e.lineage, lineage)) e.finalise();
  };
  const pendingOf = (of) => {
    const all = [...inflight];
    if (of === undefined) return all;
    if (typeof of === 'string') return all.filter((e) => e.facets.includes(of));
    const lineage = viewLineages.get(of);
    if (!lineage) throw new TypeError('pending: a facet name or a view of this run is required');
    return all.filter((e) => L.lineageDescends(e.lineage, lineage));
  };

  // The facts a request is admitted with (see the head of this module). Answers the caller's headers as the request
  // carries them (canonicalHeaders), which the client sends it with: the caller's object is not read again.
  function admit(conn, scope, facts, carrier) {
    if (!conn.fenced) throw refused('a request was not sent: its client sends through no fence of this run');
    // The attempt the ticket is judged in, kept before anything of the caller's is read (its headers' getters may start
    // a new attempt): the admission belongs to this one, so the fence refuses it once it is over.
    const at = attempt;
    const lineage = L.admitTicket(scope, owner, conn.role, at, carrier);
    // The call's claim, minted when its view stamped the ticket (track): required here, the gated entry, which is never a
    // call's first controlled ingress (only a view stamps a ticket), and admitted only while it holds (its ingress on the
    // stack: a ticket handed on after its call returned, failed or left is refused). What was reserved for it is the call's
    // from its ingress; facts that cannot be read settle the admission (`done`) and let the reservation go.
    const claim = calls.of(scope);
    if (!claim) throw refused('a request was not sent: its call holds no claim of this run');
    if (!calls.admit(claim)) throw refused('a request was not sent: its call no longer holds its claim');
    const admission = {
      conn, attempt: at, lineage, claim, method: '', url: undefined, body: null, headers: null, caller: null,
      screened: false, once: false, own: null, effectToken: null, handed: new WeakSet(), sends: 0, accepted: 0, done: false, binary: false, reply: null,
      // The issuance of the attempt in flight (`noteIssued`: `{ token }`), spent by its hand-off (final-leave.js); `offer`, the logical
      // send's opaque identity, one per admission shared by its every attempt, made only in a run given the write root's slot.
      issued: null, offer: pending === null ? null : Object.freeze(Object.create(null)),
    };
    try {
      const f = facts || {};
      admission.body = bodySnapshot(f.body);
      admission.binary = f.binary === true;
      // A body of bytes is sent in the client's bytes mode and in no other (http-client.js `call`), so bytes shown with a mode
      // that is false or absent are a contradiction, refused here rather than admitted and held to a framing no client sends.
      if (admission.body.kind === 'bytes' && !admission.binary) throw refused('a request was not sent: its body is bytes, and it was not admitted in the bytes mode a body of bytes is sent in');
      const callerHeaders = canonicalHeaders(readOnce(f.headers), sendRefused);
      admission.method = String(f.method || '').toUpperCase();
      // The target as text, owned: what is held at the handoff and what leaves is this string, never the caller's object.
      const target = f.url;
      admission.url = String(target);
      // The request every front its ticket passed through was asked for and checked (scope-lineage.js forwardFrom): an adapter
      // between a front and this client that sends another method or target under the call's ticket is refused here.
      const unchecked = L.uncheckedFact(scope, admission.method, target, admission.url);
      if (unchecked) throw sendRefused(`it is not the request its front checked (${unchecked})`);
      admission.caller = callerHeaders;
      admission.headers = admittedHeaders(callerHeaders, admission.body, sendRefused);
      dispatches.admitted(admission);
      admissions.set(scope, admission);
      return callerHeaders;
    } catch (e) {
      admission.done = true;
      dispatches.release(admission);
      throw e;
    }
  }

  // THE ONE HAND-OFF SEAM: every request of every connection (a read, a theme page, a create, a dispatch) reaches its socket
  // through here and nowhere else, whichever consumer holds the socket. For a consumer that hands the run its socket
  // (`fence`), in order, nothing awaited from 1 to 5:
  //   1. the fence's checks (checkHandoff): the ticket and its admission, the attempt, the lineage, the call unsettled, not
  //      handed already, screened; the request read once and held to its admitted facts; sent-once; then the workflow
  //      recheck and the create pins (`rechecked`: a pin's 409 is the answer, nothing leaves) and the run's last checks (`still`);
  //   2. the dispatch facets (dispatch-facets.js `send`): permit, receipt, the barrier's screen and trim, their answers, the
  //      final target check and `still`, then their marks - a mark that awaits hands the request back to step 1 (`again`);
  //      a consumer that prepares its own port call runs them inside its decision's leave, after its callbacks (commit);
  //   3. the books (handedOff), committed once, for the request as it leaves and only then;
  //   4. the socket (`fence`), called in the same turn;
  // or, for a consumer that sends through a port of its own (`handoffCheck`), after the fence's checks, a DECISION: the copy
  // to prepare the port call from - the call the gate expects of it made now (request-snapshot.js `portCallOf`) - and the
  // one-use `leave` that runs the physical hand-off over the call the consumer prepared (`commit`).
  // A throw at any step refuses with nothing booked and nothing sent. `carry`: what the dispatch facets already did for this
  // one send when it comes back after a mark that awaited (null on its first pass).
  function handoff(conn, req, carry, sender) {
    const d = checkHandoff(conn, req);
    // A continuation (`carry`: this send handed back after a mark that awaited) is the same physical attempt, held to the
    // issuance it started with, compared by identity: its client may have re-signed the call meanwhile (a retry, with an
    // equal token text), and the continuation must not spend that newer issuance and leave in the retry's place. Refused
    // before the rechecks, any further mark or the books.
    if (carry && carry.issuance !== d.issuance) throw handoffRefused('its client signed the call again while it waited for a mark, and this attempt\'s credential is not the one in force');
    if (!sender.marks) {
      const expected = portCallOf(d.master);
      // Engaged dispatch facets run inside the decision's leave (final-leave.js `commit`, `passed`), after its callbacks;
      // without them, the decision carries what was bound now, and a facet bound before it leaves refuses it (`handedOff`).
      const facets = dispatches.engaged(d.admission) ? dispatches : null;
      if (facets === null) d.screened = { bound: changes.bound, windows: changes.windows };
      return sender.decided(d.out, (prepared, word = null) => (facets !== null ? commit(conn, d, expected, req, prepared, word, sender.send, facets)
        : attemptReply(d.admission, () => commit(conn, d, expected, req, prepared, word, sender.send))));
    }
    const stopped = rechecked(conn, d);
    if (stopped) return sender.answered(stopped);
    still(d.admission);
    // `marked`: the attempt windows that counted it, whose store epochs it is held to with its set's (final-leave.js heldLeave).
    const leave = (o, marked = []) => heldLeave(conn, d, req, o, marked, () => {
      // Called bare, as the client called its socket before the fence: the socket's receiver stays what it was (undefined).
      const go = sender.leave;
      return go(o);
    });
    return dispatches.send(d.admission, d.out, carry, (next) => handoff(conn, req, next, sender), (o, marked) => attemptReply(d.admission, () => leave(o, marked)), d.issuance);
  }

  function checkHandoff(conn, req) {
    const scope = scopeOf(req);
    const lineage = L.ticketLineage(scope, owner);
    const admission = admissions.get(scope);
    if (!admission) throw handoffRefused('its ticket was never admitted');
    if (admission.conn !== conn) throw handoffRefused('it was admitted by another client of the run');
    if (admission.attempt !== attempt) throw counts.mark(handoffRefused('the attempt it was admitted in is over'), admission.lineage);
    if (!L.lineageLive(lineage)) throw counts.mark(handoffRefused('its scope closed before it left'), admission.lineage);
    if (admission.done) throw handoffRefused('its call has already settled');
    if (admission.handed.has(req)) throw handoffRefused('it was already handed off once');
    if (!admission.screened) throw handoffRefused('its client did not screen it');
    // The request is read once, here, and what leaves is that copy (its headers one key per name, canonicalHeaders).
    const notScreened = (why) => handoffRefused(`it is not the request that was screened (${why})`);
    const read = canonicalHeaders(readOnce(req.headers), notScreened);
    const copy = { ...req };
    const normal = normalizedHeaders(read, notScreened);
    const changed = changedFact(admission, copy, read, normal);
    if (changed) throw handoffRefused(`it is not the request that was screened (${changed})`);
    if (admission.once && admission.sends > 0) throw handoffRefused('it is sent once, and it has already left');
    // What leaves (`out`) is made of what was just held to the admission, and handed to no callback; each copy is built of
    // owned facts (the admitted target text, fresh header lists, the body copied again), so none shares anything with another.
    const owned = (frozen) => transferRequestScope(req, { ...copy, url: admission.url, headers: headerCopy(read, frozen), body: ownedBody(admission.body, copy.body) });
    // `master`, which the port call is held to, is handed to nobody: every callback is shown a copy of its own (`fresh()`).
    const out = owned(false);
    const fresh = () => Object.freeze(owned(true));
    // `issuance`: the attempt's credential this check held the request to, which its books must find unspent (final-leave.js).
    return { admission, out, master: fresh(), shown: fresh(), normal, copy: fresh, lineage, used: false, issuance: admission.issued };
  }

  function connection(role) {
    if (typeof role !== 'string' || !role) throw new TypeError('connection: a role is required');
    if (connections.has(role)) throw new Error(`connection: a run has one connection for its ${role} client`);
    const conn = { role, fenced: false, gate: null, themeReads: null };
    connections.set(role, conn);
    const connectionHandle = Object.freeze({
      /**
       * The socket the client of this connection sends through, placed under every other wrapper of it (the publication
       * barrier, the send observer), so the check runs after their rewrites and their last await: nothing is awaited
       * between the check and the handoff to `socket`.
       */
      fence(socket) {
        if (typeof socket !== 'function') throw new TypeError('fence: a socket is required');
        if (conn.fenced) throw new Error('fence: a connection has one fence');
        conn.fenced = true;
        const sender = Object.freeze({ marks: true, answered: (answer) => Promise.resolve(answer), leave: socket });
        return (req) => handoff(conn, req, null, sender);
      },
      /**
       * The fence as a decision, for a sender that prepares its port call itself (run-transport.js `openSession`): `send` is
       * its single-attempt send of a prepared call (legacy-request.js `sendPrepared`), captured here, once. The function
       * answers `{ request, leave }`: the copy to prepare the port call from, and the one-use `leave(prepared, word)` that
       * runs the physical hand-off (`commit`) - the caller's final word `word` ({ asks(facts), holds(prepared) }, or none),
       * the gate's rechecks (a create pin's reply is answered instead, resolved), the last checks, the prepared call compared
       * with the decision's, the books - and then calls `send(prepared)` in the same turn, answering what it answers. It
       * throws a refusal, at either step, with nothing booked. It is the connection's one fence (either this or `fence`).
       */
      handoffCheck(send) {
        if (typeof send !== 'function') throw new TypeError('handoffCheck: a send of a prepared call is required');
        if (conn.fenced) throw new Error('fence: a connection has one fence');
        conn.fenced = true;
        const sender = Object.freeze({
          marks: false,
          send,
          decided: (request, leave) => Object.freeze({ request, leave }),
        });
        return (req) => handoff(conn, req, null, sender);
      },
      role,
      /**
       * The deps the client of this connection is made with: the admission, the send-once rule that reads only the
       * request's scope (plus the composer's own `sendOnce`, for the requests that are sent once whatever their scope),
       * and the workflow effect gate the composer made (kit.createWorkflowEffectGate({ store }), with no ambient
       * fallback) - required: a client of a run is never made without the universal workflow screen. With `themeReads`
       * (true, or `{ makeError(code, message) }` for the failure a read that cannot be placed throws), the client judges
       * theme reads too (the `themeRead` facet; the SDK's Dataverse client, as the ambient guard wraps only that one).
       */
      decisions(asked = {}) {
        const { workflowEffectGate: gate = null, sendOnce = null, themeReads = false } = asked, signing = decisionSigning(asked);
        if (!gate || !['screen', 'recheck', 'effectRecord'].every((f) => typeof gate[f] === 'function')) {
          throw new TypeError('decisions: a workflow effect gate is required (one that screens, screens again at the handoff, and reads an effect record)');
        }
        // Checked before the connection is spent, so a refused call leaves it able to make its one client.
        const judging = themes.judging(role, themeReads);
        if (conn.gate) throw new Error('decisions: a connection makes one client');
        conn.gate = gate;
        if (judging) conn.themeReads = judging;
        return {
          ...themes.hooks(conn),
          admitScope: (scope, facts, carrier) => admit(conn, scope, facts, carrier),
          // The client tells each attempt's bearer here, with the scope of the request it signs, before it signs the attempt with it
          // (send-hooks.js `noteIssued`, told only beside this admission): it is that admission's credential (`issued`), and the fence holds
          // the Authorization that leaves EQUAL to it. Per admission, not per connection: a request held by a wrapper while another of the
          // connection is issued a fresh token keeps its own, and cannot leave with the other's. Each note is an issuance of its own (a fresh
          // record, even for the same token text: a retry re-signs with the token it holds), which a hand-off checks it still holds and
          // spends in the step that books (final-leave.js `handedOff`). A note for a scope this connection did not admit is no one's. The
          // host's own note of the token (the command line's redaction) is a separate one-argument hook; a client that never tells this one
          // sends nothing. With `signing` 'host' (final-leave.js decisionSigning), only a null note issues (issuanceOf).
          noteIssued: (token, scope) => {
            const admission = admissions.get(scope);
            if (admission && admission.conn === conn) admission.issued = issuanceOf(signing, token);
          },
          sendOnce: (method, url, scope) => {
            const once = configurationSendOnce(method, url, scope) === true || !!(scope && scope.readCall && scope.readCall.once === true) || (!!sendOnce && sendOnce(method, url, scope) === true); // readCall: read-calls.js
            const admission = admissions.get(scope);
            if (once && admission) admission.once = true;
            return once;
          },
          workflowEffectGate: {
            screen(facts) {
              const admission = facts ? admissions.get(facts.scope) : undefined;
              const inSet = admission ? creates.screen(admission, facts) : undefined;
              if (inSet !== undefined) return inSet;
              // Screened with the headers it was admitted with (read once, the client's Content-Type included) - the very
              // object the fence holds it to.
              const handle = gate.screen(admission ? { ...facts, headers: admission.headers } : facts);
              if (!admission) return handle;
              admission.screened = true;
              if (!handle) return null;
              const ctx = workflowEffectOf(facts.scope);
              admission.once = true;
              admission.effectToken = ctx && ctx.effect ? ctx.effect.token : null;
              return effectHandle(admission, handle, ctx);
            },
          },
        };
      },
    });
    // Issued through the run transport's issuer when the run was made with one (transport/gate-binding.js): a session of that
    // transport takes only a connection issued so, for its role, once.
    return issue ? issue(connectionHandle, { role, decisions: connectionHandle.decisions, handoffCheck: connectionHandle.handoffCheck, front }) : connectionHandle;
  }

  function viewOf(lineage, clients, derive) {
    const bound = {};
    const onRefusal = (method, url, error) => { counts.mark(error, lineage); themes.refusedAtView(lineage, method, url); told(error); };
    const bindOpts = { track, attempt: currentAttempt, holds: holdsTicket, onRefusal, typed: typedRefusals };
    for (const [role, client] of Object.entries(clients)) bound[role] = L.bindView(client, lineage, role, bindOpts);
    // For a view that is handed the transport it sends through (the SDK's `withTransport(wrap)` calls `wrap` once per piece,
    // with its own adapter over the client, never the client itself): that transport bound to this lineage for `role`. The
    // ticket it stamps is admitted only by the run's client of that role, so a piece that reaches another client - another
    // role's, another run's - is refused there rather than judged by a scope it was not given.
    const bind = (transport, role) => {
      if (!Object.prototype.hasOwnProperty.call(clients, role)) throw new TypeError(`a view was not made: the run has no client of role ${String(role)}`);
      // A plain copy, not the frozen view: the SDK puts its lifetime guard (a Proxy) around what `wrap` returns, and a Proxy
      // may not answer its own function for a frozen property. The copy's functions are the view's, bound to this lineage.
      // Its edges name the run's client of `role`, which the SDK's adapter hands each piece to: no other front takes them.
      return { ...L.bindView(transport, lineage, role, { ...bindOpts, receiver: clients[role] }) };
    };
    const derived = derive ? derive(Object.freeze({ ...bound }), bind) : {};
    const view = { ...derived, ...bound };
    themes.decorate(view, lineage);
    creates.decorate(view, lineage);
    view.withScope = (handle, fn) => {
      if (typeof fn !== 'function') throw new TypeError('withScope: a function is required');
      const taken = (() => { try { return L.takeHandle(handle, owner, attempt); } catch (error) { throw told(error); } })();
      const { facet } = taken;
      let { value } = taken;
      if (!L.lineageLive(lineage)) {
        return Promise.reject(told(refused(`a ${facet} scope was not opened: the scope it was opened from is closed`)));
      }
      if (!L.lineageCurrent(lineage, attempt)) {
        return Promise.reject(told(refused(`a ${facet} scope was not opened: the scope it was opened from belongs to an attempt of the run that is over`)));
      }
      if (facet === 'themeRead') {
        const opened = themes.open(lineage, value, clients);
        if (opened.why) return Promise.reject(told(refused(opened.why)));
        value = opened.value;
      }
      const child = L.childLineage(lineage, facet, value, attempt);
      // What the scope's own facet ends with it: a create set closes (its sealed, unanswered sends become unknown facts),
      // a create scope releases its pins. Both after the lineage, so nothing of the scope is handed off meanwhile.
      const close = () => {
        closing(child);
        creates.close(facet, value);
      };
      // The function's own failure is what its caller acts on (its code, its refusal): a clean-up error of the close is
      // attached to it (`closeError`), never thrown in its place. A close failing after a success is the outcome.
      const closeAfter = (failed) => {
        try {
          close();
        } catch (c) {
          if (!failed) throw c;
          const e = failed.e;
          if (e !== null && typeof e === 'object' && Object.isExtensible(e) && !Object.prototype.hasOwnProperty.call(e, 'closeError')) e.closeError = c;
        }
      };
      let out;
      try {
        out = fn(viewOf(child, clients, derive));
      } catch (e) {
        closeAfter({ e });
        throw e;
      }
      // A failure a mark or an answer note of the scope kept is its outcome, whatever its function made of it.
      const kept = (otherwise) => {
        const f = L.lineageFailure(child);
        if (f) throw f.failure;
        return otherwise();
      };
      // The close runs in `finally`, as it always has, so a scope settles in the same turns (a read scope beside other work
      // keeps its place). A scope whose close cannot fail (only a create set's or a create scope's can) takes exactly the
      // chain it always took, so its function's promise is observed once - a read scope's `then` is not read again.
      if (!creates.closeMayFail(facet)) return Promise.resolve(out).finally(close).then((v) => kept(() => v), (e) => kept(() => { throw e; }));
      // Otherwise its function's failure is seen first by a reaction registered before it (reactions run in order).
      const settled = Promise.resolve(out);
      let failed = null;
      settled.then(undefined, (e) => { failed = { e }; });
      return settled.finally(() => closeAfter(failed)).then((v) => kept(() => v), (e) => kept(() => { throw e; }));
    };
    const frozen = Object.freeze(view);
    viewLineages.set(frozen, lineage);
    return frozen;
  }

  return Object.freeze({
    configurationWrite: () => L.mintHandle(owner, 'configurationWrite', CONFIGURATION_WRITE.configurationWrite, attempt),
    workflowEffect: (record) => L.mintHandle(owner, 'workflowEffect', openWorkflowEffect(record), attempt),
    /** A theme operation's scope; `descriptor.appId` is the one app its reads may name (none when it is not a GUID). */
    themeRead: (descriptor) => L.mintHandle(owner, 'themeRead', themes.key(descriptor), attempt),
    /**
     * A logical read call's scope (transport/continuation-chain.js): `token`, a frozen object made for that call alone, is its
     * requests' `readCall` facet - the identity a page chain belongs to. It grants nothing at the gate.
     */
    readCall: (token) => L.mintHandle(owner, 'readCall', token, attempt),
    // The attempt's own scope, an inert facet minted in the run's current attempt: it opens nothing once the run moved on.
    attempt: () => L.mintHandle(owner, 'attempt', true, attempt),
    ...creates.methods,
    ...dispatches.methods,
    connection,
    views({ clients, derive = null } = {}) {
      if (viewsMade) throw new Error('views: a run has one root view');
      if (!clients || typeof clients !== 'object' || Object.keys(clients).length === 0) throw new TypeError('views: the clients are required');
      viewsMade = true;
      return viewOf(root, Object.freeze({ ...clients }), derive);
    },
    /**
     * A new attempt of the run: every request admitted before it is no longer handed off (its re-sends included), and
     * the handles, the scopes beneath the root and the tickets issued before it are refused from now on.
     */
    newAttempt() { attempt = Object.freeze({}); },
    /**
     * Revocation: every scope of the run closes, the root's too - or, with `of` (a view of this run), that view's scope and
     * every scope beneath it, at once. What has already left is not settled by it.
     */
    cancel(of) {
      if (of === undefined) return closing(root);
      const lineage = viewLineages.get(of);
      if (!lineage) throw new TypeError('cancel: a view of this run is required');
      return closing(lineage);
    },
    /**
     * The requests the run's views handed to a client that have not settled: all of them; those of scopes with `of`, a
     * facet name; or those of `of`, a view of this run, and of every scope opened beneath it.
     */
    pending: (of) => pendingOf(of).length,
    /** Settles once every request counted by `pending(of)` has settled. */
    async drain(of) {
      for (let now = pendingOf(of); now.length > 0; now = pendingOf(of)) await Promise.all(now.map((e) => e.settled));
    },
    /**
     * Drains `of`, a view of this run, then closes its scope IN THE SAME TURN as the check that found nothing of it in flight,
     * and answers `snapshot()`, read in that turn too (`drain` alone answers a turn late, so a request queued meanwhile could
     * be admitted, sent and fail after its caller decided). Once sealed, every request of the scope or beneath it is refused
     * unsent; one admitted before (its re-sends and later pages, counted with it) has settled by then.
     */
    async seal(of, snapshot = () => undefined) {
      const lineage = viewLineages.get(of);
      if (!lineage) throw new TypeError('seal: a view of this run is required');
      for (let now = pendingOf(of); now.length > 0; now = pendingOf(of)) await Promise.all(now.map((e) => e.settled));
      closing(lineage);
      return snapshot();
    },
    /** A GET under `scope` a checked transport refused (the view never saw it): noted as a view's own refusal is. */
    refusedRead(scope, url) {
      let lineage;
      try { lineage = L.ticketLineage(scope, owner); } catch { return; }
      themes.refusedAtView(lineage, 'get', url);
    },
    /**
     * The refusal of a call handed `options` at the entry of a client only this run's views send through (the checked GET,
     * read-only-session.js), or null - not told: the client refuses it as any of its refusals, and tells it so. Read before
     * anything of the call's is, so a call with no ticket of this run, or with a borrowed one (scope-lineage.js entryRefusal),
     * runs no policy, URL port or serializer. `layer` is the asking client's identity (scope-lineage.js mintLayer): on null its
     * entry has taken the edge named for it, and hands the carrier on itself (scope-lineage.js forwardFrom).
     */
    entryRefusal(options, layer) {
      const why = L.entryRefusal(options, owner, holdsTicket, layer);
      return why ? refused(why) : null;
    },
    /** `client` behind the same entry check (a theme session's client, engine/gates/theme-read-session.js; scope-lineage.js `frontClient`). */
    front,
    /** A window: it counts the mutations handed off while it is open; `end()` stops it counting, and nothing else. */
    openWindow() {
      const w = { count: 0 };
      windows.add(w);
      return Object.freeze({
        get count() { return w.count; },
        get ended() { return !windows.has(w); },
        end() { windows.delete(w); },
      });
    },
    /** The first failure a mark or an answer note of the run kept, or null. */
    failure() {
      const f = L.lineageFailure(root);
      return f ? f.failure : null;
    },
    /** The replies that were not for the dispatch the record holds, or came in a later attempt: `{ token, status, state }`. */
    lateEvidence: () => late.slice(),
    /** Each answer for a marked workflow effect's current dispatch, with its three facts (effect-handle.js `answers`). */
    effectAnswers: () => answers.slice(),
    /** The marked workflow effects whose request never reached the socket: `{ token, dispatchToken, status, handedOff: false, ... }`. */
    notHandedOff: () => answers.filter((a) => !a.handedOff),
  });
}

module.exports = { createGateRun };
