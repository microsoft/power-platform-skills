'use strict';
/* Whether two vendor builds compile a page the same way: the evidence behind an identity alias (build-sdk.js, shipped-builds.js).
 *
 * Why. A page turn binds the compiler that compiled it (engine/features/pages/compiler-identity.js): the vendored SDK core's and
 * Node adapters' hashes, and the TypeScript compiler's. A rebuild changes those hashes when any shipped byte changes, and a turn paused
 * before the rebuild would then be another request. The build records the previous build's identity as an ALIAS of the new one, marked
 * equivalent only when this evidence shows the compile is the same: the engine resumes a paused turn under an equivalent alias, and
 * refuses one under a non-equivalent alias with the incomplete-record advice. The engine reads the verdict only, never the evidence.
 *
 * What is compared: four values, each over a WHOLE artifact, so no part of what ships is left to a reading of it.
 *   coreSha256         the sha256 of the shipped core's raw bytes (cds-maker-sdk.core.cjs, exactly as written);
 *   nodeSha256         the sha256 of the shipped Node adapters' raw bytes (cds-maker-sdk.node.cjs);
 *   typescriptVersion  the version of the TypeScript compiler the plugin vendors (its PROVENANCE.json);
 *   typescriptSha256   the sha256 of that compiler's unpacked bytes (vendoredTypescriptSha256).
 * All four equal: `compileEquivalent: true`. Any one different: `false`. Evidence that is missing, has another key set, or holds a
 * value of another shape (a digest that is not 64 lower-case hex, a version that is not a package version) is refused (it throws), on
 * either side and before any alias is decided or omitted; there is no manual override.
 *
 * The cost, accepted on purpose: any shipped byte that changes - a banner, code outside the page compile, an import order - makes the
 * alias "not equivalent", and a turn paused under the earlier build is refused with the advice to start it again. A change in a build
 * option or a dependency that leaves every shipped byte the same is equivalent, because what runs is the same. The source maps the
 * build makes stay in memory for the error-name and global-read checks (error-names.js, production-scan.js) and are not evidence. */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

/**
 * An esbuild whose `build` records the options each build was handed and wraps each plugin, so a guard can name the plugin objects the
 * build made (`pluginOf`, used by hosting-steps.js registeredSteps). A build that asks for no source map is given an external one, held
 * in memory with `write: false`: the error-name and global-read checks read it. An external map adds no comment to the output, so the
 * shipped bytes are the same with or without it.
 * @returns {{ esbuild: object, builds: { options: object }[], pluginOf: function }}
 */
function recordingEsbuild(esbuild, extra = {}) {
  const builds = [];
  // Each wrapper -> the plugin it wraps; a WeakMap, not a property, so no plugin can claim to wrap another.
  const wrapped = new WeakMap();
  const wrap = (plugin) => {
    const wrapper = { name: plugin.name, setup: (build) => plugin.setup(build) };
    wrapped.set(wrapper, plugin);
    return wrapper;
  };
  // The module's members are getters (esbuild's CJS export shape), so a copy with `build` replaced, not an object inheriting them.
  const recording = { ...esbuild };
  recording.build = async (options) => {
    const handed = { ...options, ...extra };
    if (handed.sourcemap === undefined) handed.sourcemap = 'external';
    builds.push({ options: handed });
    return esbuild.build({ ...handed, metafile: true, plugins: (options.plugins || []).map(wrap) });
  };
  return { esbuild: recording, builds, pluginOf: (p) => wrapped.get(p) || p };
}

/**
 * The version and the hash of a vendored TypeScript compiler, from its two files' bytes: the folder's PROVENANCE.json and the
 * brotli-compressed minified compiler, unpacked as host/typescript-compiler.js unpacks it to compile. The unpacked bytes must be the
 * compiler the provenance records (the hash the compiler identity names), or this refuses - a compiler swapped under an unchanged
 * provenance is not the recorded one. `where` names the folder (or the commit) in the refusal. Used for this build's vendor folder and,
 * through git, for a shipped build's (shipped-builds.js).
 * @param {{ provenance: Buffer|string, packed: Buffer }} bytes
 */
function typescriptOf({ provenance, packed }, where) {
  const recorded = JSON.parse(String(provenance));
  const sha256 = sha(zlib.brotliDecompressSync(packed));
  const want = recorded && recorded.minified && recorded.minified.sha256;
  if (sha256 !== want) throw new Error(`the vendored TypeScript compiler in ${where} does not match its provenance (sha256 ${sha256}, recorded ${want})`);
  const { version } = recorded;
  if (typeof version !== 'string' || !PACKAGE_VERSION.test(version)) throw new Error(`the vendored TypeScript compiler in ${where} records no package version`);
  return { version, sha256 };
}

const typescriptIn = (vendorDir) => typescriptOf({
  provenance: fs.readFileSync(path.join(vendorDir, 'typescript', 'PROVENANCE.json')), packed: fs.readFileSync(path.join(vendorDir, 'typescript', 'typescript.min.js.br')),
}, vendorDir);

/** The hash of the TypeScript compiler a vendor folder holds (typescriptOf). */
const vendoredTypescriptSha256 = (vendorDir) => typescriptIn(vendorDir).sha256;

/** The vendored TypeScript compiler's version (its provenance) and the hash of its bytes (typescriptOf). */
const vendoredTypescript = (vendorDir) => typescriptIn(vendorDir);

const HEX64 = /^[0-9a-f]{64}$/;
// A version an npm package of TypeScript can carry: a complete SemVer 2.0.0 version, matched by the specification's own regular
// expression (https://semver.org/#is-there-a-suggested-regular-expression-regex-to-check-a-semver-string): `5.8.3`, `5.9.0-beta`,
// `5.9.0-dev.20250101`. A numeric identifier, in the core or the prerelease, has no leading zero (`05.8.3` and `5.8.3-rc.01` are
// refused); no identifier is empty; no whitespace, no leading `v`, no range - two versions that print alike are one string.
const PACKAGE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;
const KEYS = ['coreSha256', 'nodeSha256', 'typescriptVersion', 'typescriptSha256'];
const WELL_FORMED = {
  coreSha256: (v) => typeof v === 'string' && HEX64.test(v),
  nodeSha256: (v) => typeof v === 'string' && HEX64.test(v),
  typescriptVersion: (v) => typeof v === 'string' && PACKAGE_VERSION.test(v),
  typescriptSha256: (v) => typeof v === 'string' && HEX64.test(v),
};

/**
 * The evidence for one build, from the bytes it ships.
 * @param {{ core: Buffer, node: Buffer, typescriptVersion: string, typescriptSha256: string }} input core/node: each file's raw bytes,
 *   exactly as written
 * @returns {{ coreSha256: string, nodeSha256: string, typescriptVersion: string, typescriptSha256: string }}
 */
function compilerEvidence({ core, node, typescriptVersion, typescriptSha256 } = {}) {
  if (!Buffer.isBuffer(core) || !Buffer.isBuffer(node)) throw new Error('the compiler evidence needs the raw bytes of the shipped core and Node adapters');
  const evidence = { coreSha256: sha(core), nodeSha256: sha(node), typescriptVersion, typescriptSha256 };
  const problems = evidenceProblems(evidence);
  if (problems.length) throw new Error(`the compiler evidence is malformed (${problems.join(', ')})`);
  return evidence;
}

/** Each way the evidence is not exactly the four values in their shapes: a missing or malformed value, or a key that is not one of them. */
function evidenceProblems(e) {
  if (e === null || typeof e !== 'object' || Array.isArray(e) || Object.getPrototypeOf(e) !== Object.prototype) return ['evidence'];
  const out = KEYS.filter((k) => !Object.prototype.hasOwnProperty.call(e, k) || !WELL_FORMED[k](e[k]));
  for (const k of Object.keys(e)) if (!KEYS.includes(k)) out.push(`unexpected ${k}`);
  return out;
}

/**
 * Each value two pieces of evidence differ in (`coreSha256`, `typescriptVersion`, ...); empty when the builds are equivalent. Either side
 * missing or malformed throws: absent evidence is neither equal nor different evidence, and no verdict is decided from it.
 */
function evidenceDifferences(a, b) {
  for (const [side, evidence] of [['prior', a], ['current', b]]) {
    const problems = evidenceProblems(evidence);
    if (problems.length) throw new Error(`the ${side} build has malformed compile evidence (${problems.join(', ')}), so no alias can be decided from it`);
  }
  return KEYS.filter((k) => a[k] !== b[k]);
}

/**
 * One identity alias: a build's compiler identity AS ITS TURNS STORED IT, and whether its page compile is this build's
 * (evidenceDifferences): `compileEquivalent` is true when not one of the four values differs. Both sides' evidence is recorded, so a
 * reader (and `--check`, which recomputes both) can see where they differ.
 *   { identity: { kind, sdkCoreSha256, sdkNodeSha256, typescriptVersion, typescriptSha256, ... }, compileEquivalent: false,
 *     evidence: { prior: { coreSha256, nodeSha256, typescriptVersion, typescriptSha256 }, current: { ... } } }
 */
function identityAlias(identity, priorEvidence, currentEvidence) {
  return {
    identity,
    compileEquivalent: evidenceDifferences(priorEvidence, currentEvidence).length === 0,
    evidence: { prior: priorEvidence, current: currentEvidence },
  };
}

const stableJson = (value) => JSON.stringify(value, (_k, v) => (v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v));

/**
 * The identity aliases a build records (build-sdk.js): one per distinct non-current identity of the SHIPPED builds
 * (scripts/_vendor-build/shipped-builds.json), each read from its commit (shipped-builds.js), its identity as its turns stored
 * it, decided directly against this build - never through a build in between, and never from a verdict an earlier provenance
 * recorded. A shipped build whose whole identity (every field) is this build's is this build, not an alias; two shipped builds with
 * one identity are one alias, and must have the same evidence. A build that never shipped is not given, so no turn's identity is listed for it.
 * @param {{ identity: object, evidence: object }[]} priors the shipped builds, newest first
 * @param {{ identity: object, evidence: object }} current this build
 */
function identityAliasesFrom(priors, current) {
  // Every side's evidence is validated first, so a shipped build that is this build - which is omitted below and never compared -
  // still cannot carry missing or malformed evidence through.
  for (const [side, evidence] of [['current', current && current.evidence], ...priors.map((p, i) => [`shipped build ${i + 1}`, p && p.evidence])]) {
    const problems = evidenceProblems(evidence);
    if (problems.length) throw new Error(`the ${side} has malformed compile evidence (${problems.join(', ')}), so no alias can be decided from it`);
  }
  const seen = new Map();
  const out = [];
  for (const prior of priors) {
    const key = stableJson(prior.identity);
    if (key === stableJson(current.identity)) continue;
    if (seen.has(key)) {
      if (stableJson(seen.get(key)) !== stableJson(prior.evidence)) throw new Error(`two shipped builds have the identity ${key} but different compile evidence`);
      continue;
    }
    seen.set(key, prior.evidence);
    out.push(identityAlias(prior.identity, prior.evidence, current.evidence));
  }
  return out;
}

module.exports = {
  recordingEsbuild, compilerEvidence, evidenceDifferences, evidenceProblems, vendoredTypescriptSha256, vendoredTypescript, identityAlias,
  identityAliasesFrom, typescriptOf, EVIDENCE_KEYS: KEYS,
};
