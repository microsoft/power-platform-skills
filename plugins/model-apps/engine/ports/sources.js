'use strict';
// The `sources` port: the maker's files, when the input names a folder (a logical key, never a host path). Hosted inline input
// needs no such port at all.
//
// snapshot({ spec?, include, prefixes }) resolves one of two forms; the port DECLARES which in `form`:
//   'files'   { kind: 'files', files: [{ path, bytes, sha256 }], problems: [{ path, kind } | { prefix, kind }] } - the host
//             captured a bounded, authorized namespace up front; a { prefix, kind } problem is a folder it could not list;
//   'handle'  { kind: 'handle', read(path), list(prefix), release() } - a bounded, immutable snapshot the engine reads from:
//             read(path) -> { bytes } (owned bytes) | { problem: kind };
//             list(prefix) -> { paths: [...] } (the complete listing) | { problem: kind } - a listing is complete or it fails;
//             release() - called on every exit.
// Either way the engine discovers what the spec references inside THAT namespace and never falls back to the live folder.
//
// The request: `spec` and every `include` are logical paths; a prefix names a folder and is written with its trailing '/'
// ('pages/'), so it never reaches a sibling that shares its spelling ('pages-old/'). A request that is not canonical is a caller
// error. The namespace is the spec, the includes and everything under the prefixes - nothing else: through a handle, a read or a
// listing outside it is 'denied' (never 'missing', which would claim the path is absent), and inside a listed folder an absent
// path is 'missing'.
//
// No evidence is lost. An entry the host cannot read is reported with its problem, in a listing as in the files form; a folder
// the host cannot enumerate fails its whole prefix - { prefix, kind } in the files form, list(prefix) -> { problem } through a
// handle - and never answers with the rest of the folder. That holds for a folder ANYWHERE under a requested prefix: a host that
// cannot list 'nested/' cannot list the root completely either, so a failed descendant fails the covering requested prefix (with
// the descendant's kind), never just itself beside a "complete" rest. A failure is therefore reported for a requested prefix,
// once, and failed folders are disjoint as requested ones are. An include (or the spec) is read on its own and keeps its own
// evidence when a folder around it could not be listed: its bytes, or - from a host that can show a name is the only spelling of
// its entry only by listing its folder (a disk that may fold names) - the kind of the folder it is in or under that failed. A capture over the host's count or total-byte bound is refused whole
// (snapshot rejects); one entry over the per-file bound is 'too-large', never truncated.
// Paths are logical POSIX paths ('pages/home.tsx': '/'-separated, relative, no '.', '..' or empty segment); two that differ only
// in letter case, or name the same file another way, are reported by the host as `unsafe`, and the engine refuses them too. A
// problem's `kind` is one of SOURCE_PROBLEM_KINDS.
//
// What only the host can do: confine every open to the real root it was given - a link, a junction, or an entry that changed
// since it was listed is refused - and fail closed where it cannot establish confinement or completeness. The engine's lexical
// path check is not that. What the engine does with the answer: checks completeness and unique canonical paths, recomputes every
// hash over its own copy, compares the manifest with an approval when there is one, and never reopens a path it has checked.
//
// The spec is part of the capture in both forms: when the request names `spec`, the files form holds it (or a problem for it),
// and the handle form answers it from the same snapshot as every other path.
//
// One canonical PATH SET, the same rules engine/support/logical-path.js applies to a folder's names: two paths collide when they
// are equal once composed (Unicode NFC) and folded by case either way (toLowerCase or toUpperCase, never a locale form); a path
// collides with a folder another path is in ('a' beside 'a/b'); and one folder spelled two ways ('Pages/a' beside 'pages/b') is
// a collision too, because a case-insensitive disk keeps one of them. A collision is DUPLICATE at the later path's index, in a
// snapshot (files, then problems) and in a listing alike. The check is linear in the total length of the paths.
//
// THE CAPTURE ROOT. A folder spec grants the folder it lies in: everything under it, the spec's siblings included, whether or not
// the spec references them yet. That grant is written as the empty prefix '' - the root of the namespace - so a capture made with
// prefixes: [''] holds a sibling the spec has only now come to reference, and the engine never needs a second capture to see it.
// The host's own folder inside the root (RESERVED_SOURCE_FOLDERS, matched on the first segment folded by case: today the
// workspace folder holding the apply snapshot and the managed binding manifest) is outside every namespace: a host leaves it out
// of every listing and answers a read of it 'denied', and a path or prefix inside it is a problem wherever it appears.
//
// A REQUEST is taken once (takeSourceRequest) and only the taken copy is used: `spec` and the includes form one canonical path
// set; the prefixes are canonical and pairwise disjoint - one inside another, the root beside any folder, or one folder spelled
// two ways, is refused, since an entry under both would be answered twice.
//
// Bounds. One count bound covers EVERY entry a capture answers for - its files, its path problems and its failed folders
// together - so a host cannot hide an unread folder behind a list of problems; a host counts while it enumerates and refuses the
// whole capture the moment it is over (it never returns the part it had). The bound limits the host's WORK as well as its
// answer: it stops visiting entries once the count or byte bound is passed, and does not read, collect or sort a whole tree
// first to find that out. Bytes are bounded per snapshot and per read, a listing
// by its path count (TOO_MANY). The defaults are this implementation's limits; a caller passes tighter ones as trusted options,
// validated apart from the value (a wrong one throws TypeError).
//
// What is judged is what is copied. Taking the files form runs in three steps: every entry's own descriptors are read first (the
// only step in which host code - a getter, a Proxy trap - can run); then one fixed view is taken of each entry's bytes and the
// byte bound is judged on those views; then exactly those views are copied, with no host code in between. A buffer resized or
// detached by a later entry's read is therefore seen as it is copied: a detached one is a problem, a grown one is counted at its
// copied length. Shared memory another thread can write is copied like any other; the copy is what the engine keeps and hashes.

const {
  PORT_PROBLEMS, problem, portObject, takeMethod, declared, ownData, ownArray, plainPrototype, readableBytes, isText, isSha256Hex,
  taking, takingPort, trusted, attempt,
} = require('./shape.js');
const { isBytes, bytesView, ownedCopy } = require('../support/bytes.js');

/**
 * @typedef {'missing' | 'denied' | 'unsafe' | 'too-large' | 'not-a-file'} SourceProblemKind
 * @typedef {{ snapshot(request: SourceRequest): Promise<SourceSnapshot>, form: 'files' | 'handle' }} SourcesPort
 * @typedef {{ kind: 'files', files: ReadonlyArray<{ path: string, bytes: Uint8Array, sha256: string }>,
 *   problems: ReadonlyArray<{ path: string, kind: SourceProblemKind } | { prefix: string, kind: SourceProblemKind }> }} SourceFiles
 * @typedef {{ kind: 'handle', read(path: string): Promise<SourceRead>, list(prefix: string): Promise<SourceListing>,
 *   release(): Promise<void> | void }} SourceHandle
 * @typedef {SourceFiles | SourceHandle} SourceSnapshot
 * @typedef {{ bytes: Uint8Array } | { problem: SourceProblemKind }} SourceRead
 * @typedef {{ paths: ReadonlyArray<string> } | { problem: SourceProblemKind }} SourceListing
 *
 * @typedef {{ spec?: string, include: ReadonlyArray<string>, prefixes: ReadonlyArray<string> }} SourceRequest
 *
 * This implementation's limits: MAX_SOURCE_FILES entries (files, path problems and failed folders together) in a snapshot and
 * names in a request, MAX_SOURCE_PREFIXES folders in a request, MAX_SOURCE_BYTES bytes in a snapshot or one read,
 * MAX_SOURCE_PATHS paths in a listing.
 */

const SOURCE_FORMS = Object.freeze(['files', 'handle']);
const SOURCE_PROBLEM_KINDS = Object.freeze(['missing', 'denied', 'unsafe', 'too-large', 'not-a-file']);
const MAX_SOURCE_FILES = 10000;
const MAX_SOURCE_BYTES = 64 * 1024 * 1024;
const MAX_SOURCE_PATHS = 10000;
const MAX_SOURCE_PREFIXES = 256;
const RESERVED_SOURCE_FOLDERS = Object.freeze(['.maker-workspace/']);

/**
 * Whether `path` is a canonical logical path: '/'-separated, relative, every segment non-empty and neither '.' nor '..', no
 * backslash and no NUL. A lexical test only - it says nothing about what the path names on a disk.
 * @param {unknown} path
 * @returns {boolean}
 */
function isLogicalPath(path) {
  if (typeof path !== 'string' || path.length === 0 || path.includes('\\') || path.includes('\0')) return false;
  const segments = path.split('/');
  for (const segment of segments) if (segment === '' || segment === '.' || segment === '..') return false;
  return true;
}

/**
 * Report the paths that collide in one canonical path set (see the header). `paths[i]` is either a string or null (an entry
 * already refused); a collision is DUPLICATE `${at}[i]` for the later path, once per path.
 */
function checkPathSet(paths, at, problems) {
  const byFold = new Map();
  for (let i = 0; i < paths.length; i += 1) {
    const path = paths[i];
    if (!isLogicalPath(path)) continue;
    const composed = attempt(() => path.normalize('NFC'));
    if (!composed.ok) continue;
    const segments = path.split('/');
    const composedSegments = composed.value.split('/');
    let spelled = '';
    let folded = '';
    let collides = false;
    for (let s = 0; s < segments.length && !collides; s += 1) {
      spelled = s === 0 ? segments[0] : `${spelled}/${segments[s]}`;
      folded = s === 0 ? composedSegments[0] : `${folded}/${composedSegments[s]}`;
      const kind = s === segments.length - 1 ? 'file' : 'folder';
      for (const key of [`l:${folded.toLowerCase()}`, `u:${folded.toUpperCase()}`]) {
        const seen = byFold.get(key);
        if (seen === undefined) byFold.set(key, { spelled, kind });
        else if (seen.kind !== kind || kind === 'file' || seen.spelled !== spelled) collides = true;
      }
    }
    if (collides) problems.push(problem(PORT_PROBLEMS.DUPLICATE, `${at}[${i}]`));
  }
}

/**
 * Whether `prefix` names a folder in the request's form: a logical path followed by one '/' ('pages/', 'a/b/').
 * @param {unknown} prefix
 * @returns {boolean}
 */
function isLogicalPrefix(prefix) {
  return typeof prefix === 'string' && prefix.endsWith('/') && isLogicalPath(prefix.slice(0, -1));
}

// Whether a canonical path or folder lies in one of the host's reserved folders: its first segment, composed and folded by case
// either way, is one of theirs. A first segment that cannot be composed is treated as reserved: it is refused, not guessed at.
function inReservedFolder(path) {
  const first = attempt(() => path.split('/')[0].normalize('NFC'));
  if (!first.ok) return true;
  return RESERVED_SOURCE_FOLDERS.some((folder) => {
    const name = folder.slice(0, -1);
    return first.value.toLowerCase() === name.toLowerCase() || first.value.toUpperCase() === name.toUpperCase();
  });
}

/**
 * Whether `path` may name an entry of a capture: a canonical logical path outside the host's reserved folders.
 * @param {unknown} path
 * @returns {boolean}
 */
function isSourcePath(path) {
  return isLogicalPath(path) && !inReservedFolder(path);
}

/**
 * Whether `prefix` may name a folder of a capture: the root '' or a folder ('pages/') outside the host's reserved folders.
 * @param {unknown} prefix
 * @returns {boolean}
 */
function isSourcePrefix(prefix) {
  return prefix === '' || (isLogicalPrefix(prefix) && !inReservedFolder(prefix));
}

// Two prefixes overlap when one, composed and folded by case either way, begins the other: the root begins every folder, and
// 'pages/' begins 'pages/sub/' and 'PAGES/' alike, while 'pages/' never begins 'pages-old/'.
function prefixFolds(prefix) {
  const composed = attempt(() => prefix.normalize('NFC'));
  return composed.ok ? [composed.value.toLowerCase(), composed.value.toUpperCase()] : null;
}
const overlaps = (a, b) => a.some((fold, i) => fold.startsWith(b[i]) || b[i].startsWith(fold));

/**
 * Take a `snapshot()` request: `spec` and the includes as one canonical path set, the prefixes canonical and pairwise disjoint,
 * nothing in a reserved folder, the counts bounded; the answer is a frozen copy, so what was checked is what is asked for.
 * @param {unknown} value
 * @returns {Readonly<{ problems: ReadonlyArray<object>, value: Readonly<SourceRequest> | null }>}
 */
function takeSourceRequest(value) {
  return taking('request', (problems) => {
    const fields = ownData(value, 'request', problems, { allowed: ['spec', 'include', 'prefixes'], required: ['include', 'prefixes'] });
    if (!fields) return null;
    const hasSpec = 'spec' in fields;
    if (hasSpec && !isSourcePath(fields.spec)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'request.spec'));
    const include = 'include' in fields ? ownArray(fields.include, 'request.include', problems, { max: MAX_SOURCE_FILES }) : null;
    if (include) {
      include.forEach((path, i) => { if (!isSourcePath(path)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, `request.include[${i}]`)); });
      checkPathSet(hasSpec ? [fields.spec, ...include] : include, 'request.paths', problems);
    }
    const prefixes = 'prefixes' in fields ? ownArray(fields.prefixes, 'request.prefixes', problems, { max: MAX_SOURCE_PREFIXES }) : null;
    if (prefixes) {
      const seen = [];
      prefixes.forEach((prefix, i) => {
        if (!isSourcePrefix(prefix)) { problems.push(problem(PORT_PROBLEMS.BAD_VALUE, `request.prefixes[${i}]`)); return; }
        const folds = prefixFolds(prefix);
        if (!folds) { problems.push(problem(PORT_PROBLEMS.BAD_VALUE, `request.prefixes[${i}]`)); return; }
        if (seen.some((other) => overlaps(folds, other))) problems.push(problem(PORT_PROBLEMS.DUPLICATE, `request.prefixes[${i}]`));
        seen.push(folds);
      });
    }
    if (problems.length) return null;
    return Object.freeze({
      ...(hasSpec ? { spec: fields.spec } : {}),
      include: Object.freeze([...include]),
      prefixes: Object.freeze([...prefixes]),
    });
  });
}

/** Check a `snapshot()` request. */
const checkSourceRequest = (value) => takeSourceRequest(value).problems;

function boundOption(options, key, fallback, what) {
  const value = options[key] === undefined ? fallback : options[key];
  trusted(Number.isSafeInteger(value) && value >= 0, `${what}: options.${key} is a non-negative safe integer`);
  return value;
}

/**
 * Take a `sources` port: `snapshot` read once and bound, and the declared form. Calls nothing.
 * @returns {Readonly<{ problems: ReadonlyArray<object>, port: Readonly<SourcesPort> | null }>}
 */
function takeSources(port) {
  return takingPort('sources', (problems) => {
    if (!portObject(port, 'sources', problems)) return null;
    const snapshot = takeMethod(port, 'snapshot', 'sources', problems);
    const form = declared(port, 'form', 'sources', problems, SOURCE_FORMS);
    return Object.freeze({ snapshot, form });
  });
}

/** Check a `sources` port's shape. */
const checkSources = (port) => takeSources(port).problems;

// A problem names either one path or one prefix (a folder the host could not list), never both.
function readProblemEntry(value, at, problems) {
  const fields = ownData(value, at, problems, { allowed: ['path', 'prefix', 'kind'], required: ['kind'] });
  if (!fields) return null;
  const names = ['path', 'prefix'].filter((key) => key in fields);
  if (names.length !== 1) { problems.push(problem(names.length ? PORT_PROBLEMS.BAD_VALUE : PORT_PROBLEMS.MISSING, at)); return null; }
  if ('path' in fields && !isSourcePath(fields.path)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, `${at}.path`));
  if ('prefix' in fields && !isSourcePrefix(fields.prefix)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, `${at}.prefix`));
  if ('kind' in fields && !SOURCE_PROBLEM_KINDS.includes(fields.kind)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, `${at}.kind`));
  return fields;
}

/**
 * Take what `snapshot()` resolved with. The files form is copied (every byte, into frozen entries) only once its count and byte
 * bounds hold; the handle form's three methods are each read once and bound to the handle.
 * @param {unknown} value
 * @param {{ form?: 'files' | 'handle', maxFiles?: number, maxBytes?: number }} [options] TRUSTED: the port's declared form (the
 *   other form is then a problem too) and tighter bounds
 * @returns {Readonly<{ problems: ReadonlyArray<object>, value: Readonly<SourceSnapshot> | null }>}
 */
function takeSourceSnapshot(value, options = {}) {
  const { form } = options;
  trusted(form === undefined || SOURCE_FORMS.includes(form), "takeSourceSnapshot: options.form is 'files' or 'handle'");
  const maxFiles = boundOption(options, 'maxFiles', MAX_SOURCE_FILES, 'takeSourceSnapshot');
  const maxBytes = boundOption(options, 'maxBytes', MAX_SOURCE_BYTES, 'takeSourceSnapshot');
  return taking('snapshot', (problems) => {
    // Read once, by own descriptors, with the keys of both forms allowed; the form then decides which of them belong. A handle may
    // be a class instance whose methods live on its prototype: a method that is not an OWN property is read there, once - and an
    // own one that was refused (an accessor) is never read again through that fallback.
    const own = new Set();
    const fields = ownData(value, 'snapshot', problems, { allowed: ['kind', 'files', 'problems', 'read', 'list', 'release'], required: ['kind'], instance: true, seen: own });
    if (!fields || !('kind' in fields)) return null;
    if (!SOURCE_FORMS.includes(fields.kind)) { problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'snapshot.kind')); return null; }
    if (form !== undefined && fields.kind !== form) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'snapshot.kind'));
    if (fields.kind === 'handle') {
      for (const key of ['files', 'problems']) if (key in fields) problems.push(problem(PORT_PROBLEMS.UNKNOWN_PROPERTY, `snapshot.${key}`));
      const handle = { kind: 'handle' };
      for (const name of ['read', 'list', 'release']) {
        if (name in fields) {
          if (typeof fields[name] !== 'function') problems.push(problem(PORT_PROBLEMS.NOT_A_FUNCTION, `snapshot.${name}`));
          else handle[name] = (...args) => Reflect.apply(fields[name], value, args);
        } else if (!own.has(name)) handle[name] = takeMethod(value, name, 'snapshot', problems);
      }
      return Object.freeze(handle);
    }
    // The files form is plain data, like every other result.
    const plain = plainPrototype(value);
    if (plain !== true) { problems.push(problem(plain === null ? PORT_PROBLEMS.UNREADABLE : PORT_PROBLEMS.NOT_AN_OBJECT, 'snapshot')); return null; }
    for (const key of ['read', 'list', 'release']) if (key in fields || own.has(key)) problems.push(problem(PORT_PROBLEMS.UNKNOWN_PROPERTY, `snapshot.${key}`));
    for (const key of ['files', 'problems']) if (!(key in fields)) problems.push(problem(PORT_PROBLEMS.MISSING, `snapshot.${key}`));
    // Step one: every entry's own descriptors, files then problems. Host code can run here and nowhere after.
    const paths = [];
    const files = 'files' in fields ? ownArray(fields.files, 'snapshot.files', problems, { max: maxFiles }) : null;
    const checked = [];
    if (files) {
      files.forEach((entry, i) => {
        const at = `snapshot.files[${i}]`;
        const file = ownData(entry, at, problems, { allowed: ['path', 'bytes', 'sha256'], required: ['path', 'bytes', 'sha256'] });
        if (!file) { paths.push(null); return; }
        if ('path' in file && !isSourcePath(file.path)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, `${at}.path`));
        // Only the type here (an intrinsic test, no host code); the bytes themselves are viewed in step two.
        const typed = 'bytes' in file && isBytes(file.bytes);
        if ('bytes' in file && !typed) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, `${at}.bytes`));
        if ('sha256' in file && !isSha256Hex(file.sha256)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, `${at}.sha256`));
        paths.push(isText(file.path) ? file.path : null);
        checked.push({ file, at, typed });
      });
    }
    const reported = 'problems' in fields ? ownArray(fields.problems, 'snapshot.problems', problems, { max: maxFiles }) : null;
    const entries = [];
    const failedFolders = [];
    let prefixAt = 0;
    if (reported) {
      reported.forEach((entry, i) => {
        const fieldsOf = readProblemEntry(entry, `snapshot.problems[${i}]`, problems);
        if (fieldsOf && 'prefix' in fieldsOf) {
          // One failure per folder, and failed folders disjoint as requested prefixes are: two spellings of one prefix (folded as
          // path names are), the root twice, or a folder inside another failed one, are one failure reported twice - a failure
          // inside a failed folder is already that folder's failure.
          const at = prefixAt;
          prefixAt += 1;
          if (fieldsOf.prefix === '' || isLogicalPrefix(fieldsOf.prefix)) {
            const composed = attempt(() => fieldsOf.prefix.normalize('NFC'));
            if (composed.ok) {
              const folds = [composed.value.toLowerCase(), composed.value.toUpperCase()];
              const overlaps = (other) => folds.some((fold, k) => fold.startsWith(other[k]) || other[k].startsWith(fold));
              if (failedFolders.some(overlaps)) problems.push(problem(PORT_PROBLEMS.DUPLICATE, `snapshot.prefixes[${at}]`));
              // A failure is reported for a requested prefix, so there are never more than a request has prefixes (which also
              // keeps this pairwise check small).
              if (failedFolders.length === MAX_SOURCE_PREFIXES) problems.push(problem(PORT_PROBLEMS.TOO_MANY, 'snapshot.prefixes'));
              failedFolders.push(folds);
            }
          }
          entries.push(Object.freeze({ prefix: fieldsOf.prefix, kind: fieldsOf.kind }));
          return;
        }
        paths.push(fieldsOf && isText(fieldsOf.path) ? fieldsOf.path : null);
        if (fieldsOf) entries.push(Object.freeze({ path: fieldsOf.path, kind: fieldsOf.kind }));
      });
    }
    if (files && reported && files.length + reported.length > maxFiles) problems.push(problem(PORT_PROBLEMS.TOO_MANY, 'snapshot.entries'));
    // Step two: one fixed view of each entry's bytes, read through intrinsic getters only, and the byte bound judged on those.
    const views = [];
    let total = 0;
    for (const { file, at, typed } of checked) {
      if (!typed) continue;
      const view = readableBytes(file.bytes) ? attempt(() => bytesView(file.bytes)) : { ok: false };
      if (!view.ok) { problems.push(problem(PORT_PROBLEMS.BAD_VALUE, `${at}.bytes`)); continue; }
      views.push(view.value.view);
      total += view.value.length;
    }
    if (total > maxBytes) problems.push(problem(PORT_PROBLEMS.TOO_MANY, 'snapshot.bytes'));
    // One path is one entry: a file and a problem for the same path, or two spellings of one path, are an ambiguous namespace.
    checkPathSet(paths, 'snapshot.paths', problems);
    if (problems.length) return null;
    // Step three: exactly the views that were counted are copied.
    return Object.freeze({
      kind: 'files',
      files: Object.freeze(checked.map(({ file }, i) => Object.freeze({ path: file.path, bytes: ownedCopy(views[i]), sha256: file.sha256 }))),
      problems: Object.freeze(entries),
    });
  });
}

/** Check what `snapshot()` resolved with. */
const checkSourceSnapshot = (value, options) => takeSourceSnapshot(value, options).problems;

/**
 * Take what a handle's `read(path)` resolved with: { bytes } (copied, once within the bound) or { problem }.
 * @param {unknown} value
 * @param {{ maxBytes?: number }} [options] TRUSTED
 * @returns {Readonly<{ problems: ReadonlyArray<object>, value: Readonly<SourceRead> | null }>}
 */
function takeSourceRead(value, options = {}) {
  const maxBytes = boundOption(options, 'maxBytes', MAX_SOURCE_BYTES, 'takeSourceRead');
  return taking('read', (problems) => {
    const fields = ownData(value, 'read', problems, { allowed: ['bytes', 'problem'] });
    if (!fields) return null;
    const has = ['bytes', 'problem'].filter((key) => key in fields);
    if (has.length !== 1) { problems.push(problem(has.length ? PORT_PROBLEMS.BAD_VALUE : PORT_PROBLEMS.MISSING, 'read')); return null; }
    if (has[0] === 'problem') {
      if (!SOURCE_PROBLEM_KINDS.includes(fields.problem)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'read.problem'));
      return Object.freeze({ problem: fields.problem });
    }
    // One fixed view, judged and then copied with nothing in between.
    const view = readableBytes(fields.bytes) ? attempt(() => bytesView(fields.bytes)) : { ok: false };
    if (!view.ok) { problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'read.bytes')); return null; }
    if (view.value.length > maxBytes) { problems.push(problem(PORT_PROBLEMS.TOO_MANY, 'read.bytes')); return null; }
    return Object.freeze({ bytes: ownedCopy(view.value.view) });
  });
}

/** Check what a handle's `read(path)` resolved with. */
const checkSourceRead = (value, options) => takeSourceRead(value, options).problems;

/**
 * Take what a handle's `list(prefix)` resolved with: { paths } (complete, canonical, one path set) or { problem }. A listing that
 * cannot show an entry it must is a { problem }, never the rest.
 * @param {unknown} value
 * @param {{ maxPaths?: number }} [options] TRUSTED
 * @returns {Readonly<{ problems: ReadonlyArray<object>, value: Readonly<SourceListing> | null }>}
 */
function takeSourceListing(value, options = {}) {
  const maxPaths = boundOption(options, 'maxPaths', MAX_SOURCE_PATHS, 'takeSourceListing');
  return taking('list', (problems) => {
    const fields = ownData(value, 'list', problems, { allowed: ['paths', 'problem'] });
    if (!fields) return null;
    const has = ['paths', 'problem'].filter((key) => key in fields);
    if (has.length !== 1) { problems.push(problem(has.length ? PORT_PROBLEMS.BAD_VALUE : PORT_PROBLEMS.MISSING, 'list')); return null; }
    if (has[0] === 'problem') {
      if (!SOURCE_PROBLEM_KINDS.includes(fields.problem)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, 'list.problem'));
      return Object.freeze({ problem: fields.problem });
    }
    const paths = ownArray(fields.paths, 'list.paths', problems, { max: maxPaths });
    if (!paths) return null;
    paths.forEach((path, i) => { if (!isSourcePath(path)) problems.push(problem(PORT_PROBLEMS.BAD_VALUE, `list.paths[${i}]`)); });
    checkPathSet(paths, 'list.paths', problems);
    return Object.freeze({ paths: Object.freeze(paths) });
  });
}

/** Check what a handle's `list(prefix)` resolved with. */
const checkSourceListing = (value, options) => takeSourceListing(value, options).problems;

module.exports = {
  SOURCE_FORMS, SOURCE_PROBLEM_KINDS, MAX_SOURCE_FILES, MAX_SOURCE_BYTES, MAX_SOURCE_PATHS, MAX_SOURCE_PREFIXES, RESERVED_SOURCE_FOLDERS,
  isLogicalPath, isLogicalPrefix, isSourcePath, isSourcePrefix, checkSourceRequest, takeSourceRequest,
  checkSources, takeSources, checkSourceSnapshot, takeSourceSnapshot, checkSourceRead, takeSourceRead, checkSourceListing,
  takeSourceListing,
};
