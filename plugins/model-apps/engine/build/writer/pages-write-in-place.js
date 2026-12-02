'use strict';
// The pages phase, part: the pages written in place and the shared-page report after the writes. Cut from pagesPhase (scripts/lib/build-writer/pages.js) unchanged; it awaits
// nothing while it runs (the async functions it declares run when the phase calls them), so what the phase sends, and in what order, is the same.

const { withCause } = require('../../transport/retry-policy.js');
const { detachAdvice } = require('./page-commands.js');

// `pagesRun` is the pages phase's one shared state object (pagesPhase in scripts/lib/build-writer/pages.js): what this reads from it was set before the call, and what a later part needs
// is put back on it as soon as it is declared.
function setupWritesInPlace(pagesRun) {
  const { opts, keyToId, scanShared, keyOf, implemented, selectedKeys, mintedKeys } = pagesRun;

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
      pagesRun.writesInPlace = writesInPlace;
      pagesRun.checkedBeforeWritingInPlace = false;
      const updatedInPlace = new Map();
      pagesRun.updatedInPlace = updatedInPlace;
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
      pagesRun.reportSharedAfterWrites = reportSharedAfterWrites;
}

module.exports = { setupWritesInPlace };
