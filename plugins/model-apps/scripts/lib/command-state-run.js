'use strict';
// Moved to engine/features/commands/command-state-run.js (the build's side of `commandStates[]`: a dry run's plan, an apply's row writes and
// their proof, the publication observer). This path binds it for the library callers that still require it here, every export in the same
// order and each the engine's very value — but createCommandStateRun.
//
// The one thing the engine takes that it cannot have: the URL parser the approval keys read the environment's origin with. It is Node's
// WHATWG parser through contract-host.js parseUrlFacts, the parse lib/command-state-contract.js gave the run before the split, so every
// approval key a maker was shown still names the same row; the callers keep the one-argument factory.
const engine = require('../../engine/features/commands/command-state-run.js');
const { parseUrlFacts } = require('./contract-host.js');

const NODE_PORTS = Object.freeze({ url: Object.freeze({ parse: parseUrlFacts }) });

module.exports = {
  CODES: engine.CODES, REMEDY: engine.REMEDY, ROW_OUTCOMES: engine.ROW_OUTCOMES, DRIFT_BEFORE: engine.DRIFT_BEFORE, ROW_PHRASES: engine.ROW_PHRASES,
  READ_PHASES: engine.READ_PHASES, KIND_WHOLE: engine.KIND_WHOLE, ROW_MESSAGES: engine.ROW_MESSAGES, renderRowHistory: engine.renderRowHistory,
  rowKind: engine.rowKind, checkRowRecord: engine.checkRowRecord, commandStateMode: engine.commandStateMode, commandStateHalt: engine.commandStateHalt,
  commandStateSpecHalt: engine.commandStateSpecHalt,
  createCommandStateRun: (options) => engine.createCommandStateRun(options, NODE_PORTS),
  createCommandStatePublicationObserver: engine.createCommandStatePublicationObserver, createCommandStateRowStore: engine.createCommandStateRowStore,
};
