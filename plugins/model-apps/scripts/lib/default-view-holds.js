'use strict';
// The Node binding of default-view-holds: its logic is state/default-view-holds.js (bound for engine/state/), which takes its I/O as ports;
// this file hands it the Node ports (scripts/host/node/ports.js) so every caller keeps the API it had. What the module does, and why,
// is said there.
const { nodePorts } = require('../host/node/ports.js');
const { createDefaultViewHolds } = require('./state/default-view-holds.js');

module.exports = { ...createDefaultViewHolds(nodePorts()) };
