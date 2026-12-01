'use strict';
// The `locks` key of the Node ports (scripts/host/node/ports.js composes it): the record locks of the workspace state (state-locks.js).
// Locks and files come from one backend: beside a caller's own fs the locks port refuses (state-locks.js), as the files port refuses
// its members that would write through node:fs (state-files.js).
const { createNodeStateLocks, createRefusedStateLocks, loadLeaseHelpers } = require('../state-locks.js');

/**
 * @param {{ fs?: object | null, leaseHelpers?: object }} [options] `leaseHelpers`: the helpers taken already (leaseHelpersNow below);
 *   without them the locks port takes them at its first use
 */
function locksPort({ fs, leaseHelpers } = {}) {
  return fs === undefined ? createNodeStateLocks(leaseHelpers) : createRefusedStateLocks();
}

/** The lease helpers, taken now: for a module that took them when it loaded (scripts/host/node/ports.js, `leaseHelpersNow`). */
function leaseHelpersNow() {
  return loadLeaseHelpers();
}

module.exports = { locksPort, leaseHelpersNow };
