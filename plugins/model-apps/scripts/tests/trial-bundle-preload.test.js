'use strict'; // @test area=hosts layer=unit kind=behaviour
// THE TRIAL LANE: any test file can run on a newer SDK bundle without the plugin's code knowing (helpers/trial-bundle-preload.js).
//
//   MODEL_APPS_TRIAL_SDK_VENDOR=<folder outside the repository> node --require scripts/tests/helpers/trial-bundle-preload.js --test <files>
//
// The preload serves the two vendored runtime files (scripts/vendor/cds-maker-sdk.v2.core.cjs and .v2.node.cjs) from the trial
// folder: a `require` of either, from any module, loads the trial folder's file, and a read of either file's text answers the trial
// file's text, so a test that evaluates the bundle's text or hashes it sees the newer bundle as a swapped-in file would show it. The
// committed files are never touched, and processes a test starts inherit the lane through NODE_OPTIONS.
//
// Only test code may know the lane exists: no production module names the variable or the preload, so the plugin cannot run a
// bundle other than the committed one because of something in its environment.
const { makeTempDir } = require('./helpers/temp-dirs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { productionScripts, withoutComments, SCRIPTS_DIR } = require('./helpers/production-scripts.js');

const PLUGIN = path.resolve(__dirname, '..', '..');
const REPOSITORY = path.resolve(PLUGIN, '..', '..');
const PRELOAD = path.join(__dirname, 'helpers', 'trial-bundle-preload.js');
const VENDOR = path.join(PLUGIN, 'scripts', 'vendor');
const CORE = path.join(VENDOR, 'cds-maker-sdk.v2.core.cjs');
const NODE = path.join(VENDOR, 'cds-maker-sdk.v2.node.cjs');
const TRIAL_ENV = 'MODEL_APPS_TRIAL_SDK_VENDOR';

// A trial folder whose two files say which they are. The adapters file requires its core as the real one does (a sibling, by a
// relative path), so a lane that served one file but not the other would show as a mismatch.
function trialFolder({ core = true, node = true } = {}) {
  const dir = makeTempDir('trial-lane-');
  if (core) fs.writeFileSync(path.join(dir, 'cds-maker-sdk.v2.core.cjs'), "module.exports = { lane: 'trial core', createDataverseConnection() {}, createAuthoringSession() {} };\n");
  if (node) fs.writeFileSync(path.join(dir, 'cds-maker-sdk.v2.node.cjs'), "const core = require('./cds-maker-sdk.v2.core.cjs');\nmodule.exports = { lane: 'trial adapters', coreLane: core.lane };\n");
  return dir;
}

// A process started with the preload, as the lane's command starts one. The runner marks the processes it starts for test files
// (NODE_TEST_CONTEXT), and a nested `node --test` that finds the mark runs nothing, so the mark is not passed on. The trial
// variable is always named (empty for "not set"): run in the lane, this file's own processes would otherwise be handed the lane's.
function inLane(args, trial, extraEnv = {}) {
  const { NODE_TEST_CONTEXT, NODE_OPTIONS, [TRIAL_ENV]: inherited, ...env } = process.env;
  env[TRIAL_ENV] = trial === undefined ? '' : trial;
  return spawnSync(process.execPath, ['--require', PRELOAD, ...args], { encoding: 'utf8', timeout: 120000, env: { ...env, ...extraEnv }, cwd: PLUGIN });
}

const script = (lines) => ['-e', lines.join('\n')];
const json = (run) => {
  assert.equal(run.status, 0, run.stderr);
  // The last line that is a JSON object: a module the script loads may print its own lines after it.
  return JSON.parse(run.stdout.split(/\r?\n/).filter((line) => line.startsWith('{')).pop());
};

test('in the lane, a require of either vendored file from any module loads the trial folder\'s file, and its text reads as the trial\'s', () => {
  const trial = trialFolder();
  const seen = json(inLane(script([
    "const fs = require('node:fs'); const { createRequire } = require('node:module');",
    // The way production modules reach the bundle: a relative require from scripts/lib (lib/sdk-bundle.js) and from scripts/host.
    `const fromLib = createRequire(${JSON.stringify(path.join(PLUGIN, 'scripts', 'lib', 'any.js'))});`,
    `const fromHost = createRequire(${JSON.stringify(path.join(PLUGIN, 'scripts', 'host', 'any.js'))});`,
    "const node = fromLib('../vendor/cds-maker-sdk.v2.node.cjs');",
    "const core = fromHost('../vendor/cds-maker-sdk.v2.core.cjs');",
    `const text = fs.readFileSync(${JSON.stringify(CORE)}, 'utf8');`,
    `const provenance = JSON.parse(fs.readFileSync(${JSON.stringify(path.join(VENDOR, 'PROVENANCE.v2.json'))}, 'utf8'));`,
    "console.log(JSON.stringify({ node: node.lane, nodeCore: node.coreLane, core: core.lane, same: fromLib('../vendor/cds-maker-sdk.v2.core.cjs') === core, text: text.includes('trial core'), provenanceFiles: Object.keys(provenance.files).length }));",
  ]), trial));
  assert.deepEqual(seen, { node: 'trial adapters', nodeCore: 'trial core', core: 'trial core', same: true, text: true, provenanceFiles: 3 });
  // The committed files are what they were.
  assert.ok(!fs.readFileSync(CORE, 'utf8').includes('trial core'));
  assert.ok(!fs.readFileSync(NODE, 'utf8').includes('trial adapters'));
});

test('the helper that loads both bundles side by side still gets the vendored bundle as today\'s, and the trial folder\'s as the trial', () => {
  const trial = trialFolder();
  const seen = json(inLane(script([
    "const bundles = require('./scripts/tests/helpers/push-result-bundles.js');",
    'const today = bundles.today(); const newer = bundles.trial();',
    "console.log(JSON.stringify({ todayLane: today.v2.lane || null, todayHasSdk: typeof today.v2.SdkError, todayAdapters: typeof today.node.createNodeWorkspaceStorage, trial: newer.v2.lane }));",
  ]), trial));
  assert.deepEqual(seen, { todayLane: null, todayHasSdk: 'function', todayAdapters: 'function', trial: 'trial core' });
});

test('a process a test starts in the lane is in the lane too', () => {
  const trial = trialFolder();
  const seen = json(inLane(script([
    "const { execFileSync } = require('node:child_process');",
    `const out = execFileSync(process.execPath, ['-e', ${JSON.stringify(`console.log(require(${JSON.stringify(CORE)}).lane)`)}], { encoding: 'utf8' });`,
    'console.log(JSON.stringify({ child: out.trim() }));',
  ]), trial));
  assert.deepEqual(seen, { child: 'trial core' });
});

// Several test helpers start their processes with an environment built from scratch, or with NODE_OPTIONS removed (the route
// oracle's runner, the op-closure driver, the teardown-plan oracle). A swapped-in bundle reaches those processes; the lane must too,
// or the files that use them pass in the lane on today's bundle while they fail on the newer one.
test('a process a test starts with an environment of its own, without NODE_OPTIONS or the trial variable, is in the lane too', () => {
  const trial = trialFolder();
  const child = `console.log(require(${JSON.stringify(CORE)}).lane)`;
  const seen = json(inLane(script([
    "const cp = require('node:child_process');",
    "const own = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot || '' };",
    "const without = { ...process.env }; delete without.NODE_OPTIONS;",
    `const a = cp.execFileSync(process.execPath, ['-e', ${JSON.stringify(child)}], { encoding: 'utf8', env: own });`,
    `const b = cp.spawnSync(process.execPath, ['-e', ${JSON.stringify(child)}], { encoding: 'utf8', env: without }).stdout;`,
    // util.promisify(execFile) answers { stdout, stderr }, as it does without the lane.
    `require('node:util').promisify(cp.execFile)(process.execPath, ['-e', ${JSON.stringify(child)}], { encoding: 'utf8', env: own }).then(({ stdout: c }) =>`,
    "console.log(JSON.stringify({ own: a.trim(), without: b.trim(), promised: c.trim(), untouched: !('NODE_OPTIONS' in own) && !('NODE_OPTIONS' in without) })));",
  ]), trial));
  assert.deepEqual(seen, { own: 'trial core', without: 'trial core', promised: 'trial core', untouched: true });
});

// A test that copies the plugin (the route oracle's kit runs a copy) loads the copy's vendored files. A copy that is today's
// bundle byte for byte is the bundle a swap would have replaced, so it is served from the trial folder; a file a test changed
// on purpose (a planted bundle) is not today's, and keeps its own bytes.
test('in a copy of the plugin, a vendored file that is today\'s bundle is served from the trial folder, and a changed one is not', () => {
  const trial = trialFolder();
  const vendor = path.join(makeTempDir('trial-lane-copy-'), 'plugins', 'model-apps', 'scripts', 'vendor');
  fs.mkdirSync(vendor, { recursive: true });
  fs.copyFileSync(CORE, path.join(vendor, 'cds-maker-sdk.v2.core.cjs'));
  fs.writeFileSync(path.join(vendor, 'cds-maker-sdk.v2.node.cjs'), "module.exports = { lane: 'planted adapters' };\n");
  const seen = json(inLane(script([
    "const fs = require('node:fs');",
    `const core = require(${JSON.stringify(path.join(vendor, 'cds-maker-sdk.v2.core.cjs'))});`,
    `const node = require(${JSON.stringify(path.join(vendor, 'cds-maker-sdk.v2.node.cjs'))});`,
    `const text = fs.readFileSync(${JSON.stringify(path.join(vendor, 'cds-maker-sdk.v2.core.cjs'))}, 'utf8');`,
    "console.log(JSON.stringify({ core: core.lane, node: node.lane, text: text.includes('trial core') }));",
  ]), trial));
  assert.deepEqual(seen, { core: 'trial core', node: 'planted adapters', text: true });
});

test('the lane\'s documented command runs a test file on the trial bundle', () => {
  const trial = trialFolder();
  const dir = makeTempDir('trial-lane-test-');
  const file = path.join(dir, 'lane.test.js');
  fs.writeFileSync(file, [
    "const test = require('node:test'); const assert = require('node:assert/strict');",
    `test('runs on the trial bundle', () => { assert.equal(require(${JSON.stringify(NODE)}).coreLane, 'trial core'); });`,
  ].join('\n'));
  const run = inLane(['--test', file], trial);
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  assert.match(run.stdout, /pass 1/);
});

test('the lane refuses to start without a usable trial folder, so it never measures today\'s bundle by mistake', () => {
  const unset = inLane(script(['1']));
  assert.notEqual(unset.status, 0);
  assert.match(unset.stderr, /MODEL_APPS_TRIAL_SDK_VENDOR is not set/);

  const missing = trialFolder({ node: false });
  const half = inLane(script(['1']), missing);
  assert.notEqual(half.status, 0);
  assert.ok(half.stderr.includes(path.join(missing, 'cds-maker-sdk.v2.node.cjs')), half.stderr);

  // A folder inside the repository is refused, today's vendor folder included: a trial bundle there could be committed, and the
  // vendor folder itself would make the lane run today's bundle.
  for (const inside of [VENDOR, path.join(REPOSITORY, 'some-trial')]) {
    const run = inLane(script(['1']), inside);
    assert.notEqual(run.status, 0, inside);
    assert.match(run.stderr, /outside the repository/, inside);
  }
});

// The plugin's code — scripts (tests excluded), hooks, the engine and the dev-only vendor build — with comments blanked.
test('no production module can read the trial variable or load the lane: only test code names them', () => {
  const code = [...productionScripts(), ...productionScripts(path.join(SCRIPTS_DIR, '_vendor-build'))];
  assert.ok(code.length > 100, `the scan reads the plugin's code (${code.length} files)`);
  const named = [];
  for (const file of code) {
    const text = withoutComments(fs.readFileSync(file, 'utf8'));
    for (const word of ['TRIAL_SDK_VENDOR', 'trial-bundle-preload']) if (text.includes(word)) named.push(`${path.relative(PLUGIN, file)}: ${word}`);
  }
  assert.deepEqual(named, []);
});
