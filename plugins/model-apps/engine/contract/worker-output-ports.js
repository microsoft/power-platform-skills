'use strict';
// The ports of the page worker-output gate (engine/features/pages/worker-output.js), by port and method: data only.
//   files — the author's working folder, as the host's file system answers it (each call synchronous; a refusal is thrown as the file
//   system throws it, with its `code`):
//     resolve(p)        the absolute path of `p` (resolved against the host's working folder, as path.resolve does);
//     parentOf(abs)     the folder `abs` is in; baseName(abs) its last segment;
//     sidecarOf(abs)    the dispatch stamp's path beside the page: `.<name>.dispatch-stamp.json` in the same folder;
//     samePath(a, abs)  whether `a` (a path a stamp recorded, resolved as resolve does) names `abs` — compared ignoring case where the host's
//                       folder does (Windows);
//     lstat(p)          the entry itself, not what a link points to: isFile(), isSymbolicLink(), nlink, size, mtimeMs;
//     readBytes(p)      the file's bytes; writeText(p, text) the file written as UTF-8; remove(p) the file removed, nothing when missing.
//   pageViews — the host's page readers (engine/features/pages/page-structure.js `pageViews`): guessedPageViews.
const WORKER_OUTPUT_PORTS = Object.freeze({
  stamp: Object.freeze({ files: Object.freeze(['resolve', 'parentOf', 'sidecarOf', 'lstat', 'readBytes', 'writeText']) }),
  check: Object.freeze({
    files: Object.freeze(['resolve', 'sidecarOf', 'samePath', 'lstat', 'readBytes', 'remove', 'baseName']),
    pageViews: Object.freeze(['guessedPageViews']),
  }),
});

module.exports = { WORKER_OUTPUT_PORTS };
