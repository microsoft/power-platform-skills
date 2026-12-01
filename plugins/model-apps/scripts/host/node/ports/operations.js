'use strict';
// The `operations` key of the Node ports: what a data fix (engine/data/fix-runner.js) does to its operation folder beyond reading it —
// files only the current user can read (lib/private-folder.js), the plan's folder made exclusively, the lease on the environment and
// table (lib/apply-snapshot-store.js, with its default owner stamp: the lock records a pid and a time), an app's build lease
// (lib/app-operation-lease.js) — and the platform, which decides whether the lease scope folds a workspace path's case.
// scripts/host/node/ports.js does NOT compose this key: private-folder.js reaches child_process (icacls on Windows) and the build lease
// the process-owner checks, which no other importer of the factory reaches. Each member requires its module and reads it when called,
// not when the port is made.

function operationsPort() {
  return Object.freeze({
    exists: (file) => require('node:fs').existsSync(file),
    // Not recursive: a plan folder that is there already is an EEXIST, as a plan id must name a fresh folder.
    mkdirNew: (dir) => require('node:fs').mkdirSync(dir),
    createPrivate: (dir, name, text) => require('../../../lib/private-folder.js').createPrivateFile(dir, name, text),
    acquireLease: (root, options) => require('../../../lib/apply-snapshot-store.js').acquireLease(root, options),
    releaseLease: (lease) => require('../../../lib/apply-snapshot-store.js').releaseLease(lease),
    withAppBuildLease: (args, operation) => require('../../../lib/app-operation-lease.js').withAppBuildLease(args, operation),
    applyWorkspaceOf: (args) => require('../../../lib/app-operation-lease.js').applyWorkspaceOf(args),
    platform: () => process.platform,
  });
}

module.exports = { operationsPort };
