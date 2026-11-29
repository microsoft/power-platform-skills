'use strict';
// The names and the file observations the Node sources adapter (./sources.js) compares: how a folder entry's raw name becomes a
// logical path segment, which names fold together, which segments a Windows volume answers for another entry, and when two
// lstat/fstat answers are the same file, and the same version of it, and which problem a failed call is. Its callers are ./sources.js and ./source-checks.js (./records-names.js takes WIN_DEVICE).
const isWin = process.platform === 'win32';
// Names a Windows volume answers for another entry, or for no file at all: a stream of a file ('a.json:x'), a reserved character,
// a trailing dot or space (stripped), a device. See https://learn.microsoft.com/windows/win32/fileio/naming-a-file
const WIN_DEVICE = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(\..*)?$/i;
// eslint-disable-next-line no-control-regex
const WIN_UNSAFE_CHARS = /[<>:"|?*\u0000-\u001f]/;
const winUnsafeSegment = (segment) => WIN_UNSAFE_CHARS.test(segment) || /[. ]$/.test(segment) || WIN_DEVICE.test(segment);

// `ignoreBOM`: a name may begin with U+FEFF, which is part of the name; the decoder's default would strip it and answer another one.
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
// A folder entry's name as a logical path segment, or null when it is not one. Names are read as bytes: on Linux a name need not
// be UTF-8, and on Windows a name with an unpaired surrogate arrives as WTF-8, which the fatal decoder refuses too.
function segmentOf(raw) {
  let name;
  try { name = decoder.decode(raw); } catch { return null; }
  if (name === '' || name === '.' || name === '..' || name.includes('/') || name.includes('\\') || name.includes('\0')) return null;
  return name;
}

const folds = (name) => { const composed = name.normalize('NFC'); return [composed.toLowerCase(), composed.toUpperCase()]; };
// The names among `names` that fold to the same name as `name` (either fold), `name` itself excluded.
function foldPeers(names, name) {
  const [lower, upper] = folds(name);
  return names.filter((other) => other !== name && (() => { const [l, u] = folds(other); return l === lower || u === upper; })());
}
// Whether two of `names` fold together. Linear: one map per fold.
function anyFoldCollision(names) {
  const lowers = new Set();
  const uppers = new Set();
  for (const name of names) {
    const [lower, upper] = folds(name);
    if (lowers.has(lower) || uppers.has(upper)) return true;
    lowers.add(lower);
    uppers.add(upper);
  }
  return false;
}

const sameIdentity = (a, b) => a.dev === b.dev && a.ino === b.ino;
// A listed entry's version against its open descriptor's: size and modification time, and on POSIX the change time too. Not on
// Windows: there a path's lstat can answer a change time the volume has not yet brought up to date for the name (seen for a file
// just written, while a scanner set its metadata; the descriptor's answer is newer for a few milliseconds), so comparing it
// would refuse an unchanged file.
const sameVersion = (a, b) => a.size === b.size && a.mtimeNs === b.mtimeNs && (isWin || a.ctimeNs === b.ctimeNs);
const usableIdentity = (st) => st.ino !== 0n;

// A failed syscall's code as a problem kind. A listing that is not of a folder is 'not-a-file'; an entry that vanished, became a
// link, or changed is 'unsafe' — the capture cannot say what is there.
const DENIED = new Set(['EACCES', 'EPERM', 'EBUSY']);
const fileKind = (error) => (DENIED.has(error && error.code) ? 'denied' : 'unsafe');
const listingKind = (error) => {
  const code = error && error.code;
  if (DENIED.has(code)) return 'denied';
  if (code === 'ENOTDIR') return 'not-a-file';
  return 'unsafe';
};

module.exports = { isWin, WIN_DEVICE, winUnsafeSegment, segmentOf, foldPeers, anyFoldCollision, sameIdentity, sameVersion, usableIdentity, fileKind, listingKind };
