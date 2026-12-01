'use strict';

// The host's one maker SDK factory: the SDK and its workspace store, which the build's hosts (build-root-bases.js, build-plan-host.js,
// engine-build-parts.js) take from here instead of constructing from lib/maker-sdk.js themselves.
//
// Its own module, not a port of node/ports.js: the split state modules require ports.js, and the SDK bundle's require closure (child
// processes, sockets, compression, a VM) would then be counted in every one of them (tests/architecture-baselines/import-graph.json,
// hardIoKinds). Only the build's hosts require this file.
//
// This file requires nothing: each host hands in `load`, its own `() => require('../lib/maker-sdk.js')`. The SDK bundle's built-ins
// (child processes, sockets, compression, a VM) are then counted in the hosts that already reach them, not in a new file of their own
// (tests/architecture-baselines/import-graph.json, hardIoKinds, where a file the baseline does not list may bring none).
//
// `load` is called at each CALL, not at load: tests watch or replace `createMakerSdk` and `createNodeWorkspaceStorage` on that
// module object (tests/engine-build-parts.test.js watchedFactories, tests/helpers/plan-host-maker-sdk.js,
// tests/helpers/workflow-reclaim-cut.js), and a reference taken at load would keep whatever was there when this file was first required.
// A test that pins another bundle's SDK replaces this port with one over its module (tests/helpers/engine-host-fixture.js basesOver),
// so the hosts are tested over the very port they make SDKs through.
function nodeMakerPorts(load) {
  if (typeof load !== 'function') throw new TypeError('nodeMakerPorts: hand in the loader of lib/maker-sdk.js');
  return Object.freeze({
    sdk: (options) => load().createMakerSdk(options),
    workspaceStorage: (dir) => load().createNodeWorkspaceStorage(dir),
  });
}

module.exports = { nodeMakerPorts };