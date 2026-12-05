'use strict';
// A host factory (run.js lists it as `factories`, as the operations' profile lists the SDK and the socket): what it makes is handed,
// so the calls behind its methods are counted apart, as injected.
const util = require('./util.js');

function makeClient() { return { get: () => util.clientOnly() }; }

module.exports = { makeClient };
