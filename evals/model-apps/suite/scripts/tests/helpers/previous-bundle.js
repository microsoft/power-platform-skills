'use strict';
// The vendored SDKs of EARLIER releases, for the tests that prove a workspace they wrote is read by this release's
// (workspace-upgrade-*-real-bundle.test.js, and the business-rule and flow upgrade cases). A maker can update from any release, so the
// list holds more than the last one: 2.30.0, the release before this, and 2.20.6, the last that shipped the retired single-file SDK.
//
// Each is read from its release commit in this checkout's git history; CI fetches the commits by their hashes
// (.github/workflows/model-apps-script-tests.yml, step fetch-previous-sdk-bundles). Each file's SHA-256 must be the release's, so a wrong
// commit fails loudly instead of proving the upgrade from something else. Where the history does not hold one, its tests skip - except in
// CI (GITHUB_ACTIONS), where a missing baseline is a failure: the proof must run there.
//
// On the next re-vendor, add the release being replaced (and its commit to the workflow's fetch: tests/run-tests.test.js holds the two equal);
// keep the others.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { fromHistory } = require('./git-history.js');
const { makeTempDir } = require('./temp-dirs.js');
const { createMakerSdkFactory } = require('../../../../../../plugins/model-apps/engine/transport/sdk-facade.js');

const FOLDER = 'plugins/model-apps/scripts/vendor';
const BUNDLE = 'cds-maker-sdk.cjs';
const ADAPTERS = 'cds-maker-sdk.node.cjs';
const RELEASES = Object.freeze({
  // A hosted core and its Node adapters.
  '2.30.0': Object.freeze({
    commit: '91e5124e714a784608f0589fa61571df224e3bcb',
    core: 'ffb551beb36d153c137d141fad90e2043f1f220c961adedd3a54c9f9f941e413',
    adapters: '77b953eb3f5f2f87cebcc827db6bc63fcdbbe813535cbc4b6fea5922adc08bf0',
  }),
  // One file.
  '2.20.6': Object.freeze({
    commit: '5b6866cfe02c716f729728becc76f312d1204527',
    bundle: 'a7f59f9683114f30ed8252c1e84824bc81e282dc3b7fa2653153be2398125f3f',
  }),
});
const PREVIOUS_RELEASES = Object.freeze(Object.keys(RELEASES));
const IN_CI = Boolean(process.env.GITHUB_ACTIONS);
// What those releases' files install on the process as they load, because their SDK reads them there.
const BROWSER_NAMES = ['window', 'self', 'navigator', 'document'];

function bytesOf(release, file, sha256) {
  // `cat-file blob` gives the committed bytes as they are: no checkout filter (line ends) is applied. Null only where the history
  // does not hold the release; any other failure of git is thrown (helpers/git-history.js).
  const bytes = fromHistory(['cat-file', 'blob', `${RELEASES[release].commit}:${FOLDER}/${file}`], { cwd: __dirname, maxBuffer: 64 * 1024 * 1024 });
  if (!bytes) return null;
  const sha = crypto.createHash('sha256').update(bytes).digest('hex');
  if (sha !== sha256) throw new Error(`${file} of release ${release} has SHA-256 ${sha}, not the release's ${sha256}`);
  return bytes;
}

// `load` with what the loaded files add to the process taken off again: this release's core finds no browser names there, so they must not
// stay and change what the other half of a comparison does. The release's own SDK gets them as names of its module (withBrowserNames).
function withoutLeftovers(load) {
  const held = new Set(BROWSER_NAMES.filter((name) => name in globalThis));
  try {
    return load();
  } finally {
    for (const name of BROWSER_NAMES) if (!held.has(name)) delete globalThis[name];
  }
}
// A module's text whose browser names are the values the process held when `browser-names.cjs` beside it was first loaded.
const withBrowserNames = (text) => `const { ${BROWSER_NAMES.join(', ')} } = require('./browser-names.cjs');\n${text}`;

// 2.30.0: the adapters install the names and then require the core by a relative name, e.g. require("./<core file>.cjs"), which is the
// core's file in the release. They are required first, as that release's scripts did.
function loadSplit(release, dir) {
  const { core: coreSha, adapters: adaptersSha } = RELEASES[release];
  const node = bytesOf(release, ADAPTERS, adaptersSha);
  if (!node) return null;
  const names = [...new Set([...node.toString('utf8').matchAll(/require\("\.\/([\w.-]+\.cjs)"\)/g)].map((m) => m[1]))];
  if (names.length !== 1) throw new Error(`the Node adapters of release ${release} require ${names.length} local files, not one core`);
  const [coreFile] = names;
  fs.writeFileSync(path.join(dir, coreFile), withBrowserNames(bytesOf(release, coreFile, coreSha).toString('utf8')));
  fs.writeFileSync(path.join(dir, ADAPTERS), node);
  const adapters = require(path.join(dir, ADAPTERS));
  const sdk = require(path.join(dir, coreFile));
  return { ...sdk, ...adapters, createMakerSdk: createMakerSdkFactory(sdk, { parseUrl: (text) => new URL(text) }) };
}
// 2.20.6: one file, which installs the names itself before it reads them. It is loaded once as it is to learn them, and once with them as its own.
function loadSingle(release, dir) {
  const bytes = bytesOf(release, BUNDLE, RELEASES[release].bundle);
  if (!bytes) return null;
  fs.writeFileSync(path.join(dir, 'installs-names.cjs'), bytes);
  fs.writeFileSync(path.join(dir, BUNDLE), withBrowserNames(bytes.toString('utf8')));
  require(path.join(dir, 'installs-names.cjs'));
  return require(path.join(dir, BUNDLE));
}

const loaded = new Map();
// The release's SDK in the shape its scripts loaded it, or null where it is not available.
function previousBundle(release) {
  if (!Object.hasOwn(RELEASES, release)) throw new Error(`no release ${release} here: ${PREVIOUS_RELEASES.join(', ')}`);
  if (!loaded.has(release)) {
    const dir = makeTempDir('previous-bundle-');
    fs.writeFileSync(path.join(dir, 'browser-names.cjs'), `module.exports = { ${BROWSER_NAMES.map((name) => `${name}: globalThis.${name}`).join(', ')} };\n`);
    loaded.set(release, withoutLeftovers(() => (RELEASES[release].bundle ? loadSingle : loadSplit)(release, dir)));
  }
  return loaded.get(release);
}

// The `skip` option of a test that needs the release's SDK: false where it is available, and in CI (where its absence then fails the
// test, through requirePrevious); the reason elsewhere.
function skipWithoutPrevious(release) {
  if (previousBundle(release) || IN_CI) return false;
  return `the SDK of release ${release} is not available (no git history for ${RELEASES[release].commit})`;
}

// The release's SDK, or a failure that says what CI must provide.
function requirePrevious(release) {
  const bundle = previousBundle(release);
  if (!bundle) throw new Error(`the SDK of release ${release} is required here: fetch ${RELEASES[release].commit}`);
  return bundle;
}

module.exports = { RELEASES, PREVIOUS_RELEASES, previousBundle, skipWithoutPrevious, requirePrevious };
