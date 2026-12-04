'use strict';
// The pure App Spec contract half of scripts/host/app-source-path.js, which re-exports these names.

// `path.posix.normalize`, written out so the contract needs no `node:path`. It follows Node's algorithm (lib/path.js, normalize and
// normalizeString): `.` and empty segments go; `..` removes the segment before it, or — when there is none, or it is itself `..` —
// stays in a relative path and goes in an absolute one; an empty result is `.` (`./` with a trailing separator) or `/`; a trailing
// `/` is kept. A test holds it equal to `path.posix.normalize` over generated paths. See: https://nodejs.org/api/path.html#pathnormalizepath
function normalizePosix(text) {
  if (text.length === 0) return '.';
  const absolute = text.startsWith('/');
  const trailing = text.endsWith('/');
  const out = [];
  for (const segment of text.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (out.length && out[out.length - 1] !== '..') out.pop();
      else if (!absolute) out.push('..');
    } else out.push(segment);
  }
  const joined = out.join('/');
  if (!joined) return absolute ? '/' : (trailing ? './' : '.');
  return (absolute ? '/' : '') + joined + (trailing ? '/' : '');
}

// Check both separator styles on every host: `D:page.tsx` is drive-relative on Windows,
// and `page.tsx:extra` names an alternate stream rather than the declared source file.
// See https://learn.microsoft.com/windows/win32/fileio/naming-a-file#naming-conventions
function isAppSourcePath(relPath) {
  if (typeof relPath !== 'string' || !relPath.trim() || /^[\\/]/.test(relPath) || /[:\0]/.test(relPath)) return false;
  const normalized = normalizePosix(relPath.replace(/\\/g, '/'));
  return normalized !== '.' && normalized !== '..' && !normalized.startsWith('../');
}

module.exports = {
  normalizePosix,
  isAppSourcePath,
};