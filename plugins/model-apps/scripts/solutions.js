#!/usr/bin/env node
'use strict';
// solutions: read-only questions about a solution.
//
//   inspect   the solution's unique name, display name, version, managed state and publisher. With --include-artifacts,
//             also the artifacts the SDK can read of it, by kind, and what it could not read (engine/read/solution-inventory.js
//             says what the inventory leaves out: it is a diagnosis, not everything the solution owns).
//
// Every request is a GET; the result counts them (`cost.gets`). Nothing is written to the environment.

const { parseArgs, validateFlags, emitResult, requireDataverseOrigin } = require('./lib/dataverse-auth.js');
const { withThrowawaySdk } = require('./lib/throwaway-sdk.js');
const { createAzHttpClient } = require('./lib/sdk-http-client.js');
const { nodeTransport } = require('./host/node-transport.js');
const { makeWritesBlocking } = require('./lib/output-redaction.js');
const { findingOf } = require('../engine/support/readonly-operations.js');
const { INVENTORY_READ_CONCURRENCY } = require('../engine/read/solution-inventory.js');
const { createNodeEngine } = require('./host/engine-node-core.js');

const USAGE = 'Usage: node scripts/solutions.js inspect --env <envUrl> --solution <uniqueName|id> [--include-artifacts]';
const VALUED = ['env', 'solution'];
const SWITCHES = ['include-artifacts'];

function usageExit(message) {
  makeWritesBlocking(process.stdout, process.stderr);
  process.stderr.write(`${message ? `✗ ${message}\n` : ''}${USAGE}\n`);
  process.exit(1);
}

/**
 * Runs `inspect` with the environment's az-token client (a test seam: `httpClient`): the engine's read operation solution.inspect
 * (engine/operations/solution-inspect.js) run through the engine's one pipeline — the command line's `local` profile, full
 * diagnostics — with this client and the throwaway SDK over the read-only wrapper it is handed as its port. Under 'full' a thrown
 * error is the envelope's `cause`, the very error, and it is thrown again here, inside withThrowawaySdk, so the cleanup and main see
 * it as before.
 */
async function inspectFromFlags(flags, httpClient) {
  const env = requireDataverseOrigin(flags.env);
  const client = httpClient || createAzHttpClient(env, nodeTransport(env));
  return withThrowawaySdk({ env, httpClient: client, prefix: 'solution-inspect-' }, async (make) => {
    const engine = createNodeEngine({
      env: process.env,
      capabilities: ['environment'],
      environment: {
        sdkHttpClient: () => client,
        makeSdk: (readOnly) => make({ httpClient: readOnly, readConcurrency: INVENTORY_READ_CONCURRENCY }),
      },
    });
    // A solution that is not a string has always been answered as a missing one (SOLUTION_INSPECT_INPUT_INVALID), not refused as input.
    const input = { ...(typeof flags.solution === 'string' ? { solution: flags.solution } : {}), includeArtifacts: flags['include-artifacts'] === true };
    const answer = await engine.run({ op: 'solution.inspect', input });
    if (answer.ok) return answer.result;
    if ('cause' in answer.error) throw answer.error.cause;
    throw Object.assign(new Error(answer.error.message), { code: answer.error.code });
  });
}

async function main() {
  const argv = process.argv.slice(2);
  const flagError = validateFlags(argv, { known: [...VALUED, ...SWITCHES], needValue: VALUED });
  if (flagError) usageExit(flagError);
  const { flags, positional } = parseArgs(argv);
  const verbs = positional || [];
  if (verbs[0] !== 'inspect' || verbs.length !== 1) usageExit(verbs.length ? `unknown command '${verbs.join(' ')}'` : 'a command is required');
  for (const name of VALUED) if (!flags[name]) usageExit(`--${name} is required`);
  for (const name of SWITCHES) if (flags[name] !== undefined && flags[name] !== true) usageExit(`--${name} takes no value`);
  // The environment URL is the maker's own input: refuse a bad one here, in its own words, before the catch below
  // replaces every message it cannot vouch for with fixed words.
  try {
    requireDataverseOrigin(flags.env);
  } catch (err) {
    usageExit(`--env: ${err.message}`);
  }
  let result;
  try {
    result = await inspectFromFlags(flags);
  } catch (err) {
    // A service's error text can quote a record value; print the code, the HTTP status and fixed words only.
    const { code, statusCode, message } = findingOf(err, 'SOLUTION_INSPECT_FAILED');
    emitResult(false, { ok: false, error: message, code, ...(statusCode !== undefined ? { statusCode } : {}) }, { ascii: true });
    return;
  }
  emitResult(result.ok, result, { ascii: true });
}

module.exports = { inspectFromFlags };

if (require.main === module) {
  main().catch((err) => {
    makeWritesBlocking(process.stdout, process.stderr);
    const { code, message } = findingOf(err, 'SOLUTION_INSPECT_FAILED');
    process.stderr.write(`Error (${code}): ${message}\n`);
    process.exit(1);
  });
}
