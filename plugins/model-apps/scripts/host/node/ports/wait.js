'use strict';
// The `wait` key of the Node ports: `wait(ms)`, a promise that settles after about `ms` milliseconds. `setTimeout` is looked up when a
// wait starts, not taken when the port is made, so a test that replaces the global timer still sees each wait.
function waitPort() {
  return Object.freeze({ wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) });
}

module.exports = { waitPort };
