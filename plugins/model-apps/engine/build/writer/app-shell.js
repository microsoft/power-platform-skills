'use strict';
// The app shell phase: the app module, its site map and its header. Moved from host/sdk-build.js unchanged.

const { requireSuccessfulPush, reportPartialPush } = require('../../features/tables/entity-provision.js');
// MEMBERSHIP authority (the app's live sitemap) + the cross-app shared-page scan. fetchSitemap is
// fail-closed & discriminated; fetchAppsForPages is the only way to prove a generative page is not
// shared, since a genpage has no appmodulecomponent row (grounded live probe).
const { fetchSitemap } = require('../../features/app/sitemap-pages.js');
const { tableRefs, pinAppTables, explainAppPushWarnings } = require('../../managed/app-components.js');
const { noteAppPublishLock } = require('../../features/app/app-publication-policy.js');
const { appWriteTables } = require('../../managed/table-publish.js');
const { navigationIsPagesOnly } = require('../../contract/app-navigation.js');
const { RETRY, retryFrom, refusal } = require('../../transport/retry-policy.js');
// Readers, resolvers and projections that verify, teardown and the settlement modules share with the build: each lives in a module of
// its own, so those callers read them without loading this file.
const { COMPONENT_TYPE } = require('../../contract/solution-component-types.js');
// The app module's uniquename (engine/contract/app-unique-name.js: the spec's own, else derived from the publisher prefix and display name). Shared
// with the teardown engine and the standalone managed fence so all three agree on the identity.
const { appUniqueName } = require('../../contract/app-unique-name.js');
const { BuildHalt } = require('./common.js');
const { appJudged, noteCreation } = require('../../transport/write-outcome.js');
const { ensureAppIcon, ensureSitemapInSolution } = require('./app-artifacts.js');
const { appHasPageSubareas, existingAppSitemapIsWritten, pagesFirstRule } = require('./page-checks.js');
const { appDef, applyAppHeader, refuseUnpushedAppCopy, warnAppIconNotApplied } = require('./app-header.js');
const { assertAuthorizedSitemapRewrite, siteMapOverLive } = require('./sitemap-fence.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them

// The app-shell phase.
async function appShellPhase(callInputs, attemptState) {
  const { spec, opts, provision, phases, has } = callInputs;
  const requests = requestClientOf(provision);
  const { sol, runner, result, unconfirmedWebResources, solutionMembers, ensureInSolution, publishTablesBeforeApp, appWriters, appPublication, ensureThemeApplied, resolvedMainForms } = attemptState;

  // 7. App module + sitemap. When the app has generative-page subareas, create it WITHOUT them
  //    (they can't resolve until pages upload); the pages phase then rewrites the sitemap.
  //    A NEW app whose navigation holds ONLY page entries cannot be created that way - its first sitemap would hold no
  //    entry, which Dataverse refuses to create - so its create is left to the pages phase, which makes it once the pages
  //    exist (`createAppWithPages`), with the pages in its first navigation.
  //    For an app that ALREADY exists (edit flow / retry), its sitemap + components are write-once
  //    on create, so a plain reuse would silently drop requested subarea add/rename/reorder edits.
  //    Fetch it into this session's workspace (also required before push/publish on a cross-session
  //    edit) and rewrite the sitemap + components from the current spec so edits land idempotently.
  {
    // Resolve authored membership before any app write, so a typo cannot leave a partial app. Form ids
    // are now available; partial/changed-only runs resolve undeclared forms from the active Main catalog.
    const mainFormsByTable = await resolvedMainForms();
    const appTables = (spec.app && spec.app.tables) || [];
    const refs = appTables.length ? await tableRefs(requests, appTables) : null;
    const pinTables = async (appId, alreadyPublished) => {
      if (!refs) return;
      const pinned = await pinAppTables(requests, appId, appTables, { refs });
      if (pinned.added.length && alreadyPublished) {
        // An app with an exact Main-form list is published only through the SDK's guarded publish (the push that follows
        // in this step pays the queued entry); a raw publish here would skip that guard.
        if (spec.app && spec.app.mainFormsOnUpdate === 'exact') appPublication.queue({ kind: 'app', id: appId, reason: 'app.tables' });
        else await appWriters.publishPinned(appId);
      }
    };
    // Self-contained app-tile icon: a web resource IN this solution (default generated, or the
    // author's spec.app.icon). Resolved BEFORE appDef so the id is embedded at create time - the
    // reliable path (an appmodule's webresourceid is effectively write-once). This replaces the
    // SDK's arbitrary external/managed icon fallback that broke import into a fresh environment.
    const iconWebResourceId = await ensureAppIcon(spec, result.created, { provision, sol, runner, unconfirmed: unconfirmedWebResources });
    const def = appDef(spec, result.created, { omitUnbuiltPages: true, iconWebResourceId, mainFormsByTable });
    // The create of a NEW app, made below - or, for a navigation of pages only, at the end of the pages phase (createAppWithPages): the
    // same writes in the same order either way.
    // Create: the full def (siteMap + explicit components + iconWebResourceId) serializes unchanged
    // through createArtifact, and push emits appmodule -> sitemap -> AddAppComponents -> publish.
    // The def leaves `published` unset on purpose, so that push publishes the app. The SDK can
    // create a never-published draft (`published: false`) for the final publish to cover - one publish
    // round trip less - but a draft answers 404 by id and is missing from the PUBLISHED projection that
    // every probe here reads (findArtifact('app'), the collision gate, the sitemap/navigation reads of
    // the pages phase that follows, verify, download). A failed first build would leave an app its own
    // re-run sees only by the id its workspace recorded (features/app/unfinished-app.js), the pages phase would find no sitemap
    // and halt, and a build without --publish would never publish it. Pinned in sdk-opt-ins.test.js.
    const createApp = async (createDef, carriesStepAsk) => {
      const pushed = requireSuccessfulPush(await explainAppPushWarnings(requests, await appWriters.create(createDef, carriesStepAsk), createDef.name), `app ${createDef.name}`, opts.warn);
      noteCreation(attemptState.createdTables, 'app', pushed.id, createDef.uniqueName);
      // Join the solution straight after the push, before the hidden-table pin, its read-back and the
      // publish that follows it can fail. A re-run finds the app and takes this step's reuse branch, which
      // re-asserts the membership too, so a create interrupted here never leaves a solution without its app.
      await provision.addSolutionComponent({ componentId: pushed.id, componentType: COMPONENT_TYPE.app, solutionUniqueName: sol.uniqueName });
      // The app module and its sitemap are DISTINCT solution components - adding the appmodule does
      // NOT pull the sitemap in (it lands only in the Default solution), so export/import from the
      // app's own solution would be incomplete. Add the sitemap (componenttype 62) explicitly.
      await ensureSitemapInSolution(provision, sol, createDef.uniqueName);
      await pinTables(pushed.id, true);
      return pushed.id;
    };
    // Whether a NEW app is created after its pages: decided from the spec and the run here, and from whether the app exists by the read
    // the step makes next - the same read that decides create or reuse for every app, right before the write.
    const pagesFirst = navigationIsPagesOnly(spec) && pagesFirstRule(spec, phases, opts.changedOnly).newAppPagesFirst;
    // What the step throws to hand the create on. The runner then reports the step as SKIPPED, with the reason, rather than done (makeRunner
    // `skipIf`, entity-provision.js): an app that does not exist yet is not one this step made, and a \u2713 would say it was. It is taken back by
    // identity and never leaves the step; it is a refusal (retry-policy.js) so that, were it ever to, it would say a run again changes nothing.
    const createdAfterItsPages = refusal('the app is created after its pages, by the pages phase');
    result.created.app = await runner.run('app-shell', `app "${def.name}"`, async () => {
      // Whether the app exists says whether its components can be read to prove which tables it holds forms or charts of (publishTablesBeforeApp), so it is looked up first.
      // An app this build created and did not get to publish is not found by that lookup, and one whose first publish took effect with its answer lost is: the workspace
      // still holds its create as not confirmed. Either is finished first, and is an existing app from here on - but for one this same invocation created and has just read back whole
      // (`asCreated`): the steps after this one find it as a new app's create leaves it, so they do what they do for a new app. Writing its navigation again, adding the same
      // components and publishing it once more would change nothing, and could put an edit saved meanwhile live.
      const liveId = await familiesOf(provision).discovery.findArtifact('app', { uniqueName: def.uniqueName });
      // It must be the app the preflight judged, or the one this run made since, in every attempt: another one was never asked about. Where there was none, a run that may update an app that
      // exists (one with prompts, or --allow-destructive) goes on with the one it finds, as it would have when the preflight had found it.
      const judged = appJudged(opts.createdTables);
      const found = String(liveId || '').toLowerCase();
      if (judged && found && found !== judged.id) {
        if (judged.id || !judged.approved) throw require('../../features/app/unfinished-app.js').anotherAppHalt(def.uniqueName, liveId, judged.id);
        judged.id = found;
      }
      const finished = await appWriters.finishUnfinished(def, liveId, judged);
      const existingId = finished ? finished.id : liveId;
      const asCreated = Boolean(finished && finished.asCreated);
      // Before anything below publishes the app: see publishTablesBeforeApp and publishReconciledTables. This step makes the request for the whole build, whether or not it writes the app
      // itself (it also pays the publishes the reconciles deferred), and says whether the app is pushed by a write it is sure to make, and that write sends the spec's navigation: a new app is
      // (its create), an existing one by the sitemap write of this step or of the finalizer (existingAppSitemapIsWritten). A push that is not certain - the routing description's, made only when the
      // description differs - or not planned - the placement of a default view - asks for its own tables when it is made (appWriters), from the navigation IT sends, which is not the spec's:
      // it never names a table for a write that does not happen, nor one that write does not add forms of. A NEW app created straight below makes it by its create (appWriters.create, same tables), once.
      const writesSpecNavigation = !existingId || existingAppSitemapIsWritten(spec, phases, opts.changedOnly);
      if (existingId || pagesFirst) await publishTablesBeforeApp(existingId, writesSpecNavigation ? { addedTables: () => appWriteTables(spec, mainFormsByTable) } : undefined);
      if (existingId) {
        attemptState.appWasExisting = !asCreated;
        try { await familiesOf(provision).session.fetchArtifact('app', existingId); } catch (error) { if (!(await attemptState.saveConflicts.takeKeptApp(error, existingId, def.name))) throw error; }
        // Refused here, before anything is applied, whenever this run pushes the app: the finalizer (every
        // pages-phase run that rewrites the sitemap), or the app-shell pushes below (refuseUnpushedAppCopy).
        const routingSet = typeof (spec.app && spec.app.aiDescription) === 'string' && !!spec.app.aiDescription.trim();
        const pushesApp = has('pages')
          ? !(opts.changedOnly && opts.changedOnly.skipSitemapFinalize)
          : (!appHasPageSubareas(spec) || routingSet);
        if (pushesApp) await refuseUnpushedAppCopy(provision, existingId, def.name, attemptState.saveConflicts);
        // Re-assert the app module's own solution membership on every reuse, as the page manifest's is. A
        // create that failed after its push (a pin, its read-back, a publish) left the app outside the
        // solution, and a re-run lands here: without this add, a later green build exported a solution
        // without its app. Adding a component that is already a member is a no-op, so it is skipped when the
        // solution is proven to hold it (solution-membership.js). Teardown deletes the app by its unique name,
        // never by this membership, so the add changes nothing it removes.
        await ensureInSolution(existingId, COMPONENT_TYPE.app);
        // Existing-app app-shell often makes NO SDK push: its sitemap commit is in the pages finalizer.
        // Pin now, independently, and let that normal publish make the proven current layer live (one left as created gets none of its own, so the pin publishes, as after a create).
        await pinTables(existingId, asCreated);
        // app.theme: before every publication of the app that follows (this step's, the pages finalizer's), so the first pays it.
        await ensureThemeApplied(existingId);
        // #583: the routing description rides an app push this run ALREADY makes - never a second push from
        // the same fetch (the push is If-Match). With the pages phase in the run - every CLI apply, since
        // --apply refuses a partial range that includes app-shell - the finalizer is the sole existing-app
        // sitemap writer, and applies it there, after its own re-fetch and after the removal gate. Pushing
        // the fetched app HERE would re-send the LIVE sitemap, which the SDK validates reference by
        // reference, so a subarea whose page or table was deleted in Maker would halt the run before the
        // pages phase could drop it. Without the pages phase it is applied below, right before the push
        // that carries it - after the live-page gate, so a gate that halts leaves no unrecorded edit in
        // the workspace copy for the re-run's plain fetch to refuse.
        // Update the nav tree via the generic surface. On push the adapter re-derives the app's
        // ENTITY + DashBoard components from the sitemap, so a sitemap edit's tables and dashboards
        // stay pinned. Explicit authored forms/views/charts are applied at CREATE only (below); the
        // Main-form directive is separately re-applied through root addElement after every fetch.
        // This is acceptable because a table's forms/views are auto-available once
        // the table is in the app, and every chart is independently added to the SOLUTION
        // (charts-phase addSolutionComponent) and shows on its table's chart pane. Preview limitation:
        // a NEW chart added to an ALREADY-DEPLOYED app on an edit rebuild is NOT re-pinned as an
        // explicit app component (rebuild the app fresh, or add the chart via a dashboard/sitemap, if
        // it must be an explicit component). See docs/app-builder-capabilities.md.
        // Removal-gate safety and page-backed deferral: write the existing app's sitemap here
        // ONLY when the pages phase will NOT run (so there is no removal gate to bypass) AND the spec has
        // no page subareas (a page-backed sitemap is always resolved in the finalizer). When has('pages')
        // is true, DEFER entirely: writing the omitUnbuiltPages sitemap now would strip every live GenPage
        // SubArea BEFORE the pages phase's destructive-removal gate can inspect it, silently orphaning
        // pages the spec dropped. The finalizer then becomes the sole existing-app sitemap writer and runs
        // AFTER the removal + shared-page gates. For an app-shell-only run (pages excluded) of a page-less
        // app, keep today's behavior so a nav/subarea edit still lands (design section 7).
        if (!has('pages') && !appHasPageSubareas(spec)) {
          // Defense-in-depth: when the pages phase is EXCLUDED and the spec is
          // page-less, there is no pages-phase removal gate. If the LIVE existing app still has generative
          // pages, writing this omitUnbuiltPages sitemap would DETACH them (orphan records, broken nav) -
          // the exact destructive action the removal gate guards. Enforce the gate here too, fail-closed, unless
          // --allow-destructive. (A page-less app with NO live genpages writes normally. The CLI --apply
          // path is already blocked from partial phase ranges by the partial-apply guard, but runSdkBuild must be safe
          // on its own.)
          const liveSm = await fetchSitemap(provision, appUniqueName(spec));
          if (!liveSm.ok) throw new BuildHalt(`cannot verify the existing app's live generative pages before rewriting its sitemap (${liveSm.reason}) \u2014 refusing to proceed (would risk orphaning pages)`, { phase: 'app-shell', code: 'pages-sitemap-read-failed', recoverable: true, ...retryFrom(liveSm.cause, liveSm.detail) });
          if (liveSm.ids.length && opts.allowDestructive !== true) throw new BuildHalt(`refusing to rewrite a page-less sitemap over an existing app that still has ${liveSm.ids.length} live generative page(s) (would orphan them: ${liveSm.ids.join(', ')}). Include the pages phase to reconcile them, or re-run with --allow-destructive to detach.`, { phase: 'app-shell', code: 'pages-removed', recoverable: false, retry: RETRY.NEVER });
          await assertAuthorizedSitemapRewrite(provision, existingId, def.siteMap, opts.authorizedSitemapRemovals, 'app-shell');
          await provision.updateElement('app', existingId, '/siteMap', await siteMapOverLive(provision, existingId, def.siteMap, opts, result.created));
          // The header - its text (name, description) and its routing description - rides this one push, as the sitemap does.
          const header = await applyAppHeader(provision, spec, existingId, { warn: opts.warn });
          requireSuccessfulPush(await appWriters.push(existingId, def.name, header), `app ${def.name}`, opts.warn);
          reportPartialPush(noteAppPublishLock(result.skipped, await appPublication.publishApp(existingId)), `app ${def.name}`, opts.warn);
        } else if (!has('pages') && typeof (spec.app && spec.app.aiDescription) === 'string' && spec.app.aiDescription.trim()) {
          // Reached only WITHOUT the pages phase (a programmatic partial run - the CLI refuses one on
          // --apply): a page-backed app's sitemap is not written on this run, so the routing description
          // needs its own push. That push re-sends the workspace copy's sitemap, which the SDK validates -
          // and which is the live one only because a copy holding an earlier run's unpushed edits was
          // refused above (refuseUnpushedAppCopy): replaying a stale sitemap rewrite detached live pages
          // with no gate and no --allow-destructive, and the copy's routing description may be this very
          // edit, left unpushed, so "unchanged" against it would skip the push the server still needs. A changed name or
          // description is written with it, on the same push. A run with no routing description does not push the app at all
          // here, so a partial run of that kind leaves the header's text to the pages phase, which writes the navigation and
          // the header together.
          const current = await familiesOf(provision).session.getArtifact('app', existingId) || {};
          await assertAuthorizedSitemapRewrite(provision, existingId, current.siteMap || {}, opts.authorizedSitemapRemovals, 'app-shell');
          const header = await applyAppHeader(provision, spec, existingId, { warn: opts.warn });
          if (header.changed) {
            // Nothing wrote the spec's navigation into the copy, so the push sends the copy's own (`resendsCopy`): the tables whose Main forms it adds are that navigation's.
            requireSuccessfulPush(await appWriters.push(existingId, def.name, header, { resendsCopy: true }), `app ${def.name} routing description`, opts.warn);
            reportPartialPush(noteAppPublishLock(result.skipped, await appPublication.publishApp(existingId)), `app ${def.name}`, opts.warn);
          }
        }
        await ensureSitemapInSolution(provision, sol, def.uniqueName, solutionMembers);
        // The icon is written at create only: a spec that names one the app does not have is told so, not left reading as done.
        await warnAppIconNotApplied(provision, spec, iconWebResourceId, opts.warn);
        return existingId;
      }
      if (pagesFirst) {
        // A NEW app whose navigation holds only page entries: created with `def` it would have no entry at all (its pages do not
        // exist yet), and Dataverse refuses to create such a sitemap. So the pages phase creates the pages first and then the app,
        // through this, with the WHOLE navigation - appDef without `omitUnbuiltPages`, over `result.created.pages`, which by then
        // holds every page's id. Everything this step does before a create has been done above: the icon, the Main-form list, the
        // `app.tables` refs and the one request that publishes the tables before the app, which nothing in the pages phase undoes
        // (it writes pages and the manifest, no table, view or form).
        attemptState.createAppWithPages = async () => {
          result.created.app = await createApp(appDef(spec, result.created, { iconWebResourceId, mainFormsByTable }));
          await ensureThemeApplied(result.created.app);
          return result.created.app;
        };
        throw createdAfterItsPages;
      }
      return createApp(def, true);
    }, { skipIf: (err) => err === createdAfterItsPages && 'created after its pages: its navigation holds only page entries' });
    // A NEW app created by the step above (an existing one had its theme applied inside it; a pages-first one has no id yet).
    if (result.created.app) await ensureThemeApplied(result.created.app);
  }
}

module.exports = { appShellPhase };
