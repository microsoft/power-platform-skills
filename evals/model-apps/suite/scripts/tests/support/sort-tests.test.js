'use strict'; // @test area=support layer=unit kind=behaviour
// The one-off sort (scripts/sort-tests.js): it names every reason it cannot run before it moves a file, and a run that fails
// part way leaves the tree as it was. Delete with it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { planOf, main } = require('../../sort-tests.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');

const TESTS = 'evals/model-apps/suite/scripts/tests';
const stamped = (area) => `'use strict'; // @test area=${area} layer=unit kind=behaviour\n`;

function checkout(files) {
  const repo = makeTempDir('sort-');
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@contoso.com', ...args], { cwd: repo, encoding: 'utf8' });
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
  };
  git('init', '-q');
  git('config', 'core.autocrlf', 'false'); // in the checkout, so the script's own git reads it too
  write('.gitignore', 'build/\n');
  for (const [name, text] of Object.entries(files)) write(`${TESTS}/${name}`, text);
  git('add', '-A');
  git('commit', '-qm', 'base');
  return { repo, git, write };
}

test('every collision and every file with no folder is named at once, an ignored one too, and nothing moves', () => {
  const { repo, git, write } = checkout({ 'zz-one.test.js': stamped('build'), 'zz-two.test.js': stamped('cli'), 'cli/zz-two.test.js': stamped('cli'), 'zz-bare.test.js': "'use strict';\n" });
  write(`${TESTS}/build/zz-one.test.js`, stamped('build')); // ignored by build/
  const problems = planOf(repo).problems.join('\n');
  for (const part of [`${TESTS}/build/zz-one.test.js: git does not track it`, `zz-one.test.js: ${TESTS}/build/zz-one.test.js is there already`,
    `zz-two.test.js: ${TESTS}/cli/zz-two.test.js is there already`, 'another test has its name', 'zz-bare.test.js: there is no folder for it']) assert.ok(problems.includes(part), `${part}\nin\n${problems}`);
  assert.throws(() => main([], repo), /the sort cannot run/);
  assert.equal(git('status', '--porcelain'), '');
});

test('a document of a plugin that names a moved test is rewritten, its shipped code is not', () => {
  const { repo, git, write } = checkout({ 'zz-one.test.js': stamped('build') });
  write('plugins/model-apps/AGENTS.md', 'scripts/tests/zz-one.test.js\n');
  write('plugins/model-apps/engine/a.js', '// scripts/tests/zz-one.test.js\n');
  git('add', '-A');
  git('commit', '-qm', 'plugin');
  assert.deepEqual([...planOf(repo).edited.keys()], ['plugins/model-apps/AGENTS.md']);
});

test('a run that fails after its moves puts the tree back as it was', () => {
  // The checkout has no generators, which run after the moves.
  const { repo, git } = checkout({ 'zz-one.test.js': stamped('build') });
  assert.throws(() => main([], repo), /the tree is back as it was/);
  assert.equal(git('status', '--porcelain', '--ignored'), '');
  assert.deepEqual(fs.readdirSync(path.join(repo, TESTS)), ['zz-one.test.js']);
});
