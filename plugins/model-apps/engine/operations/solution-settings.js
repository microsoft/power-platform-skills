'use strict';
// solution.settings — a solution's deployment settings: `template` writes the settings file of a package (one named, or a solution
// exported from the environment) to a file, and `import` imports a package into the environment with a settings file applied in the
// same import. The command line's scripts/solution-settings.js, as an engine operation; the import CHANGES the environment.
//
// The order is the command line's, unchanged (engine/features/solution/settings-run.js):
//   template — the out file checked (files.checkOutTarget) and, when one is named, the package (files.inspectPackage); with no
//     environment pac makes the template offline (environment.templateThroughPac); else the SDK first (environment.sdkFirst: the
//     package staged, or the solution exported then staged), pac on the SDK's refusal; the file written in one step (files.writeOut).
//   import — the settings file read ONCE (files.readSettingsBytes) and checked, the package checked and read, the import job's id
//     (environment.newImportJobId); then the SDK's import over the long-action client (environment.httpClient), pac on a refusal of
//     the SDK's that pac can import; a failed import is described with the reason its job log gives (environment.readJobLogFailure).
// Every text of another party is looked at for the settings file's values and the access tokens the run sent (environment.tokens)
// before it is shown; the template is written through the same function.
//
// Its I/O is its two ports, each method pinned once by the engine before run() and read once by the run (takePorts):
// engine/contract/solution-settings-ports.js says what each is. A host that lacks one is refused CAPABILITY_UNAVAILABLE, naming it,
// before anything is read or changed; so is a host whose tokens() answers anything but the live Set (after the file checks, before
// the environment is asked anything). A request its command cannot run — an import without an environment, package or settings
// file; a template with no out file, or naming a solution and a package, or neither — is refused INVALID_INPUT at admission
// (admit, below), before any port, hook or token source is read, by the rule the command line holds its flags to (engine/contract/solution-settings-request.js). Under the hosted profile
// it is off (engine/profiles/hosting.json): the environment port is pac and an az token, the files port the local file system.
//
// A failure is the thrown error, which the dispatcher reports as OPERATION_FAILED with its text and keeps as the cause under full
// diagnostics (the command line prints it as it always did: describeFailure).
const { R } = require('../contract/result-schema.js');
const { SETTINGS_PORTS, PORT_REFUSED } = require('../contract/solution-settings-ports.js');
const { settingsRequestProblem } = require('../contract/solution-settings-request.js');
const { lazyFunctions } = require('../support/lazy-functions.js'); const { createSettingsRun } = lazyFunctions(() => require('../features/solution/settings-run.js'));

module.exports = {
  id: 'solution.settings',
  summary: 'Write a solution package\'s deployment-settings template, or import a package with a settings file applied.',
  mutates: true,
  capabilities: ['environment', 'files'],
  conditionalCapabilities: [],
  calls: SETTINGS_PORTS,
  services: [],
  conditionalServices: [],
  uses: ['failure'],
  tokens: 'environment',
  features: 'none',
  input: {
    type: 'object',
    required: ['command'],
    properties: {
      command: { type: 'string', enum: ['template', 'import'], description: 'template: write the settings file of a package; import: import a package with a settings file' },
      env: { type: 'string', description: 'the environment\'s origin (https://<org>.crm.dynamics.com); a template without it is made offline by pac' },
      solution: { type: 'string', description: 'template: the unique name of the solution to export from env' },
      packagePath: { type: 'string', description: 'the solution package (.zip): template reads it, import imports it' },
      outPath: { type: 'string', description: 'template: the file the settings template is written to' },
      force: { type: 'boolean', description: 'template: replace a file already at outPath' },
      settingsPath: { type: 'string', description: 'import: the deployment-settings file to apply' },
    },
  },
  // What the command needs, checked before any port, hook or token source is read: the command line's own rule (settingsRequestProblem),
  // so an import without an environment, package or settings file, a template with no out file, or one naming both sources or neither,
  // is refused here, with nothing read, written or sent.
  admit(input) {
    const problem = settingsRequestProblem(input.command, input, (key) => `'${key}'`);
    if (!problem) return [];
    return {
      message: `${input.command}: ${problem.message}. Nothing was read, written or sent.`,
      findings: problem.fields.map((field) => ({ code: 'invalid', path: [field] })),
      details: { field: problem.fields[0] },
    };
  },
  async run({ input, ports, failure, CODES }) {
    // The run is handed the pinned methods only, as arrows that look each up at call time (the forms engine-crossings allows).
    const environment = {
      sdkFirst: (env, plan) => ports.environment.sdkFirst(env, plan),
      httpClient: (env, observe) => ports.environment.httpClient(env, observe),
      readJobLogFailure: (env, importJobId) => ports.environment.readJobLogFailure(env, importJobId),
      readCleanupWarnings: (error) => ports.environment.readCleanupWarnings(error),
      templateThroughPac: (source, refusal) => ports.environment.templateThroughPac(source, refusal),
      importThroughPac: (request, sanitize, refusal) => ports.environment.importThroughPac(request, sanitize, refusal),
      newImportJobId: () => ports.environment.newImportJobId(),
      tokens: () => ports.environment.tokens(),
      pathname: (url) => ports.environment.pathname(url),
    };
    const files = {
      checkOutTarget: (outPath, force) => ports.files.checkOutTarget(outPath, force),
      inspectPackage: (packagePath, options) => ports.files.inspectPackage(packagePath, options),
      readSettingsBytes: (settingsPath) => ports.files.readSettingsBytes(settingsPath),
      writeOut: (outPath, text, options) => ports.files.writeOut(outPath, text, options),
    };
    const settings = createSettingsRun({ environment, files });
    try {
      return await (input.command === 'template' ? settings.runTemplate(input) : settings.runImport(input));
    } catch (err) {
      // A port that answered what its contract does not allow (settings-run.js withTokens) is the host's lack, not the run's failure.
      if (err && err[PORT_REFUSED] === true) {
        return failure(CODES.CAPABILITY_UNAVAILABLE, err.message, { details: { operation: 'solution.settings', capability: 'environment', missing: err.missing } });
      }
      throw err;
    }
  },
  // The answer (result-schema.js): who did the work and where the template went, what the file holds and the import applied, counted, the
  // import job, the SDK's refusal pac answered, the warnings, and the sends of an import the platform refused to start — as present or not.
  result: R.object({
    source: R.presence,
    out: R.presence,
    environmentVariables: R.presence,
    connectionReferences: R.presence,
    importJobId: R.presence,
    applied: R.presence,
    fallback: R.presence,
    warnings: R.counted,
    importAttempts: R.presence,
    importRefusals: R.counted,
  }),
};
