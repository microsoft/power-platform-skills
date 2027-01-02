'use strict';
// The Node binding of page-ownership-records: its logic is engine/state/page-ownership-records.js, which takes its I/O as ports;
// this file hands it the Node ports (scripts/host/node/ports.js) so every caller keeps the API it had. What the module does, and why,
// is said there.
const { nodePorts } = require('./node/ports.js');
const { createPageOwnershipRecords, PREFIX } = require('../../engine/state/page-ownership-records.js');

// This user's own account of what their builds made (made-here-account.js), handed in by each composition that writes or judges these records (sdk-build.js,
// sdk-teardown.js, made-here-account.js): most callers of this module want its fingerprint alone, and the account's folder work is not theirs to load.
// It comes as a function, called when a record is first written or judged.
let account = () => null;
const useAccount = (load) => { account = load; };

const {
  environmentFingerprint, workspaceRoot, readPageOwnership, recordPageCreation, recordPagePending, recordPageVerdict, readPendingCreations,
  completePendingCreations, recordPageTeardown, creationIds, completePageDeletions, checkPageOwnershipClearable, noteAppMade, expectNotes, appMadeHere,
} = createPageOwnershipRecords(Object.create(nodePorts(), { account: { get: () => account() } })); // not a copy: the ports load what they bind only when read

// The names are exported as one object literal of names, in the order the module had before it was split: Node finds a CommonJS
// module's named exports for an ESM `import { name }` only in that shape (a spread or a computed value hides them).
module.exports = {
  PREFIX, environmentFingerprint, workspaceRoot, readPageOwnership, recordPageCreation, recordPagePending, recordPageVerdict, readPendingCreations,
  completePendingCreations, recordPageTeardown, creationIds, completePageDeletions, checkPageOwnershipClearable, noteAppMade, expectNotes, appMadeHere, useAccount,
};
