'use strict';
// How a build treats the spec's command states, and a dry run's plan of them. Moved from lib/sdk-build.js unchanged.

const { PHASES } = require('../../../engine/support/stages.js');
const { commandStateMode } = require('../../../engine/features/commands/command-state-run.js');
// The run made with Node's URL parser: run.js and entry.js hand this part no url port yet.
const { createCommandStateRun } = require('../command-state-run.js');
const { createCommandStateTransport } = require('../command-state-transport.js');

// How this run treats the spec's commandStates (engine/features/commands/command-state-run.js commandStateMode): the changed-only fast path is never a full apply.
function commandStateModeOf(spec, opts) {
  return commandStateMode(spec, { apply: !!opts.apply, publish: !!opts.publish, phases: opts.phases || PHASES, changedOnlyFast: !!(opts.changedOnly && opts.changedOnly.fastApply) });
}

// The command rows' reader and writer: the caller's own (a test), or one over the raw client build-model-app.js made for command rows alone (its
// row PATCH is never resent: commandStateSendOnce), rooted at the SDK's API root. Null when there is none: the run then stops before it reads.
function commandStateTransportFor(opts, sdk) {
  if (opts.commandStateTransport) return opts.commandStateTransport;
  if (!opts.commandStateClient) return null;
  try {
    return createCommandStateTransport({ client: opts.commandStateClient, apiUrl: (path) => sdk.dataverse.apiUrl(path) });
  } catch {
    return null;
  }
}

// A dry run's command states: read-only, and only with the commands phase. A live plan reads every row and prints the exact approvals an apply
// would need; a plan asked not to read the environment (or with no reader) says the rows are unverified and prints no token. A row the live plan
// cannot plan stops the dry run (exit 1): an approval printed for a row that cannot be written would be a token for nothing.
async function planCommandStatesForDryRun(spec, opts, sdk, has) {
  if (commandStateModeOf(spec, opts).mode === 'off') return undefined;
  if (!has('commands')) return { status: 'skipped', reason: 'the commands phase is not selected: command states are neither read nor applied' };
  const transport = opts.livePlan === false ? null : commandStateTransportFor(opts, sdk);
  if (!transport) return { status: 'unverified', reason: 'the rows were not read (offline plan), so no approval token is printed; run a live dry run for them' };
  const run = createCommandStateRun({ spec, transport, origin: opts.env, approvals: opts.commandStateApprovals, publish: true });
  return { status: 'planned', ...(await run.plan()) };
}

module.exports = { commandStateModeOf, commandStateTransportFor, planCommandStatesForDryRun };
