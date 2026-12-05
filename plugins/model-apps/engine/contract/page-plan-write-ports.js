'use strict';
// The ports of the page-plan writer (engine/features/pages/page-plan-write.js): data only. Each member is synchronous; a refusal is thrown
// as the file system throws it, with its `code`.
//   files — the author's working folder and the plugin's samples:
//     join(folder, name)  the path of `name` in `folder`; parentOf(p) the folder `p` is in;
//     exists(p)           whether anything is at `p` (a sample the plan names);
//     lstat(p)            the entry itself, not what a link points to: isFile(), isDirectory(), isSymbolicLink(), nlink;
//     pageFileProblems(files, { workingDir, built })  the page-file rule over the disk (scripts/host/page-file-targets.js): [{ message }];
//     makeFolder(p)       the folder and those above it, nothing when there; writeText(p, text) the file written as UTF-8.
//   report — refuse(message): says why the plan is not written, at the point the writer decides it, inside the check that decided it — so
//     a refusal that itself fails is met by that check as any other failure there is.
const PAGE_PLAN_WRITE_PORTS = Object.freeze({
  files: Object.freeze(['join', 'parentOf', 'exists', 'lstat', 'pageFileProblems', 'makeFolder', 'writeText']),
  report: Object.freeze(['refuse']),
});

module.exports = { PAGE_PLAN_WRITE_PORTS };
