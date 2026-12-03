'use strict';
// The Node host of the configuration recovery command's rules (engine/features/configuration/configuration-recovery-run.js), for the
// command line (scripts/configuration-recovery.js) and the engine operation configuration.recover (scripts/modelapps.js). It holds
// what the command has always taken, each the way it took it:
//   - the modules and functions the command required when it loaded, required here when this module loads (the command requires it
//     as it loads): the functions it destructured are handed as `(...args) => fn(...args)`, each called on nothing as it was; the
//     configuration modules it kept whole are handed as suppliers of the module, so each member is read off it at the call; the plan's
//     two kind tables and the state module's halt are read here once, as the command read them;
//   - what it required at a use (lib/maker-sdk.js, host/node/workspace-upgrade.js, lib/sdk-http-client.js, host/node-transport.js),
//     required at that same use;
//   - node:path and node:fs, each function looked up at the call;
//   - the default warning sink, which reads process.stderr.write at the warning.
const fs = require('node:fs');
const path = require('node:path');
const { readJsonArg, dataverseOrigin } = require('../lib/dataverse-auth.js');
const { migrateAppSpec } = require('../lib/app-spec.js');
const { appUniqueName } = require('../../engine/contract/app-unique-name.js');
const { withAppBuildLease, buildLockName } = require('../lib/app-operation-lease.js');
const { readOnlyHttpClient } = require('../../engine/support/readonly-operations.js');
const { isRestrictedSolution } = require('../../engine/managed/system-solutions.js');
const A = require('../lib/configuration-artifacts.js');
const B = require('../lib/configuration-create-bindings.js');
const P = require('../lib/configuration-create-plan.js');
const S = require('../lib/configuration-create-state.js');
const R = require('../lib/configuration-create-recovery.js');
const { createDeclarationsOf } = require('../lib/configuration-create-guard.js');
const { legacyConfigurationArtifacts, checkLegacyConfigurationPair, isLegacyCopyRefusal } = require('../lib/workspace-configuration-memory.js');
const { hasUnsyncedEdits } = require('../../engine/support/unsynced-edits.js');
const { disposeSdk } = require('../../engine/transport/sdk-lifetime.js');

const KT = P.CONFIGURATION_CREATE_KIND_TABLE;
const RECEIPT_KT = P.CONFIGURATION_CREATE_RECEIPT_KIND_TABLE;
const halt = S.configurationCreateHalt;

// An SDK over the durable workspace that can only compare a copy with its snapshot (diffArtifact reads the two files of an initialised
// workspace). Its storage refuses every write and delete and its client refuses every request, so nothing it is asked can fetch over,
// rewrite or discard a draft, or reach the environment. A folder an earlier version of the plugin wrote is upgraded by the SDK the first
// time it is read; that upgrade stays in memory (host/node/workspace-upgrade.js overlayStorage), so the copy is compared, never refused
// for it, and the folder is left as it was.
function readOnlySdkOver(storage, origin) {
  const { createMakerSdk } = require('../lib/maker-sdk.js');
  const refused = (what) => async () => { throw new Error(`configuration recovery compares workspace copies only: ${what} refused`); };
  const readOnly = require('./node/workspace-upgrade.js').overlayStorage(storage, { refuse: (member) => refused(`workspace ${member}`)() });
  return createMakerSdk({ workspaceStorage: readOnly, instanceUrl: origin, httpClient: { request: refused('a service request'), send: refused('a service request') } });
}

/** The recovery rules' host (see engine/features/configuration/configuration-recovery-run.js for each member's contract). */
function recoveryHost() {
  return {
    artifacts: () => A,
    bindings: () => B,
    plan: () => P,
    state: () => S,
    recovery: () => R,
    kindTable: () => KT,
    receiptKindTable: () => RECEIPT_KT,
    halt: (...args) => halt(...args),
    readJsonArg: (...args) => readJsonArg(...args),
    dataverseOrigin: (...args) => dataverseOrigin(...args),
    migrateAppSpec: (...args) => migrateAppSpec(...args),
    appUniqueName: (...args) => appUniqueName(...args),
    withAppBuildLease: (...args) => withAppBuildLease(...args),
    buildLockName: (...args) => buildLockName(...args),
    readOnlyHttpClient: (...args) => readOnlyHttpClient(...args),
    isRestrictedSolution: (...args) => isRestrictedSolution(...args),
    createDeclarationsOf: (...args) => createDeclarationsOf(...args),
    legacyConfigurationArtifacts: (...args) => legacyConfigurationArtifacts(...args),
    checkLegacyConfigurationPair: (...args) => checkLegacyConfigurationPair(...args),
    isLegacyCopyRefusal: (...args) => isLegacyCopyRefusal(...args),
    hasUnsyncedEdits: (...args) => hasUnsyncedEdits(...args),
    disposeSdk: (...args) => disposeSdk(...args),
    resolvePath: (...args) => path.resolve(...args),
    joinPath: (...args) => path.join(...args),
    dirname: (p) => path.dirname(p),
    basename: (p) => path.basename(p),
    exists: (p) => fs.existsSync(p),
    readText: (file) => fs.readFileSync(file, 'utf8'),
    readdirRecursive: (dir) => fs.readdirSync(dir, { recursive: true }),
    workspaceStorage: (dir) => {
      const { createNodeWorkspaceStorage } = require('../lib/maker-sdk.js');
      return createNodeWorkspaceStorage(dir);
    },
    readOnlySdk: (storage, origin) => readOnlySdkOver(storage, origin),
    httpClient: (origin) => require('../lib/sdk-http-client.js').createAzHttpClient(origin, require('./node-transport.js').nodeTransport(origin)),
    warn: (text) => process.stderr.write(`⚠ ${text}\n`),
  };
}

module.exports = { recoveryHost };
