'use strict';
// The ports of the intent-page promotion (engine/features/pages/intent-promotion.js): data only. Each member is synchronous; a refusal is
// thrown as the file system throws it.
//   files — the author's working folder and the App Spec:
//     resolveIn(folder, file) the absolute path of `file` from `folder` (path.resolve); relative(from, to) the path from one to the other;
//     isAbsolute(p)           whether `p` is absolute where the host runs;
//     exists(p)               whether anything is at `p`; readText(p) the file read as UTF-8 text (a malformed byte as U+FFFD);
//     writeText(p, text)      the file written as UTF-8; remove(p) the file removed (refused when missing); rename(from, to) replacing `to`.
//   pageViews — the host's page readers (engine/features/pages/typescript-views.js createPageViews): typescriptViews, parseViews,
//     guessedPageViews.
const INTENT_PROMOTION_PORTS = Object.freeze({
  validate: Object.freeze({
    files: Object.freeze(['resolveIn', 'relative', 'isAbsolute', 'exists', 'readText']),
    pageViews: Object.freeze(['typescriptViews', 'parseViews', 'guessedPageViews']),
  }),
  promote: Object.freeze({
    files: Object.freeze(['resolveIn', 'relative', 'isAbsolute', 'exists', 'readText', 'writeText', 'remove', 'rename']),
    pageViews: Object.freeze(['typescriptViews', 'parseViews', 'guessedPageViews']),
  }),
});

module.exports = { INTENT_PROMOTION_PORTS };
