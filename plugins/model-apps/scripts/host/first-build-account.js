'use strict';
// This user's own account, on this machine, of the first builds of apps (engine/state/first-build-tables.js): which tables a build of theirs
// created, and which first builds are over. A workspace folder is shared, copied and restored, so what it says of itself is no proof; this is
// kept outside it, in the user's private folder where the records of a create that did not finish are (create-intent-store.js: its place, its
// lock-down and its exclusive writes). Each record is made once and never changed or removed.
const fs = require('node:fs');
const privateAccounts = require('./private-account-folder.js'); // the folder, made and locked down once for this process; every file made in it is checked against it
// Loaded for a build that has something to record or look up: the last step of every other build asks only `any`.
const store = () => require('./create-intent-store.js');

const KIND = 'first-build';

/** The record of `identity`, or null when there is none. Throws when that is not known. */
function read(identity) {
  const found = store().readRecord(store().recordPath(KIND, identity));
  if (found.state === 'absent') return null;
  if (found.state !== 'present') throw new Error(found.reason);
  return found.record;
}

/** Makes the record of `identity`; one that is there stays as it is. Throws when there is none afterwards. */
function keep(identity, record) {
  if (read(identity)) return;
  const file = store().recordPath(KIND, identity);
  const folder = privateAccounts.folder().folder;
  const made = folder ? store().storeIn(folder, file).store.create(record).state : 'unrecorded';
  if (made !== 'created' && !read(identity)) throw new Error('the record could not be made');
}

/** Whether this user has any such record here (the folder holds the journals of made-here-account.js too): a build that ends none of them makes none. */
function any() {
  try { return fs.readdirSync(privateAccounts.folderPath()).some((name) => name.endsWith('.json')); } catch { return false; }
}

module.exports = { read, keep, any };
