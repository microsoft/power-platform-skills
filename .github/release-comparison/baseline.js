'use strict';
// Which version makers have is what main says, never what a pull request says of itself.
//
//   node baseline.js --base <main as the pull request found it> --head <commit> [--asked]
//
// The record of the released version (released.json) is read from the checkout, so a pull request could change it and choose what it is compared with. This
// holds it to main: its commit is on main, it is the one that brought the versions main has there, and nobody can name another. A pull request that is no release
// and leaves the record alone passes with an older one: moving on is then late, and no concern of that change.
// Says for CI whether the full comparison is to run (`full=true`): the version of a plugin changed, or it was asked for by hand (--asked).
// Exit code: 0 the record is right, 1 it is not, or a release is not newer than what makers have, 2 this could not be told.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { TOOL, readJson } = require('./lib/lists.js');

const gitIn = (cwd) => (...args) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr.trim()}`);
  return r.stdout.trim();
};
const versionsAt = (git, commit) => ['model-apps', 'pcf'].map((plugin) => JSON.parse(git('show', `${commit}:plugins/${plugin}/.plugin/plugin.json`)).version);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const said = ([version, pcf]) => `${version} with PCF ${pcf}`;
/** Whether `is` is a later release than `was`: no plugin older, one of them newer. Versions are three numbers, "2.31.1". */
const newer = (is, was) => {
  const order = is.map((v, i) => { const [a, b] = [v, was[i]].map((x) => x.split('.').map(Number)); const at = a.findIndex((n, k) => n !== b[k]); return at < 0 ? 0 : a[at] - b[at]; });
  return order.some((n) => n > 0) && !order.some((n) => n < 0);
};

/** Why `released` is not what makers have on `base`, a commit of main; [] when it is. */
function problemsOf(git, { version, pcf, commit }, base) {
  const own = [version, pcf];
  if (git('merge-base', commit, base) !== git('rev-parse', `${commit}^{commit}`)) return [`${commit} is not on main at ${base}`];
  const main = versionsAt(git, base);
  if (!same(main, own)) return [`released.json says ${said(own)}, and makers have ${said(main)}: move on with next-release.js`];
  return same(versionsAt(git, commit), own) && !same(versionsAt(git, `${commit}^`), own) ? [] : [`${commit} is not the commit that brought ${said(own)} to main`];
}

/** { full, problems } for a head beside main, with the record of this checkout. */
function decide(git, { record, base, head, asked = false }) {
  const is = versionsAt(git, head);
  const release = !same(is, versionsAt(git, git('merge-base', base, head)));
  let onMain = null;
  try { onMain = JSON.parse(git('show', `${base}:.github/release-comparison/released.json`)); } catch { /* main has no such record yet */ }
  const problems = !release && !asked && onMain && same([onMain.released, onMain.before], [record.released, record.before]) ? [] : problemsOf(git, record.released, base);
  if (release && !newer(is, versionsAt(git, base))) problems.push(`${said(is)} is no newer than what makers have, ${said(versionsAt(git, base))}`);
  return { full: asked || release, problems };
}

if (require.main === module) {
  const option = (name) => process.argv[process.argv.indexOf(name) + 1];
  try {
    const { full, problems } = decide(gitIn(TOOL), { record: readJson(path.join(TOOL, 'released.json')), base: option('--base'), head: option('--head'), asked: process.argv.includes('--asked') });
    for (const p of problems) process.stdout.write(`BASELINE ${p}\n`);
    process.stdout.write(`full=${full}\n`);
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `full=${full}\n`);
    process.exitCode = problems.length ? 1 : 0;
  } catch (error) { process.stderr.write(`baseline: ${error.message}\n`); process.exitCode = 2; }
}
module.exports = { gitIn, versionsAt, newer, problemsOf, decide };
