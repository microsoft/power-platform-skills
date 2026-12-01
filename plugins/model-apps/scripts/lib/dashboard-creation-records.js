'use strict';
// The Node binding of dashboard-creation-records: its logic is state/dashboard-creation-records.js (bound for engine/state/), which takes its I/O as ports;
// this file hands it the Node ports (scripts/host/node/ports.js) so every caller keeps the API it had. What the module does, and why,
// is said there.
const { nodePorts } = require('../host/node/ports.js');
const { createNodeStateLocks, loadLeaseHelpers } = require('../host/node/state-locks.js');
const { createDashboardCreationRecords, PREFIX } = require('./state/dashboard-creation-records.js');

// The lease helpers are taken HERE, when this module loads, as the module took them before it was split: the release in a lease's
// `finally` then runs the helper taken at load, even if the store module's export is replaced afterwards (state-locks.js).
const {
  openDashboardCreations, readDashboardCreations, writeDashboardCreations, dashboardCreationRecordPath, readRecordFile, writeRecordFile,
} = createDashboardCreationRecords({ ...nodePorts(), locks: createNodeStateLocks(loadLeaseHelpers()) });

// The names are exported as one object literal of names, in the order the module had before it was split: Node finds a CommonJS
// module's named exports for an ESM `import { name }` only in that shape (a spread or a computed value hides them).
module.exports = {
  PREFIX, openDashboardCreations, readDashboardCreations, writeDashboardCreations, dashboardCreationRecordPath, readRecordFile, writeRecordFile,
};
