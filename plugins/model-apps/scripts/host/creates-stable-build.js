'use strict';
// The Node binding of the build's stable create identities (`createIdentity: "stable-v1"`): the rules are
// engine/managed/creates-stable-build.js, made here once over the Node host's own modules. Loaded only when a spec sets the field
// (sdk-build.js requires it lazily), so a spec without it loads nothing of this and sends the requests it always sent.
//
// What the host hands the rules, with the moment each is read, as the build read them before the cut:
//   compositePortForSpec, markPreSend  creates-port.js's, taken when this module loads;
//   expectedCreateBody                 create-request-body.js's, taken when this module loads;
//   refusal()                          stable-view-refusal.js, required at each use (never loaded on a healthy create);
//   bindings(), featureContract()      managed-bindings.js and managed-feature-contract.js, required where each is read.

// Loaded in the order the build loaded them before the cut (sdk-build-entry.test.js holds an apply to the order of every module it
// loaded before): the engine modules the rules read are required here first, where the build first loaded them.
require('../../engine/context/run-scope-gates.js');
require('../../engine/managed/create-pin-scope.js');
const { createCompositePortForSpec, markPreSend } = require('../lib/creates-port.js');
require('../../engine/contract/creates-identity.js');
require('../../engine/managed/creates-local.js');
const { expectedCreateBody } = require('../lib/create-request-body.js');
const rules = require('../../engine/managed/creates-stable-build.js');

const { stableIntents, SHIPPED_KINDS, PROOF_SCHEMA } = rules;
// The functions are handed as arrows over the ones loaded above: the rules' port set calls a port with the host object as its
// receiver (engine/support/required-ports.js takePorts binds each to it), and the build called its own imports with none.
const { createStableCreates, stableViewIdentityFor } = rules.createStableBuild({
  compositePortForSpec: (...args) => createCompositePortForSpec(...args),
  markPreSend: (...args) => markPreSend(...args),
  expectedCreateBody: (...args) => expectedCreateBody(...args),
  refusal: () => require('../lib/stable-view-refusal.js'),
  bindings: () => require('../lib/managed-bindings.js'),
  featureContract: () => require('../lib/managed-feature-contract.js'),
});

// One object literal of names, as before the split: Node finds a CommonJS module's named exports for an ESM `import { name }` only
// in that shape.
module.exports = { createStableCreates, stableIntents, stableViewIdentityFor, SHIPPED_KINDS, PROOF_SCHEMA };