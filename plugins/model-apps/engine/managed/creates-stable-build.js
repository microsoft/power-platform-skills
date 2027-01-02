'use strict';
// The build's side of stable create identities (`createIdentity: "stable-v1"`) for the two kinds this release routes through the
// composite create port: declared views and declared charts. Loaded only when a spec sets the field (sdk-build.js requires its Node
// binding, scripts/host/creates-stable-build.js, lazily), so a spec without it loads nothing of this and sends the requests it always sent.
//
// What it hands the build, for the declared view and chart call sites only:
//   port           the create port: a declared view or chart create (creates-catalog.js) is sent with its derived id through the
//                  composite port; every other request goes to the build's own port unchanged.
//   managed        what the view and chart planners read (reconcile-common.js lookupBinding):
//                    lookup   the committed binding of a protected key, and nothing else. Before it answers, the workspace's copy
//                             at the key's id must be fresh or clean (creates-local.js assertCleanContinuation): a copy with an edit
//                             the server has not seen stops the item before anything fetches over it, reapplies or pushes it;
//                    observe  for a key with no binding: the row at the key's stable id (a pending attempt's root, else the derived
//                             id), or null when the service says it does not exist. An OBSERVATION, never a binding: the planner
//                             reads that row as unbound, so changing it needs the adoption approval and binding an equal row needs
//                             it too (see below).
//   settle         with a store: one declared view or chart, through the managed settlement (managed-feature-contract.js
//                  runManagedFeature) - see SETTLEMENT below.
//   recoverUndeclared  with a store: the pending view and chart attempts whose declaration the spec no longer carries, recovered
//                  against the expectation each recorded (see SETTLEMENT); the build runs it before its views.
//   recordBinding  the settlement's binding hook (reconcile-common.js createFeatureSettlement). With a store, the binding was
//                  committed by `settle`, so this only accepts the binding the store already holds.
//   protects       whether (kind, key) is one of the protected creates.
//
// WHY THE LOOKUP IS BY ID. A create whose answer was lost made the row at the derived id. A rerun - from the same workspace or a
// fresh one - reads that id first and finds the row, so it never creates a second one. A row with the declared name at any other id
// is a namesake: the planner's name lookup finds it, and the existing adoption approval decides, never a create.
//
// WHY AN OBSERVATION IS NOT A BINDING. Nothing about a row at the derived id proves that this build made it or that the maker
// agreed to manage it: an earlier run whose answer was lost, another workspace, or anyone who created a row with that id. So it is
// bound only on a create this store saw acknowledged, or with the typed adoption approval (`--authorize adopt:view:key:<key>`,
// `adopt:chart:<key>`), or a pinned id. An equal row with neither is left unbound and nothing is written (the build warns with the
// approval that binds it: sdk-build.js warnUnadopted); a row that differs is
// refused as unbound (`view-adoption-not-authorized` / `chart-adoption-not-authorized`).
//
// SETTLEMENT (with a store). Each declared view or chart is one managed group, settled by runManagedFeature in this order:
//   preflight   the workspace copy at the key's id must be fresh or clean, on every path, recoveries included;
//   resolve     plan the view or chart as before (the planner reads; nothing is written);
//   plan        a refusal, an unknown, or nothing to send or bind settles as before, outside the store. A create, an update or a
//               bind becomes an attempt whose COMPLETE expectation is written before anything is sent: the full projection the
//               row must hold afterwards (sentProjectionSha256), the hash of the parts the change keeps as they are
//               (preservationSha256), the committed proof it was planned on, the declaration hash and the table publication;
//   apply       sends the change once, through the store's send observer when the build installed one. A create is
//               pinned at the transport (publication-barrier.js pinCreate): the build serialises the body the local draft it
//               made must produce, and the actual POST at that id is refused unsent (create-local-draft-changed) unless it
//               is exactly that body - another local process editing the draft before the push cannot change what is sent.
//               The build never removes a local draft: one a lost or refused create leaves stays (create-local-draft-kept),
//               its attempt stays pending, and the next build stops at it until the maker removes or refreshes it;
//   prove       a fresh read must hold exactly the expected projection; the saved layer is read with the shared reader
//               (savedquery-published.js), and the group owes its table's publish of exactly that saved layer;
//   membership  the row joins the solution BEFORE the group is committed and the attempt removed, so a run that stops there
//               keeps the attempt, and the next run finishes the membership at the same id;
//   commit      one atomic write; a create no answer acknowledged is bound only with the adoption approval.
// An attempt an earlier run left sending is recovered against the expectation it recorded, before any planning of the current
// spec: continued when its send window proves nothing left, resent as the same create when the row is absent from both layers,
// else proved - never re-baselined from today's declaration. A mismatch stays pending and its table withheld. Once recovered,
// the current spec is planned and settled as usual. An attempt whose declaration was removed is recovered the same way, by its
// recorded expectation alone (recoverUndeclared): proved and committed, or retired when it was only prepared; leaving the
// declaration out never releases its hold.
//
// Without a store (no workspace folder, or a target no store can be kept for) the port and lookup still work by identity alone and
// nothing is persisted: a rerun finds the row by its derived id the same way, and an observed row is unbound the same way.

const { noAmbientScope } = require('../context/run-scope-gates.js');
const { openPins, releasePins, trackPush, fenceLate } = require('./create-pin-scope.js');
const { createStop } = require('../contract/creates-identity.js');
const { assertCleanContinuation, readLocalCreateState } = require('./creates-local.js');
// The declared views' and charts' catalog intents, their families and the completion bound (engine/managed/stable-create-facts.js):
// pure, so the engine reads the same definitions.
const {
  SHIPPED_KINDS, PROOF_SCHEMA, FAMILY, completionBytesFor, stableIntents, viewIntentOf, isNotFound, notFoundCode, committedRecord, tableOf,
} = require('./stable-create-facts.js');
const { intentSha256, normalizeGuid, projectionBaseline, isApproved, approvalIdIn, canonicalJson } = require('../contract/declared-reconcile.js');
const { proverFor } = require('./stable-create-prove.js'); const { familiesOf } = require('../support/sdk-families.js');
const { portsOnUse } = require('../support/required-ports.js'); const { diagnosticText } = require('../contract/token-shapes.js');

// What the stable creates read through the host that makes them (createStableBuild below), each a function:
//   compositePortForSpec, markPreSend  the composite create port and the pre-send certification (creates-port.js);
//   expectedCreateBody                 the create request body a draft makes (create-request-body.js);
//   refusal()                          the refused view create's rules (stable-view-refusal.js), asked for at each use, so the
//                                      Node host loads that module at its first use, never on a healthy create;
//   bindings(), featureContract()      the managed binding store's facts (managed-bindings.js: CODES, rootCreateAcknowledged,
//                                      COMPLETION_MAX_BYTES, attemptProvenUnsent) and runManagedFeature (managed-feature-contract.js).
// Each is taken by the operation that uses it, when it first does (engine/support/required-ports.js portsOnUse): a view id takes only
// compositePortForSpec; a draft's pin takes expectedCreateBody before it reads the draft, outside the try that makes a failure the
// draft's refusal. A host that hands one wrongly is refused by name (PORT_MISSING) there. Each is called as a plain function.
const HOST = Object.freeze({ compositePortForSpec: null, markPreSend: null, expectedCreateBody: null, refusal: null, bindings: null, featureContract: null });
const handOf = (take) => (name, ...args) => take(name)[name](...args);

/**
 * The stable create id the build would look for (and create at) for ONE declared view, or null when the spec does not use stable
 * create identities or the view is not a declared one. Pure: derived through the same composite port the build makes
 * (createCompositePortForSpec, with the same shipped kinds), from a catalog of this view alone. A catalog of the whole spec is
 * not made on purpose: it refuses two keys that derive one id before either id is returned, and verification must report such
 * a pair as two declarations claiming one row - and an unrelated declaration it refuses must not stop this view's proof. Like the
 * build's view adapter, no incarnation is supplied. Throws what the derivation throws (a create-identity stop).
 * @returns {{ key: string, id: string } | null}
 */
function identityOver(take, spec, view) {
  const intent = viewIntentOf(spec, view);
  if (!intent) return null;
  const port = handOf(take)('compositePortForSpec', spec, { intents: [intent], shippedKinds: SHIPPED_KINDS });
  const found = typeof port.identityFor === 'function' ? port.identityFor('view', intent.key) : null;
  const id = found ? normalizeGuid(found.id) : '';
  return id ? { key: intent.key, id } : null;
}

const coded = (code, message, extra) => Object.assign(new Error(message), { code }, extra || {});

/**
 * @param {{ spec: object, sdk: object, store: object|null, barrier?: object|null, basePort: { run: Function }, fallback?: { lookup?: Function, recordApplied?: Function } }} args
 *   sdk       the build's provisioning SDK (listArtifacts, diffArtifact, fetchArtifact and getArtifact are read here);
 *   store     the managed binding store handle (managed-bindings.js openManagedBindings), or null for identity alone;
 *   barrier   the run's publication barrier (publication-barrier.js): an attempt's hold and quarantine, and the route of a committed group's table publish;
 *   basePort  the build's own create port, which every request that is not a protected create goes to;
 *   fallback  the build's own managed-artifacts port, answered for a key that is not protected;
 *   refusedDraft(kind, key)  the way out of a refused create's local draft (build/writer/refused-creates.js), or null; localCopy(kind, id): the file of a local copy, asked for the words of a stop
 * @param {Function|null} [runFeature] engine route only (today's caller passes nothing): the provision base's bound runner, which
 *   settle and recoverUndeclared run every attempt on; with a store it also gets `lane` (engine/managed/stable-create-lane.js), loaded only then.
 * @param {{run: Function}|null} [creationPort] engine route only: its creation port. A create is refused at plan without one (never pushed by the build's own SDK) and is made only on it (answered as `managedPort`, which the build hands the view and chart reconcilers as theirs).
 * @returns {null | { port, managed: { lookup, observe }, settle?, recoverUndeclared?, managedPort?, lane?, recordBinding, protects, identityFor }}
 *   null only when the spec declares no stable view or chart AND the store holds no pending view or chart attempt. Without a
 *   store: an identity-only catalog (port, managed, recordBinding, protects, identityFor), with no `settle` and no
 *   `recoverUndeclared`. With a store: both, so a spec whose last view or chart was removed still gets an adapter whose
 *   `recoverUndeclared` recovers the attempts the store holds.
 */
function stableCreatesOver(take, { spec, sdk, store = null, barrier = null, basePort, fallback = null, refusedDraft = () => null, localCopy = null } = {}, runFeature = null, creationPort = null) {
  const hand = handOf(take);
  const refusal = () => hand('refusal');
  if (!basePort || typeof basePort.run !== 'function') throw new TypeError('createStableCreates: basePort must be a create port');
  const intents = stableIntents(spec);
  // A spec that declares no view or chart any more still recovers the store's pending view and chart attempts
  // (recoverUndeclared): dropping the last declaration must not drop the proof its earlier change owes.
  const owesUndeclared = !!store && store.snapshot().envelope.attempts.some((a) => FAMILY[a.family]);
  if (!intents.length && !owesUndeclared) return null;

  // With a store, the attempt was prepared and marked sending (its expectation written) by runManagedFeature before `apply` ran,
  // so the create is sent only under that attempt, at that root id. Anything else is refused before the send.
  async function onAttempt({ kind, key, id }) {
    if (!store) return;
    const { pending } = store.readGroup(kind, key);
    if (!pending || pending.phase !== 'sending' || normalizeGuid(pending.root.id) !== normalizeGuid(id)) {
      throw createStop('create-completion-required', `${kind} ${key}: the create of ${id} has no attempt recorded as sending, so it is not sent`, { create: { kind, key, id } });
    }
  }

  const composite = hand('compositePortForSpec', spec, { intents, shippedKinds: SHIPPED_KINDS, onAttempt });
  const protects = (kind, key) => typeof composite.protects === 'function' && composite.protects(kind, key) === true;
  // Creates this run saw acknowledged at their stable id (the composite port's 'created'), by `${kind}\0${key}`.
  const acknowledged = new Set();

  // Each create runs in its own pin scope (runCreate): the pins its `materialised` sets belong to it alone and are released when
  // its own run ends - after its push and every retry the push awaits - whatever another create running alongside does. The
  // build runs creates in parallel (the engine's concurrency, and charts through mapLimit), so a pin shared across creates
  // would let one create's end release another's pin while that one's push was still to dispatch.
  // `enter(own, work)` carries the scope (`runScoped`: nothing, `bind` hands it, `fence` ends its late pushes: fenceLate). `run` has no
  // scope to carry: a create's pins reach its callbacks only as `runScoped` hands them, so `run` keeps its export and refuses
  // RUN_SCOPE_MISSING before `execute` runs (its pin scope opened and released unused), as it did on a host with no async context.
  async function runCreate(request, execute, enter, bind, fence = false) {
    const own = openPins();
    const target = !request || !protects(request.kind, request.key) ? basePort : composite;
    let out;
    try {
      out = await enter(own, () => target.run(request, bind(own)));
    } finally {
      if (fence) fenceLate(own, barrier, FAMILY);
      releasePins(own, draftRefusals);
    }
    if (target === composite && out && out.outcome === 'created') acknowledged.add(`${request.kind}\0${request.key}`);
    return out;
  }
  const port = {
    run: (request, execute) => runCreate(request, execute, () => { throw noAmbientScope(); }, () => execute),
    // `run`'s explicit form, nothing ambient: `execute(ids, create)` gets this create's own `materialised` and `push`.
    // A handed `push` kept past its create (its pins released) is refused before `fn` runs: it would send outside the pin it was for.
    // A push admitted while the create was live and still in flight when it ends is fenced (create-pin-scope.js fenceLate): its create is
    // answered unsent from then on, never sent after the pin it was admitted under was released.
    runScoped: (request, execute) => runCreate(request, execute, (own, work) => work(), (own) => (ids) => execute(ids, Object.freeze({ materialised: (a) => materialised(a, own), push: (k, i, fn) => (own.ended ? Promise.reject(coded('RUN_SCOPE_ENDED', `${k} ${i}: the push was not sent: the create it was handed to has ended`)) : trackPush(own, k, i, port.push(k, i, fn, own))) })), true),
    materialised: (args) => materialised(args),
    // The push of a view create an apply witnesses (`witnesses`): `fn(view)` sends through that view of the SDK, scoped as a view refusal
    // witness (managed-feature-contract.js withDashboardReceiptView, kind 'view'), so a service protection 429 to its own pinned create is
    // noted not started on its own window alone. Any other push is `fn()` as it is.
    // `createRun`: the create's own scope on the explicit route (runScoped), which alone decides; without one, `fn()` as it is.
    push: (kind, id, fn, createRun) => {
      const w = witnesses.get(draftKey(kind, id));
      const own = createRun;
      return w && w.bodySha256 && own && own.wants.has(draftKey(kind, id)) ? w.observer.withDashboardReceiptView({ token: w.token, sendEpoch: w.sendEpoch, rootId: id, bodySha256: w.bodySha256 }, fn, 'view') : fn();
    },
    // The draft a proved refused create left at `id` (acceptRefusal), pushed again in place of a new one; null for any other create.
    kept: (kind, id) => (refusedHeld.size ? refusal().keptRefusedDraft(sdk, refusedHeld, kind, id) : null),
  };
  // The view creates an apply witnesses (today's route), by draftKey: { token, sendEpoch, observer }, then the hashes `materialised`
  // pinned; and the refused creates this build accepted to send again, by `${kind}\0${key}`.
  const witnesses = new Map();
  const refusedHeld = new Map();

  const idOfKey = (kind, key) => {
    const g = store ? store.readGroup(kind, key) : { committed: null, pending: null };
    const rec = committedRecord(g.committed, kind, key);
    return { g, rec, id: rec ? normalizeGuid(rec.id) : g.pending ? g.pending.root.id : composite.identityFor(kind, key).id };
  };

  // Whether the build may continue from the workspace copy at `id` (creates-local.js assertCleanContinuation): only a copy that is
  // absent or synced with no edit. A local create no answer acknowledged stops too, whoever's it is: a diff cannot tell the draft
  // this build made from one a maker edited since (a name or a description outside the view's projection included), and the proof
  // would fetch the server's copy over it. The build never removes such a draft itself (keptDraft): it is the maker's to settle.
  // While the store holds this artifact's change pending at that id, the stop tells the order that settles it (pendingAdvice).
  async function assertContinuable(kind, key, id) {
    if (refusedHeld.has(`${kind}\0${key}`)) return;
    const pending = store ? store.readGroup(kind, key).pending : null;
    const atPending = !!pending && normalizeGuid(pending.root.id) === normalizeGuid(id);
    try {
      await assertCleanContinuation(sdk, kind, id, atPending ? { advice: refusedDraft(kind, key) || refusal().pendingAdvice(kind, key, refusedHeld, approvalIdIn(spec, kind, key)) } : { draft: localCopy });
    } catch (err) {
      // The advice is ordered steps whose last one names an approval only if a later build asks for it; the halt's footer reads this
      // flag (sdk-build.js managedStop) to send the maker through the steps instead of offering that approval as an alternative.
      if (atPending && err && typeof err === 'object') err.orderedSteps = true;
      throw err;
    }
  }

  // What ties a create request to the draft this run made, by `${kind}\0${id}`: the publication barrier's pin (pinCreate) of
  // the row's create, holding the request body the SDK serialises from the draft as createArtifact answered it. Set by
  // `materialised` before the push into the pin scope of the create that made the draft (runCreate), and released by that
  // create's `port.runScoped` once it has run; `draftRefusals` records why a create was not sent (the pin refused it, or it could not
  // be pinned), for `apply` to report as `create-local-draft-changed`. A create's release never touches another's entries.
  // Per create, handed to its `execute` (runScoped), which the reconcilers run on the shared SDK. It is read by the reconcilers'
  // callbacks, never by a transport.
  const draftRefusals = new Map();
  const draftKey = (kind, id) => `${kind}\0${normalizeGuid(id) || String(id)}`;

  // Called by the view and chart reconcilers between `createArtifact` and the push. Two checks, the second the one that holds:
  //   1. the workspace must hold exactly the draft the SDK answered (an early refusal of an edit already made);
  //   2. the create request itself is pinned to that draft, at the transport: the body the SDK would send for the draft as
  //      createArtifact answered it (expectedCreateBody) is what the push's POST must carry, field for field, the name included.
  //      The workspace is a file a second local process can write at any moment (the build's lease does not exclude another
  //      SDK), so no read of it before the push can show what the push will read; the barrier compares the request the push
  //      actually dispatches (publication-barrier.js pinCreate) and refuses anything else before it reaches the transport.
  // A draft that cannot be pinned - no gated transport, no SDK connection to serialise with, a serialisation that does not
  // answer exactly one create of this row - is refused the same way: the build never sends a draft it cannot show is its own.
  // A throw from here is a local refusal (reconcile-common.js createThroughPort); `apply` reports it as create-local-draft-changed.
  async function materialised({ kind, id, artifact }, createRun) {
    // Without a store there is no managed attempt to tie the create to, and the request vectors stay as they were.
    if (!store || !FAMILY[kind]) return;
    const { expectedCreateBody } = take('expectedCreateBody');
    const k = draftKey(kind, id);
    const refuse = (why) => {
      const err = coded('create-local-draft-changed', `${kind} ${id}: ${why}, so it was not sent; the local copy was kept as it is`);
      draftRefusals.set(k, err);
      throw err;
    };
    const local = await readLocalCreateState(sdk, kind, id);
    if (local.state !== 'pending' || intentSha256(local.draft) !== intentSha256(artifact)) refuse('the local draft is not the one this build just made');
    if (!barrier || typeof barrier.pinCreate !== 'function' || typeof barrier.gatesTransport !== 'function' || !barrier.gatesTransport()) {
      refuse('the create request cannot be tied to the draft this build made (no transport is checked by the publication barrier)');
    }
    let expected;
    try {
      expected = await expectedCreateBody(sdk, { kind, collection: FAMILY[kind].collection, idField: FAMILY[kind].idField, load: 'create' }, id, artifact);
    } catch (err) {
      refuse(`the create request the draft makes could not be worked out (${diagnosticText((err && err.message) || err).slice(0, 200)})`);
    }
    if ([...refusedHeld.values()].some((h) => h.viewId === normalizeGuid(id) && h.bodySha256 !== intentSha256(expected))) refuse('the create request is not the one an earlier build prepared');
    // The pin belongs to the create running this push (the scope port.runScoped hands). Outside one there is no lifetime to tie it to, and a
    // pin nobody releases would hold the row for the rest of the run, so the draft is refused instead.
    const own = createRun;
    if (!own) refuse('the create request cannot be tied to the draft this build made (it is not pushed under the build\'s create port)');
    if (own.ended) refuse('the create request cannot be tied to the draft this build made (its create ended before its draft was pinned)');
    const want = canonicalJson(expected);
    // One pin per draft of a create. A reconciler may materialise the same draft again before its push; pinning it again
    // would replace the first pin in `own.pins` without releasing it, and that orphaned pin would answer 409 to every later
    // create of the row for the rest of the run. So the same body again keeps the pin it has, and another body is refused
    // (the first pin stays, and the create's end releases it). Nothing is awaited from this read to the set below.
    const had = own.wants.get(k);
    if (had === want) return;
    if (had !== undefined) refuse('the create request cannot be tied to the draft this build made (it was materialised again in its create with another body than the one already pinned)');
    own.pins.set(k, barrier.pinCreate({ collection: FAMILY[kind].collection, idField: FAMILY[kind].idField, id, matches: (body) => canonicalJson(body) === want }));
    own.wants.set(k, want);
    // The hashes of this very draft and of the body pinned for it, captured here for the apply that witnesses the create, never a later read.
    if (witnesses.has(k)) Object.assign(witnesses.get(k), { draftSha256: intentSha256(local.draft), bodySha256: intentSha256(expected) });
  }

  // A create this run made at the stable `id` and never had acknowledged (a refusal, or an answer that was lost) leaves a local
  // draft. It is never removed here - `deleteArtifact` is not conditional, so whatever check came before it, a draft another
  // process edited in between would be erased with it. Answers the `create-local-draft-kept` finding for the halt when a draft
  // is (or may be) there, null when the workspace holds none.
  // For a view the store proves unsent, and not refused, whose draft nobody changed, the next build takes the draft up (acceptRefusal): the finding says that.
  const neverSent = (kind, key, id, a = kind === 'view' && store && store.readGroup(kind, key).pending) => !!a && !!a.sendWindow && !a.sendWindow.notStarted
    && !draftRefusals.has(draftKey(kind, id)) && hand('bindings').attemptProvenUnsent(a, store.snapshot().envelope.workflowEffects);
  async function keptOwnDraft(kind, key, id, stop = null) {
    const local = await readLocalCreateState(sdk, kind, id).catch(() => null);
    if (local && local.state !== 'pending') return null;
    return refusal().keptDraft(kind, key, id, local && !stop && neverSent(kind, key, id) ? { unsent: true } : stop, approvalIdIn(spec, kind, key));
  }

  // A stop the lookup makes is made while planning, before anything is written or sent: it is certified as such (creates-port.js
  // markPreSend), which is what lets the build report it as the item's refusal.
  async function lookup(kind, key) {
    if (!protects(kind, key)) return fallback && typeof fallback.lookup === 'function' ? fallback.lookup(kind, key) : null;
    const { markPreSend } = take('markPreSend');
    const { rec, id } = idOfKey(kind, key);
    try {
      await assertContinuable(kind, key, id);
    } catch (err) {
      throw markPreSend(err);
    }
    return rec ? { ...rec } : null;
  }

  async function observe(kind, key) {
    if (!protects(kind, key)) return null;
    const { rec, id } = idOfKey(kind, key);
    if (rec || refusedHeld.has(`${kind}\0${key}`)) return null;
    try {
      await familiesOf(sdk).session.fetchArtifact(kind, id);
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
    return id;
  }

  // Synchronous, as the build's settlement calls it (reconcile-common.js createFeatureSettlement).
  function recordBinding(b) {
    if (!b || !protects(b.kind, b.key)) {
      if (fallback && typeof fallback.recordApplied === 'function') fallback.recordApplied(b);
      return;
    }
    if (!store) return;
    // `settle` committed the group (or left it as it was): the binding a result carries is accepted only when it is the one the
    // store holds. Anything else would be a binding no proof, membership or adoption check stood behind.
    const g = store.readGroup(b.kind, b.key);
    const rec = committedRecord(g.committed, b.kind, b.key);
    if (!g.pending && rec && normalizeGuid(rec.id) === normalizeGuid(b.id)) return;
    throw coded('managed-not-settled', `${b.kind} ${b.key}: its binding to ${b.id} was not committed by the managed settlement, so it is not recorded`);
  }

  /**
   * Settle one declared view or chart through runManagedFeature (see SETTLEMENT in the header). The caller hands its own steps:
   *   planOnce()          plan the item (the planner with the workspace-copy refusal), reads only;
   *   applyPlan(plan)     the reconcile helper's apply; answers its result;
   *   onUnsettled(plan, r)  after an apply that did not settle cleanly (the build resets the local copy it did not push);
   *   ensureMember(id, createdNow, membership)  the row's solution membership (an add for a row this run created, else the checked
   *                       add), sent through `membership` when the lifecycle hands one, never the build's own SDK;
   *   halt                the build's halt factory (managedStop);
   *   client              the Dataverse client the layers and the resumed create are read with;
   *   sendObserver        the build's attempt send observer, when one is installed on its transport;
   *   authorizedAdoption  the build's adoption approvals; pinned: the declaration names the row's id.
   * Answers { plan, r, managed }: `managed` is true when this call committed the group (the result's binding is then the store's),
   * false when the plan settled outside the store (a refusal, an unknown, or nothing to send or bind) and `r` is that plan's result.
   */
  async function settle({ kind, key, phase, label, planOnce, applyPlan, onUnsettled, ensureMember, halt, client, sendObserver = null, authorizedAdoption, pinned = false, takeOver = null }) {
    const { runManagedFeature } = hand('featureContract');
    const { CODES } = hand('bindings');
    const fam = FAMILY[kind];
    const table = tableOf(intents, kind, key);
    const scope = { type: 'table', table };
    const adoptionApproved = isApproved(authorizedAdoption, kind, key) || pinned === true;
    let stash = null;
    let applied = null;
    let apply = null;

    const planFor = (source, committed) => {
      stash = null;
      const id = fam.idOf(source);
      const rec = committedRecord(committed, kind, key);
      if (source.refused.length || source.unknown.length || !source.action) { stash = source; return { noop: true }; }
      if (source.action === 'noChange') {
        // Nothing to send: bound only on an approval or a binding (the planner's bindUnchanged), and not again when the store
        // already holds exactly this.
        if (!source.bindUnchanged) { stash = source; return { noop: true }; }
        if (rec && normalizeGuid(rec.id) === normalizeGuid(id) && rec.intentSha256 === source.baseline.intentSha256) { stash = source; return { noop: true }; }
      }
      if (runFeature && source.action === 'create' && typeof (creationPort && (Object.getOwnPropertyDescriptor(creationPort, 'run') || {}).value) !== 'function') throw hand('markPreSend', coded('creation-port-incomplete', `${label}: the build was handed no creation port for this ${kind}, so its create was refused before anything was prepared or sent`));
      // The commit's size is bounded before anything is prepared or sent: a completion larger than one attempt may reserve is
      // refused here, so a key too long for the store never gets a send whose commit cannot be written.
      const { COMPLETION_MAX_BYTES } = hand('bindings');
      const completionBytes = completionBytesFor(kind, key, table, store.snapshot().envelope.appUniqueName, fam.mod.PARTS);
      if (completionBytes > COMPLETION_MAX_BYTES) {
        throw hand('markPreSend', coded(CODES.storeFull, `${label}: the key of this ${kind} is too long to record: committing its change could need up to ${completionBytes} bytes of the binding store, more than the ${COMPLETION_MAX_BYTES} one change may reserve. Shorten its key${kind === 'view' ? ' (views[].key, or the name it defaults from)' : ' (the chart\'s name)'}; nothing was sent`));
      }
      const create = source.action === 'create';
      const rootId = create ? composite.identityFor(kind, key).id : normalizeGuid(id);
      const desired = create ? fam.mod.desiredFull(source.intent, fam.emptyLive()) : source.desired;
      const changed = create ? fam.mod.PARTS : source.changed;
      const kept = {};
      for (const p of fam.mod.PARTS) if (!changed.includes(p)) kept[p] = desired[p] === undefined ? null : desired[p];
      return {
        root: { kind, key, id: rootId },
        expected: {
          proofVersion: 1,
          proofSchema: PROOF_SCHEMA[kind],
          rootId,
          baseProofSha256: committed && committed.proof ? committed.proof.savedSha256 : null,
          sentProjectionSha256: projectionBaseline(desired).intentSha256,
          preservationSha256: intentSha256(kept),
          // A create of a new root records no base; anything else changes (or binds) a row this run read first, and says so,
          // so no answer to it can be taken for a create (noteSaved refuses the flag, rootCreateAcknowledged ignores it) and
          // it is never resumed as a create (resumableCreate).
          baseObservation: create ? null : { rowVersion: null, savedSha256: typeof source.observedSha256 === 'string' ? source.observedSha256 : null },
          children: [],
        },
        declarationSha256: intentSha256(source.intent),
        publication: { scope, state: 'owed' },
        completionBytes,
        source,
      };
    };

    const prove = proverFor({ sdk, store, bindings: () => hand('bindings') }, { kind, key, label, client, scope, takeOver, unsent: () => !!applied && applied.plan.action === 'noChange' });
    const resumeCreate = (o) => refusal().resumeReader({ client, label, fam, code: CODES.completion, coded, notFoundCode })(o);

    const once = () => (runFeature || runManagedFeature)({
      phase, family: kind, key, label, store, barrier: barrier || undefined, knownScopes: [scope],
      ...(sendObserver ? { sendObserver } : {}),
      // A publish of the table that may have been sent (a lost answer, journaled with this group as debt or as a carried
      // group) is settled by the store's read-only confirmation with this client (settleEarlierPublication). It runs after the
      // change is planned and before it is prepared or sent (and before a pending attempt is recovered); a noop plan does not
      // run it. Without a client a feature run has no way to confirm it and only refuses.
      client,
      adoptionApproved, approvalId: () => approvalIdIn(spec, kind, key), ...(takeOver ? { takeOver } : {}),
      halt: (ph, lb, code, { cause } = {}) => halt(ph, lb, code, { cause: refusedHeld.has(`${kind}\0${key}`) ? refusal().heldStop(cause, refusedHeld.get(`${kind}\0${key}`)) : cause,
        findings: (cause && cause.findings) || [] }),
      preflight: async ({ committed, pending, effects }) => {
        const rec = committedRecord(committed, kind, key);
        // An unchanged rerun after this view's create was proved refused by the service protection limits, or never sent (stable-view-refusal.js acceptRefusal).
        if (!rec && pending && (runFeature || sendObserver)) await refusal().acceptRefusal({ committed, pending, effects, store, sdk, kind, key, label, fam, resume: resumeCreate, stop: (m) => coded(CODES.completion, m), into: refusedHeld, approvalId: approvalIdIn(spec, kind, key) });
        await assertContinuable(kind, key, rec ? normalizeGuid(rec.id) : pending ? pending.root.id : composite.identityFor(kind, key).id);
      },
      resolve: async () => ({ source: await planOnce() }),
      plan: ({ resolution, committed }) => (refusedHeld.size ? refusal().heldPlan(refusedHeld, kind, key, label, resolution.source, client, (s) => planFor(s, committed)) : planFor(resolution.source, committed)),
      // The engine's lifecycle seals this apply over the composite create port: the run it pairs with it carries every create, and
      // only that run's answer `created` at the reserved root (`hit`), never the build-wide `acknowledged`, is the apply's evidence.
      ...(runFeature ? { sealApply: (bind) => {
        const seen = {};
        const run = bind({ run: port.runScoped, protects, witnessed: (hashes) => { seen.hashes = hashes; } });
        return (arg, caps) => apply(arg, caps, run, seen);
      } } : {}),
      apply: apply = async ({ token, plan: planned, sendEpoch }, caps, run, seen = null) => {
        const creating = planned.source.action === 'create';
        const id = planned.root.id;
        // A view create this apply sends under the send observer is witnessed (port.push): a service protection refusal of its own send is
        // then noted not started on this attempt's window, and one that refused every send can end in the definite stop below.
        const witness = !runFeature && sendObserver && creating && kind === 'view' ? { token, sendEpoch, observer: sendObserver } : null;
        if (witness) witnesses.set(draftKey(kind, id), witness);
        // A create the barrier refused unsent (its request was not the draft this run made), or one that could not be tied to
        // that draft, stops with create-local-draft-changed: nothing of it reached the transport, so the attempt's send window
        // counts no mutation, and its draft is kept. The halt names it first; the reconciler's own finding follows.
        const changedDraft = () => draftRefusals.get(draftKey(kind, id)) || null;
        const changedFinding = (e) => ({ key: label, code: 'create-local-draft-changed', message: e.message });
        let r, hit = false;
        const creates = run && { run: async (rq, ex) => { const out = await run(rq, ex); hit = hit || (rq.kind === kind && rq.key === key && protects(kind, key) && !!out && out.outcome === 'created' && normalizeGuid(out.id) === normalizeGuid(id)); return out; } };
        try {
          r = await (creates ? applyPlan(planned.source, creates) : applyPlan(planned.source));
        } catch (err) {
          const changed = creating ? changedDraft() : null;
          const kept = creating ? await keptOwnDraft(kind, key, id, changed && { changed }) : null;
          if (changed || kept) {
            const was = Array.isArray(err && err.findings) ? err.findings : [{ key: label, code: (err && err.code) || CODES.notSettled, message: (err && err.message) || String(err), ...(err && err.orderedSteps === true ? { orderedSteps: true } : {}) }];
            const findings = [...(changed ? [changedFinding(changed)] : []), ...was, ...(kept ? [kept] : [])];
            if (changed) throw coded('create-local-draft-changed', findings.map((f) => `${f.code}: ${f.message}`).join('; '), { findings, cause: err });
            throw Object.assign(err instanceof Error ? err : new Error(String(err)), { findings });
          }
          throw err;
        } finally {
          if (witness) witnesses.delete(draftKey(kind, id));
        }
        const created = creating && (runFeature ? hit : acknowledged.has(`${kind}\0${key}`));
        applied = { plan: planned.source, r };
        if (r.refused.length || r.unknown.length) {
          // An acknowledged create is recorded as such before the stop (on the engine route only through the acknowledgement this
          // apply was handed, fenced by its claim: never the store handle), so the next run recovers it as this build's create.
          let kept = null;
          let changed = null;
          let stop = null;
          if (created) { try { if (runFeature) caps && caps.acknowledgeFailedCreate(); else store.noteSaved(token, { acknowledgedRoot: true }); } catch { /* the attempt stays unacknowledged */ } }
          else if (creating) {
            changed = changedDraft();
            // A create every send of which the service protection limits refused, as the store proves it: one definite line, or, when
            // its companion could not be written, the refusal said with the kept draft's remedy (host/stable-view-refusal.js refusedStop).
            stop = changed ? null : refusal().refusedStop({ store, barrier, scope, kind, key, label, id, token, epoch: sendEpoch, r, witness: seen ? seen.hashes : witness, provenUnsent: hand('bindings').attemptProvenUnsent });
            if (stop && stop.definite) throw coded(stop.code, `${stop.code}: ${stop.message}`, { findings: [stop] });
            kept = await keptOwnDraft(kind, key, id, stop || (changed && { changed }));
          }
          // An unsettled create's local copy is its draft, which stays as it is (keptOwnDraft): only an edit's copy is reset.
          if (!creating && typeof onUnsettled === 'function') await onUnsettled(planned.source, r);
          const findings = [...(changed ? [changedFinding(changed)] : []), ...r.refused, ...(stop ? [stop] : refusal().unproved(r.unknown, key, id, !!kept && kept.unsent === true)), ...(kept ? [kept] : [])];
          throw coded((findings[0] && findings[0].code) || CODES.notSettled, findings.map((f) => `${f.code}: ${f.message}`).join('; '), { findings });
        }
        return { created };
      },
      prove,
      // `membership`: on the engine route, the lifecycle's sender over this attempt's own closed window (a recovery opened none, so its membership is the build's own); otherwise today's line and its two arguments.
      ensureMembership: async ({ root, recovering }, membership) => {
        if (stash || !root || !root.id) return;
        if (membership && !recovering) { await ensureMember(normalizeGuid(root.id), !!(applied && applied.plan.action === 'create'), membership); return; }
        await ensureMember(normalizeGuid(root.id), !recovering && !!(applied && applied.plan.action === 'create'));
      },
      resumeCreate,
    });

    let out = await once();
    // A refused create sent again and committed: its companion is retired, and this build checks the copy as any other from here on.
    if (refusedHeld.has(`${kind}\0${key}`)) refusal().retireRefusal(refusedHeld, store, kind, key);
    // A recovered attempt is committed; the current spec is then planned and settled over it.
    if (out.result.recovered) {
      stash = null;
      applied = null;
      out = await once();
    }
    if (out.result.noop) return { plan: stash, r: stash ? await applyPlan(stash) : null, managed: false };
    // The group owes its table's publish: every plain publish of that table now goes through the managed coverage protocol.
    if (barrier && typeof barrier.route === 'function') barrier.route(table, label);
    return { plan: applied.plan, r: applied.r, managed: true };
  }

  /**
   * Recover the store's pending view and chart attempts whose declaration this spec does not carry (removed, renamed, or no longer
   * protected), against the expectation each recorded before its send - today's spec holds nothing for them, so nothing is planned,
   * sent again or re-baselined. Leaving a declaration out never releases its hold. For each such attempt, through runManagedFeature
   * without a send observer or a create resume (so a sent attempt goes straight to its proof):
   *   - one still only prepared (never marked sending) sent nothing: the plan is a no-op, so it is retired and its hold ends;
   *   - one that proves (a fresh read holds exactly its expected projection) joins the solution and is committed: a create no answer
   *     acknowledged only with its adoption approval (`adopt:<family>:<key>`); its table's publish is then owed and routed;
   *   - anything else (a row that differs, a read that fails, an approval not given) stays pending and its table withheld. It is
   *     reported through `warn`, not raised: an artifact the spec no longer declares does not stop the build of the rest.
   * Steps: client (layer and row reads), halt (the build's halt factory, for the message), warn, authorizedAdoption, phase, and
   * ensureMember(kind, id, table) for the row's checked solution membership. Answers the tables whose group it committed. An engine
   * route whose runner is not composed stops the build with its code, never reads as one more artifact left pending.
   */
  async function recoverUndeclared({ phase, client, halt, warn, authorizedAdoption, ensureMember }) {
    if (!store) return [];
    const { runManagedFeature } = hand('featureContract');
    const { CODES } = hand('bindings');
    const recovered = [];
    const attempts = store.snapshot().envelope.attempts.filter((a) => FAMILY[a.family] && !protects(a.family, a.key));
    for (const a of attempts) {
      const kind = a.family;
      const key = a.key;
      const declared = (a.publication && a.publication.scope) || (a.knownScopes || []).find((s) => s && s.type === 'table') || null;
      const table = declared && declared.type === 'table' ? String(declared.table || '') : '';
      const scope = { type: 'table', table };
      const label = `${kind} ${key} (no longer declared)`;
      const stopped = Symbol('stopped');
      try {
        const out = await (runFeature || runManagedFeature)({
          phase, family: kind, key, label, store, barrier: barrier || undefined, knownScopes: table ? [scope] : [], client,
          adoptionApproved: isApproved(authorizedAdoption, kind, key),
          halt: (ph, lb, code, { cause } = {}) => {
            const made = halt(ph, lb, code, { cause, findings: (cause && cause.findings) || [] });
            return Object.assign(made instanceof Error ? made : new Error(`${lb}: ${code}`), { [stopped]: true, recoveryCode: code, recoveryCause: cause });
          },
          preflight: async ({ pending }) => { if (pending) await assertContinuable(kind, key, pending.root.id); },
          resolve: async () => ({ source: null }),
          // Nothing is planned for an undeclared key: a prepared attempt is retired, a sent one is proved (never resent).
          plan: () => ({ noop: true }),
          apply: async () => { throw coded(CODES.notSettled, `${label}: nothing is sent for an artifact the spec does not declare`); },
          prove: proverFor({ sdk, store, bindings: () => hand('bindings') }, { kind, key, label, client, scope }),
          ensureMembership: async ({ root, recovering }) => {
            if (recovering && root && root.id) await ensureMember(kind, normalizeGuid(root.id), table);
          },
        });
        if (out && out.result && out.result.committed && table) {
          if (barrier && typeof barrier.route === 'function') barrier.route(table, label);
          if (!recovered.includes(table)) recovered.push(table);
        }
      } catch (err) {
        if (!err || !err[stopped] || (runFeature && err.recoveryCode === 'not-composed')) throw err;
        const cause = err.recoveryCause;
        const why = diagnosticText((cause && cause.message) || err.recoveryCode || err.message).replace(/\s+/g, ' ').slice(0, 400);
        if (typeof warn === 'function') warn(`${label}: ${err.recoveryCode} \u2014 ${why}. Its earlier change stays pending and table ${table || '(unknown)'} stays unpublished; restore its declaration and build again (or give the adoption approval it names).`);
      }
    }
    return recovered;
  }

  return {
    port,
    requestOf: (kind, id, draft) => take('expectedCreateBody').expectedCreateBody(sdk, { kind, collection: FAMILY[kind].collection, idField: FAMILY[kind].idField, load: 'create' }, id, draft), // what the local copy `draft` of a view or chart would send (build/writer/sent-creates.js)
    managed: { lookup, observe },
    ...(store ? { settle, recoverUndeclared } : {}),
    ...(runFeature ? { managedPort: Object.freeze({ creates: creationPort }), ...(store ? { lane: require('./stable-create-lane.js').createStableCreateLane() } : {}) } : {}),
    recordBinding,
    protects,
    identityFor: (kind, key) => (protects(kind, key) ? composite.identityFor(kind, key) : null),
  };
}

/**
 * The stable creates over `host` (HOST above): createStableCreates and stableViewIdentityFor, as the build and verify call them.
 * Nothing is taken here; the host is taken at the first use of one of its members.
 */
function createStableBuild(host) {
  const take = portsOnUse('createStableBuild', host, HOST);
  function createStableCreates(args = undefined, runFeature = null, creationPort = null) { return stableCreatesOver(take, args, runFeature, creationPort); }
  function stableViewIdentityFor(spec, view) { return identityOver(take, spec, view); }
  return { createStableCreates, stableViewIdentityFor };
}

module.exports = { createStableBuild, stableIntents, SHIPPED_KINDS, PROOF_SCHEMA };
