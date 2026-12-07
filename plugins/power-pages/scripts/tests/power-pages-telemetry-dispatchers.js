'use strict';

// Binds the shared test helper in telemetry-dispatchers.js (a byte-identical copy
// kept in two plugins) to this plugin's dispatcher: the telemetry scripts hand each event to it.

const shared = require('./telemetry-dispatchers');

const DISPATCHER = 'emit-dispatcher.js';

module.exports = {
  ...shared,
  ackEnv: (ackDir, base) => shared.ackEnv(ackDir, { dispatcher: DISPATCHER, base }),
};
