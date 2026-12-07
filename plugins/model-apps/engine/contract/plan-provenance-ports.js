'use strict';
// The ports of the plan-provenance gate (engine/features/pages/plan-provenance.js): data only. Each member is synchronous; a refusal is
// thrown as the file system throws it, with its `code`.
//   files — the plan's working folder:
//     resolve(p)          `p` made absolute against the process's working folder; parentOf(p) the folder `p` is in; baseName(p) its last
//                         segment; join(folder, name) the path of `name` in `folder`; parse(p) its { dir, name, ext };
//     lstat(p)            the entry itself, not what a link points to: isFile(), isDirectory(), isSymbolicLink(), nlink;
//     makeFolder(p)       exactly that folder, not its parents; readText(p) the file decoded as UTF-8; rename(from, to) one entry moved.
//   pagesTables(text)     every Pages table of a plan, by the page-file gate's rule (scripts/host/page-file-targets.js): { tables, unreadable }.
//   collate(a, b)         the host's string order (`localeCompare`), which the semantic records and their hash are sorted by.
const PLAN_PROVENANCE_PORTS = Object.freeze({
  targets: Object.freeze({ pagesTables: null }),
  prepare: Object.freeze({ files: Object.freeze(['resolve', 'parentOf', 'baseName', 'join', 'parse', 'lstat', 'makeFolder', 'readText', 'rename']) }),
  verify: Object.freeze({ files: Object.freeze(['resolve', 'baseName', 'lstat', 'readText']), pagesTables: null, collate: null }),
  approved: Object.freeze({ files: Object.freeze(['resolve', 'lstat', 'readText']) }),
});

module.exports = { PLAN_PROVENANCE_PORTS };
