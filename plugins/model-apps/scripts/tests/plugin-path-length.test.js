'use strict'; // @test area=architecture layer=unit kind=guard
// Every tracked path under plugins/model-apps stays at 140 characters or less, counted from the repository root.
// The plugin is installed by copying this folder under the user's profile, e.g.
//   C:\Users\<name>\.claude\plugins\cache\<marketplace>\model-apps\<version>\scripts\tests\fixtures\...
// and Windows refuses or mishandles a path over 260 characters (MAX_PATH) unless long paths are enabled on the machine and
// in the tool that copies, which an install cannot count on. The profile and cache prefix takes roughly a hundred of those
// characters, so the plugin keeps its own paths short enough to leave room for it.
// See: https://learn.microsoft.com/en-us/windows/win32/fileio/maximum-file-path-limitation
// `git ls-files`, not a directory walk: other tests create transient folders under the plugin while the suite runs, and only
// tracked files are what an install copies.
const { REPO_ROOT: MODEL_APPS_REPO_ROOT } = require('./helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const REPO_ROOT = path.resolve(MODEL_APPS_REPO_ROOT);
const LIMIT = 140;

test(`every tracked path under plugins/model-apps is at most ${LIMIT} characters from the repository root`, (t) => {
  let files;
  try {
    files = execFileSync('git', ['ls-files', '-z', '--', 'plugins/model-apps'], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean);
  } catch {
    t.skip('not a git checkout: there is nothing to enumerate');
    return;
  }
  assert.ok(files.length > 100, `git listed ${files.length} files under plugins/model-apps; the scan is not looking at the plugin`);
  const long = files.filter((file) => file.length > LIMIT).sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
  assert.deepEqual(long.map((file) => `${file.length} ${file}`), [],
    `${long.length} tracked path(s) under plugins/model-apps are longer than ${LIMIT} characters from the repository root. `
    + 'The plugin is installed by copying its folder under the user\'s profile, and on Windows a path over 260 characters can '
    + 'fail to install or to load. Shorten the folder or file names. A test fixture whose file name must carry a 64-hex digest '
    + '(a workspace file name) keeps the file under a short name and its test writes the real name into its own temp folder: '
    + 'see scripts/tests/helpers/digest-fixture-names.js.');
});
