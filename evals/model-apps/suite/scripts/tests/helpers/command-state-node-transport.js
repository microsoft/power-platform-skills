'use strict';
// The engine's command-state transport made the way the build, verify and the listing make it on Node: over Node's WHATWG URL parser
// (contract-host.js parseUrlFacts, the parse they hand it as its `url` port). The tests that drive a reader or a writer through the fake org
// take it from here with the one-argument factory they were written against.
const transport = require('../../../../../../plugins/model-apps/engine/features/commands/command-state-transport.js');
const { parseUrlFacts } = require('../../../../../../plugins/model-apps/scripts/host/contract-host.js');

const NODE_PORTS = Object.freeze({ url: Object.freeze({ parse: parseUrlFacts }) });

/** @param {{ client: { get: Function, patch?: Function }, apiUrl: (path: string) => string }} options */
const createCommandStateTransport = (options) => transport.createCommandStateTransport(options, NODE_PORTS);

const { commandStateSendOnce } = transport;

module.exports = { createCommandStateTransport, commandStateSendOnce, NODE_PORTS };
