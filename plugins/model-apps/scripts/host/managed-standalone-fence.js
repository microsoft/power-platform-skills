'use strict';
// The Node binding of the standalone managed fence: its logic is engine/managed/managed-standalone-fence.js, which takes the managed
// binding store, the publication barriers, the workspace rule and the files it reads as hand-ins; this file hands it the Node ones, so
// every caller keeps the API it had. What the fence is, and why, is said there.
const fs = require('fs');
const path = require('path');
const { PREFIX, CODES, openManagedContext, isStoreEnvironment } = require('../lib/managed-bindings.js');
const { createPublicationBarrier, createWithholdAllBarrier } = require('../lib/publication-barrier.js');
const { applyWorkspaceOf } = require('../lib/app-operation-lease.js');
const { makeStandaloneFence, APP_WRITE_WITHHELD } = require('../../engine/managed/managed-standalone-fence.js');

// Taken when this module loads and found when called, as the module took and found them before it moved: the store's prefix and codes,
// the discovery, the environment rule, the two barrier constructors (the ones lib/publication-barrier.js made over its Node adapters
// when it loaded) and the workspace rule are what those modules exported at this module's load (a later replacement is not seen), each
// handed as an arrow that calls it bare, as the module's destructured names called it; the `fs` and `path` members are read at each
// call, with their module as the receiver (a test's `t.mock.method(fs, 'readdirSync')` is seen).
const {
  openStandaloneManagedFence, assertStandaloneAppWrite, openStandaloneAppWriteFence, rereadManagedFence, createUnreadableStoreBarrier,
} = makeStandaloneFence({
  bindings: { PREFIX, CODES, openManagedContext: (...args) => openManagedContext(...args), isStoreEnvironment: (...args) => isStoreEnvironment(...args) },
  barriers: { createPublicationBarrier: (...args) => createPublicationBarrier(...args), createWithholdAllBarrier: (...args) => createWithholdAllBarrier(...args) },
  leases: { workspaceOf: (...args) => applyWorkspaceOf(...args) },
  files: {
    readdir: (dir) => fs.readdirSync(dir),
    readText: (file) => fs.readFileSync(file, 'utf8'),
    join: (...parts) => path.join(...parts),
    resolve: (...parts) => path.resolve(...parts),
    dirname: (p) => path.dirname(p),
  },
});

// One object literal of names, in the order the module had before it moved: Node finds a CommonJS module's named exports for an
// ESM `import { name }` only in that shape (scripts/tests/old-path-esm-exports.test.js).
module.exports = { openStandaloneManagedFence, assertStandaloneAppWrite, openStandaloneAppWriteFence, rereadManagedFence, createUnreadableStoreBarrier, APP_WRITE_WITHHELD };
