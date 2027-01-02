'use strict';
// The code of RELEASED plugins, for the downgrade tests: a binding store this release wrote must be read safely by an earlier
// release, run unchanged (configuration-protected.test.js, the variable value records of #847), and a record an earlier release
// wrote must be read safely by this one (managed-bindings.test.js, build-entry-cross-route.test.js, workspace-upgrade-format.test.js).
// A release's modules are loaded from a folder of their own, so each requires its own siblings and never this release's.
//
// RELEASES holds the release this one replaces and two older, newest first: a maker can go back to, or come from, each. 2.27.0 is the
// last kept with its modules in scripts/lib and no way to complete a value proved unsent.
//
// Where a release comes from, in order: the folder `<version>` under the one MODEL_APPS_RELEASES names (CI fetches the release
// commits by hash and extracts them there: .github/workflows/model-apps-script-tests.yml), else the release commit in this
// checkout's git history, extracted with `git archive` (its bytes as committed, no checkout filter). Either way the plugin manifest
// must carry the release's version, so a wrong folder or commit fails loudly instead of proving a downgrade to something else.
// Where neither is there, the tests skip - except in CI (GITHUB_ACTIONS), where a missing release is a failure: the proof must
// run there.
//
// On the next release, put the release being replaced first, and keep what an older one alone still shows (run-tests.test.js holds the workflow's fetch and
// extraction to this list).
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { fromHistory } = require('./git-history.js');
const { makeTempDir } = require('./temp-dirs.js');

const PLUGIN = 'plugins/model-apps';
// `modules`: the folder that holds the Node modules the tests load; they were in scripts/lib until the engine split moved them to
// scripts/host. `paths`: what those modules require, and the manifest.
const RELEASES = Object.freeze([
  Object.freeze({ version: '2.31.1', commit: '50849340dded6a3f9d448bd96f615af2ed7942ad', modules: 'scripts/host', paths: Object.freeze(['.plugin/plugin.json', 'feature-flags.json', 'engine', 'scripts']) }),
  Object.freeze({ version: '2.30.0', commit: '91e5124e714a784608f0589fa61571df224e3bcb', modules: 'scripts/host', paths: Object.freeze(['.plugin/plugin.json', 'feature-flags.json', 'engine', 'scripts']) }),
  Object.freeze({ version: '2.27.0', commit: 'cb07d811d384ebec4ef29be589539c08f2db7833', modules: 'scripts/lib', paths: Object.freeze(['.plugin/plugin.json', 'scripts/lib', 'scripts/vendor']) }),
]);
const IN_CI = Boolean(process.env.GITHUB_ACTIONS);

// Null only where the history (or git, or tar) is not there; any other failure is thrown, so it fails the tests instead of
// skipping them (helpers/git-history.js).
function extracted({ version, commit, paths }) {
  const dir = makeTempDir('downgrade-release-');
  const tar = path.join(dir, 'release.tar');
  // `git archive` reads its paths from the top of the work tree only when run there.
  const top = fromHistory(['rev-parse', '--show-toplevel'], { cwd: __dirname, encoding: 'utf8' });
  if (top === null || fromHistory(['archive', '--format=tar', '-o', tar, commit, ...paths.map((p) => `${PLUGIN}/${p}`)], { cwd: top.trim() }) === null) return null;
  try {
    // Relative names, run in the folder: GNU tar reads a `C:` in a file name as a remote host.
    execFileSync('tar', ['-xf', 'release.tar'], { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'] });
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error(`extracting model-apps ${version} from git ${commit} failed: ${String(error.stderr || error.message).trim()}`);
  }
  return { root: path.join(dir, ...PLUGIN.split('/')), from: `git ${commit}` };
}

const found = new Map();
// The release's plugin folder, or null where it is not available.
function releaseRoot(release) {
  if (found.has(release.version)) return found.get(release.version);
  const named = process.env.MODEL_APPS_RELEASES;
  const at = named ? { root: path.join(path.resolve(named), release.version, ...PLUGIN.split('/')), from: named } : extracted(release);
  if (at) {
    let version;
    try {
      version = JSON.parse(fs.readFileSync(path.join(at.root, '.plugin', 'plugin.json'), 'utf8')).version;
    } catch {
      version = undefined;
    }
    if (version !== release.version) throw new Error(`the release from ${at.from} is version ${version}, not ${release.version}`);
  }
  found.set(release.version, at ? at.root : null);
  return found.get(release.version);
}

// A copy of a plugin folder in a place of the same kind as a release's: a temporary folder, a path of the same length. Where a tree lies moves the
// moments its garbage is collected, and with them a sampled peak: 2.31.1 itself peaks at 85 MiB in one folder and at 96 in another.
function placedLikeRelease(plugin) {
  const at = path.join(makeTempDir('downgrade-release-'), ...PLUGIN.split('/'));
  fs.cpSync(plugin, at, { recursive: true });
  return at;
}

// The `skip` option of a test that needs the release: false where it is available, and in CI (where its absence then fails
// the test, through requireRelease); the reason elsewhere.
function skipWithoutRelease(release) {
  if (releaseRoot(release) || IN_CI) return false;
  return `model-apps ${release.version} is not available (no git history for ${release.commit}; set MODEL_APPS_RELEASES)`;
}

// A module of the release: a bare name (`managed-bindings.js`) is one of its Node modules, a path (`engine/state/x.js`) is taken
// from its plugin folder. Where the release is missing, a failure that says what CI must provide.
function requireRelease(release, file) {
  const root = releaseRoot(release);
  if (!root) throw new Error(`model-apps ${release.version} is required here: fetch ${release.commit} and extract it to MODEL_APPS_RELEASES/${release.version}`);
  return require(path.join(root, ...(file.includes('/') ? file : `${release.modules}/${file}`).split('/')));
}

module.exports = { PLUGIN, RELEASES, releaseRoot, placedLikeRelease, skipWithoutRelease, requireRelease };
