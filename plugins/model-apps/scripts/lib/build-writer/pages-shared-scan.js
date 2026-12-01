'use strict';
// The pages phase, part: the removal gate and the cross-app shared-page scan (`scanShared`, `sharedPagesNow`) with the ids to update. Cut from
// pagesPhase (pages.js) unchanged; it awaits nothing while it runs (the async functions it declares run when the phase calls them), so what the phase
// sends, and in what order, is the same.

// MEMBERSHIP authority (the app's live sitemap) + the cross-app shared-page scan. fetchSitemap is
// fail-closed & discriminated; fetchAppsForPages is the only way to prove a generative page is not
// shared, since a genpage has no appmodulecomponent row (grounded live probe).
const { fetchAppsForPages, rescanWhileUnreadable } = require('../../../engine/features/app/sitemap-pages.js');
const { RETRY, retryFrom } = require('../../../engine/transport/retry-policy.js');
const { BuildHalt } = require('../../../engine/build/writer/common.js');
const { genpageCommand } = require('../../../engine/build/writer/page-commands.js');
const { createCancelController } = require('../../../engine/ports/cancel.js');

// `pagesRun` is the pages phase's one shared state object (pagesPhase in pages.js): what this reads from it was set before the call, and what a later part needs
// is put back on it as soon as it is declared.
function setupSharedPageScan(pagesRun) {
  const { opts, provision, appUnique, enumd, sitemapIds, keyToId } = pagesRun;
  const { clock } = pagesRun.callInputs.ports;
  // The waits between whole scans go through the run's clock. Nothing in the build cancels them — the timer they replace could not be
  // cleared either — so each takes a signal of its own that is never cancelled. The clock's promise is returned as it is, so the scan
  // resumes on the same turn it did when a bare timer resolved it.
  const sleepOnClock = (ms) => clock.sleep(ms, { cancel: createCancelController().signal });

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
          ? await rescanWhileUnreadable(provision, ids, { excludeAppUnique: appUnique }, { sleep: typeof opts.sleep === 'function' ? opts.sleep : sleepOnClock })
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
      pagesRun.scanShared = scanShared;
      const sharedPagesNow = async (ids) => {
        const { scan, entries } = await scanShared(ids, { rescan: true });
        if (!scan.ok) throw new BuildHalt(`could not scan the environment for pages shared across apps (${scan.error}) — refusing to UPDATE a page without verifying it is not shared. Re-run to retry.`, { phase: 'pages', code: 'pages-shared-check-failed', recoverable: true, ...retryFrom(scan.cause, scan.error) });
        // `retry: NEVER`: an app whose sitemap cannot be read even after the scans again is one a maker has to fix or remove; the message names other apps, which are theirs.
        if (scan.unreadable.length) throw new BuildHalt(`cannot verify pages are not shared across apps — ${scan.unreadable.length} app(s) had an unreadable sitemap (${scan.unreadable.join(', ')}); one of them could share a page we are about to UPDATE. Fix or remove the unreadable app(s), then rebuild.`, { phase: 'pages', code: 'pages-shared-check-failed', recoverable: true, retry: RETRY.NEVER });
        return entries;
      };
      pagesRun.sharedPagesNow = sharedPagesNow;
      const updateIds = Array.from(keyToId.values());
      pagesRun.updateIds = updateIds;
}

module.exports = { setupSharedPageScan };
