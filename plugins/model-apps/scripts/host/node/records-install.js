'use strict';
// The exclusive create of a configuration quarantine file — its marker or its archive — for the Node records adapter
// (./records.js createExclusive), made as today's quarantine makes it (lib/configuration-create-state.js writeMarker,
// moveToArchive, installNoReplace), so that an install one of them cut short is finished by the other:
//   1. staged under `<file>.<pid>.<ms>.<random>.tmp`, fsynced. That is today's staged name, and the only one today's
//      continuation (releaseOwnStagedName) removes when an install stopped between its link and the removal of the staged
//      name; a staged name of any other shape would stay as the file's second name, and every later change of the file
//      would be refused.
//   2. linked to its name: a hard link never replaces, so a taken name refuses (EEXIST) — the volume's own exclusion.
//   3. the staged name removed (unlinkWithRetry, as today). One that cannot be removed leaves the file with two names.
// An install cut between 2 and 3 leaves the file with two names, and every read of it answers 'unsafe'. releaseOwnStaged is
// today's continuation's half of that boundary (lib/configuration-create-state.js releaseOwnStagedName, not exported there),
// under the same conditions, so that the adapter finishes such an install as today's continuation does.
// The marker is staged by writeFileAtomic, exactly as today's writeMarker stages it (the same steps). The archive is staged by
// an exclusive create of the bytes it is given (open 'wx', write, fsync, close): today copies the state file by the volume
// (copyFile with COPYFILE_EXCL, then an fsync) — the same names and the same durability, by other calls. Its bytes are written
// as given, never masked: today's archive is a verbatim copy of a file nobody could read, and lib/output-redaction.js is not
// applied to it.
const fs = require('node:fs');
const path = require('node:path');
const { writeFileAtomic } = require('../../lib/apply-snapshot-store.js');
const { unlinkWithRetry } = require('../../lib/safe-fs.js');

// lib/configuration-create-state.js stagedName: `<file>.<pid>.<ms>.<base36 random>.tmp`.
const stagedName = (file) => `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;

function writeVerbatim(file, data) {
  const fd = fs.openSync(file, 'wx');
  try {
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Installs `data` at `target` without replacing anything. Answers 'linked' (the file has its name, and only it), 'exists' (the
 * name was taken: nothing of this call is left) or 'staged-kept' (the file has its name AND its staged one); throws what
 * staging or linking threw for any other reason, the staged name removed where it could be.
 * @param {string} target TRUSTED: an absolute path in the records folder
 * @param {Buffer} data
 * @param {{ verbatim: boolean }} options verbatim: the archive's way of staging (above); otherwise the marker's
 */
function installStaged(target, data, { verbatim }) {
  const staged = stagedName(target);
  try {
    if (verbatim) writeVerbatim(staged, data);
    else writeFileAtomic(staged, data);
  } catch (error) {
    try { fs.unlinkSync(staged); } catch { /* a staged copy that was never installed is not evidence: today's TEMP_RE */ }
    throw error;
  }
  try { fs.linkSync(staged, target); } catch (error) {
    try { fs.unlinkSync(staged); } catch { /* as above */ }
    if (error && error.code === 'EEXIST') return 'exists';
    throw error;
  }
  try { unlinkWithRetry(fs, staged); } catch { return 'staged-kept'; }
  return 'linked';
}

/**
 * Removes the staged name an install of `target` cut between its link and the removal of that name left, and only it: answers
 * 'released', or 'none' when there is nothing of the kind. A sibling is removed only when its name is today's staged name of
 * exactly this file (one suffix) and it is the only such name of the same file; the same file by device and file id (bigint: a
 * Windows file id is 64 bits), with exactly these two names and a file id that is not 0; and its bytes are the target's (a file
 * id alone is not proof, as today's says). Anything else is left alone. Throws what inspecting or removing threw.
 * @param {string} target TRUSTED: an absolute path in the records folder
 */
function releaseOwnStaged(target) {
  let st;
  try { st = fs.lstatSync(target, { bigint: true }); } catch (error) { if (error && error.code === 'ENOENT') return 'none'; throw error; }
  if (!st.isFile() || st.nlink !== 2n || st.ino === 0n) return 'none';
  const dir = path.dirname(target);
  const pattern = new RegExp(`^${path.basename(target).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.\\d+\\.\\d+\\.[0-9a-z]*\\.tmp$`);
  const same = [];
  for (const name of fs.readdirSync(dir)) {
    if (!pattern.test(name)) continue;
    let other;
    try { other = fs.lstatSync(path.join(dir, name), { bigint: true }); } catch { continue; }
    if (other.isFile() && other.nlink === 2n && other.dev === st.dev && other.ino === st.ino) same.push(name);
  }
  if (same.length !== 1) return 'none';
  const staged = path.join(dir, same[0]);
  if (!fs.readFileSync(staged).equals(fs.readFileSync(target))) return 'none';
  unlinkWithRetry(fs, staged);
  return 'released';
}

module.exports = { installStaged, releaseOwnStaged };
