'use strict';
// The `clock` key of the Node ports (scripts/host/node/ports.js composes it). `Date.now()` is read when the clock is asked, not taken
// once when the port is made (createNodeClock's default): tests replace it with mock timers after the ports exist.
const { createNodeClock } = require('../clock.js');

function clockPort() {
  return createNodeClock({ now: () => Date.now() });
}

module.exports = { clockPort };
