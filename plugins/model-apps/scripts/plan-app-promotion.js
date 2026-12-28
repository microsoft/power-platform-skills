#!/usr/bin/env node
'use strict';
// Plans promoting an app from one environment to another - PLAN ONLY. The target environment's SDK reads both
// environments (GET only) and says whether the package could be promoted: ready, refused (with every refusal) or unknown.
// There is no apply here and no fallback to a plain solution import; engine/read/promotion-plan.js explains why.

const { parseArgs, validateFlags, emitResult, requireDataverseOrigin } = require('./host/dataverse-auth.js');
const { withThrowawaySdk } = require('./host/throwaway-sdk.js');
const { createAzHttpClient } = require('./host/sdk-http-client.js');
const { nodeTransport } = require('./host/node-transport.js');
const { makeWritesBlocking, composedText } = require('./host/output-redaction.js');
const { findingOf } = require('../engine/support/readonly-operations.js');
const { runReadOperation } = require('./host/read-operation.js');
const { createNodeStateFiles } = require('./host/node/state-files.js');
const { NODE_CODEC } = require('./host/node/promotion-codec.js');
const { inputOf, preReadFiles } = require('./host/node/promotion-input.js');

const USAGE = 'Usage: node scripts/plan-app-promotion.js --source-env <envUrl> --target-env <envUrl> --package <solution.zip> --app <appUniqueName>\n'
  + '         [--settings <deployment-settings.json>] [--requirements <requirements.json>] [--mode managed|unmanaged]\n'
  + '         [--acknowledge-non-atomic-import] [--overwrite-unmanaged-customizations] [--publish-workflows] [--publish-app]';
const SWITCHES = ['acknowledge-non-atomic-import', 'overwrite-unmanaged-customizations', 'publish-workflows', 'publish-app'];
const VALUED = ['source-env', 'target-env', 'package', 'app', 'settings', 'requirements', 'mode'];

function usageExit(message) {
  makeWritesBlocking(process.stdout, process.stderr);
  process.stderr.write(`${message ? `\u2717 ${composedText(message)}\n` : ''}${USAGE}\n`);
  process.exit(1);
}

/** Plans (engine/operations/promotion-plan.js) with both environments' az-token clients (a test seam: `clients`). */
async function planFromFlags(flags, clients = {}) {
  const sourceEnv = requireDataverseOrigin(flags['source-env']);
  const targetEnv = requireDataverseOrigin(flags['target-env']);
  const input = inputOf(flags);
  const { refusesEarly, port } = preReadFiles(createNodeStateFiles(), input);
  const sourceHttpClient = clients.source || createAzHttpClient(sourceEnv, nodeTransport(sourceEnv));
  const targetHttpClient = clients.target || createAzHttpClient(targetEnv, nodeTransport(targetEnv));
  const plan = (makeSource, makeTarget) => runReadOperation('promotion.plan', input, {
    capabilities: ['environment', 'files'],
    files: port,
    environment: {
      sdkHttpClient: (side) => (side === 'source' ? sourceHttpClient : targetHttpClient),
      makeSdk: (client, side) => (side === 'source' ? makeSource : makeTarget)({ httpClient: client }),
      promotionCodec: () => NODE_CODEC,
    },
  });
  // A refusal on a file comes before the operation touches an environment, so it needs no SDK and no folder.
  if (refusesEarly) return plan();
  return withThrowawaySdk({ env: sourceEnv, httpClient: sourceHttpClient, prefix: 'promotion-source-' }, (makeSource) =>
    withThrowawaySdk({ env: targetEnv, httpClient: targetHttpClient, prefix: 'promotion-target-' }, (makeTarget) => plan(makeSource, makeTarget)));
}

async function main() {
  const argv = process.argv.slice(2);
  const flagError = validateFlags(argv, { known: [...VALUED, ...SWITCHES], needValue: VALUED });
  if (flagError) usageExit(flagError);
  const { flags, positional } = parseArgs(argv);
  if (positional && positional.length) usageExit(`unexpected argument '${positional[0]}': this command only plans`);
  for (const name of ['source-env', 'target-env', 'package', 'app']) if (!flags[name]) usageExit(`--${name} is required`);
  for (const name of SWITCHES) if (flags[name] !== undefined && flags[name] !== true) usageExit(`--${name} takes no value`);
  // The environment URLs are the maker's own input: refuse a bad one here, in its own words, before the catch below
  // replaces every message it cannot vouch for with fixed words.
  for (const name of ['source-env', 'target-env']) {
    try {
      requireDataverseOrigin(flags[name]);
    } catch (err) {
      usageExit(`--${name}: ${err.message}`);
    }
  }
  let result;
  try {
    result = await planFromFlags(flags);
  } catch (err) {
    // A service's error text can quote a record value; print the code, the HTTP status and fixed words only.
    const { code, statusCode, message } = findingOf(err, 'PROMOTION_PLAN_FAILED');
    emitResult(false, { ok: false, error: message, code, ...(statusCode !== undefined ? { statusCode } : {}) }, { ascii: true });
    return;
  }
  emitResult(result.ok, result, { ascii: true });
}

module.exports = { planFromFlags };

if (require.main === module) {
  main().catch((err) => {
    makeWritesBlocking(process.stdout, process.stderr);
    const { code, message } = findingOf(err, 'PROMOTION_PLAN_FAILED');
    process.stderr.write(`Error (${code}): ${message}\n`);
    process.exit(1);
  });
}
