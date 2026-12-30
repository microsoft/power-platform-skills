'use strict';
// Which version makers have is what main says, never what a pull request says of itself.
//
//   node baseline.js --base origin/main --head <commit> [--asked]
//
// The record of the released version (released.json) is read from the checkout, so a pull request could change it and choose what it is compared with. This
// holds it to main: released.json names the commit that brought the versions main has, and the one that brought those before, and nobody can name another. A pull
// request that is no release and leaves the record alone passes with an older one: moving on is then late, and no concern of that change.
// Says for CI whether the full comparison is to run (`full=true`): the version of a plugin changed, or it was asked for by hand (--asked).
// Exit code: 0 the record is right, 1 it is not, or a release is not newer than what makers have or lacks what main has, 2 this could not be told.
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

/** The commit on main's own line (first parents: not one of a branch merged into it) that brought the versions `at` has: { version, pcf, commit }. */
function broughtBy(git, at) {
  const own = versionsAt(git, at);
  const commit = git('log', '--first-parent', '--format=%H', at, '--', ...['model-apps', 'pcf'].map((plugin) => `:/plugins/${plugin}/.plugin/plugin.json`)).split('\n').find((c) => !same(versionsAt(git, `${c}^1`), own));
  return { version: own[0], pcf: own[1], commit };
}
/** What makers have where main is at `base`, and what they had before. */
function releasedOn(git, base) {
  const released = broughtBy(git, base);
  return { released, before: broughtBy(git, `${released.commit}^1`) };
}

/** { full, problems } for a head beside main, with the record of this checkout. */
function decide(git, { record, base, head, asked = false }) {
  const from = git('merge-base', base, head);
  const is = versionsAt(git, head);
  const release = !same(is, versionsAt(git, from));
  const main = releasedOn(git, base);
  let was = null;
  try { was = JSON.parse(git('show', `${from}:.github/release-comparison/released.json`)); } catch { /* main has no such record yet */ }
  const holds = (x) => same([record.released, record.before], [x.released, x.before]);
  const problems = holds(main) || (!release && !asked && was && holds(was)) ? [] : [`released.json names ${said([record.released.version, record.released.pcf])} (${record.released.commit}), and makers have ${said([main.released.version, main.released.pcf])} (${main.released.commit}): run next-release.js`];
  if (release && !newer(is, versionsAt(git, base))) problems.push(`${said(is)} is no newer than what makers have, ${said(versionsAt(git, base))}`);
  // What is compared is to be what is merged: a head that lacks plugin changes main has would be another plugin after the merge.
  if ((release || asked) && from !== git('rev-parse', head)) for (const plugin of ['plugins/model-apps', 'plugins/pcf']) if (git('rev-parse', `${from}:${plugin}`) !== git('rev-parse', `${base}:${plugin}`)) problems.push(`main has changes of ${plugin} that this commit lacks: update the branch`);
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
module.exports = { gitIn, releasedOn, decide };
