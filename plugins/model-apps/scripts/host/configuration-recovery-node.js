'use strict';
// The Node host of the configuration recovery command's rules (engine/features/configuration/configuration-recovery-run.js), for the
// command line (scripts/configuration-recovery.js) and the engine operation configuration.recover (scripts/modelapps.js).
//
// The command line owns what it takes: it requires its modules as it always did and reads the plan's two kind tables, the state
// module's halt and the two draft kinds when it loads, then hands them here (`recoveryHost(captures)`), with a supplier for each module
// it requires at a use. So a command line loaded afresh (a new module instance) takes what IT loaded, and the modules it required at a
// use (host/maker-sdk.js, host/node/workspace-upgrade.js, and its az-token client over host/sdk-http-client.js and host/node-transport.js)
// are required by it, at that same use, with its own literal paths. Each function it destructured is handed on as
// `(...args) => fn(...args)`, called on nothing as it was;
// each configuration module it kept whole is handed as a supplier of the module, so each member is read off it at the call; node:path's
// functions are taken at the call, BEFORE the producer of their arguments runs (the order of `path.join(path.resolve(dir), name)`).
//
// The engine operation runs over the host of the command line as it is loaded now (registeredRecoveryHost), never over a copy kept
// from an earlier load.

// The host the command line registered when it loaded; it registers again whenever it is loaded again.
let registered = null;

/**
 * The recovery rules' host over the command line's captures (see the rules for each member's contract).
 * @param {object} c what scripts/configuration-recovery.js took when it loaded, and its suppliers of what it requires at a use
 */
function recoveryHost(c) {
  const { fs, path, makerSdk, workspaceUpgrade, azHttpClient, readJsonArg, dataverseOrigin, migrateAppSpec, appUniqueName, withAppBuildLease, buildLockName, readOnlyHttpClient,
    isRestrictedSolution, A, B, P, S, R, createDeclarationsOf, legacyConfigurationArtifacts, checkLegacyConfigurationPair, isLegacyCopyRefusal,
    hasUnsyncedEdits, disposeSdk, KT, RECEIPT_KT, halt, DRAFT_TYPE_OF } = c;

  // An SDK over the durable workspace that can only compare a copy with its snapshot (diffArtifact reads the two files of an initialised
  // workspace). Its storage refuses every write and delete and its client refuses every request, so nothing it is asked can fetch over,
  // rewrite or discard a draft, or reach the environment. A folder an earlier version of the plugin wrote is upgraded by the SDK the
  // first time it is read; that upgrade stays in memory (host/node/workspace-upgrade.js overlayStorage), so the copy is compared, never
  // refused for it, and the folder is left as it was.
  function readOnlySdkOver(storage, origin) {
    const { createMakerSdk } = makerSdk();
    const refused = (what) => async () => { throw new Error(`configuration recovery compares workspace copies only: ${what} refused`); };
    const readOnly = workspaceUpgrade().overlayStorage(storage, { refuse: (member) => refused(`workspace ${member}`)() });
    return createMakerSdk({ workspaceStorage: readOnly, instanceUrl: origin, httpClient: { request: refused('a service request'), send: refused('a service request') } });
  }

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
    guardDeclarationsOf: (...args) => createDeclarationsOf(...args),
    legacyConfigurationArtifacts: (...args) => legacyConfigurationArtifacts(...args),
    checkLegacyConfigurationPair: (...args) => checkLegacyConfigurationPair(...args),
    isLegacyCopyRefusal: (...args) => isLegacyCopyRefusal(...args),
    hasUnsyncedEdits: (...args) => hasUnsyncedEdits(...args),
    disposeSdk: (...args) => disposeSdk(...args),
    // A call expression takes its function before it evaluates its arguments: `path.join` is read here, then the producer runs.
    resolvePath: (produce) => path.resolve(...produce()),
    joinPath: (produce) => path.join(...produce()),
    dirname: (produce) => path.dirname(...produce()),
    basename: (produce) => path.basename(...produce()),
    draftKinds: () => DRAFT_TYPE_OF,
    exists: (p) => fs.existsSync(p),
    readText: (file) => fs.readFileSync(file, 'utf8'),
    readdirRecursive: (dir) => fs.readdirSync(dir, { recursive: true }),
    workspaceStorage: (dir) => {
      const { createNodeWorkspaceStorage } = makerSdk();
      return createNodeWorkspaceStorage(dir);
    },
    readOnlySdk: (storage, origin) => readOnlySdkOver(storage, origin),
    httpClient: (...args) => azHttpClient(...args),
  };
}

/** Called by the command line as it loads: the host the engine operation runs over from now on. */
function registerRecoveryHost(host) {
  registered = host;
}

/**
 * The host the command line registered when it was last loaded. The caller requires the command line first (host/engine-node-host.js
 * does, at each call): this module never requires it back, so the two form no require cycle.
 */
function registeredRecoveryHost() {
  if (registered === null) throw new Error('configuration recovery: the command line registered no host');
  return registered;
}

module.exports = { recoveryHost, registerRecoveryHost, registeredRecoveryHost };
