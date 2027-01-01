'use strict';
// `run-tests.js --changed [<ref>]` (test-select.js): which test files reach what changed since <ref>, the working tree included.
//
// The changed files come from git; what reaches them from test-impact.js. A test file is picked when
//   - it changed itself, or it reaches a changed file (source, helper, fixture, golden, recording) by any chain of references;
//   - it reads files it does not name, and one of the folders it reads holds a change: a guard over the sources, detected by
//     what it calls (treeReaders), or recorded in tree-readers.json (by record-tree-readers.js, or by hand);
//   - it reads in a way the graph does not show (test-impact.js unshownRead) and tree-readers.json says nothing about it: what
//     is not known is run, on every change.
// Picked files run nearest first (the shortest chain). A changed file that nearly every test reaches is named: no selection
// stands in for the whole suite there. A changed file that no test reaches is named too: it has no test.

const fs = require('node:fs');
const path = require('node:path');
const { spawnResultSync } = require('../../../../../../plugins/model-apps/scripts/host/process-runner.js');
const { PLUGIN, SUITE, buildGraph, reverse, distances, unshownRead } = require('./test-impact.js');
const RECORD = require('./tree-readers.json');

// A file reached by more than this share of the test files reaches nearly all of them.
const BROAD_SHARE = 0.75;
// The helper that finds the repository's root reads only the marker files it names in code; requiring it says nothing.
const ROOT_FINDER = `${SUITE}/scripts/tests/helpers/plugin-root.js`;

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

// What the suite can reach: the plugin, its evals, the shared sources it bundles, the telemetry region router it copies from power-pages,
// and the root files tests read. Every path the workflow runs on is one of them (run-tests-select.test.js).
const IN_REACH = /^(?:plugins\/model-apps|plugins\/pcf|plugins\/power-pages\/scripts\/lib\/telemetry\/region|evals\/model-apps|evals\/pcf|shared|scripts|\.github\/workflows|\.github\/release-comparison|\.github\/hosting-package|\.claude-plugin|\.plugin)\/|^[^/]+$/;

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
const PCF_OWN = Object.freeze(['plugins/pcf/', 'evals/pcf/', 'shared/']);

// tree-readers.json's two sections for a plugin as one: what record-tree-readers.js traced, and what was written by hand (the
// reads of child processes the trace cannot follow). '*' is every folder.
function knownReaders(traced, byHand = {}) {
  const out = { ...traced };
  for (const [file, folders] of Object.entries(byHand)) out[file] = `${out[file] || ''} ${folders}`.trim();
  return out;
}

// The tests tree-readers.json does not know that read in a way the graph does not show, in the test or in the test code it
// reaches: [test, why].
function unknownReaders(graph, tests, read, isKnown) {
  const reasons = new Map();
  const reasonOf = (file) => (reasons.has(file) ? reasons : reasons.set(file, unshownRead(file, read(file)))).get(file);
  const isTestCode = (file) => /^(?:evals\/|plugins\/pcf\/scripts\/tests\/).*\.(?:js|cjs|mjs)$/.test(file) && !file.endsWith('.test.js') && file !== ROOT_FINDER;
  const out = [];
  for (const test of tests.filter((one) => !isKnown(one))) {
    const queue = [test];
    const seen = new Set(queue);
    for (let at = 0; at < queue.length; at += 1) {
      const reason = reasonOf(queue[at]);
      if (reason) {
        out.push([test, queue[at] === test ? reason : `${reason} (in ${queue[at]})`]);
        break;
      }
      for (const next of graph.get(queue[at]) || []) {
        if (!seen.has(next) && isTestCode(next)) queue.push(next);
        seen.add(next);
      }
    }
  }
  return out;
}

// Pure. `tests` are the test files by repository-relative name, `read(file)` a file's text ('' for a deleted one), `files` and
// `changed` as changesSince answers them. `plugin` is the plugin those tests test, `root` their runner's folder, under which
// `readers` (knownReaders) names them. Answers
//   { picked: [{ file, distance, chain }], broad: [{ file, reached }], unreached: [...], outside: [...], unknown: [...] }
// `unknown` the picked tests that are picked only because what they read is not known.
function pickByChange({ files, changed, tests, read, broadShare = BROAD_SHARE, own = MODEL_APPS_OWN, plugin = PLUGIN, root = SUITE, readers = knownReaders(RECORD.readers, RECORD.byHand) }) {
  const graph = buildGraph(files, read);
  const reversed = reverse(graph);
  const scanners = treeReaders(tests, read);
  const entry = (test) => readers[test.slice(root.length + 1)];
  const recorded = tests.map((test) => [test, (entry(test) || '').split(' ')]);
  const testSet = new Set(tests);
  const picked = new Map();
  const broad = [];
  const unreached = [];
  const outside = [];
  const byChange = [];
  const chainOf = (reach, file) => {
    const chain = [file];
    for (let at = reach.get(file).via; at; at = reach.get(at).via) chain.push(at);
    return chain;
  };
  const pick = (file, distance, chain) => {
    const held = picked.get(file);
    if (!held || distance < held.distance) picked.set(file, { file, distance, chain });
  };
  // First, so that only a chain of references, the better reason, takes their place.
  const unknown = changed.length ? unknownReaders(graph, tests, read, (test) => entry(test) !== undefined) : [];
  for (const [file, why] of unknown) pick(file, Number.MAX_SAFE_INTEGER, [file, `always: not in tree-readers.json, and it ${why}`]);
  for (const change of changed) {
    const reach = distances(reversed, [change]);
    const reaching = [...reach.keys()].filter((file) => testSet.has(file));
    const ours = own.some((prefix) => change.startsWith(prefix));
    if (!reaching.length) {
      // A test file of another runner is no file that misses a test.
      (ours && !change.endsWith('.test.js') ? unreached : outside).push(change);
    } else if (reaching.length > broadShare * tests.length && !testSet.has(change)) {
      broad.push({ file: change, reached: reaching.length });
    }
    for (const file of reaching) pick(file, reach.get(file).distance, chainOf(reach, file));
    byChange.push([change, reaching.length]);
    // Read in ways no chain shows: the detected guards on a change of the product, and each recorded reader of the change's folder.
    const folder = folderOf(change, plugin);
    const unseen = (reason) => (file) => pick(file, Number.MAX_SAFE_INTEGER, [file, `${reason}, which holds ${change}`]);
    if ((ours || folder === 'root') && !testSet.has(change) && folder !== 'suite') [...scanners].forEach(unseen('reads the whole tree'));
    recorded.filter(([, folders]) => folders.includes(folder) || folders.includes('*')).map(([file]) => file).forEach(unseen(`reads files of ${folder} it does not name`));
  }
  const order = new Map(tests.map((test, at) => [test, at]));
  const out = [...picked.values()].sort((a, b) => a.distance - b.distance || order.get(a.file) - order.get(b.file));
  return { picked: out, broad, unreached, outside, byChange, unknown: out.filter((one) => one.chain.length > 1 && one.chain[1].startsWith('always: ')).map((one) => one.file) };
}

// What --changed picks, for the runner: `files` are its test files relative to `testsRoot`. The runner is model-apps' (from
// its suite) or pcf's (from plugins/pcf).
function changedSelection({ repoRoot, testsRoot, files, ref }) {
  const suite = path.relative(repoRoot, testsRoot).split(path.sep).join('/');
  const family = suite === 'plugins/pcf' ? { own: PCF_OWN, plugin: suite, readers: knownReaders(RECORD.pcf, RECORD.pcfByHand) } : {};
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
  const found = pickByChange({ files: all, changed, tests: [...names.keys()], read: contents, root: suite, ...family });
  return {
    ...found,
    base,
    changes: changed,
    picked: found.picked.map((one) => ({ ...one, file: names.get(one.file) })),
    unknown: found.unknown.map((name) => names.get(name)),
  };
}

module.exports = { BROAD_SHARE, IN_REACH, PCF_OWN, folderOf, changesSince, changedSelection, pickByChange, treeReaders, knownReaders };

// model-apps' run-tests.js runs this file as a process of its own: the graph is read with architecture.js's tokenizer, a module the
// guard over what the runner can reach (output-token-writers.test.js) cannot follow, so the runner must not require it.
if (require.main === module) {
  const { repoRoot, testsRoot, files, ref } = JSON.parse(fs.readFileSync(0, 'utf8'));
  try {
    process.stdout.write(JSON.stringify(changedSelection({ repoRoot, testsRoot, files, ref })));
  } catch (error) {
    process.stderr.write(error.message);
    process.exitCode = 1;
  }
}
