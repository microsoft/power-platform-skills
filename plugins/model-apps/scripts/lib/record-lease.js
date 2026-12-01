'use strict';
// The Node binding of record-lease: its logic is state/record-lease.js (bound for engine/state/), which takes its I/O as ports;
// this file hands it the Node ports (scripts/host/node/ports.js) so every caller keeps the API it had. What the module does, and why,
// is said there.
const { nodePorts } = require('../host/node/ports.js');
const { createRecordLease, LEASE_ATTEMPTS, LEASE_WAIT_MS } = require('./state/record-lease.js');

module.exports = { LEASE_ATTEMPTS, LEASE_WAIT_MS, ...createRecordLease(nodePorts()) };
