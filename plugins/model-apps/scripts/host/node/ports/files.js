'use strict';
// The `files` key of the Node ports (scripts/host/node/ports.js composes it): today's file calls of the workspace state behind one
// object (state-files.js). `fs` is a caller's own fs-shaped object (tests), taken whenever it is given, `null` included.
const { createNodeStateFiles } = require('../state-files.js');

/** @param {{ fs?: object | null }} [options] */
function filesPort({ fs } = {}) {
  return createNodeStateFiles({ fs });
}

module.exports = { filesPort };
