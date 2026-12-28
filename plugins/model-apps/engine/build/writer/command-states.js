'use strict';
// How a build treats the spec's command states, and a dry run's plan of them. Moved from host/sdk-build.js unchanged.

const { PHASES } = require('../../support/stages.js');
const { commandStateMode, createCommandStateRun } = require('../../features/commands/command-state-run.js');
const { createCommandStateTransport } = require('../../features/commands/command-state-transport.js');
const { takePorts } = require('../../support/required-ports.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const { commandStatesOver } = require('./call-inputs.js');

const { commandStateModeOf, commandStateTransportFor, planCommandStatesForDryRun } = commandStatesOver({
  PHASES, commandStateMode, createCommandStateRun, createCommandStateTransport, takePorts, requestClientOf,
});

module.exports = { commandStateModeOf, commandStateTransportFor, planCommandStatesForDryRun };
