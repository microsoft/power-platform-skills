'use strict';
// The build's SDKs as a dry run makes them, with a test's own `createMakerSdk`. A plan or a preview runs on the plan host
// (host/build-plan-host.js, loaded on demand by build-model-app.js's selector), which makes both SDKs in host/build-root-bases.js
// makeBuildBases; each of the two takes what it needs from host/maker-sdk.js by destructuring as it loads. A loadCli `requires` map
// reaches only the entry's own imports, so it can no longer stand in for the SDK factory there. This replaces the factory (and,
// when given, the workspace storage) on host/maker-sdk.js's own exports, drops those two host modules from the require cache so the
// run loads them over the replacement, and restores both afterwards — so nothing of it outlives the run it was asked for.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const path = require('node:path');

const SCRIPTS = path.resolve(PLUGIN_ROOT, 'scripts');
const HOST_MODULES = Object.freeze(['build-root-bases.js', 'build-plan-host.js'].map((f) => path.join(SCRIPTS, 'host', f)));

/**
 * @template T
 * @param {{ createMakerSdk: Function, createNodeWorkspaceStorage?: Function }} stub
 * @param {() => Promise<T>} run
 * @returns {Promise<T>}
 */
async function withPlanHostMakerSdk(stub, run) {
  const makerSdk = require(path.join(SCRIPTS, 'host', 'maker-sdk.js'));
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

// A live plan or preview's sends, answered by a test. The plan host sends on the process socket (host/node-transport.js processSocket,
// taken by destructuring as host/build-plan-host.js loads) and signs each send with host/dataverse-auth.js getAuthToken, which asks `az`:
// neither is reached by a loadCli `requires` map, so a live plan run that way would go to the network. This hands the plan host
// `answered.socket` (an engineAnswer's in-memory agent, helpers/engine-answer.js) in place of the process socket, installs the answer's
// token double and its refusal of Node's global agent for the run, and reloads the plan host over them; all of it is undone after.
async function withPlanHostSocket(answered, run) {
  const nodeTransport = require(path.join(SCRIPTS, 'host', 'node-transport.js'));
  const processSocket = nodeTransport.processSocket;
  const planHost = path.join(SCRIPTS, 'host', 'build-plan-host.js');
  delete require.cache[planHost];
  nodeTransport.processSocket = () => answered.socket;
  answered.install();
  try {
    return await run();
  } finally {
    answered.restore();
    nodeTransport.processSocket = processSocket;
    delete require.cache[planHost];
  }
}

module.exports = { withPlanHostMakerSdk, withPlanHostSocket };
