'use strict';
// The build's SDKs as a dry run makes them, with a test's own `createMakerSdk`. A plan or a preview runs on the plan host
// (host/build-plan-host.js, loaded on demand by build-model-app.js's selector), which makes both SDKs in host/build-root-bases.js
// makeBuildBases; each of the two takes what it needs from lib/maker-sdk.js by destructuring as it loads. A loadCli `requires` map
// reaches only the entry's own imports, so it can no longer stand in for the SDK factory there. This replaces the factory (and,
// when given, the workspace storage) on lib/maker-sdk.js's own exports, drops those two host modules from the require cache so the
// run loads them over the replacement, and restores both afterwards — so nothing of it outlives the run it was asked for.
const path = require('node:path');

const SCRIPTS = path.resolve(__dirname, '..', '..');
const HOST_MODULES = Object.freeze(['build-root-bases.js', 'build-plan-host.js'].map((f) => path.join(SCRIPTS, 'host', f)));

/**
 * @template T
 * @param {{ createMakerSdk: Function, createNodeWorkspaceStorage?: Function }} stub
 * @param {() => Promise<T>} run
 * @returns {Promise<T>}
 */
async function withPlanHostMakerSdk(stub, run) {
  const makerSdk = require(path.join(SCRIPTS, 'lib', 'maker-sdk.js'));
  const real = { createMakerSdk: makerSdk.createMakerSdk, createNodeWorkspaceStorage: makerSdk.createNodeWorkspaceStorage };
  const forget = () => { for (const f of HOST_MODULES) delete require.cache[f]; };
  forget();
  makerSdk.createMakerSdk = stub.createMakerSdk;
  if (stub.createNodeWorkspaceStorage) makerSdk.createNodeWorkspaceStorage = stub.createNodeWorkspaceStorage;
  try {
    return await run();
  } finally {
    Object.assign(makerSdk, real);
    forget();
  }
}

module.exports = { withPlanHostMakerSdk };
