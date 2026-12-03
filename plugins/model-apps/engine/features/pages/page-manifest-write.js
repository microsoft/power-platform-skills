'use strict';
// The page manifest of /genpage Phase 0.5: the working folder's `package.json` and `genpage.d.ts`, checked and written so a rerun keeps
// the author's files and a write never lands outside the folder (the entry is scripts/generate-page-manifest.js).
//
// Pure: the folder is the `files` port (engine/contract/page-manifest-ports.js), taken once before anything is read; the Node host is
// scripts/host/page-manifest-node.js, which owns the one effect this module cannot decide — the atomic replace of a file (a fresh temp
// file renamed over the name, with the short Windows lock retry).

const { takePorts } = require('../../support/required-ports.js');
const { buildPackageJson, comparePackageDependencies, buildAmbientDeclarations } = require('./workspace-manifest.js');
const { PAGE_MANIFEST_PORTS } = require('../../contract/page-manifest-ports.js');

const coded = (message, code) => Object.assign(new Error(message), { code });

// The root every output is confined to: the working directory's realpath, taken ONCE and re-checked at write time (see writeIfAllowed).
// The working directory ITSELF must not be a link. Callers create this directory (`mkdir -p <folder>`), and `mkdir -p` succeeds silently
// on a symlink or junction that is already there — so a link pre-planted at that path would redirect every write the run makes, with
// `--force` overwriting whatever it points at. A linked ANCESTOR is still followed: that is a normal setup (macOS temp dirs sit under a
// symlinked `/var`), not a redirect of the directory the caller named. Answers `{ approvedRoot }` or `{ refused }` (the line after
// "error: "). Each refusal is said through `report.refuse` where it is decided — inside the inspection's `try`, as the command always
// said it — so a report that fails there is answered as a failure to inspect the folder.
function approveWorkingFolder(workingDir, ports) {
  const { files, report } = takePorts('approveWorkingFolder', ports, PAGE_MANIFEST_PORTS.folder);
  const refuse = (line) => {
    report.refuse(line);
    return { refused: line };
  };
  try {
    if (!files.exists(workingDir)) return refuse(`working directory does not exist: ${workingDir}`);
    if (files.lstat(workingDir).isSymbolicLink()) {
      return refuse(`refusing to use ${workingDir} as the working directory: it is a symbolic link or junction. Pass the directory it points to if that is intended.`);
    }
    if (!files.stat(workingDir).isDirectory()) return refuse(`not a directory: ${workingDir}`);
    return { approvedRoot: files.realpath(workingDir) };
  } catch (err) {
    return refuse(`failed to stat working directory: ${err.message}`);
  }
}

function checkExisting(files, filePath, expectedPkg) {
  let st = null;
  try {
    st = files.lstat(filePath);
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw coded(`existing package.json could not be inspected (${err.code || err.message})`, 'STALE_MANIFEST');
  }
  if (!st.isFile()) {
    // Not read through, and `--force` is no way out either: writeIfAllowed refuses a non-regular leaf.
    const kind = st.isSymbolicLink() ? 'symbolic link' : st.isDirectory() ? 'directory' : 'special file';
    throw coded(`existing package.json is a ${kind}, so its dependencies cannot be verified and it is never written through; replace it with a regular file and rerun`, 'STALE_MANIFEST');
  }

  let existing;
  try {
    // One leading UTF-8 byte-order mark is dropped: Windows PowerShell's `Set-Content -Encoding UTF8` writes one, npm reads such a
    // manifest fine, and JSON.parse refuses it — so a valid package.json halted every rerun. The file itself is left as it is.
    existing = JSON.parse(files.readText(filePath).replace(/^\uFEFF/, ''));
  } catch (err) {
    throw coded(`existing package.json could not be parsed, so its dependencies cannot be verified (${err.message}); fix it or rerun with --force`, 'STALE_MANIFEST');
  }

  const { missing, drift } = comparePackageDependencies(existing, expectedPkg.dependencies, expectedPkg.devDependencies);
  if (missing.length > 0) {
    // Reruns without --force preserve user edits, so reporting success here would leave VS Code and `npm install` with a package that
    // cannot satisfy the feature imports the command just accepted.
    throw coded(
      `existing package.json is missing requested generated-page dependencies: ${missing.join(', ')}. `
      + 'Rerun with --force to regenerate it, or merge these dependencies by hand and rerun.',
      'STALE_MANIFEST',
    );
  }
  return { drift };
}

function validateExistingPackageJson(filePath, expectedPkg, ports) {
  const { files } = takePorts('validateExistingPackageJson', ports, PAGE_MANIFEST_PORTS.existing);
  return checkExisting(files, filePath, expectedPkg);
}

function writeConfined(files, filePath, content, force, approvedRoot) {
  if (typeof approvedRoot !== 'string' || !approvedRoot) {
    // Fail CLOSED, with the same code as every other refusal: without a root there is nothing to confine the write to, so it must not
    // happen.
    throw coded(`refusing to write ${filePath}: no approved root was given to confine it to`, 'UNSAFE_OUTPUT');
  }
  // Output confinement. Each part closes a hole a previous shape left open; a partial version of this check is worse than none, because
  // it reads as a guarantee it does not give.
  //
  // WHAT IS GUARANTEED: the file is written at the location the working directory resolves to, and never through a link or into a file
  // this tool does not own. `approvedRoot` is the realpath of the working directory taken at startup (approveWorkingFolder refuses a
  // working directory that is ITSELF a link), while a linked ANCESTOR is followed by design.
  //
  // 1. RESOLVE WHERE THE WRITE WILL LAND. `realpath` the parent (the file itself may not exist yet) and require it to still be the
  //    approved root: this is what catches the working directory being swapped for a link AFTER startup. Every later operation uses
  //    this `resolved` path, never the lexical one, so the location that was checked is the location that is written.
  const dir = files.parentOf(filePath);
  let realDir;
  try {
    realDir = files.realpath(dir);
  } catch (err) {
    throw coded(`refusing to write ${filePath}: its directory could not be resolved (${err.code || err.message})`, 'UNSAFE_OUTPUT');
  }
  // `realpath` succeeds on a REGULAR FILE — it only resolves links, it does not assert a kind. So a parent that is a file (or a link to
  // one) passes resolution and the escape is caught only by the write failing, which is an I/O error rather than a safety refusal.
  // MEASURED on Windows, where `lstat` of a child under a file reports ENOENT rather than ENOTDIR, so the fail-closed probe below never
  // sees it either. Prove the parent is a directory here instead.
  let dirSt;
  try {
    dirSt = files.stat(realDir);
  } catch (err) {
    throw coded(`refusing to write ${filePath}: its directory could not be inspected (${err.code || err.message})`, 'UNSAFE_OUTPUT');
  }
  if (!dirSt.isDirectory()) throw coded(`refusing to write ${filePath}: ${realDir} is not a directory`, 'UNSAFE_OUTPUT');
  const resolved = files.join(realDir, files.baseName(filePath));
  const rel = files.relative(approvedRoot, resolved);
  if (rel === '' || rel.startsWith('..') || files.isAbsolute(rel)) {
    throw coded(`refusing to write ${filePath}: it resolves to ${resolved}, outside the working directory ${approvedRoot}`, 'UNSAFE_OUTPUT');
  }

  // 2. PROBE THE LINK, NOT THE TARGET, AND FAIL CLOSED. An `exists` that FOLLOWS symlinks reports "nothing here" for a DANGLING link —
  //    one whose target does not exist yet — and the write then CREATED the file at the outside target. MEASURED: a `package.json`
  //    symlinked to a non-existent path outside the working directory was created there. Only ENOENT means "genuinely nothing there":
  //    a probe that could not determine safety (EACCES, ENOTDIR) is refused, not read as a clear slot.
  let st = null;
  try {
    st = files.lstat(resolved);
  } catch (err) {
    if (err.code !== 'ENOENT') throw coded(`refusing to write ${filePath}: it could not be inspected (${err.code || err.message})`, 'UNSAFE_OUTPUT');
  }

  // Without --force nothing that exists is written, whatever it is — so it is simply skipped. The refusals below apply only to a write
  // that would really happen; checking them first made a hard-linked `package.json` abort a plain run, which then never wrote
  // `genpage.d.ts` either.
  if (st && !force) return { wrote: false, reason: 'exists (use --force to overwrite)' };

  if (st && !st.isFile()) {
    // `--force` may overwrite the file this tool OWNS, never whatever that name points at. A symlink, directory or special file is not
    // ours, whether its target exists or not.
    const kind = st.isSymbolicLink() ? 'symlink' : st.isDirectory() ? 'directory' : 'special file';
    throw coded(`refusing to overwrite ${filePath}: it is not a regular file (${kind})`, 'UNSAFE_OUTPUT');
  }

  // 3. HARD LINKS. A hard link is a regular file and passes `isFile()`, but the inode is shared, so writing through it edits the outside
  //    file just as surely as a symlink would. A file this tool owns has exactly one name.
  if (st && st.nlink > 1) throw coded(`refusing to overwrite ${filePath}: it is a hard link (${st.nlink} names share this file)`, 'UNSAFE_OUTPUT');

  // A read-only file is a deliberate "do not modify". An in-place write refuses it (EACCES); a rename would silently replace it, because
  // replacing a directory entry needs write access to the DIRECTORY, not the file. Keep the in-place answer.
  if (st && !(st.mode & 0o200)) throw coded(`refusing to overwrite ${filePath}: it is read-only`, 'IO_ERROR');

  // 4. ATOMIC REPLACE. The checks above describe the past: anything that can write this directory can swap a symlink in between the
  //    probe and the write. A fresh file renamed over the name replaces the directory ENTRY, so a link installed after the checks is
  //    discarded rather than followed. A replaced file keeps its permission bits; a new one gets the process default. The file lands at
  //    `resolved`, the name checked above, and the bits are read from the entry when they are applied, inside the replace's own failure
  //    answer.
  files.replace(realDir, filePath, resolved, content, st);
  return { wrote: true };
}

function writeIfAllowed(filePath, content, force, approvedRoot, ports) {
  const { files } = takePorts('writeIfAllowed', ports, PAGE_MANIFEST_PORTS.write);
  return writeConfined(files, filePath, content, force, approvedRoot);
}

// The two files, in the order the command always wrote them: package.json (checked against the requested features first unless
// `force`), then genpage.d.ts. Answers each file's result; a refusal is thrown with its code (STALE_MANIFEST, UNSAFE_OUTPUT, IO_ERROR).
function writePageManifest({ workingDir, slug, features, force, approvedRoot }, ports) {
  const { files } = takePorts('writePageManifest', ports, PAGE_MANIFEST_PORTS.manifest);
  const pkg = buildPackageJson(slug, features);
  const pkgPath = files.join(workingDir, 'package.json');
  const existing = force ? null : checkExisting(files, pkgPath, pkg);
  const pkgResult = writeConfined(files, pkgPath, JSON.stringify(pkg, null, 2) + '\n', force, approvedRoot);
  if (existing && existing.drift.length && pkgResult && pkgResult.wrote === false) pkgResult.versionDrift = existing.drift;

  const dtsPath = files.join(workingDir, 'genpage.d.ts');
  const dtsResult = writeConfined(files, dtsPath, buildAmbientDeclarations(), force, approvedRoot);
  return { pkgResult, dtsResult };
}

module.exports = { approveWorkingFolder, validateExistingPackageJson, writeIfAllowed, writePageManifest };
