'use strict';
// A new version was released: node next-release.js
// Reads from main which version makers have now and which they had before (baseline.js), records both, and empties the reviewed lists, whose entries explained
// differences from the last one. lib/lists.js refuses a list that was left behind.
const fs = require('node:fs');
const path = require('node:path');
const { TOOL, readJson } = require('./lib/lists.js');
const { gitIn, releasedOn } = require('./baseline.js');

const EMPTY = { 'windows.json': { reasons: {}, rows: [] }, 'linux.json': { supersedes: [], reasons: {}, rows: [] }, 'specs.json': { reasons: {}, rows: [] }, 'cells.json': { entries: [] }, 'rows.json': { reasons: {}, rows: [] } };

function nextRelease({ released, before }, dir = TOOL) {
  const file = path.join(dir, 'released.json');
  const record = readJson(file);
  if (record.released.commit === released.commit) throw new Error(`${released.version} with PCF ${released.pcf} is the recorded version already`);
  const write = (at, value) => fs.writeFileSync(at, `${JSON.stringify(value, null, 2)}\n`);
  write(file, { ...record, released, before });
  for (const [name, empty] of Object.entries(EMPTY)) {
    const at = path.join(dir, 'reviewed', name);
    write(at, { about: readJson(at).about, since: released.commit, ...empty });
  }
}

if (require.main === module) {
  const git = gitIn(TOOL);
  // By its address: `origin` may be a fork.
  git('fetch', '--quiet', '--no-tags', 'https://github.com/microsoft/power-platform-skills.git', 'main');
  const found = releasedOn(git, git('rev-parse', 'FETCH_HEAD'));
  nextRelease(found);
  process.stdout.write(`The released version is ${found.released.version} with PCF ${found.released.pcf} (${found.released.commit}), and the reviewed lists are empty.\n`);
}
module.exports = { nextRelease };