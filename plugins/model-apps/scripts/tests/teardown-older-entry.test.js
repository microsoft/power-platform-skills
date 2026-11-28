'use strict';
// The older apply route stays runnable for the tests alone. teardown-model-app.js `runOlder` runs the entry with no engine host — what
// main() ran before --apply moved to the engine route — and helpers/teardown-older-entry.js starts it as a command line, for the route
// oracle's recorder and the both-route comparison. main() hands --apply to the engine, so nothing a maker runs may still reach the older
// route through them. That is held
// by structure, not by names:
//   - the entry exports exactly its five names, so the older route cannot gain a second name (an alias) unseen;
//   - no file the plugin ships loads the entry module, by any specifier, or any file of the test trees: no shipped module requires the
//     entry today (the command lines it runs, it spawns), so whatever a caller would read from the entry — a renamed export, a
//     destructured one, a re-export by a third module — needs a load this forbids, in that module or in the third one. One load of
//     a test file is allowed, from the plugin's test runner (scripts/run-tests.js) alone: the test launcher, or the az stand-in's
//     installer that starts it (helpers/az-guard.js). The launcher loads nothing but Node's built-ins, and the installer nothing but
//     those, the launcher and shipped files this scan reads in their own right, so that edge cannot lead on to the entry;
//   - a module specifier that is computed rather than written out cannot be checked, so the shipped files that have one are listed
//     here: a new one is a reviewer's call;
//   - the entry's own guard runs main() and nothing else, and no shipped text (a skill could tell a maker to run a script) names the
//     test entry.
// Not covered, as for the architecture's other load checks (helpers/architecture.js moduleSpecifiers): a symlink or junction to the
// entry, a loader hook, and sources in any other language.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { moduleSpecifiers, scanSource } = require('./helpers/architecture.js');

const PLUGIN = path.resolve(__dirname, '..', '..');
const ENTRY = 'scripts/teardown-model-app.js';
const TEST_DIRS = ['scripts/tests', 'engine/tests'];
const TEXT = new Set(['.js', '.cjs', '.mjs', '.json', '.md', '.tsx', '.txt']);
const CODE = /\.(?:c|m)?js$/;
// The vendored bundles are not authored here and are not tokenized (helpers/architecture.js reads them with a plain pattern too).
const BUNDLES = 'scripts/vendor/';
const ENTRY_EXPORTS = ['cliEmit', 'main', 'runOlder', 'runOnEngine', 'teardownModelApp'];
// Shipped files with a computed module specifier or text run as code, and how many: none of them can reach the entry or a test file
// today (telemetry's resolver and hook loaders, the icon regenerator's fixture path, the page compiler's own Function).
const COMPUTED = {
  'engine/pages/typescript-script.js': 1,
  'hooks/run-skill-pretool-telemetry.js': 7,
  'hooks/run-user-prompt-telemetry.js': 4,
  'scripts/lib/telemetry/lib/resolver-loader.js': 1,
  'scripts/regenerate-verified-icons.js': 1,
};

// Every text file the plugin ships: all of it but its test trees (a skill or an agent file could tell a maker to run a script, so
// the markdown and JSON are read as well as the code).
function shippedFiles(dir = PLUGIN, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    const rel = path.relative(PLUGIN, abs).split(path.sep).join('/');
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.maker-workspace' || TEST_DIRS.includes(rel)) continue;
    if (entry.isDirectory()) shippedFiles(abs, out);
    else if (TEXT.has(path.extname(entry.name))) out.push(rel);
  }
  return out;
}
const shippedCode = (files) => files.filter((f) => CODE.test(f) && !f.startsWith(BUNDLES));

// What names the older route's test entry, file by file: the helper's file name, or runOlder as a word.
function namings(files, read) {
  const found = [];
  for (const rel of files) {
    const text = read(rel);
    for (const m of text.matchAll(/teardown-older-entry|\brunOlder\b/g)) found.push(`${rel}: ${text.slice(Math.max(0, m.index - 40), m.index + m[0].length + 20).replace(/\s+/g, ' ')}`);
  }
  return found;
}
const readShipped = (rel) => fs.readFileSync(path.join(PLUGIN, ...rel.split('/')), 'utf8');

// On a file system that ignores case (Windows and macOS by default) '../Teardown-Model-App.js' loads the entry too.
const CASELESS = fs.existsSync(path.join(PLUGIN, ENTRY.toUpperCase()));
const fold = (p) => (CASELESS ? p.toLowerCase() : p);
const ENTRY_ABS = fold(path.join(PLUGIN, ENTRY));
const TEST_ABS = TEST_DIRS.map((d) => fold(path.join(PLUGIN, d)) + path.sep);
// The one shipped load of a test file: the runner hands its file list to the launcher on stdin (a command line refused it past a few
// hundred files on Windows). Allowed as this exact pair only; that the launcher cannot forward a load is pinned below.
const LAUNCH = { from: 'scripts/run-tests.js', to: 'scripts/tests/helpers/node-test-suite.js' };
const LAUNCH_ABS = fold(path.join(PLUGIN, LAUNCH.to));
const LAUNCHES = ' starts the test launcher';
// The runner reaches the launcher through the az stand-in's installer, which puts a stand-in `az` first on the suite's PATH. That
// load is allowed from the runner too; what the installer may load in turn is pinned by guardForwards.
const GUARD = 'scripts/tests/helpers/az-guard.js';
const GUARD_ABS = fold(path.join(PLUGIN, GUARD));

// The loads of a source that reach the entry or a test file. Each written-out specifier (require, module.require, require.resolve,
// import(), import … from, export … from) that is a path is resolved as Node would try it — as written, with .js/.cjs/.json, or as a
// folder's index.js — without asking the disk, so a planted source is judged as the real tree is.
function forbiddenLoads(rel, text) {
  const found = [];
  for (const { spec, line } of moduleSpecifiers(text)) {
    if (!(spec.startsWith('.') || path.isAbsolute(spec))) continue;
    const base = path.resolve(path.join(PLUGIN, path.dirname(rel)), spec);
    const tries = [base, `${base}.js`, `${base}.cjs`, `${base}.json`, path.join(base, 'index.js')].map(fold);
    const self = fold(path.join(PLUGIN, rel)) === ENTRY_ABS;
    if (!self && tries.includes(ENTRY_ABS)) found.push(`${rel}:${line} loads the teardown entry ('${spec}')`);
    if (tries.some((p) => TEST_ABS.some((d) => p.startsWith(d)))) {
      found.push(rel === LAUNCH.from && (tries.includes(LAUNCH_ABS) || tries.includes(GUARD_ABS)) ? `${rel}:${line}${LAUNCHES}` : `${rel}:${line} loads a test file ('${spec}')`);
    }
  }
  return found;
}
const computedSites = (text) => { const facts = scanSource(text); return facts.dynamicRequires.length + facts.dynamicCode.length; };
// What would let the test launcher lead on from the runner's load: a module that is not one of Node's built-ins, a specifier it
// computes, or starting a script other than itself (it re-runs itself to read the list; node:test's run() runs the files the runner
// lists, which is its job).
const { isBuiltin } = require('node:module');
function launcherForwards(text) {
  const found = moduleSpecifiers(text).filter(({ spec }) => !isBuiltin(spec)).map(({ spec, line }) => `${LAUNCH.to}:${line} loads '${spec}'`);
  if (computedSites(text) > 0) found.push(`${LAUNCH.to} computes what it loads or runs`);
  const spawns = [...text.matchAll(/\bspawnSync\(([^,]*),\s*\[([^\]]*)\]/g)];
  if (spawns.length !== [...text.matchAll(/\bspawnSync\(/g)].length) found.push(`${LAUNCH.to} spawns something this cannot read`);
  for (const [call, file, args] of spawns) if (file.trim() !== 'process.execPath' || !/(?:^|,\s*)__filename(?:\s*,|$)/.test(args.replace(/^\s*\.\.\.execArgs,\s*/, ''))) found.push(`${LAUNCH.to} spawns ${call}`);
  return found;
}
// What would let the az stand-in's installer lead on from the runner's load: a module other than Node's built-ins, the launcher (read
// by launcherForwards) or a shipped file that is not the entry (each read by forbiddenLoads in its own right); a specifier it
// computes; or starting a process itself (the stand-in it writes runs this same file, through a shell, as a test asks for `az`).
function guardForwards(text) {
  const found = [];
  for (const { spec, line } of moduleSpecifiers(text)) {
    if (isBuiltin(spec)) continue;
    const base = path.resolve(path.join(PLUGIN, path.dirname(GUARD)), spec);
    const tries = [base, `${base}.js`].map(fold);
    const shipped = spec.startsWith('.') && tries.some((p) => p.startsWith(fold(PLUGIN) + path.sep)) && !tries.some((p) => TEST_ABS.some((d) => p.startsWith(d)) || p === ENTRY_ABS);
    if (!tries.includes(LAUNCH_ABS) && !shipped) found.push(`${GUARD}:${line} loads '${spec}'`);
  }
  if (computedSites(text) > 0) found.push(`${GUARD} computes what it loads or runs`);
  if (/\b(?:spawn|spawnSync|exec|execSync|execFile|execFileSync|fork)\(/.test(text)) found.push(`${GUARD} starts a process`);
  return found;
}

test('the entry exports exactly its five names: the older route has no second name', () => {
  const loaded = require(path.join(PLUGIN, ENTRY));
  assert.deepEqual(Reflect.ownKeys(loaded).map(String).sort(), ENTRY_EXPORTS);
  const source = readShipped(ENTRY);
  assert.equal([...source.matchAll(/\brunOlder\b/g)].length, 2, 'the entry names runOlder twice: where it is defined, and in its exports');
  assert.match(source, /\nfunction runOlder\(\) \{ return runEntry\(\{\}, null\); \}\r?\n/);
  assert.match(source, /\nmodule\.exports = \{ teardownModelApp, cliEmit, main, runOnEngine, runOlder \};\r?\n?$/);
});

test('no shipped file loads the teardown entry or a test file, and no new one computes what it loads', () => {
  const files = shippedFiles();
  const code = shippedCode(files);
  assert.ok(code.includes(ENTRY) && code.includes('scripts/lib/sdk-teardown.js') && code.some((f) => f.startsWith('hooks/')) && code.some((f) => f.startsWith('engine/')), 'the scan reads the shipped code');
  assert.ok(!files.some((f) => TEST_DIRS.some((d) => f.startsWith(`${d}/`))), 'the scan leaves the test trees out');
  const loads = code.flatMap((rel) => forbiddenLoads(rel, readShipped(rel)));
  assert.deepEqual(loads.filter((l) => !l.endsWith(LAUNCHES)), [], 'a shipped file can reach the older route');
  assert.deepEqual(loads.filter((l) => l.endsWith(LAUNCHES)).map((l) => l.split(':')[0]), [LAUNCH.from], 'the runner starts the test launcher once');
  assert.deepEqual(launcherForwards(fs.readFileSync(path.join(PLUGIN, LAUNCH.to), 'utf8')), [], 'the test launcher could lead on from the runner\'s load');
  assert.deepEqual(guardForwards(fs.readFileSync(path.join(PLUGIN, GUARD), 'utf8')), [], 'the az stand-in\'s installer could lead on from the runner\'s load');
  const computed = Object.fromEntries(code.map((rel) => [rel, computedSites(readShipped(rel))]).filter(([, n]) => n > 0));
  assert.deepEqual(computed, COMPUTED, 'a computed module specifier cannot be checked: if it reaches neither the teardown entry nor a test file, list it in COMPUTED');
});

test('no shipped file names the older route\'s test entry, but the entry that defines and exports runOlder', () => {
  const files = shippedFiles();
  assert.ok(files.includes(ENTRY) && files.some((f) => f.startsWith('skills/')), 'the scan reads the shipped tree');
  assert.deepEqual(namings(files.filter((f) => f !== ENTRY), readShipped), [], 'a shipped file reaches the older route\'s test entry');
});

test('the older route\'s test entry runs the entry with no host, main() runs it over the process socket, and the entry\'s guard runs main() alone', () => {
  const source = readShipped(ENTRY);
  // main() hands the entry the process socket (the engine route on --apply); runOlder hands it no host, with no test seam (`deps`) of main()'s.
  assert.match(source, /\nfunction main\(deps = \{\}\) \{\r?\n {2}return runEntry\(deps, processSocket\(\)\);\r?\n\}\r?\n/);
  assert.match(source, /\nconst \{ nodeTransport, processSocket \} = require\('\.\/host\/node-transport\.js'\);\r?\n/);
  const guards = [...source.matchAll(/\nif \(require\.main === module\) \{\r?\n([\s\S]*?)\r?\n\}/g)].map((m) => m[1].trim());
  assert.deepEqual(guards, ['main().catch((err) => emitResult(false, err));']);
  const helper = fs.readFileSync(path.join(__dirname, 'helpers', 'teardown-older-entry.js'), 'utf8');
  assert.match(helper, /\nfunction enterOlder\(\) \{\r?\n {2}return runOlder\(\)\.catch\(\(err\) => emitResult\(false, err\)\);\r?\n\}/);
});

test('the scans catch a load of the entry or a test file under any name, and a new computed specifier', () => {
  const planted = {
    'scripts/lib/a.js': "const { runOlder: retained } = require('../teardown-model-app.js');\n",
    'scripts/lib/b.js': "module.exports = () => require('../teardown-model-app').retainedAlias();\n",
    'scripts/host/c.js': "const entry = module.require('../Teardown-Model-App.js');\n",
    'engine/d.mjs': "export { runOlder as again } from '../scripts/teardown-model-app.js';\n",
    'scripts/lib/e.js': "const { enterOlder } = require('../tests/helpers/teardown-older-entry.js');\n",
    'hooks/f.js': "const { again } = require('../scripts/tests/helpers/any-helper');\n",
  };
  const found = Object.entries(planted).flatMap(([rel, text]) => forbiddenLoads(rel, text));
  assert.equal(found.length, CASELESS ? 6 : 5, found.join('\n'));
  // The runner's allowance is the one pair: a second test file from the runner, or the launcher from another file, is a load.
  assert.deepEqual(forbiddenLoads(LAUNCH.from, "require('./tests/helpers/node-test-suite.js');\nrequire('./tests/helpers/any-helper.js');\n"),
    [`${LAUNCH.from}:1${LAUNCHES}`, `${LAUNCH.from}:2 loads a test file ('./tests/helpers/any-helper.js')`]);
  assert.equal(forbiddenLoads('scripts/lib/h.js', "require('../tests/helpers/node-test-suite');\n").length, 1);
  assert.deepEqual(forbiddenLoads(LAUNCH.from, "require('./tests/helpers/az-guard.js');\n"), [`${LAUNCH.from}:1${LAUNCHES}`]);
  assert.equal(forbiddenLoads('scripts/lib/h.js', "require('../tests/helpers/az-guard.js');\n").length, 1);
  assert.deepEqual(guardForwards("require('node:fs');\nrequire('./node-test-suite.js');\nrequire('../../lib/process-runner.js');\n"), []);
  for (const text of ["require('../../teardown-model-app.js');\n", "require('./any-helper.js');\n", "require('some-package');\n", "require(process.argv[2]);\n", "spawnSync('az', []);\n"]) {
    assert.ok(guardForwards(text).length > 0, text);
  }
  assert.equal(launcherForwards("const { run } = require('node:test');\nrequire('../../lib/sdk-teardown.js');\n").length, 1);
  assert.equal(launcherForwards("const m = require(process.argv[2]);\n").length, 1);
  assert.equal(launcherForwards("spawnSync(process.execPath, ['../../teardown-model-app.js']);\n").length, 1);
  assert.deepEqual(forbiddenLoads('scripts/lib/g.js', "require('./sdk-teardown.js'); require('node:path');\n"), []);
  assert.equal(computedSites("const m = require(path.join(__dirname, '..', name));\n"), 1);
  assert.equal(namings(['skills/planted/SKILL.md'], () => 'Run `node scripts/tests/helpers/teardown-older-entry.js --apply`.\n').length, 1);
});

// The route oracle's teardown recordings hold the older apply route: each one that runs the command line starts it through the test
// entry, so main() handing --apply to the engine moves none of them. A scenario that names a driver of its own (one recorded below the
// command line) runs that driver instead; both sets come from the scenario definitions, so a scenario added to either passes.
test('the teardown recordings run the command line through the older route\'s test entry', () => {
  const { recordingsDir } = require('./helpers/recordings-dir.js');
  const dir = path.join(recordingsDir('route-oracle'), 'teardown');
  const mod = require('./fixtures/route-oracle/teardown/scenarios.js');
  assert.equal(mod.entry, 'scripts/tests/helpers/teardown-older-entry.js');
  // Sorted by scenario name, not file name: 'a-b.jsonl' sorts after 'a-b-c.jsonl', 'a-b' before 'a-b-c'.
  const heads = Object.fromEntries(fs.readdirSync(dir).filter((n) => n.endsWith('.jsonl')).map((n) => n.replace(/\.jsonl$/, '')).sort()
    .map((n) => [n, JSON.parse(fs.readFileSync(path.join(dir, `${n}.jsonl`), 'utf8').split('\n', 1)[0]).source]));
  assert.deepEqual(Object.keys(heads), Object.keys(mod.scenarios).sort());
  const own = Object.keys(mod.scenarios).filter((name) => mod.scenarios[name].entry !== undefined);
  for (const [name, source] of Object.entries(heads)) {
    const scenario = mod.scenarios[name];
    if (own.includes(name)) {
      assert.notEqual(scenario.entry, mod.entry, `${name} names a driver of its own`);
      assert.equal(scenario.level, 'below-entry', `${name} runs its own driver, below the command line`);
      assert.equal(source.entry, scenario.entry, name);
    } else {
      assert.equal(source.entry, mod.entry, name);
    }
  }
  assert.ok(Object.keys(heads).length > own.length, 'at least one recording runs the command line through the test entry');
});