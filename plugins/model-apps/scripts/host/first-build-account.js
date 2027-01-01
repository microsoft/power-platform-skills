'use strict';
// This user's own account, on this machine, of the first builds of apps (engine/state/first-build-tables.js): which tables a build of theirs
// created, and which first builds are over. A workspace folder is shared, copied and restored, so what it says of itself is no proof; this is
// kept outside it, in the user's private folder where the records of a create that did not finish are (create-intent-store.js: its place, its
// lock-down and its exclusive writes). Each record is made once and never changed or removed.
const fs = require('node:fs');
const path = require('node:path');
const { configRoot } = require('./config-root.js');
// Loaded for a build that has something to record or look up: the last step of every other build asks only `any`.
const store = () => require('./create-intent-store.js');

const FIRST_BUILD = 'first-build';
// The folder is locked down once for each config root of this process; every file made in it is checked against it.
const folders = new Map();
function folderOf(dir) {
  if (!folders.has(dir)) folders.set(dir, store().privateFolder(dir));
  return folders.get(dir).folder;
}

// An account of its own for each `kind` of record.
function accountOf(kind) {
/** The record of `identity`, or null when there is none. Throws when that is not known. */
function read(identity) {
  const found = store().readRecord(store().recordPath(kind, identity));
  if (found.state === 'absent') return null;
  if (found.state !== 'present') throw new Error(found.reason);
  return found.record;
}

/** Makes the record of `identity`; one that is there stays as it is. Throws when there is none afterwards. */
function keep(identity, record) {
  if (read(identity)) return;
  const file = store().recordPath(kind, identity);
  const folder = folderOf(path.dirname(file));
  const made = folder ? store().storeIn(folder, file).store.create(record).state : 'unrecorded';
  if (made !== 'created' && !read(identity)) throw new Error('the record could not be made');
}

/** Whether this user has any such record here: a build that ends none of them makes no folder. */
const any = () => fs.existsSync(path.join(configRoot(), 'model-apps', kind));

return { read, keep, any };
}

module.exports = { ...accountOf(FIRST_BUILD), accountOf };
