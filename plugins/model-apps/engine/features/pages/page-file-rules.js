'use strict';
// Where a generated page may be written, as far as the NAME alone can say — the lexical half of the one page-file rule
// (scripts/host/page-file-targets.js pageFileProblems, which adds the checks that read the disk when it is given a working
// directory). It is plain JavaScript with no host API, so the page plan (features/pages/page-plan.js), which runs no disk check,
// holds every target to it in any host, and the Node rule runs the very same checks in the very same order before its own.
// The raw shapes refused, and why, are listed at the head of host/page-file-targets.js; each is one problem code here:
//   empty  absolute  backslash  traversal  unportable  shell  extension  collision
// A host that reads a disk hands its checks in as `disk` (see pageTargetProblems): they run where the Node rule always ran them —
// after a written name's lexical checks and before the collision check of the plan's own names — so the problems keep their order.

const { normalizePath } = require('../../support/logical-path.js');

// The name a case-insensitive filesystem stores: NFC first, so a precomposed and a decomposed spelling
// of one name are one identity too.
const identityOf = (name) => name.normalize('NFC').toLowerCase();

// Windows cannot store these as a file or folder name — a device name (with any extension), a reserved
// character, or a trailing dot or space — and `:` is worse than refused: `page:alt.tsx` writes an NTFS
// alternate data stream `alt.tsx` on a file `page`, so the page lands where no one looks. Checked on
// every platform, for the same reason as backslashes: one plan must mean the same files everywhere.
// See: https://learn.microsoft.com/windows/win32/fileio/naming-a-file#naming-conventions
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(?:\..*)?$/i;
// [what the segment has, why that is refused], or null.
function unportableSegment(segment) {
  const unstorable = 'which Windows cannot store as a file name';
  if (/[<>:"|?*\u0000-\u001f]/.test(segment)) return ['a character Windows reserves', unstorable];
  if (/[. ]$/.test(segment)) return ['a trailing dot or space', unstorable];
  if (WINDOWS_DEVICE.test(segment)) return ['a Windows device name', unstorable];
  // An 8.3 short-name form. On a drive that keeps short names (the system drive, by default)
  // `REPORT~1.TSX` can BE `report-dashboard-a.tsx`, so two planned pages would be one file — and whether
  // they are depends on which was written first. No page name needs one. Windows stores the name fine;
  // the problem is what it can refer to.
  if (/~\d/.test(segment)) return ['a Windows short-name form (`~1`)', 'which on Windows can be the short name of another file'];
  return null;
}

// A character of a page file name that a shell leaves alone. The skill's commands put page paths in double
// quotes (`--file "<working-dir>/<file>"`) and some in none (`--code-file <working-dir>/<file>.tsx`), and the
// orchestrator substitutes the name as text: `$(Join-Path .. outside).tsx` passed every other rule, and
// PowerShell expanded it inside the quotes, so the dispatch stamp was written outside the working directory; a
// `;` or a space in an unquoted argument ends it, and the rest runs as another command. A page name needs none of
// that, so only letters and digits (any script, with their combining marks), `.`, `-` and `_` are accepted.
// PowerShell also reads the typographic quotes and dashes as syntax; they are punctuation, not letters.
const SHELL_SAFE = /[\p{L}\p{N}\p{M}._-]/u;

// Absolute on either platform, or drive-relative: `/x`, `\x` and `\\server\share` (path.posix.isAbsolute, path.win32.isAbsolute),
// `C:\x` and `C:/x` (path.win32.isAbsolute), and `C:x`, which path.win32.isAbsolute calls relative yet Windows resolves against
// that drive's current directory — anywhere on the machine. Written out, so the rule reads nothing of a host's path module.
const ABSOLUTE = /^(?:[\\/]|[A-Za-z]:)/;

/**
 * Every problem with `files` as page write targets that the names alone show, in input order.
 *
 * `built` lists pages ALREADY built, which no worker writes (/app-builder's implemented pages). They are checked first, by the
 * lexical safety rules and for collisions — a new page is never written over one, and two of them colliding is still reported —
 * but not by the write-target rules (the `.tsx` extension, and any disk check), which guard a file about to be written.
 *
 * `disk`, when a host gives it, adds the checks that read the disk (host/page-file-targets.js):
 *   - `written(file, add)` runs for a written name that passed every lexical check, before the collision check of the plan's
 *     own names; it reports what it finds through `add(file, code, message)` and answers true when it reported something;
 *   - `built(file)` runs for a built name after its collision check, to put on record where the name really resolves.
 * Without it (the page plan) only the lexical checks and the collisions of the names run.
 * @param {string[]} files
 * @param {{ built?: string[] }} [opts]
 * @param {{ written: (file: string, add: Function) => boolean, built: (file: string) => void } | null} [disk]
 * @returns {{ file: string, code: string, message: string }[]}
 */
function pageTargetProblems(files, opts = {}, disk = null) {
  const problems = [];
  const add = (file, code, message) => problems.push({ file, code, message });
  const seen = new Map();
  const check = (raw, written) => {
    const file = String(raw == null ? '' : raw).trim();
    if (!file) { add(file, 'empty', 'a page has an empty file name'); return; }
    if (ABSOLUTE.test(file)) {
      add(file, 'absolute', `"${file}" is an absolute path; page files are relative to the working directory`);
      return;
    }
    if (file.includes('\\')) {
      add(file, 'backslash', `"${file}" uses a backslash separator; use forward-slash relative paths only`);
      return;
    }
    // Only `..` can climb out; a lone `.` segment (`./overview.tsx`) cannot, and refusing it would force
    // a full re-plan over a harmless spelling. Its identity is normalized below, so `./a.tsx` and
    // `a.tsx` still collide.
    if (file.split('/').some((segment) => segment === '..')) {
      add(file, 'traversal', `"${file}" contains a ".." traversal segment`);
      return;
    }
    if (written) {
      for (const segment of file.split('/')) {
        const why = segment && segment !== '.' ? unportableSegment(segment) : null;
        if (why) {
          add(file, 'unportable', `"${file}" has ${why[0]} in "${segment}", ${why[1]}`);
          return;
        }
      }
      for (const segment of file.split('/')) {
        const ch = segment && segment !== '.' ? [...segment].find((c) => !SHELL_SAFE.test(c)) : undefined;
        if (ch !== undefined) {
          add(file, 'shell', `"${file}" has ${ch === ' ' ? 'a space' : `"${ch}"`} in "${segment}", which a shell command line would expand or split on; page file names use letters, digits, ".", "-" and "_" only`);
          return;
        }
      }
      if (!/[^/]\.tsx$/i.test(file)) {
        add(file, 'extension', `"${file}" is not a .tsx page file; the plan's File column names pages only`);
        return;
      }
      if (disk && disk.written(file, add)) return;
    }
    const identity = identityOf(normalizePath(file));
    const prior = seen.get(identity);
    if (prior !== undefined) {
      add(file, 'collision', `"${prior}" and "${file}" collide on a case-insensitive filesystem`);
      return;
    }
    seen.set(identity, file);
    if (!written && disk) disk.built(file);
  };
  for (const raw of opts.built || []) check(raw, false);
  for (const raw of files || []) check(raw, true);
  return problems;
}

module.exports = { pageTargetProblems, identityOf };
