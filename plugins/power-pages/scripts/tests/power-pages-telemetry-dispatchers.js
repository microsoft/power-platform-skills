'use strict';

// Binds the shared test helper in telemetry-dispatchers.js (a byte-identical copy
// kept in two plugins) to this plugin's dispatcher: the telemetry scripts hand each event to it.

const shared = require('./telemetry-dispatchers');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DISPATCHER = 'emit-dispatcher.js';
const ackEnv = (ackDir, base) => shared.ackEnv(ackDir, { dispatcher: DISPATCHER, base });

// File creation is not a completion signal: the dispatcher can hold a probe
// open before it writes its JSON. Use its exit acknowledgement, not parse retries.
function withProbeDispatcher(configDir, spawn, base = process.env) {
  const acks = fs.mkdtempSync(path.join(configDir, 'dispatcher-'));
  const result = spawn(ackEnv(acks, base));
  const options = { timeoutMs: 20_000 };
  assert.equal(shared.waitForDispatchers(acks, options), 1,
    result.error || result.stderr || 'expected one probe dispatcher');
  shared.removeAfterDispatchers(acks, [acks], options);
  return result;
}

module.exports = {
  ...shared,
  ackEnv, withProbeDispatcher,
};
