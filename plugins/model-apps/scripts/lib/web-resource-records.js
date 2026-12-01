'use strict';
// The Node binding of web-resource-records: its logic is state/web-resource-records.js (bound for engine/state/), which takes its I/O as ports;
// this file hands it the Node ports (scripts/host/node/ports.js) so every caller keeps the API it had. What the module does, and why,
// is said there.
const { nodePorts } = require('../host/node/ports.js');
const { createNodeStateLocks, loadLeaseHelpers } = require('../host/node/state-locks.js');
const { createWebResourceRecords, PREFIX, SCHEMA_VERSION, MAX_BYTES } = require('./state/web-resource-records.js');

// The lease helpers are taken HERE, when this module loads, as the module took them before it was split: the release in a lease's
// `finally` then runs the helper taken at load, even if the store module's export is replaced afterwards (state-locks.js).
const {
  openUnconfirmedWebResources, readUnconfirmedWebResources, writeUnconfirmedWebResources, unconfirmedRecordPath, parseUnconfirmedWebResources,
  serializeUnconfirmedWebResources, keyOf,
} = createWebResourceRecords({ ...nodePorts(), locks: createNodeStateLocks(loadLeaseHelpers()) });

// The names are exported as one object literal of names, in the order the module had before it was split: Node finds a CommonJS
// module's named exports for an ESM `import { name }` only in that shape (a spread or a computed value hides them).
module.exports = {
  PREFIX, SCHEMA_VERSION, MAX_BYTES, openUnconfirmedWebResources, readUnconfirmedWebResources, writeUnconfirmedWebResources, unconfirmedRecordPath,
  parseUnconfirmedWebResources, serializeUnconfirmedWebResources, keyOf,
};
