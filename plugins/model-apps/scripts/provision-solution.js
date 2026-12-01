#!/usr/bin/env node

// Creates a Dataverse solution via the SDK.
// Solutions are containers for tables, columns, relationships, model-driven apps,
// and other customizations. Every new component lands in exactly one solution.
//
// Usage:
//   node provision-solution.js <envUrl> <uniqueName> <friendlyName>
//     [--description <text>]
//     [--version 1.0.0.0]
//     [--publisher <uniqueName>]    (default: env's Default Publisher)
//
// uniqueName must start with a letter, then letters, digits, or underscores
// (no hyphens, no spaces). Returns lower-case in API responses regardless of
// what you submit.
//
// Output: { "ok": true, "solutionId": "...", "uniqueName": "...", "publisherUniqueName": "...", "publisherPrefix": "..." }

const { parseArgs, validateFlags, emitResult } = require('./lib/dataverse-auth');
const { createAzHttpClient } = require('./lib/sdk-http-client');
const { nodeTransport } = require('./host/node-transport');
const { odataLit } = require('./lib/odata.js');
const { runDirect } = require('../engine/direct-run.js');
const provisionOperation = require('../engine/operations/solution-provision.js');
const { findPublisher: findPublisherWith } = require('../engine/features/solution/provision.js');
const { makeTempWorkspace, sdkWorkspace } = require('./lib/temp-workspace.js');
const { makeWritesBlocking } = require('./lib/output-redaction.js');

/**
 * Finds the publisher to use for the solution (engine/features/solution/provision.js): the one named, else the environment's
 * default publisher (the Default solution's), else any customizable one.
 * @param {object} sdk - SDK client with queryRecords
 * @param {string|null} publisherUniqueName - Explicit publisher uniquename or null for default
 * @returns {Promise<{publisherid: string, uniquename: string, customizationprefix: string}|null>}
 */
function findPublisher(sdk, publisherUniqueName) {
  return findPublisherWith((table, options) => sdk.queryRecords(table, options), publisherUniqueName);
}

/**
 * Runs the engine operation solution.provision with the SDK as its environment port, and answers as this script always has:
 * { ok: true, solutionId, uniqueName, friendlyName, publisherUniqueName, publisherPrefix } or { ok: false, error }. Never throws
 * for a failed request: its message is the error.
 * @param {object} args - { envUrl, uniqueName, friendlyName, description?, version?, publisherUniqueName? }
 * @param {object} deps - { sdk } — the maker SDK client (or a test's stand-in with queryRecords and createSolution)
 */
async function runProvisionSolution(args, deps) {
  const { uniqueName, friendlyName, description, version, publisherUniqueName } = args;
  const input = { uniqueName, friendlyName, description, version, publisherUniqueName };
  const answer = await runDirect(provisionOperation, { input, ports: { environment: deps.sdk } });
  if (answer.ok) return { ok: true, ...answer.result };
  // A thrown error's own `message` (the script answered `e.message`, whatever was thrown); a refusal's text otherwise.
  const { error } = answer;
  return { ok: false, error: 'cause' in error ? error.cause.message : error.message };
}
async function main() {
  const argv = process.argv.slice(2);
  const { positional, flags } = parseArgs(argv);
  const USAGE = 'Usage: node provision-solution.js <envUrl> <uniqueName> <friendlyName> [--description <text>] [--version 1.0.0.0] [--publisher <uniqueName>]';
  // All three optional flags carry a value that is written into the solution record; a bare
  // `--publisher` would otherwise reach Dataverse as boolean true.
  const flagError = validateFlags(argv, {
    known: ['description', 'version', 'publisher'],
    needValue: ['description', 'version', 'publisher'],
  });
  if (flagError) {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(`✗ ${flagError}\n${USAGE}\n`);
    process.exit(1);
  }
  if (positional.length < 3) {
    process.stderr.write(USAGE + '\n');
    process.exit(1);
  }
  const [envUrl, uniqueName, friendlyName] = positional;

  const sdkTempDir = makeTempWorkspace('provision-solution-');

  let result;
  let error;
  const workspace = sdkWorkspace(sdkTempDir);
  try {
    const { createMakerSdk, createNodeWorkspaceStorage } = require('./lib/maker-sdk.js');
    const httpClient = createAzHttpClient(envUrl, nodeTransport(envUrl));
    const sdk = workspace.holdSdk(createMakerSdk({
      workspaceStorage: createNodeWorkspaceStorage(sdkTempDir), // unused workspace (no metadata persistence needed)
      instanceUrl: envUrl,
      httpClient,
    }));
    // initWorkspace() is INSIDE the try so the finally below always removes the temp workspace, even
    // if SDK construction or init itself throws (otherwise a failed constructor leaked sdkTempDir).
    // Consistent with teardown-model-app's fail-safe pattern; harmless for the Dataverse-only ops here.
    await sdk.initWorkspace();
    result = await runProvisionSolution(
      {
        envUrl,
        uniqueName,
        friendlyName,
        description: flags.description,
        version: flags.version,
        publisherUniqueName: flags.publisher,
      },
      { sdk }
    );
  } catch (e) {
    error = e;
  } finally {
    // emitResult() calls process.exit(), so remove the temp workspace BEFORE emitting. Quietly, to preserve the
    // primary provisioning error: Windows can keep a transient handle open after SDK initialization, and masking
    // the real Dataverse/SDK failure would make the script harder to recover.
    workspace.cleanup({ quietly: true });
  }

  if (error) emitResult(false, error);
  else if (result.ok) emitResult(true, result);
  else emitResult(false, new Error(result.error));
}

if (require.main === module) {
  main().catch((err) => emitResult(false, err));
}

module.exports = { runProvisionSolution, findPublisher, odataEscape: odataLit };
