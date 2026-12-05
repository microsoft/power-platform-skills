'use strict';
// The configuration recovery command's arguments (scripts/configuration-recovery.js; the engine operation configuration.recover takes
// the same): the flags it knows, the order it checks them in and each refusal's words, with the usage line every refusal ends with.
// Pure: argumentsOf takes the Dataverse origin check as an argument, so the operation checks its input here before any port is used.
const { CONFIGURATION_RECOVER_FLAGS, CONFIGURATION_RECOVER_VALUE_FLAGS } = require('../../contract/configuration-recover-ports.js');

const USAGE = 'Usage: node scripts/configuration-recovery.js inspect|prepare|resolve --app-dir <app-folder> [--env <url>] '
  + '[--unit <unitId>] [--resolution accept-current|defer|cancel-unsent|quarantine-unreadable] [--approval-token <token>] '
  + '[--accept-current-private-state] [--acknowledge-unknown-dispatch] [--quarantine-id <id>] [--deployment-settings <file>] '
  + '[--spec @<app-folder>/app-spec.json] [--workspace <dir>] [--language-code <lcid>]';
const COMMANDS = Object.freeze(['inspect', 'prepare', 'resolve']);
const UNIT_RESOLUTIONS = Object.freeze(['accept-current', 'defer', 'cancel-unsent']);
// The command line's flags: every one it knows, and those that must carry a value (host/dataverse-auth.js validateFlags).
const FLAG_RULES = Object.freeze({
  known: CONFIGURATION_RECOVER_FLAGS,
  needValue: CONFIGURATION_RECOVER_VALUE_FLAGS,
});

class UsageError extends Error {}

/**
 * The command line's arguments as parsed flags, checked in the script's order with its messages. Pure: `originOf` is the Dataverse
 * origin check (engine/contract/dataverse-origin.js dataverseOrigin, or the host's, which is the same function), and `locate(flags)`,
 * when given, answers the App Spec's and the workspace's paths ({ specPath, workspaceDir }): it is called where the command resolved
 * them, once the App Spec is named and before any other flag is checked, so a path its platform cannot resolve stops the command there.
 * @throws {UsageError}
 */
function argumentsOf(positional, flags, originOf, locate) {
  const command = positional[0];
  if (!COMMANDS.includes(command) || positional.length !== 1) throw new UsageError('name one command: inspect, prepare or resolve');
  if (flags['app-dir'] && flags.spec) throw new UsageError('pass --app-dir or --spec, not both');
  if (!flags['app-dir'] && !flags.spec) throw new UsageError('--app-dir is required');
  const located = locate ? locate(flags) : {};
  let origin = null;
  if (flags.env !== undefined) {
    origin = originOf(flags.env);
    if (!origin) throw new UsageError(`--env is not a Dataverse environment URL; pass its https origin only, for example https://contoso.crm.dynamics.com`);
  }
  let languageCode;
  if (flags['language-code'] !== undefined) {
    languageCode = Number(flags['language-code']);
    if (!Number.isSafeInteger(languageCode) || languageCode <= 0) throw new UsageError('--language-code is not a language code (an integer such as 1033)');
  }
  const resolution = flags.resolution;
  const quarantine = resolution === 'quarantine-unreadable';
  const unitFlags = ['unit', 'approval-token', 'accept-current-private-state', 'deployment-settings'];
  if (command === 'inspect') {
    for (const f of ['unit', 'resolution', 'approval-token', 'accept-current-private-state', 'acknowledge-unknown-dispatch', 'quarantine-id', 'deployment-settings']) {
      if (flags[f] !== undefined) throw new UsageError(`--${f} is not an inspect option`);
    }
  } else if (quarantine) {
    if (command !== 'resolve') throw new UsageError('quarantine-unreadable is a resolve, with no prepare step');
    for (const f of unitFlags) if (flags[f] !== undefined) throw new UsageError(`--${f} does not apply to quarantine-unreadable`);
    if (flags['acknowledge-unknown-dispatch'] !== true) {
      throw new UsageError('quarantine-unreadable needs --acknowledge-unknown-dispatch: the receipt cannot say what was sent, and a later configuration build may send those rows again at the same ids');
    }
  } else {
    if (!UNIT_RESOLUTIONS.includes(resolution)) throw new UsageError('--resolution must be accept-current, defer, cancel-unsent or quarantine-unreadable');
    if (!flags.unit) throw new UsageError('--unit <unitId> is required (inspect lists the unit ids)');
    if (!origin) throw new UsageError('--env is required: a resolution is checked against the environment it is meant for before anything is read or changed');
    for (const f of ['acknowledge-unknown-dispatch', 'quarantine-id']) if (flags[f] !== undefined) throw new UsageError(`--${f} applies only to quarantine-unreadable`);
    if (command === 'prepare' && (flags['approval-token'] !== undefined || flags['accept-current-private-state'] !== undefined)) {
      throw new UsageError('--approval-token and --accept-current-private-state belong to resolve');
    }
    if (command === 'resolve' && !flags['approval-token']) throw new UsageError('--approval-token is required (prepare prints it)');
    if (flags['accept-current-private-state'] !== undefined && resolution !== 'accept-current') {
      throw new UsageError('--accept-current-private-state applies only to accept-current');
    }
  }
  return { command, flags, ...located, origin, languageCode, resolution, quarantine };
}

/** The command line's answer to a usage error: { ok: false, payload } with the error and the usage line, as the script printed it. */
function usageFailure(message) {
  return { ok: false, payload: { ok: false, error: `${message}\n${USAGE}` } };
}

/**
 * What the command line writes on stderr for a failure it prints (scripts/host/dataverse-auth.js emitResult, the branch for a
 * structured payload): a count for a payload of row errors, the payload's own `error` when it says one, else a pointer to stdout.
 * The access-token redaction emitResult applies to it is the host's (its output streams are guarded the same way).
 */
function printedDiagnostic(payload) {
  if (Array.isArray(payload.errors)) return `Operation completed with ${payload.errors.length} error(s); see stdout JSON\n`;
  if (typeof payload.error === 'string' && payload.error.trim()) return `${payload.error.trim()}\n`;
  return 'Operation failed with an unstructured error; see stdout JSON\n';
}

module.exports = { USAGE, COMMANDS, UNIT_RESOLUTIONS, FLAG_RULES, UsageError, argumentsOf, usageFailure, printedDiagnostic };
