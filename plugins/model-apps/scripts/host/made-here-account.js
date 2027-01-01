'use strict';
// This user's own account, on this machine, of the pages and apps a build of theirs sent the create of, by environment, app and id
// (engine/state/page-ownership-records.js, THE SECOND PROOF). A workspace folder can come from anybody, so what it says of itself is no proof; this is kept
// outside it, in the user's private folder, as the account of first builds is (first-build-account.js), and each record is made once and never changed.
const fs = require('node:fs');
const path = require('node:path');
const account = require('./first-build-account.js').accountOf('made-here');

// The names in the account's folder, listed once: a teardown asks of every record in a workspace, which may hold 65,536, and opening a file that is not there for
// each took minutes. One another process adds later is not seen, which vouches for less, never for more.
const listed = new Map();
function namesBeside(file) {
  const dir = path.dirname(file);
  if (!listed.has(dir)) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    listed.set(dir, new Set(names));
  }
  return listed.get(dir);
}
const fileOf = (identity) => require('./create-intent-store.js').recordPath('made-here', identity);

function read(identity) {
  const file = fileOf(identity);
  return namesBeside(file).has(path.basename(file)) ? account.read(identity) : null;
}
function keep(identity, record) {
  account.keep(identity, record);
  const file = fileOf(identity);
  namesBeside(file).add(path.basename(file));
}

/** Whether a build of this user sent the create of this app, for a caller that has not handed the records this account (the build's preflight). */
function appMadeHere(app, id, environment) {
  const records = require('./page-ownership-records.js');
  records.useAccount(() => module.exports);
  return records.appMadeHere(app, id, environment);
}

module.exports = { read, keep, appMadeHere };
