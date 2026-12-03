'use strict';
// configuration.recover — inspect a workspace's interrupted default configuration creates, prepare a resolution and resolve it
// (accept-current, defer, cancel-unsent), or move an unreadable receipt aside (quarantine-unreadable). The command line's
// scripts/configuration-recovery.js, as an engine operation. It reads the environment with GETs only and never creates, updates or
// deletes a service row; what it CHANGES is local: the app workspace's create receipt, a quarantine pair, and the build lease's lock.
//
// The order and the messages are the command line's, unchanged (engine/features/configuration/configuration-recovery-run.js): the input
// is the command and the command line's flags, each named in camelCase (appDir for --app-dir) with the value the command line would hand
// on (a string, or true for a flag given bare). The input is checked first, as the command line checks its arguments and with its words
// (engine/features/configuration/configuration-recovery-arguments.js), so a request the command could not run is refused INVALID_INPUT
// with nothing read, written or leased and no port called. Its I/O is its environment port, each method pinned once by the engine before
// run() and taken by the rule that uses it: engine/contract/configuration-recover-ports.js says what each is. Under the hosted profile it
// is off (engine/profiles/hosting.json): the port is the maker's workspace on the local disk and an az token.
//
// What it answers is what the command line prints. inspect and prepare answer it as the result. A refusal, and a completed resolution
// (which the command line also reports as a stop: the next build is a fresh run), is OPERATION_FAILED carrying the printed object as
// `details.payload`; its outcome is 'nothing' when the build lease was never taken (nothing local can have changed), 'partial' when a
// resolution or a quarantine completed (the receipt changed, and the build is still to run), else 'unknown'. A warning the lease gives
// (a lock whose owner was proved gone, taken over) is told through `warn` with the command line's words, so the envelope carries it.
const { R } = require('../contract/result-schema.js');
const { CONFIGURATION_RECOVER_PORTS, CONFIGURATION_RECOVER_FLAGS, recoverInputName: inputName } = require('../contract/configuration-recover-ports.js');
const { dataverseOrigin } = require('../contract/dataverse-origin.js');
const { lazyFunctions } = require('../support/lazy-functions.js');
const { createConfigurationRecoveryRun } = lazyFunctions(() => require('../features/configuration/configuration-recovery-run.js'));

// A resolve that completed (a unit's resolution, or a receipt moved aside) is reported as a stop with this code: the receipt changed.
const COMPLETED = 'configuration-create-reconciled';

/** The input as the command line's parsed flags, or the refusal the command line gives for a flag's value. */
function flagsOf(input, rules) {
  const flags = {};
  for (const flag of rules.known) {
    const value = input[inputName(flag)];
    if (value === undefined) continue;
    if (value !== true && typeof value !== 'string') return { problem: `--${flag} must be a string, or true for a flag given bare`, path: [inputName(flag)] };
    if (rules.needValue.includes(flag) && (value === true || !value.trim())) return { problem: `--${flag} requires a value`, path: [inputName(flag)] };
    flags[flag] = value;
  }
  return { flags };
}

module.exports = {
  id: 'configuration.recover',
  summary: 'Inspect, prepare or resolve the recovery of an interrupted default configuration create recorded in an app workspace; reads the environment with GETs only.',
  mutates: true,
  capabilities: ['environment'],
  conditionalCapabilities: [],
  calls: CONFIGURATION_RECOVER_PORTS,
  services: [],
  conditionalServices: [],
  uses: ['failure', 'warn'],
  features: 'none',
  input: {
    type: 'object',
    required: ['command'],
    properties: {
      command: { type: 'string', enum: ['inspect', 'prepare', 'resolve'], description: 'the command' },
      ...Object.fromEntries(CONFIGURATION_RECOVER_FLAGS.map((flag) => [inputName(flag), { type: 'any', description: `the command line's --${flag}: a string, or true for the flag given bare` }])),
    },
  },
  async run({ input, ports, failure, warn, CODES }) {
    // The input is checked as the command line checks its arguments, before any port is called: a request it could not run is refused
    // with its words and nothing read, written or leased.
    // The words are the command line's whole answer (the refusal and its usage line), also carried as the payload it printed.
    const { argumentsOf, usageFailure, UsageError, FLAG_RULES, COMMANDS } = require('../features/configuration/configuration-recovery-arguments.js');
    const refused = (message, path) => {
      const { payload } = usageFailure(message);
      return failure(CODES.INVALID_INPUT, payload.error, { outcome: 'nothing', details: { payload }, safe: { findings: [{ code: 'invalid', path }] } });
    };
    const read = COMMANDS.includes(input.command) ? flagsOf(input, FLAG_RULES) : { problem: 'name one command: inspect, prepare or resolve', path: ['command'] };
    if (read.problem) return refused(read.problem, read.path);
    try {
      argumentsOf([input.command], read.flags, dataverseOrigin);
    } catch (error) {
      if (error instanceof UsageError) return refused(error.message, ['command']);
      throw error;
    }
    // The rule is handed the pinned methods only, each an arrow that calls it with every argument it is given (the one form a port
    // may take here: a direct call). The members are engine/contract/configuration-recover-ports.js's, in its order.
    const environment = {
      artifacts: (...args) => ports.environment.artifacts(...args),
      bindings: (...args) => ports.environment.bindings(...args),
      plan: (...args) => ports.environment.plan(...args),
      state: (...args) => ports.environment.state(...args),
      recovery: (...args) => ports.environment.recovery(...args),
      kindTable: (...args) => ports.environment.kindTable(...args),
      receiptKindTable: (...args) => ports.environment.receiptKindTable(...args),
      halt: (...args) => ports.environment.halt(...args),
      readJsonArg: (...args) => ports.environment.readJsonArg(...args),
      dataverseOrigin: (...args) => ports.environment.dataverseOrigin(...args),
      migrateAppSpec: (...args) => ports.environment.migrateAppSpec(...args),
      appUniqueName: (...args) => ports.environment.appUniqueName(...args),
      withAppBuildLease: (...args) => ports.environment.withAppBuildLease(...args),
      buildLockName: (...args) => ports.environment.buildLockName(...args),
      readOnlyHttpClient: (...args) => ports.environment.readOnlyHttpClient(...args),
      isRestrictedSolution: (...args) => ports.environment.isRestrictedSolution(...args),
      guardDeclarationsOf: (...args) => ports.environment.guardDeclarationsOf(...args),
      legacyConfigurationArtifacts: (...args) => ports.environment.legacyConfigurationArtifacts(...args),
      checkLegacyConfigurationPair: (...args) => ports.environment.checkLegacyConfigurationPair(...args),
      isLegacyCopyRefusal: (...args) => ports.environment.isLegacyCopyRefusal(...args),
      hasUnsyncedEdits: (...args) => ports.environment.hasUnsyncedEdits(...args),
      disposeSdk: (...args) => ports.environment.disposeSdk(...args),
      resolvePath: (...args) => ports.environment.resolvePath(...args),
      joinPath: (...args) => ports.environment.joinPath(...args),
      dirname: (...args) => ports.environment.dirname(...args),
      basename: (...args) => ports.environment.basename(...args),
      exists: (...args) => ports.environment.exists(...args),
      readText: (...args) => ports.environment.readText(...args),
      readdirRecursive: (...args) => ports.environment.readdirRecursive(...args),
      workspaceStorage: (...args) => ports.environment.workspaceStorage(...args),
      readOnlySdk: (...args) => ports.environment.readOnlySdk(...args),
      httpClient: (...args) => ports.environment.httpClient(...args),
      warn: (...args) => ports.environment.warn(...args),
    };
    const answer = await createConfigurationRecoveryRun(environment).runRecovery([input.command], read.flags, { warn });
    if (answer.ok) return answer.payload;
    const { payload, leased } = answer;
    const outcome = !leased ? 'nothing' : payload.code === COMPLETED ? 'partial' : 'unknown';
    return failure(CODES.OPERATION_FAILED, payload.error, { outcome, details: { payload } });
  },
  // The answer (result-schema.js), inspect's and prepare's: the workspace and the units as present or counted; the command, the
  // receipt's status and the resolution as engine values; the reads counted.
  result: R.object({
    ok: R.boolean,
    command: R.engine(['inspect', 'prepare']),
    workspaceDir: R.presence,
    receipt: R.engine(['absent', 'valid', 'invalid']),
    receiptReason: R.presence,
    revision: R.presence,
    quarantines: R.counted,
    orphanArchives: R.counted,
    unknownEntries: R.count,
    units: R.counted,
    serviceReads: R.count,
    manualCompletionNote: R.presence,
    clear: R.boolean,
    nextSteps: R.counted,
    unitId: R.presence,
    resolution: R.engine(['accept-current', 'defer', 'cancel-unsent']),
    approvalToken: R.presence,
    privateAcknowledgmentRequired: R.boolean,
    observation: R.presence,
    nextStep: R.presence,
  }),
};
