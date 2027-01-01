'use strict'; // @test area=support layer=unit kind=behaviour
// posix-cells.js lists the tests that skip on Windows and must run on Linux or macOS, and, on those cells, fails a run in which one
// of them did not run. The list is checked against the sources here; the runner is driven through the real suite launcher over a
// stand-in test file, with the platform it judges for given, so a skip it must refuse is seen on any machine.
const { TESTS_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { CELLS, ACCOUNT_CELLS, scan, scanSource, verdictOf, main } = require('../posix-cells.js');

test('the list is every test in scripts/tests and engine/tests that skips on Windows and runs on Linux or macOS', () => {
  const { cells, issues } = scan();
  assert.deepEqual(issues, []);
  assert.deepEqual(cells, CELLS, 'a test that skips on Windows is listed in posix-cells.js CELLS, and a listed one still skips there');
});

test('each test whose skip the account decides is declared under its listed name in its file, and is not also a platform cell', () => {
  for (const cell of ACCOUNT_CELLS) {
    assert.ok(!CELLS.some((c) => c.file === cell.file && c.name === cell.name), `${cell.name} is listed once`);
    const text = fs.readFileSync(path.join(TESTS_ROOT, cell.file), 'utf8');
    // A name written in place, or made in a loop: test(`DECLARED DIFFERENCE — ${name}: …`) over an object whose key gives `${name}`.
    const declared = [...text.matchAll(/\btest\(\s*(['`])((?:\\.|(?!\1)[^\\])*)\1/g)].some(([, , written]) => {
      if (written === cell.name) return true;
      const parts = written.split(/\$\{[^}]*\}/);
      if (parts.length !== 2 || !cell.name.startsWith(parts[0]) || !cell.name.endsWith(parts[1])) return false;
      return text.includes(`'${cell.name.slice(parts[0].length, cell.name.length - parts[1].length)}': {`);
    });
    assert.ok(declared, `${cell.file} declares "${cell.name}"`);
  }
});

test('a test that skips on Windows and is not listed is found, in a file the list already covers', () => {
  const file = path.join('scripts', 'tests', 'hosts/temp-workspace.test.js');
  const planted = "\ntest('planted: only a POSIX cell runs this', { skip: process.platform === 'win32' && 'POSIX only' }, () => {});\n";
  const { cells } = scan({ read: (f) => fs.readFileSync(path.join(TESTS_ROOT, f), 'utf8') + (f === file ? planted : '') });
  assert.deepEqual(cells.filter((c) => !CELLS.some((l) => l.file === c.file && l.name === c.name)),
    [{ file: 'scripts/tests/hosts/temp-workspace.test.js', name: 'planted: only a POSIX cell runs this', runsOn: ['linux', 'darwin'] }]);
});

test('the scan reads each way a test is skipped by the platform, and leaves out what is not the platform\'s or skips only elsewhere', () => {
  const source = [
    "const os = require('node:os');",
    "const WINDOWS = process.platform === 'win32';",
    "const POSIX = !WINDOWS;",
    "const onlyPosix = { skip: !POSIX && 'POSIX modes' };",
    "const skip = recordingsSkip('x');",
    "const rootCanWrite = POSIX && process.getuid() === 0;",
    'function cannot(t, reason) { t.skip(reason); }',
    "test('in place', { skip: WINDOWS && 'signals' }, () => {});",
    "test('named object', onlyPosix, () => {});",
    "test('spread object', { ...onlyPosix, timeout: 5 }, () => {});",
    "test('and an unknown', { skip: (!POSIX && 'modes') || (someFlag && 'other') }, () => {});",
    "for (const s of ['SIGINT']) test(`by ${s}, in a loop`, { skip: os.platform() === 'win32' }, () => {});",
    "test('in the body', (t) => { if (process.platform === 'win32') return t.skip('no bits'); });",
    "test('through a helper', async (ctx) => { if (process.platform !== 'linux') { cannot(ctx, 'proc'); return; } });",
    "test('Windows only', { skip: !WINDOWS && 'acl' }, () => {});",
    "test('root only', { skip: rootCanWrite && 'root' }, () => {});",
    "test('recordings', { skip }, () => {});",
    "test('an unrelated if', (t) => { if (WINDOWS) { t.diagnostic('x'); } });",
    "for (const [how, skip] of [['as a child', process.platform === 'win32' && 'ends with it'], ['detached', false]]) test(`kept (${how})`, { skip }, () => {});",
    "for (const kind of KINDS) test(`unseen ${kind}`, { skip: WINDOWS && 'no modes' }, () => {});",
  ].join('\n');
  const both = ['linux', 'darwin'];
  assert.deepEqual(scanSource(source, path.join('scripts', 'tests', 'f.test.js')), {
    issues: [],
    cells: [
      { file: 'scripts/tests/f.test.js', name: 'in place', runsOn: both },
      { file: 'scripts/tests/f.test.js', name: 'named object', runsOn: both },
      { file: 'scripts/tests/f.test.js', name: 'spread object', runsOn: both },
      { file: 'scripts/tests/f.test.js', name: 'and an unknown', runsOn: both },
      { file: 'scripts/tests/f.test.js', name: 'by SIGINT, in a loop', runsOn: both },
      { file: 'scripts/tests/f.test.js', name: 'in the body', runsOn: both },
      { file: 'scripts/tests/f.test.js', name: 'through a helper', runsOn: ['linux'] },
      { file: 'scripts/tests/f.test.js', name: 'kept (as a child)', runsOn: both },
      { file: 'scripts/tests/f.test.js', name: 'unseen ${}', runsOn: both },
    ],
  });
  assert.match(scanSource("const name = 'x';\ntest(name, { skip: process.platform === 'win32' }, () => {});", 'g.test.js').issues[0], /g\.test\.js:2: .*name that is not a string or template/);
  assert.match(scanSource("test('never', { skip: process.platform !== 'none' }, () => {});", 'h.test.js').issues[0], /"never" skips on every platform/);
});

// A stand-in test file: one empty test per name, with the options given for it.
function testFile(tests) {
  const file = path.join(makeTempDir('posix-cells-'), 'cells.fixture.js');
  fs.writeFileSync(file, ["'use strict';", "const test = require('node:test');", ...Object.entries(tests).map(([name, o]) => `test(${JSON.stringify(name)}, ${JSON.stringify(o)}, () => {});`), ''].join('\n'));
  return file;
}
function runOver(file, cells, platform = 'linux') {
  const { runWithResults } = require('../helpers/test-results.js');
  const { runPluginSuite } = require('../../run-tests.js');
  let said = '';
  let ran = null;
  const status = main({ platform, cells, run: (files, o) => { ran = files; return runWithResults(files, { ...o, stdio: 'pipe', run: runPluginSuite }); }, write: (text) => { said += text; } });
  return { status, said, ran };
}

test('on a POSIX cell the runner passes when every listed test meant for it ran, and does not require one meant for the other', () => {
  const file = testFile({ 'runs': {}, 'Linux only': { skip: 'reads /proc' } });
  const { status, said, ran } = runOver(file, [{ file, name: 'runs', runsOn: ['linux', 'darwin'] }, { file, name: 'Linux only', runsOn: ['linux'] }], 'darwin');
  assert.deepEqual(ran, [file]);
  assert.match(said, /PASS {2}every one of the 1 listed test\(s\) meant for darwin ran \(0 did not\)/);
  assert.equal(status, 0, said);
});

test('on a POSIX cell the runner fails when a listed test is skipped there, though node:test passes the run', () => {
  const file = testFile({ 'runs': {}, 'planted skip': { skip: 'skipped on POSIX' } });
  const { status, said } = runOver(file, [{ file, name: 'runs', runsOn: ['linux'] }, { file, name: 'planted skip', runsOn: ['linux'] }]);
  assert.match(said, /PASS {2}the 1 file\(s\) that hold the POSIX tests/, 'node:test passed the run');
  assert.match(said, /: "planted skip" was skipped: skipped on POSIX/);
  assert.match(said, /FAIL {2}every one of the 2 listed test\(s\) meant for linux ran \(1 did not\)/);
  assert.equal(status, 1, said);
});

test('a listed test that is not found, is todo or failed is refused; a test made in a loop is matched by its name\'s pattern', () => {
  const file = 'scripts/tests/x.test.js';
  const at = (name, o = {}) => ({ name, file, skip: false, todo: false, passed: true, ...o });
  const cells = [{ file, name: 'by ${}, in a loop', runsOn: ['linux'] }, { file, name: 'gone', runsOn: ['linux'] }, { file, name: 'later', runsOn: ['linux'] }];
  const { required, problems } = verdictOf(cells, [at('by SIGINT, in a loop'), at('by SIGTERM, in a loop', { passed: false }), at('later', { todo: true }), at('gone', { file: 'scripts/tests/y.test.js' })], 'linux');
  assert.equal(required, 3);
  assert.deepEqual(problems, [`${file}: "by \${}, in a loop" failed`, `${file}: "gone" was not run`, `${file}: "later" is todo`]);
});

test('on Windows the runner fails without running anything: every listed test skips there', () => {
  let said = '';
  const status = main({ platform: 'win32', run: () => assert.fail('nothing is run'), write: (text) => { said += text; } });
  assert.match(said, /FAIL {2}the listed tests run on linux and darwin; this is win32/);
  assert.equal(status, 1);
});

// node:test reports a file as the loader found it, through every link (on macOS the temp folder /var/folders/… is /private/var/folders/…):
// a listed file named through a linked folder is still the file that ran.
test('a listed test whose file is named through a linked folder is matched to the file node:test reports', () => {
  const dir = makeTempDir('posix-cells-linked-');
  fs.mkdirSync(path.join(dir, 'real'));
  fs.writeFileSync(path.join(dir, 'real', 'x.test.js'), '');
  fs.symlinkSync(path.join(dir, 'real'), path.join(dir, 'link'), 'junction');
  const cells = [{ file: path.join(dir, 'link', 'x.test.js'), name: 'runs', runsOn: ['darwin'] }];
  const ran = [{ name: 'runs', file: fs.realpathSync(path.join(dir, 'real', 'x.test.js')), skip: false, todo: false, passed: true }];
  assert.deepEqual(verdictOf(cells, ran, 'darwin', dir), { required: 1, problems: [] });
});
