'use strict';
// The ports of the page-plan writer (engine/features/pages/page-plan-write.js): data only. Each member is synchronous; a refusal is thrown
// as the file system throws it, with its `code`.
//   files — the author's working folder and the plugin's samples:
//     join(folder, name)  the path of `name` in `folder`; parentOf(p) the folder `p` is in;
//     exists(p)           whether anything is at `p` (a sample the plan names);
//     lstat(p)            the entry itself, not what a link points to: isFile(), isDirectory(), isSymbolicLink(), nlink;
//     pageFileProblems(files, { workingDir, built })  the page-file rule over the disk (scripts/lib/page-file-targets.js): [{ message }];
//     makeFolder(p)       the folder and those above it, nothing when there; writeText(p, text) the file written as UTF-8.
const PAGE_PLAN_WRITE_PORTS = Object.freeze({
  files: Object.freeze(['join', 'parentOf', 'exists', 'lstat', 'pageFileProblems', 'makeFolder', 'writeText']),
});

module.exports = { PAGE_PLAN_WRITE_PORTS };
