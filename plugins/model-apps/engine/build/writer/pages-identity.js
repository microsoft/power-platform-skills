'use strict';
// The pages phase, part: the IDENTITY reads that follow the manifest read — the live and declared key sets, the page creation receipts and the
// pending creation records. Cut from pagesPhase (scripts/lib/build-writer/pages.js) unchanged; it awaits nothing while it runs (the async functions it declares run when the
// phase calls them), so what the phase sends, and in what order, is the same.

const { RETRY } = require('../../transport/retry-policy.js');
const { BuildHalt } = require('./common.js');

// `pagesRun` is the pages phase's one shared state object (pagesPhase in scripts/lib/build-writer/pages.js): what this reads from it was set before the call, and what a later part needs
// is put back on it as soon as it is declared.
function setupPageIdentity(pagesRun) {
  const { spec, opts, appUnique, enumd, sitemapIds, readId, text } = pagesRun;
  // The page creation records come from the writer's ports (engine/ports/writer.js stores.pageOwnership).
  const { pageOwnership } = pagesRun.callInputs.ports.stores;
      pagesRun.manifestId = readId;
      pagesRun.lastManifestContent = text;

      // Reconcile by EXISTENCE (create-vs-reuse) + MEMBERSHIP (spec-pageId provenance). Conflicts (a
      // spec pageId that is not a GUID, a spec/manifest disagreement where both ids are live, or two keys
      // → one live id) HALT — refusing to overwrite/misbind an arbitrary page.
      const live = new Set(enumd.ids.map((id) => String(id).toLowerCase()));
      pagesRun.live = live;
      const declaredKeys = new Set((spec.pages || []).map((p) => p.key || p.name));
      pagesRun.declaredKeys = declaredKeys;
      // Ownership proof for an UPDATE is this app's PUBLISHED navigation or a local creation receipt. A page
      // that is only in the app's saved but unpublished navigation is not bound by this build: it halts as
      // unproven, with advice to publish first (navigationProof reads the saved layer for that message). The
      // shared-page scan below reads OTHER apps' saved navigation as well as their published navigation, so a
      // page another app has saved into its navigation is caught there before it is updated.
      const placed = new Set(sitemapIds.map((id) => String(id).toLowerCase()));
      pagesRun.placed = placed;
      pagesRun.ownership = undefined;
      try { pagesRun.ownership = pageOwnership.readPageOwnership(opts.workspaceDir, appUnique, opts.env); } catch (e) {
        // `retry: NEVER`: a record on the maker's disk that cannot be read; its path — in the maker's folder — is in the message and in the error beneath, and nothing a run again does reads it.
        throw new BuildHalt(`could not read local page creation receipts (${e.message}); refusing to bind off-sitemap ids`, { phase: 'pages', code: 'pages-identity-conflict', recoverable: false, retry: RETRY.NEVER });
      }
      // The page list holds each page's name exactly as its own row has it, drafts included — so a page that was written and never published (a create
      // that stopped between its write and its publish) is found by it, where a read of the PUBLISHED rows would not see it at all.
      const listedNames = new Map((enumd.pages || []).map((p) => [String(p.pageId).toLowerCase(), p.name]));
      pagesRun.listedNames = listedNames;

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
      pagesRun.resumeIds = resumeIds;
      const resumeSent = new Map();
      pagesRun.resumeSent = resumeSent;
      const adoptedPending = [];
      pagesRun.adoptedPending = adoptedPending;
      const pendingConflicts = [];
      pagesRun.pendingConflicts = pendingConflicts;
      pagesRun.pendingByKey = undefined;
      try { pagesRun.pendingByKey = pageOwnership.readPendingCreations(opts.workspaceDir, appUnique, opts.env); } catch (e) {
        throw new BuildHalt(`could not read local records of page creations that were started (${e.message}); refusing to create pages past a record this build cannot read`, { phase: 'pages', code: 'pages-identity-conflict', recoverable: false, retry: RETRY.NEVER });
      }
}

module.exports = { setupPageIdentity };
