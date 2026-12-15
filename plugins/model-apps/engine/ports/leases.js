'use strict';
// The `leases` port: the build's locks, as the writer (engine/ports/writer.js WriterPorts) reaches them.
//
//   workspaceOf(opts) -> string
//     The workspace an apply of these options works in: `opts.workspaceDir` when given, else the `.maker-workspace` folder of
//     `opts.appDir` (the current folder when neither is given). Pure: reads only those two options.
//   withBuild({ workspaceDir, appUniqueName, buildLease?, warn? }, operation) -> Promise<result of operation>
//     Runs `operation(capability)` holding the app's build lease in that workspace, and lets it go when the operation settles (either
//     way). A second build of the same app in the same workspace, while one holds the lease, is refused before its operation runs:
//     a BuildHalt (engine/transport/halt.js) coded `build-locked`. A caller that already holds the lease hands its capability as
//     `buildLease`: the operation runs under it, nothing is taken, and the caller lets it go; a capability this port did not make, or one
//     already let go, is refused with `build-lease-invalid`. The capability is an opaque frozen object: only this port can read it.
//   acquirePages(workspaceDir, appUniqueName, { warn? }) -> { release() }
//     Takes the app's pages lease, synchronously, until `release()`. A second take of the same app's pages lease while one is held is
//     refused: a BuildHalt coded `pages-locked`.
//   isBuildActive(capability, workspaceDir, appUniqueName) -> boolean
//     Whether `capability` is a build lease of this port, still held, for that workspace and app. Never throws: anything else is false.
//
// The Node implementation is scripts/host/app-operation-lease.js (held in files beside the workspace, so the locks hold across processes);
// the in-memory one, engine/tests/helpers/memory-leases.js. Conformance: engine/tests/port-conformance/leases.js.

const { requirePorts } = require('../support/required-ports.js');

const LEASE_METHODS = Object.freeze(['workspaceOf', 'withBuild', 'acquirePages', 'isBuildActive']);

// The refusals a conforming port answers with (BuildHalt `code`s), shared by both implementations and the conformance cases.
const LEASE_CODES = Object.freeze({ BUILD_LOCKED: 'build-locked', BUILD_LEASE_INVALID: 'build-lease-invalid', PAGES_LOCKED: 'pages-locked' });

/**
 * Refuse a `leases` port missing a method: a TypeError coded PORT_MISSING naming each.
 * @param {string} where
 * @param {object} leases
 */
function requireLeases(where, leases) {
  requirePorts(where, { leases }, { leases: LEASE_METHODS });
}

module.exports = { LEASE_METHODS, LEASE_CODES, requireLeases };
