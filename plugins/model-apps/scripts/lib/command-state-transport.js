'use strict';
// The command-state transport, bound to Node: engine/features/commands/command-state-transport.js holds every rule and says why; it reads
// nothing of the process. The one thing it is handed is a URL parser, for the API root it is made over. Node's is contract-host.js
// parseUrlFacts, the WHATWG parser this module used (`new URL(root)`) before the split, so every caller keeps the one-argument
// function and the same answers (engine/tests/command-state-transport-golden.test.js). The shared factory's `url` port is the same parse
// (host-node-conformance.test.js), but loading scripts/host/node/ports.js here would add its lease helpers to every reader of commands.
const transport = require('../../engine/features/commands/command-state-transport.js');
const { parseUrlFacts } = require('./contract-host.js');

const NODE_URL = Object.freeze({ url: Object.freeze({ parse: parseUrlFacts }) });

/** @param {{ client: { get: Function, patch?: Function }, apiUrl: (path: string) => string }} options */
function createCommandStateTransport(options) {
  return transport.createCommandStateTransport(options, NODE_URL);
}

module.exports = { createCommandStateTransport, commandStateSendOnce: transport.commandStateSendOnce, READ_PATHS: transport.READ_PATHS };