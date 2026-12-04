'use strict';
// What compiles a page is part of what a page turn binds (scripts/host/genpage-sdk.js turnCompilerOf): the same source compiled by another compiler is another write.
// The vendored compiler is the SDK the plugin runs on (scripts/host/sdk-bundle.js: the v2 core and its Node adapters, which load the compiler) and the TypeScript
// compiler, named by the hashes their committed provenance records (scripts/vendor/PROVENANCE.v2.json, vendor/typescript/PROVENANCE.json), read once per
// process (the caller hands the reader, so this module does no I/O of its own). Read, never written in here, and never a literal: a rebuilt
// bundle commits its own provenance, so a turn bound before the rebuild is another request after it.
// The turn request is normalized through the host's `url` port (page-turn-intent.js createTurnIntent), handed in with the reader.
const { createTurnIntent, incompleteRecord } = require('./page-turn-intent.js');
const { requirePorts, PORT_MISSING } = require('../../support/required-ports.js');

const HEX64 = /^[0-9a-f]{64}$/;

/**
 * @param {{ readVendorJson: (file: string) => object, sdkProvenanceKeys: { core: string, node: string }, url: { parse: Function } }} ports -
 *   readVendorJson parses one committed provenance file under scripts/vendor (`typescript/PROVENANCE.json` included); sdkProvenanceKeys
 *   names the SDK core's and its adapters' entries in PROVENANCE.v2.json `files`. The host names them: the SDK core is the host's to
 *   load, so no engine module names its file, not even as a key.
 */
function vendoredCompiler(ports) {
  // All are refused at entry: a missing url port would otherwise surface inside boundByRetiredSdk's `try` as "not bound by the
  // retired SDK" — a silent false that sends the turn down the wrong path.
  requirePorts('compiler-identity vendoredCompiler', ports, { readVendorJson: null, sdkProvenanceKeys: [], url: ['parse'] });
  const { readVendorJson, sdkProvenanceKeys } = ports;
  const missingKeys = ['core', 'node'].filter((key) => typeof sdkProvenanceKeys[key] !== 'string' || sdkProvenanceKeys[key] === '');
  if (missingKeys.length > 0) {
    const missing = missingKeys.map((key) => `sdkProvenanceKeys.${key}`);
    throw Object.assign(new TypeError(`compiler-identity vendoredCompiler: the host must supply ${missing.join(', ')}`), { code: PORT_MISSING, ports: Object.freeze(missing) });
  }
  const sdkCoreKey = sdkProvenanceKeys.core;
  const sdkNodeKey = sdkProvenanceKeys.node;
  const { normalizeTurnRequest } = createTurnIntent(ports);
  const typescriptIdentity = () => {
    const ts = readVendorJson('typescript/PROVENANCE.json');
    if (typeof ts.version !== 'string' || !ts.minified || typeof ts.minified.sha256 !== 'string') throw new Error('the vendored provenance records no compiler hash');
    return { typescriptVersion: ts.version, typescriptSha256: ts.minified.sha256 };
  };
  let bundled;
  /** The vendored compiler's identity; throws when its provenance cannot be read, so a turn is refused rather than bound to a compiler nobody named. */
  function bundledCompilerIdentity() {
    if (!bundled) {
      const files = readVendorJson('PROVENANCE.v2.json').files || {};
      const hashOf = (file) => (files[file] && HEX64.test(files[file].sha256) ? files[file].sha256 : null);
      const sdkCoreSha256 = hashOf(sdkCoreKey);
      const sdkNodeSha256 = hashOf(sdkNodeKey);
      if (!sdkCoreSha256 || !sdkNodeSha256) throw new Error('the vendored provenance records no SDK core or adapter hash');
      bundled = Object.freeze({ kind: 'bundled', sdkRuntime: 'v2', sdkCoreSha256, sdkNodeSha256, ...typescriptIdentity() });
    }
    return bundled;
  }
  // The identity a turn was bound to before the plugin ran on the v2 SDK: the retired v1 bundle's hash (scripts/vendor/PROVENANCE.json, kept as a reference
  // artifact) with the same TypeScript compiler. Only used to RECOGNISE such a record and refuse it with advice; null when it cannot be read, and the record
  // is then refused as any other request would be.
  let retired;
  function retiredV1CompilerIdentity() {
    if (retired === undefined) {
      try {
        const sdk = readVendorJson('PROVENANCE.json');
        retired = HEX64.test(sdk.bundleSha256) ? Object.freeze({ kind: 'bundled', sdkBundleSha256: sdk.bundleSha256, ...typescriptIdentity() }) : null;
      } catch {
        retired = null;
      }
    }
    return retired;
  }
  /**
   * Whether `held` (a validated turn record) is this request as it was bound when the retired v1 SDK compiled pages. Only the vendored compiler had that
   * identity, so the caller asks only when its backend was not lent an SDK or a compiler (those name their own).
   * @param {{ operation: string, environment: string, args: object }} request what normalizeTurnRequest is given, without the compiler
   */
  function boundByRetiredSdk(held, request) {
    const identity = retiredV1CompilerIdentity();
    if (!identity) return false;
    try {
      return normalizeTurnRequest({ ...request, compilerIdentity: identity }).requestSha256 === held.requestSha256;
    } catch {
      return false;
    }
  }
  return { bundledCompilerIdentity, boundByRetiredSdk };
}

// It cannot be read as the same request now — the compiler is part of it — and an earlier attempt under it may be an unfinished create, so the advice is the
// one every record that cannot establish the request gets: look before a new turn id.
const retiredCompilerRecord = (turnId) => incompleteRecord(turnId, 'it was bound when the retired v1 SDK compiled pages, and that compiler no longer compiles them');

module.exports = { vendoredCompiler, retiredCompilerRecord };
