'use strict';
// The Node binding of the create ports with stable identities: their rules are engine/managed/creates-port.js, which takes the plain
// pass-through maker (createPassthroughCreates) from the host that makes the ports; this file hands it the Node one
// (lib/creates-passthrough.js, over Node's entropy when the caller names no id source), taken here at load as before, and makes the
// one set of ports every caller in this process shares. What the ports do, and why, is said there.
const { createPassthroughCreates } = require('./creates-passthrough.js');
const rules = require('../../engine/managed/creates-port.js');

const {
  markPreSend,
  createIntentCatalog,
  primaryDispatchEvidence,
  interpretPushResult,
  interpretCompositePush,
  ALREADY_EXISTS,
} = rules;
const { createCreatesPort, createCreatesPortForSpec, createCompositeCreatesPort, createCompositePortForSpec } = rules.createCreatesPorts({ createPassthroughCreates });

// One object literal of names, as before the split: Node finds a CommonJS module's named exports for an ESM `import { name }` only
// in that shape.
module.exports = {
  markPreSend,
  createCreatesPort,
  createCreatesPortForSpec,
  createIntentCatalog,
  primaryDispatchEvidence,
  interpretPushResult,
  interpretCompositePush,
  createCompositeCreatesPort,
  createCompositePortForSpec,
  ALREADY_EXISTS,
};