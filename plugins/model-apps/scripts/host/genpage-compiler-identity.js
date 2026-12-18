'use strict';
// The Node binding of the vendored compiler's identity: its logic is engine/features/pages/compiler-identity.js, where the turn
// request is normalized through the host's `url` port; this file hands it Node's (scripts/host/node/ports.js) so its caller
// (host/genpage-sdk.js, the page backend's Node binding, which hands it to engine/features/app/genpage-backend.js) keeps the API it had. What the module does, and why, is said there.
const { nodePorts } = require('./node/ports.js');
const engine = require('../../engine/features/pages/compiler-identity.js');

// The SDK core's and its Node adapters' entries in the committed scripts/vendor/cds-maker-sdk.provenance.json `files`. Named here, by the
// host, and only as keys whose hashes a page turn binds: loading the SDK core is the host's alone, so no engine module names it.
const SDK_PROVENANCE_KEYS = Object.freeze({ core: 'cds-maker-sdk.v2.core.cjs', node: 'cds-maker-sdk.node.cjs' });

/** @param {(file: string) => object} readVendorJson parses one committed provenance file under scripts/vendor */
const vendoredCompiler = (readVendorJson) => engine.vendoredCompiler({ readVendorJson, sdkProvenanceKeys: SDK_PROVENANCE_KEYS, url: nodePorts().url });

module.exports = { vendoredCompiler, retiredCompilerRecord: engine.retiredCompilerRecord, SDK_PROVENANCE_KEYS };
