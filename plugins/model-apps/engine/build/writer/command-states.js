'use strict';
// How a build treats the spec's command states, and a dry run's plan of them. Moved from host/sdk-build.js unchanged.

const { PHASES } = require('../../support/stages.js');
const { commandStateMode, createCommandStateRun } = require('../../features/commands/command-state-run.js');
const { createCommandStateTransport } = require('../../features/commands/command-state-transport.js');
const { takePorts } = require('../../support/required-ports.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call

// How this run treats the spec's commandStates (engine/features/commands/command-state-run.js commandStateMode): the changed-only fast path is never a full apply.
function commandStateModeOf(spec, opts) {
  return commandStateMode(spec, { apply: !!opts.apply, publish: !!opts.publish, phases: opts.phases || PHASES, changedOnlyFast: !!(opts.changedOnly && opts.changedOnly.fastApply) });
}

// The command rows' reader and writer: the caller's own (a test), or one over the raw client build-model-app.js made for command rows alone (its
// row PATCH is never resent: commandStateSendOnce), rooted at the SDK's API root. Null when there is none: the run then stops before it reads.
// `ports` are the writer's (engine/ports/writer.js): the transport reads its API root with their `url`. The port is taken first and outside the
// catch below, so a host that hands none is refused by name (PORT_MISSING) rather than read as "no transport".
function commandStateTransportFor(opts, sdk, ports) {
  const { url } = takePorts('commandStateTransportFor', ports, { url: ['parse'] });
  if (opts.commandStateTransport) return opts.commandStateTransport;
  if (!opts.commandStateClient) return null;
  try {
    return createCommandStateTransport({ client: opts.commandStateClient, apiUrl: (path) => requestClientOf(sdk).apiUrl(path) }, { url });
  } catch {
    return null;
  }
}

// A dry run's command states: read-only, and only with the commands phase. A live plan reads every row and prints the exact approvals an apply
// would need; a plan asked not to read the environment (or with no reader) says the rows are unverified and prints no token. A row the live plan
// cannot plan stops the dry run (exit 1): an approval printed for a row that cannot be written would be a token for nothing.
// `ports` are the writer's, as commandStateTransportFor's; the run reads the environment's origin with their `url`, for the approval keys.
async function planCommandStatesForDryRun(spec, opts, sdk, has, ports) {
  if (commandStateModeOf(spec, opts).mode === 'off') return undefined;
  if (!has('commands')) return { status: 'skipped', reason: 'the commands phase is not selected: command states are neither read nor applied' };
  const { url } = takePorts('planCommandStatesForDryRun', ports, { url: ['parse'] });
  const transport = opts.livePlan === false ? null : commandStateTransportFor(opts, sdk, { url });
  if (!transport) return { status: 'unverified', reason: 'the rows were not read (offline plan), so no approval token is printed; run a live dry run for them' };
  const run = createCommandStateRun({ spec, transport, origin: opts.env, approvals: opts.commandStateApprovals, publish: true }, { url });
  return { status: 'planned', ...(await run.plan()) };
}

module.exports = { commandStateModeOf, commandStateTransportFor, planCommandStatesForDryRun };
