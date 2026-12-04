'use strict';
// The Node store and binding of the ordinary view continuation. Its decisions (when a kept create is resent at its id, adopted, refused or
// halted on) and the record's shape are engine/features/views/ordinary-view-continuation.js, which takes its record files as the writer's
// `stores.viewContinuations` port; this file is that store on the local route — the records in the workspace folder, each change under
// the record's lease — and composes the decisions over it with the Node ports (scripts/host/node/ports.js) and node:crypto's UUID, so
// every caller keeps the API it had. What a record is, and why, is said there; --clear-workspace's check (assertClear) is the store's.
const fs = require('node:fs');
const path = require('node:path');
// Taken once, at load, as the module took it before it was split: the recorders replace crypto.randomUUID before the build loads.
const { randomUUID } = require('node:crypto');
const { canonicalJson } = require('../../engine/contract/canonical.js');
const { nodePorts } = require('./node/ports.js');
const { writeFileAtomic } = require('../lib/apply-snapshot-store.js');
const { workspaceRoot } = require('../lib/page-ownership-records.js');
const { withRecordLease } = require('../lib/record-lease.js');
const { createViewContinuations, isViewCreateRecord, PREFIX, RECORD_FILE, MAX_BYTES } = require('../../engine/features/views/ordinary-view-continuation.js');

// The record named `name` in `root`, or null when there is none. A plain, unlinked file of a sane size holding exactly the fields the
// decisions write, for the scope its name hashes (isViewCreateRecord), or it throws: a record that cannot be trusted is never read as
// "none", which would mint a second view, nor as finished, which would let --clear-workspace drop a create still owed. Links are never followed.
function readAt(root, name) {
  const file = path.join(root, name);
  let stat;
  try { stat = fs.lstatSync(file); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  if (!stat.isFile() || stat.nlink > 1 || stat.size > MAX_BYTES) throw new Error(`${file} is not a plain file of a view create record`);
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!isViewCreateRecord(record, name)) throw new Error(`${file} is not a view create record this build can read`);
  return record;
}

// Run `change(current)` under the record's lease against the record as it is now, and make what it answers so (null: nothing to change,
// false: remove), read back. Throws when the lease is not taken, `change` refuses, or the result is not on disk as asked: a caller never
// takes a failed change for a made one.
function underLease(at, change) {
  const root = workspaceRoot(at.dir, true);
  const leased = withRecordLease(root, at.file, () => {
    const next = change(readAt(root, at.file));
    const file = path.join(root, at.file);
    if (next === null) return;
    if (next === false) fs.unlinkSync(file);
    else writeFileAtomic(file, `${JSON.stringify(next)}\n`);
    if (canonicalJson(readAt(root, at.file)) !== canonicalJson(next || null)) throw new Error('it did not read back as it was written');
  });
  if (!leased.ok) throw new Error(leased.reason);
}

// The store, by workspace and record file name (the `stores.viewContinuations` writer port, engine/ports/writer.js, is these three
// functions on the local route, looked up at each call: host/sdk-build.js nodeWriterPorts):
//   readRecord(dir, file)            the record, or null when the workspace or the file is not there; throws for one it cannot trust
//   amendRecord(dir, file, change)   underLease above
//   holdsDraftFile(dir, id)          whether the workspace holds a plain file views/<id>.json; a folder it cannot read holds none
function readRecord(dir, file) {
  const root = workspaceRoot(dir);
  return root ? readAt(root, file) : null;
}

function amendRecord(dir, file, change) {
  underLease({ dir, file }, change);
}

function holdsDraftFile(dir, id) {
  try { return fs.lstatSync(path.join(workspaceRoot(dir), 'views', `${id}.json`)).isFile(); } catch { return false; /* not there */ }
}

// The decisions over this module's own store functions (not the exports: a caller that replaces an export changes nothing, as before).
const { url, hash } = nodePorts();
const { forBuild } = createViewContinuations({ stores: { viewContinuations: { readRecord, amendRecord, holdsDraftFile } }, entropy: { uuid: randomUUID }, url, hash });

// --clear-workspace, on the workspace and on the folder it was moved to. A proved record of any scope is disposable (a later build reads
// the id itself). A create still owed keeps the workspace, as removing it makes the next build create a second view; so does a record
// this cannot read, and any other file of that name (a lock or a write in flight: a build may be deciding one now).
function assertClear(dir) {
  let names;
  try { names = fs.readdirSync(dir); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
  const owed = [];
  for (const name of names.filter((n) => n.startsWith(PREFIX)).sort()) {
    if (!RECORD_FILE.test(name)) throw new Error(`a build may be writing a view create record (${name}); once no build is using this workspace, clear it again`);
    let record;
    try { record = readAt(dir, name); } catch (error) { throw new Error(`the workspace holds a view create record this build cannot read (${name}: ${error.message}); it is kept, as removing it may make the next build create a second view`); }
    if (record && record.phase === 'sent') owed.push(record.viewId);
  }
  if (owed.length) throw new Error(`the workspace holds a view create still owed at ${owed.join(', ')}; run the build again to finish that view at that ID, then clear the workspace`);
}

// One object literal of names, in the order the module had before it was split: Node finds a CommonJS module's named exports for an ESM
// `import { name }` only in that shape.
module.exports = { forBuild, assertClear, PREFIX, readRecord, amendRecord, holdsDraftFile };
