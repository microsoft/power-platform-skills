'use strict';
// The Node binding of the plain pass-through create port: its logic is engine/managed/creates-passthrough.js, which takes its id
// source as a port; this file hands it Node's entropy (scripts/host/node/ports.js `entropy.uuid`) when the caller supplies none, so
// every caller keeps the API it had. What the port does, and why, is said there.
const { nodePorts } = require('../host/node/ports.js');
const engine = require('../../engine/managed/creates-passthrough.js');

// `entropy.uuid` calls crypto.randomUUID through the module object at each call (scripts/host/node/ports.js says why), where the
// module before the split took the function once at load: the ids are the same kind either way, and no caller relies on the timing.
const { entropy } = nodePorts();

function createPassthroughCreates({ newId = entropy.uuid } = {}) {
  return engine.createPassthroughCreates({ newId });
}

const { portProtects, portIdentityFor } = engine;

// One object literal of names, as before the split: Node finds a CommonJS module's named exports for an ESM `import { name }` only
// in that shape.
module.exports = { createPassthroughCreates, portProtects, portIdentityFor };