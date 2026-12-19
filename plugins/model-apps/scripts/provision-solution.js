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

const { parseArgs, validateFlags, emitResult } = require('./host/dataverse-auth');
const { createAzHttpClient } = require('./host/sdk-http-client');
const { nodeTransport } = require('./host/node-transport');
const { odataLit } = require('../engine/contract/odata.js');
const { createNodeEngine } = require('./host/engine-node-core.js');
const { findPublisher: findPublisherWith } = require('../engine/features/solution/provision.js');
const { makeTempWorkspace, sdkWorkspace } = require('./host/temp-workspace.js');
const { makeWritesBlocking } = require('./host/output-redaction.js'); const { familiesOf } = require('../engine/support/sdk-families.js');

/**
 * Finds the publisher to use for the solution (engine/features/solution/provision.js): the one named, else the environment's
 * default publisher (the Default solution's), else any customizable one.
 * @param {object} sdk - SDK client with queryRecords
 * @param {string|null} publisherUniqueName - Explicit publisher uniquename or null for default
 * @returns {Promise<{publisherid: string, uniquename: string, customizationprefix: string}|null>}
 */
function findPublisher(sdk, publisherUniqueName) {
  return findPublisherWith((table, options) => familiesOf(sdk).records.queryRecords(table, options), publisherUniqueName);
}

/**
 * Runs the engine operation solution.provision through the engine's one pipeline (the command line's `local` profile, full
 * diagnostics) with the SDK as its environment port, and answers as this script always has:
 * { ok: true, solutionId, uniqueName, friendlyName, publisherUniqueName, publisherPrefix } or { ok: false, error }. Never throws
 * for a failed request: its message is the error.
 *
 * Why the printed output cannot change: under 'full' diagnostics a refusal keeps its own message and a throw is kept as the
 * envelope's `cause` (the thrown value itself), so `error` is the text the script printed before; and this host gives the engine
 * no token source, so no redaction scope rewrites a result (engine-node-core.js). The port methods are arrows that look the SDK
 * method up at call time, as the script's own calls did: an invalid name is refused before the SDK is touched, and an SDK without
 * a method fails at that call with the same TypeError.
 * @param {object} args - { envUrl, uniqueName, friendlyName, description?, version?, publisherUniqueName? }
 * @param {object} deps - { sdk } - the maker SDK client (or a test's stand-in with queryRecords and createSolution)
 */
async function runProvisionSolution(args, deps) {
  // A null optional field is absent: the released script read each with `||`, so null took its default, and the engine's input
  // refuses null. (The command line never passes null; a program calling this may.)
  const absent = (value) => (value === null ? undefined : value);
  const { uniqueName, friendlyName } = args;
  const [description, version, publisherUniqueName] = [args.description, args.version, args.publisherUniqueName].map(absent);
  const { sdk } = deps;
  const engine = createNodeEngine({
    env: process.env,
    capabilities: ['environment'],
    environment: { queryRecords: (table, options) => familiesOf(sdk).records.queryRecords(table, options), createSolution: (request) => sdk.createSolution(request) },
  });
  // An omitted flag is undefined, which encodeRequest leaves out, so the snapshot sees only what was given.
  const answer = await engine.run({ op: 'solution.provision', input: { uniqueName, friendlyName, description, version, publisherUniqueName } });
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
    process.stderr.write(`\u2717 ${flagError}\n${USAGE}\n`);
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
    const { createMakerSdk, createNodeWorkspaceStorage } = require('./host/maker-sdk.js');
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
