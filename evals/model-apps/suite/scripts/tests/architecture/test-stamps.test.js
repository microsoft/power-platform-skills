'use strict'; // @test area=architecture layer=unit kind=guard
// Every test file carries a stamp on line 1 (area, layer and kind, from the lists in helpers/test-stamp.js), with no
// exception: a file without one would run in the full run and in no --area run. The fixtures below prove each rule bites on a
// tree of its own: an unstamped new file and a bad label each fail, naming the file and what to do.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs');
const { TESTS_ROOT } = require('../helpers/plugin-root.js');
const stamps = require('../helpers/test-stamps');

test('every test file is stamped', () => {
  assert.deepEqual(stamps.stampFindings(), []);
});

test('every eval test beside the suite is stamped, a new test folder included', () => {
  const evals = path.dirname(TESTS_ROOT);
  assert.deepEqual(stamps.stampFindings({ root: evals, files: stamps.evalTestFiles(evals) }), []);
  const root = tree({ 'new-eval/tests/plain.test.js': "'use strict';\n", 'suite/scripts/tests/own.test.js': "'use strict';\n" });
  const files = stamps.evalTestFiles(root);
  assert.deepEqual(stamps.stampFindings({ root, files }), [`new-eval/tests/plain.test.js has no stamp: make line 1 ${stamps.TEMPLATE}`]);
});

test('a suite test outside the folder of its area fails, saying where it goes', () => {
  assert.deepEqual(stamps.placementFindings(), []);
  const stamped = (area) => `'use strict'; // @test area=${area} layer=unit kind=behaviour\n`;
  const root = tree({ 'scripts/tests/build/fine.test.js': stamped('build'), 'scripts/tests/cli/wrong.test.js': stamped('gates') });
  assert.deepEqual(stamps.placementFindings({ root }).map((finding) => finding.split(', the folder')[0]),
    ['scripts/tests/cli/wrong.test.js goes in scripts/tests/gates/wrong.test.js', 'scripts/tests/new.test.js goes in scripts/tests/build/new.test.js']);
});

test('docs/test-map.md is the map the stamps give', () => {
  const committed = fs.readFileSync(stamps.DOC, 'utf8').replace(/\r\n/g, '\n');
  assert.equal(committed, stamps.renderMap(), 'the test map is stale: run `node scripts/tests/helpers/test-stamps.js --write` from evals/model-apps/suite and commit it');
});

test('the map lists transition tests apart, under the seam they retire with', () => {
  const root = tree({ 'scripts/tests/pair.test.js': "'use strict'; // @test area=build layer=root kind=transition\n" });
  const map = stamps.renderMap(root);
  const [byArea, retire] = map.split('## Retire when the test seam is ported');
  assert.match(byArea, /### build\n\n- root\n {2}- behaviour\n {4}- `scripts\/tests\/new\.test\.js`\n/);
  assert.doesNotMatch(byArea, /pair\.test\.js/);
  assert.match(retire, /### build\n\n- root\n {2}- `scripts\/tests\/pair\.test\.js`\n/);
  assert.match(map, /2 stamped files\./);
});

// A tree with one stamped test and whatever `extra` adds.
function tree(extra = {}) {
  const root = makeTempDir('test-stamps-');
  const files = {
    'scripts/tests/new.test.js': "'use strict'; // @test area=build layer=root kind=behaviour\n",
    ...extra,
  };
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.join(root, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return root;
}

test('the fixture tree is clean, so each failure below comes from what it adds', () => {
  assert.deepEqual(stamps.stampFindings({ root: tree() }), []);
});

test('a new test file without a stamp fails, naming the file and the line to add', () => {
  const findings = stamps.stampFindings({ root: tree({ 'engine/tests/plain.test.js': "'use strict';\n" }) });
  assert.deepEqual(findings, [`engine/tests/plain.test.js has no stamp: make line 1 ${stamps.TEMPLATE}`]);
  assert.match(stamps.TEMPLATE, /^'use strict'; \/\/ @test area=<architecture\|.*> layer=<unit\|.*> kind=<behaviour\|.*>$/);
});

test('a stamp with a label outside its list, or of the wrong form, fails', () => {
  const root = tree({
    'scripts/tests/label.test.js': "'use strict'; // @test area=build layer=root kind=smoke\n",
    'scripts/tests/form.test.js': "'use strict'; // @test kind=pin area=build layer=root\n",
  });
  const findings = stamps.stampFindings({ root });
  assert.equal(findings.length, 2);
  assert.match(findings[0], /^scripts\/tests\/form\.test\.js: line 1 is not a stamp of the form/);
  assert.match(findings[1], /^scripts\/tests\/label\.test\.js: kind=smoke is not one of behaviour, golden, guard, pin, transition$/);
});
