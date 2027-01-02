'use strict'; // @test area=support layer=unit kind=behaviour
// helpers/nested-test-run.js bounds a test run started from inside a test: a run that TIMES OUT is ended with its whole process tree and started once more, and a
// second time-out fails; a run that ends, however it ends, is answered as it ended and never started again.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { runNestedTestRun } = require('../helpers/nested-test-run.js');
const { untilPidGone } = require('../helpers/pid-gone.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');

// Short enough to keep these tests quick, long enough for a Node that only prints and exits to finish on a loaded runner.
const LIMIT_MS = 5000;

// Counts its starts in `<count>`. `hang-first` hangs on its first start and ends on the next, `hang` always hangs, `exit` exits 3. A start that hangs first starts a
// grandchild that holds the same pipes and never ends, as a node:test coordinator's workers do, and records its pid.
const CHILD = `
  const fs = require('node:fs');
  const [count, mode] = process.argv.slice(1);
  const n = (fs.existsSync(count) ? Number(fs.readFileSync(count, 'utf8')) : 0) + 1;
  fs.writeFileSync(count, String(n));
  console.log('start ' + n);
  if (mode === 'exit') process.exit(3);
  if (mode === 'hang' || n === 1) {
    const held = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
    fs.writeFileSync(count + '.pid' + n, String(held.pid));
    console.log('hanging ' + n);
    setInterval(() => {}, 1000);
  } else {
    console.log('ended ' + n);
  }
`;

function start(t, mode) {
  const dir = makeTempDir('nested-run-');
  const count = path.join(dir, 'count');
  const notes = [];
  const context = { diagnostic: (message) => { notes.push(message); t.diagnostic(message); } };
  const run = runNestedTestRun(context, ['-e', CHILD, count, mode], { cwd: dir, limitMs: LIMIT_MS, label: `child (${mode})` });
  const starts = () => Number(fs.readFileSync(count, 'utf8'));
  const held = (n) => Number(fs.readFileSync(`${count}.pid${n}`, 'utf8'));
  return { run, notes, starts, held };
}

test('a run that hangs on its first start and ends on the second passes, with one diagnostic that holds what the first printed', async (t) => {
  const { run, notes, starts, held } = start(t, 'hang-first');
  const result = await run;
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^start 2\r?\nended 2\r?\n$/);
  assert.equal(starts(), 2);
  assert.equal(notes.length, 1);
  assert.match(notes[0], /^child \(hang-first\) timed out on attempt 1 of 2: no end within 5 s \(ended after \d+ s with its whole process tree, \w+\)/);
  assert.match(notes[0], /Last stdout:\r?\nstart 1\r?\nhanging 1/);
  assert.match(notes[0], /Starting it once more/);
  await untilPidGone(held(1), 10000);
});

test('a run that hangs on both starts fails with what both printed, and neither tree is left running', async (t) => {
  const { run, notes, starts, held } = start(t, 'hang');
  const error = await run.then(() => assert.fail('a second time-out must fail'), (e) => e);
  assert.match(error.message, /^child \(hang\) timed out on all 2 attempts\./);
  assert.match(error.message, /timed out on attempt 1 of 2[\s\S]*Last stdout:\r?\nstart 1\r?\nhanging 1/);
  assert.match(error.message, /timed out on attempt 2 of 2[\s\S]*Last stdout:\r?\nstart 2\r?\nhanging 2/);
  assert.equal(starts(), 2);
  assert.equal(notes.length, 1, 'the first time-out is a diagnostic; the second is the failure');
  await untilPidGone(held(1), 10000);
  await untilPidGone(held(2), 10000);
});

test('a run that ends with a non-zero exit is answered as it ended and not started again', async (t) => {
  const { run, notes, starts } = start(t, 'exit');
  const result = await run;
  assert.equal(result.status, 3);
  assert.match(result.stdout, /^start 1\r?\n$/);
  assert.equal(starts(), 1);
  assert.deepEqual(notes, []);
});
