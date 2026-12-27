'use strict';
// The PREVIOUS release's vendored SDK, for the tests that prove a workspace it wrote is read by this release's
// (workspace-upgrade-*-real-bundle.test.js, and the business-rule and flow upgrade cases).
//
// It is read from the release commit in this checkout's git history; CI fetches that commit by its hash
// (.github/workflows/model-apps-script-tests.yml, step fetch-previous-sdk-bundle). Each file's SHA-256 must be the release's, so a wrong
// commit fails loudly instead of proving the upgrade from something else. Where the history does not hold it, the tests skip - except in
// CI (GITHUB_ACTIONS), where a missing baseline is a failure: the proof must run there.
//
// On the next re-vendor, point PREVIOUS_RELEASE and SHA256 at the release being replaced (and the workflow's fetch at the same commit:
// tests/run-tests.test.js holds them equal).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { fromHistory } = require('./git-history.js');
const { makeTempDir } = require('./temp-dirs.js');
const { createMakerSdkFactory } = require('../../../../../../plugins/model-apps/engine/transport/sdk-facade.js');

const PREVIOUS_RELEASE = '91e5124e714a784608f0589fa61571df224e3bcb'; // model-apps 2.30.0
const FOLDER = 'plugins/model-apps/scripts/vendor';
const ADAPTERS = 'cds-maker-sdk.node.cjs';
const SHA256 = Object.freeze({
  core: 'ffb551beb36d153c137d141fad90e2043f1f220c961adedd3a54c9f9f941e413',
  adapters: '77b953eb3f5f2f87cebcc827db6bc63fcdbbe813535cbc4b6fea5922adc08bf0',
});
const IN_CI = Boolean(process.env.GITHUB_ACTIONS);
// What that release's adapters install on the process as they load, because its core reads them there.
const BROWSER_NAMES = ['window', 'self', 'navigator', 'document'];

function bytesOf(file, sha256) {
  // `cat-file blob` gives the committed bytes as they are: no checkout filter (line ends) is applied. Null only where the history
  // does not hold the release; any other failure of git is thrown (helpers/git-history.js).
  const bytes = fromHistory(['cat-file', 'blob', `${PREVIOUS_RELEASE}:${FOLDER}/${file}`], { cwd: __dirname, maxBuffer: 64 * 1024 * 1024 });
  if (!bytes) return null;
  const sha = crypto.createHash('sha256').update(bytes).digest('hex');
  if (sha !== sha256) throw new Error(`the previous release's ${file} has SHA-256 ${sha}, not the release's ${sha256}`);
  return bytes;
}

let loaded;
// The previous release's SDK in the shape its scripts loaded it (adapters first), or null where it is not available. This release's core
// finds no browser names on the process, so they must not stay there and change what the other half of a comparison does: the core gets
// them as names of its own module, and what the adapters added to the process is taken off again.
function previousBundle() {
  if (loaded !== undefined) return loaded;
  const node = bytesOf(ADAPTERS, SHA256.adapters);
  if (!node) return (loaded = null);
  // The adapters require their core by a relative name, e.g. require("./<core file>.cjs"); that name is the core's file in the release.
  const names = [...new Set([...node.toString('utf8').matchAll(/require\("\.\/([\w.-]+\.cjs)"\)/g)].map((m) => m[1]))];
  if (names.length !== 1) throw new Error(`the previous release's Node adapters require ${names.length} local files, not one core`);
  const [coreFile] = names;
  const core = bytesOf(coreFile, SHA256.core);
  const dir = makeTempDir('previous-bundle-');
  fs.writeFileSync(path.join(dir, 'browser-names.cjs'), `module.exports = { ${BROWSER_NAMES.map((name) => `${name}: globalThis.${name}`).join(', ')} };\n`);
  fs.writeFileSync(path.join(dir, coreFile), `const { ${BROWSER_NAMES.join(', ')} } = require('./browser-names.cjs');\n${core.toString('utf8')}`);
  fs.writeFileSync(path.join(dir, ADAPTERS), node);
  const held = new Set(BROWSER_NAMES.filter((name) => name in globalThis));
  const adapters = require(path.join(dir, ADAPTERS));
  const sdk = require(path.join(dir, coreFile));
  for (const name of BROWSER_NAMES) if (!held.has(name)) delete globalThis[name];
  return (loaded = { ...sdk, ...adapters, createMakerSdk: createMakerSdkFactory(sdk, { parseUrl: (text) => new URL(text) }) });
}

// The `skip` option of a test that needs the previous release's SDK: false where it is available, and in CI (where its absence then
// fails the test, through requirePrevious); the reason elsewhere.
function skipWithoutPrevious() {
  if (previousBundle() || IN_CI) return false;
  return `the previous release's SDK is not available (no git history for ${PREVIOUS_RELEASE})`;
}

// The previous release's SDK, or a failure that says what CI must provide.
function requirePrevious() {
  const bundle = previousBundle();
  if (!bundle) throw new Error(`the previous release's SDK is required here: fetch ${PREVIOUS_RELEASE}`);
  return bundle;
}

module.exports = { PREVIOUS_RELEASE, previousBundle, skipWithoutPrevious, requirePrevious };
