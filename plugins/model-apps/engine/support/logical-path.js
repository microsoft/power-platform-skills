'use strict';
// Arithmetic on LOGICAL names: the '/'-separated name of a file inside an app folder, the same on every host. It is never a host path:
// nothing here knows a drive, a working directory or a platform separator, and a backslash is a character of a name, not a separator.
// The arithmetic answers exactly what Node's path.posix answers (https://nodejs.org/api/path.html#pathposix), because today's modules
// compute these names with it and the engine must name the same files.
//
// Two confinement checks, for two different questions; neither is a host path check.
//
// confinePosixName: is this a canonical name in the engine's own '/'-separated space? Use it for a key that never becomes a file on
// a real disk by itself (a name in a set of names, a storage key the host maps). It knows only POSIX shape; it ADMITS names a disk
// cannot keep ('C:a.tsx', 'NUL.tsx', 'x./a.tsx', 'a:b'), because on a POSIX name space those are ordinary names. A name passes only in
// the form path.posix.normalize would leave it, relative, with nothing a host could read as a way out or as another file:
//   empty            ''                         names no file
//   absolute         '/a'                       names a file outside the folder
//   parent-segment   '..', 'a/../b'             climbs, or could climb, out of the folder
//   dot-segment      '.', './a'                 a second spelling of another name
//   empty-segment    'a//b', 'a/'               a second spelling of another name, or a folder where a file was meant
//   backslash        'a\\b'                     a separator on Windows, so one name there and a different one elsewhere
//   nul              'a\u0000b'                 ends the name early in a host's file API
//   case-collision   'src/app.tsx' beside 'src/App.tsx', or 'SRC/x' beside 'src/y'
//                    the same file on a case-insensitive file system (Windows, macOS by default) but two names here.
// Case is folded both ways, with toLowerCase and with toUpperCase (never the locale forms, so every host folds alike), and two names
// collide when either fold makes them equal. That refuses a little more than any one file system would ('stra\u00dfe' beside 'STRASSE'),
// which is the safe side for a check whose job is to keep two names from becoming one file.
//
// confinePortableName: may this name be written as a file on any host? It is the LEXICAL half of today's file-name policy,
// scripts/host/page-file-targets.js's pageFileProblems (which stays where it is), as pure code, with the same reasons in the same order:
//   empty        ''
//   absolute     '/a', '\\a', '\\\\server\\a', 'C:/a', 'C:\\a', and the drive-relative 'C:a', which on Windows resolves against that drive's
//                current folder, anywhere on the machine
//   backslash    'a\\b'
//   traversal    a '..' segment (a lone '.' segment and a repeated '/' are allowed, and are normalized away before names are compared)
//   unportable   a segment Windows cannot store or can read as another file: a reserved character (< > : " | ? * or a control
//                character U+0000-U+001F; ':' writes an NTFS alternate stream), a trailing dot or space, a device name with any
//                extension (CON, PRN, AUX, NUL, COM0-9, LPT0-9, and COM/LPT with a superscript \u00b9 \u00b2 \u00b3), or an 8.3 short-name form ('~1')
//                - https://learn.microsoft.com/windows/win32/fileio/naming-a-file#naming-conventions
//   not-a-file   a name whose last segment is empty or '.', so it names a folder ('a/', '.', 'a/.'); today's policy refuses these only
//                through its '.tsx' rule
//   collision    a name equal to one already in the set once both are path.posix-normalized, NFC-normalized and lower-cased: a
//                case-insensitive file system stores 'Page.tsx' and 'page.tsx', or a precomposed and a decomposed '\u00e9', as one file.
// Up to here the answer is pageFileProblems's, name for name. The set check then adds the two conflicts a real folder raises between
// names whose whole identities differ, which today's lexical check does not see (its host half finds them on disk):
//   file-folder        the name is, under that identity, a folder another name in the set is in, or one of its folders is another
//                      name in the set: 'a.tsx' beside 'a.tsx/b.tsx'. One of the two writes must fail.
//   folder-collision   one of its folders has the identity of the folder at the same depth of another name, spelled differently:
//                      'SUPPORT/two.tsx' beside 'support/one.tsx', or a decomposed '\u00e9/' beside a precomposed one. A
//                      case-insensitive disk puts both in one folder under the first spelling, so the second name is not where its
//                      writer thinks; details.other is the other folder's spelling.
// Folders are compared after the same path.posix normalization, so 'a//b/x' and './a/b/y' are in one folder 'a/b', with no conflict.
// The set is exactly the names passed: the check knows nothing of the files and folders already on a disk.
// It does not trim (pageFileProblems trims what a planner wrote first; a caller that wants that trims before asking), and it does
// not apply the two rules that are policy for page files rather than portability: the shell-safe character set and the '.tsx'
// extension. A test holds its answer equal to pageFileProblems's, name for name, over generated plans.
// What it cannot claim: nothing here reads a disk.
//
// Both checks read the list of names once, by index, into a list of their own: a hole, an item that is not a string, or a list whose
// length or items cannot be read is SUPPORT_BAD_OPTION, and what such a read threw is never read. Whether a name already exists under another spelling, resolves through a symbolic
// link, junction or hard link, or escapes the folder by its real path, is the host's check at the moment it writes (pageFileProblems
// with a working directory does exactly that), and is not this helper's.

const { SUPPORT_CODES, supportError } = require('./errors.js');

function requireText(value, what) {
  if (typeof value !== 'string') throw supportError(SUPPORT_CODES.NOT_TEXT, `${what} must be a string`);
  return value;
}

function normalizeString(p) {
  if (p === '') return '.';
  const absolute = p[0] === '/';
  const trailing = p[p.length - 1] === '/';
  const stack = [];
  for (const segment of p.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (stack.length && stack[stack.length - 1] !== '..') stack.pop();
      // Above the root there is nothing to climb to, so an absolute name drops a leading '..'; a relative one keeps it.
      else if (!absolute) stack.push('..');
    } else {
      stack.push(segment);
    }
  }
  let out = stack.join('/');
  if (out === '' && !absolute) out = '.';
  if (trailing && (out !== '' || !absolute)) out += '/';
  return absolute ? `/${out}` : out;
}

/**
 * `p` with '.' and '..' segments resolved and repeated '/' collapsed (path.posix.normalize).
 * @param {string} p
 * @returns {string}
 */
function normalizePath(p) {
  return normalizeString(requireText(p, 'a logical name'));
}

/**
 * The parts joined with '/' and normalized; empty parts are skipped, and no parts is '.' (path.posix.join).
 * @param {...string} parts
 * @returns {string}
 */
function joinPath(...parts) {
  parts.forEach((part, i) => requireText(part, `part ${i}`));
  const joined = parts.filter((part) => part.length > 0).join('/');
  return joined === '' ? '.' : normalizeString(joined);
}

// `p` without its trailing '/'s, except a name that is only '/'s, which keeps its first.
function trimTrailing(p) {
  let end = p.length;
  while (end > 1 && p[end - 1] === '/') end -= 1;
  return p.slice(0, end);
}

/**
 * Everything before the last segment (path.posix.dirname): '.' for a bare name, '/' for one at the root.
 * @param {string} p
 * @returns {string}
 */
function dirnamePath(p) {
  requireText(p, 'a logical name');
  if (p === '') return '.';
  const rooted = p[0] === '/';
  // The answer ends at the '/' just before the last segment, and only that one '/' is dropped: path.posix does not collapse the
  // separators before it ('a//b' -> 'a/', '///a' -> '//'). A first character is never that '/': a name at the root is '/', and
  // '//a' is '//'.
  let end = -1;
  let inSegment = false;
  for (let i = p.length - 1; i >= 1; i -= 1) {
    if (p[i] !== '/') inSegment = true;
    else if (inSegment) {
      end = i;
      break;
    }
  }
  if (end === -1) return rooted ? '/' : '.';
  if (rooted && end === 1) return '//';
  return p.slice(0, end);
}

/**
 * The last segment, trailing '/'s ignored (path.posix.basename with no suffix); '' for '/' or ''.
 * @param {string} p
 * @returns {string}
 */
function basenamePath(p) {
  requireText(p, 'a logical name');
  const trimmed = trimTrailing(p);
  const base = trimmed.slice(trimmed.lastIndexOf('/') + 1);
  return base === '/' ? '' : base;
}

/**
 * The last segment's extension from its last '.' (path.posix.extname): '' when that '.' is the segment's first character or there
 * is none, and '' for '..'.
 * @param {string} p
 * @returns {string}
 */
function extnamePath(p) {
  const base = basenamePath(p);
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || base === '..') return '';
  return base.slice(dot);
}

function problemOf(name) {
  if (name === '') return 'empty';
  if (name.includes('\u0000')) return 'nul';
  if (name.includes('\\')) return 'backslash';
  if (name[0] === '/') return 'absolute';
  for (const segment of name.split('/')) {
    if (segment === '..') return 'parent-segment';
    if (segment === '.') return 'dot-segment';
    if (segment === '') return 'empty-segment';
  }
  return null;
}

// Every folder a name is in, then the name: 'a/b/c' -> ['a', 'a/b', 'a/b/c'].
function prefixesOf(name) {
  const segments = name.split('/');
  return segments.map((_, i) => segments.slice(0, i + 1).join('/'));
}

/**
 * `name` itself when it is a canonical relative logical name inside the app folder that collides by case with nothing in `names`
 * (nor with a folder one of them is in); otherwise a SUPPORT_BAD_LOGICAL_PATH error whose `details.reason` is one of the reasons
 * above (and `details.other` the name it collides with).
 * @param {string} name
 * @param {string[]} [names] the names already in the folder
 * @returns {string}
 */
function confinePosixName(name, names = []) {
  requireText(name, 'a logical name');
  const others = ownNames(names);
  const reason = problemOf(name);
  if (reason) throw supportError(SUPPORT_CODES.BAD_LOGICAL_PATH, `'${name}' is not a logical name inside the app folder (${reason})`, { reason });
  const byFold = new Map();
  for (const other of others) {
    for (const prefix of prefixesOf(other)) {
      for (const fold of [prefix.toLowerCase(), prefix.toUpperCase()]) if (!byFold.has(fold)) byFold.set(fold, prefix);
    }
  }
  for (const prefix of prefixesOf(name)) {
    for (const fold of [prefix.toLowerCase(), prefix.toUpperCase()]) {
      const other = byFold.get(fold);
      if (other !== undefined && other !== prefix) {
        throw supportError(SUPPORT_CODES.BAD_LOGICAL_PATH, `'${name}' differs only by case from '${other}'`, { reason: 'case-collision', other });
      }
    }
  }
  return name;
}

// A Windows device name, with any extension, as page-file-targets.js's WINDOWS_DEVICE.
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(?:\..*)?$/i;

function portableProblemOf(name) {
  if (name === '') return 'empty';
  if (/^[\\/]/.test(name) || /^[A-Za-z]:/.test(name)) return 'absolute';
  if (name.includes('\\')) return 'backslash';
  const segments = name.split('/');
  if (segments.includes('..')) return 'traversal';
  for (const segment of segments) {
    if (segment === '' || segment === '.') continue;
    if (/[<>:"|?*\u0000-\u001f]/.test(segment) || /[. ]$/.test(segment) || WINDOWS_DEVICE.test(segment) || /~\d/.test(segment)) return 'unportable';
  }
  const last = segments[segments.length - 1];
  if (last === '' || last === '.') return 'not-a-file';
  return null;
}

// The one name a case-insensitive file system stores, as page-file-targets.js's identityOf over path.posix.normalize.
const portableIdentity = (name) => normalizeString(name).normalize('NFC').toLowerCase();

const badNames = () => supportError(SUPPORT_CODES.BAD_OPTION, 'the names to check against must be an array of strings, with no holes');

// The names, read once by index into an owned array (see the header): `.some` would skip a hole, and a getter could answer one
// thing to the check and another to the comparison.
function ownNames(names) {
  if (!Array.isArray(names)) throw badNames();
  const own = [];
  try {
    const count = names.length;
    for (let i = 0; i < count; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(names, i)) throw badNames();
      const other = names[i];
      if (typeof other !== 'string') throw badNames();
      own.push(other);
    }
  } catch {
    throw badNames();
  }
  return own;
}

// The folders a normalized name is in, outermost first: 'a/b/c.tsx' -> ['a', 'a/b'].
function foldersOf(normal) {
  const segments = normal.split('/');
  return segments.slice(0, -1).map((_, i) => segments.slice(0, i + 1).join('/'));
}

// The first folder conflict between `name` and the set (the header's file-folder, then folder-collision), or null.
function folderConflict(name, others) {
  const normal = normalizeString(name);
  const identity = portableIdentity(normal);
  const mine = foldersOf(normal);
  const myIdentities = mine.map(portableIdentity);
  const theirs = others.map((other) => {
    const otherNormal = normalizeString(other);
    const folders = foldersOf(otherNormal);
    return { other, identity: portableIdentity(otherNormal), folders, identities: folders.map(portableIdentity) };
  });
  for (const t of theirs) {
    if (t.identities.includes(identity) || myIdentities.includes(t.identity)) return { reason: 'file-folder', other: t.other };
  }
  for (const t of theirs) {
    for (let i = 0; i < mine.length && i < t.folders.length; i += 1) {
      if (myIdentities[i] !== t.identities[i]) break;
      if (mine[i] !== t.folders[i]) return { reason: 'folder-collision', other: t.folders[i] };
    }
  }
  return null;
}

/**
 * `name` itself when a host may write it as a file on any platform, and it is not another spelling of a name in `names`; otherwise a
 * SUPPORT_BAD_LOGICAL_PATH error whose `details.reason` is one of the portable reasons above (and `details.other` the name or folder
 * it conflicts with). Lexical only, over the names passed: see the header for the disk checks that stay in the host.
 * @param {string} name
 * @param {string[]} [names] the names already accepted
 * @returns {string}
 */
function confinePortableName(name, names = []) {
  requireText(name, 'a logical name');
  const others = ownNames(names);
  const reason = portableProblemOf(name);
  if (reason) throw supportError(SUPPORT_CODES.BAD_LOGICAL_PATH, `'${name}' is not a portable file name (${reason})`, { reason });
  const identity = portableIdentity(name);
  const other = others.find((candidate) => portableIdentity(candidate) === identity);
  if (other !== undefined) {
    throw supportError(SUPPORT_CODES.BAD_LOGICAL_PATH, `'${name}' and '${other}' are one file on a case-insensitive file system`, { reason: 'collision', other });
  }
  const conflict = folderConflict(name, others);
  if (conflict !== null) {
    const message = conflict.reason === 'file-folder'
      ? `'${name}' and '${conflict.other}' need one name to be both a file and a folder`
      : `a folder of '${name}' is another spelling of the folder '${conflict.other}' on a case-insensitive file system`;
    throw supportError(SUPPORT_CODES.BAD_LOGICAL_PATH, message, conflict);
  }
  return name;
}

module.exports = { joinPath, normalizePath, dirnamePath, basenamePath, extnamePath, confinePosixName, confinePortableName };
