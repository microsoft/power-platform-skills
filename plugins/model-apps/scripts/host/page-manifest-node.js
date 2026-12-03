'use strict';
// The Node host of the page-manifest writer (engine/features/pages/page-manifest-write.js): the working folder through node:fs and
// node:path, and the atomic replace of a file. Each member reads the fs module at its call, as the writer always did, so a test that
// replaces fs.lstatSync or fs.renameSync for one call still sees it used.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const engine = require('../../engine/features/pages/page-manifest-write.js');

// Windows can refuse a rename while another process briefly holds the destination — Defender, the search indexer and OneDrive all open a
// just-written file — and reports it as EPERM/EACCES/EBUSY. MEASURED: with `package.json` open in another program without
// delete-sharing, the rename failed with EPERM where an in-place write would have succeeded. A SHORT bounded retry absorbs the transient
// scanner case (graceful-fs retries renames on win32 for the same reason); a lock that outlasts it is reported as what it almost
// certainly is, so the user knows what to do.
const RENAME_RETRY_MS = [25, 50, 100, 200, 400];
const RENAME_LOCK_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
function renameWithRetry(from, to) {
  for (let i = 0; ; i += 1) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      if (process.platform !== 'win32' || !RENAME_LOCK_CODES.has(err.code) || i >= RENAME_RETRY_MS.length) throw err;
      sleepSync(RENAME_RETRY_MS[i]);
    }
  }
}

// The temp name is unique per call, and `wx` fails rather than reuse a name someone else created — in which case that file is NOT ours
// to delete. `mode`: the replaced file's permission bits, or null for a new file (the process default).
function replace(realDir, filePath, content, mode) {
  const tmp = path.join(realDir, `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  const resolved = path.join(realDir, path.basename(filePath));
  let createdTmp = false;
  try {
    // Owned from the moment the exclusive open succeeds, not when the write returns: a write that fails after the open (ENOSPC, EDQUOT,
    // EIO) leaves the file behind, and fs.writeFileSync closes it without removing it — so waiting for the write stranded a temp file on
    // every failed run.
    const fd = fs.openSync(tmp, 'wx');
    createdTmp = true;
    try { fs.writeFileSync(fd, content); } finally { fs.closeSync(fd); }
    if (mode !== null) fs.chmodSync(tmp, mode);
    renameWithRetry(tmp, resolved);
  } catch (err) {
    if (createdTmp) {
      try { fs.unlinkSync(tmp); } catch { /* already renamed, or removed by someone else */ }
    }
    const locked = process.platform === 'win32' && RENAME_LOCK_CODES.has(err.code);
    const e = new Error(locked
      ? `failed to write ${filePath}: it could not be replaced (${err.code}) — another program may have it open. Close it and retry.`
      : `failed to write ${filePath}: ${err.message}`);
    e.code = 'IO_ERROR';
    throw e;
  }
}

const files = Object.freeze({
  join: (folder, name) => path.join(folder, name),
  parentOf: (p) => path.dirname(p),
  baseName: (p) => path.basename(p),
  relative: (from, to) => path.relative(from, to),
  isAbsolute: (p) => path.isAbsolute(p),
  exists: (p) => fs.existsSync(p),
  lstat: (p) => fs.lstatSync(p),
  stat: (p) => fs.statSync(p),
  realpath: (p) => fs.realpathSync(p),
  readText: (p) => fs.readFileSync(p, 'utf8'),
  replace,
});

const approveWorkingFolder = (workingDir) => engine.approveWorkingFolder(workingDir, { files });
const validateExistingPackageJson = (filePath, expectedPkg) => engine.validateExistingPackageJson(filePath, expectedPkg, { files });
const writeIfAllowed = (filePath, content, force, approvedRoot) => engine.writeIfAllowed(filePath, content, force, approvedRoot, { files });
const writePageManifest = (input) => engine.writePageManifest(input, { files });

module.exports = { approveWorkingFolder, validateExistingPackageJson, writeIfAllowed, writePageManifest };
