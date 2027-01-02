'use strict';
// The workspace a declared dashboard's settle and publish read and write through, and the isolated one they move to when the
// maker's workspace holds this build's own create draft (dashboard-reconcile.js preflightDashboard).
//
// WHY ISOLATED, AND NOT A REFRESH OF THE COPY. A run can stop after the service acknowledged a dashboard's create (the receipt
// is in the binding store) and before the SDK recorded the copy as synced, so the next run finds the copy "edited". When that
// copy is, whole, exactly the draft the receipt was recorded for, the next run may recover the create. It must not do that by
// reading the copy's hash and then fetching over it (`fetchArtifact(..., { overwrite: true })`): another local writer can edit
// the copy between the two, and the build's lease does not exclude it. So the copy is never written: the settle (its reads,
// proof and any later write) and the publish run in a fresh workspace of their own, made through the maker SDK handed in (makerSdk; on Node, host/maker-sdk.js) over the
// SAME already-gated HTTP client, instance and language (and the solution header only if the source has one). No second
// auth client, retry budget, send observer or barrier is made. The isolated folder is removed when the callback ends; the
// maker's copy stays as it was, and refreshing it is left to the maker.
//
//   await withDashboardWorkspaceScope({ sourceSdk: provision }, async (scope) => {
//     const settled = await settleDeclaredDashboard({ ..., sdk: provision, workspaceScope: scope });
//     await publishDeclaredDashboard({ ..., sdk: scope.currentSdk });
//   });
const { takePorts } = require('../../support/required-ports.js');
const { textSha256 } = require('./text-digest.js');
const { authorizeFlag } = require('../../contract/cli-failure.js');
const { dashboardCreateAcknowledged } = require('../../managed/binding-facts.js');
const { disposeSdk } = require('../../transport/sdk-lifetime.js');
const { canonicalJson, withWriteReceipt } = require('../../contract/declared-reconcile.js');
const { incomplete, refusingRunner, boundRunner } = require('../../managed/bound-runner.js');
// Loaded lazily, by the one accessor below: only a declared dashboard's retained create copy is read through it, and a
// default build must not load the stable-identity modules creates-local.js depends on (creates-port.test.js).
const createsLocal = () => require('../../managed/creates-local.js');
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them

const KIND = 'dashboard';

/**
 * The maker's copy at `id`, read only locally: a pending create's draft, or a synced copy with edits (the SDK does not
 * refresh a dirty copy on a read). Anything else - a clean copy, which a read could refresh over, none, or one the SDK
 * cannot read consistently - answers null (creates-local.js readLocalCreateState). preflightDashboard reads it the same way.
 */
async function localCopy(sdk, id, pendingOnly = false) {
  const local = await createsLocal().readLocalCreateState(sdk, KIND, id);
  if (local.state === 'pending') return local.draft;
  if (local.state === 'synced' && local.dirty && !pendingOnly) return await familiesOf(sdk).session.getArtifact(KIND, id);
  return null;
}

const unsent = (message, id) => Object.assign(new Error(message), { code: 'create-completion-required', category: 'workspace-copy-unsent-edits', id });
const changedSource = (id) => unsent(`the local copy of dashboard ${id} changed while the build recovered its create; the copy was kept as it is and nothing was bound. Run the build again`, id);

// RECOVERING A CREATE WHOSE ANSWER WAS LOST, BY ADOPTION. The receipt says the build dispatched the create of `id` from the draft
// hashing to `draftSha256`, and no answer acknowledged it. Only the maker can say the row at that id is the one to keep (`adopt:dashboard:<key>`);
// the grant adopts, never creates again: the copy must still be, whole, that pending create draft (a synced copy with edits is the maker's) and the
// row must read present. The adoption commit records the draft's digest (dashboard-retained-draft.js), so the next build isolates the same copy.
// Every refusal keeps the copy, the receipt and the attempt as they are, and sends nothing.
const retainedDraft = () => require('../../managed/dashboard-retained-draft.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const sha = (v) => textSha256(canonicalJson(v));
const refused = (key, id, why) => unsent(`the workspace copy of dashboard "${key}" at ${id} ${why}. Nothing was sent, adopted or bound. Keep the workspace copy and check that ID, then save the copy's edits into the spec or discard the copy before running the build again`, id);
// The hash of the maker's copy at `id` read as a still-pending create, never as a dirty synced copy; none when unreadable.
const pendingDraft = (sdk, id) => createsLocal().readLocalCreateState(sdk, KIND, id).catch(() => ({ state: 'unreadable' }))
  .then((local) => ({ dirty: local.state === 'synced' && !!local.dirty, hash: local.state === 'pending' && local.draft && typeof local.draft === 'object' ? sha(local.draft) : null }));

// The words of a refusal or a stop that name the maker's next step, made over the three functions they read: the approval flag's spelling
// (cli-failure.js authorizeFlag), the words for a create the service protection limits refused (dashboard-create-reopen.js
// rateLimitedWords) and whether a create receipt was acknowledged (binding-facts.js dashboardCreateAcknowledged). Before the move the
// library looked each of them up on its sibling module at the call, so the Node route hands in functions that still do; a host without
// one hands in the engine's own. The module's own set (below) reads the engine's.
function recoveryWords(deps) {
  const adoptFlag = (key) => (0, deps.authorizeFlag)(`adopt:dashboard:${key}`);
  const absentAt = (key, id) => unsent(`Dashboard '${key}' was not found at ${id} in either the saved or published layer. The earlier create may still complete. No new create was sent. To keep this copy, wait and run the build again with ${adoptFlag(key)} to check for the row and adopt it if it matches. To try creating it again instead, back up any local work, discard only this dashboard's local copy using the maker SDK's deleteArtifact('dashboard', '${id}'), then rerun the unchanged spec without the adoption approval. Keep the binding store; do not delete the dashboard in Dataverse or clear the workspace.`, id);
  /** The unsent-edits refusal's message when the copy at `id` in `sdk`'s workspace is, unedited, the draft of a create whose answer was lost (only then can the approval adopt it); undefined otherwise. */
  async function unsentCopyMessage(key, id, pending, sdk) {
    if (!pending || !pending.root || guid(pending.root.id) !== id || !retainedDraft().unacknowledgedCreateReceipt(pending) || (await pendingDraft(sdk, id)).hash !== pending.dashboardCreate.draftSha256) return undefined;
    return `the workspace copy of dashboard "${key}" is this build's create draft for ${id}. The build could not confirm that create, so it may have been carried out; no second create was sent. Keep the workspace copy and check dashboard ${id}; if it is the dashboard you want, run the build again with ${adoptFlag(key)} to adopt it`;
  }

  /** dashboard-reconcile.js applyDashboard's message for a write whose outcome the SDK did not report; `failure` is the push's own (pushChecked), whose 429 is worded by what it and the store prove (dashboard-create-reopen.js rateLimitedWords). */
  const unknownWriteMessage = (s, r, failure) => unknownWrite(s, r, failure).words;
  // The stop for a dashboard push whose outcome is unknown, built with the reconciler's own `stop`. A create the store proves never started
  // stops without the push's write receipt: that receipt's 'not known: dashboard <id>' would contradict the proof.
  const unknownWriteStop = (s, r, pushed, stop) => {
    const said = unknownWrite(s, r, pushed.failure);
    return said.refused ? stop('dashboard-write-unknown', said.words) : withWriteReceipt(stop('dashboard-write-unknown', said.words), pushed);
  };
  // The same, with whether the store proved the create never started (`refused`): a stop that says so carries no write receipt, whose
  // "not known: dashboard <id>" would contradict "No attempt created the row".
  function unknownWrite({ key, store }, { id, create }, failure) {
    if (!create) return { words: `Run the same command again: it reads the dashboard first, and goes on, or shows what is there and asks. The build could not confirm the edit of dashboard '${key}' at ${id}, and it may have been applied.` };
    let pending = null, effects;
    try { ({ pending = null, effects } = store.readGroup(KIND, key)); } catch { /* an unreadable store holds no usable receipt */ }
    const limited = (0, deps.rateLimitedWords)(failure, key, id, pending, effects); if (limited && limited.refused) return { words: limited.words, refused: true };
    const named = !!pending && !!pending.root && guid(pending.root.id) === guid(id);
    if (named && (0, deps.dashboardCreateAcknowledged)(pending)) return { words: `Dataverse acknowledged the create of dashboard '${key}' at ${id}, but the build did not finish this step. Keep the workspace copy and run the build again to check that ID.` };
    const unconfirmed = limited ? `${limited.words} Check that ID.` : `The build could not confirm the create of dashboard '${key}'. It may exist at ${id}. The build stopped rather than sending another create to find out. Keep the workspace copy and check that ID.`;
    return { words: named && retainedDraft().unacknowledgedCreateReceipt(pending) ? `${unconfirmed} If it is the dashboard you want to adopt, run the build again with ${adoptFlag(key)}.` : unconfirmed };
  }
  return { adoptFlag, absentAt, unsentCopyMessage, unknownWriteMessage, unknownWrite, unknownWriteStop };
}
// The engine's own set: the create reopen is required at the call, as before, because it requires this module's neighbours in turn.
const ownWords = recoveryWords({
  authorizeFlag,
  rateLimitedWords: (...args) => require('./dashboard-create-reopen.js').rateLimitedWords(...args),
  dashboardCreateAcknowledged,
});
const { unsentCopyMessage, unknownWriteMessage, unknownWrite, unknownWriteStop } = ownWords;

// The managed runners a family's build site takes from the engine route's carrier (`callInputs.bound`, sealed by the engine
// entry: `runners(base)` for a lease base's bound runner, `workspaces(scope)` for a workspace scope's coordinator, both
// engine/build/managed-lifecycle.js). A carrier handed at all IS the engine route, so a site never falls back from it to
// the ambient contract (runManagedFeature: unwindowed and unobserved) or to the family's own sends: a carrier that cannot answer
// what the site needs is an incomplete composition, and the site gets a runner that refuses every attempt through the family's
// own halt factory, coded, before anything is prepared, marked or sent. Sites call these only when a carrier is handed, so
// today's route (no carrier) never reaches them. A lease base's bound runner and the refusing runner read nothing but the carrier,
// so they are in engine/managed/bound-runner.js (a declared form's base runner, no scope of its own, is one); the coordinator stays beside
// the workspace scope because a dashboard scope's coordinator is one of them.

const refusingCoordinator = (err) => Object.freeze({ register() {}, close() {}, runFeature: refusingRunner(err) });

/**
 * The facet a declared dashboard's publish works through on the engine route: the one argument the lease's permit hands its
 * work (the selected workspace forked over the permit's child, engine/build/dashboard-facet.js). A permit that hands none
 * is an incomplete composition, refused coded before anything is fetched or sent, never answered by the SDK the publish was given.
 * @param {*} facet
 * @returns {{fetchArtifact: Function, publishArtifact: Function}}
 */
function permitFacet(facet) {
  if (facet && typeof facet.fetchArtifact === 'function' && typeof facet.publishArtifact === 'function') return facet;
  throw incomplete('its permit hands the publish no workspace facet');
}

const guid = (v) => (typeof v === 'string' ? v.replace(/[{}]/g, '').toLowerCase() : '');

/**
 * The dashboard workspace scope a declared dashboard's build opens on the engine route. It names its declared create target -
 * the catalog row a create of it makes (dashboard-reconcile.js resolveCreate) - only when its settle can create: no committed
 * group binds it, the spec pins no id, its name found no row, and a pending attempt, if any, is that same row's. The lease then
 * answers each of its selections the dry create of that row, and refuses a permit or a receipt of any other row.
 * @param {{purpose: string, operation: string, base: string}} scope
 * @param {{group: object|null, pinned: *, found: *, catalog: object, key: string}} declared
 * @returns {{purpose: string, operation: string, base: string, target?: string}}
 */
function declaredScope(scope, { group, pinned, found, catalog, key }) {
  if ((group && group.committed) || pinned || found) return scope;
  let target;
  try { target = guid(catalog.identityFor(KIND, key).derivedId); } catch { return scope; }
  const pending = group && group.pending && group.pending.expected ? guid(group.pending.expected.rootId) : '';
  return target && (!pending || pending === target) ? { ...scope, target } : scope;
}

/**
 * The four members of a selection's face a declared dashboard's publish is handed (publishDeclaredDashboard's publication):
 * never its `dry`, which is the declared create's alone.
 * @param {{ready: Function, receiptReady: Function, receipt: Function, permit: Function}} face
 */
const publisherOf = (face) => Object.freeze({ ready: face.ready, receiptReady: face.receiptReady, receipt: face.receipt, permit: face.permit });

/**
 * One recovery workspace: the scopes it opens and what each scope holds (its runner, its publication, a recovered draft) are kept by
 * the instance, never by this module, so two instances share nothing. A host makes one and keeps it for as long as those scopes may
 * be asked of: a scope opened through one instance is not known to another.
 *   makerSdk  { load() }        the maker SDK module (createMakerSdk, createNodeWorkspaceStorage), loaded when an isolate is made
 *                               and only then, unless the scope's caller hands its own (`deps.makerSdk`)
 *   flags     { authorizeFlag }               the spelling of the approval a refusal names (contract/cli-failure.js)
 *   reopen    { rateLimitedWords }            the words for a create the service protection limits refused (dashboard-create-reopen.js)
 *   facts     { dashboardCreateAcknowledged } whether a create receipt was acknowledged (managed/binding-facts.js)
 *   scratch   { make, remove }  the isolate's throwaway folder (engine/ports/writer.js `scratch`): made after the arguments and the
 *                               source's connection are checked, removed when the scope ends (a failed removal is not the
 *                               scope's failure) or at once when the isolate cannot be made
 * @param {{ makerSdk: { load: Function }, scratch: { make: Function, remove: Function }, flags: { authorizeFlag: Function },
 *   reopen: { rateLimitedWords: Function }, facts: { dashboardCreateAcknowledged: Function } }} ports
 */
function createDashboardRecoveryWorkspace(ports) {
  const { makerSdk, scratch, flags, reopen, facts } = takePorts('createDashboardRecoveryWorkspace', ports, {
    makerSdk: ['load'], scratch: ['make', 'remove'], flags: ['authorizeFlag'], reopen: ['rateLimitedWords'], facts: ['dashboardCreateAcknowledged'],
  });
  const { absentAt, unsentCopyMessage, unknownWriteMessage, unknownWrite, unknownWriteStop } = recoveryWords({
    authorizeFlag: flags.authorizeFlag, rateLimitedWords: reopen.rateLimitedWords, dashboardCreateAcknowledged: facts.dashboardCreateAcknowledged,
  });
  // The bound runner of each scope opened over a coordinator (runnerOf below).
  const runners = new WeakMap();
  // The lease's publication a coordinator was answered with (boundCoordinator), and so of each scope opened over it: a scope's
  // declared create reads its own selection's face from it on the engine route only (createWiring).
  const publications = new WeakMap();

  // The scope a recovered (or carried) draft is isolated in, with that draft: { id, draftSha256 }.
  const retained = new WeakMap();
  const retain = (scope, id, draftSha256) => { retained.set(scope, { id, draftSha256 }); return draftSha256; };

  // dashboard-reconcile.js retainedCreateDraft, for a copy no acknowledged create explains: the draft hash to isolate it under (an adopted
  // root's carried digest, or an approved recovery proved here), null for today's refusal, or a coded stop of its own. `presence` is
  // systemform-published.js readSystemFormRootPresence: an inconclusive read throws; only absent in both layers is absent.
  async function retainedAdoption(s, id, { committed, pending }, presence) {
    const { key, workspaceScope: scope } = s;
    const { unacknowledgedCreateReceipt, retainedDigestOf } = retainedDraft();
    let draftSha256 = committed && guid(committed.root.id) === id ? retainedDigestOf(committed.records.find((x) => x.kind === KIND && x.key === key)) : null;
    if (committed) return draftSha256 && (await pendingDraft(scope.sourceSdk, id)).hash === draftSha256 ? retain(scope, id, draftSha256) : null;
    if (s.adoptApproved !== true || !pending || !pending.root || pending.baseGeneration !== null) return null;
    if (guid(pending.root.id) !== id) throw refused(key, id, `is not at ${guid(pending.root.id)}, the ID this build's create receipt names`);
    if (!unacknowledgedCreateReceipt(pending)) throw refused(key, id, 'cannot be adopted as this build\'s create draft: no usable create receipt of this build names that ID as sent');
    draftSha256 = pending.dashboardCreate.draftSha256;
    const local = await pendingDraft(scope.sourceSdk, id);
    if (local.hash !== draftSha256) throw refused(key, id, local.dirty ? 'holds edits made after the workspace saved it, not this build\'s pending create draft' : 'is no longer the draft this build sent in its create');
    if ((await presence(requestClientOf(scope.sourceSdk), id)) === 'absent') throw absentAt(key, id);
    return retain(scope, id, draftSha256);
  }

  /** The recovered draft's digest, asked of the store on the proof's root record when that record is the isolated draft's. */
  function requestRetainedDigest(s, attempt, rec) {
    const draft = retained.get(s.workspaceScope);
    if (draft && guid(rec.id) === draft.id && retainedDraft().unacknowledgedCreateReceipt(attempt) && attempt.dashboardCreate.draftSha256 === draft.draftSha256) rec.partsSha256 = { ...rec.partsSha256, [retainedDraft().DIGEST_PART]: draft.draftSha256 };
  }

  // A recovered draft's row the create's resume reads absent (it was present at preflight): a stop, never a second create.
  const requireRetainedPresent = (s, id) => { if (retained.has(s.workspaceScope)) throw absentAt(s.key, guid(id)); };

  /**
   * Runs `fn(scope)` with a dashboard workspace scope over `sourceSdk`, and removes the isolated workspace (only it) when
   * `fn` ends, however it ends. The scope:
   *   sourceSdk               the maker's workspace SDK, never written through once the scope is isolated;
   *   currentSdk              the SDK to work through: `sourceSdk` until activateIsolated, the isolated one after;
   *   selection               the publication selection of `currentSdk`'s workspace: the same for the settle and the publish
   *                           over one workspace, another once isolated, another in another scope;
   *   activateIsolated({ id, draftSha256 })  make the isolated SDK (once; later calls for the same id and hash answer it
   *                           again, another id or hash is refused) and record the source copy's draft hash;
   *   assertSourceUnchanged() no-op before activation; after it, the source copy at `id` must still hash to `draftSha256`
   *                           (a local read: a dirty copy is never refreshed by the SDK), or it throws
   *                           `create-completion-required` (category `workspace-copy-unsent-edits`).
   * On the engine route the build hands the scope its lease's `coordinator` (`bound.workspaces`): the scope registers its own
   * selections through it, and only it does, so no caller can name one to the lease: the source when the scope opens, the isolate
   * only once its workspace is made and initialized (the lease then revokes the source), and it closes the coordinator, revoking
   * both, when `fn` ends. Without one (today's route) nothing is registered.
   * @param {{ sourceSdk: object, coordinator?: { register: Function, close: Function }, deps?: { makerSdk?: object } }} options
   * @param {(scope: object) => Promise<*>} fn
   */
  async function withDashboardWorkspaceScope({ sourceSdk, coordinator, deps = {} } = {}, fn) {
    if (!sourceSdk || typeof fn !== 'function') throw new TypeError('withDashboardWorkspaceScope needs the source SDK and a callback');
    let isolatedDir = null;
    let isolated = null;
    let recorded = null;
    // The selection of the lease's publication (engine/build/apply-lease-ports.js) for the workspace `currentSdk` answers: made
    // here, one per workspace this scope works through, opaque, and never taken from a caller.
    const selections = [Object.freeze(Object.create(null)), Object.freeze(Object.create(null))];
    const scope = {
      get sourceSdk() { return sourceSdk; },
      get currentSdk() { return isolated || sourceSdk; },
      get selection() { return selections[isolated ? 1 : 0]; },
      get isolated() { return !!isolated; },
      async activateIsolated({ id, draftSha256 } = {}) {
        if (typeof id !== 'string' || !id || typeof draftSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(draftSha256)) {
          throw new TypeError('activateIsolated needs the copy\'s id and its recorded draft hash');
        }
        if (recorded) {
          if (recorded.id !== id || recorded.draftSha256 !== draftSha256) throw new Error('the dashboard workspace scope is already isolated for another copy');
          return isolated;
        }
        const conn = requestClientOf(sourceSdk);
        if (!conn || typeof conn.instanceUrl !== 'string' || !conn.httpClient) throw new Error('the SDK exposes no connection to make an isolated workspace over');
        const dir = scratch.make('dashboard-recover-');
        let made;
        try {
          const { createMakerSdk, createNodeWorkspaceStorage } = deps.makerSdk || makerSdk.load();
          made = createMakerSdk({
            workspaceStorage: createNodeWorkspaceStorage(dir),
            instanceUrl: conn.instanceUrl,
            httpClient: conn.httpClient,
            ...(sourceSdk.languageCode !== undefined && sourceSdk.languageCode !== null ? { languageCode: sourceSdk.languageCode } : {}),
            // The solution header only when the source sends one: a header-less provision SDK must stay header-less.
            ...(typeof conn.solutionUniqueName === 'string' && conn.solutionUniqueName ? { solutionUniqueName: conn.solutionUniqueName } : {}),
          });
          await made.initWorkspace();
          if (coordinator) coordinator.register(selections[1], made);
          isolated = made;
          isolatedDir = dir;
        } catch (err) {
          disposeSdk(made);
          scratch.remove(dir);
          throw err;
        }
        recorded = { id, draftSha256 };
        return isolated;
      },
      async assertSourceUnchanged() {
        if (!recorded) return;
        const art = await localCopy(sourceSdk, recorded.id, retained.has(scope)).catch(() => null);
        const hash = art && typeof art === 'object' ? sha(art) : null;
        if (hash !== recorded.draftSha256) throw changedSource(recorded.id);
      },
    };
    if (coordinator) {
      runners.set(scope, coordinator.runFeature);
      publications.set(scope, publications.get(coordinator));
      coordinator.register(selections[0], sourceSdk);
    }
    let failure;
    try {
      return await fn(scope);
    } catch (err) {
      failure = { err };
      throw err;
    } finally {
      // A close that throws must not hide how the scope ended nor keep the isolate: a failed scope keeps its failure, the close
      // failure attached second; a finished one surfaces the close failure (its selections may still answer at the lease).
      try {
        if (coordinator) coordinator.close();
      } catch (closeError) {
        if (!failure) throw closeError;
        if (failure.err && typeof failure.err === 'object' && Object.isExtensible(failure.err)) failure.err.closeError = closeError;
      } finally {
        // Ended before its folder goes (engine/transport/sdk-lifetime.js).
        disposeSdk(isolated);
        if (isolatedDir) {
          try {
            scratch.remove(isolatedDir);
          } catch {
            // A folder that held only this build's isolated read must not turn a finished settle into a failure, or hide a failed one.
          }
        }
      }
    }
  }

  /**
   * The managed runner of a scope the build opened over its lease's coordinator (its `runFeature`, which counts an attempt on the
   * workspace the scope registered last, fixed after the feature's preflight), or undefined for any other scope. It is kept off the
   * scope object, so today's route reads nothing new from a scope, and a scope a caller made cannot carry a runner of its own.
   * @param {object|null} scope
   * @returns {Function|undefined}
   */
  const runnerOf = (scope) => runners.get(scope);

  /**
   * A workspace scope's coordinator, as the carrier answers it, or a stand-in whose runner refuses when the carrier answers no
   * complete one. A partial coordinator is closed at once (best effort) and never registered into, so the lease holds no selection
   * of a scope that can never settle.
   * @param {object} bound - the engine route's carrier
   * @param {{purpose: string, operation: string, base: string, target?: string}} scope
   * @param {Function} [publication] - the lease's publication its selections' faces are read from (createWiring)
   * @returns {{register: Function, close: Function, runFeature: Function}}
   */
  function boundCoordinator(bound, scope, publication) {
    if (typeof bound.workspaces !== 'function') return refusingCoordinator(incomplete('it hands no workspace coordinators'));
    let coordinator;
    try {
      coordinator = bound.workspaces(scope);
    } catch (err) {
      return refusingCoordinator(incomplete(`it answers no coordinator for a ${scope.purpose} workspace scope`, err));
    }
    if (coordinator && ['register', 'close', 'runFeature'].every((m) => typeof coordinator[m] === 'function')) {
      if (publication) publications.set(coordinator, publication);
      return coordinator;
    }
    try {
      if (coordinator && typeof coordinator.close === 'function') coordinator.close();
    } catch {
      // The refusal below stops the scope either way; a close that fails must not replace it.
    }
    return refusingCoordinator(incomplete(`its coordinator for a ${scope.purpose} workspace scope has no managed runner`));
  }

  /**
   * What a declared dashboard's create needs to be receipted on the engine route, or null for a scope the lease did not open:
   * its selection's dry create (the face's `dry`, answered to a scope naming its target), the apply's `prepareDashboardReceipt`
   * (engine/build/managed-lifecycle.js) and a barrier that pins a create to its body. Any of them missing is an incomplete
   * composition, refused coded before the draft is read or anything is sent: an engine create is never sent unreceipted.
   * @param {object} scope - the dashboard workspace scope
   * @param {{prepareDashboardReceipt?: Function}|undefined} receipt - the apply's second argument
   * @param {{pinCreate?: Function}|null} barrier
   * @returns {Readonly<{dry: {dry: Function}, prepare: Function}>|null}
   */
  function createWiring(scope, receipt, barrier) {
    if (!runners.has(scope)) return null;
    const publication = publications.get(scope);
    const face = typeof publication === 'function' ? publication(scope.selection) : null;
    if (!face || typeof face.dry !== 'function') throw incomplete('its dashboard selection hands the create no dry create');
    if (!receipt || typeof receipt.prepareDashboardReceipt !== 'function') throw incomplete('its apply hands the create no receipt to prepare');
    if (!barrier || typeof barrier.pinCreate !== 'function') throw incomplete('its barrier cannot pin the create to its body');
    return Object.freeze({ dry: Object.freeze({ dry: face.dry }), prepare: receipt.prepareDashboardReceipt });
  }
  return Object.freeze({ withDashboardWorkspaceScope, readRetainedCopy: localCopy, runnerOf, boundRunner, boundCoordinator, permitFacet, declaredScope, publisherOf,
    createWiring, retainedAdoption, unsentCopyMessage, requestRetainedDigest, requireRetainedPresent, unknownWriteMessage, unknownWrite, unknownWriteStop });
}

// The members that hold no state are the module's own as well, so a caller that needs only them requires no instance.
module.exports = { createDashboardRecoveryWorkspace, readRetainedCopy: localCopy, boundRunner, permitFacet, declaredScope, publisherOf, unsentCopyMessage, unknownWriteMessage,
  unknownWrite, unknownWriteStop };
