'use strict';
// The pages phase. Moved from host/sdk-build.js unchanged.

const { leftOnDiskWarning } = require('../../support/left-on-disk.js');
// From the engine contract directly: host/app-spec.js re-exports these unchanged and binds host facts only to validateAppSpec.
const { formIdentityKey, statedPageBindings } = require('../../contract/app-spec.js');
const { pagesStatingBindings } = require('../../features/pages/page-binding-targets.js');
const { requireSuccessfulPush, reportPartialPush } = require('../../features/tables/entity-provision.js');
// The page backend stays on the host: the engine route hands it as opts.genpage, else the phase makes one with the composition's maker
// (`callInputs.defaults.genpageSdk`, host/genpage-sdk.js makeGenpageSdk on Node). Its pure helpers are the engine's, which host/genpage-sdk.js re-exports.
const { unescapePacName, holdsWhatWasSent, describeDivergence } = require('../../features/app/genpage-sdk.js');
const { hasFormPageEmbeds } = require('../../contract/form-page-embeds.js');
const { runFormPageEmbeds } = require('../../features/app/form-page-embeds.js');
const { typescriptProviderOptions } = require('../../features/pages/typescript-provider.js');
const { manifestResourceName, reconcilePageIds } = require('../../features/pages/manifest.js');
// MEMBERSHIP authority (the app's live sitemap) + the cross-app shared-page scan. fetchSitemap is
// fail-closed & discriminated; fetchAppsForPages is the only way to prove a generative page is not
// shared, since a genpage has no appmodulecomponent row (grounded live probe).
const { fetchSitemap, navigationProof } = require('../../features/app/sitemap-pages.js');
// Structural nav oracle - used in the section 9 PAGEREF_ scan/parity/resolve pipeline. `extractNavTargets`
// classifies every generative navigateTo pageId at a REAL call site (never a decoy string / comment GUID). The engine's oracle: the resolve is
// handed the page readers from the writer's `pageViews` port, the set host/pageref-resolver.js injected before (host/typescript-views.js on Node).
const { resolvePageRefs, describePageRefLocations, pageRefAdvice } = require('../../features/pages/pageref-resolver.js');
const { isRestrictedSolution } = require('../../managed/system-solutions.js');
const { noteAppPublishLock } = require('../../features/app/app-publication-policy.js');
const { createSolutionMembership } = require('../../managed/membership.js');
const { readPageComponentType } = require('../../features/pages/solution.js');
const { RETRY, judgeFailure, retryFrom } = require('../../transport/retry-policy.js');
// The app module's uniquename (engine/contract/app-unique-name.js: the spec's own, else derived from the publisher prefix and display name). Shared
// with the teardown engine and the standalone managed fence so all three agree on the identity.
const { appUniqueName } = require('../../contract/app-unique-name.js');
const { BuildHalt } = require('./common.js');
const { assertUnconfirmedWebResourceIdentity, checkRecordedWebResourceName } = require('./web-resource-writes.js');
const { readPageManifest } = require('./app-artifacts.js');
const {
  appHasCrossPageNav,
  appHasPageSubareas,
  bindingCheckScope,
  haltOnPageBindingConflicts,
  judgePageBindings,
  scheduledByConfiguration,
} = require('./page-checks.js');
const { appDef, applyAppHeader } = require('./app-header.js');
const { assertAuthorizedSitemapRewrite, siteMapOverLive } = require('./sitemap-fence.js');
const { genpageCommand, detachAdvice } = require('./page-commands.js');
const { setupPageIdentity } = require('./pages-identity.js');
const { setupSharedPageScan } = require('./pages-shared-scan.js');
const { setupPageCreation, takePageReader, refuseParserlessReader } = require('./pages-create.js');
const { setupPageDeployment } = require('./pages-deployment.js');
const { setupWritesInPlace } = require('./pages-write-in-place.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them

// The pages phase.
async function pagesPhase(callInputs, attemptState) {
  const pagesRun = { callInputs, attemptState };
  const { spec, opts, provision, phases, has } = callInputs;
  // The workspace, the pages lock and the page creation records come from the writer's ports (engine/ports/writer.js): the pages lock is
  // two files (one keyed without regard to case, one spelled as every earlier release spells it), each taken through the snapshot lease's
  // exclusive create-and-reclaim and reclaimed only from a build that is provably gone. The diagnostics line the cleanup reports through is read here too,
  // and the `files` port: on Node `files.join` / `files.resolve` are path.join / path.resolve (which reads the process's working folder,
  // as the halts that name the pending records always did); a deployed page is hashed through pages-create.js's per-run memo (`sourceDigestOf`). `pageViews`, the page readers every read of a page asks, is taken first and once
  // (pages-create.js takePageReader): a port that is not a reader is refused, typed, before anything is made or read.
  const pageViews = takePageReader(pagesRun);
  const { leases, stores: { pageOwnership }, diagnostics: { line: reportLine }, files } = callInputs.ports;
  pagesRun.phases = phases;
  pagesRun.provision = provision;
  pagesRun.opts = opts;
  pagesRun.spec = spec;
  const { sol, managedArtifacts, runner, bindingReadsOfAttempt, result, featureCtx, configurationRun, unconfirmedWebResources, solutionMembers, publishReconciled, appWriters, appPublication, ensureThemeApplied, resolvedMainForms } = attemptState;
  pagesRun.solutionMembers = solutionMembers;
  pagesRun.unconfirmedWebResources = unconfirmedWebResources;
  pagesRun.runner = runner;
  pagesRun.sol = sol;

  // 7b. Pages (generative pages). The app now exists - or, for a NEW app whose navigation holds only page entries, it is created at the
  //     end of this phase, once its pages exist (`createAppWithPages`); implement the full section 9 protocol: structural scan/parity
  //     BEFORE any write (fail-closed) -> create-absent-first for nav targets (persist manifest after EVERY
  //     create, crash-safety) -> resolve nav pagerefs into run-scoped staging (never mutate canonical source)
  //     -> upload-once with UPDATE-identity guard -> sitemap finalize. All under a single-machine advisory
  //     lockfile (courtesy, not a correctness guarantee - convergence spine is the safety guarantee).
  // Run the pages phase when the phase is enabled AND there is page work to do: the spec declares pages,
  // OR the app already existed (an existing app may still reference live pages the new spec dropped;
  // the destructive-removal gate below must run even when spec.pages is now empty), OR the app is still to be
  // created here. A FRESH app with no spec pages has nothing to build and no pre-existing pages to remove, so it
  // is correctly skipped (this also avoids spinning up genpage enumeration for every page-less app build).
  {
    // The page backend: the SDK on a throwaway workspace of its own, removed in the finally below (never the app folder's, whose copies of a
    // page would be stale the moment anyone saved it). `opts.genpage` is a seam for the tests, and is the caller's to dispose - except on the engine route, where it is the attempt's lease's and is disposed below. The run's throttle budget
    // (`opts.throttle`) is handed to it, so the HTTP client it makes draws its waits for a throttled read or publish from the same five minutes as the page writes do; so is the run's publication barrier, the one authority over what this run may publish, so a page's change set and publish meet the holds, routes and pins every other write of the run meets.
    const ownGenpage = !opts.genpage;
    // `opts.typescript` is the caller's TypeScript provider (engine/features/pages/typescript-provider.js): the backend takes it as `typescript` - the namespace or the SDK's
    // provider function, as given - and compiles every page with it. Absent, the backend loads the vendored compiler lazily, as before.
    // The maker is the composition's (engine/ports/writer.js WRITER_DEFAULTS genpageSdk), called here with the arguments the phase always
    // handed host/genpage-sdk.js makeGenpageSdk, so the backend is made at the same moment, from the same options.
    const genpage = opts.genpage || callInputs.defaults.genpageSdk(opts.env, { throttle: opts.throttle, publicationBarrier: opts.publicationBarrier, ...(opts.transport || {}), ...typescriptProviderOptions(opts.typescript).backend });
    pagesRun.genpage = genpage;
    const appUnique = appUniqueName(spec);
    pagesRun.appUnique = appUnique;
    // Recovery guard: the app id is only populated by app-shell (this run). If pages runs without it
    // (e.g. --from pages), there is nothing to upload against - HALT and require a FULL rerun. An app the app step left to this
    // phase to create has no id yet, by design: it is made below, once the pages exist.
    if (!result.created.app && !attemptState.createAppWithPages) throw new BuildHalt('pages phase requires the app (app-shell) in the same run \u2014 the app id is not carried across invocations. Re-run a FULL build (do not use --from pages).', { phase: 'pages', code: 'pages-requires-app', recoverable: false, retry: RETRY.NEVER });
    // A host whose page reader has no parser, with a page it cannot read without one, is refused here - before the lease, so nothing of this
    // phase is written (pages-create.js refuseParserlessReader).
    refuseParserlessReader(pagesRun);
    const wsDir = leases.workspaceOf(opts);
    // Advisory lease: acquired OUTSIDE the try so a failed acquire (pages-locked HALT) never triggers the
    // finally that would release a lease we never held. Correctness rests on the convergence spine, not this.
    // A lock a killed build left behind is released by this call, and `opts.warn` says so.
    const lease = leases.acquirePages(wsDir, appUnique, { warn: opts.warn });
    let halted = null;
    try {
      // -- THREE AUTHORITIES (Identity - Existence - Membership) -------------------------------------
      // EXISTENCE (the environment-wide page list, drafts included) drives create-vs-reuse. Fail-closed: a failed
      // listing must NOT look like "no pages" (that would recreate everything). This is NOT the sitemap -
      // a page created + manifested but not yet finalized into the sitemap is still in EXISTENCE, so a
      // crash-after-create converges to REUSE, not a duplicate.
      const enumd = await genpage.enumerateEnv();
      pagesRun.enumd = enumd;
      // The listing failed: what a run again may do follows the service's answer in `enumd.error` (the listing names no page of the maker's).
      if (!enumd.ok) throw new BuildHalt(`generative-page existence enumeration failed \u2014 refusing to (re)create pages against an unknown page set: ${enumd.error}`, { phase: 'pages', code: 'pages-existence-failed', recoverable: true, ...retryFrom(enumd.cause, enumd.error) });

      // MEMBERSHIP (this app's live sitemap) - fail-closed & discriminated. Fetched BEFORE
      // reconcile because reconcile's provenance guard needs the sitemap id set (a spec pageId may bind
      // only when it is a proven member of THIS app). A page-bearing build has just created or is editing
      // the app, so the sitemap MUST be readable; ok:false is a real failure, never "empty". A fresh app's
      // sitemap is validly empty of genpages here -> ids:[] (correct). Reused below for the removal gate.
      // An app this phase is still to create (`createAppWithPages`) has no sitemap: the app step's read found no app a moment ago, so
      // nothing is a member of it and nothing is read. Its answer is the one fetchSitemap gives for an app that does not exist, which the
      // conflict advice below (navigationProof) reads the same way. That proves no page: an id binds only through the creation receipt
      // a build of this app wrote for it (reconcilePageIds) - the rule that already binds a page made by a build that stopped before its
      // finalizer - and the removal gate has no live page of this app to protect.
      const membership = attemptState.createAppWithPages ? { ok: false, reason: 'app-not-found' } : await fetchSitemap(provision, appUnique);
      if (!membership.ok && !attemptState.createAppWithPages) throw new BuildHalt(`could not read the app sitemap (${membership.reason}) \u2014 refusing to proceed without verifying the app's page set`, { phase: 'pages', code: 'pages-sitemap-read-failed', recoverable: true, ...retryFrom(membership.cause, membership.detail) });
      const sitemapIds = membership.ok ? membership.ids : [];
      pagesRun.sitemapIds = sitemapIds;

      // IDENTITY (the durable manifest, discriminated read). A PRESENT-but-unparseable manifest is CORRUPT
      // and must HALT fail-closed BEFORE reconcile - reconciling it as "no identity" would recreate the
      // app's existing pages as orphans. An ABSENT manifest (present:false) is normal for a fresh app.
      const { id: readId, manifest, text, present } = await readPageManifest(provision, appUnique);
      pagesRun.text = text;
      pagesRun.readId = readId;
      const recordedManifestId = unconfirmedWebResources.idOf(manifestResourceName(appUnique));
      assertUnconfirmedWebResourceIdentity(manifestResourceName(appUnique), recordedManifestId, readId);
      if (recordedManifestId && !readId) await checkRecordedWebResourceName(provision, manifestResourceName(appUnique), recordedManifestId);
      if (present && !manifest) throw new BuildHalt(`the page manifest ${manifestResourceName(appUnique)} exists but is corrupt/unparseable \u2014 refusing to proceed (would risk recreating existing pages as orphans). Fix or delete the web resource and rebuild.`, { phase: 'pages', code: 'pages-manifest-corrupt', recoverable: false, retry: RETRY.NEVER });
      setupPageIdentity(pagesRun);
      const { live, declaredKeys, placed, listedNames, resumeIds, resumeSent, adoptedPending, pendingConflicts } = pagesRun;
      for (const [key, pendingRecords] of pagesRun.pendingByKey) {
        // A key this spec does not declare is another build's, or an earlier spec's: left as it is, and it keeps blocking `--clear-workspace` until settled.
        if (!declaredKeys.has(key)) continue;
        // A record whose create was ACKNOWLEDGED - this workspace holds the creation receipt for the same key and id - is what is left of a removal that failed: recordCreate writes the receipt
        // first and consumes the record after, and a record it could not remove (a scanner holding the file) is a warning, not a halt. The receipt is the stronger evidence, so the record
        // is consumed here, before any proof by name and source. That proof is the wrong one for such a page: it fails as soon as the page was changed since its create - a maker's save, or a
        // navigation target created with PAGEREF_ tokens and then rewritten with its links resolved, in the same build - and would halt the build as a conflict over a page this build made and recorded.
        const records = [];
        for (const record of pendingRecords) {
          if (!pagesRun.ownership.created.some((r) => r.key === key && r.pageId === record.pageId)) { records.push(record); continue; }
          try { pageOwnership.completePendingCreations(opts.workspaceDir, appUnique, [record.pageId], opts.env); } catch (e) {
            if (typeof opts.warn === 'function') opts.warn(`page "${key}": the record of its create (${record.pageId}) could not be removed although the page was recorded as created (${e.message}); a later build removes it`);
          }
        }
        if (!records.length) continue;
        if (records.length > 1) { pendingConflicts.push({ key, reason: 'multiple-pending-creations', pageIds: records.map((r) => r.pageId) }); continue; }
        const [record] = records;
        const resume = () => { resumeIds.set(key, record.pageId); resumeSent.set(key, record.sent); };
        if (!live.has(record.pageId)) { resume(); continue; }
        // The page is there: its name is in the listing, and its source - the other half of what a create under the id sent - is read.
        let page;
        try { page = await genpage.read(record.pageId); } catch (e) {
          // Gone since the listing: it is not there now, which settles nothing (see below), so it is resumed like any page that was not listed.
          if (e && e.code === 'GENPAGE_NOT_FOUND') { resume(); continue; }
          // A read the service throttled and the run's budget had no room to wait for says nothing of the page (genpage-sdk.js reports it as the throttle's own error, which is not marked final): it is not a conflict that the maker has to settle by
          // deleting a record, but a stop for a later run. The record stays, so the run that can read the page proves it and adopts it. A read that failed any other way is final (`transient: false`) and is the conflict it always was.
          const judged = judgeFailure(e);
          if (!judged.never && judged.transientStatus) {
            throw new BuildHalt(`could not read page ${record.pageId}, which an earlier build started creating for "${key}", because the service throttled the read (${(e && e.message) || e}) \u2014 nothing was changed; the record of that create is kept, so a later run reads the page and settles it`, { phase: 'pages', code: 'pages-read-throttled', recoverable: true, ...retryFrom(e) });
          }
          pendingConflicts.push({ key, reason: 'pending-create-unreadable', pageId: record.pageId, error: String((e && e.message) || e) });
          continue;
        }
        if (!holdsWhatWasSent(record.sent, page)) {
          pendingConflicts.push({ key, reason: 'pending-create-unproven', pageId: record.pageId, why: describeDivergence(record.sent, page) });
          continue;
        }
        try {
          pagesRun.ownership.created.push(pageOwnership.recordPageCreation(opts.workspaceDir, appUnique, key, record.pageId, page.name, opts.env));
          pageOwnership.completePendingCreations(opts.workspaceDir, appUnique, [record.pageId], opts.env);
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
          return `page ${c.pageId} exists under the id an earlier build minted for "${c.key}", but it is not a page that build sent: ${c.why} \u2014 so it is neither adopted nor updated`;
        });
        throw new BuildHalt(`generative-page creation(s) that an earlier build started cannot be settled: ${why.join('; ')}. Look at the page(s) in the environment: delete the one that is not yours, or delete the "pending" record(s) named in ${files.join(files.resolve(opts.workspaceDir || '.'), 'page-ownership.pending.*.json')} for a page you have confirmed is not this app's, and re-run.`, { phase: 'pages', code: 'pages-identity-conflict', recoverable: false, retry: RETRY.NEVER });
      }
      const createdIds = pageOwnership.creationIds(pagesRun.ownership);
      const storedNames = new Map();
      const nameReadErrors = [];
      const nameCandidates = [
        ...((manifest && manifest.pages) || []),
        ...(spec.pages || []).map((p) => ({ key: p.key || p.name, pageId: p.pageId })),
        ...pagesRun.ownership.created,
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
      // name may be an older one than the spec's now - the spec renamed the page since the create that left it - which the receipt rule below would read as "not corroborated" and
      // refuse, though the page is provably this entry's. It is the name this build gave the page, so it stands in for the spec's, and the update that follows renames the page.
      for (const adopted of adoptedPending) {
        const entry = (spec.pages || []).find((p) => (p.key || p.name) === adopted.key);
        if (entry) storedNames.set(adopted.pageId, entry.name);
      }
      const { keyToId, conflicts } = reconcilePageIds(spec.pages, manifest, enumd.ids, sitemapIds, storedNames, createdIds);
      pagesRun.keyToId = keyToId;
      if (conflicts.length) {
        const unproven = conflicts.filter((c) => c.reason === 'unproven-manifest-id');
        // Say WHY each one is unproven. "Add it to the app's navigation" is no help for a page the maker has
        // already saved there without publishing, so read the saved layer and name that case.
        const saved = unproven.length ? await navigationProof(provision, appUnique, membership, unproven.map((c) => c.manifestId)) : null;
        const savedNav = saved && saved.currentNavigation;
        const inSavedNav = new Set(savedNav && savedNav.ok ? savedNav.ids.map((id) => String(id).toLowerCase()) : []);
        const unreadDraft = savedNav && !savedNav.ok
          ? ` (its saved but unpublished navigation could not be read: ${savedNav.reason} \u2014 re-run)`
          : '';
        const recovery = unproven.map((c) => {
          const name = JSON.stringify(c.storedName || c.requestedName || '(unreadable name)');
          // The page verbs of scripts/genpage.js, ready to run: this app's id is known by now (the pages phase halts without the app - but for an app this
          // phase is still to create, whose advice is its own, below), and the environment is the one the build runs in.
          const place = genpageCommand('add-to-app', { env: opts.env, pageId: c.manifestId, app: { id: result.created.app, note: "this app's id" } });
          if (inSavedNav.has(String(c.manifestId).toLowerCase())) {
            return `page ${c.manifestId} (${name}) is only in this app's saved but unpublished navigation: publish the app \u2014 ${place} publishes it, since the page is already in its saved navigation \u2014 then re-run. The build updates a page only when the app's published navigation or a local creation record proves it is this app's, so that other apps' navigation is checked before an update`;
          }
          const proofText = c.hasCreationReceipt
            ? 'its local creation record does not corroborate the stored name'
            : 'this workspace holds no record that this app created it in this environment';
          const removal = genpageCommand('delete', { env: opts.env, pageId: c.manifestId, flags: ' --allow-destructive' });
          // An app this phase is still to create has no navigation to add the page to, so the record is the only proof there can be: the
          // workspace that created the page holds it (a build run from there adopts the page and creates the app with it).
          if (attemptState.createAppWithPages) {
            return `page ${c.manifestId} (${name}) is in no navigation of this app \u2014 the app does not exist yet: its navigation holds only page entries, so the build creates it once its pages exist \u2014 and ${proofText}: if it is this app's page, run the build from the workspace that created it, which holds that record; if not, remove the stale id from the manifest/spec (or delete the page, after asking the user \u2014 it is permanent: ${removal}) and re-run`;
          }
          return `page ${c.manifestId} (${name}) is not in this app's navigation${unreadDraft} and ${proofText}: if it is this app's page, add it to the app's navigation with ${place} (it publishes the app and proves the page in what runs) and re-run; if not, remove the stale id from the manifest/spec (or delete the page, after asking the user \u2014 it is permanent: ${removal}) and re-run`;
        });
        throw new BuildHalt(`generative-page identity conflict(s): ${JSON.stringify(conflicts)}${nameReadErrors.length ? `; stored-name reads failed: ${nameReadErrors.join('; ')}` : ''} \u2014 refusing to overwrite/misbind a page. ${recovery.length ? recovery.join('; ') : 'Resolve the duplicate/mismatched id(s) in the spec/manifest and rebuild.'}`, { phase: 'pages', code: 'pages-identity-conflict', recoverable: false, retry: RETRY.NEVER });
      }
      // A key that is bound to a page does not create one, so a creation an earlier build left pending for it is not resumed. What becomes of its record is decided by what is KNOWN
      // about its page, never by one listing:
      //   the page was there (adopted above)  -> if the key is bound to ANOTHER page, this one is an unused page this build made: reported, with its id. It has a creation receipt now,
      //                                           so teardown finds it and deletes it; nothing else here touches it.
      //   the page is not there               -> the record is KEPT, and said so. An absence is one snapshot, not proof that the request which would make the page cannot still
      //                                           land; if it lands later it would be a page with no key, no receipt and no record - nothing to find it by, teardown included. The
      //                                           record is that trace: a later build adopts the page if it appears (or reports it, if the key is bound elsewhere), teardown deletes
      //                                           it, and `--clear-workspace` waits for it. Deleting the record by hand, once the page is known not to exist, is the explicit way out.
      const warnPending = (message) => { if (typeof opts.warn === 'function') opts.warn(message); };
      for (const adopted of adoptedPending) {
        const bound = keyToId.get(adopted.key);
        if (bound === undefined || String(bound).toLowerCase() === adopted.pageId) continue;
        warnPending(`page ${JSON.stringify(adopted.name)} (${adopted.pageId}) was created by an earlier build for "${adopted.key}" \u2014 its answer was lost \u2014 and is not used: "${adopted.key}" is bound to ${bound}. It is recorded as a page this app created, so teardown deletes it; or delete it in Maker.`);
      }
      for (const [key, pendingId] of resumeIds) {
        if (!keyToId.has(key)) continue;
        warnPending(`page "${key}" is bound to ${keyToId.get(key)}, so the create an earlier build started under ${pendingId} is not resumed. No such page is in the environment now, but a request still in flight can create it later, so its record is kept: a later build adopts the page if it appears, teardown deletes it, and --clear-workspace waits for it. Delete the "pending" record(s) in ${files.join(files.resolve(opts.workspaceDir || '.'), 'page-ownership.pending.*.json')} for ${pendingId} only once you have confirmed that no such page exists, in Maker too.`);
      }

      // DUPLICATE-NAME MATERIALIZATION GATE (post-reconciliation). validateAppSpec TOLERATES a duplicate
      // page name only when every colliding page is PRE-EXISTING (carries a pageId) - but a spec pageId is a
      // CLAIM, not proof of live existence. reconcilePageIds is the authority: a stale/unprovenanced id (e.g.
      // a page deleted in Maker since this snapshot was downloaded) is NOT bound into keyToId, so the upload
      // loop below would CREATE it fresh and re-materialize the duplicate the app-spec rule meant to prevent.
      // A dup-name group is safe ONLY when EVERY member reconciled to a live id (all id-matched UPDATEs). If
      // any member is unbound (would be created), HALT before any write - matching the validation rule's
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
          throw new BuildHalt(`refusing to CREATE a duplicate-named generative page: ${unbound.length} of ${group.length} pages named '${group[0].name}' are NOT bound to an existing deployed page (their pageId is absent/stale \u2014 e.g. the page was deleted in Maker since this spec was downloaded), so this build would re-materialize the duplicate. Re-download the app for fresh page ids, or rename/remove the stale page(s) in the spec.`, { phase: 'pages', code: 'pages-duplicate-name-create', recoverable: false, retry: RETRY.NEVER });
        }
      }
      setupSharedPageScan(pagesRun);
      const { sharedPagesNow, updateIds } = pagesRun;
      if (updateIds.length) {
        const shared = await sharedPagesNow(updateIds);
        if (shared.length) {
          throw new BuildHalt(`generative page(s) shared across apps: ${shared.map((s) => s.text).join('; ')} \u2014 refusing to UPDATE a page another app's sitemap references (a rebuild would mutate shared content). ${detachAdvice(shared.flatMap((s) => s.detach))}`, { phase: 'pages', code: 'pages-shared-across-apps', recoverable: false, retry: RETRY.NEVER });
        }
      }
      setupPageCreation(pagesRun);
      const { persistNow, recordCreate, keyOf, createPage, implemented, navTargets, selectedKeys, uploadedThisRun, griffelWarnings, sourceByKey, scannedSha, madeUnchecked, sourceDigestOf } = pagesRun;
      if (madeUnchecked.length) {
        haltOnPageBindingConflicts(await judgePageBindings(provision, madeUnchecked, bindingReadsOfAttempt), opts.warn, scheduledByConfiguration(spec, phases));
        runner.stopIfRefused('preflight');
      }
      // The configuration gate (host/configuration-build.js beforePages): a page that names a DECLARED connection reference or Custom API is written
      // only when this run observed the item usable (a reference with a proven connection, a Custom API with an implementation). What the data-model
      // step read back decides; an item it did not read is read now (GET only). The same pages the binding check judges, plus the targets this phase
      // makes (madeUnchecked). Nothing has been written in this phase yet. A page naming only undeclared items is untouched (warned about as before).
      if (configurationRun) await configurationRun.beforePages([...pagesStatingBindings(spec, { changedOnly: bindingCheckScope(phases, opts.changedOnly) }), ...madeUnchecked]);
      // After the whole scan, so a build that halts on a later page says only why it halted. Nothing has been written yet, and the pages that are warned about are sent as they are.
      if (typeof opts.warn === 'function') for (const warning of griffelWarnings) opts.warn(warning);

      // THE SOLUTION HOLDS THE PAGES TOO (AB#6443257). Every other component the build makes joins the spec's solution, but a page joins one only when it is added
      // explicitly - the add of the app brings its sitemap, never the pages its navigation opens (engine/features/pages/solution.js) - so a build made "in" a solution left
      // its pages out of it, and the solution exported an app whose navigation opens pages the target environment does not have. A page this run CREATES is
      // added as soon as it is made; one it UPDATES is re-asserted, as every component the build reuses is (engine/managed/membership.js): a page an earlier build
      // made outside the solution, or whose add failed, joins it now, and one the solution is proven to hold costs a read and no write. A page the run KEEPS without
      // writing it - a changed-only run leaves the pages it did not select as they are - is re-asserted the same way once the pages are written (the page manifest
      // step, below). The add brings the page's file rows with it (AddRequiredComponents). The page table's component type is the environment's: read HERE, before
      // the first page is written, so an environment that cannot say it halts the phase with nothing in it written. A system solution holds every component already
      // and is not added to.
      const pagesJoinSolution = !!(sol && sol.uniqueName) && !isRestrictedSolution(sol.uniqueName) && implemented.some(uploadedThisRun)
        // An SDK with no raw client to read with is a test double, as everywhere in this file: the real one always has it, so there is no type to read and no page is added.
        && !!(requestClientOf(provision) && typeof requestClientOf(provision).get === 'function');
      pagesRun.pagesJoinSolution = pagesJoinSolution;
      pagesRun.pageComponentType = null;
      pagesRun.pageMembers = null;
      const pagesInSolution = new Set();
      pagesRun.pagesInSolution = pagesInSolution;
      if (pagesJoinSolution) {
        try {
          pagesRun.pageComponentType = await readPageComponentType(requestClientOf(provision));
        } catch (e) {
          throw new BuildHalt(`could not read the solution component type of a generative page, so the pages cannot join solution ${sol.uniqueName} \u2014 nothing in the pages phase was written: ${(e && e.message) || e}`, { phase: 'pages', code: 'pages-solution-type-unreadable', recoverable: true, ...retryFrom(e) });
        }
        pagesRun.pageMembers = createSolutionMembership({ read: provision, solutionUniqueName: sol.uniqueName, componentTypes: [pagesRun.pageComponentType] });
      }
      setupPageDeployment(pagesRun);
      const { pageIntoSolution, mintedKeys, deployment, afterWrite, publishesStillStanding } = pagesRun;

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
          const { deployment: dep, unresolved, residual } = resolvePageRefs(navSources, keyToId, { pageViews });
          if (unresolved.length) throw new BuildHalt(`unresolved cross-page navigation target(s): ${unresolved.join(', ')} \u2014 a page navigates to a key that isn't a built page`, { phase: 'pages', code: 'pages-dangling-navref', recoverable: false, retry: RETRY.NEVER });
          // The resolved copy is checked again, because the lexer can read it differently from the source: each token became a longer page id,
          // which can move a `(` out of the lexer's look-behind (see lexNavigation in pageref-resolver.js). The check is a plain scan of the text
          // with no exemption: ANY PAGEREF_ token left in it, in a comment too, would ship as literal text, so the page halts here - after the
          // targets were minted, which the copy needs, but before any page is updated with it.
          if (residual.length) {
            const left = residual.filter((r) => r.page === residual[0].page);
            const owner = implemented.find((p) => keyOf(p) === residual[0].page);
            throw new BuildHalt(`page "${owner ? owner.name : residual[0].page}" has PAGEREF_ token(s) left once its navigation links were resolved, so they would ship as literal text: ${describePageRefLocations(left)} (line and column are in the resolved copy) \u2014 ${pageRefAdvice(left)}`, { phase: 'pages', code: 'pages-stray-pageref', recoverable: false, retry: RETRY.NEVER });
          }
          for (const [k, code] of dep) deployment.set(k, code);
          return `${deployment.size} navigation source(s)`;
        });
      }
      setupWritesInPlace(pagesRun);
      const { writesInPlace, updatedInPlace, reportSharedAfterWrites } = pagesRun;
      // Read once, here: the pages the loop below updates are the ones `keyToId` holds, and the cross-page navigation step above has minted its targets by now.
      const standingPublishes = await publishesStillStanding();
      try {
        for (const p of implemented) {
          const key = keyOf(p);
          if (selectedKeys && !selectedKeys.has(key)) { runner.skip('pages', `page "${p.name}" (unchanged \u2014 changed-only)`); continue; }
          const isNav = (p.navigatesTo || []).length > 0;
          if (!isNav && mintedKeys.has(key)) { runner.skip('pages', `page "${p.name}" (created)`); continue; }
          // Taken here, ahead of the page's step rather than inside it, so a halt reaches the caller as raised: a scan that fails stays recoverable,
          // as it is at the first scan, and the message is its own.
          if (writesInPlace.has(key) && !pagesRun.checkedBeforeWritingInPlace) {
            pagesRun.checkedBeforeWritingInPlace = true;
            const shared = await sharedPagesNow(Array.from(writesInPlace, (k) => keyToId.get(k)));
            if (shared.length) {
              throw new BuildHalt(`generative page(s) became shared across apps while this build ran: ${shared.map((s) => s.text).join('; ')} \u2014 refusing to UPDATE a page another app's sitemap references (a rebuild would mutate shared content); no page this build began with has been updated in place. ${detachAdvice(shared.flatMap((s) => s.detach))}`, { phase: 'pages', code: 'pages-shared-across-apps', recoverable: false, retry: RETRY.NEVER });
            }
          }
          await runner.run('pages', `page "${p.name}"`, async () => {
            const requestedId = keyToId.get(key);
            // The EXACT text we write, so the caller can record a MEASURED deployedSha (a nav source's deployed text differs from
            // its canonical source - PAGEREF_ is resolved to GUIDs - so deployedSha must never be assumed equal to the source hash).
            // For a non-nav page it is the text the scan read and checked - not a new read of the canonical file, saved again maybe.
            const deployedBytes = isNav ? deployment.get(key) : sourceByKey.get(key);
            // The spec's data sources are authoritative, as they always were: a page that lists none is bound to none. The model and name ride along
            // too, but the page's own are kept when the spec has none (the SDK writes only what differs; pac stored whatever `--model` it was
            // sent, so a re-upload without one used to wipe a deployed page's model id to ""). A downloaded spec carries the model (pages[].model).
            // The connector and Custom API bindings go the same way, and only when the page states them: one it leaves out is the deployed page's own, and a list it states - `[]` too - replaces it. They are the spec's, which
            // states each entry by the properties it can carry (host/page-bindings.js), so the update reads them against the page's own entries (`specBindings`): a page that already holds what the spec states is not
            // written, and an entry that is changed keeps what the spec could not state of it.
            // `caller: 'build'` words the advice for an UPDATE that may have landed: the build keeps no base marker, and reads every page again when it runs.
            const fields = { name: p.name, source: deployedBytes, prompt: p.prompt, agentMessage: p.agentMessage, dataSources: p.dataSources || [], model: p.model, ...statedPageBindings(p) };
            // `publishedFingerprint` is what this workspace recorded about the page's last publish, handed over only while the page's files still read as they did right after it (`publishesStillStanding`):
            // a page that already holds this very content, and was not touched from elsewhere since, is not published again.
            const up = requestedId ? await genpage.update(requestedId, { ...fields, caller: 'build', runtimeEvidence: true, specBindings: true, publishedFingerprint: standingPublishes.get(String(requestedId).toLowerCase()), ...(opts.throttle ? { throttle: opts.throttle } : {}) }) : await createPage(p, fields);
            if (!requestedId) recordCreate(p, up.pageId);
            // An UPDATE (requestedId set) must return the SAME id, else a resolved sibling could point at
            // a stale target. Case-insensitive (Dataverse may echo a differently-cased GUID).
            if (requestedId && String(up.pageId).toLowerCase() !== String(requestedId).toLowerCase()) throw new BuildHalt(`page "${p.name}" UPDATE returned a different id (${up.pageId} != ${requestedId}) \u2014 refusing to finalize with an inconsistent target`, { phase: 'pages', code: 'pages-update-identity-mismatch', recoverable: false, retry: RETRY.NEVER });
            if (requestedId && writesInPlace.has(key)) updatedInPlace.set(String(requestedId).toLowerCase(), p.name);
            // Key by the STABLE key (p.key||p.name): appDef resolves result.pages[s.page] where s.page is the
            // migrated KEY (:506). Keying by name left v2 key-referenced subareas unresolved.
            keyToId.set(key, up.pageId);
            result.created.pages[key] = up.pageId;
            result.created.pageDeployedShas[key] = sourceDigestOf(deployedBytes); // was hash.sha256Hex(deployedBytes): the same call, now through the run's page-source digests (pages-create.js sourceDigestOf), which answer the same digest
            // The source this send was judged on, which is the one the baseline records for the page (see `scannedSha`).
            result.created.pageSourceShas[key] = scannedSha.get(key);
            await persistNow(); // manifest carries this id BEFORE the next create (crash-safety, design section 9)
            await afterWrite(p, requestedId ? 'updated' : 'created', up, fields);
            await pageIntoSolution(up.pageId, { created: !requestedId });
            return up.pageId;
          });
        }
      } finally {
        await reportSharedAfterWrites();
      }

      // (5) Persist the FINAL manifest (deduped no-op after per-create persists). Skipped for a page-less
      //     (removal-only / detach) run - there is no page identity to record, and writing an empty manifest
      //     would needlessly create/update the web resource. The scan/create/upload steps above are already
      //     no-ops when spec.pages is empty (they iterate over spec.pages / implemented).
      //     The solution holds every page the manifest binds, not only the pages this run wrote (AB#6443257). A changed-only run writes the pages it selected
      //     and leaves the rest as they are - their content is the maker's to keep - but not out of the solution: a navigation target an earlier attempt of the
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
      // (6) Finalize the sitemap (the true commit point - only after all resolved uploads succeed). For a
      //     page-backed app this writes the resolved GenPage SubAreas. For an EXISTING app the app-shell
      //     write was deferred, so this is the SOLE existing-app sitemap write - including the intentionally
      //     page-less sitemap on an authorized removal/detach (result.created.pages is empty, so appDef emits
      //     no GenPage SubAreas). A FRESH page-less app already had its sitemap written by the app-shell
      //     create path, so it needs no finalize here.
      // #changed-only (pages-only content re-upload): the finalize below rebuilds the WHOLE sitemap via
      // appDef(spec, result.created) and rewrites /siteMap + components. In a pages-only apply result.created
      // holds only app+pages, so appDef would THROW on any dashboard subarea (:610-611, result.dashboards
      // empty) and STRIP the app's form/view/chart component registrations (:635). A pure content re-upload
      // leaves the key->pageId map unchanged, so the sitemap needs no rewrite - skip the finalize in that
      // submode. Any sitemap-changing apply (and every full build) still finalizes.
      // A NEW app whose navigation holds only page entries does not exist yet: the app step left its create to this step, so the step
      // CREATES it, with the whole navigation - every page now has its id - in its first sitemap (createAppWithPages). There is no live
      // sitemap to fence or rewrite and no header to compare: the create writes the spec's name, description and routing description
      // itself, as the app step's create does. It is the app step's work, so it is reported, and fails, in that phase.
      const skipSitemapFinalize = !!(opts.changedOnly && opts.changedOnly.skipSitemapFinalize);
      if (attemptState.createAppWithPages) {
        await runner.run('app-shell', `app "${spec.app.name}" (created with its pages)`, () => attemptState.createAppWithPages());
      } else if (!skipSitemapFinalize && (appHasPageSubareas(spec) || attemptState.appWasExisting)) {
        await runner.run('pages', 'finalize sitemap (genpage subareas)', async () => {
          const named = spec.app && spec.app.name;
          try { await familiesOf(provision).session.fetchArtifact('app', result.created.app); } catch (error) { if (!(await attemptState.saveConflicts.takeKeptApp(error, result.created.app, named))) throw error; }
          await attemptState.saveConflicts.takeWaitingApp(result.created.app, named);
          const mainFormsByTable = await resolvedMainForms();
          const full = appDef(spec, result.created, { mainFormsByTable });
          await assertAuthorizedSitemapRewrite(provision, result.created.app, full.siteMap, opts.authorizedSitemapRemovals, 'pages');
          await provision.updateElement('app', result.created.app, '/siteMap', await siteMapOverLive(provision, result.created.app, full.siteMap, opts, result.created));
          // #583: the header - its routing description, and the app's name and description - rides THIS push whenever the pages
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
        // nothing to write - otherwise the remaining steps renumber past the advertised total.
        runner.skip('pages', `finalize sitemap (genpage subareas) (${skipSitemapFinalize ? 'content-only re-upload \u2014 sitemap unchanged' : 'no sitemap change'})`);
      }

      // Generative pages on forms (forms[].genPages): once the pages exist (their ids are keyToId's) and inside this phase's lease. One call does the
      // whole step (engine/features/app/form-page-embeds.js runFormPageEmbeds): it reads each form fresh, adds or updates only the cells the spec names (by their stable
      // key), sends each add through the build's create port, and owes the form's publish to the run's publication - a
      // form is published with the table it belongs to (publishReconciled), never on its own ahead of it. What it saved is kept in
      // `result.formPageEmbeds` before anything stops. A requested embed that was refused or whose outcome is unknown halts the phase
      // (`form-page-embeds-incomplete`): the maker asked for it, so a build without it is not a success.
      // A content-only re-upload (changed-only fast apply) runs only when every change is a page's content - a form or an embed that changed makes it
      // a full build - so the embeds there are the ones the last full build applied, and the step is skipped, said as such.
      if (hasFormPageEmbeds(spec)) {
        if (skipSitemapFinalize) {
          runner.skip('pages', 'embed generative pages on forms (content-only re-upload \u2014 forms unchanged)');
        } else {
          await runner.run('pages', 'embed generative pages on forms', () => runFormPageEmbeds(spec, {
            provision,
            formIdOf: (f) => result.created.formIds[formIdentityKey(f)] || null,
            keyToId,
            // The build's create port (it allocates each add's ids and runs the write once) and the managed-artifacts store the declared views,
            // charts and command bars use (`opts.managedArtifacts`, featureCtx.managed): an embed is found again by its key's binding. Without a
            // create port every add is refused (`create-port-unavailable`); without a store every embed is unknown (`managed-bindings-unavailable`,
            // nothing read or written) - the CLI build has no store in this release - and either halts the phase.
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
            conflicts: attemptState.saveConflicts,
          }));
          for (const f of spec.forms) { const ending = (f.genPages || []).length ? attemptState.saveConflicts.endForm(result.created.formIds[formIdentityKey(f)]) : null; if (ending) await ending; }
        }
      }

      // Pin the default public view of each table the pages written in this run read. The maker's "/" picker lists a page's tables from the app's components,
      // pac pinned each table's default view into the app on EVERY upload - this build's included - and the SDK's page write does not. One app operation does it
      // for all of them: the backend's placeInApp with no page to place and only the tables, the call the standalone upload makes (the logic is that call's, not a
      // second copy). It runs once the pages are written and recorded, and the sitemap is final: it reads the app's CURRENT layer and writes nothing when every
      // view is already pinned, so a rebuild that changed no page's tables costs one read. A page works without its views, so a failure to pin is a warning, not a halt.
      // It adds those views and NOTHING else of the app's components. The SDK's app push, which carries the pin, would also add every active Main form, public view and chart of each table the
      // navigation opens - undoing this build's own `app.mainForms` list, and putting back what the app's maker took out of the app - so the backend limits it to the views it pins
      // (host/app-component-scope.js). The sitemap push above is the build's own - it owns the whole app, and carries `mainFormsByTable` - and is not limited.
      // When it does write - a view the app lost is pinned again - it pushes and publishes the app inside the backend, which is the one writer of the app that a changed-only re-upload
      // of a page has (it runs this phase alone, with no app step and no finalizer), so it is handed the request to send before it writes (appWriters.placeViews). It pushes the app as the
      // server holds it and not the spec's navigation, so the request is made for the tables of THAT navigation, which the backend reports to it.
      // `result.created.pages` holds the pages this run wrote (a page it left alone - changed-only - is not in it).
      const writtenTables = [...new Set(implemented.filter((p) => result.created.pages[keyOf(p)] !== undefined).flatMap((p) => p.dataSources || []))];
      if (writtenTables.length && typeof genpage.placeInApp === 'function') {
        // The app is edited in the authoring language this build made it in (the SDK refuses to push an artifact fetched in another one, and a label is written in it).
        const pinLanguage = opts.preResolvedLanguageCode || opts.languageCode;
        try {
          const placed = await appWriters.placeViews(genpage, result.created.app, { pages: [], dataSources: writtenTables, ...(pinLanguage ? { languageCode: pinLanguage } : {}) });
          if (typeof opts.warn === 'function') for (const w of (placed && placed.warnings) || []) opts.warn(`default views of the pages' tables: ${w}`);
        } catch (e) {
          // A publish the build stopped on - the app's, left owed, or a table's before it - is not a view that could not be pinned.
          if (e && e.stopsServiceWrites === true) throw e;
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
      if (unDisposed) require('../../support/keep-primary.js').keepPrimary(halted.error, 'disposeFailure', unDisposed.error, reportLine);
    }
  }
}

module.exports = { pagesPhase };
