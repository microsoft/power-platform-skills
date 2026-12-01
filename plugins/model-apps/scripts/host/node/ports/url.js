'use strict';
// The `url` key of the Node ports (scripts/host/node/ports.js composes it): Node's WHATWG URL parser, read into plain facts.
const { createNodeUrl } = require('../url.js');

function urlPort() {
  return createNodeUrl();
}

module.exports = { urlPort };
