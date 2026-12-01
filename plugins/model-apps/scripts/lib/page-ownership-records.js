'use strict';
// The Node binding of page-ownership-records: its logic is state/page-ownership-records.js (bound for engine/state/), which takes its I/O as ports;
// this file hands it the Node ports (scripts/host/node/ports.js) so every caller keeps the API it had. What the module does, and why,
// is said there.
const { nodePorts } = require('../host/node/ports.js');
const { createPageOwnershipRecords, PREFIX } = require('./state/page-ownership-records.js');

const {
  environmentFingerprint, workspaceRoot, readPageOwnership, recordPageCreation, recordPagePending, recordPageVerdict, readPendingCreations,
  completePendingCreations, recordPageTeardown, creationIds, completePageDeletions, checkPageOwnershipClearable,
} = createPageOwnershipRecords(nodePorts());

// The names are exported as one object literal of names, in the order the module had before it was split: Node finds a CommonJS
// module's named exports for an ESM `import { name }` only in that shape (a spread or a computed value hides them).
module.exports = {
  PREFIX, environmentFingerprint, workspaceRoot, readPageOwnership, recordPageCreation, recordPagePending, recordPageVerdict, readPendingCreations,
  completePendingCreations, recordPageTeardown, creationIds, completePageDeletions, checkPageOwnershipClearable,
};
