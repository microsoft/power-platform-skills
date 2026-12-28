'use strict';
// `run-tests.js --changed [<ref>]` (test-select.js): which test files reach what changed since <ref>, the working tree included.
//
// The changed files come from git; what reaches them from test-impact.js. A test file is picked when
//   - it changed itself, or it reaches a changed file (source, helper, fixture, golden, recording) by any chain of references;
//   - it reads files it does not name, and one of the folders it reads holds a change: a guard over the sources, detected by
//     what it calls (treeReaders), or recorded in tree-readers.json.
// Picked files run nearest first (the shortest chain). A changed file that nearly every test reaches would pick the whole suite, so
// only the tests of its own area (the stamps of the tests nearest to it) are picked for it, and the run says that it is not safe for
// that change. A changed file that no test reaches is named: it has no test.

const fs = require('node:fs');
const path = require('node:path');
const { spawnResultSync } = require('../../../../../../plugins/model-apps/scripts/host/process-runner.js');
const { PLUGIN, SUITE, buildGraph, reverse, distances } = require('./test-impact.js');
const { readStamp } = require('./test-stamp.js');
const RECORD = require('./tree-readers.json');

// A file reached by more than this share of the test files is too broad to select by.
const BROAD_SHARE = 0.75;

// The folder of a file as tree-readers.json names it, for the tests of `plugin`: a folder of that plugin ('engine', 'skills'),
// 'suite' or 'evals' (the model-apps eval tree), 'root' for a file at the plugin's or the repository's root and for shared/,
// 'repo' for the rest of the repository (other plugins, workflows).
function folderOf(file, plugin = PLUGIN) {
  if (file.startsWith(`${plugin}/`)) {
    const rest = file.slice(plugin.length + 1);
    return rest.includes('/') ? rest.split('/')[0] : 'root';
  }
  if (file.startsWith(`${SUITE}/`)) return 'suite';
  if (file.startsWith('evals/model-apps/')) return 'evals';
  return file.startsWith('shared/') || !file.includes('/') ? 'root' : 'repo';
}

const git = (root, args) => {
  const result = spawnResultSync('git', ['--no-optional-locks', '-c', 'core.quotepath=off', ...args], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 27 });
  if (result.error || result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${(result.stderr || (result.error && result.error.message) || '').trim()}`);
  return result.stdout.split('\0').filter(Boolean);
};

// What the suite can reach: the plugin, its evals, the shared sources it bundles and the root files tests read.
const IN_REACH = /^(?:plugins\/model-apps|plugins\/pcf|evals\/model-apps|evals\/pcf|shared|scripts|\.github\/workflows|\.claude-plugin|\.plugin)\/|^[^/]+$/;

// What the checkout at `root` holds and what of it differs from the merge base of HEAD and `ref`:
//   { base, files, changed }  `files` every tracked or untracked file and every deleted one, `changed` those that differ
// Both lists are repository-relative posix names.
function changesSince(root, ref = 'origin/main') {
  let base;
  try {
    [base] = git(root, ['merge-base', 'HEAD', ref]).map((line) => line.trim());
  } catch (error) {
    throw new Error(`--changed has no merge base of HEAD and ${ref}: give it a commit or branch of this checkout (--changed <ref>). ${error.message}`);
  }
  // `--no-renames`: a moved file is a removed one and an added one, and both matter.
  const tracked = git(root, ['diff', '--name-only', '--no-renames', '-z', base, '--']);
  const untracked = git(root, ['ls-files', '-z', '--others', '--exclude-standard']);
  const present = git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
  const changed = [...new Set([...tracked, ...untracked])].sort();
  return { base, files: [...new Set([...present, ...tracked])].filter((file) => IN_REACH.test(file)), changed };
}

// The test files that walk the whole tree, so no chain of references names what they read: the guards over every source file.
// Detected: a test file that calls a tree walker on a code folder. What the detection does not see is recorded in tree-readers.json.
const WALKERS = /\b(?:listSources|buildGraph|checkEngineLayers|checkEngineGraph|checkHostNodeImports|checkBuildRouteEdges|internalFactoryRequires|readdirSync|ls-files)\b/;
const CODE_ROOT = /\b(?:PLUGIN_ROOT|PLUGIN_DIR)\b|plugins\/model-apps|'plugins', 'model-apps'/;
const WALKS = /(?:listSources|readdirSync|walk|sources?Under|filesUnder|jsFiles)\s*\(\s*(?:path\.join\(\s*)?(?:PLUGIN_ROOT|PLUGIN_DIR|pluginRoot)|\b(?:buildGraph|checkEngineLayers|checkEngineGraph|checkHostNodeImports|checkBuildRouteEdges|internalFactoryRequires|ratchetFailure)\s*\(|['"]ls-files['"]/;

function treeReaders(tests, read) {
  return new Set(tests.filter((test) => {
    const source = read(test);
    return WALKERS.test(source) && WALKS.test(source) && (CODE_ROOT.test(source) || /architecture(?:-map)?(?:\.js)?['"]/.test(source));
  }));
}

// The families a run selects from: the change is "ours" when it is under one of these, so a file there with no test is named.
const MODEL_APPS_OWN = Object.freeze([`${PLUGIN}/`, 'evals/model-apps/', 'shared/']);
const PCF_OWN = Object.freeze(['plugins/pcf/', 'shared/']);

const count = (values) => {
  const out = new Map();
  for (const value of values) out.set(value, (out.get(value) || 0) + 1);
  return [...out].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
};

// Pure. `tests` are the test files by repository-relative name, `areaOf(test)` the area of its stamp, `read(file)` a file's text
// ('' for a deleted one), `files` and `changed` as changesSince answers them. `plugin` is the plugin those tests test, `root` their
// runner's folder, under which `readers` (a section of tree-readers.json) names them. Answers
//   { picked: [{ file, distance, chain }], broad: [{ file, reached, area, leftOut }], unreached: [...], outside: [...] }
function pickByChange({ files, changed, tests, areaOf, read, broadShare = BROAD_SHARE, own = MODEL_APPS_OWN, plugin = PLUGIN, root = SUITE, readers = RECORD.readers }) {
  const reversed = reverse(buildGraph(files, read));
  const scanners = treeReaders(tests, read);
  const recorded = tests.map((test) => [test, (readers[test.slice(root.length + 1)] || '').split(' ')]);
  const testSet = new Set(tests);
  const picked = new Map();
  const broad = [];
  const unreached = [];
  const outside = [];
  const chainOf = (reach, file) => {
    const chain = [file];
    for (let at = reach.get(file).via; at; at = reach.get(at).via) chain.push(at);
    return chain;
  };
  const pick = (file, distance, chain) => {
    const held = picked.get(file);
    if (!held || distance < held.distance) picked.set(file, { file, distance, chain });
  };
  for (const change of changed) {
    const reach = distances(reversed, [change]);
    let reaching = [...reach.keys()].filter((file) => testSet.has(file));
    const ours = own.some((prefix) => change.startsWith(prefix));
    if (!reaching.length) {
      // A test file of another runner is no file that misses a test.
      (ours && !change.endsWith('.test.js') ? unreached : outside).push(change);
    } else if (reaching.length > broadShare * tests.length && !testSet.has(change)) {
      const nearest = Math.min(...reaching.map((file) => reach.get(file).distance));
      const [[area]] = count(reaching.filter((file) => reach.get(file).distance === nearest).map(areaOf));
      const leftOut = reaching.filter((file) => areaOf(file) !== area && reach.get(file).distance > 1);
      broad.push({ file: change, reached: reaching.length, area, leftOut });
      const dropped = new Set(leftOut);
      reaching = reaching.filter((file) => !dropped.has(file));
    }
    for (const file of reaching) pick(file, reach.get(file).distance, chainOf(reach, file));
    // Read in ways no chain shows: the detected guards on a change of the product, and each recorded reader of the change's folder.
    const folder = folderOf(change, plugin);
    const unseen = (reason) => (file) => pick(file, Number.MAX_SAFE_INTEGER, [file, `${reason}, which holds ${change}`]);
    if ((ours || folder === 'root') && !testSet.has(change) && folder !== 'suite') [...scanners].forEach(unseen('reads the whole tree'));
    recorded.filter(([, folders]) => folders.includes(folder)).map(([file]) => file).forEach(unseen(`reads files of ${folder} it does not name`));
  }
  for (const one of broad) one.leftOut = one.leftOut.filter((file) => !picked.has(file));
  const order = new Map(tests.map((test, at) => [test, at]));
  return { picked: [...picked.values()].sort((a, b) => a.distance - b.distance || order.get(a.file) - order.get(b.file)), broad, unreached, outside };
}

// What --changed picks, for the runner: `files` are its test files relative to `testsRoot`, `read(file)` one's text. The runner
// is model-apps' (from its suite) or pcf's (from plugins/pcf).
function changedSelection({ repoRoot, testsRoot, files, read, ref }) {
  const suite = path.relative(repoRoot, testsRoot).split(path.sep).join('/');
  const family = suite === 'plugins/pcf' ? { own: PCF_OWN, plugin: suite, readers: RECORD.pcf } : {};
  const repoName = (file) => path.posix.join(suite, file.split(path.sep).join('/'));
  const names = new Map(files.map((file) => [repoName(file), file]));
  const { base, files: all, changed } = changesSince(repoRoot, ref);
  const contents = (file) => {
    try {
      return fs.readFileSync(path.join(repoRoot, file), 'utf8');
    } catch {
      return ''; // removed by the change
    }
  };
  const areas = new Map([...names].map(([name, file]) => [name, readStamp(read(file)).stamp?.area ?? 'unstamped']));
  const found = pickByChange({ files: all, changed, tests: [...names.keys()], areaOf: (name) => areas.get(name), read: contents, root: suite, ...family });
  return {
    ...found,
    base,
    changes: changed,
    picked: found.picked.map((one) => ({ ...one, file: names.get(one.file) })),
    broad: found.broad.map((one) => ({ ...one, leftOut: one.leftOut.map((name) => names.get(name)), leftByArea: count(one.leftOut.map((name) => areas.get(name))) })),
  };
}

module.exports = { BROAD_SHARE, folderOf, changesSince, changedSelection, pickByChange, treeReaders };

// model-apps' run-tests.js runs this file as a process of its own: the graph is read with architecture.js's tokenizer, a module the
// guard over what the runner can reach (output-token-writers.test.js) cannot follow, so the runner must not require it.
if (require.main === module) {
  const { repoRoot, testsRoot, files, ref } = JSON.parse(fs.readFileSync(0, 'utf8'));
  try {
    const found = changedSelection({ repoRoot, testsRoot, files, ref, read: (file) => fs.readFileSync(path.join(testsRoot, file), 'utf8') });
    process.stdout.write(JSON.stringify(found));
  } catch (error) {
    process.stderr.write(error.message);
    process.exitCode = 1;
  }
}
