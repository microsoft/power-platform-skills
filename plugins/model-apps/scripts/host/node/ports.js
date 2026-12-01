'use strict';
// The one place a Node host module gets the SDK and its workspace store made: the build's hosts (build-root-bases.js,
// build-plan-host.js, engine-build-parts.js) take these factories from here instead of constructing from lib/maker-sdk.js themselves.
// A module that is purified later takes the same factories as arguments, so the construction moves up one layer at a time and ends
// in the entry scripts — this file is that seam for the modules not yet purified.
//
// WHY every factory reads lib/maker-sdk.js's export at the CALL, not at load: tests watch or replace `createMakerSdk` and
// `createNodeWorkspaceStorage` on that module object (tests/engine-build-parts.test.js watchedFactories,
// tests/helpers/plan-host-maker-sdk.js, tests/helpers/workflow-reclaim-cut.js). A copy taken at load would keep the real factory
// and the test would see nothing.
const maker = require('../../lib/maker-sdk.js');

/**
 * @returns {Readonly<{ makerSdk: (options: object) => object, workspaceStorage: (dir: string) => object }>}
 */
function nodePorts() {
  return Object.freeze({
    makerSdk: (options) => maker.createMakerSdk(options),
    workspaceStorage: (dir) => maker.createNodeWorkspaceStorage(dir),
  });
}

module.exports = { nodePorts };
