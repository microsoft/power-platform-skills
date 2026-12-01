'use strict';
// The `locks` key of the Node ports (scripts/host/node/ports.js composes it): the record locks of the workspace state (state-locks.js).
// Locks and files come from one backend: beside a caller's own fs the locks port refuses (state-locks.js), as the files port refuses
// its members that would write through node:fs (state-files.js).
const { createNodeStateLocks, createRefusedStateLocks, loadLeaseHelpers } = require('../state-locks.js');

/**
 * @param {{ fs?: object | null, leaseHelpersNow?: boolean, leaseHelpers?: object }} [options] `fs` and `leaseHelpersNow` as
 *   nodePorts takes them: with `leaseHelpersNow` the lease helpers are taken in this call — for a module that took them when it
 *   loaded, so the release in a lease's `finally` runs the helper taken then even if the store module's export is replaced
 *   afterwards — and without it at the port's first use. `leaseHelpers`: helpers taken already, which ports.js hands in because
 *   it makes this port on the key's first read, later than its own call.
 */
function locksPort({ fs, leaseHelpersNow: now = false, leaseHelpers } = {}) {
  if (fs !== undefined) return createRefusedStateLocks();
  return createNodeStateLocks(leaseHelpers !== undefined ? leaseHelpers : now ? loadLeaseHelpers() : undefined);
}

/** The lease helpers, taken now: for the factory (scripts/host/node/ports.js), which takes them in its call for `leaseHelpersNow`. */
function leaseHelpersNow() {
  return loadLeaseHelpers();
}

module.exports = { locksPort, leaseHelpersNow };
