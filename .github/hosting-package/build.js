'use strict';
// Builds the package a service takes over: the engine as one script, the SDK file, the guides, the wire schema, the cases, the notices and a
// manifest that names each of them by its hash.
//
//   node .github/hosting-package/build.js --commit <40 characters> --out <new folder>     builds the package of that commit
//   node .github/hosting-package/build.js --check <folder>                                exits 1 when a package is not whole and right
//
// It never reads the working copy. The files of the commit are taken out of git as they are stored, into a scratch folder beside the new one,
// and the build is run by the scripts of that very commit (assemble.js). So the same commit gives the same bytes on every system, whatever
// the checkout looks like or how its line ends are set, and anybody can build a package again and compare it with the one a service pinned.
// Nothing is downloaded or installed.
//
// No workflow publishes a package. CI builds one on two systems, compares them and keeps one as an artifact; a service takes the files in by
// a pull request of its own (README.md, "Take a package over").

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO = path.resolve(__dirname, '..', '..');
// All the build reads of a commit: the plugin, this folder, and the license of the repository.
const NEEDS = ['plugins/model-apps', '.github/hosting-package', 'LICENSE'];

function git(args, options = {}) {
  const run = spawnSync('git', ['-C', REPO, ...args], { maxBuffer: 1 << 30, ...options });
  if (run.error || run.status !== 0) throw new Error(`git ${args[0]} failed: ${run.error ? run.error.message : run.stderr.toString('utf8').trim()}`);
  return run.stdout;
}

/**
 * Every file of `commit` under NEEDS, written below `folder` as git stores it: no filter, no line-end conversion and no link is applied.
 * `git ls-tree -r -z` answers entries `<mode> SP <type> SP <object> TAB <path> NUL`; `git cat-file --batch` answers for each object asked
 * `<object> SP <type> SP <size> LF <contents> LF`. https://git-scm.com/docs/git-cat-file#_batch_output
 */
function materialise(commit, folder) {
  const entries = git(['ls-tree', '-r', '-z', commit, '--', ...NEEDS]).toString('utf8').split('\0').filter(Boolean).map((line) => {
    const [, mode, type, object, name] = /^(\d+) (\w+) ([0-9a-f]+)\t(.+)$/s.exec(line);
    if (type !== 'blob' || mode === '120000') throw new Error(`${name} is a link or a submodule, which a package is not built from`);
    return { object, name };
  });
  for (const need of NEEDS) if (!entries.some(({ name }) => name === need || name.startsWith(`${need}/`))) throw new Error(`the commit has no ${need}`);
  const all = git(['cat-file', '--batch'], { input: `${entries.map((e) => e.object).join('\n')}\n` });
  let at = 0;
  for (const { object, name } of entries) {
    const end = all.indexOf(10, at);
    const [id, type, size] = all.subarray(at, end).toString('latin1').split(' ');
    if (id !== object || type !== 'blob') throw new Error(`git answered another object than ${name}`);
    const file = path.join(folder, ...name.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, all.subarray(end + 1, end + 1 + Number(size)));
    at = end + 1 + Number(size) + 1;
  }
}

function build(commit, out) {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('--commit takes the whole id of a commit, 40 characters: a name can move');
  const scratch = `${out}.source`;
  for (const folder of [out, scratch]) if (fs.existsSync(folder)) throw new Error(`${folder} is there already; name a new folder`);
  if (git(['cat-file', '-t', commit]).toString('utf8').trim() !== 'commit') throw new Error(`${commit} is not a commit`);
  try {
    materialise(commit, scratch);
    const run = spawnSync(process.execPath, [path.join(scratch, '.github', 'hosting-package', 'assemble.js'), '--commit', commit, '--out', out], { cwd: scratch, stdio: 'inherit' });
    if (run.error || run.status !== 0) throw new Error('the package was not built');
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function main(argv) {
  const [flag, value, second, out] = argv;
  try {
    if (flag === '--commit' && second === '--out' && argv.length === 4) {
      build(value, path.resolve(out));
      return 0;
    }
    if (flag === '--check' && argv.length === 2) {
      const problems = require('./manifest.js').packageProblems(path.resolve(value));
      for (const problem of problems) process.stderr.write(`${problem}\n`);
      return problems.length ? 1 : 0;
    }
  } catch (error) {
    process.stderr.write(`hosting package: ${error.message}\n`);
    return 1;
  }
  process.stderr.write('usage: node .github/hosting-package/build.js (--commit <40 characters> --out <new folder> | --check <folder>)\n');
  return 2;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { materialise, NEEDS };