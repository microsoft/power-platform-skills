'use strict';
// The `stores.managedBindings` port for a Node host (engine/ports/writer.js declares it): the FILE side of the managed binding store.
// Its rules — what a record is, how it is read, validated, upgraded and decided on, and every refusal's text — are
// engine/managed/managed-bindings.js createManagedBindings(store); this module answers only file facts and performs the file effects
// those rules ask for, each one exactly as the store module made it before the cut, so a record and the order of its writes and
// renames are byte for byte what the shipped plugin makes (scripts/tests/managed-bindings-store-pin.test.js).
//
// CAPTURE MOMENTS AND RECEIVERS, kept from before the cut (scripts/tests/managed-bindings-captures.test.js holds them to what the store
// module did): the folder, fingerprint, atomic-write, lease and redaction helpers are the library modules' EXPORTS as they are when this
// module loads (the store module destructured them when it loaded: an embedder's wrapper installed before that is called, one installed
// after is not), each called bare, with no receiver; the clock is taken when a handle opens (`clock`); `fs`, `crypto`, `path` and `URL`
// are looked up at each call; the epoch-hold registry is required at each call that needs it (lazily, so a build that never holds an
// epoch never loads it). The members are arrows, so the rules' calls through the port (made with the store as receiver) reach each
// helper bare.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { environmentFingerprint, workspaceRoot } = require('../../lib/page-ownership-records.js');
const { writeFileAtomic } = require('../../lib/apply-snapshot-store.js');
const { redactOutput } = require('../../lib/output-redaction.js');
// The lease is the one lib/record-lease.js made when it loaded (its release helper taken then), not a second one: a lease wrapper an
// embedder installed on that module's export before this module loaded is the lease every record change runs under.
const { withRecordLease } = require('../../lib/record-lease.js');

// What lstat says of the entry itself (a link is never followed). Absent (ENOENT) is null; any other failure is the host's error, whose
// `code` the rule quotes in its refusal ("could not be inspected (EACCES)"). A link answers at once, without asking whether it is a
// plain file: the store module's check (`isSymbolicLink() || !isFile() || nlink > 1`) never asked a link that.
function inspect(full) {
  let st;
  try { st = fs.lstatSync(full); } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  if (st.isSymbolicLink()) return { symbolicLink: true, file: false, links: st.nlink, size: st.size };
  return { symbolicLink: false, file: st.isFile(), links: st.nlink, size: st.size };
}

function parseUrl(text) {
  try { return new URL(text); } catch { return null; }
}

const managedBindingsStore = Object.freeze({
  workspaceRoot: (...args) => workspaceRoot(...args),
  fingerprint: (...args) => environmentFingerprint(...args),
  join: (root, name) => path.join(root, name),
  inspect,
  readText: (full) => fs.readFileSync(full, 'utf8'),
  // Called as the store module called it, with the path and the text only: the default rename retry, and the redaction of
  // token-shaped text the rule's read-back compare relies on (lib/apply-snapshot-store.js).
  writeAtomic: (full, text) => writeFileAtomic(full, text),
  withLease: (...args) => withRecordLease(...args),
  epochHold: () => require('../../lib/managed-epoch-hold.js'),
  sha256Hex: (text) => crypto.createHash('sha256').update(text).digest('hex'),
  uuid: () => crypto.randomUUID(),
  // The clock function as it is NOW: the rules ask for it when a handle opens and call it bare (the store module took `Date.now` then).
  clock: () => Date.now,
  parseUrl,
  redact: (...args) => redactOutput(...args),
});

module.exports = { managedBindingsStore };
