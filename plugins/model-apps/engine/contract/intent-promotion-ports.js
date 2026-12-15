'use strict';
// The ports of the intent-page promotion (engine/features/pages/intent-promotion.js): data only. Each member is synchronous; a refusal is
// thrown as the file system throws it.
//   files — the author's working folder and the App Spec:
//     resolveIn(folder, file) the absolute path of `file` from `folder` (path.resolve); relative(from, to) the path from one to the other;
//     isAbsolute(p)           whether `p` is absolute where the host runs;
//     exists(p)               whether anything is at `p`; readText(p) the file read as UTF-8 text (a malformed byte as U+FFFD);
//     writeText(p, text)      the file written as UTF-8; remove(p) the file removed (refused when missing); rename(from, to) replacing `to`.
//   pageViews       — the page readers the structural gate calls (engine/features/pages/page-structure.js): guessedPageViews;
//   navigationViews — the page readers the navigation checks call (engine/features/pages/pageref-resolver.js): guessedPageViews.
//   Each reader is called on the object handed in (host/host-page-views.js holds the host's two), and only the reader is required: the
//   other members a host's object carries are never read.
const INTENT_PROMOTION_PORTS = Object.freeze({
  validate: Object.freeze({
    files: Object.freeze(['resolveIn', 'relative', 'isAbsolute', 'exists', 'readText']),
    pageViews: Object.freeze(['guessedPageViews']),
    navigationViews: Object.freeze(['guessedPageViews']),
  }),
  promote: Object.freeze({
    files: Object.freeze(['resolveIn', 'relative', 'isAbsolute', 'exists', 'readText', 'writeText', 'remove', 'rename']),
    pageViews: Object.freeze(['guessedPageViews']),
    navigationViews: Object.freeze(['guessedPageViews']),
  }),
});

module.exports = { INTENT_PROMOTION_PORTS };
