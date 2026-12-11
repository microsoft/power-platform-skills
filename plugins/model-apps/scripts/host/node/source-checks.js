'use strict';

// The open flags and the small checks the Node sources adapter (sources.js) uses, kept apart so that adapter stays within its
// module size: how a file and a folder are opened, whether descriptors can be opened through /proc, how the capture
// describes what it met at a path for this host's own diagnostics, and which listed name is a segment.

const fs = require('fs');
const { isWin, segmentOf, sameIdentity } = require('./source-names.js');

// The flags Windows does not define are 0 there: its 'checked' confinement does not rely on them.
const { O_RDONLY } = fs.constants;
const O_NOFOLLOW = fs.constants.O_NOFOLLOW || 0;
const O_DIRECTORY = fs.constants.O_DIRECTORY || 0;
const O_NONBLOCK = fs.constants.O_NONBLOCK || 0;
const FILE_FLAGS = O_RDONLY | O_NOFOLLOW | O_NONBLOCK;
const FOLDER_FLAGS = O_RDONLY | O_DIRECTORY | O_NOFOLLOW;

// Whether descriptors can be opened relative to a folder's descriptor through /proc/self/fd (Linux): the descriptor of the root,
// reached that way, must be the root itself.
function probeDescriptors(real, anchor) {
  if (process.platform !== 'linux') return false;
  let fd;
  try {
    fd = fs.openSync(real, FOLDER_FLAGS);
    const viaProc = fs.statSync(`/proc/self/fd/${fd}`, { bigint: true });
    return sameIdentity(viaProc, anchor) && sameIdentity(fs.fstatSync(fd, { bigint: true }), anchor);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch { /* closing a probe descriptor cannot fail the probe */ }
  }
}

// Why a path is a problem, for this host's own diagnostics — never in the port's answer, which carries the kind alone: 'link',
// 'hard-link', 'changed', 'name' (a spelling the capture cannot hold to one entry), 'not-a-file', 'too-large', 'no-identity',
// 'missing', or a failed call's errno code (`EACCES`). Closed and short, so it can be printed without echoing anything read.
const causeOf = (error) => {
  const code = error && error.code;
  if (code === 'ECHANGED') return 'changed';
  // An open with O_NOFOLLOW met a link put in the name's place after it was listed as something else: the entry changed. 'link'
  // is kept for a link the listing itself met, which a caller may decline to read and go on without (host/app-read-download.js).
  if (code === 'ELOOP') return 'changed';
  return typeof code === 'string' && /^E[A-Z0-9]{1,15}$/.test(code) ? code : 'unknown';
};

// What a capture met at one path: { kind: 'file' | a problem kind, cause?, identity?, unlisted? } — `unlisted` when the folder holding
// the name could not be listed, so the name was never looked at. The identity is of the entry itself (a
// link's own, never its target's), so that a later look can tell whether the name still holds the entry the capture met.
function observation(entry) {
  const st = entry.bytes ? entry.identity : entry.seen;
  const identity = st && Object.freeze({
    dev: st.dev, ino: st.ino, size: st.size, mtimeNs: st.mtimeNs, ctimeNs: st.ctimeNs,
    link: typeof st.isSymbolicLink === 'function' && st.isSymbolicLink(),
  });
  if (entry.bytes) return Object.freeze({ kind: 'file', identity });
  return Object.freeze({ kind: entry.problem, cause: entry.cause || entry.problem, identity: identity || undefined, ...(entry.unlisted ? { unlisted: true } : {}) });
}

// A Windows libuv before 1.47 (Node 20 ships 1.46.0) gives an opendir entry's name through WideCharToMultiByte, which puts U+FFFD
// (EF BF BD) in the place of an unpaired surrogate; from 1.47 the name comes as WTF-8, which segmentOf refuses. There a listed
// U+FFFD may stand for a name that is no string, which the listing cannot tell apart from a real U+FFFD, so it is taken for one:
// its prefix fails, and a name the volume does not hold is never answered for it. Compare src/win/util.c,
// uv__convert_utf16_to_utf8, at https://github.com/libuv/libuv/blob/v1.46.0/src/win/util.c and .../v1.47.0/src/win/util.c
const LOSSY_NAMES = isWin && (([major, minor]) => major === 1 && minor < 47)(process.versions.uv.split('.').map(Number));
const REPLACEMENT = Buffer.from('\ufffd', 'utf8');
// A listed entry's raw name as a segment (segmentOf), or null.
const nameOf = (raw) => (LOSSY_NAMES && raw.includes(REPLACEMENT) ? null : segmentOf(raw));

module.exports = { FILE_FLAGS, FOLDER_FLAGS, probeDescriptors, causeOf, observation, nameOf };
