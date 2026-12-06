'use strict'; // @test area=support layer=entry kind=behaviour
// `node scripts/run-tests.js --area <a>[,<b>] [--layer <l>] [--kind <k>] [--list]` (helpers/test-select.js) runs only the stamped test files
// whose stamp matches every option given, a comma list matching any of its labels. It is a quicker loop for a change to one area, never the
// merge gate: unstamped files are never selected, and the full run, with none of these options, must stay exactly what it was. The first
// cases drive the selection over an in-memory tree; the last ones run the runner itself over a small tree on disk, with a planted failure.
const { TESTS_ROOT } = require('./helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { withTempDir, summarize, pluginTestFiles } = require('../run-tests.js');
const { shardOption } = require('./helpers/test-shard.js');
const { selectedRun } = require('./helpers/test-select.js');
const { LABELS } = require('./helpers/test-stamp.js');
const stamps = require('./helpers/test-stamps.js');

const stamp = (area, layer, kind) => `'use strict'; // @test area=${area} layer=${layer} kind=${kind}\n`;
const TREE = {
  'engine/tests/teardown-entry.test.js': stamp('teardown', 'entry', 'behaviour'),
  'scripts/tests/bad.test.js': stamp('build', 'root', 'smoke'),
  'scripts/tests/build-root.test.js': stamp('build', 'root', 'behaviour'),
  'scripts/tests/build-unit.test.js': stamp('build', 'unit', 'pin'),
  'scripts/tests/gates-root.test.js': stamp('gates', 'root', 'guard'),
  'scripts/tests/old.test.js': "'use strict';\n",
};
const FILES = Object.keys(TREE);
const select = (...args) => selectedRun(args, FILES, (file) => TREE[file], shardOption(args).shard);
const filesOf = (...args) => {
  const run = select(...args);
  assert.ok(run && run.files, `${args.join(' ')} selects files: ${run && run.stderr}`);
  return run.files;
};

test('the runner and the stamp guard read stamps with one parser and one set of labels', () => {
  const lib = require('./helpers/test-stamp.js');
  assert.equal(stamps.readStamp, lib.readStamp);
  assert.equal(stamps.LABELS, lib.LABELS);
  assert.equal(stamps.TEMPLATE, lib.TEMPLATE);
});

test('with no --area, --layer or --kind there is no selection, and not one file is read: the full run is as it was', () => {
  const unread = () => assert.fail('a full run reads no test file to choose it');
  for (const args of [[], ['--shard=2/4'], ['--with-sdk', 'sdk'], ['stray', 'words']]) {
    assert.equal(selectedRun(args, FILES, unread, shardOption(args).shard), null, args.join(' '));
  }
});

test('each option selects the stamped files that carry its label, in the suite\'s order', () => {
  assert.deepEqual(filesOf('--area', 'build'), ['scripts/tests/build-root.test.js', 'scripts/tests/build-unit.test.js']);
  assert.deepEqual(filesOf('--area=build'), filesOf('--area', 'build'));
  assert.deepEqual(filesOf('--layer', 'root'), ['scripts/tests/build-root.test.js', 'scripts/tests/gates-root.test.js']);
  assert.deepEqual(filesOf('--kind', 'behaviour'), ['engine/tests/teardown-entry.test.js', 'scripts/tests/build-root.test.js']);
});

test('the options combine: a file must match every option given, and any one label of a comma list', () => {
  assert.deepEqual(filesOf('--area', 'build,gates', '--layer', 'root'), ['scripts/tests/build-root.test.js', 'scripts/tests/gates-root.test.js']);
  assert.deepEqual(filesOf('--area', 'build', '--kind', 'pin'), ['scripts/tests/build-unit.test.js']);
  assert.deepEqual(filesOf('--kind=behaviour,pin', '--layer', 'unit,entry'), ['engine/tests/teardown-entry.test.js', 'scripts/tests/build-unit.test.js']);
  assert.deepEqual(filesOf('--area', 'build,build', '--layer', 'unit'), ['scripts/tests/build-unit.test.js']);
});

test('an unstamped file, or one whose stamp is not valid, is never selected, and the run says how many it did not consider', () => {
  const run = select('--area', LABELS.area.join(','));
  assert.deepEqual(run.files, FILES.filter((file) => !['scripts/tests/bad.test.js', 'scripts/tests/old.test.js'].includes(file)));
  assert.match(run.report, /^selected 4 of 4 stamped test files by area=architecture,build,.*,teardown$/m);
  assert.match(run.report, /^2 test files carry no valid stamp and were not considered: a selected run never runs them\.$/m);
});

test('a label outside its list is refused with the labels there are, and nothing is selected', () => {
  for (const key of Object.keys(LABELS)) {
    const run = select(`--${key}`, `${LABELS[key][0]},nope`);
    assert.equal(run.exit, 2, key);
    assert.equal(run.files, undefined);
    assert.ok(run.stderr.includes(`unknown ${key} "nope": the ${key} labels are ${LABELS[key].join(', ')}`), run.stderr);
  }
});

test('a selection that is not well formed is refused with the usage line, and nothing is selected', () => {
  const cases = [
    [['--area'], '--area needs one or more labels'],
    [['--area', '--list'], '--area needs one or more labels'],
    [['--area', 'build,'], '--area needs one or more labels'],
    [['--area='], '--area needs one or more labels'],
    [['--area', 'build', '--area', 'gates'], '--area is given twice'],
    [['--areas', 'build'], 'unknown option --areas'],
    [['--list'], '--list prints the files a selection runs'],
    [['--area', 'build', '--with-sdk', 'sdk'], 'a selected run covers the plugin suite only'],
    [['--with-sdk', 'sdk', '--area', 'build'], 'a selected run covers the plugin suite only'],
    [['--area', 'build', 'gates'], 'unexpected argument "gates": the labels of one option are a comma list, as in --area build,gates'],
    [['--kind=pin', 'golden', '--layer', 'root'], 'unexpected argument "golden": the labels of one option are a comma list, as in --kind pin,golden'],
    [['gates', '--area', 'build'], 'unexpected argument "gates": the labels of one option are a comma list, as in --area build,gates'],
  ];
  for (const [args, said] of cases) {
    const run = select(...args);
    assert.equal(run.exit, 2, args.join(' '));
    assert.equal(run.files, undefined, args.join(' '));
    assert.ok(run.stderr.startsWith(said), `${args.join(' ')}: ${run.stderr}`);
    assert.match(run.stderr, /\nUsage: node scripts\/run-tests\.js .*--area <a>\[,<b>\]/);
  }
});

test('a selection that matches no stamped file is refused, and points at the test map', () => {
  const run = select('--area', 'gates', '--kind', 'pin');
  assert.equal(run.exit, 2);
  assert.equal(run.files, undefined);
  assert.match(run.stderr, /^no stamped test file has area=gates kind=pin: .*docs\/architecture\/test-map\.md/);
});

test('--shard deals the selection into parts, which together hold every selected file once; an empty part is refused', () => {
  const all = filesOf('--kind', 'behaviour,pin,guard');
  const parts = [1, 2].map((index) => filesOf('--kind', 'behaviour,pin,guard', `--shard=${index}/2`));
  assert.deepEqual(parts, [[all[0], all[2]], [all[1], all[3]]]);
  const empty = select('--kind', 'pin', '--shard=2/2');
  assert.equal(empty.exit, 2);
  assert.match(empty.stderr, /^part 2 of 2 of the 1 file with kind=pin holds no file/);
  assert.match(select('--area', 'build', '--shard=1/2').report, /^selected 2 of 4 stamped test files by area=build; this is part 1 of 2 of them \(1 file\)$/m);
});

test('a selected run says it is not the merge gate, before the tests and again under its summary, and its exit code is the summary\'s', () => {
  const run = select('--layer', 'root');
  assert.match(run.report, /^A selected run is not the merge gate: before a merge, run the whole suite, node scripts\/run-tests\.js with no --area, --layer or --kind\.$/m);
  assert.match(run.note, /^ {2}NOTE {2}selected by layer=root: not the merge gate/);
  const passed = summarize([{ name: 'plugin node:test', ok: true }], run.note);
  assert.deepEqual(passed, { lines: ['  PASS  plugin node:test', run.note], exitCode: 0 });
  assert.equal(summarize([{ name: 'plugin node:test', ok: false }], run.note).exitCode, 1);
  assert.deepEqual(summarize([{ name: 'plugin node:test', ok: true }]).lines, ['  PASS  plugin node:test'], 'a full run has no note');
});

test('--list prints the selected files, one a line, and says how many on stderr, and runs nothing', () => {
  const run = select('--list', '--area', 'build');
  assert.equal(run.exit, 0);
  assert.equal(run.files, undefined);
  assert.equal(run.stdout, 'scripts/tests/build-root.test.js\nscripts/tests/build-unit.test.js\n');
  assert.match(run.stderr, /^selected 2 of 4 stamped test files by area=build$/m);
});

// The runner itself, over a plugin tree on disk: a passing stamped file, a failing one (`area=teardown`) and an unstamped passing one. Each run
// is a process of its own whose temp folder is inside this test's own, so the suite it starts writes nowhere else.
function runnerOver(root, args) {
  const tmp = makeTempDir('run-tests-select-');
  const env = withTempDir({ ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' }, tmp);
  delete env.NODE_TEST_CONTEXT;
  const program = `process.exit(require(${JSON.stringify(path.join(__dirname, '..', 'run-tests.js'))}).main(['node', 'run-tests.js', ...JSON.parse(process.argv[1])], { testsRoot: ${JSON.stringify(root)} }))`;
  const result = spawnSync(process.execPath, ['-e', program, JSON.stringify(args)], { cwd: root, env, encoding: 'utf8', timeout: 120000 });
  return { status: result.status, out: `${result.stdout}${result.stderr}` };
}

function pluginTree() {
  const root = makeTempDir('run-tests-select-root-');
  const files = {
    'scripts/tests/build-root.test.js': `${stamp('build', 'root', 'behaviour')}require('node:test')('ran build-root', () => {});\n`,
    'engine/tests/teardown-entry.test.js': `${stamp('teardown', 'entry', 'behaviour')}require('node:test')('ran teardown-entry', () => { throw new Error('planted failure'); });\n`,
    'scripts/tests/old.test.js': "'use strict';\nrequire('node:test')('ran old', () => {});\n",
  };
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.join(root, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return root;
}

test('the runner runs only the selected files, fails on a failing one exactly as the full run does, and the full run is unchanged', () => {
  const root = pluginTree();

  const full = runnerOver(root, []);
  assert.equal(full.status, 1, full.out);
  assert.match(full.out, /=== plugin node:test \(3 files\) ===\n/);
  for (const name of ['ran build-root', 'ran teardown-entry', 'ran old']) assert.ok(full.out.includes(name), `the full run ran ${name}`);
  assert.doesNotMatch(full.out, /selected|merge gate|NOTE/, 'a full run says nothing of a selection');

  const build = runnerOver(root, ['--area', 'build']);
  assert.equal(build.status, 0, build.out);
  assert.match(build.out, /=== plugin node:test \(1 files\) ===\nselected 1 of 2 stamped test files by area=build\n1 test file carries no valid stamp/);
  assert.ok(build.out.includes('ran build-root'));
  assert.ok(!build.out.includes('ran teardown-entry') && !build.out.includes('ran old'), 'only the selected file ran');
  assert.match(build.out, /=== regression summary ===\n {2}PASS {2}plugin node:test\n[\s\S]* {2}NOTE {2}selected by area=build: not the merge gate/);

  const teardown = runnerOver(root, ['--area', 'teardown', '--layer', 'entry']);
  assert.equal(teardown.status, 1, teardown.out);
  assert.match(teardown.out, / {2}FAIL {2}plugin node:test\n/);
  assert.ok(teardown.out.includes('planted failure'));
});

test('the runner refuses a root missing either test folder, rather than run what it found and pass', () => {
  const root = pluginTree();
  fs.rmSync(path.join(root, 'engine'), { recursive: true });
  const run = runnerOver(root, []);
  assert.equal(run.status, 2, run.out);
  assert.ok(run.out.includes(`no test files under ${path.join(root, 'engine', 'tests')}`), run.out);
  assert.doesNotMatch(run.out, /=== plugin node:test|ran build-root/, 'nothing ran');
});

test('on the real suite, --list prints the stamped files of an area in the runner\'s order and runs nothing, and an unknown label exits 2', () => {
  const runner = path.join(__dirname, '..', 'run-tests.js');
  const opts = { cwd: TESTS_ROOT, encoding: 'utf8', timeout: 60000, env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' } };
  // `gates` has files in both scripts/tests and engine/tests, so the order is checked across the two folders: the runner's own discovery
  // (scripts/tests, then engine/tests, each sorted), not the stamp map's single sorted list.
  const listed = spawnSync(process.execPath, [runner, '--area', 'gates', '--list'], opts);
  assert.equal(listed.status, 0, listed.stderr);
  const files = listed.stdout.split('\n').filter(Boolean);
  const discovered = [...pluginTestFiles(path.join(TESTS_ROOT, 'scripts', 'tests')), ...pluginTestFiles(path.join(TESTS_ROOT, 'engine', 'tests'), path.join('engine', 'tests'))];
  const gates = discovered.filter((file) => stamps.readStamp(fs.readFileSync(path.join(TESTS_ROOT, file), 'utf8')).stamp?.area === 'gates');
  assert.ok(gates.some((file) => file.startsWith(`scripts${path.sep}`)) && gates.some((file) => file.startsWith(`engine${path.sep}`)), 'gates has files in both folders');
  assert.deepEqual(files, gates);
  assert.match(listed.stderr, new RegExp(`^selected ${files.length} of \\d+ stamped test files by area=gates$`, 'm'));
  assert.match(listed.stderr, /^\d+ test files carry no valid stamp and were not considered/m);
  assert.doesNotMatch(listed.stdout + listed.stderr, /=== plugin node:test/);

  const unknown = spawnSync(process.execPath, [runner, '--area', 'teardwon'], opts);
  assert.equal(unknown.status, 2);
  assert.equal(unknown.stdout, '');
  assert.ok(unknown.stderr.startsWith(`unknown area "teardwon": the area labels are ${LABELS.area.join(', ')}`), unknown.stderr);
});
