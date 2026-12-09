'use strict';
// The files of ONE commit of the SDK repository, taken out of git into a scratch folder, so the vendor build can rebuild that commit
// (build.js --commit, sdk-codes.js --check) while the checkout stays on whatever it is on, and without a second installed checkout.
//
// `git archive <commit> -- <paths>` reads the commit's tree, not the working tree or the index, so an uncommitted edit or a later
// commit cannot leak in, and the checkout is only read. The tar it writes is unpacked with `tar -xf` (on Windows 10 and later,
// System32\tar.exe; https://learn.microsoft.com/windows-server/administration/windows-commands/tar).
//
// What a from-source build of the SDK needs from a commit (materialiseSdk):
//   - rush.json, the monorepo's project list (sdk-package.js parseRushProjects): the build resolves workspace packages through it;
//   - the SDK package and every workspace project it depends on, through `dependencies` and `peerDependencies`, transitively. A
//     `devDependencies` entry is a build tool of the package, not code the bundle carries, so it is not followed;
//   - the tsconfig chain the declaration build reads (build-dts.js): the SDK's tsconfig may extend a base file through
//     `./node_modules/<project>/<file>`, which an installed checkout links to that project's folder. The file is written where the
//     link would put it, from the same commit.
// Third-party packages are NOT part of a commit; the build takes them from its `--deps` folder, as a from-source build of the
// checkout does.
const fs = require('node:fs');
const path = require('node:path');
const { SDK_FOLDER, parseRushProjects, stripJsonComments } = require('./sdk-package.js');
const { runSync } = require('../host/process-runner.js');

// `git show` of a big file and `git ls-tree` of a big folder outgrow execFileSync's default 1 MB buffer.
const MAX_BUFFER = 256 * 1024 * 1024;

function git(root, args) {
  return runSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: MAX_BUFFER });
}

/**
 * The full hash of a commit of the repository at `root`.
 * `--end-of-options` keeps a value such as `--output=x` from being read as an option; `^{commit}` refuses a tree or a blob.
 * @throws {Error} naming the repository and the value when it is not a commit there
 */
function resolveCommit(root, rev) {
  try {
    return git(root, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${rev}^{commit}`]).trim();
  } catch {
    throw new Error(`not a commit of ${root}: ${rev}`);
  }
}

const readAt = (root, commit, file) => git(root, ['show', `${commit}:${file}`]);

/**
 * `candidate` (absolute, or relative to `base`) as a path relative to `base`, or null when it is not inside `base`. Resolved first,
 * so `a/../../x` is outside however it starts; `..` alone, `../...`, and a path on another drive (path.relative returns it absolute)
 * are all outside.
 */
function pathInside(base, candidate) {
  const rel = path.relative(path.resolve(base), path.resolve(base, candidate));
  return rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) ? null : rel;
}

/**
 * Writes the given repository paths, as they are at the commit, under `dest` (created if missing).
 * @param {{ root: string, rev: string, dest: string, paths: string[] }} options paths relative to the repository root, '/'-separated
 * @returns {{ commit: string, dest: string }}
 */
function materialise({ root, rev, dest, paths }) {
  const commit = resolveCommit(root, rev);
  fs.mkdirSync(dest, { recursive: true });
  const tar = `.${commit}.tar`;
  try {
    git(root, ['archive', '--format=tar', '-o', path.join(dest, tar), commit, '--', ...paths]);
    // Relative to dest, the working folder: GNU tar (Git for Windows ships one) reads "D:\..." as a remote host "D".
    runSync('tar', ['-xf', tar], { cwd: dest, stdio: ['ignore', 'pipe', 'pipe'] });
  } finally {
    fs.rmSync(path.join(dest, tar), { force: true });
  }
  return { commit, dest };
}

/**
 * The workspace projects a package depends on at run time, itself included, by name.
 * @param {Map<string, string>} projects name -> folder (parseRushProjects)
 * @param {(folder: string) => object} readPackage the project's package.json at the commit
 */
function workspaceClosure(projects, readPackage, start) {
  const seen = new Set();
  const queue = [start];
  while (queue.length) {
    const name = queue.shift();
    if (seen.has(name)) continue;
    seen.add(name);
    const pkg = readPackage(projects.get(name));
    for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.peerDependencies })) {
      if (projects.has(dep) && !seen.has(dep)) queue.push(dep);
    }
  }
  return seen;
}

// A tsconfig `extends` through the package's own node_modules, e.g. "./node_modules/@scope/name/tsconfig.base.json":
// the project name (scoped or not) and the file inside it.
const NODE_MODULES_EXTENDS = /^\.\/node_modules\/((?:@[^/]+\/)?[^/]+)\/(.+)$/;

/**
 * Writes the chain of tsconfig files the SDK's tsconfig extends. Each step is either a path relative to the extending file, or a
 * file of a workspace project reached through `./node_modules/<project>/`; anything else (a registry package) is refused, because
 * the commit does not hold it.
 */
function writeTsconfigChain(root, commit, dest, projects, sdkFolder) {
  let source = `${sdkFolder}/tsconfig.json`;
  let target = path.join(dest, ...source.split('/'));
  for (let step = 0; step < 16; step += 1) {
    let ext;
    try {
      ext = JSON.parse(stripJsonComments(readAt(root, commit, source))).extends;
    } catch (error) {
      throw new Error(`cannot read ${source} at ${commit}: ${error.message}`);
    }
    if (ext === undefined) return;
    if (typeof ext !== 'string') throw new Error(`${source} at ${commit}: only a single "extends" path is followed`);
    const file = ext.endsWith('.json') ? ext : `${ext}.json`;
    const viaProject = NODE_MODULES_EXTENDS.exec(file);
    const from = source;
    if (viaProject && projects.has(viaProject[1])) {
      source = path.posix.normalize(`${projects.get(viaProject[1])}/${viaProject[2]}`);
      target = path.join(path.dirname(target), 'node_modules', ...viaProject[1].split('/'), ...viaProject[2].split('/'));
    } else if (file.startsWith('./') || file.startsWith('../')) {
      source = path.posix.normalize(path.posix.join(path.posix.dirname(source), file));
      target = path.join(path.dirname(target), ...file.split('/'));
    } else {
      throw new Error(`${source} at ${commit} extends ${ext}, which is not a file of the commit`);
    }
    // A `..` in the chain must neither read a file above the repository's root nor write one outside dest.
    if (source === '..' || source.startsWith('../') || path.posix.isAbsolute(source)) {
      throw new Error(`${from} at ${commit} extends ${ext}, which is outside the repository`);
    }
    if (pathInside(dest, target) === null) throw new Error(`${from} at ${commit} extends ${ext}, which is outside the materialised commit`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, readAt(root, commit, source));
  }
  throw new Error(`${sdkFolder}/tsconfig.json at ${commit}: the extends chain is longer than 16 files`);
}

/**
 * Everything a from-source build of the SDK reads from one commit (see the header), under `dest`.
 * @returns {{ commit: string, dest: string, projects: Set<string> }} `projects` the workspace projects taken, by name
 */
function materialiseSdk({ root, rev, dest }) {
  const commit = resolveCommit(root, rev);
  const projects = parseRushProjects(readAt(root, commit, 'rush.json'));
  const sdkName = JSON.parse(readAt(root, commit, `${SDK_FOLDER}/package.json`)).name;
  if (projects.get(sdkName) !== SDK_FOLDER) throw new Error(`rush.json at ${commit} does not list ${SDK_FOLDER} as the SDK package's folder`);
  const closure = workspaceClosure(projects, (folder) => JSON.parse(readAt(root, commit, `${folder}/package.json`)), sdkName);
  materialise({ root, rev: commit, dest, paths: ['rush.json', ...[...closure].map((name) => projects.get(name))] });
  writeTsconfigChain(root, commit, dest, projects, SDK_FOLDER);
  return { commit, dest, projects: closure };
}

module.exports = { resolveCommit, materialise, materialiseSdk, workspaceClosure, pathInside };
