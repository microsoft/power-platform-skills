'use strict';
// The dispatcher's (scripts/modelapps.js) command line for configuration.recover: exactly what scripts/configuration-recovery.js accepts,
// read as it reads it — its flags checked first (lib/dataverse-auth.js validateFlags, with the command's own rules), then one command
// named — and handed to the engine as the operation's input, each flag under its input name (engine/contract/configuration-recover-ports.js).
// A refusal here has the command's words, its usage line included; every later check of the arguments is the operation's own. The
// dispatcher hands in the readers it reads every other line with (lib/dataverse-auth.js parseArgs and validateFlags), the ones the
// command uses, and its own usage error.
const { recoverInputName } = require('../../engine/contract/configuration-recover-ports.js');

/**
 * @param {string[]} argv the command line after the operation id
 * @param {{ parseArgs: Function, validateFlags: Function, UsageError: new (message: string) => Error }} dispatcher the dispatcher's
 *   readers of a command line, and its usage error for a line it cannot read
 * @returns {{ op: 'configuration.recover', input: object }}
 */
function recoverRequest(argv, { parseArgs, validateFlags, UsageError }) {
  const { FLAG_RULES, COMMANDS, usageFailure } = require('../../engine/features/configuration/configuration-recovery-arguments.js');
  const refuse = (message) => new UsageError(usageFailure(message).payload.error);
  const flagError = validateFlags(argv, FLAG_RULES);
  if (flagError) throw refuse(flagError);
  const { positional, flags } = parseArgs(argv);
  if (positional.length !== 1 || !COMMANDS.includes(positional[0])) throw refuse('name one command: inspect, prepare or resolve');
  const input = { command: positional[0] };
  for (const [flag, value] of Object.entries(flags)) input[recoverInputName(flag)] = value;
  return { op: 'configuration.recover', input };
}

module.exports = { recoverRequest };
