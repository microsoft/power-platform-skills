'use strict';
// Moved to engine/contract/command-state-contract.js (the fixed vocabulary of a modern command button's row state, the checked wording
// of a service answer) and engine/contract/command-state-approvals.js (the approval keys). This path binds both for the library callers
// that still require it here, every export in the same order.
//
// The one thing the engine takes that it cannot have: the URL parser the approval keys read the environment's origin with. It is
// Node's WHATWG parser through contract-host.js parseUrlFacts, the same parse the engine's url port answers (and the one `new URL`
// gave here before), so every approval key a maker was shown still names the same row.
const engine = require('../../engine/contract/command-state-contract.js');
const approvals = require('../../engine/contract/command-state-approvals.js');
const { parseUrlFacts } = require('../lib/contract-host.js');

const url = Object.freeze({ parse: parseUrlFacts });

module.exports = {
  LOCATION_BY_BAR: engine.LOCATION_BY_BAR, BAR_BY_LOCATION: engine.BAR_BY_LOCATION, UNSUPPORTED_BAR: engine.UNSUPPORTED_BAR,
  ROW_VERSION: engine.ROW_VERSION, ROW_SELECT: engine.ROW_SELECT, REASONS: engine.REASONS, CODE_BY_REASON: engine.CODE_BY_REASON,
  codeForReasons: engine.codeForReasons, canonicalRowId: engine.canonicalRowId, guidOf: engine.guidOf, CommandStateError: engine.CommandStateError,
  serviceAnswerText: engine.serviceAnswerText, SERVICE_PROBLEMS: engine.SERVICE_PROBLEMS, SERVICE_FIELDS: engine.SERVICE_FIELDS,
  withCheckedDisplay: engine.withCheckedDisplay, checkedDisplay: engine.checkedDisplay,
  COMMAND_STATES_MIN_VERSION: engine.COMMAND_STATES_MIN_VERSION, WIRE_FLAG: engine.WIRE_FLAG, SPEC_FLAG: engine.SPEC_FLAG,
  usesCommandStates: engine.usesCommandStates, validateCommandStates: engine.validateCommandStates, normalizeCommandState: engine.normalizeCommandState,
  normalizeCommandStates: engine.normalizeCommandStates, wireDesired: engine.wireDesired, diffCommandFlags: engine.diffCommandFlags,
  canonicalOrigin: (value) => approvals.canonicalOrigin(value, url),
  commandStateApprovalKey: (fields) => approvals.commandStateApprovalKey(fields, url),
  commandTablePublishApprovalKey: (fields) => approvals.commandTablePublishApprovalKey(fields, url),
  commandStateAuthorizationKeys: approvals.commandStateAuthorizationKeys, isCommandStateToken: approvals.isCommandStateToken,
};
