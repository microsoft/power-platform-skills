#!/usr/bin/env node
'use strict';
// ai-preflight: read-only AI readiness report for a Power Platform environment.
// Calls sdk.getAiReadiness and prints a per-feature on/off summary plus admin actions
// for any disabled features. Never fails on a disabled feature (informational); exits
// non-zero only on a usage error (missing --env) or an unexpected failure.
//
// Usage: node ai-preflight.js --env <orgUrl> [--app <uniqueName>]

const { parseArgs, validateFlags, emitResult } = require('./host/dataverse-auth.js');
const { createAzHttpClient } = require('./host/sdk-http-client.js');
const { nodeTransport } = require('./host/node-transport.js');
// The report's reads and its judgement are the engine operation ai.preflight (engine/features/app/ai-preflight.js); this script
// builds the SDK it reads through, runs the operation on the engine's one pipeline, and prints its answer. runPreflight and
// featureLine stay exported from here for the callers that require them by this path.
const { runPreflight, featureLine } = require('../engine/features/app/ai-preflight.js');
const { createNodeEngine } = require('./host/engine-node-core.js');
const { makeTempWorkspace, sdkWorkspace } = require('./host/temp-workspace.js');
const { makeWritesBlocking } = require('./host/output-redaction.js'); const { familiesOf } = require('../engine/support/sdk-families.js');

async function main() {
  const argv = process.argv.slice(2);
  const { flags } = parseArgs(argv);
  const USAGE = 'Usage: node scripts/ai-preflight.js --env <orgUrl> [--app <uniqueName>]';
  const flagError = validateFlags(argv, { known: ['env', 'app'], needValue: ['env', 'app'] });
  if (flagError) {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(`\u2717 ${flagError}\n${USAGE}\n`);
    process.exit(1);
  }
  const env = flags.env;
  const app = flags.app || null;

  if (!env) {
    process.stderr.write(USAGE + '\n');
    process.exit(1);
  }

  // getAiReadiness is a read-only org/app query, but the vendored SDK expects an initialized
  // workspace (throws WorkspaceNotInitializedError otherwise) - mirror the other entrypoints:
  // create a throwaway workspace, initWorkspace(), and remove it in finally.
  const workspaceDir = makeTempWorkspace('ai-preflight-');

  let report;
  const workspace = sdkWorkspace(workspaceDir);
  try {
    const { createMakerSdk, createNodeWorkspaceStorage } = require('./host/maker-sdk.js');
    const httpClient = createAzHttpClient(env, nodeTransport(env));
    const sdk = workspace.holdSdk(createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(workspaceDir), instanceUrl: env, httpClient }));
    // Keep SDK construction inside the protected region too: a constructor failure happens after the
    // temp directory exists, so the finally must own both construction and init to avoid leaks.
    await sdk.initWorkspace();
    // The local profile with full diagnostics: a thrown read comes back as the envelope's cause, the thrown value itself, and is
    // rethrown, so a failed read prints as it always did; the host gives the engine no token source, so no redaction scope rewrites
    // the answer (engine-node-core.js). The port methods are arrows that look the SDK method up at call time, as the script's own
    // calls did.
    const engine = createNodeEngine({
      env: process.env,
      capabilities: ['environment'],
      environment: { getAiReadiness: (options) => familiesOf(sdk).appSettings.getAiReadiness(options), queryRecords: (entity, opts) => familiesOf(sdk).records.queryRecords(entity, opts) },
    });
    const answer = await engine.run({ op: 'ai.preflight', input: app ? { app } : {} });
    if (!answer.ok) throw 'cause' in answer.error ? answer.error.cause : Object.assign(new Error(answer.error.message), { code: answer.error.code });
    const { appError, ...preflight } = answer.result;
    // The run's last writes: these lines, then the result and the exit, with no turn of the event loop between them - made blocking (host/output-redaction.js).
    makeWritesBlocking(process.stdout, process.stderr);
    if (appError !== undefined) {
      process.stderr.write(`\nWarning: could not resolve app '${app}' (${appError}); reporting readiness gates only.\n`);
    }
    report = preflight;

    process.stderr.write('\nAI Feature Readiness\n');
    process.stderr.write('====================\n');
    for (const f of report.features) process.stderr.write(featureLine(f));
    if (report.adminActions.length) {
      process.stderr.write('\nAdmin actions required:\n');
      for (const a of report.adminActions) {
        process.stderr.write(`  \u2022 ${a}\n`);
      }
    } else {
      process.stderr.write('\nAll AI features are available (enabled, or already in effect).\n');
    }
  } finally {
    // emitResult() calls process.exit(), so clean up the throwaway workspace BEFORE emitting. Quietly: this is an informational
    // read-only probe, and cleanup must not turn an otherwise successful readiness report into a script failure.
    workspace.cleanup({ quietly: true });
  }

  emitResult(true, { ok: true, ...report });
}

module.exports = { runPreflight, featureLine };

if (require.main === module) {
  main().catch((err) => {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(`Error: ${err.message}\n`);
    process.exit(1);
  });
}
