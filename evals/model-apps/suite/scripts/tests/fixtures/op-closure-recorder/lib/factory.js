'use strict';
// A host factory (run.js lists it as `factories`, as the operations' profile lists the SDK and the socket): what it makes is handed,
// so the calls behind its methods are counted apart, as injected.
const util = require('./util.js');

function makeClient() { return { get: () => util.clientOnly() }; }
// Reads what its caller handed it while it makes the client, as createAzHttpClient reads its options: a caller's accessor runs inside
// the factory's call, which is injected work.
function makeVia(options) { const { request } = options; return { get: request }; }

module.exports = { makeClient, makeVia };
