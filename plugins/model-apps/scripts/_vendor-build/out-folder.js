'use strict';
// Where `build.js --v2 --out <dir>` may put what it built. The build itself always runs in a private scratch folder (build.js): a
// check compares that scratch folder with the committed files, and only afterwards are the results copied to --out. This module
// is the guard on that copy, so no build — check or not — writes into a place that holds the committed references:
//   - an --out folder that IS one of the reference folders, under any spelling or link, is refused (folders are compared by device
//     and inode; Windows reports its file index as the inode, so a junction or a different letter case is the same folder);
//   - an --out folder holding a file that IS a reference file (a hard link, or a symlink that resolves to one) is refused, since
//     writing the build's file of that name in place would write the reference;
//   - every file is then written fresh: the old name is unlinked (which removes a link, never its target) and the copy is made
//     with COPYFILE_EXCL, so a link that appears between the guard and the copy fails the copy instead of being written through.

const fs = require('node:fs');
const path = require('node:path');

// The folders whose files are committed SDK artifacts: the plugin's vendor folder, the evals tree's code table folder, and the PCF
// plugin's byte copies of the core and its provenance (scripts/validate-plugin-copies.js keeps those identical).
const REFERENCE_DIRS = Object.freeze([
  path.resolve(__dirname, '..', 'vendor'),
  path.resolve(__dirname, '..', '..', '..', '..', 'evals', 'model-apps', 'sdk'),
  path.resolve(__dirname, '..', '..', '..', 'pcf', 'scripts', 'vendor'),
]);

// `${dev}:${ino}` of what a path resolves to (links followed), or null when nothing is there.
const identity = (p) => {
  try {
    const s = fs.statSync(p, { bigint: true });
    return `${s.dev}:${s.ino}`;
  } catch {
    return null;
  }
};
const filesOf = (dir) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => !e.isDirectory()).map((e) => path.join(dir, e.name));
  } catch {
    return [];
  }
};

/** Why `outDir` may not receive a build (a sentence), or null when it may. */
function outRefusal(outDir, referenceDirs = REFERENCE_DIRS) {
  const out = identity(outDir);
  if (out === null) return null;
  const folder = referenceDirs.find((dir) => identity(dir) === out);
  if (folder) return `--out ${outDir} holds the committed files of ${folder}; name a folder of its own (or leave --out out for a scratch folder)`;
  const references = new Map();
  for (const dir of referenceDirs) for (const file of filesOf(dir)) if (identity(file) !== null) references.set(identity(file), file);
  for (const file of filesOf(outDir)) {
    const reference = references.get(identity(file));
    if (reference) return `--out ${file} in ${outDir} is the committed file ${reference} (a link to it); remove the link or name another folder`;
  }
  return null;
}

/** Copy every file `buildDir` holds into `outDir`, after the guard; throws with the guard's sentence when it refuses. */
function publishOut(buildDir, outDir, referenceDirs = REFERENCE_DIRS) {
  const refusal = outRefusal(outDir, referenceDirs);
  if (refusal) throw new Error(refusal);
  fs.mkdirSync(outDir, { recursive: true });
  const written = [];
  for (const source of filesOf(buildDir)) {
    const dest = path.join(outDir, path.basename(source));
    try {
      fs.unlinkSync(dest);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    fs.copyFileSync(source, dest, fs.constants.COPYFILE_EXCL);
    written.push(dest);
  }
  return written;
}

module.exports = { outRefusal, publishOut, REFERENCE_DIRS };
