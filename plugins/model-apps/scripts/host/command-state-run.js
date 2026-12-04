'use strict';
// Moved to engine/features/commands/command-state-run.js (the build's side of `commandStates[]`: a dry run's plan, an apply's row writes and
// their proof, the publication observer). This path binds it for the library callers that still require it here, every export in the same
// order and each the engine's very value — but createCommandStateRun.
//
// The one thing the engine takes that it cannot have: the URL parser the approval keys read the environment's origin with. It is Node's
// WHATWG parser through contract-host.js parseUrlFacts, the parse host/command-state-contract.js gave the run before the split, so every
// approval key a maker was shown still names the same row; the callers keep the one-argument factory.
const engine = require('../../engine/features/commands/command-state-run.js');
const { parseUrlFacts } = require('../lib/contract-host.js');

const NODE_PORTS = Object.freeze({ url: Object.freeze({ parse: parseUrlFacts }) });

const {
  CODES, REMEDY, ROW_OUTCOMES, DRIFT_BEFORE, ROW_PHRASES, READ_PHASES, KIND_WHOLE, ROW_MESSAGES, renderRowHistory, rowKind, checkRowRecord, commandStateMode,
  commandStateHalt, commandStateSpecHalt, createCommandStatePublicationObserver, createCommandStateRowStore,
} = engine;
const createCommandStateRun = (options) => engine.createCommandStateRun(options, NODE_PORTS);

// Plain identifiers, never `name: engine.name`: Node reads a CommonJS module's named exports for an ES-module `import { name }` off this
// literal's source, and a member expression ends that reading at the first one (engine/tests/command-state-run-golden.test.js).
module.exports = {
  CODES, REMEDY, ROW_OUTCOMES, DRIFT_BEFORE, ROW_PHRASES, READ_PHASES, KIND_WHOLE, ROW_MESSAGES, renderRowHistory,
  rowKind, checkRowRecord, commandStateMode, commandStateHalt, commandStateSpecHalt,
  createCommandStateRun,
  createCommandStatePublicationObserver, createCommandStateRowStore,
};
