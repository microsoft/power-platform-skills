'use strict';
// SDK first, pac as the fallback — the rule list-connections.js, connector.js and solution-settings.js share. The rule is
// engine/transport/sdk-first.js (bound for engine/transport/), whose header says which refusals send a read to pac and why; this
// is its Node binding, and every function it exports is the one that module's createSdkFirst returns over these ports:
//   url                 lib/contract-host.js parseUrlFacts, Node's WHATWG URL parser (the same parse as the shared factory's `url`,
//                       scripts/host/node/ports.js, held to one corpus by tests/host-node-conformance.test.js)
//   auth                lib/dataverse-auth.js itself, so each token read is looked up on it when it is called, as before
//   createAzHttpClient  lib/sdk-http-client.js's az-token client
//   scratch             a folder from lib/temp-workspace.js, removed with fs.rmSync (read from `fs` at call time)
//   loadMakerSdk        lib/maker-sdk.js, required only when it is called: the bundle is large
// They are made here rather than taken from the shared factory (scripts/host/node/ports.js): a scripts/lib binding may reach
// scripts/host/node only through it, and it cannot hand out a scratch folder without reaching child_process (temp-workspace makes the
// folder private with icacls on Windows) and loading its lease helpers with it. host/node/scratch.js makes the same two calls; when the
// factory can take it, this binding takes it from there.
const fs = require('node:fs');
const auth = require('./dataverse-auth.js');
const { createAzHttpClient } = require('./sdk-http-client.js');
const { makeTempWorkspace } = require('./temp-workspace.js');
const { parseUrlFacts } = require('./contract-host.js');
const { createSdkFirst } = require('../../engine/transport/sdk-first.js');

module.exports = createSdkFirst(Object.freeze({
  url: Object.freeze({ parse: parseUrlFacts }),
  auth,
  createAzHttpClient,
  scratch: Object.freeze({
    make: (prefix) => makeTempWorkspace(prefix),
    remove: (dir) => fs.rmSync(dir, { recursive: true, force: true }),
  }),
  loadMakerSdk: () => require('./maker-sdk.js'),
}));