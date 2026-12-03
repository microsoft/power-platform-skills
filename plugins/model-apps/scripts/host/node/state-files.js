'use strict';
// The Node file port the workspace-state modules take (engine/state/*.js and the feature halves): today's exact file calls on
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
// A CALLER'S OWN `fs` (page-turn-store.js and build-journal.js accept one, for tests) replaces `node:fs` for EVERY member that touches
// a file, and is taken whenever it is given at all — `null` included, which then fails as the modules failed before the split
// (`Cannot read properties of null`), instead of quietly falling back to the real disk. One operation never inspects one store and
// writes another: a member whose Node helper cannot take a caller's `fs` (the atomic write, which renames through `node:fs`; the
// app-source resolver) refuses, rather than reaching the real disk for that one step.
//
// NO COMPARE-AND-SET. This port has no readVersioned / writeIfVersion, so it does not claim a compare-and-set, and a module that merges
// only where a store offers one (features/views/default-view-holds.js) takes its released read and atomic replace here. On a folder of files
// the compare and the write are only one step under a lock, and the lock this port once took for that was taken out: each patch of it
// opened a new way to lose a hold or to block every later one, on the route that runs in production.
const nodeFs = require('node:fs');
const path = require('node:path');

function createNodeStateFiles({ fs: customFs } = {}) {
  const own = customFs !== undefined;
  const fs = () => (own ? customFs : nodeFs);
  // safe-fs.js reads `opts.fs` with `||`, so a `null` handed on would write to the real disk; it fails here instead, as a read does.
  const ownFs = () => {
    if (customFs === null || typeof customFs !== 'object') throw new TypeError(`Cannot read properties of ${customFs} (the files port was given ${customFs} as its fs)`);
    return customFs;
  };
  const withFs = (options) => (own ? { ...options, fs: ownFs() } : options);
  const refuse = (member) => () => {
    throw Object.assign(new TypeError(`files.${member} cannot run on a caller's own fs: its Node helper writes through node:fs, so the operation would reach two stores`), { code: 'PORT_UNSUPPORTED' });
  };
  return Object.freeze({
    // Path math is the host's: a Windows host joins with '\\' and resolves a drive, a POSIX one does not, and the messages the
    // modules print name the path exactly as today.
    join: (...parts) => path.join(...parts),
    resolve: (...parts) => path.resolve(...parts),
    // `base` resolved against the working folder, then the parts joined to it: one member, because a caller that did both in one
    // expression read path.join before path.resolve (managed-fragments.js), and two members would read them the other way round.
    joinResolved: (base, ...parts) => path.join(path.resolve(base), ...parts),
    basename: (p, ext) => (ext === undefined ? path.basename(p) : path.basename(p, ext)),
    dirname: (p) => path.dirname(p),
    readText: (file) => fs().readFileSync(file, 'utf8'),
    readBytes: (file) => fs().readFileSync(file),
    lstat: (file) => fs().lstatSync(file),
    readdir: (dir) => fs().readdirSync(dir),
    readdirEntries: (dir) => fs().readdirSync(dir, { withFileTypes: true }),
    unlink: (file) => fs().unlinkSync(file),
    mkdirp: (dir) => fs().mkdirSync(dir, { recursive: true }),
    writeAtomic: own ? refuse('writeAtomic') : (file, text, options) => require('../../lib/apply-snapshot-store.js').writeFileAtomic(file, text, options),
    appendSafe: (file, text) => require('../../lib/safe-fs.js').appendFileSafe(file, text, ...(own ? [withFs(undefined)] : [])),
    removeSafe: (file) => require('../../lib/safe-fs.js').removeFileSafe(file, ...(own ? [withFs(undefined)] : [])),
    writeSafe: (file, text, options) => require('../../lib/safe-fs.js').writeFileSafe(file, text, withFs(options)),
    safeDir: (dir, options) => require('../../lib/safe-fs.js').assertSafeOutputDir(dir, withFs(options)),
    // An exclusive create that never writes over a name holding anything (lib/exclusive-file.js says what it answers, and why it looks
    // before and after the open); written through the output guard, as writeSafe writes.
    createNew: (file, text) => require('../../lib/exclusive-file.js').createExclusiveFile(fs(), file, text, (data) => require('../../lib/output-redaction.js').redactFileData(data)),
    appSource: own ? refuse('appSource') : (rootDir, file) => require('../../lib/app-source-path.js').resolveAppSource(rootDir, file),
  });
}

module.exports = { createNodeStateFiles };
