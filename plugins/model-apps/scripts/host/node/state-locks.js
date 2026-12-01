'use strict';
// The Node lock port the workspace-state modules take (engine/state/*.js and the feature halves): today's lock files, taken and judged exactly as before
// the modules were split — the workspace lease protocol of lib/apply-snapshot-store.js (acquireLease / releaseLease: an exclusive
// create picks one holder, a claim file makes one of several reclaimers win, a release removes only a lock that still holds its own
// token) with the holder stamped and judged by lib/process-owner.js, which needs the process table and so stays on the Node side.
//
// Locking and its Windows behaviour (a lock being deleted while another process has it open refuses a create with EPERM) must not
// change, so each member is the call the module made, moved here unchanged.
//
// WHICH HELPERS, AND WHEN THEY ARE TAKEN. Before the split, lib/record-lease.js destructured acquireLease / releaseLease and
// ownerStamp / ownerState when it loaded, so the release in its `finally` ran the function it had taken then, even if the module's
// export was replaced afterwards. A binding that loads those modules itself passes the helpers it took at ITS load (`helpers`), and
// keeps exactly that. Without `helpers` (the factory scripts/host/node/ports.js), they are taken on first use and kept: a load-time
// require would be a cycle, since apply-snapshot-store.js is itself bound through these ports — and a lease is always taken before it
// is released, so a release never looks a helper up later than its take did.

function loadLeaseHelpers() {
  const { acquireLease, releaseLease } = require('../../lib/apply-snapshot-store.js');
  const { ownerStamp, ownerState } = require('../../lib/process-owner.js');
  return { acquireLease, releaseLease, ownerStamp, ownerState };
}

/**
 * @param {{ acquireLease: Function, releaseLease: Function, ownerStamp: Function, ownerState: Function }} [helpers]
 */
function createNodeStateLocks(helpers) {
  let taken = helpers || null;
  const lease = () => taken || (taken = loadLeaseHelpers());
  return Object.freeze({
    // A record's own lock, `<record file>.lock` (state/record-lease.js): taken over only from a holder PROVEN gone, never by age.
    takeRecordLock(root, lockFile, owner) {
      const { acquireLease, ownerStamp, ownerState } = lease();
      return acquireLease(root, { file: lockFile, stamp: ownerStamp(owner), isStale: (held) => ownerState(held, owner).state === 'gone' });
    },
    release: (handle) => lease().releaseLease(handle),
    // A synchronous pause: a record is written synchronously from inside a build step, and that step waits for it whatever else the
    // process could do meanwhile. Whether a host's thread may block at all is the host's to say, so the pause is a port member.
    pauseSync: (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); },
  });
}

// The locks port beside a files port over a caller's own fs (host/node/ports.js): the lease helpers lock through node:fs, so a lock
// taken there would make the real workspace folder and a real `.lock` for a record kept in another store — one operation over two
// backends. There is no lock of that store to take, so the take is refused before anything is made; the pause is only a wait.
function createRefusedStateLocks() {
  return Object.freeze({
    takeRecordLock() {
      throw Object.assign(new TypeError("locks.takeRecordLock cannot run beside a caller's own fs: its Node helper locks through node:fs, so the operation would reach two stores"), { code: 'PORT_UNSUPPORTED' });
    },
    release: () => undefined,
    pauseSync: (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); },
  });
}

module.exports = { createNodeStateLocks, createRefusedStateLocks, loadLeaseHelpers };
