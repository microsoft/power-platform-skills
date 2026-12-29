'use strict';
// What compiles a page is part of what a page turn binds (scripts/host/genpage-sdk.js turnCompilerOf): the same source compiled by another compiler is another write.
// The vendored compiler is the SDK the plugin runs on (scripts/host/sdk-bundle.js: the SDK core and its Node adapters, which load the compiler) and the TypeScript
// compiler, named by the hashes their committed provenance records (scripts/vendor/cds-maker-sdk.provenance.json, vendor/typescript/PROVENANCE.json), read once per
// process (the caller hands the reader, so this module does no I/O of its own). Read, never written in here, and never a literal: a rebuilt
// bundle commits its own provenance, so a turn bound before the rebuild is another request after it. The one literal is the RETIRED single-file
// bundle's hash below: that bundle is no longer vendored, so no provenance of it can be read, and its hash can never change.
// The turn request is normalized through the host's `url` port (page-turn-intent.js createTurnIntent), handed in with the reader.
const { createTurnIntent, incompleteRecord } = require('./page-turn-intent.js');
const { requirePorts, portMissing } = require('../../support/required-ports.js');

const HEX64 = /^[0-9a-f]{64}$/;
// A bundled compiler identity as a turn stored it: these fields and no other, the runtime label optional (only an earlier build's has it). The request hash
// folds in every field, so an alias that added or lost one would hash nothing any turn was bound under.
const STORED_IDENTITY_KEYS = new Set(['kind', 'sdkRuntime', 'sdkCoreSha256', 'sdkNodeSha256', 'typescriptVersion', 'typescriptSha256']);
const storedIdentity = (identity) => !!identity && typeof identity === 'object' && !Array.isArray(identity)
  && Object.keys(identity).every((key) => STORED_IDENTITY_KEYS.has(key))
  && identity.kind === 'bundled' && Object.values(identity).every((value) => typeof value === 'string')
  && HEX64.test(identity.sdkCoreSha256) && HEX64.test(identity.sdkNodeSha256) && typeof identity.typescriptVersion === 'string' && HEX64.test(identity.typescriptSha256);
// The sha256 of the retired single-file SDK bundle (SDK commit 0eef55f8c2d0, 1,503,256 bytes), as the provenance committed beside it recorded
// while the plugin still vendored it. A turn bound when that bundle compiled pages names it.
const RETIRED_BUNDLE_SHA256 = '3c1a945c4fab39f794a14ca4a6331c045ceda8dcf2eb733ff1de9fe9e5b6da22';

/**
 * @param {{ readVendorJson: (file: string) => object, sdkProvenanceKeys: { core: string, node: string }, url: { parse: Function } }} ports -
 *   readVendorJson parses one committed provenance file under scripts/vendor (`typescript/PROVENANCE.json` included); sdkProvenanceKeys
 *   names the SDK core's and its adapters' entries in cds-maker-sdk.provenance.json `files`. The host names them: the SDK core is the host's to
 *   load, so no engine module names its file, not even as a key.
 */
function vendoredCompiler(ports) {
  // All are refused at entry: a missing url port would otherwise surface inside boundByRetiredSdk's `try` as "not bound by the
  // retired SDK" - a silent false that sends the turn down the wrong path.
  requirePorts('compiler-identity vendoredCompiler', ports, { readVendorJson: null, sdkProvenanceKeys: [], url: ['parse'] });
  const { readVendorJson, sdkProvenanceKeys } = ports;
  const missingKeys = ['core', 'node'].filter((key) => typeof sdkProvenanceKeys[key] !== 'string' || sdkProvenanceKeys[key] === '');
  if (missingKeys.length > 0) {
    const missing = missingKeys.map((key) => `sdkProvenanceKeys.${key}`);
    throw portMissing(`compiler-identity vendoredCompiler: the host must supply ${missing.join(', ')}`, missing);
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
      const files = readVendorJson('cds-maker-sdk.provenance.json').files || {};
      const hashOf = (file) => (files[file] && HEX64.test(files[file].sha256) ? files[file].sha256 : null);
      const sdkCoreSha256 = hashOf(sdkCoreKey);
      const sdkNodeSha256 = hashOf(sdkNodeKey);
      if (!sdkCoreSha256 || !sdkNodeSha256) throw new Error('the vendored provenance records no SDK core or adapter hash');
      bundled = Object.freeze({ kind: 'bundled', sdkCoreSha256, sdkNodeSha256, ...typescriptIdentity() });
    }
    return bundled;
  }
  // The identity a turn was bound to before the plugin ran on the present SDK: the retired single-file bundle's hash (RETIRED_BUNDLE_SHA256) with the same TypeScript
  // compiler. Only used to RECOGNISE such a record and refuse it with advice; null when the compiler's provenance cannot be read, and the record is then
  // refused as any other request would be.
  let retired;
  function retiredCompilerIdentity() {
    if (retired === undefined) {
      try {
        retired = Object.freeze({ kind: 'bundled', sdkBundleSha256: RETIRED_BUNDLE_SHA256, ...typescriptIdentity() });
      } catch {
        retired = null;
      }
    }
    return retired;
  }
  /**
   * Whether `held` (a validated turn record) is this request as it was bound when the retired single-file SDK compiled pages. Only the vendored compiler had that
   * identity, so the caller asks only when its backend was not lent an SDK or a compiler (those name their own).
   * @param {{ operation: string, environment: string, args: object }} request what normalizeTurnRequest is given, without the compiler
   */
  function boundByRetiredSdk(held, request) {
    const identity = retiredCompilerIdentity();
    if (!identity) return false;
    try {
      return normalizeTurnRequest({ ...request, compilerIdentity: identity }).requestSha256 === held.requestSha256;
    } catch {
      return false;
    }
  }
  // The identities earlier builds of the vendored SDK core gave a turn, as the build that replaced them recorded each (cds-maker-sdk.provenance.json
  // `identityAliases`, written by scripts/_vendor-build/build-sdk.js): `{ identity, compileEquivalent, evidence }`, where `identity` is the replaced build's
  // identity exactly as its turns stored it (an earlier build's identity also carried a runtime label, which this build's does not), and
  // `compileEquivalent` whether its page compile is this one's (the four values of _vendor-build/compiler-evidence.js agree). A turn paused under such a build
  // names that identity, so it is another request by hash; the alias says whether it is the same compile. Read only when a held record differs from the request,
  // so a turn that matches the present compiler reads nothing more. An entry that is not that shape is skipped: it can only fail to recognise a record, which is
  // then refused as before.
  let aliases;
  function priorIdentities() {
    if (aliases === undefined) {
      let listed;
      try {
        listed = readVendorJson('cds-maker-sdk.provenance.json').identityAliases;
      } catch {
        listed = undefined;
      }
      aliases = Object.freeze((Array.isArray(listed) ? listed : [])
        .filter((a) => a && storedIdentity(a.identity))
        .map((a) => Object.freeze({ equivalent: a.compileEquivalent === true, identity: Object.freeze({ ...a.identity }) })));
    }
    return aliases;
  }
  /**
   * The earlier build `held` (a validated turn record) was bound under, when it is this request under one of those builds' identities, or null:
   * `{ equivalent: true, request }` with `request` normalized under that identity (so the turn resumes on its own record), or `{ equivalent: false, refusal }`
   * with the refusal to throw (GENPAGE_TURN_STATE_INCOMPLETE, the advice to look first). Asked, like boundByRetiredSdk, only of the vendored compiler.
   * @param {{ operation: string, environment: string, args: object }} request what normalizeTurnRequest is given, without the compiler
   */
  function boundByPriorBuild(held, request) {
    for (const alias of priorIdentities()) {
      let normalized;
      try {
        normalized = normalizeTurnRequest({ ...request, compilerIdentity: alias.identity });
      } catch {
        return null;
      }
      if (normalized.requestSha256 !== held.requestSha256) continue;
      return alias.equivalent ? { equivalent: true, request: normalized } : { equivalent: false, refusal: priorCompilerRecord(held.turnId) };
    }
    return null;
  }
  /**
   * A turn record of this operation, environment and page (`wanted`, when given) whose request is not `requestSha256`, held to the compilers this build no longer
   * is: refused (throws) when it was bound under the retired v1 SDK (asked only when the caller hands `retired`, the refusal it makes for that) or under an earlier
   * build of the core whose page compile is not this one's; that build's request when its compile is this one's (the turn resumes on its own record and intent);
   * otherwise null, and the caller's own comparison decides. Throwing here, before the caller sends or replays anything, is what keeps a paused turn from going on
   * under a compile it did not bind.
   * @param {{ requestSha256: string, operation: string, environmentFingerprint: string, wanted?: string|null, input: object, retired?: (turnId: string) => Error }} at
   *   `input`: what normalizeTurnRequest is given, without the compiler
   */
  function boundUnderOtherCompiler(record, { requestSha256, operation, environmentFingerprint, wanted, input, retired = null }) {
    if (record.requestSha256 === requestSha256 || record.operation !== operation || record.environmentFingerprint !== environmentFingerprint) return null;
    if (wanted !== undefined && record.pageId !== wanted) return null;
    if (retired && boundByRetiredSdk(record, input)) throw retired(record.turnId);
    const prior = boundByPriorBuild(record, input);
    if (prior && !prior.equivalent) throw prior.refusal;
    return prior ? prior.request : null;
  }
  return { bundledCompilerIdentity, boundByRetiredSdk, boundByPriorBuild, boundUnderOtherCompiler };
}

// It cannot be read as the same request now - the compiler is part of it - and an earlier attempt under it may be an unfinished create, so the advice is the
// one every record that cannot establish the request gets: look before a new turn id.
const retiredCompilerRecord = (turnId) => incompleteRecord(turnId, 'it was bound when the retired v1 SDK compiled pages, and that compiler no longer compiles them');
// The same for a turn paused under an earlier build of the SDK core whose page compile is NOT the present one's: resuming it would send what that turn did not
// bind, and treating it as a new request could make an unfinished create's page a second time.
const priorCompilerRecord = (turnId) => incompleteRecord(turnId, 'it was bound when an earlier build of the SDK core compiled pages, and this build does not compile them the same way',
  "Nothing was changed by this attempt. Keep the record and inspect the saved page and the app's navigation, including any unfinished create. Once you know what the paused turn changed, make a new approved edit with a new turn ID. Do not resend the paused request.");

module.exports = { vendoredCompiler, retiredCompilerRecord, priorCompilerRecord };
