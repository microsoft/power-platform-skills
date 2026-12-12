'use strict';
// The input of an app.plan the dispatcher (scripts/modelapps.js) reads off a command line. Three sources, each over the one before:
//   1. the spec's defaults - the build's dry-run options (planOptions), only when --spec names the spec, as before;
//   2. the --input file's own values;
//   3. the flags the command line gives explicitly.
// Each flag is written at BOTH levels of the input it fills (`env` and `options.env`, `workspaceDir` and `options.workspaceDir`, ...):
// the engine reads the options, and a value left behind at either level would let an input file outvote the command line - an
// explicitly offline plan (--no-live-plan) over a file that says `livePlan: true` would otherwise run live reads.

const path = require('node:path');
const { readAliasedFlag } = require('./dataverse-auth.js');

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
  const { stagePhasesOrResolve } = require('../../engine/support/stages.js');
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
      ...(authorization.roleGrants && authorization.roleGrants.size ? { authorizedRoleGrants: authorization.roleGrants } : {}),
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

// What the engine says of a value that is not a plain object ("got array", "got null", "got string").
const kindOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
// The values both levels of a plan's input carry: the engine reads the top level's into the build's arguments and the options' into
// `opts` (the command-state planner reads opts.env for the environment's origin), so the two must always be the one answer.
const COMMON_KEYS = ['env', 'workspaceDir', 'languageCode'];

/** `input` (the --input file's values, the --spec spec already in it) -> the app.plan input, layered as the header says. */
function planRequest(input, { argv, flags, specPath, workspaceDir, UsageError }) {
  // A malformed options is refused here, before it is merged: spread into an object, `[]` would become `{}` - a LIVE plan - and the
  // engine would never see what the file said. The message is the engine's own, as an unmerged input got it before.
  if (Object.prototype.hasOwnProperty.call(input, 'options')) {
    const given = input.options;
    if (given === null || typeof given !== 'object' || Array.isArray(given)) throw new UsageError(`'options' must be an object, got ${kindOf(given)}`);
  }
  const { options: fileOptions, ...file } = input;
  if (specPath) file.spec = require('./app-spec.js').migrateAppSpec(file.spec);
  const languageFlag = readAliasedFlag(flags, 'language-code', 'languageCode');
  const authorizes = argv.some((a) => a === '--authorize' || (typeof a === 'string' && a.startsWith('--authorize=')));
  const phased = PHASE_FLAGS.some((k) => flags[k] !== undefined);
  // The mapping is only needed for the spec's defaults or for a flag whose value it derives (language, phases, authorizations).
  const planned = specPath || languageFlag !== undefined || authorizes || phased
    ? planOptions(argv, flags, file.spec, specPath, flags.env, workspaceDir, UsageError)
    : undefined;
  const request = specPath ? { options: planned.options, ...file } : { ...file };
  const options = specPath || fileOptions ? { ...(specPath ? planned.options : {}), ...fileOptions } : {};
  // Each common value is decided ONCE, in precedence order - the explicit flag, then the file (its top level, then its options), then
  // the spec's default (only with --spec) - and that one answer is written at both levels. Resolving the levels separately let a
  // file's top-level workspace stand beside the spec folder's in options, and left opts.env empty while the top level named one.
  const fileValue = (key) => (file[key] !== undefined ? file[key] : fileOptions ? fileOptions[key] : undefined);
  const flagValue = { env: flags.env, workspaceDir: flags.workspace !== undefined ? workspaceDir : undefined, languageCode: languageFlag !== undefined ? planned.languageCode : undefined };
  const specDefault = specPath ? { env: flags.env, workspaceDir, languageCode: planned.languageCode } : {};
  // A file that gives no options keeps none unless a flag sets one: an options object made from its top level alone would turn the
  // engine's refusal of an input without options into a live plan.
  const hasOptions = Boolean(specPath || fileOptions);
  for (const key of COMMON_KEYS) {
    const fromFlag = flagValue[key] !== undefined;
    const value = fromFlag ? flagValue[key] : fileValue(key) !== undefined ? fileValue(key) : specDefault[key];
    if (value === undefined) continue;
    request[key] = value;
    if (hasOptions || fromFlag) options[key] = value;
  }
  if (flags['no-live-plan'] === true) options.livePlan = false;
  if (phased) options.phases = planned.options.phases;
  if (authorizes) {
    for (const key of AUTHORIZATION_KEYS) delete options[key];
    for (const key of AUTHORIZATION_KEYS) if (key in planned.options) options[key] = planned.options[key];
  }
  // A file without options and a command line that sets none: the input stays as the file gave it, with no empty `options` added.
  if (specPath || fileOptions || Object.keys(options).length) request.options = options;
  return request;
}

module.exports = { planRequest, planOptions };
