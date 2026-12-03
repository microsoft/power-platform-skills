'use strict';
// The ports of the page-manifest writer (engine/features/pages/page-manifest-write.js): data only. Each member is synchronous; a refusal
// is thrown as the file system throws it, with its `code`.
//   files — the author's working folder:
//     join(folder, name)  the path of `name` in `folder`; parentOf(p) the folder `p` is in; baseName(p) its last segment;
//     relative(from, to)  the path from one to the other; isAbsolute(p) whether `p` is absolute;
//     exists(p)           whether anything is at `p`, following links;
//     lstat(p) / stat(p)  the entry itself / what a link points to: isFile(), isDirectory(), isSymbolicLink(), nlink, mode;
//     realpath(p)         `p` with every link resolved; readText(p) the file decoded as UTF-8;
//     replace(folder, p, dest, text, entry)  writes `text` to a fresh file in `folder` and renames it over `dest` (the checked path of
//                         `p`'s name there); when `entry` (the lstat answer of what is replaced, or null for a new file) is given, the
//                         fresh file takes its permission bits, read from it at that point; any failure is thrown with code IO_ERROR and
//                         the message the command prints, naming `p`.
//   report — refuse(line): says why the working folder is not used (the line after "error: "), where the check decides it.
const PAGE_MANIFEST_PORTS = Object.freeze({
  folder: Object.freeze({ files: Object.freeze(['exists', 'lstat', 'stat', 'realpath']), report: Object.freeze(['refuse']) }),
  existing: Object.freeze({ files: Object.freeze(['lstat', 'readText']) }),
  write: Object.freeze({ files: Object.freeze(['parentOf', 'baseName', 'join', 'relative', 'isAbsolute', 'realpath', 'stat', 'lstat', 'replace']) }),
  manifest: Object.freeze({ files: Object.freeze(['join', 'parentOf', 'baseName', 'relative', 'isAbsolute', 'realpath', 'stat', 'lstat', 'readText', 'replace']) }),
});

module.exports = { PAGE_MANIFEST_PORTS };
