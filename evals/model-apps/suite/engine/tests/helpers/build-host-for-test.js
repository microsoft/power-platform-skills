'use strict';

// The witness build host: the production composition (scripts/host/build-root.js `composeBuildHost`), through the same validator,
// with one allowance — the reader and connection parts may be left out, and the lease and Built fields they make are then
// `undefined` rather than a stand-in that refuses. Everything else a witness is given is checked exactly as production checks it.
const { composeBuildHost } = require('../../../../../../plugins/model-apps/scripts/host/build-root.js');

const WITNESS_ABSENT = Object.freeze(['readers', 'connections']);

function createBuildHostForTest(parts) {
  return composeBuildHost(parts, WITNESS_ABSENT);
}

module.exports = { createBuildHostForTest };
