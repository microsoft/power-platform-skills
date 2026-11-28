'use strict';
// The read-only seam the explicit managed download (--include-managed) shares between the families it restores from a build's
// binding store, and the not-round-tripped report it finalizes once they have run.
//
// Why a seam at all: the plain download names what it leaves out (download-model-app.js notRoundTrippedSummary) before anything
// is restored, so a family the managed download DOES restore (a proved view, a proved chart) would still be reported as left out
// — the same false statement the report exists to prevent. The CLI asks runDownload to defer the report (`deferReport`), restores
// what it can, subtracts the ids it restored — exact ids, never display names: two views of one table may share a name — and prints
// the report once. A library caller that does not ask gets the report as it always did.
//
// What a family adapter answers, the fixed reasons and the subtraction are the engine's (engine/contract/managed-restore-report.js),
// re-exported here for the family adapters; this module holds what needs the host (the store's bytes) or a reader (membership).
//
// The source store is read, never written, and its bytes are fingerprinted before the first family reads it and again before the
// download publishes anything (storeRevision): a build that rewrote the store in between could have changed what the families
// proved, and the families read it independently, so the download stops instead of writing a mix of two revisions.
const crypto = require('node:crypto');
const fs = require('node:fs');
const { REASONS, omission, subtractRestored } = require('../../engine/contract/managed-restore-report.js');
const { createSolutionMembership } = require('../../engine/features/solution/membership.js');
const { tableRefs } = require('../../engine/features/app/app-components.js');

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

/**
 * The current-membership check a restore makes before it accepts a row: the store proves the build created the row in the app's
 * solution once, not that the solution still holds it (a maker can remove it, or turn the table into a shell). Answers a function
 * `(componentId, componentType, table) => null | 'not-in-solution' | 'membership-unknown'`: null when the solution is proven to hold
 * the row now, by a component row of its own or by its table held with ALL its subcomponents (`rootcomponentbehavior` 0; a table held
 * as a shell or without subcomponents does not carry its views and charts). It reuses the build's own reader (engine/features/solution/membership.js)
 * so the restore accepts exactly what a build would count as a member, reads the solution once per family restore, and sends nothing:
 * a restore never repairs membership. A read that fails, a solution that cannot prove membership, or a table whose MetadataId cannot
 * be resolved answers 'membership-unknown', never 'not-in-solution', and never acceptance.
 */
function solutionMembershipCheck({ sdk, solutionUniqueName, componentTypes }) {
  const resolveTableId = async (logical) => (await tableRefs(sdk.dataverse, [logical])).get(String(logical).toLowerCase()).metadataId;
  const membership = createSolutionMembership({ read: sdk, solutionUniqueName, componentTypes, resolveTableId });
  return async (componentId, componentType, table) => {
    const status = await membership.status(componentId, componentType, { table });
    if (status === 'held') return null;
    return status === 'absent' ? 'not-in-solution' : 'membership-unknown';
  };
}

module.exports = { REASONS, omission, subtractRestored, storeRevision, assertStoreUnchanged, solutionMembershipCheck };
