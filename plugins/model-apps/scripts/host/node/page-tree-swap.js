'use strict';
// The page tree a download publishes into <out>/pages, and the folders it makes to do so, held to being what they were made as: the
// swap that replaces pages/ (writePageTree, with the checks it makes first, assertPageTreeReplaceable), the hidden staging folder a
// staged download writes its tree into and reads it back from (makePageStage), and the ONE guarded fs every read, write, move and
// removal in a folder they made goes through (generatedFolders). Moved here from download-model-app.js, unchanged, so the Node
// staging host (staging.js, beside it) publishes with the same code the command line does.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { assertSafeOutputDir, assertPlainFileTarget, writeFileSafe, removeTreeWithRetry } = require('../safe-fs.js');
const { renameWithRetry } = require('../rename-retry.js');

// A link already under pages/ must be refused before the tree is replaced. rm of a real
// parent drops the link name; that is not the same as leaving the other name untouched.
// `fsImpl` is the fs every look goes through (a test seam; production passes none).
function assertNoPlantedPageLinks(pagesRoot, fsImpl = fs) {
  let entries = [];
  try { entries = fsImpl.readdirSync(pagesRoot); } catch (e) {
    if (e && e.code === 'ENOENT') return;
    throw e;
  }
  for (const entry of entries) {
    const child = path.join(pagesRoot, entry);
    let st;
    try { st = fsImpl.lstatSync(child); } catch (e) {
      if (e && e.code === 'ENOENT') continue;
      throw e;
    }
    if (st.isSymbolicLink() || st.isDirectory()) {
      assertSafeOutputDir(child, { fs: fsImpl });
      if (st.isDirectory() && !st.isSymbolicLink()) {
        for (const name of fsImpl.readdirSync(child)) assertPlainFileTarget(path.join(child, name), { fs: fsImpl });
      }
    } else {
      assertPlainFileTarget(child, { fs: fsImpl });
    }
  }
}

// The page folders a download writes, from the pages as the backend read them: pages/<pageId>/{page.tsx,config.json,prompt.txt}, the
// layout parseDownloadedPages reads back. The tree is replaced as a whole, so a page deleted since the last download does not linger.
//
// The SDK writes nothing to disk itself, so this is the one place that must not follow a link planted in the output folder: one already
// under pages/ is refused first (assertNoPlantedPageLinks), a folder is made only after the name is checked (assertSafeOutputDir), and
// every file is written by writeFileSafe, which refuses a link at the file's own name. A page id reaches here only after the backend has
// read it, and the backend reads a GUID and nothing else, so no id can hold a path separator.
//
// The tree is SWAPPED, never rewritten in place (#814). The folder may hold a maker's page edits that were never uploaded, and the old
// way (remove pages/, then write each file) lost them to any failure part-way: a full disk, a permission, a locked file, a crash. Now the
// new tree is written whole beside it first, and the old one is deleted only once the new one has its name:
//   1. check pages/ (the refusals above), so a planted link is refused before anything is made;
//   2. make a swap folder `<out>/.pages-replace.<pid>.<random>.tmp` (makeHiddenDir: a name nobody holds, checked to be the plain folder
//      just made before anything is written under it) and write the new tree to its `new` subfolder. It sits in the same folder as
//      pages/, so the moves below are renames on one volume, never copies;
//   3. check the new tree (`new`, each page folder in it and each file written there are still there and still what was made) and pages/ again:
//      writing took time, and the move below must act on the folders the checks saw;
//   4. move pages/ to the swap folder's `previous` (skipped when there is no pages/);
//   5. move `new` to pages/;
//   6. remove the swap folder, the previous tree in it.
// What a stop between two steps (a crash, a kill, a power cut) leaves on disk:
//   before 2:  nothing has changed;
//   2 to 4:    pages/ as it was, and a swap folder holding all or part of the new tree;
//   4 to 5:    no pages/; the previous tree whole in `<swap>/previous`, the new tree in `<swap>/new`;
//   5 to 6:    the new pages/, and the previous tree in `<swap>/previous` (whole, or what is left of it once step 6 has begun);
//   after 6:   the new pages/ and nothing else.
// In no state is a page file deleted before the tree that replaces it is whole on disk. A swap folder left by a stopped run is never
// reused, moved or deleted by a later download (each run makes its own, under a new name). One that holds a `previous` tree may hold the
// maker's only copy of their edits (a stop between 4 and 5 leaves no pages/ at all), so a later download that replaces this pages/ names
// it in one warning (warnStrandedPageTrees), and goes on: it is the maker's to look into and delete. One with no `previous` holds only
// downloaded pages and is not named.
//
// A failure of a step is undone, and said:
//   2 or 3 fails: the swap folder is removed and the error thrown as it came; pages/ is untouched;
//   4 fails:      nothing moved (a refused rename moves nothing); the swap folder is removed; pages/ is untouched;
//   5 fails:      the previous tree is moved back to pages/. If that fails too, nothing is removed and the error names both folders;
//   6 fails:      the download succeeded; a warning names the swap folder, to delete.
// A failure is cleaned up by removing `new` and then the EMPTY swap folder (rmdir, never recursive), so no clean-up can delete the
// previous tree, even after a rename that reported a failure and moved it all the same.
//
// The folders this run makes are held to being what they were made as, before EVERY fs operation on a path in them: each mkdir, each
// file write (writeFileSafe's temp file, its rename into place and the removal of a temp file it gives up on), each rename attempt
// (every retry of the move in and of the move back included), each removal, and each read (a listing, a stat, a file's bytes: a
// staged download reads its staged tree back, and what it reads is what it states in the spec and publishes into pages/). All of them
// go through ONE fs, generatedFolders' `fs`, which checks first that the folder made (the swap folder; a staged download's
// `.download-pages.*` staging folder) and every folder between it and the path are still plain folders at the paths they were made at
// (ownedDir), and that the path itself is not a link. Something that replaced one of them with a link or junction (or moved it away and
// put one at its name) would otherwise have a page written, a tree moved into pages/, a clean-up delete recursively, or page bytes read,
// wherever that link points, outside <out>. Such a replacement is refused (UNSAFE_OUTPUT), and from then on nothing is read, written,
// moved or removed under the folder replaced (nor a folder that holds it removed or moved): the step that met it fails, a clean-up
// leaves it and names it, and the previous pages are moved back only while `previous` itself still passes the check. The managed
// download's staging folder found replaced at any check, its removal after the last read included, refuses the download: nothing read
// from it is published (the read's staged page sink, engine/operations/app-read.js). tests/download-model-app.test.js holds the raw
// fs calls of writePageTree, the staged readback and their helpers to that one fs. What a check cannot close is the moment between it
// and the one syscall it guards, read or write (a path is named again by that syscall): no wait sits there, as a retry's wait comes
// before the next attempt's own check.
//
// Windows: a folder rename is refused (EPERM, EACCES, EBUSY) while a scanner or the search indexer holds a file in it. Step 5 and the
// move back use renameWithRetry (host/rename-retry.js), which repeats the same rename for a few seconds: the folder moved is one this run
// made or moved into its own swap folder, under a name nobody else knows, each attempt is checked as above before it is made, and the
// target is the name pages/ this run has just vacated, so a repeat means what the first attempt meant (if a folder took that name
// meanwhile, every attempt is refused and the move back or the error that names both folders follows). Step 4 is ONE attempt: it moves
// the maker's own folder, which an editor, a sync client or the maker can change while a wait goes on, so a wait would let the checks of
// step 3 go stale, as rename-retry.js forbids. Its refusal leaves pages/ as it was and fails the download, which can simply be run again.
//
// `opts`: `fs` (every call goes through it: a staged download passes its staging folder's guarded fs, and tests a faulty one), and,
// for tests, `warn` (where the warnings go) and `rename` (renameWithRetry's own test options).
function writePageTree(pagesRoot, pages, opts = {}) {
  const fsImpl = opts.fs || fs;
  const warn = opts.warn || ((line) => process.stderr.write(line));
  // Step 1. The same refusals, made before anything is created, as they always were.
  assertPageTreeReplaceable(pagesRoot, fsImpl);
  // The moves go through the checked real folder (an 8.3 short name or a linked ancestor names the same one); messages name the folders
  // as the caller named pages/.
  const shownRoot = path.dirname(path.resolve(pagesRoot));
  const realRoot = assertSafeOutputDir(shownRoot, { create: true, fs: fsImpl });
  const pagesPath = path.join(realRoot, path.basename(pagesRoot));
  const shown = (p) => path.join(shownRoot, path.relative(realRoot, p));
  warnStrandedPageTrees(realRoot, pagesRoot, shown, warn, fsImpl);
  const guard = generatedFolders(fsImpl, shown);
  const gfs = guard.fs;
  // Throws, with nothing to clean up, when the folder just made is not a plain folder at its own path: nothing is written or removed
  // through a link planted there.
  const swap = makeHiddenDir(realRoot, '.pages-replace', guard);
  const fresh = path.join(swap, 'new');
  const previous = path.join(swap, 'previous');
  // Removes the new tree, then the swap folder if nothing else is in it. Best-effort: the caller has an error to throw already. Through
  // the guarded fs, so a clean-up never descends through a link put in place of either.
  const discard = () => {
    let held = removeTreeWithRetry(fresh, { fs: gfs });
    if (!held) {
      try { gfs.rmdirSync(swap); } catch (e) { held = (e && e.code) || 'UNKNOWN'; }
    }
    if (held === 'UNSAFE_OUTPUT') warn(`WARNING: the folder ${shown(swap)} the downloaded pages were written to was not removed: ${NOT_OWNED_LEFT}\n`);
    else if (held) warn(`WARNING: the folder ${shown(swap)} the downloaded pages were written to could not be removed (${held}): delete it.\n`);
  };
  let hadTree;
  try {
    // Step 2.
    gfs.mkdirSync(fresh);
    for (const { pageId, files } of pages) {
      const destDir = path.join(fresh, pageId);
      gfs.mkdirSync(destDir, { recursive: true });
      for (const [name, text] of Object.entries(files)) writeFileSafe(path.join(destDir, name), text, { encoding: 'utf8', fs: gfs });
    }
    // Step 3. `new` once more too, and each page folder made in it and each file written there, so a replacement found now costs no
    // move of the maker's folder and nothing in its place is moved into pages/. The guarded lstat checks each path as `verify` does
    // (a link or a folder that is not the one made is refused), but the guard lets a missing path through (an operation that creates it
    // must be able to run), so each is also required to be there, as what was made: a folder or a file that is gone (removed after it
    // was written) leaves a tree that is not complete, and it is not published.
    const present = (p, kind) => {
      let stat = null;
      let cause = null;
      try {
        stat = gfs.lstatSync(p);
      } catch (e) {
        if (e && e.code === 'UNSAFE_OUTPUT') throw e;
        cause = e;
      }
      if (stat && (kind === 'folder' ? stat.isDirectory() : stat.isFile())) return;
      // Only a missing path shows the entry is gone; any other error (EIO, EACCES, ...) leaves it unknown, and says so.
      const code = (cause && cause.code) || cause;
      const gone = cause && (cause.code === 'ENOENT' || cause.code === 'ENOTDIR');
      const what = stat ? `is no longer a ${kind}` : gone ? `is no longer there (${code})` : `could not be inspected (${code})`;
      const error = pageTreeError(`could not write the page folder ${pagesRoot}: the ${kind} ${shown(p)} this download wrote ${what}. The page folder is as it was, and the downloaded pages were not moved into it`, cause);
      error.code = 'IO_ERROR';
      throw error;
    };
    present(fresh, 'folder');
    for (const { pageId, files } of pages) {
      const destDir = path.join(fresh, pageId);
      present(destDir, 'folder');
      for (const name of Object.keys(files)) present(path.join(destDir, name), 'file');
    }
    hadTree = assertPageTreeReplaceable(pagesPath, fsImpl);
  } catch (e) {
    discard();
    throw e;
  }
  // Step 4.
  if (hadTree) {
    try {
      gfs.renameSync(pagesPath, previous);
    } catch (e) {
      discard();
      throw pageTreeError(`could not replace the page folder ${pagesRoot}: it could not be moved aside (${(e && e.code) || e}). It is as it was, and the downloaded pages were not written`, e);
    }
  }
  // Step 5.
  try {
    renameWithRetry(gfs, fresh, pagesPath, opts.rename);
  } catch (e) {
    const code = (e && e.code) || e;
    if (!hadTree) {
      discard();
      throw pageTreeError(`could not write the page folder ${pagesRoot}: the downloaded pages could not be moved into it (${code})`, e);
    }
    try {
      renameWithRetry(gfs, previous, pagesPath, opts.rename);
    } catch (back) {
      // `previous`, or a folder above it, is not the folder made: where the previous pages now are is not known here, only where they
      // were moved to. Nothing more is done through it.
      if (back && back.code === 'UNSAFE_OUTPUT') {
        throw pageTreeError(`could not replace the page folder ${pagesRoot}: the downloaded pages could not be moved into it (${code}). The previous pages had been moved to ${shown(previous)}, and that folder or one above it is no longer the folder this download made there (a link or junction was put in its place), so they were not moved back, and nothing more was moved, written or removed through it. Find them where that folder was moved to, and move them back to ${pagesRoot}`, back);
      }
      throw pageTreeError(`could not replace the page folder ${pagesRoot}: the downloaded pages could not be moved into it (${code}), and the previous pages could not be moved back (${(back && back.code) || back}). Nothing was deleted: the previous pages are in ${shown(previous)} and the downloaded pages in ${shown(fresh)}. Move the previous pages back to ${pagesRoot}`, e);
    }
    discard();
    throw pageTreeError(`could not replace the page folder ${pagesRoot}: the downloaded pages could not be moved into it (${code}). The previous pages were put back as they were`, e);
  }
  // Step 6.
  const left = removeTreeWithRetry(swap, { fs: gfs });
  if (left === 'UNSAFE_OUTPUT') warn(`WARNING: the page folder ${pagesRoot} was replaced, but the folder ${shown(swap)} that held the previous pages was not removed: ${NOT_OWNED_LEFT}\n`);
  else if (left) warn(`WARNING: the page folder ${pagesRoot} was replaced, but the folder ${shown(swap)} that holds the previous pages could not be removed (${left}): delete it.\n`);
}

// Why a folder this run made is left behind when it is no longer that folder: the end of each warning that names one.
const NOT_OWNED_LEFT = 'it, or a folder in it, is no longer the folder this download made there (a link or junction was put in its place, or it was moved), and nothing is removed through one. Look into it before you delete anything in it.';

// Names, in one warning each, the swap folders an earlier download left in `realRoot` (it stopped before its step 6) that hold a
// `previous` tree: the page folder as it was before that download, possibly with edits the maker has nowhere else. Looks, never touches:
// such a folder is not moved, reused or deleted. A folder that cannot be read is passed over in silence (this is a hint, never a reason
// to stop a download).
function warnStrandedPageTrees(realRoot, pagesRoot, shown, warn, fsImpl = fs) {
  let names = [];
  // A refusal of a guarded fs (a staged download's staging folder found replaced) is not a folder that cannot be read: it stops.
  try { names = fsImpl.readdirSync(realRoot); } catch (e) { if (e && e.code === 'UNSAFE_OUTPUT') throw e; return; }
  for (const name of names.filter((n) => n.startsWith('.pages-replace.')).sort()) {
    const held = path.join(realRoot, name, 'previous');
    let st;
    try { st = fsImpl.lstatSync(held); } catch (e) { if (e && e.code === 'UNSAFE_OUTPUT') throw e; continue; }
    if (!st.isDirectory()) continue;
    warn(`WARNING: ${shown(held)} holds the page folder as it was before an earlier download that stopped part-way: if it has page edits you need, copy them back into ${pagesRoot}, then delete ${shown(path.join(realRoot, name))}.\n`);
  }
}

// A failure of the swap, with the code of the fs error that caused it, so a caller that tells failures apart by code still can.
function pageTreeError(message, cause) {
  const error = new Error(message);
  if (cause && cause.code) error.code = cause.code;
  error.cause = cause;
  return error;
}

// Whether `dir`, a folder this run made under a real (resolved) parent, is still that folder: 'owned' when it is a plain folder whose
// real path is the path it was made at, 'missing' when nothing is there, 'unsafe' otherwise. A link or junction put in its place fails
// assertSafeOutputDir (it refuses a link as the last component); one put in place of a folder above it changes the real path. Never throws.
function ownedDir(dir, fsImpl = fs) {
  try { fsImpl.lstatSync(dir); } catch (e) { return e && (e.code === 'ENOENT' || e.code === 'ENOTDIR') ? 'missing' : 'unsafe'; }
  try { return assertSafeOutputDir(dir, { fs: fsImpl }) === dir ? 'owned' : 'unsafe'; } catch { return 'unsafe'; }
}

function notOwnedError(shownDir) {
  return Object.assign(new Error(`refusing to use ${shownDir} as an output directory: it is no longer the folder this download made there (a link or junction was put in its place, or above it, or it was moved), so nothing more is read, written, moved or removed through it`), { code: 'UNSAFE_OUTPUT', reason: 'link' });
}

// The fs methods that read, write, make, move or remove, and which of their arguments name a path they act on (a file descriptor is not
// checked: it was opened by a checked call). Reads are held as writes are: what a staged download reads back from its staging folder
// is what it publishes into pages/ and states in the spec, so a read through a folder replaced by a link would hand on bytes from
// wherever that link points. realpathSync (and .native) is checked too: see generatedFolders. A method missing here would go through
// unchecked: tests/download-model-app.test.js fails on a raw call of any such method in writePageTree, the staged readback and their
// helpers, and checks each one listed is refused under a replaced folder.
const GUARDED_FS_METHODS = {
  mkdirSync: [0], mkdtempSync: [0], openSync: [0], writeFileSync: [0], appendFileSync: [0], truncateSync: [0], chmodSync: [0],
  utimesSync: [0], unlinkSync: [0], rmSync: [0], rmdirSync: [0], renameSync: [0, 1], copyFileSync: [0, 1], cpSync: [0, 1], linkSync: [0, 1],
  symlinkSync: [1], createWriteStream: [0],
  readFileSync: [0], readdirSync: [0], opendirSync: [0], statSync: [0], lstatSync: [0], existsSync: [0], accessSync: [0],
  readlinkSync: [0], createReadStream: [0],
};

// The fs a guarded fs checks with: the plain one under any number of guards (a staged download's staging guard holds the swap guard
// writePageTree makes inside it). Each guard's checks (ownedDir) compare real paths, which cover every folder above, so they need not
// themselves run through another guard; the operation still does.
const UNGUARDED_FS = Symbol('unguarded fs');

// The ONE way writePageTree, a staged download's staging and readback, and their helpers touch the folders they make. `adopt(dir)`
// takes a folder just made (refused, and not adopted, unless it is a plain folder at its own path); `fs` is `fsImpl` with every method of
// GUARDED_FS_METHODS checked before it runs, on any path in an adopted folder: the adopted folder and every folder between it and the path
// that exists must be owned (ownedDir), and the path itself, if it exists, must not be a link (nor, when a folder, other than owned).
// A failed check throws UNSAFE_OUTPUT and marks the folder that failed: no later operation runs on a path in it, nor moves or removes a
// folder that holds it. `verify(path)` makes the same check alone; `refused()` answers whether any check has failed (sticky), so a caller
// can refuse to use what it read even where a refusal was caught. Paths outside the adopted folders go through as they are.
function generatedFolders(fsImpl, shown) {
  const plain = fsImpl[UNGUARDED_FS] || fsImpl;
  const roots = [];
  const broken = [];
  const within = (p, dir) => {
    const rel = path.relative(dir, p);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  };
  const refuse = (dir) => {
    if (!broken.includes(dir)) broken.push(dir);
    throw notOwnedError(shown(dir));
  };
  const verify = (target) => {
    const p = path.resolve(String(target));
    const hit = broken.find((b) => within(p, b) || within(b, p));
    if (hit) throw notOwnedError(shown(hit));
    const root = roots.find((r) => within(p, r));
    if (!root) return;
    // The adopted folder down to the path's own folder, top first, so the folder named is the one replaced. Below a missing folder
    // there is nothing to act through: the syscall fails on its own.
    const dirs = [];
    if (p !== root) {
      dirs.push(root);
      for (const part of path.relative(root, path.dirname(p)).split(path.sep).filter(Boolean)) dirs.push(path.join(dirs[dirs.length - 1], part));
    }
    for (const dir of dirs) {
      const state = ownedDir(dir, plain);
      if (state === 'missing') return;
      if (state !== 'owned') refuse(dir);
    }
    let st;
    try { st = plain.lstatSync(p); } catch (e) { if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return; refuse(p); }
    if (st.isSymbolicLink() || (st.isDirectory() && ownedDir(p, plain) !== 'owned')) refuse(p);
  };
  const guarded = Object.create(fsImpl);
  // Defined, not assigned: some of node's fs methods (opendirSync among them) are accessors with a setter, and an assignment through
  // the prototype would call that setter and replace the method of node's own fs, for every caller, with this guard.
  const own = (name, value) => Object.defineProperty(guarded, name, { value, writable: true, enumerable: true, configurable: true });
  own(UNGUARDED_FS, plain);
  for (const [name, at] of Object.entries(GUARDED_FS_METHODS)) {
    own(name, function (...args) {
      for (const i of at) if (typeof args[i] === 'string') verify(args[i]);
      return fsImpl[name](...args);
    });
  }
  // The read a write is aimed by: writeFileSafe and assertSafeOutputDir resolve a folder to its real path and then write under the
  // answer, which, through a folder replaced by a link, is a path outside every adopted folder that no later check would see. So the
  // folder is checked before it is resolved, and an owned folder resolves to itself.
  const realpathSync = function (p, ...rest) {
    if (typeof p === 'string') verify(p);
    return fsImpl.realpathSync(p, ...rest);
  };
  realpathSync.native = function (p, ...rest) {
    if (typeof p === 'string') verify(p);
    return (fsImpl.realpathSync.native || fsImpl.realpathSync)(p, ...rest);
  };
  own('realpathSync', realpathSync);
  return {
    fs: guarded,
    verify,
    refused: () => broken.length > 0,
    adopt(dir) {
      if (ownedDir(dir, plain) !== 'owned') throw notOwnedError(shown(dir));
      roots.push(dir);
      return dir;
    },
  };
}

// The checks writePageTree makes before it removes anything, made on their own: main asks them before it settles the
// managed fragments file and publishes, so a page tree that cannot be replaced stops it before that file, the pages or the spec are written. Answers whether
// there is a tree to replace.
function assertPageTreeReplaceable(pagesRoot, fsImpl = fs) {
  try {
    fsImpl.lstatSync(pagesRoot);
  } catch (e) {
    if (e && e.code === 'ENOENT') return false;
    throw e;
  }
  assertSafeOutputDir(pagesRoot, { fs: fsImpl });
  assertNoPlantedPageLinks(pagesRoot, fsImpl);
  return true;
}

// A fresh folder `<root>/<prefix>.<pid>.<random>.tmp`, hidden, unique to this process and call, adopted by `guard` (generatedFolders).
// `mkdir` without `recursive` fails on a name that exists, so a folder that is already there (another run's, or the maker's) is never
// reused or removed: another name is tried. `root` is a real path (assertSafeOutputDir's answer), and the folder made is checked to be a
// plain folder at its own path before it is answered: one replaced by a link or junction the moment it was made is refused
// (UNSAFE_OUTPUT) and left alone, so nothing is written into, or removed from, where that link points.
function makeHiddenDir(root, prefix, guard) {
  for (let attempt = 0; ; attempt += 1) {
    const dir = path.join(root, `${prefix}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
    try {
      guard.fs.mkdirSync(dir);
    } catch (e) {
      if (!(e && e.code === 'EEXIST') || attempt >= 4) throw e;
      continue;
    }
    return guard.adopt(dir);
  }
}

// A fresh staging folder for a staged download's page tree, made INSIDE <out> (nothing outside the folder the maker named is written)
// under a hidden name unique to this process and call (makeHiddenDir, which also checks it), and the guarded fs (generatedFolders) every
// read, write, move and removal in it goes through: { dir, fs, refused } (refused: whether any check of the folder has failed).
// `fsImpl` is for tests: a faulty fs under the guard.
function makePageStage(outDir, fsImpl = fs) {
  const guard = generatedFolders(fsImpl, (p) => p);
  return { dir: makeHiddenDir(assertSafeOutputDir(outDir, { create: true, fs: fsImpl }), '.download-pages', guard), fs: guard.fs, refused: guard.refused };
}

// Removes a staged download's staging folder (makePageStage's answer), best-effort: the pages are read back by then. A folder that
// stays is named in a warning (`warn`, one line), so the maker can delete it. Answers removeTreeWithRetry's answer: null when removed,
// 'UNSAFE_OUTPUT' when a check of the folder failed (nothing is removed through it), or the code of the removal that failed.
function removePageStage(stage, warn) {
  const left = removeTreeWithRetry(stage.dir, { fs: stage.fs });
  if (left === 'UNSAFE_OUTPUT') warn(`WARNING: the download's staging folder ${stage.dir} was not removed: ${NOT_OWNED_LEFT}\n`);
  else if (left) warn(`WARNING: the download's staging folder ${stage.dir} could not be removed (${left}): delete it.\n`);
  return left;
}

// `.download-pages.<pid>.<8 hex>.tmp`, the exact name makeHiddenDir gives a staging folder (the maker's `process.pid`, then four random
// bytes as lower-case hex), so no folder of another shape — the maker's own, or one an earlier release named otherwise — is ever touched.
const PAGE_STAGE_NAME = /^\.download-pages\.([1-9]\d*)\.[0-9a-f]{8}\.tmp$/;

// Removes, at the start of a download, the staging folders an earlier download into the same <out> left behind because it was stopped
// before it could remove its own (Ctrl+C, a closed terminal, an agent's timeout: such a process runs no clean-up at all, exit-cleanup.js),
// so they no longer pile up in the maker's app folder. Best-effort and silent: a folder that cannot be listed, checked or removed stays,
// for the next download, and nothing about it changes this download's outcome or output.
//
// WHOSE FOLDER IS GONE. Only one whose maker is provably not running: the pid in its name is not this process, and no process has that
// pid (`probe`, the caller's process-owner.js probeProcess — a parameter, so this module reaches no process I/O — answers 'gone': ESRCH).
// A pid that runs — a second download into the same folder at the same time, or a process the pid was handed to since — or that
// cannot be checked keeps the folder: every doubt answers keep, so a download that is still
// staging is never touched. The pid is the only owner record such a folder has: a download holds no lock while it stages (the
// folder's publication lock, staging.js PUBLISH_LOCK, is taken only after its stage is read back and removed), and a stamp file in
// each stage would add a write to every download. A pid names a process only on the machine that made it, so a folder that another
// machine is downloading into (a network share) could answer 'gone' here; the folder must therefore ALSO be untouched for a day
// (STALE_STAGE_MS, by its last-modified time against `clock.now()`, the host's clock port), which no download's staging lasts.
//
// HOW. Each is adopted by a guard of its own first (a plain folder at its own path, not a link or junction), its age read and it
// removed through that guard (generatedFolders, removeTreeWithRetry), so nothing outside it is read or removed. Answers the names
// removed, for tests.
const STALE_STAGE_MS = 24 * 60 * 60 * 1000;
function removeStalePageStages(outDir, { probe, clock, fs: fsImpl = fs, pid = process.pid }) {
  const removed = [];
  let root;
  let names;
  // The folder as makePageStage resolves it (refused when it is a link or not there: then there is nothing of a download's in it to remove).
  try { root = assertSafeOutputDir(outDir, { fs: fsImpl }); names = fsImpl.readdirSync(root); } catch { return removed; }
  for (const name of names) {
    const owner = PAGE_STAGE_NAME.exec(name);
    if (!owner || Number(owner[1]) === pid || probe(Number(owner[1])) !== 'gone') continue;
    try {
      const guard = generatedFolders(fsImpl, (p) => p);
      const dir = guard.adopt(path.join(root, name));
      // `>=` on numbers only: an mtime or a clock reading that is not a number (NaN) compares false, so the folder is kept.
      if (!(clock.now() - guard.fs.lstatSync(dir).mtimeMs >= STALE_STAGE_MS)) continue;
      if (removeTreeWithRetry(dir, { fs: guard.fs }) === null) removed.push(name);
    } catch { /* not a plain folder of its own, its age unreadable, or not removable now: kept, for the next download */ }
  }
  return removed;
}

// The refusal of what a staged download read back from its staging folder, once that folder was found replaced at any check, its
// removal included (after the last read): what was read from it cannot be told from what the link supplied, so none of it is
// published nor reported as the app's pages.
function stagedReadbackRefused(dir) {
  return Object.assign(new Error(`refusing to use the pages read back from the download's staging folder ${dir}: it is no longer the folder this download made there (a link or junction was put in its place, or above it, or it was moved), so what was read from it is not used, and pages/ was not written`), { code: 'UNSAFE_OUTPUT', reason: 'link' });
}

module.exports = {
  writePageTree, assertPageTreeReplaceable, makePageStage, removePageStage, removeStalePageStages, stagedReadbackRefused, generatedFolders,
  GUARDED_FS_METHODS,
};
