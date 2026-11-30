'use strict';
// The live parity runner (run-route-parity-live.js) passes only when route-parity.live.js reported exactly its two tests and every
// one of them ran. Here the runner is driven through the real suite launcher over a stand-in live file of its own making, so what is
// counted is what node:test reported: a test skipped, a todo, one missing or one more each fail the run.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { main, runCounted, LIVE_TESTS } = require('./run-route-parity-live.js');

// A stand-in for route-parity.live.js: one empty test per entry, with that entry as its options ({ skip }, { todo } or none).
function liveFile(options) {
  const file = path.join(makeTempDir('parity-live-runner-'), 'live.fixture.js');
  const tests = options.map((o, i) => `test('live ${i + 1}', ${JSON.stringify(o)}, () => {});`);
  fs.writeFileSync(file, ["'use strict';", "const test = require('node:test');", ...tests, ''].join('\n'));
  return file;
}
function runOver(options) {
  const file = liveFile(options);
  const files = [];
  let said = '';
  const status = main({ skipReason: false, run: (given, o) => { files.push(given); return runCounted([file], { ...o, stdio: 'pipe' }); }, write: (text) => { said += text; } });
  assert.deepEqual(files, [[path.join('scripts', 'tests', 'route-parity.live.js')]], 'the runner runs only the live file');
  return { status, said };
}

test('the live parity runner holds the live file at exactly two tests', () => {
  assert.equal(LIVE_TESTS, 2);
  const source = fs.readFileSync(path.join(__dirname, 'route-parity.live.js'), 'utf8');
  assert.equal(source.match(/^test\(/gm).length, LIVE_TESTS, 'route-parity.live.js declares that many top-level tests');
});

test('the live parity runner passes when exactly two tests ran, none skipped and none todo', () => {
  const { status, said } = runOver([{}, {}]);
  assert.match(said, /PASS {2}exactly 2 live tests, every one run \(found 2: 2 run, 0 skipped, 0 todo\)/);
  assert.equal(status, 0, said);
});

for (const [what, options, found] of [
  ['one of the two is skipped', [{}, { skip: 'recordings are not here' }], 'found 2: 1 run, 1 skipped, 0 todo'],
  ['one of the two is a todo', [{}, { todo: true }], 'found 2: 1 run, 0 skipped, 1 todo'],
  ['one is found', [{}], 'found 1: 1 run, 0 skipped, 0 todo'],
  ['three are found', [{}, {}, {}], 'found 3: 3 run, 0 skipped, 0 todo'],
]) {
  test(`the live parity runner fails when ${what}, though node:test passes the run`, () => {
    const { status, said } = runOver(options);
    assert.match(said, /PASS {2}route parity, live/, 'node:test passed the run');
    assert.match(said, new RegExp(`FAIL {2}exactly 2 live tests, every one run \\(${found.replace(/[()]/g, '\\$&')}\\)`));
    assert.equal(status, 1, said);
  });
}
