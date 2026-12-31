'use strict'; // @test area=support layer=entry kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// `node scripts/run-tests.js --area <a>[,<b>] [--layer <l>] [--kind <k>] [--list]` (helpers/test-select.js) runs only the stamped test files
// whose stamp matches every option given, a comma list matching any of its labels. It is a quicker loop for a change to one area, never the
// merge gate: unstamped files are never selected, and the full run, with none of these options, must stay exactly what it was. The first
// cases drive the selection over an in-memory tree; the last ones run the runner itself over a small tree on disk, with a planted failure.
const { TESTS_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { withTempDir, summarize, pluginTestFiles } = require('../../run-tests.js');
const { shardOption } = require('../helpers/test-shard.js');
const { selectedRun } = require('../helpers/test-select.js');
const { pickByChange, changesSince, folderOf, IN_REACH, PCF_OWN } = require('../helpers/test-changed.js');
const { foldersRead } = require('../../record-tree-readers.js');
const { LABELS, readStamp } = require('../helpers/test-stamp.js');
const stamps = require('../helpers/test-stamps.js');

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
  const lib = require('../helpers/test-stamp.js');
  assert.equal(stamps.readStamp, lib.readStamp);
  assert.equal(stamps.LABELS, lib.LABELS);
  assert.equal(stamps.TEMPLATE, lib.TEMPLATE);
});

test('with no --area, --layer or --kind there is no selection, and not one file is read: the full run is as it was', () => {
  const unread = () => assert.fail('a full run reads no test file to choose it');
  for (const args of [[], ['--shard=2/4'], ['--with-sdk', 'sdk']]) {
    assert.equal(selectedRun(args, FILES, unread, shardOption(args).shard), null, args.join(' '));
  }
});

test('files given by name run alone; a name or an option that is not known is refused, never answered with the full run', () => {
  const two = ['scripts/tests/build-root.test.js', 'scripts/tests/gates-root.test.js'];
  assert.deepEqual(filesOf('gates-root.test.js', 'evals/model-apps/suite/scripts/tests/build-root.test.js'), two);
  assert.deepEqual(filesOf('.\\scripts\\tests\\gates-root.test.js'), two.slice(1));
  assert.equal(select('--list', ...two).stdout, `${two.join('\n')}\n`);
  for (const [args, said] of [
    [['build-root.test.js', 'nope.test.js'], 'not a test file of this suite: nope.test.js'],
    [['build-root'], 'not a test file of this suite: build-root'],
    [['--chnaged'], 'unknown option --chnaged'],
    [['-h'], 'unknown option -h'],
    [['build-root.test.js', '--with-sdk', 'sdk'], 'a selected run covers the plugin suite only'],
    [['--yes'], '--yes runs a --changed selection'],
  ]) {
    const run = select(...args);
    assert.equal(run.exit, 2, args.join(' '));
    assert.equal(run.files, undefined, args.join(' '));
    assert.ok(run.stderr.startsWith(said), `${args.join(' ')}: ${run.stderr}`);
  }
});

test('a long --changed selection says why and how long, and runs only with --yes', () => {
  const recorded = Object.keys(require('../helpers/test-durations.json').seconds);
  const files = recorded.map((file) => `scripts/tests/${file}`);
  const source = (file) => (files.includes(file) ? stamp('build', 'unit', 'behaviour') : TREE[file]);
  const answer = {
    base: '0123456789abcdef',
    changes: ['a.js', 'b.js'],
    picked: recorded.map((file, at) => ({ file, chain: at ? [file, 'a.js'] : [file, 'reads files of scripts, where b.js changed'] })),
    broad: [], unreached: [], outside: [], cores: 4,
    byChange: [['b.js', 1], ['a.js', recorded.length - 1]],
  };
  const run = (...args) => selectedRun(args, recorded, source, null, () => answer);
  const asked = run('--changed');
  assert.equal(asked.exit, 2);
  assert.equal(asked.files, undefined);
  assert.match(asked.stderr, /; about (\d+) of \1 recorded test minutes, about \d+ min on this machine\), nearest first$/m);
  assert.match(asked.stderr, new RegExp(`^why: ${recorded.length - 1} reach a changed file through requires and paths, 1 read a folder that holds one$`, 'm'));
  assert.match(asked.stderr, new RegExp(`^most picked by: a\\.js \\(${recorded.length - 1}\\), b\\.js \\(1\\)$`, 'm'));
  assert.match(asked.stderr, /^NOT RUN: these are \d+ recorded test minutes\. Add --yes/m);
  assert.equal(run('--changed', '--yes').files.length, recorded.length);
  assert.equal(run('--changed', '--list').exit, 0, '--list runs nothing, so it needs no --yes');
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
  assert.match(run.stderr, /^no stamped test file has area=gates kind=pin: .*docs\/test-map\.md/);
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
  assert.match(run.report, /^A selected run is not the merge gate: before a merge, run the whole suite, node scripts\/run-tests\.js with no file, --area, --layer, --kind or --changed\.$/m);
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
  const program = `process.exit(require(${JSON.stringify(path.join(SORTED_TESTS_DIR, '..', 'run-tests.js'))}).main(['node', 'run-tests.js', ...JSON.parse(process.argv[1])], { testsRoot: ${JSON.stringify(root)} }))`;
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

// Both runners refuse an option they do not know, so one a workflow passes and its runner does not take fails that job before a test runs.
test('the runners take every option the workflows pass them', () => {
  const dir = path.join(TESTS_ROOT, '..', '..', '..', '.github', 'workflows');
  // `run: node scripts/run-tests.js --shard=${{ matrix.shard }}/${{ ... }} ${{ ... && '--skip-two-cell-files' || '' }}`: each option
  // on the line is passed in some cell, so all are given at once. --shard's value is an expression, and any part stands for it.
  const calls = fs.readdirSync(dir).filter((name) => /^(?:model-apps|pcf)/.test(name)).flatMap((name) => fs.readFileSync(path.join(dir, name), 'utf8')
    .split(/\r?\n/).filter((line) => !line.trim().startsWith('#'))
    .map((line) => /\bnode (?:[\w./-]*\/)?run-tests\.js\b(.*)$/.exec(line)).filter(Boolean)
    .map(([, rest]) => ({ name, args: (rest.match(/--[a-z][\w-]*/g) || []).map((option) => (option === '--shard' ? '--shard=1/4' : option)) })));
  for (const option of ['--shard=1/4', '--skip-two-cell-files', '--oracles']) assert.ok(calls.some((call) => call.args.includes(option)), `a workflow passes ${option}`);
  const root = pluginTree();
  for (const { name, args } of calls) {
    if (name.startsWith('pcf')) {
      const run = args.length ? select(...args) : null;
      assert.ok(!run || run.exit !== 2, `${name}: ${args.join(' ')}: ${run && run.stderr}`);
      continue;
    }
    // --oracles reads the real suite's files, so it is listed there; every other call runs the runner over the small tree.
    const run = args.includes('--oracles') ? runnerOver(TESTS_ROOT, [...args, '--list']) : runnerOver(root, args);
    assert.notEqual(run.status, 2, `${name}: ${args.join(' ')}: ${run.out}`);
    assert.doesNotMatch(run.out, /unknown option|unexpected argument/, `${name}: ${args.join(' ')}`);
  }
});

test('the runner refuses a root missing either test folder, rather than run what it found and pass', () => {
  const root = pluginTree();
  fs.rmSync(path.join(root, 'engine'), { recursive: true });
  const run = runnerOver(root, []);
  assert.equal(run.status, 2, run.out);
  assert.ok(run.out.includes(`no test files under ${path.join(root, 'engine', 'tests')}`), run.out);
  assert.doesNotMatch(run.out, /=== plugin node:test|ran build-root/, 'nothing ran');
});

// --changed (helpers/test-changed.js, test-impact.js): a checkout in memory. `test/x` below is a file of the suite's scripts/tests.
const PLUG = 'plugins/model-apps';
const SUITE_DIR = 'evals/model-apps/suite';
const inTests = (name) => `${SUITE_DIR}/scripts/tests/${name}`;
const REQUIRE = (spec) => `require('../../../../../plugins/model-apps/${spec}')`;
const CHECKOUT = {
  [`${PLUG}/scripts/entry.js`]: "module.exports = () => require('./lazy.js');\n",
  [`${PLUG}/scripts/lazy.js`]: "module.exports = require('./lib/leaf.js');\n",
  [`${PLUG}/scripts/lib/leaf.js`]: 'module.exports = 1;\n',
  [`${PLUG}/scripts/cli.js`]: '\n',
  [`${PLUG}/scripts/lonely.js`]: '\n',
  [`${PLUG}/references/guide.md`]: '# Guide\n',
  [inTests('direct.test.js')]: `${stamp('build', 'unit', 'behaviour')}${REQUIRE('scripts/lib/leaf.js')};\n`,
  [inTests('through.test.js')]: `${stamp('gates', 'root', 'behaviour')}${REQUIRE('scripts/entry.js')};\n`,
  [inTests('child.test.js')]: `${stamp('cli', 'entry', 'behaviour')}const SCRIPTS = path.join(PLUGIN_ROOT, 'scripts');\nspawnSync(process.execPath, [path.join(SCRIPTS, 'cli.js')]);\n`,
  [inTests('fixture.test.js')]: `${stamp('cli', 'recorded', 'golden')}const GOLDEN = path.join(__dirname, 'golden', 'cli');\nfs.readFileSync(path.join(GOLDEN, name));\n`,
  [inTests('doc.test.js')]: `${stamp('features', 'unit', 'guard')}fs.readFileSync(path.join(PLUGIN_ROOT, 'references', 'guide.md'));\n`,
  [inTests('helper.test.js')]: `${stamp('support', 'unit', 'behaviour')}require('./helpers/kit.js');\n`,
  [inTests('helpers/kit.js')]: "const recorded = 'recorded/kit.json';\n",
  [inTests('recorded/kit.json')]: '{}\n',
  [inTests('golden/cli/one.txt')]: 'one\n',
  [inTests('guard.test.js')]: `${stamp('architecture', 'unit', 'guard')}for (const file of listSources(path.join(PLUGIN_ROOT, 'scripts'))) check(file);\n`,
};
// The record of the in-memory checkout: the one test that reads names it computes reads nothing the graph does not show.
const KNOWN = { 'scripts/tests/fixture.test.js': '' };
const pick = (changed, extra = {}, options = {}) => {
  const files = { ...CHECKOUT, ...extra };
  return pickByChange({
    files: [...new Set([...Object.keys(files), ...changed])],
    changed,
    tests: Object.keys(files).filter((file) => file.endsWith('.test.js') && files[file] !== undefined).sort(),
    read: (file) => files[file] ?? '',
    readers: KNOWN,
    ...options,
  });
};
const names = (found) => found.picked.map((one) => one.file.slice(inTests('').length));

test('--changed picks the tests that reach a change through a require, a lazy one included, nearest first, then the whole-tree guards', () => {
  const found = pick([`${PLUG}/scripts/lib/leaf.js`]);
  assert.deepEqual(names(found), ['direct.test.js', 'through.test.js', 'guard.test.js']);
  assert.deepEqual(found.picked[1].chain.slice(1), [`${PLUG}/scripts/entry.js`, `${PLUG}/scripts/lazy.js`, `${PLUG}/scripts/lib/leaf.js`]);
  assert.match(found.picked[2].chain[1], /^reads the whole tree/);
  assert.deepEqual([found.unreached, found.broad], [[], []]);
});

test('--changed follows a script a test starts, a fixture or golden folder, a recording a helper names, a doc and a helper', () => {
  const cases = {
    [`${PLUG}/scripts/cli.js`]: ['child.test.js', 'guard.test.js'],
    [inTests('golden/cli/one.txt')]: ['fixture.test.js'],
    [inTests('recorded/kit.json')]: ['helper.test.js'],
    [`${PLUG}/references/guide.md`]: ['doc.test.js', 'guard.test.js'],
    [inTests('helpers/kit.js')]: ['helper.test.js'],
    [inTests('child.test.js')]: ['child.test.js'],
  };
  for (const [changed, picked] of Object.entries(cases)) assert.deepEqual(names(pick([changed])), picked, changed);
});

test('--changed follows a require of a path call that leaves the extension out, as a hook loads its helpers', () => {
  const hook = `${PLUG}/scripts/hook.js`;
  for (const source of [
    "const ROOT = path.resolve(__dirname, '..');\nrequire(path.join(ROOT, 'scripts', 'lib', 'leaf'));\n",
    "const HELPER = path.join(__dirname, 'lib', 'leaf');\nrequire(HELPER);\n",
  ]) {
    const found = pick([`${PLUG}/scripts/lib/leaf.js`], {
      [hook]: source,
      [inTests('hook.test.js')]: `${stamp('cli', 'unit', 'behaviour')}${REQUIRE('scripts/hook.js')};\n`,
    });
    assert.ok(names(found).includes('hook.test.js'), source);
  }
});

test('a test recorded as reading files it does not name is picked on a change in a folder it reads, and on no other', () => {
  const readers = { ...KNOWN, 'scripts/tests/helper.test.js': 'references suite' };
  assert.deepEqual(names(pick([`${PLUG}/references/guide.md`], {}, { readers })), ['doc.test.js', 'guard.test.js', 'helper.test.js']);
  assert.ok(names(pick([inTests('child.test.js')], {}, { readers })).includes('helper.test.js'), 'a changed test is a change in the suite');
  assert.ok(!names(pick([`${PLUG}/scripts/cli.js`], {}, { readers })).includes('helper.test.js'));
  // The record names test files that exist: a moved or removed one would silently run on every change.
  const record = require('../helpers/tree-readers.json');
  assert.deepEqual([...Object.keys(record.readers), ...Object.keys(record.byHand)].filter((file) => !fs.existsSync(path.join(TESTS_ROOT, file))), []);
  assert.deepEqual(Object.keys(record.pcf).filter((file) => !fs.existsSync(path.join(TESTS_ROOT, '..', '..', '..', 'plugins', 'pcf', file))), []);
});

test('a test that reads what the graph does not show runs on every change until tree-readers.json says what it reads', () => {
  const planted = { [inTests('planted.test.js')]: `${stamp('build', 'unit', 'behaviour')}fs.readFileSync(process.cwd() + name);\n` };
  const found = pick([`${PLUG}/scripts/cli.js`], planted);
  assert.deepEqual(names(found), ['child.test.js', 'guard.test.js', 'planted.test.js']);
  assert.deepEqual(found.unknown, [inTests('planted.test.js')]);
  assert.match(found.picked[2].chain[1], /^always: not in tree-readers\.json, and it reads a path it computes$/);
  assert.ok(!names(pick([`${PLUG}/scripts/cli.js`], planted, { readers: { ...KNOWN, 'scripts/tests/planted.test.js': '' } })).includes('planted.test.js'));
  // The generator records the folders of what a test read and the graph does not lead it to.
  const files = new Set([`${PLUG}/scripts/a.js`, `${PLUG}/engine/b.js`, `${PLUG}/references/c.md`]);
  const rows = [`R ${PLUG}/scripts/a.js`, `R ${PLUG}/engine/b.js`, `D ${PLUG}/references`, 'R not/ours.js'];
  assert.equal(foldersRead(rows, { files, reaches: (file) => file.endsWith('a.js'), folderOf }), 'engine references');
});

test('--changed names a changed file no test reaches, and still follows a removed one', () => {
  const lonely = pick([`${PLUG}/scripts/lonely.js`, 'docs/other.md', 'evals/model-apps/engine/tests/parity.test.js']);
  assert.deepEqual(lonely.unreached, [`${PLUG}/scripts/lonely.js`]);
  // A changed test of another runner is not a file that misses a test.
  assert.deepEqual(lonely.outside, ['docs/other.md', 'evals/model-apps/engine/tests/parity.test.js']);
  const removed = pick([`${PLUG}/scripts/lib/leaf.js`], { [`${PLUG}/scripts/lib/leaf.js`]: undefined });
  assert.ok(names(removed).includes('direct.test.js'));
  const gone = `${PLUG}/scripts/gone.js`;
  const found = pick([gone], { [inTests('direct.test.js')]: `${stamp('build', 'unit', 'behaviour')}${REQUIRE('scripts/gone.js')};\n` });
  assert.ok(names(found).includes('direct.test.js'), 'a require of a removed module still names it');
});

// The workflow runs on a path because some test compares or reads what is there. A path the selector left out was neither picked nor said:
// a change of the region router, which telemetry-lib-copy.test.js compares, picked every guard but that one. Each path of the filter is
// read from the workflow, and a change there must pick the test it is in the filter for.
test('a change on every path the workflow runs on picks the test that path is there for', () => {
  const repo = path.resolve(TESTS_ROOT, '..', '..', '..');
  const workflow = fs.readFileSync(path.join(repo, '.github', 'workflows', 'model-apps-script-tests.yml'), 'utf8');
  const block = /^ {8}paths:\r?\n((?: {12}.*\r?\n)+)/m.exec(workflow)[1];
  const paths = [...block.matchAll(/^ {12}- "([^"]+)"\r?$/gm)].map((m) => m[1]);
  assert.ok(paths.length > 50, `the filter is read: ${paths.length}`);
  const COPIES = inTests('architecture/pcf-copies.test.js');
  const TELEMETRY = inTests('architecture/telemetry-lib-copy.test.js');
  const RUNNER = inTests('support/run-tests.test.js');
  const RELEASE = inTests('support/release-check.test.js');
  const HOSTING = inTests('hosts/hosting-package-schema.test.js');
  // A folder of the filter: a file in it its test names or compares, and that test. A single file is a copy pcf shares, but for the last two.
  const FOLDERS = {
    'plugins/model-apps/**': [`${PLUG}/scripts/lib/telemetry/lib/events.js`, TELEMETRY],
    'evals/model-apps/**': [`${SUITE_DIR}/scripts/run-tests.js`, RUNNER],
    '.github/release-comparison/**': ['.github/release-comparison/spec-check.js', RELEASE],
    '.github/hosting-package/**': ['.github/hosting-package/engine-schema.js', HOSTING],
    'shared/telemetry/**': ['shared/telemetry/lib/events.js', TELEMETRY],
    'shared/skills/**': ['shared/skills/telemetry/telemetry-workflow.md', TELEMETRY],
    'plugins/power-pages/scripts/lib/telemetry/region/**': ['plugins/power-pages/scripts/lib/telemetry/region/region-resolver.js', TELEMETRY],
  };
  const guardOf = (name) => FOLDERS[name] || [name, name === '.github/workflows/model-apps-script-tests.yml' ? RUNNER : COPIES];
  assert.deepEqual(paths.filter((name) => name.includes('*') && !FOLDERS[name]), [], 'each folder of the filter has its test named here');
  const rows = paths.map((name) => [name, ...guardOf(name)]);
  const missing = rows.filter(([, file]) => !fs.existsSync(path.join(repo, file)) || !IN_REACH.test(file)).map(([name]) => name);
  assert.deepEqual(missing, [], 'each path is there, and within what the selector reads');
  const tests = [COPIES, TELEMETRY, RUNNER, RELEASE, HOSTING];
  const text = new Map();
  const read = (file) => { if (!text.has(file)) text.set(file, fs.readFileSync(path.join(repo, file), 'utf8')); return text.get(file); };
  const files = [...new Set([...tests, ...rows.map(([, file]) => file)])];
  const { readers, byHand } = require('../helpers/tree-readers.json');
  const known = Object.fromEntries([...Object.entries(readers), ...Object.entries(byHand)].map(([file]) => [file, `${readers[file] || ''} ${byHand[file] || ''}`.trim()]));
  const unpicked = rows.filter(([, file, guard]) => !pickByChange({ files, changed: [file], tests, read, readers: known }).picked.some((one) => one.file === guard)).map(([name]) => name);
  assert.deepEqual(unpicked, []);
  // pcf's runner: a change of its evals that no test of its suite reads has no test there, and is said to.
  const own = pickByChange({ files: ['evals/pcf/evals.json'], changed: ['evals/pcf/evals.json'], tests: [], read: () => '', readers: {}, own: PCF_OWN, plugin: 'plugins/pcf', root: 'plugins/pcf' });
  assert.deepEqual([own.unreached, own.outside], [['evals/pcf/evals.json'], []]);
});

test('a file more than the broad share of the tests reach is said to reach nearly every test, and every test that reaches it is picked', () => {
  const found = pick([`${PLUG}/scripts/lib/leaf.js`], {}, { broadShare: 0.1 });
  assert.deepEqual(names(found), ['direct.test.js', 'through.test.js', 'guard.test.js']);
  assert.deepEqual(found.broad, [{ file: `${PLUG}/scripts/lib/leaf.js`, reached: 2 }]);
});

test('--changed combines with the labels, --list, --shard and --why, and the report says what was not safe or not tested', () => {
  const files = ['scripts/tests/build-root.test.js', 'scripts/tests/gates-root.test.js', 'scripts/tests/build-unit.test.js'];
  const answer = {
    base: '0123456789abcdef',
    changes: ['plugins/model-apps/scripts/a.js', 'plugins/model-apps/scripts/b.js'],
    picked: files.map((file, distance) => ({ file, distance, chain: [file, 'plugins/model-apps/scripts/a.js'] })),
    broad: [{ file: 'plugins/model-apps/scripts/a.js', reached: 6 }],
    unreached: ['plugins/model-apps/scripts/b.js'],
    outside: [],
    unknown: ['scripts/tests/build-unit.test.js'],
  };
  const run = (...args) => selectedRun(args, FILES, (file) => TREE[file], shardOption(args).shard, (ref) => {
    assert.equal(ref, args.includes('--changed=main') ? 'main' : undefined);
    return answer;
  });
  const all = run('--changed');
  assert.deepEqual(all.files, files);
  for (const line of [/^changed since 0123456789ab: 2 files; selected 3 of 6 test files \(50%; .*\), nearest first$/m,
    /^NEARLY EVERY TEST: plugins\/model-apps\/scripts\/a\.js is reached by 6 of 6 .*the CI run of the whole suite is the gate/m,
    /^1 file is picked only because helpers\/tree-readers\.json does not know what it reads/m,
    /^NO TEST reaches 1 changed file .*\n {2}plugins\/model-apps\/scripts\/b\.js$/m, /^A selected run is not the merge gate/m]) assert.match(all.report, line);
  assert.match(all.note, /not the merge gate.*NO TEST reaches .*b\.js; nearly every test is reached by .*a\.js: the CI run is the gate$/);
  assert.deepEqual(run('--changed=main', '--layer', 'root').files, files.slice(0, 2));
  assert.equal(run('--changed', '--list').stdout, files.map((file) => `${file}\n`).join(''));
  assert.deepEqual(run('--changed', '--shard=1/3').files.length, 1);
  assert.match(run('--changed', '--why', '--list').stderr, /^ {2}scripts\/tests\/build-root\.test\.js: plugins\/model-apps\/scripts\/a\.js$[\s\S]*/m);
  const none = run('--changed', '--area', 'download');
  assert.equal(none.exit, 2);
  assert.match(none.stderr, /^no test file is selected for this change$/m);
});

test('a --changed that is not well formed is refused, and a failure to find the changes is its own message', () => {
  for (const [args, said] of [
    [['--changed', 'a', 'b'], 'unexpected argument "b": --changed takes one git ref'],
    [['--changed', '--changed'], '--changed is given twice'],
    [['--changed='], '--changed= needs a git ref'],
    [['--why', '--area', 'build'], '--why prints why --changed picked each file'],
    [['--changed', '--oracles'], '--oracles selects the files'],
    [['--changed', '--with-sdk', 'sdk'], 'a selected run covers the plugin suite only'],
    [['--change'], 'unknown option --change'],
  ]) {
    const run = selectedRun(args, FILES, (file) => TREE[file], null, () => assert.fail('nothing is looked up'));
    assert.equal(run.exit, 2, args.join(' '));
    assert.ok(run.stderr.startsWith(said), `${args.join(' ')}: ${run.stderr}`);
  }
  const failed = selectedRun(['--changed'], FILES, (file) => TREE[file], null, () => { throw new Error('no merge base'); });
  assert.equal(failed.exit, 2);
  assert.match(failed.stderr, /^no merge base\nUsage:/);
});

test('--changed reads the changes since the merge base from git: committed, working tree, untracked and removed files', () => {
  const root = makeTempDir('run-tests-select-git-');
  const git = (...args) => {
    const result = spawnSync('git', ['-c', 'user.name=maker', '-c', 'user.email=maker@contoso.com', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  const write = (name, text) => {
    fs.mkdirSync(path.join(root, path.dirname(name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  };
  git('init', '-q', '-b', 'main');
  for (const name of ['shared/kept.js', 'shared/edited.js', 'shared/removed.js']) write(name, '1\n');
  git('add', '.');
  git('commit', '-q', '-m', 'base');
  git('checkout', '-q', '-b', 'topic');
  write('shared/committed.js', '1\n');
  git('add', '.');
  git('commit', '-q', '-m', 'topic');
  write('shared/edited.js', '2\n');
  write('shared/new.js', '1\n');
  fs.rmSync(path.join(root, 'shared', 'removed.js'));
  const found = changesSince(root, 'main');
  assert.deepEqual(found.changed, ['shared/committed.js', 'shared/edited.js', 'shared/new.js', 'shared/removed.js']);
  assert.ok(found.files.includes('shared/removed.js') && found.files.includes('shared/kept.js'));
  assert.throws(() => changesSince(root, 'no-such-ref'), /--changed has no merge base of HEAD and no-such-ref/);
});

test('on the real suite, --list prints the stamped files of an area in the runner\'s order and runs nothing, and an unknown label exits 2', () => {
  const runner = path.join(SORTED_TESTS_DIR, '..', 'run-tests.js');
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
