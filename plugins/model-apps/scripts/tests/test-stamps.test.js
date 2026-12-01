'use strict'; // @test area=architecture layer=unit kind=guard
// Every test file carries a stamp on line 1 (area, layer and kind, from the lists in helpers/test-stamps.js), except the
// older files on the shrink-only list architecture-baselines/unstamped-tests.json, which may name only files on its frozen
// origin. The fixtures below prove each rule bites on a tree of its own: an unstamped new file, a bad label, a grown list and
// a same-size swap each fail, naming the file and what to do.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeTempDir } = require('./helpers/temp-dirs');
const stamps = require('./helpers/test-stamps');
const fold = require('./helpers/fold-switch');

test('every test file is stamped, or is an older file on the shrink-only unstamped list', () => {
  assert.deepEqual(stamps.stampFindings({ allowBetter: fold.relaxed() }), []);
});

test('docs/architecture/test-map.md is the map the stamps give', { skip: fold.driftSkip() }, () => {
  const committed = fs.readFileSync(stamps.DOC, 'utf8').replace(/\r\n/g, '\n');
  assert.equal(committed, stamps.renderMap(), 'the test map is stale: run `node scripts/tests/helpers/test-stamps.js --write` from plugins/model-apps and commit it');
});

test('the map lists transition tests apart, under the seam they retire with', () => {
  const root = tree({ 'scripts/tests/pair.test.js': "'use strict'; // @test area=build layer=root kind=transition\n" });
  const map = stamps.renderMap(root);
  const [byArea, retire] = map.split('## Retire when the test seam is ported');
  assert.match(byArea, /### build\n\n- root\n {2}- behaviour\n {4}- `scripts\/tests\/new\.test\.js`\n/);
  assert.doesNotMatch(byArea, /pair\.test\.js/);
  assert.match(retire, /### build\n\n- root\n {2}- `scripts\/tests\/pair\.test\.js`\n/);
  assert.match(map, /2 stamped files; 1 older files carry no stamp yet\./);
});

// A tree with one stamped test, one older unstamped test on the list and whatever `extra` adds.
function tree(extra = {}) {
  const root = makeTempDir('test-stamps-');
  const files = {
    'scripts/tests/new.test.js': "'use strict'; // @test area=build layer=root kind=behaviour\n",
    'scripts/tests/old.test.js': "'use strict';\n",
    ...extra,
  };
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.join(root, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return root;
}
const OLDER = ['scripts/tests/old.test.js'];
// The fixture's list, its frozen origin (the same names) pinned by digest, and a ceiling of its length.
const FIXTURE = { unstamped: OLDER, origin: OLDER, originDigest: stamps.listDigest(OLDER), ceiling: 1 };

test('the fixture tree is clean, so each failure below comes from what it adds', () => {
  assert.deepEqual(stamps.stampFindings({ root: tree(), ...FIXTURE }), []);
});

test('a new test file without a stamp fails, naming the file and the line to add', () => {
  const findings = stamps.stampFindings({ root: tree({ 'engine/tests/plain.test.js': "'use strict';\n" }), ...FIXTURE });
  assert.deepEqual(findings, [`engine/tests/plain.test.js has no stamp: make line 1 ${stamps.TEMPLATE}`]);
  assert.match(stamps.TEMPLATE, /^'use strict'; \/\/ @test area=<architecture\|.*> layer=<unit\|.*> kind=<behaviour\|.*>$/);
});

test('a stamp with a label outside its list, or of the wrong form, fails', () => {
  const root = tree({
    'scripts/tests/label.test.js': "'use strict'; // @test area=build layer=root kind=smoke\n",
    'scripts/tests/form.test.js': "'use strict'; // @test kind=pin area=build layer=root\n",
  });
  const findings = stamps.stampFindings({ root, ...FIXTURE });
  assert.equal(findings.length, 2);
  assert.match(findings[0], /^scripts\/tests\/form\.test\.js: line 1 is not a stamp of the form/);
  assert.match(findings[1], /^scripts\/tests\/label\.test\.js: kind=smoke is not one of behaviour, golden, guard, pin, transition$/);
});

test('the unstamped list only shrinks: a name added fails, and a stamped or removed file must leave it', () => {
  const root = tree({ 'scripts/tests/added.test.js': "'use strict';\n" });
  const grown = stamps.stampFindings({ root, ...FIXTURE, unstamped: ['scripts/tests/added.test.js', ...OLDER] });
  assert.equal(grown.length, 2);
  assert.match(grown[0], /lists 2 files, above its ceiling of 1: nothing may be added to it/);
  assert.match(grown[1], /names scripts\/tests\/added\.test\.js, which was not on it when the stamps came in/);

  const stampedOld = stamps.stampFindings({ root: tree({ 'scripts/tests/old.test.js': "'use strict'; // @test area=cli layer=entry kind=golden\n" }), ...FIXTURE });
  assert.deepEqual(stampedOld, ['scripts/tests/old.test.js is stamped: remove it from architecture-baselines/unstamped-tests.json and lower UNSTAMPED_CEILING']);

  const shrunk = stamps.stampFindings({ root: tree({ 'scripts/tests/old.test.js': "'use strict'; // @test area=cli layer=entry kind=golden\n" }), ...FIXTURE, unstamped: [] });
  assert.deepEqual(shrunk, ['architecture-baselines/unstamped-tests.json shrank to 0: lower UNSTAMPED_CEILING in scripts/tests/helpers/test-stamps.js to 0']);
});

test('the unstamped list is the named list it was: a same-size swap of an older file for a new unstamped one fails', () => {
  // Today's real list moves an older file out (it was stamped) and a new unstamped file in: the count is unchanged.
  const swapped = tree({ 'scripts/tests/old.test.js': "'use strict'; // @test area=cli layer=entry kind=golden\n", 'scripts/tests/added.test.js': "'use strict';\n" });
  const findings = stamps.stampFindings({ root: swapped, ...FIXTURE, unstamped: ['scripts/tests/added.test.js'] });
  assert.deepEqual(findings, ['architecture-baselines/unstamped-tests.json names scripts/tests/added.test.js, which was not on it when the stamps came in: stamp the new file instead']);

  // Adding the new name to the frozen origin as well fails too: its digest is pinned in the helper.
  const widened = stamps.stampFindings({ root: swapped, ...FIXTURE, unstamped: ['scripts/tests/added.test.js'], origin: ['scripts/tests/added.test.js', ...OLDER] });
  assert.deepEqual(widened, ['architecture-baselines/unstamped-tests-origin.json is not the list the stamps came in with: it is frozen; stamp the new file instead of adding it there']);
});
