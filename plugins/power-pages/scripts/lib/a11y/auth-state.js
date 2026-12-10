'use strict';

// Where and how a captured sign-in session (Playwright storage state) is stored.
//
// The storage state holds live session cookies for the user's site. It is written
// only to a fresh private temp directory (mkdtemp, file mode 0600), never to the
// project, so it cannot be committed by accident. Deletion is restricted to files
// that match this exact layout so a mistyped --remove path cannot delete anything
// else on the machine.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DIR_PREFIX = 'pp-a11y-auth-';
const FILE_NAME = 'storage-state.json';

function createAuthStatePath({ tmpdir = os.tmpdir(), mkdtemp = fs.mkdtempSync } = {}) {
  const dir = mkdtemp(path.join(tmpdir, DIR_PREFIX));
  return path.join(dir, FILE_NAME);
}

// Creates the session file exclusively ('wx' = O_CREAT | O_EXCL) inside a fresh
// mkdtemp directory and returns the open descriptor. Exclusive creation fails instead
// of following a path or link that already exists, so a planted file can never
// receive the cookies (AGENTS.md "Secret temporary files"). Later refreshes write
// through this descriptor and never reopen the path.
function openAuthStateFile({ tmpdir = os.tmpdir(), mkdtemp = fs.mkdtempSync, open = fs.openSync } = {}) {
  const file = createAuthStatePath({ tmpdir, mkdtemp });
  const fd = open(file, 'wx', 0o600);
  return { file, fd };
}

function normPath(p, platform = process.platform) {
  return platform === 'win32' ? p.toLowerCase() : p;
}

function isManagedAuthStatePath(file, { tmpdir = os.tmpdir(), realpath = fs.realpathSync.native, platform = process.platform } = {}) {
  if (typeof file !== 'string' || !file) return false;
  const resolved = path.resolve(file);
  const dir = path.dirname(resolved);
  // Compare against both the resolved and real tmpdir: on macOS os.tmpdir() is a symlink
  // (/var -> /private/var), and on Windows 8.3 short paths (JANEDO~1) and drive/folder
  // casing can differ between os.tmpdir() and the path passed to --remove.
  const roots = new Set([normPath(path.resolve(tmpdir), platform)]);
  try { roots.add(normPath(realpath(tmpdir), platform)); } catch { /* tmpdir always exists in practice */ }
  const parents = [normPath(path.dirname(dir), platform)];
  try { parents.push(normPath(realpath(path.dirname(dir)), platform)); } catch { /* parent may not exist yet */ }
  return normPath(path.basename(resolved), platform) === normPath(FILE_NAME, platform)
    && normPath(path.basename(dir), platform).startsWith(normPath(DIR_PREFIX, platform))
    && parents.some((p) => roots.has(p));
}

// Rewrites the whole file through the descriptor from openAuthStateFile(): truncate,
// then write from offset 0, looping because writeSync may write fewer bytes than asked.
// Mode 0600 was set at exclusive creation; chmod is effectively a no-op on Windows,
// where the per-user temp directory ACL applies.
function writeAuthState(fd, state, { ftruncate = fs.ftruncateSync, write = fs.writeSync } = {}) {
  if (typeof fd !== 'number') throw new TypeError('writeAuthState needs the descriptor from openAuthStateFile()');
  const data = Buffer.from(JSON.stringify(state), 'utf8');
  ftruncate(fd, 0);
  let offset = 0;
  while (offset < data.length) {
    offset += write(fd, data, offset, data.length - offset, offset);
  }
}

// Keeps only the session material the audit can use for the site being audited.
// Signing in passes through the identity provider (for example
// login.microsoftonline.com for Microsoft Entra ID), so the raw storage state also
// holds the user's IdP cookies, which are more powerful than the site session and
// are never needed: a11y-audit.js treats any redirect off the site as a page error.
// Cookies are kept when they would be sent to the site host (RFC 6265 §5.1.3 and
// §5.3 step 6): a domain cookie (Playwright reports it with a leading dot,
// ".contoso.com") matches the host and its subdomains, but a host-only cookie (no
// leading dot, "contoso.com") matches only that exact host. Auditing
// portal.contoso.com must not keep a host-only sign-in cookie for contoso.com, which
// the browser would never send to the portal. localStorage is kept only for the site's
// exact origin.
// https://www.rfc-editor.org/rfc/rfc6265#section-5.1.3
function filterAuthStateForSite(state, siteUrl) {
  const site = new URL(siteUrl);
  const host = site.hostname.toLowerCase();
  const matches = (domain) => {
    const raw = String(domain || '').toLowerCase();
    const d = raw.replace(/^\./, '');
    if (!d) return false;
    return raw.startsWith('.') ? host === d || host.endsWith(`.${d}`) : host === d;
  };
  return {
    cookies: ((state && state.cookies) || []).filter((c) => matches(c.domain)),
    origins: ((state && state.origins) || []).filter((o) => o.origin === site.origin),
  };
}

// Counts only — the report and console must never contain cookie values.
function summarizeAuthState(state) {
  const cookies = (state && state.cookies) || [];
  const origins = (state && state.origins) || [];
  return {
    cookies: cookies.length,
    domains: [...new Set(cookies.map((c) => c.domain))].length,
    originsWithStorage: origins.length,
  };
}

// isManagedAuthStatePath() only reads the path text. If pp-a11y-auth-* were a
// symlink (or a Windows junction, which lstat also reports as a link), unlinking
// <dir>/storage-state.json would follow it and delete a file somewhere else. So before
// deleting, confirm on disk that the folder is a real directory whose real parent is
// the real temp root. Returns false when the folder is already gone (nothing to do).
// realpath.native resolves Windows 8.3 short names (C:\Users\JANEDO~1), so both sides
// compare in the same long form; Windows paths are compared case-insensitively.
function isRealManagedDir(dir, { lstat = fs.lstatSync, realpath = fs.realpathSync.native, tmpdir = os.tmpdir() } = {}) {
  let stat;
  try {
    stat = lstat(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    throw err;
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`Refusing to remove ${dir}: it is a link or not a folder`);
  }
  if (normPath(path.dirname(realpath(dir))) !== normPath(realpath(tmpdir))) {
    throw new Error(`Refusing to remove ${dir}: it is not inside the system temp folder`);
  }
  return true;
}

// Deletes the session file, then the directory only if it's empty. Never recursive:
// isManagedAuthStatePath() checks names, not ownership, so a lookalike pp-a11y-auth-*
// folder could hold unrelated files, and those must survive. Same unlink-then-rmdir
// pattern as scripts/store-keyvault-secret.js. A missing file or folder counts as
// removed; a non-empty folder is left in place and reported as keptDir.
function removeAuthState(file, {
  unlink = fs.unlinkSync, rmdir = fs.rmdirSync, lstat = fs.lstatSync, realpath = fs.realpathSync.native, ...opts
} = {}) {
  if (!isManagedAuthStatePath(file, { ...opts, realpath })) {
    throw new Error(`Refusing to remove ${file}: not a storage state created by a11y-capture-auth.js`);
  }
  const resolved = path.resolve(file);
  if (!isRealManagedDir(path.dirname(resolved), { lstat, realpath, tmpdir: opts.tmpdir })) return { keptDir: false };
  try {
    unlink(resolved);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  try {
    rmdir(path.dirname(resolved));
  } catch (err) {
    // ENOTEMPTY on Linux/Windows, EEXIST on some platforms per POSIX rmdir().
    if (err.code === 'ENOTEMPTY' || err.code === 'EEXIST') return { keptDir: true };
    if (err.code !== 'ENOENT') throw err;
  }
  return { keptDir: false };
}

module.exports = {
  DIR_PREFIX,
  FILE_NAME,
  createAuthStatePath,
  filterAuthStateForSite,
  isManagedAuthStatePath,
  openAuthStateFile,
  removeAuthState,
  summarizeAuthState,
  writeAuthState,
};
