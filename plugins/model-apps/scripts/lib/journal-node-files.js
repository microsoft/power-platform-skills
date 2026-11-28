'use strict';
// The journal port (engine/ports/journal.js) over the build workspace's record files — the Node host's adapter.
//
// A family says which file holds a scope's record and how its bytes are made (a codec). The rules of the workspace's
// record files are kept as lib/web-resource-records.js and lib/page-ownership-records.js keep them:
//   - a record is a plain file: not a link, not hard-linked, not larger than its kind allows — anything else is refused
//     rather than read as "nothing recorded";
//   - every change is made under the record's writer lease (lib/record-lease.js, the same `<file>.lock` the legacy
//     writers take, so the two interoperate), to the file as it is THEN, and written atomically (write, fsync, rename);
//   - the file is read back after the write, and the revision is the sha256 of the bytes read back.
// The revision is the content's hash, so it is a content-addressed ETag: two revisions are equal exactly when the bytes
// are, and a record changed and changed back reads as unchanged — which is safe, because what it says is the same.
// See: engine/ports/journal.js for the guarantees and engine/tests/helpers/journal-contract.js for their checks.

const fs = require('node:fs');
const path = require('node:path');
const { sha256 } = require('./hash.js');
const { writeFileAtomic } = require('./apply-snapshot-store.js');
const { workspaceRoot, environmentFingerprint } = require('./page-ownership-records.js');
const { withRecordLease } = require('./record-lease.js');
const webResources = require('./web-resource-records.js');
const { createJournal } = require('../../engine/journal/journal.js');
const { createJsonCodec } = require('../../engine/journal/json-codec.js');
const { JOURNAL_VERSION_UNKNOWN, journalError } = require('../../engine/ports/journal.js');

function loadAt(file, maxBytes) {
  let stat;
  try { stat = fs.lstatSync(file); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1 || stat.size > maxBytes) throw new Error(`${file} is not a plain file of a record`);
  const text = fs.readFileSync(file, 'utf8');
  return { revision: sha256(text), text };
}

/**
 * @param {{ workspaceDir: string, family: { fileName(scope: string): string, codec: object }, lease?: object, writeFile?: Function }} options
 *   `lease` and `writeFile` are for tests: the lib/record-lease.js seams, and the atomic write (lib/apply-snapshot-store.js).
 */
function createNodeFilesJournal({ workspaceDir, family, lease, writeFile = writeFileAtomic } = {}) {
  if (!workspaceDir) throw new TypeError('a node-files journal needs a workspace');
  const { codec } = family;
  const fileOf = (root, scope) => path.join(root, family.fileName(scope));

  function leased(root, file, change) {
    const r = withRecordLease(root, path.basename(file), change, lease);
    if (!r.ok) throw Object.assign(new Error(`the record ${file} was not changed: ${r.reason}`), { uncertain: false });
    return r.value;
  }

  // The write itself is atomic (a rename): it either replaced the file or left it. Reading it back is what proves it.
  function writeAndReadBack(file, text) {
    writeFile(file, text);
    const back = loadAt(file, codec.maxBytes);
    if (!back) throw Object.assign(new Error(`${file} was written and then not found`), { uncertain: true });
    return back.revision;
  }

  return createJournal({
    codec,
    durable: true,
    cells: {
      async load(scope) {
        const root = workspaceRoot(workspaceDir);
        return root ? loadAt(fileOf(root, scope), codec.maxBytes) : null;
      },
      async insert(scope, text) {
        const root = workspaceRoot(workspaceDir, true);
        const file = fileOf(root, scope);
        return leased(root, file, () => (loadAt(file, codec.maxBytes) ? null : writeAndReadBack(file, text)));
      },
      async swap(scope, expected, text) {
        const root = workspaceRoot(workspaceDir, text !== null);
        if (!root) return false;
        const file = fileOf(root, scope);
        return leased(root, file, () => {
          const current = loadAt(file, codec.maxBytes);
          if (!current || current.revision !== expected) return false;
          if (text === null) { fs.unlinkSync(file); return null; }
          return writeAndReadBack(file, text);
        });
      },
    },
  });
}

/**
 * The web resources a build could not confirm were published (lib/web-resource-records.js), as a journal family: the
 * scope is the environment's origin, the value the entries `[{ name, id, rev? }]`, and the bytes exactly the legacy
 * record's. Unlike the legacy reader, a record of an unknown version is refused (JOURNAL_VERSION_UNKNOWN) rather than
 * read as empty, and a record too large to read back is refused before it is written.
 */
const webResourceFamily = Object.freeze({
  fileName: (environment) => `${webResources.PREFIX}${sha256(environmentFingerprint(environment))}.json`,
  codec: Object.freeze({
    maxBytes: webResources.MAX_BYTES,
    encode(environment, entries) {
      const map = new Map((entries || []).map((e) => [webResources.keyOf(e.name), { name: e.name, id: e.id, ...(e.rev ? { rev: e.rev } : {}) }]));
      return webResources.serializeUnconfirmedWebResources(environmentFingerprint(environment), map);
    },
    decode(environment, text) {
      const record = JSON.parse(text);
      if (!record || record.schemaVersion !== webResources.SCHEMA_VERSION) {
        throw journalError(JOURNAL_VERSION_UNKNOWN, `the web-resource record of ${environment} has version ${record && record.schemaVersion}, which this build does not know`);
      }
      return [...webResources.parseUnconfirmedWebResources(environmentFingerprint(environment), text).values()];
    },
  }),
});

/** A plain JSON family (engine/journal/json-codec.js): `<prefix><sha256 of the scope>.json`. */
function jsonFamily({ prefix = 'journal.', schemaVersion = 1, maxBytes = 1 << 20 } = {}) {
  return Object.freeze({ fileName: (scope) => `${prefix}${sha256(scope)}.json`, codec: createJsonCodec({ schemaVersion, maxBytes }) });
}

module.exports = { createNodeFilesJournal, webResourceFamily, jsonFamily };
