#!/usr/bin/env node
'use strict';
// Read-only recovery of interrupted default configuration creates (#807).
//
// WHY. A default build saves a receipt in the app workspace (host/configuration-create-state.js) before it creates environment
// variables, connection references, Custom APIs or duplicate detection rules, and every build, changed-only run and teardown stops
// while that receipt holds an unfinished unit (host/configuration-create-guard.js). This command is the one way forward: it reads the
// environment with GETs only, says what it found, and changes nothing but the local receipt. It never creates, updates or deletes a
// service row, never adds solution membership and never publishes; a missing row is described for a person to complete by hand, never
// sent from here.
//
// Usage:
//   node configuration-recovery.js inspect --app-dir <app-folder> [--env <envUrl>]
//   node configuration-recovery.js prepare --app-dir <app-folder> --env <envUrl> --unit <unitId>
//        --resolution accept-current|defer|cancel-unsent [--deployment-settings <file>]
//   node configuration-recovery.js resolve --app-dir <app-folder> --env <envUrl> --unit <unitId>
//        --resolution accept-current|defer|cancel-unsent --approval-token <token> [--accept-current-private-state]
//        [--deployment-settings <file>]
//   node configuration-recovery.js resolve --app-dir <app-folder> --resolution quarantine-unreadable
//        --acknowledge-unknown-dispatch [--quarantine-id <id>]
// `--spec @<app-folder>/app-spec.json` and `--workspace <dir>` may stand for `--app-dir`, as the build accepts them; the workspace is the
// build's (`<app-folder>/.maker-workspace` unless --workspace names another). `--language-code <lcid>` overrides the receipt's language.
//
// `--env` is required for prepare and resolve of a unit, even a deferral that reads nothing: the receipt keeps only a fingerprint of the
// environment, and a resolution must be checked against the environment it is meant for BEFORE anything is read or changed. Inspect
// without `--env` reports only what the workspace holds.
//
// Result contract: stdout is one JSON object. Inspect and prepare exit 0 with `ok: true`. Every refusal exits 1 with
// `{ ok: false, code, retry: 'never', error, unitId?, rootId?, rootKind?, reason?, nextStep? }`. A completed resolution is NOT a build
// success: it exits 1 with `code: 'configuration-create-reconciled'`, and the next build is a fresh invocation.

const fs = require('node:fs');
const path = require('node:path');
const { parseArgs, validateFlags, readJsonArg, emitResult, dataverseOrigin } = require('./host/dataverse-auth.js');
const { migrateAppSpec } = require('./host/app-spec.js');
const { appUniqueName } = require('../engine/contract/app-unique-name.js');
const { withAppBuildLease, buildLockName } = require('./host/app-operation-lease.js');
const { readOnlyHttpClient } = require('../engine/support/readonly-operations.js');
const { isRestrictedSolution } = require('../engine/managed/system-solutions.js');
const A = require('./host/configuration-artifacts.js');
const B = require('./host/configuration-create-bindings.js');
const P = require('./host/configuration-create-plan.js');
const S = require('./host/configuration-create-state.js');
const R = require('./host/configuration-create-recovery.js');
const { createDeclarationsOf } = require('./host/configuration-create-guard.js');
const { legacyConfigurationArtifacts, checkLegacyConfigurationPair, isLegacyCopyRefusal } = require('./host/workspace-configuration-memory.js');
const { hasUnsyncedEdits } = require('../engine/support/unsynced-edits.js');
const { disposeSdk } = require('../engine/transport/sdk-lifetime.js');
const { FLAG_RULES, UsageError } = require('../engine/features/configuration/configuration-recovery-arguments.js');
const { createConfigurationRecoveryRun } = require('../engine/features/configuration/configuration-recovery-run.js');
const { recoveryHost, registerRecoveryHost } = require('./host/configuration-recovery-node.js');

const KT = P.CONFIGURATION_CREATE_KIND_TABLE;
const RECEIPT_KT = P.CONFIGURATION_CREATE_RECEIPT_KIND_TABLE;
const halt = S.configurationCreateHalt;
// The SDK artifact type of each receipt root kind whose workspace copy a build fetches over (configuration-artifacts refuseLocalDraft).
const DRAFT_TYPE_OF = Object.freeze({ 'custom-api': KT['custom-api'].bindingKind, 'duplicate-rule': KT['duplicate-rule'].bindingKind });

// The az-token client the command reads the environment with, made at its use as the command always made it.
const azHttpClient = (origin) => require('./host/sdk-http-client.js').createAzHttpClient(origin, require('./host/node-transport.js').nodeTransport(origin));

// The command's rules run in the engine (engine/features/configuration/configuration-recovery-run.js) over a Node host made of what this
// command took above and its suppliers of what it requires at a use (scripts/host/configuration-recovery-node.js). The command line
// calls the rules directly, not the engine operation configuration.recover (scripts/modelapps.js serves that, over the host registered
// here), so starting the command loads no more than it did.
const host = recoveryHost({
  fs, path, makerSdk: () => require('./host/maker-sdk.js'), workspaceUpgrade: () => require('./host/node/workspace-upgrade.js'), azHttpClient,
  readJsonArg, dataverseOrigin, migrateAppSpec, appUniqueName, withAppBuildLease, buildLockName,
  readOnlyHttpClient, isRestrictedSolution, A, B, P, S, R, createDeclarationsOf, legacyConfigurationArtifacts, checkLegacyConfigurationPair,
  isLegacyCopyRefusal, hasUnsyncedEdits, disposeSdk, KT, RECEIPT_KT, halt, DRAFT_TYPE_OF,
});
registerRecoveryHost(host);
const recovery = createConfigurationRecoveryRun(host);

// The four reads host/configuration-create-recovery.js accepts, over a GET-only Dataverse reader (see the rules for each read).
function readPortsOver(dataverse, options) {
  return recovery.readPortsOver(dataverse, options);
}

// What the App Spec asks of a recorded unit's root today, as the hash accept-current compares with the recorded one; null when it
// cannot be computed (see the rules).
function currentIntentOf(spec, unit, options) {
  return recovery.currentIntentOf(spec, unit, options);
}

/**
 * Runs one recovery command and answers { ok, payload } without exiting (main prints it with emitResult).
 *   deps.httpClient(origin) -> { get(url) }   the raw client (default: the az-token client); wrapped read-only before any use
 *   deps.warn(text), deps.invalidate(dir), deps.leaseDeps, deps.owner   seams for tests
 */
async function runRecoveryCommand(argv, deps = {}) {
  const defaults = {
    httpClient: azHttpClient,
    warn: (text) => process.stderr.write(`\u26a0 ${text}\n`),
  };
  // The flags are checked inside the rules' guard, each time against a fresh declaration of the command's flags, as the command always
  // declared them: a refusal the check throws with a code is the command's refusal, one without is thrown on.
  return recovery.runRecoveryLine(() => {
    const flagError = validateFlags(argv, { known: [...FLAG_RULES.known], needValue: [...FLAG_RULES.needValue] });
    if (flagError) throw new UsageError(flagError);
    return parseArgs(argv);
  }, deps, defaults);
}

async function main() {
  let result;
  try {
    result = await runRecoveryCommand(process.argv.slice(2));
  } catch (error) {
    emitResult(false, { ok: false, error: `configuration recovery stopped: ${error && error.message ? error.message : String(error)}` });
    return;
  }
  emitResult(result.ok, result.payload);
}

if (require.main === module) main();

module.exports = { runRecoveryCommand, readPortsOver, currentIntentOf };