'use strict';
// The journal's cell store (engine/journal/journal.js: load / insert / swap) over a `records` port — the record files that
// lib/journal-node-files.js keeps today (a journal of `<prefix><sha256 of the scope>.json`, and the web-resource record), kept
// through the Node records adapter (./records.js) instead of through the lock and write helpers directly.
//
// NOT WIRED. No production path uses it; scripts/tests/host-node-records-families.test.js is its only caller, and holds it to
// lib/journal-node-files.js step for step: the same lock file around the same read, the same atomic write, the same read-back.
//
// Each change takes the record's lease (family 'record': '<file>.lock', today's owner stamp and wait), reads the record as it is
// THEN, and writes or removes it under that lease; a write is read back, and the revision is the SHA-256 of the bytes read back
// (the port's version: today's sha256 of the text, for a record that is UTF-8). What today's cells throw, these throw:
//   - a record that is not a plain file, or larger than the family allows, is an error (never "nothing recorded");
//   - a lease another writer holds past the record family's wait is an error that changed nothing ({ uncertain: false });
//   - a write the port answers `uncertain`, or one that is then not found, may have reached the disk ({ uncertain: true }).
// A cell store's error is turned into the journal's own by createJournal, so the journal's callers see what they saw before.

const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const encode = (text) => new Uint8Array(Buffer.from(text, 'utf8'));
const failed = (message, uncertain) => Object.assign(new Error(message), { uncertain });

/**
 * @param {{ port: object, family: { fileName(scope: string): string, codec: { maxBytes: number } } }} options
 *   `port` a records port (./records.js createNodeRecords().port); `family` one of lib/journal-node-files.js's families.
 */
function createRecordsCells({ port, family }) {
  if (!port || typeof port.withLease !== 'function') throw new TypeError('createRecordsCells: port is a records port');
  if (!family || typeof family.fileName !== 'function' || !family.codec) throw new TypeError('createRecordsCells: family is a journal family');
  const { maxBytes } = family.codec;

  // What lib/journal-node-files.js loadAt answers: null (absent), { revision, text }, or a throw for a record that is not one.
  async function loadAt(name) {
    const got = await port.read(name);
    if (got === null) return null;
    if (got.unreadable || got.bytes.length > maxBytes) throw failed(`${name} is not a plain file of a record`, false);
    let text;
    try { text = UTF8.decode(got.bytes); } catch { throw failed(`${name} is not a plain file of a record`, false); }
    return { revision: got.version, text };
  }

  async function leased(name, change) {
    const r = await port.withLease(name, { family: 'record' }, change);
    if (r.kind !== 'held') throw failed(`the record ${name} was not changed: its lease is ${r.kind}`, false);
    return r.value;
  }

  // The write is atomic (a rename under the lease): it replaced the record or left it. Reading it back is what proves it.
  async function writeAndReadBack(lease, name, text) {
    const written = await port.replaceUnderLease(lease, name, encode(text));
    if (written.kind === 'uncertain') throw failed(`${name} may or may not have been written`, true);
    if (written.kind !== 'done') throw failed(`${name} was not written: ${written.kind}`, false);
    const back = await loadAt(name);
    if (!back) throw failed(`${name} was written and then not found`, true);
    return back.revision;
  }

  return Object.freeze({
    load: (scope) => loadAt(family.fileName(scope)),
    async insert(scope, text) {
      const name = family.fileName(scope);
      return leased(name, async (lease) => ((await loadAt(name)) ? null : writeAndReadBack(lease, name, text)));
    },
    async swap(scope, expected, text) {
      const name = family.fileName(scope);
      return leased(name, async (lease) => {
        const current = await loadAt(name);
        if (!current || current.revision !== expected) return false;
        if (text !== null) return writeAndReadBack(lease, name, text);
        const removed = await port.removeUnderLease(lease, name);
        if (removed.kind === 'uncertain') throw failed(`${name} may or may not have been removed`, true);
        if (removed.kind !== 'done') throw failed(`${name} was not removed: ${removed.kind}`, false);
        return null;
      });
    },
  });
}

module.exports = { createRecordsCells };
