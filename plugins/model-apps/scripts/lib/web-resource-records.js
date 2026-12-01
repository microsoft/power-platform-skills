'use strict';
// The Node binding of web-resource-records: its logic is state/web-resource-records.js (bound for engine/state/), which takes its I/O as ports;
// this file hands it the Node ports (scripts/host/node/ports.js) so every caller keeps the API it had. What the module does, and why,
// is said there.
const { nodePorts } = require('../host/node/ports.js');
const { createWebResourceRecords, PREFIX, SCHEMA_VERSION, MAX_BYTES } = require('./state/web-resource-records.js');

module.exports = { PREFIX, SCHEMA_VERSION, MAX_BYTES, ...createWebResourceRecords(nodePorts()) };
