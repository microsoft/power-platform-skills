'use strict';
// The Node lock port the workspace-state modules take (scripts/lib/state/*.js): today's lock files, taken and judged exactly as before
// the modules were split — the workspace lease protocol of lib/apply-snapshot-store.js (acquireLease / releaseLease: an exclusive
// create picks one holder, a claim file makes one of several reclaimers win, a release removes only a lock that still holds its own
// token) with the holder stamped and judged by lib/process-owner.js, which needs the process table and so stays on the Node side.
//
// Locking and its Windows behaviour (a lock being deleted while another process has it open refuses a create with EPERM) must not
// change, so each member is the call the module made, moved here unchanged. The helpers are required lazily, at call time:
// apply-snapshot-store.js is itself bound through these ports, so a load-time require would be a cycle.

function createNodeStateLocks() {
  return Object.freeze({
    // A record's own lock, `<record file>.lock` (lib/state/record-lease.js): taken over only from a holder PROVEN gone, never by age.
    takeRecordLock(root, lockFile, owner) {
      const { acquireLease } = require('../../lib/apply-snapshot-store.js');
      const { ownerStamp, ownerState } = require('../../lib/process-owner.js');
      return acquireLease(root, { file: lockFile, stamp: ownerStamp(owner), isStale: (held) => ownerState(held, owner).state === 'gone' });
    },
    release: (lease) => require('../../lib/apply-snapshot-store.js').releaseLease(lease),
    // A synchronous pause: a record is written synchronously from inside a build step, and that step waits for it whatever else the
    // process could do meanwhile. Whether a host's thread may block at all is the host's to say, so the pause is a port member.
    pauseSync: (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); },
  });
}

module.exports = { createNodeStateLocks };
