'use strict';
// The pages phase. Moved from lib/sdk-build.js unchanged.

const fs = require('node:fs');
const path = require('node:path');
const { sha256 } = require('../hash.js');
const { resolveAppSource } = require('../app-source-path.js');
const { readPageOwnership, recordPageCreation, recordPagePending, recordPageVerdict, readPendingCreations, completePendingCreations, creationIds } = require('../page-ownership-records.js');
const { readPublishedPages, writePublishedPages, sameFileVersions } = require('../page-publish-records.js');
const { leftOnDiskWarning } = require('../../../engine/support/left-on-disk.js');
// The pages lock: two files (one keyed without regard to case, one spelled as every earlier release spells it), each taken through the snapshot
// lease's exclusive create-and-reclaim and reclaimed only from a build that is provably gone; and the build lease an apply holds outside it
// (lib/app-operation-lease.js).
const { acquireAppPagesLease, applyWorkspaceOf } = require('../app-operation-lease.js');
// From the engine contract directly: lib/app-spec.js re-exports these unchanged and binds host facts only to validateAppSpec.
const {
  normalizePageSource,
  formIdentityKey,
  FORM_GUID_RE,
  statedPageBindings,
} = require('../../../engine/contract/app-spec.js');
const { pagesStatingBindings, pagesMadeUnchecked } = require('../page-binding-targets.js');
const { requireSuccessfulPush, reportPartialPush } = require('../entity-provision.js');
const { makeGenpageSdk, suppliedButBlank, unescapePacName, sourceText, holdsWhatWasSent, describeDivergence } = require('../genpage-sdk.js');
const { hasFormPageEmbeds } = require('../../../engine/contract/form-page-embeds.js');
const { runFormPageEmbeds } = require('../form-page-embeds.js');
const { typescriptProviderOptions } = require('../../../engine/features/pages/typescript-provider.js');
const { manifestResourceName, reconcilePageIds } = require('../../../engine/features/pages/manifest.js');
// MEMBERSHIP authority (the app's live sitemap) + the cross-app shared-page scan. fetchSitemap is
// fail-closed & discriminated; fetchAppsForPages is the only way to prove a generative page is not
// shared, since a genpage has no appmodulecomponent row (grounded live probe).
const { fetchSitemap, navigationProof, fetchAppsForPages, rescanWhileUnreadable } = require('../../../engine/features/app/sitemap-pages.js');
// Structural nav oracle — used in the §9 PAGEREF_ scan/parity/resolve pipeline. `extractNavTargets`
// classifies every generative navigateTo pageId at a REAL call site (never a decoy string / comment GUID).
const { extractNavTargets, navReferencedKeys, navMalformedRefs, resolvePageRefs, navTargetParity, strayPageRefs, describePageRefLocations, pageRefAdvice, frontierNote, PAGEREF_RULE } = require('../pageref-resolver.js');
const { griffelStyleProblems, describeGriffelRefusal, describeGriffelWarning } = require('../../../engine/features/pages/griffel-styles.js');
const { recordedContentSha } = require('../content-hash.js');
const { isRestrictedSolution } = require('../../../engine/features/solution/system-solutions.js');
const { noteAppPublishLock } = require('../app-publication-policy.js');
const { createSolutionMembership } = require('../../../engine/features/solution/membership.js');
const { readPageComponentType, pageComponent } = require('../../../engine/features/pages/solution.js');
const { RETRY, judgeFailure, retryFrom, withCause } = require('../retry-policy.js');
// The app module's uniquename (engine/contract/app-unique-name.js: the spec's own, else derived from the publisher prefix and display name). Shared
// with the teardown engine and the standalone managed fence so all three agree on the identity.
const { appUniqueName } = require('../../../engine/contract/app-unique-name.js');
const { BuildHalt } = require('./common.js');
const { assertUnconfirmedWebResourceIdentity, checkRecordedWebResourceName, isUnconfirmedWrite } = require('./web-resource-writes.js');
const { persistPageManifest, readPageManifest } = require('./app-artifacts.js');
const { appHasCrossPageNav, appHasPageSubareas, bindingCheckScope, haltOnPageBindingConflicts, judgePageBindings, scheduledByConfiguration } = require('./page-checks.js');
const { appDef, applyAppHeader } = require('./app-header.js');
const { assertAuthorizedSitemapRewrite, siteMapOverLive } = require('./sitemap-fence.js');

// The commands the build's messages give for a page, as scripts/genpage.js takes them (`node scripts/…` from the plugin's folder, as the other commands the build names are written). Each takes the environment
// the build runs in. `app` is { id, note } for a verb that takes `--app-id` (and nothing for one that does not): the id when it is a GUID — the verb refuses anything else — and otherwise `<note>`, in angle
// brackets, which still says whose id goes there.
function genpageCommand(verb, { env, pageId, app, flags = '' }) {
  const appPart = app === undefined ? '' : ` --app-id ${FORM_GUID_RE.test(String(app.id || '')) ? String(app.id).toLowerCase() : `<${app.note}>`}`;
  return `node scripts/genpage.js ${verb} --env ${env || '<envUrl>'}${appPart} --page-id ${pageId}${flags}`;
}

// What to do about a page another app also holds, in the words of the halts and the report of the pages phase: take it out of that app's navigation (`genpage.js remove-from-app` also publishes that app, which publishes
// everything that app has saved, so the user is asked first), or detach it in Maker, or give this app a page of its own. `commands` are the lines `genpageCommand` made, one per app that holds the page.
const detachAdvice = (commands) => `Detach it from the other app — ask the user first, since this changes another app: ${commands.join('; ')} (each takes the page out of that app's navigation and publishes that app, which publishes everything that app has saved; the page itself stays) — or detach it in Maker, or give this app its own page.`;

// The pages phase.
async function pagesPhase(callInputs, attemptState) {
  const { spec, opts, provision, phases, has } = callInputs;
  const { sol, managedArtifacts, runner, bindingReadsOfAttempt, result, featureCtx, configurationRun, unconfirmedWebResources, solutionMembers, publishReconciled, appWriters, appPublication, ensureThemeApplied, resolvedMainForms } = attemptState;

  // 7b. Pages (generative pages). The app now exists — or, for a NEW app whose navigation holds only page entries, it is created at the
  //     end of this phase, once its pages exist (`createAppWithPages`); implement the full §9 protocol: structural scan/parity
  //     BEFORE any write (fail-closed) → create-absent-first for nav targets (persist manifest after EVERY
  //     create, crash-safety) → resolve nav pagerefs into run-scoped staging (never mutate canonical source)
  //     → upload-once with UPDATE-identity guard → sitemap finalize. All under a single-machine advisory
  //     lockfile (courtesy, not a correctness guarantee — convergence spine is the safety guarantee).
  // Run the pages phase when the phase is enabled AND there is page work to do: the spec declares pages,
  // OR the app already existed (an existing app may still reference live pages the new spec dropped;
  // the destructive-removal gate below must run even when spec.pages is now empty), OR the app is still to be
  // created here. A FRESH app with no spec pages has nothing to build and no pre-existing pages to remove, so it
  // is correctly skipped (this also avoids spinning up genpage enumeration for every page-less app build).
  {
    // The page backend: the SDK on a throwaway workspace of its own, removed in the finally below (never the app folder's, whose copies of a
    // page would be stale the moment anyone saved it). `opts.genpage` is a seam for the tests, and is the caller's to dispose — except on the engine route, where it is the attempt's lease's and is disposed below. The run's throttle budget
    // (`opts.throttle`) is handed to it, so the HTTP client it makes draws its waits for a throttled read or publish from the same five minutes as the page writes do; so is the run's publication barrier, the one authority over what this run may publish, so a page's change set and publish meet the holds, routes and pins every other write of the run meets.
    const ownGenpage = !opts.genpage;
    // `opts.typescript` is the caller's TypeScript provider (engine/features/pages/typescript-provider.js): the backend takes it as `typescript` — the namespace or the SDK's
    // provider function, as given — and compiles every page with it. Absent, the backend loads the vendored compiler lazily, as before.
    const genpage = opts.genpage || makeGenpageSdk(opts.env, { throttle: opts.throttle, publicationBarrier: opts.publicationBarrier, ...(opts.transport || {}), ...typescriptProviderOptions(opts.typescript).backend });
    const appUnique = appUniqueName(spec);
    // Recovery guard: the app id is only populated by app-shell (this run). If pages runs without it
    // (e.g. --from pages), there is nothing to upload against — HALT and require a FULL rerun. An app the app step left to this
    // phase to create has no id yet, by design: it is made below, once the pages exist.
    if (!result.created.app && !attemptState.createAppWithPages) throw new BuildHalt('pages phase requires the app (app-shell) in the same run — the app id is not carried across invocations. Re-run a FULL build (do not use --from pages).', { phase: 'pages', code: 'pages-requires-app', recoverable: false, retry: RETRY.NEVER });
    const wsDir = applyWorkspaceOf(opts);
    // Advisory lease: acquired OUTSIDE the try so a failed acquire (pages-locked HALT) never triggers the
    // finally that would release a lease we never held. Correctness rests on the convergence spine, not this.
    // A lock a killed build left behind is released by this call, and `opts.warn` says so.
    const lease = acquireAppPagesLease(wsDir, appUnique, { warn: opts.warn });
    let halted = null;
    try {
      // ── THREE AUTHORITIES (Identity · Existence · Membership) ─────────────────────────────────────
      // EXISTENCE (the environment-wide page list, drafts included) drives create-vs-reuse. Fail-closed: a failed
      // listing must NOT look like "no pages" (that would recreate everything). This is NOT the sitemap —
      // a page created + manifested but not yet finalized into the sitemap is still in EXISTENCE, so a
      // crash-after-create converges to REUSE, not a duplicate.
      const enumd = await genpage.enumerateEnv();
      // The listing failed: what a run again may do follows the service's answer in `enumd.error` (the listing names no page of the maker's).
      if (!enumd.ok) throw new BuildHalt(`generative-page existence enumeration failed — refusing to (re)create pages against an unknown page set: ${enumd.error}`, { phase: 'pages', code: 'pages-existence-failed', recoverable: true, ...retryFrom(enumd.cause, enumd.error) });

      // MEMBERSHIP (this app's live sitemap) — fail-closed & discriminated. Fetched BEFORE
      // reconcile because reconcile's provenance guard needs the sitemap id set (a spec pageId may bind
      // only when it is a proven member of THIS app). A page-bearing build has just created or is editing
      // the app, so the sitemap MUST be readable; ok:false is a real failure, never "empty". A fresh app's
      // sitemap is validly empty of genpages here → ids:[] (correct). Reused below for the removal gate.
      // An app this phase is still to create (`createAppWithPages`) has no sitemap: the app step's read found no app a moment ago, so
      // nothing is a member of it and nothing is read. Its answer is the one fetchSitemap gives for an app that does not exist, which the
      // conflict advice below (navigationProof) reads the same way. That proves no page: an id binds only through the creation receipt
      // a build of this app wrote for it (reconcilePageIds) — the rule that already binds a page made by a build that stopped before its
      // finalizer — and the removal gate has no live page of this app to protect.
      const membership = attemptState.createAppWithPages ? { ok: false, reason: 'app-not-found' } : await fetchSitemap(provision, appUnique);
      if (!membership.ok && !attemptState.createAppWithPages) throw new BuildHalt(`could not read the app sitemap (${membership.reason}) — refusing to proceed without verifying the app's page set`, { phase: 'pages', code: 'pages-sitemap-read-failed', recoverable: true, ...retryFrom(membership.cause, membership.detail) });
      const sitemapIds = membership.ok ? membership.ids : [];

      // IDENTITY (the durable manifest, discriminated read). A PRESENT-but-unparseable manifest is CORRUPT
      // and must HALT fail-closed BEFORE reconcile — reconciling it as "no identity" would recreate the
      // app's existing pages as orphans. An ABSENT manifest (present:false) is normal for a fresh app.
      const { id: readId, manifest, text, present } = await readPageManifest(provision, appUnique);
      const recordedManifestId = unconfirmedWebResources.idOf(manifestResourceName(appUnique));
      assertUnconfirmedWebResourceIdentity(manifestResourceName(appUnique), recordedManifestId, readId);
      if (recordedManifestId && !readId) await checkRecordedWebResourceName(provision, manifestResourceName(appUnique), recordedManifestId);
      if (present && !manifest) throw new BuildHalt(`the page manifest ${manifestResourceName(appUnique)} exists but is corrupt/unparseable — refusing to proceed (would risk recreating existing pages as orphans). Fix or delete the web resource and rebuild.`, { phase: 'pages', code: 'pages-manifest-corrupt', recoverable: false, retry: RETRY.NEVER });
      let manifestId = readId;
      let lastManifestContent = text;

      // Reconcile by EXISTENCE (create-vs-reuse) + MEMBERSHIP (spec-pageId provenance). Conflicts (a
      // spec pageId that is not a GUID, a spec/manifest disagreement where both ids are live, or two keys
      // → one live id) HALT — refusing to overwrite/misbind an arbitrary page.
      const live = new Set(enumd.ids.map((id) => String(id).toLowerCase()));
      const declaredKeys = new Set((spec.pages || []).map((p) => p.key || p.name));
      // Ownership proof for an UPDATE is this app's PUBLISHED navigation or a local creation receipt. A page
      // that is only in the app's saved but unpublished navigation is not bound by this build: it halts as
      // unproven, with advice to publish first (navigationProof reads the saved layer for that message). The
      // shared-page scan below reads OTHER apps' saved navigation as well as their published navigation, so a
      // page another app has saved into its navigation is caught there before it is updated.
      const placed = new Set(sitemapIds.map((id) => String(id).toLowerCase()));
      let ownership;
      try { ownership = readPageOwnership(opts.workspaceDir, appUnique, opts.env); } catch (e) {
        // `retry: NEVER`: a record on the maker's disk that cannot be read; its path — in the maker's folder — is in the message and in the error beneath, and nothing a run again does reads it.
        throw new BuildHalt(`could not read local page creation receipts (${e.message}); refusing to bind off-sitemap ids`, { phase: 'pages', code: 'pages-identity-conflict', recoverable: false, retry: RETRY.NEVER });
      }
      // The page list holds each page's name exactly as its own row has it, drafts included — so a page that was written and never published (a create
      // that stopped between its write and its publish) is found by it, where a read of the PUBLISHED rows would not see it at all.
      const listedNames = new Map((enumd.pages || []).map((p) => [String(p.pageId).toLowerCase(), p.name]));

      // PENDING CREATIONS. Every create is recorded (recordPagePending) under the id it will use, with the name and the source it sends, BEFORE it is sent. A create whose
      // answer never arrived, and whose page could not be read back either, leaves the page in the environment with nothing local that names it: the page list shows it,
      // nothing links it to its spec entry, and this build would create ANOTHER page for the entry. So each record is settled here, before anything is created:
      //   the page is there, and holds what a create under the id sent — its name and its source  -> ADOPTED. The id was minted by this build and the page holds what this build
      //                                                          sent under it, so a creation receipt is written (the same proof a create that was answered leaves),
      //                                                          the record is consumed, and the page is updated like any page this build created — which is also how
      //                                                          what an earlier create sent (another model or name, say) is brought to what this build asks for.
      //   the page is there, and holds something else                                              -> a CONFLICT. A pending record is intent, not ownership: it authorizes nothing — not
      //                                                          an update, not a delete — and a page that no create under the id sent (it is named otherwise, or its
      //                                                          source is not one that was sent) is not adopted.
      //   the page is not there                                                                    -> the create is sent again under the SAME id: a send that is still in flight
      //                                                          collides on it, so one page can result. If the key is bound to another page by the time it is
      //                                                          reconciled, nothing is created — and the record is KEPT (see below).
      const resumeIds = new Map();
      const resumeSent = new Map();
      const adoptedPending = [];
      const pendingConflicts = [];
      let pendingByKey;
      try { pendingByKey = readPendingCreations(opts.workspaceDir, appUnique, opts.env); } catch (e) {
        throw new BuildHalt(`could not read local records of page creations that were started (${e.message}); refusing to create pages past a record this build cannot read`, { phase: 'pages', code: 'pages-identity-conflict', recoverable: false, retry: RETRY.NEVER });
      }
      for (const [key, pendingRecords] of pendingByKey) {
        // A key this spec does not declare is another build's, or an earlier spec's: left as it is, and it keeps blocking `--clear-workspace` until settled.
        if (!declaredKeys.has(key)) continue;
        // A record whose create was ACKNOWLEDGED — this workspace holds the creation receipt for the same key and id — is what is left of a removal that failed: recordCreate writes the receipt
        // first and consumes the record after, and a record it could not remove (a scanner holding the file) is a warning, not a halt. The receipt is the stronger evidence, so the record
        // is consumed here, before any proof by name and source. That proof is the wrong one for such a page: it fails as soon as the page was changed since its create — a maker's save, or a
        // navigation target created with PAGEREF_ tokens and then rewritten with its links resolved, in the same build — and would halt the build as a conflict over a page this build made and recorded.
        const records = [];
        for (const record of pendingRecords) {
          if (!ownership.created.some((r) => r.key === key && r.pageId === record.pageId)) { records.push(record); continue; }
          try { completePendingCreations(opts.workspaceDir, appUnique, [record.pageId], opts.env); } catch (e) {
            if (typeof opts.warn === 'function') opts.warn(`page "${key}": the record of its create (${record.pageId}) could not be removed although the page was recorded as created (${e.message}); a later build removes it`);
          }
        }
        if (!records.length) continue;
        if (records.length > 1) { pendingConflicts.push({ key, reason: 'multiple-pending-creations', pageIds: records.map((r) => r.pageId) }); continue; }
        const [record] = records;
        const resume = () => { resumeIds.set(key, record.pageId); resumeSent.set(key, record.sent); };
        if (!live.has(record.pageId)) { resume(); continue; }
        // The page is there: its name is in the listing, and its source — the other half of what a create under the id sent — is read.
        let page;
        try { page = await genpage.read(record.pageId); } catch (e) {
          // Gone since the listing: it is not there now, which settles nothing (see below), so it is resumed like any page that was not listed.
          if (e && e.code === 'GENPAGE_NOT_FOUND') { resume(); continue; }
          // A read the service throttled and the run's budget had no room to wait for says nothing of the page (genpage-sdk.js reports it as the throttle's own error, which is not marked final): it is not a conflict that the maker has to settle by
          // deleting a record, but a stop for a later run. The record stays, so the run that can read the page proves it and adopts it. A read that failed any other way is final (`transient: false`) and is the conflict it always was.
          const judged = judgeFailure(e);
          if (!judged.never && judged.transientStatus) {
            throw new BuildHalt(`could not read page ${record.pageId}, which an earlier build started creating for "${key}", because the service throttled the read (${(e && e.message) || e}) — nothing was changed; the record of that create is kept, so a later run reads the page and settles it`, { phase: 'pages', code: 'pages-read-throttled', recoverable: true, ...retryFrom(e) });
          }
          pendingConflicts.push({ key, reason: 'pending-create-unreadable', pageId: record.pageId, error: String((e && e.message) || e) });
          continue;
        }
        if (!holdsWhatWasSent(record.sent, page)) {
          pendingConflicts.push({ key, reason: 'pending-create-unproven', pageId: record.pageId, why: describeDivergence(record.sent, page) });
          continue;
        }
        try {
          ownership.created.push(recordPageCreation(opts.workspaceDir, appUnique, key, record.pageId, page.name, opts.env));
          completePendingCreations(opts.workspaceDir, appUnique, [record.pageId], opts.env);
          adoptedPending.push({ key, pageId: record.pageId, name: page.name });
        } catch (e) {
          // `transient: false`, as for any creation receipt that cannot be saved: the build's re-run of a halt it takes for transient must not run on.
          throw new BuildHalt(`page "${page.name}" was found as ${record.pageId} (a create an earlier build started), but its local receipt could not be saved (${e.message}); stopping before manifest or sitemap changes`, { phase: 'pages', code: 'pages-creation-receipt-failed', recoverable: false, retry: RETRY.NEVER });
        }
      }
      if (pendingConflicts.length) {
        const why = pendingConflicts.map((c) => {
          if (c.reason === 'multiple-pending-creations') return `page "${c.key}" has ${c.pageIds.length} unfinished creations (${c.pageIds.join(', ')}), and this build cannot tell which one is its page`;
          if (c.reason === 'pending-create-unreadable') return `page ${c.pageId} exists under the id an earlier build minted for "${c.key}", but it could not be read to tell whether it is a page that build sent (${c.error}), so it is neither adopted nor updated`;
          return `page ${c.pageId} exists under the id an earlier build minted for "${c.key}", but it is not a page that build sent: ${c.why} — so it is neither adopted nor updated`;
        });
        throw new BuildHalt(`generative-page creation(s) that an earlier build started cannot be settled: ${why.join('; ')}. Look at the page(s) in the environment: delete the one that is not yours, or delete the "pending" record(s) named in ${path.join(path.resolve(opts.workspaceDir || '.'), 'page-ownership.pending.*.json')} for a page you have confirmed is not this app's, and re-run.`, { phase: 'pages', code: 'pages-identity-conflict', recoverable: false, retry: RETRY.NEVER });
      }
      const createdIds = creationIds(ownership);
      const storedNames = new Map();
      const nameReadErrors = [];
      const nameCandidates = [
        ...((manifest && manifest.pages) || []),
        ...(spec.pages || []).map((p) => ({ key: p.key || p.name, pageId: p.pageId })),
        ...ownership.created,
      ];
      // The STORED name of an interrupted, unplaced create is what corroborates its creation receipt: manifest and spec labels are not proof
      // (`listedNames`, above). `unescapePacName` gives the name a page an earlier release created was given (pac stored `"` as `\"`).
      const nameReads = new Set();
      for (const mp of nameCandidates) {
        const id = String(mp.pageId || '').toLowerCase();
        if (!declaredKeys.has(mp.key) || !live.has(id) || placed.has(id) || nameReads.has(id)) continue;
        nameReads.add(id);
        const listed = listedNames.get(id);
        if (typeof listed === 'string' && listed) storedNames.set(id, unescapePacName(listed));
        else nameReadErrors.push(`${id}: stored page name is unreadable`);
      }
      // A page adopted from a pending record is tied to its key by more than a receipt and a stored name: it holds a name and a source that a create under its id sent. Its stored
      // name may be an older one than the spec's now — the spec renamed the page since the create that left it — which the receipt rule below would read as "not corroborated" and
      // refuse, though the page is provably this entry's. It is the name this build gave the page, so it stands in for the spec's, and the update that follows renames the page.
      for (const adopted of adoptedPending) {
        const entry = (spec.pages || []).find((p) => (p.key || p.name) === adopted.key);
        if (entry) storedNames.set(adopted.pageId, entry.name);
      }
      const { keyToId, conflicts } = reconcilePageIds(spec.pages, manifest, enumd.ids, sitemapIds, storedNames, createdIds);
      if (conflicts.length) {
        const unproven = conflicts.filter((c) => c.reason === 'unproven-manifest-id');
        // Say WHY each one is unproven. "Add it to the app's navigation" is no help for a page the maker has
        // already saved there without publishing, so read the saved layer and name that case.
        const saved = unproven.length ? await navigationProof(provision, appUnique, membership, unproven.map((c) => c.manifestId)) : null;
        const savedNav = saved && saved.currentNavigation;
        const inSavedNav = new Set(savedNav && savedNav.ok ? savedNav.ids.map((id) => String(id).toLowerCase()) : []);
        const unreadDraft = savedNav && !savedNav.ok
          ? ` (its saved but unpublished navigation could not be read: ${savedNav.reason} — re-run)`
          : '';
        const recovery = unproven.map((c) => {
          const name = JSON.stringify(c.storedName || c.requestedName || '(unreadable name)');
          // The page verbs of scripts/genpage.js, ready to run: this app's id is known by now (the pages phase halts without the app — but for an app this
          // phase is still to create, whose advice is its own, below), and the environment is the one the build runs in.
          const place = genpageCommand('add-to-app', { env: opts.env, pageId: c.manifestId, app: { id: result.created.app, note: "this app's id" } });
          if (inSavedNav.has(String(c.manifestId).toLowerCase())) {
            return `page ${c.manifestId} (${name}) is only in this app's saved but unpublished navigation: publish the app — ${place} publishes it, since the page is already in its saved navigation — then re-run. The build updates a page only when the app's published navigation or a local creation record proves it is this app's, so that other apps' navigation is checked before an update`;
          }
          const proofText = c.hasCreationReceipt
            ? 'its local creation record does not corroborate the stored name'
            : 'this workspace holds no record that this app created it in this environment';
          const removal = genpageCommand('delete', { env: opts.env, pageId: c.manifestId, flags: ' --allow-destructive' });
          // An app this phase is still to create has no navigation to add the page to, so the record is the only proof there can be: the
          // workspace that created the page holds it (a build run from there adopts the page and creates the app with it).
          if (attemptState.createAppWithPages) {
            return `page ${c.manifestId} (${name}) is in no navigation of this app — the app does not exist yet: its navigation holds only page entries, so the build creates it once its pages exist — and ${proofText}: if it is this app's page, run the build from the workspace that created it, which holds that record; if not, remove the stale id from the manifest/spec (or delete the page, after asking the user — it is permanent: ${removal}) and re-run`;
          }
          return `page ${c.manifestId} (${name}) is not in this app's navigation${unreadDraft} and ${proofText}: if it is this app's page, add it to the app's navigation with ${place} (it publishes the app and proves the page in what runs) and re-run; if not, remove the stale id from the manifest/spec (or delete the page, after asking the user — it is permanent: ${removal}) and re-run`;
        });
        throw new BuildHalt(`generative-page identity conflict(s): ${JSON.stringify(conflicts)}${nameReadErrors.length ? `; stored-name reads failed: ${nameReadErrors.join('; ')}` : ''} — refusing to overwrite/misbind a page. ${recovery.length ? recovery.join('; ') : 'Resolve the duplicate/mismatched id(s) in the spec/manifest and rebuild.'}`, { phase: 'pages', code: 'pages-identity-conflict', recoverable: false, retry: RETRY.NEVER });
      }
      // A key that is bound to a page does not create one, so a creation an earlier build left pending for it is not resumed. What becomes of its record is decided by what is KNOWN
      // about its page, never by one listing:
      //   the page was there (adopted above)  -> if the key is bound to ANOTHER page, this one is an unused page this build made: reported, with its id. It has a creation receipt now,
      //                                           so teardown finds it and deletes it; nothing else here touches it.
      //   the page is not there               -> the record is KEPT, and said so. An absence is one snapshot, not proof that the request which would make the page cannot still
      //                                           land; if it lands later it would be a page with no key, no receipt and no record — nothing to find it by, teardown included. The
      //                                           record is that trace: a later build adopts the page if it appears (or reports it, if the key is bound elsewhere), teardown deletes
      //                                           it, and `--clear-workspace` waits for it. Deleting the record by hand, once the page is known not to exist, is the explicit way out.
      const warnPending = (message) => { if (typeof opts.warn === 'function') opts.warn(message); };
      for (const adopted of adoptedPending) {
        const bound = keyToId.get(adopted.key);
        if (bound === undefined || String(bound).toLowerCase() === adopted.pageId) continue;
        warnPending(`page ${JSON.stringify(adopted.name)} (${adopted.pageId}) was created by an earlier build for "${adopted.key}" — its answer was lost — and is not used: "${adopted.key}" is bound to ${bound}. It is recorded as a page this app created, so teardown deletes it; or delete it in Maker.`);
      }
      for (const [key, pendingId] of resumeIds) {
        if (!keyToId.has(key)) continue;
        warnPending(`page "${key}" is bound to ${keyToId.get(key)}, so the create an earlier build started under ${pendingId} is not resumed. No such page is in the environment now, but a request still in flight can create it later, so its record is kept: a later build adopts the page if it appears, teardown deletes it, and --clear-workspace waits for it. Delete the "pending" record(s) in ${path.join(path.resolve(opts.workspaceDir || '.'), 'page-ownership.pending.*.json')} for ${pendingId} only once you have confirmed that no such page exists, in Maker too.`);
      }

      // DUPLICATE-NAME MATERIALIZATION GATE (post-reconciliation). validateAppSpec TOLERATES a duplicate
      // page name only when every colliding page is PRE-EXISTING (carries a pageId) — but a spec pageId is a
      // CLAIM, not proof of live existence. reconcilePageIds is the authority: a stale/unprovenanced id (e.g.
      // a page deleted in Maker since this snapshot was downloaded) is NOT bound into keyToId, so the upload
      // loop below would CREATE it fresh and re-materialize the duplicate the app-spec rule meant to prevent.
      // A dup-name group is safe ONLY when EVERY member reconciled to a live id (all id-matched UPDATEs). If
      // any member is unbound (would be created), HALT before any write — matching the validation rule's
      // intent (never CREATE a duplicate name) rather than creating it and only catching it in verify after
      // the pages/manifest/sitemap were already written.
      const pagesByLowerName = new Map();
      for (const p of spec.pages || []) {
        if (!p || !p.name) continue;
        const nl = String(p.name).toLowerCase();
        const arr = pagesByLowerName.get(nl) || [];
        arr.push(p);
        pagesByLowerName.set(nl, arr);
      }
      for (const group of pagesByLowerName.values()) {
        if (group.length < 2) continue;
        const unbound = group.filter((p) => !keyToId.has(p.key || p.name));
        if (unbound.length) {
          throw new BuildHalt(`refusing to CREATE a duplicate-named generative page: ${unbound.length} of ${group.length} pages named '${group[0].name}' are NOT bound to an existing deployed page (their pageId is absent/stale — e.g. the page was deleted in Maker since this spec was downloaded), so this build would re-materialize the duplicate. Re-download the app for fresh page ids, or rename/remove the stale page(s) in the spec.`, { phase: 'pages', code: 'pages-duplicate-name-create', recoverable: false, retry: RETRY.NEVER });
        }
      }

      // ── DESTRUCTIVE-REMOVAL GATE. Runs even when spec.pages is empty, and BEFORE any sitemap write
      // (the app-shell existing-app write is now deferred to the finalizer below, so nothing has stripped
      // the live pages yet). The app's CONFIRMED live page set is MEMBERSHIP ∩ EXISTENCE — sitemap ids that
      // still exist env-wide (a stale SubArea whose page was deleted in Maker is dropped, so it is never
      // mis-flagged as "removed"). keptIds are the CONFIRMED reconciled ids (keyToId), NOT raw spec pageIds
      // (an unprovenanced spec pageId is not bound, so it cannot mask a real removal). A live page the spec
      // no longer keeps would be orphaned by the rebuild → HALT with a report, UNLESS --allow-destructive,
      // in which case the scope is DETACH-only: the finalizer omits the page's SubArea (no page-record
      // delete). New (absent) pages aren't in the live set, so they are never flagged.
      const existenceLower = new Set(enumd.ids.map((id) => String(id).toLowerCase()));
      const keptIds = new Set(Array.from(keyToId.values()).map((id) => String(id).toLowerCase()));
      const liveAppIds = sitemapIds.filter((id) => existenceLower.has(String(id).toLowerCase()));
      const removedIds = liveAppIds.filter((id) => !keptIds.has(String(id).toLowerCase()));
      if (removedIds.length && opts.allowDestructive !== true) throw new BuildHalt(`refusing to orphan ${removedIds.length} generative page(s) the spec removed but the app still references: ${removedIds.join(', ')}. Re-run with --allow-destructive to detach them (the page records are LEFT deployed; only the app's nav SubAreas are removed), or restore them to the spec.`, { phase: 'pages', code: 'pages-removed', recoverable: false, retry: RETRY.NEVER });

      // ── SHARED-PAGE DETECTION (report-only, FAIL-CLOSED). A page we are about to UPDATE (a reused
      // id in keyToId) that ALSO belongs to ANOTHER app's sitemap is shared (added to a second app in Maker) — updating
      // its content would mutate a page another app uses. GROUNDED (live probe): a genpage has NO
      // appmodulecomponent row, so the ONLY membership signal is the sitemap XML; there is no direct
      // genpage→apps join, so we scan every OTHER app's sitemap (fetchAppsForPages; `excludeAppUnique` self-
      // skips, so a single-app env reads zero other sitemaps). BOTH layers count: an app's published sitemap
      // and its saved (current, unpublished) one — a page another app has saved into its navigation but not
      // yet published is still that app's, and publishes at any moment. An app that was NEVER published has no
      // published layer and no row in the published app list, so the scan lists those too (one request; a
      // single-app env pays that one request and nothing more). The saved layer of all other apps is
      // one extra request. FAIL-CLOSED: an env-scan failure (the saved read included) OR any app
      // whose sitemap we cannot read HALTs — an unreadable app could be the one that shares the page, so we
      // cannot prove non-sharing. On positive detection (id in ≥1 other app) → HALT (never auto-modify);
      // --allow-destructive does NOT authorize cross-app mutation (this HALT has no escape by design).
      //
      // The scan is a snapshot, and another maker can add a page to another app's navigation while this build runs: no lease reaches
      // another app (the one above is this workspace's), Dataverse offers no write conditional on another app's sitemap, and the update
      // itself goes through `pac`, which takes no precondition. So a build that writes a page in place takes the same scan twice more
      // (sharedPagesNow, in the upload loop below): right before the first page is written in place, which halts on a page that became
      // shared while pages were created and navigation resolved; and after the last — or after the loop stops early — which REPORTS a page
      // that became shared while the uploads ran: written by then, so it names the app rather than claim a protection it could not give.
      // A page this run created is left out of both: it was not there to share when the build began. Each scan reads every other app's
      // navigation (three requests per other app, and three more), so it is taken those two times, not before every page.
      //
      // A scan that halts takes the WHOLE scan again before it gives up on an app it could not read (`rescan`): every app afresh, three more times over 35 s
      // (sitemap-pages.js rescanWhileUnreadable). Another build or maker changing that app leaves it unreadable for a moment, and the halt then asked a maker to fix an app
      // that was not broken. The answer is the last complete scan, never the apps read again merged into an older one: another app read before the wait may take the
      // page in during it, and the scan right before the first write in place is there to stop exactly that. One read now that holds the page halts as shared; one still
      // unreadable halts as before. The report after the writes only warns, so it does not wait. `opts.sleep` is the tests' seam for the waits.
      const scanShared = async (ids, { rescan = false } = {}) => {
        const scan = rescan
          ? await rescanWhileUnreadable(provision, ids, { excludeAppUnique: appUnique }, { sleep: typeof opts.sleep === 'function' ? opts.sleep : (ms) => new Promise((resolve) => setTimeout(resolve, ms)) })
          : await fetchAppsForPages(provision, ids, { excludeAppUnique: appUnique });
        if (!scan.ok || scan.unreadable.length) return { scan, entries: null };
        // An app that has the page ONLY in its saved navigation is named as such: nothing in its published app shows the page yet. `detach` is the command that takes the page out of each app that holds it.
        return { scan, entries: Array.from(scan.byId, ([id, apps]) => {
          const savedOnly = (scan.savedOnly && scan.savedOnly.get(id)) || [];
          return {
            id,
            published: apps.some((app) => !savedOnly.includes(app)),
            text: `${id} (also in ${apps.map((app) => (savedOnly.includes(app) ? `${app} [saved, not published]` : app)).join(', ')})`,
            detach: apps.map((app) => genpageCommand('remove-from-app', { env: opts.env, pageId: id, app: { id: scan.appIds && scan.appIds.get(String(app).toLowerCase()), note: `id of app ${app}` } })),
          };
        }) };
      };
      const sharedPagesNow = async (ids) => {
        const { scan, entries } = await scanShared(ids, { rescan: true });
        if (!scan.ok) throw new BuildHalt(`could not scan the environment for pages shared across apps (${scan.error}) — refusing to UPDATE a page without verifying it is not shared. Re-run to retry.`, { phase: 'pages', code: 'pages-shared-check-failed', recoverable: true, ...retryFrom(scan.cause, scan.error) });
        // `retry: NEVER`: an app whose sitemap cannot be read even after the scans again is one a maker has to fix or remove; the message names other apps, which are theirs.
        if (scan.unreadable.length) throw new BuildHalt(`cannot verify pages are not shared across apps — ${scan.unreadable.length} app(s) had an unreadable sitemap (${scan.unreadable.join(', ')}); one of them could share a page we are about to UPDATE. Fix or remove the unreadable app(s), then rebuild.`, { phase: 'pages', code: 'pages-shared-check-failed', recoverable: true, retry: RETRY.NEVER });
        return entries;
      };
      const updateIds = Array.from(keyToId.values());
      if (updateIds.length) {
        const shared = await sharedPagesNow(updateIds);
        if (shared.length) {
          throw new BuildHalt(`generative page(s) shared across apps: ${shared.map((s) => s.text).join('; ')} — refusing to UPDATE a page another app's sitemap references (a rebuild would mutate shared content). ${detachAdvice(shared.flatMap((s) => s.detach))}`, { phase: 'pages', code: 'pages-shared-across-apps', recoverable: false, retry: RETRY.NEVER });
        }
      }

      // A write the SDK could not confirm leaves the manifest's row under the error's id: kept, so that this run's next persist writes it again by that id,
      // and the record gives the next run the id to write it by where its published copy is not what that run wants (where it is, that run keeps it) —
      // never a second create of the name (persistPageManifest).
      const persistNow = async () => {
        let pr;
        try { pr = await persistPageManifest(provision, spec, keyToId, sol, appUnique, manifestId, lastManifestContent, solutionMembers, unconfirmedWebResources); } catch (e) {
          if (isUnconfirmedWrite(e)) manifestId = e.id;
          throw e;
        }
        manifestId = pr.id;
        lastManifestContent = pr.content;
      };
      const recordCreate = (p, id) => {
        // No workspace means no durable creation authority. Normal CLI builds always supply one.
        if (!opts.workspaceDir) {
          if (typeof opts.warn === 'function') opts.warn(`page "${p.name}" created as ${id}, but no workspace was supplied; an off-sitemap retry will require explicit resolution.`);
          return;
        }
        try { recordPageCreation(opts.workspaceDir, appUnique, p.key || p.name, id, p.name, opts.env); } catch (e) {
          // `transient: false`: the page exists and nothing records it, so the build's own re-run of a halt it takes for transient (isTransientHalt, build-model-app.js — which reads this
          // message, and so the page's name: "SQL Timeouts" would match) would create a second one beside it.
          throw new BuildHalt(`page "${p.name}" was created as ${id}, but its local receipt could not be saved (${e.message}); stopping before manifest or sitemap changes`, { phase: 'pages', code: 'pages-creation-receipt-failed', recoverable: false, retry: RETRY.NEVER });
        }
        // The receipt is what the page's creation is now known by; the record that stood for it while it was not is consumed after it, never before. One that cannot be
        // removed is harmless — the next build finds the receipt for the same key and id when it settles the pending records (above), and consumes the record without proving the page again — so it is not a halt.
        // The record is consumed even when an earlier send of this create is still in flight (the first of two that got no answer, with the resend acknowledged): the page exists, so a late send collides on its id
        // and makes nothing. What this does not cover is that send landing after the page was DELETED — it would make the page again, and nothing would name it. Accepted, for the reason AGENTS.md gives next
        // to the pending records: no client can cancel a request it gave up on or know when it can no longer arrive, so a record kept until then could never be consumed.
        try { completePendingCreations(opts.workspaceDir, appUnique, [id], opts.env); } catch (e) {
          if (typeof opts.warn === 'function') opts.warn(`page "${p.name}": the record of its create (${id}) could not be removed after the page was recorded (${e.message}); a later build removes it`);
        }
      };

      const keyOf = (p) => p.key || p.name;
      const canonicalPath = (p) => resolveAppSource(opts.appDir, normalizePageSource(p).codeFile);
      // One create, with its identity written down FIRST. The id the page is created under is recorded (recordPagePending) before the first request is sent, with the name and the
      // source it sends, so a create whose answer never arrives — and whose page cannot be read back either — is not forgotten: the next build finds the record (above) and adopts the
      // page if it holds what was sent, or sends the create again under the same id. `resumeIds` holds the id an earlier build minted for this key when its page is not in the
      // environment, and `resumeSent` what that build (and any after it) sent under it: the backend treats such a create as one with an earlier send still open, and recognises a page that
      // appears under the id by them.
      // The record is settled here too: acknowledged — recordCreate writes the receipt and consumes it — or known to have written nothing, which leaves nothing that
      // could land, so it is consumed; an outcome that is not known keeps it. No workspace, no record (recordCreate says so).
      const createPage = async (p, fields) => {
        const key = keyOf(p);
        let sentUnder = null, sentWhat = null;
        try {
          return await genpage.create({
            ...fields,
            caller: 'build',
            // The hash of the compiled output the draft holds when the page is published, for the publish record: what is certified is the runtime, not only the source (`provedVersions`).
            runtimeEvidence: true,
            // The budget of waiting a throttle costs this run: one for every page, and for the build's own waits (engine/transport/throttle-budget.js). Absent when the engine is run with none, and the write then has one of its own.
            ...(opts.throttle ? { throttle: opts.throttle } : {}),
            ...(resumeIds.has(key) ? { pageId: resumeIds.get(key), sentBefore: resumeSent.get(key) } : {}),
            beforeSend: async (id, sent) => {
              sentUnder = id; sentWhat = sent;
              if (opts.workspaceDir) recordPagePending(opts.workspaceDir, appUnique, key, id, sent.name, opts.env, sent.sourceSha256);
            },
          });
        } catch (e) {
          // A page found under the id that no create under it sent: the conflict a page listed under a pending id is, said the same way. Nothing was adopted, published or updated.
          if (e && e.code === 'GENPAGE_CREATE_DIVERGED') throw new BuildHalt(e.message, { phase: 'pages', code: 'pages-identity-conflict', recoverable: false, cause: e, retry: RETRY.NEVER });
          // Only for a create this build started itself. A resumed one may share its id with a request an earlier build sent that has still not arrived, which a refusal of THIS send says nothing about.
          if (sentUnder && opts.workspaceDir && e && e.outcome === 'nothing' && !resumeIds.has(key)) {
            try { completePendingCreations(opts.workspaceDir, appUnique, [sentUnder], opts.env); } catch { /* the record of a create that wrote nothing: the next build resumes it, or keeps it while the key is bound to another page — not a reason to halt */ }
          }
          if (sentUnder && opts.workspaceDir) { try { recordPageVerdict(opts.workspaceDir, appUnique, key, sentUnder, sentWhat, opts.env, e); } catch (w) { if (typeof opts.warn === 'function') opts.warn(`page "${key}": its create (${sentUnder}) must not be sent again, but its pending record could not say so (${w.message}); review page ${sentUnder} before building again`); } } throw e; // a final answer is kept in the record, so no later build sends it again (recordPageVerdict)
        }
      };
      const implemented = [];
      // `spec.pages || []` — the phase can run with no spec pages (a removal-only / detach run reaches here
      // for the removal gate + sitemap finalize), so never assume spec.pages is an array.
      for (const p of spec.pages || []) {
        const src = normalizePageSource(p);
        if (src && src.kind === 'tsx' && src.codeFile) implemented.push(p);
        else runner.skip('pages', `page "${p.name}" (no tsx source)`);
      }

      // A page that SUPPLIES an empty prompt or agent message would otherwise have generated text
      // deployed in its place. Checked here, before ANY upload, so a bad spec fails whole rather than
      // leaving half the pages deployed. Absent keys are untouched — only a present-but-blank value is
      // an authoring mistake. Same rule as the standalone CLI, via the same predicate.
      for (const p of implemented) {
        for (const [field, value] of [['prompt', p.prompt], ['agentMessage', p.agentMessage]]) {
          if (suppliedButBlank(value)) {
            throw new BuildHalt(`page "${p.name || keyOf(p)}": ${field} is present but blank — refusing to deploy generated text in its place. Give it real content or remove the key.`, { phase: 'pages', code: 'pages-blank-provenance', recoverable: false, retry: RETRY.NEVER });
          }
        }
      }
      // (1) STRUCTURAL SCAN of every implemented canonical source BEFORE any write, via the single
      //     nav oracle (extractNavTargets). Reject a malformed (non-canonical) nav PAGEREF and enforce EXACT
      //     parity between declared navigatesTo targetKeys and the keys the source references at REAL nav
      //     call sites — a decoy "PAGEREF_" string or a stray GUID in a comment can never pass.
      //     It also rejects `dynamic` (variable/expression) and `literal`
      //     (hardcoded GUID) nav pageIds — a nav target must always be a declared "PAGEREF_<key>" symbol.
      //     The Griffel check (AB#6691124) rides the same scan: a `makeStyles` key Griffel drops at runtime ships a page
      //     without its border, colour or reset, and nothing else on the way to the service notices — so a page that would
      //     ship one is refused here, with the file, line, column and longhands, whoever wrote it and whatever instructions
      //     they followed (scripts/check-griffel-styles.js is the same check, run earlier for quicker feedback).
      // Which pages THIS run uploads: the Griffel check is held only against those. A changed-only run uploads its selected keys and
      // mints an absent navigation target, and nothing else; a page it does not upload is not shipped, so it is not refused for a defect
      // it is not shipping (the rest of this scan still covers every page, because navigation resolves across all of them).
      const navTargets = new Set();
      for (const p of implemented) for (const n of p.navigatesTo || []) navTargets.add(n.targetKey);
      const selectedKeys = opts.changedOnly && Array.isArray(opts.changedOnly.selectedKeys) ? new Set(opts.changedOnly.selectedKeys) : null;
      const uploadedThisRun = (p) => !selectedKeys || selectedKeys.has(keyOf(p)) || (navTargets.has(keyOf(p)) && !keyToId.has(keyOf(p)));
      // …and of those, which would ship something NEW. A full build re-sends every page, and a page deployed by an earlier version of the plugin can already carry a key
      // Griffel drops (its only guard was a grep for `borderWidth`, so `borderColor` under `:hover` passed). Re-sending the same bytes ships nothing new, and refusing it would stop
      // a rebuild after a change to a view — over a page nobody touched, with earlier phases already written — whose only way through is to edit the page, and switching to
      // longhands changes how it renders. So the page's standing decides, without a download per page (the build holds no copy of what is deployed):
      //   'new'        no deployed page (it is created): held to the check.
      //   'changed'    the page exists and its source is not the one the last recorded apply sent — last-applied.json (written by every apply and download, for this app in
      //                this environment only: opts.baselineSpec) records each page's `__contentSha`, the changed-only flow's own measure of "this page changed": held to the check.
      //   'unchanged'  its source hashes to that record: it ships nothing new, so it is warned about.
      //   'unrecorded' the page exists, but there is no record for it (a workspace that is new, moved or cleared, or an apply that predates the record): the build cannot tell, and
      //                warns. This fails OPEN, on purpose — a release that predates this check built such pages (the key silently dropped), and a build that stops them now
      //                regresses a rebuild it used to complete; the cost is that an edit that ADDS a key to such a page is warned about, not stopped, until a recorded apply exists.
      const griffelStanding = (p, sourceSha) => {
        if (!keyToId.has(keyOf(p))) return 'new';
        const recorded = recordedContentSha(opts.baselineSpec, keyOf(p));
        if (recorded === null) return 'unrecorded';
        return recorded === sourceSha ? 'unchanged' : 'changed';
      };
      const griffelWarnings = [];
      const sourceByKey = new Map();
      // The hash of each page's source as this scan READ it — what every check below is made on, and so what the apply may record as the source it sent (`created.pageSourceShas`, below).
      // The baseline (deployed-baseline.js) used to hash the files again when the build ENDED, so a page saved while the build ran was recorded as applied: the next build then found the
      // source it was about to send "unchanged" and let a key it never checked through with a warning.
      const scannedSha = new Map();
      // What every check below is made on, and what is written to the page, is the TEXT of the bytes this scan read — `sourceByKey` — never
      // a new read of the canonical file, which may have been saved again since: the checks, the hash recorded for the page and the page's
      // content are then about exactly the same text. It is the file's bytes as they are, bar one leading BOM (the maker stores none); a file
      // that is not UTF-8 stops the build here, before anything is written — the page is stored as UTF-8 text, so a decode that replaced a
      // byte would deploy something nobody checked.
      for (const p of implemented) {
        const bytes = fs.readFileSync(canonicalPath(p));
        const sourceSha = sha256(bytes);
        scannedSha.set(keyOf(p), sourceSha);
        let code;
        try { code = sourceText(bytes); } catch (e) {
          throw new BuildHalt(`page "${p.name}" cannot be deployed: ${e.message}`, { phase: 'pages', code: 'pages-source-not-utf8', recoverable: false, retry: RETRY.NEVER });
        }
        sourceByKey.set(keyOf(p), code);
        const malformed = navMalformedRefs(code);
        if (malformed.length) throw new BuildHalt(`page "${p.name}" has malformed navigation reference(s): ${malformed.join(', ')} — a cross-page link must be a double-quoted "PAGEREF_<key>" pageId literal, alone or followed only by casts such as \`as const\`; ${PAGEREF_RULE}`, { phase: 'pages', code: 'pages-malformed-navref', recoverable: false, retry: RETRY.NEVER });
        const { declaredNotReferenced, referencedNotDeclared } = navTargetParity((p.navigatesTo || []).map((n) => n.targetKey), navReferencedKeys(code));
        // A declared call can be absent only because the lexer cannot see it (it read a regex or a comment over it), and "declared-but-absent"
        // alone sends the author looking for a call that is plainly there: when the page has a guess, the halt names it.
        const hidden = declaredNotReferenced.length ? frontierNote(code) : '';
        if (declaredNotReferenced.length || referencedNotDeclared.length) throw new BuildHalt(`page "${p.name}" navigation parity mismatch — declared-but-absent: [${declaredNotReferenced.join(', ')}], referenced-but-undeclared: [${referencedNotDeclared.join(', ')}]${hidden ? ` — ${hidden}` : ''}`, { phase: 'pages', code: 'pages-nav-parity', recoverable: false, retry: RETRY.NEVER });
        // Fail-closed: a nav pageId must be a DECLARED "PAGEREF_<key>" — never a dynamic
        // expression (unverifiable target) or a hardcoded GUID literal in CANONICAL source (breaks cross-env
        // recreate and ships nav the design never declared). extractNavTargets classifies each nav call site's
        // pageId; 'pageref'-not-declared is already caught by navTargetParity, so here reject 'dynamic' + 'literal'.
        const badNav = extractNavTargets(code).filter((t) => t.kind === 'dynamic' || t.kind === 'literal');
        if (badNav.length) throw new BuildHalt(`page "${p.name}" has ${badNav.length} undeclared/non-symbolic navigation target(s) (dynamic expression or hardcoded page GUID) — cross-page navigation must use a double-quoted "PAGEREF_<key>" pageId declared via navigatesTo`, { phase: 'pages', code: 'pages-nav-parity', recoverable: false, retry: RETRY.NEVER });
        // A PAGEREF_ token nothing resolves (anywhere but the canonical pageId of a call the checker trusts — no comment is exempt) would ship as the literal
        // string — a dead link — so it halts here, before any page is created, naming the page and where the token is.
        const stray = strayPageRefs(code);
        if (stray.length) throw new BuildHalt(`page "${p.name}" has PAGEREF_ token(s) that no navigation rewrite will resolve, so they would ship as literal text: ${describePageRefLocations(stray)} — ${pageRefAdvice(stray)}`, { phase: 'pages', code: 'pages-stray-pageref', recoverable: false, retry: RETRY.NEVER });
        // The Griffel check, last, so a page's navigation problems — which a style fix does not touch — are reported first. The file named is the canonical source, as the spec gives it.
        // A page that is created, or whose source changed since the last recorded apply, is held to it; one that is sent again as it is gets a warning (griffelStanding above).
        if (uploadedThisRun(p)) {
          const problems = griffelStyleProblems(code).problems;
          if (problems.length) {
            const standing = griffelStanding(p, sourceSha);
            // A page that is not new is deployed already, possibly without a scroll context, so the suggested checker run passes `--existing`: its scroll findings are then
            // notes, and the Griffel fix asked for here is not turned into a layout rewrite the maker did not ask for (references/rules.md, Styling gotchas 6).
            const words = { surface: 'build', subject: `page "${p.name}"`, command: `node scripts/check-griffel-styles.js --file <page.tsx>${standing === 'new' ? '' : ' --existing'}` };
            const file = normalizePageSource(p).codeFile;
            if (standing === 'new' || standing === 'changed') {
              const note = standing === 'changed' ? 'Its source changed since the last build recorded for it, so it is held to the check as a new page is; left as it was, it would only be warned about.' : '';
              // `transient: false`, as for the receipt halt: this refuses the page's own source, before anything in the pages phase is written, so running the build again cannot change
              // the answer — but isTransientHalt (build-model-app.js) reads the halt's TEXT, which opens with the page's name, and a page called "SQL Timeout Report" would read as a
              // transient error: three more runs of every earlier phase, and a log that blames the service.
              throw new BuildHalt(describeGriffelRefusal(problems, file, { ...words, note }), { phase: 'pages', code: 'pages-griffel-shorthand', recoverable: false, retry: RETRY.NEVER });
            }
            griffelWarnings.push(describeGriffelWarning(problems, file, { ...words, standing }));
          }
        }
      }
      // The navigation targets this run MAKES (absent: `keyToId` holds no id for them) whose bindings the check before writing did not judge, because the run was told the page is deployed
      // (bindingCheckScope, `changedOnly.deployedKeys`) — one deleted in Maker since the last apply. The create sends the page's spec entry, bindings and all, so they are judged now, before the
      // first page is written, by the same verdict and with the same halt as that check (`preflight`: nothing is written yet — such a run writes nothing before its pages phase), and by what the
      // attempt has already read (bindingReadsOfAttempt): a name that check read is not read again, so a read here can neither add a request for it nor, failing, undo what that read proved. A
      // refused throttle wait stops the run here, as it does after that check. A run that was told nothing has none: every target was checked before it wrote anything.
      const madeUnchecked = pagesMadeUnchecked(spec, { changedOnly: bindingCheckScope(phases, opts.changedOnly), made: new Set(implemented.filter((p) => navTargets.has(keyOf(p)) && !keyToId.has(keyOf(p))).map(keyOf)) });
      if (madeUnchecked.length) {
        haltOnPageBindingConflicts(await judgePageBindings(provision, madeUnchecked, bindingReadsOfAttempt), opts.warn, scheduledByConfiguration(spec, phases));
        runner.stopIfRefused('preflight');
      }
      // The configuration gate (lib/configuration-build.js beforePages): a page that names a DECLARED connection reference or Custom API is written
      // only when this run observed the item usable (a reference with a proven connection, a Custom API with an implementation). What the data-model
      // step read back decides; an item it did not read is read now (GET only). The same pages the binding check judges, plus the targets this phase
      // makes (madeUnchecked). Nothing has been written in this phase yet. A page naming only undeclared items is untouched (warned about as before).
      if (configurationRun) await configurationRun.beforePages([...pagesStatingBindings(spec, { changedOnly: bindingCheckScope(phases, opts.changedOnly) }), ...madeUnchecked]);
      // After the whole scan, so a build that halts on a later page says only why it halted. Nothing has been written yet, and the pages that are warned about are sent as they are.
      if (typeof opts.warn === 'function') for (const warning of griffelWarnings) opts.warn(warning);

      // THE SOLUTION HOLDS THE PAGES TOO (AB#6443257). Every other component the build makes joins the spec's solution, but a page joins one only when it is added
      // explicitly — the add of the app brings its sitemap, never the pages its navigation opens (engine/features/pages/solution.js) — so a build made "in" a solution left
      // its pages out of it, and the solution exported an app whose navigation opens pages the target environment does not have. A page this run CREATES is
      // added as soon as it is made; one it UPDATES is re-asserted, as every component the build reuses is (engine/features/solution/membership.js): a page an earlier build
      // made outside the solution, or whose add failed, joins it now, and one the solution is proven to hold costs a read and no write. A page the run KEEPS without
      // writing it — a changed-only run leaves the pages it did not select as they are — is re-asserted the same way once the pages are written (the page manifest
      // step, below). The add brings the page's file rows with it (AddRequiredComponents). The page table's component type is the environment's: read HERE, before
      // the first page is written, so an environment that cannot say it halts the phase with nothing in it written. A system solution holds every component already
      // and is not added to.
      const pagesJoinSolution = !!(sol && sol.uniqueName) && !isRestrictedSolution(sol.uniqueName) && implemented.some(uploadedThisRun)
        // An SDK with no raw client to read with is a test double, as everywhere in this file: the real one always has it, so there is no type to read and no page is added.
        && !!(provision.dataverse && typeof provision.dataverse.get === 'function');
      let pageComponentType = null;
      let pageMembers = null;
      const pagesInSolution = new Set();
      if (pagesJoinSolution) {
        try {
          pageComponentType = await readPageComponentType(provision.dataverse);
        } catch (e) {
          throw new BuildHalt(`could not read the solution component type of a generative page, so the pages cannot join solution ${sol.uniqueName} — nothing in the pages phase was written: ${(e && e.message) || e}`, { phase: 'pages', code: 'pages-solution-type-unreadable', recoverable: true, ...retryFrom(e) });
        }
        pageMembers = createSolutionMembership({ read: provision, solutionUniqueName: sol.uniqueName, componentTypes: [pageComponentType] });
      }
      // `created`: a page this run has just made cannot already be a member, so it is added without the membership read.
      const pageIntoSolution = async (pageId, { created }) => {
        if (!pagesJoinSolution) return;
        const id = String(pageId).toLowerCase();
        if (pagesInSolution.has(id)) return;
        if (created || !(await pageMembers.has(id, pageComponentType))) {
          await provision.addSolutionComponent(pageComponent(id, pageComponentType, sol.uniqueName));
          pageMembers.note(id, pageComponentType);
        }
        pagesInSolution.add(id);
      };

      const mintedKeys = new Set();
      const deployment = new Map(); // key -> resolved code (nav sources only)
      // What a page write answered. The SDK's warnings, and a publish it could not prove, go to the build's log; a page that was SAVED but could not be
      // published is a halt — the page exists (the caller has recorded it by now), the runtime still serves the copy it had, and a re-run reuses the page
      // and publishes it (a page that already holds its content is published, not written again — unless this workspace recorded that this very content was
      // published, below, and that record is only ever written after a publish that was seen to take effect).
      const afterWrite = async (p, verb, written, fields) => {
        if (typeof opts.warn === 'function') for (const w of written.warnings || []) opts.warn(`page "${p.name}": ${w}`);
        if (written.publish && written.publish.kind === 'failed') {
          // The halt quotes the page's name, and in the parentheses the service's own words. What decides whether a run again can help is the FAILURE the backend caught — its status, its type, whether it
          // is a file error on the maker's machine — so the backend passes that error on (`publish.cause`) and the halt wraps it: a 429 or a 503 is run again, a file error, a refusal or an error that
          // says it must never be retried is not, and a page called "SQL Timeout Report" has no say. A backend that reports only the words (`detail`) gets those words read as the service's.
          throw new BuildHalt(`page "${p.name}" was ${verb} as ${written.pageId} and saved, but publishing it failed (${written.publish.detail}) — the runtime still serves the previously published copy. Re-run the build once the cause is cleared: the page is reused, not created again`, { phase: 'pages', code: 'pages-publish-failed', recoverable: true, ...retryFrom(written.publish.cause, String(written.publish.detail || '')) });
        }
        await rememberPublished(written, p, fields);
      };

      // WHICH PAGES ARE KNOWN TO BE PUBLISHED. A page that already holds what the spec asks for is not written, but the backend publishes it unless it is told that exactly this content was
      // published already (`publishedFingerprint`, genpage.update): the server cannot say whether an earlier run's publish of a page finished, and a page whose publish did not finish has to be
      // published by the next run. Without a record of its own that would publish EVERY unchanged page on EVERY rebuild — one PublishXml of several seconds each, ten pages ten publishes. So the build keeps the
      // record (lib/page-publish-records.js), written once a publish was SEEN to take effect (`verified`) and never otherwise: per page the hash of the content it was published with, and the versionnumber
      // of each of its file rows and of its own row, taken only from a published copy that was read back and found to hold that content and the compiled output the draft held at the publish (`provedVersions`, below).
      // The hash says what this workspace SENT; it cannot say that nobody has published anything else since — another workspace, another machine or Maker publishing other content and then leaving the
      // draft equal to the file would match it. The rows' versions are what moves (measured: publishing new content, or a draft-only save, moves the version of each file row it changes; an unchanged row
      // keeps its own; the page's own row moves with a write to it, a rename), so the hash is handed to `update` only while the versions read NOW are exactly the recorded ones (`publishesStillStanding`, below). A page that is not in the record, is there with
      // other content, has no versions (an earlier record, or a read that failed), or whose rows were added, removed or moved — new, changed since, saved by a run whose publish failed or was not proven,
      // changed from elsewhere, renamed, or a workspace that is new or cleared — is "not known to be published", and is published. A page a changed-only run leaves alone keeps its entry; the entry of a page the spec
      // no longer binds is dropped when the next is written. A full rebuild of the release before pages went through the SDK re-uploaded and re-published every page; this is what spares an unchanged
      // page that, and what it cannot see is spelled out in the record's header.
      const publishedPages = readPublishedPages(opts.workspaceDir, appUnique, opts.env);
      let publishRecordWarned = false;
      // The versions of every row a page's record vouches for, as one Map<row id, version> per page: its file rows (genpage.fileVersions) and its OWN row, keyed by the page's id (genpage.projectVersions). The name is in the
      // page's row and in none of its files, so a page renamed from elsewhere moves no file's version — the row's has to be read beside them. Map<page id, Map<row id, version> | null>: a page whose files or row could not be taken
      // as one known set is `null`. A backend that cannot read the row's version at all, or a read that fails, is `{ ok: false }`: nothing is certified, or found to stand, on rows that could not be read.
      const readRowVersions = async (ids) => {
        if (typeof genpage.fileVersions !== 'function' || typeof genpage.projectVersions !== 'function') return { ok: false, error: 'the page backend cannot read them' };
        const files = await genpage.fileVersions(ids);
        if (!files.ok) return files;
        const rows = await genpage.projectVersions(ids);
        if (!rows.ok) return rows;
        const versions = new Map();
        for (const id of ids) {
          const own = files.versions.get(id);
          const row = rows.versions.get(id);
          versions.set(id, own instanceof Map && typeof row === 'string' ? new Map([...own, [id, row]]) : null);
        }
        return { ok: true, versions };
      };
      // The versions of a page's rows that may go into the record: Map<row id, version>, or null — "no versions", which costs the next build a publish and nothing else. The versions only mean "the published
      // copy held this content while the files read so" when they belong to such a copy, and a read of them taken AFTER the SDK saw the publish take effect does not say that: a writer that published other content and
      // put this content back as a draft in between left the versions of ITS publication, with this build's hash beside them, and every rebuild then trusted the pair. So they are proved, in the order that proves them: the
      // versions, then the page's PUBLISHED copy read back and compared with the content that was sent (`publishedDiffers`) AND with the compiled output the draft held when it was published (`runtimeSha256`: the runtime is
      // what is certified, and the source does not say what runs), then the versions again. They are recorded only when both reads of the versions are one
      // consistent set and the same set — nothing moved while the copy was read, the page's own row (its name) included — and the copy held the content: the versions are then those of a published copy that holds it, whoever published it. A copy that differs
      // was published over from elsewhere and is said so; a read that fails, a set that moved, a publish that gave no evidence of the compiled output, or a backend that cannot read the copy or the row back says nothing and records none, as a failed read of the versions never said anything.
      const provedVersions = async (p, pageId, fields, fingerprint, runtimeSha256) => {
        try {
          if (!fields || typeof runtimeSha256 !== 'string' || typeof genpage.publishedDiffers !== 'function') return null;
          const first = await readRowVersions([pageId]);
          const before = first.ok ? first.versions.get(pageId) : null;
          if (!before) return null;
          const copy = await genpage.publishedDiffers(pageId, { ...fields, specBindings: true }, { runtimeSha256 });
          // `fingerprint` is the hash of the content the copy was compared with: it must be the hash the record keeps, or the answer is about other content.
          if (!copy.ok || copy.fingerprint !== fingerprint) return null;
          if (copy.differing.length) {
            if (typeof opts.warn === 'function') opts.warn(`page "${p.name}": its published copy, read back right after the publish, differs from what this build sent in its ${copy.differing.join(', ')} — it was published again from elsewhere — so it is not recorded as published, and the next build publishes it again`);
            return null;
          }
          // The answer must carry the compiled output it read, and it must be the one the draft held: an answer that says nothing of it — a backend that did not compare the runtime — certifies nothing.
          if (copy.runtimeSha256 !== runtimeSha256) return null;
          const second = await readRowVersions([pageId]);
          return second.ok && sameFileVersions(before, second.versions.get(pageId)) ? before : null;
        } catch { return null; }
      };
      const rememberPublished = async (written, p, fields) => {
        if (!opts.workspaceDir || typeof written.fingerprint !== 'string') return;
        const pageId = String(written.pageId).toLowerCase();
        if (written.receiptUpgraded) {
          // The record of an earlier publish was made before the spec stated the page's binding lists, and the update found that it stands for them too (it read the published copy and it holds them): the page was not written
          // and not published, so there is nothing new to prove — the record is renewed to the hash of what the spec states now, with the versions it already holds, which `publishesStillStanding` has just found to be the page's.
          const standing = publishedPages.get(pageId);
          if (!standing || !standing.files) return;
          publishedPages.set(pageId, { fingerprint: written.fingerprint, files: standing.files });
        } else {
          if (!written.publish || written.publish.kind !== 'verified') return;
          const files = await provedVersions(p, pageId, fields, written.fingerprint, written.runtimeSha256);
          publishedPages.set(pageId, { fingerprint: written.fingerprint, files });
        }
        const bound = new Set(Array.from(keyToId.values(), (id) => String(id).toLowerCase()));
        try {
          writePublishedPages(opts.workspaceDir, appUnique, opts.env, new Map([...publishedPages].filter(([id]) => bound.has(id))));
        } catch (e) {
          // Only a cache: the next build publishes the pages again, which is what it did before there was one. Said once, not once per page.
          if (!publishRecordWarned && typeof opts.warn === 'function') {
            publishRecordWarned = true;
            opts.warn(`could not save which pages this build published (${(e && e.message) || e}), so the next build publishes them again`);
          }
        }
      };
      // The recorded publishes that still stand: Map<page id, fingerprint> for each page whose rows read now — its files' and its own — are exactly the recorded set with the recorded versions. ONE read for all of the pages
      // that have a record with versions. Anything else is absent from the map and costs the page a publish: a page with no versions in its record, a read that fails (said once), a page whose rows
      // cannot be read as one consistent set, a row added, removed or moved, a page renamed. The read is the plain one both here and when the versions were recorded (readRowVersions): see the record's header.
      const publishesStillStanding = async () => {
        const standing = new Map();
        const recorded = Array.from(keyToId.values(), (id) => String(id).toLowerCase()).filter((id) => publishedPages.has(id) && publishedPages.get(id).files);
        if (!recorded.length) return standing;
        let read;
        try {
          read = await readRowVersions(recorded);
        } catch (e) {
          read = { ok: false, error: String((e && e.message) || e) };
        }
        if (!read.ok) {
          if (typeof opts.warn === 'function') opts.warn(`could not read the versions of the pages' files and rows (${read.error}), so the pages are published again, as they are when nothing is recorded`);
          return standing;
        }
        for (const id of recorded) {
          const entry = publishedPages.get(id);
          if (sameFileVersions(entry.files, read.versions.get(id))) standing.set(id, entry.fingerprint);
        }
        return standing;
      };

      // (2+3) Inside ONE "resolve cross-page navigation" step: create-absent-first for ABSENT nav TARGETS
      //       (upload symbolic source to mint an id; persist the manifest IMMEDIATELY after EVERY create for
      //       crash-safety), then RESOLVE the graph once every referenced target has an id (fail-closed
      //       on a dangling target).
      if (appHasCrossPageNav(spec)) {
        await runner.run('pages', 'resolve cross-page navigation', async () => {
          for (const p of implemented) {
            const key = keyOf(p);
            if (keyToId.has(key) || !navTargets.has(key)) continue; // only ABSENT targets need pre-minting
            const fields = { name: p.name, source: sourceByKey.get(key), prompt: p.prompt, agentMessage: p.agentMessage, dataSources: p.dataSources || [], model: p.model, ...statedPageBindings(p) };
            const up = await createPage(p, fields);
            recordCreate(p, up.pageId);
            keyToId.set(key, up.pageId);
            result.created.pages[key] = up.pageId;
            result.created.pageSourceShas[key] = scannedSha.get(key);
            mintedKeys.add(key);
            await persistNow();
            await afterWrite(p, 'created', up, fields);
            await pageIntoSolution(up.pageId, { created: true });
          }
          const navSources = new Map();
          for (const p of implemented) if ((p.navigatesTo || []).length) navSources.set(keyOf(p), { code: sourceByKey.get(keyOf(p)) });
          const { deployment: dep, unresolved, residual } = resolvePageRefs(navSources, keyToId);
          if (unresolved.length) throw new BuildHalt(`unresolved cross-page navigation target(s): ${unresolved.join(', ')} — a page navigates to a key that isn't a built page`, { phase: 'pages', code: 'pages-dangling-navref', recoverable: false, retry: RETRY.NEVER });
          // The resolved copy is checked again, because the lexer can read it differently from the source: each token became a longer page id,
          // which can move a `(` out of the lexer's look-behind (see lexNavigation in pageref-resolver.js). The check is a plain scan of the text
          // with no exemption: ANY PAGEREF_ token left in it, in a comment too, would ship as literal text, so the page halts here — after the
          // targets were minted, which the copy needs, but before any page is updated with it.
          if (residual.length) {
            const left = residual.filter((r) => r.page === residual[0].page);
            const owner = implemented.find((p) => keyOf(p) === residual[0].page);
            throw new BuildHalt(`page "${owner ? owner.name : residual[0].page}" has PAGEREF_ token(s) left once its navigation links were resolved, so they would ship as literal text: ${describePageRefLocations(left)} (line and column are in the resolved copy) — ${pageRefAdvice(left)}`, { phase: 'pages', code: 'pages-stray-pageref', recoverable: false, retry: RETRY.NEVER });
          }
          for (const [k, code] of dep) deployment.set(k, code);
          return `${deployment.size} navigation source(s)`;
        });
      }

      // (4) UPLOAD-ONCE — exactly one runner.run/skip per page. A non-nav page already minted in step 2 is
      //     final (skip). Every UPDATE asserts the returned id matches the requested id. Persist the
      //     manifest immediately after each create.
      //
      // #changed-only selectedKeysOnly: on a pages-only fast apply, upload ONLY the changed page keys — the
      // whole-app scan/reconcile/removal/shared checks above still run over ALL pages (safety), but
      // re-uploading an UNCHANGED page would clobber an out-of-band Maker edit to it (data loss).
      // keyToId already holds every existing page's live id (reconciled from the manifest/enumerate), so a
      // changed page that navigates to an unchanged page still resolves its target without re-uploading it.
      // (`selectedKeys` is the one read above, ahead of the scan.)
      //
      // The pages the loop writes IN PLACE — a page id the build began with, which it now overwrites; never one this run created (step 2's
      // navigation targets included), which no other app could have held when the build began — are checked for sharing once more right
      // before the first of them is written, and once after the last (see "The scan is a snapshot" above). A halt there comes before any page
      // the build began with is written in place, so it says so. `transient: false`: another app's navigation still holds the page, so the build's own re-run of a
      // halt it takes for transient (isTransientHalt, build-model-app.js, which reads the message) would only halt again — marked outright,
      // since the message quotes other apps' names, which no transient pattern should ever be able to turn into a re-run.
      const writesInPlace = new Set(implemented.filter((p) => {
        const key = keyOf(p);
        if (selectedKeys && !selectedKeys.has(key)) return false;
        return keyToId.has(key) && !mintedKeys.has(key);
      }).map(keyOf));
      let checkedBeforeWritingInPlace = false;
      const updatedInPlace = new Map();
      // The last scan: a page another app took in while the uploads ran has been written all the same, so it is reported, with the app it is
      // in; one only SAVED there shows the new content once that app is published. It runs when the loop stops early too, since what it wrote
      // before stopping is written. It never throws: the pages are written, nothing is left to refuse, and the halt that stopped the loop
      // must reach the caller as it was.
      const reportSharedAfterWrites = async () => {
        if (!updatedInPlace.size) return;
        const report = (message) => { if (typeof opts.warn === 'function') opts.warn(message); };
        let checked;
        try { checked = await scanShared(Array.from(updatedInPlace.keys())); } catch (e) { checked = { scan: withCause({ ok: false, error: String((e && e.message) || e) }, e) }; }
        const { scan, entries } = checked;
        if (!entries) {
          const why = !scan.ok ? scan.error : `${scan.unreadable.length} app(s) had an unreadable sitemap (${scan.unreadable.join(', ')})`;
          report(`could not check again, once they were written, that the ${updatedInPlace.size} page(s) this build updated in place are not shared with another app: ${why}`);
          return;
        }
        for (const s of entries) {
          report(`generative page "${updatedInPlace.get(String(s.id).toLowerCase()) || s.id}" ${s.text} was taken into another app's navigation while this build was updating it, so its new content ${s.published ? 'shows there too' : 'will show there once that app is published'}. ${detachAdvice(s.detach)}`);
        }
      };
      // Read once, here: the pages the loop below updates are the ones `keyToId` holds, and the cross-page navigation step above has minted its targets by now.
      const standingPublishes = await publishesStillStanding();
      try {
        for (const p of implemented) {
          const key = keyOf(p);
          if (selectedKeys && !selectedKeys.has(key)) { runner.skip('pages', `page "${p.name}" (unchanged — changed-only)`); continue; }
          const isNav = (p.navigatesTo || []).length > 0;
          if (!isNav && mintedKeys.has(key)) { runner.skip('pages', `page "${p.name}" (created)`); continue; }
          // Taken here, ahead of the page's step rather than inside it, so a halt reaches the caller as raised: a scan that fails stays recoverable,
          // as it is at the first scan, and the message is its own.
          if (writesInPlace.has(key) && !checkedBeforeWritingInPlace) {
            checkedBeforeWritingInPlace = true;
            const shared = await sharedPagesNow(Array.from(writesInPlace, (k) => keyToId.get(k)));
            if (shared.length) {
              throw new BuildHalt(`generative page(s) became shared across apps while this build ran: ${shared.map((s) => s.text).join('; ')} — refusing to UPDATE a page another app's sitemap references (a rebuild would mutate shared content); no page this build began with has been updated in place. ${detachAdvice(shared.flatMap((s) => s.detach))}`, { phase: 'pages', code: 'pages-shared-across-apps', recoverable: false, retry: RETRY.NEVER });
            }
          }
          await runner.run('pages', `page "${p.name}"`, async () => {
            const requestedId = keyToId.get(key);
            // The EXACT text we write, so the caller can record a MEASURED deployedSha (a nav source's deployed text differs from
            // its canonical source — PAGEREF_ is resolved to GUIDs — so deployedSha must never be assumed equal to the source hash).
            // For a non-nav page it is the text the scan read and checked — not a new read of the canonical file, saved again maybe.
            const deployedBytes = isNav ? deployment.get(key) : sourceByKey.get(key);
            // The spec's data sources are authoritative, as they always were: a page that lists none is bound to none. The model and name ride along
            // too, but the page's own are kept when the spec has none (the SDK writes only what differs; pac stored whatever `--model` it was
            // sent, so a re-upload without one used to wipe a deployed page's model id to ""). A downloaded spec carries the model (pages[].model).
            // The connector and Custom API bindings go the same way, and only when the page states them: one it leaves out is the deployed page's own, and a list it states — `[]` too — replaces it. They are the spec's, which
            // states each entry by the properties it can carry (lib/page-bindings.js), so the update reads them against the page's own entries (`specBindings`): a page that already holds what the spec states is not
            // written, and an entry that is changed keeps what the spec could not state of it.
            // `caller: 'build'` words the advice for an UPDATE that may have landed: the build keeps no base marker, and reads every page again when it runs.
            const fields = { name: p.name, source: deployedBytes, prompt: p.prompt, agentMessage: p.agentMessage, dataSources: p.dataSources || [], model: p.model, ...statedPageBindings(p) };
            // `publishedFingerprint` is what this workspace recorded about the page's last publish, handed over only while the page's files still read as they did right after it (`publishesStillStanding`):
            // a page that already holds this very content, and was not touched from elsewhere since, is not published again.
            const up = requestedId ? await genpage.update(requestedId, { ...fields, caller: 'build', runtimeEvidence: true, specBindings: true, publishedFingerprint: standingPublishes.get(String(requestedId).toLowerCase()), ...(opts.throttle ? { throttle: opts.throttle } : {}) }) : await createPage(p, fields);
            if (!requestedId) recordCreate(p, up.pageId);
            // An UPDATE (requestedId set) must return the SAME id, else a resolved sibling could point at
            // a stale target. Case-insensitive (Dataverse may echo a differently-cased GUID).
            if (requestedId && String(up.pageId).toLowerCase() !== String(requestedId).toLowerCase()) throw new BuildHalt(`page "${p.name}" UPDATE returned a different id (${up.pageId} != ${requestedId}) — refusing to finalize with an inconsistent target`, { phase: 'pages', code: 'pages-update-identity-mismatch', recoverable: false, retry: RETRY.NEVER });
            if (requestedId && writesInPlace.has(key)) updatedInPlace.set(String(requestedId).toLowerCase(), p.name);
            // Key by the STABLE key (p.key||p.name): appDef resolves result.pages[s.page] where s.page is the
            // migrated KEY (:506). Keying by name left v2 key-referenced subareas unresolved.
            keyToId.set(key, up.pageId);
            result.created.pages[key] = up.pageId;
            result.created.pageDeployedShas[key] = sha256(deployedBytes);
            // The source this send was judged on, which is the one the baseline records for the page (see `scannedSha`).
            result.created.pageSourceShas[key] = scannedSha.get(key);
            await persistNow(); // manifest carries this id BEFORE the next create (crash-safety, design §9)
            await afterWrite(p, requestedId ? 'updated' : 'created', up, fields);
            await pageIntoSolution(up.pageId, { created: !requestedId });
            return up.pageId;
          });
        }
      } finally {
        await reportSharedAfterWrites();
      }

      // (5) Persist the FINAL manifest (deduped no-op after per-create persists). Skipped for a page-less
      //     (removal-only / detach) run — there is no page identity to record, and writing an empty manifest
      //     would needlessly create/update the web resource. The scan/create/upload steps above are already
      //     no-ops when spec.pages is empty (they iterate over spec.pages / implemented).
      //     The solution holds every page the manifest binds, not only the pages this run wrote (AB#6443257). A changed-only run writes the pages it selected
      //     and leaves the rest as they are — their content is the maker's to keep — but not out of the solution: a navigation target an earlier attempt of the
      //     run made, and whose add was refused or never sent, is bound by its creation receipt now and not written again, so nothing else would add it, and the
      //     build's retry, which keeps the selection, would succeed with that page outside the solution. Each such page is asserted as a page the run updates is
      //     (pageIntoSolution): the one read of the solution's pages answers all of them, and only a page the solution is not proven to hold is added, as a full
      //     build adds it. A page this run wrote was asserted then, and costs nothing here; a run that writes no page asserts none.
      if ((spec.pages || []).length) {
        await runner.run('pages', `page manifest ${manifestResourceName(appUnique)}`, async () => {
          await persistNow();
          for (const p of implemented) if (keyToId.has(keyOf(p))) await pageIntoSolution(keyToId.get(keyOf(p)), { created: false });
          return manifestResourceName(appUnique);
        });
      }
      // (6) Finalize the sitemap (the true commit point — only after all resolved uploads succeed). For a
      //     page-backed app this writes the resolved GenPage SubAreas. For an EXISTING app the app-shell
      //     write was deferred, so this is the SOLE existing-app sitemap write — including the intentionally
      //     page-less sitemap on an authorized removal/detach (result.created.pages is empty, so appDef emits
      //     no GenPage SubAreas). A FRESH page-less app already had its sitemap written by the app-shell
      //     create path, so it needs no finalize here.
      // #changed-only (pages-only content re-upload): the finalize below rebuilds the WHOLE sitemap via
      // appDef(spec, result.created) and rewrites /siteMap + components. In a pages-only apply result.created
      // holds only app+pages, so appDef would THROW on any dashboard subarea (:610-611, result.dashboards
      // empty) and STRIP the app's form/view/chart component registrations (:635). A pure content re-upload
      // leaves the key→pageId map unchanged, so the sitemap needs no rewrite — skip the finalize in that
      // submode. Any sitemap-changing apply (and every full build) still finalizes.
      // A NEW app whose navigation holds only page entries does not exist yet: the app step left its create to this step, so the step
      // CREATES it, with the whole navigation — every page now has its id — in its first sitemap (createAppWithPages). There is no live
      // sitemap to fence or rewrite and no header to compare: the create writes the spec's name, description and routing description
      // itself, as the app step's create does. It is the app step's work, so it is reported, and fails, in that phase.
      const skipSitemapFinalize = !!(opts.changedOnly && opts.changedOnly.skipSitemapFinalize);
      if (attemptState.createAppWithPages) {
        await runner.run('app-shell', `app "${spec.app.name}" (created with its pages)`, () => attemptState.createAppWithPages());
      } else if (!skipSitemapFinalize && (appHasPageSubareas(spec) || attemptState.appWasExisting)) {
        await runner.run('pages', 'finalize sitemap (genpage subareas)', async () => {
          await provision.fetchArtifact('app', result.created.app);
          const mainFormsByTable = await resolvedMainForms();
          const full = appDef(spec, result.created, { mainFormsByTable });
          await assertAuthorizedSitemapRewrite(provision, result.created.app, full.siteMap, opts.authorizedSitemapRemovals, 'pages');
          await provision.updateElement('app', result.created.app, '/siteMap', await siteMapOverLive(provision, result.created.app, full.siteMap, opts, result.created));
          // #583: the header — its routing description, and the app's name and description — rides THIS push whenever the pages
          // phase runs (the app-shell branch defers it here). An app this run created already carries its name and description from
          // that create, so only the routing description is looked at there, as before.
          const header = await applyAppHeader(provision, spec, result.created.app, { text: attemptState.appWasExisting, warn: opts.warn });
          const appName = (spec.app && spec.app.name) || result.created.app;
          requireSuccessfulPush(await appWriters.push(result.created.app, appName, header), 'app sitemap finalize', opts.warn);
          await ensureThemeApplied(result.created.app);
          reportPartialPush(noteAppPublishLock(result.skipped, await appPublication.publishApp(result.created.app)), `app ${appName}`, opts.warn);
          return result.created.app;
        });
      } else {
        // planFor budgets this step for every pages-phase run, so consume the slot even when there is
        // nothing to write — otherwise the remaining steps renumber past the advertised total.
        runner.skip('pages', `finalize sitemap (genpage subareas) (${skipSitemapFinalize ? 'content-only re-upload — sitemap unchanged' : 'no sitemap change'})`);
      }

      // Generative pages on forms (forms[].genPages): once the pages exist (their ids are keyToId's) and inside this phase's lease. One call does the
      // whole step (lib/form-page-embeds.js runFormPageEmbeds): it reads each form fresh, adds or updates only the cells the spec names (by their stable
      // key), sends each add through the build's create port, and owes the form's publish to the run's publication — a
      // form is published with the table it belongs to (publishReconciled), never on its own ahead of it. What it saved is kept in
      // `result.formPageEmbeds` before anything stops. A requested embed that was refused or whose outcome is unknown halts the phase
      // (`form-page-embeds-incomplete`): the maker asked for it, so a build without it is not a success.
      // A content-only re-upload (changed-only fast apply) runs only when every change is a page's content — a form or an embed that changed makes it
      // a full build — so the embeds there are the ones the last full build applied, and the step is skipped, said as such.
      if (hasFormPageEmbeds(spec)) {
        if (skipSitemapFinalize) {
          runner.skip('pages', 'embed generative pages on forms (content-only re-upload — forms unchanged)');
        } else {
          await runner.run('pages', 'embed generative pages on forms', () => runFormPageEmbeds(spec, {
            provision,
            formIdOf: (f) => result.created.formIds[formIdentityKey(f)] || null,
            keyToId,
            // The build's create port (it allocates each add's ids and runs the write once) and the managed-artifacts store the declared views,
            // charts and command bars use (`opts.managedArtifacts`, featureCtx.managed): an embed is found again by its key's binding. Without a
            // create port every add is refused (`create-port-unavailable`); without a store every embed is unknown (`managed-bindings-unavailable`,
            // nothing read or written) — the CLI build has no store in this release — and either halts the phase.
            creates: opts.creates,
            managed: featureCtx.managed,
            publication: { queue: ({ id, table, label }) => publishReconciled('form', id, table, label) },
            // Called before any halt or rethrown failure too, so a partial save's bindings are recorded with the store before the build stops.
            report: (embeds) => {
              result.formPageEmbeds = embeds;
              if (managedArtifacts) for (const b of (embeds && embeds.managedBindings) || []) managedArtifacts.recordApplied(b);
            },
            warn: opts.warn,
            phase: 'pages',
          }));
        }
      }

      // Pin the default public view of each table the pages written in this run read. The maker's "/" picker lists a page's tables from the app's components,
      // pac pinned each table's default view into the app on EVERY upload — this build's included — and the SDK's page write does not. One app operation does it
      // for all of them: the backend's placeInApp with no page to place and only the tables, the call the standalone upload makes (the logic is that call's, not a
      // second copy). It runs once the pages are written and recorded, and the sitemap is final: it reads the app's CURRENT layer and writes nothing when every
      // view is already pinned, so a rebuild that changed no page's tables costs one read. A page works without its views, so a failure to pin is a warning, not a halt.
      // It adds those views and NOTHING else of the app's components. The SDK's app push, which carries the pin, would also add every active Main form, public view and chart of each table the
      // navigation opens — undoing this build's own `app.mainForms` list, and putting back what the app's maker took out of the app — so the backend limits it to the views it pins
      // (lib/app-component-scope.js). The sitemap push above is the build's own — it owns the whole app, and carries `mainFormsByTable` — and is not limited.
      // When it does write — a view the app lost is pinned again — it pushes and publishes the app inside the backend, which is the one writer of the app that a changed-only re-upload
      // of a page has (it runs this phase alone, with no app step and no finalizer), so it is handed the request to send before it writes (appWriters.placeViews). It pushes the app as the
      // server holds it and not the spec's navigation, so the request is made for the tables of THAT navigation, which the backend reports to it.
      // `result.created.pages` holds the pages this run wrote (a page it left alone — changed-only — is not in it).
      const writtenTables = [...new Set(implemented.filter((p) => result.created.pages[keyOf(p)] !== undefined).flatMap((p) => p.dataSources || []))];
      if (writtenTables.length && typeof genpage.placeInApp === 'function') {
        // The app is edited in the authoring language this build made it in (the SDK refuses to push an artifact fetched in another one, and a label is written in it).
        const pinLanguage = opts.preResolvedLanguageCode || opts.languageCode;
        try {
          const placed = await appWriters.placeViews(genpage, result.created.app, { pages: [], dataSources: writtenTables, ...(pinLanguage ? { languageCode: pinLanguage } : {}) });
          if (typeof opts.warn === 'function') for (const w of (placed && placed.warnings) || []) opts.warn(`default views of the pages' tables: ${w}`);
        } catch (e) {
          if (typeof opts.warn === 'function') opts.warn(`the pages were written, but their tables' default views could not be added to the app's components, so the maker's "/" picker may not list them (${(e && e.message) || e})`);
        }
      }
    } catch (error) {
      halted = { error };
      throw error;
    } finally {
      // Always release the advisory lease, and remove the backend's throwaway workspace (it holds every page's source). The backend is disposed only once the
      // storage calls it had under way have settled (an operation can still be running when a phase halts), so this waits for that before the lease is released.
      // A folder it could not remove (`{ left }`) still holds page source, so the build says so: a success that left it there would be silent about it.
      if (ownGenpage && typeof genpage.dispose === 'function') {
        try {
          const leftOnDisk = leftOnDiskWarning(await genpage.dispose());
          if (leftOnDisk && typeof opts.warn === 'function') opts.warn(leftOnDisk);
        } catch { /* best-effort */ }
      }
      // On the engine route (`bound`, never today's) the backend is this attempt's lease's, disposed here as well, before the lock is released, so a later phase
      // that fails finds no page source left. Its disposal (host/engine-build-deps.js) reports what it left and is not asked again; one that fails is the phase's
      // error, or is carried by the halt as `disposeFailure`. On this route a backend handed in is always the lease's (host/engine-build-deps.js leasedGenpage); it is called inside a promise so one that throws as it is called is the same failure, and the lock is still released.
      const unDisposed = callInputs.bound && !ownGenpage ? await Promise.resolve().then(() => genpage.dispose()).then(() => null, (error) => ({ error })) : null;
      lease.release();
      if (unDisposed && !halted) throw unDisposed.error;
      if (unDisposed) require('../../host/keep-primary.js').keepPrimary(halted.error, 'disposeFailure', unDisposed.error);
    }
  }
}

module.exports = { pagesPhase };
