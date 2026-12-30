#!/usr/bin/env node
// provision-entities CLI: provision Dataverse entities via the shared core.
// Validates the input, builds SDK clients, runs the shared provision functions, and prints
// a structured JSON result. Dry-run by default; --apply writes. --sample-data opt-in.
//
// Usage:
//   node provision-entities.js --env <orgUrl> --input @<path> [--apply] [--sample-data] [--language-code|--languageCode <lcid>]
//
// The rules and the run are the engine's entities.provision (engine/operations/entities-provision.js, its rules in
// engine/features/tables/entities-provision.js) over this machine's environment port (host/entities-provision-node.js). This file
// is the command line: the arguments, the two SDK workspaces, the printing and the exit code. The provisioning core, the client's
// factories and the workspaces are destructured here, when the entry is required, as the script always did: an export replaced
// afterwards is not the one a run uses, and each is called bare (scripts/tests/fixtures/write-scripts-captures.json). The engine and the
// SDK bundle load where they are first used.
const path = require('node:path');
const { provisionSolution, provisionDataModel, provisionSampleData, checkLocalizedLabelLanguages } = require('./host/entity-provision.js');
const { createAzHttpClient } = require('./host/sdk-http-client.js');
const { nodeTransport } = require('./host/node-transport.js');
const { makeTempWorkspace, sdkWorkspace } = require('./host/temp-workspace.js');
const { parseArgs, validateFlags, readAliasedFlag, readJsonArg, emitResult, readProvisionedLanguages, dataverseRequest } = require('./host/dataverse-auth.js');
const { makeWritesBlocking } = require('./host/output-redaction.js');

// Construct the SDK against the vendored bundle + an az-token HttpClient. Two clients:
//   sdk          - carries solutionUniqueName (metadata + record writes auto-join the solution via the MSCRM.SolutionUniqueName header).
//   provision    - header-less; used for discovery reads (findTables/findColumns/fetchEntityMetadata/queryRecords).
// `apply` (main()'s own --apply): both sessions' write path is this command's stock default, so each holds the write permission minted
// for this run (engine/transport/write-outcome.js), required once the sessions are made; no other caller's sessions hold one.
async function makeSdk(env, input, apply = false) {
  const { createMakerSdk, createNodeWorkspaceStorage } = require('./host/maker-sdk.js');
  const httpClient = createAzHttpClient(env, nodeTransport(env));
  const sdkTempDir = makeTempWorkspace('provision-');
  const provisionTempDir = makeTempWorkspace('provision-');
  // Both instances are ended before their folders go (host/temp-workspace.js sdkWorkspace).
  const { holdSdk, cleanup } = sdkWorkspace([sdkTempDir, provisionTempDir]);
  let sdk, provision;
  // Everything fallible after the directories exist runs INSIDE this guard, because the caller's
  // `finally { cleanup() }` only becomes reachable once this function RETURNS - so anything that
  // throws before the return strands both temp directories for the life of the machine.
  //
  // That deliberately includes the `createMakerSdk` CONSTRUCTORS, not just `initWorkspace`: the
  // constructor now builds the injected-storage adapter (`createNodeWorkspaceStorage`), so it
  // touches the filesystem and can fail on its own. Guarding only the init left the first
  // construction outside the net. Matches provision-solution.js and ai-preflight.js, which already
  // keep construction inside their protected region for this exact reason.
  try {
    sdk = holdSdk(createMakerSdk({
      workspaceStorage: createNodeWorkspaceStorage(sdkTempDir),
      instanceUrl: env,
      httpClient,
      solutionUniqueName: input.solution && input.solution.uniqueName,
    }));
    await sdk.initWorkspace();
    provision = holdSdk(createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(provisionTempDir), instanceUrl: env, httpClient }));
    await provision.initWorkspace();
    if (apply === true) { const w = require('../engine/transport/write-outcome.js'), held = w.mintWritePermission(); for (const made of [sdk, provision]) if (typeof made[w.INSTALL_WRITE_PERMISSION] === 'function') made[w.INSTALL_WRITE_PERMISSION](held); }
  } catch (err) {
    cleanup();
    throw err;
  }
  return { sdk, provision, cleanup };
}

/**
 * The testable core: validates, plans, or provisions - the engine's entities.provision under the command line's `local` profile
 * (full diagnostics). `deps` injects { sdk, provision, emit, log, warn, provisionedLanguages } so tests never touch the network.
 *
 * Why what it answers cannot change: a refused document is the operation's INVALID_INPUT, whose details carry the validator's errors,
 * answered as the { ok: false, errors } it always was (an input the engine cannot take as data - not JSON - is refused the same way,
 * with the engine's reason); under 'full' diagnostics a throw is kept as the envelope's `cause` (the thrown value itself), so it is
 * thrown again as it was; and this host gives the engine no token source, so no redaction scope rewrites a result (engine-node-core.js).
 * @param {object} input - the provisioning document
 * @param {object} [opts] - { apply, sampleData, languageCode }
 * @param {object} [deps] - { sdk, provision, emit?, log?, warn?, provisionedLanguages? }
 * @returns {Promise<object>} { ok: false, errors } | { ok: true, dryRun: true, plan } | { ok: true, solution, entities, columns, relationships, records }
 */
async function provisionEntities(input, opts = {}, deps = {}) {
  const { apply, sampleData, languageCode } = opts;
  const { entitiesProvisionPorts } = require('./host/entities-provision-node.js');
  const { createNodeEngine } = require('./host/engine-node-core.js');
  const engine = createNodeEngine({ env: process.env, capabilities: ['environment'], environment: entitiesProvisionPorts(deps, { provisionSolution, provisionDataModel, provisionSampleData, checkLocalizedLabelLanguages }) });
  const answer = await engine.run({
    op: 'entities.provision',
    input: {
      ...(input !== undefined ? { document: input } : {}),
      apply: Boolean(apply),
      sampleData: Boolean(sampleData),
      ...(languageCode !== undefined ? { languageCode } : {}),
    },
  });
  if (answer.ok) return answer.result;
  if ('cause' in answer.error) throw answer.error.cause;
  const { details } = answer.error;
  if (details && Array.isArray(details.errors)) return { ok: false, errors: details.errors };
  return { ok: false, errors: [answer.error.message] };
}

async function main() {
  const argv = process.argv.slice(2);
  const { positional, flags } = parseArgs(argv);
  const USAGE = 'Usage: node provision-entities.js --env <url> --input @<path> [--apply] [--sample-data] [--language-code|--languageCode <lcid>]';
  // A value-less `--language-code` must never fall through to the org default, and an unknown flag
  // must never be dropped while swallowing the token after it.
  const flagError = validateFlags(argv, {
    known: ['env', 'input', 'apply', 'sample-data', 'language-code', 'languageCode'],
    needValue: ['env', 'input', 'language-code', 'languageCode'],
  });
  if (flagError) {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(`\u2717 ${flagError}\n${USAGE}\n`);
    process.exit(1);
  }
  const env = flags.env;
  const inputArg = flags.input || positional[0];

  if (!env || !inputArg) {
    process.stderr.write(USAGE + '\n');
    process.exit(1);
  }

  const inputPath = path.resolve(typeof inputArg === 'string' && inputArg.startsWith('@') ? inputArg.slice(1) : inputArg);
  const input = readJsonArg('@' + inputPath);
  
  const rawLang = readAliasedFlag(flags, 'language-code', 'languageCode');
  let languageCode;
  if (rawLang !== undefined) {
    const { normalizeLanguageCode } = require('./host/app-spec.js');
    languageCode = normalizeLanguageCode(rawLang);
    if (languageCode === null) {
      makeWritesBlocking(process.stdout, process.stderr);
      process.stderr.write(`\u2717 --language-code / --languageCode must be digits only, a positive integer LCID up to 65535 (got '${rawLang}')\n`);
      process.exit(1);
    }
  }

  const opts = {
    apply: flags.apply === true,
    sampleData: flags['sample-data'] === true,
    languageCode,
  };
  
  // Construct SDK clients (offline until first call)
  const { sdk, provision, cleanup } = await makeSdk(env, input, opts.apply);

  let r;
  try {
    const deps = {
      log: (m) => process.stderr.write(m + '\n'),
      warn: (m) => process.stderr.write(`\u26a0 ${m}\n`),
      sdk,
      provision,
      // Only consulted for an explicit override, and any failure resolves to null so a build never
      // breaks on the diagnostic itself.
      provisionedLanguages: () => readProvisionedLanguages(env, (u, method, apiPath, body, options) => dataverseRequest(u, method, apiPath, body, { ...options, ...require('./host/node-transport.js').nodeTransport(u) })),
    };

    r = await provisionEntities(input, opts, deps);
  } finally {
    cleanup();
  }
  // emitResult() calls process.exit(), so emit AFTER cleanup() has run and the lines still queued are handed on.
  if (process.stderr.writableLength) await require('./host/drain-writes.js').drainWrites(process.stderr); emitResult(r.ok, r);
}

if (require.main === module) {
  main().catch((err) => emitResult(false, err));
}

module.exports = { provisionEntities };
