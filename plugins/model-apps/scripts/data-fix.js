#!/usr/bin/env node
'use strict';
// Bulk data repair of existing rows: plan (GET-only), apply an approved plan, resume its notAttempted rows, revert.
// host/data-fix-runner.js holds the rules; this is the command line around it. Business values - before/after, row names,
// the filter text - go only to the private files under <app-dir>/.data-fix/<planId>/; stdout carries counts, codes,
// digests and paths. This plugin sends no telemetry from this command.
//
// Exit status: 0 only when the operation made every planned change (`operation.status` repaired / reverted /
// nothingToWrite / nothingToRevert), or for a plan or a revert review, which write nothing. Any other operation status
// - unknown, failed, conflicted, partial, unverified, unrevertible - exits 1 with the same JSON: a repair that kept
// another maker's change or stopped part-way is not a success, and neither is a revert that left a write it cannot undo
// (a row whose outcome is unknown, or one written without the token a revert needs), even though everything it did is
// recorded and can be resumed or reverted.

const fs = require('node:fs');
const { parseArgs, validateFlags, emitResult, requireDataverseOrigin } = require('./host/dataverse-auth.js');
const { createAzHttpClient } = require('./host/sdk-http-client.js');
const { nodeTransport } = require('./host/node-transport.js');
const { makeWritesBlocking, composedText } = require('./host/output-redaction.js');
const { findingOf } = require('../engine/support/readonly-operations.js');
const runner = require('./host/data-fix-runner.js');
// The engine's host is loaded when a verb runs, not for --help or a refused flag (the entry scripts' lazy-loading rule).
const { lazyFunctions } = require('../engine/support/lazy-functions.js');
const { runDataFixOnEngine, dataFixInput, stoppedInFlight } = lazyFunctions(() => require('./host/data-fix-run.js'));

const USAGE = [
  'Usage:',
  '  node scripts/data-fix.js plan    --env <envUrl> --app-dir <dir> (--request <file.json> | --table <name> --filter <odata> --set <json> --max-rows <n>)',
  '  node scripts/data-fix.js apply   --env <envUrl> --app-dir <dir> --plan-id <id> --approve <planDigest> [--app <uniqueName> [--workspace <dir>]] [--batch-size <n>] [--max-throttle-wait-ms <ms>]',
  '  node scripts/data-fix.js resume  --env <envUrl> --app-dir <dir> --plan-id <id> --approve <planDigest> [--app <uniqueName> [--workspace <dir>]] [--batch-size <n>] [--max-throttle-wait-ms <ms>]',
  '  node scripts/data-fix.js revert  --env <envUrl> --app-dir <dir> --plan-id <id> [--approve <revertDigest>] [--app <uniqueName> [--workspace <dir>]] [--batch-size <n>] [--max-throttle-wait-ms <ms>]',
  '',
  '--app binds the repair to that app\'s build lease: no row is written while a build of the app is applying. --workspace',
  'names the build\'s workspace when the build was given one (default: <app-dir>/.maker-workspace, as the build\'s own).',
  'Every write of a plan (apply, resume, revert) must name the same --app and --workspace.',
].join('\n');

const VERBS = {
  plan: { known: ['env', 'app-dir', 'request', 'table', 'filter', 'set', 'max-rows'], needValue: ['env', 'app-dir', 'request', 'table', 'filter', 'set', 'max-rows'] },
  apply: { known: ['env', 'app-dir', 'plan-id', 'approve', 'app', 'workspace', 'batch-size', 'max-throttle-wait-ms'], needValue: ['env', 'app-dir', 'plan-id', 'approve', 'app', 'workspace', 'batch-size', 'max-throttle-wait-ms'] },
  resume: { known: ['env', 'app-dir', 'plan-id', 'approve', 'app', 'workspace', 'batch-size', 'max-throttle-wait-ms'], needValue: ['env', 'app-dir', 'plan-id', 'approve', 'app', 'workspace', 'batch-size', 'max-throttle-wait-ms'] },
  revert: { known: ['env', 'app-dir', 'plan-id', 'approve', 'app', 'workspace', 'batch-size', 'max-throttle-wait-ms'], needValue: ['env', 'app-dir', 'plan-id', 'approve', 'app', 'workspace', 'batch-size', 'max-throttle-wait-ms'] },
};

function usageExit(message) {
  makeWritesBlocking(process.stdout, process.stderr);
  process.stderr.write(`${message ? `\u2717 ${composedText(message)}\n` : ''}${USAGE}\n`);
  process.exit(1);
}

// The request the SDK plans: a JSON file (rows mode needs one - each row's id and set), or the four filter flags.
function requestOf(flags) {
  if (flags.request) {
    if (flags.table || flags.filter || flags.set || flags['max-rows']) throw new runner.DataFixRunnerError('DATA_FIX_REQUEST_INVALID', '--request replaces --table, --filter, --set and --max-rows.');
    try {
      return JSON.parse(fs.readFileSync(flags.request, 'utf8'));
    } catch {
      throw new runner.DataFixRunnerError('DATA_FIX_REQUEST_INVALID', '--request must name a readable JSON file.');
    }
  }
  let set;
  try {
    set = JSON.parse(flags.set);
  } catch {
    throw new runner.DataFixRunnerError('DATA_FIX_REQUEST_INVALID', '--set must be a JSON object of column logical name to value.');
  }
  const maxRows = flags['max-rows'] === undefined ? undefined : Number(flags['max-rows']);
  return { table: flags.table, filter: flags.filter, set, ...(maxRows === undefined ? {} : { maxRows }) };
}

// What the engine's host is handed: the client for the environment and a plan's checked request, read and checked first, as before.
// Made here and held by nothing else (not `flags`, not a variable of main): an async function keeps its variables until it returns, and a
// plan's request can name 50,000 rows, which the host takes over and lets go of once the plan has read them.
function sessionOf(verb, flags, env) {
  const request = verb === 'plan' ? runner.checkRequest(requestOf(flags)) : undefined;
  return { env, httpClient: createAzHttpClient(env, nodeTransport(env)), request };
}

async function main() {
  const [verb, ...argv] = process.argv.slice(2);
  const spec = VERBS[verb];
  if (!spec) usageExit(verb ? `unknown verb '${verb}'` : '');
  const flagError = validateFlags(argv, spec);
  if (flagError) usageExit(flagError);
  const { flags } = parseArgs(argv);
  if (!flags.env || !flags['app-dir']) usageExit('--env and --app-dir are required');
  if (verb !== 'plan' && !flags['plan-id']) usageExit('--plan-id is required');
  // The workspace names the folder of an app's build lease, so without an app it would bind nothing.
  if (flags.workspace !== undefined && !flags.app) usageExit('--workspace needs --app: it names the workspace of that app\'s build lease');
  if ((verb === 'apply' || verb === 'resume') && !flags.approve) usageExit('--approve <planDigest> is required: the digest `plan` printed, after reviewing its review file');
  let env;
  try {
    env = requireDataverseOrigin(flags.env);
  } catch (err) {
    usageExit(err.message);
  }
  let result;
  try {
    // The data fix runs as the engine's data.fix (host/data-fix-run.js): the runner, its files and leases are the same, and so is every request.
    result = await runDataFixOnEngine(dataFixInput(verb, flags), sessionOf(verb, flags, env));
  } catch (err) {
    // Code, HTTP status and fixed (or this plugin's own) words only: a service's error text can quote a row value
    // (engine/support/readonly-operations.js findingOf). The SDK's column refusals name the column and the reason only
    // (DataFixColumnsInvalidError.issues); `details` is printed only for the runner's own errors, which build it.
    const { code, statusCode, message } = findingOf(err, 'DATA_FIX_FAILED');
    const issues = err && Array.isArray(err.issues) ? err.issues.map((i) => ({ column: i.column, reason: i.reason })) : undefined;
    const details = err instanceof runner.DataFixRunnerError && err.details ? err.details : undefined;
    emitResult(false, { ok: false, verb, error: message, code, ...(statusCode !== undefined ? { statusCode } : {}), ...(issues ? { issues } : {}), ...(details ? { details } : {}) }, { ascii: true });
    return;
  }
  // A write's success is the whole operation's, not the last attempt's: an earlier unknown row, a conflict, a stop
  // part-way all exit non-zero. A plan and a revert review carry no operation status of their own to fail on.
  const ok = result.operation && !result.approvalNeeded ? runner.OPERATION_SUCCESS.includes(result.operation.status) : true;
  emitResult(ok, { ok, verb, ...(ok ? {} : stoppedInFlight(result)), ...result }, { ascii: true });
}

module.exports = { requestOf };

if (require.main === module) {
  main().catch((err) => {
    makeWritesBlocking(process.stdout, process.stderr);
    const { code, message } = findingOf(err, 'DATA_FIX_FAILED');
    process.stderr.write(`Error (${code}): ${message}\n`);
    process.exit(1);
  });
}
