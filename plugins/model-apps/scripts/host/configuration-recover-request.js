'use strict';
// The dispatcher's (scripts/modelapps.js) command line for configuration.recover: read exactly as scripts/configuration-recovery.js
// reads it, so the same flags do the same thing on either line — its flags checked first (host/dataverse-auth.js validateFlags, with the
// command's own rules), then parsed (parseArgs), then held to the command's own rules for its arguments in their order
// (engine/features/configuration/configuration-recovery-arguments.js argumentsOf, with the Dataverse origin check it is always given),
// and only then handed to the engine as the operation's input, each flag under its input name (engine/contract/configuration-recover-ports.js).
// A line the command refuses is refused here with the command's words, its usage line included: the dispatcher's usage error carries
// what the command prints for it and writes on stderr as its `details`, and nothing is read or leased.
// A value flag is handed on as the string read. A switch is handed on as `true` only when it was given bare: the command acts on a
// switch only when it reads `true` (configuration-recovery-run.js reads `=== true`; argumentsOf refuses a quarantine whose
// acknowledgment is not), and every check of a switch's mere presence has already been made above, so a switch given any value
// (`=false`, an empty or a whitespace value) is the switch not given — as the command reads it — rather than an input the operation's
// types refuse. The engine still admits the input it is handed: a malformed id or token, or a blank value, is refused there.
const { recoverInputName } = require('../../engine/contract/configuration-recover-ports.js');

/**
 * @param {string[]} argv the command line after the operation id
 * @param {{ parseArgs: Function, validateFlags: Function, UsageError: new (message: string) => Error }} dispatcher the dispatcher's
 *   readers of a command line, and its usage error for a line it cannot read
 * @returns {{ op: 'configuration.recover', input: object }}
 */
function recoverRequest(argv, { parseArgs, validateFlags, UsageError }) {
  const recoveryArguments = require('../../engine/features/configuration/configuration-recovery-arguments.js');
  const { FLAG_RULES, argumentsOf, usageFailure, printedDiagnostic } = recoveryArguments;
  const { dataverseOrigin } = require('../../engine/contract/dataverse-origin.js');
  const refuse = (message) => {
    const { payload } = usageFailure(message);
    return Object.assign(new UsageError(payload.error), { details: { payload, stderr: printedDiagnostic(payload) } });
  };
  const flagError = validateFlags(argv, { known: [...FLAG_RULES.known], needValue: [...FLAG_RULES.needValue] });
  if (flagError) throw refuse(flagError);
  const { positional, flags } = parseArgs(argv);
  let read;
  try {
    read = argumentsOf(positional, flags, dataverseOrigin);
  } catch (error) {
    if (error instanceof recoveryArguments.UsageError) throw refuse(error.message);
    throw error;
  }
  const input = { command: read.command };
  for (const [flag, value] of Object.entries(read.flags)) {
    if (FLAG_RULES.needValue.includes(flag)) input[recoverInputName(flag)] = value;
    else if (value === true) input[recoverInputName(flag)] = true;
  }
  return { op: 'configuration.recover', input };
}

module.exports = { recoverRequest };
