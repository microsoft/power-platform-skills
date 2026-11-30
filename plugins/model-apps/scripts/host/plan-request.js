'use strict';
// The input of an app.plan the dispatcher (scripts/modelapps.js) reads off a command line. Three sources, each over the one before:
//   1. the spec's defaults — the build's dry-run options (planOptions), only when --spec names the spec, as before;
//   2. the --input file's own values;
//   3. the flags the command line gives explicitly.
// Each flag is written at BOTH levels of the input it fills (`env` and `options.env`, `workspaceDir` and `options.workspaceDir`, ...):
// the engine reads the options, and a value left behind at either level would let an input file outvote the command line — an
// explicitly offline plan (--no-live-plan) over a file that says `livePlan: true` would otherwise run live reads.

const path = require('node:path');
const { readAliasedFlag } = require('../lib/dataverse-auth.js');

// The option keys `--authorize` fills. A command line that names any authorization replaces the file's whole set, as a fresh command
// line would: merging the two would keep an approval the command line did not repeat.
const AUTHORIZATION_KEYS = [
  'authorizedDestructive', 'authorizedAdoption', 'authorizedOverwrite', 'authorizedWebResourceAdoption', 'authorizedWebResourceOverwrite',
  'publicationRisk', 'configurationApprovals', 'configurationRetirements', 'commandStateApprovals',
];
const PHASE_FLAGS = ['stage', 'only', 'skip', 'from', 'to'];

// The build's flag-to-options mapping for a DRY RUN, as build-model-app.js main() makes it. Not shared code: main() builds the same
// object inline, interleaved with its own refusals, so this is a copy kept in step by a test (engine-dispatcher.test.js compares the
// two answers). Moving the mapping into one function both call is the next step, not this one.
function planOptions(argv, flags, spec, specPath, env, workspaceDir, UsageError) {
  const { authorizationKeys, envTruthy, parseLanguageCode } = require('../build-model-app.js');
  const { stagePhasesOrResolve } = require('../lib/stages.js');
  const list = (v) => (typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : undefined);
  const authorization = authorizationKeys(argv, spec);
  if (authorization.error) throw new UsageError(authorization.error);
  const languageCode = parseLanguageCode(readAliasedFlag(flags, 'language-code', 'languageCode'));
  return {
    languageCode,
    options: {
      apply: false,
      sampleData: false,
      publish: false,
      livePlan: flags['no-live-plan'] !== true,
      verify: false,
      phases: stagePhasesOrResolve({ stage: flags.stage, only: list(flags.only), skip: list(flags.skip), from: flags.from, to: flags.to }),
      profile: 'plan',
      allowDestructive: false,
      authorizedDestructive: authorization.keys,
      configurationBindings: undefined,
      ...(authorization.adopt.size ? { authorizedAdoption: authorization.adopt } : {}),
      ...(authorization.overwrite.size ? { authorizedOverwrite: authorization.overwrite } : {}),
      ...(authorization.webResourceAdopt.size ? { authorizedWebResourceAdoption: authorization.webResourceAdopt } : {}),
      ...(authorization.webResourceOverwrite.size ? { authorizedWebResourceOverwrite: authorization.webResourceOverwrite } : {}),
      ...(authorization.publicationRisk.size ? { publicationRisk: authorization.publicationRisk } : {}),
      ...(authorization.configurationApprovals.size ? { configurationApprovals: authorization.configurationApprovals } : {}),
      ...(authorization.configurationRetirements.size ? { configurationRetirements: authorization.configurationRetirements } : {}),
      ...(authorization.commandStateRows.size || authorization.commandStateTables.size ? { commandStateApprovals: { rows: authorization.commandStateRows, tables: authorization.commandStateTables } } : {}),
      nonInteractive: envTruthy(process.env.POWER_PLATFORM_SKILLS_NONINTERACTIVE),
      languageCode,
      // Without --spec there is no spec folder to default to; the file's own appDir (if any) stands.
      appDir: specPath ? path.dirname(specPath) : undefined,
      env,
      workspaceDir,
    },
  };
}

/** `input` (the --input file's values, the --spec spec already in it) → the app.plan input, layered as the header says. */
function planRequest(input, { argv, flags, specPath, workspaceDir, UsageError }) {
  const { options: fileOptions, ...file } = input;
  if (specPath) file.spec = require('../lib/app-spec.js').migrateAppSpec(file.spec);
  const languageFlag = readAliasedFlag(flags, 'language-code', 'languageCode');
  const authorizes = argv.some((a) => a === '--authorize' || (typeof a === 'string' && a.startsWith('--authorize=')));
  const phased = PHASE_FLAGS.some((k) => flags[k] !== undefined);
  // The mapping is only needed for the spec's defaults or for a flag whose value it derives (language, phases, authorizations).
  const planned = specPath || languageFlag !== undefined || authorizes || phased
    ? planOptions(argv, flags, file.spec, specPath, flags.env, workspaceDir, UsageError)
    : undefined;
  const base = specPath ? { env: flags.env, workspaceDir, languageCode: planned.languageCode, options: planned.options } : {};
  const request = { ...base, ...file };
  const options = base.options || fileOptions ? { ...base.options, ...fileOptions } : {};
  const both = (key, value) => { request[key] = value; options[key] = value; };
  if (flags.env !== undefined) both('env', flags.env);
  if (flags.workspace !== undefined) both('workspaceDir', workspaceDir);
  if (languageFlag !== undefined) both('languageCode', planned.languageCode);
  if (flags['no-live-plan'] === true) options.livePlan = false;
  if (phased) options.phases = planned.options.phases;
  if (authorizes) {
    for (const key of AUTHORIZATION_KEYS) delete options[key];
    for (const key of AUTHORIZATION_KEYS) if (key in planned.options) options[key] = planned.options[key];
  }
  // A file without options and a command line that sets none: the input stays as the file gave it, with no empty `options` added.
  if (base.options || fileOptions || Object.keys(options).length) request.options = options;
  return request;
}

module.exports = { planRequest, planOptions };
