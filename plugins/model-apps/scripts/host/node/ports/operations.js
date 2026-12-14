'use strict';
// The `operations` key of the Node ports: what a data fix (engine/data/fix-runner.js) does to its operation folder beyond reading it -
// files only the current user can read (host/private-folder.js; a result, which comes in parts, through host/private-file-parts.js), the plan's folder made
// exclusively, the lease on the environment and table (host/apply-snapshot-store.js, stamped and judged by host/process-owner.js: see acquireLease below), an app's build lease
// (host/app-operation-lease.js) - and the platform, which decides whether the lease scope folds a workspace path's case.
// scripts/host/node/ports.js does NOT compose this key: private-folder.js reaches child_process (icacls on Windows) and the build lease
// the process-owner checks, which no other importer of the factory reaches. Each member requires its module and reads it when called,
// not when the port is made.

function operationsPort() {
  const made = new Map();
  return Object.freeze({
    exists: (file) => require('node:fs').existsSync(file),
    // Not recursive: a plan folder that is there already is an EEXIST, as a plan id must name a fresh folder. It is made by the module that makes it private, and is private before this
    // returns: a folder that module has itself just made is the one it can lock down with a single call (host/private-folder.js makePrivateFolder).
    mkdirNew: (dir) => { require('../../private-folder.js').makePrivateFolder(dir); },
    // A text is written in one go; anything else is the text in PARTS (an iterable of strings: a data fix's result), written a part at a time to `<name>.partial`, which gets its name once it is whole.
    createPrivate: (dir, name, text) => {
      return typeof text === 'string' ? require('../../private-folder.js').createPrivateFile(dir, name, text) : require('../../private-file-parts.js').createPrivateFileInParts(dir, name, text);
    },
    // A record added to the end of a private file (a data fix's batch journal), on the disk before this returns. The first record for a file makes it, exclusively and private; each later one
    // is added only to that same file - `made` holds each made file's identity (host/private-file-parts.js appendPrivateFile).
    appendPrivate: (file, text) => { require('../../private-file-parts.js').appendPrivateFile(file, text, { made }); },
    // Each whole line of a file, a chunk at a time (a data fix's batch journal, read back to settle a send its process did not live to finish); true when the file ended with a whole line.
    readLines: (file, onLine) => require('../../private-file-parts.js').readLinesFile(file, onLine),
    // The lease is the workspace lease's protocol (host/apply-snapshot-store.js acquireLease) with what a data fix needs of it:
    //   stamp, isStale    the lock and its claims hold the owner record of host/process-owner.js, and one is taken over, or gone past, only from a process PROVEN gone: on this machine, in this
    //                     pid space. A record that cannot be judged (another machine's, a damaged one) is kept. A lock or claim in the form an earlier version wrote - { "pid": 4242,
    //                     "at": 1760483934512, "rnd": "k3j9x" }, no machine in it - is judged as that version judged it: gone when no process here has the pid.
    //   publishWhole      a lock or claim holds its token from the moment it has its name, and a take-over renames a whole token over the stale lock, so none is ever left naming nobody by a writer of this version;
    //   unreadableByAge   one that holds no token all the same (an earlier version's, or made where a file cannot be given a second name) is taken over by its age alone, as before;
    //   passDeadClaims    a lock left by a run that is gone is taken over even when a writer that was taking it over is gone too (host/lease-claims.js). The lease is in the data fix's own
    //                     folder (`<app folder>/.data-fix`), which nothing else reads by name, so the next claims in line (`<lock>.reclaim.1`, ...) are nobody else's to account for.
    acquireLease: (root, options) => {
      const { ownerStamp, ownerState, isOwnerStamp, processAlive } = require('../../process-owner.js');
      const earlierForm = (held) => !!held && typeof held === 'object' && held.v === undefined && typeof held.pid === 'number' && typeof held.at === 'number';
      const isStale = (held) => (isOwnerStamp(held) ? ownerState(held).state === 'gone' : earlierForm(held) && !processAlive(held.pid));
      const lease = require('../../apply-snapshot-store.js').acquireLease(root, { ...options, stamp: ownerStamp(), isStale, publishWhole: true, unreadableByAge: true, passDeadClaims: true });
      // What writers that were stopped left staged beside the lock goes with the take that succeeds (host/lease-claims.js): a staged file of a writer that is gone - and one that holds THIS
      // take's token: its own staged file, when removing it after the lock had its name did not work (a take-over renames its staged file over the lock, so none is left by one that worked).
      if (lease.ok) require('../../lease-claims.js').removeStagedLeftovers(lease.path, (owner, raw) => raw === lease.token || isStale(owner));
      return lease;
    },
    releaseLease: (lease) => require('../../apply-snapshot-store.js').releaseLease(lease),
    withAppBuildLease: (args, operation) => require('../../app-operation-lease.js').withAppBuildLease(args, operation),
    applyWorkspaceOf: (args) => require('../../app-operation-lease.js').applyWorkspaceOf(args),
    platform: () => process.platform,
  });
}

module.exports = { operationsPort };
