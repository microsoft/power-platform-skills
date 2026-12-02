'use strict';
// The `stores.managedBindings` port for a Node host (engine/ports/writer.js declares it): the FILE side of the managed binding store.
// Its rules — what a record is, how it is read, validated, upgraded and decided on, and every refusal's text — are
// engine/managed/managed-bindings.js createManagedBindings(store); this module answers only file facts and performs the file effects
// those rules ask for, each one exactly as the store module made it before the cut, so a record and the order of its writes and
// renames are byte for byte what the shipped plugin makes (scripts/tests/managed-bindings-store-pin.test.js).
//
// CAPTURE MOMENTS, kept from before the cut: the folder, fingerprint, atomic-write, lease and redaction helpers are taken when this
// module loads (the store module took them when it loaded); `fs` and `crypto` members are looked up at each call; the epoch-hold
// registry is required at each call that needs it (lazily, so a build that never holds an epoch never loads it).
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { environmentFingerprint, workspaceRoot } = require('../../lib/page-ownership-records.js');
const { writeFileAtomic } = require('../../lib/apply-snapshot-store.js');
const { redactOutput } = require('../../lib/output-redaction.js');
const { nodePorts } = require('./ports.js');
const { createRecordLease } = require('../../../engine/state/record-lease.js');

// The record lease over the Node ports, its helpers taken now (`leaseHelpersNow`), as lib/record-lease.js takes them: the release in a
// lease's `finally` runs the helper taken at load. The lease keeps nothing of its own between calls, so this instance and the one
// lib/record-lease.js makes exclude each other through the lock file alone, as two processes do.
const { withRecordLease } = createRecordLease(nodePorts({ leaseHelpersNow: true }));

// What lstat says of the entry itself (a link is never followed). Absent (ENOENT) is null; any other failure is the host's error, whose
// `code` the rule quotes in its refusal ("could not be inspected (EACCES)").
function inspect(full) {
  let st;
  try { st = fs.lstatSync(full); } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  return { symbolicLink: st.isSymbolicLink(), file: st.isFile(), links: st.nlink, size: st.size };
}

function parseUrl(text) {
  try { return new URL(text); } catch { return null; }
}

const managedBindingsStore = Object.freeze({
  workspaceRoot,
  fingerprint: environmentFingerprint,
  join: (root, name) => path.join(root, name),
  inspect,
  readText: (full) => fs.readFileSync(full, 'utf8'),
  // Called as the store module called it, with the path and the text only: the default rename retry, and the redaction of
  // token-shaped text the rule's read-back compare relies on (lib/apply-snapshot-store.js).
  writeAtomic: (full, text) => writeFileAtomic(full, text),
  withLease: (root, name, fn, leaseDeps) => withRecordLease(root, name, fn, leaseDeps),
  epochHold: () => require('../../lib/managed-epoch-hold.js'),
  sha256Hex: (text) => crypto.createHash('sha256').update(text).digest('hex'),
  uuid: () => crypto.randomUUID(),
  now: () => Date.now(),
  parseUrl,
  redact: redactOutput,
});

module.exports = { managedBindingsStore };
