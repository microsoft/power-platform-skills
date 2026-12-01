'use strict';
// The Node binding of apply-snapshot: the envelope's logic is state/apply-snapshot.js (bound for engine/state/), pure; the members that
// mint a generation take it from the entropy port, here Node's (scripts/host/node/ports.js), so every caller keeps the API it had and
// a test that replaces crypto.randomUUID still sees its draw. What the envelope is, and why, is said there.
const { nodePorts } = require('../host/node/ports.js');
const {
  createApplySnapshot, SCHEMA, TEARDOWN_DEBT_REASON, normId, isEnvelope, parseEnvelope, serializeEnvelope, identityMatches, addDebt, clearDebtMatching,
  markIneligible, markEligible, tombstone, isTombstoned, generationMatches, isFastPathEligible,
} = require('./state/apply-snapshot.js');

const { newGeneration, makeEnvelope, bumpGeneration } = createApplySnapshot(nodePorts());

// The names are exported as one object literal of names, in the order the module had before it was split: Node finds a CommonJS
// module's named exports for an ESM `import { name }` only in that shape (a spread or a computed value hides them).
module.exports = {
  SCHEMA, TEARDOWN_DEBT_REASON, normId, newGeneration, makeEnvelope, isEnvelope, parseEnvelope, serializeEnvelope, identityMatches, addDebt,
  clearDebtMatching, markIneligible, markEligible, tombstone, isTombstoned, bumpGeneration, generationMatches, isFastPathEligible,
};
