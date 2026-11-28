'use strict';
// The `sources` port for a Node host (engine/ports/sources.js defines it): the maker's files under ONE granted folder on this
// machine, captured up front in the files form.
//
// NOT WIRED. No production path uses it — its tests (scripts/tests/host-node-sources*.test.js) are its only callers. It is meant
// to take over from lib/app-source-path.js (resolveAppSource checks a path and the caller then re-opens it) once the gates in
// "What is not shown" below are closed.
//
//   const { port, description } = createNodeSources({ root: '/abs/app-folder', profile: 'local' });
//   const snapshot = await port.snapshot({ spec: 'app.json', include: [], prefixes: [''] });
//
// THE ROOT. The folder given is anchored when the adapter is made: its real path and its (device, inode) identity. Every snapshot
// checks both again before it reads anything, and rejects when either changed (a link moved, the folder was replaced). Nothing is
// ever created, written or removed under it.
//
// CONFINEMENT AT OPEN (`description.confinement`). Node has no openat(2), so how an open is tied to the root depends on the
// platform:
//   'descriptors'  Linux with /proc (probed once, when the adapter is made): every folder is opened O_DIRECTORY|O_NOFOLLOW
//              relative to its parent's descriptor (through /proc/self/fd/<n>/<name>, which resolves the descriptor, not a path),
//              and every file O_NOFOLLOW|O_NONBLOCK the same way. A link at the last component is refused, and a link swapped in
//              for an ancestor after it was entered is not followed: the held descriptor is. What that does NOT show: that a held
//              folder moved elsewhere (out of the root) is still beneath it — the descriptor follows the folder; that a mount
//              point inside the root keeps the read on one file system (it is followed, as a folder); that it holds for every
//              file system and mount configuration a host may give. It is not a beneath-root proof.
//   'checked'  Windows and macOS: each file is reached by its full path. Before the open every ancestor from the root down is
//              lstat-checked against the identity recorded when it was entered (a folder, not a link or a junction); the open's
//              fstat must be the identity the listing saw, a regular file with one link; after the bounded read the descriptor's
//              size and times must be unchanged and the ancestors and the leaf are checked again. That narrows a swap of an
//              ancestor and back between two checks to several transitions inside one file's read, but it does NOT exclude it.
//              It is not a beneath-root proof either.
// Neither mode is offered for hosting (`description.hosting` is false): the hosting profile's options are checked, then
// createNodeSources throws on every platform, until confinement is shown for each file system and mount configuration a host
// supports.
//
// SPELLINGS (`description.spellings`). A named path (the spec and the includes) is matched against the folder's own listing:
//   - an exact entry beside another that folds to the same name (NFC, then lower or upper case) is `unsafe` in every policy;
//   - 'strict' (the hosting profile, or asked for): no exact entry is `missing` only when no entry folds to it AND the volume does
//     not resolve the spelling either (a case-folding volume, a short 8.3 name); otherwise `unsafe`;
//   - 'local' (the local profile's default): no exact entry, but the volume resolves the spelling to the identity of exactly one
//     entry that has no fold-equal sibling — what a command line that works today relies on (a wrong letter case on Windows, a
//     short name) — is captured under the spelling REQUESTED. A path whose real entry is in the host's own folder is `unsafe`, so
//     is a second named path on an entry already named, and so is a named path resolved this way whose entry a requested prefix
//     also captures (the prefix keeps it); when the two spellings fold together the covering prefix fails `unsafe` as well, since
//     the capture would hold one name twice.
// Prefixes are matched exactly in every policy: a folder spelled another way than on disk is `unsafe`.
//
// WHAT IS COUNTED. While a prefix is enumerated, every entry read from a folder is visited one at a time (`state().visited`), and
// charged as it is seen. The answer's bounds: named paths (charged before each is looked up), files, path problems and failed
// prefixes against `maxFiles`, file sizes against `maxTotalBytes`; a prefix that fails gives back what its entries were charged
// there. The work bounds, which are never given back, so that prefixes failing one after another cannot pass them piecemeal:
// every folder listed against `maxFolders`, every entry read from a folder — by a walk, or by a look on a named path's or a
// prefix's way (`state().looked`) — against `maxVisits`, and the bytes of every file read, charged just before its read, against
// `maxReadBytes`. The capture is refused whole (`code: 'too-large'`) at the first charge over a bound, before the rest of the tree
// is read. A look at one folder holds at most `maxScan` names, each charged as a visit as it is read: a larger one refuses the capture too.
// The refusal names the bound (`bound`); nothing read before it is handed over.
// A look is reused within a capture only while its folder keeps its identity and modification time.
//
// ENTRIES. A link or a junction is `unsafe`; anything that is not a regular file or a folder is `not-a-file`; a file with more than
// one link (a hard link may be the same file as one outside the root) is `unsafe`; EACCES/EPERM/EBUSY are `denied`. A file is
// read only when its open descriptor is the version its listing saw — the same identity, size and modification time, and on
// POSIX the same change time — and is unchanged after the read; otherwise it is `unsafe`. Those times are only as fine as the
// volume keeps them, so a rewrite inside one tick of its clock is not seen: this is a witness of ordinary edits, not a
// transactional snapshot. A file named on its own and then listed by a prefix must still be that version, or the prefix fails.
// A folder that cannot be listed fails the requested prefix that covers it, with its kind; so do a name that is not a logical
// path segment (invalid UTF-8 or UTF-16, a backslash, a NUL — a leading U+FEFF is part of a name, kept), two sibling names that
// fold together, a listed entry that cannot be inspected unless the listing shows it as a file or a link (a folder, or an entry
// of no stated type, may hold entries the listing would then not hold), and a folder whose identity or modification time changed
// during its walk (the last is a best-effort witness of a consistent listing, not a proof). The host's own folder
// (RESERVED_SOURCE_FOLDERS) is skipped at the root of every listing.
//
// A named path in or under a folder that cannot be listed answers that folder's kind, never its bytes and never `missing`: with
// no listing, nothing shows the name is the only spelling of its entry (the volume's real path gives a spelling, not that).
//
// On Windows a segment holding ':' (an alternate data stream), one of <>"|?* or a control character, ending in a dot or a space
// (which the volume strips: 'home.tsx.' opens 'home.tsx'), or naming a DOS device, is `unsafe` before anything is opened: a named
// path answers it, and a listed name of that form fails the prefix that lists it.
//
// What is not shown: confinement beneath the root, on any platform (above); a folder on FAT or exFAT has no stable
// file identity Node can read, so identities of 0 are refused rather than trusted; the walk is synchronous, so a large capture
// holds the event loop while it runs.
const fs = require('node:fs');
const nodePath = require('node:path');
const { createHash } = require('node:crypto');
const { MAX_SOURCE_FILES, MAX_SOURCE_BYTES, isSourcePath, takeSourceRequest, takeSourceSnapshot, checkSourceListing } = require('../../../engine/ports/sources.js');

const PROFILES = Object.freeze(['local', 'hosting']);
const SPELLINGS = Object.freeze(['local', 'strict']);
const DEFAULT_MAX_FOLDERS = 10000;
const DEFAULT_MAX_SCAN = MAX_SOURCE_FILES;
// The work bounds are cumulative over a capture and never given back, so that prefixes failing late cannot spend the answer's
// bounds again and again: entries read from folders (walks and looks together), and bytes read from files.
const DEFAULT_MAX_VISITS = 2 * (MAX_SOURCE_FILES + DEFAULT_MAX_FOLDERS);
const DEFAULT_MAX_READ_BYTES = 2 * MAX_SOURCE_BYTES;
const { isWin, winUnsafeSegment, segmentOf, foldPeers, anyFoldCollision, sameIdentity, sameVersion, usableIdentity, fileKind, listingKind } = require('./source-names.js');
const { FILE_FLAGS, FOLDER_FLAGS, probeDescriptors, causeOf, observation } = require('./source-checks.js');
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
// A Windows libuv before 1.47 (Node 20 ships 1.46.0) gives an opendir entry's name through WideCharToMultiByte, which puts U+FFFD
// (EF BF BD) in the place of an unpaired surrogate; from 1.47 the name comes as WTF-8, which segmentOf refuses. There a listed
// U+FFFD may stand for a name that is no string, which the listing cannot tell apart from a real U+FFFD, so it is taken for one:
// its prefix fails, and a name the volume does not hold is never answered for it. Compare src/win/util.c,
// uv__convert_utf16_to_utf8, at https://github.com/libuv/libuv/blob/v1.46.0/src/win/util.c and .../v1.47.0/src/win/util.c
const LOSSY_NAMES = isWin && (([major, minor]) => major === 1 && minor < 47)(process.versions.uv.split('.').map(Number));
const REPLACEMENT = Buffer.from('\ufffd', 'utf8');
const nameOf = (raw) => (LOSSY_NAMES && raw.includes(REPLACEMENT) ? null : segmentOf(raw));

// A charge over one of the capture's bounds, naming it: the capture is refused whole, wherever in it the charge falls.
class OverBound { constructor(bound) { this.bound = bound; } }
// A requested prefix that fails as a whole, with its kind.
class PrefixFailure { constructor(kind) { this.kind = kind; } }
const changed = () => Object.assign(new Error('changed since it was checked'), { code: 'ECHANGED' });

/**
 * @param {object} options
 * @param {string} options.root the granted folder, an absolute path
 * @param {'local' | 'hosting'} [options.profile] 'local' by default; 'hosting' takes strict spellings only, and is then refused
 * @param {'local' | 'strict'} [options.spellings] how a named path spelled otherwise than on disk is answered (see the header)
 * @param {{ maxFiles?: number, maxBytes?: number, maxTotalBytes?: number, maxFolders?: number, maxScan?: number, maxVisits?: number, maxReadBytes?: number }} [options.limits]
 * @param {{ fault?: (op: 'list' | 'enter' | 'inspect' | 'open', logical: string) => string | undefined, between?: (stage: 'listing' | 'looked' | 'listed' | 'open' | 'read', logical: string) => void }} [options.deps]
 *   test seams: `fault` names an errno code the next opendir ('list', of a folder 'pages/' or the root ''), folder entry ('enter',
 *   'pages/'), listed entry's lstat ('inspect', 'pages/home.tsx') or file open ('open') fails with, as if the volume answered it;
 *   `between` runs before a prefix walk lists a folder ('listing', 'pages/'), between a folder's listing and the look at a name in it
 *   ('looked', 'app-spec.json'), between a file's listing and the checks before its
 *   open ('listed'), between those checks and the open itself ('open'), and between its read and the checks after it ('read')
 */
function createNodeSources({ root, profile = 'local', spellings, limits = {}, deps = {} } = {}) {
  if (!PROFILES.includes(profile)) throw new TypeError(`createNodeSources: profile is one of ${PROFILES.join(', ')}`);
  if (typeof root !== 'string' || !nodePath.isAbsolute(root)) throw new TypeError('createNodeSources: root is an absolute folder path');
  const policy = spellings === undefined ? (profile === 'hosting' ? 'strict' : 'local') : spellings;
  if (!SPELLINGS.includes(policy)) throw new TypeError(`createNodeSources: spellings is one of ${SPELLINGS.join(', ')}`);
  if (profile === 'hosting' && policy !== 'strict') throw new TypeError('createNodeSources: the hosting profile answers only strict spellings');
  const bound = (key, fallback) => {
    const value = limits[key] === undefined ? fallback : limits[key];
    if (!Number.isSafeInteger(value) || value < 0) throw new TypeError(`createNodeSources: limits.${key} is a non-negative safe integer`);
    return value;
  };
  const maxFiles = bound('maxFiles', MAX_SOURCE_FILES);
  const maxBytes = bound('maxBytes', MAX_SOURCE_BYTES);
  const maxTotalBytes = bound('maxTotalBytes', MAX_SOURCE_BYTES);
  const maxFolders = bound('maxFolders', DEFAULT_MAX_FOLDERS);
  const maxScan = bound('maxScan', DEFAULT_MAX_SCAN);
  const maxVisits = bound('maxVisits', DEFAULT_MAX_VISITS);
  const maxReadBytes = bound('maxReadBytes', DEFAULT_MAX_READ_BYTES);
  const fault = typeof deps.fault === 'function' ? deps.fault : () => undefined;
  const between = typeof deps.between === 'function' ? deps.between : () => {};

  const real = fs.realpathSync.native(root);
  const anchor = fs.lstatSync(real, { bigint: true });
  if (!anchor.isDirectory() || anchor.isSymbolicLink()) throw new TypeError('createNodeSources: root is a folder');
  if (!usableIdentity(anchor)) throw new TypeError('createNodeSources: the root\'s volume gives no file identity; confinement cannot be checked');
  if (profile === 'hosting') {
    throw new Error('createNodeSources: the hosting profile needs opens shown to stay beneath the root on the host\'s file systems and mounts, which this adapter does not show; refused');
  }
  const confinement = probeDescriptors(real, anchor) ? 'descriptors' : 'checked';
  const viaDescriptors = confinement === 'descriptors';
  const counts = { refused: 0, visited: 0, looked: 0, snapshots: 0 };
  let lastSeen = new Map();

  const injected = (op, logical) => {
    const code = fault(op, logical);
    if (code) throw Object.assign(new Error(`${code} (injected)`), { code });
  };

  // ---- folders -------------------------------------------------------------------------------------------------------------
  // A folder being read: `at` is how its children are reached (a /proc descriptor path, or the full path), `fd` its descriptor
  // ('descriptors'), `chain` the identities from the root down ('checked').
  const childAt = (dir, name) => (viaDescriptors ? `${dir.at}/${name}` : nodePath.join(dir.at, name));
  const lstatChild = (dir, name) => fs.lstatSync(childAt(dir, name), { bigint: true });
  function verifyChain(dir) {
    if (viaDescriptors) return;
    for (const link of dir.chain) {
      const st = fs.lstatSync(link.at, { bigint: true });
      if (!st.isDirectory() || st.isSymbolicLink() || !sameIdentity(st, link)) throw changed();
    }
  }
  function openRoot() {
    let now;
    try { now = fs.realpathSync.native(root); } catch (error) { throw Object.assign(new Error('sources: the granted folder is gone'), { code: 'root-changed', cause: error }); }
    const st = fs.lstatSync(now, { bigint: true });
    if (now !== real || !st.isDirectory() || st.isSymbolicLink() || !sameIdentity(st, anchor)) {
      throw Object.assign(new Error('sources: the granted folder is not the one this adapter was made for; nothing was read'), { code: 'root-changed' });
    }
    if (!viaDescriptors) return { at: real, chain: [{ at: real, dev: anchor.dev, ino: anchor.ino }] };
    const fd = fs.openSync(real, FOLDER_FLAGS);
    if (!sameIdentity(fs.fstatSync(fd, { bigint: true }), anchor)) { fs.closeSync(fd); throw Object.assign(new Error('sources: the granted folder changed'), { code: 'root-changed' }); }
    return { at: `/proc/self/fd/${fd}`, fd };
  }
  // Enter a child folder `name` of `dir` that was lstat-ed as `seen`: it must still be that folder. `folder` is its logical path.
  function enter(dir, name, seen, folder) {
    injected('enter', `${folder}/`);
    if (!viaDescriptors) {
      const at = childAt(dir, name);
      verifyChain(dir);
      const st = fs.lstatSync(at, { bigint: true });
      if (!st.isDirectory() || st.isSymbolicLink() || !sameIdentity(st, seen) || !usableIdentity(st)) throw changed();
      return { at, chain: [...dir.chain, { at, dev: st.dev, ino: st.ino }] };
    }
    const fd = fs.openSync(childAt(dir, name), FOLDER_FLAGS);
    const st = fs.fstatSync(fd, { bigint: true });
    if (!sameIdentity(st, seen) || !usableIdentity(st)) { fs.closeSync(fd); throw changed(); }
    return { at: `/proc/self/fd/${fd}`, fd };
  }
  const leave = (dir) => { if (dir.fd !== undefined) try { fs.closeSync(dir.fd); } catch { /* the read already finished */ } };
  const folderStat = (dir) => (viaDescriptors ? fs.fstatSync(dir.fd, { bigint: true }) : fs.lstatSync(dir.at, { bigint: true }));
  // Read `dir`'s entries one at a time, handing each name (null when it is not a segment) and its entry (whose type is the one
  // the listing gave, which may be unknown) to `each`, which may throw to stop.
  function eachEntry(dir, folder, each) {
    injected('list', folder);
    verifyChain(dir);
    const handle = fs.opendirSync(dir.at, { encoding: 'buffer' });
    try {
      for (let entry = handle.readSync(); entry !== null; entry = handle.readSync()) each(nameOf(entry.name), entry);
    } finally {
      handle.closeSync();
    }
  }

  // ---- one file ------------------------------------------------------------------------------------------------------------
  // Read the regular file `name` in `dir`, listed as `seen`; `logical` is its path in the namespace. → { bytes } | { problem }
  // `spend(size)` is called just before the bytes are read, and may throw to stop the capture; a file refused earlier costs none.
  function readFile(dir, name, seen, logical, spend) {
    between('listed', logical);
    let fd;
    try {
      injected('open', logical);
      verifyChain(dir);
      between('open', logical);
      fd = fs.openSync(childAt(dir, name), FILE_FLAGS);
    } catch (error) {
      return { problem: error.code === 'ECHANGED' ? 'unsafe' : fileKind(error), cause: causeOf(error) };
    }
    let bytes;
    try {
      const first = fs.fstatSync(fd, { bigint: true });
      // The open file must be the version the listing saw: its identity, and its size and both times, so that a rewrite in place
      // at the same size between the listing and the open is refused. A time is only as fine as the volume keeps it (FAT: 2 s), so
      // a rewrite inside one tick of the volume's clock is not seen: this witnesses ordinary edits, it is not a snapshot.
      // A 'hard-link' is one the listing already saw as one (its own link count): a file that gained a name since is a file that
      // changed, which a caller may not take for the hard link it declines to read (host/app-read-download.js).
      if (!first.isFile() || !sameIdentity(first, seen) || !usableIdentity(first) || first.nlink !== 1n || !sameVersion(first, seen)) {
        const stable = first.isFile() && sameIdentity(first, seen) && usableIdentity(first) && sameVersion(first, seen) && seen.nlink === first.nlink;
        return { problem: 'unsafe', cause: stable ? 'hard-link' : 'changed' };
      }
      if (first.size > BigInt(maxBytes)) return { problem: 'too-large', cause: 'too-large' };
      const size = Number(first.size);
      spend(size);
      // One byte more than the size is asked for: a file that grew since its fstat is seen, never cut at the old size.
      const buffer = Buffer.alloc(size + 1);
      let got = 0;
      for (let n = -1; n !== 0 && got < buffer.length;) { n = fs.readSync(fd, buffer, got, buffer.length - got, null); got += n; }
      if (got !== size) return { problem: 'unsafe', cause: 'changed' };
      between('read', logical);
      const after = fs.fstatSync(fd, { bigint: true });
      if (after.size !== first.size || after.mtimeNs !== first.mtimeNs || after.ctimeNs !== first.ctimeNs) return { problem: 'unsafe', cause: 'changed' };
      bytes = new Uint8Array(buffer.subarray(0, size));
    } catch (error) {
      // A read over the bound refuses the whole capture, never this one file: a partial snapshot is no answer.
      if (error instanceof OverBound) throw error;
      return { problem: fileKind(error), cause: causeOf(error) };
    } finally {
      try { fs.closeSync(fd); } catch { /* the bytes were read; a close that fails cannot change them */ }
    }
    if (!viaDescriptors) {
      try {
        verifyChain(dir);
        const again = lstatChild(dir, name);
        // A link here was put in the place of the file the listing saw: the file changed, it was not a link when it was met.
        if (!again.isFile() || again.isSymbolicLink() || !sameIdentity(again, seen)) return { problem: 'unsafe', cause: 'changed' };
      } catch {
        return { problem: 'unsafe', cause: 'changed' };
      }
    }
    return { bytes, identity: { dev: seen.dev, ino: seen.ino, size: seen.size, mtimeNs: seen.mtimeNs, ctimeNs: seen.ctimeNs } };
  }

  // ---- one snapshot --------------------------------------------------------------------------------------------------------
  function capture({ spec, include, prefixes }) {
    lastSeen = new Map(); // a capture refused whole observed nothing it hands over
    const rootDir = openRoot();
    const scans = new Map(); // folder ('' or 'pages/sub') → { names } | { failed } | { over: true } (a name that is no segment)
    const captured = new Map(); // path → { bytes, identity } | { problem }
    const aliasOf = new Map(); // canonical path of a named path matched by the volume, not by name → the path requested
    const namedIdentities = [];
    // `entries` and `bytes` bound the answer, so a failed prefix gives its own back; `folders`, `visits` and `read` bound the
    // work done, and are never given back.
    const count = { entries: 0, bytes: 0, folders: 0, visits: 0, read: 0 };
    const over = () => {
      const bound = count.entries > maxFiles ? 'maxFiles' : count.bytes > maxTotalBytes ? 'maxTotalBytes' : count.folders > maxFolders ? 'maxFolders'
        : count.visits > maxVisits ? 'maxVisits' : count.read > maxReadBytes ? 'maxReadBytes' : null;
      if (bound !== null) throw new OverBound(bound);
    };
    const spend = (size) => { count.read += size; over(); };
    const visit = () => { count.visits += 1; over(); };

    // A bounded look at one folder's names, for a named path or a prefix on its way down. A look is reused only while the folder
    // is the one it saw — the same identity and modification time — so a sibling added since (one that may fold onto a later
    // named path) is seen.
    function scan(dir, folder) {
      let now;
      try { now = folderStat(dir); } catch (error) { return { failed: error }; }
      const kept = scans.get(folder);
      if (kept && kept.stat && sameIdentity(kept.stat, now) && kept.stat.mtimeNs === now.mtimeNs) return kept.result;
      let result;
      count.folders += 1;
      over();
      try {
        const names = [];
        // The type the listing gave each name ('file', 'link', or null when it gave none), kept for the look at the name (readNamed).
        const kinds = new Map();
        eachEntry(dir, folder === '' ? '' : `${folder}/`, (name, entry) => {
          // The entry was read, so it is charged — as looked at, and as a visit — before the look's own bound refuses it.
          counts.looked += 1;
          visit();
          if (names.length >= maxScan) throw new OverBound('maxScan');
          names.push(name);
          kinds.set(name, entry.isSymbolicLink() ? 'link' : entry.isFile() ? 'file' : null);
        });
        result = names.includes(null) ? { over: true } : { names, kinds };
      } catch (error) {
        if (error instanceof OverBound) throw error;
        result = { failed: error };
      }
      scans.set(folder, { stat: now, result });
      return result;
    }
    // Which entry of `dir` a requested segment names, and the type its folder's listing gave it. → { name, st, alias, listed } | { problem }
    function resolve(dir, folder, segment, { prefix = false } = {}) {
      if (isWin && winUnsafeSegment(segment)) return { problem: 'unsafe' };
      const look = scan(dir, folder);
      if (look.over) return { problem: 'unsafe' };
      between('looked', folder === '' ? segment : `${folder}/${segment}`);
      let resolved = null;
      try { resolved = lstatChild(dir, segment); } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') return { problem: fileKind(error), cause: causeOf(error) };
      }
      // The folder cannot be listed, so nothing shows that the segment is the only spelling of its entry (a sibling that folds to
      // it, or that the volume answers for it, cannot be ruled out; the real path gives one spelling, not uniqueness): the named
      // path answers the folder's own kind, and so is never 'missing' either. `unlisted` tells a caller that the folder is the cause.
      if (look.failed) return look.failed.code === 'ECHANGED' ? { problem: 'unsafe', cause: 'changed' } : { problem: listingKind(look.failed), cause: causeOf(look.failed), unlisted: true };
      const { names } = look;
      if (names.includes(segment)) {
        if (foldPeers(names, segment).length) return { problem: 'unsafe' };
        if (!resolved) return { problem: 'unsafe' };
        return { name: segment, st: resolved, alias: false, listed: look.kinds.get(segment) };
      }
      const peers = foldPeers(names, segment);
      if (!resolved) return { problem: peers.length ? 'unsafe' : 'missing' };
      if (policy === 'strict' || prefix) return { problem: 'unsafe' };
      // 'local': the volume answered another spelling. It is used only when it is the identity of exactly one listed entry, and
      // that entry has no fold-equal sibling.
      const matches = [];
      for (const name of [...peers, ...names.filter((n) => !peers.includes(n))]) {
        let st;
        try { st = lstatChild(dir, name); } catch { continue; }
        if (sameIdentity(st, resolved)) matches.push({ name, st });
        if (matches.length > 1) break;
      }
      if (matches.length !== 1 || foldPeers(names, matches[0].name).length) return { problem: 'unsafe' };
      return { name: matches[0].name, st: matches[0].st, alias: true, listed: look.kinds.get(matches[0].name) };
    }

    // A named path, resolved segment by segment from the root, then read. `charge(size)` is called before the read.
    function readNamed(path) {
      const segments = path.split('/');
      const opened = [];
      let dir = rootDir;
      let folder = '';
      const canonical = [];
      let alias = false;
      try {
        for (let i = 0; i < segments.length; i += 1) {
          const step = resolve(dir, folder, segments[i]);
          if (step.problem) return { entry: { problem: step.problem, cause: step.cause || (step.problem === 'missing' ? 'missing' : 'name'), unlisted: step.unlisted } };
          alias = alias || step.alias;
          canonical.push(step.name);
          if (i === 0 && !isSourcePath(step.name)) return { entry: { problem: 'unsafe' } };
          const { st } = step;
          if (i < segments.length - 1) {
            if (st.isSymbolicLink()) return { entry: { problem: 'unsafe' } };
            if (!st.isDirectory()) return { entry: { problem: 'missing' } };
            try { dir = enter(dir, step.name, st, [...canonical].join('/')); } catch (error) { return { entry: { problem: error.code === 'ECHANGED' ? 'unsafe' : listingKind(error) } }; }
            opened.push(dir);
            folder = canonical.join('/');
            continue;
          }
          // A problem keeps the name's own lstat (seen), so this host can later tell whether the entry is still the one captured.
          const at = (problem, cause) => ({ entry: { problem, cause, seen: st } });
          // The listing was the first look at the entry, and this lstat the second: a regular file there that is a link here (or the
          // other way round) was replaced between the two. It changed; it is not the link a caller may decline to read, nor a file
          // the listing saw. A listing that gave no type has nothing to compare.
          if (step.listed && step.listed !== (st.isSymbolicLink() ? 'link' : st.isFile() ? 'file' : 'other')) return at('unsafe', 'changed');
          if (st.isSymbolicLink()) return at('unsafe', 'link');
          if (!st.isFile()) return at('not-a-file', 'not-a-file');
          if (!usableIdentity(st)) return at('unsafe', 'no-identity');
          if (st.size > BigInt(maxBytes)) return at('too-large', 'too-large');
          if (namedIdentities.some((other) => sameIdentity(other, st))) return at('unsafe', 'name');
          const size = Number(st.size);
          count.bytes += size;
          over();
          const entry = readFile(dir, step.name, st, path, spend);
          if (!entry.bytes) count.bytes -= size;
          else namedIdentities.push(st);
          return { entry: entry.bytes ? entry : { ...entry, seen: st }, canonical: canonical.join('/'), alias };
        }
        return { entry: { problem: 'missing' } };
      } finally {
        for (const opened1 of opened.reverse()) leave(opened1);
      }
    }

    // Every file under the requested prefix, or the prefix's failure.
    function listPrefix(prefix) {
      const opened = [];
      let dir = rootDir;
      const folder = prefix === '' ? '' : prefix.slice(0, -1);
      try {
        const segments = folder === '' ? [] : folder.split('/');
        let walked = '';
        for (const segment of segments) {
          const step = resolve(dir, walked, segment, { prefix: true });
          if (step.problem === 'missing') return { paths: [] };
          if (step.problem) return { problem: step.problem };
          if (step.st.isSymbolicLink()) return { problem: 'unsafe' };
          if (!step.st.isDirectory()) return { problem: 'not-a-file' };
          try { dir = enter(dir, segment, step.st, walked === '' ? segment : `${walked}/${segment}`); } catch (error) { return { problem: error.code === 'ECHANGED' ? 'unsafe' : listingKind(error) }; }
          opened.push(dir);
          walked = walked === '' ? segment : `${walked}/${segment}`;
        }
        const found = [];
        count.folders += 1;
        over();
        walk(dir, folder, found);
        return { paths: found };
      } catch (error) {
        if (error instanceof PrefixFailure) return { problem: error.kind };
        throw error;
      } finally {
        for (const opened1 of opened.reverse()) leave(opened1);
      }
    }
    function walk(dir, folder, found) {
      let before;
      try { before = folderStat(dir); } catch (error) { throw new PrefixFailure(listingKind(error)); }
      const names = [];
      const files = [];
      const folders = [];
      try {
        between('listing', folder === '' ? '' : `${folder}/`);
      eachEntry(dir, folder === '' ? '' : `${folder}/`, (name, entry) => {
          counts.visited += 1;
          visit();
          if (name === null) throw new PrefixFailure('unsafe');
          // A name the Windows volume answers for another entry (a trailing dot or space is stripped: 'home.tsx.' opens
          // 'home.tsx'), or for none, cannot be opened as itself, so the listing cannot be read as it shows.
          if (isWin && winUnsafeSegment(name)) throw new PrefixFailure('unsafe');
          // The host's own folder is outside every namespace: skipped, not listed, at the root.
          if (folder === '' && !isSourcePath(name)) return;
          names.push(name);
          const path = folder === '' ? name : `${folder}/${name}`;
          let st;
          try { injected('inspect', path); st = lstatChild(dir, name); } catch (error) {
            const kind = error.code === 'ENOENT' ? 'unsafe' : fileKind(error);
            // An entry the listing shows as a file or a link has no descendants: it is a path problem. One it shows as a folder,
            // or with no type (some volumes give none), may hold entries this listing would then not hold: the prefix fails.
            if (!entry.isFile() && !entry.isSymbolicLink()) throw new PrefixFailure(kind);
            charge(path, 0);
            files.push({ path, problem: kind });
            return;
          }
          if (st.isDirectory() && !st.isSymbolicLink()) {
            count.folders += 1;
            over();
            folders.push({ name, st });
            return;
          }
          if (st.isSymbolicLink()) { charge(path, 0); files.push({ path, problem: 'unsafe' }); return; }
          if (!st.isFile()) { charge(path, 0); files.push({ path, problem: 'not-a-file' }); return; }
          if (st.size > BigInt(maxBytes)) { charge(path, 0); files.push({ path, problem: 'too-large' }); return; }
          charge(path, Number(st.size));
          files.push({ path, name, st });
        });
      } catch (error) {
        if (error instanceof OverBound || error instanceof PrefixFailure) throw error;
        throw new PrefixFailure(error.code === 'ECHANGED' ? 'unsafe' : listingKind(error));
      }
      if (anyFoldCollision(names)) throw new PrefixFailure('unsafe');
      const byName = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
      for (const file of files.sort(byName)) {
        if (file.problem) {
          // Named first: a named answer that is a problem stands; one that was read is no longer what the listing shows.
          if (captured.has(file.path)) {
            const named = captured.get(file.path);
            if (named.bytes) throw new PrefixFailure('unsafe');
            found.push({ path: file.path, entry: named, named: true });
            continue;
          }
          found.push({ path: file.path, entry: { problem: file.problem } });
          continue;
        }
        if (captured.has(file.path)) {
          // Named first and read then: the same entry, or the listing no longer shows what was named.
          const named = captured.get(file.path);
          if (named.identity && !(sameIdentity(named.identity, file.st) && sameVersion(named.identity, file.st))) throw new PrefixFailure('unsafe');
          found.push({ path: file.path, entry: named, named: true });
          continue;
        }
        const entry = readFile(dir, file.name, file.st, file.path, spend);
        if (!entry.bytes) count.bytes -= Number(file.st.size);
        found.push({ path: file.path, entry });
      }
      for (const sub of folders.sort((a, b) => (a.name < b.name ? -1 : 1))) {
        let child;
        try { child = enter(dir, sub.name, sub.st, folder === '' ? sub.name : `${folder}/${sub.name}`); } catch (error) { throw new PrefixFailure(error.code === 'ECHANGED' ? 'unsafe' : listingKind(error)); }
        try { walk(child, folder === '' ? sub.name : `${folder}/${sub.name}`, found); } finally { leave(child); }
      }
      let after;
      try { after = folderStat(dir); } catch (error) { throw new PrefixFailure(listingKind(error)); }
      if (!sameIdentity(after, before) || after.mtimeNs !== before.mtimeNs) throw new PrefixFailure('unsafe');
    }
    // Charge one listed entry as it is visited; an entry a named path already captured was charged then.
    function charge(path, size) {
      if (captured.has(path)) return;
      count.entries += 1;
      count.bytes += size;
      over();
    }

    const failed = [];
    try {
      const named = spec === undefined ? include : [spec, ...include];
      for (const path of named) {
        // Charged before it is looked up, so a named path over the count bound is never opened.
        count.entries += 1;
        over();
        const { entry, canonical, alias } = readNamed(path);
        captured.set(path, entry);
        if (alias && entry.bytes) aliasOf.set(canonical, path);
      }
      for (const prefix of prefixes) {
        const saved = { entries: count.entries, bytes: count.bytes };
        const listing = listPrefix(prefix);
        let problem = listing.problem;
        if (!problem) {
          // One path set: a listed path that folds onto a named path spelled another way would put one name in the capture twice.
          const listed = listing.paths.filter(({ named }) => !named).map(({ path }) => path);
          if (checkSourceListing({ paths: [...captured.keys(), ...listed] }, { maxPaths: Number.MAX_SAFE_INTEGER }).length) problem = 'unsafe';
          for (const path of listed) {
            const requested = aliasOf.get(path);
            if (requested !== undefined) captured.set(requested, { problem: 'unsafe', cause: 'name' });
          }
        }
        if (problem) {
          Object.assign(count, saved);
          count.entries += 1;
          over();
          failed.push({ prefix, kind: problem });
          continue;
        }
        for (const { path, entry } of listing.paths) captured.set(path, entry);
      }
    } catch (error) {
      if (!(error instanceof OverBound)) throw error;
      throw Object.assign(new Error(`sources: the capture is over this host's bound ${error.bound}; nothing was handed over`), { code: 'too-large', bound: error.bound });
    } finally {
      leave(rootDir);
    }
    const files = [];
    const problems = [];
    const seenNow = new Map();
    for (const [path, entry] of [...captured].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      if (entry.bytes) files.push({ path, bytes: new Uint8Array(entry.bytes), sha256: sha256(entry.bytes) });
      else problems.push({ path, kind: entry.problem });
      seenNow.set(path, observation(entry));
    }
    lastSeen = seenNow;
    const answer = { kind: 'files', files, problems: [...problems, ...failed] };
    // Fail closed: an answer the contract would refuse (two spellings of one name the checks above missed) is never handed over.
    if (takeSourceSnapshot(answer, { form: 'files', maxFiles, maxBytes: maxTotalBytes }).problems.length) {
      throw Object.assign(new Error('sources: the capture is not one canonical path set; nothing was handed over'), { code: 'unsafe' });
    }
    return answer;
  }

  async function snapshot(request) {
    const taken = takeSourceRequest(request);
    if (taken.problems.length) {
      counts.refused += 1;
      throw new TypeError('sources.snapshot: { spec?, include: [logical path], prefixes: [folder/ or the root \'\'] }, one spelling per name, folders disjoint, none reserved');
    }
    counts.snapshots += 1;
    return capture(taken.value);
  }

  return Object.freeze({
    port: Object.freeze({ form: 'files', snapshot }),
    description: Object.freeze({ confinement, spellings: policy, hosting: false }),
    // What the last snapshot met at a named path, for this host's own diagnostics and its later is-it-still-the-same check: the
    // kind and why (source-checks.js), and the identity of the entry it met. Undefined for a path it was not asked for.
    observed: (path) => lastSeen.get(path),
    // `refused` requests refused as misuse, `visited` folder entries read by prefix walks, `looked` folder entries read by the
    // bounded looks on a named path's or a prefix's way, `snapshots` taken.
    state: () => Object.freeze({ ...counts }),
  });
}

module.exports = { createNodeSources };
