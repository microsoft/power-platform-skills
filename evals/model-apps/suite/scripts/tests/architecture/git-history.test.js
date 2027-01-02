'use strict'; // @test area=architecture layer=root kind=guard
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// helpers/git-history.js: the upgrade and downgrade tests skip only where the history does not hold the past release; any other
// failure of git fails them, instead of skipping them as if the history were absent.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { fromHistory } = require('../helpers/git-history.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');

test('fromHistory answers null where the history does not hold what is asked for', () => {
  assert.equal(fromHistory(['cat-file', 'blob', '1111111111111111111111111111111111111111:plugins/x'], { cwd: SORTED_TESTS_DIR }), null, 'a commit the history does not hold');
  // GIT_DIR at a folder that is not a repository: "not a git repository", wherever the temp folder is.
  const env = { ...process.env, GIT_DIR: path.join(makeTempDir('git-history-'), 'none') };
  assert.equal(fromHistory(['rev-parse', '--show-toplevel'], { cwd: SORTED_TESTS_DIR, env }), null, 'no checkout');
});

test('fromHistory throws a git failure that is not a missing history, rather than answer null', () => {
  assert.throws(() => fromHistory(['cat-file', '--no-such-option'], { cwd: SORTED_TESTS_DIR }), /git cat-file --no-such-option failed, and not because the history lacks it \(exit 129/);
});
