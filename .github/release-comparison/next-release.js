'use strict';
// A new version was released: node next-release.js <its commit on main>
// Takes only the commit that brought the versions main has now, and only when they are newer than the recorded ones (baseline.js).
// Makes it the released version, keeps the last one as the version before, and empties the reviewed lists, whose entries explained differences from
// the last one. lib/lists.js refuses a list that was left behind.
const fs = require('node:fs');
const path = require('node:path');
const { TOOL, readJson } = require('./lib/lists.js');
const { gitIn, versionsAt, newer, problemsOf } = require('./baseline.js');

const EMPTY = { 'windows.json': { reasons: {}, rows: [] }, 'linux.json': { supersedes: [], reasons: {}, rows: [] }, 'specs.json': { reasons: {}, rows: [] }, 'cells.json': { entries: [] } };

function nextRelease(next, dir = TOOL) {
  const file = path.join(dir, 'released.json');
  const { about, released, before, ...others } = readJson(file);
  if (!newer([next.version, next.pcf], [released.version, released.pcf])) throw new Error(`${next.version} with PCF ${next.pcf} is no newer than the released version, ${released.version} with PCF ${released.pcf}`);
  const write = (at, value) => fs.writeFileSync(at, `${JSON.stringify(value, null, 2)}\n`);
  write(file, { about, released: next, before: released, ...others });
  for (const [name, empty] of Object.entries(EMPTY)) {
    const at = path.join(dir, 'reviewed', name);
    write(at, { about: readJson(at).about, since: next.commit, ...empty });
  }
}

if (require.main === module) {
  const git = gitIn(TOOL);
  // By its address: `origin` may be a fork.
  git('fetch', '--quiet', '--no-tags', 'https://github.com/microsoft/power-platform-skills.git', 'main');
  const main = git('rev-parse', 'FETCH_HEAD');
  const commit = git('rev-parse', '--verify', `${process.argv[2] || ''}^{commit}`);
  const [version, pcf] = versionsAt(git, commit);
  const problems = problemsOf(git, { version, pcf, commit }, main);
  if (problems.length) throw new Error(problems.join('; '));
  nextRelease({ version, pcf, commit });
  process.stdout.write(`The released version is ${version} with PCF ${pcf} (${commit}), and the reviewed lists are empty.\n`);
}
module.exports = { nextRelease };