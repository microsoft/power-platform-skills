'use strict';
// SDK first, pac as the fallback — the rule list-connections.js, connector.js and solution-settings.js share. The rule is
// engine/transport/sdk-first.js, whose header says which refusals send a read to pac and why; this
// is its Node host module, and every function it exports is the one that module's createSdkFirst returns over these ports:
//   url                 lib/contract-host.js parseUrlFacts, Node's WHATWG URL parser (the same parse as the shared factory's `url`,
//                       scripts/host/node/ports.js, held to one corpus by tests/host-node-conformance.test.js)
//   auth                lib/dataverse-auth.js itself, so each token read is looked up on it when it is called, as before
//   createAzHttpClient  lib/sdk-http-client.js's az-token client
//   scratch             the `scratch` key of the Node ports (scripts/host/node/ports/scratch.js): a folder from host/temp-workspace.js,
//                       removed with fs.rmSync (read from `fs` at call time)
//   loadMakerSdk        lib/maker-sdk.js, required only when it is called: the bundle is large
// The scratch port comes from its own key module, not from the composed factory: the folder's access rule reaches child_process
// (temp-workspace makes the folder private with icacls on Windows), which that factory does not compose so its other importers do not
// reach it.
const auth = require('../lib/dataverse-auth.js');
const { createAzHttpClient } = require('../lib/sdk-http-client.js');
const { scratchPort } = require('./node/ports/scratch.js');
const { parseUrlFacts } = require('../lib/contract-host.js');
const { createSdkFirst } = require('../../engine/transport/sdk-first.js');

module.exports = createSdkFirst(Object.freeze({
  url: Object.freeze({ parse: parseUrlFacts }),
  auth,
  createAzHttpClient,
  scratch: scratchPort(),
  loadMakerSdk: () => require('../lib/maker-sdk.js'),
}));
