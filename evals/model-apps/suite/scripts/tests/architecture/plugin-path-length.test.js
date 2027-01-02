'use strict'; // @test area=architecture layer=unit kind=guard
// Every tracked path of the plugin and of its suite stays short, counted from the repository root: at most 100 characters
// under plugins/model-apps, and at most 140 under evals/model-apps (the suite, its fixtures and the recordings).
// The plugin is installed by copying its folder under the user's profile, e.g.
//   C:\Users\<name>\.claude\plugins\cache\<marketplace>\model-apps\<version>\engine\features\...
// and Windows refuses or mishandles a path over 260 characters (MAX_PATH) unless long paths are enabled on the machine and
// in the tool that copies, which an install cannot count on. The profile and cache prefix takes roughly a hundred of those
// characters, so the plugin keeps its own paths short enough to leave room for it; with the tests gone from it (they live in
// evals/model-apps/suite) its longest path is under 90, so the limit is lowered to 100 to keep that room.
// The suite is never installed, but contributors clone the repository on Windows too, under a folder of their choosing, and the
// test runs copy it into temporary folders: 140 leaves the same room the plugin had before its tests moved out.
// See: https://learn.microsoft.com/en-us/windows/win32/fileio/maximum-file-path-limitation
// `git ls-files`, not a directory walk: other tests create transient folders while the suite runs, and only tracked files are
// what an install or a clone copies.
const { REPO_ROOT: MODEL_APPS_REPO_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const REPO_ROOT = path.resolve(MODEL_APPS_REPO_ROOT);
const TREES = [
  { tree: 'plugins/model-apps', limit: 100, why: 'The plugin is installed by copying its folder under the user\'s profile, and on Windows a path over 260 characters can fail to install or to load.' },
  { tree: 'evals/model-apps', limit: 140, why: 'The suite is cloned and copied into temporary folders on Windows, where a path over 260 characters can fail to check out or to copy.' },
];

for (const { tree, limit, why } of TREES) {
  test(`every tracked path under ${tree} is at most ${limit} characters from the repository root`, (t) => {
    let files;
    try {
      files = execFileSync('git', ['ls-files', '-z', '--', tree], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean);
    } catch {
      t.skip('not a git checkout: there is nothing to enumerate');
      return;
    }
    assert.ok(files.length > 100, `git listed ${files.length} files under ${tree}; the scan is not looking at it`);
    const long = files.filter((file) => file.length > limit).sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
    assert.deepEqual(long.map((file) => `${file.length} ${file}`), [],
      `${long.length} tracked path(s) under ${tree} are longer than ${limit} characters from the repository root. ${why} `
      + 'Shorten the folder or file names. A test fixture whose file name must carry a 64-hex digest '
      + '(a workspace file name) keeps the file under a short name and its test writes the real name into its own temp folder: '
      + 'see evals/model-apps/suite/scripts/tests/helpers/digest-fixture-names.js.');
  });
}