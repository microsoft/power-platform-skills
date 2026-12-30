'use strict'; // @test area=support layer=unit kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// record-ungated-sdk-trace.js as a check and as a recorder. With `--check` it compares the trace it records with the fixture and
// writes nothing: a check that rewrote the committed fixture would hide the very difference it is run to find, and leave the
// working tree changed. Without it, it writes the fixture as it always has. `--fixture <path>` aims either mode at a scratch copy,
// so these tests never write the committed file.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { BASE_COMMIT, loadBaseCompat } = require('../helpers/ungated-sdk-trace.js');

const SCRIPT = path.join(SORTED_TESTS_DIR, 'record-ungated-sdk-trace.js');
const FIXTURE = path.join(SORTED_TESTS_DIR, 'fixtures', 'ungated-sdk-trace.json');
const PLUGIN = path.join(PLUGIN_ROOT);

// The recorder reads the old module from git; a shallow clone cannot show that commit, and the recorder then refuses to run.
const skip = loadBaseCompat(makeTempDir('ungated-trace-probe-')) ? false : `git cannot show ${BASE_COMMIT} in this clone`;

const record = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: PLUGIN, encoding: 'utf8', timeout: 120000 });
const stamp = (file) => ({ bytes: fs.readFileSync(file), mtimeMs: fs.statSync(file).mtimeMs });

// The committed fixture, with one value of its second line changed: what a fixture recorded from another module looks like.
function alteredCopy() {
  const file = path.join(makeTempDir('ungated-trace-'), 'trace.json');
  const text = fs.readFileSync(FIXTURE, 'utf8');
  const altered = text.replace(`"source": "${BASE_COMMIT}"`, '"source": "0000000"');
  assert.notEqual(altered, text);
  fs.writeFileSync(file, altered);
  return file;
}

test('--check on the committed fixture exits 0 and leaves its bytes and time as they were', { skip }, () => {
  const before = stamp(FIXTURE);
  const run = record('--check');
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(stamp(FIXTURE), before);
});

test('--check on a fixture that differs exits 1, names the first difference, and writes neither that file nor the committed one', { skip }, () => {
  const scratch = alteredCopy();
  const [scratchBefore, committedBefore] = [stamp(scratch), stamp(FIXTURE)];
  const run = record('--check', '--fixture', scratch);
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stderr, /line 2/);
  assert.match(run.stderr, /0000000/);
  assert.deepEqual(stamp(scratch), scratchBefore);
  assert.deepEqual(stamp(FIXTURE), committedBefore);
});

test('without --check the recorder writes the trace, here to the copy --fixture names, and leaves the committed fixture alone', { skip }, () => {
  const scratch = alteredCopy();
  const committedBefore = stamp(FIXTURE);
  const run = record('--fixture', scratch);
  assert.equal(run.status, 0, run.stderr);
  // The recorder writes LF; git may have checked the committed file out with CRLF.
  assert.equal(fs.readFileSync(scratch, 'utf8'), fs.readFileSync(FIXTURE, 'utf8').replace(/\r\n/g, '\n'));
  assert.deepEqual(stamp(FIXTURE), committedBefore);
});

test('an argument the recorder does not know is refused before anything is recorded or written', () => {
  const committedBefore = stamp(FIXTURE);
  const run = record('--chek');
  assert.equal(run.status, 2);
  assert.match(run.stderr, /unknown argument --chek/);
  assert.deepEqual(stamp(FIXTURE), committedBefore);
});
