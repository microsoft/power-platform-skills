#!/usr/bin/env node
'use strict';
// modelapps: one entry point for the engine's operations (engine/index.js), run in this process.
//
// Usage:
//   node modelapps.js --describe                              the operations and App Spec features this host allows, as JSON
//   node modelapps.js <operation-id> [flags]                  run one operation; prints its envelope as one JSON line
//   node modelapps.js --batch @<requests.json>                run several, one after another IN THIS PROCESS; one JSON line each
//
// Flags of an operation (each optional unless the operation requires the input it fills; page.upload / page.command: their scripts' own):
//   --spec @<app-spec.json>     the App Spec (every operation)
//   --input @<input.json>       the operation's whole input as JSON; flags given as well override its fields
//   spec.validate / spec.lint:  --profile <design|plan|deploy|structural>; spec.lint also --app-dir <dir> (default: the spec's folder)
//   spec.render:                --view <app|form|doc>, --entity <table> (form), --env <url> (doc)
//   app.plan:                   --env <url>, --workspace <dir>, --no-live-plan, --stage <s>, --only/--skip <phases>, --from/--to <phase>,
//                               --language-code <lcid>, --authorize <key>... (as build-model-app.js takes them, for a dry run)
//   app.verify:                 --env <url>, --workspace <dir>, --language-code <lcid>, --inspect-components
//   configuration.recover:      inspect|prepare|resolve and the flags of configuration-recovery.js, as it takes them
//
// A batch file is a JSON array of command lines, each `[<operation-id>, ...flags]`, for example
//   [["spec.lint", "--spec", "@app-spec.json"], ["app.plan", "--env", "https://contoso.crm.dynamics.com", "--spec", "@app-spec.json", "--no-live-plan"]]
//
// Why a batch: each CLI is a process of its own, and a process that signs in pays for it again (measured at about 3.6 s per process).
// The engine this script makes holds one token cache for the whole batch (engine/tokens.js, host/node/engine-node-tokens.js): each token is
// read once per signed-in identity and environment, read again when it is about to expire or the service refuses it, and the signed-in
// account is looked at again at the start of every operation - as a process per operation would. The operations that reach the
// environment through it are spec.render --view doc --env, app.verify and app.plan's live plan.
//
// Exit status: 0 when every envelope is ok, 1 otherwise (an app.plan whose validation refused the plan too, as build-model-app.js),
// 2 for a command line it cannot read; set through process.exitCode, never process.exit: an operation must not end the batch it is
// part of, and the output is written whole. app.plan's legacy implementation and app.verify's environment port print progress on stderr.

const fs = require('node:fs');
const path = require('node:path');
const { parseArgs, validateFlags, readJsonArg, readLanguageCodeFlag } = require('./host/dataverse-auth.js');
const { createNodeEngine, NATIVE_COMMANDS, loadImplementationsOf, checkOperationsOf } = require('./host/engine-node-host.js');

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

/** One command line (`[op, ...flags]`) -> the engine request it stands for. Throws UsageError for a line it cannot read. */
function requestFor(line) {
  const [op, ...argv] = line;
  if (op === 'configuration.recover') return require('./host/configuration-recover-request.js').recoverRequest(argv, { parseArgs, validateFlags, UsageError });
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
  } else if (op === 'app.plan') {
    return { op, input: require('./host/plan-request.js').planRequest(input, { argv, flags, specPath, workspaceDir: workspaceFor(), UsageError }) };
  } else if (op === 'app.verify') {
    if (flags.env) input.env = flags.env;
    if (specPath) input.specPath = specPath;
    // An explicit --workspace stands with or without --spec; the spec folder's workspace only fills a value the input file leaves out.
    const workspaceDir = flags.workspace || input.workspaceDir || workspaceFor();
    if (workspaceDir) input.workspaceDir = workspaceDir;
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
      request = line[0] === 'page.upload' || line[0] === 'page.command' ? require('./host/page-operations-node.js').pageRequest(line[0], line.slice(1), (m) => new UsageError(m)) : requestFor(line);
    } catch (err) {
      // A line this script cannot read is answered in the engine's own envelope (with its reader's `details`), so a batch goes on.
      envelopes.push({ ok: false, op: line[0], result: null, warnings: [], error: { code: 'INVALID_INPUT', message: err.message, retry: false, outcome: 'nothing', ...(err.details ? { details: err.details } : {}) } });
      continue;
    }
    envelopes.push(await (request.env !== undefined ? require('./host/page-operations-node.js').runPageLine(request, { onWarning }) : engine.run(request, { onWarning })));
  }
  return envelopes;
}

async function main(argv = process.argv.slice(2)) {
  const engineFor = () => createNodeEngine({ env: process.env, defaults: true }); // made once the command line needs it: a usage refusal loads no engine
  if (argv[0] === '--describe') {
    process.stdout.write(JSON.stringify(engineFor().describe()) + '\n');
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
  (argv[0] === '--batch' ? loadImplementationsOf : checkOperationsOf)(lines.map((line) => line[0])); /* the operations named, loaded before a flag is read: one that cannot be loaded is the answer */ const envelopes = await runLines(lines, { engine: engineFor(), onWarning: (message) => process.stderr.write(`WARNING: ${require('./host/output-redaction.js').composedText(message)}\n`) });
  // The cause of an error (the implementation's own Error) is not enumerable, so it never reaches this JSON; the code and message do, as composedJson prints a result.
  for (const envelope of envelopes) process.stdout.write(require('./host/output-redaction.js').composedJson(envelope) + '\n');
  if (envelopes.some((e) => !e.ok || (e.op === 'app.plan' && e.result !== null && typeof e.result === 'object' && e.result.ok === false))) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((err) => {
    process.stderr.write(`\u2717 ${require('./host/output-redaction.js').composedText(err && err.message)}\n`);
    process.exitCode = err instanceof UsageError ? 2 : 1;
  });
}

module.exports = { main, requestFor, runLines };
