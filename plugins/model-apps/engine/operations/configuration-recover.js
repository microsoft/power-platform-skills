'use strict';
// configuration.recover — inspect a workspace's interrupted default configuration creates, prepare a resolution and resolve it
// (accept-current, defer, cancel-unsent), or move an unreadable receipt aside (quarantine-unreadable). The command line's
// scripts/configuration-recovery.js, as an engine operation. It reads the environment with GETs only and never creates, updates or
// deletes a service row; what it CHANGES is local: the app workspace's create receipt, a quarantine pair, and the build lease's lock.
//
// The order and the messages are the command line's, unchanged (engine/features/configuration/configuration-recovery-run.js): the input
// is the command and the command line's flags, each named in camelCase (appDir for --app-dir): a value flag's value is a string, a switch
// (acceptCurrentPrivateState, acknowledgeUnknownDispatch) is `true`, the one value the command line gives a switch it reads bare. The
// input is admitted before any capability or port is read (admit, below): each member's type, then no value blank, then the command
// line's own checks of its arguments, with its words and its usage line (engine/features/configuration/configuration-recovery-arguments.js),
// then the grammar of a unit id, a quarantine id and an approval token. A request the command could not run is so refused INVALID_INPUT
// with nothing read, written or leased. Its I/O is its environment port, each method pinned once by the engine before run() and taken by
// the rule that uses it: engine/contract/configuration-recover-ports.js says what each is. Under the hosted profile it is off
// (engine/profiles/hosting.json): the port is the maker's workspace on the local disk and an az token.
//
// What it answers is what the command line prints. inspect and prepare answer it as the result. A refusal, and a completed resolution
// (which the command line also reports as a stop: the next build is a fresh run), is OPERATION_FAILED carrying the printed object as
// `details.payload`, and what the command line writes on stderr for it as `details.stderr`. A throw the command line would print as
// "configuration recovery stopped: ..." is the same failure with that printed object. The outcome is 'nothing' while the build lease has
// not been asked for (nothing local can have changed); once it has, its library may have written (it makes a missing workspace and takes
// over a lock whose owner is proved gone), so it is 'partial' when a resolution or a quarantine completed (the receipt changed, and the
// build is still to run) and else 'unknown'. A warning the lease gives (that takeover) is told through `warn` with the command line's
// words, so the envelope carries it.
const { R } = require('../contract/result-schema.js');
const { CONFIGURATION_RECOVER_PORTS, CONFIGURATION_RECOVER_FLAGS, CONFIGURATION_RECOVER_VALUE_FLAGS, recoverInputName: inputName } = require('../contract/configuration-recover-ports.js');
const { dataverseOrigin } = require('../contract/dataverse-origin.js');
const { GUID_RE } = require('../contract/operation-inputs.js');
const { lazyFunctions } = require('../support/lazy-functions.js');
const { createConfigurationRecoveryRun } = lazyFunctions(() => require('../features/configuration/configuration-recovery-run.js'));

// A resolve that completed (a unit's resolution, or a receipt moved aside) is reported as a stop with this code: the receipt changed.
const COMPLETED = 'configuration-create-reconciled';
// An approval token as prepare prints it and resolve reads it (configuration-create-state.js): the receipt revision, a safe integer, then
// the 64 lower-case hex digits of its digest.
const TOKEN_RE = /^(\d{1,16})\.([0-9a-f]{64})$/;
// The ids the command reads as GUIDs, in either case (it compares them lower-cased): the recorded unit's, and a quarantine's.
const GUID_FLAGS = Object.freeze({ unit: 'a unit id (a GUID; inspect lists them)', 'quarantine-id': 'a quarantine id (a GUID)' });

/** The input as the command line's parsed flags. */
function flagsOf(input) {
  const flags = {};
  for (const flag of CONFIGURATION_RECOVER_FLAGS) if (input[inputName(flag)] !== undefined) flags[flag] = input[inputName(flag)];
  return flags;
}

/**
 * The operation's admission, run once the input has its types and before any capability, port or hook is read. Answers findings
 * { code, path, problem } for a blank value or a malformed id or token, or one refusal in the command line's words
 * { message, findings, details: { payload, stderr } } (what it prints, and writes on stderr, for that usage error).
 */
function admit(input) {
  const blank = CONFIGURATION_RECOVER_VALUE_FLAGS.filter((flag) => typeof input[inputName(flag)] === 'string' && input[inputName(flag)].trim() === '');
  if (blank.length) return blank.map((flag) => ({ code: 'invalid', path: [inputName(flag)], problem: `'${inputName(flag)}' must not be blank` }));
  const { argumentsOf, usageFailure, printedDiagnostic, UsageError } = require('../features/configuration/configuration-recovery-arguments.js');
  try {
    argumentsOf([input.command], flagsOf(input), dataverseOrigin);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    const { payload } = usageFailure(error.message);
    return { message: payload.error, findings: [{ code: 'invalid', path: ['command'] }], details: { payload, stderr: printedDiagnostic(payload) } };
  }
  const findings = [];
  for (const [flag, what] of Object.entries(GUID_FLAGS)) {
    const value = input[inputName(flag)];
    if (value !== undefined && !GUID_RE.test(value)) findings.push({ code: 'invalid', path: [inputName(flag)], problem: `'${inputName(flag)}' is not ${what}` });
  }
  const token = input.approvalToken === undefined ? null : TOKEN_RE.exec(input.approvalToken);
  if (input.approvalToken !== undefined && !(token && Number.isSafeInteger(Number(token[1])))) {
    findings.push({ code: 'invalid', path: ['approvalToken'], problem: "'approvalToken' is not an approval token as prepare prints it" });
  }
  return findings;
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
      ...Object.fromEntries(CONFIGURATION_RECOVER_FLAGS.map((flag) => [inputName(flag), CONFIGURATION_RECOVER_VALUE_FLAGS.includes(flag)
        ? { type: 'string', description: `the command line's --${flag}` }
        : { type: 'boolean', enum: [true], description: `the command line's --${flag}, given bare` }])),
    },
  },
  admit,
  async run({ input, ports, failure, warn, CODES }) {
    const { printedDiagnostic } = require('../features/configuration/configuration-recovery-arguments.js');
    const stopped = (payload, outcome) => failure(CODES.OPERATION_FAILED, payload.error, { outcome, details: { payload, stderr: printedDiagnostic(payload) } });
    // The rule is handed the pinned methods only, each an arrow that calls it with every argument it is given (the one form a port
    // may take here: a direct call). The members are engine/contract/configuration-recover-ports.js's, in its order, save httpClient:
    // the host's client is the default the rule takes when a caller hands none, as the command line's own is.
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
      draftKinds: (...args) => ports.environment.draftKinds(...args),
      exists: (...args) => ports.environment.exists(...args),
      readText: (...args) => ports.environment.readText(...args),
      readdirRecursive: (...args) => ports.environment.readdirRecursive(...args),
      workspaceStorage: (...args) => ports.environment.workspaceStorage(...args),
      readOnlySdk: (...args) => ports.environment.readOnlySdk(...args),
    };
    const defaults = { httpClient: (...args) => ports.environment.httpClient(...args) };
    // Set by the rule the moment it asks for the build lease: from then on, the outcome of a stop is never 'nothing'.
    const track = {};
    let answer;
    try {
      answer = await createConfigurationRecoveryRun(environment).runRecovery([input.command], flagsOf(input), { warn }, defaults, track);
    } catch (error) {
      // What the command line prints for a throw (scripts/configuration-recovery.js main).
      return stopped({ ok: false, error: `configuration recovery stopped: ${error && error.message ? error.message : String(error)}` }, track.leased ? 'unknown' : 'nothing');
    }
    if (answer.ok) return answer.payload;
    const { payload } = answer;
    return stopped(payload, !track.leased ? 'nothing' : payload.code === COMPLETED ? 'partial' : 'unknown');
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
