'use strict';
// The bundled SDK over a throwaway workspace folder, for a script that reads — or makes one write — and keeps nothing. The lifecycle (make
// the folder, make the SDK inside the guarded block, end every instance, remove the folder whichever way the run ends) is
// scripts/lib/transport/throwaway-sdk.js, bound for engine/transport/, whose header says why. This is its Node binding:
//   scratch             a folder from lib/temp-workspace.js (the plugin's own folder of the OS temp directory, with a record of whose it is),
//                       removed with fs.rmSync — read from `fs` at call time, so a test that replaces it sees its replacement called
//   loadMakerSdk        lib/maker-sdk.js, required only when it is called: the bundle is large, and the pure half loads it inside its guard
//   createAzHttpClient  lib/sdk-http-client.js's az-token client
// They are made here rather than taken from scripts/host/node/ports.js, which has no scratch folder yet (an ask of this unit's report).
const fs = require('node:fs');
const { createAzHttpClient } = require('./sdk-http-client.js');
const { makeTempWorkspace } = require('./temp-workspace.js');
const lifecycle = require('./transport/throwaway-sdk.js');

const NODE_PORTS = Object.freeze({
  scratch: Object.freeze({
    make: (prefix) => makeTempWorkspace(prefix),
    remove: (dir) => fs.rmSync(dir, { recursive: true, force: true }),
  }),
  loadMakerSdk: () => require('./maker-sdk.js'),
  createAzHttpClient,
});

/** See scripts/lib/transport/throwaway-sdk.js; the options and `run` are as they were. */
function withThrowawaySdk(options, run) {
  return lifecycle.withThrowawaySdk(options, run, NODE_PORTS);
}

module.exports = { withThrowawaySdk };