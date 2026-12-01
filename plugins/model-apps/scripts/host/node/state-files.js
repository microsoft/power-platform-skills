'use strict';
// The Node file port the workspace-state modules take (scripts/lib/state/*.js, bound for engine/state/): today's exact file calls on
// the workspace folder, behind one object, so the logic that decides what to read and write runs without Node and a host that keeps
// those records elsewhere hands its own object with the same members.
//
// WHY A FORWARDER, NOT THE `records` PORT. The engine's `records` port (engine/ports/records.js, with its Node adapter in records.js
// beside this file) is the target, but no caller is switched to it yet: switching a record family needs its own parity, mixed-writer
// and killed-write proofs on every platform (docs/architecture/guardrails.md, "Nothing is switched"). Until then the state modules keep
// today's behaviour exactly, so each member here is the one Node call the module made before it was split — same arguments, same
// order, same thrown errors (an `ENOENT` still arrives as an error with that `code`, and the callers still branch on it).
//
// Every member reaches `fs` (and the helpers) through the module object AT CALL TIME, never a reference taken at load: tests replace
// `fs.renameSync`, `fs.readFileSync`, … with `t.mock.method(fs, …)` to simulate a sharing violation or a torn write, and a forwarder
// that captured the function at load would bypass them. The helpers are required lazily for the same reason, and because
// apply-snapshot-store.js is itself bound through these ports, so a load-time require would be a cycle.
//
// `fs` (optional) is a caller's own fs-shaped object (page-turn-store.js accepts one for tests); it replaces `node:fs` for the
// members that read or write, as the module used it before.
const nodeFs = require('node:fs');
const path = require('node:path');

function createNodeStateFiles({ fs: customFs } = {}) {
  const fs = () => customFs || nodeFs;
  return Object.freeze({
    // Path math is the host's: a Windows host joins with '\\' and resolves a drive, a POSIX one does not, and the messages the
    // modules print name the path exactly as today.
    join: (...parts) => path.join(...parts),
    resolve: (...parts) => path.resolve(...parts),
    basename: (p, ext) => (ext === undefined ? path.basename(p) : path.basename(p, ext)),
    dirname: (p) => path.dirname(p),
    readText: (file) => fs().readFileSync(file, 'utf8'),
    readBytes: (file) => fs().readFileSync(file),
    lstat: (file) => fs().lstatSync(file),
    readdir: (dir) => fs().readdirSync(dir),
    readdirEntries: (dir) => fs().readdirSync(dir, { withFileTypes: true }),
    unlink: (file) => fs().unlinkSync(file),
    mkdirp: (dir) => fs().mkdirSync(dir, { recursive: true }),
    writeAtomic: (file, text, options) => require('../../lib/apply-snapshot-store.js').writeFileAtomic(file, text, options),
    appendSafe: (file, text) => require('../../lib/safe-fs.js').appendFileSafe(file, text),
    removeSafe: (file) => require('../../lib/safe-fs.js').removeFileSafe(file),
    writeSafe: (file, text, options) => require('../../lib/safe-fs.js').writeFileSafe(file, text, customFs ? { ...options, fs: customFs } : options),
    safeDir: (dir, options) => require('../../lib/safe-fs.js').assertSafeOutputDir(dir, options),
    appSource: (rootDir, file) => require('../../lib/app-source-path.js').resolveAppSource(rootDir, file),
  });
}

module.exports = { createNodeStateFiles };
