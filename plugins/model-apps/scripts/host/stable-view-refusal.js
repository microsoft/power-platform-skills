'use strict';
// The Node binding of a stable view create that Dataverse's service protection limits refused before it ran: the companion's file
// code lives here (placeOf, readAt, underLease, fileOf: the writer's `stores.refusedViewCreates` port on the local route,
// engine/ports/writer.js, host/sdk-build.js nodeWriterPorts), and the rules that decide what is written, read and said are
// engine/managed/stable-view-refusal.js, made here once, when this module loads, over that file code and the create request a local draft
// makes (create-request-body.js expectedCreateBody, looked up on that module at each call, as before, so a caller that replaces it
// there is still the one asked). What the companion is, and why, is said there.
const fs = require('node:fs');
const path = require('node:path');
const { sha256 } = require('../../engine/support/hash.js');
const { canonicalJson, normalizeGuid } = require('../../engine/contract/canonical.js');
const rules = require('../../engine/managed/stable-view-refusal.js');

const { PREFIX, SCHEMA_VERSION, MAX_BYTES, HEX64, FIELDS } = rules.COMPANION;

// Where the companion of attempt `token` lives: beside the binding store (its `file`), named by the store's file name and the token, so a
// store of another environment, app or solution in the same folder never meets it. Null for a store kept nowhere.
function placeOf(store, token) {
  const file = store && typeof store.file === 'string' ? store.file : null;
  if (!file || typeof token !== 'string' || !token) return null;
  const base = path.basename(file);
  return { root: path.dirname(file), base, name: `${PREFIX}${sha256(JSON.stringify([base, token]))}.json`, storeSha256: sha256(base) };
}

// The companion at `at`, or null when there is none. A plain, unlinked file of a sane size holding exactly the fields written here, for
// the store and token its name hashes, or it throws: one that cannot be trusted is never read as a proof. Links are never followed.
function readAt(at) {
  const file = path.join(at.root, at.name);
  let stat;
  try { stat = fs.lstatSync(file); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  if (!stat.isFile() || stat.nlink > 1 || stat.size > MAX_BYTES) throw new Error(`${file} is not a plain file of a refused view create`);
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  const valid = record && typeof record === 'object' && !Array.isArray(record) && canonicalJson(Object.keys(record).sort()) === canonicalJson(FIELDS)
    && record.schemaVersion === SCHEMA_VERSION && record.storeSha256 === at.storeSha256 && typeof record.token === 'string' && record.token !== '' && `${PREFIX}${sha256(JSON.stringify([at.base, record.token]))}.json` === at.name
    && Number.isSafeInteger(record.epoch) && record.epoch >= 1 && typeof record.viewId === 'string' && normalizeGuid(record.viewId) === record.viewId
    && ['keySha256', 'declarationSha256', 'draftSha256', 'bodySha256'].every((k) => HEX64.test(record[k]));
  if (!valid) throw new Error(`${file} is not a refused view create record this build can read`);
  return record;
}

// Run `change(current)` under the companion's lease against the companion as it is now: what it answers is written (false: removed) and
// read back. Throws when the lease is not taken, `change` refuses or the file is not as asked, so a failed write is never taken for one made.
function underLease(at, change) {
  const leased = require('../lib/record-lease.js').withRecordLease(at.root, at.name, () => {
    const next = change(readAt(at));
    if (next === null) return;
    if (next === false) fs.unlinkSync(path.join(at.root, at.name));
    else require('../lib/apply-snapshot-store.js').writeFileAtomic(path.join(at.root, at.name), `${JSON.stringify(next)}\n`);
    if (canonicalJson(readAt(at)) !== canonicalJson(next || null)) throw new Error('it did not read back as it was written');
  });
  if (!leased.ok) throw new Error(leased.reason);
}

// The companion's file, as the messages name it.
const fileOf = (at) => path.join(at.root, at.name);

const { pendingAdvice, keptDraft, unproved, heldStop, heldPlan, resumeReader, keptRefusedDraft } = rules;
const { refusedStop, heldRefusal, acceptRefusal, retireRefusal } = rules.createStableViewRefusal({
  refusedViewCreates: { placeOf, readAt, underLease, fileOf },
  expectedCreateBody: (sdk, family, id, draft) => require('../lib/create-request-body.js').expectedCreateBody(sdk, family, id, draft),
});

// One object literal of names, as before the split: Node finds a CommonJS module's named exports for an ESM `import { name }` only
// in that shape.
module.exports = { pendingAdvice, keptDraft, unproved, heldStop, heldPlan, resumeReader, refusedStop, heldRefusal, acceptRefusal, keptRefusedDraft, retireRefusal, placeOf, readAt, underLease, fileOf };