'use strict';
// The SDK bundle of the commit this uptake was cut from (the parent), for the paired selectors of
// sdk-uptake-observable-changes.test.js: each case there runs the same fixture over this bundle and over the vendored one, so an
// observable difference the newer SDK brings is measured, not remembered.
//
// The parent's core and Node adapters are read from this checkout's git history by their blob ids, and each must have its recorded
// SHA-256, so a wrong file fails loudly instead of standing in for the parent. The public commit fetched in CI contains all three
// pinned blobs (SOURCE; .github/workflows/model-apps-script-tests.yml, step fetch-sdk-uptake-parent; a test checks that the two
// agree). They are written to a scratch folder under the names the adapters require them by (read from the adapters, not written here) and
// loaded as host/sdk-bundle.js loads a bundle: adapters first.
// Where the history does not hold them, the tests skip - except in CI (GITHUB_ACTIONS), where their absence fails the test.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { fromHistory } = require('./git-history.js');
const { makeTempDir } = require('./temp-dirs.js');
const { createMakerSdkFactory } = require('../../../../../../plugins/model-apps/engine/transport/sdk-facade.js');

// The public commit fetched in CI; it contains all three pinned blobs.
const SOURCE = '2c9bff7be357924650a5bd9c4de2ab1631d0b96d';
const BLOBS = Object.freeze({
  core: { blob: 'fd6ca58c47fd6dd7365a1a9f948c00c7d951a74f', sha256: 'd4d2d0e8313e7e7378906513dd10eba9f23f4a0968a77d2e58fa24f6eb23c181' },
  node: { blob: '72408e6f8fa489853e3d5d177f05b93b05d94a1d', sha256: '6f356e9a6f31ed14bdc551bf479cb224d40d12c1b72e2d9d20e7d1c0631ea173' },
  // The parent's engine/sdk-safe-codes.json: the safe texts the engine's failure projection gave before the uptake.
  safeCodes: { blob: '5fd6ca4444aa11454d6bcd8bdee1147328bc8817', sha256: '154550778506d5146e926c69985d6fa2b1dfd758ebed3dc59eaf2c6a2b11546b' },
});
const IN_CI = Boolean(process.env.GITHUB_ACTIONS);

function bytesOf({ blob, sha256 }) {
  // `cat-file blob` gives the committed bytes as they are: no checkout filter (line ends) is applied.
  const bytes = fromHistory(['cat-file', 'blob', blob], { cwd: __dirname, maxBuffer: 64 * 1024 * 1024 });
  if (!bytes) return null;
  const sha = crypto.createHash('sha256').update(bytes).digest('hex');
  if (sha !== sha256) throw new Error(`the parent's SDK file ${blob} has SHA-256 ${sha}, not the recorded ${sha256}`);
  return bytes;
}

let files;
/** The parent's core and adapters written out: `{ dir, coreFile, coreText, adaptersFile }`, or null where the history does not hold them. */
function parentFiles() {
  if (files !== undefined) return files;
  const node = bytesOf(BLOBS.node);
  const core = node && bytesOf(BLOBS.core);
  if (!node || !core) return (files = null);
  // The adapters require their core by a relative name, e.g. require("./<core file>.cjs") (at more than one place); exactly one such
  // name is expected.
  const names = [...new Set([...node.toString('utf8').matchAll(/require\("\.\/([\w.-]+\.cjs)"\)/g)].map((m) => m[1]))];
  if (names.length !== 1) throw new Error(`the parent's Node adapters require ${names.length} local files, not one core`);
  const dir = makeTempDir('uptake-parent-bundle-');
  fs.writeFileSync(path.join(dir, names[0]), core);
  fs.writeFileSync(path.join(dir, 'adapters.cjs'), node);
  return (files = { dir, coreFile: path.join(dir, names[0]), coreText: core.toString('utf8'), adaptersFile: path.join(dir, 'adapters.cjs') });
}

let loaded;
/** The parent's bundle `{ node, core, createMakerSdk }`, or null where the history does not hold it. */
function parentBundle() {
  if (loaded !== undefined) return loaded;
  const at = parentFiles();
  if (!at) return (loaded = null);
  const adapters = require(at.adaptersFile);
  const sdk = require(at.coreFile);
  return (loaded = { dir: at.dir, node: adapters, core: sdk, createMakerSdk: createMakerSdkFactory(sdk, { parseUrl: (text) => new URL(text) }) });
}

// The `skip` option of a test that needs the parent: false where it is available, and in CI (where its absence then fails the test,
// through requireParent); the reason elsewhere.
function skipWithoutParent() {
  if (parentFiles() || IN_CI) return false;
  return `the parent's SDK bundle is not available (no git history for ${SOURCE})`;
}

function requireParent() {
  const bundle = parentBundle();
  if (!bundle) throw new Error(`the parent's SDK bundle is required here: fetch ${SOURCE}`);
  return bundle;
}

function requireParentFiles() {
  const at = parentFiles();
  if (!at) throw new Error(`the parent's SDK bundle is required here: fetch ${SOURCE}`);
  return at;
}

/** The parent's safe-code pin (engine/sdk-safe-codes.json), parsed; it is required. */
function requireParentSafeCodes() {
  const bytes = bytesOf(BLOBS.safeCodes);
  if (!bytes) throw new Error(`the parent's safe-code pin is required here: fetch ${SOURCE}`);
  return JSON.parse(bytes.toString('utf8'));
}

module.exports = { SOURCE, BLOBS, parentFiles, parentBundle, skipWithoutParent, requireParent, requireParentFiles, requireParentSafeCodes };
