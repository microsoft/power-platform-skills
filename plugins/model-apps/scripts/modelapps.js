#!/usr/bin/env node
'use strict';
// modelapps: one entry point for the engine's operations (engine/index.js), run in this process.
//
// Usage:
//   node modelapps.js --describe                              the operations and App Spec features this host allows, as JSON
//   node modelapps.js <operation-id> [flags]                  run one operation; prints its envelope as one JSON line
//   node modelapps.js --batch @<requests.json>                run several, one after another IN THIS PROCESS; one JSON line each
//
// Flags of an operation (each optional unless the operation requires the input it fills):
//   --spec @<app-spec.json>     the App Spec (every operation)
//   --input @<input.json>       the operation's whole input as JSON; flags given as well override its fields
//   spec.validate / spec.lint:  --profile <design|plan|deploy|structural>; spec.lint also --app-dir <dir> (default: the spec's folder)
//   spec.render:                --view <app|form|doc>, --entity <table> (form), --env <url> (doc)
//   app.plan:                   --env <url>, --workspace <dir>, --no-live-plan, --stage <s>, --only/--skip <phases>, --from/--to <phase>,
//                               --language-code <lcid>, --authorize <key>... (as build-model-app.js takes them, for a dry run)
//   app.verify:                 --env <url>, --workspace <dir>, --language-code <lcid>, --inspect-components
//
// A batch file is a JSON array of command lines, each `[<operation-id>, ...flags]`, for example
//   [["spec.lint", "--spec", "@app-spec.json"], ["app.plan", "--env", "https://contoso.crm.dynamics.com", "--spec", "@app-spec.json", "--no-live-plan"]]
//
// Why a batch: each CLI is a process of its own, and a process that signs in pays for it again (measured at about 3.6 s per process).
// The engine this script makes holds one token cache for the whole batch (engine/tokens.js, lib/engine-node-tokens.js): each token is
// read once per signed-in identity and environment, read again when it is about to expire or the service refuses it, and the signed-in
// account is looked at again at the start of every operation — as a process per operation would. The operations that reach the
// environment through it are spec.render --view doc --env and app.verify; app.plan's live plan still signs in its own way.
//
// Exit status: 0 when every envelope is ok, 1 otherwise (and 2 for a command line this script cannot read). The status is set through
// process.exitCode, never process.exit: an operation must not be able to end the batch it is part of, and the output is written whole.
// The legacy implementations behind app.plan and app.verify still print their own progress lines on stderr, as their CLIs do.

const fs = require('node:fs');
const path = require('node:path');
const { parseArgs, validateFlags, readJsonArg, readAliasedFlag, readLanguageCodeFlag } = require('./lib/dataverse-auth.js');
const { createNodeEngine, NATIVE_COMMANDS } = require('./host/engine-node-host.js');

// The flags each operation reads. Anything else is refused before the operation runs (validateFlags), as the CLIs refuse it.
const COMMON = ['spec', 'input'];
const FLAGS = {
  'spec.validate': { known: [...COMMON, 'profile'], needValue: ['spec', 'input', 'profile'] },
  'spec.lint': { known: [...COMMON, 'profile', 'app-dir'], needValue: ['spec', 'input', 'profile', 'app-dir'] },
  'spec.render': { known: [...COMMON, 'view', 'entity', 'env'], needValue: ['spec', 'input', 'view', 'entity', 'env'] },
  'app.plan': {
    known: [...COMMON, 'env', 'workspace', 'no-live-plan', 'stage', 'only', 'skip', 'from', 'to', 'language-code', 'languageCode', 'authorize'],
    needValue: ['spec', 'input', 'env', 'workspace', 'stage', 'only', 'skip', 'from', 'to', 'language-code', 'languageCode', 'authorize'],
  },
  'app.verify': {
    known: [...COMMON, 'env', 'workspace', 'language-code', 'languageCode', 'inspect-components'],
    needValue: ['spec', 'input', 'env', 'workspace', 'language-code', 'languageCode'],
  },
};

class UsageError extends Error {}

const readFileArg = (value) => path.resolve(value.startsWith('@') ? value.slice(1) : value);

// The build's flag-to-options mapping for a DRY RUN, as build-model-app.js main() makes it. Not shared code: main() builds the same
// object inline, interleaved with its own refusals, so this is a copy kept in step by a test (engine-dispatcher.test.js compares the
// two answers). Moving the mapping into one function both call is the next step, not this one.
function planOptions(argv, flags, spec, specPath, env, workspaceDir) {
  const { authorizationKeys, envTruthy, parseLanguageCode } = require('./build-model-app.js');
  const { stagePhasesOrResolve } = require('./lib/stages.js');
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
      appDir: path.dirname(specPath),
      env,
      workspaceDir,
    },
  };
}

/** One command line (`[op, ...flags]`) → the engine request it stands for. Throws UsageError for a line it cannot read. */
function requestFor(line) {
  const [op, ...argv] = line;
  const contract = FLAGS[op];
  if (!contract) throw new UsageError(op === 'app.read' || op === 'app.teardown.plan' ? `operation '${op}' needs the host's ports for each call, which this dispatcher does not supply; ${NATIVE_COMMANDS[op]}` : `unknown operation '${op}' (run with --describe for the list)`);
  const flagError = validateFlags(argv, contract);
  if (flagError) throw new UsageError(flagError);
  const { positional, flags } = parseArgs(argv);
  if (positional.length) throw new UsageError(`unexpected argument '${positional[0]}'`);
  const input = typeof flags.input === 'string' ? readJsonArg('@' + readFileArg(flags.input)) : {};
  const specPath = typeof flags.spec === 'string' ? readFileArg(flags.spec) : undefined;
  if (specPath) input.spec = readJsonArg('@' + specPath);
  const workspaceFor = () => flags.workspace || (specPath ? path.join(path.dirname(specPath), '.maker-workspace') : undefined);
  if (op === 'spec.validate' || op === 'spec.lint') {
    if (flags.profile) input.profile = flags.profile;
    // As lint-app-spec.js does: page source files are checked against the spec's own folder unless another is named.
    if (op === 'spec.lint' && (flags['app-dir'] || specPath)) input.appDir = flags['app-dir'] ? path.resolve(flags['app-dir']) : path.dirname(specPath);
  } else if (op === 'spec.render') {
    if (flags.view) input.view = flags.view;
    if (flags.entity) input.entity = flags.entity;
    if (flags.env) input.envUrl = flags.env;
  } else if (op === 'app.plan' && specPath) {
    const { migrateAppSpec } = require('./lib/app-spec.js');
    input.spec = migrateAppSpec(input.spec);
    input.env = flags.env;
    input.workspaceDir = workspaceFor();
    Object.assign(input, planOptions(argv, flags, input.spec, specPath, flags.env, input.workspaceDir));
  } else if (op === 'app.verify') {
    if (flags.env) input.env = flags.env;
    if (specPath) {
      input.specPath = specPath;
      input.workspaceDir = workspaceFor();
    }
    const languageCode = readLanguageCodeFlag(flags);
    if (languageCode !== undefined) input.languageCode = languageCode;
    if (flags['inspect-components'] === true) input.inspectComponents = true;
  }
  return { op, input };
}

/** Run the command lines one after another on ONE engine; resolves to the envelopes, in order. */
async function runLines(lines, { engine, onWarning }) {
  const envelopes = [];
  for (const line of lines) {
    let request;
    try {
      request = requestFor(line);
    } catch (err) {
      // A line this script cannot read is answered in the engine's own envelope, so a batch reports it in place and goes on.
      envelopes.push({ ok: false, op: line[0], result: null, warnings: [], error: { code: 'INVALID_INPUT', message: err.message, retry: false, outcome: 'nothing' } });
      continue;
    }
    envelopes.push(await engine.run(request, { onWarning }));
  }
  return envelopes;
}

async function main(argv = process.argv.slice(2)) {
  const engine = createNodeEngine({ env: process.env, defaults: true });
  if (argv[0] === '--describe') {
    process.stdout.write(JSON.stringify(engine.describe()) + '\n');
    return;
  }
  let lines;
  if (argv[0] === '--batch') {
    if (!argv[1]) throw new UsageError('--batch needs a file: --batch @<requests.json>');
    lines = JSON.parse(fs.readFileSync(readFileArg(argv[1]), 'utf8').replace(/^\uFEFF/, ''));
    if (!Array.isArray(lines) || !lines.every((l) => Array.isArray(l) && l.length && l.every((t) => typeof t === 'string'))) {
      throw new UsageError('a batch file is a JSON array of command lines, each an array of strings: [["spec.lint", "--spec", "@app-spec.json"]]');
    }
  } else if (argv[0] && !argv[0].startsWith('--')) {
    lines = [argv];
  } else {
    throw new UsageError('Usage: node modelapps.js --describe | <operation-id> [flags] | --batch @<requests.json>');
  }
  const envelopes = await runLines(lines, { engine, onWarning: (message) => process.stderr.write(`WARNING: ${message}\n`) });
  // The cause of an error (the implementation's own Error) is not enumerable, so it never reaches this JSON; the code and message do.
  for (const envelope of envelopes) process.stdout.write(JSON.stringify(envelope) + '\n');
  if (envelopes.some((e) => !e.ok)) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((err) => {
    process.stderr.write(`✗ ${err && err.message}\n`);
    process.exitCode = err instanceof UsageError ? 2 : 1;
  });
}

module.exports = { main, requestFor, runLines };
