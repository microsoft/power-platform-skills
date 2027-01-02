'use strict'; // @test area=support layer=entry kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
const { PLUGIN_ROOT, TESTS_ROOT, REPO_ROOT: MODEL_APPS_REPO_ROOT } = require('../helpers/plugin-root.js');
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const { pluginTestFiles, pluginStatus, statusAdded, sdkTestSpec, summarize, runPluginSuite, reportStrayFolders, withTempDir } = require('../../run-tests.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { shardOption, filesOfShard, partsOf, weightsOf, checkedRecord } = require('../helpers/test-shard.js');
const { DRIFT, recordDrift, readLog, serialize } = require('../helpers/test-durations-refresh.js');
const { reportAzCalls, installAzGuard, withCmdInPathext, assertNoPathDelimiter, assertResolves, guardedEnv, shimFor, assertQuotable } = require('../helpers/az-guard.js');
const { callSuiteRunner } = require('../helpers/nested-test-run.js');
const { performance } = require('node:perf_hooks');
const { measureMs, scalingTimes } = require('../helpers/scaling-times.js');

test('a scaling check repeats only a failing first pair and keeps both minima', () => {
  const sizes = [];
  const timings = (small, large) => scalingTimes(
    () => { sizes.push('small'); return small.shift(); },
    () => { sizes.push('large'); return large.shift(); },
    { maxRatio: 12, maxLarge: 8000 },
  );
  assert.deepStrictEqual(timings([67], [268]), { tSmall: 67, tLarge: 268, ratio: 4 });
  assert.deepStrictEqual(sizes.splice(0), ['small', 'large']);

  assert.deepStrictEqual(timings([67, 46, 40, 43, 42], [921, 190, 180, 161, 160]), { tSmall: 40, tLarge: 160, ratio: 4 });
  assert.deepStrictEqual(sizes, ['small', 'large', 'large', 'small', 'small', 'large', 'large', 'small', 'small', 'large']);
});

test('repeating a scaling check still rejects a quadratic scan', () => {
  // Count real work rather than timing the deliberately slow control on a shared runner.
  const comparisons = (size) => {
    const values = Array.from({ length: size }, (_, index) => index);
    let steps = 0;
    for (const value of values) for (const other of values) {
      if (value >= other) steps += 1;
    }
    return steps;
  };
  const { ratio } = scalingTimes(() => comparisons(64), () => comparisons(256), { maxRatio: 12 });
  assert.ok(ratio > 15, `4x the input took ${ratio.toFixed(1)}x the work`);
  assert.throws(() => assert.ok(ratio < 12), { code: 'ERR_ASSERTION' });
});

test('a scaling check leaves out what a busy machine or garbage collection adds, on either side, and still rejects a quadratic reader on a busy one', (t) => {
  // Each sample as [wall, CPU] in milliseconds, told by the two clocks measureMs reads.
  let [wall, cpu] = [0, 0];
  t.mock.method(performance, 'now', () => wall);
  t.mock.method(process, 'cpuUsage', (from) => ({ user: (cpu * 1000) - (from ? from.user : 0), system: 0 }));
  const sampled = (samples) => () => measureMs(() => { const [w, c] = samples.length > 1 ? samples.shift() : samples[0]; wall += w; cpu += c; });
  const ratio = (small, large) => scalingTimes(sampled(small), sampled(large), { maxRatio: 12, minSmall: 5, maxLarge: 8000 }).ratio;
  const linear = {
    'the short sample fits a gap of the load, the long one never does (as in CI)': [[[700, 170], [166, 166]], [[2094, 664]]],
    'both are slowed alike': [[[700, 166]], [[2700, 664]]],
    'collector threads push the CPU time of the long one above its wall time': [[[166, 170]], [[664, 2200]]],
  };
  for (const [what, sides] of Object.entries(linear)) assert.ok(ratio(...sides) < 6, what);
  const quadratic = {
    'on an idle machine': [[[166, 166]], [[2656, 2656]]],
    'the short sample is slowed more than the long one': [[[1000, 166]], [[7900, 2656]]],
    'the first pair is slowed so that it would pass': [[[1000, 166], [166, 166]], [[2700, 2656]]],
    'the first short sample also pays for its own first run': [[[230, 230], [166, 166]], [[2656, 2656]]],
    'collector threads on the short one': [[[166, 500]], [[2656, 2656]]],
  };
  for (const [what, sides] of Object.entries(quadratic)) assert.ok(ratio(...sides) > 12, what);
});

// The suite runs below are nested test runs: each is called in a process of its own, under a time limit, ended with its whole process tree and started once
// more when it times out (helpers/nested-test-run.js says why). Its output is kept for that report rather than shown. A killed run cannot remove what it made in
// `tempParent`, which these tests make empty for the run and check is empty after it, so that is emptied before the second start.
function emptyFolder(dir) {
  for (const entry of fs.readdirSync(dir)) fs.rmSync(path.join(dir, entry), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

function suite(t, files, options) {
  return callSuiteRunner(t, path.join(SORTED_TESTS_DIR, '..', 'run-tests.js'), 'runPluginSuite', [files, { ...options, stdio: 'inherit' }], { beforeRetry: () => emptyFolder(options.tempParent) });
}

function guardedSuite(t, parent, files, options) {
  return callSuiteRunner(t, path.join(SORTED_TESTS_DIR, 'helpers', 'az-guard.js'), 'runGuardedTestSuite', [parent, files, { ...options, stdio: 'inherit' }], { beforeRetry: () => emptyFolder(parent) });
}

test('pluginTestFiles discovers every *.test.js as a scripts/tests path, sorted', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runtests-'));
  fs.writeFileSync(path.join(dir, 'b.test.js'), '');
  fs.writeFileSync(path.join(dir, 'a.test.js'), '');
  fs.writeFileSync(path.join(dir, 'notatest.js'), '');
  const files = pluginTestFiles(dir);
  assert.deepStrictEqual(files, [path.join('scripts', 'tests', 'a.test.js'), path.join('scripts', 'tests', 'b.test.js')]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('pluginTestFiles covers the real tests directory (all 18+ suites)', () => {
  const files = pluginTestFiles(path.join(SORTED_TESTS_DIR));
  assert.ok(files.length >= 18, `expected the full suite, got ${files.length}`);
  assert.ok(files.every((f) => f.endsWith('.test.js')));
});

// Discovery used to be a FLAT readdir, so a test file in `scripts/tests/<subdir>/` was committed,
// reviewed, reported green — and never executed. Nothing downstream notices, because the runner
// reports success over the files it did find. Every suite happens to be top-level today, which is
// exactly why this needs a test rather than an observation.
test('pluginTestFiles descends into subdirectories (a nested suite must not be silently skipped)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runtests-nested-'));
  fs.mkdirSync(path.join(dir, 'sub', 'deeper'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'top.test.js'), '');
  fs.writeFileSync(path.join(dir, 'sub', 'mid.test.js'), '');
  fs.writeFileSync(path.join(dir, 'sub', 'deeper', 'low.test.js'), '');
  fs.writeFileSync(path.join(dir, 'sub', 'fixture.js'), '');       // not a test
  fs.mkdirSync(path.join(dir, 'helpers'));
  fs.writeFileSync(path.join(dir, 'helpers', 'mock.js'), '');      // helpers hold fixtures, not tests
  const files = pluginTestFiles(dir);
  assert.deepStrictEqual(files, [
    path.join('scripts', 'tests', 'sub', 'deeper', 'low.test.js'),
    path.join('scripts', 'tests', 'sub', 'mid.test.js'),
    path.join('scripts', 'tests', 'top.test.js'),
  ]);
  fs.rmSync(dir, { recursive: true, force: true });
});

// CI runs the suite in parts (run-tests.js --shard, helpers/test-shard.js), one job each. The parts of one total must together run
// every file exactly once: a file dealt to no part, or to two, would be dropped or run twice without any job noticing.
// The parts are also the same on every system and every run, so the jobs of one run split one list: the real suite is listed with
// Windows separators on Windows, and the deal names a file with forward slashes.
const realSuite = () => [...pluginTestFiles(path.join(SORTED_TESTS_DIR)), ...pluginTestFiles(path.join(SORTED_TESTS_DIR, '..', '..', 'engine', 'tests'), path.join('engine', 'tests'))];
test('the parts of one total share no file and together hold every file of the real suite, each heaviest first, the same on every system', () => {
  const files = realSuite();
  for (const total of new Set([1, 2, 3, 4, 5, 7, DRIFT.parts])) {
    const parts = Array.from({ length: total }, (_, at) => filesOfShard(files, { index: at + 1, total }));
    assert.ok(parts.every((part) => part.length > 0), `every part of ${total} has files`);
    assert.strictEqual(parts.flat().length, files.length, `the parts of ${total} hold as many files as the suite`);
    assert.deepStrictEqual([...parts.flat()].sort(), [...files].sort(), `and the same files (${total})`);
    for (const part of parts) {
      const weights = weightsOf(part);
      assert.ok(weights.every((weight, at) => at === 0 || weights[at - 1] >= weight), `a part of ${total} starts its heaviest files first`);
    }
    assert.deepStrictEqual(partsOf(files, total), parts, `dealt again, the same parts (${total})`);
    assert.deepStrictEqual(partsOf([...files].reverse(), total), parts, `listed in another order, the same parts (${total})`);
    const posix = partsOf(files.map((file) => file.replace(/\\/g, '/')), total);
    assert.deepStrictEqual(posix, parts.map((part) => part.map((file) => file.replace(/\\/g, '/'))), `listed with forward slashes, the same parts (${total})`);
  }
  assert.strictEqual(filesOfShard(files, null), files, 'no part asked for: the whole suite');
});

// Dealt round-robin, one CI part took 17 to 23 minutes of a 30-minute job while another took 5 to 11: a few files take minutes each.
test('files are dealt heaviest first to the lightest part, a file the record does not name weighs its median, and equal weights deal round-robin', () => {
  const seconds = { 'scripts/tests/a.test.js': 10, 'scripts/tests/b.test.js': 4, 'scripts/tests/c.test.js': 3, 'scripts/tests/d.test.js': 2, 'scripts/tests/e.test.js': 1 };
  const files = Object.keys(seconds);
  assert.deepStrictEqual(partsOf(files, 2, seconds), [['scripts/tests/a.test.js'], ['scripts/tests/b.test.js', 'scripts/tests/c.test.js', 'scripts/tests/d.test.js', 'scripts/tests/e.test.js']]);
  assert.deepStrictEqual(partsOf([...files].reverse(), 2, seconds), partsOf(files, 2, seconds), 'a part lists its files heaviest first, however the suite lists them');
  assert.deepStrictEqual(filesOfShard(files, { index: 2, total: 3 }, seconds), ['scripts/tests/b.test.js', 'scripts/tests/e.test.js']);
  assert.deepStrictEqual(weightsOf(['scripts\\tests\\b.test.js', 'scripts/tests/new.test.js'], seconds), [4, 3], 'recorded, and a new file at the median');
  assert.deepStrictEqual(partsOf(['a', 'b', 'c', 'd', 'e'], 2, {}), [['a', 'c', 'e'], ['b', 'd']]);
});

// The record weighs every file of every CI part, and the launcher loads it before it deals a part, so a record that is not seconds
// per test file stops every part before any test starts. Unchecked, a string concatenated into a part's load, and NaN or a negative
// sent every file to the first part and left the others empty: a part that runs nothing passes.
const BAD_RECORDS = [
  [{}, /"seconds" is undefined/],
  [{ seconds: {} }, /"seconds" names no test file/],
  [{ seconds: [] }, /"seconds" is an array/],
  [{ seconds: 'bad' }, /"seconds" is a string/],
  [[], /the record is an array/],
  [{ seconds: { 'scripts/tests/a.test.js': 1, 'scripts/tests/b.test.js': '10' } }, /"scripts\/tests\/b\.test\.js": "10" is not a number of seconds/],
  [{ seconds: { 'scripts/tests/a.test.js': Number.NaN } }, /"scripts\/tests\/a\.test\.js": NaN is not a number of seconds/],
  [{ seconds: { 'scripts/tests/a.test.js': -5 } }, /"scripts\/tests\/a\.test\.js": -5 is not a number of seconds/],
  [{ seconds: { 'scripts/tests/a.test.js': Infinity } }, /"scripts\/tests\/a\.test\.js": Infinity is not a number of seconds/],
  [{ seconds: { 'scripts\\tests\\a.test.js': 1 } }, /"scripts\\\\tests\\\\a\.test\.js" is not a test file named with forward slashes/],
];
test('a durations record that is not seconds per test file is refused, naming the file and its first bad entry; so is a bad weight given to a deal', () => {
  for (const [record, message] of BAD_RECORDS) {
    assert.throws(() => checkedRecord(record, 'the-record.json'), (error) => /^the-record\.json: /.test(error.message) && message.test(error.message), JSON.stringify(record));
  }
  assert.strictEqual(checkedRecord({ seconds: { 'scripts/tests/a.test.js': 0 } }, 'zero.json').seconds['scripts/tests/a.test.js'], 0, 'a file of no measurable time weighs 0');
  const files = ['scripts/tests/a.test.js', 'scripts/tests/b.test.js', 'scripts/tests/c.test.js'];
  for (const weight of [Number.NaN, -5, '10']) {
    const seconds = { 'scripts/tests/a.test.js': weight, 'scripts/tests/b.test.js': 1 };
    assert.throws(() => partsOf(files, 2, seconds), /is not a number of seconds/, `a deal weighed with ${weight}`);
    assert.throws(() => filesOfShard(files, { index: 2, total: 2 }, seconds), /is not a number of seconds/, `a part weighed with ${weight}`);
  }
});

test('with at least as many files as parts no part is ever empty, whatever the weights', () => {
  const names = Array.from({ length: 7 }, (_, at) => `scripts/tests/f${at}.test.js`);
  for (const weights of [[0, 0, 0, 0, 0, 0, 0], [1000, 0, 0, 0, 0, 0, 0], [5, 5, 5, 0, 0, 0, 0], [1, 2, 3, 4, 5, 6, 7]]) {
    const seconds = Object.fromEntries(names.map((name, at) => [name, weights[at]]));
    for (let total = 1; total <= names.length; total += 1) {
      assert.ok(partsOf(names, total, seconds).every((part) => part.length > 0), `${total} parts of ${weights.join(',')}`);
    }
  }
});

// Spawned with the committed record swapped for a bad one (a preload puts it in the require cache), with a part past the total: a
// launcher that did not check the record would stop at that usage error instead, and would never run a test either way.
test('the launcher stops on a bad durations record, naming the file and the entry, before any test starts', () => {
  const dir = makeTempDir('bad-durations-');
  const preload = path.join(dir, 'bad-record.js');
  const recordPath = path.join(SORTED_TESTS_DIR, 'helpers', 'test-durations.json');
  fs.writeFileSync(preload, [
    "const Module = require('node:module');",
    `const file = ${JSON.stringify(recordPath)};`,
    'const record = new Module(file); record.filename = file; record.loaded = true;',
    'record.exports = JSON.parse(process.env.BAD_DURATIONS_RECORD);',
    'require.cache[file] = record;',
  ].join('\n'));
  for (const record of [{ seconds: { 'scripts/tests/support/run-tests.test.js': -5 } }, { seconds: {} }]) {
    const run = spawnSync(process.execPath, ['-r', preload, path.join(SORTED_TESTS_DIR, '..', 'run-tests.js'), '--shard=5/4'], {
      cwd: path.join(PLUGIN_ROOT), encoding: 'utf8', timeout: 60000, env: { ...process.env, BAD_DURATIONS_RECORD: JSON.stringify(record) },
    });
    assert.notStrictEqual(run.status, 0, `exit code for ${JSON.stringify(record)}`);
    assert.match(run.stderr, /scripts\/tests\/helpers\/test-durations\.json: ("scripts\/tests\/support\/run-tests\.test\.js": -5|"seconds" names no test file)/);
    assert.doesNotMatch(run.stdout, /=== plugin node:test/, 'no test started');
  }
});

// The record is refreshed by hand (helpers/test-durations-refresh.js), so these checks say when it is due. A greedy deal over a
// thousand files balances the RECORDED weights whatever they are, so the checks look at what the record cannot see or what the
// deal cannot fix: files it does not name, names it holds of files that are gone, one file too slow for any part, and the slowest
// part's predicted minutes on the slowest system.
test('the durations record is fresh: it names the suite, holds few gone files, no file is too slow for a part, and the slowest part fits its job', () => {
  const record = require('../helpers/test-durations.json');
  const keys = Object.keys(record.seconds);
  assert.deepStrictEqual(keys, [...keys].sort(), 'the record is sorted by file');
  assert.deepStrictEqual(recordDrift(realSuite(), record.seconds), []);
});

test('each freshness check of the durations record can fail, and says what to do', () => {
  const names = Array.from({ length: 200 }, (_, at) => `scripts/tests/f${String(at).padStart(3, '0')}.test.js`);
  const seconds = Object.fromEntries(names.map((name) => [name, 2]));
  assert.deepStrictEqual(recordDrift(names, seconds), []);
  const renamed = names.map((name, at) => (at < 20 ? name.replace('/f', '/g') : name));
  assert.match(recordDrift(renamed, seconds).join('\n'), /20 of 200 test files \(10%\) have no recorded duration, over 5%: refresh/);
  assert.match(recordDrift(renamed, seconds).join('\n'), /names 20 files that are gone \(10%\).*refresh/);
  assert.match(recordDrift(names, { ...seconds, 'scripts/tests/f007.test.js': 600 }).join('\n'), /scripts\/tests\/f007\.test\.js takes about 17\.3 minutes on the slowest system/);
  const slow = Object.fromEntries(names.map((name) => [name, 90]));
  assert.deepStrictEqual(recordDrift(names, slow), [
    'the slowest of 8 parts is predicted at 23.4 minutes on the slowest system, over 20: run the suite in more parts (the workflow\'s matrix and --shard together) or make its slowest files faster',
  ]);
});

test('the refresh reads a job log\'s top-level test times into seconds per file, and leaves out a log cut short', () => {
  const titles = { 'a one': ['scripts/tests/a.test.js'], 'a two': ['scripts/tests/a.test.js'], shared: ['scripts/tests/a.test.js', 'scripts/tests/b.test.js'], 'b one': ['scripts/tests/b.test.js'] };
  const titlesOf = (name) => titles[name] || [];
  const stamp = '2026-01-30T10:02:44.0000000Z ';
  const log = ['Complete job name: test-model-apps-scripts (windows-latest, node 20, part 3 of 4)', '=== plugin node:test (2 files, part 3 of 4) ===',
    '✔ a one (1.5s)', '▶ a suite', '  ✔ a subtest (900ms)', '✔ built at run time 7 (500ms)', '✔ shared (250ms)', '✔ a two (250ms)',
    '﹣ b one (2000ms) # SKIP', '✔ shared (1000ms)', 'ℹ duration_ms 6000'].map((line) => stamp + line).join('\r\n');
  assert.deepStrictEqual(readLog(log, titlesOf), {
    cell: 'test-model-apps-scripts (windows-latest, node 20)',
    perFile: { 'scripts/tests/a.test.js': 2.5 * 1000, 'scripts/tests/b.test.js': 3 * 1000 },
    unknownMs: 0,
  });
  assert.match(readLog(log.split('\r\n').slice(0, -1).join('\n'), titlesOf).error, /has no end/);
  assert.strictEqual(readLog('✔ a one (2ms)', titlesOf).error, 'it has no "=== plugin node:test" section');
  assert.strictEqual(serialize({ seconds: { a: 1 } }), '{\n  "seconds": {\n    "a": 1\n  }\n}\n');
});

// The record and the test files are the suite's (TESTS_ROOT), not the plugin's: the refresh read both under plugins/model-apps, where
// neither is since the suite moved out of the plugin, so a refresh and a --check stopped with ENOENT before reading any log.
test('the refresh reads the record and each test file\'s titles from the suite, where they are', () => {
  const { rebuild } = require('../helpers/test-durations-refresh.js');
  const log = ['=== plugin node:test (1 files) ===', '✔ the refresh reads the record and each test file\'s titles from the suite, where they are (2000ms)', 'ℹ duration_ms 2000'].join('\n');
  assert.deepStrictEqual(rebuild(['scripts/tests/support/run-tests.test.js'], [{ name: 'local.log', text: log }], {}).record.seconds, { 'scripts/tests/support/run-tests.test.js': 2 });
  const check = spawnSync(process.execPath, [path.join(SORTED_TESTS_DIR, 'helpers', 'test-durations-refresh.js'), '--check'], { cwd: TESTS_ROOT, encoding: 'utf8', timeout: 60000 });
  assert.ifError(check.error);
  assert.deepStrictEqual([check.status, check.stderr], [0, ''], check.stdout);
  const lines = check.stdout.trimEnd().split('\n');
  const timings = /^predicted minutes of each of (\d+) parts on the slowest system: (.+)$/.exec(lines[0]);
  assert.ok(timings, check.stdout);
  assert.equal(Number(timings[1]), DRIFT.parts);
  assert.equal(timings[2].split(' / ').length, DRIFT.parts);
  assert.deepStrictEqual(lines.slice(1), ['the record is fresh']);
});

test('--shard takes one <index>/<total> with the index from 1 to the total, and anything else that names it is a usage error', () => {
  assert.deepStrictEqual(shardOption([]), { shard: null });
  assert.deepStrictEqual(shardOption(['--with-sdk', 'sdk']), { shard: null });
  assert.deepStrictEqual(shardOption(['--shard=1/4']), { shard: { index: 1, total: 4 } });
  assert.deepStrictEqual(shardOption(['--with-sdk', 'sdk', '--shard=4/4']), { shard: { index: 4, total: 4 } });
  const malformed = [['--shard'], ['--shard', '1/4'], ['--shard=0/4'], ['--shard=5/4'], ['--shard=1/0'], ['--shard=01/4'], ['--shard=1'],
    ['--shard=a/b'], ['--shard=-1/4'], ['--shard=1/4 '], ['--shard=1/4', '--shard=2/4']];
  for (const args of malformed) {
    assert.deepStrictEqual(shardOption(args), { error: 'Usage: node scripts/run-tests.js [--shard=<index>/<total>] [--with-sdk <sdk-repo-path>]' }, args.join(' '));
  }
});

// A malformed part must stop the run before the suite starts: run as a whole suite, or as no files, a job would pass or fail on the wrong files.
// The bare `--with-sdk` is a usage error of its own, checked after this one: a runner that did not read --shard stops there (with the
// other usage line) instead of running the whole suite inside this test.
test('run-tests.js refuses a part past the total with the usage line and exit code 2, before anything else, and runs no test', () => {
  const result = require('node:child_process').spawnSync(process.execPath, [path.join(SORTED_TESTS_DIR, '..', 'run-tests.js'), '--shard=5/4', '--with-sdk'], { encoding: 'utf8', timeout: 60000 });
  assert.ifError(result.error);
  assert.deepStrictEqual([result.status, result.stdout, result.stderr], [2, '', 'Usage: node scripts/run-tests.js [--shard=<index>/<total>] [--with-sdk <sdk-repo-path>]\n']);
});

// Every file under `dir` with a hash of its bytes, by its path relative to `dir` ('/'), and each folder as '<rel>/'.
function inventory(dir) {
  const out = {};
  const walk = (abs, rel) => {
    for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      const child = path.join(abs, entry.name);
      if (entry.isDirectory()) { out[`${childRel}/`] = 'dir'; walk(child, childRel); } else {
        out[childRel] = require('node:crypto').createHash('sha256').update(fs.readFileSync(child)).digest('hex');
      }
    }
  };
  walk(dir, '');
  return out;
}

// The runner's other offline outcome (it was a CLI golden while the runner was one of the plugin's entry scripts, and the golden
// also held that the refusal leaves the files as they were). Run in a folder of its own, with the OS temp folder and the plugin's
// config folder pointed into it, so everything it could write is inventoried, and git says the suite and the plugin are unchanged.
test('run-tests.js refuses a bare --with-sdk with its usage line and exit code 2, runs no test, and creates, changes or removes no file', () => {
  const box = makeTempDir('runtests-refusal-');
  for (const name of ['cwd', 'tmp', 'config']) fs.mkdirSync(path.join(box, name));
  fs.writeFileSync(path.join(box, 'cwd', 'kept.txt'), 'a file the refusal must leave as it is\n');
  const { TESTS_ROOT } = require('../helpers/plugin-root.js');
  const before = { box: inventory(box), plugin: pluginStatus(PLUGIN_ROOT), suite: pluginStatus(TESTS_ROOT) };
  const env = { ...process.env, TMPDIR: path.join(box, 'tmp'), TEMP: path.join(box, 'tmp'), TMP: path.join(box, 'tmp'), POWER_PLATFORM_SKILLS_CONFIG_DIR: path.join(box, 'config') };
  const result = spawnSync(process.execPath, [path.join(SORTED_TESTS_DIR, '..', 'run-tests.js'), '--with-sdk'], { cwd: path.join(box, 'cwd'), env, encoding: 'utf8', timeout: 60000 });
  assert.ifError(result.error);
  assert.deepStrictEqual([result.status, result.stdout, result.stderr], [2, '', 'Usage: node scripts/run-tests.js [--with-sdk <sdk-repo-path>]\n']);
  assert.deepStrictEqual({ box: inventory(box), plugin: pluginStatus(PLUGIN_ROOT), suite: pluginStatus(TESTS_ROOT) }, before);
  assert.ok(Object.keys(before.box).includes('cwd/kept.txt'), 'the inventory reads the folder the runner ran in');
});

// The runner's exported names, pinned here now that it is the suite's and not one of the plugin's entry scripts (whose export
// shapes the plugin's own record pins): a name dropped or renamed fails here, not in whichever test or helper loads it.
test('run-tests.js exports exactly the names its tests and helpers load', () => {
  assert.deepStrictEqual(Object.keys(require('../../run-tests.js')).sort(), [
    'main', 'pluginStatus', 'pluginTestFiles', 'reportStrayFolders', 'runPluginSuite', 'sdkTestSpec', 'statusAdded', 'suiteTestFiles', 'summarize',
    'withTempDir',
  ]);
});

test('sdkTestSpec resolves the package dir and reports presence', () => {
  const spec = sdkTestSpec('D:/nope', 'D:/also-nope');
  assert.ok(spec.pkgDir.endsWith(path.join('packages', 'cds-maker-sdk')));
  assert.strictEqual(spec.pkgExists, false);
  assert.strictEqual(spec.node20Exists, false);
});

test('summarize reports a skipped suite as SKIP and keeps the run green', () => {
  const { lines, exitCode } = summarize([
    { name: 'plugin node:test', ok: true },
    { name: 'cds-maker-sdk Jest', ok: true, skipped: 'no Node 20 (set NODE20_BIN)' },
  ]);
  assert.strictEqual(exitCode, 0, 'a missing SDK prerequisite must not fail the run');
  assert.ok(lines.some((l) => /SKIP\s+cds-maker-sdk Jest \(no Node 20 \(set NODE20_BIN\)\)/.test(l)));
  assert.ok(lines.some((l) => /PASS\s+plugin node:test/.test(l)));
});

test('summarize fails the run when any non-skipped suite failed', () => {
  const { lines, exitCode } = summarize([
    { name: 'plugin node:test', ok: false },
    { name: 'cds-maker-sdk Jest', ok: true },
  ]);
  assert.strictEqual(exitCode, 1);
  assert.ok(lines.some((l) => /FAIL\s+plugin node:test/.test(l)));
});

// --- Nothing left behind ----------------------------------------------------------------------
// The suite runs in a temporary folder of its own, and the run fails when a test leaves anything in it. A full run
// used to leave about 260 folders in the developer's temp folder; these tests hold the check to catching a leak, to
// passing a clean run, and to never leaving its own folder behind.
test('runPluginSuite runs the suite in a temporary folder of its own, names what a test left there, and removes it', async (t) => {
  const root = makeTempDir('runtests-guard-');
  const work = path.join(root, 'work');
  const parent = path.join(root, 'temp');
  fs.mkdirSync(work);
  fs.mkdirSync(parent);
  fs.writeFileSync(path.join(work, 'clean.test.js'), "const test = require('node:test');\ntest('makes nothing', () => {});\n");
  fs.writeFileSync(path.join(work, 'leaky.test.js'), [
    "const test = require('node:test');",
    "const fs = require('node:fs');",
    "const os = require('node:os');",
    "const path = require('node:path');",
    "test('leaves a folder behind', () => { fs.mkdtempSync(path.join(os.tmpdir(), 'leaked-')); });",
    '',
  ].join('\n'));

  assert.deepStrictEqual(await suite(t, ['clean.test.js'], { cwd: work, tempParent: parent }), { status: 0, left: [], made: [], kept: [], azCalls: [] });
  const leaky = await suite(t, ['leaky.test.js'], { cwd: work, tempParent: parent });
  assert.strictEqual(leaky.status, 0, 'the leaking test itself passes: only the check catches it');
  assert.strictEqual(leaky.left.length, 1, leaky.left.join(', '));
  assert.match(leaky.left[0], /^leaked-/);
  assert.deepStrictEqual(fs.readdirSync(parent), [], "the suite's temporary folder is removed either way");
});

// A build's workspace is `<app folder>/.maker-workspace` unless it is given another, so a test that handed a build `process.cwd()` as its app folder — the suite runs in the plugin's own folder — made
// `plugins/model-apps/.maker-workspace` and left it behind, empty. The run names such a folder and fails, and it removes the folder when it is empty: a leftover is not a leak the next run can see, since it
// would find the folder already there and take it for one that was always there.
test('runPluginSuite names a .maker-workspace the suite made in its working folder and removes it when it is empty — and leaves alone one that was there before the run', async (t) => {
  const root = makeTempDir('runtests-cwd-');
  const work = path.join(root, 'work');
  const parent = path.join(root, 'temp');
  fs.mkdirSync(work);
  fs.mkdirSync(parent);
  fs.writeFileSync(path.join(work, 'clean.test.js'), "const test = require('node:test');\ntest('makes nothing', () => {});\n");
  fs.writeFileSync(path.join(work, 'stray.test.js'), [
    "const test = require('node:test');",
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    "test('makes the workspace a build opens when it is given no other', () => { fs.mkdirSync(path.join(process.cwd(), '.maker-workspace')); });",
    '',
  ].join('\n'));
  const run = (file) => suite(t, [file], { cwd: work, tempParent: parent });

  const stray = await run('stray.test.js');
  assert.strictEqual(stray.status, 0, 'the test itself passes: only the check catches it');
  assert.deepStrictEqual(stray.made, [path.join(work, '.maker-workspace')], 'the folder is named, by its path');
  assert.deepStrictEqual(stray.left, [], 'it is not in the temporary folder');
  assert.deepStrictEqual(stray.kept, [], 'nothing is left in place: it held nothing');
  assert.ok(!fs.existsSync(path.join(work, '.maker-workspace')), 'and it is removed, being empty, so that the next run is not blind to the leak');

  // One that was there before the run is nobody's to answer for, and stays as it is, with what is in it.
  fs.mkdirSync(path.join(work, '.maker-workspace'));
  fs.writeFileSync(path.join(work, '.maker-workspace', 'last-applied.json'), '{}');
  assert.deepStrictEqual(await run('clean.test.js'), { status: 0, left: [], made: [], kept: [], azCalls: [] });
  assert.deepStrictEqual(fs.readdirSync(path.join(work, '.maker-workspace')), ['last-applied.json']);
});

// The suite runs in its own root (evals/model-apps/suite), not in the plugin's folder, so a test that hands a build a path into the product makes the
// workspace there instead: the plugin's folder is watched as well (main passes it as `watch`).
test('runPluginSuite names a .maker-workspace the suite made in a watched folder that is not its working folder', async (t) => {
  const root = makeTempDir('runtests-watch-');
  const work = path.join(root, 'work');
  const product = path.join(root, 'product');
  const parent = path.join(root, 'temp');
  for (const dir of [work, product, parent]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(work, 'stray.test.js'), [
    "const test = require('node:test');",
    "const fs = require('node:fs');",
    `test('makes a workspace in the product folder', () => { fs.mkdirSync(${JSON.stringify(path.join(product, '.maker-workspace'))}); });`,
    '',
  ].join('\n'));
  const stray = await suite(t, ['stray.test.js'], { cwd: work, tempParent: parent, watch: [product] });
  assert.strictEqual(stray.status, 0);
  assert.deepStrictEqual(stray.made, [path.join(product, '.maker-workspace')], 'the folder made in the watched folder is named');
  assert.ok(!fs.existsSync(path.join(product, '.maker-workspace')), 'and removed, being empty');
});

test('the git status check counts only what a run added under the plugin folder, and says nothing where git cannot', () => {
  assert.deepStrictEqual(statusAdded([' M scripts/a.js'], [' M scripts/a.js', '?? engine/new.json']), ['?? engine/new.json'], 'a developer\'s own edit is not the run\'s');
  assert.deepStrictEqual(statusAdded([], []), []);
  assert.strictEqual(statusAdded(null, []), null, 'git could not say before the run');
  assert.strictEqual(pluginStatus('/p', () => ({ status: 128, stdout: '', stderr: 'fatal: not a git repository' })), null, 'not a checkout');
  assert.strictEqual(pluginStatus('/p', () => ({ error: Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' }) })), null, 'no git');
  let asked;
  const lines = pluginStatus('/p', (name, args, options) => { asked = { name, args, cwd: options.cwd }; return { status: 0, stdout: ' M scripts/a.js\n?? b.js\n' }; });
  assert.deepStrictEqual(lines, [' M scripts/a.js', '?? b.js']);
  assert.deepStrictEqual(asked, { name: 'git', args: ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=all', '--', '.'], cwd: '/p' });
  // On this checkout the plugin folder is a git folder, so the check runs rather than being skipped.
  assert.ok(Array.isArray(pluginStatus(PLUGIN_ROOT)), 'git reports on the plugin folder');
});

// The folder the suite runs in is shared: a build started by hand beside the suite opens its own `.maker-workspace` there, and the run cannot tell that folder from one a test made — all it knows is that the
// folder was not there before the run. So it never takes what it cannot show to be its own: a folder with anything in it is named, and left where it is with everything in it, whoever made it. (It used to remove
// such a folder with all that was in it, which took the baseline and the lock of a build that was still running.)
test('runPluginSuite names a .maker-workspace that holds something and leaves it where it is, with everything in it — a build running beside the suite keeps its workspace', async (t) => {
  const root = makeTempDir('runtests-beside-');
  const work = path.join(root, 'work');
  const parent = path.join(root, 'temp');
  fs.mkdirSync(work);
  fs.mkdirSync(parent);
  const waiting = [
    "const fs = require('node:fs');",
    "const waitFor = (file) => { const until = Date.now() + 60000; while (!fs.existsSync(file)) { if (Date.now() > until) process.exit(2); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10); } };",
  ];
  // The suite's one test makes no workspace: it only waits until the build beside it has made its own, so that the folder appears while the suite runs.
  fs.writeFileSync(path.join(work, 'beside.test.js'), [
    "const test = require('node:test');",
    ...waiting,
    "test('makes no workspace, and lets the build beside it make its own', () => { fs.writeFileSync('suite-started', ''); waitFor('build-wrote'); });",
    '',
  ].join('\n'));
  const build = spawn(process.execPath, ['-e', [
    ...waiting,
    "waitFor('suite-started');",
    "fs.mkdirSync('.maker-workspace/apps', { recursive: true });",
    "fs.writeFileSync('.maker-workspace/last-applied.json', '{\"generation\":123}');",
    "fs.writeFileSync('.maker-workspace/apps/app.json', '{}');",
    "fs.writeFileSync('build-wrote', '');",
    "waitFor('suite-ended');",
  ].join('\n')], { cwd: work, stdio: 'ignore', windowsHide: true });
  const ended = new Promise((resolve) => build.once('exit', resolve));
  try {
    const run = await suite(t, ['beside.test.js'], { cwd: work, tempParent: parent });
    const workspace = path.join(work, '.maker-workspace');
    assert.strictEqual(run.status, 0, 'the test itself passes: only the check catches it');
    assert.deepStrictEqual(run.made, [workspace], 'the folder was not there before the run, so it is named, and the run fails on it');
    assert.strictEqual(build.exitCode, null, 'the build beside the suite is still running');
    assert.strictEqual(fs.readFileSync(path.join(workspace, 'last-applied.json'), 'utf8'), '{"generation":123}', 'its baseline is as it wrote it');
    assert.ok(fs.existsSync(path.join(workspace, 'apps', 'app.json')), 'and what is nested in its folder is there');
    assert.deepStrictEqual(run.kept, [workspace], "the run says it left the folder in place: it is not the run's to remove");
  } finally {
    fs.writeFileSync(path.join(work, 'suite-ended'), '');
    await ended;
  }
});

// A removal that follows a link reaches what the link points at, and a link is no folder that a run could have found empty, so a `.maker-workspace` that is a link — or anything else that is not a plain folder — is
// named, and neither followed nor removed. (A junction on Windows, which needs no privilege to make; a symbolic link elsewhere.)
test('runPluginSuite names a .maker-workspace that is a link or a file and removes neither — what a link points at is never reached', async (t) => {
  const root = makeTempDir('runtests-link-');
  const parent = path.join(root, 'temp');
  const elsewhere = path.join(root, 'elsewhere');
  fs.mkdirSync(parent);
  fs.mkdirSync(elsewhere);
  fs.writeFileSync(path.join(elsewhere, 'last-applied.json'), '{}');
  const kinds = {
    link: `fs.symlinkSync(${JSON.stringify(elsewhere)}, path.join(process.cwd(), '.maker-workspace'), 'junction');`,
    file: "fs.writeFileSync(path.join(process.cwd(), '.maker-workspace'), 'not a folder');",
  };
  for (const [kind, make] of Object.entries(kinds)) {
    const work = path.join(root, `work-${kind}`);
    fs.mkdirSync(work);
    fs.writeFileSync(path.join(work, `${kind}.test.js`), [
      "const test = require('node:test');",
      "const fs = require('node:fs');",
      "const path = require('node:path');",
      `test('makes a ${kind} where the workspace would be', () => { ${make} });`,
      '',
    ].join('\n'));
    const run = await suite(t, [`${kind}.test.js`], { cwd: work, tempParent: parent });
    const workspace = path.join(work, '.maker-workspace');
    assert.strictEqual(run.status, 0, `${kind}: the test itself passes`);
    assert.deepStrictEqual(run.made, [workspace], `${kind}: it is named`);
    assert.deepStrictEqual(run.kept, [workspace], `${kind}: and left in place`);
  }
  assert.ok(fs.lstatSync(path.join(root, 'work-link', '.maker-workspace')).isSymbolicLink(), 'the link is still a link');
  assert.strictEqual(fs.readFileSync(path.join(elsewhere, 'last-applied.json'), 'utf8'), '{}', 'and what it points at was not reached');
  assert.strictEqual(fs.readFileSync(path.join(root, 'work-file', '.maker-workspace'), 'utf8'), 'not a folder', 'the file is as it was');
});

test('the report of what the run made in the plugin folder says which folder it removed and which it left in place, and what to do about the latter', () => {
  assert.strictEqual(reportStrayFolders({ made: [], kept: [] }), '', 'nothing made, nothing said');
  const removed = reportStrayFolders({ made: ['/p/.maker-workspace'], kept: [] });
  assert.match(removed, /^\n1 folder\(s\) made in the suite's or the plugin's folder while the suite ran:\n {2}\/p\/\.maker-workspace {2}\(empty: removed again\)\n/);
  assert.doesNotMatch(removed, /by hand/, 'there is nothing to delete when the run took the folder away');
  assert.match(removed, /never process\.cwd\(\)/, 'and the way to avoid it is said either way');
  const left = reportStrayFolders({ made: ['/a/.maker-workspace', '/b/.maker-workspace'], kept: ['/b/.maker-workspace'] });
  assert.match(left, /\n {2}\/a\/\.maker-workspace {2}\(empty: removed again\)\n/);
  assert.match(left, /\n {2}\/b\/\.maker-workspace {2}\(left in place\)\n/);
  assert.match(left, /another process may have made it/);
  assert.match(left, /Delete it by hand/);
  assert.match(left, /never process\.cwd\(\)/);
});

test('withTempDir points TEMP, TMP and TMPDIR at the folder whatever their spelling, and keeps the rest', () => {
  const env = withTempDir({ Temp: 'C:\\old', tmp: 'C:\\old', TMPDIR: '/old', PATH: 'p', Other: 'x' }, 'D:\\suite');
  assert.deepStrictEqual(env, { PATH: 'p', Other: 'x', TEMP: 'D:\\suite', TMP: 'D:\\suite', TMPDIR: 'D:\\suite' });
});

test('summarize fails the run when the suite left something in its temporary folder', () => {
  const { lines, exitCode } = summarize([
    { name: 'plugin node:test', ok: true },
    { name: 'nothing left in the temporary folder', ok: false },
  ]);
  assert.strictEqual(exitCode, 1);
  assert.ok(lines.some((l) => /FAIL\s+nothing left in the temporary folder/.test(l)));
});

// main() is the gate CI runs, and it is not run here (it runs this whole suite), so its wiring is read from the source:
// the suite goes through runPluginSuite and what it left decides a result of its own.
test('the regression gate runs the plugin suite through runPluginSuite and fails on what it left behind, in its temporary folder and in the plugin\'s own', () => {
  const source = fs.readFileSync(path.join(SORTED_TESTS_DIR, '..', 'run-tests.js'), 'utf8');
  // (runWatchedSuite is runPluginSuite with the watch of port roles around it: tests/helpers/port-roles-watch.js.)
  assert.match(source, /const plugin = runWatchedSuite\(files, \{ cwd: testsRoot, watch: \[pluginRoot\] \}\);/);
  assert.match(source, /const run = runPluginSuite\(files, \{ \.\.\.options, env: roles\.env\(env\) \}\);/);
  assert.match(source, /results\.push\(\{ name: 'no function and no argument position handed to a host that the inventory of port roles does not list', ok: plugin\.unlisted\.length === 0 \}\);/);
  assert.match(source, /const statusBefore = pluginStatus\(pluginRoot\);\r?\n.*\r?\n {2}const changed = statusAdded\(statusBefore, pluginStatus\(pluginRoot\)\);/);
  assert.match(source, /results\.push\(changed \? \{ name: statusCheck, ok: changed\.length === 0 \} :/);
  assert.match(source, /results\.push\(\{ name: 'nothing left in the temporary folder', ok: plugin\.left\.length === 0 \}\);/);
  assert.match(source, /results\.push\(\{ name: 'nothing made in the suite or plugin folder', ok: plugin\.made\.length === 0 \}\);/);
  assert.match(source, /results\.push\(\{ name: 'no call to the stand-in az \(by name, through a shell or the process runner\)', ok: plugin\.azCalls\.length === 0 \}\);/);
});

// A test that drives production code without a fake token reaches host/dataverse-auth.js readAzToken, which runs
// `az account get-access-token` through the plugin's process runner: a real token on a signed-in machine, a failure on a CI
// runner, where az is signed out. Every test process finds the guard's stand-in az first on PATH, so that call is answered
// by the stand-in and recorded whatever the machine — even when the test caught the failure and passed. What the stand-in
// does not see (a PATH rebuilt for a child, a full path, another native executable named az) is said in helpers/az-guard.js.
test('runPluginSuite records a call to az by name through the process runner (the real token path), answered by the stand-in, not the machine\'s Azure CLI', async (t) => {
  const root = makeTempDir('runtests-az-');
  const work = path.join(root, 'work');
  const parent = path.join(root, 'temp');
  fs.mkdirSync(work);
  fs.mkdirSync(parent);
  const auth = JSON.stringify(path.join(PLUGIN_ROOT, 'scripts', 'host', 'dataverse-auth.js'));
  fs.writeFileSync(path.join(work, 'token.test.js'), [
    "const test = require('node:test');",
    "const assert = require('node:assert');",
    `const { getAuthToken } = require(${auth});`,
    "test('asks for a token and swallows the failure', () => {",
    "  let token;",
    "  try { token = getAuthToken('https://contoso.crm.dynamics.com'); } catch { token = null; }",
    "  assert.ok(!token, 'the stand-in az gives no token');",
    '});',
    '',
  ].join('\n'));

  const run = await suite(t, ['token.test.js'], { cwd: work, tempParent: parent });
  assert.strictEqual(run.status, 0, 'the test caught the failure and passed: only the record catches it');
  assert.strictEqual(run.azCalls.length, 1, JSON.stringify(run.azCalls));
  assert.deepStrictEqual(run.azCalls[0].args.slice(0, 2), ['account', 'get-access-token']);
  assert.ok(run.azCalls[0].args.includes('https://contoso.crm.dynamics.com'), JSON.stringify(run.azCalls[0].args));
  assert.deepStrictEqual(fs.readdirSync(parent), [], "the guard's folder is removed with the suite's");
  assert.match(reportAzCalls(run.azCalls), /1 call\(s\) to the stand-in az while the suite ran[\s\S]*az account get-access-token[\s\S]*does not see a test that rebuilds PATH/);
  assert.strictEqual(reportAzCalls([]), '');
});

// cmd.exe looks a bare `az` up with the extensions in PATHEXT: an inherited `.EXE` alone would skip the stand-in's az.cmd and
// reach the next az on PATH. On Linux and macOS the shell finds the stand-in whatever PATHEXT says.
test('a shell lookup of az finds the stand-in even when the inherited PATHEXT has no .CMD', async (t) => {
  const root = makeTempDir('runtests-az-pathext-');
  const work = path.join(root, 'work');
  const parent = path.join(root, 'temp');
  fs.mkdirSync(work);
  fs.mkdirSync(parent);
  fs.writeFileSync(path.join(work, 'shell.test.js'), [
    "const test = require('node:test');",
    "const { execSync } = require('node:child_process');",
    "test('starts az through a shell and swallows the failure', () => {",
    "  try { execSync('az shell-marker', { stdio: 'ignore' }); } catch {}",
    '});',
    '',
  ].join('\n'));

  const run = await guardedSuite(t, parent, ['shell.test.js'], { cwd: work, env: { ...process.env, PATHEXT: '.EXE' } });
  assert.strictEqual(run.status, 0, run.output);
  assert.deepStrictEqual(run.azCalls.map((call) => call.args), [['shell-marker']]);
  assert.deepStrictEqual(fs.readdirSync(parent), []);
});

test('withCmdInPathext puts .CMD first in a Windows PATHEXT that lacks it, whatever its spelling, and leaves every other PATHEXT alone', () => {
  assert.deepStrictEqual(withCmdInPathext({ PATHEXT: '.EXE', X: '1' }, 'win32'), { X: '1', PATHEXT: '.CMD;.EXE' });
  assert.deepStrictEqual(withCmdInPathext({ Pathext: '.COM;.EXE', PATHEXT: '.EXE' }, 'win32'), { PATHEXT: '.CMD;.EXE' });
  for (const env of [{ PATHEXT: '.COM;.EXE;.BAT;.cmd' }, {}, { PATHEXT: '' }]) assert.strictEqual(withCmdInPathext(env, 'win32'), env);
  const posix = { PATHEXT: '.EXE' };
  assert.strictEqual(withCmdInPathext(posix, 'linux'), posix);
});

// PATH is split at `;` on Windows and at `:` elsewhere: a stand-in's folder with that character in its path would be two PATH
// entries, neither holding the stand-in. The run refuses before any test starts, and leaves nothing behind.
test('a stand-in folder whose path has the PATH delimiter is refused before any test starts, and nothing is left behind', () => {
  const root = makeTempDir('runtests-az-delim-');
  const work = path.join(root, 'work');
  const parent = path.join(root, `split${path.delimiter}path`);
  fs.mkdirSync(work);
  fs.mkdirSync(parent);
  const marker = path.join(root, 'ran');
  fs.writeFileSync(path.join(work, 'mark.test.js'), `require('node:test')('runs', () => require('node:fs').writeFileSync(${JSON.stringify(marker)}, ''));\n`);

  assert.throws(() => runPluginSuite(['mark.test.js'], { cwd: work, stdio: 'pipe', tempParent: parent }), /az guard: the stand-in's folder .* splits PATH/);
  assert.ok(!fs.existsSync(marker), 'no test ran');
  assert.deepStrictEqual(fs.readdirSync(parent), []);
});

test('assertNoPathDelimiter refuses `:` on Linux and macOS and `;` on Windows, and only that', () => {
  for (const platform of ['linux', 'darwin']) {
    assert.throws(() => assertNoPathDelimiter('/tmp/split:path/plugin-az-guard-x', platform), /has ":", which splits PATH/);
    assert.strictEqual(assertNoPathDelimiter('/tmp/split;path/plugin-az-guard-x', platform), '/tmp/split;path/plugin-az-guard-x');
  }
  assert.throws(() => assertNoPathDelimiter('C:\\t\\split;path\\plugin-az-guard-x', 'win32'), /has ";", which splits PATH/);
  assert.strictEqual(assertNoPathDelimiter('C:\\t\\plugin-az-guard-x', 'win32'), 'C:\\t\\plugin-az-guard-x');
});

test('guardedEnv shows that the first PATH entry is the stand-in\'s folder holding the stand-in, rather than assuming it', () => {
  const posix = { dir: '/t/g', shim: '/t/g/az' };
  assert.deepStrictEqual(guardedEnv({ PATH: '/usr/bin' }, posix, { platform: 'linux', exists: (p) => p === '/t/g/az' }), { PATH: '/t/g:/usr/bin' });
  assert.throws(() => guardedEnv({ PATH: '/usr/bin' }, posix, { platform: 'linux', exists: () => false }), /az guard: the first PATH entry is "\/t\/g"/);
  assert.throws(() => assertResolves({ PATH: '/usr/bin:/t/g' }, posix, { platform: 'linux', exists: () => true }), /first PATH entry is "\/usr\/bin"/);
  const win = { dir: 'C:\\g', shim: 'C:\\g\\az.cmd' };
  assert.deepStrictEqual(guardedEnv({ Path: 'C:\\w', PATHEXT: '.EXE' }, win, { platform: 'win32', exists: () => true }), { PATH: 'C:\\g;C:\\w', PATHEXT: '.CMD;.EXE' });
});

// The shim cannot quote a `%` (cmd.exe expands it): setup fails before any test starts, and the folder it had made is gone.
test('a stand-in setup that fails removes its folder before it throws', () => {
  const root = makeTempDir('runtests-az-pct-');
  const work = path.join(root, 'work');
  const parent = path.join(root, 'pct%dir');
  fs.mkdirSync(work);
  fs.mkdirSync(parent);
  fs.writeFileSync(path.join(work, 'clean.test.js'), "require('node:test')('makes nothing', () => {});\n");
  assert.throws(() => installAzGuard(parent), /az guard: cannot quote/);
  assert.throws(() => runPluginSuite(['clean.test.js'], { cwd: work, stdio: 'pipe', tempParent: parent }), /az guard: cannot quote/);
  assert.deepStrictEqual(fs.readdirSync(parent), [], 'no plugin-az-guard-* folder, no suite folder');
});

test('the stand-in is a /bin/sh script of mode 0755 that execs node with every argument on Linux and macOS, and a .cmd on Windows', () => {
  const quoted = '"/n" "/f" "/l"';
  for (const platform of ['linux', 'darwin']) assert.deepStrictEqual(shimFor(platform, quoted), { name: 'az', text: '#!/bin/sh\nexec "/n" "/f" "/l" "$@"\n', mode: 0o755 });
  assert.deepStrictEqual(shimFor('win32', quoted), { name: 'az.cmd', text: '@"/n" "/f" "/l" %*\r\n', mode: null });
  assert.throws(() => assertQuotable('/a\\b', 'linux'), /cannot quote/);
  assert.throws(() => assertQuotable('/a$b', 'darwin'), /cannot quote/);
  assert.strictEqual(assertQuotable('C:\\a\\b', 'win32'), 'C:\\a\\b');

  // And what installAzGuard writes on this machine is that text, with that mode where the system has one.
  const guard = installAzGuard(makeTempDir('runtests-az-shim-'));
  try {
    const expected = shimFor(process.platform, [process.execPath, require.resolve('../helpers/az-guard.js'), path.join(guard.dir, 'az-calls.jsonl')].map((p) => `"${p}"`).join(' '));
    assert.strictEqual(guard.shim, path.join(guard.dir, expected.name));
    assert.strictEqual(fs.readFileSync(guard.shim, 'utf8'), expected.text);
    if (process.platform !== 'win32') assert.strictEqual(fs.statSync(guard.shim).mode & 0o777, 0o755);
  } finally {
    guard.remove();
  }
});

// --- CI workflow scoping ---------------------------------------------------------------------
// The plugin's workflow must stay scoped to THIS plugin. A widened path filter would spend CI on
// every unrelated PR, and (worse) make an unrelated plugin's red build look like a model-apps
// failure. This is a text assertion rather than a YAML parse because the repo ships no YAML
// dependency and the properties that matter are all line-level.
const WORKFLOW = path.resolve(MODEL_APPS_REPO_ROOT, '.github', 'workflows', 'model-apps-script-tests.yml');
// The step that runs the suite: the plugin's own test command, for the part of the suite its matrix entry names, of `total`.
const SHARD_TOTAL = "${{ matrix.os == 'windows-latest' && " + DRIFT.parts + " || 4 }}";
const SUITE_RUN = /^ {14}run: node scripts\/run-tests\.js --shard=\$\{\{ matrix\.shard \}\}\/(\$\{\{[^}\n]+\}\})(?: \$\{\{([^}\n]+)\}\})?[ \t]*$/m;
// The lexer-oracle job's step: the same command, for the files that read the oracle paths (tests/helpers/oracle-tests.js).
const ORACLE_RUN = /^ {14}run: node scripts\/run-tests\.js --oracles[ \t]*$/m;
// The one exception: the sources this plugin ships physical copies of. A change to one is NOT
// unrelated — telemetry-lib-copy.test.js fails when a copy drifts from its source, and it should
// fail in the PR that edited the source, not in the next model-apps PR, whose author did not cause it.
const BUNDLED_SHARED_SOURCES = new Set([
  'shared/telemetry/**',
  'shared/skills/**',
  'plugins/power-pages/scripts/lib/telemetry/region/**',
]);
// pcf ships copies of model-apps and shared files, and scripts/validate-plugin-copies.js is the one list of them. A PR that edits
// only pcf's copy must still run this plugin's copy-sync test, so the filter names every copy on that list. The paths are read
// from the list, never written again here: a second list was how six copies came to be checked but not watched.
// The list also holds copy sets between OTHER plugins (a test helper mobile-apps and power-pages share). Those are not
// this plugin's copies: watching them here would run the model-apps suite for a PR that touched neither model-apps nor
// pcf, which is exactly what this test forbids. Only the copies kept under plugins/pcf/ are read.
const PCF_COPY_PREFIX = 'plugins/pcf/';
function pcfCopySyncPaths() {
  const { COPY_SETS, copySetPaths } = require(path.resolve(MODEL_APPS_REPO_ROOT, 'scripts', 'validate-plugin-copies.js'));
  const pcfCopies = COPY_SETS.flatMap((set) => copySetPaths(set).copies).filter((file) => file.startsWith(PCF_COPY_PREFIX));
  return new Set(['scripts/validate-plugin-copies.js', ...pcfCopies]);
}

test('the model-apps CI workflow triggers ONLY on model-apps paths and the shared sources it bundles', () => {
  const wf = fs.readFileSync(WORKFLOW, 'utf8');
  const PCF_COPY_SYNC_PATHS = pcfCopySyncPaths();
  // The comparison with the released version uses the suite's helpers, and a job of this workflow runs its short form.
  const RELEASE_COMPARISON = '.github/release-comparison/**';
  // What a host of the engine builds against is generated from the engine, and tests of the suite hold it to that.
  const HOSTING_PACKAGE = '.github/hosting-package/**';
  assert.ok(PCF_COPY_SYNC_PATHS.size > 30 && [...PCF_COPY_SYNC_PATHS].slice(1).every((file) => file.startsWith(PCF_COPY_PREFIX)), 'the copy list names pcf files');
  // The filter must not name a copy another plugin keeps (see pcfCopySyncPaths): none is allowed below, so one would fail there.
  // The `paths:` block ends at the first non-list line (the blank line before `jobs:`).
  //   paths:
  //       - "plugins/model-apps/**"
  //       # a comment is allowed between entries
  //       - "evals/model-apps/**"
  const block = wf.slice(wf.indexOf('paths:'));
  const globs = [];
  for (const line of block.split('\n').slice(1)) {
    const m = /^\s+-\s+"?([^"\s]+)"?\s*$/.exec(line);
    if (m) { globs.push(m[1]); continue; }
    if (/^\s*#/.test(line) || /^\s*$/.test(line)) continue;
    break; // reached `jobs:` or another key
  }
  assert.ok(globs.length > 0, 'the workflow must declare a paths filter, not run on every PR');
  for (const g of globs) {
    assert.ok(
      g.startsWith('plugins/model-apps/') || g.startsWith('evals/model-apps/') || g.endsWith('model-apps-script-tests.yml')
        || BUNDLED_SHARED_SOURCES.has(g)
        || PCF_COPY_SYNC_PATHS.has(g)
        || g === RELEASE_COMPARISON
        || g === HOSTING_PACKAGE,
      `path filter "${g}" is not scoped to model-apps — this workflow must not run for other plugins`
    );
  }
  // And it must not be scoped so tightly that the plugin's own code stops triggering it.
  assert.ok(globs.some((g) => g.startsWith('plugins/model-apps/')), 'the plugin source must trigger the workflow');
  assert.ok(globs.includes('evals/model-apps/**'), 'the suite (evals/model-apps/suite) must trigger the workflow');
  assert.ok(globs.includes(RELEASE_COMPARISON), 'a change to the comparison must run its short check');
  assert.ok(globs.includes(HOSTING_PACKAGE), 'a change to the schema or the examples must run their tests');
  // Every shared source the plugin copies from must trigger it, and each one must exist: a renamed
  // or removed source would otherwise leave an allowed glob that matches nothing.
  for (const source of BUNDLED_SHARED_SOURCES) {
    assert.ok(globs.includes(source), `a change to ${source} must run the drift test`);
    assert.ok(fs.existsSync(path.resolve(MODEL_APPS_REPO_ROOT, source.replace(/\/\*\*$/, ''))), `${source} names no directory`);
  }
  for (const copyPath of PCF_COPY_SYNC_PATHS) {
    assert.ok(globs.includes(copyPath), `a change to ${copyPath} must run the pcf copy sync test`);
    assert.ok(fs.existsSync(path.resolve(MODEL_APPS_REPO_ROOT, copyPath)), `${copyPath} names no file`);
  }
});

test('the model-apps CI workflow opts out of telemetry transmission on every job', () => {
  // Repo convention: any job that could execute a telemetry-emitting hook or script must set the
  // plugin's opt-out var, so a test that forgets to isolate emission cannot reach a real collector.
  const wf = fs.readFileSync(WORKFLOW, 'utf8');
  const jobCount = (wf.match(/^ {4}[a-z0-9-]+:\s*$/gim) || []).length;
  const optOuts = (wf.match(/POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT/g) || []).length;
  assert.ok(jobCount >= 2, `expected at least 2 jobs, found ${jobCount}`);
  assert.strictEqual(optOuts, jobCount, `every job must set the opt-out (${optOuts} set / ${jobCount} jobs)`);
});

test('the model-apps CI workflow has a read-only token, cancels superseded runs, and bounds every job', () => {
  const wf = fs.readFileSync(WORKFLOW, 'utf8');
  // Declared at the top level so no job inherits whatever the repository default grants, and no
  // job widens it again with a write scope of its own.
  assert.match(wf, /^permissions:[ \t]*\r?\n[ \t]+contents:[ \t]*read[ \t]*\r?$/m, 'the token must be read-only');
  assert.doesNotMatch(wf, /^\s+[a-z-]+:[ \t]*write[ \t]*\r?$/m, 'no scope may be write');
  assert.match(wf, /^concurrency:[ \t]*\r?\n(?:[ \t]+.*\r?\n)*?[ \t]+cancel-in-progress:[ \t]*true\b/m,
    'a new push must cancel the run it supersedes');
  // Without a limit a hung test holds its runner for GitHub's six-hour default.
  const jobCount = (wf.match(/^ {4}[a-z0-9-]+:\s*$/gim) || []).length;
  const timeouts = (wf.match(/^ {8}timeout-minutes:[ \t]*\d+[ \t]*\r?$/gm) || []).length;
  assert.strictEqual(timeouts, jobCount, `every job must set timeout-minutes (${timeouts} set / ${jobCount} jobs)`);
});

// The lexer's oracle tests (every sweep that asks TypeScript or Babel which tokens are data, and the differential
// against the released lexer) skip themselves where the parsers are not installed, so the suite alone proves
// nothing about them: one job must install the parsers and run those tests with them (oracle-tests.test.js pins which files
// those are). A text assertion again, for the same reason: what matters is that the versions are exact, that nothing is
// installed into the plugin, and that the four paths the tests read are set.
test('the model-apps CI workflow runs the oracle tests once with pinned TypeScript and Babel parsers and the released lexer', () => {
  const wf = fs.readFileSync(WORKFLOW, 'utf8');
  const start = wf.search(/^ {4}test-model-apps-lexer-oracles:\s*$/m);
  assert.ok(start >= 0, 'a job must run the suite with the parsers');
  const rest = wf.slice(start).split(/\r?\n/).slice(1);
  const end = rest.findIndex((line) => /^ {4}[a-z0-9-]+:\s*$/i.test(line));
  const job = (end === -1 ? rest : rest.slice(0, end)).join('\n');
  // Exact versions: a range would let a new release change what the sweeps judge without a commit.
  assert.match(job, /typescript@\d+\.\d+\.\d+(?![\w.-])/, 'TypeScript must be pinned to one version');
  assert.match(job, /@babel\/parser@\d+\.\d+\.\d+(?![\w.-])/, 'Babel must be pinned to one version');
  assert.doesNotMatch(job, /(?:typescript|@babel\/parser)@(?:latest|next|[\^~<>*])/, 'no range, no tag');
  // Installed outside the plugin, without install scripts: the plugin ships no dependencies.
  assert.match(job, /npm install --prefix "\$RUNNER_TEMP\/[^"]+"[^\n]*--ignore-scripts/, 'the parsers are installed under RUNNER_TEMP with --ignore-scripts');
  assert.doesNotMatch(job, /npm (?:install|ci)(?![^\n]*--prefix)/, 'no install may run in the plugin or the repository');
  // The four paths the tests read.
  for (const name of require('../helpers/oracle-tests.js').ORACLE_VARIABLES) {
    assert.match(job, new RegExp(`echo "${name}=[^"]+" >> "\\$GITHUB_ENV"`), `${name} must be exported to the later steps`);
  }
  // The released lexer comes from the commit that released it, by its hash (a branch or a tag moves), and the suite
  // is the plugin's own command.
  const commit = /git fetch --no-tags --depth=1 origin ([0-9a-f]{40})\b/.exec(job);
  assert.ok(commit, 'the released lexer is fetched by a full commit hash');
  assert.match(job, ORACLE_RUN, 'the plugin\'s own test command runs, for the oracle tests');
  assert.match(job, /^ {14}working-directory: evals\/model-apps\/suite[ \t]*$/m, 'from the suite\'s directory');
  // Where the history has that commit, it must be the release: a hash that names another commit would compare
  // the lexer with the wrong one. (A shallow clone, which is what CI has, does not have it; the job fetches it.)
  let release = null;
  try {
    release = execFileSync('git', ['show', `${commit[1]}:plugins/model-apps/.plugin/plugin.json`], { cwd: path.dirname(WORKFLOW), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    release = null;
  }
  if (release !== null) assert.strictEqual(JSON.parse(release).version, '2.13.0', 'the fetched commit is the 2.13.0 release');
});

// The upgrade tests (workspace-upgrade-*-real-bundle.test.js) need the SDKs of earlier releases, which a shallow checkout does not
// have, and FAIL in CI without them: the job that runs the suite fetches those releases by their hashes (the lexer-oracle job runs none of them) — the same
// commits helpers/previous-bundle.js reads the SDKs from, so the two cannot drift apart on a re-vendor.
test('the model-apps CI workflow gives every suite run the earlier releases\' SDKs the upgrade tests read', () => {
  const { RELEASES } = require('../helpers/previous-bundle.js');
  const commits = Object.values(RELEASES).map((release) => release.commit).join(' ');
  const wf = fs.readFileSync(WORKFLOW, 'utf8');
  for (const id of ['test-model-apps-scripts']) {
    const job = workflowJob(wf, id);
    const fetchAt = job.indexOf(`git fetch --no-tags --depth=1 origin ${commits}`);
    assert.ok(fetchAt >= 0, `${id} fetches the earlier releases (${commits}) by their hashes`);
    assert.ok(fetchAt < job.search(SUITE_RUN), `${id} fetches it before the suite runs`);
  }
});

// The downgrade tests run earlier releases over the binding store this one writes, and read what those wrote, and FAIL in CI without
// them: the job that runs the suite (the lexer-oracle job runs none of them) fetches each by its hash and extracts the paths its modules
// need - the commits, versions and paths of helpers/downgrade-release.js, so the two cannot drift apart on the next release.
test('the model-apps CI workflow gives every suite run the earlier releases the downgrade tests run', () => {
  const { RELEASES, PLUGIN } = require('../helpers/downgrade-release.js');
  const wf = fs.readFileSync(WORKFLOW, 'utf8');
  for (const id of ['test-model-apps-scripts']) {
    const job = workflowJob(wf, id);
    const fetchAt = job.indexOf(`git fetch --no-tags --depth=1 origin ${RELEASES.map((r) => r.commit).join(' ')}\n`);
    assert.ok(fetchAt >= 0, `${id} fetches the releases by their hashes`);
    for (const { version, commit, paths } of RELEASES) {
      assert.ok(job.includes(`extract ${version} ${commit} ${paths.map((p) => `${PLUGIN}/${p}`).join(' ')}\n`), `${id} extracts ${version} with the paths its modules need`);
    }
    assert.ok(job.includes('echo "MODEL_APPS_RELEASES=$RUNNER_TEMP/model-apps-releases" >> "$GITHUB_ENV"'), `${id} names the folder to the later steps`);
    assert.ok(fetchAt < job.search(SUITE_RUN), `${id} fetches them before the suite runs`);
  }
});

// The limits the suite skips run in one job, which must have the release they compare with and must run them all: run-limits.js counts them.
test('the model-apps CI workflow runs the memory limits once, against the release this one replaces', () => {
  const { RELEASES } = require('../helpers/downgrade-release.js');
  const { FILES, SWITCHES, resultsOf } = require('../run-limits.js');
  const job = workflowJob(fs.readFileSync(WORKFLOW, 'utf8'), 'test-model-apps-limits');
  const fetchAt = job.indexOf(`git fetch --no-tags --depth=1 origin ${RELEASES[0].commit}\n`);
  const runAt = job.search(/^ {14}run: node scripts\/tests\/run-limits\.js$/m);
  assert.ok(fetchAt >= 0 && runAt > fetchAt, 'the job fetches the release, then runs the limits');
  const sources = FILES.map((file) => fs.readFileSync(path.join(SORTED_TESTS_DIR, file), 'utf8'));
  for (const name of Object.keys(SWITCHES)) assert.ok(sources.some((text) => text.includes(`process.env.${name}`)), `a listed file reads ${name}`);
  // Two commands measured side by side take each other's memory and time.
  assert.match(fs.readFileSync(path.join(SORTED_TESTS_DIR, 'run-limits.js'), 'utf8'), /'--test-concurrency=1'/, 'one file at a time');
  assert.deepStrictEqual(resultsOf('ok 1 - quiet: a\n    ok 1 - inner\nnot ok 2 - quiet: b\nok 3 - quiet: c # SKIP set X\n'),
    [{ ok: true, name: 'quiet: a' }, { ok: false, name: 'quiet: b' }], 'a skipped limit is not one that ran');
});

// The strict XML reader's oracle test (strict-xml-oracle.test.js) needs the xmldom the vendored SDK bundles, which the bundle no longer
// installs as a global, and FAILS in CI without it (helpers/xmldom-oracle.js): the job that runs the suite installs it at the version the
// provenance records - read from the provenance in the step, never written again here, so a re-vendor that moves xmldom moves the oracle
// with it - outside the plugin, without install scripts, and names its folder before the suite runs.
test('the model-apps CI workflow gives every suite run the xmldom the vendored SDK bundles, at the version its provenance records', () => {
  const wf = fs.readFileSync(WORKFLOW, 'utf8');
  for (const id of ['test-model-apps-scripts']) {
    const job = workflowJob(wf, id);
    const readAt = job.indexOf("version=$(node -p \"require('./plugins/model-apps/scripts/vendor/cds-maker-sdk.provenance.json').thirdPartyPackages['@xmldom/xmldom']\")");
    assert.ok(readAt >= 0, `${id} reads the version from the vendored SDK's provenance`);
    assert.ok(job.includes('npm install --prefix "$RUNNER_TEMP/xmldom-oracle" --no-save --ignore-scripts --no-audit --no-fund "@xmldom/xmldom@$version"'), `${id} installs that version under RUNNER_TEMP with --ignore-scripts`);
    assert.match(job, /echo "XMLDOM_ORACLE_PATH=\$RUNNER_TEMP\/xmldom-oracle\/node_modules\/@xmldom\/xmldom" >> "\$GITHUB_ENV"/, `${id} names it to the later steps`);
    assert.ok(readAt < job.search(SUITE_RUN), `${id} installs it before the suite runs`);
  }
});

// The vendor build's guards (vendor-build-hosting-steps.test.js) skip without the build's pinned tools, which the suite job does not install:
// one job installs them from the build's own lockfile and runs that file where a missing tool is a failure, not a skip.
test('the model-apps CI workflow runs the vendor build\'s guards once with the build\'s locked tools, where a missing tool fails', () => {
  const job = workflowJob(fs.readFileSync(WORKFLOW, 'utf8'), 'test-model-apps-vendor-build-tools');
  assert.match(job, /^ {12}VENDOR_BUILD_TOOLS_REQUIRED: "1"[ \t]*$/m, 'a missing tool fails');
  assert.match(job, /^ {14}working-directory: plugins\/model-apps\/scripts\/_vendor-build\n {14}run: npm ci --ignore-scripts --no-audit --no-fund[ \t]*$/m, 'the tools come from the build\'s lockfile');
  assert.match(job, /^ {14}working-directory: evals\/model-apps\/suite\n {14}run: node --test scripts\/tests\/architecture\/vendor-build-hosting-steps\.test\.js[ \t]*$/m, 'and the guards run');
});

// The command-line differential's `check` (cli-differential.test.js) records the scenarios from the tree of the commit each committed
// baseline was recorded at, which a shallow checkout does not have, and FAILS in CI without it: the job that runs the suite fetches
// exactly the commits the baselines name. They are read from the baseline files, never written again here, so a baseline recorded again
// at another commit fails this test until the workflow fetches that one (and a commit no baseline names any more is not fetched for nothing).
test('the model-apps CI workflow gives every suite run the commit each committed command-line baseline was recorded at', () => {
  const baselines = path.join(SORTED_TESTS_DIR, 'fixtures', 'cli-baselines');
  const commits = [...new Set(fs.readdirSync(baselines).filter((name) => name.endsWith('.json')).map((name) => JSON.parse(fs.readFileSync(path.join(baselines, name), 'utf8')).commit))].sort();
  assert.ok(commits.length > 0 && commits.every((commit) => /^[0-9a-f]{40}$/.test(commit)), `every baseline names its commit in full: ${commits}`);
  const wf = fs.readFileSync(WORKFLOW, 'utf8');
  for (const id of ['test-model-apps-scripts']) {
    const job = workflowJob(wf, id);
    // The step, as written:
    //   - name: fetch-cli-baseline-commits
    //     shell: bash
    //     run: git fetch --no-tags --depth=1 origin <sha> <sha>
    const step = /^ {12}- name: fetch-cli-baseline-commits\n {14}shell: bash\n {14}run: git fetch --no-tags --depth=1 origin((?: [0-9a-f]{40})+)[ \t]*$/m.exec(job);
    assert.ok(step, `${id} has a step fetch-cli-baseline-commits that fetches the baselines' commits by their hashes`);
    assert.deepEqual(step[1].trim().split(' ').sort(), commits, `${id} fetches exactly the commits the committed baselines were recorded at`);
    assert.ok(step.index < job.search(SUITE_RUN), `${id} fetches them before the suite runs`);
  }
});

// A vendor build reads each shipped build from its commit (plugins/model-apps/scripts/_vendor-build/shipped-builds.js), which a shallow
// checkout does not have: the job that runs the suite fetches exactly the commits shipped-builds.json lists, before the suite runs, so a
// build added to the list fails this test until the workflow fetches it.
test('the model-apps CI workflow gives every suite run the commit of every shipped build', () => {
  const listed = require('../../../../../../plugins/model-apps/scripts/_vendor-build/shipped-builds.js').shippedBuilds().slice().sort();
  const job = workflowJob(fs.readFileSync(WORKFLOW, 'utf8'), 'test-model-apps-scripts');
  // The step, as written:
  //   - name: fetch-shipped-builds
  //     shell: bash
  //     run: git fetch --no-tags --depth=1 origin <sha> [<sha> ...]
  const step = /^ {12}- name: fetch-shipped-builds\n {14}shell: bash\n {14}run: git fetch --no-tags --depth=1 origin((?: [0-9a-f]{40})+)[ \t]*$/m.exec(job);
  assert.ok(step, 'test-model-apps-scripts has a step fetch-shipped-builds that fetches the shipped builds by their hashes');
  assert.deepEqual(step[1].trim().split(' ').sort(), listed, 'it fetches exactly the shipped builds');
  assert.ok(step.index < job.search(SUITE_RUN), 'it fetches them before the suite runs');
});

// The eval tests and runners read committed fixtures, which a Windows checkout gives CRLF line ends, and the routing runner starts agent CLIs as
// child processes (.cmd shims on Windows), so the eval job runs on every system and Node version the suite job runs on; the lexer's oracle
// sweeps compare it with parsers whose identifier tables are not those of the Node version's engine, so they run on both Node versions. Text
// assertions again: a list is read from the job's own `matrix:` block, in either form YAML writes it.
//   matrix:
//       os:
//           - ubuntu-latest
//       node: [20, 22]
function workflowJob(wf, id) {
  const start = wf.search(new RegExp(`^ {4}${id}:\\s*$`, 'm'));
  assert.ok(start >= 0, `the workflow has a job ${id}`);
  const rest = wf.slice(start).split(/\r?\n/).slice(1);
  const end = rest.findIndex((line) => /^ {4}[a-z0-9-]+:\s*$/i.test(line));
  return (end === -1 ? rest : rest.slice(0, end)).join('\n');
}
function matrixList(job, key) {
  const lines = job.split('\n');
  const at = lines.findIndex((line) => line.startsWith(`                ${key}:`));
  if (at === -1) return null;
  const inline = /\[([^\]]*)\]\s*$/.exec(lines[at]);
  if (inline) return inline[1].split(',').map((item) => item.trim()).filter(Boolean);
  const items = [];
  for (const line of lines.slice(at + 1)) {
    const item = /^ {20}- (\S+)\s*$/.exec(line);
    if (!item) break;
    items.push(item[1]);
  }
  return items;
}

function windowsShardRows(job) {
  const lines = job.split('\n');
  const at = lines.indexOf('                include:');
  assert.ok(at >= 0, 'the suite explicitly includes the extra Windows parts');
  const rows = [];
  for (const line of lines.slice(at + 1)) {
    if (!line.startsWith('                    ')) break;
    const row = /^ {20}- \{ os: (\S+), node: (\d+), shard: (\d+) \}$/.exec(line);
    assert.ok(row, `each additional suite row names its exact cell and part: ${line}`);
    rows.push(row.slice(1));
  }
  return rows;
}
test('the model-apps CI workflow runs the eval job on every system and Node version the suite job runs on, and the lexer oracles on both Node versions', () => {
  const wf = fs.readFileSync(WORKFLOW, 'utf8');
  const suite = workflowJob(wf, 'test-model-apps-scripts');
  const evals = workflowJob(wf, 'test-model-apps-evals');
  const oracles = workflowJob(wf, 'test-model-apps-lexer-oracles');
  assert.deepStrictEqual(matrixList(suite, 'os'), ['ubuntu-latest', 'windows-latest', 'macos-latest']);
  assert.deepStrictEqual(matrixList(suite, 'node'), ['20', '22']);
  assert.deepStrictEqual(matrixList(evals, 'os'), matrixList(suite, 'os'), 'the eval job runs on every system the suite runs on');
  assert.deepStrictEqual(matrixList(evals, 'node'), matrixList(suite, 'node'), 'and on every Node version');
  assert.match(evals, /^ {8}runs-on: \$\{\{ matrix\.os \}\}[ \t]*$/m, 'on the system of its matrix entry');
  assert.match(evals, /^ {18}node-version: \$\{\{ matrix\.node \}\}[ \t]*$/m, 'with the Node version of its matrix entry');
  assert.match(evals, /^ {12}fail-fast: false[ \t]*$/m, 'and one entry that fails does not cancel the others');
  assert.deepStrictEqual(matrixList(oracles, 'node'), matrixList(suite, 'node'), 'the lexer oracles run on every Node version');
  assert.match(oracles, /^ {18}node-version: \$\{\{ matrix\.node \}\}[ \t]*$/m);
});

test('every model-apps CI suite cell compares data-fix parity offline', () => {
  const { readRecord, needsBase } = require('../helpers/data-fix-parity-record.js');
  const suite = workflowJob(fs.readFileSync(WORKFLOW, 'utf8'), 'test-model-apps-scripts');
  const platforms = { 'ubuntu-latest': 'linux', 'windows-latest': 'win32', 'macos-latest': 'darwin' };
  const record = readRecord();
  for (const os of matrixList(suite, 'os')) {
    assert.ok(platforms[os], `the platform for ${os} is known`);
    for (const major of matrixList(suite, 'node')) {
      assert.equal(needsBase(record, platforms[os], `node${major}`), false, `${os} on Node ${major} has a parity record`);
    }
  }
  assert.doesNotMatch(suite, /fetch-data-fix-journal-base/);
});

// One job could not run the whole suite inside its time limit on a hosted Windows runner, so each job that runs it runs one part of it
// (run-tests.js --shard). The parts of a system / Node version cell must be 1 to N of the same N, or a file runs in no job of that cell
// (or in two), and the POSIX re-run, which is not split, runs once a cell. The lexer-oracle job runs its few files whole, once a Node version.
// The files run-tests.js --skip-two-cell-files leaves out (helpers/two-cell-files.js) must still run on Windows and on Linux, and on both
// Node versions. The workflow's own condition is read as it is written, for each cell of its matrix:
//   ${{ !((matrix.os == 'windows-latest' && matrix.node == 22) || (...)) && '--skip-two-cell-files' || '' }}
test('the model-apps CI workflow runs the two-cell files in one Windows and one Linux cell, one on each Node version, and every other file in every cell', () => {
  const { OPTION, LISTED, withoutTwoCellFiles } = require('../helpers/two-cell-files.js');
  const job = workflowJob(fs.readFileSync(WORKFLOW, 'utf8'), 'test-model-apps-scripts');
  const condition = SUITE_RUN.exec(job)[2];
  assert.match(condition, /^[\w\s.'()&|!=-]+$/, 'the condition reads the matrix and nothing else');
  const optionIn = Function('matrix', `"use strict"; return (${condition});`);
  const whole = [];
  for (const os of matrixList(job, 'os')) {
    for (const node of matrixList(job, 'node')) {
      const option = optionIn({ os, node: Number(node) });
      assert.ok(option === OPTION || option === '', `${os}, node ${node}: ${option}`);
      if (option === '') whole.push([os.split('-')[0], node]);
    }
  }
  assert.deepStrictEqual(whole.map(([os]) => os).sort(), ['ubuntu', 'windows']);
  assert.deepStrictEqual(whole.map(([, node]) => node).sort(), matrixList(job, 'node'), 'and each Node version runs them once');
  const files = realSuite().map((file) => file.replace(/\\/g, '/'));
  const read = (file) => fs.readFileSync(path.join(TESTS_ROOT, file), 'utf8');
  const kept = new Set(withoutTwoCellFiles(files, read));
  const left = files.filter((file) => !kept.has(file));
  assert.ok(LISTED.every((file) => left.includes(file)), 'every listed file is one the suite holds');
  const others = left.filter((file) => !LISTED.includes(file));
  assert.ok(others.length > 50);
  assert.deepStrictEqual(others.filter((file) => !/@test area=architecture /.test(read(file).split('\n', 1)[0])), [], 'nothing else is left out');
});

test('the model-apps CI workflow runs every test file exactly once a cell: the suite jobs run parts 1 to N of N, and the POSIX re-run once', () => {
  const wf = fs.readFileSync(WORKFLOW, 'utf8');
  const oracles = workflowJob(wf, 'test-model-apps-lexer-oracles');
  assert.strictEqual(oracles.split('\n').filter((line) => /run-tests\.js/.test(line) && /^ {14}run:/.test(line)).length, 1, 'the oracle job runs once');
  assert.match(oracles, ORACLE_RUN, 'the oracle job runs the oracle files');
  assert.strictEqual(matrixList(oracles, 'shard'), null, 'the oracle job is not split');
  for (const id of ['test-model-apps-scripts']) {
    const job = workflowJob(wf, id);
    const runs = job.split('\n').filter((line) => /run-tests\.js/.test(line) && /^ {14}run:/.test(line));
    assert.strictEqual(runs.length, 1, `${id} runs the suite once`);
    const run = SUITE_RUN.exec(job);
    assert.ok(run, `${id} runs the part its matrix entry names`);
    assert.equal(run[1], SHARD_TOTAL, 'the Windows shard total agrees with the duration check; Linux and macOS run four');
    const base = matrixList(job, 'shard');
    assert.deepStrictEqual(base, ['1', '2', '3', '4']);
    const extra = windowsShardRows(job);
    const additionalParts = Array.from({ length: DRIFT.parts - base.length }, (_, index) => String(base.length + index + 1));
    assert.deepStrictEqual(extra, matrixList(job, 'node').flatMap((node) => additionalParts.map((shard) => ['windows-latest', node, shard])),
      'each Windows Node version receives its additional parts exactly once, and no other cell does');
    assert.ok(job.split('\n').some((line) => line.startsWith(`        name: ${id} (`) &&
      line.endsWith('part ${{ matrix.shard }} of ' + run[1] + ')')), `${id}'s name and invocation agree`);
  }
  const suite = workflowJob(wf, 'test-model-apps-scripts');
  const posix = suite.slice(suite.indexOf('- name: run-model-apps-posix-cells'));
  assert.match(posix, /^ {14}if: runner\.os != 'Windows' && matrix\.shard == 1[ \t]*$/m, 'the POSIX re-run runs in the first part of a cell only');
});

// --- committed lock files must not carry a registry URL ---------------------------------------
// `resolved` records the exact feed a package came from. Public npm is blocked on some Microsoft
// networks, so a contributor installing through an internal Azure Artifacts feed would rewrite
// every `resolved` to that internal URL and leak it into this OSS repo on the next commit. The
// `.npmrc` (`omit-lockfile-registry-resolved=true`) stops npm writing the field; this test is the
// backstop that catches a lock regenerated without it, or committed from another machine.
const REPO_ROOT = path.resolve(MODEL_APPS_REPO_ROOT);
const VENDOR_BUILD = path.join(REPO_ROOT, 'plugins', 'model-apps', 'scripts', '_vendor-build');

test('the vendor-build lock file carries no registry URL of any kind', () => {
  const lockPath = path.join(VENDOR_BUILD, 'package-lock.json');
  const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  const offenders = [];
  for (const [name, entry] of Object.entries(lock.packages || {})) {
    if (entry && entry.resolved !== undefined) offenders.push(`packages['${name}'] -> ${entry.resolved}`);
  }
  for (const [name, entry] of Object.entries(lock.dependencies || {})) {
    if (entry && entry.resolved !== undefined) offenders.push(`dependencies['${name}'] -> ${entry.resolved}`);
  }
  assert.deepStrictEqual(
    offenders,
    [],
    `package-lock.json must not record a feed URL (an internal Azure Artifacts URL would leak into this OSS repo).\n` +
      `Re-run \`npm install\` in ${VENDOR_BUILD} with its .npmrc present, or delete the "resolved" keys.\nFound:\n  ${offenders.join('\n  ')}`
  );
});

test('the vendor-build lock still pins every platform binary WITH an integrity hash', () => {
  // Stripping `resolved` must not cost supply-chain protection, and regenerating the lock on one
  // OS can silently collapse the tree: a `npm install --package-lock-only` that reuses a Windows
  // node_modules dropped 28 packages to 3, losing every non-Windows esbuild binary that CI needs.
  const lock = JSON.parse(fs.readFileSync(path.join(VENDOR_BUILD, 'package-lock.json'), 'utf8'));
  const pkgs = Object.entries(lock.packages || {}).filter(([name]) => name !== '');
  const missingIntegrity = pkgs.filter(([, e]) => !e.link && e.integrity === undefined).map(([n]) => n);
  assert.deepStrictEqual(missingIntegrity, [], 'every locked package keeps its integrity hash');
  // esbuild ships one optional package per platform; a single-platform lock means the tree was
  // regenerated on one OS and the others were lost.
  const platforms = pkgs.filter(([name]) => name.startsWith('node_modules/@esbuild/'));
  assert.ok(platforms.length >= 10, `expected the full cross-platform esbuild set, found ${platforms.length}: ${platforms.map(([n]) => n).join(', ')}`);
});

test('the .npmrc that prevents the leak sits next to the package.json it governs', () => {
  // npm reads the per-project .npmrc from the directory that OWNS package.json and does NOT walk
  // up, so a repo-root .npmrc alone would NOT cover this lock file — verified with `npm config
  // get` from inside the directory. Deleting this file silently re-enables the leak.
  const npmrc = path.join(VENDOR_BUILD, '.npmrc');
  assert.ok(fs.existsSync(npmrc), `${npmrc} is required: without it npm rewrites "resolved" with the contributor's feed URL`);
  assert.match(fs.readFileSync(npmrc, 'utf8'), /^\s*omit-lockfile-registry-resolved\s*=\s*true\s*$/m);
});

// The `.npmrc` that strips `resolved` only governs the directory that OWNS package.json -- npm does
// NOT walk up -- so it protects _vendor-build and nothing else. Verified: `npm config get` reads
// false from plugins/mobile-apps/template and from the power-pages create-site asset packages,
// each of which has its own package.json. That is the DESIRED scope (those are templates scaffolded
// into user projects; forcing our lockfile policy on a user's project would be wrong), but it means
// a lock file added to any other plugin tomorrow would be unprotected. This sweep is the backstop
// for that: it does not demand the strip everywhere, only that no committed lock leaks a NON-PUBLIC
// feed URL, which is the actual security property.
function findLockFiles(dir) {
  // Scratch directories can disappear while another test walks the checkout. The index is the set this sweep is meant to check.
  return execFileSync('git', ['ls-files', '-z', '--', ':(glob)**/package-lock.json'], { cwd: dir, encoding: 'utf8' })
    .split('\0').filter(Boolean).map((name) => path.join(dir, name));
}

test('the lockfile sweep includes tracked root and nested lockfiles, not scratch output', () => {
  const dir = makeTempDir('lockfile-sweep-');
  execFileSync('git', ['init', '-q'], { cwd: dir });
  const lockNames = ['package-lock.json', path.join('template', 'package-lock.json')];
  for (const name of [...lockNames, path.join('scratch', 'package-lock.json')]) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{}');
  }
  execFileSync('git', ['add', '--', ...lockNames], { cwd: dir });
  assert.deepStrictEqual(findLockFiles(dir).sort(), lockNames.map((name) => path.join(dir, name)).sort());
});

test('NO committed lock file anywhere in the repo records a non-public registry URL', () => {
  const locks = findLockFiles(REPO_ROOT);
  assert.ok(locks.length > 0, 'the sweep must actually find the lock file(s) it is guarding');
  const offenders = [];
  for (const lockPath of locks) {
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    for (const section of ['packages', 'dependencies']) {
      for (const [name, entry] of Object.entries(lock[section] || {})) {
        const url = entry && entry.resolved;
        if (typeof url !== 'string' || !/^https?:/i.test(url)) continue;
        // Public npm (and its official mirror) are fine in an OSS repo; an internal Azure Artifacts
        // or on-prem feed URL is the leak this guards against.
        const host = new URL(url).host.toLowerCase();
        if (host === 'registry.npmjs.org' || host === 'registry.yarnpkg.com') continue;
        offenders.push(`${path.relative(REPO_ROOT, lockPath)} :: ${section}['${name}'] -> ${url}`);
      }
    }
  }
  assert.deepStrictEqual(
    offenders,
    [],
    `a committed package-lock.json records a non-public feed URL, which would leak an internal registry into this OSS repo:\n  ${offenders.join('\n  ')}`
  );
});
