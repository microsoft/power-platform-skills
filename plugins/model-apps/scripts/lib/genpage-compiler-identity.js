'use strict';
// The Node binding of the vendored compiler's identity: its logic is engine/features/pages/compiler-identity.js, where the turn
// request is normalized through the host's `url` port; this file hands it Node's (scripts/host/node/ports.js) so its caller
// (lib/genpage-sdk.js) keeps the API it had. What the module does, and why, is said there.
const { nodePorts } = require('../host/node/ports.js');
const engine = require('../../engine/features/pages/compiler-identity.js');

/** @param {(file: string) => object} readVendorJson parses one committed provenance file under scripts/vendor */
const vendoredCompiler = (readVendorJson) => engine.vendoredCompiler({ readVendorJson, url: nodePorts().url });

module.exports = { vendoredCompiler, retiredCompilerRecord: engine.retiredCompilerRecord };
