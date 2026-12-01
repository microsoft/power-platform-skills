'use strict';
// The build's retry policy, bound to Node: engine/transport/retry-policy.js (bound for engine/transport/retry-policy.js) holds every
// rule and says why; it reads nothing of the process. The one thing it is handed is a URL parser, for the reader of a publish the
// customization lock refused (publishLockRefusalOf). Node's is contract-host.js parseUrlFacts, the parser this module used before the
// split, so every caller keeps the one-argument function and the same answers. (The shared factory's `url` port is the same parse,
// host-node-conformance.test.js, but loading the factory here would add its lease helpers to every operation that judges a failure.)
const policy = require('../../engine/transport/retry-policy.js');
const { parseUrlFacts } = require('./contract-host.js');

const NODE_URL = Object.freeze({ parse: parseUrlFacts });

module.exports = { ...policy, publishLockRefusalOf: (failure) => policy.publishLockRefusalOf(failure, NODE_URL) };