'use strict';
// The Node binding of dashboard-creation-records: its logic is state/dashboard-creation-records.js (bound for engine/state/), which takes its I/O as ports;
// this file hands it the Node ports (scripts/host/node/ports.js) so every caller keeps the API it had. What the module does, and why,
// is said there.
const { nodePorts } = require('../host/node/ports.js');
const { createDashboardCreationRecords, PREFIX } = require('./state/dashboard-creation-records.js');

module.exports = { PREFIX, ...createDashboardCreationRecords(nodePorts()) };
