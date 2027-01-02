'use strict';

// managed-feature-contract.js - the one settlement path of a declared form, dashboard, business rule or process flow.
//
// A managed artifact is a group: a root row plus children (form controls, dashboard tiles, rule slots, process
// stages) whose ids the store binds together. The shipped single-record path (reconcile-common.js
// createFeatureSettlement) records bindings one at a time, so a crash between two records leaves the old root bound
// with only some of its new children - and a crash after the remote write but before any record leaves nothing that
// says what was sent. runManagedFeature closes both:
//   1. register the artifact's scopes and ids with the publication barrier (not a block), and run the feature's
//      preflight - on every path, recovery included;
//   2. resolve and plan; a proved no-op ensures membership and changes nothing else;
//   3. persist an attempt (prepareAttempt, with the original declaration it commits beside the feature's state) and
//      hold its scopes under the attempt's token, then persist the complete expected proof (markSending) BEFORE the
//      one push - a failed store write means the push is not sent; neither write is made over a publish of the group
//      that may have been sent;
//   4. apply the change once, prove it from a fresh read against the stored expected proof (never against today's
//      declaration), require adoption approval for a root whose create was never acknowledged, ensure solution
//      membership, and commit the whole group in one atomic store write;
//   5. release only this attempt's hold.
// A pending attempt found on disk is recovered (recoverManagedAttempt) by its stored expected proof, without sending
// again - except an attempt whose durable send window proves none of its mutations was carried out (sent through a
// send observer, createAttemptSendObserver), which continues under its own token, and a create the feature shows was
// never made (`resumeCreate`), which is sent again under its own token and ids.
// A prepared attempt that never reached markSending, met by a no-op plan, is retired (retireUnsentAttempt).
// A required failure (preflight, resolve, plan, proof, adoption consent, membership, an unsettled dashboard creation
// record) quarantines the artifact's scopes for the rest of the invocation; any other failure keeps the hold. Either
// way the attempt stays on disk, the bindings do not advance, and the build stops with the halt the caller's factory
// makes.
//
// Nothing calls this module until a declared form, dashboard, rule or process flow is wired to it.
//
// What the contract reaches outside its arguments is handed in once, to createManagedFeatureContract (read once, as ports):
//   receiptStore()       a new ambient slot of one send observer's create receipts, as { read(), run(value, fn) }. No host keeps
//                        one: each hands a slot whose read answers undefined and whose run refuses (RUN_SCOPE_MISSING;
//                        engine/context/run-scope-gates.js NO_AMBIENT_SLOT), and its runs carry their receipts on their requests
//                        (dashboardReceiptFacets, withDashboardReceiptView);
//   defaultTransport()   the transport a send observer wraps when it is given none, asked only then;
//   sleep(ms)            the wait between the read-backs of a publish, when its caller hands no `settle.sleep`;
//   newToken()           a publication's dispatch token, when its caller hands no `newToken`;
//   workflowEffect       { withWorkflowEffectView(record, fn) }: the view of one workflow effect a fresh write runs in
//                        (engine/managed/workflow-effect-context.js), the host's own binding of it, which withWorkflowEffect
//                        calls bare (no receiver), as the library always called its own;
//   checkDeclaration(family, key, declaration)   the declaration check, bound to the host's output redaction
//                        (engine/managed/binding-facts.js declarationChecker);
//   answers              the answer rules (engine/managed/dashboard-create-answers.js createDashboardCreateAnswers), made over
//                        the host's hashing, bytes and URL parsing.
// One instance keeps one table of the dispatches a fresh run's one confirmation pass already read (passedOnce): the Node host
// makes one per process, as the table always was.

const { sendWindowOf, commitThenEnd, sendPermitOf, dispatchMark } = require('./managed-send-ports.js');
const { Lifetime, requestFacet, unusable, scopedView } = require('../context/run-scope-gates.js');
const { CODES, classifyPersisted, attemptProvenUnsent, resumableCreate, dashboardCreateResumable, checkCompletionBytes, rootCreateAcknowledged, publicationRemedy, blockedPublication } = require('./binding-facts.js');
const { canonicalJson } = require('../contract/declared-reconcile.js');
const { LAYER_READERS } = require('./layer-readers.js');
const { PUBLISH_ANSWERED, PUBLISH_NOT_REQUESTED, publishAnswerProvesPublication } = require('./publish-answer.js');
const { takePorts, portMissing, PORT_MISSING } = require('../support/required-ports.js');
// Function.prototype.bind read off a literal, as required-ports.js reads it: a hosted realm offers no global Function.
const bind = (() => {}).bind;

const PUBLICATION_UNVERIFIED = 'managed-publication-unverified';
const PUBLICATION_UNCONFIRMED = 'managed-publication-unconfirmed';
// A managed publish whose request named other publish targets than its one scope: refused unsent, debt still owed.
const PUBLICATION_REFUSED = 'managed-publication-refused';
// A group published in the scope whose family has no layer reader (engine/managed/layer-readers.js): the scope is fenced.
const LAYER_READER_MISSING = 'managed-publication-reader-missing';
const CREATION_RECORD_UNSETTLED = 'dashboard-creation-record-unsettled';
// The workflow features' refusal of an edit of an existing workflow while their edit switch is off.
const WORKFLOW_EDIT_REFUSED = 'workflow-edit-refused';
// withWorkflowEffect's refusal of a state change its attempt already found made without sending it (fulfillEffect).
const WORKFLOW_EFFECT_FULFILLED = 'workflow-effect-fulfilled';
// A publication that may have been sent and is not yet proved live (host/managed-bindings.js UNCERTAIN). The instance's passedOnce: per store, the dispatches a fresh run's one confirmation pass already read (view-publication-recovery.js); the run never reads them again.
const UNCERTAIN_PUBLICATION = new Set(['dispatching', 'unconfirmed']);
// What a publish that no read shows is, when the saved layer is still exactly what it shipped. Two causes read alike and
// no read tells them apart, so it stays unconfirmed (fail closed) and only the words name the case. One is a publish that
// did not put the layer live. The other was measured live on a form the build adopted, in an organization with a second
// language (3082) beside its base one (1033): after the publish the saved read (RetrieveUnpublished) and the published
// read answered the SAME @odata.etag, and still read a sub-grid's caption apart in the base language - the build's own
// PATCH had sent `Issues`, the published read showed it, and the saved read showed the other sub-grid's `Inspections`:
//   saved      <cell id="..."><labels><label description="Inspections" languagecode="1033" /><label description="Inspections" languagecode="3082" /></labels><control ... TargetEntityType "...issue" ...
//   published  <cell id="..."><labels><label description="Issues" languagecode="1033" /></labels><control ... TargetEntityType "...issue" ...
// A rewrite of the saved layer with the published text did not change that read. A base-language caption is never set
// aside (engine/managed/formxml-layers.js): it may be a maker's unpublished edit, and a saved read that misreports one caption
// cannot prove what is live either. So the maker is told to compare and, when it matches, to accept the risk; the debt is
// then owed again, and a later publish of it can stop the same way.
const LAYERS_READ_APART = 'its saved layer is still the one the publish shipped, yet the published layer reads differently: either the publish did not put it live, or the platform reads this artifact\'s saved and published layers apart (seen on an adopted form whose sub-grid caption in the base language reads one way saved and another published), and no read can tell which. In the maker, compare what is published with the spec: if it matches, accept the risk with the publication-risk approval this build prints; a later publish of it can stop the same way while its two layers read apart';

// The words a LAYERS_READ_APART stop appends for the reads (`[{ family, key, captionDifferences }]`) whose reader named
// the cells and languages whose captions differ (systemform-published.js readSystemFormLayers), e.g.
//   . managed form "account/main": Caption difference at cell 0f3c... (language 1033). This observation does not show ...
// or '' - always '' when nothing usable can be said. The stop's message, code, remedy and data are built before this
// and never depend on it: a formatter that throws, is missing or answers anything but non-empty text adds nothing.
function captionDifferencesNote(reads, names) {
  try {
    const { formatCaptionDifferences } = require('./caption-diagnostics.js');
    const parts = [];
    for (const r of reads) {
      if (r.captionDifferences === undefined) continue;
      const text = formatCaptionDifferences(r.captionDifferences);
      if (typeof text === 'string' && text && text.length <= 2048) parts.push(`${names([r])}: ${text}`);
    }
    return parts.length ? `. ${parts.join(' ')}` : '';
  } catch {
    return '';
  }
}

// One stop's view of the other forms of its table that hold a cell with the same id as a stopped form
// (engine/managed/form-caption-sharing.js). It is asked only AFTER a stop is decided and its block installed, and what it answers is
// display-only: a non-enumerable note on the error (never its message, code or data) and a second barrier label. The module
// is loaded only when a stopped group is a form, and anything it throws - or a missing module - adds nothing. `note` is the
// last note it observed, so a later throw of the same stop shows it with no second read. One context per presentation, never
// across a send: what it read before a publish is another moment from what a read after it shows.
function captionSharingContext(client, scope) {
  let ctx;
  return {
    async observe(entries, presentation) {
      if (!Array.isArray(entries) || !entries.some((o) => o && o.family === 'form')) return null;
      try {
        if (ctx === undefined) ctx = require('./form-caption-sharing.js').createFormCaptionSharingContext({ client, scope });
        return await ctx.observe(entries, presentation);
      } catch {
        return null;
      }
    },
    get note() {
      try { return ctx ? ctx.note : null; } catch { return null; }
    },
  };
}

// Observe `entries` for the stop being thrown, then attach the note to `error` (when there is one) and add the barrier label.
// The scope's block is already installed by the caller, so a read here that fails or hangs on its own timeout never lets a
// send through, and the stop keeps its message, code and data.
async function explainCaptionSharing(ctx, gate, scope, entries, presentation, error) {
  if (!ctx) return error;
  try {
    const seen = await ctx.observe(entries, presentation);
    if (seen && typeof seen.note === 'string' && seen.note) {
      if (error) attachCaptionSharing(error, seen.note);
      if (typeof seen.label === 'string' && seen.label) gate.blockScope(scope, seen.label);
    }
  } catch {
    // A diagnostic never changes the stop it explains.
  }
  return error;
}

function attachCaptionSharing(error, text) {
  if (typeof text !== 'string' || !text) return error;
  try { require('./form-caption-sharing.js').attachFormCaptionSharing(error, text); } catch { /* the stop stays as it is */ }
  return error;
}

function codedError(code, message, extra) {
  return Object.assign(new Error(message), { code }, extra || {});
}

// A step whose failure means the artifact's saved state is not shown safe: its scopes stay withheld for the run.
const REQUIRED_STEPS = new Set(['preflight', 'resolve', 'plan', 'prove', 'membership', 'resume', 'adopt', 'publication']);

/**
 * Settle one managed artifact. Arguments:
 *   phase, family, key, label?  where the build is, and what the artifact is called in a halt;
 *   knownScopes, knownIds       the scopes ({ type: 'table', table } / { type: 'dashboard', id }) and row ids the
 *                               artifact may publish, registered before anything else. A dashboard's own ids are its
 *                               publish scopes, so for the dashboard family every known id (and the committed, pending
 *                               and planned root) is held and quarantined as a dashboard scope even when no scope was
 *                               given: a dashboard whose creation is not settled has a retained id and no scope yet;
 *   store                       the managed binding handle (host/managed-bindings.js), opened with the barrier;
 *   barrier?                    the publication barrier; defaults to the store's forwarded barrier operations;
 *   halt(phase, label, code, { cause })  the build's halt FACTORY: it returns the error to throw (the build's
 *                               managedStop returns a never-retry halt and does not throw it);
 *   preflight({ committed, pending, recovering, effects })  required: the feature's own safety checks, run on EVERY
 *                               path - an ordinary run, a prepared attempt, and every recovery (prove, continue,
 *                               resume) - before resolve, prove or any continuation, and before anything is prepared or
 *                               sent. `committed` is the group as this run first read it, BEFORE any earlier
 *                               uncertain publish is confirmed (resolve and plan see that same read); a recovery is
 *                               then given the group as it stands after that confirmation. `recovering` is true when
 *                               `pending` was marked sending (its scopes are already held); `pending.declaration` is
 *                               the declaration it recorded, if any; `effects` are the workflow effects the store holds
 *                               for the group (the pending attempt's among them: existingRowDispatches reads them -
 *                               an early refusal only; every newly proposed workflow write is checked again by
 *                               editSwitchRequired).
 *                               It must not fetch into, overwrite or delete the local copy. It refuses by throwing
 *                               (its own code, e.g. `create-completion-required` with category
 *                               `workspace-copy-unsent-edits`): quarantined, the attempt and its token kept, nothing
 *                               written. A feature without one is refused (`managed-not-settled`) before anything;
 *   client?, readers?           a Dataverse client and the layer readers (default: the shared LAYER_READERS). A committed
 *                               group whose publication may have been sent and is not proved live is never committed
 *                               again over it: with `client`, that dispatch is first confirmed read-only
 *                               (confirmUncertainPublication), before anything is prepared or sent; without it, or when
 *                               the read does not prove it, `managed-publication-unconfirmed`, quarantined, nothing
 *                               prepared or sent and any attempt kept. A publish dispatched AFTER this run read the
 *                               group (by another process, while preflight, resolve or plan was awaited) is met by the
 *                               store under its lease at prepareAttempt or at the send claim (markSending) with the
 *                               same code and the same stop. A confirmation never lifts a quarantine this run already
 *                               set (it lasts for the invocation), and debt the confirmation leaves owed may need the
 *                               next invocation to publish;
 *   incarnation?                the create catalog entry's `incarnation` token ({ identity, epoch, rootId }) of this
 *                               key, handed to store.prepareAttempt (`incarnation`) on every prepare: a plan made
 *                               for an incarnation the store has since moved past (its root retired after the plan
 *                               read the store) is `managed-binding-generation-conflict`, nothing written or sent;
 *   adoptionApproved?           boolean, `true` only when the feature's own typed adoption approval
 *                               (`<family>:<key>`) covers this artifact; never inferred here. A group not yet committed
 *                               whose root create this attempt never had acknowledged is bound only with it; otherwise
 *                               `managed-adoption-required` before membership, quarantined, the attempt kept, no
 *                               binding. An acknowledged create needs none and commits as created;
 *   resolve({ committed, pending, resuming?, continuing? })   read and preflight; answers the resolution;
 *   plan({ resolution, committed, resuming?, continuing? })   answers { noop: true } or { root, expected,
 *                                        declarationSha256, declaration?, publication? } (publication: the attempt's
 *                                        { scope, state: 'owed' } or null; declaration: the ORIGINAL authored input as
 *                                        a plain JSON object, for form, dashboard, rule and bpf - checked first
 *                                        (checkDeclaration; an unsafe one is `managed-declaration-refused`, nothing
 *                                        written, retired or sent, any prepared attempt and its hold kept), persisted
 *                                        with the attempt before anything is sent, and committed as the group's
 *                                        `originalDeclaration`, beside the feature's `consumerState`, which is kept
 *                                        exactly as prove answers it (a flow's applied state and backing, a rule's
 *                                        node history stay the feature's own). A prepared attempt whose recorded
 *                                        root, declaration hash, declaration or publication differ from the plan is
 *                                        replaced in one store write (prepareAttempt `replaces`); a continued or
 *                                        resumed attempt that recorded a declaration is sent only for that one;
 *                                        completionBytes?: the bytes this attempt's completion may add to the store,
 *                                        when more than the store's default (prepareAttempt / markSending
 *                                        `completionBytes`; checked on every plan, a reused prepared attempt and a
 *                                        continued or resumed one included, and admitted before anything is sent).
 *                                        A change to the authored input ALONE (for example a flow's securityRoles,
 *                                        granted by a later phase) is a plan, never { noop: true }: answer the root,
 *                                        today's proved state as `expected` and the new declaration; `apply` sends
 *                                        nothing (answers { sent: false }); `prove` answers as for any update
 *                                        (acknowledgedRoot false). The commit then records the new declaration as
 *                                        `originalDeclaration` under a new generation, through the same checks, with
 *                                        no effect. A no-op plan keeps the committed declaration as it is;
 *   apply({ token, plan, resolution, sendEpoch, resuming?, continuing? })  send the approved change once; answers what
 *                               it sent. `sendEpoch` is the epoch THIS send's markSending answered (null without an
 *                               observer): a feature that keeps a create receipt (withDashboardCreateReceipt) records it
 *                               under that epoch, never under one it rereads (a newer claimant's).
 *                               With a sendObserver, every mutation it makes must go through the observed transport;
 *   prove({ token, expected, applied, recovering, declaration })  a fresh read against `expected`; answers { savedProof,
 *                               acknowledgedRoot, acknowledgedChildCreates?, records, proof, consumerState,
 *                               publication, proofSchema? }. `acknowledgedRoot` is true only when this send's answer
 *                               acknowledged the CREATE of this attempt's root, never for an answer to an edit of an
 *                               existing row (the store refuses it when the expected proof records a base
 *                               observation). `acknowledgedChildCreates` ([{ kind, key, id }]) is the child-create
 *                               receipt: the children this attempt reserved as new, sent, and proved after this
 *                               acknowledged write - each named under that id by the expected proof, never the root,
 *                               never a child observed already there. Both are recorded on the attempt (noteSaved)
 *                               before the commit; a recovery uses only what the original attempt recorded, never
 *                               what a later prove answers. Records may say `origin: 'created'` only for the
 *                               acknowledged root create or a receipted child; a receipt never stands in for the
 *                               root's adoption approval and grants no deletion.
 *                               `declaration` is the one the attempt recorded (on recovery always the attempt's, never
 *                               today's spec; undefined when it recorded none - then, on a send, the plan's). It is
 *                               the authored input to compare against; the answered consumerState is the feature's
 *                               own derived state and is committed as answered;
 *   ensureMembership({ root, records, recovering })  solution membership, for a clean reused root too;
 *   beforeCommit?()             optional: run after membership and before the commit, on a send and on every recovery.
 *                               A throw is a required failure (quarantined, the attempt and its hold kept, nothing
 *                               committed). The dashboard feature checks here that the retained local copy it worked
 *                               around is still the one it read (host/dashboard-recovery-workspace.js);
 *   sendObserver?               the build's createAttemptSendObserver, already wrapped around its transport (refused
 *                               otherwise). markSending then arms the attempt's send window and `apply` runs inside it,
 *                               so an attempt whose window shows nothing carried out (a local failure before any
 *                               request, or only not-started rejections answered while the window was open) is
 *                               continued by the next run under the same token: resolve and plan with
 *                               `continuing: true`, the same plan required, then a claim on the attempt's sends against
 *                               the record reread under the store's lease (markSending `claim`, a new epoch that fences
 *                               any older run at its next send), then `apply` with `continuing: true`. The window
 *                               closes when `apply` settles and keeps counting (trailing) until the attempt is
 *                               committed. Without it, recovery is as before;
 *   dispatchOwner?              in place of sendObserver (never beside it): the owner half of the build's dispatch,
 *                               { window, commit, endCommitted } (engine/gates/build-dispatch.js). The window is opened
 *                               on the build's run instead, the commit runs through `commit`, and only a commit that
 *                               succeeded ends it; otherwise exactly as with a send observer (managed-send-ports.js);
 *   resumeCreate?({ token, pending, expected })  optional, for a family whose create names its root id: read the
 *                               pending root by that stable id in BOTH layers and answer { root: 'absent' } only when
 *                               each layer says the row does not exist, { root: 'present' } when either has it, and
 *                               throw for any other answer. Asked only for a pending create that no answer
 *                               acknowledged (resumableCreate). Present: recovered by `prove` as any pending attempt.
 *                               Absent: resolve and plan run again with `resuming: true`, the plan must equal what
 *                               the attempt recorded (root, expected proof, declaration hash, publication; otherwise
 *                               `create-completion-required`), and `apply` sends the same create under the same token.
 *                               Its failure, or any other answer, quarantines like a failed proof.
 *                               A dashboard create whose answer the observer receipted (dashboardCreateResumable: no
 *                               committed group, no saved observation) is asked too, with a send observer, after the
 *                               store fingerprinted the group (observeDashboardCreateResume): present is proved as
 *                               above, needing no adoption approval (the receipt acknowledges the create); absent sends
 *                               the same create again only through markSending `claim: 'resume'` with that fingerprint,
 *                               refused when anything changed since, and never retried with a new one in this run.
 * A pending attempt still `prepared` (never marked sending) met by a no-op plan is retired with
 * store.retireUnsentAttempt and its hold ends; a store that refuses it stops the build with the hold kept.
 * Answers { result, committedGroup }: result is { noop: true } or { committed: true, recovered, resumed?, continued?, reclaimed? }; `reclaim` (a second argument, absent on today's route) is the build lifecycle's own (engine/build/managed-lifecycle.js), never a field of `args`.
 * `env` is the instance's (createManagedFeatureContract).
 */
async function runManagedFeature(args, reclaim, env) {
  const { phase, family, key, knownScopes = [], knownIds = [], store, halt, preflight, resolve, plan, apply, prove, ensureMembership } = args || {};
  // The factory is checked before any side effect: a wrapper that could not stop the build must not start it.
  if (typeof halt !== 'function') throw codedError(CODES.notSettled, 'runManagedFeature needs the build\'s halt factory');
  // preflight is required for the same reason: a feature whose own safety checks (a dirty local copy, a retained
  // creation id, an edit switch) did not run on a recovery would let a pending token stand in for them.
  for (const [name, fn] of Object.entries({ preflight, resolve, plan, apply, prove, ensureMembership })) {
    if (typeof fn !== 'function') throw codedError(CODES.notSettled, `runManagedFeature needs ${name}`);
  }
  if ('adoptionApproved' in args && typeof args.adoptionApproved !== 'boolean') throw codedError(CODES.notSettled, 'runManagedFeature takes adoptionApproved only as a boolean the feature derives from its own adoption approval');
  if (args.beforeCommit !== undefined && typeof args.beforeCommit !== 'function') throw codedError(CODES.notSettled, 'runManagedFeature takes beforeCommit only as a function');
  const beforeCommit = args.beforeCommit || null;
  const adoptionApproved = args.adoptionApproved === true;
  if (!store || typeof store.readGroup !== 'function') throw codedError(CODES.notSettled, 'runManagedFeature needs the managed binding store');
  // A send observer that is not on the transport (or an owner half that cannot end its window only after a commit) would
  // arm windows nothing counts in, and an unsent-looking window is what lets a later run send again: refused before anything is read or written.
  const observer = sendWindowOf(args, store);
  const barrier = args.barrier || store;
  const label = args.label || `managed ${family} "${key}"`;
  // The complete target set the artifact's holds and quarantine cover; it grows as the committed, pending and planned
  // roots become known. The caller's knownScopes are kept as given for the attempt record.
  const scopes = [...knownScopes];
  const ids = [];
  const scopeKeys = new Set(scopes.map((s) => (s && s.type === 'dashboard' ? `d:${String(s.id).toLowerCase()}` : '')));
  const addIds = (more) => {
    for (const raw of more) {
      if (!raw) continue;
      const id = String(raw);
      if (!ids.some((x) => x.toLowerCase() === id.toLowerCase())) ids.push(id);
      const k = `d:${id.toLowerCase()}`;
      if (family === 'dashboard' && !scopeKeys.has(k)) { scopeKeys.add(k); scopes.push({ type: 'dashboard', id }); }
    }
    barrier.registerKnown(scopes, ids);
  };
  let token = null;
  let step = 'read';

  const stop = (err) => {
    const code = (err && err.code) || CODES.notSettled;
    // A publish that may have been sent, met by the store under its lease at prepare or at the send claim, is the same
    // stop as one met before (settleEarlierPublication): the artifact's saved state is not shown safe to publish.
    const required = REQUIRED_STEPS.has(step) || code === CREATION_RECORD_UNSETTLED || code === PUBLICATION_UNCONFIRMED;
    try {
      if (required) barrier.quarantine(scopes, ids, `${label} (${code})`);
    } catch (e) {
      // A barrier that cannot quarantine leaves the scope as it is; the halt below still stops the build.
      err = Object.assign(err instanceof Error ? err : new Error(String(err)), { quarantineError: e });
    }
    const e = halt(phase, label, code, { cause: err });
    if (!(e instanceof Error)) throw codedError(CODES.notSettled, `${label} did not settle, and the halt factory made no error to stop the build with`, { cause: err });
    throw e;
  };

  try {
    addIds(knownIds);
    const { committed, pending, effects } = store.readGroup(family, key);
    addIds([committed && committed.root && committed.root.id, pending && pending.root && pending.root.id]);
    const recovering = !!(pending && pending.expected);
    if (recovering) {
      token = pending.token;
      barrier.hold(token, scopes, ids, `${label} (an earlier change is not yet proved)`);
    }
    // The feature's own checks, on every path and before anything it reads into its workspace or sends: a refusal is a
    // required failure (quarantined) that keeps any attempt and its token, and nothing has been written yet.
    step = 'preflight';
    await preflight({ committed, pending, recovering, effects });
    if (recovering) return await recoverManagedAttempt(await settleEarlierPublication(committed), pending, effects);

    step = 'resolve';
    const resolution = await resolve({ committed, pending });
    step = 'plan';
    const planned = await plan({ resolution, committed });
    if (!planned || planned.noop === true) {
      if (pending) {
        // A prepared attempt that never reached markSending sent nothing, and the plan says nothing is to be sent:
        // retire it (the store refuses anything that may have started) and end its hold, then settle as a no-op.
        step = 'retire';
        store.retireUnsentAttempt({ token: pending.token, baseGeneration: pending.baseGeneration });
        barrier.release(pending.token);
      }
      step = 'membership';
      await ensureMembership({ root: committed ? committed.root : null, records: committed ? committed.records : [], recovering: false });
      return { result: { noop: true }, committedGroup: committed };
    }

    await settleEarlierPublication(committed);
    step = 'prepare';
    addIds([planned.root && planned.root.id]);
    // The plan's completion estimate is checked on every planned path, reuse included, before anything changes: a
    // malformed one is refused, never skipped.
    checkCompletionBytes(planned.completionBytes, `${label}: plan \`completionBytes\``);
    // The declaration is checked before anything changes - before a prepared attempt is replaced or its hold ends - and
    // only its plain-data snapshot is compared and stored from here on, so a refusal keeps the old bytes, token and hold.
    const intent = planned.declaration !== undefined ? { ...planned, declaration: env.checkDeclaration(family, key, planned.declaration) } : planned;
    let baseGeneration = pending ? pending.baseGeneration : committed ? committed.generation : null;
    if (pending && samePreparedIntent(intent, pending)) {
      // A prepared attempt that was never sent is intent only: it is resumed under its own token. Its reservation is
      // made adequate for this plan's estimate at markSending (send), the write before anything is sent: enlarged and
      // admitted there, or refused with the attempt, its token and its hold as they were.
      token = pending.token;
    } else {
      // A prepared attempt records the intent it was planned with (root, declaration and its hash, publication) and
      // sent nothing. A plan that now says something else is a new change: the old intent is retired, never sent
      // under - its recorded declaration would otherwise be what the new change commits - in the same store write
      // that prepares the fresh one (`replaces`), so a refusal of either leaves the old attempt, its token and its
      // hold as they were. Store-side, under the lease: refused (`managed-publication-unconfirmed`) over a publish
      // dispatched since the group was read - nothing written.
      if (pending) baseGeneration = committed ? committed.generation : null;
      token = store.prepareAttempt({
        family, key, baseGeneration, root: intent.root, expected: null, knownScopes, declarationSha256: intent.declarationSha256,
        ...(intent.declaration !== undefined ? { declaration: intent.declaration } : {}),
        publication: intent.publication || null,
        ...(intent.completionBytes !== undefined ? { completionBytes: intent.completionBytes } : {}),
        ...(args.incarnation !== undefined ? { incarnation: args.incarnation } : {}),
        ...(pending ? { replaces: { token: pending.token, baseGeneration: pending.baseGeneration } } : {}),
      });
      // The store ended the old hold after its write when it has the barrier; a barrier passed apart is released here.
      if (pending) barrier.release(pending.token);
    }
    barrier.hold(token, scopes, ids, `${label} (a change is being saved and is not yet proved)`);
    const group = await send(intent, resolution, baseGeneration);
    return { result: { committed: true, recovered: false }, committedGroup: group };
  } catch (err) {
    return stop(err);
  }

  // recoverManagedAttempt (the recovery step): an attempt on disk that was marked sending, met before any
  // ordinary planning. The same-token continuation contract, in this order:
  //   1. its send window proves no mutation of it was carried out (attemptProvenUnsent: observed from markSending on,
  //      every counted mutation answered by a not-started rejection, every owned workflow effect unsent or fulfilled by a
  //      read, never sent) and this run
  //      observes its sends too: resolve and plan again with `continuing: true` - the feature's preflight, the dirty-copy
  //      refusal included, runs as on any run - and the plan must be exactly what the attempt recorded (same root and ids,
  //      the same expected proof, so the same recorded base; the same declaration hash and publication). Then send it
  //      under the same token, through a new observed window, once the store has checked the zero again under its
  //      lease and moved the window to a new epoch (markSending claim 'continue'): a run whose zero went stale is
  //      refused there, and an older claimant at its next send;
  //   2. a create no answer acknowledged, whose root the feature reads absent in both layers by its stable id
  //      (resumeCreate): resolve, plan and check the same way with `resuming: true`, and send the same create again
  //      under the same token and ids - a delayed first create can then only fail on the primary key;
  //   3. anything else may have been carried out: prove it by the expected proof it was sent with, from a fresh read,
  //      and commit only what that proves. Never sent again, never re-baselined from today's declaration.
  // A plan that differs stops the build before anything is sent (`create-completion-required`, quarantined): a new
  // change is never made under an old token, no root is minted, and the attempt is kept as it was.
  async function recoverManagedAttempt(committed, pending, effects) {
    if (observer && attemptProvenUnsent(pending, effects)) {
      const out = await sendAgain(committed, pending, 'continuing', 'was declared differently since its change was prepared; it is not sent');
      return { result: { committed: true, recovered: true, continued: true }, committedGroup: out };
    }
    // A dashboard create whose answer the observer durably receipted: its own branch, ahead of resumableCreate, which
    // stays the rule for creates no answer acknowledged. The store is fingerprinted BEFORE the root is read by id, and
    // markSending admits the resend only against that fingerprint, under its lease: a run that raced this one, or a
    // receipt that changed, is refused there and not observed again in this invocation.
    if (family === 'dashboard' && observer && typeof args.resumeCreate === 'function' && dashboardCreateResumable(committed, pending, effects)) {
      step = 'resume';
      const { observation } = store.observeDashboardCreateResume({ family, key });
      const seen = await args.resumeCreate({ token, pending, expected: pending.expected });
      const root = seen && seen.root;
      if (root !== 'absent' && root !== 'present') throw codedError(CODES.notSettled, `${label}: resumeCreate answered neither "absent" nor "present" for its root`);
      if (root === 'absent') {
        const out = await sendAgain(committed, pending, 'resuming', 'was declared differently since its create was sent; it is not resent', { resumeObservation: observation });
        return { result: { committed: true, recovered: true, resumed: true }, committedGroup: out };
      }
      // Present: proved below; the receipt is the acknowledgement requireAdoptionConsent reads.
    } else if (typeof args.resumeCreate === 'function' && resumableCreate(committed, pending, effects)) {
      step = 'resume';
      const seen = await args.resumeCreate({ token, pending, expected: pending.expected });
      const root = seen && seen.root;
      if (root !== 'absent' && root !== 'present') throw codedError(CODES.notSettled, `${label}: resumeCreate answered neither "absent" nor "present" for its root`);
      if (root === 'absent') {
        const out = await sendAgain(committed, pending, 'resuming', 'was declared differently since its create was sent; it is not resent');
        return { result: { committed: true, recovered: true, resumed: true }, committedGroup: out };
      }
      // Present: prove or adopt it, exactly as any recovery.
    }
    const reclaimed = reclaim && await reclaim({ token, pending, expected: pending.expected });
    if (reclaimed) return { result: { committed: true, recovered: true, reclaimed: true }, committedGroup: await sendAgain(committed, pending, 'reclaiming', 'was declared differently since its activation was refused; it is not sent', { resumeObservation: reclaimed.observation }) };
    step = 'prove';
    const proved = await prove({ token, expected: pending.expected, applied: null, recovering: true, declaration: pending.declaration });
    requireAdoptionConsent(!!committed);
    step = 'membership';
    await ensureMembership({ root: pending.root, records: proved.records, recovering: true });
    if (beforeCommit) await beforeCommit();
    step = 'commit';
    const group = commit(store, token, pending.baseGeneration, proved, adoptionApproved);
    barrier.release(token);
    return { result: { committed: true, recovered: true }, committedGroup: group };
  }

  // Resolve and plan again under `flag` ('continuing' / 'resuming' / 'reclaiming': an activation refused unsent (412) that `reclaim` read as a Draft still at its held version, claimed only against the store as read before that read), require the plan the attempt recorded, send it.
  async function sendAgain(committed, pending, flag, differs, claimExtra = {}) {
    // The attempt was planned against the committed generation it recorded; anything else committed since is a
    // different base, and the change is not sent over it.
    step = 'resolve';
    if ((committed ? committed.generation : null) !== pending.baseGeneration) throw codedError(CODES.completion, `${label} was committed again since its change was prepared; it is not sent`);
    const resolution = await resolve({ committed, pending, [flag]: true });
    step = 'plan';
    const planned = await plan({ resolution, committed, [flag]: true });
    if (!samePlan(planned, pending)) throw codedError(CODES.completion, `${label} ${differs}`);
    checkCompletionBytes(planned.completionBytes, `${label}: plan \`completionBytes\``);
    return send(planned, resolution, pending.baseGeneration, flag, claimExtra);
  }

  // Persist the expected proof, send once, prove from a fresh read, ensure membership, commit, end the hold. With a send
  // observer, markSending arms the attempt's send window and `apply` runs inside it: every mutation that reaches the
  // transport is counted on the attempt before it leaves, so a later run can tell a send that never left from one that
  // may have landed (recoverManagedAttempt).
  async function send(planned, resolution, baseGeneration, flag = null, { resumeObservation } = {}) {
    step = 'send';
    // The claim on the attempt's sends, made against the record the store rereads under its lease: a second run on the
    // same attempt, or one whose zero went stale while it resolved and planned, is refused here, before anything leaves.
    const claim = flag === 'continuing' ? 'continue' : flag === 'resuming' ? 'resume' : flag === 'reclaiming' ? 'reclaim' : 'first';
    // The plan's estimate goes with the claim: an attempt whose reservation is smaller (or absent, an older build's)
    // acquires the rest here, admitted under the lease, or the send is refused before anything leaves.
    const marked = store.markSending(token, planned.expected, {
      observed: !!observer, claim,
      ...(planned.completionBytes !== undefined ? { completionBytes: planned.completionBytes } : {}),
      ...(resumeObservation !== undefined ? { resumeObservation } : {}),
    });
    const sendEpoch = marked && Number.isSafeInteger(marked.epoch) ? marked.epoch : null;
    // The declaration the attempt recorded before this send (prepareAttempt), as the store now holds it: the one prove
    // is given (the store commits it as the group's originalDeclaration). An attempt an earlier build prepared recorded
    // none; prove is then given the plan's.
    const held = store.readGroup(family, key).pending;
    const recorded = held && held.token === token ? held.declaration : undefined;
    const window = observer ? observer.open(store, token, marked && marked.epoch !== undefined ? marked.epoch : null) : null;
    let applied;
    try {
      applied = await apply({ token, plan: planned, resolution, sendEpoch, ...(flag ? { [flag]: true } : {}) });
    } finally {
      // Trailing, not ended: a request `apply` left in flight, or a re-send of one, is still counted on the attempt.
      if (window) window.close();
    }
    step = 'prove';
    const proved = await prove({ token, expected: planned.expected, applied, recovering: false, declaration: recorded !== undefined ? recorded : planned.declaration });
    step = 'saved';
    store.noteSaved(token, {
      proof: proved.savedProof === undefined ? null : proved.savedProof,
      acknowledgedRoot: proved.acknowledgedRoot === true,
      acknowledgedChildCreates: proved.acknowledgedChildCreates === undefined ? [] : proved.acknowledgedChildCreates,
    });
    requireAdoptionConsent(baseGeneration !== null);
    step = 'membership';
    await ensureMembership({ root: planned.root, records: proved.records, recovering: false });
    if (beforeCommit) await beforeCommit();
    step = 'commit';
    // Ended only once the commit succeeded; a failed commit leaves the window trailing (managed-send-ports.js).
    return commitThenEnd(window, () => commit(store, token, baseGeneration, proved, adoptionApproved), () => barrier.release(token));
  }

  // A committed group whose publish may have been sent and is not proved live is never committed again over it (the
  // store refuses that too: commitGroup): a later read of the old dispatch's layer would otherwise settle the new
  // generation's debt. With a client, the dispatch is confirmed read-only first, unless the run's one pass read it (passedOnce); anything else stops before anything
  // is prepared or sent. Answers the group as it now stands.
  async function settleEarlierPublication(committed) {
    const pub = committed && committed.publication;
    if (!pub || !UNCERTAIN_PUBLICATION.has(pub.state)) return committed;
    step = 'publication';
    // The confirmation settles a dispatch only on a WITNESS, a layer the publish changed (store.confirmPublished): a
    // read that was already true before the send never does. A settled dispatch is therefore known to have ended, so
    // the change may go ahead in this run. A carry-only dispatch over layers that were already live has no witness and
    // stays unconfirmed in every run, until the maker accepts the risk (store.acceptUncertainPublication).
    const sharing = args.client ? captionSharingContext(args.client, pub.scope) : null;
    if (args.client && ![store, barrier].some((k) => (env.passedOnce.get(k) || new Set()).has(pub.dispatchToken))) {
      await confirmUncertainPublication({ store, barrier, scope: pub.scope, client: args.client, readers: args.readers || LAYER_READERS, captionContext: sharing }, env);
      const now = store.readGroup(family, key).committed;
      if (!now || now.generation !== committed.generation) throw codedError(CODES.conflict, `${label} was committed again while its earlier publish was being confirmed`);
      if (!(now.publication && UNCERTAIN_PUBLICATION.has(now.publication.state))) return now;
    }
    const remedy = publicationRemedy(pub.scope, pub.dispatchToken);
    throw attachCaptionSharing(codedError(PUBLICATION_UNCONFIRMED, `${label} has a publish that may have been sent and is not proved ended; no change is made over it; ${args.client ? '' : 'a run that passes the Dataverse client confirms it read-only first; '}${remedy}`, { ...blockedPublication(pub.scope, pub.dispatchToken), sent: pub.state === 'unconfirmed' }), sharing && sharing.note);
  }

  // Adoption consent, before membership exposes the root and before the commit binds it: a group not yet committed
  // whose root create this attempt never had acknowledged (durably: noteSaved, or the attempt record) is bound only
  // with the feature's own typed adoption approval. A proof shows what the row is, not that the maker agreed to manage
  // it. The store refuses the same commit without the flag (commitGroup), so this is the early, write-free stop.
  function requireAdoptionConsent(alreadyCommitted) {
    step = 'adopt';
    if (alreadyCommitted || adoptionApproved) return;
    const { pending: a } = store.readGroup(family, key);
    if (!a || a.token !== token) throw codedError(CODES.notSettled, `${label}: its attempt is no longer on disk`);
    // A child-create receipt is not this: it never acknowledges the root.
    if (rootCreateAcknowledged(a)) return;
    throw codedError(CODES.adoptionRequired, `${label} was proved on the service, but its create was never acknowledged; binding it needs its adoption approval (${family === 'view' ? require('../contract/cli-failure.js').authorizeFlag(`adopt:view:${key}`) : `${family}:${key}`})`);
  }
}

/**
 * The rows the pending attempt has positive evidence that it created itself: a create effect it owns that a fresh read
 * confirmed, or its own root when an answer acknowledged that create (the attempt's `acknowledgedRoot`, or its saved
 * observation's). Nothing else is that evidence: no committed group, a null base generation, an expected proof with no
 * base, or a create effect that is unsent, dispatching or unconfirmed say only that no binding exists yet - the row may
 * be an existing one the attempt adopted. Answers lowercased row ids.
 */
function rowsCreatedByAttempt({ pending, effects } = {}) {
  const out = new Set();
  if (!pending) return out;
  for (const e of effects || []) {
    if (e.attemptToken === pending.token && e.effect === 'create' && e.state === 'confirmed') out.add(String(e.rowId).toLowerCase());
  }
  if (pending.root && rootCreateAcknowledged(pending)) out.add(String(pending.root.id).toLowerCase());
  return out;
}

/**
 * Whether `proposed` is the attempt's own Draft -> Active completion as far as the store can tell, before any fresh
 * read: a state effect to 'Active' of the pending attempt (its token) on a row the attempt has positive evidence of
 * having created (rowsCreatedByAttempt).
 */
function ownActivationCandidate({ pending, effects } = {}, proposed) {
  return proposed.effect === 'state' && proposed.desiredState === 'Active'
    && !!pending && proposed.attemptToken === pending.token
    && rowsCreatedByAttempt({ pending, effects }).has(String(proposed.rowId).toLowerCase());
}

/**
 * Whether sending `proposed` - a workflow effect this run is about to record and send ({ attemptToken, rowId, effect:
 * 'create' | 'body' | 'state', desiredState?, ... }) - needs the workflow edit switch (`workflowConditionalEdits`):
 *   create  false: a new row is not an edit;
 *   body    true, always: a body write changes a row's logic, even of a Draft this attempt created;
 *   state   false only for the attempt's own Draft -> Active completion: `proposed` is the pending attempt's (its token),
 *           sets 'Active', its row is one the attempt has positive evidence of having created (rowsCreatedByAttempt),
 *           AND `observedState` - the row's state from the feature's own fresh read, made after this attempt's create
 *           and before this dispatch - is 'Draft'. True for every other transition: a deactivation (to 'Draft') or any
 *           other state, an activation of a row already Active or in any other state, one without a fresh read
 *           (`observedState` omitted), with no pending attempt, and another attempt's effect;
 *   anything else  true.
 * `group` is the store's readGroup(family, key) ({ pending, effects }). A workflow feature whose switch is off checks
 * this before EVERY body or state dispatch it newly proposes - on an ordinary run, a continued or resumed attempt and a
 * recovery alike - and refuses (`workflow-edit-refused`) before it records or sends anything; withWorkflowEffect makes
 * the same check when given `workflowConditionalEdits: false` and passes it `observedState`. The preflight's
 * existingRowDispatches is an early refusal on top of it, not a substitute: an effect first proposed inside recovery is
 * not on disk when preflight runs.
 */
function editSwitchRequired(group, proposed, { observedState } = {}) {
  if (!proposed || typeof proposed !== 'object') throw codedError(CODES.notSettled, 'editSwitchRequired needs the proposed workflow effect');
  if (proposed.effect === 'create') return false;
  return !(ownActivationCandidate(group || {}, proposed) && observedState === 'Draft');
}

/**
 * The body and state effects the pending attempt has recorded and still has to send (definitely-unsent, no dispatch
 * token) that need the edit switch whatever a fresh read shows: every body write, and every state write that is not
 * the attempt's own activation of a row it created (ownActivationCandidate). A workflow feature (rules, process flows)
 * whose edit switch is off refuses in its preflight when this is not empty - an early refusal of what is already on
 * disk. An own activation it does not list still needs the fresh `observedState: 'Draft'` at its dispatch
 * (editSwitchRequired), and this list does not show that the run stays read-only: an effect first proposed later
 * (inside recovery, say) is checked by editSwitchRequired before it is recorded. An effect that may already have been
 * dispatched is not listed - it is proved, never sent again - and neither is one a read found fulfilled (fulfillEffect):
 * it is never sent.
 */
function existingRowDispatches({ pending, effects } = {}) {
  if (!pending) return [];
  return (effects || []).filter((e) => e.attemptToken === pending.token && (e.effect === 'body' || e.effect === 'state')
    && e.state === 'definitely-unsent' && e.dispatchToken === null && !ownActivationCandidate({ pending, effects }, e));
}

// The answer rules (not-started answers, a receipt's own create and its acknowledgement) live in
// engine/managed/dashboard-create-answers.js; the instance is handed them made (`env.answers`).

/**
 * The send observer of managed attempts: the build's transport, wrapped so that a mutation sent while an attempt's
 * window is open is recorded on that attempt before it leaves (recoverManagedAttempt reads the record). Install it
 * INSIDE the publication barrier's gate, so a request the barrier answers itself is never counted:
 *   createAzHttpClient(env, { request: barrier.gateRequest(observer.wrap()) })     (wrap() defaults to makeRequest)
 * and give the same observer to runManagedFeature (`sendObserver`). With no window, every request passes untouched.
 * A read (GET, HEAD) always passes; any other request - a `$batch` of reads included - is counted on EVERY window
 * (store.noteAttemptDispatch, synchronous and durable, under the window's epoch; a throw leaves it unsent) and sent once
 * by this layer. The window covers the whole logical operation, not just the `apply` call:
 *   open      (open(store, token, epoch)) counts, and an answer that says the service did not carry the request out
 *             (notStartedAnswer) - received while the window is still open - is recorded too
 *             (store.noteAttemptNotStarted) before the answer is handed back, so before any error the feature makes of it;
 *   trailing  (close()) still counts every mutation - a request `apply` left in flight, a client's re-send of it (a 401
 *             refreshed, a transient answer), a layer's resend - and records no not-started answer: a request in flight
 *             when the window closed, or sent after, stays possibly applied, because nothing here can see whether its
 *             caller sends it again. A store that refuses the count (the attempt claimed by another run, so another
 *             epoch; the attempt gone) leaves the request unsent;
 *   ended     (end()) counts nothing: runManagedFeature ends the window only once the attempt is committed or retired.
 * A window that is never ended (the run stopped) trails for the rest of the process. A mutation of a sibling sent while
 * a window is open or trailing is counted against it as well: the record may overstate what was sent, never understate it.
 */
function createAttemptSendObserver(env) {
  const { notStartedAnswer, receiptOwns, createAnswered, receiptRefused, plainGuid } = env.answers;
  const windows = new Set();
  // The create receipt (or view refusal witness) in force for the async context of one create push (withDashboardCreateReceipt).
  // Its own instance per observer, so an observer never reads another's scope. A host that kept an ambient slot opened it around a
  // push of the shared SDK; no host keeps one now (its read answers undefined, its run refuses), so a run that sends carries the
  // receipt on its requests through its own view (dashboardReceiptFacets), under this observer's own `self` mark.
  // Precedence is strict (engine/context/run-scope-gates.js): a request that carries a scope is judged by its own receipt only (none:
  // counted on the windows as any request), and the ambient receipt decides only a request that carries no scope.
  // Its read and run are taken once, here, as the observer acquires the store, and called on every request: a store answered null
  // or without either is refused by name (PORT_MISSING) before anything is wrapped or sent, and a store whose members change later
  // is never read again - the verification read after an acknowledged create is the one taken here.
  const { read: readReceipt, run: runReceipt } = takePorts('createAttemptSendObserver', { receiptStore: env.receiptStore() }, { receiptStore: ['read', 'run'] }).receiptStore;
  const self = Object.freeze({});
  // The facet a run's view carries a receipt in; the observer that made it is marked on it, so another observer refuses it.
  const RECEIPT_FACET = 'dashboardCreateReceipt';
  let installed = false;
  // Count `req` on every window now open or trailing, before it leaves. Answers the windows open at that moment.
  const countOnWindows = () => {
    const counted = [...windows];
    for (const w of counted) w.store.noteAttemptDispatch(w.token, w.epoch);
    return counted.filter((w) => w.state === 'open');
  };
  // A receipt's own 429 (notStartedAnswer) is credited to its owner's window alone - the receipt's attempt token and epoch -
  // never to a sibling's. A failed write leaves the mutation counted as possibly applied: it may overstate, never understate.
  const noteNotStarted = (openAtSend, req, res, receipt) => {
    if (!notStartedAnswer(req, res, receipt)) return;
    for (const w of openAtSend) {
      if (w.state !== 'open' || (receipt && res.statusCode === 429 && (w.token !== receipt.token || w.epoch !== receipt.sendEpoch))) continue;
      try { w.store.noteAttemptNotStarted(w.token, w.epoch); } catch { /* stays possibly applied */ }
    }
  };
  // The exact create of a receipt's root (withDashboardCreateReceipt). Its dispatch is recorded first and the request is
  // counted on the windows as any mutation; a store that refuses either sends nothing. A client re-send of the same POST
  // (a transient answer, a refreshed token) keeps the receipt's one dispatch token and is counted again.
  const receiptedCreate = async (scope, req, transport) => {
    if (scope.error) return receiptRefused('an earlier write of its create receipt failed'); // nothing more of a failed receipt is sent
    let dispatchToken; let openAtSend;
    try {
      ({ dispatchToken } = scope.store.noteDashboardCreateDispatch(scope.token, { sendEpoch: scope.sendEpoch, bodySha256: scope.bodySha256 }));
      openAtSend = countOnWindows();
    } catch (err) {
      scope.error = err;
      return receiptRefused(err && err.message ? err.message : String(err));
    }
    const res = await transport(req);
    if (createAnswered(res, scope.rootId)) {
      try { scope.store.noteDashboardCreateAnswer(scope.token, { sendEpoch: scope.sendEpoch, dispatchToken, bodySha256: scope.bodySha256 }); } catch (err) {
        // Never a network failure the client would retry: the real answer goes back as it came, the create is not sent again,
        // and the store's error stops the build once the push returns. The answer may have landed: nothing says it did not start.
        if (!scope.error) scope.error = err;
      }
    }
    noteNotStarted(openAtSend, req, res, scope);
    return res;
  };
  // The checked scope of one receipt (or view witness), marked as this observer's (`self`). `fnOk` is the caller's own check
  // of its push, folded into the one refusal so withDashboardCreateReceipt's errors stay as they were.
  const receiptScope = ({ store, token, sendEpoch, rootId, bodySha256 } = {}, kind, fnOk, what, last) => {
    if (!installed) throw codedError(CODES.notSettled, 'a dashboard create receipt needs the send observer installed on the build\'s transport');
    const root = plainGuid(rootId);
    if ((kind !== undefined && kind !== 'view') || (kind === undefined && (!store || typeof store.noteDashboardCreateDispatch !== 'function'
      || typeof store.noteDashboardCreateAnswer !== 'function')) || typeof token !== 'string' || !token || !Number.isSafeInteger(sendEpoch)
      || sendEpoch < 1 || !root || typeof bodySha256 !== 'string' || !/^[0-9a-f]{64}$/.test(bodySha256) || !fnOk) {
      throw new TypeError(`${what}: a store, the attempt token, its send epoch, the root id${last}`);
    }
    return { store: kind ? null : store, token, sendEpoch, rootId: root, bodySha256, error: null, view: kind === 'view', observer: self };
  };
  // A checked receipt opened as a run's facets: `end()` ends it (a mutation sent later through its view is answered unsent) and
  // throws the receipt store's error, as withDashboardCreateReceipt does once its push is over.
  const receiptFacets = (checked) => {
    const scope = Lifetime.open(checked);
    return Object.freeze({ facets: Object.freeze({ [RECEIPT_FACET]: scope }), end() { Lifetime.end(scope); if (scope.error) throw scope.error; } });
  };
  return {
    get installed() { return installed; },
    wrap(transport = env.defaultTransport()) {
      if (typeof transport !== 'function') throw new TypeError('createAttemptSendObserver: the transport to wrap must be a function');
      installed = true;
      return async function observedRequest(req) {
        const method = String((req && req.method) || 'GET').toUpperCase();
        const open = readReceipt();
        const { scoped, value: scope, missing } = requestFacet(req, RECEIPT_FACET, open);
        const mutation = method !== 'GET' && method !== 'HEAD';
        // A scoped mutation inside a push that holds a receipt, through a view that carries none of its own, is refused unsent
        // (engine/context/run-scope-gates.js `missing`); so is a scoped request that is the ambient receipt's exact create but not its own
        // receipt's: either would send a receipted create unrecorded. The ambient receipt only refuses here, it never grants.
        if (mutation && missing) return receiptRefused('it carries a run scope without the create receipt the push it runs in holds (RUN_SCOPE_MISSING)');
        if (mutation && scoped && scope && open && !open.view && method === 'POST' && receiptOwns(open, req) && !receiptOwns(scope, req)) {
          return receiptRefused('it is the create of a receipt its run scope does not carry (RUN_SCOPE_MISSING)');
        }
        // A mutation under another observer's receipt, or one whose push has returned, is answered here, unsent and final.
        const why = scoped && scope && mutation ? unusable(scope, (s) => s.observer === self) : null;
        if (why) return receiptRefused(`${why.reason} (${why.code})`);
        if (scope && !scope.view && method === 'POST' && receiptOwns(scope, req)) return receiptedCreate(scope, req, transport);
        if (!windows.size || method === 'GET' || method === 'HEAD') return transport(req);
        // Which windows were open when the request left: only those may record its not-started answer, and only if they
        // are still open when the answer arrives (noteNotStarted).
        const openAtSend = countOnWindows();
        const res = await transport(req);
        noteNotStarted(openAtSend, req, res, scope && scope.view ? scope : undefined);
        return res;
      };
    },
    /**
     * Run `fn` - the one push of a new dashboard's create - with its durable create receipt (store
     * noteDashboardCreateDraft already recorded it, under the attempt `token` and the send epoch `sendEpoch` its
     * markSending answered). Only the exact create is the receipt's: a direct POST to the systemforms collection, not a
     * `$batch`, whose JSON body names `rootId` in `formid` and whose canonical hash is `bodySha256`. For that request:
     *   1. before it leaves, the receipt's dispatch is recorded (store.noteDashboardCreateDispatch), then it is counted on
     *      every window as any mutation is; a refusal of either sends nothing and answers a local final 409
     *      (`dashboard-create-receipt-refused`, read as final by host/retry-policy.js, so the client does not send again);
     *   2. a success - 200, 201 or 204, a complete answer, any body a JSON object with no error, any `formid` or
     *      `OData-EntityId` naming the root - is acknowledged (store.noteDashboardCreateAnswer) BEFORE the answer is
     *      handed back. A refusal of that write still hands back the real answer, unchanged: a replaced answer would
     *      make the client send the create again;
     *   3. any other answer acknowledges nothing; a not-started answer is recorded on the windows as for any request.
     * Every other request inside `fn` passes as without a receipt. A store error met in 1 or 2 is kept, and thrown here
     * once `fn` has returned or thrown - after the push, so the push's own error handling never turns a store failure
     * into an unknown write. Answers what `fn` answers. `kind` 'view' makes it a view's refusal witness: no store, no note and no
     * error of its own, so `fn` runs as it is; its exact savedqueries create counts as any mutation and only its own 429 is noted, on its window.
     */
    withDashboardCreateReceipt(receipt = {}, fn, kind) {
      const scope = receiptScope(receipt, kind, typeof fn === 'function', 'withDashboardCreateReceipt', ', the body hash and the push are required');
      const rethrow = () => { if (scope.error) throw scope.error; };
      return scope.view ? runReceipt(scope, fn) : runReceipt(scope, async () => {
        let out;
        try {
          out = await fn();
        } catch (err) {
          // The store's refusal is what stopped the push: it is the error the build reports, with its own code.
          rethrow();
          throw err;
        }
        rethrow();
        return out;
      });
    },
    /**
     * The explicit form of withDashboardCreateReceipt, same arguments without the push: `facets` to build the run's view
     * with (engine/context/request-scope.js scopedClient), so its exact create is this receipt's as one sent inside
     * withDashboardCreateReceipt's `fn` is; and `end()`, called once the push through that view has returned or thrown
     * (engine/context/run-scope-gates.js runScoped), which ends the receipt - a mutation sent later through the view is answered
     * unsent - and throws the receipt store's error as withDashboardCreateReceipt does then.
     */
    dashboardReceiptFacets(receipt = {}, kind) {
      return receiptFacets(receiptScope(receipt, kind, true, 'dashboardReceiptFacets', ' and the body hash are required'));
    },
    /**
     * withDashboardCreateReceipt over a view, nothing ambient: `push(view)` sends through `view(sdk or client)`, scoped with the
     * receipt's facets (dashboardReceiptFacets, run-scope-gates.js scopedView, so an SDK derived from that view keeps them). The
     * receipt ends once the push has returned or thrown, and its store's error is thrown then, over the push's own, as
     * withDashboardCreateReceipt's is: the store's refusal is what stopped the push, and it is the error the build reports.
     */
    async withDashboardReceiptView(receipt = {}, push, kind) {
      const run = receiptFacets(receiptScope(receipt, kind, typeof push === 'function', 'withDashboardReceiptView', ', the body hash and the push are required'));
      try { return await push((target) => scopedView(target, run.facets)); } finally { run.end(); }
    },
    /**
     * Open the send window of the attempt `token` in `store`, under the `epoch` its markSending answered (fenced: a
     * count under an epoch the store has moved past is refused unsent). close() stops it recording not-started answers
     * and leaves it counting (trailing); end() stops it counting.
     */
    open(store, token, epoch) {
      if (!store || typeof store.noteAttemptDispatch !== 'function' || typeof token !== 'string' || !token) throw new TypeError('createAttemptSendObserver: a window needs the store and the attempt token');
      if (epoch !== undefined && epoch !== null && !(Number.isSafeInteger(epoch) && epoch >= 1)) throw new TypeError('createAttemptSendObserver: a window\'s epoch is the one markSending answered');
      const w = { store, token, epoch: epoch === null ? undefined : epoch, state: 'open' };
      windows.add(w);
      return {
        close() { if (w.state === 'open') w.state = 'trailing'; },
        end() { w.state = 'ended'; windows.delete(w); },
      };
    },
  };
}

// A resumed create sends only what the attempt recorded: the same root (kind, key, id), the same expected proof, the
// same declaration hash and the same publication. Anything else is a new change, which this seam never makes.
function samePlan(planned, pending) {
  return sameIntent(planned, pending) && canonicalJson(planned.expected) === canonicalJson(pending.expected)
    // An attempt that recorded its declaration is sent again only for that one: commit binds it. One prepared by an
    // earlier build recorded none, and is compared by its declaration hash alone, as before.
    && (pending.declaration === undefined || sameDeclaration(planned, pending));
}

// The intent a prepared attempt records before anything is sent: its root, declaration hash, original declaration and
// publication. Retiring a prepared attempt is always safe (nothing was sent), so here a declaration the attempt did not
// record, or a different one, is a different intent: the change is prepared again with the declaration it commits.
function samePreparedIntent(planned, pending) {
  return sameIntent(planned, pending) && sameDeclaration(planned, pending);
}

function sameIntent(planned, pending) {
  if (!planned || planned.noop === true || !planned.root || !pending.root) return false;
  const r = planned.root;
  return r.kind === pending.root.kind && r.key === pending.root.key && String(r.id).toLowerCase() === String(pending.root.id).toLowerCase()
    && planned.declarationSha256 === pending.declarationSha256
    && canonicalJson(planned.publication || null) === canonicalJson(pending.publication || null);
}

function sameDeclaration(planned, pending) {
  if (pending.declaration === undefined || planned.declaration === undefined) return pending.declaration === planned.declaration;
  return canonicalJson(planned.declaration) === canonicalJson(pending.declaration);
}

// The feature's consumer state is committed exactly as prove answered it; the attempt's original declaration is the
// store's to commit, beside it (commitGroup `originalDeclaration`), and nothing passed here can replace it.
function commit(store, token, baseGeneration, proved, adoptionApproved) {
  return store.commitGroup({
    token, baseGeneration, records: proved.records, proof: proved.proof, consumerState: proved.consumerState,
    publication: proved.publication === undefined ? null : proved.publication, proofSchema: proved.proofSchema, adoptionApproved,
  });
}

/**
 * Persist `effect` (a workflowEffects record, without token and state) as definitely-unsent under its attempt, then
 * run `fn(record, undefined, view)` in its transport context: what `fn` sends through `view(sdk)` or `view(client)` is judged in it, the one
 * matching workflow write sent once and any other mutation refused unsent (host/workflow-effect-context.js withWorkflowEffectView).
 * `workflowConditionalEdits`: the feature's edit switch. `false` checks the effect first (editSwitchRequired, given
 * `observedState`) and refuses one that needs the switch with `workflow-edit-refused`, nothing recorded or sent;
 * `true` records it as before. A workflow feature passes it on EVERY call - its direct replay path through
 * withWorkflowEffectView included, which makes no check of its own - so omitted leaves the check to the caller.
 * `observedState`: for a state effect, the row's state from the feature's own fresh read before this dispatch; only
 * 'Draft' lets the attempt's own activation pass with the switch off.
 * A change the attempt already found made by a read (the store answers its `fulfilled` record) is refused with
 * `workflow-effect-fulfilled` (the record on `err.effect`): nothing is sent and `fn` does not run. A feature reads its
 * effects first (store.readGroup) and treats a fulfilled one as reached, as it treats a confirmed one.
 * `ops` (engine route's sealed lease ops): opens it via `ops.workflow.effect` (`fn` gets its child too); no port: refused unrecorded.
 */
async function withWorkflowEffect({ store, effect, workflowConditionalEdits, observedState, ops }, fn, env) {
  if (!store || typeof store.recordWorkflowEffect !== 'function') throw codedError(CODES.notSettled, 'withWorkflowEffect needs the managed binding store');
  if (typeof fn !== 'function') throw codedError(CODES.notSettled, 'withWorkflowEffect needs the write to run');
  if (ops !== undefined && !(ops && ops.workflow && typeof ops.workflow.effect === 'function')) throw codedError(CODES.notSettled, 'withWorkflowEffect on the engine route needs its lease\'s workflow port, never the process-wide effect context');
  if (workflowConditionalEdits !== undefined && typeof workflowConditionalEdits !== 'boolean') throw codedError(CODES.notSettled, 'withWorkflowEffect takes workflowConditionalEdits only as a boolean');
  if (workflowConditionalEdits === false && editSwitchRequired(store.readGroup(effect.family, effect.key), effect, { observedState })) {
    throw codedError(WORKFLOW_EDIT_REFUSED, `the managed ${effect.family} "${effect.key}" would ${effect.effect === 'body' ? 'change the logic of' : 'change the state of'} workflow ${effect.rowId}, which is not this attempt's own activation of a Draft it created; edits of existing workflows are switched off`);
  }
  const record = store.recordWorkflowEffect(effect);
  // The attempt already found this change made by someone else (fulfillEffect, recordFulfilledEffect): nothing is sent
  // and `fn` does not run. The row may have changed since that read (a maker's deactivation, say); sending the change
  // again, at whatever version is current, would undo it.
  if (record.state === 'fulfilled') {
    throw codedError(WORKFLOW_EFFECT_FULFILLED, `the managed ${effect.family} "${effect.key}" already found workflow ${record.rowId} ${record.desiredState} without sending the change; it is not sent`, { effect: record });
  }
  if (ops !== undefined) return ops.workflow.effect(record, (child) => fn(record, child));
  const { withWorkflowEffectView } = env; // called bare: see workflowEffect at the head of this file
  return withWorkflowEffectView(record, (view) => fn(record, undefined, view));
}

// A publication scope as one comparable key - `table:<logical name>` or `dashboard:<id>`, lowercased and without
// braces, as the barrier normalises the names it screens in a ParameterXml - or '' for anything else.
function scopeId(s) {
  if (!s || typeof s !== 'object') return '';
  if (s.type === 'dashboard') return typeof s.id === 'string' && s.id.trim() ? `dashboard:${s.id.trim().replace(/^\{|\}$/g, '').toLowerCase()}` : '';
  return s.type === 'table' && typeof s.table === 'string' && s.table.trim() ? `table:${s.table.trim().toLowerCase()}` : '';
}

/**
 * What a publish of `scope` puts live, as far as the store knows: a table publish ships the saved layer of EVERY form
 * of the table, and a dashboard publish the dashboard's, so the set is taken from the store, not from the caller -
 * a caller cannot leave a sibling out. Every unit whose scopes (classifyPersisted: the committed publication's scope,
 * a pending attempt's known scopes) include `scope`:
 *   groups     the committed groups published in `scope`, whose saved layers a send must show safe;
 *   corrupt    a group that failed validation; uncertain: a publish or workflow effect that may have been sent;
 *   pending    an attempt that is not yet proved and committed, with its token and targets (classifyPersisted).
 */
function coverageOf(store, scope) {
  if (typeof store.snapshot !== 'function') throw codedError(CODES.notSettled, 'publishManagedScope needs the store\'s snapshot to see every group of the scope');
  const want = scopeId(scope);
  const out = { groups: [], corrupt: [], uncertain: [], pending: [] };
  for (const unit of store.snapshot().units()) {
    const c = classifyPersisted(unit);
    if (!c.targets.scopes.some((s) => scopeId(s) === want)) continue;
    const ref = { family: unit.family, key: unit.key };
    if (c.kind === 'corrupt') { out.corrupt.push(ref); continue; }
    if (c.kind === 'uncertain') out.uncertain.push(ref);
    if (c.kind === 'hold') out.pending.push({ ...ref, token: c.token, targets: c.targets });
    if (unit.group && unit.group.publication && scopeId(unit.group.publication.scope) === want) out.groups.push({ ...ref, group: unit.group });
  }
  return out;
}

/**
 * Read-only confirmation of an uncertain publication on `scope`: a publish whose request may have been sent
 * (`dispatching`) or whose answer was lost (`unconfirmed`). Nothing is sent, replayed or deleted. For each dispatch
 * token of the scope, every group that carries it is read afresh with its family's layer reader (`readers`, by default
 * the shared LAYER_READERS); only when EVERY one of them shows what the send shipped (debt: its desired hash; a carried
 * group: the saved layer read just before the send) AND at least one of them is a layer the send changed (a witness:
 * debt, or a carried group whose published layer differed from that saved layer before the send) is that dispatch
 * settled, in one store write, with its original token and the generation each read was judged against
 * (store.confirmPublished). A read that was already true before the send is never evidence that it ended: a carry-only
 * dispatch over layers that were already live stays unconfirmed in every run until the maker accepts the risk
 * (store.acceptUncertainPublication; the block names the approval). Any other outcome - a layer that differs, a read
 * that fails or answers no hash, a family with no reader, debt that names no desired hash, a stored group on the scope
 * that is not usable, a write that fails - leaves the dispatch as it is and blocks the scope for the rest of the run
 * (barrier.blockScope).
 * A block already set (openManagedContext quarantines a scope that holds an uncertain publication) is never cleared:
 * the rest of the scope's debt waits for the next run, which finds the dispatch confirmed and installs no block.
 * Answers { confirmed: [{ family, key }], unconfirmed: [{ family, key, code }] }. publishManagedScope calls it first
 * whenever the scope holds an uncertain publication; a feature may also call it directly.
 */
async function confirmUncertainPublication({ store, barrier, scope, client, readers = LAYER_READERS, captionContext, once = false } = {}, env) {
  if (!store || typeof store.snapshot !== 'function' || typeof store.confirmPublished !== 'function' || !client || typeof client.get !== 'function' || !readers || typeof readers !== 'object') {
    throw codedError(CODES.notSettled, 'confirmUncertainPublication needs the store, a Dataverse client to read the published layers with, and the layer readers');
  }
  const gate = barrier || store;
  if (typeof gate.blockScope !== 'function') throw codedError(CODES.notSettled, 'confirmUncertainPublication needs the publication barrier (blockScope)');
  const want = scopeId(scope);
  if (!want) throw codedError(CODES.notSettled, 'confirmUncertainPublication needs the table or dashboard scope it confirms');
  const units = store.snapshot().units();
  const dispatches = new Map();
  for (const unit of units) {
    const pub = !unit.invalid && unit.group && unit.group.publication;
    if (!pub || !UNCERTAIN_PUBLICATION.has(pub.state) || scopeId(pub.scope) !== want) continue;
    dispatches.set(pub.dispatchToken, []); if (once) for (const k of [store, gate]) env.passedOnce.set(k, new Set([...(env.passedOnce.get(k) || []), pub.dispatchToken]));
  }
  if (!dispatches.size) return { confirmed: [], unconfirmed: [] };
  // Every group a dispatch covered, wherever the store files it: a send is confirmed whole or not at all.
  for (const unit of units) {
    const pub = !unit.invalid && unit.group && unit.group.publication;
    if (pub && UNCERTAIN_PUBLICATION.has(pub.state) && dispatches.has(pub.dispatchToken)) dispatches.get(pub.dispatchToken).push({ family: unit.family, key: unit.key, group: unit.group });
  }
  const corrupt = coverageOf(store, scope).corrupt;
  const confirmed = [];
  const unconfirmed = [];
  // The reads of the dispatches that stay unconfirmed because a published layer is not the shipped one, for the
  // caption-sharing observation made once every block below is installed.
  const stopped = [];
  for (const [token, list] of dispatches) {
    let code = null;
    let apart = false;
    const apartReads = [];
    const proofs = [];
    if (corrupt.length) code = CODES.groupInvalid;
    else if (typeof token !== 'string' || !token) code = PUBLICATION_UNCONFIRMED;
    for (const o of code ? [] : list) {
      const pub = o.group.publication;
      const reader = Object.prototype.hasOwnProperty.call(readers, o.family) ? readers[o.family] : null;
      if (scopeId(pub.scope) !== want) { code = CODES.notSettled; break; }
      if (typeof reader !== 'function') { code = LAYER_READER_MISSING; break; }
      // What the send must have put live: a carried group, the saved layer it shipped (read just before the send);
      // debt, and a carried record from before that evidence was kept, its desired hash.
      const cf = pub.carriedFrom;
      const shipped = cf && typeof cf.savedSha256 === 'string' ? cf.savedSha256 : pub.desiredSha256;
      if (typeof shipped !== 'string') { code = PUBLICATION_UNCONFIRMED; break; }
      let read;
      try { read = await reader(client, o.group); } catch { code = PUBLICATION_UNVERIFIED; break; }
      if (!read || typeof read.publishedSha256 !== 'string') { code = PUBLICATION_UNVERIFIED; break; }
      if (read.publishedSha256 !== shipped || read.captionsUnseen) { // captions this account is not shown say nothing of a publish whose answer was lost
        code = PUBLICATION_UNCONFIRMED;
        apart = read.savedSha256 === shipped;
        if (apart && read.captionDifferences !== undefined) apartReads.push({ family: o.family, key: o.key, captionDifferences: read.captionDifferences });
        if (typeof read.savedSha256 === 'string') stopped.push({ family: o.family, key: o.key, group: o.group, savedSha256: read.savedSha256, publishedSha256: read.publishedSha256 });
        break;
      }
      proofs.push({ family: o.family, key: o.key, publishedSha256: read.publishedSha256, generation: o.group.generation });
    }
    if (!code) {
      // The store settles the dispatch only when one of these reads is a witness, a layer the send changed; reads
      // that were already true before the send leave it unconfirmed (managed-publication-unconfirmed).
      try {
        store.confirmPublished({ groups: proofs, token });
        confirmed.push(...list.map(({ family, key }) => ({ family, key })));
        continue;
      } catch (e) {
        code = (e && e.code) || CODES.notSettled;
      }
    }
    unconfirmed.push(...list.map(({ family, key }) => ({ family, key, code })));
    const remedy = typeof token === 'string' && token ? `; ${publicationRemedy(scope, token)}` : '';
    const found = apart ? `: ${LAYERS_READ_APART}` : '';
    const note = apart ? captionDifferencesNote(apartReads, (l) => l.map((g) => `managed ${g.family} "${g.key}"`).join(', ')) : '';
    gate.blockScope(scope, `${list.map((g) => `managed ${g.family} "${g.key}"`).join(', ')} (its publish may have been sent and a fresh read did not prove it ended${found}${remedy}${note})`);
  }
  // After every block is in place: the observation is display-only (a second label, and the caller's context keeps the note
  // for the stop it throws), so it cannot change what was confirmed, what stays blocked, or the answer below.
  if (stopped.length) await explainCaptionSharing(captionContext || captionSharingContext(client, scope), gate, scope, stopped, 'unconfirmed', null);
  return { confirmed, unconfirmed };
}

// What a publish callback's RETURNED answer says, judged by the SDK's `publish.kind`. publishArtifact answers
//   { type, id, shipped, publish: { kind: 'submitted' } }                    - sent, answered success (no verify)
//   { ..., shipped: true,  publish: { kind: 'verified' } }                     - sent, and the SDK's own read matched
//   { ..., shipped: false, publish: { kind: 'unverifiable', reason } }         - sent, answered success, SDK read inconclusive
//   { ..., shipped: false, publish: { kind: 'failed', error } }                - the request threw (a 503 may still complete)
//   { ..., shipped: false, publish: { kind: 'notApplicable' } }                - nothing to publish: no request was made
// `shipped` is `kind === 'verified'`, so it is false on an ordinary successful publish and is never the test here.
// A success answer is read back by the caller; a failure is one whose outcome is unknown, never a definite no-start;
// a no-request kind is left to the barrier, which already knows whether a request passed its permit. A no-request kind
// beside a request that DID pass the permit, an unknown kind, or `shipped: false` with no kind at all cannot be told
// apart from a lost answer, so each fails closed as unknown. Any other answer (none, or one without `publish`) is a
// success, as before. Returns the failure to raise, or null.

// How long publishManagedScope waits before each repeated read-back of a publish whose first read does not show it yet:
// 45 s in all, as the live reads that first agreed came 42 s after the publish answered (see the read-back below).
const PUBLICATION_SETTLE_DELAYS_MS = Object.freeze([3000, 5000, 7000, 15000, 15000]);
// A caller's `settle.delaysMs` must be a list of whole, non-negative milliseconds; anything else is a mistake of the
// caller, which must not read as "no waiting" or as an unbounded wait.
function settleDelays(settle) {
  const d = settle && settle.delaysMs !== undefined ? settle.delaysMs : PUBLICATION_SETTLE_DELAYS_MS;
  if (!Array.isArray(d) || d.some((ms) => !Number.isSafeInteger(ms) || ms < 0)) throw new TypeError('settle.delaysMs must be a list of whole milliseconds');
  return d;
}
function settleSleep(settle, env) {
  if (settle && typeof settle.sleep === 'function') return settle.sleep;
  return (ms) => env.sleep(ms);
}
function publishAnswerFailure(answer, dispatched, scopeKey) {
  if (!answer || typeof answer !== 'object') return null;
  const where = scopeKey.replace(':', ' ');
  const kind = answer.publish && typeof answer.publish === 'object' ? answer.publish.kind : undefined;
  if (kind === undefined) {
    return answer.shipped === false ? codedError(PUBLICATION_UNCONFIRMED, `the publish of ${where} answered that it was not shipped, with no publish kind`, { answer }) : null;
  }
  if (PUBLISH_ANSWERED.has(kind)) return null;
  if (PUBLISH_NOT_REQUESTED.has(kind) && !dispatched) return null;
  const why = kind === 'failed' ? 'failed' : PUBLISH_NOT_REQUESTED.has(kind) ? `answered that no request was made (${kind}), but one passed the publication barrier` : `answered an unknown publish kind (${String(kind)})`;
  return codedError(PUBLICATION_UNCONFIRMED, `the publish of ${where} ${why}`, { answer });
}

/**
 * Pay the owed publication of committed `groups` ([{ family, key }]) that share `scope`, at most once:
 *   - first, an uncertain publication on the scope (a publish that may have been sent) is confirmed read-only when a
 *     fresh read proves it live (confirmUncertainPublication); one that is not proved keeps the scope blocked;
 *   - a group that owes nothing is skipped; an uncertain one (dispatching/unconfirmed) is never published again:
 *     `managed-publication-unconfirmed`; a pending attempt: `managed-settlement-pending`; a group published in another
 *     scope: `managed-not-settled`. `groups` is the debt this call dispatches and confirms, nothing more;
 *   - what the publish would put live is every committed group of `scope` in the store (coverageOf), passed or not.
 *     A corrupt or uncertain one blocks the scope for the run and stops (`managed-binding-group-invalid` /
 *     `managed-publication-unconfirmed`); a pending attempt on the scope withholds the publish, debt still owed;
 *   - `client` reads both layers of every covered group, each with its family's reader (`readers`, by default the
 *     shared LAYER_READERS of engine/managed/layer-readers.js), as { savedSha256, publishedSha256 } hashed the way the
 *     group's `publication.desiredSha256` was. A covered group whose family has no reader is never skipped: the scope is
 *     blocked for the run before anything is read or sent (`managed-publication-reader-missing`). A read that fails or
 *     lacks a hash, before anything is sent, is `managed-publication-unverified` and blocks the scope for the run: what
 *     is saved on it is not shown safe. Debt whose published layer already equals what is owed ends without a send;
 *   - a publish ships the SAVED layer of every covered group, so it is sent only while each of them is safe to put
 *     live: a group that owes a publish must have exactly its owed layer saved (debt that names no desired hash never
 *     is), and any other group a saved layer equal to its published one or to its desired hash. Otherwise
 *     `create-completion-required`, and the scope is blocked for the run, before anything is sent;
 *   - a scope the barrier withholds is not sent and its debt stays owed;
 *   - otherwise the scope is held under a fresh token, and `publish()` runs under the barrier's send permit for that
 *     token: the debt is marked dispatching at the moment the one publish request is sent, and a fresh read confirms
 *     it in one store write. A request the barrier withholds leaves the debt owed and consumes nothing; one whose
 *     publish targets are not exactly `scope` is refused unsent (`managed-publication-refused`), debt owed.
 *   - after a send, the scope stays blocked for the rest of the run unless its whole settlement is durably written:
 *     every covered group's debt confirmed, or the send recorded definitely not started. A send whose outcome is not
 *     proved is `managed-publication-unconfirmed`; a store write that fails after the send rethrows its own error.
 *     The block is set in memory, so it never depends on a store write succeeding, and a sibling's success never
 *     clears it.
 * `publish()` throws on any failure (see below); with `definiteNoStart: true` only when the request is known not to have started.
 * `readers` replaces the shared map whole (a test's fault injection); a caller's own `readLayers` is not accepted.
 * `settle` ({ delaysMs, sleep }, both optional) paces the read-back after a success answer: a read that does not show the
 * send yet is made again after each of `delaysMs` (PUBLICATION_SETTLE_DELAYS_MS by default, about 45 s in all) before the
 * send is unconfirmed; `sleep(ms)` waits (a timer by default). A test passes its own so it does not wait in real time.
 * Every `managed-publication-unconfirmed` refusal that names a durable dispatch - a group passed in `groups` whose
 * publish is already uncertain, a covered group of such a dispatch, or this call's own send left unconfirmed - carries
 * that dispatch as data, `{ dispatchToken, approval, remedy }` (managed-bindings blockedPublication: the remedy is
 * publicationRemedy(scope, dispatchToken), the approval publicationRiskApproval(scope, dispatchToken)), as runManagedFeature's
 * refusal over an earlier publish and the store's own refusals do. A send with no managed group on the scope journals
 * nothing and blocks only its run, so its refusal names no dispatch; nor does a scope blocked only by a workflow effect.
 * Answers { sent, withheld, confirmed: [{ family, key }] }: confirmed lists every group this call confirmed, a read-only
 * confirmation of an uncertain publication included.
 *
 * Every send also journals the CARRIED groups of the scope: every other covered group, whatever its publication - owed
 * and not paid by this call, confirmed, or not-needed with or without a desired hash (a maker's already-published
 * change, a no-write adoption) - with the published and saved layers read just before the send. They are marked
 * dispatching under the send's token in the same write as the debt (store.markPublishDispatch `carried`); their desired
 * intent is never changed. A send that definitely did not start returns each to the publication it had. After a success
 * answer the read-back must show the debt at its desired hash and each carried group at the saved layer it shipped, and
 * settles the send under `answered` (store.confirmPublished). A send whose outcome is not proved leaves them
 * unconfirmed, which fences the scope across runs: discovery quarantines it, no change is prepared, claimed or committed
 * over it, and only a fresh read that shows a layer the send CHANGED (debt, or a carried group whose published layer
 * differed from its saved one before the send) settles it (confirmUncertainPublication). A carry-only send over layers
 * that were already live has no such witness: it stays blocked, in every run, until the maker accepts the risk with
 * that dispatch's typed approval (store.acceptUncertainPublication, publicationRiskApproval). Nothing releases it by time.
 *
 * `carry: true` is a PLAIN publish of the scope that the barrier routed here (host/managed-scope-publisher.js): the build
 * saved something on a table a managed group publishes in and wants that table published. It is sent even when no debt
 * is owed or due, under every check above - the coverage, the reads, the drift refusal, the pending and withhold rules -
 * so a plain publish can never put a covered group's unproved saved layer live. With no debt in it, the send journals
 * every covered group as carried; when the scope has none, it writes nothing to the store, and a send whose outcome is
 * not proved still blocks the scope for the run.
 *
 * `publication`: the producer half of the build's dispatch (engine/gates/build-dispatch.js, its `permit(args, fn)` taken for
 * the lease's own view). The publish then runs under that permit instead of the barrier's (`fn` is given the permit's view),
 * and leaves only after its dispatch journal has settled: a journal that throws or rejects sends nothing, is never
 * journaled again by the fallback below, and fails the publish (managed-send-ports.js dispatchMark).
 *
 * `publish()` must THROW on any failure, and may throw with `definiteNoStart: true` only when the request is known not
 * to have started. Do not return a failure: the SDK's publishArtifact answers a failed publish as a returned
 * `{ shipped: false, publish: { kind: 'failed', ... } }`, so a callback should check it and throw. A returned answer is
 * judged by its `publish.kind`, never by `shipped` (which is true only for `verified`, so an ordinary successful
 * publish answers `shipped: false, kind: 'submitted'`): `submitted`, `verified` and `unverifiable` are a success
 * answer and are read back; `failed` is a failure whose outcome is unknown (never a no-start); a no-request kind
 * (`none`, `notApplicable`, `notRequested`) is left to the barrier, which fails closed when nothing passed its permit;
 * a no-request kind beside a request that passed the permit, an unknown kind, or `shipped: false` with no kind fail
 * closed as unknown.
 */
async function publishManagedScope({ store, barrier, scope, groups, client, readers = LAYER_READERS, publish, path = 'managed publication', newToken, carry = false, settle, publication, ...rest } = {}, env) {
  if ('readLayers' in rest) throw codedError(CODES.notSettled, 'publishManagedScope reads every covered group with its family\'s shared reader (client, engine/managed/layer-readers.js); a caller\'s readLayers is not accepted');
  if (!store || !client || typeof client.get !== 'function' || !readers || typeof readers !== 'object' || typeof publish !== 'function') throw codedError(CODES.notSettled, 'publishManagedScope needs the store, a Dataverse client to read the saved and published layers with, and the publish');
  const gate = barrier || store;
  for (const op of ['allowScope', 'blockScope', 'hold', 'release']) {
    if (typeof gate[op] !== 'function') throw codedError(CODES.notSettled, `publishManagedScope needs the publication barrier (${op})`);
  }
  const producerGate = sendPermitOf(publication);
  const want = scopeId(scope);
  if (!want) throw codedError(CODES.notSettled, 'publishManagedScope needs the table or dashboard scope it publishes');
  const waits = settleDelays(settle);
  const pause = settleSleep(settle, env);
  if (typeof store.snapshot !== 'function') throw codedError(CODES.notSettled, 'publishManagedScope needs the store\'s snapshot to see every group of the scope');
  // A publish of this scope that may have been sent is confirmed read-only first, when a fresh read proves it live; what
  // it confirms is answered with this call's own confirmations. One it cannot prove leaves the scope blocked, and the
  // checks below still refuse to send over it.
  const uncertainHere = store.snapshot().units().some((u) => !u.invalid && u.group && u.group.publication && UNCERTAIN_PUBLICATION.has(u.group.publication.state) && scopeId(u.group.publication.scope) === want);
  // The caption-sharing observation of every stop made BEFORE a send (below): one table listing at most, and its note
  // rides on whichever of those stops is thrown. A stop after the send observes afresh.
  const sharing = captionSharingContext(client, scope);
  const readConfirmed = uncertainHere ? (await confirmUncertainPublication({ store, barrier: gate, scope, client, readers, captionContext: sharing }, env)).confirmed : [];
  const owed = [];
  for (const { family, key } of groups || []) {
    const { committed, pending } = store.readGroup(family, key);
    if (pending) throw codedError(CODES.pending, `the managed ${family} "${key}" has a pending attempt`);
    const pub = committed && committed.publication;
    if (!pub || pub.state === 'not-needed' || pub.state === 'confirmed') continue;
    if (pub.state !== 'owed' || pub.dispatchToken !== null) throw attachCaptionSharing(codedError(PUBLICATION_UNCONFIRMED, `the publish of managed ${family} "${key}" may have been sent and is not confirmed; it is not sent again`, { ...blockedPublication(pub.scope, pub.dispatchToken), sent: pub.state === 'unconfirmed' }), sharing.note);
    if (scopeId(pub.scope) !== want) throw codedError(CODES.notSettled, `the managed ${family} "${key}" is published in another scope`);
    owed.push({ family, key });
  }
  if (!owed.length && carry !== true) return { sent: false, withheld: false, confirmed: readConfirmed };
  const names = (list) => list.map((g) => `managed ${g.family} "${g.key}"`).join(', ');
  const isDebt = (o) => owed.some((d) => d.family === o.family && d.key === o.key);

  const cover = coverageOf(store, scope);
  if (cover.corrupt.length) {
    gate.blockScope(scope, `${names(cover.corrupt)} (its stored group is not usable)`);
    throw codedError(CODES.groupInvalid, `${names(cover.corrupt)} shares the publish of this scope and its stored group is not usable; nothing was published`);
  }
  if (cover.uncertain.length) {
    // The unconfirmed publish of this scope the refusal names. A scope holds at most one (markPublishDispatch refuses a
    // send over an uncertain one); a covered group blocked only by a workflow effect has no publish to name.
    const blockedOn = () => {
      const pubs = cover.uncertain.map(({ family, key }) => (store.readGroup(family, key).committed || {}).publication)
        .filter((p) => p && UNCERTAIN_PUBLICATION.has(p.state) && scopeId(p.scope) === want && typeof p.dispatchToken === 'string');
      const tokens = [...new Set(pubs.map((p) => p.dispatchToken))];
      return tokens.length === 1 ? { ...blockedPublication(pubs[0].scope, tokens[0]), sent: pubs.every((p) => p.state === 'unconfirmed') } : {};
    };
    gate.blockScope(scope, `${names(cover.uncertain)} (its publish or workflow effect may have been sent and is not confirmed)`);
    throw attachCaptionSharing(((b) => codedError(PUBLICATION_UNCONFIRMED, `${names(cover.uncertain)} shares the publish of this scope and ${b.dispatchToken ? 'an earlier publish of it may still complete' : 'a change of it may have been sent and is not confirmed; no earlier publish of this scope is recorded'}; this publish was not sent`, b))(blockedOn()), sharing.note);
  }
  // A change is being made on the scope. A table's is held under that attempt's own token, as discovery holds one found at the start: an attempt prepared since (another handle, a sibling) is otherwise held by nothing, and an app write would put the table's forms live ahead of it. Its proof or retirement releases it.
  if (cover.pending.length && scope.type === 'table') for (const p of cover.pending) gate.hold(p.token, require('../support/publication-withheld-text.js').withPendingOwner(p.targets.scopes, p), p.targets.ids, `managed ${p.family} "${p.key}" (an earlier change is not yet proved)`);
  if (cover.pending.length) return { sent: false, withheld: true, confirmed: readConfirmed };
  const unread = cover.groups.filter((o) => !Object.prototype.hasOwnProperty.call(readers, o.family) || typeof readers[o.family] !== 'function');
  if (unread.length) {
    gate.blockScope(scope, `${names(unread)} (no reader of its layers)`);
    throw codedError(LAYER_READER_MISSING, `${names(unread)} shares the publish of this scope and its family has no layer reader, so its saved layer cannot be shown safe; nothing was published`);
  }

  const readAll = async (list) => {
    const out = [];
    for (const o of list) {
      let read;
      try { read = await readers[o.family](client, o.group); } catch (e) {
        throw codedError(PUBLICATION_UNVERIFIED, `the saved and published layers of managed ${o.family} "${o.key}" could not be read`, { cause: e });
      }
      if (!read || typeof read.publishedSha256 !== 'string' || typeof read.savedSha256 !== 'string') throw codedError(PUBLICATION_UNVERIFIED, `the layers of managed ${o.family} "${o.key}" answered no proof`);
      const desired = o.group.publication.desiredSha256;
      // A dashboard with captions in several languages is hashed in one of them, and its reader says beside that what is saved in all
      // (systemform-published.js readSystemFormRootLayers `savedAsProved`, `whollyPublished`); any other answer says everything by its hashes.
      const savedEqual = typeof desired === 'string' && read.savedSha256 === desired && read.savedAsProved !== false;
      // Owed debt ships only its own saved layer. Anything else may stay as it is live, or be what it last desired. Captions this account is not shown published
      // (`captionsUnseen`) never prove it live: it is then safe only as the row its recorded publication, or a dashboard's proof, was made of.
      const live = read.savedSha256 === read.publishedSha256 && read.whollyPublished !== false && (!read.captionsUnseen || read.savedAsProved === true);
      const safe = o.group.publication.state === 'owed' ? savedEqual : savedEqual || live;
      // A reader's caption diagnostic (systemform-published.js readSystemFormLayers) rides beside the hashes for the
      // message of a stop only: no decision below reads it, and every store write projects its own fields.
      const diagnostic = read.captionDifferences !== undefined ? { captionDifferences: read.captionDifferences } : {};
      out.push({ ...o, savedSha256: read.savedSha256, publishedSha256: read.publishedSha256, equal: read.publishedSha256 === desired, paid: read.publishedSha256 === desired && read.whollyPublished !== false && !read.captionsUnseen, safe, unseen: read.captionsUnseen === true, unrecorded: !safe && read.captionsUnseen === true && typeof desired !== 'string', ...diagnostic });
    }
    return out;
  };

  let before;
  try {
    before = await readAll(cover.groups);
    // The published read answers one language or another from read to read: one that is unsafe only for that is read again before it stops the publish.
    const unsettled = (o) => !o.safe && o.unseen && o.group.publication.state !== 'owed';
    for (let attempt = 0; attempt < waits.length && before.some(unsettled); attempt += 1) {
      await pause(waits[attempt]);
      const again = await readAll(before.filter(unsettled));
      before = before.map((o) => again.find((a) => a.family === o.family && a.key === o.key) || o);
    }
  } catch (e) {
    // Nothing is sent, but what is saved on the scope is not shown safe: no sibling may publish it either.
    gate.blockScope(scope, `${names(cover.groups)} (its layers could not be read before the publish)`);
    throw e;
  }
  const debt = before.filter(isDebt);
  const already = debt.filter((o) => o.paid);
  if (already.length) store.confirmPublished({ groups: already.map((o) => ({ family: o.family, key: o.key, publishedSha256: o.publishedSha256, ...(o.family === 'chart' ? { generation: o.group.generation } : {}) })), token: null });
  const confirmedSoFar = () => [...readConfirmed, ...already.map(({ family, key }) => ({ family, key }))];
  const due = debt.filter((o) => !o.paid);
  if (!due.length && carry !== true) return { sent: false, withheld: false, confirmed: confirmedSoFar() };
  const drifted = before.filter((o) => !o.safe);
  if (drifted.length) {
    // A saved layer on the scope is not one the store proved: publishing would put someone else's change live.
    // Nothing is sent, the debt stays owed, and the scope is withheld for the run.
    // One an earlier release bound has no record of what is live (`unrecorded`): nobody is then said to have changed it, and a build that settles it writes the record.
    const changed = drifted.filter((o) => !o.unrecorded);
    gate.blockScope(scope, `${names(drifted)} (${changed.length ? 'its saved layer is not the one the store proved' : 'this folder has no record of what is published on it'})`);
    if (!changed.length) {
      const it = drifted.length > 1 ? 'them' : 'it';
      throw await explainCaptionSharing(sharing, gate, scope, drifted, 'drift', codedError(CODES.completion, `this folder has no record yet of what is published on ${names(drifted)}, and this account is not shown it in a language it can compare, so the publish of its ${want.replace(':', ' ')} was not sent: it would put a change somebody saved there live unseen. Run the build once with ${it} declared in the app spec's forms, which records it, then run this build again`));
    }
    // Say what was found and the way out, not only the store's view of it. The usual case is a change a maker saved in the
    // form designer and has not published: its saved layer differs from the published one, and only the maker can decide
    // whether it goes live. A saved layer that equals the published one but not the proved one was published by someone
    // else already; the next build reads it afresh and names what it would overwrite.
    const unseen = changed.every((o) => o.unseen);
    const unpublished = unseen || changed.some((o) => o.savedSha256 !== o.publishedSha256);
    const remedy = unpublished
      ? 'In the maker, publish that change if it should be kept, or undo it there and save, then run the build again'
      : 'Run the build again: it reads the saved layer afresh and names any change it would overwrite';
    const stop = codedError(CODES.completion, `${names(changed)} has a saved change this build did not make${unseen ? ', and this account is not shown whether it is published' : unpublished ? ' and that is not published' : ''} (its saved layer is not the one its managed group proved), so the publish of its ${want.replace(':', ' ')} was not sent: it would put that change live. ${remedy}`);
    // The scope is blocked and the stop is built: only now are the other forms of the table that share a drifted form's
    // cell observed, for a note beside this message (the publish-or-undo advice above may not be enough for them).
    throw await explainCaptionSharing(sharing, gate, scope, drifted, 'drift', stop);
  }
  if (!gate.allowScope(scope, path)) return { sent: false, withheld: true, confirmed: confirmedSoFar() };

  const token = typeof newToken === 'function' ? newToken() : env.newToken();
  const covered = due.map(({ family, key }) => ({ family, key }));
  // A publish ships the saved layer of EVERY covered group, not only the debt it pays, so every other covered group is
  // carried, whatever its publication: owed and not paid here, confirmed, or not-needed (a null desired hash included -
  // a maker's already-published change, a no-write adoption). Each is journaled with the debt under the same token
  // before the send, with the published and saved layers read just above, and keeps its publication and desired hash
  // as committed. A send whose answer is lost therefore fences the scope across runs like debt does (quarantined, never
  // prepared or claimed over, never sent again) until a read shows a layer the send changed, or the maker accepts the
  // risk. Every covered group was shown safe to put live above (drifted), so none is skipped.
  const carriedReads = before.filter((o) => !due.includes(o));
  const carried = carriedReads.map(({ family, key, group, publishedSha256, savedSha256 }) => ({ family, key, generation: group.generation, publishedSha256, savedSha256 }));
  // The read-back reads a carried group again only when its published layer differed from its saved one: the send must
  // change it, so its read is evidence. Any other was live as saved already, so a read after the send could tell
  // nothing; after a success answer it settles with the read from before the send, and no request is added.
  const readBack = carriedReads.filter((o) => o.publishedSha256 !== o.savedSha256);
  const liveAlready = carriedReads.filter((o) => !readBack.includes(o));
  const records = covered.length > 0 || carried.length > 0;
  const label = covered.length ? names(covered) : `the saved changes on ${want.replace(':', ' ')}`;
  const journal = () => (records ? store.markPublishDispatch({ groups: covered, carried, scope, token }) : undefined);
  const note = (outcome) => { if (records) store.notePublishOutcome({ token, outcome }); };
  // A send this call journaled and left unconfirmed blocks the scope across runs: its refusal names that dispatch. One
  // with nothing to journal (no managed group on the scope) blocks only this run, and has no dispatch to accept.
  const journaled = () => (records ? { ...blockedPublication(scope, token), sent: dispatched } : {});
  let dispatched = false;
  let withheld = false;
  let refused = false;
  let failure = null;
  // The journal's own failure at the send, kept whatever `publish()` does with it. The barrier spends the permit before
  // it calls onDispatch, so after a throw here nothing more is sent under this permit (a second publish is answered a
  // local 409, "sent once"); a publisher that swallows the throw must not reach the no-request fallback below, which would
  // journal the dispatch again and record a publish nobody sent as unconfirmed. It is consulted only there: a failure the
  // publisher reports itself (thrown or answered) still wins with its own code and message, as it did before. The throw says nothing about the store:
  // the write may not have started (the publication is still owed) or may have landed before it threw (the dispatch is
  // recorded, uncertain, under its token) - so it is propagated as it is, never read as "not sent" and never undone.
  let markError = null;
  let permitted = null;
  // True only once the send's whole settlement is durably written: every debt confirmed, or the send recorded as
  // definitely not started. Until then a dispatched send leaves the scope blocked (see `finally`).
  let settled = false;
  gate.hold(token, [scope], cover.groups.map((o) => o.group.root.id), `${label} (its publish is being sent)`);
  try {
    try {
      const permit = {
        token,
        scope,
        // Durable at the send, after the last check: a failure to record it means the publish is not sent (dispatchMark).
        onDispatch: dispatchMark(journal, Boolean(publication), (e) => { markError = e; }, () => { dispatched = true; }),
        onWithheld: () => { withheld = true; },
        onRefused: () => { refused = true; },
      };
      // The barrier's permit rides on the publish request itself: `publish(undefined, view)` sends through `view(client or sdk)`,
      // scoped with the permit's facets (sendPermitFacets, run-scope-gates.js scopedView), and the permit ends with this publish (`finally`, so ending it
      // schedules nothing the send did not). The producer half's permit (`publication`) runs the publish under its own lease's view
      // instead. The barrier's member is read here, at the send and after the hold, as it always was (its kind, then the call): a
      // host may offer it only while its hold exists, and a call with nothing owed returned above without reading it. A gate
      // offering neither permit is refused here, before the publisher runs: nothing is journaled or sent, and the hold ends
      // (`finally`). No gate's own withSendPermit runs the publish in their place, so no publish leaves outside a run's view.
      if (!producerGate && typeof gate.sendPermitFacets !== 'function') throw codedError(CODES.notSettled, 'publishManagedScope needs the publication barrier (sendPermitFacets) or the producer\'s send permit');
      const answer = await (producerGate ? producerGate.withSendPermit(permit, publish) : (permitted = gate.sendPermitFacets(permit), publish(undefined, (target) => scopedView(target, permitted.facets))));
      // `publish()` must throw on any failure, but a callback that only awaits the SDK's publishArtifact gets its
      // answer RETURNED, so it is judged here by `publish.kind`, never by `shipped` (see publishAnswerFailure).
      const refusal = publishAnswerFailure(answer, dispatched, want);
      if (refusal) failure = refusal;
    } catch (e) {
      failure = e;
    } finally {
      if (permitted) permitted.end();
    }
    if (!dispatched) {
      if (withheld) return { sent: false, withheld: true, confirmed: confirmedSoFar() };
      if (refused) throw codedError(PUBLICATION_REFUSED, `the publish of ${label} named other publish targets than its ${want.replace(':', ' ')}; it was not sent`, failure ? { cause: failure } : undefined);
      if (failure) throw failure;
      if (markError) throw markError;
      // `publish()` finished without its request passing the permit: it was sent some other way, or not at all, and
      // nothing can show which. Fail closed, as for a lost answer.
      gate.blockScope(scope, `${label} (its publish was not sent through the barrier)`);
      journal();
      note('unconfirmed');
      throw codedError(PUBLICATION_UNCONFIRMED, `the publish of ${label} did not pass the publication barrier, so whether it was sent is unknown`, journaled());
    }
    if (failure) {
      if (failure.definiteNoStart === true) {
        note('definite-no-start');
        settled = true;
        throw codedError(failure.code || CODES.notSettled, `the publish of ${label} did not start`, { cause: failure });
      }
      gate.blockScope(scope, `${label} (its publish may have been sent and is not confirmed)`);
      note('unconfirmed');
      const locked = require('../transport/retry-policy.js').lockRefusalText(failure); throw codedError(PUBLICATION_UNCONFIRMED, `the publish of ${label} failed${locked} and may still complete; ${locked ? 'run the build again once that customization has ended: ' : ''}${publicationRemedy(scope, token)}`, { cause: failure, ...journaled() });
    }
    // A success answer is not proof the content is live: read it back. A read that fails or still differs leaves the
    // debt unconfirmed and the scope blocked, and it is never sent again. Debt must show its desired hash; a carried
    // group the saved layer the send shipped (read just before it).
    let after;
    try {
      after = await readAll([...due, ...readBack]);
    } catch (e) {
      gate.blockScope(scope, `${label} (its publish was sent and could not be read back)`);
      note('unconfirmed');
      throw codedError(PUBLICATION_UNCONFIRMED, 'the publish was sent and its published layer could not be read back', { cause: e, ...journaled() });
    }
    const shipped = (o) => {
      const sent = carriedReads.find((c) => c.family === o.family && c.key === o.key);
      return sent ? o.publishedSha256 === sent.savedSha256 : o.equal;
    };
    // The published read straight after the publish answers can still show the layer as it was being rewritten, so a
    // read that does not show the send yet is read again, a bounded number of times (settle.delaysMs, about 45 s in
    // all), before the send is called unconfirmed. Live-measured on a declared dashboard: PublishXml answered success
    // (after 7-32 s), and the published read 0.1 s later held a tile's cell caption empty, or as a name the platform
    // derives (the tile's view's), each in the published layer only:
    //   saved      <label description="Own host frame" languagecode="1033" />   <label description="Open work orders" languagecode="1033" />
    //   published  <label description="" languagecode="1033" />                 <label description="Work Orders" languagecode="1033" />
    // while the reads 42 s and 54 s later were the saved layer exactly. That caption is in a language both layers return,
    // so it is never set aside: only waiting tells a rewrite in flight from a publish that did not ship. Each read
    // must still show exactly what was shipped - a layer that never comes to equal it stays unconfirmed after the last
    // read, as before - and a read that fails is unconfirmed at once (fail closed). Only the reads that do not show the
    // send yet are made again: a read that showed it is evidence already.
    for (let attempt = 0; attempt < waits.length && after.some((o) => !shipped(o)); attempt += 1) {
      await pause(waits[attempt]);
      const again = after.filter((o) => !shipped(o));
      let reread;
      try {
        reread = await readAll(again);
      } catch (e) {
        gate.blockScope(scope, `${label} (its publish was sent and could not be read back)`);
        note('unconfirmed');
        throw codedError(PUBLICATION_UNCONFIRMED, 'the publish was sent and its published layer could not be read back', { cause: e, ...journaled() });
      }
      after = after.map((o) => (again.includes(o) ? reread[again.indexOf(o)] : o));
    }
    if (after.some((o) => !shipped(o))) {
      gate.blockScope(scope, `${label} (its publish was sent and the published layer does not show it)`);
      note('unconfirmed');
      const unshown = after.filter((o) => !shipped(o));
      const stillSaved = unshown.every((o) => {
        const sent = carriedReads.find((c) => c.family === o.family && c.key === o.key);
        return o.savedSha256 === (sent ? sent.savedSha256 : o.group.publication.desiredSha256);
      });
      const message = `the publish was sent and the published layer does not show what it shipped${stillSaved ? `: ${names(unshown)} ${LAYERS_READ_APART}` : ''}`;
      const stop = codedError(PUBLICATION_UNCONFIRMED, stillSaved ? message + captionDifferencesNote(unshown, names) : message, journaled());
      // Recorded unconfirmed and blocked above; the observation is made after the send, so it reads afresh (a new context).
      throw await explainCaptionSharing(captionSharingContext(client, scope), gate, scope, unshown, 'unconfirmed', stop);
    }
    // One atomic write settles the whole send, so no run can see some of it confirmed and not the rest. `answered`:
    // this invocation dispatched the publish and it answered success, which a later run can never claim.
    if (records) store.confirmPublished({ groups: [...after, ...liveAlready].map((o) => ({ family: o.family, key: o.key, publishedSha256: o.publishedSha256 })), token, answered: true });
    settled = true;
    // A carried group was confirmed before this call and stays so: `confirmed` keeps listing the debt this call settled.
    return { sent: true, withheld: false, confirmed: [...readConfirmed, ...[...already, ...due].map(({ family, key }) => ({ family, key }))] };
  } finally {
    // Fail closed after a send: whatever threw - a confirmation, an outcome write, a read - the scope stays blocked for
    // the run unless the settlement above was written whole. The block is in memory, so it cannot fail the way the
    // store write did. Then only this publication's own hold ends; every block stays for the run.
    if (dispatched && !settled) gate.blockScope(scope, `${label} (its publish ${failure && failure.definiteNoStart === true ? 'did not start' : 'was sent'} and its outcome is not recorded)`);
    gate.release(token);
  }
}
/**
 * One instance of the contract over `host` (see the head of this file), whose members are taken once, here. Answers the impure
 * half of the library's surface: runManagedFeature, createAttemptSendObserver, confirmUncertainPublication, publishManagedScope,
 * settleSleep and withWorkflowEffect over the host's ports and this instance's passedOnce table, and the host's answer rules as they are.
 */
// One read of `holder[key]`; a holder that is not an object, or a read that throws (a getter, a revoked Proxy), answers undefined.
function readOnce(holder, key) {
  if (holder === null || (typeof holder !== 'object' && typeof holder !== 'function')) return undefined;
  try { return holder[key]; } catch { return undefined; }
}
const MEMBERS = { answers: ['notStartedAnswer', 'dataverseErrorCode', 'receiptOwns', 'createAnswered', 'receiptRefused', 'plainGuid'], workflowEffect: ['withWorkflowEffectView'] };

function createManagedFeatureContract(host) {
  // Every port and every member is read once, here, and the whole host is judged before anything is made: one PORT_MISSING names
  // all that is missing, null, not a function or whose read throws (engine/support/required-ports.js), never a raw getter
  // exception or a TypeError met mid-run. The answer rules and withWorkflowEffectView are kept as the host's own functions,
  // unbound - the library re-exports the very functions and they are called bare - and each top-level port is bound to `host`,
  // as takePorts over the host itself would bind it.
  const given = {};
  for (const name of ['receiptStore', 'defaultTransport', 'sleep', 'newToken', 'workflowEffect', 'checkDeclaration', 'answers']) {
    const port = readOnce(host, name);
    given[name] = typeof port === 'function' ? bind.call(port, host) : port;
  }
  const missing = [];
  let ports = null;
  try {
    ports = takePorts('createManagedFeatureContract', given, { receiptStore: null, defaultTransport: null, sleep: null, newToken: null, checkDeclaration: null });
  } catch (e) {
    if (!e || e.code !== PORT_MISSING) throw e;
    missing.push(...e.ports);
  }
  const members = {};
  for (const [group, names] of Object.entries(MEMBERS)) {
    for (const name of names) {
      const fn = readOnce(given[group], name);
      if (typeof fn === 'function') members[name] = fn;
      else missing.push(`${group}.${name}`);
    }
  }
  if (missing.length) throw portMissing(`createManagedFeatureContract: the host must supply ${missing.join(', ')}`, missing);
  const { notStartedAnswer, dataverseErrorCode, receiptOwns, createAnswered, receiptRefused, plainGuid, withWorkflowEffectView } = members;
  const env = Object.freeze({
    receiptStore: ports.receiptStore,
    defaultTransport: ports.defaultTransport,
    sleep: ports.sleep,
    newToken: ports.newToken,
    withWorkflowEffectView,
    checkDeclaration: ports.checkDeclaration,
    answers: Object.freeze({ notStartedAnswer, receiptOwns, createAnswered, receiptRefused, plainGuid }),
    passedOnce: new WeakMap(),
  });
  return Object.freeze({
    runManagedFeature: (args, reclaim = null) => runManagedFeature(args, reclaim, env),
    createAttemptSendObserver: () => createAttemptSendObserver(env),
    confirmUncertainPublication: (options) => confirmUncertainPublication(options, env),
    publishManagedScope: (options) => publishManagedScope(options, env),
    settleSleep: (settle) => settleSleep(settle, env),
    withWorkflowEffect: (args, fn) => withWorkflowEffect(args, fn, env),
    notStartedAnswer,
    dataverseErrorCode,
    receiptOwns,
    createAnswered,
    receiptRefused,
  });
}

module.exports = {
  createManagedFeatureContract,
  PUBLICATION_UNVERIFIED,
  publishAnswerProvesPublication,
  PUBLICATION_UNCONFIRMED,
  PUBLICATION_REFUSED,
  LAYER_READER_MISSING,
  CREATION_RECORD_UNSETTLED,
  attemptProvenUnsent,
  rowsCreatedByAttempt,
  existingRowDispatches,
  editSwitchRequired,
  WORKFLOW_EDIT_REFUSED,
  WORKFLOW_EFFECT_FULFILLED,
  settleDelays,
  PUBLICATION_SETTLE_DELAYS_MS,
};
