'use strict';
// The bundled SDK over a throwaway workspace folder, for a script that reads — or makes one write — and keeps nothing. The lifecycle (make
// the folder, make the SDK inside the guarded block, end every instance, remove the folder whichever way the run ends) is
// engine/transport/throwaway-sdk.js, whose header says why. This is its Node binding:
//   scratch             the `scratch` key of the Node ports (scripts/host/node/ports/scratch.js): a folder from host/temp-workspace.js
//                       (the plugin's own folder of the OS temp directory, with a record of whose it is), removed with fs.rmSync — read
//                       from `fs` at call time, so a test that replaces it sees its replacement called
//   loadMakerSdk        lib/maker-sdk.js, required only when it is called: the bundle is large, and the pure half loads it inside its guard
//   createAzHttpClient  lib/sdk-http-client.js's az-token client
// The scratch port comes from its own key module, not from the composed factory (scripts/host/node/ports.js): the folder's access rule
// reaches child_process, which that factory does not compose so its other importers do not reach it.
const { createAzHttpClient } = require('../lib/sdk-http-client.js');
const { scratchPort } = require('./node/ports/scratch.js');
const lifecycle = require('../../engine/transport/throwaway-sdk.js');

const NODE_PORTS = Object.freeze({
  scratch: scratchPort(),
  loadMakerSdk: () => require('../lib/maker-sdk.js'),
  createAzHttpClient,
});

/** See engine/transport/throwaway-sdk.js; the options and `run` are as they were. */
function withThrowawaySdk(options, run) {
  return lifecycle.withThrowawaySdk(options, run, NODE_PORTS);
}

module.exports = { withThrowawaySdk };
