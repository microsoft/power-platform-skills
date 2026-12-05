'use strict';
// The read-only seam the explicit managed download (--include-managed) shares between the families it restores from a build's
// binding store, and the not-round-tripped report it finalizes once they have run.
//
// Why a seam at all: the plain download names what it leaves out (download-model-app.js notRoundTrippedSummary) before anything
// is restored, so a family the managed download DOES restore (a proved view, a proved chart) would still be reported as left out
// — the same false statement the report exists to prevent. The CLI asks the read to defer the report (`deferReport`), restores
// what it can, subtracts the ids it restored — exact ids, never display names: two views of one table may share a name — and prints
// the report once. A library caller that does not ask gets the report as it always did.
//
// What a family adapter answers, the fixed reasons and the subtraction are the engine's (engine/contract/managed-restore-report.js),
// re-exported here for the family adapters; this module holds what needs the host (the store's bytes). The membership check reads
// only through the SDK it is handed, so it is the engine's too (engine/managed/managed-restore-report.js), re-exported here.
//
// The source store is read, never written, and its bytes are fingerprinted before the first family reads it and again before the
// download publishes anything (storeRevision): a build that rewrote the store in between could have changed what the families
// proved, and the families read it independently, so the download stops instead of writing a mix of two revisions.
const crypto = require('node:crypto');
const fs = require('node:fs');
const { REASONS, omission, subtractRestored } = require('../../engine/contract/managed-restore-report.js');
const { solutionMembershipCheck } = require('../../engine/managed/managed-restore-report.js');

const codeError = (code, message) => Object.assign(new Error(message), { code });

/**
 * The fingerprint of the source store's bytes (sha256), or throws `managed-manifest-unusable` when it cannot be read. Compared with
 * `assertStoreUnchanged` before anything is published.
 */
function storeRevision(file, { fsImpl = fs } = {}) {
  let bytes;
  try {
    bytes = fsImpl.readFileSync(file);
  } catch (e) {
    throw codeError('managed-manifest-unusable', `the managed binding store ${file} could not be read (${(e && e.code) || 'error'})`);
  }
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function assertStoreUnchanged(file, revision, { fsImpl = fs } = {}) {
  let now;
  try {
    now = storeRevision(file, { fsImpl });
  } catch {
    now = null;
  }
  if (now !== revision) {
    throw codeError('managed-manifest-changed', `the managed binding store ${file} changed while this download read it (a build ran against this app?), so what it proved cannot be told apart from what it proves now. Run the download again`);
  }
}

module.exports = { REASONS, omission, subtractRestored, storeRevision, assertStoreUnchanged, solutionMembershipCheck };
