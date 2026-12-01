'use strict';
// The Node binding of apply-snapshot: the envelope's logic is state/apply-snapshot.js (bound for engine/state/), pure; the members that
// mint a generation take it from the entropy port, here Node's (scripts/host/node/ports.js), so every caller keeps the API it had and
// a test that replaces crypto.randomUUID still sees its draw. What the envelope is, and why, is said there.
const { nodePorts } = require('../host/node/ports.js');
const pure = require('./state/apply-snapshot.js');

const bound = pure.createApplySnapshot(nodePorts());

module.exports = {
  SCHEMA: pure.SCHEMA,
  TEARDOWN_DEBT_REASON: pure.TEARDOWN_DEBT_REASON,
  normId: pure.normId,
  newGeneration: bound.newGeneration,
  makeEnvelope: bound.makeEnvelope,
  isEnvelope: pure.isEnvelope,
  parseEnvelope: pure.parseEnvelope,
  serializeEnvelope: pure.serializeEnvelope,
  identityMatches: pure.identityMatches,
  addDebt: pure.addDebt,
  clearDebtMatching: pure.clearDebtMatching,
  markIneligible: pure.markIneligible,
  markEligible: pure.markEligible,
  tombstone: pure.tombstone,
  isTombstoned: pure.isTombstoned,
  bumpGeneration: bound.bumpGeneration,
  generationMatches: pure.generationMatches,
  isFastPathEligible: pure.isFastPathEligible,
};
