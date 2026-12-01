#!/usr/bin/env node
'use strict';
// Plans promoting an app from one environment to another — PLAN ONLY. The target environment's SDK reads both
// environments (GET only) and says whether the package could be promoted: ready, refused (with every refusal) or unknown.
// There is no apply here and no fallback to a plain solution import; engine/read/promotion-plan.js explains why.

const { parseArgs, validateFlags, emitResult, requireDataverseOrigin } = require('./lib/dataverse-auth.js');
const { withThrowawaySdk } = require('./lib/throwaway-sdk.js');
const { createAzHttpClient } = require('./lib/sdk-http-client.js');
const { nodeTransport } = require('./host/node-transport.js');
const { makeWritesBlocking } = require('./lib/output-redaction.js');
const { findingOf } = require('../engine/support/readonly-operations.js');
const { runReadOperation } = require('./host/read-operation.js');
const { createNodeStateFiles } = require('./host/node/state-files.js');
const { NODE_CODEC } = require('./host/node/promotion-codec.js');

const USAGE = 'Usage: node scripts/plan-app-promotion.js --source-env <envUrl> --target-env <envUrl> --package <solution.zip> --app <appUniqueName>\n'
  + '         [--settings <deployment-settings.json>] [--requirements <requirements.json>] [--mode managed|unmanaged]\n'
  + '         [--acknowledge-non-atomic-import] [--overwrite-unmanaged-customizations] [--publish-workflows] [--publish-app]';
const SWITCHES = ['acknowledge-non-atomic-import', 'overwrite-unmanaged-customizations', 'publish-workflows', 'publish-app'];
const VALUED = ['source-env', 'target-env', 'package', 'app', 'settings', 'requirements', 'mode'];

function usageExit(message) {
  makeWritesBlocking(process.stdout, process.stderr);
  process.stderr.write(`${message ? `✗ ${message}\n` : ''}${USAGE}\n`);
  process.exit(1);
}

// The flags as the operation's input, read as before: settings and requirements count when truthy, a switch only when `true`. A value
// of another type maps to one refused in the same words: a non-string app is a missing one, a mode an unknown one, a file an unreadable one.
// Each flag is read as often and in the order it always was (a caller's bag can be backed by getters): package, app, mode, settings,
// requirements, the switches.
function inputOf(flags) {
  const pkg = flags.package;
  const app = flags.app;
  const mode = flags.mode;
  const settings = flags.settings ? flags.settings : undefined;
  const requirements = flags.requirements ? flags.requirements : undefined;
  const named = (key, value) => (value ? { [key]: typeof value === 'string' ? value : '' } : {});
  return {
    ...(typeof pkg === 'string' ? { package: pkg } : {}),
    ...(typeof app === 'string' ? { app } : {}),
    ...(mode !== undefined ? { mode: typeof mode === 'string' ? mode : '' } : {}),
    ...named('settings', settings),
    ...named('requirements', requirements),
    acknowledgeNonAtomicImport: flags['acknowledge-non-atomic-import'] === true,
    overwriteUnmanagedCustomizations: flags['overwrite-unmanaged-customizations'] === true,
    publishWorkflows: flags['publish-workflows'] === true,
    publishApp: flags['publish-app'] === true,
  };
}

// The input's files, read once and in the operation's order (package, settings, requirements) BEFORE the throwaway folders exist: the
// script always read them first, so a missing or malformed file is refused with no folder made. The operation then reads them through
// a port that replays these reads — the same bytes, or the same error — so its refusals are its own. `refusesEarly` says the operation
// will refuse its input on a file before it reaches either environment.
function preReadFiles(files, input) {
  const reads = new Map();
  const read = (method, file) => {
    const key = `${method}:${file}`;
    if (!reads.has(key)) {
      try {
        reads.set(key, { value: files[method](file) });
      } catch (error) {
        reads.set(key, { error });
      }
    }
    const done = reads.get(key);
    if (done.error) throw done.error;
    return done.value;
  };
  const readable = (file) => {
    try {
      JSON.parse(read('readText', file).replace(/^\uFEFF/, ''));
      return true;
    } catch {
      return false;
    }
  };
  let refusesEarly = typeof input.package !== 'string';
  if (!refusesEarly) {
    try {
      read('readBytes', input.package);
    } catch {
      refusesEarly = true;
    }
  }
  if (!refusesEarly && input.settings !== undefined) refusesEarly = !readable(input.settings);
  if (!refusesEarly && input.requirements !== undefined) refusesEarly = !readable(input.requirements);
  return { refusesEarly, port: { readBytes: (file) => read('readBytes', file), readText: (file) => read('readText', file) } };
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
